/**
 * Placement of a filled template: the NF
 * operation batch for `applyNfOperationsV1`. Batches create modules and declarations, ensure
 * imports, and insert JSX, create a route or wrap the routes in a layout.
 *
 * A `jsx` placement given an instance module (`filledTemplateInstanceModuleV1`) writes the
 * declarations to that new module, the root exported by name, and imports the root into the
 * mount module; without one they go to the start of the mount module.
 *
 * The declaration operand keeps the fill's trust: it is re-issued with the requested export flag
 * only when the fill's own operand is a host-issued trusted operand, so a fabricated
 * `FilledTemplate` cannot obtain trust here. The `<Name />` root of a JSX insertion is built here
 * and is trusted under the same condition.
 *
 * A `module` placement of a non-component declaration (for example a `const` or `function`
 * template) exports it by name: only a component is a module's default export here.
 */
import {
  forEachRuntimeChild,
  importTargetSpecifier,
  makeNode,
  mapChildren,
  nodeAtPath,
  type NormNode,
} from "@karst/nf-core";
import {
  Attr,
  Element,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  Block,
  ImportDecl,
  NamespaceImportDecl,
  Return,
  TypeAnn,
} from "@karst/nf-core/nodes";

import type { NormFile } from "../project";
import type {
  NfFragmentNodeV1,
  NfJsxContainerV1,
  NfJsxPlacementV1,
  NfOperandV1,
  NfOperationV1,
  NfPlacementV1,
  NfRouteRefV1,
} from "../nf-operations/types";
import { declaredNames, namesBoundAnywhere, referenceSites } from "../nf-operations/scope";
import { isDirectiveStatement, statementsOf, withExportFlags } from "../nf-operations/tree";
import { isTrustedNfOperandV1, issueTrustedNfOperandV1 } from "../nf-operations/trusted";
import { TemplateFillRequestError, type FilledTemplate, type TemplateFillImport } from "./fill";
import { templateTypeFacts } from "./type-facts";
import { freeModuleStemV1 } from "./module-stem";

/** Slice a completed fill without granting authority to a fabricated fill. */
export function filledTemplateMemberOperandV1(
  fill: FilledTemplate,
  index: number,
  flags?: { readonly exported?: true; readonly defaultExport?: true },
): NfOperandV1 {
  if (typeof fill.operand === "string")
    throw new TemplateFillRequestError("a filled template needs structural operands");
  const source = fill.operand.nodes[index];
  if (source === undefined) throw new TemplateFillRequestError("filled member is absent");
  const node = flags === undefined ? source : withExportFlags(source, flags);
  return isTrustedNfOperandV1(fill.operand)
    ? issueTrustedNfOperandV1([node])
    : { kind: "nf", nodes: [node] };
}

/** Preserve the existing mount while changing only attributes owned by the fill boundary. */
export function filledTemplateRootMountOperandV1(
  fill: FilledTemplate,
  mount: NormFile["nf"],
  previousPropNames: ReadonlySet<string>,
): NfOperandV1 {
  if (!Element.is(mount)) throw new TemplateFillRequestError("the root mount must be an element");
  const names = new Set([...previousPropNames, ...fill.props.map((prop) => prop.name)]);
  const kept = Element.attrs(mount).filter((attr) => !Attr.is(attr) || !names.has(Attr.name(attr)));
  const children = mapChildren(mount, (child, index) =>
    index === Element.slots.attrList
      ? makeNode(
          "AttrList",
          [],
          [...kept, ...fill.props.map((prop) => makeNode("Attr", [prop.name], [prop.value]))],
        )
      : child,
  );
  const node = { kind: "Element" as const, atoms: [Element.tag(mount)], children };
  return isTrustedNfOperandV1(fill.operand)
    ? issueTrustedNfOperandV1([node])
    : { kind: "nf", nodes: [node] };
}

