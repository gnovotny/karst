/**
 * Element reads and guards of the host `nf-edit` operation: the facts of one element of a basis NF,
 * where it renders, and the refusals an edit owes before it is prepared. An `nf-edit` is also one
 * structural or value operation, or one `collection.field.add`, with its own guard. Also the value
 * facts of a declaration and the declarations an edit leaves unread. Pure over NF; the catalog session and
 * both target fill paths call it at their own basis.
 */
import { SOLID_CONTROL_SPECIFIERS } from "@karst/atlas";
import type {
  SourceTargetNfEditOperationV1,
  SourceTargetNfEditV1,
} from "@karst/authoring-surface/source-target-contract";
import { workCount } from "@karst/crypto/work";
import type { NormFile } from "@karst/nf-transform";
import {
  NF_REFUSAL_SITE_CAP,
  nfFileRoutePageRowsV1,
  uniqueNfJsxReferenceV1,
  type NfNodeHandleV1,
  type NfOperationResultV1,
  type NfRefactorOperationV1,
} from "@karst/nf-transform/nf-operations";
import {
  bindingNames,
  bindingPathV1,
  childCount,
  forEachChild,
  isImmutableNfNode,
  moduleBindingsV1,
  moduleCodeStatementsV1,
  nodeAtPath,
  referencesPackageExportV1,
  resolutionCacheV1,
  resolveBindingV1,
  resolveProjectSpecifier,
  routeImportBindingV1,
  scopeChainAtV1,
  walkBindingsV1,
  type BindingV1,
  type JsonValue,
  type LocalLiteralSlotV1,
  type ModuleExecutor,
  type NormNode,
  type ResolvedValueV1,
  type RoutingConfigurationV1,
  constantImportSpecifierV1,
} from "@karst/nf-core";
import {
  ArrayLit,
  Attr,
  Block,
  BoolLit,
  Call,
  CollectionDecl,
  ComponentDecl,
  ComponentPropsParam,
  DynamicImport,
  Element,
  ExprStmt,
  Fragment,
  FuncDecl,
  FunctionLike,
  Ident,
  JsxText,
  Member,
  NumLit,
  ObjectLit,
  Prop,
  PropRead,
  Return,
  SpreadAttr,
  StrLit,
  TypeQuery,
  Unary,
  VarDecl,
  VarDeclList,
} from "@karst/nf-core/nodes";
import type { CatalogOwnedDeclarationV1, CatalogRecordNameV1 } from "./catalog-instance.js";
import { insideSlotStepsV1, insideSourceEditV1 } from "./template-slot-pointers.js";
import type { ProgramNfSourceV1 } from "./program-nf-authoring.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";
import type { SessionCatalogValuesV1 } from "./session-catalog-values.js";

/** A node of a basis NF: its module and its child-index path from the module root. */
export interface SourceElementSiteV1 {
  readonly path: string;
  readonly occurrence: readonly number[];
}

/**
 * Where an element renders. `once`: every condition of the render-once rule holds. `repeated`: a
 * loop encloses it, or its component or a component on the way to it has several uses. `unknown`:
 * the host can prove neither.
 */
export type SourceRenderScopeV1 =
  | { readonly scope: "once" }
  | { readonly scope: "repeated"; readonly reason: "loop" | "uses" }
  | {
      readonly scope: "unknown";
      readonly reason:
        | "callback"
        | "handed"
        | "not-in-component"
        | "value-use"
        | "no-use"
        | "external-use"
        | "dynamic-import"
        | "unresolved";
    };

/** What an element's tag names. `unknown`: a control-flow or other package component, a member tag, or a binding that does not resolve to a component. */
type SourceElementTagV1 =
  | { readonly kind: "intrinsic"; readonly tag: string }
  | { readonly kind: "catalog"; readonly tag: string; readonly component: string }
  | {
      readonly kind: "project";
      readonly tag: string;
      readonly component: { readonly path: string; readonly name: string };
    }
  | { readonly kind: "unknown"; readonly tag: string };

/** A literal value as source writes it: a string, a number (a negative one is `-` on a number), or a boolean. */
type SourceLiteralV1 =
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "boolean"; readonly value: boolean };

/**
 * One explicit attribute, in source order, with its value's literal kind. A bare attribute (`disabled`)
 * is `boolean` true: NF holds it as `{true}`. `spreadAfter`: a spread attribute follows it, so the
 * spread may supply the name and win.
 */
type SourceElementAttributeV1 = { readonly name: string; readonly spreadAfter: boolean } & (
  | { readonly value: "string"; readonly text: string }
  | { readonly value: "number"; readonly number: number }
  | { readonly value: "boolean"; readonly boolean: boolean }
  | { readonly value: "expression" }
);

/**
 * What holds an element, as `jsx.remove` reads it: a JSX element or fragment whose content child it
 * is, or `other` (a component's returned root, `{cond() && <X />}`, a ternary branch, an attribute
 * value, a callback's result), which no JSX edit of the element's own place can change. `children`:
 * the parent's element and fragment children in source order, the element among them.
 */
export type SourceElementHolderV1 =
  | {
      readonly kind: "element" | "fragment";
      readonly parent: Required<NfNodeHandleV1>;
      readonly children: readonly Required<NfNodeHandleV1>[];
    }
  | { readonly kind: "other" };

/**
 * The innermost construct below an element's module-level statement that renders it once per item
 * (rule 1 of `sourceRenderScopesV1`, which reads the same ancestors): the function child of `solid-js` `For` or `Repeat`, the
 * function argument of `.map` or `.flatMap`, or a `for`/`while` statement. `itemRoot`: the element
 * is what that function returns for an item, as its expression body or a `return` of its body.
 */
interface SourceRepeatingConstructV1 {
  readonly construct: Required<NfNodeHandleV1>;
  readonly itemRoot: boolean;
}

export interface SourceElementFactsV1 {
  /** The element's NF node handle, as an `nf-edit` operation's target. */
  readonly element: Required<NfNodeHandleV1>;
  readonly tag: SourceElementTagV1;
  readonly attributes: readonly SourceElementAttributeV1[];
  /** The element has a spread attribute, which may supply any property. */
  readonly spread: boolean;
  readonly content:
    | { readonly kind: "none" }
    | { readonly kind: "text"; readonly text: string }
    | { readonly kind: "other" };
  readonly holder: SourceElementHolderV1;
  /** Absent: no construct below its module-level statement repeats it. */
  readonly repeating?: SourceRepeatingConstructV1;
  /** The template instance that owns the element's module-level declaration. */
  readonly instance?: string;
  /** The target may write the element's module. */
  readonly writable: boolean;
  /** What runs the element's module on the client. */
  readonly executor: ModuleExecutor;
  readonly renderScope: SourceRenderScopeV1;
}

/**
 * A declaration whose value the classifier may edit: `const`
 * is `const X = <literal>`, `signal` is a `const` whose initializer calls `solid-js` `createSignal`
 * with a literal start value.
 */
export interface SourceDeclarationFactsV1 {
  /** The declaration's NF node handle (a `VarDecl`). */
  readonly declaration: Required<NfNodeHandleV1>;
  readonly form: "const" | "signal";
  /** The literal's NF node handle, as an `expression.replace` target. */
  readonly literal: Required<NfNodeHandleV1>;
  readonly value: SourceLiteralV1;
  /**
   * `module`: a module-level statement. `component`: inside the body of a module-level component,
   * where it is evaluated as often as an element at its place renders.
   */
  readonly scope:
    | { readonly kind: "module" }
    | {
        readonly kind: "component";
        readonly component: { readonly path: string; readonly name: string };
        readonly renderScope: SourceRenderScopeV1;
      };
  /**
   * The identifiers that read what it declares, by module and NF path: in its module and, for a
   * module-level declaration, in every module that imports it by name (`bindingReads`).
   */
  readonly reads: readonly { readonly path: string; readonly at: readonly number[] }[];
  /** The template instance that owns the declaration's module-level statement. */
  readonly instance?: string;
  /** The target may write the declaration's module. */
  readonly writable: boolean;
  /** What runs the declaration's module on the client. */
  readonly executor: ModuleExecutor;
}

interface Diagnostic {
  readonly code: string;
  readonly fault: "user";
  readonly message: string;
  readonly repair: { readonly id: string; readonly params: Readonly<Record<string, JsonValue>> };
}

const samePath = (left: readonly number[], right: readonly number[]): boolean =>
  left.length === right.length && left.every((index, at) => index === right[at]);
/** Statements that run their body more than once. */
const LOOP_STATEMENTS: ReadonlySet<string> = new Set(["ForOf", "While", "For"]);
/** Solid controls (`SOLID_CONTROL_SPECIFIERS`) that render their function child once per item. */
const LOOP_COMPONENTS: ReadonlySet<string> = new Set(["For", "Repeat"]);
/** Solid controls that render their function child at most once: a conditional shows one. */
const CONDITIONAL_COMPONENTS: ReadonlySet<string> = new Set(["Show", "Match"]);
/** Solid controls that render their plain children at most once. */
const ONCE_COMPONENTS: ReadonlySet<string> = new Set([
  "Show",
  "Switch",
  "Match",
  "Loading",
  "Errored",
]);
/** Methods whose function argument runs once per item. */
const LOOP_METHODS: ReadonlySet<string> = new Set(["map", "flatMap"]);
/** A tag that names a binding: capitalized, or a member tag. */
const bindingTag = (tag: string): boolean => tag.includes(".") || /^[A-Z_$]/u.test(tag);

/**
 * One file's part of the references `sourceRenderScopesV1` counts: per module-level component
 * (`path\0statement`), its route-row and other value references, in first-reference order; and
 * each `import()` specifier, undefined when it is not a string literal.
 */
interface FileComponentReferencesV1 {
  readonly values: ReadonlyMap<string, { readonly routes: number; readonly others: number }>;
  readonly dynamicImports: readonly (string | undefined)[];
  /** Each other module the file's resolutions read, with the module read (undefined: absent). */
  readonly reads: ReadonlyMap<string, NormNode | undefined>;
}

