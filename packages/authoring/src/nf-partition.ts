/**
 * Gate-owned module-grain NF partition. Callers cannot supply a
 * manifest, ownership list, or execution-directive claim.
 */
import { canonicalBytewiseCompare } from "@karst/crypto";
import { isEntityDecl } from "@karst/nf-transform";
import { isReservedCapabilitySpecifier } from "@karst/nf-transform/project";
import {
  projectPathSet,
  resolveSpecifier,
  exportedDeclarationLocalNameV1,
  moduleStatements,
  routeImportBindingV1,
  type ProjectPathLookup,
} from "@karst/nf-core";
import {
  RELAXED_PROFILE_ID,
  ASYNC_ATOM,
  ASYNC_GENERATOR_ATOM,
  declarationLocalNames,
  declaredFunction,
  forEachRuntimeChild,
  GENERATOR_ATOM,
  isProjectSpecifier,
  isServerTierFunction,
  resolveModuleExecutionSelection,
  type InterpreterExecutionDefaults,
  type ModuleExecutionSelection,
  type NfDiagnostic,
  type NfExecutionProfile,
  type NfExternalAbi,
  type NfQualificationReason,
  type NfServerRowsV1,
  type InterpreterProfile,
  type NormNode,
  type PartitionManifest,
  type SharedNfExecutionProfile,
  someRuntimeChild,
  ssrInterpretedModuleRepairParamsV1,
} from "@karst/nf-core";
import {
  Arrow,
  Block,
  ComponentDecl,
  ExprStmt,
  ForOf,
  FuncDecl,
  FunctionExpr,
  Ident,
  ImportDecl,
  InlineServerCallableDecl,
  InlineServerFunction,
  MethodProp,
  Module,
  SideEffectImport,
  StrLit,
  VarDecl,
} from "@karst/nf-core/nodes";
import type { NfColdUnits } from "@karst/nf-interpreter";

import type { DerivedProject } from "./project-derive";

type DerivedFile = DerivedProject["files"][number];

const EXECUTION_DIRECTIVES = new Set(["use esm", "use interpreter"]);
const INTERPRETER_PROFILE_DIRECTIVES = new Set(["use relaxed", "use strict-profile"]);
const NF_PARTITION_ID = "nf";
const ESM_PARTITION_ID = "esm";
const CALL_ABI = "linked-call/1" as const;
const LIVE_VALUE_ABI = "live-value/1" as const;

export type CurrentRouteOwnership =
  | {
      readonly routeId: string;
      readonly modulePath: string;
      readonly exportName: string;
      readonly executor: "module";
    }
  | {
      readonly routeId: string;
      readonly modulePath: string;
      readonly exportName: string;
      readonly executor: "interp";
    }
  | {
      readonly routeId: string;
      readonly executor: "host-auth";
    };

export interface GateNfPlan {
  readonly partitionId: string;
  /** Unified selection only: the manifest restricted to used rows . */
  readonly partition?: PartitionManifest;
  /**
   * Unified selection only: the projection's units, prepared once. The publisher
   * completes the record with the host-binding and grant tables of the used rows.
   */
  readonly prepared?: NfColdUnits;
  /** Unified selection only: the execution profile without its used-row tables. */
  readonly sharedProfile?: SharedNfExecutionProfile;
  readonly sourceModulePaths?: readonly string[];
  readonly ownedModulePaths: readonly string[];
  readonly entries: readonly {
    readonly routeId: string;
    readonly modulePath: string;
    readonly exportName: string;
  }[];
  readonly externalRequirements: readonly {
    readonly importingModulePath: string;
    readonly localName: string;
    readonly targetPartitionId: string;
    readonly exportName: string;
    readonly callAbi: NfExternalAbi;
  }[];
  readonly environment: readonly {
    readonly importingModulePath: string;
    readonly localName: string;
    readonly specifier: string;
    readonly importedName: string;
    readonly bindingClass: "capability" | "library";
  }[];
  readonly esmRequiredExports: readonly {
    readonly modulePath: string;
    readonly exportName: string;
    readonly callAbi: NfExternalAbi;
  }[];
}

/**
 * The serving rows of one owned module's server unit: its entries' identities and
 * route rows and the interpreted queries it declares. The publisher supplies them because they
 * come from its route metadata; they are prepared into the unit's bytes once, with the unit.
 */
export type InterpretedServerRowsOf = (
  modulePath: string,
  partition: { readonly partitionId: string; readonly entries: GateNfPlan["entries"] },
) => NfServerRowsV1;

export type ServerPartitionPlanResult =
  | { readonly ok: true; readonly linked?: GateNfPlan }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