export type FilledTemplatePlacement =
  /**
   * A new module whose component is a route. The host sets `layout` for a layout template, which
   * wraps the top-level routes (`route.layout`) and takes no path, and `link` for a page. With
   * `existing`, the module already exists and the component is declared at its start instead (a
   * blueprint page part turned back on whose page module survived). `record`
   * is a record page's collection, which `route.create` writes as `info.record`; `list` a
   * list page's, written as `info.list`.
   */
  | {
      readonly kind: "route";
      readonly path: string;
      readonly routePath?: string;
      readonly parent?: NfRouteRefV1;
      readonly derived?: boolean;
      /** Refuses a taken route path, naming a free one, instead of numbering it (`route.create`). */
      readonly taken?: "refuse";
      readonly export?: "named";
      readonly layout?: boolean;
      readonly link?: { readonly label?: string };
      readonly existing?: true;
      readonly record?: string;
      readonly list?: string;
      /** A page shell component of this name is the route's component (`pageShellV1`). */
      readonly shell?: string;
    }
  /**
   * A new module holding the filled declaration. With `info`, the module is a page file: it also
   * declares `export const route = { info }` (a record page's `record`, a list page's `list`).
   * With `shell`, the module's export is a page shell component of that name (`pageShellV1`).
   */
  | {
      readonly kind: "module";
      readonly path: string;
      readonly export?: "default" | "named" | "none";
      readonly info?: { readonly record?: string; readonly list?: string };
      readonly shell?: string;
    }
  /** The filled declaration in an existing module (default placement: start). */
  | {
      readonly kind: "declaration";
      readonly path: string;
      readonly placement?: NfPlacementV1;
      readonly export?: "named" | "none";
    }
  /**
   * `<Name />` inserted into a JSX container of the existing module `path` (the mount module).
   * The declarations go to the instance module `placeFilledTemplate` is given, else to the start
   * of the mount module.
   */
  | {
      readonly kind: "jsx";
      readonly path: string;
      readonly parent: NfJsxContainerV1;
      readonly placement: NfJsxPlacementV1;
    };

/**
 * The instance module of `fill` under a `jsx` placement: `<directory>/<kebab name>.tsx`, by default
 * in the mount module's directory, numbered past `taken` and each path's `.ts`/`.tsx` twin (`taken`
 * gains it).
 * Undefined, and the declarations stay in the mount module, for any other placement, a mount
 * module `files` does not hold or outside any directory, a mount module with a directive (its execution profile would not
 * carry over), a root name the mount module binds in any scope (the root's import would collide),
 * and a declaration that reads a top-level binding of the mount module other than through an
 * import the fill adds: moving it would leave the name unbound, and importing it back would make
 * the two modules import each other.
 */
export function filledTemplateInstanceModuleV1(
  fill: FilledTemplate,
  placement: FilledTemplatePlacement,
  files: readonly NormFile[],
  taken: Set<string>,
  directory?: string,
): string | undefined {
  if (placement.kind !== "jsx" || typeof fill.operand === "string" || !placement.path.includes("/"))
    return undefined;
  const mount = files.find((file) => file.path === placement.path);
  if (mount === undefined) return undefined;
  const statements = statementsOf(mount.nf);
  if (statements.some(isDirectiveStatement) || namesBoundAnywhere(mount.nf).has(fill.name))
    return undefined;
  const bound = new Set<string>();
  for (const node of statements) {
    if (ImportDecl.is(node)) {
      if (node.exported !== true)
        for (let at = 0; at < ImportDecl.bindingCount(node); at += 1)
          bound.add(ImportDecl.bindingLocal(node, at));
    } else if (NamespaceImportDecl.is(node)) bound.add(NamespaceImportDecl.local(node));
    else for (const name of declaredNames(node)) bound.add(name);
  }
  // A fill import of a mount-module declaration is a sibling read: no import carries it.
  const imported = new Set(
    fill.imports
      .filter((row) => row.source.kind !== "project" || row.source.path !== placement.path)
      .map((row) => row.local),
  );
  const declarations = { kind: "Module" as const, atoms: [], children: fill.operand.nodes };
  for (const site of referenceSites(declarations, new Set()))
    if (site.binder === null && bound.has(site.name) && !imported.has(site.name)) return undefined;
  const path = `${freeModuleStemV1(
    directory ?? placement.path.slice(0, placement.path.lastIndexOf("/")),
    fill.name,
    [".ts", ".tsx"],
    taken,
  )}.tsx`;
  taken.add(path);
  return path;
}

/**
 * The operation batch placing `fill`. The root declaration is aliased `<aliasPrefix>ParentDeclaration`
 * and child declaration `i` `<aliasPrefix>ChildDeclaration<i>`; `aliasPrefix` defaults to the fill's
 * name, and must differ between fills of one batch. With `instanceModule` (from
 * `filledTemplateInstanceModuleV1`), a `jsx` placement creates that module, writes the
 * declarations there with the root exported by name, and imports the root into the mount module
 * before inserting `<Name />`. Throws `TemplateFillRequestError` for a self-import it cannot
 * express.
 */