/** {@link FileComponentReferencesV1} per immutable module ({@link isImmutableNfNode}) and path. */
const fileComponentReferences = new WeakMap<NormNode, Map<string, FileComponentReferencesV1>>();

/** Resolution of names of one file set; one cache for every lookup of a reader. */
function resolver(files: ReadonlyMap<string, NormFile>) {
  const project = { moduleAt: (path: string) => files.get(path)?.nf };
  const cache = resolutionCacheV1();
  return {
    project,
    cache,
    /**
     * What `name` names at `at` in `file`; undefined when nothing binds it. `reads` collects the
     * other modules the resolution read.
     */
    name(
      file: NormFile,
      at: readonly number[],
      name: string,
      reads?: Set<string>,
    ): ResolvedValueV1 | undefined {
      const binding = scopeChainAtV1(file.nf, at, moduleBindingsV1(file.nf), cache.scopes).lookup(
        name,
      );
      if (binding === undefined) return undefined;
      const resolved = resolveBindingV1(project, file.path, binding, { cache });
      for (const path of resolved.reads) reads?.add(path);
      return resolved.value;
    },
  };
}
type Resolver = ReturnType<typeof resolver>;

/** The Solid control (from `solid-js` or `@solidjs/web`) an element's tag names. */
function solidComponent(
  resolve: Resolver,
  file: NormFile,
  at: readonly number[],
  element: NormNode & { readonly kind: "Element" },
): string | undefined {
  const tag = Element.tag(element);
  const named = bindingTag(tag) && !tag.includes(".") ? resolve.name(file, at, tag) : undefined;
  return named?.kind === "package-export" && SOLID_CONTROL_SPECIFIERS.has(named.package)
    ? named.export
    : undefined;
}

/**
 * How the node at `at` runs what is below it (rule 1 of `sourceRenderScopesV1`): `loop` once per
 * item (a loop statement, a function child of `solid-js` `For` or `Repeat`, a function argument of
 * `.map` or `.flatMap`), `conditional` at most once (a function child of `Show` or `Match`),
 * `function` as any other function does; undefined for any other node.
 */
function runnerAt(
  resolve: Resolver,
  file: NormFile,
  at: readonly number[],
  node: NormNode,
): "loop" | "conditional" | "function" | undefined {
  if (LOOP_STATEMENTS.has(node.kind)) return "loop";
  if (!FunctionLike.is(node) && !ComponentDecl.is(node)) return undefined;
  const parentPath = at.slice(0, -1);
  const parent = nodeAtPath(file.nf, parentPath)!;
  const slot = at.at(-1)!;
  const control =
    Element.is(parent) && slot >= Element.contentChildSlot(parent, 0)
      ? solidComponent(resolve, file, parentPath, parent)
      : undefined;
  if (control !== undefined && LOOP_COMPONENTS.has(control)) return "loop";
  if (Call.is(parent) && slot !== Call.slots.callee) {
    const callee = Call.callee(parent);
    if (Member.is(callee) && LOOP_METHODS.has(Member.name(callee))) return "loop";
  }
  return control !== undefined && CONDITIONAL_COMPONENTS.has(control) ? "conditional" : "function";
}

/** A literal value, or undefined for any other expression. */
function literalOf(node: NormNode): SourceLiteralV1 | undefined {
  if (StrLit.is(node)) return { kind: "string", value: StrLit.value(node) };
  if (BoolLit.is(node)) return { kind: "boolean", value: BoolLit.value(node) === "true" };
  const negated = Unary.is(node) && Unary.op(node) === "-" ? Unary.operand(node) : undefined;
  const digits = negated ?? node;
  // NF holds a number's decimal digits (`0x10` is `16`).
  return NumLit.is(digits)
    ? { kind: "number", value: (negated === undefined ? 1 : -1) * Number(NumLit.value(digits)) }
    : undefined;
}

/**
 * The component rendering starts from when no route names it: the one default-exported component
 * among the modules `entryModule` admits (a project's entry module; a program's own
 * modules). None when there is no such component or several.
 */
export function sourceEntryComponentV1(
  files: readonly NormFile[],
  entryModule: (path: string) => boolean,
): { readonly path: string; readonly name: string } | undefined {
  const found = files
    .filter((file) => entryModule(file.path))
    .flatMap((file) =>
      moduleCodeStatementsV1(file.nf).flatMap((node) =>
        ComponentDecl.is(node) && node.defaultExport === true
          ? [{ path: file.path, name: ComponentDecl.name(node) }]
          : [],
      ),
    );
  return found.length === 1 ? found[0] : undefined;
}

/**
 * The render-scope rule over one file set; the returned reader answers for any node of it and
 * shares what it derives across calls. An element renders once only when all of these hold:
 *
 * 1. Its place is evaluated once per run of its component's body: between the body and the
 *    element there is no loop statement and no function, except a function child of `solid-js`
 *    `Show` or `Match`, which a conditional renders at most once. A function child of `For` or
 *    `Repeat`, a function argument of `.map` or `.flatMap`, and a `for`/`while` body are
 *    `repeated`; any other function is `unknown` (`callback`: a render-callback prop, a handler).
 * 2. Every JSX use around it that is not an intrinsic element renders what it is handed at most
 *    once, or the answer is `unknown` (`handed`); the receiving component decides that, not the
 *    place. Content is handed as `children`, an attribute value as that prop. Proven are: the
 *    plain children of `solid-js` `Show`, `Switch`, `Match`, `Loading` and `Errored`; the
 *    children of a catalog component the generated table lists, on a use with no spread and no
 *    computed `as` or `component`; and a prop of a module-level component of the file set that
 *    reads it exactly once, at a place rules 1 and 2 prove, and never uses its props object
 *    whole. Nothing else is: a member tag, any other package component, any other prop of a
 *    catalog or `solid-js` component.
 * 3. Its module-level statement is a component declaration.
 * 4. That component has exactly one use: one JSX mount (`uniqueNfJsxReferenceV1`), or one row of
 *    a module-level `createRouter({ routes: [...] })` table whose `component` is its identifier,
 *    or the default export of a page file the generated file-route manifest mounts (`routePages`),
 *    or it is `entry` with no other use. In a project a route row naming `entry` replaces it: the
 *    client mounts the routes table, not the entry. A program host mounts its entry either way. Two or more are `repeated`. Any other reference to it as a
 *    value (an alias, an argument, a `component` prop outside a route row) and no use at all are
 *    `unknown`. So are uses the file set cannot show: an exported component of a module some
 *    dynamic `import()` names (`dynamic-import`), and an exported component other than `entry`
 *    of a module `mountable` admits (`external-use`).
 * 5. A JSX mount passes this same rule, up to a route component or the entry.
 */
