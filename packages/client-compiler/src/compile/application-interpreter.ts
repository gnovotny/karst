import { workCount, workTimed } from "@karst/crypto/work";
import {
  applicationInlineServerView,
  deriveNfProjectionsCold,
  MODULE_SCOPE_ACTION_REPLACEMENT,
  nfResolutionOf,
  serverFormDiagnostic,
  prepareNfRecordCold,
  qualifyNfRecordAtIssuer,
  type PreparedNfRecord,
  type NfResolutionIndex,
  type NfProjections,
} from "@karst/nf-interpreter";
import {
  nativeRouteRoutingOfProjectV1,
  projectExportRowsV1,
  type NormProject,
} from "@karst/nf-transform";
import {
  childAt,
  collectInlineServerFunctionSites,
  moduleStatements,
  ssrInterpretedModuleRepairParamsV1,
  type DeclNode,
  type InlineServerFunctionOccurrenceSubject,
  type NormNode,
} from "@karst/nf-core";
import {
  buildDeclIndex,
  declarationLocalNames,
  declaredFunction,
  nativeDataDeclarationParts,
  isProjectSpecifier,
  isServerModule,
  isServerTierFunction,
  RELAXED_PROFILE_ID,
  RELAXED_CLIENT_INVOCATION_RESOURCES,
  resolveModuleExecutionSelection,
  type CrossHostLinkRequirement,
  type InterpreterExecutionDefaults,
  type NfCrossHostRowV1,
  type NfActionStubRowV1,
  type NfDiagnostic,
  type NfOperationStubRowV1,
  type NfProjectEnvelope,
  type NfQueryStubRowV1,
  type InterpreterProfile,
  type ModuleExecutor,
  type PartitionManifest,
  type RoutingConfigurationV1,
  type SharedHostBinding,
  type SharedNfExecutionProfile,
} from "@karst/nf-core";
import {
  authoredSiteRosterContentIdV1,
  nativeDirectiveBindingName,
  type AuthoredSiteRosterRow,
} from "@karst/atlas";
import { nativeDirectiveFunctionId } from "@karst/server-operation/query/native-identity";
import {
  Block,
  Call,
  ComponentDecl,
  ExprStmt,
  Ident,
  Member,
  RouterClientActionDecl,
  RouterServerActionDecl,
  RouterServerQueryDecl,
  SideEffectImport,
  StrLit,
  VarDecl,
} from "@karst/nf-core/nodes";
import {
  ClientCompileError,
  ClientHeldExportError,
  ClientSharedQuerySourceError,
  type AdmittedServerOperationStub,
  type NativeRouterQueryStub,
} from "./contracts";
import { moduleScopeSlot } from "@karst/client-runtime/image-shared";
import type { InterpretedClientTransportV1 } from "./interpreted-client-transport";
import { interpretedQueryReadRowsOfModuleV1 } from "./interpreted-query-read-rows";
import { fileRoutesView } from "./file-routes";
import { lazyRouteRowsView } from "./lazy-route-rows";

export class ApplicationClientAdmissionError extends Error {
  readonly code = "KST_EXECUTION_PROFILE_UNSUPPORTED";
  readonly fault = "user";
  readonly diagnostics: readonly NfDiagnostic[];
  readonly repair: NfDiagnostic["repair"];
  constructor(diagnostics: readonly NfDiagnostic[]) {
    // Name every refused row: `KST_EXECUTION_PROFILE_UNSUPPORTED: interpreter admission refused: unknown-global
    // FormData in src/app.tsx; …`.
    super(
      `${diagnostics[0]?.code ?? "KST_EXECUTION_PROFILE_UNSUPPORTED"}: interpreter admission refused: ${diagnostics
        .map((row) => {
          const binding = row.repair.params.binding;
          const subject = typeof binding === "string" ? binding : row.localName;
          const where =
            subject !== undefined && row.modulePath !== undefined && subject !== row.modulePath
              ? `${subject} in ${row.modulePath}`
              : (subject ?? row.modulePath);
          return where === undefined ? row.reason : `${row.reason} ${where}`;
        })
        .join("; ")}`,
    );
    this.diagnostics = diagnostics;
    this.repair = diagnostics[0]!.repair;
  }
}

const RESOURCES = Object.freeze({
  fuel: 100_000,
  allocation: 100_000,
  deadlineMs: 5_000,
  nfMetering: "deterministic" as const,
});

/** The relaxed member's module initialization: Melty Karts loads in 142,155 fuel. */
const RELAXED_ACTIVATION_RESOURCES = Object.freeze({ ...RESOURCES, fuel: 250_000 });

export interface ApplicationClientInput {
  readonly project: NormProject;
  readonly defaults: InterpreterExecutionDefaults & {
    readonly routing?: RoutingConfigurationV1;
    /** `execution.attachmentHooks`: the record carries it (`NfRecordV1.attachmentHooks`). */
    readonly attachmentHooks?: boolean;
  };
  readonly ssr: boolean;
  readonly entry: string;
  /**
   * The client ownership the caller already holds: a warm successor passes its retained
   * ownership instead of deriving the whole project's again. Default: derived from the project.
   */
  readonly ownership?: ClientOwnership;
}

const INLINE_VIEWS = new WeakMap<
  EnvelopeFile["module"],
  ReadonlyMap<string, EnvelopeFile["module"]>
>();
const INLINE_OWNERS = new WeakMap<
  EnvelopeFile["module"],
  ReadonlyMap<string, ReadonlyMap<string, NormNode>>
>();

/** The view's declaration name for one inline occurrence: its ordinary callable binding. */
const inlineServerBindingNameOf = (subject: InlineServerFunctionOccurrenceSubject): string =>
  nativeDirectiveBindingName(nativeDirectiveFunctionId(subject));

/**
 * The authored top-level statement containing each server declaration the application view
 * generates, by generated name. Claims about a generated declaration belong to that statement.
 */
