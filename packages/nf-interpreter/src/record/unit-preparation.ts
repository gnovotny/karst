/**
 * Per-module linking: one owned module of one
 * projection becomes one execution unit. This is the only producer of `NfUnitV1`.
 *
 * A unit reads the module's own NF and carried import rows, the module's manifest rows, the
 * projection's ownership predicate and the resolution facts its references name. It never reads
 * another module's NF, so an edit elsewhere leaves its bytes unchanged unless that edit changes a
 * resolution fact or ownership row the module consumes.
 */
import {
  DETERMINISTIC_STDLIB_GLOBAL_NAMES,
  declarationLocalNames,
  declaredFunction,
  encodeNfUnitV1,
  exportedDeclKey,
  forEachChild,
  DEFAULT_EXPORT_NAME,
  defaultExportLocalNameV1,
  isCanonicalProjectModulePath,
  isHoistedDeclaration,
  isImportStatement,
  isProjectSpecifier,
  isServerModule,
  isServerTierFunction,
  makeNode,
  moduleDeclRecords,
  moduleStatements,
  resolveSpecifier,
  routeImportBindingV1,
  validateNode,
  type DeclImport,
  type DeclIndex,
  type DeclKey,
  type DeclNode,
  type DeclRecord,
  type EnvironmentBindingRequirement,
  type ExternalPartitionDependency,
  type InterpreterProfile,
  type NfCrossHostRowV1,
  type NfDiagnostic,
  type NfInterfaceSummaryV1,
  type NfOperationStubRowV1,
  type NfLinkingAbi,
  type NfProjectEnvelope,
  type NfQueryStubRowV1,
  type NfActionStubRowV1,
  type NfQueryReadRowV1,
  type NfServerRowsV1,
  type NfSummaryEffectV1,
  type NfSummaryExportV1,
  type NfUnitBindingV1,
  type NfUnitDynamicImportRowV1,
  type NfUnitExportRowV1,
  type NfUnitV1,
  type NormNode,
  type PartitionManifest,
  constantImportSpecifierV1,
} from "@karst/nf-core";
import {
  Assembly,
  DynamicImport,
  FuncDecl,
  ImportDecl,
  NamespaceImportDecl,
  SideEffectImport,
} from "@karst/nf-core/nodes";
import {
  isReleaseImageId,
  nfUnitIdOf,
  type AuthoredSiteRosterRow,
  type NfUnitId,
} from "@karst/atlas";
import { workCount } from "@karst/crypto/work";

import {
  DECLARATION_GRAIN_ABI,
  compareText,
  freeModuleReferences,
  isServerModuleLoadStatement,
  isWithheldStatement,
  partitionStatementIndices,
  projectInvariantDiagnostic,
  qualificationDiagnostic,
} from "./link-support";
import { isCompiledCallableServerRoot } from "./nf-projections";

/** Resolution facts one unit reads. Cold preparation builds them from one `DeclIndex`. */
export interface NfResolutionIndex {
  /** Top-level declaration `name` of module `path`. */
  local(path: string, name: string): DeclKey | undefined;
  /** Declaration a carried project import row of `path` binds `local` to. */
  imported(path: string, local: string): DeclKey | undefined;
  /**
   * The declaration an import of `name` from module `path` binds: `path`'s own exported
   * declaration, or the one its re-exports of `name` route to. No name resolves without
   * the module that provides it.
   */
  exportOwner(path: string, name: string): DeclKey | undefined;
  declaration(key: DeclKey): DeclRecord | undefined;
  /** Whether `path` is a project module (specifier resolution). */
  hasModule(path: string): boolean;
}

/**
 * The per-module facts a resolution index reads. A warm caller implements them over retained
 * facts (module NF by path, carried import rows); nothing project-wide is built.
 */
export interface NfModuleFacts {
  /** The NF of project module `path`; undefined when `path` is not a project module. */
  module(path: string): DeclNode | undefined;
  /** The carried import row of module `path` that binds `local`. */
  importRow(path: string, local: string): DeclImport | undefined;
}

/** The cold index: every answer from one project-wide `DeclIndex` over the modules `moduleAt` holds. */
export function nfResolutionOf(
  index: DeclIndex,
  moduleAt: (path: string) => DeclNode | undefined,
): NfResolutionIndex {
  return {
    local: (path, name) => index.locals.get(path)?.get(name),
    imported: (path, local) => index.imports.get(path)?.get(local),
    exportOwner: (path, name) => {
      const declaring = routeImportBindingV1(path, name, moduleAt);
      return declaring === null ? undefined : exportedDeclKey(index, declaring, name);
    },
    declaration: (key) => index.decls.get(key),
    hasModule: (path) => index.locals.has(path),
  };
}

/**
 * A resolution index answered per query from per-module declaration records
 * (`moduleDeclRecords`, cached by module node and shared with `buildDeclIndex`), with
 * `buildDeclIndex` semantics: an import row binds the export of the module its specifier names,
 * unless it is unresolved or names a non-project specifier. Where the cold index would refuse the
 * whole project (an import of a name its target does not export, a duplicate declaration), this
 * one answers undefined or throws for the affected module only; facts handed to it are admitted
 * ones.
 */
