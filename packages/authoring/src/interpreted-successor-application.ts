/**
 * The application's side of the interpreted successor: the facts port over
 * a preparer `ColdFactSnapshot`, the client and server projection producers built from the
 * per-module producer inputs, and the basis retained per snapshot. The owner phase
 * supplies the publisher-only inputs: route metadata, transport grants, ESM host bindings
 * and unit effects.
 */
import {
  clientExecutionProfileOf,
  clientHostBindingOf,
  clientModuleCandidatesOf,
  clientModuleTransportOf,
  clientSiteRowsByModuleOf,
  clientSiteRowsForModuleOf,
  clientTransportIndexOf,
  fileRoutesView,
  interpretedQueryReadRowsOfModuleV1,
  lazyRouteRowsView,
  type InterpretedClientTransportV1,
  type ClientTransportIndex,
  type InstalledLibraryIdOf,
} from "@karst/client-compiler/session-compile";
import { canonicalJsonText } from "@karst/crypto";
import { isReservedCapabilitySpecifier } from "@karst/nf-transform/project";
import {
  declarationLocalNames,
  effectsAnalysisEnabledV1,
  moduleStatements,
  type InterpreterExecutionDefaults,
  type NfDiagnostic,
  type NfExecutionProfile,
  type SharedHostBinding,
  type EnvironmentBindingRequirement,
  type InterpreterProfile,
} from "@karst/nf-core";
import type { NfProjectionChanges } from "@karst/nf-interpreter";
import { authoredSiteRosterContentIdV1, type AuthoredSiteRosterRow } from "@karst/atlas";

import {
  interpretedSuccessorBasisOfV1,
  interpretedSuccessorStageV1,
  InterpretedSuccessorInvariantError,
  prepareInterpretedProjectionV1,
  serverIdentityKeyV1,
  type InterpretedColdReasonV1,
  type InterpretedFactsPortV1,
  type InterpretedPreparationReportV1,
  type InterpretedProjectionBasisV1,
  type InterpretedProjectionOutcomeV1,
  type InterpretedProjectionProducerV1,
  type InterpretedSuccessorBasisV1,
  type InterpretedSuccessorResultV1,
  type InterpretedSuccessorStageV1,
  type InterpretedUnitEffectsProducerV1,
  type InterpretedUnitStoreV1,
  type ServerIdentityKeyV1,
} from "./interpreted-successor.js";
import {
  NF_PARTITION,
  applicationServerExecutionProfileOf,
  applicationServerModuleCandidatesOf,
  type CurrentRouteOwnership,
  type InterpretedServerRowsOf,
  type ApplicationServerBindingFacts,
} from "./nf-partition.js";
import {
  retainedFileRouteHttpTableV1,
  retainedFileRouteInventoryV1,
  retainedModuleImportersV1,
  type ColdFactSnapshot,
} from "./project-revision-preparer.js";
import {
  httpExecutorOfV1,
  interpretedHttpEntriesV1,
  applicationInterpretedModuleV1,
  applicationInterpretedSelectionV1,
} from "./application-interpreted-module.js";
import { findSortedPath, resolutionRowsAtPathV1 } from "./project-sorted-path-internal.js";
import type { InvalidationWorkItemV1 } from "./semantic-invalidation-basis.js";

type AuthoredSiteRows = readonly AuthoredSiteRosterRow[];

const SNAPSHOT_PORTS = new WeakMap<ColdFactSnapshot, InterpretedFactsPortV1>();