export function inlineServerOwnersOf(
  module: EnvelopeFile["module"],
  path: string,
): ReadonlyMap<string, NormNode> {
  const known = INLINE_OWNERS.get(module);
  const cached = known?.get(path);
  if (cached !== undefined) return cached;
  const statements = moduleStatements(module);
  const owners = new Map(
    collectInlineServerFunctionSites(module, path).map(
      (site) => [inlineServerBindingNameOf(site.subject), statements[site.nodePath[0]!]!] as const,
    ),
  );
  INLINE_OWNERS.set(module, new Map([...(known ?? []), [path, owners]]));
  return owners;
}

/** Shared linked view, retained for exactly this authored module and path. */
export function interpreterModuleView(
  file: EnvelopeFile,
  selection: {
    readonly client: ModuleExecutor;
    readonly interpreterProfile: InterpreterProfile;
  },
): EnvelopeFile["module"] {
  // The NF records share one view, chosen by the client executor (an admitted pair
  // interprets the server only when it interprets the client).
  if (selection.client !== "interpreter" || selection.interpreterProfile !== "relaxed")
    return file.module;
  const known = INLINE_VIEWS.get(file.module);
  const module = known?.get(file.path);
  if (module !== undefined) return module;
  const view = applicationInlineServerView(file, inlineServerBindingNameOf);
  if (!view.ok) throw new ApplicationClientAdmissionError(view.diagnostics);
  const result = view.files[0]!.module;
  INLINE_VIEWS.set(file.module, new Map([...(known ?? []), [file.path, result]]));
  return result;
}

type ExternalRow = PartitionManifest["externalPartitions"][number];
type EnvironmentRow = PartitionManifest["environment"][number];
type EnvelopeFile = NfProjectEnvelope["files"][number];

/** The client projection's declaration ownership: what `deriveNfProjectionsCold` yields for it. */
export interface ClientOwnership {
  /** Owner rows of the client projection (the manifest's `owned`). */
  readonly owners: PartitionManifest["owned"];
  readonly crossHostLinks: readonly CrossHostLinkRequirement[];
  /** The component declarations the client owns, as entries. */
  readonly entries: PartitionManifest["entries"];
  /** The derived projections these rows come from; issuer qualification checks ownership against them. */
  readonly projections: NfProjections;
}

/**
 * The served library module that installs one host binding's specifier: its content id
 * (`RevisionManifest.library[].hash`). Undefined when no served library module installs it.
 * `exportsOf` names the only exports a held root of the library partition offers;
 * absent or undefined, all of them. `barrelOf` names the root and export that define a name the
 * partition's barrel table maps (`LibraryPartition.barrels`); undefined for any other name.
 */
export type InstalledLibraryIdOf = ((specifier: string) => string | undefined) & {
  readonly exportsOf?: (specifier: string) => readonly string[] | undefined;
  readonly barrelOf?: (
    specifier: string,
    name: string,
  ) => readonly [specifier: string, name: string] | undefined;
};

/**
 * The served library a binding of `name` from `specifier` reads: a barrel-mapped name binds its
 * defining root, whose link namespace answers the authored name (`libraryPartitionLink`).
 */
export function installedLibraryOf(
  installedLibraryIdOf: InstalledLibraryIdOf,
  specifier: string,
  name: string,
): Readonly<{ specifier: string; name: string; installedLibraryId: string | undefined }> {
  const [target, as] = installedLibraryIdOf.barrelOf?.(specifier, name) ?? [specifier, name];
  return { specifier: target, name: as, installedLibraryId: installedLibraryIdOf(target) };
}

/**
 * The interpreted client graph of one exact project, before preparation: execution
 * selection, the rendering reach check and client ownership, which refuse coded. Its modules'
 * declarations never enter a compile job; the emission prepares the record once, cold, with the
 * served library identity, so the record names the real installed library from the start.
 */
export interface ApplicationClientPlan {
  /**
   * The interpreted slots: every entry and one module-scope slot per unit. The install
   * operation registers them from the record; their declarations never enter a compile job.
   */
  readonly slots: ReadonlySet<string>;
  /** The client ownership the plan prepared against (the input's, or derived from the project). */
  readonly ownership: ClientOwnership;
  /** The manifest the cold preparation takes: ownership plus every candidate external and environment row. */
  readonly manifest: PartitionManifest;
  /** The execution profile before its used-row tables (`hostBindings` is empty). */
  readonly profile: SharedNfExecutionProfile;
  /**
   * Prepare the units and the record once. `transport` carries the compiler-issued transport
   * grants (`admittedServerUses`, `nativeRouterQueryUses`), the module scopes' record names, the
   * file remaps and the authored-site roster; without it the units carry no stub rows or sites
   * and every cross-host link has the `program` call kind.
   */
  prepare(
    installedLibraryIdOf: InstalledLibraryIdOf,
    transport?: InterpretedClientTransportV1,
  ): PreparedNfRecord;
}

/** Plan and prepare in one step. Undefined when no module is interpreted. */
export function prepareApplicationClient(
  input: ApplicationClientInput & {
    readonly installedLibraryIdOf: InstalledLibraryIdOf;
    readonly transport?: InterpretedClientTransportV1;
  },
): PreparedNfRecord | undefined {
  return planApplicationClient(input)?.prepare(input.installedLibraryIdOf, input.transport);
}

/** Native dependencies remain exact installed imports. Undefined when no module is interpreted on the client. */
export function planApplicationClient(
  input: ApplicationClientInput,
): ApplicationClientPlan | undefined {
  workCount("client-executor.application-client-plan.modules", input.project.files.length);
  return workTimed("client-executor.application-client-plan", () =>
    planApplicationClientUntimed(input),
  );
}