function compareText(left: string, right: string): number {
  return canonicalBytewiseCompare(left, right);
}

function qualificationDiagnostic(
  reason: NfQualificationReason,
  modulePath?: string,
  localName?: string,
  detail: Readonly<Record<string, unknown>> = {},
): NfDiagnostic {
  return Object.freeze({
    code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
    fault: "user" as const,
    reason,
    ...(modulePath === undefined ? {} : { modulePath }),
    ...(localName === undefined ? {} : { localName }),
    repair: Object.freeze({
      id: "choose-supported-execution-profile",
      params: Object.freeze({ reason, ...detail }),
    }),
  });
}

function canonicalDiagnostics(diagnostics: readonly NfDiagnostic[]): readonly NfDiagnostic[] {
  const unique = new Map<string, NfDiagnostic>();
  for (const diagnostic of diagnostics) unique.set(JSON.stringify(diagnostic), diagnostic);
  return [...unique.values()].sort(
    (left, right) =>
      compareText(left.modulePath ?? "", right.modulePath ?? "") ||
      compareText(left.localName ?? "", right.localName ?? "") ||
      compareText(left.reason, right.reason),
  );
}

/** Leading `ExprStmt(StrLit)` values: the directive prologue NF keeps as inert statements. */
function leadingStrings(statements: readonly NormNode[]): string[] {
  const texts: string[] = [];
  for (const statement of statements) {
    if (!ExprStmt.is(statement)) break;
    const expression = ExprStmt.expression(statement);
    if (!StrLit.is(expression)) break;
    texts.push(StrLit.value(expression));
  }
  return texts;
}

/** The Block body's statements of a callable node, or undefined (expression-bodied arrows, other kinds). */
function callableBodyStatements(node: NormNode): readonly NormNode[] | undefined {
  const body = FuncDecl.is(node)
    ? FuncDecl.body(node)
    : ComponentDecl.is(node)
      ? ComponentDecl.body(node)
      : InlineServerCallableDecl.is(node)
        ? InlineServerCallableDecl.body(node)
        : InlineServerFunction.is(node)
          ? InlineServerFunction.body(node)
          : FunctionExpr.is(node)
            ? FunctionExpr.body(node)
            : Arrow.is(node)
              ? Arrow.body(node)
              : undefined;
  return body !== undefined && Block.is(body)
    ? (Block.statements(body) as readonly NormNode[])
    : undefined;
}

/** Local names of callables whose body prologue holds an execution or profile directive. */
function scopedDirectiveCallables(module: NormNode): readonly (string | undefined)[] {
  const names: (string | undefined)[] = [];
  const visit = (node: NormNode, hint: string | undefined): void => {
    const body = callableBodyStatements(node);
    if (
      body !== undefined &&
      leadingStrings(body).some(
        (text) => EXECUTION_DIRECTIVES.has(text) || INTERPRETER_PROFILE_DIRECTIVES.has(text),
      )
    ) {
      names.push(
        FuncDecl.is(node)
          ? FuncDecl.name(node)
          : ComponentDecl.is(node)
            ? ComponentDecl.name(node)
            : InlineServerCallableDecl.is(node)
              ? InlineServerCallableDecl.name(node)
              : FunctionExpr.is(node)
                ? (FunctionExpr.name(node) ?? hint)
                : hint,
      );
    }
    // A `const name = () => …` or `{ name() {} }` callable is named by its binding.
    let named: NormNode | undefined;
    let name: string | undefined;
    if (VarDecl.is(node)) {
      const target = VarDecl.target(node);
      named = VarDecl.init(node);
      name = Ident.is(target) ? Ident.name(target) : undefined;
    } else if (MethodProp.is(node)) {
      named = MethodProp.method(node);
      name = MethodProp.key(node);
    }
    forEachRuntimeChild(node, (child: NormNode) =>
      visit(child, child === named ? name : undefined),
    );
  };
  visit(module, undefined);
  return names;
}

/** Execution directives of one module, independent of its projection. */
export interface SourceExecutionDirectives {
  /** Module `"use interpreter"`. */
  readonly forceNf: boolean;
  /** Module `"use esm"`. */
  readonly forceEsm: boolean;
  /** The module interpreter profile selected by `"use relaxed"` or `"use strict-profile"`. */
  readonly interpreterProfile?: InterpreterProfile;
  /** The module `"use server"` directive (the `Module` atom). */
  readonly serverDirective: boolean;
  /** A module `"use client"` directive. */
  readonly clientDirective: boolean;
}

