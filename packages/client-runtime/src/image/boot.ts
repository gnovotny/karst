import {
  ecosystemLibraryIdsFromNamespace,
  createDocumentLibraryTrackerV1,
  evaluatedLibraryOf,
  libraryReloadRequired,
  type ClientDiagnosticParams,
  moduleScopeSlot,
  type DocumentLibraryTrackerV1,
  type ListRouteV1,
  type NativeServerIdentitiesV1,
  type ObservationReleaseV1,
  type RecordRouteV1,
} from "@karst/atlas";
import {
  ACTIVE_QUERY_KEYS_REVISION,
  encodeActiveQueryKeyRequest,
  type ActiveQueryRouteMatch,
} from "@karst/server-operation/query";
import {
  initializationSiteOf,
  isInterpError,
  runtimeErrorOrigin,
} from "@karst/nf-interpreter/evaluator";
import { configureClientLibraries } from "./client-libraries";
import { createComponent, flush, type Component } from "solid-js";
import { isPermanentReactiveHalt } from "solid-js/instrument";
import { resetErrorHalt } from "@solidjs/signals";
import { hydrate, render } from "@solidjs/web";
import {
  singleFlightSettlementFault,
  type InvocationTransportPort,
  type SubmissionId,
} from "../index";

import {
  validateRevisionManifest,
  type ClientColdActivationHandle,
  type ClientHydrationOutcomeV1,
  type ClientHydrationRootOutcomeV1,
  type ClientPatchHandle,
  type ClientRevisionBootResult,
  type PatchManifest,
  type PreparedClientInstallationV1,
  type ClientRevisionBootDiagnostic,
  type ReleaseImageId,
  type ReloadLineage,
  type RevisionManifest,
  type ClientRevisionBootPorts,
} from "@karst/atlas";

import {
  admittedServerOperationPreAcceptError,
  createAdmittedServerOperationRuntime,
  type AdmittedServerOperationRuntime,
} from "./admitted-server-operation";
import {
  ADMITTED_SERVER_OPERATION_BINDER,
  GENERATED_ROOT_CLIENT_ONLY,
  GENERATED_ROOT_FAULT_PORT,
  MANAGED_ROUTER_ACTION_BINDER,
  MANAGED_QUERY_READ_BINDER,
  NATIVE_ROUTER_QUERY_BINDER,
  isAdmittedServerOperationBinderRefusal,
} from "../image-shared/module-execution";
import {
  anySlotFailing,
  ClientExecutionError,
  restoreClientFaults,
  setClientStopSink,
  snapshotClientFaults,
} from "./faults";
import {
  captureManagedQueryView,
  followManagedQueryServerSide,
  managedQueryViewAnswersDirectly,
  managedQueryReadBinderFor,
  revalidateChangedNativeQuerySources,
  setManagedQueryServerSide,
  managedLiveQueryCoordinatorFor,
  nativeRouterQueryBinderFor,
  settleManagedQuerySingleFlight,
} from "./managed-query-read";
import { setUnavailableReadsHealed } from "../read-availability";
import { configureGeneratedSolidSingleFlightClient } from "./single-flight";
import { installGeneratedManagedOptimism } from "./managed-optimism";
import {
  entryIsDefined,
  installClientExecution,
  selectClientExecution,
  type ClientExecutionContext,
  type GeneratedClientModuleInitializer,
  type ClientModuleExecutionContext,
} from "./install";
import { compiledObservationOf } from "./compiled-observation";
import {
  applyReservedPatch,
  createPatchLoader,
  moduleBrokerDiagnostic,
  projectNamespacesInstalled,
  type ClientRevealSuccessor,
  type PatchLoader,
  type PreparedPatchHandle,
} from "./patch-loader";
import { prepareClientPatchHandle } from "./client-installation";
import { holdInPlaceUpdate } from "./live-query-refresh";
import {
  adoptInterpretedReleaseV1,
  beginClientEnvironmentRefresh,
  defineInterpretedSlots,
  interpretedGraphOf,
  retireInterpreterInstance,
  previewOutlivingReveal,
  runningInterpretedRecord,
  type ClientStore,
  type PreviewAbortReason,
  type PreviewTransport,
} from "../application-client";
import { interpretedSlotPorts, type InterpretedSlotPorts } from "../interpreted-slot-successor";
import type { ProgramClientEnvironmentRefresh } from "../program-client-binding";
import type { PageObservationRuntime } from "../page-observation";
import {
  installInterpretedPreview,
  installOpenedInterpretedRecord,
  interpretedDeliveryDiagnostic,
  interpretedLibrariesOf,
  interpretedLibraryResolver,
  interpretedSlotKeysOf,
  previewTransportBinder,
  readInterpretedRecord,
  releaseInterpretedRecord,
  type OpenedInterpretedRecord,
  type ReadInterpretedRecord,
} from "./interpreted-delivery";
import {
  KST_SETTLING_ROUND_LIMIT_EXCEEDED,
  KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED,
} from "./patch-codes";
import {
  beginReloadImport,
  buildReloadCapsule,
  type ReloadImportCommitResult,
  type ReloadImportSession,
} from "./reload-carry";
import { openHydrationSession, type HydrationSession } from "./hydration";
import { setSiteModuleUrl } from "./sites";
import { assertSingleReactiveInstance } from "./single-instance";
import { ClientOnlyAfterHydration } from "./client-only";
import {
  beginClientExecutionErrorHandlerReplacement,
  containGeneratedRootFault,
  installClientExecutionErrorHandler,
  mountingRevisionRoot,
} from "./unhandled-error";
import {
  beginClientReactiveStimulus,
  decideClientReactiveJournal,
  endClientReactiveStimulus,
  resetClientReactiveJournalDecision,
  withClientReactiveStimulus,
} from "./reactive-journal";
import { registryForStore } from "./registry";
import {
  publishRecordRouteMapV1,
  recordRouteMapOfManifestV1,
  retractRecordRouteMapV1,
  type PageRoutesV1,
} from "../image-shared/record-routes";
import {
  isNativeSingleFlightPublication,
  NATIVE_ROUTE_ID_INFO_KEY,
} from "../image-shared/native-single-flight-publication";

export type ClientBootPorts = Omit<ClientRevisionBootPorts, "mount"> & {
  readonly mount: HTMLElement;
  /**
   * Required server-operation ingress. Host-attached; not an authored capability.
   * `ClientRevisionBootPorts` gains the same structural member from the ports lane.
   */
  readonly invocation: InvocationTransportPort;
};

/**
 * Mount the entry. With a hydration session this is Solid's public `hydrate` of the server
 * document; the session records the claim registry the moment `hydrate` returns.
 */
function mountRevisionRoot(
  component: Component,
  ports: ClientBootPorts,
  hydration: HydrationSession | undefined,
): () => void {
  if (hydration === undefined) return render(() => createComponent(component, {}), ports.mount);
  return hydration.hydrate((options) =>
    hydrate(() => createComponent(component, {}), ports.mount, options),
  );
}

/**
 * The first root of a document hydrates when the host supplied hydration input; a replacement
 * always renders. Opening can refuse (KST_HYDRATION_FAILED) before any authored code runs.
 */
function openHydration(ports: ClientBootPorts, firstRoot: boolean): HydrationSession | undefined {
  return firstRoot && ports.hydration !== undefined
    ? openHydrationSession(ports.hydration)
    : undefined;
}

/** The record routes the live client-owned root published; its disposal withdraws them. */
let liveRecordRoutes: PageRoutesV1 | undefined;

/**
 * Publish a client-owned root's delivered record routes (only a patch manifest carries them) as
 * the document's; returns the registry's prior lookup and the prior live one for a rollback.
 */
function publishRevisionRecordRoutes(m: RevisionManifest): Readonly<{
  registry: PageRoutesV1 | undefined;
  live: PageRoutesV1 | undefined;
}> {
  const live = liveRecordRoutes;
  liveRecordRoutes = recordRouteMapOfManifestV1(
    (m as Partial<PatchManifest>).recordRoutes,
    (m as Partial<PatchManifest>).listRoutes,
  );
  return Object.freeze({ registry: publishRecordRouteMapV1(liveRecordRoutes), live });
}

function retractRevisionRecordRoutes(): void {
  retractRecordRouteMapV1(liveRecordRoutes);
  liveRecordRoutes = undefined;
}

/** A client-owned root's delivered server identities (only a patch manifest carries them). */
function serverIdentitiesOf(m: RevisionManifest): NativeServerIdentitiesV1 | undefined {
  return (m as Partial<PatchManifest>).serverIdentities;
}

/**
 * A successor's record routes become the document's at commit, so retained links follow in place.
 * A refused patch keeps last-good; a replacement publishes through its own cold activation. An open
 * agent preview's carried routes are the prior lookup, and the release drops their restore
 * (`previewInterpretedSuccessor`).
 */
function withSuccessorRecordRoutes(
  handle: PreparedPatchHandle,
  m: PatchManifest,
): PreparedPatchHandle {
  if (handle.refused || handle.replacementRequested === true) return handle;
  return Object.freeze({
    ...handle,
    commit(...args: Parameters<PreparedPatchHandle["commit"]>) {
      const result = handle.commit(...args);
      publishRevisionRecordRoutes(m);
      return result;
    },
  });
}

type AuthoredImportBrokerPort = Readonly<{
  readonly importAuthored: ClientExecutionContext["_$import"];
}>;

/**
 * The compiler emits the authenticated table ID as a string literal. Manifest
 * admission owns the brand; this structural view connects that admitted value
 * to the sole injected broker without creating another broker interface.
 */
function authoredImportBroker(ports: ClientBootPorts): AuthoredImportBrokerPort {
  return ports.moduleBroker as unknown as AuthoredImportBrokerPort;
}

type BootKind = "reload-required" | "shape" | "fetch" | "evaluate";

let tail: Promise<unknown> = Promise.resolve();
let terminalClientHalt: unknown;
/**
 * The library modules this document has evaluated; a successor library that would load a
 * second instance of one of them reloads the document. Evaluated ES modules
 * are never unloaded, so it only grows: a failed attempt or a removed import keeps what loaded.
 */
let libraryTracker: DocumentLibraryTrackerV1 = createDocumentLibraryTrackerV1();
let liveRoot: (() => void) | undefined;
let liveStore: ClientExecutionContext | undefined;
let liveRuntime: AdmittedServerOperationRuntime | undefined;
let liveSingleFlight: (() => void) | undefined;
let liveInvocationPort: InvocationTransportPort | undefined;
let livePatchLoader: PatchLoader | undefined;
let liveRevision:
  | {
      readonly imageId: RevisionManifest["imageId"];
      readonly compilerExecutionId: RevisionManifest["compilerExecutionId"];
      /** The booted manifest's namespace rows: the thunks the cold module installed. */
      readonly projectNamespaces: RevisionManifest["projectNamespaces"];
      readonly libraryId: string | undefined;
      readonly ecosystem: InstalledClientEcosystem | undefined;
      /** Hash of the link module `ecosystem` is the namespace of; an in-place successor may replace it. */
      readonly libraryLink: string | undefined;
      /**
       * The booted image's runtime signal plan, or `undefined` when the manifest carried none.
       * It is the inventory the FIRST patch's `preserved` references are validated against; without
       * it every such reference would refuse, so it is read off the booted manifest here rather
       * than left for the loader to guess.
       */
      readonly signalPlan: RevisionManifest["signalPlan"];
      readonly slotHashes: ReadonlyMap<import("@karst/atlas").SlotId, string>;
      /** The cold image's module scopes that declare a class. */
      readonly classScopes: readonly import("@karst/atlas").SlotId[];
      /**
       * The namespace boot's own import of `library[0]` returned: the served library module the cold
       * module's rewritten ecosystem imports link to (same URL, same module record).
       */
      readonly library: Readonly<Record<string, unknown>> | undefined;
    }
  | undefined;
let patchPorts: ClientBootPorts | undefined;
let bootErrorHandler: { uninstall(): void } | undefined;
/**
 * The client stop sink of a page whose mount settled: the stop goes to the ports it runs then, and
 * nowhere once its boot is disposed (`patchPorts` cleared). A mount clears the sink until it
 * settles, so a stop during it fails that boot or reveal, which reports it.
 */
const stopToPorts = (fault: "user" | "system"): void => patchPorts?.stopped?.(fault);
let lastSteps: string[] = [];

/**
 * The message the shell shows beside the code. Keep it true for the code that
 * actually fired: the client's unhandled-error handler outlives any patch, so a
 * fixed "patch delivery refused" mislabels every reactive error it reports.
 * The registry row remains the authority; this is presentation only.
 */
const CLIENT_DIAGNOSTIC_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  KST_CLIENT_REVISION_DELIVERY_REFUSED: "patch delivery refused",
  KST_FAULT_SITE_UNJOINABLE: "fault frame could not be joined to a site",
  KST_UNCAUGHT_REACTIVE_ERROR: "authored component or node threw",
  KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER: "reactive error escaped every authored boundary",
  KST_SITE_IDENTITY_CORRESPONDENCE_INVALID: "site occupancy correspondence/migration invalid",
  KST_DYNAMIC_IMPORT_NOT_ADMITTED: "authored dynamic import target was not admitted",
  KST_CLIENT_MODULE_BUDGET_EXCEEDED: "client module history budget exceeded",
  [KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED]:
    "reactive graph evidence transaction exceeded the host-configured active-recording byte limit",
  [KST_SETTLING_ROUND_LIMIT_EXCEEDED]: "Solid settling-round cap exceeded",
  KST_AUTHORED_CODE_FAILED: "authored component or node failed",
  KST_ACTIVATION_TRANSACTION_FAILED:
    "structural transaction failure; last-good restored or successor retained after cleanup",
  KST_RELOAD_STATE_REFUSED: "exact reload identity/recovery record refused",
  // Informational continuity metadata (never a failure); the params list each reset and its reason.
  KST_SIGNAL_STATE_REINITIALIZED: "state values reset instead of carried over",
  KST_ROLLBACK_STATE_REINITIALIZED:
    "state values restored from their initializers after a failed update",
});

function clientDiagnosticMessage(code: string): string {
  return `${code}: ${CLIENT_DIAGNOSTIC_MESSAGES[code] ?? "client diagnostic"}`;
}

function isInvocationPort(value: unknown): value is InvocationTransportPort {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (
      value as {
        readonly accept?: unknown;
      }
    ).accept === "function"
  );
}

function reportPreAccept(ports: ClientBootPorts): void {
  const error = admittedServerOperationPreAcceptError();
  ports.report({
    code: error.code,
    fault: error.fault,
    message: error.message,
    params: error.params,
    repairId: error.repairId,
  });
}

function admittedRuntimeFor(
  port: InvocationTransportPort,
  report: ClientBootPorts["report"],
  identities: NativeServerIdentitiesV1 | undefined,
): AdmittedServerOperationRuntime {
  return createAdmittedServerOperationRuntime(port, {
    ...(identities === undefined ? {} : { identities }),
    onDiagnostic: (diagnostic) =>
      report({
        code: diagnostic.code,
        fault: diagnostic.fault,
        message: diagnostic.message,
        params: "params" in diagnostic ? diagnostic.params : diagnostic.repair.params,
        repairId: diagnostic.repair.id,
      }),
  });
}