function planApplicationClientUntimed(
  input: ApplicationClientInput,
): ApplicationClientPlan | undefined {
  let project: NfProjectEnvelope = {
    files: input.project.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports,
    })),
    exports: [...projectExportRowsV1(input.project.files)],
  };
  const directivesOf = (module: (typeof project.files)[number]["module"]): string[] => {
    const result: string[] = [];
    for (const node of moduleStatements(module)) {
      if (!ExprStmt.is(node)) break;
      const expression = ExprStmt.expression(node);
      if (!StrLit.is(expression)) break;
      result.push(StrLit.value(expression));
    }
    return result;
  };
  const selections = new Map(
    project.files.map((file) => {
      const prologue = directivesOf(file.module);
      const result = resolveModuleExecutionSelection({
        sourceOwner: "project",
        defaults: input.defaults,
        directives: {
          forceNf: prologue.includes("use interpreter"),
          forceEsm: prologue.includes("use esm"),
          ...(prologue.includes("use strict-profile")
            ? { interpreterProfile: "strict" as const }
            : prologue.includes("use relaxed")
              ? { interpreterProfile: "relaxed" as const }
              : {}),
        },
      });
      if (
        !result.ok ||
        (prologue.includes("use strict-profile") && prologue.includes("use relaxed"))
      ) {
        throw new ApplicationClientAdmissionError([
          {
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
            fault: "user",
            modulePath: file.path,
            reason: result.ok ? "conflicting-profile-directives" : result.reason,
            repair: { id: "choose-supported-execution-profile", params: { binding: file.path } },
          },
        ]);
      }
      return [file.path, result.selection] as const;
    }),
  );
  const sourceModules = new Map(project.files.map((file) => [file.path, file.module]));
  // Only an interpreted Router reads the inventory; a compiled one lowers its own manifest.
  let inventory: ReturnType<typeof nativeRouteRoutingOfProjectV1>["inventory"] | null = null;
  const inventoryOf = () =>
    (inventory ??= nativeRouteRoutingOfProjectV1(
      { moduleAt: (path) => sourceModules.get(path) },
      [...sourceModules.keys()],
      input.defaults.routing,
    ).inventory);
  project = {
    ...project,
    files: project.files.map((file) => {
      const selection = selections.get(file.path)!;
      const viewed = { ...file, module: interpreterModuleView(file, selection) };
      if (selection.client !== "interpreter" || selection.interpreterProfile !== "relaxed")
        return viewed;
      const moduleAt = (path: string) => sourceModules.get(path);
      const lazy = lazyRouteRowsView(viewed, moduleAt);
      return file.imports.some((row) => row.specifier === "virtual:file-routes")
        ? fileRoutesView(lazy, inventoryOf(), moduleAt)
        : lazy;
    }),
  };
  const index = buildDeclIndex(project.files);
  if (input.ssr) {
    const pending = [input.entry.slice(0, input.entry.lastIndexOf("#"))];
    const reached = new Set<string>();
    while (pending.length > 0) {
      const path = pending.pop()!;
      if (reached.has(path)) continue;
      reached.add(path);
      const file = project.files.find((file) => file.path === path);
      if (file === undefined || isServerModule(file.module)) continue;
      // SSR renders compiled markup only: a rendering dependency must be ESM on both hosts.
      const selection = selections.get(path);
      if (selection !== undefined && (selection.client !== "esm" || selection.server !== "esm")) {
        throw new ApplicationClientAdmissionError([
          {
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
            fault: "user",
            modulePath: path,
            reason: "unsupported-projection",
            repair: {
              id: "choose-supported-execution-profile",
              params: ssrInterpretedModuleRepairParamsV1(path),
            },
          },
        ]);
      }
      for (const imported of index.imports.get(path)?.values() ?? []) {
        const record = index.decls.get(imported);
        const node = record?.declaration;
        if (node?.kind === "FuncDecl" && isServerTierFunction(node)) continue;
        pending.push(imported.modulePath);
      }
      for (const node of moduleStatements(file.module)) {
        // A side-effect import still executes its module when rendering loads this one.
        if (!SideEffectImport.is(node) || SideEffectImport.targetKind(node) !== "project") continue;
        const target = SideEffectImport.target(node);
        if (!target.endsWith(".css")) pending.push(target);
      }
    }
  }
  const sourceModulePaths = project.files
    .filter((file) => selections.get(file.path)?.client === "interpreter")
    .map((file) => file.path);
  if (sourceModulePaths.length === 0) return undefined;
  const ownership =
    input.ownership ??
    clientOwnershipOf(
      project,
      sourceModulePaths,
      new Set(sourceModulePaths.filter((path) => selections.get(path)!.server !== "interpreter")),
    );
  const ownedPaths = new Set(ownership.owners.map((row) => row.modulePath));
  if (ownedPaths.size === 0) return undefined;
  for (const path of ownedPaths) {
    if (selections.get(path)!.interpreterProfile === "strict")
      throw new ApplicationClientAdmissionError([
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          fault: "user",
          modulePath: path,
          reason: "unsupported-projection",
          repair: {
            id: "choose-supported-execution-profile",
            params: { projection: "client", profile: "strict", binding: path },
          },
        },
      ]);
  }
  const partition: PartitionManifest = {
    partitionId: "application-client",
    projection: "client",
    ownedModules: project.files
      .filter((file) => sourceModulePaths.includes(file.path))
      .map((file) => ({ modulePath: file.path, moduleId: file.module.id })),
    owned: ownership.owners,
    entries: ownership.entries,
    externalPartitions: [],
    partitionDependencyEdges: [],
    environment: [],
    crossHostLinks: ownership.crossHostLinks,
  };
  const modulesByPath = new Map(project.files.map((file) => [file.path, file.module]));
  const resolution = nfResolutionOf(index, (path) => modulesByPath.get(path));
  const external: ExternalRow[] = [];
  const environment: EnvironmentRow[] = [];
  for (const file of project.files.filter((file) => ownedPaths.has(file.path))) {
    const rows = clientModuleCandidatesOf({
      modulePath: file.path,
      imports: file.imports,
      ownedPaths,
      crossHostLinks: ownership.crossHostLinks,
      resolution,
    });
    external.push(...rows.external);
    environment.push(...rows.environment);
  }
  const complete: PartitionManifest = {
    ...partition,
    externalPartitions: external,
    environment,
    partitionDependencyEdges: [...new Set(external.map((row) => row.target.partitionId))].map(
      (toPartitionId) => ({ fromPartitionId: partition.partitionId, toPartitionId }),
    ),
  };
  const base = clientExecutionProfileOf(
    input.defaults,
    complete.ownedModules.map((row) => ({
      modulePath: row.modulePath,
      profile: selections.get(row.modulePath)!.interpreterProfile,
    })),
  );
  const sourceModulePathSet = new Set(sourceModulePaths);
  const slots: ReadonlySet<string> = new Set([
    ...complete.entries.map((entry) => entry.entryId),
    ...complete.ownedModules.map((row) => moduleScopeSlot(row.modulePath)),
  ]);
  const prepare = (
    installedLibraryIdOf: InstalledLibraryIdOf,
    transportInput?: InterpretedClientTransportV1,
  ): PreparedNfRecord => {
    workCount("client-executor.application-client-prepare.modules", project.files.length);
    return workTimed("client-executor.application-client-prepare", () => {
      // Every source module's transport rows, before preparation: a transport refusal precedes any diagnostic.
      const transports = new Map<string, ClientModuleTransport>();
      if (transportInput !== undefined) {
        const index = clientTransportIndexOf(transportInput);
        for (const file of project.files) {
          if (!sourceModulePathSet.has(file.path)) continue;
          transports.set(
            file.path,
            clientModuleTransportOf(index, {
              modulePath: file.path,
              module: file.module,
              owned: complete.owned,
              crossHostLinks: complete.crossHostLinks ?? [],
            }),
          );
        }
        const refused = [...transports.values()].flatMap((row) => row.diagnostics);
        if (refused.length > 0) throw new ApplicationClientAdmissionError(refused);
      }
      const sites = clientSiteRowsByModuleOf(transportInput?.authoredSiteRoster);
      const calls = new Map(
        [...transports.values()].flatMap((row) =>
          row.links.map((link) => [link.localSlot, link.call] as const),
        ),
      );
      // One cold preparation: the units, the record and the admitted view. Only actually used imports
      // carry authority: source's inert/type-only imports cannot mint registry rows which the
      // qualifier would correctly refuse as unused, so host bindings are the used environment rows.
      // Each names the served library module that installs its specifier, never a placeholder.
      const cold = prepareNfRecordCold({
        project,
        manifest: complete,
        options: { jsxTagReferences: true, declarationOwnership: true },
        profile: base,
        hostBindings: (used) =>
          used.map((row) =>
            clientHostBindingOf(
              row,
              selections.get(row.importingModulePath)!.interpreterProfile,
              installedLibraryIdOf,
            ),
          ),
        ...(transportInput === undefined
          ? {}
          : {
              crossHostCall: (row: CrossHostLinkRequirement) =>
                calls.get(row.localSlot) ?? { kind: "program" as const },
            }),
        perModule: (path) => ({
          operations: transports.get(path)?.operations ?? [],
          queries: transports.get(path)?.queries ?? [],
          actions: transports.get(path)?.actions ?? [],
          sites: clientSiteRowsForModuleOf(sites.get(path) ?? [], modulesByPath.get(path)!),
          reads: interpretedQueryReadRowsOfModuleV1(
            transportInput?.reads?.get(path) ?? [],
            modulesByPath.get(path)!,
          ),
        }),
        // The content id of the units' rows, never the head's roster: equal client content gives
        // an equal record at any head.
        siteRosterId:
          transportInput?.authoredSiteRoster === undefined
            ? null
            : authoredSiteRosterContentIdV1(
                transportInput.authoredSiteRoster,
                complete.ownedModules.map((row) => row.modulePath),
              ),
        ...(input.defaults.attachmentHooks === true ? { attachmentHooks: true as const } : {}),
      });
      if (!cold.ok) throw new ApplicationClientAdmissionError(cold.diagnostics);
      const prepared = cold.prepared;
      const qualified = qualifyNfRecordAtIssuer({
        prepared,
        sourceModulePaths,
        projections: ownership.projections,
      });
      if (!qualified.ok) throw new ApplicationClientAdmissionError(qualified.diagnostics);
      return prepared;
    });
  };
  return Object.freeze({ slots, ownership, manifest: complete, profile: base, prepare });
}