export function sourceRenderScopesV1(input: {
  readonly files: readonly NormFile[];
  readonly entry?: { readonly path: string; readonly name: string };
  /** Modules whose exported components are mounted from outside the file set: a program's own, each a client entry (KST_PROGRAM_CLIENT_ENTRY_INVALID). */
  readonly mountable?: (path: string) => boolean;
  /** Under file pages, the page and layout files whose default export the generated manifest mounts once each. */
  readonly routePages?: ReadonlySet<string>;
  /** The session's catalog values. */
  readonly catalogValues: SessionCatalogValuesV1;
}): (target: SourceElementSiteV1) => SourceRenderScopeV1 {
  const files = new Map(input.files.map((file) => [file.path, file]));
  /** Catalog components that render the `children` they are given at most once. */
  const childrenOnce: ReadonlySet<string> = new Set(
    input.catalogValues.componentsRenderingChildrenOnce,
  );
  const resolve = resolver(files);
  const key = (path: string, index: number): string => `${path}\0${index}`;

  /**
   * Occurrence paths of the `component` identifiers of the rows of the module's route table, a
   * module-level `createRouter({ routes: [...] })` const's `routes`. A `defineRoute(...)` row, a
   * composing `defineRoutes([...])` and a module-level const a route list names are read through.
   */
  const routeComponentSites = (file: NormFile, reads?: Set<string>): ReadonlySet<string> => {
    const sites = new Set<string>();
    /** The `@solidjs/router` export a call at `at` names, if any. */
    const routerCall = (node: NormNode, at: readonly number[]): string | undefined => {
      if (!Call.is(node)) return undefined;
      const callee = Call.callee(node);
      const defined = Ident.is(callee)
        ? resolve.name(file, [...at, Call.slots.callee], Ident.name(callee), reads)
        : undefined;
      return defined?.kind === "package-export" && defined.package === "@solidjs/router"
        ? defined.export
        : undefined;
    };
    /** `node` at `at` through `defineRoute(...)` / `defineRoutes(...)`, which return their argument. */
    const peel = (
      node: NormNode,
      at: readonly number[],
    ): { node: NormNode; at: readonly number[] } => {
      if (!Call.is(node) || Call.argCount(node) !== 1) return { node, at };
      const name = routerCall(node, at);
      return name === "defineRoute" || name === "defineRoutes"
        ? peel(Call.arg(node, 0)!, [...at, Call.argSlot(node, 0)])
        : { node, at };
    };
    /** The module-level consts a route list can name (`routes: rows`, `children: shared`). */
    const consts = new Map<string, { readonly node: NormNode; readonly at: readonly number[] }>();
    moduleCodeStatementsV1(file.nf).forEach((statement, index) => {
      const target = VarDecl.is(statement) ? VarDecl.target(statement) : undefined;
      const init = VarDecl.is(statement) ? VarDecl.init(statement) : undefined;
      if (target !== undefined && Ident.is(target) && init !== undefined)
        consts.set(Ident.name(target), { node: init, at: [index, VarDecl.slots.init] });
    });
    // Array elements and object properties start at child 0: a list index is the child index.
    const walk = (
      table: NormNode,
      tableAt: readonly number[],
      named: ReadonlySet<string> = new Set(),
    ): void => {
      const name = Ident.is(table) ? Ident.name(table) : undefined;
      const constant = name === undefined ? undefined : consts.get(name);
      if (constant !== undefined) {
        if (!named.has(name!)) walk(constant.node, constant.at, new Set([...named, name!]));
        return;
      }
      const { node: rows, at } = peel(table, tableAt);
      if (!ArrayLit.is(rows)) return;
      ArrayLit.elements(rows).forEach((element, elementIndex) => {
        const { node: row, at: rowAt } = peel(element, [...at, elementIndex]);
        if (!ObjectLit.is(row)) return;
        const properties = ObjectLit.properties(row);
        // The router table reads a row only when its `path` is absent or a string literal.
        if (
          properties.some(
            (property) =>
              Prop.is(property) &&
              Prop.key(property) === "path" &&
              !StrLit.is(Prop.value(property)),
          )
        )
          return;
        properties.forEach((property, slot) => {
          if (!Prop.is(property)) return;
          const value = Prop.value(property);
          const valuePath = [...rowAt, slot, Prop.slots.value];
          if (Prop.key(property) === "component" && Ident.is(value)) sites.add(valuePath.join("."));
          if (Prop.key(property) === "children") walk(value, valuePath, named);
        });
      });
    };
    moduleCodeStatementsV1(file.nf).forEach((statement, index) => {
      if (!VarDecl.is(statement)) return;
      const target = VarDecl.target(statement);
      const call = VarDecl.init(statement);
      if (!Ident.is(target) || call === undefined || !Call.is(call) || Call.argCount(call) === 0)
        return;
      const at = [index, VarDecl.slots.init];
      const name = routerCall(call, at);
      const argumentAt = [...at, Call.argSlot(call, 0)];
      if (name !== "createRouter") return;
      const options = Call.arg(call, 0)!;
      if (!ObjectLit.is(options)) return;
      ObjectLit.properties(options).forEach((property, slot) => {
        if (Prop.is(property) && Prop.key(property) === "routes")
          walk(Prop.value(property), [...argumentAt, slot, Prop.slots.value]);
      });
    });
    return sites;
  };

  /**
   * Per module-level component, the route rows that name it and every other reference to it as a
   * value; and the modules a dynamic `import()` names (`everyModule`: one whose specifier is not
   * a string, which may name any).
   */
  interface References {
    readonly values: Map<string, { routes: number; others: number }>;
    readonly imported: Set<string>;
    everyModule: boolean;
  }
  /**
   * One file's references: walked once per immutable module and path, and reused while every
   * other module its resolutions read is the same module.
   */
  const fileReferencesOf = (file: NormFile): FileComponentReferencesV1 => {
    const byPath = fileComponentReferences.get(file.nf);
    const cached = byPath?.get(file.path);
    if (cached !== undefined) {
      let current = true;
      for (const [path, module] of cached.reads) {
        if (files.get(path)?.nf !== module) {
          current = false;
          break;
        }
      }
      if (current) return cached;
    }
    workCount("project-service.render-scope.files-walked");
    const reads = new Set<string>();
    const routes = routeComponentSites(file, reads);
    const values = new Map<string, { routes: number; others: number }>();
    const dynamicImports: (string | undefined)[] = [];
    walkBindingsV1(
      file.nf,
      (node, path, chain) => {
        if (DynamicImport.is(node)) {
          dynamicImports.push(constantImportSpecifierV1(file.nf, node));
          return;
        }
        if (!Ident.is(node)) return;
        const binding = chain.lookup(Ident.name(node));
        // A binder's own identifier is no reference.
        if (binding === undefined || samePath(bindingPathV1(binding), path)) return;
        const resolved = resolveBindingV1(resolve.project, file.path, binding, {
          cache: resolve.cache,
        });
        for (const read of resolved.reads) reads.add(read);
        const { value } = resolved;
        if (value.kind !== "node" || value.occurrence.length !== 1 || !ComponentDecl.is(value.node))
          return;
        const component = key(value.path, value.occurrence[0]!);
        const row = values.get(component) ?? { routes: 0, others: 0 };
        if (routes.has(path.join("."))) row.routes += 1;
        else row.others += 1;
        values.set(component, row);
      },
      moduleBindingsV1(file.nf),
      resolve.cache.scopes,
    );
    const found: FileComponentReferencesV1 = {
      values,
      dynamicImports,
      reads: new Map([...reads].map((path) => [path, files.get(path)?.nf] as const)),
    };
    if (isImmutableNfNode(file.nf)) {
      if (byPath === undefined) fileComponentReferences.set(file.nf, new Map([[file.path, found]]));
      else byPath.set(file.path, found);
    }
    return found;
  };
  let references: References | undefined;
  const referencesOf = (): References => {
    if (references !== undefined) return references;
    const found: References = (references = {
      values: new Map(),
      imported: new Set(),
      everyModule: false,
    });
    for (const file of input.files) {
      const part = fileReferencesOf(file);
      for (const [component, { routes, others }] of part.values) {
        const row = found.values.get(component) ?? { routes: 0, others: 0 };
        row.routes += routes;
        row.others += others;
        found.values.set(component, row);
      }
      for (const specifier of part.dynamicImports) {
        const target =
          specifier === undefined
            ? undefined
            : resolveProjectSpecifier(file.path, specifier, files);
        if (target === undefined) found.everyModule = true;
        else if (target.kind === "resolved") found.imported.add(target.path);
      }
    }
    return found;
  };

  /** Rule 2 for one prop of a module-level component: it is read once, at a place rules 1 and 2 prove. */
  const props = new Map<string, boolean>();
  const readsOnce = (path: string, index: number, prop: string): boolean => {
    const id = `${key(path, index)}\0${prop}`;
    const known = props.get(id);
    if (known !== undefined) return known;
    // While it is derived it is unproven, so a component that hands the prop back to itself proves nothing.
    props.set(id, false);
    const file = files.get(path);
    const declaration = file === undefined ? undefined : moduleCodeStatementsV1(file.nf)[index];
    if (file === undefined || declaration === undefined || !ComponentDecl.is(declaration))
      return false;
    const params = ComponentDecl.params(declaration);
    const whole =
      params !== undefined && ComponentPropsParam.is(params)
        ? ComponentPropsParam.local(params)
        : undefined;
    const reads: (readonly number[])[] = [];
    let opaque = false;
    const visit = (node: NormNode, at: readonly number[]): void => {
      if (PropRead.is(node) && PropRead.root(node) === prop) reads.push(at);
      // The props object used whole (a spread, `splitProps`, `omit`) may hand the prop anywhere.
      if (whole !== undefined && Ident.is(node) && Ident.name(node) === whole) opaque = true;
      // A nested component reads its own props.
      forEachChild(node, (child, slot) => {
        if (!ComponentDecl.is(child)) visit(child, [...at, slot]);
      });
    };
    visit(ComponentDecl.body(declaration), [index, ComponentDecl.slots.body]);
    const proven = !opaque && reads.length === 1 && placed(file, reads[0]!).scope === "once";
    props.set(id, proven);
    return proven;
  };

  /** Rule 2 for one JSX use: it renders what it is handed as `prop` at most once. */
  const rendersOnce = (
    file: NormFile,
    at: readonly number[],
    element: NormNode & { readonly kind: "Element" },
    prop: string,
    content: boolean,
  ): boolean => {
    const tag = Element.tag(element);
    const named = tag.includes(".") ? undefined : resolve.name(file, at, tag);
    if (named?.kind === "package-export") {
      if (!content) return false;
      if (SOLID_CONTROL_SPECIFIERS.has(named.package)) return ONCE_COMPONENTS.has(named.export);
      // A spread or a computed `as` may render the content through another component.
      return (
        named.package === "karst/catalog" &&
        childrenOnce.has(named.export) &&
        Element.attrs(element).every(
          (attr) =>
            Attr.is(attr) &&
            ((Attr.name(attr) !== "as" && Attr.name(attr) !== "component") ||
              StrLit.is(Attr.value(attr))),
        )
      );
    }
    return (
      named?.kind === "node" &&
      named.occurrence.length === 1 &&
      ComponentDecl.is(named.node) &&
      readsOnce(named.path, named.occurrence[0]!, prop)
    );
  };

  /** Rules 1 and 2 for the node at `path`: how often it is rendered per run of its module-level statement's body. */
  function placed(file: NormFile, path: readonly number[]): SourceRenderScopeV1 {
    let unknown: "callback" | "handed" | undefined;
    // Every ancestor below the statement, outermost first.
    for (let depth = 2; depth < path.length; depth += 1) {
      const at = path.slice(0, depth);
      const node = nodeAtPath(file.nf, at)!;
      const runs = runnerAt(resolve, file, at, node);
      if (runs === "loop") return { scope: "repeated", reason: "loop" };
      if (runs !== undefined) {
        if (runs === "function") unknown ??= "callback";
        continue;
      }
      if (!Element.is(node) || !bindingTag(Element.tag(node))) continue;
      // The node is handed to this use: as content, or as the value of one attribute.
      const slot = path[depth]!;
      const content = slot >= Element.contentChildSlot(node, 0);
      const attribute =
        slot === Element.slots.attrList ? nodeAtPath(file.nf, path.slice(0, depth + 2)) : undefined;
      const prop = content
        ? "children"
        : attribute !== undefined && Attr.is(attribute)
          ? Attr.name(attribute)
          : undefined;
      if (prop === undefined || !rendersOnce(file, at, node, prop, content)) unknown ??= "handed";
    }
    return unknown === undefined ? { scope: "once" } : { scope: "unknown", reason: unknown };
  }

  /** A component's rendering: settled, or the one JSX mount whose scope it takes. */
  const components = new Map<
    string,
    SourceRenderScopeV1 | { readonly mount: SourceElementSiteV1 }
  >();
  const usesOf = (
    path: string,
    index: number,
    declaration: NormNode & { readonly kind: "ComponentDecl" },
  ): SourceRenderScopeV1 | { readonly mount: SourceElementSiteV1 } => {
    const component = key(path, index);
    const known = components.get(component);
    if (known !== undefined) return known;
    const derive = (): SourceRenderScopeV1 | { readonly mount: SourceElementSiteV1 } => {
      const isEntry =
        input.entry?.path === path && input.entry.name === ComponentDecl.name(declaration);
      const page =
        declaration.defaultExport === true && input.routePages?.has(path) === true ? 1 : 0;
      const seen = referencesOf();
      if (declaration.exported === true || declaration.defaultExport === true) {
        if (seen.everyModule || seen.imported.has(path))
          return { scope: "unknown", reason: "dynamic-import" };
        if (!isEntry && input.mountable?.(path) === true)
          return { scope: "unknown", reason: "external-use" };
      }
      const mounts = uniqueNfJsxReferenceV1({
        files: input.files,
        target: { kind: "node", path, id: declaration.id, occurrence: [index] },
      });
      if (mounts.kind === "refused") return { scope: "unknown", reason: "unresolved" };
      const mounted =
        mounts.kind === "none" ? [] : mounts.kind === "unique" ? [mounts.target] : mounts.targets;
      const value = seen.values.get(component) ?? { routes: 0, others: 0 };
      // A project's routes table replaces the entry as what the client mounts: a routed entry renders through its row only.
      // A program host mounts its entry whatever the program routes (`mountable` is given for program modules only).
      const entry = isEntry && (value.routes === 0 || input.mountable !== undefined) ? 1 : 0;
      const uses = mounted.length + value.routes + entry + page;
      if (uses > 1) return { scope: "repeated", reason: "uses" };
      if (value.others > 0) return { scope: "unknown", reason: "value-use" };
      if (uses === 0) return { scope: "unknown", reason: "no-use" };
      const mount = mounted[0];
      return mount === undefined
        ? { scope: "once" }
        : { mount: { path: mount.path, occurrence: mount.occurrence! } };
    };
    const derived = derive();
    components.set(component, derived);
    return derived;
  };

  const scopeOf = (
    target: SourceElementSiteV1,
    visiting: ReadonlySet<string>,
  ): SourceRenderScopeV1 => {
    const file = files.get(target.path);
    const index = target.occurrence[0];
    const statement =
      file === undefined || index === undefined
        ? undefined
        : moduleCodeStatementsV1(file.nf)[index];
    if (
      file === undefined ||
      index === undefined ||
      statement === undefined ||
      nodeAtPath(file.nf, target.occurrence) === undefined
    ) {
      return { scope: "unknown", reason: "unresolved" };
    }
    const place = placed(file, target.occurrence);
    if (place.scope !== "once") return place;
    if (!ComponentDecl.is(statement)) return { scope: "unknown", reason: "not-in-component" };
    const component = key(target.path, index);
    if (visiting.has(component)) return { scope: "unknown", reason: "unresolved" };
    const uses = usesOf(target.path, index, statement);
    return "mount" in uses ? scopeOf(uses.mount, new Set(visiting).add(component)) : uses;
  };
  return (target) => scopeOf(target, new Set());
}

