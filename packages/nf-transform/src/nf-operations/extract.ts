/**
 * `component.extract`: one JSX element moves into a new
 * component, and a use of that component takes its place.
 *
 * Each name the element reads from outside itself is a capture or a transfer. A binding of the
 * owner (a local, a parameter, an enclosing `<For>` item) and a prop read become props: the use
 * passes the binding, and the new component reads it as `props.<key>`. An import, a module
 * declaration and a global are transferred as `jsx.move` transfers them (`Batch.moveAcross`:
 * imports at the destination, carried or exported declarations). Each prop's type is the
 * request's `types` entry, or the host's type lookup (`typeOf`).
 */
import ts from "@typescript/typescript6";
import {
  assignPatternItems,
  bindingPathV1,
  childAt,
  forEachRuntimeChild,
  isCanonicalProjectModulePath,
  isComponentDeclarationNameV1,
  isIdentAtom,
  lexicalBindingsForChild,
  nodeAtPath,
  scopeChainAtV1,
  CONTINUOUS_CHAIN_ATOM,
  type DeclNode,
} from "@karst/nf-core";
import {
  Arrow,
  Assign,
  AssignArrayPattern,
  AssignDefault,
  AssignObjectPattern,
  AssignPatternProp,
  AssignRest,
  Attr,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  Element,
  FuncDecl,
  FunctionExpr,
  Ident,
  Member,
  OptionalChain,
  PropRead,
  RefWire,
  Return,
  This,
  Update,
} from "@karst/nf-core/nodes";

import type { Batch, StatementList } from "./apply";
import { insideFunction, projectImportTargets } from "./apply";
import { placeMovedComments, takeMovedComments } from "./comments";
import { ensureImport, importLocalsOf } from "./imports";
import { refuseNf, refuseRequest } from "./refusal";
import { enclosingBlockTypes, referenceSites, type ReferenceSite } from "./scope";
import { OperandShapeError, operandHasComment, parseOperand } from "./source";
import { compareOccurrencePaths } from "./printed-source";
import { isPrefix, replaceAt, spliceAt, type Path, type Plain, type Tracker } from "./tree";
import type { NfEditedSiteV1, NfOperationV1, NfPlacementV1, NfTypeAnswerV1 } from "./types";
import type { WorkingModule } from "./working";

type ExtractOperationV1 = Extract<NfOperationV1, { kind: "component.extract" }>;
type TypeImport = Extract<NfTypeAnswerV1, { kind: "type" }>["imports"][number];

/** One prop of the new component. */
interface Capture {
  readonly key: string;
  /** What the prop stands for: a local's binder, or a prop's or `<For>` item's binder and root. */
  readonly identity: string;
  /** For messages: the name as the element reads it. */
  readonly label: string;
  /** The binder's basis path, the type lookup's `binding`. */
  readonly binding: Path;
  /** The basis paths of its reads in the element, the type lookup's `uses`. */
  readonly uses: Path[];
  /** The reads written as identifiers, which the new component reads as `props.<key>`. */
  readonly idents: Path[];
  /** What the use passes, read where the element was. */
  readonly value: Plain;
}

const MISSING: Plain = { kind: "Missing", atoms: [], children: [] };

/** The returned element's path inside the new component: body, its one statement, the returned value. */
const INNER: Path = Object.freeze([ComponentDecl.slots.body, 0, Return.slots.value]);