/**
 * The client projection's execution profile before its used-row tables (`hostBindings` and
 * `callGrants` empty). Callers pass the whole admission configuration; the record commits only
 * the execution defaults.
 */
export function clientExecutionProfileOf(
  defaults: InterpreterExecutionDefaults,
  modules: SharedNfExecutionProfile["modules"],
): SharedNfExecutionProfile {
  return {
    id: "unified-interpreter/v1",
    projection: "client",
    sourceOwner: "project",
    defaults: {
      defaultExecutor: defaults.defaultExecutor,
      interpreterProfile: defaults.interpreterProfile,
    },
    programProfile: null,
    modules,
    relaxed: {
      id: RELAXED_PROFILE_ID,
      projection: "client",
      interpreterAbi: "interpreter/1",
      crossing: "relaxed",
      externalCallAbi: "linked-call/1",
      liveValueAbi: "live-value/1",
      activationResources: RELAXED_ACTIVATION_RESOURCES,
      invocationResources: RELAXED_CLIENT_INVOCATION_RESOURCES,
    },
    strict: {
      id: "bounded-nf/server-v1",
      projection: "server",
      interpreterAbi: "interpreter/1",
      workerEnvironmentAbi: "worker-environment/1",
      externalCallAbi: "linked-call/1",
      interpreterAmbientAuthority: "none",
      externalTargetTrust: "permissive-server-module",
      capabilityPolicyId: "policy/default",
      activationResources: { ...RESOURCES, externalMetering: "worker-ops-ceilings-only" },
      invocationResources: { ...RESOURCES, externalMetering: "worker-ops-ceilings-only" },
    },
    hostBindings: [],
    callGrants: [],
  };
}

/**
 * The client projection's ownership of `sourceModulePaths` (the interpreted modules): the owner
 * rows, the cross-host links and the component entries. `compiledServerModules` are the source
 * modules whose server executor is ESM. Refuses coded when ownership derivation does.
 */