/** The classes of a page shell's `<main>`, a library page's at its normal width. */
const PAGE_SHELL_CLASS_V1 = "mx-auto grid w-full max-w-7xl grid-cols-1 gap-6 px-4 py-8 sm:px-6";

/**
 * `function <name>() { return <main class={PAGE_SHELL_CLASS_V1}><Root /></main>; }`: the page a
 * component placed as a route by itself renders, so the page has its `<main>` landmark. It is
 * ordinary code beside the instance, which the instance's updates leave alone.
 */
function pageShellV1(name: string, root: string): NfFragmentNodeV1 {
  const missing = (): NfFragmentNodeV1 => ({ kind: "Missing", atoms: [], children: [] });
  const list = (children: readonly NfFragmentNodeV1[]): NfFragmentNodeV1 => ({
    kind: "AttrList",
    atoms: [],
    children,
  });
  const main: NfFragmentNodeV1 = {
    kind: "Element",
    atoms: ["main"],
    children: [
      list([
        {
          kind: "Attr",
          atoms: ["class"],
          children: [{ kind: "StrLit", atoms: [PAGE_SHELL_CLASS_V1], children: [] }],
        },
      ]),
      missing(),
      missing(),
      { kind: "Element", atoms: [root], children: [list([]), missing(), missing()] },
    ],
  };
  return {
    kind: "ComponentDecl",
    atoms: [name],
    children: [
      missing(),
      missing(),
      { kind: "Block", atoms: [], children: [{ kind: "Return", atoms: [], children: [main] }] },
      missing(),
      missing(),
      missing(),
    ],
  };
}

/** Whether `node` is the page shell `pageShellV1` writes around component `root`, unedited. */
export function isPageShellV1(node: NormNode, root: string): boolean {
  type Node = {
    readonly kind: string;
    readonly atoms: readonly unknown[];
    readonly children: readonly Node[];
  };
  const same = (one: Node, two: Node): boolean =>
    one.kind === two.kind &&
    one.atoms.length === two.atoms.length &&
    one.atoms.every((atom, at) => atom === two.atoms[at]) &&
    one.children.length === two.children.length &&
    one.children.every((child, at) => same(child, two.children[at]!));
  return (
    ComponentDecl.is(node) &&
    same(node as Node, pageShellV1(ComponentDecl.name(node), root) as Node)
  );
}