/** The facts port over one preparer snapshot: per-path lookups, the retained reverse import edges. */
export function interpretedFactsPortOfSnapshotV1(facts: ColdFactSnapshot): InterpretedFactsPortV1 {
  const known = SNAPSHOT_PORTS.get(facts);
  if (known !== undefined) return known;
  const files = facts.derived.files;
  const fileAt = (path: string) => findSortedPath(files, path);
  const defaults = facts.admissionConfiguration;
  const inventory =
    defaults.routing?.pages === "files"
      ? retainedFileRouteInventoryV1(facts)?.inventory
      : undefined;
  const views = new Map<string, ReturnType<typeof fileRoutesView>>();
  const viewedFile = (path: string) => {
    const known = views.get(path);
    if (known !== undefined) return known;
    const file = fileAt(path);
    if (file === undefined) return undefined;
    const viewed = {
      path,
      module: applicationInterpretedModuleV1(file, defaults),
      imports: file.imports,
    };
    const selected = applicationInterpretedSelectionV1(file.module.nf, path, defaults);
    const moduleAt = (path: string) => fileAt(path)?.module.nf;
    const result =
      selected.ok && selected.client === "interpreter" && selected.profile === "relaxed"
        ? fileRoutesView(lazyRouteRowsView(viewed, moduleAt), inventory, moduleAt)
        : viewed;
    views.set(path, result);
    return result;
  };
  let httpFiles: ReadonlySet<string> | undefined;
  const httpFilesOf = (): ReadonlySet<string> =>
    (httpFiles ??= applicationInterpretedHttpEntriesV1(facts).files);
  const port: InterpretedFactsPortV1 = Object.freeze({
    configurationKey: canonicalJsonText({
      defaultExecutor: defaults.defaultExecutor,
      interpreterProfile: defaults.interpreterProfile,
      ssr: defaults.ssr,
      // The units' effect rows follow it: a change prepares every unit again.
      effectsAnalysis: effectsAnalysisEnabledV1(defaults),
    }),
    paths: () => files.map((file) => file.path),
    module: (path: string) => viewedFile(path)?.module,
    imports: (path: string) => viewedFile(path)?.imports,
    importers: (path: string) => [
      ...new Set([
        ...retainedModuleImportersV1(facts, path),
        ...(inventory?.pages.some((page) => page.file === path) ? inventory.roots : []),
      ]),
    ],
    selection: (path: string) => {
      const file = fileAt(path);
      if (file === undefined) throw new Error(`interpreted selection: no module ${path}`);
      return applicationInterpretedSelectionV1(file.module.nf, path, defaults);
    },
    serverOnlyModule: (path: string) => httpFilesOf().has(path),
    // The rows `checkOwnerOutputsV1` finds each reserved capability import's receiver for.
    capabilityImports: (path: string) =>
      resolutionRowsAtPathV1(facts.resolutions, path).some((row) =>
        isReservedCapabilitySpecifier(row.specifier),
      ),
    compiledServerLinks: true,
  });
  SNAPSHOT_PORTS.set(facts, port);
  return port;
}

const SERVER_ONLY_PORTS = new WeakMap<ColdFactSnapshot, Map<string, InterpretedFactsPortV1>>();

/** The snapshot's port whose server-only modules also include `serverOnly`, retained per set. */
function serverOnlyPortOfSnapshotV1(
  facts: ColdFactSnapshot,
  serverOnly: readonly string[],
): InterpretedFactsPortV1 {
  const key = JSON.stringify([...serverOnly].sort());
  const byKey = SERVER_ONLY_PORTS.get(facts) ?? new Map<string, InterpretedFactsPortV1>();
  SERVER_ONLY_PORTS.set(facts, byKey);
  let port = byKey.get(key);
  if (port === undefined) {
    const base = interpretedFactsPortOfSnapshotV1(facts);
    const modules = new Set(serverOnly);
    port = Object.freeze({
      ...base,
      serverOnlyModule: (path: string) => modules.has(path) || base.serverOnlyModule!(path),
    });
    byKey.set(key, port);
  }
  return port;
}

const SNAPSHOT_HTTP_ENTRIES = new WeakMap<
  ColdFactSnapshot,
  ReturnType<typeof interpretedHttpEntriesV1>
>();

/** The HTTP entries the server NF record of `facts` serves (`interpretedHttpEntriesV1`). */
function applicationInterpretedHttpEntriesV1(
  facts: ColdFactSnapshot,
): ReturnType<typeof interpretedHttpEntriesV1> {
  let known = SNAPSHOT_HTTP_ENTRIES.get(facts);
  if (known === undefined) {
    // A project without a route directory retains no inventory and has no HTTP entries.
    const entries =
      facts.admissionConfiguration.routing === undefined
        ? []
        : (retainedFileRouteHttpTableV1(facts)?.entries ?? []);
    known = interpretedHttpEntriesV1(entries, (path) => {
      const file = findSortedPath(facts.derived.files, path);
      return file === undefined
        ? undefined
        : httpExecutorOfV1(file.module.nf, path, facts.admissionConfiguration);
    });
    SNAPSHOT_HTTP_ENTRIES.set(facts, known);
  }
  return known;
}