export function clientOwnershipOf(
  project: NfProjectEnvelope,
  sourceModulePaths: readonly string[],
  compiledServerModules: ReadonlySet<string>,
): ClientOwnership {
  const derived = deriveNfProjectionsCold({
    project,
    interpretedModulePaths: sourceModulePaths,
    serverPartitionId: "nf",
    compiledServerLinks: true,
    compiledServerModules,
  });
  if (!derived.ok) throw new ApplicationClientAdmissionError(derived.diagnostics);
  const owners = derived.projections.owners.filter((owner) => owner.projection === "client");
  return Object.freeze({
    owners: owners.map(({ projection: _projection, ...owner }) => owner),
    crossHostLinks: derived.projections.crossHostLinks,
    projections: derived.projections,
    entries: owners
      .filter((owner) => {
        const owningFile = project.files.find((file) => file.path === owner.modulePath);
        return (
          owningFile !== undefined &&
          moduleStatements(owningFile.module).some(
            (node) =>
              node.kind === "ComponentDecl" &&
              declarationLocalNames(node).includes(owner.localName),
          )
        );
      })
      .map((owner) => ({
        entryId: `${owner.modulePath}#${owner.localName}`,
        modulePath: owner.modulePath,
        exportName: owner.localName,
        callAbi: "linked-call/1" as const,
      })),
  });
}

/**
 * One owned module's candidate external and environment rows (the cold manifest's rows of that
 * importer, in import order). `resolution` answers project-import targets: the cold index or a
 * warm per-module one.
 */
export function clientModuleCandidatesOf(input: {
  readonly modulePath: string;
  readonly imports: EnvelopeFile["imports"];
  /** Modules with client-owned declarations; an import of one of them is native to the unit set. */
  readonly ownedPaths: ReadonlySet<string>;
  readonly crossHostLinks: readonly CrossHostLinkRequirement[];
  readonly resolution: NfResolutionIndex;
}): { readonly external: readonly ExternalRow[]; readonly environment: readonly EnvironmentRow[] } {
  const { modulePath, resolution } = input;
  const external: ExternalRow[] = [];
  const environment: EnvironmentRow[] = [];
  for (const binding of input.imports) {
    if (isProjectSpecifier(binding.specifier)) {
      // A declaration-grain server import already has its transport owner. Registering the
      // same local slot as a native module dependency would give it a second binding.
      if (
        input.crossHostLinks.some(
          (row) => row.importingModulePath === modulePath && row.localName === binding.local,
        )
      )
        continue;
      const target = resolution.imported(modulePath, binding.local);
      if (target === undefined || input.ownedPaths.has(target.modulePath)) continue;
      const record = resolution.declaration(target)!;
      external.push({
        localSlot: `${modulePath}#${binding.local}`,
        importingModulePath: modulePath,
        localName: binding.local,
        target: { kind: "same-image", partitionId: `esm:${target.modulePath}` },
        exportName: target.localName,
        // A function by name, whether `function` or `const` arrow, is called; other bindings are read.
        callAbi:
          record.declKind === "ComponentDecl" || declaredFunction(record.declaration) !== undefined
            ? "linked-call/1"
            : "live-value/1",
      });
    } else {
      environment.push({
        localSlot: `${modulePath}#${binding.local}`,
        importingModulePath: modulePath,
        localName: binding.local,
        specifier: binding.specifier,
        importedName: binding.imported,
        bindingClass: "library",
      });
    }
  }
  return { external, environment };
}

/**
 * The record's host-binding row of one used environment row: it names the served library module
 * that installs the specifier, never a placeholder.
 */
export function clientHostBindingOf(
  row: EnvironmentRow,
  profile: InterpreterProfile,
  installedLibraryIdOf: InstalledLibraryIdOf,
): SharedHostBinding {
  // An authored import of an internal partition specifier is refused before (KST_UNLOADABLE_IMPORT_SPECIFIER,
  // `refuseInternalPartitionImportsOfFileV1`): a used row is an authored import.
  const bound = installedLibraryOf(installedLibraryIdOf, row.specifier, row.importedName);
  const installedLibraryId = bound.installedLibraryId;
  if (installedLibraryId === undefined) {
    throw new ClientCompileError(
      row.localSlot,
      "specifier",
      `interpreter binding has no installed module: ${bound.specifier}`,
    );
  }
  // A held root offers only the names its dependents use.
  const allowed = installedLibraryIdOf.exportsOf?.(bound.specifier);
  if (allowed !== undefined && !allowed.includes(bound.name)) {
    throw new ClientHeldExportError(row.localSlot, bound.specifier, bound.name, allowed);
  }
  return {
    slot: row.localSlot,
    installedLibraryId,
    specifier: row.specifier,
    exportName: row.importedName,
    profile,
    operation: "live" as const,
    adapter: "relaxed-live/v1" as const,
  };
}

/** Client source rows by module. Lifted server bodies have no client state or origins. */
export function clientSiteRowsByModuleOf(
  roster: InterpretedClientTransportV1["authoredSiteRoster"],
): ReadonlyMap<string, readonly AuthoredSiteRosterRow[]> {
  const sites = new Map<string, AuthoredSiteRosterRow[]>();
  for (const row of roster?.rows ?? []) {
    // The linked view replaces each inline site with its operation reference. Its server body
    // remains canonical source, but its descendants no longer occur in the client module.
    if (row.occurrencePath.some((step) => step.parentKind === "InlineServerFunction")) continue;
    const path =
      row.ref.container.kind === "module"
        ? row.ref.container.modulePath
        : row.ref.container.declaration.modulePath;
    const rows = sites.get(path);
    if (rows === undefined) sites.set(path, [row]);
    else rows.push(row);
  }
  return sites;
}

/**
 * Bind canonical source addresses to their exact linked-view content. The view keeps client
 * occurrence paths; rewritten ancestors have new hashes. Source refs and spans remain authored,
 * and the original roster is never changed. Server-body rows were excluded at grouping time.
 */
export function clientSiteRowsForModuleOf(
  rows: readonly AuthoredSiteRosterRow[],
  module: EnvelopeFile["module"],
): readonly AuthoredSiteRosterRow[] {
  return rows.map((row) => {
    let node = module;
    for (const step of row.occurrencePath) node = childAt(node, step.index);
    return node.id === row.contentId
      ? row
      : Object.freeze({ ...row, contentId: node.id as AuthoredSiteRosterRow["contentId"] });
  });
}