/** One module's directives and its KST_EXECUTION_PROFILE_UNSUPPORTED refusals. */
export interface ModuleExecutionDirectivesV1 {
  readonly directives: SourceExecutionDirectives;
  readonly diagnostics: readonly NfDiagnostic[];
}

interface ModuleExecutionDirectiveFacts {
  readonly directives: SourceExecutionDirectives;
  readonly conflictingExecution: boolean;
  readonly conflictingProfile: boolean;
  readonly scoped: readonly (string | undefined)[];
}

const MODULE_EXECUTION_DIRECTIVES_V1 = new WeakMap<NormNode, ModuleExecutionDirectiveFacts>();

function moduleExecutionDirectiveFacts(module: NormNode): ModuleExecutionDirectiveFacts {
  const prior = MODULE_EXECUTION_DIRECTIVES_V1.get(module);
  if (prior !== undefined) return prior;
  if (!Module.is(module)) throw new TypeError("execution directives are read from a Module");
  const prologue = leadingStrings(Module.statements(module));
  const conflictingProfile =
    prologue.includes("use strict-profile") && prologue.includes("use relaxed");
  const interpreterProfile: InterpreterProfile | undefined = conflictingProfile
    ? undefined
    : prologue.includes("use strict-profile")
      ? "strict"
      : prologue.includes("use relaxed")
        ? "relaxed"
        : undefined;
  const forceNf = prologue.includes("use interpreter");
  const forceEsm = prologue.includes("use esm");
  const facts = Object.freeze({
    directives: Object.freeze({
      forceNf,
      forceEsm,
      ...(interpreterProfile === undefined ? {} : { interpreterProfile }),
      serverDirective: Module.serverDirective(module),
      clientDirective: prologue.includes("use client"),
    }),
    conflictingExecution: forceNf && forceEsm,
    conflictingProfile,
    scoped: Object.freeze(scopedDirectiveCallables(module)),
  });
  MODULE_EXECUTION_DIRECTIVES_V1.set(module, facts);
  return facts;
}

/**
 * The module's execution directives, read from NF: the `"use server"` atom and
 * the leading string statements, plus KST_EXECUTION_PROFILE_UNSUPPORTED refusals for conflicting module
 * directives and for execution directives in a function body. Cached per
 * module node; projection rules are the caller's.
 */
export function executionDirectivesOfModuleV1(
  module: NormNode,
  path: string,
): ModuleExecutionDirectivesV1 {
  const facts = moduleExecutionDirectiveFacts(module);
  const diagnostics: NfDiagnostic[] = [];
  if (facts.conflictingExecution) {
    diagnostics.push(
      qualificationDiagnostic("conflicting-execution-directives", path, undefined, {
        binding: path,
      }),
    );
  }
  if (facts.conflictingProfile) {
    diagnostics.push(
      qualificationDiagnostic("conflicting-profile-directives", path, undefined, { binding: path }),
    );
  }
  for (const localName of facts.scoped) {
    diagnostics.push(
      qualificationDiagnostic("unsupported-execution-directive-scope", path, localName, {
        binding: localName ?? path,
      }),
    );
  }
  return { directives: facts.directives, diagnostics };
}

interface ModuleDirectiveFacts {
  readonly path: string;
  readonly projection: "server" | "client";
  readonly forceNf: boolean;
  readonly forceEsm: boolean;
}

function scanModuleDirectives(
  project: DerivedProject,
  diagnostics: NfDiagnostic[],
): ReadonlyMap<string, ModuleDirectiveFacts> {
  const facts = new Map<string, ModuleDirectiveFacts>();
  for (const file of project.files) {
    const snapshot = executionDirectivesOfModuleV1(file.module.nf, file.path);
    diagnostics.push(...snapshot.diagnostics);
    const { forceNf, forceEsm, serverDirective: hasServerDirective } = snapshot.directives;
    const hasServerTier = file.module.serverTierFnNodes.size > 0;
    const projection: "server" | "client" =
      hasServerDirective || hasServerTier ? "server" : "client";
    facts.set(file.path, { path: file.path, projection, forceNf, forceEsm });
  }
  return facts;
}

function reach(
  roots: readonly string[],
  edges: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const seen = new Set<string>();
  const pending = [...roots];
  while (pending.length > 0) {
    const path = pending.pop()!;
    if (seen.has(path)) continue;
    seen.add(path);
    for (const next of edges.get(path) ?? []) pending.push(next);
  }
  return seen;
}

/**
 * Runtime module edges: each value import's routed
 * declaring module (the manifest) and each project module a `SideEffectImport`
 * evaluates. Type-only statements and re-exports add none; CSS is not a module.
 */
