/**
 * Imports of an edited module. Every import statement is an NF
 * node, so an edit changes imports only by editing nodes. `module.import.ensure` reuses an
 * equivalent binding, merges into a same-target statement or inserts a statement after the
 * module's imports. After the batch, a binding whose last reference the batch removed is removed,
 * with its statement when it was the statement's last binding (`removeUnusedImports`), and each
 * named binding's mode follows its use as normalization settles it (`settleImportModes`). The value
 * manifest is derived from the nodes, routed across the working modules.
 */
import {
  DEFAULT_EXPORT_NAME,
  defaultExportLocalNameV1,
  deriveImportManifestV1,
  forEachChild,
  importTargetAtoms,
  importTargetOf,
  isBindingNameAtom,
  isImportStatement,
  isPackageImportTarget,
  moduleValueDeclarationsV1,
  moduleValueReadsV1,
  routeImportBindingV1,
  settledImportModeV1,
  sameImportTarget,
  TYPE_ONLY_IMPORT_ATOM,
  nodeAtPath,
  type ImportTargetV1,
  type ProjectPathLookup,
} from "@karst/nf-core";
import { Element, ImportDecl, NamespaceImportDecl, TypeQuery } from "@karst/nf-core/nodes";

import {
  bindingNameErrorV1,
  bindingNameRefusalV1,
  platformControlImportRefusedV1,
} from "../binding-name";
import type { ImportBinding } from "../normalize";
import { NormalizeError } from "../proto";
import { OperandLoweringError } from "./lower";
import { noteRemovedImportComments } from "./comments";
import { declaredNames, isKnownGlobal, namesBoundAnywhere, referenceSites } from "./scope";
import { isInserted, transform, type WorkingModule } from "./working";
import { refuseApply, refuseNf, refuseRequest } from "./refusal";
import type { NfImportBindingV1 } from "./types";
import {
  isDirectiveStatement,
  replaceAt,
  spliceAt,
  statementsOf,
  type Plain,
  type Transform,
} from "./tree";

/** An import statement: named bindings, a namespace, or a bare side-effect import. */
export const isImportNode = (node: Plain): boolean => isImportStatement(node);

interface ImportBindingAtoms {
  readonly mode: "value" | "type";
  readonly imported: string;
  readonly local: string;
}

/** An import statement's bindings; a namespace binds its local to `*`. */
function importBindings(node: Plain): ImportBindingAtoms[] {
  if (NamespaceImportDecl.is(node)) {
    return [
      {
        mode: NamespaceImportDecl.mode(node),
        imported: "*",
        local: NamespaceImportDecl.local(node),
      },
    ];
  }
  if (!ImportDecl.is(node)) return [];
  const bindings: ImportBindingAtoms[] = [];
  for (let at = 0; at < ImportDecl.bindingCount(node); at += 1) {
    bindings.push({
      mode: ImportDecl.bindingMode(node, at),
      imported: ImportDecl.bindingImported(node, at),
      local: ImportDecl.bindingLocal(node, at),
    });
  }
  return bindings;
}

export function importDeclLocals(node: Plain): string[] {
  return importBindings(node).map((binding) => binding.local);
}

/** The locals the import statements of `root` bind, value and type, any target (re-exports bind none). */
export function importLocalsOfRoot(root: Plain): Set<string> {
  const locals = new Set<string>();
  for (const node of statementsOf(root)) {
    if (node.exported === true) continue;
    for (const local of importDeclLocals(node)) locals.add(local);
  }
  return locals;
}

/** Every import local of the module: its import nodes and this batch's ensures. */
export function importLocalsOf(module: WorkingModule): Set<string> {
  const locals = importLocalsOfRoot(module.root);
  for (const local of module.ensuredLocals) locals.add(local);
  return locals;
}

export interface ImportContext {
  readonly index: number;
  readonly knownPaths: ProjectPathLookup;
  readonly module: (path: string) => WorkingModule | undefined;
}

/** The routed value manifest of `module`, derived from its current import nodes across the working modules. */
export function deriveWorkingImports(
  module: WorkingModule,
  context: Pick<ImportContext, "module">,
): ImportBinding[] {
  return [
    ...deriveImportManifestV1(module.path, module.root, (path) => context.module(path)?.root),
  ];
}