export type NativeRouterInstance = Readonly<{
  match(url: string): readonly Readonly<{ readonly info?: unknown; readonly params?: unknown }>[];
}>;

/** The route a single-flight request names: Router's match, root to leaf, with each level's params. */
export type NativeRouteChain = readonly ActiveQueryRouteMatch[];

/**
 * A chain the active-keys header can carry, or undefined: the action then takes a direct answer.
 * Its params are what Router gave each level; a level without a route id or an overlong URL has none
 * the server can validate.
 */
export function sendableNativeRouteChain(
  matches: readonly Readonly<{ routeId: unknown; params: unknown }>[],
): NativeRouteChain | undefined {
  const chain: ActiveQueryRouteMatch[] = [];
  for (const match of matches) {
    if (typeof match.routeId !== "string" || match.routeId.length === 0) return undefined;
    const params: Record<string, string> = {};
    if (match.params !== null && typeof match.params === "object") {
      for (const [name, value] of Object.entries(match.params)) {
        if (typeof value === "string") params[name] = value;
      }
    }
    chain.push(Object.freeze({ routeId: match.routeId, params: Object.freeze(params) }));
  }
  const leafRouteId = chain.at(-1)?.routeId;
  return leafRouteId !== undefined &&
    encodeActiveQueryKeyRequest({
      revision: ACTIVE_QUERY_KEYS_REVISION,
      leafRouteId,
      matches: chain,
      keys: [],
    }) !== undefined
    ? Object.freeze(chain)
    : undefined;
}

/** Router's own match of the document location, as the authored Router's filters decide it. */
export function nativeRouteChainOf(router: NativeRouterInstance): NativeRouteChain | undefined {
  let matches: ReturnType<NativeRouterInstance["match"]>;
  try {
    matches = router.match(globalThis.location.href);
  } catch {
    return undefined;
  }
  return sendableNativeRouteChain(
    matches.map((match) => ({
      routeId:
        match.info === null || typeof match.info !== "object"
          ? undefined
          : Reflect.get(match.info, NATIVE_ROUTE_ID_INFO_KEY),
      params: match.params,
    })),
  );
}

/**
 * An installed single-flight setup: calling it disposes the setup. It reads the runtime's server
 * identity cell at each acceptance; `serves` says whether a successor table can become current
 * under this setup, false when it would need another one (an action response hook or optimism
 * appearing), or when the fixed issued route leaves the roster: the document's page is gone from
 * that successor.
 */
export type InstalledGeneratedSingleFlight = (() => void) & {
  readonly serves: (next: NativeServerIdentitiesV1) => boolean;
};

/** The refusal of a successor table that `InstalledGeneratedSingleFlight.serves` rejects. */
export function singleFlightSuccessorRefusal(): Error {
  return new Error("generated single-flight setup refused: successor roster needs a new setup");
}

/**
 * Install an image's single-flight publication before authored code can dispatch: the whole-root
 * manifest's `singleFlightPublication`, or an island module's export. Its roster is the release's
 * server identities, read from the runtime's cell (set from the release's carrier: the island
 * revision's native data or the whole-root patch manifest). An image without the publication
 * (`undefined`) installs nothing; one with it refuses when the cell holds no table.
 *
 * The route an action names is read at acceptance and again when its request is prepared, never
 * captured at install: the document's Router (CSR), or `selected` for an island document, whose
 * `route` reads its Router or the live admitted native route of a levelled document, which navigates
 * in place without reinstalling this publication. An island with one root Frame navigates by
 * document, so `fixedLeafRouteId` holds its route for the document's lifetime. A document that
 * cannot name its route sends the action with a direct answer, as does a setup installed for a
 * table without an action (no response hook), which an agent preview's first action meets.
 */
export function installGeneratedSingleFlight(
  publication: unknown,
  store: ClientExecutionContext,
  runtime: AdmittedServerOperationRuntime,
  invocation: InvocationTransportPort,
  selected?: Readonly<{
    route: () => NativeRouteChain | undefined;
    fixedLeafRouteId?: string;
  }>,
): InstalledGeneratedSingleFlight | undefined {
  if (publication === undefined) return undefined;
  // A malformed publication or a release without its identities is a delivery defect, never the
  // authored code's.
  if (!isNativeSingleFlightPublication(publication)) {
    throw new ClientExecutionError(
      "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      "generated single-flight setup refused: malformed publication",
      "system",
      { kind: "shape" },
    );
  }
  const identities = runtime.identities.peek();
  if (identities === undefined) {
    throw new ClientExecutionError(
      "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      "generated single-flight setup refused: the release carries no server identities",
      "system",
      { kind: "shape" },
    );
  }
  let currentRoute: () => NativeRouteChain | undefined;
  if (selected !== undefined) {
    // A live route is checked per acceptance: an action from one absent from the roster goes direct.
    if (
      selected.fixedLeafRouteId !== undefined &&
      !identities.routes.some((route) => route.leafRouteId === selected.fixedLeafRouteId)
    ) {
      throw new Error(
        "generated single-flight setup refused: selected route is absent from roster",
      );
    }
    currentRoute = selected.route;
  } else {
    const registry = registryForStore(store);
    const routerAt = (): NativeRouterInstance | undefined => {
      const value = registry.definition(publication.routerSlot);
      return typeof value === "function" &&
        typeof (value as Partial<NativeRouterInstance>).match === "function"
        ? (value as unknown as NativeRouterInstance)
        : undefined;
    };
    if (routerAt() === undefined) {
      throw new Error("generated single-flight setup refused: Router slot is absent");
    }
    // Read per capture: a patch that edits the route table defines a new Router in this slot, and
    // the old one would name routes the successor no longer has.
    currentRoute = () => {
      const router = routerAt();
      return router === undefined ? undefined : nativeRouteChainOf(router);
    };
  }
  const coordinator = managedLiveQueryCoordinatorFor(store);
  let selectionListener: ((submissionId: SubmissionId, selection: string) => void) | undefined;
  const setup = configureGeneratedSolidSingleFlightClient({
    identities: runtime.identities.current,
    invocationTransport: invocation,
    captureActiveView: (leafRouteId) => captureManagedQueryView(store, leafRouteId),
    currentRoute,
    onRevalidateSelection: (submissionId, selection) =>
      selectionListener?.(submissionId, selection),
    onCaptureFault: () => runtime.reportInvariant("single-flight-capture"),
    ...(coordinator === undefined
      ? {}
      : {
          captureCoverage: coordinator.captureCoverage,
          captureProducerEpoch: coordinator.captureProducerEpoch,
          captureRequestSequence: coordinator.captureRequestSequence,
          reportCoverageCapacity: coordinator.reportCoverageCapacity,
          acceptPairedValue: coordinator.acceptPairedValue,
          holdRefresh: coordinator.holdRefresh,
        }),
  });
  let removeRuntime: (() => void) | undefined;
  let removeOptimism: (() => void) | undefined;
  try {
    removeRuntime = runtime.installManagedSingleFlight({
      // Without the response hook no answer carries flight data: an agent preview's first action.
      // Else a document that cannot name its route, or an interpreted read no row classifies.
      answersDirectly: () =>
        !setup.hooked || currentRoute() === undefined || managedQueryViewAnswersDirectly(store),
      acceptInvocation: (input) =>
        setup.captureAcceptance({
          actionProjectionId: input.actionId,
          leafRouteId: currentRoute()?.at(-1)?.routeId ?? "",
          submissionId: input.submissionId,
          accept: input.accept,
        }),
      settleSucceeded: (input) => {
        const snapshots = setup.adapter.takeCapturedSettlement(
          input.submissionId,
          input.invocationId,
        );
        if (snapshots === undefined) {
          return input.ledger.settleCommittedFailure(
            input.submissionId,
            input.invocationId,
            input.result,
            singleFlightSettlementFault(input.submissionId),
          );
        }
        // A committed answer without flight data settles as a direct call does: Router reads again.
        if (snapshots === "direct") return undefined;
        const settled = settleManagedQuerySingleFlight(store, {
          ledger: input.ledger,
          submissionId: input.submissionId,
          invocationId: input.invocationId,
          actionId: input.actionId,
          result: input.result,
          snapshots,
          enqueueSettlement: input.enqueueSettlement,
        });
        if (settled.status === "settled" || settled.status === "failed") {
          return settled.record;
        }
        if (settled.status === "awaiting-query") {
          return input.ledger.pendingSettlement(input.submissionId, input.invocationId);
        }
        return input.ledger.settleCommittedFailure(
          input.submissionId,
          input.invocationId,
          input.result,
          settled.fault,
        );
      },
    });
    if (identities.optimisticMappings.length > 0) {
      if (coordinator === undefined) {
        throw new Error(
          "KST_QUERY_PRODUCER_INVARIANT_BROKEN: managed optimism requires checked query transport",
        );
      }
      removeOptimism = installGeneratedManagedOptimism({
        identities: runtime.identities.current,
        coordinator,
        runtime,
        observeRevalidateSelection: (listener) => {
          selectionListener = listener;
          return () => {
            if (selectionListener === listener) selectionListener = undefined;
          };
        },
      });
    }
  } catch (error) {
    removeOptimism?.();
    removeRuntime?.();
    setup.dispose();
    throw error;
  }
  let active = true;
  const dispose = (): void => {
    if (!active) return;
    active = false;
    removeOptimism?.();
    removeRuntime?.();
    setup.dispose();
  };
  const serves = (next: NativeServerIdentitiesV1): boolean =>
    active &&
    (next.actions.length === 0 || setup.hooked) &&
    (next.optimisticMappings.length === 0 || removeOptimism !== undefined) &&
    (selected?.fixedLeafRouteId === undefined ||
      next.routes.some((route) => route.leafRouteId === selected.fixedLeafRouteId));
  const installed: InstalledGeneratedSingleFlight = Object.assign(dispose, { serves });
  singleFlightInstalls.set(
    installed,
    Object.freeze({ key: singleFlightKey(publication)!, serves }),
  );
  return installed;
}

/** Each installed single-flight setup's publication key. */
const singleFlightInstalls = new WeakMap<
  () => void,
  Readonly<{
    key: string;
    serves: InstalledGeneratedSingleFlight["serves"];
  }>
>();

function singleFlightKey(publication: unknown): string | undefined {
  return publication === undefined ? undefined : JSON.stringify(publication);
}

/**
 * A successor's release serves its own server identities (`m.serverIdentities`). They become the
 * runtime cell's table when its patch commits, before the reveal runs, so successor bodies and
 * every retained binder send with them; a commit that throws restores the predecessor's. The
 * installed single-flight setup reads the cell and stays, with its in-flight captures, unless the
 * successor moves a route or a read (its manifest's `singleFlightPublication` differs) or its table
 * needs another setup: then the successor's publication installs at commit, so the captured active
 * view and leaf route match the patched Router. The successor's cold module is not imported: the
 * patch runs its delta modules. An open agent preview's carried table is the prior table, and the
 * release drops its restore (`previewInterpretedSuccessor`).
 */
function withSuccessorServerIdentities(
  handle: PreparedPatchHandle,
  m: PatchManifest,
  serverSide: string | undefined,
): PreparedPatchHandle {
  if (handle.refused || handle.replacementRequested === true) return handle;
  const publication = m.singleFlightPublication;
  return Object.freeze({
    ...handle,
    commit(...args: Parameters<PreparedPatchHandle["commit"]>) {
      const runtime = liveRuntime;
      // An open preview's table is the prior one: reads it opened revalidate against the release's.
      const prior = runtime?.identities.peek();
      const restore = runtime?.identities.replace(m.serverIdentities);
      // The release's server side serves from before its reveal: the reads the reveal sends are
      // this switch's reads.
      const client = liveStore;
      const priorSide =
        client === undefined ? undefined : setManagedQueryServerSide(client, serverSide);
      // The release's values are the saved ones from now on: no end of the preview restores others.
      const preview = previewCarried;
      previewCarried = undefined;
      previewEndedByRelease = false;
      // A failed reveal re-runs the predecessor's bodies: they read the prior table and server side.
      let reverted = false;
      const revert = (): void => {
        if (reverted) return;
        reverted = true;
        restore?.();
        if (client !== undefined) setManagedQueryServerSide(client, priorSide);
      };
      const [participant] = args;
      try {
        handle.commit({
          commit: () => participant?.commit(),
          settle: () => participant?.settle?.(),
          revert: () => {
            revert();
            participant?.revert?.();
          },
          abort: () => participant?.abort(),
        });
      } catch (error) {
        revert();
        // Failed after ending the preview, the page shows the saved record; else the preview stays.
        if (previewEndedByRelease) restorePreviewCarried(preview);
        else previewCarried = preview;
        throw error;
      }
      const installed =
        liveSingleFlight === undefined ? undefined : singleFlightInstalls.get(liveSingleFlight);
      if (
        singleFlightKey(publication) !== installed?.key ||
        (m.serverIdentities !== undefined && installed?.serves(m.serverIdentities) === false)
      ) {
        if (liveStore === undefined || runtime === undefined || liveInvocationPort === undefined) {
          throw admittedServerOperationPreAcceptError();
        }
        liveSingleFlight?.();
        liveSingleFlight = undefined;
        liveSingleFlight = installGeneratedSingleFlight(
          publication,
          liveStore,
          runtime,
          liveInvocationPort,
        );
      }
      if (liveStore !== undefined)
        revalidateChangedNativeQuerySources(liveStore, prior, m.serverIdentities);
    },
  });
}

/**
 * The saved page values while an agent preview's carried ones are current: `restores` make the
 * saved server identity table (in `runtime`'s cell) and record routes current again, in reverse.
 * A later runtime makes them stale.
 */
interface PreviewCarried {
  readonly runtime: AdmittedServerOperationRuntime | undefined;
  readonly restores: readonly (() => void)[];
  /** The saved server side its end makes current, when the preview carries its own. */
  readonly savedServerSide?: { value: string | undefined };
}
let previewCarried: PreviewCarried | undefined;
/** A release's commit ended the open preview; read when that commit throws. */
let previewEndedByRelease = false;

/** Make the saved values current again. */
function restorePreviewCarried(open: PreviewCarried | undefined): void {
  if (open === undefined || open.runtime !== liveRuntime) return;
  for (const restore of [...open.restores].reverse()) restore();
}

/** The end of a begun agent preview, before its transaction aborts. */
function endPreviewCarried(reason: PreviewAbortReason): void {
  const open = previewCarried;
  previewCarried = undefined;
  // The release that ended it installs its own values (`withSuccessorServerIdentitiesModule`,
  // `withSuccessorRecordRoutes`).
  if (reason === "release") previewEndedByRelease = true;
  else restorePreviewCarried(open);
}