export function componentExtract(batch: Batch, operation: ExtractOperationV1): void {
  const index = batch.index;
  const name: unknown = operation.name;
  if (typeof name !== "string" || !isComponentDeclarationNameV1(name)) {
    refuseRequest(
      index,
      "request-shape",
      "name",
      `component.extract needs a component name (a capitalized identifier), not ${JSON.stringify(name)}`,
    );
  }
  const placement = destinationPlacement(index, operation);
  const types = writtenTypes(index, operation);
  const target = batch.element(operation.target);
  const source = target.module;
  const path = target.path;
  if (!insideFunction(source.root, [], path)) {
    batch.fail(
      "target",
      "the element is evaluated as its module loads; component.extract needs an element inside a component or function",
    );
  }
  const destination =
    operation.destination.kind === "new-module"
      ? batch.createModule(operation.destination.path)
      : batch.module(operation.destination.module.path, "destination");
  const scope: StatementList = { module: destination, path: [], component: undefined };
  // Validates the placement before anything changes, and names the statement it is next to.
  batch.placement(scope, placement);
  const position = placementSite(batch, destination, placement);
  batch.untrusted = true;
  batch.lastTrusted = false;
  const entry = batch.input.entryPath === null ? undefined : batch.clientEntry();

  // The use replaces the element, so a binding of the name visible there would capture it.
  if (scopeChainAtV1(source.root as DeclNode, path).lookup(name) !== undefined) {
    refuseNf(
      "name-collision",
      source.path,
      `${name} is already bound where the element is; choose another name`,
    );
  }
  batch.refuseCollision(scope, [name]);
  batch.refuseCapture(scope, [name], "value");

  const { captures, transfers } = classify(source, path);
  refuseReceivers(source, path);
  for (const key of types.keys()) {
    if (!captures.has(key))
      refuseRequest(
        index,
        "request-shape",
        `types.${key}`,
        `types names ${key}, which is not a prop the element captures`,
      );
  }
  const props = [...captures.values()].map((capture) => ({
    capture,
    ...propType(batch, source, destination.path, capture, types.get(capture.key)),
  }));

  const call: Plain = {
    kind: "Element",
    atoms: [name],
    children: [
      {
        kind: "AttrList",
        atoms: [],
        children: props.map(({ capture }) => ({
          kind: "Attr",
          atoms: [capture.key],
          children: [capture.value],
        })),
      },
      MISSING,
      MISSING,
    ],
  };
  const element = rewrittenElement(source.root, path, captures);
  const declaration =
    `${destination === source ? "" : "export "}function ${name}(` +
    `${props.length === 0 ? "" : `props: { ${props.map((prop) => `${prop.capture.key}: ${prop.text}`).join("; ")} }`}) {\n  return <div />;\n}`;
  /** Inserts the new component holding `placed` at the placement; its type imports first. */
  const land = (placed: Plain): { readonly unit: Tracker; readonly inner: Path } => {
    for (const prop of props)
      for (const imported of prop.imports) ensureTypeImport(batch, destination, imported);
    const at = batch.placement(scope, placement);
    // Host-composed unless the request wrote a prop's type text, which is caller content. Only
    // `unknown` answers of the type lookup are proven against normalization of the written text
    // (the round-trip sweep stubs the lookup), so other type text keeps the batch `direct` too.
    const nodes = batch.operand(
      destination,
      { parent: [], index: at, replace: false },
      "declaration",
      declaration,
      false,
      types.size === 0 &&
        props.every((prop) => prop.text === "unknown" && prop.imports.length === 0),
    );
    const component = nodes[0];
    const returned =
      component !== undefined && ComponentDecl.is(component)
        ? nodeAtPath(component, INNER)
        : undefined;
    if (nodes.length !== 1 || returned === undefined || !Element.is(returned)) {
      throw new TypeError("a component declaration lowers to one component returning its element");
    }
    return {
      unit: batch.insert(destination, [], at, [replaceAt(component!, INNER, placed)])[0]!,
      inner: INNER,
    };
  };

  let unit: Tracker;
  let left: Tracker;
  let declarations: ReturnType<Batch["moveAcross"]>["declarations"];
  if (destination === source) {
    const comments = takeMovedComments(source, path);
    left = batch.replace(source, path, call);
    ({ unit } = land(element));
    const moved = [...unit.path!, ...INNER];
    placeMovedComments(comments, source, moved);
    batch.refuseMoveCapture(
      source,
      [{ from: path, to: moved, reads: transfers }],
      (site) => site.binder,
    );
    batch.refuseCapturedImports(source, [unit, left]);
  } else {
    const imported = projectImportTargets(source.root).includes(destination.path);
    const moved = batch.moveAcross(source, path, destination, transfers, {
      node: element,
      leave: call,
      insert: land,
    });
    unit = moved.unit;
    left = moved.left!;
    declarations = moved.declarations;
    ensureImport(batch.importContext(), source, {
      kind: "project",
      declaration: { kind: "component", path: destination.path, name },
    });
    batch.refuseCapturedImports(source, [left]);
    // The source now imports the destination, which may import it back.
    if (!imported) batch.refuseLoadCycles(source, [destination.path]);
  }
  if (entry !== undefined && batch.clientEntry() !== entry) {
    refuseNf(
      "reserved-export",
      destination.path,
      `adding ${name} to ${destination.path} would change which component the client entry selects`,
    );
  }
  const sites: NfEditedSiteV1[] = [
    { path: source.path, occurrence: target.observed!, change: { kind: "subtree" } },
    ...(position === undefined ? [] : [position]),
  ];
  batch.results.push({
    status: "created",
    units: [unit, left],
    ...(declarations === undefined ? {} : { declarations }),
    sites,
  });
}