export function nfResolutionOfModules(facts: NfModuleFacts): NfResolutionIndex {
  const declarations = (path: string) => {
    const module = facts.module(path);
    return module === undefined ? undefined : moduleDeclRecords(path, module);
  };
  const knownPaths = { has: (path: string): boolean => facts.module(path) !== undefined };
  const exportOwner = (path: string, name: string): DeclKey | undefined => {
    const declaring = routeImportBindingV1(path, name, facts.module);
    if (declaring === null) return undefined;
    // `default` binds the declaration flagged `defaultExport`.
    if (name === DEFAULT_EXPORT_NAME) {
      const module = facts.module(declaring);
      const local = module === undefined ? undefined : defaultExportLocalNameV1(module);
      return local === undefined ? undefined : declarations(declaring)?.byName.get(local)?.key;
    }
    const record = declarations(declaring)?.byName.get(name);
    return record?.exported === true ? record.key : undefined;
  };
  return {
    local: (path, name) => declarations(path)?.locals.get(name),
    imported: (path, local) => {
      const row = facts.importRow(path, local);
      if (row === undefined || row.resolved === false || !isProjectSpecifier(row.specifier)) {
        return undefined;
      }
      const target = resolveSpecifier(path, row.specifier, knownPaths);
      return target === null ? undefined : exportOwner(target, row.imported);
    },
    exportOwner,
    declaration: (key) => declarations(key.modulePath)?.byName.get(key.localName),
    hasModule: knownPaths.has,
  };
}

/** {@link nfResolutionOfModules} over a project envelope (its files and import rows). */
export function nfResolutionOfProject(project: NfProjectEnvelope): NfResolutionIndex {
  const files = new Map(project.files.map((file) => [file.path, file]));
  const imports = new Map<string, ReadonlyMap<string, DeclImport>>();
  return nfResolutionOfModules({
    module: (path) => files.get(path)?.module,
    importRow: (path, local) => {
      let rows = imports.get(path);
      if (rows === undefined) {
        rows = new Map((files.get(path)?.imports ?? []).map((row) => [row.local, row]));
        imports.set(path, rows);
      }
      return rows.get(local);
    },
  });
}

/** Record-level ownership and resolution facts shared by every unit of one projection. */
export interface NfProjectionBasis {
  readonly projection: "client" | "server";
  readonly partitionId: string;
  /** The declaration-grain linking ABI selects declaration-grain ownership. */
  readonly linkingAbi: NfLinkingAbi;
  /** Bind component JSX tags as references (`LinkNfOptions.jsxTagReferences`). */
  readonly jsxTagReferences: boolean;
  readonly ownedModulePaths: ReadonlySet<string>;
  /** Whether the partition owns `modulePath#localName` (every manifest `owned` row). */
  readonly owns: (modulePath: string, localName: string) => boolean;
  readonly resolution: NfResolutionIndex;
}

export interface NfUnitInput {
  readonly file: NfProjectEnvelope["files"][number];
  /** The manifest's `ownedModules` claim for this module. */
  readonly moduleId: string;
  readonly profile: InterpreterProfile;
  /** This module's `owned` rows. */
  readonly owned: readonly PartitionManifest["owned"][number][];
  /** This module's candidate external rows; only the ones a reference uses enter the unit. */
  readonly externalCandidates: readonly ExternalPartitionDependency[];
  /** This module's candidate environment rows; only bound rows enter the unit. */
  readonly environmentCandidates: readonly EnvironmentBindingRequirement[];
  /** This module's client-to-server links (declaration-grain linking ABI only). */
  readonly crossHost: readonly NfCrossHostRowV1[];
  readonly operations: readonly NfOperationStubRowV1[];
  readonly queries: readonly NfQueryStubRowV1[];
  /** Client projection: module-level Router action rows. Absent: none. */
  readonly actions?: readonly NfActionStubRowV1[];
  /**
   * Client projection: the managed query read rows of this module's components (`NfQueryReadRowV1`).
   * Absent: none, and every query read of the module runs unclassified.
   */
  readonly reads?: readonly NfQueryReadRowV1[];
  /** Server projection: the rows of the entries this module owns. Client projection: null. */
  readonly server: NfServerRowsV1 | null;
  readonly sites: readonly AuthoredSiteRosterRow[];
  /**
   * Server projection: the effective signature of each exported definition (the summary's
   * `effects`), from the unit's resolved rows. Absent: none. The client projection has none; a
   * client unit given any is refused. Cold preparation prepares such units callee-first, so the
   * producer can read the exported signatures of the units this one imports.
   */
  readonly effects?: (unit: NfUnitEffectsSourceV1) => readonly NfSummaryEffectV1[];
}