/** Server candidate rows read target files' module facts: per path from the snapshot. */
export function applicationServerBindingFactsOfSnapshotV1(
  facts: ColdFactSnapshot,
): ApplicationServerBindingFacts {
  const fileAt = (path: string) => findSortedPath(facts.derived.files, path);
  return {
    fileAt,
    knownPaths: { has: (path: string) => fileAt(path) !== undefined },
  };
}

// ---------------------------------------------------------------------------------------------
// Client producer

export interface ApplicationInterpretedClientProducerInputV1 {
  /** With `attachmentHooks`: the record carries it (`NfRecordV1.attachmentHooks`). */
  readonly defaults: InterpreterExecutionDefaults & { readonly attachmentHooks?: boolean };
  readonly installedLibraryIdOf: InstalledLibraryIdOf;
  /** Identity of the installed libraries `installedLibraryIdOf` answers from. */
  readonly tablesKey: string;
  /** The compiler-issued transport grants and the authored-site roster (absent: program calls, no stubs or sites). */
  readonly transport?: InterpretedClientTransportV1;
  /** The modules the compiled client omits (`fileRouteClientProjectionV1`): no client unit. */
  readonly serverOnly?: readonly string[];
}

/**
 * The application client projection (`planApplicationClient`'s rows, per module): component
 * entries, candidate rows, transport stubs and sites; a client-owned strict module is refused.
 */
export function applicationInterpretedClientProducerV1(
  input: ApplicationInterpretedClientProducerInputV1,
): InterpretedProjectionProducerV1 {
  let index: ClientTransportIndex | undefined;
  const transportIndex = () => (index ??= clientTransportIndexOf(input.transport!));
  let sites: ReadonlyMap<string, AuthoredSiteRows> | undefined;
  const sitesOf = (path: string) =>
    (sites ??= clientSiteRowsByModuleOf(input.transport?.authoredSiteRoster)).get(path) ?? [];
  let identities: ReadonlySet<ServerIdentityKeyV1> | undefined;
  let holders: ReadonlyMap<ServerIdentityKeyV1, readonly string[]> | undefined;
  const omitted: ReadonlySet<string> = new Set(input.serverOnly ?? []);
  return Object.freeze({
    projection: "client" as const,
    partitionId: "application-client",
    omitted: () => omitted,
    profile: clientExecutionProfileOf(input.defaults, []),
    tablesKey: input.tablesKey,
    siteRosterId:
      input.transport?.authoredSiteRoster === undefined
        ? null
        : (paths) => authoredSiteRosterContentIdV1(input.transport!.authoredSiteRoster!, paths),
    ...(input.defaults.attachmentHooks === true ? { attachmentHooks: true as const } : {}),
    dependencyEdges: "candidates" as const,
    entries: (path, context) => {
      const components = new Set(
        moduleStatements(context.file.module).flatMap((node) =>
          node.kind === "ComponentDecl" ? declarationLocalNames(node) : [],
        ),
      );
      return context.ownership
        .owned(path)
        .filter((owner) => components.has(owner.localName))
        .map((owner) => ({
          entryId: `${path}#${owner.localName}`,
          modulePath: path,
          exportName: owner.localName,
          callAbi: "linked-call/1" as const,
        }));
    },
    rows: (path, context) => {
      const owned = context.ownership.owned(path);
      const links = context.ownership.crossHostLinks(path);
      const diagnostics: NfDiagnostic[] =
        owned.length > 0 && context.profile === "strict"
          ? [
              Object.freeze({
                code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
                fault: "user" as const,
                modulePath: path,
                reason: "unsupported-projection" as const,
                repair: Object.freeze({
                  id: "choose-supported-execution-profile",
                  params: Object.freeze({ projection: "client", profile: "strict", binding: path }),
                }),
              }),
            ]
          : [];
      // Only modules with client-owned declarations have candidate rows (as the cold manifest).
      const candidates =
        owned.length === 0
          ? { external: [], environment: [] }
          : clientModuleCandidatesOf({
              modulePath: path,
              imports: context.file.imports,
              ownedPaths: context.ownership.ownedPaths,
              crossHostLinks: links,
              resolution: context.resolution,
            });
      const transport =
        input.transport === undefined || diagnostics.length > 0
          ? undefined
          : clientModuleTransportOf(transportIndex(), {
              modulePath: path,
              module: context.file.module,
              owned,
              crossHostLinks: links,
            });
      const calls = new Map(
        (transport?.links ?? []).map((link) => [link.localSlot, link.call] as const),
      );
      return {
        externalCandidates: candidates.external,
        environmentCandidates: candidates.environment,
        crossHost: links.map((row) => ({
          localSlot: row.localSlot,
          localName: row.localName,
          serverPartitionId: row.serverPartitionId,
          serverModulePath: row.serverModulePath,
          serverLocalName: row.serverLocalName,
          entryId: row.entryId,
          call: calls.get(row.localSlot) ?? { kind: "program" as const },
        })),
        operations: transport?.operations ?? [],
        queries: transport?.queries ?? [],
        actions: transport?.actions ?? [],
        server: null,
        sites: clientSiteRowsForModuleOf(sitesOf(path), context.file.module),
        reads: interpretedQueryReadRowsOfModuleV1(
          input.transport?.reads?.get(path) ?? [],
          context.file.module,
        ),
        diagnostics: [...diagnostics, ...(transport?.diagnostics ?? [])],
      };
    },
    volatile: () => [],
    ...(input.transport?.reads === undefined ? {} : { reads: () => input.transport!.reads! }),
    // Without transport the producer issues no identities (part of its shape).
    ...(input.transport === undefined
      ? {}
      : {
          identities: () =>
            (identities ??= new Set([
              ...transportIndex().operations.flatMap((stub) => [
                serverIdentityKeyV1.operation(stub.serverReferenceId),
                serverIdentityKeyV1.operationBinding(stub.serverReferenceId, stub.binding),
              ]),
              ...transportIndex().queryStubs.flatMap((stub) => [
                serverIdentityKeyV1.query(stub.queryId, stub.queryVersion),
                serverIdentityKeyV1.querySource(stub.queryId, stub.sourceServerReferenceId),
              ]),
            ])),
          // Every module-scope operation grant is an operation row of its module's unit
          // (`clientModuleTransportOf`); a managed action's is its declaration's action row.
          holders: () => {
            if (holders !== undefined) return holders;
            const byKey = new Map<ServerIdentityKeyV1, string[]>();
            for (const [path, rows] of transportIndex().moduleScopeOperations) {
              for (const { stub } of rows) {
                if ("actionProjectionId" in stub.binding) continue;
                const key = serverIdentityKeyV1.operation(stub.serverReferenceId);
                const paths = byKey.get(key);
                if (paths === undefined) byKey.set(key, [path]);
                else if (!paths.includes(path)) paths.push(path);
              }
            }
            return (holders = byKey);
          },
        }),
    hostBindings: (
      used: readonly EnvironmentBindingRequirement[],
      profileOf: (modulePath: string) => InterpreterProfile,
    ): readonly SharedHostBinding[] =>
      used.map((row) =>
        clientHostBindingOf(row, profileOf(row.importingModulePath), input.installedLibraryIdOf),
      ),
  } satisfies InterpretedProjectionProducerV1);
}