/** The placement in the destination; a new module takes the component first. */
function destinationPlacement(index: number, operation: ExtractOperationV1): NfPlacementV1 {
  const destination: unknown = operation.destination;
  const kind =
    destination !== null && typeof destination === "object"
      ? (destination as { readonly kind?: unknown }).kind
      : undefined;
  if (kind === "new-module") {
    const path: unknown = (destination as { readonly path?: unknown }).path;
    if (typeof path !== "string" || !isCanonicalProjectModulePath(path) || !path.endsWith(".tsx")) {
      refuseRequest(
        index,
        "invalid-path",
        "destination.path",
        `${JSON.stringify(path)} is not a canonical .tsx module path`,
      );
    }
    return { kind: "start" };
  }
  if (kind === "existing-module") {
    const { module, placement } = destination as {
      readonly module?: { readonly kind?: unknown; readonly path?: unknown };
      readonly placement?: unknown;
    };
    if (
      module?.kind !== "module" ||
      typeof module.path !== "string" ||
      placement === null ||
      typeof placement !== "object"
    ) {
      refuseRequest(
        index,
        "request-shape",
        "destination",
        'an existing-module destination is { kind: "existing-module", module: { kind: "module", path }, placement }',
      );
    }
    if (!module.path.endsWith(".tsx"))
      refuseRequest(
        index,
        "request-shape",
        "destination.module",
        `${module.path} is not a .tsx module; a component renders JSX`,
      );
    return placement as NfPlacementV1;
  }
  return refuseRequest(
    index,
    "request-shape",
    "destination",
    'destination is { kind: "new-module", path } or { kind: "existing-module", module, placement }',
  );
}

/** The request's `types`, by prop. */
function writtenTypes(index: number, operation: ExtractOperationV1): ReadonlyMap<string, string> {
  const types: unknown = operation.types;
  if (types === undefined) return new Map();
  if (types === null || typeof types !== "object" || Array.isArray(types)) {
    refuseRequest(index, "request-shape", "types", "types maps a prop name to its type text");
  }
  const entries = Object.entries(types as Readonly<Record<string, unknown>>);
  const invalid = entries.find(([, text]) => typeof text !== "string");
  if (invalid !== undefined)
    refuseRequest(
      index,
      "request-shape",
      `types.${invalid[0]}`,
      `the type of ${invalid[0]} is type text`,
    );
  return new Map(entries as [string, string][]);
}

/** The statement a before/after placement names, in the destination as observed. */
function placementSite(
  batch: Batch,
  destination: WorkingModule,
  placement: NfPlacementV1,
): NfEditedSiteV1 | undefined {
  if (placement.kind === "start" || destination.observed === undefined || destination.changed)
    return undefined;
  const ref = placement.target as Exclude<typeof placement.target, string | { kind: "expression" }>;
  const located =
    ref.kind === "declaration"
      ? batch.declaration(ref)
      : ref.kind === "component"
        ? batch.component(ref)
        : ref.kind === "alias"
          ? undefined
          : batch.handle(ref);
  if (located === undefined) return undefined;
  return {
    path: destination.path,
    occurrence: located.observed ?? located.path,
    change: { kind: "position" },
  };
}

