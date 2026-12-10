import {
  ASYNC_ATOM,
  assignContentIds,
  assemblyRecordNodeV1,
  childAt,
  collectInlineServerFunctionSites,
  collectScopeBindings,
  forEachRuntimeChild,
  isRuntimeChild,
  lexicalBindingsForChild,
  makeNode,
  programInlineServerBindingNameOf,
  mapChildren,
  moduleCodeStatementsV1,
  moduleStatements,
  SERVER_MODULE_DIRECTIVE_ATOM,
  SERVER_TIER_ATOM,
  type InlineServerFunctionOccurrenceSubject,
  type NfDiagnostic,
  type NfProjectEnvelope,
  type NormNode,
  type NormNodeOf,
} from "@karst/nf-core";
import { Call, InlineServerFunction, Module, RouterServerQueryDecl } from "@karst/nf-core/nodes";
import type { AuthoredSiteRosterRow } from "@karst/atlas";

import { serverFormDiagnostic } from "./host-qualification";

/**
 * Linked views of inline `"use server"` sites.
 *
 * Problem: an inline site such as
 * `run={() => (async (id: string) => { "use server"; await remove(...) })(rowId)}`
 * sits inside a client component. Declaration-grain ownership would put its
 * body, and its `karst/db` import, on the client projection.
 *
 * A view replaces each site with an `Ident` of a private binding and appends one
 * top-level `FuncDecl[name, server(, async)]` per binding, built from the site's
 * children (a nested site is a reference too). The ordinary top-level rules then
 * make the function a server entry and the site's client reference a cross-host
 * link, so the client projection never holds the body. Only the linked view
 * holds the rewrite: canonical source and stored revisions keep their sites, and
 * a site's rewritten ancestors have new content ids (`inlineServerViewSiteRows`
 * binds source rows to them). A module without sites is returned as the
 * identical object.
 */

type ViewFile = NfProjectEnvelope["files"][number];

export type ProgramInlineServerViewResult =
  | { readonly ok: true; readonly files: readonly ViewFile[] }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

/** Declarations whose inline server sites belong to their own server form. */
const SERVER_FORM_DECLARATIONS: ReadonlySet<string> = new Set([
  "CoreActionDecl",
  "RouterClientActionDecl",
  "RouterServerActionDecl",
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
]);

function duplicateBinding(modulePath: string, name: string): NfDiagnostic {
  const reason = "duplicate-binding" as const;
  return Object.freeze({
    code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
    fault: "user" as const,
    reason,
    modulePath,
    localName: name,
    repair: Object.freeze({
      id: "choose-supported-execution-profile",
      params: Object.freeze({ reason, binding: name, replacement: "rename-binding" }),
    }),
  });
}

/** Every name the module binds in any scope: declarations, import locals and parameters. */
function authoredBindings(file: ViewFile): ReadonlySet<string> {
  const names = new Set<string>([
    ...collectScopeBindings(file.module),
    ...file.imports.map((binding) => binding.local),
  ]);
  // Runtime analysis: a name bound below a type edge (a signature parameter) binds nothing.
  const visit = (node: NormNode): void => {
    forEachRuntimeChild(node, (child, index) => {
      for (const name of lexicalBindingsForChild(node, index)) names.add(name);
      visit(child);
    });
  };
  visit(file.module);
  return names;
}

/**
 * The program view of `programPaths`. Callers pass relaxed modules only: a strict module keeps its
 * sites, and qualification refuses them. A site's binding is `programInlineServerBindingName(site.id)`,
 * so identical sites in one module share one function and edits outside a site keep its name.
 * Refused: a site inside a core action or Router query/action declaration (KST_EXECUTION_PROFILE_UNSUPPORTED
 * `unsupported-server-form`: those declarations have their own server form) other than a Router
 * query's whole source argument, which the query then reads as a named source; and an authored
 * binding (declaration, import local or parameter) spelling a site's reserved name (KST_EXECUTION_PROFILE_UNSUPPORTED
 * `duplicate-binding`, replacement `rename-binding`). A site without a b3 id stays, and
 * qualification refuses it.
 */
export function programInlineServerView(
  files: readonly ViewFile[],
  programPaths: ReadonlySet<string> | readonly string[],
): ProgramInlineServerViewResult {
  const program = programPaths instanceof Set ? programPaths : new Set(programPaths);
  const diagnostics: NfDiagnostic[] = [];
  const viewed = files.map((file) => {
    if (!program.has(file.path)) return file;
    /** Inline sources of Router query declarations: each is a site, its query's source reference. */
    const querySources = new Set<NormNode>();
    const visit = (node: NormNode, serverForm: boolean): void => {
      if (RouterServerQueryDecl.is(node)) {
        const call = RouterServerQueryDecl.call(node);
        const source = Call.is(call) && Call.argCount(call) > 0 ? Call.arg(call, 0) : undefined;
        if (source !== undefined && InlineServerFunction.is(source)) querySources.add(source);
      }
      if (InlineServerFunction.is(node) && serverForm && !querySources.has(node)) {
        diagnostics.push(serverFormDiagnostic(file.path, node));
      }
      const nested = serverForm || SERVER_FORM_DECLARATIONS.has(node.kind);
      // Runtime analysis: an inline site is an expression and never lies below a type edge.
      forEachRuntimeChild(node, (child) => visit(child, nested));
    };
    visit(file.module, false);
    const view = referenceView(file, (site) => programInlineServerBindingNameOf(site.id), true);
    if (!view.ok) diagnostics.push(...view.diagnostics);
    return view.ok ? view.file : file;
  });
  if (diagnostics.length > 0) return { ok: false, diagnostics: Object.freeze(diagnostics) };
  return { ok: true, files: Object.freeze(viewed) };
}