/** `module.import.ensure` against the working candidate. */
export function ensureImport(
  context: ImportContext,
  module: WorkingModule,
  binding: NfImportBindingV1,
): { readonly status: "created" | "unchanged"; readonly local: string } {
  const { index } = context;
  const operation = "module.import.ensure";
  let target: ImportTargetV1;
  let exportName: string;
  let typeOnly = false;
  /** The local name of the declaration a project binding names; it is also the requested default local. */
  let declarationName: string | undefined;
  if (binding.kind === "project") {
    const declaration = binding.declaration;
    const targetModule = context.module(declaration.path);
    if (targetModule === undefined) {
      refuseApply(
        index,
        operation,
        "import-binding",
        `project import target ${declaration.path} is absent`,
      );
    }
    if (declaration.path === module.path)
      refuseApply(index, operation, "import-binding", "a module cannot import its own declaration");
    const declarations = statementsOf(targetModule.root).filter(
      (node) => !isImportNode(node) && declaredNames(node).includes(declaration.name),
    );
    if (declarations.length === 0) {
      refuseApply(
        index,
        operation,
        "import-binding",
        `${declaration.name} is not declared at module scope of ${declaration.path}`,
      );
    }
    // A default-only declaration is imported as the module's default.
    const named = declarations.some((node) => node.exported === true);
    if (!named && !declarations.some((node) => node.defaultExport === true)) {
      refuseApply(
        index,
        operation,
        "import-binding",
        `${declaration.name} is not exported from ${declaration.path}`,
      );
    }
    target = { kind: "project", target: declaration.path };
    exportName = named ? declaration.name : DEFAULT_EXPORT_NAME;
    declarationName = declaration.name;
    typeOnly = declarations.every(
      (node) => node.kind === "TypeAliasDecl" || node.kind === "InterfaceDecl",
    );
  } else {
    if (!isPackageImportTarget(binding.packageName)) {
      refuseRequest(
        index,
        "invalid-path",
        "binding.packageName",
        `${JSON.stringify(binding.packageName)} is a file path; import a project module with a project binding`,
      );
    }
    target = { kind: "package", target: binding.packageName };
    exportName = binding.exportName;
    typeOnly = binding.mode === "type";
  }
  // A reserved word (`class`) matches the identifier pattern but cannot name an import local.
  if (binding.localName !== undefined && !isBindingNameAtom(binding.localName)) {
    refuseRequest(
      index,
      "invalid-identifier",
      "binding.localName",
      `${binding.localName} is not an identifier`,
    );
  }
  if (exportName === "*" && binding.localName === undefined) {
    refuseRequest(
      index,
      "invalid-identifier",
      "binding.localName",
      "a namespace import requires localName",
    );
  }
  // Without localName a package import's local is the export's own name, which normalization's
  // import-alias rule must admit (KST_RESERVED_BINDING_NAME): not `class`, `default`, `await` or `__t_x`, and a
  // control name only as that control from Solid.
  if (binding.localName === undefined && declarationName === undefined) {
    const refusal = platformControlImportRefusedV1(exportName, target.target, exportName)
      ? "platform-control"
      : bindingNameRefusalV1(exportName, "import-alias");
    if (refusal !== undefined) {
      const error = bindingNameErrorV1(exportName, refusal);
      throw new OperandLoweringError(
        new NormalizeError(
          error.code,
          `${error.detail}; give the import a localName`,
          error.repair,
        ),
      );
    }
  }
  const requested = binding.localName ?? declarationName ?? exportName;
  const key = `${target.kind}\0${target.target}\0${exportName}\0${typeOnly ? "type" : "value"}`;
  const already = module.ensured.get(key);
  if (already !== undefined) {
    const prior = module.renames.get(requested);
    if (prior !== undefined && prior !== already) {
      refuseApply(index, operation, "import-binding", "import local name has conflicting bindings");
    }
    module.renames.set(requested, already);
    return { status: "unchanged", local: already };
  }
  const equivalent = equivalentLocals(
    module,
    target,
    exportName,
    typeOnly,
    context,
    declarationName,
  );
  if (equivalent.length > 1)
    refuseApply(index, operation, "import-binding", `import of ${exportName} is ambiguous`);
  const existing = equivalent[0];
  const prior = module.renames.get(requested);
  if (prior !== undefined && existing !== undefined && prior !== existing) {
    refuseApply(index, operation, "import-binding", "import local name has conflicting bindings");
  }
  if (existing !== undefined) {
    if (namesBoundAnywhere(module.root).has(existing)) {
      refuseApply(
        index,
        operation,
        "import-binding",
        `imported local ${existing} is shadowed by a module binding`,
      );
    }
    module.renames.set(requested, existing);
    module.ensured.set(key, existing);
    if (!typeOnly && settleImportModes(module, existing)) {
      module.changed = true;
      module.imports = deriveWorkingImports(module, context);
    }
    return { status: "unchanged", local: existing };
  }
  const local = requested;
  const locals = importLocalsOf(module);
  if (locals.has(local) || [...module.renames.values()].includes(local)) {
    refuseNf(
      "name-collision",
      module.path,
      `import local ${local} is already bound in ${module.path}`,
    );
  }
  if (namesBoundAnywhere(module.root).has(local)) {
    refuseNf(
      "name-collision",
      module.path,
      `import local ${local} is already bound in ${module.path}; choose another localName`,
    );
  }
  for (const site of referenceSites(module.root, locals)) {
    if (site.name !== local || site.binder !== null) continue;
    if (isInserted(module, site.path) && !isKnownGlobal(local)) continue;
    refuseNf(
      "name-collision",
      module.path,
      `import local ${local} would shadow the global ${local} that ${module.path} reads; choose another localName`,
    );
  }
  module.renames.set(requested, local);
  module.ensured.set(key, local);
  module.ensuredLocals.add(local);
  insertImportBinding(module, target, {
    mode: typeOnly ? "type" : "value",
    imported: exportName,
    local,
  });
  module.changed = true;
  module.imports = deriveWorkingImports(module, context);
  return { status: "created", local };
}