// ---------------------------------------------------------------------------------------------
// Server producer

export type ApplicationInterpretedServerProducerInputV1 =
  ApplicationInterpretedServerProducerBaseV1 &
    (
      | { readonly effects?: undefined; readonly effectsKey?: undefined }
      | {
          readonly effects: InterpretedUnitEffectsProducerV1;
          /** Canonical text of the inputs a module's effects read besides its unit (used ESM signatures). */
          readonly effectsKey: (modulePath: string) => string;
        }
    );

interface ApplicationInterpretedServerProducerBaseV1 {
  readonly defaults: InterpreterExecutionDefaults;
  /** The project's default commit mode (`data.database.commit`), when it is autocommit. */
  readonly commit?: "autocommit" | undefined;
  readonly linkedProfile: NfExecutionProfile;
  readonly bindingFacts: ApplicationServerBindingFacts;
  readonly routes: readonly CurrentRouteOwnership[];
  /**
   * The HTTP entries the record serves: each is an entry of its declaring
   * module, dispatched by entry id with no route row, operation or reference.
   */
  readonly httpEntries?: readonly {
    readonly entryId: string;
    readonly modulePath: string;
    readonly exportName: string;
  }[];
  /** The publisher's serving rows (default: entries only). */
  readonly serverRows?: InterpretedServerRowsOf;
  /** Modules whose rows read facts no work item names besides the route modules (query sources). */
  readonly volatile?: Iterable<string>;
  /** The host-binding rows of the used environment rows (the ESM server graph's bridges). */
  readonly hostBindings: InterpretedProjectionProducerV1["hostBindings"];
  readonly tablesKey: string;
  /** See `InterpretedProjectionProducerV1.tables`. */
  readonly tables?: InterpretedProjectionProducerV1["tables"];
}