/**
 * Each read of the element whose binding lies outside it: a capture (a binding of the owner, a
 * prop read), or a transfer (an import, a module declaration, a global). Refuses a read the new
 * component cannot receive as a prop.
 */
function classify(
  source: WorkingModule,
  path: Path,
): { readonly captures: ReadonlyMap<string, Capture>; readonly transfers: ReferenceSite[] } {
  const root = source.root;
  const captures = new Map<string, Capture>();
  const transfers: ReferenceSite[] = [];
  const capture = (detail: string): never => refuseNf("capture", source.path, detail);
  let assigned: ReadonlySet<string> | undefined;
  let blockTypes: ReadonlyMap<string, Path> | undefined;
  for (const site of referenceSites(root, importLocalsOf(source), true)) {
    if (!isPrefix(path, site.path) || (Array.isArray(site.binder) && isPrefix(path, site.binder)))
      continue;
    if (!Array.isArray(site.binder) || site.binder.length === 0) {
      if (
        site.name === "arguments" &&
        site.binder === null &&
        !receiverInside(root, path, site.path)
      ) {
        capture("the element reads arguments of its owner, which the new component does not have");
      }
      // A type the owner's body declares: the new component, at module scope, cannot name it.
      if (site.namespace === "type" && site.binder === null) {
        blockTypes ??= enclosingBlockTypes(root, path);
        if (blockTypes.has(site.name))
          capture(
            `the element names type ${site.name}, which its owner's body declares; the new component cannot name it`,
          );
      }
      transfers.push(site);
      continue;
    }
    const node = nodeAtPath(root, site.path)!;
    if (site.inType)
      capture(
        `the element names ${site.name} of its owner in a type; the new component cannot read it`,
      );
    if (Element.is(node))
      capture(
        `the element renders ${site.name}, a binding of its owner, as a JSX tag; a tag cannot be a prop read`,
      );
    if (Attr.is(node))
      capture(
        `the element applies directive ${site.name}, a binding of its owner; a directive cannot be a prop read`,
      );
    const binding = scopeChainAtV1(root as DeclNode, site.path).lookup(site.name);
    if (binding === undefined) throw new TypeError(`a local read of ${site.name} has a binder`);
    const binder = bindingPathV1(binding);
    const binderNode = nodeAtPath(root, binder)!;
    // The use reads the binding where the element was; a later declaration is not initialized there.
    if (!FuncDecl.is(binderNode) && follows(binder, path)) {
      capture(
        `${site.name} is declared after the element; the use of the new component would read it before its declaration`,
      );
    }
    let key: string;
    let identity: string;
    let label: string;
    let value: Plain;
    if (site.prop === true) {
      key = PropRead.root(node as never);
      identity = `prop:${binder.join(".")}:${key}`;
      label = ComponentPropsParam.is(binderNode) ? `${site.name}.${key}` : site.name;
      value = { kind: "PropRead", atoms: [key], children: [] };
    } else {
      if (ComponentPropsParam.is(binderNode) || ComponentParams.is(binderNode)) {
        capture(`the element reads the props object ${site.name} whole; read its props by name`);
      }
      // Solid's `ref` takes an identifier or a callback, never a prop read.
      const holder = nodeAtPath(root, site.path.slice(0, -1))!;
      if (Attr.is(holder) && Attr.name(holder) === "ref")
        capture(
          `the element sets ref ${site.name}, a binding of its owner; a ref cannot be a prop read`,
        );
      // The use passes the value once; a later assignment would not reach the new component.
      assigned ??= assignedBinders(root);
      if (assigned.has(binder.join(".")))
        capture(
          `${site.name} is assigned in its owner; a prop would keep the value the use passed`,
        );
      key = site.name;
      identity = `binding:${binder.join(".")}`;
      label = site.name;
      // A `<For>` parameter (the index accessor) reads as a prop read where the use is.
      value = templateParameter(root, binder)
        ? { kind: "PropRead", atoms: [site.name], children: [] }
        : { kind: "Ident", atoms: [site.name], children: [] };
    }
    // Solid gives a component's `ref` and `children` their own meaning.
    if (key === "ref" || key === "children")
      capture(`${label} would be prop ${key}, which a component reserves`);
    refuseRebinding(source, path, site.path, key);
    const prior = captures.get(key);
    if (prior === undefined) {
      captures.set(key, {
        key,
        identity,
        label,
        binding: binder,
        uses: [site.path],
        idents: site.prop === true ? [] : [site.path],
        value,
      });
    } else if (prior.identity !== identity) {
      refuseNf(
        "name-collision",
        source.path,
        `${prior.label} and ${label} would both be prop ${key}`,
      );
    } else {
      prior.uses.push(site.path);
      if (site.prop !== true) prior.idents.push(site.path);
    }
  }
  return { captures, transfers };
}