/**
 * The module's non-exported locals that bind `exportName` of the requested target: a package
 * binding of the same package, or a project binding that routes to the declaring module and names
 * `declarationName` there, by its name or as the module's default. A value request needs
 * a value binding or a named type binding it can upgrade; a type request takes either.
 */
function equivalentLocals(
  module: WorkingModule,
  target: ImportTargetV1,
  exportName: string,
  typeOnly: boolean,
  context: ImportContext,
  declarationName?: string,
): string[] {
  const locals = new Set<string>();
  const moduleAt = (path: string) => context.module(path)?.root;
  for (const node of statementsOf(module.root)) {
    if ((!ImportDecl.is(node) && !NamespaceImportDecl.is(node)) || node.exported === true) continue;
    const nodeTarget = importTargetOf(node)!;
    if (nodeTarget.kind !== target.kind) continue;
    // A value request reuses a type binding outside `import type`: its read settles it to `value`.
    const upgradable = ImportDecl.is(node) && !ImportDecl.typeOnly(node);
    for (const binding of importBindings(node)) {
      if (!(typeOnly || binding.mode === "value" || upgradable)) continue;
      if (target.kind === "package") {
        if (nodeTarget.target === target.target && binding.imported === exportName)
          locals.add(binding.local);
        continue;
      }
      if (
        binding.imported === "*" ||
        routeImportBindingV1(nodeTarget.target, binding.imported, moduleAt) !== target.target
      )
        continue;
      const declared =
        binding.imported === DEFAULT_EXPORT_NAME
          ? defaultExportLocalNameV1(context.module(target.target)!.root)
          : binding.imported;
      if (
        binding.imported === exportName ||
        (declarationName !== undefined && declared === declarationName)
      )
        locals.add(binding.local);
    }
  }
  return [...locals];
}

/** Named bindings in canonical order (as normalization sorts them): imported, then local, then mode. */
function sortedBindings(bindings: readonly ImportBindingAtoms[]): ImportBindingAtoms[] {
  const compare = (left: string, right: string): number =>
    left < right ? -1 : left > right ? 1 : 0;
  return [...bindings].sort(
    (left, right) =>
      compare(left.imported, right.imported) ||
      compare(left.local, right.local) ||
      compare(left.mode, right.mode),
  );
}

/**
 * An ImportDecl's atoms with its named bindings put back in canonical order, after an edit of their
 * names; undefined for another node (a dynamic import's member or key), which has no binding order.
 */