/** What an effect producer reads of one unit being prepared. */
export interface NfUnitEffectsSourceV1 {
  readonly path: string;
  /** The module NF; `body` holds the indices of the unit's statements in it. */
  readonly module: NormNode;
  readonly body: readonly number[];
  readonly bindings: readonly NfUnitBindingV1[];
  /** The candidate external rows the bindings use. */
  readonly usedExternals: readonly ExternalPartitionDependency[];
  readonly exports: readonly NfUnitExportRowV1[];
}

export interface PreparedNfUnit {
  readonly unit: NfUnitV1;
  /** Canonical JSON: the id preimage, the stored bytes and the payload. */
  readonly bytes: Uint8Array;
  readonly id: NfUnitId;
  /** The decoded form of `unit.module`; a client unit's module withholds server code (`clientUnitModule`). */
  readonly node: NormNode;
  /** The id of the module NF the unit was prepared from; covered-fill coverage names it. */
  readonly sourceModuleId: string;
  /** Candidate external rows a binding uses: the record's external-target rows. */
  readonly usedExternals: readonly ExternalPartitionDependency[];
  /** Candidate environment rows a binding uses: the record's host-binding rows. */
  readonly usedEnvironment: readonly EnvironmentBindingRequirement[];
}

export type NfUnitResult =
  | ({ readonly ok: true } & PreparedNfUnit)
  | {
      readonly ok: false;
      /**
       * `validation`: the module's manifest rows or carried imports are refused; nothing was
       * resolved. `resolution`: rows are valid but a reference does not link.
       */
      readonly stage: "validation" | "resolution";
      readonly diagnostics: readonly NfDiagnostic[];
      /** Present at `resolution`: the record-level cycle check still reads it. */
      readonly initDependencies?: readonly string[];
    };

/** One non-exported value binding of an import node; null when two nodes bind the local. */
type NodeImportBinding = {
  readonly imported: string;
  readonly targetKind: "project" | "package" | "unresolved";
  readonly target: string;
} | null;

function nodeValueImportBindings(module: NormNode): ReadonlyMap<string, NodeImportBinding> {
  const bindings = new Map<string, NodeImportBinding>();
  const add = (local: string, binding: NonNullable<NodeImportBinding>): void => {
    bindings.set(local, bindings.has(local) ? null : binding);
  };
  for (const statement of moduleStatements(module)) {
    if (statement.exported === true) continue;
    if (NamespaceImportDecl.is(statement)) {
      if (NamespaceImportDecl.mode(statement) === "value") {
        add(NamespaceImportDecl.local(statement), {
          imported: "*",
          targetKind: NamespaceImportDecl.targetKind(statement),
          target: NamespaceImportDecl.target(statement),
        });
      }
    } else if (ImportDecl.is(statement)) {
      for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1) {
        if (ImportDecl.bindingMode(statement, at) !== "value") continue;
        add(ImportDecl.bindingLocal(statement, at), {
          imported: ImportDecl.bindingImported(statement, at),
          targetKind: ImportDecl.targetKind(statement),
          target: ImportDecl.target(statement),
        });
      }
    }
  }
  return bindings;
}

/**
 * A carried import row is a projection of its file's import nodes (#133): it
 * names exactly one non-exported value binding by `local`, with the same
 * `imported`, and its specifier is the node's package or resolves to the module
 * that declares the export the node's target routes `imported` to (the
 * row cannot name another module's export of the same name). A subset is allowed: the contributor
 * projection filters rows, and an unbound name fails `missing-binding`.
 * Only interpreted (owned) modules are checked; ESM modules' rows are the normalizer's invariant.
 */
function validateCarriedImports(
  file: NfProjectEnvelope["files"][number],
  resolution: NfResolutionIndex,
  diagnostics: NfDiagnostic[],
): void {
  if (file.imports.length === 0) return;
  const knownPaths = { has: (path: string) => resolution.hasModule(path) };
  const nodeBindings = nodeValueImportBindings(file.module);
  for (const row of file.imports) {
    const binding = nodeBindings.get(row.local);
    const matches =
      binding !== undefined &&
      binding !== null &&
      binding.imported === row.imported &&
      (binding.targetKind === "package"
        ? row.specifier === binding.target
        : binding.targetKind === "project" &&
          sameModule(
            resolveSpecifier(file.path, row.specifier, knownPaths),
            resolution.exportOwner(binding.target, row.imported)?.modulePath,
          ));
    if (!matches) diagnostics.push(projectInvariantDiagnostic(file.path, row.local));
  }
}

/** Both sides name one resolved module; an unresolved side matches nothing. */
function sameModule(left: string | null, right: string | undefined): boolean {
  return left !== null && left === right;
}

function expectedCellKind(record: DeclRecord): "definition" | "state" {
  return record.declKind === "VarDecl" ? "state" : "definition";
}