/** One cross-host link's transport: how its client reaches the server entry. */
export interface ClientTransportLink {
  readonly localSlot: string;
  readonly modulePath: string;
  readonly call: Extract<NfCrossHostRowV1["call"], { kind: "operation" | "query" }>;
  readonly operation?: ClientOperationGrant;
}

/**
 * A compiler-issued operation stub as an interpreted unit's linked records name it: by its
 * release's server reference, which compiled code resolves from its release's table instead.
 */
interface ClientOperationGrant {
  readonly serverReferenceId: string;
  readonly emittedName: string;
  readonly binding:
    | { readonly serverReferenceId: string }
    | {
        readonly actionProjectionId: string;
        readonly declarationSiteId: string;
        readonly serverReferenceId: string;
      };
}

/** A compiler-issued native Router query stub with its release's identities, as linked records carry it. */
interface ClientQueryGrant extends NativeRouterQueryStub {
  readonly queryVersion: string;
  readonly sourceServerReferenceId: string;
}

/** The compiler-issued grants of one revision, grouped for per-module lookup. */
export interface ClientTransportIndex {
  readonly operations: readonly ClientOperationGrant[];
  readonly queryStubs: readonly ClientQueryGrant[];
  /** By module: its module-scope grants, with the record name the module scope exposes each under. */
  readonly moduleScopeOperations: ReadonlyMap<
    string,
    readonly {
      readonly stub: ClientOperationGrant;
      readonly recordName: string | undefined;
    }[]
  >;
  /** By authored declaration slot: the managed Router action stubs planned for that declaration. */
  readonly managedActions: ReadonlyMap<string, readonly ClientManagedActionGrant[]>;
  readonly fileRemaps: InterpretedClientTransportV1["fileRemaps"];
}

/** A managed Router action's grant: its binding names the action. */
type ClientManagedActionGrant = ClientOperationGrant & {
  readonly binding: Extract<ClientOperationGrant["binding"], { actionProjectionId: string }>;
};

/**
 * Native constructor carriers retain the genuine compiler-issued transport grants; they are the one
 * source of transport rows. A stub names its target by source keys only; the linked records name
 * the release's server references, read from the release's identity table
 * (`input.nativeServerIdentities`). A stub without its table row refuses: never a wrong reference.
 */
export function clientTransportIndexOf(input: InterpretedClientTransportV1): ClientTransportIndex {
  const table = input.nativeServerIdentities;
  const references = new Map(
    (table?.callables ?? []).map((row) => [row.callableKey, row.serverReferenceId] as const),
  );
  const queries = new Map((table?.queries ?? []).map((row) => [row.queryId, row] as const));
  const grants = new Map<AdmittedServerOperationStub, ClientOperationGrant>();
  const grantOf = (stub: AdmittedServerOperationStub, slot: string): ClientOperationGrant => {
    const known = grants.get(stub);
    if (known !== undefined) return known;
    const serverReferenceId = references.get(stub.callableKey);
    if (serverReferenceId === undefined)
      throw new ClientCompileError(
        slot,
        "transform",
        `server operation ${JSON.stringify(stub.callableKey)} has no server reference in this release`,
      );
    // A managed action's stub joins its release action by the assembly (`assembleNativeSolidDataOperations`).
    const { callableKey: _callableKey, ...binding } = stub.binding;
    const grant = Object.freeze({
      serverReferenceId,
      emittedName: stub.emittedName,
      binding: Object.freeze({ ...binding, serverReferenceId }),
    });
    grants.set(stub, grant);
    return grant;
  };
  const operations = input.declarations.flatMap((decl) =>
    [
      ...(decl.admittedServerUses ?? []),
      ...(decl.admittedServerStub === undefined ? [] : [decl.admittedServerStub]),
    ].map((stub) => grantOf(stub, decl.def)),
  );
  const queryStubs = [
    ...new Map(
      input.declarations.flatMap((decl) =>
        [
          ...(decl.nativeRouterQueryUses ?? []),
          ...(decl.nativeRouterQueryStub === undefined ? [] : [decl.nativeRouterQueryStub]),
        ].map((stub) => {
          // The assembly joins the query to its source reference.
          const release = queries.get(stub.queryId);
          if (release === undefined)
            throw new ClientCompileError(
              decl.def,
              "transform",
              `native query ${JSON.stringify(stub.queryId)} has no source reference in this release`,
            );
          return [
            stub.queryId,
            Object.freeze({
              ...stub,
              queryVersion: release.queryVersion,
              sourceServerReferenceId: release.sourceServerReferenceId,
            }),
          ] as const;
        }),
      ),
    ).values(),
  ];
  const moduleScopeOperations = new Map<
    string,
    { stub: ClientOperationGrant; recordName: string | undefined }[]
  >();
  for (const row of input.declarations) {
    if (row.def !== moduleScopeSlot(row.def.slice(0, row.def.lastIndexOf("#")))) continue;
    // A module-scope record name whose emitted spelling is an operation stub exposes that operation.
    const modulePath = row.def.slice(0, row.def.lastIndexOf("#"));
    const names = input.recordNames.get(modulePath) ?? [];
    for (const stub of (row.admittedServerUses ?? []).map((use) => grantOf(use, row.def))) {
      const named = [
        ...new Set(
          names.filter((name) => name.emitted === stub.emittedName).map((name) => name.authored),
        ),
      ];
      if (named.length > 1)
        throw new ClientCompileError(
          row.def,
          "transform",
          "one server operation has several module-scope record names",
        );
      moduleScopeOperations.set(modulePath, [
        ...(moduleScopeOperations.get(modulePath) ?? []),
        { stub, recordName: named[0] },
      ]);
    }
  }
  const managedActions = new Map<string, readonly ClientManagedActionGrant[]>();
  for (const row of input.declarations) {
    const stub = row.admittedServerStub;
    if (
      stub === undefined ||
      !("actionProjectionId" in stub.binding) ||
      row.ownerAuthoredSlot === undefined
    )
      continue;
    managedActions.set(row.ownerAuthoredSlot, [
      ...(managedActions.get(row.ownerAuthoredSlot) ?? []),
      grantOf(stub, row.def) as ClientManagedActionGrant,
    ]);
  }
  return {
    operations,
    queryStubs,
    moduleScopeOperations,
    managedActions,
    fileRemaps: input.fileRemaps,
  };
}