export function canonicalImportDeclAtoms(node: Plain): string[] | undefined {
  if (!ImportDecl.is(node)) return undefined;
  return importDeclAtoms(importTargetOf(node)!, ImportDecl.typeOnly(node), importBindings(node));
}

function importDeclAtoms(
  target: ImportTargetV1,
  typeOnly: boolean,
  bindings: readonly ImportBindingAtoms[],
): string[] {
  return [
    ...importTargetAtoms(target),
    ...(typeOnly ? [TYPE_ONLY_IMPORT_ATOM] : []),
    ...sortedBindings(bindings).flatMap(({ mode, imported, local }) => [mode, imported, local]),
  ];
}

function importDeclNode(
  target: ImportTargetV1,
  typeOnly: boolean,
  bindings: readonly ImportBindingAtoms[],
): Plain {
  return { kind: "ImportDecl", atoms: importDeclAtoms(target, typeOnly, bindings), children: [] };
}

function edit(module: WorkingModule, change: Transform): void {
  module.log.push(change);
  transform(module, change);
}

/**
 * Add a named binding to a compatible statement. Namespace bindings get their own statement.
 * New statements follow the module's imports, or its directive prologue when it has no imports.
 */
function insertImportBinding(
  module: WorkingModule,
  target: ImportTargetV1,
  binding: ImportBindingAtoms,
): void {
  const statements = statementsOf(module.root);
  const merge =
    binding.imported === "*"
      ? -1
      : statements.findIndex(
          (node) =>
            ImportDecl.is(node) &&
            node.exported !== true &&
            sameImportTarget(importTargetOf(node)!, target) &&
            (!ImportDecl.typeOnly(node) || binding.mode === "type"),
        );
  const node = statements[merge];
  if (node !== undefined && ImportDecl.is(node)) {
    module.root = replaceAt(
      module.root,
      [merge],
      importDeclNode(target, ImportDecl.typeOnly(node), [...importBindings(node), binding]),
    );
    edit(module, { kind: "replace", at: [merge] });
    return;
  }
  let at = -1;
  statements.forEach((node, index) => {
    if (isImportNode(node) && node.exported !== true) at = index;
  });
  if (at < 0)
    while (at + 1 < statements.length && isDirectiveStatement(statements[at + 1]!)) at += 1;
  const imported: Plain =
    binding.imported === "*"
      ? {
          kind: "NamespaceImportDecl",
          atoms: [...importTargetAtoms(target), binding.mode, binding.local],
          children: [],
        }
      : importDeclNode(target, binding.mode === "type", [binding]);
  module.root = spliceAt(module.root, [], at + 1, 0, [imported]);
  edit(module, { kind: "insert", parent: [], index: at + 1, count: 1 });
}

/** Import locals `root` reads: value reads, type references and JSX heads that resolve to an import. */
function referencedImportLocals(root: Plain): Set<string> {
  const used = new Set<string>();
  for (const site of referenceSites(root, importLocalsOfRoot(root)))
    if (site.binder === "import") used.add(site.name);
  return used;
}

/**
 * The members normalization records on a namespace import `local`: the second segments of
 * `typeof local.member` queries and of `<local.Member>` JSX heads, sorted.
 */
function namespaceMembers(root: Plain, local: string): string[] {
  const members = new Set<string>();
  for (const site of referenceSites(root, new Set([local]))) {
    if (site.name !== local) continue;
    const node = nodeAtPath(root, site.path)!;
    if (TypeQuery.is(node)) {
      if (site.binder === "import" && TypeQuery.segmentCount(node) >= 2)
        members.add(TypeQuery.segment(node, 1));
    } else if (Element.is(node)) {
      const segments = Element.tag(node).split(".");
      if (segments.length > 1) members.add(segments[1]!);
    }
  }
  return [...members].sort();
}

/**
 * The import locals the batch has released so far: the observed module referenced them, the edited
 * module no longer does, and the batch did not ensure them.
 */
function releasedLocals(module: WorkingModule): (local: string) => boolean {
  const observed = module.observed?.nf;
  const before = observed === undefined ? new Set<string>() : referencedImportLocals(observed);
  const after = referencedImportLocals(module.root);
  const kept = new Set([...module.ensuredLocals, ...module.ensured.values()]);
  return (local: string): boolean => before.has(local) && !after.has(local) && !kept.has(local);
}