/** The node the handle names in `files`; undefined for a handle of another revision. */
function nodeAt(
  files: readonly NormFile[],
  handle: Required<NfNodeHandleV1>,
): NormNode | undefined {
  const file = files.find((row) => row.path === handle.path);
  const node = file === undefined ? undefined : nodeAtPath(file.nf, handle.occurrence);
  return node?.id === handle.id ? node : undefined;
}

/** The handle names a node of `files`: it is of their revision. */
export function sourceNodeAtV1(
  files: readonly NormFile[],
  handle: Required<NfNodeHandleV1>,
): boolean {
  return nodeAt(files, handle) !== undefined;
}

/** The handle names a fragment of `files`, which has no tag, properties or single text. */
export function sourceFragmentAtV1(
  files: readonly NormFile[],
  element: Required<NfNodeHandleV1>,
): boolean {
  const node = nodeAt(files, element);
  return node !== undefined && Fragment.is(node);
}

/**
 * The identifiers of `files` that read a binding the pattern at `target` of module `path` binds: a
 * reference whose scope chain names that binder, in its module, or one whose import binding names
 * it by its exported name (under any local name), routed through re-exports as value resolution
 * routes them (`routeImportBindingV1`). A binder is no read. Project namespace imports do not
 * normalize (KST_IMPORT_EXPORT_FORM_UNSUPPORTED), and a default import names a function or component, never a `const`,
 * so nothing else names it.
 */
function bindingReads(
  files: readonly NormFile[],
  resolve: Resolver,
  path: string,
  target: readonly number[],
): SourceDeclarationFactsV1["reads"] {
  const within = (binding: BindingV1): boolean =>
    samePath(bindingPathV1(binding).slice(0, target.length), target);
  const exported = moduleBindingsV1(files.find((file) => file.path === path)!.nf);
  const reads: { readonly path: string; readonly at: readonly number[] }[] = [];
  for (const file of files) {
    walkBindingsV1(
      file.nf,
      (node, at, chain) => {
        if (!Ident.is(node)) return;
        const binding = chain.lookup(Ident.name(node));
        if (binding === undefined || samePath(bindingPathV1(binding), at)) return;
        if (binding.kind !== "import") {
          if (file.path === path && within(binding)) reads.push({ path: file.path, at: [...at] });
          return;
        }
        const { target: from, imported } = binding.import!;
        const named = exported.get(imported);
        if (
          from.kind === "project" &&
          named !== undefined &&
          named.kind !== "import" &&
          within(named) &&
          routeImportBindingV1(from.target, imported, (hop) => resolve.project.moduleAt(hop)) ===
            path
        )
          reads.push({ path: file.path, at: [...at] });
      },
      moduleBindingsV1(file.nf),
      resolve.cache.scopes,
    );
  }
  return reads;
}

/**
 * The facts of the element `element` names in `files`; undefined when the handle names no element
 * there (another revision's handle, or a node that is not an element).
 */
export function sourceElementFactsV1(input: {
  readonly files: readonly NormFile[];
  readonly element: Required<NfNodeHandleV1>;
  readonly owned: readonly CatalogOwnedDeclarationV1[];
  readonly writable: (path: string) => boolean;
  /** What runs the module the handle names. */
  readonly executor: ModuleExecutor;
  readonly renderScope: (target: SourceElementSiteV1) => SourceRenderScopeV1;
}): SourceElementFactsV1 | undefined {
  const { path, id, occurrence } = input.element;
  const file = input.files.find((row) => row.path === path);
  const node = file === undefined ? undefined : nodeAtPath(file.nf, occurrence);
  if (file === undefined || node === undefined || node.id !== id || !Element.is(node))
    return undefined;
  const resolve = resolver(new Map(input.files.map((row) => [row.path, row])));
  const name = Element.tag(node);
  let tag: SourceElementTagV1 = { kind: "unknown", tag: name };
  if (!bindingTag(name)) tag = { kind: "intrinsic", tag: name };
  else if (!name.includes(".")) {
    const named = resolve.name(file, occurrence, name);
    if (named?.kind === "package-export" && named.package === "karst/catalog")
      tag = { kind: "catalog", tag: name, component: named.export };
    else if (
      named?.kind === "node" &&
      named.occurrence.length === 1 &&
      ComponentDecl.is(named.node)
    ) {
      tag = {
        kind: "project",
        tag: name,
        component: { path: named.path, name: ComponentDecl.name(named.node) },
      };
    }
  }
  const attrs = Element.attrs(node);
  const attributes = attrs.flatMap((attr, at): SourceElementAttributeV1[] => {
    if (!Attr.is(attr)) return [];
    const row = {
      name: Attr.name(attr),
      spreadAfter: attrs.slice(at + 1).some((later) => SpreadAttr.is(later)),
    };
    const literal = literalOf(Attr.value(attr));
    return [
      literal === undefined
        ? { ...row, value: "expression" }
        : literal.kind === "string"
          ? { ...row, value: "string", text: literal.value }
          : literal.kind === "number"
            ? { ...row, value: "number", number: literal.value }
            : { ...row, value: "boolean", boolean: literal.value },
    ];
  });
  const content = Element.content(node);
  const only = content[0];
  const handle = (at: readonly number[]): Required<NfNodeHandleV1> => ({
    kind: "node",
    path,
    id: nodeAtPath(file.nf, at)!.id,
    occurrence: at,
  });
  // A JSX holder's children are its JSX content children, by their stored child slots.
  const parentPath = occurrence.slice(0, -1);
  const parent = nodeAtPath(file.nf, parentPath)!;
  const jsx = (child: NormNode): boolean => Element.is(child) || Fragment.is(child);
  const holderSlots = Element.is(parent)
    ? Element.content(parent).flatMap((child, i) =>
        jsx(child) ? [Element.contentChildSlot(parent, i)] : [],
      )
    : Fragment.is(parent)
      ? Fragment.content(parent).flatMap((child, i) =>
          jsx(child) ? [Fragment.contentChildSlot(parent, i)] : [],
        )
      : undefined;
  const holder: SourceElementHolderV1 =
    holderSlots === undefined
      ? { kind: "other" }
      : {
          kind: Element.is(parent) ? "element" : "fragment",
          parent: handle(parentPath),
          children: holderSlots.map((slot) => handle([...parentPath, slot])),
        };
  // The innermost construct that repeats the element, among the ancestors render scope reads: below its module-level statement.
  let repeating: SourceRepeatingConstructV1 | undefined;
  for (let depth = occurrence.length - 1; depth >= 2 && repeating === undefined; depth -= 1) {
    const at = occurrence.slice(0, depth);
    const construct = nodeAtPath(file.nf, at)!;
    if (runnerAt(resolve, file, at, construct) !== "loop") continue;
    const body = FunctionLike.is(construct) ? FunctionLike.body(construct) : undefined;
    const bodyPath = [...at, FunctionLike.slots.body];
    const returned =
      body === undefined
        ? false
        : samePath(bodyPath, occurrence) ||
          (Block.is(body) &&
            occurrence.length === bodyPath.length + 2 &&
            samePath(bodyPath, occurrence.slice(0, bodyPath.length)) &&
            Return.is(Block.statement(body, occurrence[bodyPath.length]!)) &&
            occurrence.at(-1) === Return.slots.value);
    repeating = { construct: handle(at), itemRoot: returned };
  }
  const instance = input.owned.find(
    (row) => row.path === path && row.index === occurrence[0],
  )?.instance;
  return {
    element: { kind: "node", path, id, occurrence },
    tag,
    attributes,
    spread: attrs.some((attr) => SpreadAttr.is(attr)),
    content:
      only === undefined
        ? { kind: "none" }
        : content.length === 1 && JsxText.is(only)
          ? { kind: "text", text: JsxText.text(only) }
          : { kind: "other" },
    holder,
    ...(repeating === undefined ? {} : { repeating }),
    ...(instance === undefined ? {} : { instance }),
    writable: input.writable(path),
    executor: input.executor,
    renderScope: input.renderScope({ path, occurrence }),
  };
}