/** Whether `binder` comes after `element` in source order, outside it. */
function follows(binder: Path, element: Path): boolean {
  for (let depth = 0; depth < Math.min(binder.length, element.length); depth += 1) {
    if (binder[depth] !== element[depth]) return binder[depth]! > element[depth]!;
  }
  return false;
}

/** Whether `binder` is a parameter of a `<For>` template. */
function templateParameter(root: Plain, binder: Path): boolean {
  const arrow = nodeAtPath(root, binder.slice(0, -2));
  const holder = nodeAtPath(root, binder.slice(0, -3));
  return (
    arrow !== undefined &&
    Arrow.is(arrow) &&
    holder !== undefined &&
    Element.is(holder) &&
    Element.tag(holder) === "For"
  );
}

/**
 * The binder paths of every binding the module assigns: an assignment's or update's target, and a
 * `ref={x}` (or structural ref wire) of an assignable `x`, which Solid compiles to an assignment.
 * A `ref` of a `const`, a function declaration or an import is called with the element instead.
 */
function assignedBinders(root: Plain): ReadonlySet<string> {
  const binders = new Set<string>();
  const assign = (target: Plain, path: Path, ref = false): void => {
    // A destructuring assignment assigns each leaf: a pattern's items (they start at child 0, so
    // an item's list index is its child index), a property's, default's or rest's target.
    if (AssignArrayPattern.is(target) || AssignObjectPattern.is(target)) {
      assignPatternItems(target).forEach((child, at) => assign(child, [...path, at]));
      return;
    }
    if (AssignPatternProp.is(target)) {
      assign(AssignPatternProp.target(target), [...path, AssignPatternProp.slots.target]);
      return;
    }
    if (AssignDefault.is(target)) {
      assign(AssignDefault.target(target), [...path, AssignDefault.slots.target]);
      return;
    }
    if (AssignRest.is(target)) {
      assign(AssignRest.target(target), [...path, AssignRest.slots.target]);
      return;
    }
    if (!Ident.is(target)) return;
    const binding = scopeChainAtV1(root as DeclNode, path).lookup(Ident.name(target));
    if (binding === undefined) return;
    if (
      ref &&
      (binding.kind === "const" || binding.kind === "function" || binding.kind === "import")
    )
      return;
    binders.add(bindingPathV1(binding).join("."));
  };
  const visit = (node: Plain, path: Path): void => {
    if (Assign.is(node)) assign(Assign.target(node) as Plain, [...path, Assign.slots.target]);
    if (Update.is(node)) assign(Update.target(node) as Plain, [...path, Update.slots.target]);
    if (Attr.is(node) && Attr.name(node) === "ref")
      assign(Attr.value(node) as Plain, [...path, Attr.slots.value], true);
    if (RefWire.is(node))
      assign(RefWire.target(node) as Plain, [...path, RefWire.slots.target], true);
    forEachRuntimeChild(node as DeclNode, (child, at) => visit(child as Plain, [...path, at]));
  };
  visit(root, []);
  return binders;
}