/**
 * A Router action declared in a component body of `module` whose source is `local`
 * (`const run = action(save)`). Only a module-level declaration binds a managed action, so it is
 * the user's unsupported server form; its source has neither stub nor managed grant. An inline
 * `action(save)` that no declaration holds is Router's own action over the plain stub.
 */
function componentActionNamingSource(module: NormNode, local: string): NormNode | undefined {
  for (const node of moduleStatements(module)) {
    if (!ComponentDecl.is(node)) continue;
    for (const nested of Block.statements(ComponentDecl.body(node))) {
      if (!RouterServerActionDecl.is(nested) && !RouterClientActionDecl.is(nested)) continue;
      const call = nativeDataDeclarationParts(nested)?.call;
      const source =
        call !== undefined && Call.is(call) && Call.argCount(call) > 0
          ? Call.arg(call, 0)
          : undefined;
      if (source !== undefined && Ident.is(source) && Ident.name(source) === local) return nested;
    }
  }
  return undefined;
}

/**
 * The host-binding slot of a native constructor call's callee: a named import's own slot
 * (`query(...)`), or a namespace import's (`Router.query(...)`), whose member the host binds.
 * Classification admits a native declaration only through those two forms.
 */
function nativeConstructorSlotOf(modulePath: string, callee: DeclNode): string | undefined {
  const local = Member.is(callee) ? Member.object(callee) : callee;
  return Ident.is(local) ? `${modulePath}#${Ident.name(local)}` : undefined;
}

/** One module's transport rows: its cross-host links and the operation and query rows its unit carries. */
export interface ClientModuleTransport {
  readonly links: readonly ClientTransportLink[];
  /** The unit's operation rows: its module-scope grants and the operations its links call. */
  readonly operations: readonly NfOperationStubRowV1[];
  /** The unit's query rows: only the module whose owner slot binds the query holds it. */
  readonly queries: readonly NfQueryStubRowV1[];
  /** The unit's module-level Router action rows: each declaration's managed binding. */
  readonly actions: readonly NfActionStubRowV1[];
  /** A `withOptimism` action that has no managed binding would never dispatch its predictions. */
  readonly diagnostics: readonly NfDiagnostic[];
}