/**
 * A literal the inspector edits that a local preview replaces in place: an attribute's string,
 * number or boolean literal value, or the element's sole text child. `path` is the literal node's
 * child-slot path from the module NF root.
 */
export type SourceElementLiteralSlotV1 = Omit<LocalLiteralSlotV1, "moduleId" | "unitId">;

/**
 * The literal slots of the element `element` names in `files`, with its module's NF root id;
 * undefined when the handle names no element there. An element with a spread has none: the spread
 * may supply the value. A text slot needs exactly one text child (content `text`).
 */
export function sourceElementLiteralSlotsV1(
  files: readonly NormFile[],
  element: Required<NfNodeHandleV1>,
):
  | { readonly moduleId: string; readonly slots: readonly SourceElementLiteralSlotV1[] }
  | undefined {
  const { path, id, occurrence } = element;
  const file = files.find((row) => row.path === path);
  const node = file === undefined ? undefined : nodeAtPath(file.nf, occurrence);
  if (file === undefined || node === undefined || node.id !== id || !Element.is(node))
    return undefined;
  const attrs = Element.attrs(node);
  if (attrs.some((attr) => SpreadAttr.is(attr))) return { moduleId: file.nf.id, slots: [] };
  const slots = attrs.flatMap((attr, at): SourceElementLiteralSlotV1[] => {
    if (!Attr.is(attr)) return [];
    const literal = literalOf(Attr.value(attr));
    return literal === undefined
      ? []
      : [
          {
            target: { kind: "attribute", name: Attr.name(attr) },
            kind: literal.kind,
            path: [...occurrence, ...Element.attrPath(node, at), Attr.slots.value],
          },
        ];
  });
  const content = Element.content(node);
  if (content.length === 1 && JsxText.is(content[0]!))
    slots.push({
      target: { kind: "text" },
      kind: "text",
      path: [...occurrence, Element.contentChildSlot(node, 0)],
    });
  return { moduleId: file.nf.id, slots };
}

/**
 * The value facts of the declaration `declaration` names in `files`; undefined when the handle
 * names no `VarDecl` there or the declaration is no value the classifier may edit: not a `const`,
 * an initializer that is neither a literal nor `createSignal(<literal>, …)` whose callee resolves
 * to the `solid-js` export, or a place that is neither module level nor inside a module-level
 * component.
 */
export function sourceDeclarationFactsV1(input: {
  readonly files: readonly NormFile[];
  readonly declaration: Required<NfNodeHandleV1>;
  readonly owned: readonly CatalogOwnedDeclarationV1[];
  readonly writable: (path: string) => boolean;
  /** What runs the module the handle names. */
  readonly executor: ModuleExecutor;
  readonly renderScope: (target: SourceElementSiteV1) => SourceRenderScopeV1;
}): SourceDeclarationFactsV1 | undefined {
  const resolve = resolver(new Map(input.files.map((row) => [row.path, row])));
  const found = valueLiteral(input.files, resolve, input.declaration);
  if (found === undefined) return undefined;
  const { path, id, occurrence } = input.declaration;
  const { form, literal, value, component } = found;
  const scope: SourceDeclarationFactsV1["scope"] =
    component === undefined
      ? { kind: "module" }
      : { kind: "component", component, renderScope: input.renderScope({ path, occurrence }) };
  const instance = input.owned.find(
    (row) => row.path === path && row.index === occurrence[0],
  )?.instance;
  return {
    declaration: { kind: "node", path, id, occurrence },
    form,
    literal,
    value,
    scope,
    reads: bindingReads(input.files, resolve, path, [...occurrence, VarDecl.slots.target]),
    ...(instance === undefined ? {} : { instance }),
    writable: input.writable(path),
    executor: input.executor,
  };
}

/**
 * The literal a value declaration holds, as `sourceDeclarationFactsV1` reads it, without its reads,
 * ownership or render scope. `component`: the module-level component whose body holds it; absent
 * at module level.
 */
export interface SourceValueLiteralV1 {
  readonly form: SourceDeclarationFactsV1["form"];
  readonly literal: Required<NfNodeHandleV1>;
  readonly value: SourceLiteralV1;
  readonly component?: { readonly path: string; readonly name: string };
}

function valueLiteral(
  files: readonly NormFile[],
  resolve: Resolver,
  declaration: Required<NfNodeHandleV1>,
): SourceValueLiteralV1 | undefined {
  const { path, id, occurrence } = declaration;
  const file = files.find((row) => row.path === path);
  const node = file === undefined ? undefined : nodeAtPath(file.nf, occurrence);
  if (
    file === undefined ||
    node === undefined ||
    node.id !== id ||
    !VarDecl.is(node) ||
    VarDecl.declKind(node) !== "const"
  )
    return undefined;
  const { project, cache } = resolve;
  const init = VarDecl.init(node);
  const initPath = [...occurrence, VarDecl.slots.init];
  let form: SourceDeclarationFactsV1["form"] = "const";
  let literalPath = initPath;
  if (init !== undefined && Call.is(init) && Call.argCount(init) > 0) {
    // A named import under any local name, or a member of a namespace import.
    if (
      !referencesPackageExportV1(
        project,
        path,
        [...initPath, Call.slots.callee],
        "solid-js",
        "createSignal",
        { cache },
      )
    )
      return undefined;
    form = "signal";
    literalPath = [...initPath, Call.argSlot(init, 0)];
  } else if (!Ident.is(VarDecl.target(node))) return undefined;
  const literal = nodeAtPath(file.nf, literalPath);
  const value = literal === undefined ? undefined : literalOf(literal);
  if (literal === undefined || value === undefined) return undefined;
  const handle = { kind: "node" as const, path, id: literal.id, occurrence: literalPath };
  if (occurrence.length === 1) return { form, literal: handle, value };
  const statement = moduleCodeStatementsV1(file.nf)[occurrence[0]!];
  return statement !== undefined && ComponentDecl.is(statement)
    ? { form, literal: handle, value, component: { path, name: ComponentDecl.name(statement) } }
    : undefined;
}

/**
 * The value literal reader of `files`, one name resolution for every call: the literal of the
 * declaration a handle names, or undefined where `sourceDeclarationFactsV1` gives none.
 */
export function sourceValueLiteralsV1(
  files: readonly NormFile[],
): (declaration: Required<NfNodeHandleV1>) => SourceValueLiteralV1 | undefined {
  const resolve = resolver(new Map(files.map((row) => [row.path, row])));
  return (declaration) => valueLiteral(files, resolve, declaration);
}

/**
 * A place KST_EDIT_SCOPE_AMBIGUOUS reads for an `nf-edit`, with what renders there. `target`: the edited element's
 * place (a move's source). `destination`: where a moved element renders after the batch. `value`:
 * the expression an `expression.replace` edits, which a module-level declaration holds (`module`:
 * every importer may read it) or which is evaluated as often as an element at its place renders.
 */
export interface SourceEditPlaceV1 {
  readonly role: "target" | "destination" | "value";
  readonly path: string;
  readonly scope:
    | SourceRenderScopeV1
    | { readonly scope: "module"; readonly reason: "module-level" };
}

/** Where the expression at `target` of `files` is read for KST_EDIT_SCOPE_AMBIGUOUS: `module` in a module-level declaration, else its render scope. */
export function sourceValuePlaceV1(
  files: readonly NormFile[],
  target: SourceElementSiteV1,
  renderScope: (target: SourceElementSiteV1) => SourceRenderScopeV1,
): SourceEditPlaceV1 {
  const statement = moduleCodeStatementsV1(files.find((file) => file.path === target.path)!.nf)[
    target.occurrence[0]!
  ];
  return {
    role: "value",
    path: target.path,
    scope:
      statement !== undefined && VarDecl.is(statement)
        ? { scope: "module", reason: "module-level" }
        : renderScope(target),
  };
}

/**
 * The places of an `nf-edit`'s target on `files`, its basis (KST_EDIT_SCOPE_AMBIGUOUS): an element operation's or
 * `jsx.remove`'s element, a move's source place (its destination is read after the batch, where
 * the element is), and an `expression.replace`'s expression. A collection edit has none.
 */
function sourceNfEditPlacesV1(
  files: readonly NormFile[],
  edit: SourceTargetNfEditV1,
  renderScope: (target: SourceElementSiteV1) => SourceRenderScopeV1,
): readonly SourceEditPlaceV1[] {
  const first = edit.operations[0]!;
  if (first.kind === "collection.field.add") return [];
  const { path, occurrence } = first.target;
  return [
    first.kind === "expression.replace"
      ? sourceValuePlaceV1(files, first.target, renderScope)
      : { role: "target", path, scope: renderScope({ path, occurrence }) },
  ];
}