/** The unit's manifest rows, carried imports and ownership; nothing is resolved here. */
function validateUnit(
  basis: NfProjectionBasis,
  input: NfUnitInput,
  diagnostics: NfDiagnostic[],
): void {
  const { file, resolution } = { file: input.file, resolution: basis.resolution };
  const path = file.path;
  const declarationOwnership = basis.linkingAbi === DECLARATION_GRAIN_ABI;
  validateCarriedImports(file, resolution, diagnostics);
  if (file.module.id !== input.moduleId) diagnostics.push(projectInvariantDiagnostic(path));

  const seenOwned = new Set<string>();
  for (const owned of input.owned) {
    if (owned.modulePath !== path) {
      diagnostics.push(projectInvariantDiagnostic(owned.modulePath, owned.localName));
      continue;
    }
    if (seenOwned.has(owned.localName)) {
      diagnostics.push(
        qualificationDiagnostic("ownership-overlap", path, owned.localName, {
          binding: owned.localName,
        }),
      );
      continue;
    }
    seenOwned.add(owned.localName);
    const record = resolution.declaration({ modulePath: path, localName: owned.localName });
    if (record === undefined) {
      diagnostics.push(
        qualificationDiagnostic("ownership-gap", path, owned.localName, {
          binding: owned.localName,
        }),
      );
    } else if (
      record.declaration.id !== owned.nodeId ||
      expectedCellKind(record) !== owned.cellKind
    ) {
      diagnostics.push(projectInvariantDiagnostic(path, owned.localName));
    }
  }

  if (declarationOwnership) {
    // One declaration has one owner: a partition owns all of its names or none.
    for (const statement of moduleStatements(file.module)) {
      const names = declarationLocalNames(statement);
      const owned = names.filter((localName) => basis.owns(path, localName));
      if (owned.length > 0 && owned.length < names.length) {
        for (const localName of names) {
          diagnostics.push(
            qualificationDiagnostic("mixed-module-ownership", path, localName, {
              binding: localName,
            }),
          );
        }
      }
    }
  } else {
    // Whole-module ownership owns every top-level name (the index's locals of the module).
    for (const statement of moduleStatements(file.module)) {
      for (const name of declarationLocalNames(statement)) {
        if (!basis.owns(path, name)) {
          diagnostics.push(qualificationDiagnostic("ownership-gap", path, name, { binding: name }));
        }
      }
    }
  }

  // Row-local requirement checks. Cold preparation has already refused duplicate locals and
  // slots and rows of unowned modules (`checkRequirementRows`).
  const seenLocals = new Set<string>();
  const local = (row: {
    readonly importingModulePath: string;
    readonly localName: string;
  }): boolean => {
    if (row.importingModulePath !== path) {
      diagnostics.push(projectInvariantDiagnostic(row.importingModulePath, row.localName));
      return false;
    }
    if (seenLocals.has(row.localName)) {
      diagnostics.push(
        qualificationDiagnostic("duplicate-binding", path, row.localName, {
          binding: row.localName,
        }),
      );
      return false;
    }
    seenLocals.add(row.localName);
    return true;
  };
  const carried = (name: string) => file.imports.find((binding) => binding.local === name);

  for (const external of input.externalCandidates) {
    if (!local(external)) continue;
    const imported = carried(external.localName);
    const importedTarget = resolution.imported(path, external.localName);
    if (
      importedTarget !== undefined &&
      basis.owns(importedTarget.modulePath, importedTarget.localName)
    ) {
      diagnostics.push(
        qualificationDiagnostic("ownership-overlap", path, external.localName, {
          binding: external.localName,
        }),
      );
    } else if (
      imported === undefined ||
      !isProjectSpecifier(imported.specifier) ||
      // A client row names the declaration the import binds, so a default import's row names
      // its declaration's local name (`A` for `import A`); a server row names the export.
      (imported.imported !== external.exportName &&
        importedTarget?.localName !== external.exportName) ||
      (external.target.kind === "external-image" &&
        !isReleaseImageId(external.target.releaseImageId))
    ) {
      diagnostics.push(
        qualificationDiagnostic("unsupported-external-binding", path, external.localName, {
          binding: external.localName,
        }),
      );
    }
  }

  // A cross-host row names exactly the declaration the local resolves to, and
  // that declaration belongs to another partition of the same project.
  for (const link of input.crossHost) {
    if (!local({ importingModulePath: path, localName: link.localName })) continue;
    const target =
      resolution.local(path, link.localName) ?? resolution.imported(path, link.localName);
    if (target !== undefined && basis.owns(target.modulePath, target.localName)) {
      diagnostics.push(
        qualificationDiagnostic("ownership-overlap", path, link.localName, {
          binding: link.localName,
        }),
      );
    } else if (
      target === undefined ||
      target.modulePath !== link.serverModulePath ||
      target.localName !== link.serverLocalName
    ) {
      diagnostics.push(
        qualificationDiagnostic("unsupported-external-binding", path, link.localName, {
          binding: link.localName,
          kind: "cross-host",
        }),
      );
    }
  }

  for (const environment of input.environmentCandidates) {
    if (!local(environment)) continue;
    const imported = carried(environment.localName);
    if (
      imported === undefined ||
      isProjectSpecifier(imported.specifier) ||
      imported.specifier !== environment.specifier ||
      imported.imported !== environment.importedName
    ) {
      diagnostics.push(
        qualificationDiagnostic("unsupported-external-binding", path, environment.localName, {
          binding: environment.localName,
        }),
      );
    }
  }
}