export function clientModuleTransportOf(
  index: ClientTransportIndex,
  input: {
    readonly modulePath: string;
    readonly module: EnvelopeFile["module"];
    /** Client owner rows (any modules); the module's own select its native queries. */
    readonly owned: PartitionManifest["owned"];
    /** Cross-host links (any modules); the module's own are its links. */
    readonly crossHostLinks: readonly CrossHostLinkRequirement[];
  },
): ClientModuleTransport {
  const { modulePath } = input;
  const remaps = index.fileRemaps;
  // A module-level declaration, or one directly in an owned component's body: that component owns
  // its stub, under its own local name. Either binds in this unit's module-scope slot.
  const declarations = moduleStatements(input.module).flatMap((node) => {
    if (!input.owned.some((owner) => owner.modulePath === modulePath && owner.nodeId === node.id))
      return [];
    if (RouterServerQueryDecl.is(node))
      return [{ node, ownerSlot: moduleScopeSlot(modulePath), component: false }];
    if (!ComponentDecl.is(node)) return [];
    return Block.statements(ComponentDecl.body(node))
      .filter(RouterServerQueryDecl.is)
      .map((nested) => ({
        node: nested,
        ownerSlot: `${modulePath}#${ComponentDecl.name(node)}`,
        component: true,
      }));
  });
  const queries = declarations.flatMap(({ node, ownerSlot, component }) => {
    const parts = nativeDataDeclarationParts(node)!;
    const emitted = component ? parts.name : remaps?.get(modulePath)?.get(parts.name);
    const stubs = index.queryStubs.filter(
      (stub) => stub.ownerSlot === ownerSlot && stub.publicQueryEmittedName === emitted,
    );
    if (stubs.length !== 1)
      throw new ClientCompileError(
        `${modulePath}#${parts.name}`,
        "transform",
        "native query lacks its exact admitted readonly binding",
      );
    const call = RouterServerQueryDecl.call(node);
    if (!Call.is(call))
      throw new ClientCompileError(
        `${modulePath}#${parts.name}`,
        "transform",
        "native query constructor is not a call",
      );
    const constructorSlot = nativeConstructorSlotOf(modulePath, Call.callee(call));
    const sourceArgument = Call.argCount(call) > 0 ? Call.arg(call, 0) : undefined;
    if (constructorSlot === undefined)
      throw new ClientCompileError(
        `${modulePath}#${parts.name}`,
        "transform",
        "native query constructor is not an exact installed import",
      );
    return [
      {
        declarationNodeId: node.id,
        callNodeId: call.id,
        constructorSlot,
        stub: stubs[0]!,
        sourceLocal:
          sourceArgument !== undefined && Ident.is(sourceArgument)
            ? Ident.name(sourceArgument)
            : undefined,
        liveRefreshSlot:
          parts.liveRefreshLocal === undefined
            ? undefined
            : `${modulePath}#${parts.liveRefreshLocal}`,
      },
    ];
  });
  // A module-level Router action's constructor call takes its managed stub as its source, the
  // argument the compiled module replaces with that stub; the source import stays a plain call.
  const diagnostics: NfDiagnostic[] = [];
  // Each module-level action's source binding, to its managed grant. An inline source has no
  // compiled stub (compiled code replaces the site with the managed stub); in the view it is a
  // binding the action names, which plain code never calls.
  const actionSources = new Map<string, ClientManagedActionGrant>();
  const actions = moduleStatements(input.module).flatMap((node): NfActionStubRowV1[] => {
    if (
      (!RouterServerActionDecl.is(node) && !RouterClientActionDecl.is(node)) ||
      !input.owned.some((owner) => owner.modulePath === modulePath && owner.nodeId === node.id)
    )
      return [];
    const parts = nativeDataDeclarationParts(node)!;
    const stubs = RouterServerActionDecl.is(node)
      ? index.managedActions.get(`${modulePath}#${parts.name}`)
      : undefined;
    const call = Call.is(parts.call) ? parts.call : undefined;
    const constructorSlot =
      call === undefined ? undefined : nativeConstructorSlotOf(modulePath, Call.callee(call));
    if (stubs === undefined || call === undefined || constructorSlot === undefined) {
      if (parts.optimismLocal !== undefined)
        diagnostics.push(serverFormDiagnostic(modulePath, node, parts.name));
      return [];
    }
    if (stubs.length !== 1)
      throw new ClientCompileError(
        `${modulePath}#${parts.name}`,
        "transform",
        "native Router action lacks its exact managed binding",
      );
    const binding = stubs[0]!.binding;
    const source = Call.argCount(call) > 0 ? Call.arg(call, 0) : undefined;
    if (source !== undefined && Ident.is(source)) actionSources.set(Ident.name(source), stubs[0]!);
    // An interpreted unit always binds its actions direct; the record carries the identities only.
    return [
      {
        declarationNodeId: node.id,
        callNodeId: call.id!,
        constructorSlot,
        binding: {
          actionProjectionId: binding.actionProjectionId,
          declarationSiteId: binding.declarationSiteId,
          serverReferenceId: binding.serverReferenceId,
        },
      },
    ];
  });
  // The view rewrites `const load = async () => { "use server"; ... }` to `const load = <name>`
  // beside a server `function <name>`: a query over `load` reads through the link of `<name>`.
  const statements = moduleStatements(input.module);
  const serverFunctions = new Set(
    statements.flatMap((node) =>
      node.kind === "FuncDecl" && isServerTierFunction(node) ? declarationLocalNames(node) : [],
    ),
  );
  const serverFunctionAliases = new Map<string, string>();
  for (const node of statements) {
    if (!VarDecl.is(node)) continue;
    const target = VarDecl.target(node);
    const value = VarDecl.init(node);
    if (
      Ident.is(target) &&
      value !== undefined &&
      Ident.is(value) &&
      serverFunctions.has(Ident.name(value))
    )
      serverFunctionAliases.set(Ident.name(target), Ident.name(value));
  }
  const links: ClientTransportLink[] = input.crossHostLinks
    .filter((row) => row.importingModulePath === modulePath)
    .flatMap((row): ClientTransportLink[] => {
      const query = queries.filter(
        (query) =>
          query.sourceLocal === row.localName ||
          (query.sourceLocal !== undefined &&
            serverFunctionAliases.get(query.sourceLocal) === row.localName),
      );
      if (query.length > 1)
        throw new ClientSharedQuerySourceError(row.localSlot, modulePath, row.localName);
      if (query.length === 1)
        return [
          {
            localSlot: row.localSlot,
            modulePath,
            call: { kind: "query" as const, queryId: query[0]!.stub.queryId },
          },
        ];
      const name =
        remaps?.get(modulePath)?.get(row.localName) ??
        remaps?.get(row.serverModulePath)?.get(row.serverLocalName);
      const action = actionSources.get(row.localName);
      const stub =
        index.operations.find(
          (stub) => stub.emittedName === name && !("actionProjectionId" in stub.binding),
        ) ??
        (action === undefined
          ? undefined
          : Object.freeze({
              serverReferenceId: action.serverReferenceId,
              emittedName: row.localName,
              binding: Object.freeze({ serverReferenceId: action.serverReferenceId }),
            }));
      if (stub === undefined) {
        // A component's action declaration is the user's unsupported server form, which
        // qualification reports too; its source has neither stub nor managed grant.
        const nested = componentActionNamingSource(input.module, row.localName);
        if (nested !== undefined) {
          diagnostics.push(
            serverFormDiagnostic(
              modulePath,
              nested,
              nativeDataDeclarationParts(nested)?.name,
              MODULE_SCOPE_ACTION_REPLACEMENT,
            ),
          );
          return [];
        }
        throw new ClientCompileError(
          row.localSlot,
          "transform",
          `cross-host binding is not admitted: ${row.localSlot}`,
        );
      }
      return [
        {
          localSlot: row.localSlot,
          modulePath,
          call: { kind: "operation" as const, serverReferenceId: stub.serverReferenceId },
          operation: stub,
        },
      ];
    });
  const operationRows = new Map<string, NfOperationStubRowV1>();
  for (const { stub, recordName } of [
    // A managed action stub is its declaration's `actions` row, never an operation cell.
    ...(index.moduleScopeOperations.get(modulePath) ?? []).filter(
      (row) => !("actionProjectionId" in row.stub.binding),
    ),
    ...links
      .filter((row) => row.operation !== undefined)
      .map((row) => ({ stub: row.operation!, recordName: undefined })),
  ]) {
    // One record name per operation (`clientTransportIndexOf`); a link names none.
    const previous = operationRows.get(stub.serverReferenceId);
    const name = recordName ?? previous?.recordName;
    operationRows.set(stub.serverReferenceId, {
      serverReferenceId: stub.serverReferenceId,
      ...(name === undefined ? {} : { recordName: name }),
      binding: stub.binding,
    });
  }
  return {
    links,
    operations: [...operationRows.values()],
    queries: queries.map((query) => ({
      querySiteId: query.stub.querySiteId,
      queryId: query.stub.queryId,
      queryVersion: query.stub.queryVersion,
      sourceServerReferenceId: query.stub.sourceServerReferenceId,
      routerKey: query.stub.routerKey,
      contract: {
        arguments: query.stub.contract.arguments,
        result: query.stub.contract.result,
      } as unknown as NfQueryStubRowV1["contract"],
      declarationNodeId: query.declarationNodeId,
      callNodeId: query.callNodeId,
      constructorSlot: query.constructorSlot,
      ...(query.sourceLocal === undefined ? {} : { sourceLocal: query.sourceLocal }),
      ...(query.liveRefreshSlot === undefined ? {} : { liveRefreshSlot: query.liveRefreshSlot }),
    })),
    actions,
    diagnostics,
  };
}