/** The nodes from `from` (included) to `to` (excluded), each with the child index taken below it. */
function* between(
  root: Plain,
  from: Path,
  to: Path,
): Generator<{ readonly node: Plain; readonly at: number }> {
  let node = nodeAtPath(root, from)!;
  for (let depth = from.length; depth < to.length; depth += 1) {
    const at = to[depth]!;
    yield { node, at };
    node = childAt(node, at) as Plain;
  }
}

/** Whether a function of the element, not an arrow, gives `this` and `arguments` at `site` their meaning. */
function receiverInside(root: Plain, element: Path, site: Path): boolean {
  for (const { node } of between(root, element, site))
    if (FuncDecl.is(node) || FunctionExpr.is(node)) return true;
  return false;
}

/**
 * The new component reads each capture as `props.<key>`; a binding of `props` in the element
 * where the capture is read would capture that read. (A `<For>` item named `<key>` around a read
 * of the capture cannot occur: it shadows a local of that name, and normalization refuses a prop
 * read under a template binder of its name, KST_INVALID_JSX_ATTRIBUTE_OR_CHILD.)
 */
function refuseRebinding(source: WorkingModule, element: Path, site: Path, key: string): void {
  for (const { node, at } of between(source.root, element, site)) {
    if (lexicalBindingsForChild(node as DeclNode, at).has("props")) {
      refuseNf(
        "name-collision",
        source.path,
        `the element binds props where it reads ${key}, which the new component reads as props.${key}`,
      );
    }
  }
}

/** `this` outside a function of the element, and a `ref` the element sets on a binding outside it. */
function refuseReceivers(source: WorkingModule, element: Path): void {
  const root = source.root;
  const visit = (node: Plain, path: Path): void => {
    if (This.is(node) && !receiverInside(root, element, path)) {
      refuseNf(
        "capture",
        source.path,
        "the element reads this of its owner, which the new component does not have",
      );
    }
    if (RefWire.is(node)) {
      const target = RefWire.target(node);
      const name = Ident.is(target) ? Ident.name(target) : undefined;
      const binding =
        name === undefined
          ? undefined
          : scopeChainAtV1(root as DeclNode, [...path, RefWire.slots.target]).lookup(name);
      if (binding !== undefined && !isPrefix(element, bindingPathV1(binding))) {
        refuseNf(
          "capture",
          source.path,
          `the element sets ref ${name}, a binding outside it, which the new component cannot assign`,
        );
      }
    }
    forEachRuntimeChild(node as DeclNode, (child, at) => visit(child as Plain, [...path, at]));
  };
  visit(nodeAtPath(root, element)!, element);
}

/** A prop's type text and the imports it needs: its `types` entry as written, or the host's lookup. */
function propType(
  batch: Batch,
  source: WorkingModule,
  destination: string,
  capture: Capture,
  written: string | undefined,
): { readonly text: string; readonly imports: readonly TypeImport[] } {
  if (written !== undefined) {
    const text = typeText(written);
    if (text === undefined) {
      refuseRequest(
        batch.index,
        "request-shape",
        `types.${capture.key}`,
        `${JSON.stringify(written)} is not one type`,
      );
    }
    return { text, imports: [] };
  }
  const typeOf = batch.input.typeOf;
  const refuse = (untyped: string, why: string): never =>
    refuseNf(
      "prop-type",
      source.path,
      `${why}, so prop ${capture.key} has no type; give it in types: { ${capture.key}: "<type>" }`,
      { prop: capture.key, untyped },
    );
  if (typeOf === undefined) return refuse("unavailable", "no type lookup is available");
  const answer = typeOf({
    path: source.path,
    binding: capture.binding,
    uses: capture.uses,
    destination,
  });
  if (answer.kind === "untyped") {
    return refuse(
      answer.reason,
      answer.reason === "any"
        ? `the type of ${capture.label} is or contains any`
        : answer.reason === "mixed"
          ? `no one type of ${capture.label} covers all its reads`
          : answer.reason === "unexported"
            ? `the type of ${capture.label} names a type the destination cannot import`
            : `the type lookup cannot locate ${capture.label} in the source`,
    );
  }
  const text = typeText(answer.text);
  if (text === undefined)
    throw new TypeError(
      `the type lookup printed ${JSON.stringify(answer.text)}, which is not one type`,
    );
  return { text, imports: answer.imports };
}