type UnitBinding = NfUnitBindingV1;

/** Resolve every free reference of the partition's statements of this module. */
function resolveUnitBindings(
  basis: NfProjectionBasis,
  input: NfUnitInput,
  body: readonly NormNode[],
  diagnostics: NfDiagnostic[],
): {
  readonly bindings: readonly UnitBinding[];
  readonly usedExternals: readonly ExternalPartitionDependency[];
  readonly usedEnvironment: readonly EnvironmentBindingRequirement[];
} {
  const { file, resolution } = { file: input.file, resolution: basis.resolution };
  const path = file.path;
  const declarationOwnership = basis.linkingAbi === DECLARATION_GRAIN_ABI;
  const externalByLocal = new Map(input.externalCandidates.map((row) => [row.localName, row]));
  const environmentByLocal = new Map(
    input.environmentCandidates.map((row) => [row.localName, row]),
  );
  const crossHostLocals = new Set(input.crossHost.map((row) => row.localName));
  // A client unit never binds what only an inline server body reads (`freeModuleReferences`).
  const references = new Set(
    body.flatMap((child) =>
      freeModuleReferences(child, basis.jsxTagReferences, basis.projection === "client"),
    ),
  );

  const bindings: UnitBinding[] = [];
  const usedExternals: ExternalPartitionDependency[] = [];
  const usedEnvironment: EnvironmentBindingRequirement[] = [];
  for (const name of [...references].sort(compareText)) {
    const local = resolution.local(path, name);
    if (local !== undefined && basis.owns(local.modulePath, local.localName)) {
      bindings.push({
        kind: "internal-cell",
        local: name,
        to: { modulePath: local.modulePath, localName: local.localName },
      });
      continue;
    }

    const imported = file.imports.find((binding) => binding.local === name);
    const importedTarget = resolution.imported(path, name);
    // A declaration or authored import shadows a stdlib spelling. In
    // particular, an imported `Math` with no exact manifest slot must still
    // refuse missing-binding rather than silently receiving the builtin.
    if (
      imported !== undefined &&
      isProjectSpecifier(imported.specifier) &&
      importedTarget !== undefined &&
      basis.owns(importedTarget.modulePath, importedTarget.localName)
    ) {
      bindings.push({
        kind: "internal-cell",
        local: name,
        to: { modulePath: importedTarget.modulePath, localName: importedTarget.localName },
      });
      continue;
    }

    // A declared cross-host link carries no linked binding: the partition
    // row is the link, resolved by the program runtime.
    if (crossHostLocals.has(name)) continue;

    const external = externalByLocal.get(name);
    if (external !== undefined) {
      bindings.push({ kind: "external-export", local: name, slot: external.localSlot });
      usedExternals.push(external);
      continue;
    }

    const environment = environmentByLocal.get(name);
    if (environment !== undefined) {
      bindings.push({
        kind: "environment",
        local: name,
        slot: environment.localSlot,
        bindingClass: environment.bindingClass,
      });
      usedEnvironment.push(environment);
      continue;
    }

    if (
      local === undefined &&
      imported === undefined &&
      DETERMINISTIC_STDLIB_GLOBAL_NAMES.has(name)
    )
      continue;

    // A program's undeclared, unimported name is an ambient
    // reference. Program qualification owns the exact ambient table and
    // refuses every name outside it (`unknown-global`).
    if (declarationOwnership && local === undefined && imported === undefined) continue;

    diagnostics.push(qualificationDiagnostic("missing-binding", path, name, { binding: name }));
  }
  return { bindings, usedExternals, usedEnvironment };
}

/**
 * The modules this module's initialization depends on, in statement order:
 * the project module of each `SideEffectImport` and, for a value `ImportDecl`,
 * the routed declaring module of each value binding (the barrel it names is
 * identity, not evaluation). A value binding's declaring module is the one its
 * node's target routes the imported name to, so the order depends only on NF.
 * Package targets, type-only statements, re-exports and namespace
 * imports add no edge. A side-effect import of an unowned module refuses
 * `ownership-gap`: no link row or partition edge evaluates it, so its side
 * effects would silently never run.
 */