function projectImportEdges(project: DerivedProject, rendering = false): Map<string, string[]> {
  const edges = new Map<string, string[]>();
  const filesByPath = new Map(project.files.map((file) => [file.path, file]));
  const moduleAt = (path: string) => filesByPath.get(path)?.module.nf;
  for (const file of project.files) {
    const targets = new Set<string>();
    for (const statement of moduleStatements(file.module.nf)) {
      if (SideEffectImport.is(statement)) {
        const target = SideEffectImport.target(statement);
        if (SideEffectImport.targetKind(statement) === "project" && filesByPath.has(target))
          targets.add(target);
        continue;
      }
      if (
        !ImportDecl.is(statement) ||
        statement.exported === true ||
        ImportDecl.targetKind(statement) !== "project"
      )
        continue;
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        if (ImportDecl.bindingMode(statement, index) !== "value") continue;
        const imported = ImportDecl.bindingImported(statement, index);
        const target = ImportDecl.target(statement);
        const targetFile = filesByPath.get(
          routeImportBindingV1(target, imported, moduleAt) ?? target,
        );
        if (targetFile === undefined) continue;
        if (rendering) {
          const declaration = moduleStatements(targetFile.module.nf).find((node) =>
            declarationLocalNames(node).includes(imported),
          );
          if (declaration?.kind === "FuncDecl" && isServerTierFunction(declaration)) continue;
        }
        targets.add(targetFile.path);
      }
    }
    edges.set(file.path, [...targets].sort(compareText));
  }
  return edges;
}

function callableExport(project: DerivedProject, modulePath: string, exportName: string): boolean {
  return callableExportOf(
    project.files.find((entry) => entry.path === modulePath),
    exportName,
  );
}

/** Whether `file` exports a function as `exportName`, `default` included. */
function callableExportOf(file: DerivedFile | undefined, exportName: string): boolean {
  if (file === undefined) return false;
  const localName = exportedDeclarationLocalNameV1(file.module.nf, exportName);
  if (localName === undefined) return false;
  for (const child of moduleStatements(file.module.nf)) {
    if (!declarationLocalNames(child).includes(localName)) continue;
    // InlineServerFunction cannot reach here (it binds no name to export).
    // A `const` arrow is a function by name too.
    return declaredFunction(child) !== undefined || InlineServerCallableDecl.is(child);
  }
  return false;
}

function hasMandatoryEsmEmission(project: DerivedProject, path: string): boolean {
  const file = project.files.find((entry) => entry.path === path);
  if (file === undefined) return false;
  return file.module.componentNodes.size > 0 || moduleStatements(file.module.nf).some(isEntityDecl);
}

const COMPILED_ONLY_FUNCTION_FLAVORS = new Set([ASYNC_ATOM, GENERATOR_ATOM, ASYNC_GENERATOR_ATOM]);

/**
 * The bounded linked interpreter is synchronous. These markers are syntax
 * properties, not declaration kinds, so the ordinary kind posture cannot see
 * them. Refuse them while the gate still owns activation rather than letting
 * the interpreter discover one after a candidate has been constructed.
 */
function containsCompiledOnlyMarker(node: NormNode): boolean {
  if (
    // A server-tier FuncDecl keeps today's exemption: its flavor follows the tier marker.
    (FuncDecl.is(node) &&
      !FuncDecl.serverTier(node) &&
      COMPILED_ONLY_FUNCTION_FLAVORS.has(FuncDecl.flavor(node) ?? "")) ||
    (Arrow.is(node) && Arrow.async(node)) ||
    (FunctionExpr.is(node) && FunctionExpr.flavor(node) !== "ordinary") ||
    (ForOf.is(node) && ForOf.await(node))
  ) {
    return true;
  }
  // Runtime-analysis walk: markers are executable syntax, never inside a type.
  return someRuntimeChild(node, containsCompiledOnlyMarker);
}

function compiledOnlyMarkerDiagnostics(
  project: DerivedProject,
  ownedModulePaths: readonly string[],
): readonly NfDiagnostic[] {
  const diagnostics: NfDiagnostic[] = [];
  const filesByPath = new Map(project.files.map((file) => [file.path, file]));
  for (const modulePath of ownedModulePaths) {
    const file = filesByPath.get(modulePath);
    if (file === undefined) continue;
    for (const top of moduleStatements(file.module.nf)) {
      if (!containsCompiledOnlyMarker(top)) continue;
      const localNames = declarationLocalNames(top);
      const localName = localNames.length === 1 ? localNames[0] : undefined;
      diagnostics.push(
        qualificationDiagnostic("unsupported-construct", modulePath, localName, {
          binding: localName ?? modulePath,
        }),
      );
    }
  }
  return diagnostics;
}