/** The application server projection's entries and candidate rows, prepared per module. */
export function applicationInterpretedServerProducerV1(
  input: ApplicationInterpretedServerProducerInputV1,
): InterpretedProjectionProducerV1 {
  const routeModules = new Set(
    input.routes.flatMap((route) =>
      route.executor === "module" || route.executor === "interp" ? [route.modulePath] : [],
    ),
  );
  const httpEntries = input.httpEntries ?? [];
  for (const entry of httpEntries) routeModules.add(entry.modulePath);
  let gateEntries:
    | {
        readonly from: readonly unknown[];
        readonly rows: Parameters<InterpretedServerRowsOf>[1]["entries"];
      }
    | undefined;
  return Object.freeze({
    projection: "server" as const,
    partitionId: NF_PARTITION,
    profile: applicationServerExecutionProfileOf(input.linkedProfile, input.defaults, []),
    tablesKey: input.tablesKey,
    siteRosterId: null,
    ...(input.commit === undefined ? {} : { commit: input.commit }),
    dependencyEdges: "used" as const,
    units: "run" as const,
    ...(input.effects === undefined ? {} : { effects: input.effects }),
    ...(input.tables === undefined ? {} : { tables: input.tables }),
    entries: (path, context) => [
      ...input.routes.flatMap((route) =>
        (route.executor === "module" || route.executor === "interp") &&
        route.modulePath === path &&
        context.ownership.owns(path, route.exportName)
          ? [
              {
                entryId: route.routeId,
                modulePath: path,
                exportName: route.exportName,
                callAbi: "linked-call/1" as const,
              },
            ]
          : [],
      ),
      // An HTTP root is a server root, so the walk always gives the server its declaration.
      ...httpEntries.flatMap((entry) =>
        entry.modulePath === path && context.ownership.owns(path, entry.exportName)
          ? [
              {
                entryId: entry.entryId,
                modulePath: path,
                exportName: entry.exportName,
                callAbi: "linked-call/1" as const,
              },
            ]
          : [],
      ),
    ],
    rows: (path, context, entries) => {
      const candidates = applicationServerModuleCandidatesOf({
        facts: input.bindingFacts,
        modulePath: path,
        imports: context.file.imports,
        ownedPaths: context.sources,
      });
      if (gateEntries?.from !== entries) {
        gateEntries = {
          from: entries,
          rows: entries.map((entry) => ({
            routeId: entry.entryId,
            modulePath: entry.modulePath,
            exportName: entry.exportName,
          })),
        };
      }
      const server = input.serverRows?.(path, {
        partitionId: NF_PARTITION,
        entries: gateEntries.rows,
      }) ?? {
        entries: entries
          .filter((entry) => entry.modulePath === path)
          .map((entry) => ({ entryId: entry.entryId, exportName: entry.exportName })),
        routes: [],
        queries: [],
      };
      return {
        externalCandidates: candidates.external,
        environmentCandidates: candidates.environment,
        crossHost: [],
        operations: [],
        queries: [],
        server,
        sites: [],
        unsupported: candidates.unsupported,
        ...(input.effectsKey === undefined ? {} : { key: input.effectsKey(path) }),
      };
    },
    volatile: () => [...routeModules, ...(input.volatile ?? [])],
    hostBindings: input.hostBindings,
  } satisfies InterpretedProjectionProducerV1);
}

// ---------------------------------------------------------------------------------------------
// Retention and the application entry point

const EMPTY_READERS: ReadonlyMap<string, ReadonlySet<string>> = new Map();

function stageViewOf(stage: InterpretedSuccessorStageV1): ApplicationInterpretedStageV1 {
  const predecessor = stage.cold === undefined ? stage.basis! : undefined;
  return Object.freeze({
    cold: stage.cold,
    owners: stage.owners,
    added: stage.added,
    removed: stage.removed,
    serverHostChanged: stage.serverHostChanged,
    serverOwnershipChanged: stage.derived?.changes.ownership.server ?? [],
    serverEntriesChanged: stage.derived?.changes.entries ?? [],
    serverUnits: stage.serverUnits,
    ...(predecessor === undefined
      ? {}
      : {
          predecessor: Object.freeze({
            serverUnits: predecessor.serverUnits,
            serverReaders: predecessor.server?.readers ?? EMPTY_READERS,
          }),
        }),
  });
}