export function nfInitializationDependencies(
  basis: NfProjectionBasis,
  file: NfProjectEnvelope["files"][number],
  diagnostics: NfDiagnostic[],
): readonly string[] {
  const declarationOwnership = basis.linkingAbi === DECLARATION_GRAIN_ABI;
  const targets: string[] = [];
  for (const statement of moduleStatements(file.module)) {
    const statementTargets = new Set<string>();
    if (SideEffectImport.is(statement)) {
      const target = SideEffectImport.target(statement);
      if (
        SideEffectImport.targetKind(statement) !== "project" ||
        !isCanonicalProjectModulePath(target)
      )
        continue;
      if (!basis.ownedModulePaths.has(target)) {
        diagnostics.push(
          qualificationDiagnostic("ownership-gap", file.path, undefined, { binding: target }),
        );
      }
      statementTargets.add(target);
    } else if (
      ImportDecl.is(statement) &&
      statement.exported !== true &&
      !ImportDecl.typeOnly(statement) &&
      ImportDecl.targetKind(statement) === "project"
    ) {
      for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1) {
        if (ImportDecl.bindingMode(statement, at) !== "value") continue;
        // The node routes the binding, never a carried row: a carried
        // subset must not reorder evaluation.
        const target = basis.resolution.exportOwner(
          ImportDecl.target(statement),
          ImportDecl.bindingImported(statement, at),
        );
        if (target === undefined) continue;
        // Under declaration-grain ownership an import of another partition's
        // declaration is a cross-host link, not an initialization dependency.
        if (declarationOwnership && !basis.owns(target.modulePath, target.localName)) continue;
        statementTargets.add(target.modulePath);
      }
    }
    for (const target of statementTargets) {
      if (basis.ownedModulePaths.has(target)) targets.push(target);
    }
  }
  return targets;
}

/** The `import()` nodes of each top-level statement, in tree order. */
type DynamicImportNode = Extract<NormNode, { readonly kind: "DynamicImport" }>;
const DYNAMIC_IMPORTS = new WeakMap<NormNode, readonly DynamicImportNode[]>();

function statementDynamicImports(statement: NormNode): readonly DynamicImportNode[] {
  let found = DYNAMIC_IMPORTS.get(statement);
  if (found === undefined) {
    const nodes: DynamicImportNode[] = [];
    // `import()` never sits below a type edge.
    const walk = (node: NormNode): void => {
      if (DynamicImport.is(node)) nodes.push(node);
      forEachChild(node, walk);
    };
    walk(statement);
    found = nodes;
    DYNAMIC_IMPORTS.set(statement, found);
  }
  return found;
}

/**
 * The partition module each `import()` of a relaxed `body`, statements of `module`, names, by
 * specifier. Only a constant project specifier (`constantImportSpecifierV1`) of a partition module
 * is linked; a package or computed specifier, or a target
 * outside the partition, refuses `unsupported-construct` `DynamicImport` with
 * `replacement: "use-static-import"`. Resolution reads the basis (`hasModule`, `ownedModulePaths`),
 * so a warm successor records what the rows depend on. A missing project target was refused by
 * project validation (KST_UNRESOLVED_IMPORT); here it refuses as a target outside the partition.
 */
export function nfUnitDynamicImports(
  basis: Pick<NfProjectionBasis, "ownedModulePaths" | "resolution">,
  path: string,
  module: NormNode,
  body: readonly NormNode[],
  diagnostics: NfDiagnostic[],
): readonly NfUnitDynamicImportRowV1[] {
  const rows = new Map<string, string>();
  const knownPaths = { has: (candidate: string) => basis.resolution.hasModule(candidate) };
  for (const statement of body) {
    for (const node of statementDynamicImports(statement)) {
      const literal = constantImportSpecifierV1(module, node);
      const target =
        literal === undefined || !isProjectSpecifier(literal)
          ? null
          : resolveSpecifier(path, literal, knownPaths);
      if (target === null || !basis.ownedModulePaths.has(target)) {
        diagnostics.push(
          qualificationDiagnostic("unsupported-construct", path, undefined, {
            kind: "DynamicImport",
            replacement: "use-static-import",
            ...(literal === undefined ? {} : { specifier: literal }),
            nodeId: node.id,
          }),
        );
        continue;
      }
      rows.set(literal!, target);
    }
  }
  return [...rows]
    .sort(([left], [right]) => compareText(left, right))
    .map(([specifier, modulePath]) => ({ specifier, modulePath }));
}

function byKey<T>(rows: readonly T[], key: (row: T) => string): readonly T[] {
  return [...rows].sort((left, right) => compareText(key(left), key(right)));
}

/**
 * What importers observe: each export's binding kind, call ABI and
 * async-server-root flag, the owned cell kinds, the module profile and the exported definitions'
 * effective signatures. Read from the module's own declarations and rows only.
 */