export function deriveServerPartitionPlan(input: {
  readonly project: DerivedProject;
  readonly routes: readonly CurrentRouteOwnership[];
  readonly profile: NfExecutionProfile;
}): ServerPartitionPlanResult {
  const diagnostics: NfDiagnostic[] = [];
  if (input.profile.projection !== "server" || input.profile.id !== "bounded-nf/server-v1") {
    diagnostics.push(qualificationDiagnostic("unsupported-profile"));
  }
  const facts = scanModuleDirectives(input.project, diagnostics);
  if (diagnostics.length > 0) {
    return { ok: false, diagnostics: canonicalDiagnostics(diagnostics) };
  }

  const moduleRoutes = input.routes.filter(
    (route): route is Exclude<CurrentRouteOwnership, { executor: "host-auth" }> =>
      route.executor === "module" || route.executor === "interp",
  );
  const esmRouteModules = new Set<string>();
  for (const route of moduleRoutes) {
    if (route.executor === "interp") continue;
    if (!facts.get(route.modulePath)?.forceNf) esmRouteModules.add(route.modulePath);
  }

  const forcedNf = [...facts.values()].filter((row) => row.forceNf && row.projection === "server");
  if (forcedNf.length === 0) {
    return { ok: true };
  }

  const importEdges = projectImportEdges(input.project);
  const forcedNfPaths = new Set(forcedNf.map((row) => row.path));
  const forcedEsmPaths = new Set(
    [...facts.values()].filter((row) => row.forceEsm).map((row) => row.path),
  );
  const mandatoryEsm = new Set<string>();
  for (const file of input.project.files) {
    if (hasMandatoryEsmEmission(input.project, file.path)) mandatoryEsm.add(file.path);
  }

  const esmRoots = [
    ...new Set([
      ...[...facts.values()].filter((row) => !row.forceNf).map((row) => row.path),
      ...esmRouteModules,
      ...forcedEsmPaths,
      ...mandatoryEsm,
    ]),
  ].sort(compareText);

  for (const root of esmRoots) {
    if (forcedNfPaths.has(root)) {
      diagnostics.push(
        qualificationDiagnostic("mixed-module-ownership", root, undefined, { binding: root }),
      );
    }
  }

  const esmReached = reach(esmRoots, importEdges);
  for (const path of esmReached) {
    if (!forcedNfPaths.has(path)) continue;
    diagnostics.push(
      qualificationDiagnostic("mixed-module-ownership", path, undefined, { binding: path }),
    );
  }
  for (const [from, targets] of importEdges) {
    if (!esmReached.has(from) && !esmRoots.includes(from)) continue;
    for (const target of targets) {
      if (!forcedNfPaths.has(target)) continue;
      diagnostics.push(
        qualificationDiagnostic("mixed-module-ownership", target, undefined, { binding: target }),
      );
    }
  }

  const nfImportEdges = new Map<string, string[]>();
  for (const [from, targets] of importEdges) {
    nfImportEdges.set(
      from,
      targets.filter(
        (target) =>
          !forcedEsmPaths.has(target) && !esmReached.has(target) && !mandatoryEsm.has(target),
      ),
    );
  }
  const nfOwned = reach([...forcedNfPaths], nfImportEdges);
  for (const path of nfOwned) {
    if (esmReached.has(path) || forcedEsmPaths.has(path) || mandatoryEsm.has(path)) {
      diagnostics.push(
        qualificationDiagnostic("mixed-module-ownership", path, undefined, { binding: path }),
      );
    }
    const fact = facts.get(path);
    if (fact !== undefined && fact.projection !== "server" && !forcedNfPaths.has(path)) {
      continue;
    }
  }

  if (diagnostics.length > 0) {
    return { ok: false, diagnostics: canonicalDiagnostics(diagnostics) };
  }

  const ownedModulePaths = [...nfOwned].sort(compareText);
  const ownedSet = new Set(ownedModulePaths);
  diagnostics.push(...compiledOnlyMarkerDiagnostics(input.project, ownedModulePaths));
  for (const route of moduleRoutes) {
    if (route.executor !== "interp" || !ownedSet.has(route.modulePath)) continue;
    diagnostics.push(
      qualificationDiagnostic("ownership-overlap", route.modulePath, route.exportName, {
        binding: route.exportName,
      }),
    );
  }
  const entries = moduleRoutes
    .filter((route) => route.executor === "module" && ownedSet.has(route.modulePath))
    .map((route) => ({
      routeId: route.routeId,
      modulePath: route.modulePath,
      exportName: route.exportName,
    }))
    .sort(
      (left, right) =>
        compareText(left.modulePath, right.modulePath) ||
        compareText(left.exportName, right.exportName),
    );

  const seenEntryIds = new Set<string>();
  for (const entry of entries) {
    if (seenEntryIds.has(entry.routeId)) {
      diagnostics.push(
        qualificationDiagnostic("invalid-entry", entry.modulePath, entry.exportName, {
          entry: entry.routeId,
        }),
      );
    }
    seenEntryIds.add(entry.routeId);
  }

  const filesByPath = new Map(input.project.files.map((file) => [file.path, file]));
  const knownPaths = projectPathSet(input.project.files);
  const externalRequirements: GateNfPlan["externalRequirements"][number][] = [];
  const environment: GateNfPlan["environment"][number][] = [];
  const esmRequiredExports: GateNfPlan["esmRequiredExports"][number][] = [];
  const seenExternal = new Set<string>();
  const seenEnvironment = new Set<string>();

  for (const path of ownedModulePaths) {
    const file = filesByPath.get(path);
    if (file === undefined) continue;
    for (const binding of file.imports) {
      if (isProjectSpecifier(binding.specifier)) {
        const targetPath = resolveSpecifier(path, binding.specifier, knownPaths);
        if (targetPath === null) continue;
        if (ownedSet.has(targetPath)) continue;
        if (!callableExport(input.project, targetPath, binding.imported)) {
          diagnostics.push(
            qualificationDiagnostic("unsupported-external-binding", path, binding.local, {
              binding: binding.local,
            }),
          );
          continue;
        }
        const key = `${path}\0${binding.local}`;
        if (seenExternal.has(key)) continue;
        seenExternal.add(key);
        externalRequirements.push({
          importingModulePath: path,
          localName: binding.local,
          targetPartitionId: ESM_PARTITION_ID,
          exportName: binding.imported,
          callAbi: CALL_ABI,
        });
        esmRequiredExports.push({
          modulePath: targetPath,
          exportName: binding.imported,
          callAbi: CALL_ABI,
        });
        continue;
      }
      const key = `${path}\0${binding.local}`;
      if (seenEnvironment.has(key)) continue;
      seenEnvironment.add(key);
      if (!isReservedCapabilitySpecifier(binding.specifier)) {
        diagnostics.push(
          qualificationDiagnostic("unsupported-external-binding", path, binding.local, {
            binding: binding.local,
          }),
        );
        continue;
      }
      environment.push({
        importingModulePath: path,
        localName: binding.local,
        specifier: binding.specifier,
        importedName: binding.imported,
        bindingClass: "capability",
      });
    }
  }

  for (const [from, targets] of importEdges) {
    if (!ownedSet.has(from)) continue;
    for (const target of targets) {
      if (!ownedSet.has(target) && esmReached.has(from) && ownedSet.has(from)) {
        diagnostics.push(qualificationDiagnostic("dependency-cycle", from));
      }
    }
  }

  if (diagnostics.length > 0) {
    return { ok: false, diagnostics: canonicalDiagnostics(diagnostics) };
  }

  const uniqueRequired = new Map<string, GateNfPlan["esmRequiredExports"][number]>();
  for (const row of esmRequiredExports) {
    uniqueRequired.set(`${row.modulePath}\0${row.exportName}`, row);
  }

  return {
    ok: true,
    linked: {
      partitionId: NF_PARTITION_ID,
      ownedModulePaths,
      entries,
      externalRequirements: [...externalRequirements].sort(
        (left, right) =>
          compareText(left.importingModulePath, right.importingModulePath) ||
          compareText(left.localName, right.localName),
      ),
      environment: [...environment].sort(
        (left, right) =>
          compareText(left.importingModulePath, right.importingModulePath) ||
          compareText(left.localName, right.localName),
      ),
      esmRequiredExports: [...uniqueRequired.values()].sort(
        (left, right) =>
          compareText(left.modulePath, right.modulePath) ||
          compareText(left.exportName, right.exportName),
      ),
    },
  };
}