export function placeFilledTemplate(
  fill: FilledTemplate,
  requestedPlacement: FilledTemplatePlacement,
  options: { readonly aliasPrefix?: string; readonly instanceModule?: string } = {},
): readonly NfOperationV1[] {
  const route = requestedPlacement.kind === "route" ? requestedPlacement : undefined;
  const shell =
    requestedPlacement.kind === "route" || requestedPlacement.kind === "module"
      ? requestedPlacement.shell
      : undefined;
  const placement: Exclude<FilledTemplatePlacement, { kind: "route" }> =
    requestedPlacement.kind !== "route"
      ? requestedPlacement
      : requestedPlacement.existing === true
        ? { kind: "declaration", path: requestedPlacement.path, export: "named" }
        : { kind: "module", path: requestedPlacement.path, export: "named" };
  const aliasPrefix = options.aliasPrefix ?? fill.name;
  const trusted = isTrustedNfOperandV1(fill.operand);
  const operand = (nodes: readonly NfFragmentNodeV1[]): NfOperandV1 =>
    trusted ? issueTrustedNfOperandV1(nodes) : { kind: "nf", nodes };
  const [declaration] = (fill.operand as Exclude<NfOperandV1, string>).nodes;
  if (placement.kind === "jsx")
    requireRenderable(
      declaration!,
      fill.name,
      placement.path,
      new Set(fill.props.map((prop) => prop.name)),
    );
  const instanceModule = placement.kind === "jsx" ? options.instanceModule : undefined;
  const requested =
    instanceModule !== undefined
      ? "named"
      : placement.kind === "jsx"
        ? "none"
        : (placement.export ?? (placement.kind === "module" ? "default" : "none"));
  const exported =
    requested === "default" && declaration!.kind !== "ComponentDecl" ? "named" : requested;
  const flags = (form: typeof exported) =>
    form === "named"
      ? ({ exported: true } as const)
      : form === "default"
        ? ({ defaultExport: true } as const)
        : {};
  // Under a page shell the shell takes the export, and the root stays in its module.
  const flagged: NfFragmentNodeV1 = withExportFlags(
    declaration!,
    shell === undefined ? flags(exported) : {},
  );
  // The module the declarations go to: the instance module, else the placement's own.
  const path = instanceModule ?? placement.path;
  const module = { kind: "module" as const, path };
  const operations: NfOperationV1[] = [];
  if (placement.kind === "module" || instanceModule !== undefined)
    operations.push({ kind: "module.create", path });
  for (const row of fill.imports) {
    const binding = importBinding(row, path);
    if (binding !== undefined) operations.push({ kind: "module.import.ensure", module, binding });
  }
  // The root's alias lets later operations of the batch name it (a tag, a reference).
  operations.push({
    kind: "declaration.create",
    as: `${aliasPrefix}ParentDeclaration`,
    owner: module,
    placement:
      placement.kind === "declaration"
        ? (placement.placement ?? { kind: "start" })
        : { kind: "start" },
    source: operand([flagged]),
  });
  fill.declarations.forEach((_child, index) => {
    operations.push({
      kind: "declaration.create",
      owner: module,
      as: `${aliasPrefix}ChildDeclaration${index}`,
      placement: {
        kind: "after",
        target: {
          kind: "alias",
          name:
            index === 0
              ? `${aliasPrefix}ParentDeclaration`
              : `${aliasPrefix}ChildDeclaration${index - 1}`,
        },
      },
      source: operand([(fill.operand as Exclude<NfOperandV1, string>).nodes[index + 1]!]),
    });
  });
  if (shell !== undefined)
    operations.push({
      kind: "declaration.create",
      owner: module,
      as: `${aliasPrefix}ShellDeclaration`,
      placement: {
        kind: "after",
        target: {
          kind: "alias",
          name:
            fill.declarations.length === 0
              ? `${aliasPrefix}ParentDeclaration`
              : `${aliasPrefix}ChildDeclaration${fill.declarations.length - 1}`,
        },
      },
      source: operand([withExportFlags(pageShellV1(shell, fill.name), flags(exported))]),
    });
  if (placement.kind === "module" && placement.info !== undefined)
    operations.push({
      kind: "declaration.create",
      owner: module,
      placement: { kind: "start" },
      source: operand([routeConfiguration(placement.info)]),
    });
  if (placement.kind === "jsx") {
    if (instanceModule !== undefined)
      operations.push({
        kind: "module.import.ensure",
        module: { kind: "module", path: placement.path },
        binding: {
          kind: "project",
          declaration: { kind: "declaration", scope: "module", path, name: fill.name },
          localName: fill.name,
        },
      });
    operations.push({
      kind: "jsx.insert",
      parent: placement.parent,
      placement: placement.placement,
      source: operand([
        {
          kind: "Element",
          atoms: [fill.name],
          children: [
            {
              kind: "AttrList",
              atoms: [],
              children: fill.props.map((prop) => ({
                kind: "Attr",
                atoms: [prop.name],
                children: [prop.value],
              })),
            },
            { kind: "Missing", atoms: [], children: [] },
            { kind: "Missing", atoms: [], children: [] },
          ],
        },
      ]),
    });
  }
  if (route?.layout === true) {
    if (
      route.routePath !== undefined ||
      route.parent !== undefined ||
      route.link !== undefined ||
      route.record !== undefined ||
      route.list !== undefined
    )
      throw new TemplateFillRequestError(
        "a layout placement wraps the top-level routes and takes no route path, parent, link or record",
      );
    operations.push({
      kind: "route.layout",
      component: { kind: "component", path: route.path, name: fill.name },
    });
  } else if (route !== undefined) {
    if (route.routePath === undefined)
      throw new TemplateFillRequestError(
        "route placement needs its derived or explicit route path",
      );
    operations.push({
      kind: "route.create",
      path: route.routePath,
      component: { kind: "component", path: route.path, name: shell ?? fill.name },
      ...(route.parent === undefined ? {} : { parent: route.parent }),
      ...(route.derived === undefined ? {} : { derived: route.derived }),
      ...(route.taken === undefined ? {} : { taken: route.taken }),
      ...(route.link === undefined ? {} : { link: route.link }),
      ...(route.record === undefined ? {} : { record: route.record }),
      ...(route.list === undefined ? {} : { list: route.list }),
    });
  }
  return operations;
}