const RETAINED_INTERPRETED_BASIS = new WeakMap<ColdFactSnapshot, InterpretedSuccessorBasisV1>();
const RETAINED_INTERPRETED_REPORTS = new WeakMap<
  ColdFactSnapshot,
  readonly InterpretedPreparationReportV1[]
>();

/** The basis the owner phase prepared for `facts` (accepted head, pending candidate or preview). */
export function retainedInterpretedBasisV1(
  facts: ColdFactSnapshot,
): InterpretedSuccessorBasisV1 | undefined {
  return RETAINED_INTERPRETED_BASIS.get(facts);
}

/** The projection reports of the successor retained for `facts` (client, then server). */
export function retainedInterpretedReportsV1(
  facts: ColdFactSnapshot,
): readonly InterpretedPreparationReportV1[] | undefined {
  return RETAINED_INTERPRETED_REPORTS.get(facts);
}

export type ApplicationInterpretedPredecessorV1 =
  | { readonly kind: "opening" | "recovery" }
  | {
      readonly kind: "successor";
      readonly beforeFacts: ColdFactSnapshot;
      readonly workItems: readonly InvalidationWorkItemV1[];
    };

/**
 * What the owner phase's server-attempt rule reads of a session's successor stage: whether the
 * edit can change the server side. Every field is the stage's, relative to the predecessor basis.
 */
export interface ApplicationInterpretedStageV1 {
  /** Why the stage is cold; undefined when warm. A cold stage has no server basis to carry. */
  readonly cold: InterpretedColdReasonV1 | undefined;
  /**
   * The stage's work-item owners, whatever their reason: the modules whose units the next
   * preparation revisits. A carried server basis is not revisited for them later.
   */
  readonly owners: readonly string[];
  /** Interpreted modules added or removed. */
  readonly added: ReadonlySet<string>;
  readonly removed: ReadonlySet<string>;
  /** Interpreted modules whose server executor switched between the interpreter and ESM. */
  readonly serverHostChanged: ReadonlySet<string>;
  /** Modules whose server owner rows changed in the walk (`NfProjectionChanges.ownership.server`). */
  readonly serverOwnershipChanged: readonly string[];
  /** Server entry roots whose entry id changed (`NfProjectionChanges.entries`). */
  readonly serverEntriesChanged: NfProjectionChanges["entries"];
  /** The successor's server units (`interpretedServerUnitPathsV1`). */
  readonly serverUnits: ReadonlySet<string>;
  /**
   * The predecessor's server side; absent when cold. `serverUnits` is its stage's unit set (its
   * server record's roster when it has one); `serverReaders` maps a module to the server units
   * that read its summary or one of its exports (`InterpretedProjectionBasisV1.readers`).
   */
  readonly predecessor?: {
    readonly serverUnits: ReadonlySet<string>;
    readonly serverReaders: ReadonlyMap<string, ReadonlySet<string>>;
  };
}

/**
 * One owner pass's interpreted successor over `facts`, prepared one projection at a time: the
 * client at client emission, the server inside the partitioned build. Each projection is prepared
 * (`projection`) exactly once, or the server's basis is carried (`carryServerBasis`); the basis is
 * retained for `facts` once the client and the server are both ok or carried.
 */