export const NF_PARTITION = NF_PARTITION_ID;
export const ESM_PARTITION = ESM_PARTITION_ID;
export const LINKED_CALL_ABI = CALL_ABI;

export interface ApplicationExecutionPlan {
  readonly modules: readonly (ModuleExecutionSelection & { readonly modulePath: string })[];
}

/**
 * One project module's execution selection from its own source and the project defaults, with its
 * directive refusals. A module with diagnostics fails the plan whether or not it has a selection.
 */
export function applicationExecutionSelectionV1(
  file: DerivedProject["files"][number],
  defaults: InterpreterExecutionDefaults,
): Readonly<{
  selection: ModuleExecutionSelection | undefined;
  serverDirective: boolean;
  diagnostics: readonly NfDiagnostic[];
}> {
  const snapshot = executionDirectivesOfModuleV1(file.module.nf, file.path);
  const selected = resolveModuleExecutionSelection({
    directives: snapshot.directives,
    defaults,
    sourceOwner: "project",
  });
  return {
    selection: selected.ok ? selected.selection : undefined,
    serverDirective: snapshot.directives.serverDirective,
    diagnostics: selected.ok
      ? snapshot.diagnostics
      : [...snapshot.diagnostics, qualificationDiagnostic(selected.reason, file.path)],
  };
}