/** `export const route = { info: { record?, list? } }`, a page file's route configuration. */
function routeConfiguration(info: {
  readonly record?: string;
  readonly list?: string;
}): NfFragmentNodeV1 {
  const node = (
    kind: NfFragmentNodeV1["kind"],
    atoms: readonly string[],
    children: readonly NfFragmentNodeV1[] = [],
  ): NfFragmentNodeV1 => ({ kind, atoms, children });
  const members = (["record", "list"] as const).flatMap((key) =>
    info[key] === undefined ? [] : [node("Prop", [key], [node("StrLit", [info[key]])])],
  );
  const object = node("ObjectLit", [], [node("Prop", ["info"], [node("ObjectLit", [], members)])]);
  return {
    ...node(
      "VarDecl",
      ["const"],
      [node("Ident", ["route"]), node("Missing", []), object, node("Missing", [])],
    ),
    exported: true,
  };
}

function importBinding(
  row: TemplateFillImport,
  destination: string,
): Extract<NfOperationV1, { kind: "module.import.ensure" }>["binding"] | undefined {
  if (row.source.kind === "package") {
    return {
      kind: "package",
      packageName: row.source.specifier,
      exportName: row.imported,
      localName: row.local,
      ...(row.mode === "type" ? { mode: "type" as const } : {}),
    };
  }
  if (row.source.path === destination) {
    // The declaration is a sibling in the destination module: it is read by its own name.
    if (row.local === row.imported) return undefined;
    throw new TemplateFillRequestError(
      `${row.imported} is declared in ${destination} but the fill reads it as ${row.local}`,
    );
  }
  return {
    kind: "project",
    declaration: {
      kind: "declaration",
      scope: "module",
      path: row.source.path,
      name: row.imported,
    },
    localName: row.local,
  };
}

/** Every required prop is bound at the placement site. */
function requireRenderable(
  declaration: NfFragmentNodeV1,
  name: string,
  path: string,
  bound: ReadonlySet<string>,
): void {
  if (!ComponentDecl.is(declaration) || !/^[A-Z]/u.test(name)) {
    throw new TemplateFillRequestError(
      `${name} is not a component; it cannot be inserted as <${name} />`,
    );
  }
  const params = ComponentDecl.params(declaration);
  if (params === undefined) return;
  const annotation = ComponentPropsParam.is(params)
    ? ComponentPropsParam.type(params)
    : ComponentParams.is(params)
      ? ComponentParams.type(params)
      : undefined;
  const fact =
    annotation === undefined
      ? undefined
      : templateTypeFacts(TypeAnn.type(annotation), false, (target) =>
          importTargetSpecifier(target, path, new Set([path])),
        ).fact;
  const optionalOnly =
    fact?.kind === "object" &&
    Object.entries(fact.members).every(
      ([key, member]) => member.kind === "optional" || bound.has(key),
    );
  if (!optionalOnly) {
    throw new TemplateFillRequestError(`${name} has unbound required props at its JSX placement`);
  }
}

/** Resolve a retained JSX container for site reads; invalid placements are refused by the NF executor. */
export function templatePlacementSiteV1(
  files: readonly NormFile[],
  placement: FilledTemplatePlacement,
): { readonly module: NormFile; readonly occurrence: readonly number[] } | undefined {
  if (placement.kind !== "jsx") return undefined;
  const module = files.find((file) => file.path === placement.path);
  if (module === undefined) return undefined;
  const parent = placement.parent;
  if (typeof parent !== "object" || parent.kind === "alias" || parent.kind === "expression") {
    return undefined;
  }
  if (parent.path !== placement.path) return undefined;
  const paths: number[][] = [];
  if (parent.kind === "component") {
    forEachRuntimeChild(module.nf, (statement, index) => {
      if (!ComponentDecl.is(statement) || ComponentDecl.name(statement) !== parent.name) return;
      const body = ComponentDecl.body(statement);
      for (let at = 0; at < Block.statementCount(body); at += 1) {
        const returned = Block.statement(body, at);
        if (Return.is(returned) && Return.value(returned) !== undefined) {
          paths.push([index, ComponentDecl.slots.body, at, Return.slots.value]);
        }
      }
    });
  } else {
    if (parent.occurrence !== undefined) {
      const node = nodeAtPath(module.nf, parent.occurrence);
      if (node?.id === parent.id) paths.push([...parent.occurrence]);
    } else {
      const visit = (node: NormFile["nf"], path: number[]): void => {
        if (node.id === parent.id) paths.push(path);
        forEachRuntimeChild(node, (child, index) => visit(child, [...path, index]));
      };
      visit(module.nf, []);
    }
  }
  if (paths.length !== 1) return undefined;
  return { module, occurrence: paths[0]! };
}