/**
 * The open agent preview's transport (`previewInterpretedSuccessor`). A release's reveal ends it
 * when it starts, before the release commits its own bindings, which begin from the saved ones;
 * the release's graph step then ends the rest of the preview in the same task. A reveal that
 * fails before that step, or has none, reverts the preview after it returns
 * (`previewOutlivingReveal`), so no preview stays painted without its transport.
 */
let previewTransport: PreviewTransport | undefined;

function endPreviewTransport(): void {
  const open = previewTransport;
  previewTransport = undefined;
  try {
    open?.abort();
  } catch (error) {
    // The release's binding commit then refuses against the installed overlay.
    queueMicrotask(() => {
      throw error;
    });
  }
}

/**
 * Unsaved agent preview (`installInterpretedPreview`) with what it carries beside its successor
 * message. Once the displaced preview ended (restoring the saved values) and just before the
 * candidate's update begins, `carried.serverIdentities` becomes the live runtime's table, so the
 * candidate sends its own reference ids, and `carried.recordRoutes` with `listRoutes` become the
 * document's record-route lookup, so links follow the candidate's `route.info`; an absent member
 * leaves the saved value. Every end of the preview restores the saved values before its
 * transaction aborts (a failed update's, before its revert re-runs the saved record), except the
 * release that ends it, which installs its own. Reads re-resolve on each table change as a
 * release's do (`revalidateChangedNativeQuerySources`). `namespaces`, by installed library id,
 * are those of the candidate's library link the page loaded for it (`prepareProgramLibraries`);
 * the candidate binds those its saved libraries lack.
 *
 * The saved single-flight setup stays: an action the carried table adds where the saved page
 * installed no setup, or one without the response hook, takes a direct answer
 * (`installGeneratedSingleFlight`), and optimistic mappings it adds where the saved setup installed
 * no optimism wait for the save's setup (`withSuccessorServerIdentities`).
 *
 * False, installing nothing, when no live runtime runs `store` and the preview carries a table;
 * the page stays on the saved client.
 */
export function previewInterpretedSuccessor(
  store: ClientStore,
  message: Uint8Array | string | object,
  carried: Readonly<{
    serverIdentities?: NativeServerIdentitiesV1;
    recordRoutes?: readonly RecordRouteV1[];
    listRoutes?: readonly ListRouteV1[];
    serverSide?: string;
  }> = {},
  namespaces?: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
): boolean {
  const table = carried.serverIdentities;
  const runtime = liveRuntime;
  if (previewCarried !== undefined && previewCarried.runtime !== runtime)
    previewCarried = undefined;
  if (table !== undefined && (runtime === undefined || liveStore?._$clientStore !== store))
    return false;
  const routes =
    carried.recordRoutes === undefined
      ? undefined
      : recordRouteMapOfManifestV1(carried.recordRoutes, carried.listRoutes);
  return installInterpretedPreview(store, message, {
    ...(namespaces === undefined ? {} : { namespaces }),
    onBegin() {
      if (runtime !== liveRuntime) return;
      const restores: (() => void)[] = [];
      const client = liveStore;
      let savedServerSide: { value: string | undefined } | undefined;
      if (carried.serverSide !== undefined && client !== undefined) {
        const saved = (savedServerSide = {
          value: setManagedQueryServerSide(client, carried.serverSide),
        });
        restores.push(() => setManagedQueryServerSide(client, saved.value));
      }
      if (table !== undefined && runtime !== undefined) {
        const prior = runtime.identities.peek();
        const restore = runtime.identities.replace(table);
        restores.push(() => {
          const current = runtime.identities.peek();
          restore();
          if (liveStore !== undefined)
            revalidateChangedNativeQuerySources(liveStore, current, runtime.identities.peek());
        });
        if (liveStore !== undefined) revalidateChangedNativeQuerySources(liveStore, prior, table);
      }
      if (routes !== undefined) {
        const prior = publishRecordRouteMapV1(routes);
        restores.push(() => publishRecordRouteMapV1(prior));
      }
      if (restores.length > 0)
        previewCarried = Object.freeze({
          runtime,
          restores,
          ...(savedServerSide === undefined ? {} : { savedServerSide }),
        });
    },
    onEnd: endPreviewCarried,
    bindTransport(slots) {
      const client = liveStore;
      if (runtime === undefined || runtime !== liveRuntime || client?._$clientStore !== store)
        throw admittedServerOperationPreAcceptError();
      // After `onBegin`: the carried table, else the saved one, translates the units' ids.
      const opened = previewTransportBinder(client, runtime, runtime.identities.peek(), slots);
      previewTransport = opened;
      return opened;
    },
  });
}

function withBinder(
  store: ClientExecutionContext,
  runtime: AdmittedServerOperationRuntime,
): ClientModuleExecutionContext {
  return Object.freeze({
    ...store,
    [ADMITTED_SERVER_OPERATION_BINDER]: runtime.bind,
    [MANAGED_ROUTER_ACTION_BINDER]: runtime.bindManagedAction,
    [MANAGED_QUERY_READ_BINDER]: managedQueryReadBinderFor(store),
    [NATIVE_ROUTER_QUERY_BINDER]: nativeRouterQueryBinderFor(store, runtime.bindQuery),
    [GENERATED_ROOT_FAULT_PORT]: containGeneratedRootFault,
    [GENERATED_ROOT_CLIENT_ONLY]: ClientOnlyAfterHydration,
  });
}

/** The client store of an installed client (every `installClientExecution` store has one). */
function clientStoreOf(store: ClientExecutionContext): ClientStore {
  const clientStore = store._$clientStore;
  if (clientStore === undefined)
    throw new ClientExecutionError(
      "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      "client store has no interpreted graph",
      "system",
      {
        kind: "shape",
      },
    );
  return clientStore;
}

/**
 * The loader-owned binders a cold open's interpreted slot registrations read (as a cold module
 * does), translating the records' reference ids through the opening release's table.
 */
function interpretedPortsOf(
  client: ClientModuleExecutionContext,
  identities: NativeServerIdentitiesV1 | undefined,
): InterpretedSlotPorts {
  return interpretedSlotPorts(
    {
      bindServerOperation: client[
        ADMITTED_SERVER_OPERATION_BINDER
      ] as InterpretedSlotPorts["bindServerOperation"],
      bindManagedRouterAction: client[
        MANAGED_ROUTER_ACTION_BINDER
      ] as InterpretedSlotPorts["bindManagedRouterAction"],
      bindNativeRouterQuery: client[
        NATIVE_ROUTER_QUERY_BINDER
      ] as InterpretedSlotPorts["bindNativeRouterQuery"],
    },
    identities,
  );
}

/** Report an interpreted delivery failure: its own code when coded, else a KST_CLIENT_REVISION_DELIVERY_REFUSED fetch refusal. */
function reportInterpreted(ports: ClientBootPorts, m: RevisionManifest, error: unknown): void {
  const diagnostic = interpretedDeliveryDiagnostic(error);
  if (diagnostic !== undefined) {
    ports.report(diagnostic);
    return;
  }
  report(ports, m, "fetch", error instanceof Error ? error.message : String(error), {
    url: m.interpreted?.record.url ?? "",
  });
}

/** Read an opening's interpreted record and resolve its host libraries before any authored code runs. */
async function readOpeningInterpretedRecord(
  m: RevisionManifest,
  ports: ClientBootPorts,
  library: Readonly<Record<string, unknown>> | undefined,
  ecosystem: InstalledClientEcosystem | undefined,
): Promise<
  | {
      readonly read: ReadInterpretedRecord;
      readonly library: Readonly<Record<string, unknown>>;
      readonly libraries: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
      /** The release the opening serves: its record's observation basis. */
      readonly release: ObservationReleaseV1 | undefined;
    }
  | undefined
> {
  const read = await readInterpretedRecord(m, ports.interpreted);
  if (read === undefined) return undefined;
  if (library === undefined) {
    throw new ClientExecutionError(
      "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      "interpreted client record has no served client library",
      "system",
      { kind: "shape" },
    );
  }
  return {
    read,
    library,
    libraries: interpretedLibrariesOf(
      read.record,
      interpretedLibraryResolver(m.library[0]?.hash, library, ecosystem),
    ),
    release: ports.release,
  };
}

/** Install and define an opening's interpreted slots in `store`; the record is retained once defined. */
function defineOpeningInterpretedRecord(
  opening: NonNullable<Awaited<ReturnType<typeof readOpeningInterpretedRecord>>>,
  store: ClientExecutionContext,
  client: ClientModuleExecutionContext,
  identities: NativeServerIdentitiesV1 | undefined,
): OpenedInterpretedRecord {
  const opened = installOpenedInterpretedRecord(opening.read, {
    store: clientStoreOf(store),
    ref: store._$ref,
    library: opening.library,
    libraries: opening.libraries,
    ...(opening.release === undefined ? {} : { release: opening.release }),
  });
  defineInterpretedSlots(opened.successor, client, interpretedPortsOf(client, identities));
  opened.retain();
  return opened;
}

/** The cold image's slot roster plus the interpreted slots and their unit ids. */
function openingSlotHashes(
  m: RevisionManifest,
  ports: ClientBootPorts,
  opened: OpenedInterpretedRecord | undefined,
): ReadonlyMap<import("@karst/atlas").SlotId, string> {
  const slots = new Map(
    ports.initialSlotHashes ??
      ((m as Partial<PatchManifest>).deltas ?? []).map((row) => [row.slot, row.hash]),
  );
  if (opened !== undefined)
    for (const [slot, key] of interpretedSlotKeysOf(opened.successor)) slots.set(slot, key);
  return slots;
}

/** The cold image's class scopes: the port's, else the manifest's own. */
function openingClassScopes(
  m: RevisionManifest,
  ports: ClientBootPorts,
): readonly import("@karst/atlas").SlotId[] {
  return ports.initialClassScopes ?? (m as Partial<PatchManifest>).classScopes ?? [];
}

function invocationMismatchHandle(
  ports: ClientBootPorts,
  imageId: ReleaseImageId,
): ClientPatchHandle {
  const error = admittedServerOperationPreAcceptError();
  reportPreAccept(ports);
  return Object.freeze({
    imageId,
    refused: true,
    landed: Object.freeze([]) as readonly string[],
    failed: Object.freeze([
      Object.freeze({
        code: error.code,
        params: error.params,
        fault: error.fault,
        repairId: error.repairId,
      }),
    ]),
    commit() {
      /* last-good unchanged */
    },
    abort() {
      /* last-good unchanged */
    },
  });
}

/** A release whose interpreted successor could not be obtained or installed: nothing ran. */
function interpretedRefusalHandle(m: PatchManifest, error: unknown): PreparedPatchHandle {
  const diagnostic = interpretedDeliveryDiagnostic(error);
  return Object.freeze({
    imageId: m.imageId,
    landed: Object.freeze([]) as readonly string[],
    failed: Object.freeze([
      Object.freeze(
        diagnostic === undefined
          ? {
              code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
              fault: "system" as const,
              repairId: "report-system-fault",
              params: Object.freeze({
                kind: "fetch",
                fault: "client",
                imageId: m.imageId,
                url: m.interpreted?.record.url ?? "",
              }),
            }
          : {
              code: diagnostic.code,
              fault: diagnostic.fault,
              repairId: diagnostic.repairId,
              params: diagnostic.params,
            },
      ),
    ]),
    refused: true,
    continuity: () => undefined,
    commit() {
      /* last-good unchanged */
    },
    abort() {
      /* nothing prepared */
    },
  }) as unknown as PreparedPatchHandle;
}

export function resetBootState(): void {
  supersedeInstalledClientImage();
  environmentListeners.clear();
  retractRevisionRecordRoutes();
  bootErrorHandler?.uninstall();
  bootErrorHandler = undefined;
  liveRoot?.();
  liveRoot = undefined;
  liveSingleFlight?.();
  liveSingleFlight = undefined;
  liveStore?.dispose();
  liveStore = undefined;
  liveRuntime?.retire();
  liveRuntime = undefined;
  liveInvocationPort = undefined;
  previewCarried = undefined;
  livePatchLoader?.dispose();
  livePatchLoader = undefined;
  liveRevision = undefined;
  liveIsland = undefined;
  patchPorts = undefined;
  libraryTracker = createDocumentLibraryTrackerV1();
  pendingLink = undefined;
  tail = Promise.resolve();
  terminalClientHalt = undefined;
  lastSteps = [];
  resetClientReactiveJournalDecision();
}

/** The live runtime's server identity table; undefined without a live runtime or table. */
export function liveServerIdentities(): NativeServerIdentitiesV1 | undefined {
  return liveRuntime?.identities.peek();
}

/** Observed step sequence of the most recent `bootOnce` attempt. */
export function lastBootSteps(): readonly string[] {
  return lastSteps;
}

/** Live loader identity. Undefined before the first `applyPatch` on this document. */
export function livePatchLoaderIdentity():
  | {
      readonly installedImageId: ReleaseImageId | null;
      readonly failedSuccessorId: ReleaseImageId | null;
      readonly lastObservedImageId: ReleaseImageId | null;
    }
  | undefined {
  if (livePatchLoader === undefined) return undefined;
  return {
    installedImageId: livePatchLoader.installedImageId,
    failedSuccessorId: livePatchLoader.failedSuccessorId,
    lastObservedImageId: livePatchLoader.lastObservedImageId,
  };
}

/**
 * Program client bindings listening for the end of the current installation. Registered against
 * the installation current at registration and fired once, synchronously, by
 * {@link supersedeInstalledClientImage}. A binding that follows a successor registers again.
 */
const supersessionListeners = new Set<(successor?: ClientRevealSuccessor) => void>();

/**
 * Signal that the installed client image stops being the one program bindings were bound to: a
 * successor reveal starts (patch loader `onRevealStart`), a cold replacement or prepared cold
 * reveal begins, or boot state resets. It runs before any successor slot body is visible, so a
 * listener disposes its program owner, or advances its binding, before a successor
 * body could render under it. Only a prepared or binding-only patch reveal passes `successor`
 * (same installation, next generation, changed slots); every other path passes nothing, and a
 * binding then stops. A listener that throws does not abort the reveal; its error is rethrown in
 * a microtask for the document's error channel.
 */