function interfaceSummary(
  basis: NfProjectionBasis,
  input: NfUnitInput,
  exports: NfUnitV1["exports"],
  owned: NfUnitV1["owned"],
  effects: readonly NfSummaryEffectV1[] | undefined,
): NfInterfaceSummaryV1 {
  const path = input.file.path;
  return {
    exports: exports.map((row): NfSummaryExportV1 => {
      const record = basis.resolution.declaration({ modulePath: path, localName: row.localName });
      // The same rule application client material uses to pick an external row's ABI: a component
      // or a function by name (`function` or `const` arrow) is called; anything else is read live.
      const bindingKind =
        record?.declKind === "ComponentDecl"
          ? ("component" as const)
          : record !== undefined && declaredFunction(record.declaration) !== undefined
            ? ("callable" as const)
            : ("value" as const);
      const declaration = record?.declaration;
      const asyncServerRoot =
        declaration !== undefined &&
        FuncDecl.is(declaration) &&
        FuncDecl.serverTier(declaration) &&
        FuncDecl.flavor(declaration) === "async";
      return {
        name: row.exportName,
        bindingKind,
        callAbi: bindingKind === "value" ? ("live-value/1" as const) : ("linked-call/1" as const),
        ...(asyncServerRoot ? { asyncServerRoot: true as const } : {}),
      };
    }),
    owned: owned.map((row) => ({ localName: row.localName, cellKind: row.cellKind })),
    profile: input.profile,
    effects: byKey(effects ?? [], (row) => row.name).map((row) => ({
      name: row.name,
      signature: row.signature,
    })),
  };
}

const WITHHELD_STATEMENT = makeNode("Block", [], []);
/** The last client module of each source module, by body: unchanged inputs give the same node. */
const CLIENT_MODULES = new WeakMap<
  NormNode,
  { readonly body: string; readonly module: NormNode }
>();

/**
 * The module a client unit carries: `module` with each top-level statement outside `body`
 * withheld (`isWithheldStatement`), so a `"use server"` function, including one a linked view
 * appends for an inline site, or another server-owned declaration ships no code to the
 * browser. Imports and the assembly record stay; they hold no code. A module with nothing to
 * withhold is returned as is.
 */
function clientUnitModule(module: NormNode, body: readonly number[]): NormNode {
  const key = body.join(",");
  const known = CLIENT_MODULES.get(module);
  if (known?.body === key) return known.module;
  const kept = new Set(body);
  let withheld = false;
  const statements = moduleStatements(module).map((statement, index) => {
    if (
      kept.has(index) ||
      isImportStatement(statement) ||
      Assembly.is(statement) ||
      isWithheldStatement(statement)
    )
      return statement;
    withheld = true;
    return WITHHELD_STATEMENT;
  });
  const result = withheld ? makeNode("Module", module.atoms, statements) : module;
  CLIENT_MODULES.set(module, { body: key, module: result });
  return result;
}

/**
 * The site rows a client unit of `node` carries: the rows addressing NF it holds. A withheld
 * statement's rows (`clientUnitModule`) stay out of the browser with its code; the record's roster
 * id is of the canonical rows.
 */
export function nfUnitHeldSiteRows(
  rows: readonly AuthoredSiteRosterRow[],
  node: NormNode,
): readonly AuthoredSiteRosterRow[] {
  const statements = moduleStatements(node);
  return rows.filter((row) => {
    const statement =
      row.occurrencePath.length === 0 ? undefined : statements[row.occurrencePath[0]!.index];
    return statement === undefined || !isWithheldStatement(statement);
  });
}

/**
 * Whether the server runs a top-level statement of `file` that declares nothing: every load-time
 * statement of a `"use server"` module (`isServerModuleLoadStatement`), every one of a module
 * whose declarations are all server-owned, and elsewhere one that names a server-owned binding or
 * an external one (`externalLocals`, a binding the ESM image runs), other than a server function,
 * which from client code is a transport call. `deriveNfProjections` makes such a statement's whole
 * reach server-owned when the reach holds a server-owned node or a binding the ESM image runs, so
 * this direct test selects the statements its walk selected.
 */
function nfServerRunsStatement(
  basis: Pick<NfProjectionBasis, "owns" | "resolution">,
  file: Pick<NfProjectEnvelope["files"][number], "path" | "module">,
  externalLocals: ReadonlySet<string>,
): (statement: NormNode) => boolean {
  if (isServerModule(file.module)) return isServerModuleLoadStatement;
  const declared = moduleStatements(file.module)
    .filter((statement) => !isImportStatement(statement) && statement.kind !== "Assembly")
    .flatMap(declarationLocalNames);
  if (declared.length > 0 && declared.every((name) => basis.owns(file.path, name)))
    return () => true;
  return (statement) =>
    freeModuleReferences(statement, true).some((name) => {
      const target =
        basis.resolution.local(file.path, name) ?? basis.resolution.imported(file.path, name);
      if (target === undefined) return false;
      const declaration = basis.resolution.declaration(target)?.declaration;
      const external = externalLocals.has(name);
      if (
        declaration !== undefined &&
        (isServerTierFunction(declaration) ||
          (external && isCompiledCallableServerRoot(declaration)))
      )
        return false;
      return external || basis.owns(target.modulePath, target.localName);
    });
}

/**
 * Prepare one owned module's unit: validate its rows, resolve its references, compute its
 * initialization dependencies, body and exports, then encode and hash the unit once.
 */