export interface ApplicationInterpretedSessionV1 {
  readonly facts: ColdFactSnapshot;
  /** The successor's interpreted modules and their profiles (empty when refused). */
  readonly sources: ReadonlyMap<string, InterpreterProfile>;
  /** Selection or graph refusals: no projection can be prepared. */
  readonly refused?: readonly NfDiagnostic[];
  /** The successor stage the server-attempt rule reads; absent when refused. */
  readonly stage?: ApplicationInterpretedStageV1;
  /** Prepare `producer.projection`; memoized per projection, and a second producer throws. */
  projection(producer: InterpretedProjectionProducerV1): InterpretedProjectionOutcomeV1;
  /**
   * Settle the server projection without preparing it: the successor's basis keeps the
   * predecessor's server projection basis (its record, units, readers and qualification), while
   * the stage parts (graph, ownership, server units) and the client basis are the successor's.
   * The next successor then prepares the server warm against the record actually served.
   *
   * Precondition (the caller's server-attempt rule establishes it; this call does not re-check
   * it): the edit changed no input of any server unit. The next successor's server preparation
   * revisits only its own work-item owners, never this stage's, so it must hold for every
   * work-item owner of this stage (`stage.owners`, any reason, including dependency and
   * semantic-reference items of unchanged importers): none has a server unit before or after, and
   * no edited module is a predecessor server reader. Also: no module joined, left or switched
   * server host, no server ownership or entry id changed, no module entered or left the
   * server-only set, and no native-execution row changed (a query source unit's rows are read from
   * the pages that declare its queries). Then the predecessor's server basis is the one a
   * preparation would produce, and the next successor's changes are relative to it.
   *
   * Throws on a cold stage (it has no server basis to carry), a refused session, or a server
   * projection already prepared or carried.
   */
  carryServerBasis(): void;
  /** The reports so far, client before server (none for a carried server). */
  reports(): readonly InterpretedPreparationReportV1[];
}

export function applicationInterpretedSessionV1(input: {
  readonly facts: ColdFactSnapshot;
  readonly predecessor: ApplicationInterpretedPredecessorV1;
  /** The server partition (default the application NF partition). */
  readonly serverPartitionId?: string;
  /**
   * The modules only HTTP handlers reach (`fileRouteClientProjectionV1`): whole-module server
   * roots, as the snapshot's interpreted route files are. Default: the route files alone.
   */
  readonly serverOnly?: readonly string[];
  /** Records this session's unit preparations and serves its dirty units; absent: neither. */
  readonly units?: InterpretedUnitStoreV1;
}): ApplicationInterpretedSessionV1 {
  const predecessor = input.predecessor;
  let workItems = predecessor.kind === "successor" ? predecessor.workItems : [];
  if (
    predecessor.kind === "successor" &&
    input.facts.admissionConfiguration.routing?.pages === "files"
  ) {
    const inventory = retainedFileRouteInventoryV1(input.facts)?.inventory;
    const beforeInventory =
      predecessor.beforeFacts.admissionConfiguration.routing?.pages === "files"
        ? retainedFileRouteInventoryV1(predecessor.beforeFacts)?.inventory
        : undefined;
    const changed = new Set(workItems.map((item) => item.owner));
    const affected =
      inventory !== beforeInventory ||
      inventory?.pages.some((page) => changed.has(page.file)) ||
      inventory?.roots.some((path) => changed.has(path));
    const roots = affected
      ? (inventory?.roots ?? []).filter(
          (path) =>
            interpretedFactsPortOfSnapshotV1(input.facts).module(path)?.id !==
            interpretedFactsPortOfSnapshotV1(predecessor.beforeFacts).module(path)?.id,
        )
      : [];
    // The generated manifest changes without an authored router edit. Feed its owner to the
    // normal cutoff loop; a body-only page edit keeps the view and produces no extra work item.
    workItems = [
      ...workItems,
      ...roots.map((owner) => ({
        owner,
        reasons: [{ kind: "semantic-reference" as const, owner, source: "virtual:file-routes" }],
      })),
    ];
  }
  const staged = interpretedSuccessorStageV1({
    facts:
      input.serverOnly === undefined || input.serverOnly.length === 0
        ? interpretedFactsPortOfSnapshotV1(input.facts)
        : serverOnlyPortOfSnapshotV1(input.facts, input.serverOnly),
    predecessor:
      predecessor.kind === "successor"
        ? {
            kind: "successor",
            basis: retainedInterpretedBasisV1(predecessor.beforeFacts),
            workItems,
          }
        : predecessor,
    serverPartitionId: input.serverPartitionId ?? NF_PARTITION,
    ...(input.units === undefined ? {} : { units: input.units }),
  });
  const done = new Map<
    "client" | "server",
    {
      readonly producer: InterpretedProjectionProducerV1;
      readonly outcome: InterpretedProjectionOutcomeV1;
    }
  >();
  const stageOf = (): InterpretedSuccessorStageV1 => {
    if (!staged.ok)
      throw new InterpretedSuccessorInvariantError(
        "session-refused",
        "the successor stage refused; read `refused`",
      );
    return staged.stage;
  };
  // Set by `carryServerBasis`: the predecessor's server projection basis, carried as the successor's.
  let carried: { readonly basis: InterpretedProjectionBasisV1 | null } | undefined;
  const retain = () => {
    const client = done.get("client")?.outcome;
    if (client?.ok !== true) return;
    const reports = [client.report];
    let server: InterpretedProjectionBasisV1 | null;
    if (carried !== undefined) {
      server = carried.basis;
    } else {
      const outcome = done.get("server")?.outcome;
      if (outcome?.ok !== true) return;
      server = outcome.basis;
      reports.push(outcome.report);
    }
    const basis = interpretedSuccessorBasisOfV1(stageOf(), { client: client.basis, server });
    RETAINED_INTERPRETED_BASIS.set(input.facts, basis);
    RETAINED_INTERPRETED_REPORTS.set(input.facts, Object.freeze(reports));
  };
  // Without interpreted modules neither projection has an NF record, and a caller may prepare
  // neither: retain the empty basis now, so the next successor is warm instead of
  // `retained-basis-missing` (a cold selection of every module).
  if (staged.ok && staged.stage.sourceSet.size === 0) {
    RETAINED_INTERPRETED_BASIS.set(
      input.facts,
      interpretedSuccessorBasisOfV1(staged.stage, { client: null, server: null }),
    );
  }
  return Object.freeze({
    facts: input.facts,
    sources: staged.ok ? staged.stage.sources : new Map<string, InterpreterProfile>(),
    ...(staged.ok ? { stage: stageViewOf(staged.stage) } : { refused: staged.diagnostics }),
    projection: (producer: InterpretedProjectionProducerV1) => {
      const known = done.get(producer.projection);
      if (known !== undefined) {
        if (known.producer === producer) return known.outcome;
        throw new InterpretedSuccessorInvariantError(
          "projection-twice",
          `the ${producer.projection} projection was already prepared with another producer`,
        );
      }
      if (producer.projection === "server" && carried !== undefined)
        throw new InterpretedSuccessorInvariantError(
          "projection-twice",
          "the server projection's basis was already carried",
        );
      const outcome = prepareInterpretedProjectionV1(stageOf(), producer);
      done.set(producer.projection, { producer, outcome });
      retain();
      return outcome;
    },
    carryServerBasis: () => {
      const stage = stageOf();
      if (stage.cold !== undefined)
        throw new InterpretedSuccessorInvariantError(
          "carried-server-cold",
          `a ${stage.cold} stage has no server basis to carry`,
        );
      if (carried !== undefined || done.has("server"))
        throw new InterpretedSuccessorInvariantError(
          "projection-twice",
          "the server projection was already prepared or carried",
        );
      carried = { basis: stage.basis!.server };
      retain();
    },
    reports: () =>
      Object.freeze(
        (["client", "server"] as const).flatMap((projection) => {
          const outcome = done.get(projection)?.outcome;
          return outcome === undefined ? [] : [outcome.report];
        }),
      ),
  });
}