/**
 * The application view. The caller supplies the existing callable binding name for each
 * authored occurrence; equal bodies must not coalesce as they do in the program view.
 * Callable versions continue to come from the original module.
 */
export function applicationInlineServerView(
  file: ViewFile,
  bindingNameOf: (subject: InlineServerFunctionOccurrenceSubject) => string,
): ProgramInlineServerViewResult {
  const sites = collectInlineServerFunctionSites(file.module, file.path);
  if (sites.length === 0) return { ok: true, files: [file] };
  const names = new Map(
    sites.map((site) => [site.nodePath.join("."), bindingNameOf(site.subject)]),
  );
  const view = referenceView(file, (_site, path) => names.get(path.join(".")), false);
  return view.ok ? { ok: true, files: [view.file] } : view;
}

/**
 * `file` with each site `nameOf` names replaced by an `Ident` of that name and one appended
 * server function per distinct name (from its first site's rewritten children), sorted by name
 * when `sorted`, else in rewrite order. Refuses an authored binding that spells an appended name.
 */
function referenceView(
  file: ViewFile,
  nameOf: (site: NormNodeOf<"InlineServerFunction">, path: readonly number[]) => string | undefined,
  sorted: boolean,
):
  | { readonly ok: true; readonly file: ViewFile }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] } {
  const functions = new Map<string, NormNode>();
  const rewrite = (node: NormNode, path: readonly number[]): NormNode => {
    const children = mapChildren(node, (child, index) =>
      isRuntimeChild(node, index) ? rewrite(child, [...path, index]) : child,
    );
    const name = InlineServerFunction.is(node) ? nameOf(node, path) : undefined;
    if (name !== undefined) {
      if (!functions.has(name)) {
        functions.set(
          name,
          makeNode(
            "FuncDecl",
            [
              name,
              SERVER_TIER_ATOM,
              ...(InlineServerFunction.async(node as NormNodeOf<"InlineServerFunction">)
                ? [ASYNC_ATOM]
                : []),
            ],
            // The site supplies params, returnType, body and typeParams; makeNode appends absent declaration metadata.
            children,
          ),
        );
      }
      return makeNode("Ident", [name], []);
    }
    if (children.every((child, index) => child === childAt(node, index))) return node;
    if (node.exported !== true && node.defaultExport !== true)
      return makeNode(node.kind, node.atoms, children);
    // Exportedness is identity-bearing (`EXPORT_HASH_ATOM`), which `makeNode` does not hash, so
    // an exported statement takes the id normalization gives the same source.
    return assignContentIds({
      kind: node.kind,
      atoms: node.atoms,
      children,
      ...(node.exported === true ? { exported: true } : {}),
      ...(node.defaultExport === true ? { defaultExport: true } : {}),
    });
  };
  const rewritten = rewrite(file.module, []);
  if (functions.size === 0) return { ok: true, file };
  const bound = authoredBindings(file);
  const duplicates = [...functions.keys()]
    .filter((name) => bound.has(name))
    .map((name) => duplicateBinding(file.path, name));
  if (duplicates.length > 0) return { ok: false, diagnostics: duplicates };
  const appended = sorted
    ? [...functions].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    : [...functions];
  // The module's assembly record stays its last statement; the functions follow its code.
  const record = assemblyRecordNodeV1(rewritten);
  const module = makeNode("Module", moduleAtoms(file.module), [
    ...moduleCodeStatementsV1(rewritten),
    ...appended.map(([, node]) => node),
    ...(record === undefined ? [] : [record]),
  ]);
  return { ok: true, file: Object.freeze({ ...file, module }) };
}

/**
 * Canonical site rows bound to a linked view of their module: a row below an inline site is
 * dropped (that body is the appended server function, with no client state or origins), and
 * every other row takes the view's content id. Source refs and spans remain authored.
 */
export function inlineServerViewSiteRows(
  rows: readonly AuthoredSiteRosterRow[],
  module: NormNode,
): readonly AuthoredSiteRosterRow[] {
  return rows.flatMap((row) => {
    if (row.occurrencePath.some((step) => step.parentKind === "InlineServerFunction")) return [];
    let node = module;
    for (const step of row.occurrencePath) node = childAt(node, step.index);
    return [
      node.id === row.contentId
        ? row
        : Object.freeze({ ...row, contentId: node.id as AuthoredSiteRosterRow["contentId"] }),
    ];
  });
}

/** The atoms of a `Module` root: its server directive, then its reference directives. */
function moduleAtoms(root: NormNode): readonly string[] {
  moduleStatements(root); // refuses a non-Module root
  const module = root as NormNodeOf<"Module">;
  const atoms = Module.serverDirective(module) ? [SERVER_MODULE_DIRECTIVE_ATOM] : [];
  for (let index = 0; index < Module.referenceCount(module); index += 1) {
    atoms.push(Module.referenceKind(module, index), Module.referenceTarget(module, index));
  }
  return atoms;
}