/**
 * How an edit touches the node at one handle, for KST_EDIT_INSIDE_TEMPLATE_INSTANCE's mount references: `node` changes the
 * node itself; `subtree` takes the node with everything in it (removed, moved or replaced); a
 * `position` only marks where a moved element goes; `attribute` and `content` replace one
 * attribute's value or the children of the element (`name` names the attribute, `sent` the
 * `jsx.property.set` or `jsx.property.remove` that names it).
 */
export type SourceInstanceTouchV1 =
  | { readonly kind: "node" | "subtree" | "position" | "content" }
  | { readonly kind: "attribute"; readonly name: string; readonly sent?: "set" | "remove" };

/** A module-level statement of a basis NF: its module and its statement index. */
export interface SourceStatementSiteV1 {
  readonly path: string;
  readonly statement: number;
}

/** The module-level statement the element at `at` of `file` names by its tag; a member tag names none. */
function tagStatement(
  resolve: Resolver,
  file: NormFile,
  at: readonly number[],
): SourceStatementSiteV1 | undefined {
  const node = nodeAtPath(file.nf, at);
  const tag = node !== undefined && Element.is(node) ? Element.tag(node) : undefined;
  const named =
    tag === undefined || !bindingTag(tag) || tag.includes(".")
      ? undefined
      : resolve.name(file, at, tag);
  return named?.kind === "node" && named.occurrence.length === 1
    ? { path: named.path, statement: named.occurrence[0]! }
    : undefined;
}

/**
 * What the element `element` names refers to, beside its facts: `mount`, the template instance
 * whose owned declaration the element, or else the innermost element around it, references by its
 * tag (KST_EDIT_INSIDE_TEMPLATE_INSTANCE's `reference` rule, `sourceInstanceGuardV1`), so a node edit of the element refuses
 * KST_EDIT_INSIDE_TEMPLATE_INSTANCE `reference`; `definition`, the module-level statement its own tag names. The handle
 * names an element of `files`.
 */
export function sourceElementReferencesV1(input: {
  readonly files: readonly NormFile[];
  readonly element: Required<NfNodeHandleV1>;
  readonly owned: readonly CatalogOwnedDeclarationV1[];
}): { readonly mount?: string; readonly definition?: SourceStatementSiteV1 } {
  const { path, occurrence } = input.element;
  const byPath = new Map(input.files.map((row) => [row.path, row]));
  const file = byPath.get(path)!;
  const resolve = resolver(byPath);
  const definition = tagStatement(resolve, file, occurrence);
  let mount: string | undefined;
  for (
    let depth = occurrence.length;
    depth > 0 && mount === undefined && input.owned.length > 0;
    depth -= 1
  ) {
    const named =
      depth === occurrence.length
        ? definition
        : tagStatement(resolve, file, occurrence.slice(0, depth));
    mount =
      named === undefined
        ? undefined
        : input.owned.find((row) => row.path === named.path && row.index === named.statement)
            ?.instance;
  }
  return {
    ...(mount === undefined ? {} : { mount }),
    ...(definition === undefined ? {} : { definition }),
  };
}

/**
 * KST_EDIT_INSIDE_TEMPLATE_INSTANCE's site rule over the basis `files`, one name
 * resolution for every site it is asked about. A site refuses when it lies in a declaration a
 * template instance owns (`reason` `inside`), whose message then lists the owning template's slots
 * and the update that sets them (`insideSlotStepsV1`); or it lies in the JSX reference to a declaration one
 * owns (the element itself, its attributes or its children), which an update of the instance
 * rewrites (`reference`); or the code the edit removes, moves or replaces holds such a reference
 * (`holds`). A `position` may be the reference itself. Only the site's module and occurrence are read.
 */