/**
 * Prepare the interpreted successor of `facts` and retain its basis for it. Without
 * `beforeFacts` this is an opening (`recovery` when the caller says so); with them, the basis
 * retained for `beforeFacts` and the preparer's work items drive the cutoff loop.
 */
export function prepareApplicationInterpretedSuccessorV1(input: {
  readonly facts: ColdFactSnapshot;
  readonly predecessor: ApplicationInterpretedPredecessorV1;
  readonly client: InterpretedProjectionProducerV1;
  readonly server: InterpretedProjectionProducerV1;
}): InterpretedSuccessorResultV1 {
  const session = applicationInterpretedSessionV1({
    facts: input.facts,
    predecessor: input.predecessor,
    serverPartitionId: input.server.partitionId,
  });
  if (session.refused !== undefined)
    return { ok: false, diagnostics: session.refused, reports: [] };
  const client = session.projection(input.client);
  if (!client.ok) return { ok: false, diagnostics: client.diagnostics, reports: session.reports() };
  const server = session.projection(input.server);
  if (!server.ok) return { ok: false, diagnostics: server.diagnostics, reports: session.reports() };
  return {
    ok: true,
    basis: retainedInterpretedBasisV1(input.facts)!,
    client: client.successor,
    server: server.successor,
    reports: session.reports(),
  };
}