/**
 * Whether `module` imports project module `path` once its released bindings go
 * (`removeUnusedImports`): an import statement with a kept binding, a re-export, a side-effect
 * import, or an `import("…")` type.
 */
export function importsProjectModule(module: WorkingModule, path: string): boolean {
  let released: ((local: string) => boolean) | undefined;
  const kept = (local: string): boolean => !(released ??= releasedLocals(module))(local);
  let found = false;
  // Structural walker: import statements and every `import("…")` type edge.
  const visit = (node: Plain): void => {
    const target = importTargetOf(node);
    if (target?.kind === "project" && target.target === path) {
      found ||=
        node.exported === true ||
        (!ImportDecl.is(node) && !NamespaceImportDecl.is(node)) ||
        importBindings(node).some((binding) => kept(binding.local));
    }
    if (!found) forEachChild(node, visit);
  };
  visit(module.root);
  return found;
}

/**
 * Each binding of a statement that is no `import type` takes the mode normalization gives it
 * (`settledImportModeV1`): `value` when the module reads its local as a value, else `type`. With
 * `upgrade`, only that local changes, to `value`: an ensure reuses its type binding for a value
 * operand. Returns whether a binding changed.
 */
export function settleImportModes(module: WorkingModule, upgrade?: string): boolean {
  const reads = upgrade === undefined ? moduleValueReadsV1(module.root) : new Set([upgrade]);
  const declared = moduleValueDeclarationsV1(module.root);
  let settled = false;
  statementsOf(module.root).forEach((node, index) => {
    if (!ImportDecl.is(node) || node.exported === true || ImportDecl.typeOnly(node)) return;
    const bindings = importBindings(node);
    const next = bindings.map((binding) =>
      upgrade !== undefined && binding.local !== upgrade
        ? binding
        : { ...binding, mode: settledImportModeV1(binding.mode, binding.local, reads, declared) },
    );
    if (next.every((binding, at) => binding.mode === bindings[at]!.mode)) return;
    module.root = replaceAt(
      module.root,
      [index],
      importDeclNode(importTargetOf(node)!, false, next),
    );
    edit(module, { kind: "replace", at: [index] });
    settled = true;
  });
  return settled;
}

/**
 * After the batch: a binding whose local the observed module referenced and the edited module no
 * longer references is removed, and its statement with it when it was the last binding.
 * A binding unused before the batch, or ensured in it, stays. Namespace members follow the
 * edited reads. A removed statement's comments become scoped notes at its place.
 */
export function removeUnusedImports(module: WorkingModule): void {
  const released = releasedLocals(module);
  const removed: number[] = [];
  statementsOf(module.root).forEach((node, index) => {
    if (node.exported === true) return;
    if (NamespaceImportDecl.is(node)) {
      const local = NamespaceImportDecl.local(node);
      if (released(local)) {
        removed.push(index);
        return;
      }
      const members = namespaceMembers(module.root, local);
      const current = NamespaceImportDecl.members(node);
      if (
        members.length === current.length &&
        members.every((member, at) => member === current[at])
      )
        return;
      module.root = replaceAt(module.root, [index], {
        kind: "NamespaceImportDecl",
        atoms: [
          ...importTargetAtoms(importTargetOf(node)!),
          NamespaceImportDecl.mode(node),
          local,
          ...members,
        ],
        children: [],
      });
      edit(module, { kind: "replace", at: [index] });
      return;
    }
    if (!ImportDecl.is(node)) return;
    const bindings = importBindings(node);
    const remaining = bindings.filter((binding) => !released(binding.local));
    if (remaining.length === bindings.length) return;
    if (remaining.length === 0) {
      removed.push(index);
      return;
    }
    module.root = replaceAt(
      module.root,
      [index],
      importDeclNode(importTargetOf(node)!, ImportDecl.typeOnly(node), remaining),
    );
    edit(module, { kind: "replace", at: [index] });
  });
  if (removed.length === 0) return;
  noteRemovedImportComments(module, removed);
  for (const index of removed.reverse()) {
    module.root = spliceAt(module.root, [], index, 1, []);
    edit(module, { kind: "remove", parent: [], index });
  }
}