export function prepareNfUnit(basis: NfProjectionBasis, input: NfUnitInput): NfUnitResult {
  const { file } = input;
  const path = file.path;
  const diagnostics: NfDiagnostic[] = [];
  try {
    // The issuer refuses NF its hosts' decoders would refuse (KST_ADMISSION_ARTIFACT_MISMATCH at the producer).
    validateNode(file.module);
  } catch {
    return { ok: false, stage: "validation", diagnostics: [projectInvariantDiagnostic(path)] };
  }
  validateUnit(basis, input, diagnostics);
  if (diagnostics.length > 0) return { ok: false, stage: "validation", diagnostics };

  const declarationOwnership = basis.linkingAbi === DECLARATION_GRAIN_ABI;
  const statements = moduleStatements(file.module);
  const bodyIndices = partitionStatementIndices(
    file,
    basis.projection,
    basis.owns,
    declarationOwnership,
    nfServerRunsStatement(
      basis,
      file,
      new Set(input.externalCandidates.map((row) => row.localName)),
    ),
  );
  const body = bodyIndices.map((index) => statements[index]!);
  const resolved = resolveUnitBindings(basis, input, body, diagnostics);
  const initDependencies = nfInitializationDependencies(basis, file, diagnostics);
  const dynamicImports =
    input.profile === "relaxed"
      ? nfUnitDynamicImports(basis, path, file.module, body, diagnostics)
      : [];
  if (diagnostics.length > 0)
    return { ok: false, stage: "resolution", diagnostics, initDependencies };

  const exports = body
    .flatMap((declaration) =>
      declaration.exported === true
        ? declarationLocalNames(declaration).map((name) => ({ exportName: name, localName: name }))
        : [],
    )
    .sort((left, right) => compareText(left.exportName, right.exportName));
  const owned = [...input.owned]
    .sort((left, right) => compareText(left.localName, right.localName))
    .map((row) => {
      const record = basis.resolution.declaration({ modulePath: path, localName: row.localName });
      // An arrow component, like any `const`, is initialized when its statement runs.
      return {
        localName: row.localName,
        nodeId: row.nodeId,
        cellKind: row.cellKind,
        hoisted: record !== undefined && isHoistedDeclaration(record.declaration),
      };
    });
  const module =
    basis.projection === "client" ? clientUnitModule(file.module, bodyIndices) : file.module;
  const environment = byKey(resolved.usedEnvironment, (row) => row.localSlot).map((row) => ({
    localSlot: row.localSlot,
    localName: row.localName,
    specifier: row.specifier,
    importedName: row.importedName,
    bindingClass: row.bindingClass,
  }));
  const unit: NfUnitV1 = {
    abi: "nf-unit/7",
    projection: basis.projection,
    linkingAbi: basis.linkingAbi,
    path,
    moduleId: module.id,
    // Keyed by `local` in the codec's order: the issuer's value must equal its decoded form.
    imports: byKey(file.imports, (row) => row.local).map((row) => ({
      local: row.local,
      imported: row.imported,
      specifier: row.specifier,
    })),
    profile: input.profile,
    body: bodyIndices,
    exports,
    owned,
    bindings: resolved.bindings,
    environment,
    initDependencies,
    dynamicImports,
    // Keyed rows in the codec's canonical order, so this value equals its decoded form.
    crossHost: byKey(input.crossHost, (row) => row.localSlot),
    operations: byKey(input.operations, (row) => row.serverReferenceId),
    queries: byKey(input.queries, (row) => row.queryId),
    actions: byKey(input.actions ?? [], (row) => row.declarationNodeId),
    reads: byKey(input.reads ?? [], (row) => row.queryUseSiteId),
    server:
      input.server === null
        ? null
        : {
            entries: byKey(input.server.entries, (row) => row.entryId),
            routes: byKey(input.server.routes, (row) => row.path),
            queries: [...input.server.queries].sort(
              (left, right) =>
                compareText(left.modulePath, right.modulePath) ||
                compareText(left.exportName, right.exportName),
            ),
          },
    sites: module === file.module ? input.sites : nfUnitHeldSiteRows(input.sites, module),
    summary: interfaceSummary(
      basis,
      input,
      exports,
      owned,
      input.effects?.({
        path,
        module: file.module,
        body: bodyIndices,
        bindings: resolved.bindings,
        usedExternals: resolved.usedExternals,
        exports,
      }),
    ),
  };
  let bytes: Uint8Array;
  try {
    bytes = encodeNfUnitV1(unit, module);
  } catch {
    // The issuer built a value its own codec refuses (for example server rows on a client unit).
    return { ok: false, stage: "validation", diagnostics: [projectInvariantDiagnostic(path)] };
  }
  workCount("nf.unit-encode.bytes", bytes.length);
  return {
    ok: true,
    unit,
    bytes,
    id: nfUnitIdOf(bytes),
    node: module,
    sourceModuleId: file.module.id,
    usedExternals: resolved.usedExternals,
    usedEnvironment: resolved.usedEnvironment,
  };
}