function supersedeInstalledClientImage(successor?: ClientRevealSuccessor): void {
  if (supersessionListeners.size === 0) return;
  const listeners = [...supersessionListeners];
  supersessionListeners.clear();
  for (const listener of listeners) {
    try {
      listener(successor);
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  }
}

/**
 * Register a supersession listener for `installation`. If it is no longer the exactly installed
 * image, the listener runs now, with no successor. Returns the unsubscribe.
 */
export function onInstalledClientImageSuperseded(
  installation: object,
  listener: (successor?: ClientRevealSuccessor) => void,
): () => void {
  if (installedClientImage()?.installation !== installation) {
    listener();
    return () => undefined;
  }
  const entry = (successor?: ClientRevealSuccessor): void => listener(successor);
  supersessionListeners.add(entry);
  return () => {
    supersessionListeners.delete(entry);
  };
}

/**
 * The shell delivered the release this document runs again with a renewed server side (an applied
 * environment change): the saved release's value becomes `serverSide` (undefined: unknown) and its
 * queries with no live binding read once (`followManagedQueryServerSide`). Nothing re-runs or
 * reinstalls. An open agent preview that carries its own server side keeps it current, and its
 * end makes this value current, a switch that reads.
 */
export function followClientServerSide(serverSide: string | undefined): void {
  const client = liveStore;
  if (client === undefined) return;
  const saved =
    previewCarried?.runtime === liveRuntime ? previewCarried?.savedServerSide : undefined;
  if (saved !== undefined) saved.value = serverSide;
  else followManagedQueryServerSide(client, serverSide);
}

/**
 * Owners of program instances beside the application's (a program client mount, an attachment
 * activation): each takes a replaced public environment for its instance, or refuses it.
 */
const environmentListeners = new Set<() => ProgramClientEnvironmentRefresh | undefined>();

/** Register an instance owner for {@link refreshClientEnvironment}. Returns the unsubscribe. */
export function onClientEnvironmentReplaced(
  listener: () => ProgramClientEnvironmentRefresh | undefined,
): () => void {
  environmentListeners.add(listener);
  return () => {
    environmentListeners.delete(listener);
  };
}

/**
 * The shell replaced this document's public environment object (`import.meta.env`) under the
 * release the page runs: make every interpreter instance run under the new object, or none.
 * Synchronous. The application store's instance refreshes at its running record
 * (`beginClientEnvironmentRefresh`, which ends an open preview first), then each program instance
 * owner's, which re-reads the application values it holds; what reads the object re-evaluates or
 * re-runs in place and other state stays. When every refresh succeeded they all commit and the
 * result is true.
 *
 * False when the page cannot follow in place, and the caller reloads the document. Every refresh
 * is aborted (each instance again holds the object it ran with) when a refresh was refused,
 * failed or threw, when the installed image is not exact (a successor partly landed), and on an
 * island document, whose modules are native. When a commit throws, the others still commit, so
 * no instance is left on the old object beside committed ones, and the result is false.
 *
 * Natively compiled code is not re-run here. The caller calls this only for an image whose native
 * code holds no value read from the object (the revision document's `environmentFollowsInPlace`).
 *
 * True without work when the document has no installed image: nothing holds the old object.
 */
export function refreshClientEnvironment(): boolean {
  if (liveRevision === undefined && liveIsland === undefined) return true;
  const store = liveStore?._$clientStore;
  if (liveRevision === undefined || store === undefined || installedClientImage() === undefined)
    return false;
  const refreshes: ProgramClientEnvironmentRefresh[] = [];
  let follows = false;
  try {
    const application = beginClientEnvironmentRefresh(store);
    if (application !== undefined)
      refreshes.push({
        ok: application.result.ok,
        commit: application.commit,
        abort: application.abort,
      });
    for (const listener of [...environmentListeners]) {
      if (refreshes.some((refresh) => !refresh.ok)) break;
      const refresh = listener();
      if (refresh !== undefined) refreshes.push(refresh);
    }
    follows = refreshes.every((refresh) => refresh.ok);
  } catch {
    // The document reloads: the reload is the report.
  }
  if (!follows) {
    for (const refresh of refreshes) {
      try {
        refresh.abort();
      } catch {
        // As above.
      }
    }
    return false;
  }
  // Every instance commits, also after one commit threw: none keeps the object it ran with
  // beside others on the new one. A throw may leave its instance partly committed, so the page
  // did not follow: the caller reloads, and the reload is the report.
  let committed = true;
  for (const refresh of refreshes) {
    try {
      refresh.commit();
    } catch {
      committed = false;
    }
  }
  return committed;
}

/**
 * The exactly installed client image, for the program client binding. Undefined before a cold
 * boot reveals, while a live apply left a successor partly landed (`failedSuccessorId` without
 * `predecessorRestored`; a failed prepared reveal restores the predecessor whole), and while a live patch
 * is in flight: then the registry holds slots of no single image. `installation` is the live
 * store, so a cold replacement is a different installation even for an equal image id;
 * `revealGeneration` moves when a successor reveal starts, before any successor slot is visible.
 * `library` is the served library namespace the cold module links to, as boot imported it.
 */
export function installedClientImage():
  | {
      readonly releaseImageId: ReleaseImageId;
      readonly installation: ClientExecutionContext;
      readonly revealGeneration: number;
      readonly library: Readonly<Record<string, unknown>> | undefined;
      readonly libraryId: string | undefined;
      /** `execution.runtimeTracking` of the installed image; the store was created from its manifest. */
      readonly runtimeTracking: boolean;
      /** The page's runtime observation; present only while tracking. */
      readonly observation: PageObservationRuntime | undefined;
      readonly ecosystem: InstalledClientEcosystem | undefined;
      /** An island document: the image holds only the modules its islands read. */
      readonly island?: true;
    }
  | undefined {
  if (liveRevision === undefined || liveStore === undefined) return installedIslandImage();
  const loader = livePatchLoader;
  if (
    loader !== undefined &&
    ((loader.failedSuccessorId !== null && !loader.predecessorRestored) || loader.liveApplyInFlight)
  )
    return undefined;
  return Object.freeze({
    releaseImageId: loader?.installedImageId ?? liveRevision.imageId,
    installation: liveStore,
    revealGeneration: loader?.revealGeneration ?? 0,
    library: liveRevision.library,
    libraryId: liveRevision.libraryId,
    runtimeTracking: liveStore._$clientStore?.runtimeTracking !== false,
    observation: liveStore._$clientStore?.observation,
    ecosystem: liveRevision.ecosystem,
  });
}

/**
 * An island document's installation. The island runtime
 * (`ui-island-revision.ts`) owns its store and patch loader and never sets `liveRevision`; it
 * registers them here, so a program client binding sees one installed image on either kind of
 * document. The loader counts host (server) images; a program successor names the client
 * application image, so `clientImageId` maps each host image the island installed or is
 * revealing to its client image.
 */
export interface InstalledClientEcosystem {
  readonly libraryIds: Readonly<Record<string, string>>;
  readonly namespace: Readonly<Record<string, unknown>>;
}

export interface IslandClientImage {
  readonly installation: ClientExecutionContext;
  readonly loader: PatchLoader;
  clientImageId(hostImageId: ReleaseImageId): ReleaseImageId | undefined;
  /** The served library namespace the projected island module links to. */
  readonly library: Readonly<Record<string, unknown>> | undefined;
  readonly libraryId?: string;
  readonly ecosystem?: InstalledClientEcosystem;
}

let liveIsland: IslandClientImage | undefined;

/** A document holds one installation: no whole-root boot while an island document is installed. */
function refuseBesideIsland(): void {
  if (liveIsland !== undefined) {
    throw new TypeError(
      "whole-root boot: this document already has an installed island client image",
    );
  }
}

function installedIslandImage(): ReturnType<typeof installedClientImage> {
  const island = liveIsland;
  if (island === undefined) return undefined;
  const loader = island.loader;
  if (
    (loader.failedSuccessorId !== null && !loader.predecessorRestored) ||
    loader.liveApplyInFlight ||
    loader.installedImageId === null
  )
    return undefined;
  const releaseImageId = island.clientImageId(loader.installedImageId);
  if (releaseImageId === undefined) return undefined;
  return Object.freeze({
    releaseImageId,
    installation: island.installation,
    revealGeneration: loader.revealGeneration,
    library: island.library,
    libraryId: island.libraryId,
    runtimeTracking: island.installation._$clientStore?.runtimeTracking !== false,
    observation: island.installation._$clientStore?.observation,
    ecosystem: island.ecosystem,
    island: true,
  });
}

/**
 * Register an island document's installation as this document's installed client image.
 * `reveal` is the island loader's `onRevealStart`, with the successor already named by its client
 * image; `uninstall` stops every binding (no successor) and clears the registration. A document
 * holds one installation: a whole-root boot or a second island refuses.
 */
export function installIslandClientImage(island: IslandClientImage): Readonly<{
  reveal(successor?: ClientRevealSuccessor): void;
  uninstall(): void;
}> {
  if (liveRevision !== undefined || liveIsland !== undefined) {
    throw new TypeError("island client image: this document already has an installed client image");
  }
  liveIsland = island;
  return Object.freeze({
    reveal(successor?: ClientRevealSuccessor): void {
      if (liveIsland === island) supersedeInstalledClientImage(successor);
    },
    uninstall(): void {
      if (liveIsland !== island) return;
      supersedeInstalledClientImage();
      liveIsland = undefined;
    },
  });
}

function namespaceOf(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

/** The link an applying patch imported; adopted when that patch installs. */
let pendingLink:
  | Readonly<{ imageId: ReleaseImageId; ecosystem: InstalledClientEcosystem; libraryLink: string }>
  | undefined;

/** An installed successor's interpreted and program bindings resolve through its link. */
function adoptPendingLink(imageId: ReleaseImageId): void {
  const pending = pendingLink;
  if (pending === undefined || pending.imageId !== imageId || liveRevision === undefined) return;
  pendingLink = undefined;
  liveRevision = {
    ...liveRevision,
    ecosystem: pending.ecosystem,
    libraryLink: pending.libraryLink,
  };
}

function selectLibraryTracker(m: RevisionManifest, ports: ClientBootPorts): void {
  if (ports.libraryTracker !== undefined) libraryTracker = ports.libraryTracker;
  configureClientLibraries({
    moduleBroker: ports.moduleBroker,
    libraryTracker,
    base: libraryTracker.current()?.base ?? m.library?.[0]?.hash ?? "",
  });
}

/** Record that `m`'s library refs were imported into this document. */
function evaluateLibrary(m: RevisionManifest): void {
  libraryTracker.claim(evaluatedLibraryOf(m));
}

/** Whether `m` would put a second instance of a library module in this document. */
function libraryConflicts(m: RevisionManifest): boolean {
  return libraryReloadRequired(libraryTracker.current(), evaluatedLibraryOf(m));
}

/**
 * Whether `m` was compiled for another `execution.runtimeTracking` than the installed store holds.
 * The store's value is fixed at install, so such a patch cannot apply in place: it reloads the
 * document like a library change. A page that still sends page context under the old value is
 * refused at the host with KST_RUNTIME_TRACKING_MISMATCH.
 */
function trackingConflicts(m: RevisionManifest): boolean {
  return (
    liveStore !== undefined &&
    (m.runtimeTracking !== false) !== (liveStore._$clientStore?.runtimeTracking !== false)
  );
}

/**
 * Describe a retired `executor` value without coercing untrusted input. `String(object)`
 * runs `toString`/`valueOf`; a hostile value throws through the boot boundary instead of
 * KST_CLIENT_REVISION_DELIVERY_REFUSED. Primitives are safe to stringify. Anything else is named by `typeof` only.
 */
function describeRetiredExecutor(value: unknown): string {
  switch (typeof value) {
    case "string":
      return value;
    case "number":
    case "boolean":
    case "bigint":
    case "undefined":
      return String(value);
    case "symbol":
      return "symbol";
    case "function":
      return "function";
    default:
      return value === null ? "null" : "object";
  }
}

function retiredExecutorField(
  m: RevisionManifest,
): { readonly present: true; readonly described: string } | { readonly present: false } {
  try {
    if (!Object.hasOwn(m, "executor")) return { present: false };
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    return { present: true, described: "unprintable" };
  }
  try {
    const executor = (m as unknown as { readonly executor: unknown }).executor;
    return { present: true, described: describeRetiredExecutor(executor) };
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    return { present: true, described: "unprintable" };
  }
}

function report(
  ports: ClientBootPorts,
  m: RevisionManifest,
  kind: BootKind,
  message: string,
  extra: ClientDiagnosticParams = {},
): void {
  const fault = kind === "evaluate" ? "user" : "client";
  ports.report({
    code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
    fault: "system",
    message,
    params: { kind, fault, imageId: m.imageId, ...extra },
    repairId: "report-system-fault",
  });
}

/**
 * The params KST_CLIENT_REVISION_DELIVERY_REFUSED `evaluate` adds for an authored throw. An interpreter refusal carries its
 * code and node (`causeCode`, `nfId`) as raw data; one that escaped a module's initialization also
 * names that module's scope (`slot`) and the index of its top-level statement evaluating then
 * (`statement`), from which the service quotes the authored lines.
 */
export function evaluateReportParams(error: unknown): ClientDiagnosticParams {
  const interp = runtimeErrorOrigin(error) ?? (isInterpError(error) ? error : undefined);
  const site = initializationSiteOf(error);
  return {
    ...(interp === undefined ? {} : { causeCode: interp.code }),
    ...(interp?.nodeId === undefined ? {} : { nfId: interp.nodeId }),
    ...(site === undefined ? {} : { slot: moduleScopeSlot(site.modulePath) }),
    ...(site?.statement === undefined ? {} : { statement: site.statement }),
  };
}

function reportEvaluate(ports: ClientBootPorts, m: RevisionManifest, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  report(ports, m, "evaluate", message, evaluateReportParams(error));
}

// ─── Reload carry: the write end ─────────────────────────────────────────────

/**
 * The image a capsule written by this document must claim as its predecessor.
 *
 * NOT `liveRevision.imageId` on its own. `liveRevision` records the image that COLD-BOOTED this
 * document and is never updated afterwards; every landed patch moves the running image and only the
 * loader knows it. A capsule stamped with the cold image after three patches would claim a
 * predecessor the successor's activation was not computed against, and the next boot would displace
 * a draft that should have crossed — data moved to recovery for no reason, which is the quiet half
 * of losing it.
 *
 * AND NOT `installedImageId` ON ITS OWN EITHER, which is the defect this ordering fixes.
 * `installedImageId` advances only when a patch lands WHOLE (`patch-loader.ts`'s `applyOnce`: a
 * reveal that was attempted and failed leaves it where it was and records the successor in
 * `failedSuccessorId`; a failed or partial prepare that never revealed records nothing). The
 * project service's next manifest does not agree with that: `session.ts` computes a successor's
 * `predecessorImageId` from `clientRevisionImageId`, which advanced at v2's ACCEPT whether or not the
 * client landed v2. So after a partial v2 the document stamps v1, no successor will ever declare
 * v1, and the importer reports `predecessor-mismatch` and displaces a live draft to recovery.
 *
 * The loader itself already knows the right answer: `applicability` accepts a manifest whose
 * predecessor is `failedSuccessorId` (a fixing revision against the partly-landed image), which is
 * exactly the image the project service will name. So the stamp is the newest identity this document would
 * accept a successor against — `failedSuccessorId` when a patch is part-landed, otherwise
 * `installedImageId`, otherwise the cold image.
 *
 * A SINGLE id is written as `predecessorImageId`. The hybrid lineage rides
 * beside it: last fully installed image, failed successor plus failed slots, and
 * the last image this document observed. Observation is a recorded fact, never
 * an admission identity — a roster-refused successor never landed, so matching
 * it would import a draft under correspondence for an uninstalled document.
 */
function liveReloadStamp():
  | {
      readonly predecessorImageId: ReleaseImageId;
      readonly lineage: ReloadLineage;
    }
  | undefined {
  const loader = livePatchLoader;
  const installedImageId = loader?.installedImageId;
  const installed =
    typeof installedImageId === "string" && installedImageId.length > 0
      ? installedImageId
      : liveRevision?.imageId;
  if (installed === undefined) return undefined;
  const failedSuccessorId = loader?.failedSuccessorId;
  const failed =
    typeof failedSuccessorId === "string" && failedSuccessorId.length > 0
      ? failedSuccessorId
      : null;
  const lastObserved = loader?.lastObservedImageId;
  const observed =
    typeof lastObserved === "string" && lastObserved.length > 0
      ? lastObserved
      : (failed ?? installed);
  return {
    predecessorImageId: failed ?? installed,
    lineage: Object.freeze({
      installedImageId: installed,
      failedSuccessorId: failed,
      failedSlots: Object.freeze(loader === undefined ? [] : [...loader.failedSlots]),
      lastObservedImageId: observed,
    }),
  };
}

/**
 * One door for boot's library-hash document replacement. The loader runs the same
 * exact prepare/replace sequence in-task with the patch's own image id. The
 * capsule is project, predecessor, and lineage only; ordinary Solid values stay
 * with the native runtime. There is no bare reload seam: an absent or failing
 * exact port keeps last-good. Callers already report KST_CLIENT_REVISION_DELIVERY_REFUSED `reload-required`;
 * a returned preparation whose intent does not match is KST_RELOAD_STATE_REFUSED `preparation-mismatch`.
 */
function preparationIntentMatches(
  preparation: {
    readonly intent: {
      readonly reloadScopeId: string;
      readonly predecessorImageId: string;
      readonly successorImageId: string;
    };
  },
  intent: {
    readonly reloadScopeId: string;
    readonly predecessorImageId: string;
    readonly successorImageId: string;
  },
): boolean {
  return (
    preparation.intent.reloadScopeId === intent.reloadScopeId &&
    preparation.intent.predecessorImageId === intent.predecessorImageId &&
    preparation.intent.successorImageId === intent.successorImageId
  );
}

async function deliberateReload(
  ports: ClientBootPorts,
  successorImageId: ReleaseImageId,
): Promise<void> {
  const exact = ports.exactReload;
  const stamp = liveReloadStamp();
  if (exact === undefined || stamp === undefined) {
    return;
  }

  const built = buildReloadCapsule({
    projectId: exact.reloadScopeId,
    predecessorImageId: stamp.predecessorImageId,
    lineage: stamp.lineage,
  });
  if (!built.ok) {
    ports.report({
      ...built.diagnostic,
      message: clientDiagnosticMessage(built.diagnostic.code),
    });
    return;
  }

  const intent = Object.freeze({
    reloadScopeId: exact.reloadScopeId,
    predecessorImageId: stamp.predecessorImageId,
    successorImageId,
  });
  try {
    const resolved = await exact.resolveExactReload(intent);
    if (!resolved.ok) {
      ports.report(resolved.diagnostic);
      return;
    }
    const prepared = await exact.prepareExactReload({
      intent,
      capsule: built.capsule,
    });
    if (!prepared.ok) {
      if (prepared.superseded !== true) ports.report(prepared.diagnostic);
      return;
    }
    if (!preparationIntentMatches(prepared.preparation, intent)) {
      ports.report({
        code: "KST_RELOAD_STATE_REFUSED",
        fault: "system",
        message: clientDiagnosticMessage("KST_RELOAD_STATE_REFUSED"),
        params: {
          reason: "preparation-mismatch",
          imageId: successorImageId,
          preparationId: prepared.preparation.preparationId,
        },
        repairId: "report-system-fault",
      });
      return;
    }
    exact.replaceDocument(prepared.preparation);
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    ports.report({
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      fault: "system",
      message: error instanceof Error ? error.message : String(error),
      params: {
        kind: "fetch",
        fault: "client",
        imageId: successorImageId,
      },
      repairId: "report-system-fault",
    });
  }
}

// ─── Reload carry: the import end ────────────────────────────────────────────

function ownWriteSlots(m: RevisionManifest): readonly string[] | undefined {
  try {
    const patch = m as Partial<PatchManifest>;
    if (!Object.hasOwn(m, "deltas") && !Object.hasOwn(m, "removed")) return undefined;
    const slots: string[] = [];
    const deltas = Object.hasOwn(m, "deltas") ? patch.deltas : undefined;
    if (Array.isArray(deltas)) {
      for (const delta of deltas) {
        if (delta === null || typeof delta !== "object") continue;
        let slot: unknown;
        try {
          slot = Object.hasOwn(delta, "slot")
            ? (delta as { readonly slot: unknown }).slot
            : undefined;
        } catch (error) {
          if (isPermanentReactiveHalt(error)) throw error;
          continue;
        }
        if (typeof slot === "string" && slot.length > 0) slots.push(slot);
      }
    }
    const removed = Object.hasOwn(m, "removed") ? patch.removed : undefined;
    if (Array.isArray(removed)) {
      for (const slot of removed) {
        if (typeof slot === "string" && slot.length > 0) slots.push(slot);
      }
    }
    return Object.freeze(slots);
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    // A hostile getter must not escape the boot uncoded. Covering nothing is the
    // conservative write set: a partial-failure lineage then fails the proof.
    return Object.freeze([]);
  }
}

/**
 * What the ACTIVATED SUCCESSOR asserts about itself, read off the manifest certified activation
 * admitted — never off the capsule, which is the thing being judged.
 *
 * `Object.hasOwn` rather than `!== undefined` for the same reason the retired-executor check uses
 * it: the manifest arrives over the wire and a field inherited from a hostile prototype must not be
 * read as the successor's own claim about its predecessor. A cold activation authorizes no carry
 * and states `""`, which no capsule can match, so its draft is displaced to recovery and the boot
 * is clean. The write set (`deltas.slot ∪ removed`) is the other half of a partial-failure proof.
 */
function activationExpectation(m: RevisionManifest): {
  readonly predecessorImageId: string;
  readonly writeSlots?: readonly string[];
} {
  const patch = m as Partial<PatchManifest>;
  const predecessor = Object.hasOwn(m, "predecessorImageId") ? patch.predecessorImageId : undefined;
  const writeSlots = ownWriteSlots(m);
  return {
    predecessorImageId: typeof predecessor === "string" ? predecessor : "",
    ...(writeSlots === undefined ? {} : { writeSlots }),
  };
}

function assertColdPredecessor(
  m: RevisionManifest,
  predecessor: Readonly<{ readonly imageId: ReleaseImageId }> | undefined,
  ports: ClientBootPorts,
): void {
  const expectation = activationExpectation(m);
  if (expectation.predecessorImageId === "" || predecessor === undefined) return;
  if (predecessor?.imageId === expectation.predecessorImageId) return;
  const error = new ClientExecutionError(
    "KST_CLIENT_REVISION_DELIVERY_REFUSED",
    "cold successor does not name the installed predecessor",
    "system",
    {
      kind: "inapplicable",
      imageId: m.imageId,
      expected: predecessor?.imageId ?? "none",
      found: expectation.predecessorImageId,
    },
  );
  ports.report({
    code: error.code,
    fault: error.fault,
    message: error.message,
    params: error.params,
    repairId: error.repairId,
  });
  throw error;
}

/** A session for a boot with no reload-state port: every member a no-op, no branch at the call sites. */
const NO_CARRY: ReloadImportSession = Object.freeze({
  outcome: "clean" as const,
  commit(): ReloadImportCommitResult {
    return Object.freeze({ outcome: "committed" as const });
  },
  abort(): void {
    /* nothing was installed */
  },
});

/**
 * Every way out of `bootOnce` after the identity capsule was imported and before the mount succeeded.
 *
 * WHY EVERY ONE OF THEM. `beginReloadImport` has already taken a matching identity capsule as this
 * boot's to consume, so a boot that gives up here must not `commit()` it. `abort()` reports
 * `failed-installation` AND — the half that matters — leaves the capsule in the active slot, so the
 * next attempt reads the same identity record again. A `return` that skipped this would, once
 * `commit()` ran on some later boot, compare-and-clear the only copy. The capsule is identity
 * only. Abort leaves that record in the slot. The `detail` names which exit it was; the code is
 * the port's own `failed-installation`.
 */
function abortBoot<T>(reload: ReloadImportSession, detail: string, result: T): T {
  reload.abort(detail);
  return result;
}

function reloadCommitRefusal(
  m: RevisionManifest,
  settled: Extract<ReloadImportCommitResult, { readonly outcome: "refused" }>,
): ClientExecutionError {
  return new ClientExecutionError(
    "KST_RELOAD_STATE_REFUSED",
    "reload carry commit refused",
    "system",
    {
      reason: settled.reason === "stale-clear" ? "failed-installation" : settled.reason,
      at: "commit-clear",
      detail: settled.reason,
      imageId: m.imageId,
    },
  );
}

function beginReloadCarry(m: RevisionManifest, ports: ClientBootPorts): ReloadImportSession {
  const carry = ports.reloadState;
  if (carry === undefined) return NO_CARRY;
  return beginReloadImport({
    port: carry.port,
    projectId: carry.port.projectId,
    report: (note) => {
      ports.report({
        code: note.code,
        fault: note.fault,
        message: note.message,
        params: note.params,
        repairId: note.repairId,
      });
    },
    ...activationExpectation(m),
  });
}

async function importUrl(
  ports: ClientBootPorts,
  m: RevisionManifest,
  ref: Readonly<{ url: string; hash: string }>,
  kind: "library" | "cold-revision",
): Promise<{ ok: true; value: unknown } | { ok: false; params?: { cause: string } }> {
  try {
    const value = await ports.moduleBroker.importServed({ ...ref, kind }, { imageId: m.imageId });
    return { ok: true, value };
  } catch (err) {
    if (isPermanentReactiveHalt(err)) throw err;
    const brokerRefusal = moduleBrokerDiagnostic(err);
    if (brokerRefusal !== undefined) {
      ports.report({
        ...brokerRefusal,
        message: clientDiagnosticMessage(brokerRefusal.code),
      });
      // The browser's link error, which names a missing export (KST_CLIENT_REVISION_DELIVERY_REFUSED `cause`).
      const cause = brokerRefusal.params.cause;
      return typeof cause === "string" ? { ok: false, params: { cause } } : { ok: false };
    }
    report(ports, m, "fetch", err instanceof Error ? err.message : String(err), { url: ref.url });
    return { ok: false };
  }
}

async function bootOnce(
  m: RevisionManifest,
  ports: ClientBootPorts,
): Promise<ClientRevisionBootResult> {
  refuseBesideIsland();
  lastSteps = [];
  let ownedStore: ClientExecutionContext | undefined;
  let ownedRoot: (() => void) | undefined;
  let ownedRuntime: AdmittedServerOperationRuntime | undefined;
  let ownedSingleFlight: (() => void) | undefined;
  function abandonOwnedRuntime(): void {
    if (ownedSingleFlight !== undefined && liveSingleFlight !== ownedSingleFlight) {
      ownedSingleFlight();
      ownedSingleFlight = undefined;
    }
    if (ownedRuntime !== undefined && liveRuntime !== ownedRuntime) {
      ownedRuntime.retire();
    }
  }
  function abortOwned<T>(reload: ReloadImportSession, detail: string, result: T): T {
    abandonOwnedRuntime();
    // Nothing of this boot or a replaced predecessor stays live.
    retractRevisionRecordRoutes();
    return abortBoot(reload, detail, result);
  }
  function finish(): ClientRevisionBootResult {
    return {
      dispose() {
        if (ownedStore === undefined || liveStore !== ownedStore) return;
        supersedeInstalledClientImage();
        retractRevisionRecordRoutes();
        bootErrorHandler?.uninstall();
        bootErrorHandler = undefined;
        livePatchLoader?.dispose();
        livePatchLoader = undefined;
        if (liveRoot === ownedRoot) {
          liveRoot?.();
          liveRoot = undefined;
        }
        if (ownedSingleFlight !== undefined && liveSingleFlight === ownedSingleFlight) {
          liveSingleFlight();
          liveSingleFlight = undefined;
        }
        liveStore.dispose();
        liveStore = undefined;
        liveRevision = undefined;
        patchPorts = undefined;
        if (ownedRuntime !== undefined && liveRuntime === ownedRuntime) {
          liveSingleFlight?.();
          liveSingleFlight = undefined;
          liveRuntime.retire();
          liveRuntime = undefined;
          liveInvocationPort = undefined;
        }
      },
    };
  }
  // THERE IS NO PROJECT-LEVEL EXECUTOR CHOICE, so there is no branch to take. Every admitted
  // authored component compiles through the Solid client, and a frame that still names an executor
  // other than `solid` is a stale producer, not an alternative vehicle.
  //
  // The `"interpreter"` arm that stood here returned a silent empty success — the boot
  // reported nothing, mounted nothing, and handed the caller a result that reads exactly like
  // a successful boot of an empty project. That is a forbidden fallback and a silent-success
  // escape in the boot path, so it refuses with a code like every other unusable frame.
  //
  // X-7 (`9c7efd69f`) has now removed the field from `RevisionManifest`, so the test is the
  // field's PRESENCE rather than its value — the same shape as `carriesRetiredExecutor` in
  // `browser-shell/src/client-executor-boot.ts`. The shell's refusal does not subsume this one:
  // `bootClientRevision` is reachable without going through the shell, and a producer that still
  // stamps the retired field must not boot silently by either door.
  const retired = retiredExecutorField(m);
  if (retired.present) {
    report(ports, m, "shape", "revision carries the retired executor field", {
      executor: retired.described,
    });
    return finish();
  }

  const issues = validateRevisionManifest(m);
  if (issues.length > 0) {
    report(ports, m, "shape", issues.join("; "));
    return finish();
  }

  if (libraryConflicts(m)) {
    report(
      ports,
      m,
      "reload-required",
      "library binding differs from the already-evaluated modules",
    );
    await deliberateReload(ports, m.imageId);
    return finish();
  }

  // Sentinel does not need the new store — run it before dispose so a
  // refusal cannot tear down a live tree.
  try {
    assertSingleReactiveInstance();
  } catch (err) {
    if (isPermanentReactiveHalt(err)) throw err;
    const code = err instanceof ClientExecutionError ? err.code : "KST_DUPLICATE_REACTIVE_LIBRARY";
    const fault = err instanceof ClientExecutionError ? err.fault : "system";
    const message = err instanceof Error ? err.message : String(err);
    const params = err instanceof ClientExecutionError ? err.params : { kind: "instance" };
    ports.report({
      code,
      fault,
      message,
      params,
      repairId: "report-system-fault",
    });
    return finish();
  }

  // Required invocation port, before snapshot/disposal. A missing or invalid
  // port leaves last-good mounted. The runtime is created here so a wrap
  // failure cannot tear the previous store down.
  if (!isInvocationPort(ports.invocation)) {
    reportPreAccept(ports);
    return finish();
  }
  try {
    ownedRuntime = admittedRuntimeFor(ports.invocation, ports.report, serverIdentitiesOf(m));
  } catch (err) {
    if (isPermanentReactiveHalt(err)) throw err;
    if (err instanceof ClientExecutionError) {
      ports.report({
        code: err.code,
        fault: err.fault,
        message: err.message,
        params: err.params,
        repairId: err.repairId,
      });
    } else {
      reportPreAccept(ports);
    }
    return finish();
  }
  const runtime = ownedRuntime;
  // The document's first boot decides the journal, before any module installs.
  decideClientReactiveJournal(m.reactiveJournal === true);

  // Step order: snapshot → dispose old root → flush → installClientExecution → import → mount.
  // A replacement retires the predecessor graph as one explicit stimulus. Initial boot has no
  // predecessor, so it must not manufacture an empty reload transaction.
  const replacing = liveRoot !== undefined || liveStore !== undefined;
  let store!: ClientExecutionContext;
  let moduleClient!: ClientModuleExecutionContext;
  const replaceExecution = (): void => {
    // The predecessor installation is about to be disposed and replaced.
    supersedeInstalledClientImage();
    lastSteps.push("snapshot");
    bootErrorHandler?.uninstall();
    bootErrorHandler = undefined;
    livePatchLoader?.dispose();
    livePatchLoader = undefined;
    liveRevision = undefined;
    patchPorts = undefined;
    liveRoot?.();
    liveRoot = undefined;
    liveSingleFlight?.();
    liveSingleFlight = undefined;
    liveStore?.dispose();
    liveStore = undefined;
    lastSteps.push("dispose");
    flush();
    lastSteps.push("flush");

    const moduleBroker = authoredImportBroker(ports);
    const queryRefresh =
      ports.query !== null &&
      typeof ports.query === "object" &&
      typeof (ports.query as { open?: unknown }).open === "function"
        ? (ports.query as import("./live-query-refresh").LiveQueryRefreshPort)
        : undefined;
    store = installClientExecution(
      (request) => moduleBroker.importAuthored(request),
      {
        releaseImageId: m.imageId,
        identities: runtime.identities,
        ...(ports.serverSide === undefined ? {} : { serverSide: ports.serverSide }),
        ...(queryRefresh === undefined
          ? {}
          : {
              refresh: queryRefresh,
              invocation: ports.invocation,
            }),
        onFault: (fault) =>
          ports.report({
            code:
              typeof (fault as { code?: unknown })?.code === "string"
                ? (fault as { code: string }).code
                : "KST_QUERY_CAPABILITY_INVALID",
            fault: "system",
            message: fault instanceof Error ? fault.message : "managed query runtime fault",
            params: { reason: "runtime-fault" },
            repairId: "report-system-fault",
          }),
      },
      m.runtimeTracking !== false,
      ports.release,
    );
    liveStore = store;
    ownedStore = store;
    lastSteps.push("installClientExecution");
    moduleClient = withBinder(store, runtime);
  };
  if (replacing) withClientReactiveStimulus("executor-reload", replaceExecution);
  else replaceExecution();

  // RELOAD CARRY, THE IMPORT END. Here and not earlier, and here and not later.
  //
  // Not earlier: until `installClientExecution()` above there is no successor store this boot
  // owns — starting the identity transaction before it would abort/commit against a store this boot
  // is about to discard. The capsule is project, predecessor, and lineage only; ordinary Solid
  // values stay with the native runtime.
  //
  // Not later: `commit()` runs only after mount succeeds, and its result is observed. Judging the
  // identity capsule after `render()` would mount a successor before a `stop` could refuse, and a
  // failed entry or mount could not `abort()` while the active record still sits in the slot. A
  // refused compare-and-clear must not publish live identity or retire a predecessor.
  //
  // And only after `validateRevisionManifest` above, because certified activation is the authority:
  // the capsule is judged against a manifest that has already been admitted, never the other way
  // round. Nothing below consults the capsule to decide whether this revision may run.
  const reload = beginReloadCarry(m, ports);
  if (reload.outcome === "stop") {
    // Retained, coded by the port's own factory, and not consumed. The boot does not proceed on a
    // capsule it refused: consuming an identity record the successor did not admit is the silent
    // wrong success this whole seam exists to prevent, and on the product path the reported
    // refusal fails the activation and holds last-good.
    lastSteps.push("reload-carry-stop");
    abandonOwnedRuntime();
    return finish();
  }

  let hydration: HydrationSession | undefined;
  try {
    hydration = openHydration(ports, !replacing);
  } catch (err) {
    if (!(err instanceof ClientExecutionError)) throw err;
    ports.report({
      code: err.code,
      fault: err.fault,
      message: err.message,
      params: err.params,
      repairId: err.repairId,
    });
    return abortOwned(reload, "hydration-refused", finish());
  }

  // Claimed before importing: a failed import may still have evaluated some of the modules.
  evaluateLibrary(m);
  let libraryNamespace: Readonly<Record<string, unknown>> | undefined;
  let ecosystemNamespace: InstalledClientEcosystem | undefined;
  for (const ref of m.library) {
    const loaded = await importUrl(ports, m, ref, "library");
    if (!loaded.ok) return abortOwned(reload, "library-import", finish());
    if (ref === m.library[0]) libraryNamespace = namespaceOf(loaded.value);
    if (ref === m.library[1]) {
      const namespace = namespaceOf(loaded.value);
      if (namespace !== undefined)
        ecosystemNamespace = Object.freeze({
          libraryIds: ecosystemLibraryIdsFromNamespace(namespace),
          namespace,
        });
    }
  }
  lastSteps.push("import-library");

  const cold = await importUrl(ports, m, m.cold, "cold-revision");
  lastSteps.push("import-cold");
  if (!cold.ok) return abortOwned(reload, "cold-import", finish());

  // Interpreted units are data: read and verified now, installed with the entry below.
  let opening: Awaited<ReturnType<typeof readOpeningInterpretedRecord>>;
  try {
    opening = await readOpeningInterpretedRecord(m, ports, libraryNamespace, ecosystemNamespace);
  } catch (err) {
    if (isPermanentReactiveHalt(err)) throw err;
    reportInterpreted(ports, m, err);
    return abortOwned(reload, "interpreted-read", finish());
  }
  let opened: OpenedInterpretedRecord | undefined;

  const entry = (cold.value as { default?: unknown } | null | undefined)?.default;
  if (typeof entry !== "function") {
    report(ports, m, "shape", "cold module default export is not a ClientModuleInitializer");
    return abortOwned(reload, "cold-shape", finish());
  }

  // The revision's record routes, before authored code renders or hydrates, so links
  // render exactly as the server rendered them from the same native rows.
  publishRevisionRecordRoutes(m);

  // Entry registration and render create the admitted authored graph. Keep them in one explicit
  // transaction; imports stay outside because holding a document-global transaction across await
  // would absorb unrelated browser work.
  const mountStimulus = beginClientReactiveStimulus("initial-mount");
  let terminalMount = false;
  try {
    // Module URL must be set around the ClientModuleInitializer call — _$sites runs here,
    // not during broker import. Clearing before the call stores every table
    // with url: undefined and makes resolveSite URL-blind.
    setSiteModuleUrl(m.cold.url);
    try {
      (entry as GeneratedClientModuleInitializer)(hydration?.lower(moduleClient) ?? moduleClient);
    } catch (err) {
      if (isPermanentReactiveHalt(err)) throw err;
      if (isAdmittedServerOperationBinderRefusal(err)) {
        ports.report(err);
      } else if (
        err instanceof ClientExecutionError &&
        err.code === "KST_QUERY_CAPABILITY_INVALID"
      ) {
        ports.report({
          code: err.code,
          fault: err.fault,
          message: err.message,
          params: err.params,
          repairId: err.repairId,
        });
      } else if (
        err instanceof ClientExecutionError &&
        err.code === "KST_CLIENT_REVISION_DELIVERY_REFUSED"
      ) {
        // A delivery defect (a release without its server identities), never the authored code's.
        ports.report({
          code: err.code,
          fault: err.fault,
          message: err.message,
          params: { ...err.params, imageId: m.imageId },
          repairId: err.repairId,
        });
      } else {
        reportEvaluate(ports, m, err);
      }
      return abortOwned(reload, "entry-threw", finish());
    } finally {
      setSiteModuleUrl(undefined);
    }
    lastSteps.push("entry");

    if (opening !== undefined) {
      try {
        opened = defineOpeningInterpretedRecord(
          opening,
          store,
          moduleClient,
          serverIdentitiesOf(m),
        );
      } catch (err) {
        if (isPermanentReactiveHalt(err)) throw err;
        reportInterpreted(ports, m, err);
        return abortOwned(reload, "interpreted-install", finish());
      }
      lastSteps.push("interpreted");
    }

    if (!entryIsDefined(m.entry)) {
      report(ports, m, "shape", `entry is not a registered slot: ${m.entry}`, { entry: m.entry });
      return abortOwned(reload, "entry-undefined", finish());
    }

    try {
      ownedSingleFlight = installGeneratedSingleFlight(
        m.singleFlightPublication,
        store,
        runtime,
        ports.invocation,
      );
    } catch (err) {
      if (isPermanentReactiveHalt(err)) throw err;
      if (err instanceof ClientExecutionError) {
        ports.report({
          code: err.code,
          fault: err.fault,
          message: err.message,
          params: { ...err.params, imageId: m.imageId },
          repairId: err.repairId,
        });
      } else {
        reportEvaluate(ports, m, err);
      }
      return abortOwned(reload, "single-flight-setup", finish());
    }

    // A cold-booted revision that is never patched must still have a handler.
    // Installing it in createPatchLoader alone left every such revision with
    // unhandledErrorHandler null, so an authored effect that threw took the
    // fork's haltReactivity path with no coded diagnostic and no last-good.
    bootErrorHandler = installClientExecutionErrorHandler({
      emit: (diagnostic) =>
        ports.report({
          ...diagnostic,
          message: clientDiagnosticMessage(diagnostic.code),
        }),
    });
    // A stop before this boot's mount settles fails the boot, which reports it: no page recovers.
    setClientStopSink(undefined);

    const Comp = store._$ref(m.entry);
    try {
      // Until the mount settles, a generated root's boundary rethrows project render errors.
      liveRoot = mountingRevisionRoot(() => mountRevisionRoot(Comp as Component, ports, hydration));
      ownedRoot = liveRoot;
      // A lazy root claims after hydrate returns. Preserve a terminal reactive halt through the
      // same outer catch as a synchronous mount, before publication or ordinary failure cleanup.
      if (hydration !== undefined) await hydration.rootOutcome;
      // This door waits only for the root claim, not later streamed fragments. A failed hydration
      // is reported and its mounted boot is rolled back (root, store and runtime disposed),
      // leaving an empty mount,
      // rather than left running over server nodes nothing adopted. `prepareCold` callers decide
      // through `settleHydration` instead.
      const hydratedRoot = liveRoot;
      const hydratedBoot = finish();
      void hydration?.outcome.then((outcome) => {
        if (outcome.ok || liveRoot !== hydratedRoot) return;
        ports.report(outcome.diagnostic);
        hydratedBoot.dispose?.();
      });
    } catch (err) {
      if (isPermanentReactiveHalt(err)) throw err;
      // A throw here is the one failure that can have half-consumed the exact-reload
      // capsule. Retain it and let the next attempt consume it whole. Reported as
      // `evaluate` because an authored body threw, the same as the entry call above.
      reportEvaluate(ports, m, err);
      return abortOwned(reload, "mount-threw", finish());
    }
    lastSteps.push("mount");
    // Normal effects created by the mounted tree are scheduled after render. Drain them before
    // closing the entrance so the next browser event cannot inherit mount work as unattributed.
    mountingRevisionRoot(flush);
  } catch (error) {
    if (isPermanentReactiveHalt(error)) terminalMount = true;
    throw error;
  } finally {
    if (!terminalMount) endClientReactiveStimulus(mountStimulus);
  }
  // Compare-and-clear is the identity transaction's last mutation. A refusal is
  // a failed activation: do not publish live identity over a slot that still
  // holds the imported record or a later occupant. Predecessor graph was already
  // retired by replaceExecution; tear the unpublished successor down rather than
  // reporting it installed.
  const settled = reload.commit();
  if (settled.outcome === "refused") {
    lastSteps.push("reload-carry-commit-refused");
    bootErrorHandler?.uninstall();
    bootErrorHandler = undefined;
    try {
      ownedRoot?.();
    } catch {
      /* successor teardown must continue */
    }
    if (liveRoot === ownedRoot) liveRoot = undefined;
    try {
      ownedSingleFlight?.();
    } catch {
      /* successor teardown must continue */
    }
    if (liveSingleFlight === ownedSingleFlight) liveSingleFlight = undefined;
    if (liveStore === ownedStore && ownedStore !== undefined) {
      try {
        ownedStore.dispose();
      } catch {
        /* successor teardown must continue */
      }
      liveStore = undefined;
    }
    abandonOwnedRuntime();
    retractRevisionRecordRoutes();
    if (liveRuntime !== undefined && liveRuntime !== ownedRuntime) {
      try {
        liveRuntime.retire();
      } catch {
        /* predecessor runtime is already detached from a disposed store */
      }
    }
    liveRuntime = undefined;
    liveInvocationPort = undefined;
    liveRevision = undefined;
    patchPorts = undefined;
    return finish();
  }
  if (liveRuntime !== undefined && liveRuntime !== ownedRuntime) {
    liveSingleFlight?.();
    liveSingleFlight = undefined;
    liveRuntime.retire();
  }
  liveRuntime = ownedRuntime;
  liveSingleFlight = ownedSingleFlight;
  liveInvocationPort = ports.invocation;
  liveRevision = {
    imageId: m.imageId,
    compilerExecutionId: m.compilerExecutionId,
    projectNamespaces: m.projectNamespaces,
    libraryId: m.library[0]?.hash,
    signalPlan: m.signalPlan,
    slotHashes: openingSlotHashes(m, ports, opened),
    classScopes: openingClassScopes(m, ports),
    library: libraryNamespace,
    ecosystem: ecosystemNamespace,
    libraryLink: m.library[1]?.hash,
  };
  patchPorts = ports;
  setClientStopSink(stopToPorts);
  return finish();
}

/**
 * Import a cold image without selecting a new client store or running authored
 * initialization. The returned synchronous reveal is the only point at which
 * the candidate may touch the document or document-global client state.
 */
async function prepareColdOnce(
  m: RevisionManifest,
  ports: ClientBootPorts,
): Promise<ClientColdActivationHandle> {
  refuseBesideIsland();
  const retired = retiredExecutorField(m);
  if (retired.present) {
    report(ports, m, "shape", "revision carries the retired executor field", {
      executor: retired.described,
    });
    throw new ClientExecutionError(
      "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      "cold preparation refused",
      "system",
      {
        kind: "shape",
        imageId: m.imageId,
      },
    );
  }
  const issues = validateRevisionManifest(m);
  if (issues.length > 0) {
    report(ports, m, "shape", issues.join("; "));
    throw new ClientExecutionError(
      "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      "cold preparation refused",
      "system",
      {
        kind: "shape",
        imageId: m.imageId,
      },
    );
  }
  assertSingleReactiveInstance();
  if (!isInvocationPort(ports.invocation)) {
    reportPreAccept(ports);
    throw admittedServerOperationPreAcceptError();
  }
  let runtime: AdmittedServerOperationRuntime;
  try {
    runtime = admittedRuntimeFor(ports.invocation, ports.report, serverIdentitiesOf(m));
  } catch (error) {
    if (error instanceof ClientExecutionError) ports.report(error);
    else reportPreAccept(ports);
    throw error;
  }

  if (libraryConflicts(m)) {
    runtime.retire();
    report(
      ports,
      m,
      "reload-required",
      "library binding differs from the already-evaluated modules",
    );
    throw new ClientExecutionError(
      "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      "cold preparation needs a fresh document",
      "system",
      {
        kind: "reload-required",
        imageId: m.imageId,
      },
    );
  }
  // The document's first boot decides the journal, before any module installs.
  decideClientReactiveJournal(m.reactiveJournal === true);
  // Claimed before importing: a failed import may still have evaluated some of the modules.
  evaluateLibrary(m);
  let libraryNamespace: Readonly<Record<string, unknown>> | undefined;
  let ecosystemNamespace: InstalledClientEcosystem | undefined;
  for (const ref of m.library) {
    const loaded = await importUrl(ports, m, ref, "library");
    if (ref === m.library[0] && loaded.ok) libraryNamespace = namespaceOf(loaded.value);
    if (ref === m.library[1] && loaded.ok) {
      const namespace = namespaceOf(loaded.value);
      if (namespace !== undefined)
        ecosystemNamespace = Object.freeze({
          libraryIds: ecosystemLibraryIdsFromNamespace(namespace),
          namespace,
        });
    }
    if (!loaded.ok) {
      runtime.retire();
      throw new ClientExecutionError(
        "KST_CLIENT_REVISION_DELIVERY_REFUSED",
        "cold library import refused",
        "system",
        {
          kind: "fetch",
          imageId: m.imageId,
          ...loaded.params,
        },
      );
    }
  }
  const cold = await importUrl(ports, m, m.cold, "cold-revision");
  if (!cold.ok) {
    runtime.retire();
    throw new ClientExecutionError(
      "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      "cold module import refused",
      "system",
      {
        kind: "fetch",
        imageId: m.imageId,
        ...cold.params,
      },
    );
  }
  const entry = (cold.value as { default?: unknown } | null | undefined)?.default;
  if (typeof entry !== "function") {
    runtime.retire();
    report(ports, m, "shape", "cold module default export is not a ClientModuleInitializer");
    throw new ClientExecutionError(
      "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      "cold module shape refused",
      "system",
      {
        kind: "shape",
        imageId: m.imageId,
      },
    );
  }
  // Interpreted units are data: read and verified before reveal, installed inside it.
  let opening: Awaited<ReturnType<typeof readOpeningInterpretedRecord>>;
  try {
    opening = await readOpeningInterpretedRecord(m, ports, libraryNamespace, ecosystemNamespace);
  } catch (error) {
    runtime.retire();
    reportInterpreted(ports, m, error);
    throw error;
  }

  let state: "prepared" | "revealed" | "halted" | "finalized" | "rolled-back" = "prepared";
  let candidateStore: ClientExecutionContext | undefined;
  let candidateRoot: (() => void) | undefined;
  let candidateSingleFlight: (() => void) | undefined;
  /** The record routes the candidate's publication replaced; restored by rollback. */
  let priorRecordRoutes: ReturnType<typeof publishRevisionRecordRoutes> | undefined;
  let candidateHandler: ReturnType<typeof beginClientExecutionErrorHandlerReplacement> | undefined;
  let reload: ReloadImportSession = NO_CARRY;
  let settleHydration!: (outcome: Promise<ClientHydrationOutcomeV1> | undefined) => void;
  const hydrationSettled = new Promise<ClientHydrationOutcomeV1 | undefined>((resolve) => {
    settleHydration = resolve;
  });
  let settleRootHydration!: (outcome: Promise<ClientHydrationRootOutcomeV1> | undefined) => void;
  const rootHydrationSettled = new Promise<ClientHydrationRootOutcomeV1 | undefined>((resolve) => {
    settleRootHydration = resolve;
  });
  void rootHydrationSettled.catch(() => {});
  let predecessor:
    | Readonly<{
        root: typeof liveRoot;
        store: typeof liveStore;
        runtime: typeof liveRuntime;
        singleFlight: typeof liveSingleFlight;
        invocationPort: typeof liveInvocationPort;
        patchLoader: typeof livePatchLoader;
        revision: typeof liveRevision;
        ports: typeof patchPorts;
        errorHandler: typeof bootErrorHandler;
        faults: ReturnType<typeof snapshotClientFaults>;
      }>
    | undefined;

  const rollback = (): void => {
    if (state === "halted" || state === "rolled-back" || state === "finalized") return;
    state = "rolled-back";
    let torn = false;
    const restore = (work: (() => void) | undefined): void => {
      if (work === undefined) return;
      try {
        work();
      } catch {
        torn = true;
      }
    };
    restore(() => reload.abort("cold-reveal-rollback"));
    restore(candidateHandler === undefined ? undefined : () => candidateHandler!.rollback());
    restore(candidateRoot);
    candidateRoot = undefined;
    restore(resetErrorHalt);
    restore(flush);
    restore(candidateSingleFlight);
    candidateSingleFlight = undefined;
    restore(candidateStore === undefined ? undefined : () => candidateStore!.dispose());
    candidateStore = undefined;
    restore(() => runtime.retire());
    if (priorRecordRoutes !== undefined) {
      const prior = priorRecordRoutes;
      liveRecordRoutes = prior.live;
      restore(() => publishRecordRouteMapV1(prior.registry));
    }
    priorRecordRoutes = undefined;
    if (predecessor !== undefined) {
      liveRoot = predecessor.root;
      liveStore = predecessor.store;
      liveRuntime = predecessor.runtime;
      liveSingleFlight = predecessor.singleFlight;
      liveInvocationPort = predecessor.invocationPort;
      livePatchLoader = predecessor.patchLoader;
      liveRevision = predecessor.revision;
      patchPorts = predecessor.ports;
      setClientStopSink(stopToPorts);
      bootErrorHandler = predecessor.errorHandler;
      restoreClientFaults(predecessor.faults);
      selectClientExecution(predecessor.store);
    }
    if (torn) {
      const error = new ClientExecutionError(
        "KST_ACTIVATION_TRANSACTION_FAILED",
        "cold activation rollback could not restore every candidate owner",
        "system",
        { phase: "rollback", imageId: m.imageId },
      );
      ports.report({
        code: error.code,
        fault: error.fault,
        message: error.message,
        params: error.params,
        repairId: error.repairId,
      });
      throw error;
    }
  };

  const result = (): ClientRevisionBootResult => ({
    dispose() {
      if (state !== "finalized" || liveStore !== candidateStore) return;
      supersedeInstalledClientImage();
      retractRevisionRecordRoutes();
      bootErrorHandler?.uninstall();
      bootErrorHandler = undefined;
      livePatchLoader?.dispose();
      livePatchLoader = undefined;
      liveRoot?.();
      liveRoot = undefined;
      liveSingleFlight?.();
      liveSingleFlight = undefined;
      liveStore?.dispose();
      liveStore = undefined;
      liveRuntime?.retire();
      liveRuntime = undefined;
      liveInvocationPort = undefined;
      liveRevision = undefined;
      patchPorts = undefined;
    },
  });

  const handle: ClientColdActivationHandle = Object.freeze({
    imageId: m.imageId,
    reveal() {
      if (state !== "prepared") return;
      // The candidate becomes the document's installation; a rollback restores the predecessor's
      // owners, but its program bindings were already superseded.
      supersedeInstalledClientImage();
      predecessor = Object.freeze({
        root: liveRoot,
        store: liveStore,
        runtime: liveRuntime,
        singleFlight: liveSingleFlight,
        invocationPort: liveInvocationPort,
        patchLoader: livePatchLoader,
        revision: liveRevision,
        ports: patchPorts,
        errorHandler: bootErrorHandler,
        faults: snapshotClientFaults(),
      });
      try {
        priorRecordRoutes = publishRevisionRecordRoutes(m);
        const moduleBroker = authoredImportBroker(ports);
        const queryRefresh =
          ports.query !== null &&
          typeof ports.query === "object" &&
          typeof (ports.query as { open?: unknown }).open === "function"
            ? (ports.query as import("./live-query-refresh").LiveQueryRefreshPort)
            : undefined;
        candidateStore = installClientExecution(
          (request) => moduleBroker.importAuthored(request),
          {
            releaseImageId: m.imageId,
            identities: runtime.identities,
            ...(ports.serverSide === undefined ? {} : { serverSide: ports.serverSide }),
            ...(queryRefresh === undefined
              ? {}
              : {
                  refresh: queryRefresh,
                  invocation: ports.invocation,
                }),
            onFault: (fault) =>
              ports.report({
                code:
                  typeof (fault as { code?: unknown })?.code === "string"
                    ? (fault as { code: string }).code
                    : "KST_QUERY_CAPABILITY_INVALID",
                fault: "system",
                message: fault instanceof Error ? fault.message : "managed query runtime fault",
                params: { reason: "runtime-fault" },
                repairId: "report-system-fault",
              }),
          },
          m.runtimeTracking !== false,
          ports.release,
        );
        if (predecessor.store !== undefined || ports.reloadState === undefined) {
          assertColdPredecessor(m, predecessor.revision, ports);
        } else {
          // A new document has no in-memory predecessor. Its host-owned exact
          // reload capsule is the only correspondence source and remains
          // transactional until finalize/rollback.
          reload = beginReloadCarry(m, ports);
          if (reload.outcome === "stop") {
            throw new ClientExecutionError(
              "KST_RELOAD_STATE_REFUSED",
              "reload carry refused",
              "system",
              {
                imageId: m.imageId,
              },
            );
          }
        }
        const hydration = openHydration(
          ports,
          predecessor.root === undefined && predecessor.store === undefined,
        );
        const moduleClient = withBinder(candidateStore, runtime);
        setSiteModuleUrl(m.cold.url);
        try {
          (entry as GeneratedClientModuleInitializer)(
            hydration?.lower(moduleClient) ?? moduleClient,
          );
        } catch (error) {
          // The catch below reports only uncoded errors; a delivery defect reports here, once.
          if (
            error instanceof ClientExecutionError &&
            error.code === "KST_CLIENT_REVISION_DELIVERY_REFUSED"
          ) {
            ports.report({
              code: error.code,
              fault: error.fault,
              message: error.message,
              params: { ...error.params, imageId: m.imageId },
              repairId: error.repairId,
            });
          }
          throw error;
        } finally {
          setSiteModuleUrl(undefined);
        }
        let opened: OpenedInterpretedRecord | undefined;
        if (opening !== undefined) {
          try {
            opened = defineOpeningInterpretedRecord(
              opening,
              candidateStore,
              moduleClient,
              serverIdentitiesOf(m),
            );
          } catch (error) {
            if (isPermanentReactiveHalt(error)) throw error;
            reportInterpreted(ports, m, error);
            throw new ClientExecutionError(
              "KST_CLIENT_REVISION_DELIVERY_REFUSED",
              "interpreted client record refused",
              "system",
              {
                kind: "evaluate",
                imageId: m.imageId,
              },
            );
          }
        }
        if (!entryIsDefined(m.entry)) {
          throw new ClientExecutionError(
            "KST_CLIENT_REVISION_DELIVERY_REFUSED",
            "entry is not a registered slot",
            "system",
            {
              kind: "shape",
              imageId: m.imageId,
              entry: m.entry,
            },
          );
        }
        try {
          candidateSingleFlight = installGeneratedSingleFlight(
            m.singleFlightPublication,
            candidateStore,
            runtime,
            ports.invocation,
          );
        } catch (error) {
          // The catch below reports only uncoded errors; a coded refusal reports here, once.
          if (error instanceof ClientExecutionError) {
            ports.report({
              code: error.code,
              fault: error.fault,
              message: error.message,
              params: { ...error.params, imageId: m.imageId },
              repairId: error.repairId,
            });
          }
          throw error;
        }
        candidateHandler = beginClientExecutionErrorHandlerReplacement({
          emit: (diagnostic) =>
            ports.report({
              ...diagnostic,
              message: clientDiagnosticMessage(diagnostic.code),
            }),
        });
        const Comp = candidateStore._$ref(m.entry);
        setClientStopSink(undefined);
        // Until the mount settles, a generated root's boundary rethrows project render errors.
        mountingRevisionRoot(() => {
          candidateRoot = mountRevisionRoot(Comp as Component, ports, hydration);
          flush();
        });

        // Settle the identity capsule before this candidate becomes the live
        // owner. Product activation inspects client refusals after reveal and
        // before exact-head / predecessor retirement; a void commit would let
        // that path report success over a retained or foreign capsule.
        const settled = reload.commit();
        if (settled.outcome === "refused") {
          throw reloadCommitRefusal(m, settled);
        }

        liveRoot = candidateRoot;
        liveStore = candidateStore;
        liveRuntime = runtime;
        liveSingleFlight = candidateSingleFlight;
        liveInvocationPort = ports.invocation;
        livePatchLoader = undefined;
        liveRevision = {
          imageId: m.imageId,
          compilerExecutionId: m.compilerExecutionId,
          projectNamespaces: m.projectNamespaces,
          libraryId: m.library[0]?.hash,
          signalPlan: m.signalPlan,
          slotHashes: openingSlotHashes(m, ports, opened),
          classScopes: openingClassScopes(m, ports),
          library: libraryNamespace,
          ecosystem: ecosystemNamespace,
          libraryLink: m.library[1]?.hash,
        };
        patchPorts = ports;
        setClientStopSink(stopToPorts);
        bootErrorHandler = candidateHandler;
        state = "revealed";
        settleRootHydration(
          hydration?.rootOutcome.catch((error: unknown) => {
            if (isPermanentReactiveHalt(error)) {
              state = "halted";
              terminalClientHalt = error;
            }
            throw error;
          }),
        );
        settleHydration(hydration?.outcome);
      } catch (error) {
        settleRootHydration(undefined);
        settleHydration(undefined);
        if (isPermanentReactiveHalt(error)) {
          // The document-level owner retains this exact partially settled runtime.
          // Rolling it back would contradict the permanent-halt contract and can
          // re-enter the reactive system after its deterministic cap has fired.
          state = "halted";
          terminalClientHalt = error;
          throw error;
        }
        if (!(error instanceof ClientExecutionError)) {
          reportEvaluate(ports, m, error);
        }
        rollback();
        throw error;
      }
    },
    finalize() {
      if (state !== "revealed") return result();
      // Reveal already settled a matching identity capsule. Re-run is
      // idempotent; a late refusal must not retire the predecessor.
      const settled = reload.commit();
      if (settled.outcome === "refused") {
        throw reloadCommitRefusal(m, settled);
      }
      // Publish terminal identity before cleanup and fence every predecessor
      // disposer: no cleanup callback may reopen rollback after exact head.
      state = "finalized";
      candidateHandler?.finalize();
      if (!anySlotFailing()) ports.failuresHealed?.("boot");
      // Reads the server could not be reached for that a retry recovered heal the page's notice
      // about them, and only that one.
      setUnavailableReadsHealed(() => {
        if (!anySlotFailing()) (patchPorts ?? ports).failuresHealed?.("reads");
      });
      const retire = (work: (() => void) | undefined, owner: string): void => {
        if (work === undefined) return;
        try {
          work();
        } catch {
          ports.report({
            code: "KST_ACTIVATION_TRANSACTION_FAILED",
            fault: "system",
            message:
              "KST_ACTIVATION_TRANSACTION_FAILED: predecessor cleanup failed after cold activation",
            params: { phase: "cleanup", owner, imageId: m.imageId },
            repairId: "report-system-fault",
          });
        }
      };
      retire(
        predecessor?.patchLoader === undefined
          ? undefined
          : () => predecessor!.patchLoader!.dispose(),
        "patch-loader",
      );
      retire(
        predecessor?.errorHandler === undefined
          ? undefined
          : () => predecessor!.errorHandler!.uninstall(),
        "error-handler",
      );
      retire(predecessor?.root, "solid-root");
      retire(predecessor?.singleFlight, "single-flight-adapter");
      retire(
        predecessor?.store === undefined ? undefined : () => predecessor!.store!.dispose(),
        "client-store",
      );
      if (predecessor?.runtime !== undefined && predecessor.runtime !== runtime) {
        retire(() => predecessor!.runtime!.retire(), "invocation-runtime");
      }
      return result();
    },
    rollback,
    commit() {
      handle.reveal();
      return handle.finalize();
    },
    settleHydration: () => hydrationSettled,
    settleRootHydration: () => rootHydrationSettled,
  });
  return handle;
}

export function enqueueClientTask<T>(task: () => Promise<T>): Promise<T> {
  if (terminalClientHalt !== undefined) return Promise.reject(terminalClientHalt);
  const run = tail.then(() => {
    // A task may have reserved its queue position before an earlier task breaches the cap.
    // Recheck at execution time so that already-queued work cannot enter the halted document.
    if (terminalClientHalt !== undefined) throw terminalClientHalt;
    return task();
  });
  tail = run.then(
    () => undefined,
    (error) => {
      if (isPermanentReactiveHalt(error)) terminalClientHalt = error;
    },
  );
  return run;
}

export function bootClientRevision(
  m: RevisionManifest,
  ports: ClientBootPorts,
): Promise<ClientRevisionBootResult> {
  selectLibraryTracker(m, ports);
  return enqueueClientTask(() => bootOnce(m, ports));
}

// The served library's established public export is bootClientRevision. Its
// patch method keeps delivery on that already-evaluated module instance, so a
// changed successor library is checked before the glue imports it.
export namespace bootClientRevision {
  export async function preparePatch(
    m: PatchManifest,
    ports: ClientBootPorts,
  ): Promise<PreparedClientInstallationV1<Omit<ClientRevisionBootDiagnostic, "message">>> {
    // From its preparation until it commits or aborts the patch is an in-place update in flight:
    // a read a live binding's fence asks for waits for it, so it presents the successor's release.
    const settled = holdInPlaceUpdate();
    let prepared: PreparedClientInstallationV1<Omit<ClientRevisionBootDiagnostic, "message">>;
    try {
      prepared = prepareClientPatchHandle(
        await applyPatch(m, ports),
        livePatchLoader?.installedImageId ?? liveRevision?.imageId ?? m.imageId,
      );
    } catch (error) {
      settled();
      throw error;
    }
    return Object.freeze({
      commit(participant?: Parameters<typeof prepared.commit>[0]) {
        try {
          return prepared.commit(participant);
        } finally {
          settled();
        }
      },
      abort() {
        try {
          prepared.abort();
        } finally {
          settled();
        }
      },
    });
  }

  export function prepareCold(
    m: RevisionManifest,
    ports: ClientBootPorts,
  ): Promise<ClientColdActivationHandle> {
    selectLibraryTracker(m, ports);
    return enqueueClientTask(() => prepareColdOnce(m, ports));
  }

  export function applyPatch(m: PatchManifest, ports: ClientBootPorts): Promise<ClientPatchHandle> {
    selectLibraryTracker(m, ports);
    // Reserve at event arrival. The queued operation observes the installed
    // revision and runs the loader body directly, without taking a second
    // position behind a later boot.
    return enqueueClientTask(async () => {
      const heldRuntime = liveRuntime !== undefined || liveInvocationPort !== undefined;
      if (liveRevision === undefined && !heldRuntime) {
        const booted = await bootOnce(m, ports);
        return Object.freeze({
          imageId: m.imageId,
          landed: [],
          failed: [],
          commit() {
            /* cold applyPatch already mounted */
          },
          abort() {
            booted.dispose?.();
          },
        });
      }
      // A changed library cannot execute any successor module in this
      // document, and a project namespace the document did not install cannot
      // be resolved in it: the loader records the reload carry and exits first.
      // Let that classification happen before comparing a freshly composed port;
      // otherwise a deliberate reload is mislabeled KST_SERVER_TRANSPORT_UNAVAILABLE and the draft is
      // never stored. Other patches still require exact port identity.
      const requiresLibraryReload =
        liveRevision !== undefined &&
        (libraryConflicts(m) ||
          trackingConflicts(m) ||
          !projectNamespacesInstalled(liveRevision.projectNamespaces, m.projectNamespaces));
      if (!requiresLibraryReload && ports.invocation !== liveInvocationPort) {
        return invocationMismatchHandle(ports, m.imageId);
      }
      if (liveRevision === undefined) {
        // Failed replacement already created a runtime then cleared liveRevision
        // while holding last-good invoke. Deltas have no predecessor.
        return invocationMismatchHandle(ports, m.imageId);
      }
      patchPorts = ports;
      if (livePatchLoader === undefined) {
        // One handler per document (KST_DUPLICATE_ERROR_HANDLER_INSTALL refuses a second). The loader's is
        // the same handler with the live patch ports, so boot's stands down.
        bootErrorHandler?.uninstall();
        bootErrorHandler = undefined;
        const booted = liveRevision;
        const initialPorts = ports;
        livePatchLoader = createPatchLoader({
          initialImageId: booted.imageId,
          ...(booted.compilerExecutionId === undefined
            ? {}
            : { initialCompilerExecutionId: booted.compilerExecutionId }),
          libraryReloadRequired: (patch) => libraryConflicts(patch) || trackingConflicts(patch),
          initialProjectNamespaces: booted.projectNamespaces,
          initialSignalPlan: booted.signalPlan,
          initialSlotHashes: booted.slotHashes,
          initialClassScopes: booted.classScopes,
          failuresHealed: () => (patchPorts ?? initialPorts).failuresHealed?.("landing"),
          moduleBroker: Object.freeze({
            importServed: (
              ref: Parameters<ClientRevisionBootPorts["moduleBroker"]["importServed"]>[0],
              attribution: Parameters<ClientRevisionBootPorts["moduleBroker"]["importServed"]>[1],
            ) => (patchPorts ?? initialPorts).moduleBroker.importServed(ref, attribution),
            importAuthored: (
              request: Parameters<ClientRevisionBootPorts["moduleBroker"]["importAuthored"]>[0],
            ) => (patchPorts ?? initialPorts).moduleBroker.importAuthored(request),
          }),
          patchPolicy: (patchPorts ?? initialPorts).patchPolicy,
          exactReload: (patchPorts ?? initialPorts).exactReload,
          // Same treatment as boot's handler, and for the same reason: this port is ALSO the
          // emit for the loader's own installClientExecutionErrorHandler, so a fixed "patch delivery
          // refused" mislabels every reactive error reported after the first patch. A real
          // differential artifact carried `KST_FAULT_SITE_UNJOINABLE: patch delivery refused`, which is the
          // unjoinable-frame code and has nothing to do with delivery.
          report: (diagnostic) =>
            (patchPorts ?? initialPorts).report({
              ...diagnostic,
              message: clientDiagnosticMessage(diagnostic.code),
            }),
          admittedServerOperationBinder:
            liveRuntime === undefined
              ? () => {
                  throw admittedServerOperationPreAcceptError();
                }
              : liveRuntime.bind,
          admittedServerQueryBinder:
            liveRuntime === undefined
              ? () => {
                  throw admittedServerOperationPreAcceptError();
                }
              : liveRuntime.bindQuery,
          managedRouterActionBinder:
            liveRuntime === undefined
              ? () => {
                  throw admittedServerOperationPreAcceptError();
                }
              : liveRuntime.bindManagedAction,
          beginManagedRouterActionBindings: liveRuntime?.beginManagedActionBindings,
          onRevealStart: (successor) => {
            const store = liveStore?._$clientStore;
            if (store !== undefined) queueMicrotask(previewOutlivingReveal(store));
            endPreviewTransport();
            supersedeInstalledClientImage(successor);
          },
          onInstalled: adoptPendingLink,
          runningInterpretedRecord: () => {
            const clientStore = liveStore?._$clientStore;
            return clientStore === undefined ? undefined : runningInterpretedRecord(clientStore);
          },
        });
      }
      // A successor of the same library binding may link another roster: its link re-exports the
      // same module instances, so it loads in place and interpreted and program bindings resolve
      // through it once the patch installs.
      // Only a patch the loader may apply imports its link: every case `applicability` applies
      // is covered here, so no slot module loads a link this document has not claimed.
      let ecosystem = liveRevision.ecosystem;
      const link = m.library[1];
      const loader = livePatchLoader;
      const applies =
        m.predecessorImageId !== null &&
        (m.predecessorImageId === loader.installedImageId ||
          m.predecessorImageId === loader.failedSuccessorId ||
          m.retryOfImageId === loader.installedImageId);
      const relinked =
        !requiresLibraryReload &&
        applies &&
        link !== undefined &&
        link.hash !== liveRevision.libraryLink;
      pendingLink = undefined;
      if (relinked) {
        evaluateLibrary(m);
        const loaded = await importUrl(ports, m, link, "library");
        const namespace = loaded.ok ? namespaceOf(loaded.value) : undefined;
        if (namespace === undefined) {
          return interpretedRefusalHandle(
            m,
            new ClientExecutionError(
              "KST_CLIENT_REVISION_DELIVERY_REFUSED",
              "library link import refused",
              "system",
              {
                kind: "fetch",
                imageId: m.imageId,
              },
            ),
          );
        }
        ecosystem = Object.freeze({
          libraryIds: ecosystemLibraryIdsFromNamespace(namespace),
          namespace,
        });
        pendingLink = Object.freeze({ imageId: m.imageId, ecosystem, libraryLink: link.hash });
      }
      // A release that names an interpreted record applies its successor message with the ESM
      // patch in one transaction; the loader refuses a successor for another record (KST_CLIENT_REVISION_DELIVERY_REFUSED).
      // A release naming the record the store already runs moves no interpreted slot, and one
      // naming none over a running interpreter instance retires it in the same transaction.
      // A release this image cannot reach (it missed one) exchanges nothing: its record may bind a
      // library link only that release imported, and the loader replaces the document.
      const store = liveStore;
      const successorPort = ports.interpreted?.successor;
      const clientStore = store?._$clientStore;
      const running = clientStore === undefined ? undefined : runningInterpretedRecord(clientStore);
      let interpreted: Awaited<ReturnType<typeof releaseInterpretedRecord>> | undefined;
      if (
        m.interpreted === undefined &&
        running !== undefined &&
        !requiresLibraryReload &&
        applies
      ) {
        const retirement = retireInterpreterInstance(clientStore!);
        if (retirement !== undefined)
          interpreted = Object.freeze({ successor: retirement, retain: () => undefined });
      } else if (
        m.interpreted !== undefined &&
        m.interpreted.record.hash !== running &&
        !requiresLibraryReload &&
        applies &&
        successorPort !== undefined &&
        store !== undefined
      ) {
        try {
          interpreted = await releaseInterpretedRecord({
            want: m.interpreted.record.hash as import("@karst/atlas").NfRecordId,
            store: clientStoreOf(store),
            ref: store._$ref,
            library: liveRevision.library ?? {},
            libraries: interpretedLibraryResolver(
              liveRevision.libraryId,
              liveRevision.library,
              ecosystem,
            ),
            successor: successorPort,
            ...(ports.release === undefined ? {} : { release: ports.release }),
          });
        } catch (err) {
          if (isPermanentReactiveHalt(err)) throw err;
          reportInterpreted(ports, m, err);
          return interpretedRefusalHandle(m, err);
        }
      }
      const prepared = await applyReservedPatch(livePatchLoader, m, interpreted?.successor);
      // The release this patch installs is the compiled observation's basis once its reveal commits.
      const observation = compiledObservationOf(store);
      const staged =
        observation === undefined
          ? prepared
          : Object.freeze({
              ...prepared,
              commit(...args: Parameters<typeof prepared.commit>) {
                return observation.staging(ports.release, () => prepared.commit(...args));
              },
            });
      // The record is content-addressed, so a new release may name the running record: its code
      // keeps running, and once the patch commits its observation basis is this release.
      const adopted = ports.release;
      const handle =
        interpreted !== undefined ||
        m.interpreted === undefined ||
        m.interpreted.record.hash !== running ||
        store === undefined ||
        adopted === undefined
          ? staged
          : Object.freeze({
              ...staged,
              commit(...args: Parameters<typeof staged.commit>) {
                const result = staged.commit(...args);
                if (livePatchLoader?.installedImageId === m.imageId)
                  adoptInterpretedReleaseV1(clientStoreOf(store), adopted);
                return result;
              },
            });
      return withSuccessorRecordRoutes(
        withSuccessorServerIdentities(
          interpreted === undefined || store === undefined
            ? handle
            : Object.freeze({
                ...handle,
                commit(...args: Parameters<typeof handle.commit>) {
                  const result = handle.commit(...args);
                  // Retained only once the store runs it: a failed apply keeps the predecessor's units.
                  if (
                    interpretedGraphOf(clientStoreOf(store)).recordId ===
                    interpreted!.successor.recordId
                  )
                    interpreted!.retain();
                  return result;
                },
              }),
          m,
          ports.serverSide,
        ),
        m,
      );
    });
  }
}