export function sourceInstanceGuardV1(
  files: readonly NormFile[],
  owned: readonly CatalogOwnedDeclarationV1[],
): (site: SourceElementSiteV1, touch: SourceInstanceTouchV1) => Diagnostic | undefined {
  const byPath = new Map(files.map((row) => [row.path, row]));
  let resolve: Resolver | undefined;
  const refusal = (
    row: CatalogOwnedDeclarationV1,
    what: string,
    reason: "reference" | "holds",
  ): Diagnostic => ({
    code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
    fault: "user",
    message: `${what} template instance ${row.instance} (${row.name} in ${row.path}); an update of the instance rewrites its attributes and children. Change a slot of the instance, or detach it first.`,
    repair: {
      id: "edit-template-instance",
      params: { instance: row.instance, path: row.path, name: row.name, reason },
    },
  });
  return ({ path, occurrence }, touch) => {
    const owner = owned.find((row) => row.path === path && row.index === occurrence[0]);
    if (owner !== undefined) {
      const steps = insideSlotStepsV1({
        files,
        owned,
        ...owner,
        ...(touch.kind === "attribute" && touch.sent !== undefined
          ? { property: { name: touch.name, sent: touch.sent } }
          : {}),
      });
      return {
        code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
        fault: "user",
        message: `The edit names code inside template instance ${owner.instance} (${owner.name} in ${path}); element operations and refactors are refused in instance code.${
          steps === undefined
            ? ` Make the change as a source edit of ${path}. ${insideSourceEditV1(owner.instance)}`
            : `\n${steps.text}`
        }`,
        repair: {
          id: "edit-template-instance",
          params: {
            instance: owner.instance,
            path,
            name: owner.name,
            reason: "inside",
            ...steps?.params,
          },
        },
      };
    }
    const file = byPath.get(path);
    if (file === undefined || owned.length === 0) return undefined;
    resolve ??= resolver(byPath);
    const names = resolve;
    /** The owned declaration the element at `at` references by its tag. */
    const mounted = (at: readonly number[]): CatalogOwnedDeclarationV1 | undefined => {
      const named = tagStatement(names, file, at);
      return named === undefined
        ? undefined
        : owned.find((row) => row.path === named.path && row.index === named.statement);
    };
    // The site's own element, then the elements around it, innermost first.
    for (
      let depth = touch.kind === "position" ? occurrence.length - 1 : occurrence.length;
      depth > 0;
      depth -= 1
    ) {
      const row = mounted(occurrence.slice(0, depth));
      if (row !== undefined)
        return refusal(
          row,
          depth === occurrence.length
            ? "The element is the reference to"
            : "The edit names code inside the reference to",
          "reference",
        );
    }
    if (touch.kind === "node" || touch.kind === "position") return undefined;
    // The code the edit takes away: the node's whole subtree, one attribute's value, or the element's children.
    const node = nodeAtPath(file.nf, occurrence)!;
    const roots =
      touch.kind === "subtree"
        ? [occurrence]
        : !Element.is(node)
          ? []
          : touch.kind === "content"
            ? Array.from({ length: Element.contentChildCount(node) }, (_, i) => [
                ...occurrence,
                Element.contentChildSlot(node, i),
              ])
            : Element.attrs(node).flatMap((attr, at) =>
                Attr.is(attr) && touch.kind === "attribute" && Attr.name(attr) === touch.name
                  ? [[...occurrence, Element.slots.attrList, at]]
                  : [],
              );
    const within = (at: readonly number[]): CatalogOwnedDeclarationV1 | undefined => {
      const row = mounted(at);
      if (row !== undefined) return row;
      const held = nodeAtPath(file.nf, at)!;
      for (let slot = 0; slot < childCount(held); slot += 1) {
        const found = within([...at, slot]);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    for (const root of roots) {
      const row = within(root);
      if (row !== undefined)
        return refusal(
          row,
          "The code the edit removes, moves or replaces holds the reference to",
          "holds",
        );
    }
    return undefined;
  };
}

/**
 * The refusal an `nf-edit` owes beside the executor's own, or undefined. The executor has accepted
 * the edit, so its handles name nodes of the basis `files`, and its one collection a declaration
 * of the named module.
 *
 * A node edit refuses KST_EDIT_INSIDE_TEMPLATE_INSTANCE for every handle an operation touches that lies inside a
 * template instance (a move's target, destination parent and sibling), and for its target or a
 * move's destination parent that is the JSX reference to a declaration one owns; a sibling only
 * marks a position. Then KST_EDIT_SCOPE_AMBIGUOUS: the edit does not say `scope: "all"` and one of
 * its places is not proven to render once: the basis places `sourceNfEditPlacesV1` reads with
 * `renderScope`, and `placed`, which the caller read after the batch (a move's destination; a
 * change set's targets). Without `renderScope`, only `placed` are read. One `scope: "all"` covers
 * every place. A collection edit: a template instance owns the declaration,
 * as its root or a member (KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE).
 */
export function sourceNfEditGuardV1(input: {
  readonly files: readonly NormFile[];
  readonly edit: SourceTargetNfEditV1;
  readonly owned: readonly CatalogOwnedDeclarationV1[];
  readonly renderScope?: (target: SourceElementSiteV1) => SourceRenderScopeV1;
  readonly placed?: readonly SourceEditPlaceV1[];
}): Diagnostic | undefined {
  const first = input.edit.operations[0]!;
  if (first.kind === "collection.field.add") {
    const {
      module: { path },
      collection,
    } = first;
    // A module's statements start at child 0: a statement's list index is the index an owned declaration carries.
    const file = input.files.find((row) => row.path === path);
    const index =
      file === undefined
        ? -1
        : moduleCodeStatementsV1(file.nf).findIndex((statement) => {
            const call = VarDecl.is(statement)
              ? VarDecl.init(statement)
              : ExprStmt.is(statement)
                ? ExprStmt.expression(statement)
                : undefined;
            const name =
              call !== undefined && CollectionDecl.is(call) ? CollectionDecl.name(call) : undefined;
            return name !== undefined && StrLit.is(name) && StrLit.value(name) === collection;
          });
    const owner = input.owned.find((row) => row.path === path && row.index === index);
    return owner === undefined
      ? undefined
      : {
          code: "KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE",
          fault: "user",
          message:
            `Collection ${collection} is declared by template instance ${owner.instance} (${owner.name} in ${path}); an nf-edit field add is refused in instance code. ` +
            "Send it as an application_write collection.field.add entry instead: it adds the field through the instance's update (its fields slot, or a fill that adds the field) or the fields parameter of the assembly that owns it. " +
            `If none of these adds the field, make the change as a source edit of ${path}. It saves, and a later update of ${owner.instance} keeps it; ` +
            "an update that changes the same code refuses and names it. Detach the instance only to end its catalog updates for good.",
          repair: {
            id: "edit-template-instance",
            params: { instance: owner.instance, path, name: owner.name, collection },
          },
        };
  }
  // Element operations share one target; each names what it replaces.
  const handles = input.edit.operations.flatMap(
    (operation): (readonly [Required<NfNodeHandleV1>, SourceInstanceTouchV1])[] =>
      operation.kind === "collection.field.add"
        ? []
        : [
            [
              operation.target,
              operation.kind === "jsx.remove" ||
              operation.kind === "jsx.move" ||
              operation.kind === "expression.replace"
                ? { kind: "subtree" }
                : operation.kind === "jsx.content.set"
                  ? { kind: "content" }
                  : {
                      kind: "attribute",
                      name: operation.name,
                      sent: operation.kind === "jsx.property.set" ? "set" : "remove",
                    },
            ],
          ],
  );
  if (first.kind === "jsx.move") {
    handles.push([first.parent, { kind: "node" }]);
    if (first.placement.kind === "before" || first.placement.kind === "after")
      handles.push([first.placement.sibling, { kind: "position" }]);
  }
  const site = sourceInstanceGuardV1(input.files, input.owned);
  for (const [handle, touch] of handles) {
    const refused = site(handle, touch);
    if (refused !== undefined) return refused;
  }
  if (input.edit.scope === "all") return undefined;
  const places = [
    ...(input.renderScope === undefined
      ? []
      : sourceNfEditPlacesV1(input.files, input.edit, input.renderScope)),
    ...(input.placed ?? []),
  ];
  const place = places.find((row) => row.scope.scope !== "once");
  if (place === undefined || place.scope.scope === "once") return undefined;
  const {
    path,
    scope: { scope, reason },
  } = place;
  const what =
    place.role === "target"
      ? `The element in ${path} is not proven to render once (${scope}: ${reason}), so the edit may change every place it appears`
      : place.role === "destination"
        ? `The place the element moves to in ${path} is not proven to render once (${scope}: ${reason}), so it may appear in every one of them`
        : scope === "module"
          ? `The value in ${path} is declared at module level, so the edit changes every place that reads it`
          : `The value in ${path} is not proven to be evaluated once (${scope}: ${reason}), so the edit may change every place it is used`;
  return {
    code: "KST_EDIT_SCOPE_AMBIGUOUS",
    fault: "user",
    message: `${what}; submit it with scope "all" once the user agrees, or leave it`,
    repair: { id: "confirm-element-edit-scope", params: { path, scope, reason } },
  };
}

/**
 * KST_EDIT_INSIDE_TEMPLATE_INSTANCE for the declarations an applied batch carried along with moved code: a
 * `jsx.move` to another module moves each unexported module declaration of its source that only
 * the moved code reads, and exports the others it reads. Either change rewrites a declaration a
 * template instance may own, which the edit's handles do not name (`reason` `carried`); and a
 * moved declaration that holds the JSX reference to a declaration an instance owns takes that
 * reference along, as a moved element does (`holds`). `files` is the basis the operations' `results` were applied to.
 */
export function sourceMovedDeclarationGuardV1(input: {
  readonly files: readonly NormFile[];
  readonly owned: readonly CatalogOwnedDeclarationV1[];
  readonly results: readonly NfOperationResultV1[];
}): Diagnostic | undefined {
  const site = sourceInstanceGuardV1(input.files, input.owned);
  for (const { name, change, from, to } of input.results.flatMap(
    (result) => result.declarations ?? [],
  )) {
    const file = input.files.find((row) => row.path === from);
    const index = file === undefined ? undefined : moduleBindingsV1(file.nf).get(name)?.binder[0];
    const owner = input.owned.find((row) => row.path === from && row.index === index);
    if (owner !== undefined) {
      return {
        code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
        fault: "user",
        message:
          `The moved code reads ${name} of template instance ${owner.instance} (${owner.name} in ${from}), which the move would ${change === "moved" ? `move to ${to}` : "export"}; ` +
          "element operations and refactors are refused in instance code. Change a slot of the instance, or detach it first.",
        repair: {
          id: "edit-template-instance",
          params: { instance: owner.instance, path: from, name: owner.name, reason: "carried" },
        },
      };
    }
    if (change !== "moved" || file === undefined || index === undefined) continue;
    const held = site({ path: from, occurrence: [index] }, { kind: "subtree" });
    if (held !== undefined) return held;
  }
  return undefined;
}

/**
 * The module-scope bindings a `rename` renames, by basis module and name:
 * the name `binding` picks, or the one name the target's
 * module-level declaration binds. None for a `parameter` or `prop` rename, a component-local
 * target, or a target the basis does not hold as one declaration of one name, which the executor
 * refuses itself.
 */
export function sourceRenamedModuleBindingsV1(
  files: readonly NormFile[],
  operation: Extract<NfRefactorOperationV1, { readonly kind: "rename" }>,
): readonly { readonly path: string; readonly name: string }[] {
  if (operation.parameter !== undefined || operation.prop !== undefined) return [];
  const { path, id, occurrence } = operation.target;
  const file = files.find((row) => row.path === path);
  if (file === undefined) return [];
  const index =
    occurrence === undefined
      ? moduleCodeStatementsV1(file.nf).findIndex((statement) => statement.id === id)
      : occurrence.length === 1 && nodeAtPath(file.nf, occurrence)?.id === id
        ? occurrence[0]!
        : -1;
  if (index < 0) return [];
  const names = [...moduleBindingsV1(file.nf).values()]
    .filter((binding) => binding.kind !== "import" && binding.binder[0] === index)
    .map((binding) => binding.name);
  const renamed =
    operation.binding === undefined
      ? names.length === 1
        ? names
        : []
      : names.filter((name) => name === operation.binding);
  return renamed.map((name) => ({ path, name }));
}

/**
 * KST_SOURCE_OPERATION_INAPPLICABLE `record-reference`: a catalog record names
 * one of `bindings` by module path and name (`catalogRecordNamesV1`), and the operation would
 * rename it or move it to another module, so the record would name a binding that is gone.
 * Records are not carried through a refactor. `sites` lists each naming row, capped at
 * `NF_REFUSAL_SITE_CAP`; `siteCount` gives the total. `index` is the refusing request entry.
 */
export function sourceRecordReferenceRefusalV1(input: {
  readonly names: readonly CatalogRecordNameV1[];
  readonly bindings: readonly { readonly path: string; readonly name: string }[];
  readonly index: number;
  readonly operation: NfRefactorOperationV1["kind"];
}): Diagnostic | undefined {
  const hits = input.names.filter((row) =>
    input.bindings.some(
      (binding) => binding.path === row.binding.path && binding.name === row.binding.name,
    ),
  );
  const first = hits[0];
  if (first === undefined) return undefined;
  const detach = first.record === "instance" ? "instance.detach" : "assembly.detach";
  const detail =
    `The ${first.record} record ${first.id} (${first.path}${first.line === 0 ? "" : `:${first.line}`}, ${first.field}) names ${first.binding.name} of ` +
    `${first.binding.path}, which the ${input.operation} ${input.operation === "rename" ? "renames" : "moves to another module"}` +
    `${hits.length > 1 ? `; ${hits.length - 1} more record field(s) are listed in sites` : ""}. A record is not carried through the ${input.operation}: ` +
    `detach the record first (application_write ${detach}), or keep the name`;
  return {
    code: "KST_SOURCE_OPERATION_INAPPLICABLE",
    fault: "user",
    message: detail,
    repair: {
      id: "fix-source-operation",
      params: {
        index: input.index,
        operation: input.operation,
        reason: "record-reference",
        detail,
        sites: hits
          .slice(0, NF_REFUSAL_SITE_CAP)
          .map(({ path, line, record, id, field }) => ({ path, line, record, id, field })),
        siteCount: hits.length,
      },
    },
  };
}

/**
 * KST_EDIT_OPERATION_REFUSED `reserved-export` for a component an applied batch exports to serve moved code,
 * for a caller whose modules publish every exported component as an entry: in a program
 * each is a client entry (`client:<path>#<name>`, KST_PROGRAM_CLIENT_ENTRY_INVALID), so the export would add one. A moved
 * declaration stays unexported. `files` is the basis the operations' `results` were applied to.
 */
export function sourceExportedComponentRefusalV1(input: {
  readonly files: readonly NormFile[];
  readonly results: readonly NfOperationResultV1[];
}): Diagnostic | undefined {
  for (const { name, change, from } of input.results.flatMap(
    (result) => result.declarations ?? [],
  )) {
    const file = input.files.find((row) => row.path === from);
    const index = file === undefined ? undefined : moduleBindingsV1(file.nf).get(name)?.binder[0];
    const statement = index === undefined ? undefined : nodeAtPath(file!.nf, [index]);
    if (change !== "exported" || statement === undefined || !ComponentDecl.is(statement)) continue;
    const detail = `exporting component ${name} from ${from} for the moved code would add the client entry client:${from}#${name}; move the code that reads it with it, or leave the move`;
    return {
      code: "KST_EDIT_OPERATION_REFUSED",
      fault: "user",
      message: detail,
      repair: { id: "fix-nf-operation", params: { reason: "reserved-export", path: from } },
    };
  }
  return undefined;
}

/** A declaration that no identifier, JSX tag or type query reads any more. */
export interface SourceUnreferencedDeclarationV1 {
  readonly path: string;
  /** The module-level component whose body declares it; absent for a module-level declaration. */
  readonly component?: string;
  /** The names the statement declares, in source order. */
  readonly names: readonly string[];
}

/**
 * The declarations an `nf-edit`'s operations leave unread between `before` and `after` (for
 * remove's result), each a statement that declares
 * names (`const`/`let`, a function or component declaration) some identifier, JSX tag or
 * `typeof` type query of its module reads in `before` and none in `after`:
 * - a statement of the body block of a module-level component an operation edits. A component is
 *   matched by module and name, its statements by place: element and value operations change no
 *   statement of a body;
 * - an unexported module-level statement of a module an operation edits, matched by name: a
 *   move to another module may carry a declaration away (then it is no longer this module's) or
 *   export it. An exported declaration may be read by any module, so it is never reported.
 */
export function sourceUnreferencedDeclarationsV1(input: {
  readonly before: readonly NormFile[];
  readonly after: readonly NormFile[];
  readonly operations: readonly SourceTargetNfEditOperationV1[];
}): readonly SourceUnreferencedDeclarationV1[] {
  const components = new Map<string, { readonly path: string; readonly name: string }>();
  const modules = new Set<string>();
  for (const operation of input.operations) {
    if (operation.kind === "collection.field.add") continue;
    const { path, occurrence } = operation.target;
    modules.add(path);
    if (operation.kind === "jsx.move") modules.add(operation.parent.path);
    const statement = moduleCodeStatementsV1(input.before.find((file) => file.path === path)!.nf)[
      occurrence[0]!
    ];
    if (statement !== undefined && ComponentDecl.is(statement))
      components.set(`${path}\0${ComponentDecl.name(statement)}`, {
        path,
        name: ComponentDecl.name(statement),
      });
  }
  /**
   * Each read in `file` of a binding that is no import, with the binding: an identifier other than
   * its binder or a JSX tag, which the runtime walk visits; and a `typeof` type query, which sits
   * in a type and is resolved at its own place.
   */
  const eachRead = (file: NormFile, read: (binding: BindingV1) => void): void => {
    const cache = resolutionCacheV1();
    walkBindingsV1(
      file.nf,
      (node, at, chain) => {
        const name = Ident.is(node)
          ? Ident.name(node)
          : Element.is(node) && bindingTag(Element.tag(node))
            ? Element.tag(node).split(".")[0]
            : undefined;
        const binding = name === undefined ? undefined : chain.lookup(name);
        if (
          binding !== undefined &&
          binding.kind !== "import" &&
          !(Ident.is(node) && samePath(bindingPathV1(binding), at))
        )
          read(binding);
      },
      moduleBindingsV1(file.nf),
      cache.scopes,
    );
    const queries = (node: NormNode, at: readonly number[]): void => {
      if (TypeQuery.is(node) && TypeQuery.segmentCount(node) > 0) {
        const binding = scopeChainAtV1(file.nf, at, moduleBindingsV1(file.nf), cache.scopes).lookup(
          TypeQuery.segment(node, 0),
        );
        if (binding !== undefined && binding.kind !== "import") read(binding);
      }
      forEachChild(node, (child, index) => queries(child, [...at, index]));
    };
    queries(file.nf, []);
  };
  const declared = (statement: NormNode): readonly string[] => {
    const declarations = VarDecl.is(statement)
      ? [statement]
      : VarDeclList.is(statement)
        ? VarDeclList.declarations(statement)
        : [];
    return FuncDecl.is(statement)
      ? [FuncDecl.name(statement)]
      : ComponentDecl.is(statement)
        ? [ComponentDecl.name(statement)]
        : declarations.flatMap((declaration) =>
            bindingNames(VarDecl.target(declaration) as NormNode),
          );
  };
  /** Per body statement of the component, how many reads name a binding it declares in the block. */
  const reads = (
    files: readonly NormFile[],
    path: string,
    name: string,
  ):
    | {
        readonly body: NormNode & { readonly kind: "Block" };
        readonly counts: ReadonlyMap<number, number>;
      }
    | undefined => {
    const file = files.find((row) => row.path === path);
    const index =
      file === undefined
        ? -1
        : moduleCodeStatementsV1(file.nf).findIndex(
            (node) => ComponentDecl.is(node) && ComponentDecl.name(node) === name,
          );
    const statement = index < 0 ? undefined : moduleCodeStatementsV1(file!.nf)[index]!;
    const body =
      statement === undefined || !ComponentDecl.is(statement)
        ? undefined
        : ComponentDecl.body(statement);
    if (body === undefined || !Block.is(body)) return undefined;
    const bodyPath = [index, ComponentDecl.slots.body];
    const counts = new Map<number, number>();
    eachRead(file!, (binding) => {
      if (samePath(binding.scope, bodyPath))
        counts.set(binding.binder[0]!, (counts.get(binding.binder[0]!) ?? 0) + 1);
    });
    return { body, counts };
  };
  /** Per unexported module-level name of the module, how many reads name it; undefined without the module. */
  const moduleReads = (
    files: readonly NormFile[],
    path: string,
  ):
    | { readonly names: ReadonlyMap<string, number>; readonly statements: readonly NormNode[] }
    | undefined => {
    const file = files.find((row) => row.path === path);
    if (file === undefined) return undefined;
    const statements = moduleCodeStatementsV1(file.nf);
    const names = new Map<string, number>(
      statements.flatMap((statement) =>
        statement.exported === true || statement.defaultExport === true
          ? []
          : declared(statement).map((name) => [name, 0] as const),
      ),
    );
    eachRead(file, (binding) => {
      if (binding.scope.length === 0 && names.has(binding.name))
        names.set(binding.name, names.get(binding.name)! + 1);
    });
    return { names, statements };
  };
  const unread: SourceUnreferencedDeclarationV1[] = [];
  for (const { path, name } of components.values()) {
    const was = reads(input.before, path, name);
    const now = reads(input.after, path, name);
    if (was === undefined || now === undefined) continue;
    Block.statements(was.body).forEach((statement, index) => {
      if ((was.counts.get(index) ?? 0) === 0 || (now.counts.get(index) ?? 0) > 0) return;
      const names = declared(statement);
      if (names.length > 0) unread.push({ path, component: name, names });
    });
  }
  for (const path of modules) {
    const was = moduleReads(input.before, path);
    const now = moduleReads(input.after, path);
    if (was === undefined || now === undefined) continue;
    for (const statement of was.statements) {
      const names =
        statement.exported === true || statement.defaultExport === true ? [] : declared(statement);
      // Read before; still this module's unexported declaration, and read by nothing, after.
      if (
        names.some((name) => was.names.get(name)! > 0) &&
        names.every((name) => now.names.get(name) === 0)
      )
        unread.push({ path, names });
    }
  }
  return unread;
}

/** What render scopes read: the basis NF, its target, and the serving session's catalog values (KST_EDIT_SCOPE_AMBIGUOUS). */
export interface RenderScopeBasisV1 {
  readonly retained: ProgramNfSourceV1;
  /** A project, with its configured entry module and accepted routing, or a program. */
  readonly target:
    | {
        readonly kind: "project";
        readonly entryModule: string;
        readonly routing?: RoutingConfigurationV1;
      }
    | { readonly kind: "program"; readonly programId: ProgramId };
  readonly catalogValues: () => SessionCatalogValuesV1;
}

/**
 * The render scopes of `files`, the basis or a candidate of it (`sourceRenderScopesV1`), derived
 * on first use. The entry is the default-exported component of a project's entry module, or of a
 * program's own modules, whose exported components are mounted from outside; under file
 * pages, the page files the manifest mounts are route pages.
 */
export function basisRenderScopesV1(
  basis: RenderScopeBasisV1,
  files: readonly NormFile[] = basis.retained.normalized.files,
): (target: SourceElementSiteV1) => SourceRenderScopeV1 {
  let scopes: ReturnType<typeof sourceRenderScopesV1> | undefined;
  return (target) => {
    if (scopes === undefined) {
      const { target: owner } = basis;
      const program = new Set(
        owner.kind === "project" ? [] : basis.retained.modules.map((module) => module.path),
      );
      const entry = sourceEntryComponentV1(
        files,
        owner.kind === "project"
          ? (path) => path === owner.entryModule
          : (path) => program.has(path),
      );
      const routing = owner.kind === "project" ? owner.routing : undefined;
      scopes = sourceRenderScopesV1({
        files,
        ...(entry === undefined ? {} : { entry }),
        catalogValues: basis.catalogValues(),
        ...(owner.kind === "project" ? {} : { mountable: (path: string) => program.has(path) }),
        ...(routing?.pages === "files"
          ? { routePages: new Set(nfFileRoutePageRowsV1(files, routing).map((row) => row.file)) }
          : {}),
      });
    }
    return scopes(target);
  };
}

/**
 * Where an operation's first node is in the final candidate: the node ref the executor reports for
 * it (its module, content id and occurrence), which follows the node through every later operation
 * of the batch. Undefined: the batch left no such node (it was removed, or replaced by a later
 * operation).
 */
export function sourceFinalSiteV1(
  result: NfOperationResultV1,
): Required<NfNodeHandleV1> | undefined {
  const ref = result.refs?.find((row) => row.kind === "node");
  if (ref === undefined) return undefined;
  if (ref.kind !== "node" || ref.occurrence === undefined)
    throw new TypeError("The executor reports a node ref's occurrence");
  return { kind: "node", path: ref.path, id: ref.id, occurrence: ref.occurrence };
}

/**
 * The edit guard's refusal and the refusals of what its batch carried along (KST_EDIT_INSIDE_TEMPLATE_INSTANCE, then a
 * program client entry's KST_EDIT_OPERATION_REFUSED), in this order: the edit's own nodes (KST_EDIT_INSIDE_TEMPLATE_INSTANCE), what the
 * batch carried, then render scope (KST_EDIT_SCOPE_AMBIGUOUS).
 */
export function sourceOwnershipFirstV1(
  own: Diagnostic | undefined,
  carried: Diagnostic | undefined,
): Diagnostic | undefined {
  return own?.code === "KST_EDIT_INSIDE_TEMPLATE_INSTANCE" ? own : (carried ?? own);
}