/** Resolve each module from its own source; an importer never changes its profile. */
export function deriveApplicationExecutionPlan(input: {
  readonly project: DerivedProject;
  readonly defaults: InterpreterExecutionDefaults;
  readonly ssr: boolean;
  readonly renderingRoots: readonly string[];
}):
  | { readonly ok: true; readonly plan: ApplicationExecutionPlan }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] } {
  const diagnostics: NfDiagnostic[] = [];
  const modules: ApplicationExecutionPlan["modules"][number][] = [];
  const serverOnly = new Set<string>();
  for (const file of input.project.files) {
    const selected = applicationExecutionSelectionV1(file, input.defaults);
    diagnostics.push(...selected.diagnostics);
    if (selected.selection === undefined) continue;
    modules.push(Object.freeze({ modulePath: file.path, ...selected.selection }));
    if (selected.serverDirective) serverOnly.add(file.path);
  }
  if (input.ssr) {
    const edges = projectImportEdges(input.project, true);
    // A server import is a transport boundary, not an SSR rendering dependency.
    const renderingEdges = new Map(
      [...edges].map(([path, targets]) => [
        path,
        targets.filter((target) => !serverOnly.has(target)),
      ]),
    );
    const rendered = reach(input.renderingRoots, renderingEdges);
    for (const row of modules) {
      // SSR renders compiled markup only: a rendered module must be ESM on both hosts.
      if (
        !rendered.has(row.modulePath) ||
        (row.client === "esm" && row.server === "esm") ||
        serverOnly.has(row.modulePath)
      )
        continue;
      diagnostics.push(
        qualificationDiagnostic("unsupported-projection", row.modulePath, undefined, {
          ...ssrInterpretedModuleRepairParamsV1(row.modulePath),
          profile: row.interpreterProfile,
        }),
      );
    }
  }
  return diagnostics.length > 0
    ? { ok: false, diagnostics: canonicalDiagnostics(diagnostics) }
    : {
        ok: true,
        plan: Object.freeze({
          modules: Object.freeze(modules.sort((a, b) => compareText(a.modulePath, b.modulePath))),
        }),
      };
}

/** The relaxed posture meters NF deterministically and has no external-metering mode. */
function relaxedPosture(posture: NfExecutionProfile["activationResources"]) {
  return {
    fuel: posture.fuel,
    allocation: posture.allocation,
    deadlineMs: posture.deadlineMs,
    nfMetering: "deterministic" as const,
  };
}

/**
 * The facts one importer's server-side candidate rows read about its targets: the target file
 * and project specifier resolution. A warm caller answers them per module.
 */
export interface ApplicationServerBindingFacts {
  readonly fileAt: (path: string) => DerivedFile | undefined;
  readonly knownPaths: ProjectPathLookup;
}

/** The facts of one complete derived project. */
export function applicationServerBindingFactsOf(
  project: DerivedProject,
): ApplicationServerBindingFacts {
  const files = new Map(project.files.map((file) => [file.path, file]));
  return { fileAt: (path) => files.get(path), knownPaths: projectPathSet(project.files) };
}

/**
 * How interpreted server code binds an ESM export: a function by name is called, a plain value
 * binds live (`live-value/1`, as on the client). Components and collections have
 * no server value the ESM image exports, so a server declaration that reads one is refused.
 */