const TYPE_PREFIX = "type __nf_prop = ";

/** `text` trimmed when it is exactly one type with no comment, else undefined. */
function typeText(text: string): string | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  let parsed: ReturnType<typeof parseOperand>;
  try {
    parsed = parseOperand(`${TYPE_PREFIX}${trimmed};`, "statement", "props.ts");
  } catch (error) {
    if (error instanceof OperandShapeError) return undefined;
    throw error;
  }
  const statement = parsed.roots[0]!;
  return ts.isTypeAliasDeclaration(statement) &&
    statement.type.getStart(parsed.file) === TYPE_PREFIX.length &&
    statement.type.end === TYPE_PREFIX.length + trimmed.length &&
    !operandHasComment(parsed)
    ? trimmed
    : undefined;
}

/** Imports a name a prop's type text references into the destination, as a type. */
function ensureTypeImport(batch: Batch, destination: WorkingModule, imported: TypeImport): void {
  const from = imported.from;
  if ("project" in from) {
    if (from.project === destination.path) return;
    ensureImport(batch.importContext(), destination, {
      kind: "project",
      declaration: {
        kind: "declaration",
        scope: "module",
        path: from.project,
        name: imported.name,
      },
    });
  } else {
    ensureImport(batch.importContext(), destination, {
      kind: "package",
      packageName: from.package,
      exportName: imported.name,
      mode: "type",
    });
  }
}

/**
 * The element with each capture read as `props.<key>`. A read is an identifier, or the object of a
 * static member chain, which reads as one prop path: `x.a.b` becomes `props.x.a.b`, as
 * normalization lowers it. At the base of an optional chain the read joins the chain instead,
 * as normalization flattens `props.x()?.a`: base `props`, then member `x`.
 */
function rewrittenElement(root: Plain, path: Path, captures: ReadonlyMap<string, Capture>): Plain {
  let element = nodeAtPath(root, path)!;
  // Later reads first: a read joining an optional chain shifts the chain's later segments.
  const reads = [...captures.values()]
    .flatMap((capture) => capture.idents.map((at) => ({ key: capture.key, at })))
    .sort((left, right) => compareOccurrencePaths(right.at, left.at));
  for (const { key, at } of reads) {
    let top = at.slice(path.length);
    const segments: string[] = [];
    for (;;) {
      const parent = nodeAtPath(element, top.slice(0, -1))!;
      if (
        !Member.is(parent) ||
        top.at(-1) !== Member.slots.object ||
        !isIdentAtom(Member.name(parent))
      )
        break;
      segments.push(Member.name(parent));
      top = top.slice(0, -1);
    }
    const parent = top.length === 0 ? undefined : nodeAtPath(element, top.slice(0, -1))!;
    if (
      parent !== undefined &&
      OptionalChain.is(parent) &&
      top.at(-1) === OptionalChain.slots.base
    ) {
      element = spliceAt(element, top.slice(0, -1), OptionalChain.slots.base, 1, [
        { kind: "Ident", atoms: ["props"], children: [] },
        ...[key, ...segments].map((name): Plain => ({
          kind: "ChainMember",
          atoms: [CONTINUOUS_CHAIN_ATOM, name],
          children: [],
        })),
      ]);
      continue;
    }
    element = replaceAt(element, top, {
      kind: "PropRead",
      atoms: [key, ...segments],
      children: [],
    });
  }
  return element;
}