export function serverExternalBinding(
  facts: Pick<ApplicationServerBindingFacts, "fileAt">,
  modulePath: string,
  exportName: string,
):
  | { readonly callAbi: NfExternalAbi }
  | { readonly refused: "component" | "entity" | "declaration" } {
  const file = facts.fileAt(modulePath);
  if (callableExportOf(file, exportName)) return { callAbi: CALL_ABI };
  if (file === undefined) return { refused: "declaration" };
  // A default import names the declaration flagged `defaultExport`.
  const localName = exportedDeclarationLocalNameV1(file.module.nf, exportName);
  if (localName === undefined) return { refused: "declaration" };
  if (file.module.componentNodes.has(localName)) return { refused: "component" };
  if (file.module.entityNodes.has(localName)) return { refused: "entity" };
  const declaration = moduleStatements(file.module.nf).find((child) =>
    declarationLocalNames(child).includes(localName),
  );
  return declaration !== undefined &&
    VarDecl.is(declaration) &&
    !file.module.queryNodes.has(localName)
    ? { callAbi: LIVE_VALUE_ABI }
    : { refused: "declaration" };
}

type ExternalRow = PartitionManifest["externalPartitions"][number];
type EnvironmentRow = PartitionManifest["environment"][number];

/** One owned module's candidate rows and the facts the used rows need afterwards. */
export interface ApplicationServerModuleCandidates {
  readonly external: readonly ExternalRow[];
  readonly environment: readonly EnvironmentRow[];
  /** By local slot: the ESM module a candidate external row targets. */
  readonly targets: ReadonlyMap<string, { readonly modulePath: string }>;
  /** By local slot: the refusal reported when a unit uses that candidate row. */
  readonly unsupported: ReadonlyMap<string, NfDiagnostic>;
}

/**
 * One owned module's candidate external and environment rows (the cold manifest's rows of that
 * importer, in import order). Authority follows the units' used rows, not this list.
 */
export function applicationServerModuleCandidatesOf(input: {
  readonly facts: ApplicationServerBindingFacts;
  readonly modulePath: string;
  readonly imports: DerivedFile["imports"];
  /** The interpreted modules; an import of one is not external. */
  readonly ownedPaths: ReadonlySet<string>;
}): ApplicationServerModuleCandidates {
  const external: ExternalRow[] = [];
  const environment: EnvironmentRow[] = [];
  const targets = new Map<string, { readonly modulePath: string }>();
  const unsupported = new Map<string, NfDiagnostic>();
  const { modulePath } = input;
  for (const binding of input.imports) {
    const localSlot = `${modulePath}#${binding.local}`;
    if (isProjectSpecifier(binding.specifier)) {
      const target = resolveSpecifier(modulePath, binding.specifier, input.facts.knownPaths);
      if (target === null || input.ownedPaths.has(target)) continue;
      const bound = serverExternalBinding(input.facts, target, binding.imported);
      if ("refused" in bound) {
        unsupported.set(
          localSlot,
          qualificationDiagnostic("unsupported-external-binding", modulePath, binding.local, {
            binding: binding.local,
            kind: bound.refused,
            projection: "server",
            callee: `${target}#${binding.imported}`,
          }),
        );
      }
      targets.set(localSlot, { modulePath: target });
      external.push({
        localSlot,
        importingModulePath: modulePath,
        localName: binding.local,
        target: { kind: "same-image", partitionId: ESM_PARTITION_ID },
        exportName: binding.imported,
        callAbi: "callAbi" in bound ? bound.callAbi : CALL_ABI,
      });
    } else {
      environment.push({
        localSlot,
        importingModulePath: modulePath,
        localName: binding.local,
        specifier: binding.specifier,
        importedName: binding.imported,
        bindingClass: isReservedCapabilitySpecifier(binding.specifier) ? "capability" : "library",
      });
    }
  }
  return { external, environment, targets, unsupported };
}

/**
 * The server projection's execution profile before its used-row tables (`hostBindings` and
 * `callGrants` empty): the strict profile is the linked profile, the relaxed one its posture.
 */
export function applicationServerExecutionProfileOf(
  profile: NfExecutionProfile,
  defaults: InterpreterExecutionDefaults,
  modules: SharedNfExecutionProfile["modules"],
): SharedNfExecutionProfile {
  return {
    id: "unified-interpreter/v1",
    sourceOwner: "project",
    projection: "server",
    defaults: {
      defaultExecutor: defaults.defaultExecutor,
      interpreterProfile: defaults.interpreterProfile,
    },
    programProfile: null,
    modules,
    hostBindings: [],
    callGrants: [],
    strict: profile,
    relaxed: {
      id: RELAXED_PROFILE_ID,
      projection: "server",
      interpreterAbi: profile.interpreterAbi,
      externalCallAbi: CALL_ABI,
      liveValueAbi: LIVE_VALUE_ABI,
      crossing: "relaxed",
      activationResources: relaxedPosture(profile.activationResources),
      invocationResources: relaxedPosture(profile.invocationResources),
    },
  };
}
