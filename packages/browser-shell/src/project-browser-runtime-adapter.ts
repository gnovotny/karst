import {
  ecosystemLibraryIdsFromNamespace,
  evaluatedLibraryOf,
  libraryReloadRequired,
  libraryBindingV1,
  type LibraryBindingV1,
} from "@karst/atlas";
import { isCanonicalId } from "@karst/crypto";
import { workCount, workEnd, workMark, workStart, workTimed } from "@karst/crypto/work";
import { asStyleRevisionId } from "@karst/client-runtime/style-revision";
import {
  asReleaseImageId,
  clientModuleUrl,
  isClientModuleUrlOf,
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
  admitUiPlanV1,
  decodeNativeSolidDataOperations,
  runtimeSignalPlanV1,
  admitPatchManifest,
  copyClientDiagnosticParams,
  type ClientHydrationOutcomeV1,
  type ClientHydrationRootOutcomeV1,
  type PatchManifest,
  type AdmittedDynamicImportTable,
  type AuthoredProjectNamespace,
  type ClientModuleRef,
  type ClientRevealParticipant,
  type ClientRevisionBootDiagnostic,
  type ClientRevisionBootResult,
  type CertifiedSourceTargetV1,
  type CurrentClientApplicationPlanV1,
  type RevisionManifest,
  type RuntimeSignalPlanV1,
  type UiPlanV1,
  type NativeSolidDataOperations,
  uiNativeSlotAddressV1,
  uiPlanSiteKeyV1,
  UI_NATIVE_FRAME_ROOT_ID_V1,
  uiLevelledRouteChainV1,
  uiRouteLevelFrameIdV1,
  type ExactReloadPreparationId,
  type ClientInterpretedDeliveryPortV1,
  type ObservationReleaseV1,
} from "@karst/atlas";

import {
  createProjectRevisionDataLoader,
  projectRevisionDataDiagnostic,
  type ResolvedRevisionData,
} from "./project-revision-data";
import type { AttachmentSupportTablesV1 } from "@karst/client-runtime/program-attachment-activation";
import { ownAttachmentSupportV1 } from "./attachment-support";
import {
  configureServedClientLibraries,
  documentLibraryTrackerFor,
  prepareClientRevision,
  prepareClientPatchRevision,
} from "./client-executor-boot";
import {
  createMemoryModulePreparationLedger,
  createModuleBroker,
  createProductionModuleBroker,
  ModuleBrokerConfigurationRefusal,
  type AuthoredImportTargetRefusal,
  type ModulePreparationLedger,
  type ModuleImportRef,
} from "./module-broker";
import {
  PROJECT_BOOT_HOLD_NOTICE_ATTRIBUTE,
  PROJECT_REFUSAL_NOTICE_ATTRIBUTE,
  ProjectReleaseRollbackFailure,
  sameProjectBrowserRelease,
  type PreparedProjectRelease,
  type ProjectReleaseAdoption,
  type ProjectReleaseCommitResult,
  type ProjectReleaseRollbackDiagnostic,
  type TransactionalProjectReleaseInstaller,
} from "./project-browser-client";
import type { ProjectBrowserCursorV1, ProjectBrowserReleaseV1 } from "./project-browser-protocol";
import type { ProjectBrowserTransport } from "./project-browser-transport";
import {
  createProjectExactReload,
  projectReloadScope,
  type ProjectReloadTargetReservation,
} from "./project-exact-reload";
import {
  adoptProjectDocumentHost,
  beginPreparedProjectDocumentHostActivation,
  beginProjectDocumentStyleActivation,
  projectDocumentHost,
  type AdoptedSheetsHost,
  type ProjectDocumentHost,
  type ProjectDocumentHostActivation,
  type ProjectDocumentHostDiagnostic,
  type ProjectStyleSheetLike,
} from "./project-document-host";
import type { PreviewStylePortV1 } from "./preview-controller";
import type {
  ProgramStyleRegistry,
  ProgramStyleSheet,
  ProgramStyleTransaction,
} from "./program-style-registry";
import {
  programStyleDiagnosticV1,
  ownStyleRuleIndexV1,
  requestProgramStylesV1,
} from "./program-style-registry";
import { projectNoticeElement, writeProjectNotice } from "./project-notice";
import type { ProjectUiNativeNavigation, ProjectUiNavigationPort } from "./project-ui-navigation";
import { uiClientModulesEncodingV1 } from "./project-ui-native-guard";

type ReplaceableProjectSheet = ProjectStyleSheetLike & {
  replace(cssText: string): Promise<unknown>;
};

export interface BundledProjectReleaseInstallerOptions {
  readonly document: Document;
  readonly container: HTMLElement;
  readonly transport: ProjectBrowserTransport;
  readonly programStyles?: ProgramStyleRegistry;
  readonly nativeImport?: (url: string) => Promise<unknown>;
  readonly createSheet?: () => ReplaceableProjectSheet;
  readonly adoptedSheetsHost?: (document: Document) => AdoptedSheetsHost | undefined;
  /**
   * A client-rendered document's link to its selected release's stylesheet
   * (`data-release-stylesheet`). A cold installation's commit removes it while it is connected.
   */
  readonly documentStylesheet?: Element;
  /** Durable exact-head transaction, injectable for the owning host and regression proof. */
  readonly preparationLedger?: ModulePreparationLedger;
  readonly exactReload?: ReturnType<typeof createProjectExactReload>;
  /** Queue callback: synchronously gate operations, then drain the active Frame. */
  readonly beforeDocumentNavigation?: () => void | boolean | PromiseLike<void | boolean>;
  /** Popstate/BFCache callback: synchronously gate operations. */
  readonly beforeDocumentReload?: () => void;
  /**
   * The mounted application stopped after its mount settled, with `fault`; `posted` is the stop's
   * report post. Not called while this document is being replaced.
   */
  readonly onApplicationStopped?: (
    fault: "user" | "system",
    posted: Promise<unknown> | undefined,
  ) => void;
  /** Navigation port handed to the island runtime's per-level Router. */
  readonly uiNavigation?: ProjectUiNavigationPort;
  /** Each served client library namespace, once imported and before application code runs. */
  readonly onLibrary?: (namespace: Readonly<Record<string, unknown>>) => void | (() => void);
  /**
   * The attachment support tables a client revision carries,
   * by its client image, before that image's preparation imports anything.
   */
  readonly onAttachmentSupport?: (
    releaseImageId: string,
    tables: AttachmentSupportTablesV1,
  ) => void;
}

type ProjectRevisionBase = Readonly<{
  sourceTarget: CertifiedSourceTargetV1;
  applicationPlan: CurrentClientApplicationPlanV1;
  signalPlan: RuntimeSignalPlanV1;
  styleId: ReturnType<typeof asStyleRevisionId>;
}>;

type CsrProjectRevision = ProjectRevisionBase &
  Readonly<{
    kind: "csr";
    manifest: PatchManifest;
    slotHashes: ReadonlyMap<string, string>;
    /** The image's module scopes that declare a class, decoded for an opening too. */
    classScopes: readonly string[];
    /**
     * The revision document's `environmentFollowsInPlace`, present only as `true`: no compiled
     * code of the image holds a value read from the public environment, so the page follows
     * changed `PUBLIC_` values in place. Absent is false: the page reloads for them.
     */
    environmentFollowsInPlace: boolean;
    /** Present exactly when the image was compiled with `execution.attachmentHooks`. */
    attachmentSupport: AttachmentSupportTablesV1 | undefined;
  }>;

type UiProjectRevision = ProjectRevisionBase &
  Readonly<{
    kind: "ui-islands";
    plan: UiPlanV1;
    /** The issuer's plan digest, bound by the revision digest; never re-encoded here. */
    planDigest: `b3:${string}`;
    entry: string;
    library: readonly ClientModuleRef[];
    libraryBinding?: LibraryBindingV1;
    /** `execution.runtimeTracking` of the image; present only as `false`. */
    runtimeTracking?: false;
    /** `execution.reactiveJournal`; present only as `true`. First mount reads it. */
    reactiveJournal?: true;
    modules: readonly ClientModuleRef[];
    nativeData: NativeSolidDataOperations;
    /** The native index digest, verified against the plan and fetched closure at decode. */
    nativeDataDigest: string;
    /** The complete client module/export set every delivery open must name, encoded once. */
    clientModuleSet: string;
    contracts: UiIslandContracts;
  }>;

type ProjectRevision = CsrProjectRevision | UiProjectRevision;

type UiHandle = Readonly<{
  reveal(): Readonly<{
    rootOutcome: Promise<ClientHydrationRootOutcomeV1>;
    outcome: Promise<ClientHydrationOutcomeV1>;
  }>;
  prepareBindingSuccessor(
    input: Readonly<{
      predecessorImageId: ReturnType<typeof asReleaseImageId>;
      successorImageId: ReturnType<typeof asReleaseImageId>;
      successorClientImageId: ReturnType<typeof asReleaseImageId>;
      signalPlan: RuntimeSignalPlanV1;
      nativeData: NativeSolidDataOperations;
      /** The successor release: the observation basis once the binding commits. */
      release: ObservationReleaseV1;
    }>,
  ): Readonly<{ commit(): void; abort(): void; refreshRetainedQueries(): void }>;
  /** The running release's renewed server side: its queries with no live binding read once. */
  followServerSide(): void;
  /** Present once a per-level Router root revealed. */
  readonly navigation?: ProjectUiNativeNavigation;
  dispose(): void;
}>;

/**
 * A UI revision's retained island contract, computed once per revision: its complete slot contracts
 * indexed by native slot address and its client site contracts indexed by site ref. Each element
 * is encoded once; a successor compares encodings per address. A slot address hashes only its
 * declaration slot and site id, so the encoding carries the rest of the contract.
 */
type UiIslandContracts = Readonly<{
  slots: ReadonlyMap<string, string>;
  sites: ReadonlyMap<string, string>;
}>;

/** Rows sharing a key keep every encoding, in admitted plan order. */
function indexedEncodings<T>(
  rows: readonly T[],
  key: (row: T) => string,
  encode: (row: T) => string,
): ReadonlyMap<string, string> {
  const index = new Map<string, string>();
  for (const row of rows) {
    const address = key(row);
    const known = index.get(address);
    const encoded = encode(row);
    index.set(address, known === undefined ? encoded : `${known}\n${encoded}`);
  }
  return index;
}

/** Whether two releases name the same stylesheet bytes and the same style index (or none). */
function sameStyle(left: ProjectBrowserReleaseV1, right: ProjectBrowserReleaseV1): boolean {
  return (
    left.stylesheet.path === right.stylesheet.path &&
    left.stylesheet.digest === right.stylesheet.digest &&
    left.styleIndex?.path === right.styleIndex?.path &&
    left.styleIndex?.digest === right.styleIndex?.digest
  );
}

function sameEncodings(
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [address, encoded] of left) if (right.get(address) !== encoded) return false;
  return true;
}

/** Admitted plan sites share the plan's roster, so a site ref alone names one site. */
function uiIslandContracts(plan: UiPlanV1): UiIslandContracts {
  const start = workStart();
  const clients = new Map(plan.sites.map((site) => [uiPlanSiteKeyV1(site.site), site.client]));
  const slots = indexedEncodings(plan.slots, uiNativeSlotAddressV1, (slot) => {
    const client = clients.get(uiPlanSiteKeyV1(slot.component));
    return JSON.stringify([
      slot.key,
      slot.entityKey ?? null,
      slot.inputs,
      slot.component,
      client?.entryKey ?? null,
      client?.declarationSlot ?? null,
    ]);
  });
  const sites = indexedEncodings(
    plan.sites.filter((site) => site.client !== null),
    (site) => uiPlanSiteKeyV1(site.site),
    (site) =>
      JSON.stringify([
        site.placement,
        site.client,
        site.initial,
        site.queryUseSiteIds,
        site.recovery,
        site.errorOwner,
      ]),
  );
  workEnd("browser.ui-island-contracts", start);
  workCount("browser.ui-island-contracts.rows", plan.slots.length + plan.sites.length);
  return Object.freeze({ slots, sites });
}

/** What a revision installs names as its observation basis: the release and its client image. */
function observationRelease(
  release: ProjectBrowserReleaseV1,
  clientImageId: string,
): ObservationReleaseV1 {
  return Object.freeze({
    versionId: release.versionId,
    clientImageId: clientImageId as `b3:${string}`,
  });
}

function sameModuleRefs(
  left: readonly ClientModuleRef[],
  right: readonly ClientModuleRef[],
): boolean {
  return (
    left.length === right.length &&
    left.every((ref, index) => ref.url === right[index]!.url && ref.hash === right[index]!.hash)
  );
}

/** Rebinds a normalized signal plan to its host images; the null-ness of its predecessor is kept. */
function boundSignalPlan(
  plan: RuntimeSignalPlanV1,
  imageId: ReturnType<typeof asReleaseImageId>,
  predecessorImageId: RuntimeSignalPlanV1["predecessorImageId"],
): RuntimeSignalPlanV1 {
  if ((plan.predecessorImageId === null) !== (predecessorImageId === null)) {
    throw new TypeError("UI signal plan rebinding changes its predecessor presence");
  }
  workCount("browser.signal-plan-rebind");
  return Object.freeze({ ...plan, imageId, predecessorImageId });
}

type ActiveRelease = Readonly<{
  host: ProjectDocumentHost;
  boot: ClientRevisionBootResult;
  broker: ReturnType<typeof createModuleBroker>;
  /** A whole-root release: the served library namespace its cold boot linked. */
  library?: Readonly<Record<string, unknown>> | undefined;
  /**
   * A whole-root release: `CsrProjectRevision.environmentFollowsInPlace` of the installed image,
   * which is the cold image's or the last installed patch's. Undefined counts as false: an island
   * release.
   */
  environmentFollowsInPlace?: boolean | undefined;
  ui?: Readonly<{
    plan: UiPlanV1;
    planDigest: `b3:${string}`;
    nativeDataDigest: string;
    clientModuleSet: string;
    contracts: UiIslandContracts;
    frameHost: unknown;
    release: ProjectBrowserReleaseV1;
    root: HTMLElement;
    handle: UiHandle;
    imageId: ReturnType<typeof asReleaseImageId>;
    clientImageId: ReturnType<typeof asReleaseImageId>;
    runtimeTracking?: false;
    library: readonly ClientModuleRef[];
    /** The projected client modules first mount verified; every successor keeps exactly these. */
    modules: readonly ClientModuleRef[];
    navigation?: ProjectUiNativeNavigation;
    applyFrameRecords(records: AsyncIterable<string>): Promise<void>;
  }>;
}>;

interface PreparedUiSuccessor {
  readonly plan: UiPlanV1;
  readonly planDigest: `b3:${string}`;
  readonly nativeDataDigest: string;
  readonly clientModuleSet: string;
  readonly modules: readonly ClientModuleRef[];
  readonly release: ProjectBrowserReleaseV1;
  readonly predecessorImageId: ReturnType<typeof asReleaseImageId>;
  /**
   * B's client application image: what the island reports to program bindings once B committed,
   * and so the image live mounts are judged against. The host image is another id.
   */
  readonly clientImageId: ReturnType<typeof asReleaseImageId>;
  /** Bind host B only after its issued data-only delivery-open has been validated. */
  bindServerImage(imageId: string): void;
  commit(): void;
  abort(): void;
}

/** The SSR grant names another release than the one being installed (rejected `release-mismatch`). */
class ProjectBootstrapReleaseMismatch extends TypeError {
  constructor(
    readonly grantVersionId: string,
    readonly releaseVersionId: string,
  ) {
    super(
      "the server-rendered document's grant names another release than the one being installed",
    );
    this.name = "ProjectBootstrapReleaseMismatch";
  }
}

/**
 * The server-rendered document's native boundaries differ from the one rule host and browser
 * share (`uiLevelledRouteChainV1`): a levelled document carries one boundary per server route level
 * and no root Frame, any other document exactly one root Frame. Neither falls back to the other.
 */
export class ProjectUiDocumentShapeRefusal extends TypeError {
  readonly diagnostic: ClientRevisionBootDiagnostic;

  constructor(levelled: boolean) {
    super(
      `KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY: the server-rendered UI document is not the ${levelled ? "levelled" : "single-root"} shape its route selects`,
    );
    this.name = "ProjectUiDocumentShapeRefusal";
    this.diagnostic = Object.freeze({
      code: "KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY",
      fault: "system",
      repairId: "report-system-fault",
      message: this.message,
      params: Object.freeze({
        reason: "identity",
        field: levelled ? "bootstrap.route-levels" : "bootstrap.root-frame",
      }),
    });
  }
}

/** A coded document-host refusal raised before a release transaction exists. */
class ProjectReleasePreparationRefusal extends TypeError {
  readonly diagnostic: ProjectDocumentHostDiagnostic;

  constructor(diagnostic: ProjectDocumentHostDiagnostic) {
    super(diagnostic.message);
    this.name = "ProjectReleasePreparationRefusal";
    this.diagnostic = diagnostic;
  }
}

function rollbackDiagnostic(
  message: string,
  params: Readonly<Record<string, string>>,
): ProjectReleaseRollbackDiagnostic {
  return Object.freeze({
    code: "KST_ACTIVATION_TRANSACTION_FAILED",
    fault: "system",
    message: `KST_ACTIVATION_TRANSACTION_FAILED: ${message}`,
    params: Object.freeze({ ...params }),
    repairId: "report-system-fault",
  });
}

function clientRollbackDiagnostic(
  diagnostics: readonly ClientRevisionBootDiagnostic[],
  from: number,
  error: unknown,
  imageId: string,
): ProjectReleaseRollbackDiagnostic {
  const reported = diagnostics
    .slice(from)
    .find(
      (diagnostic) =>
        diagnostic.code === "KST_ACTIVATION_TRANSACTION_FAILED" &&
        diagnostic.fault === "system" &&
        diagnostic.repairId === "report-system-fault",
    );
  if (reported !== undefined) {
    return Object.freeze({
      code: "KST_ACTIVATION_TRANSACTION_FAILED",
      fault: "system",
      message: reported.message,
      params: Object.freeze({ ...reported.params }),
      repairId: "report-system-fault",
    });
  }
  return rollbackDiagnostic(
    "client activation rollback could not be confirmed",
    Object.freeze({
      phase: "client-rollback",
      imageId,
      detail: error instanceof Error ? error.message : String(error),
    }),
  );
}

function record(value: unknown, at: string): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  return value as Readonly<Record<string, unknown>>;
}

function string(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${at} must be a non-empty string`);
  return value;
}

function moduleRef(value: unknown, at: string): ClientModuleRef {
  const candidate = record(value, at);
  return Object.freeze({
    url: string(candidate.url, `${at}.url`),
    hash: string(candidate.hash, `${at}.hash`),
  });
}

function stringArray(value: unknown, at: string): readonly string[] {
  if (!Array.isArray(value) || value.some((member) => typeof member !== "string")) {
    throw new TypeError(`${at} must be an array of strings`);
  }
  return Object.freeze([...value] as string[]);
}

function validateSourceOnly(value: unknown): void {
  const sourceOnly = record(value, "project client revision.sourceOnly");
  const keys = ["database", "docker", "schema", "server", "zero"] as const;
  if (
    Object.keys(sourceOnly).length !== keys.length ||
    (sourceOnly.server !== false && sourceOnly.server !== true) ||
    (sourceOnly.schema !== false && sourceOnly.schema !== true) ||
    sourceOnly.database !== false ||
    sourceOnly.docker !== false ||
    sourceOnly.zero !== false
  ) {
    throw new TypeError("project client revision source-only facts are invalid");
  }
}

/**
 * Decodes one served client revision. It times each decode and marks the
 * decoded revision on the browser timeline; first mount, successors and reload targets all decode.
 */
export function decodeProjectRevision(
  bytes: Uint8Array,
  release: ProjectBrowserReleaseV1,
  data?: ResolvedRevisionData,
): ProjectRevision {
  const revision = workTimed("browser.decode-project-revision", () =>
    decodeUntimedProjectRevision(bytes, release, data),
  );
  workCount("browser.decode-project-revision.bytes", bytes.byteLength);
  workMark("browser.revision-decoded", {
    versionId: release.versionId,
    revisionDigest: release.revision.digest,
    kind: revision.kind,
    imageId: revision.applicationPlan.imageId,
  });
  return revision;
}

function rootServerIdentities(data: ResolvedRevisionData | undefined): unknown {
  if (data === undefined || !("serverIdentities" in data) || data.serverIdentities === undefined)
    throw new TypeError("project client revision server identities were not read");
  return data.serverIdentities;
}

function decodeUntimedProjectRevision(
  bytes: Uint8Array,
  release: ProjectBrowserReleaseV1,
  revisionData?: ResolvedRevisionData,
): ProjectRevision {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new TypeError("project client revision is not valid JSON");
  }
  const candidate = record(value, "project client revision");
  if (
    (candidate.revision !== 6 && candidate.revision !== 9) ||
    candidate.versionId !== release.versionId ||
    candidate.projectId !== release.projectId
  ) {
    throw new TypeError("project client revision does not match the selected release");
  }
  validateSourceOnly(candidate.sourceOnly);
  if (!Array.isArray(candidate.library))
    throw new TypeError("project client revision.library must be an array");
  const style = record(candidate.style, "project client revision.style");
  const styleId = string(style.styleId, "project client revision.style.styleId");
  if (!isCanonicalId("b3:", styleId))
    throw new TypeError("project client revision.style.styleId is invalid");
  if (candidate.revision === 6) {
    const data = revisionData !== undefined && "uiPlan" in revisionData ? revisionData : undefined;
    const sourceTarget = certifiedSourceTargetV1(candidate.sourceTarget as CertifiedSourceTargetV1);
    const applicationPlan = currentClientApplicationPlanV1(
      candidate.applicationPlan as CurrentClientApplicationPlanV1,
    );
    const signalPlan = runtimeSignalPlanV1(data?.signalPlan as RuntimeSignalPlanV1);
    workCount("browser.signal-plan-normalize.decode");
    if (
      JSON.stringify(applicationPlan.sourceTarget) !== JSON.stringify(sourceTarget) ||
      sourceTarget.head.projectId !== release.projectId
    ) {
      throw new TypeError("project client revision source target is not exact");
    }
    const empty = (value: unknown, at: string): void => {
      if (!Array.isArray(value) || value.length !== 0)
        throw new TypeError(`${at} must be empty for UI islands`);
    };
    if (
      candidate.cold !== null ||
      signalPlan.imageId !== applicationPlan.imageId ||
      signalPlan.predecessorImageId !== applicationPlan.predecessorImageId ||
      candidate.predecessorImageId !== applicationPlan.predecessorImageId
    ) {
      throw new TypeError("UI island revision authority differs from the accepted client plan");
    }
    empty(candidate.deltas, "UI island deltas");
    empty(candidate.removed, "UI island removed slots");
    empty(candidate.authoredImportTables, "UI island authored import tables");
    empty(candidate.projectNamespaces, "UI island project namespaces");
    const plan = admitUiPlanV1(data?.uiPlan);
    if (plan.entry.client !== null)
      throw new TypeError("UI island revision has a client-owned root");
    if (typeof plan.browserEntryKey !== "string") {
      throw new TypeError("UI island revision has no projected browser entry");
    }
    const nativeDigest = string(candidate.nativeDataDigest, "UI island native index digest");
    if (nativeDigest !== plan.nativeDataDigest || data === undefined) {
      throw new TypeError("UI island native data differs from the admitted plan");
    }
    const nativeData = decodeNativeSolidDataOperations(data.nativeBytes);
    const modules = plan.modules
      .filter((module) => module.side === "client")
      .map((module) => {
        const url = module.entryKey.startsWith("assets/")
          ? `/${module.entryKey.slice("assets/".length)}`
          : "";
        if (!isClientModuleUrlOf(url, module.digest)) {
          throw new TypeError("UI island module path differs from its admitted digest");
        }
        return Object.freeze({ url, hash: module.digest });
      });
    const library = Object.freeze(
      candidate.library.map((ref, index) =>
        moduleRef(ref, `project client revision.library[${index}]`),
      ),
    );
    if (
      !plan.modules.some(
        (module) => module.entryKey === plan.browserEntryKey && module.side === "client",
      )
    ) {
      throw new TypeError("UI island browser entry is outside the admitted client projection");
    }
    if (
      library.length === 0 ||
      library.some(
        (ref) => !modules.some((module) => module.url === ref.url && module.hash === ref.hash),
      )
    ) {
      throw new TypeError("UI island library is outside the admitted client projection");
    }
    // The issuer's digest of this plan, served with it in the issuer's revision document; the
    // issuer's strict re-read checked it against the accepted plan.
    const planDigest = string(candidate.uiPlanDigest, "UI island plan digest");
    if (!isCanonicalId("b3:", planDigest)) throw new TypeError("UI island plan digest is invalid");
    return Object.freeze({
      kind: "ui-islands" as const,
      plan,
      planDigest: planDigest as `b3:${string}`,
      entry: string(candidate.entry, "project client revision.entry"),
      library,
      ...(candidate.libraryBinding === undefined
        ? {}
        : { libraryBinding: libraryBindingV1(candidate.libraryBinding) }),
      ...(candidate.runtimeTracking === undefined
        ? {}
        : { runtimeTracking: ownRuntimeTracking(candidate.runtimeTracking) }),
      ...(candidate.reactiveJournal === undefined
        ? {}
        : { reactiveJournal: ownReactiveJournal(candidate.reactiveJournal) }),
      modules: Object.freeze(modules),
      nativeData,
      nativeDataDigest: nativeDigest,
      clientModuleSet: uiClientModulesEncodingV1(plan),
      contracts: uiIslandContracts(plan),
      sourceTarget,
      applicationPlan,
      signalPlan,
      styleId: asStyleRevisionId(styleId),
    });
  }
  if (!Array.isArray(candidate.deltas))
    throw new TypeError("project client slot roster must be an array");
  const slotHashes = new Map<string, string>();
  let previousSlot: string | undefined;
  for (const row of candidate.deltas) {
    const delta = record(row, "project client slot");
    const slot = string(delta.slot, "project client slot.slot");
    const ref = moduleRef(delta, "project client slot");
    if (
      Object.keys(delta).length !== 3 ||
      !isCanonicalId("b3:", ref.hash) ||
      ref.url !== clientModuleUrl(ref.hash) ||
      (previousSlot !== undefined && previousSlot >= slot)
    ) {
      throw new TypeError("project client slot roster is not canonical");
    }
    slotHashes.set(slot, ref.hash);
    previousSlot = slot;
  }
  const classScopes = ownClassScopes(candidate.classScopes, slotHashes);
  // The revision's one admission: it normalizes the three plans once and binds them to the image,
  // project and predecessor. The patch preparation and loader take this value as admitted.
  const manifest = admitPatchManifest({
    imageId: record(candidate.applicationPlan, "project client revision.applicationPlan").imageId,
    compilerExecutionId: candidate.compilerExecutionId,
    projectId: release.projectId,
    entry: string(candidate.entry, "project client revision.entry"),
    cold: moduleRef(candidate.cold, "project client revision.cold"),
    library: Object.freeze(
      candidate.library.map((ref, index) =>
        moduleRef(ref, `project client revision.library[${index}]`),
      ),
    ),
    ecosystemTouched: stringArray(
      candidate.ecosystemTouched,
      "project client revision.ecosystemTouched",
    ),
    sourceTarget: candidate.sourceTarget,
    applicationPlan: candidate.applicationPlan,
    signalPlan: candidate.signalPlan,
    predecessorImageId: candidate.predecessorImageId,
    // Opening has no patch. Its retained roster only seeds later delta selection.
    deltas: candidate.predecessorImageId === null ? [] : candidate.deltas,
    removed: candidate.removed,
    ...(candidate.authoredImportTables === undefined
      ? {}
      : {
          authoredImportTables:
            candidate.authoredImportTables as readonly AdmittedDynamicImportTable[],
        }),
    ...(candidate.projectNamespaces === undefined
      ? {}
      : { projectNamespaces: candidate.projectNamespaces as readonly AuthoredProjectNamespace[] }),
    ...(candidate.interpreted === undefined ? {} : { interpreted: candidate.interpreted }),
    ...(candidate.libraryBinding === undefined ? {} : { libraryBinding: candidate.libraryBinding }),
    ...(candidate.runtimeTracking === undefined
      ? {}
      : { runtimeTracking: candidate.runtimeTracking }),
    ...(candidate.reactiveJournal === undefined
      ? {}
      : { reactiveJournal: candidate.reactiveJournal }),
    // The client-owned root's record routes; boot publishes them before it renders.
    ...(candidate.recordRoutes === undefined ? {} : { recordRoutes: candidate.recordRoutes }),
    ...(candidate.listRoutes === undefined ? {} : { listRoutes: candidate.listRoutes }),
    // An opening's manifest has no deltas to name; its class scopes travel with `slotHashes`.
    ...(classScopes.length === 0 || candidate.predecessorImageId === null ? {} : { classScopes }),
    // The single-flight roster's server identities, read from the data file the manifest names;
    // boot installs them with the root.
    ...(candidate.serverIdentities === undefined
      ? {}
      : { serverIdentities: rootServerIdentities(revisionData) }),
    // The image's single-flight publication; boot installs it without the cold module.
    ...(candidate.singleFlightPublication === undefined
      ? {}
      : { singleFlightPublication: candidate.singleFlightPublication }),
  });
  return Object.freeze({
    kind: "csr" as const,
    manifest,
    slotHashes,
    classScopes,
    environmentFollowsInPlace: ownEnvironmentFollowsInPlace(candidate.environmentFollowsInPlace),
    attachmentSupport: ownAttachmentSupportV1(candidate.attachmentSupport),
    sourceTarget: manifest.sourceTarget,
    applicationPlan: manifest.applicationPlan,
    signalPlan: manifest.signalPlan,
    styleId: asStyleRevisionId(styleId),
  });
}

/** The revision document's `environmentFollowsInPlace`: `true`, or absent, which is false. */
function ownEnvironmentFollowsInPlace(value: unknown): boolean {
  if (value !== undefined && value !== true)
    throw new TypeError("project client revision environmentFollowsInPlace is not canonical");
  return value === true;
}

/**
 * The revision document's `classScopes`: absent when empty, else slots of its roster in code-unit
 * order. Decoded for an opening too, whose manifest names no deltas: the loader keeps the installed
 * image's class scopes to reload for a patch that replaces or removes one.
 */
function ownClassScopes(value: unknown, roster: ReadonlyMap<string, string>): readonly string[] {
  if (value === undefined) return Object.freeze([]);
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some(
      (slot, index) =>
        typeof slot !== "string" ||
        !roster.has(slot) ||
        (index > 0 && (value[index - 1] as string) >= slot),
    )
  ) {
    throw new TypeError("project client revision class scopes are not canonical");
  }
  return Object.freeze([...(value as string[])]);
}

/** The revision document's `runtimeTracking`: absent when on, `false` when off. */
function ownRuntimeTracking(value: unknown): false {
  if (value !== false)
    throw new TypeError("project client revision.runtimeTracking must be false when present");
  return false;
}

/** The revision document's `reactiveJournal`: absent when off, `true` when on. */
function ownReactiveJournal(value: unknown): true {
  if (value !== true)
    throw new TypeError("project client revision.reactiveJournal must be true when present");
  return true;
}

function exactRefs(manifest: RevisionManifest): readonly ModuleImportRef[] {
  return Object.freeze([
    ...manifest.library.map((ref) => Object.freeze({ ...ref, kind: "library" as const })),
    Object.freeze({ ...manifest.cold, kind: "cold-revision" as const }),
  ]);
}

function moduleBudget(manifest: RevisionManifest): number {
  const urls = new Set(exactRefs(manifest).map((ref) => ref.url));
  for (const table of manifest.authoredImportTables ?? []) {
    for (const entry of table.entries)
      if (entry.target.kind === "module") urls.add(entry.target.ref.url);
  }
  return urls.size;
}

/** The code of an authored `import()` the module broker refused (`AuthoredImportTargetRefusal`). */
const AUTHORED_IMPORT_REFUSAL_CODE = "KST_DYNAMIC_IMPORT_NOT_ADMITTED";
/** The page's notice, unless it is a refusal or a boot hold, which a landing does not settle. */
const HEALABLE_NOTICE = `output[data-project-diagnostic]:not([${PROJECT_REFUSAL_NOTICE_ATTRIBUTE}]):not([${PROJECT_BOOT_HOLD_NOTICE_ATTRIBUTE}])`;
/**
 * A failed load or update: delivery, a contained or escaped error, a failed hydration, a failed
 * reveal.
 */
const HEALABLE_NOTICE_CODE =
  /^(?:KST_AUTHORED_CODE_FAILED|KST_QUERY_PRODUCER_INVARIANT_BROKEN|KST_SERVER_TRANSPORT_UNAVAILABLE|KST_SERVER_OPERATION_OUTCOME_UNKNOWN|KST_CLIENT_REVISION_DELIVERY_REFUSED|KST_UNCAUGHT_REACTIVE_ERROR|KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER|KST_HYDRATION_FAILED|KST_ACTIVATION_TRANSACTION_FAILED):/u;
/**
 * The codes of a component failure that marks its slot failing (`anySlotFailing`) until the slot
 * recovers, when the report names its `slot`. An action's report of the same codes names none and
 * marks nothing.
 */
const SLOT_SCOPED_CODES: ReadonlySet<string> = new Set([
  "KST_AUTHORED_CODE_FAILED",
  "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
  "KST_SERVER_TRANSPORT_UNAVAILABLE",
  "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
  "KST_UNCAUGHT_REACTIVE_ERROR",
]);

/** A thrown hydration refusal (coded KST_HYDRATION_FAILED from the runtime) as a boot diagnostic. */
function thrownHydrationDiagnostic(error: unknown): ClientRevisionBootDiagnostic {
  const coded = error as Partial<ClientRevisionBootDiagnostic> | null | undefined;
  const params = copyClientDiagnosticParams(coded?.params);
  if (
    typeof coded?.code === "string" &&
    /^KST_[A-Z0-9_]+$/.test(coded.code) &&
    (coded.fault === "user" || coded.fault === "system") &&
    typeof coded.repairId === "string" &&
    params !== undefined
  ) {
    return Object.freeze({
      code: coded.code,
      fault: coded.fault,
      repairId: coded.repairId,
      params,
      message:
        typeof coded.message === "string" && coded.message.length > 0 ? coded.message : coded.code,
    });
  }
  return Object.freeze({
    code: "KST_HYDRATION_FAILED",
    fault: "system",
    repairId: "report-system-fault",
    message: "KST_HYDRATION_FAILED: the server-rendered root did not hydrate",
    params: Object.freeze({ reason: "no-hydration-document", renderId: "t" }),
  });
}

function disposeActive(value: ActiveRelease | undefined): void {
  if (value === undefined) return;
  try {
    value.boot.dispose?.();
  } finally {
    value.host.dispose();
  }
}

/** The source-only project browser's existing compiled-Solid activation transaction. */
export function createBundledProjectReleaseInstaller(
  options: BundledProjectReleaseInstallerOptions,
): TransactionalProjectReleaseInstaller {
  const libraryTracker = documentLibraryTrackerFor(options.document);
  const view = options.document.defaultView;
  const createSheet =
    options.createSheet ??
    (() => {
      const Sheet = view?.CSSStyleSheet;
      if (Sheet === undefined)
        throw new TypeError("project browser requires constructable stylesheets");
      return new Sheet() as ReplaceableProjectSheet;
    });
  let active: ActiveRelease | undefined;
  /** The agent preview's adopted sheet: never committed, rolled back by every end. */
  let previewStyle:
    | Readonly<{ sheet: ReplaceableProjectSheet; activation: ProjectDocumentHostActivation }>
    | undefined;
  /**
   * Restore the sheets the preview's adoption replaced. A release does this first, in the task that
   * reveals it, so its own begin snapshots the release's sheets; a failed restore ends that commit
   * as `rollback-failed`, and the host keeps the preview sheet as unsettled for its disposal.
   */
  const endPreviewStyle = (): ReturnType<PreviewStylePortV1["rollback"]> => {
    const open = previewStyle;
    previewStyle = undefined;
    const result = open?.activation.rollback();
    return result === undefined || result.ok ? { ok: true } : result;
  };
  const previewStylePort: PreviewStylePortV1 = Object.freeze({
    async parse(css: string) {
      const sheet = createSheet();
      await sheet.replace(css);
      return sheet;
    },
    adopted: () => previewStyle?.sheet,
    adopt(cssContentId: string, sheet: object) {
      if (active === undefined || previewStyle !== undefined)
        throw new TypeError("a preview stylesheet needs a mounted release and no open adoption");
      const begun = beginProjectDocumentStyleActivation(active.host, {
        styleId: asStyleRevisionId(cssContentId),
        sheet: sheet as ReplaceableProjectSheet,
      });
      if (!begun.ok) return begun;
      // The candidate sheet holds the application's CSS alone: program mounts are unstyled
      // until the preview ends, which restores the release's sheet with their rules.
      if (options.programStyles?.hasActivations() === true)
        workCount("client-executor.preview.program-styles-dropped");
      previewStyle = Object.freeze({
        sheet: sheet as ReplaceableProjectSheet,
        activation: begun.activation,
      });
      return { ok: true } as const;
    },
    rollback: endPreviewStyle,
  });
  let uiSuccessorPending = false;
  let serverOwnedDocument = false;
  let preparationSequence = 0;
  let invocationRelease: ProjectBrowserReleaseV1;
  let invocation: ReturnType<ProjectBrowserTransport["invocationFor"]> | undefined;
  let query: ReturnType<ProjectBrowserTransport["queryFor"]> | undefined;
  /** The release being prepared, the cursor it was delivered at and its decoded revision. */
  let preparing:
    | Readonly<{
        release: ProjectBrowserReleaseV1;
        cursor: ProjectBrowserCursorV1 | undefined;
        manifest: PatchManifest;
      }>
    | undefined;
  const matchesIntent = (
    manifest: PatchManifest,
    intent: Readonly<{
      predecessorImageId: string;
      successorImageId: string;
    }>,
  ): boolean =>
    manifest.imageId === intent.successorImageId &&
    manifest.predecessorImageId === intent.predecessorImageId;
  const transport = options.transport;
  const loadData = createProjectRevisionDataLoader((ref) => {
    if (transport.readClientData === undefined)
      throw new TypeError("project transport cannot read revision data");
    return transport.readClientData(ref);
  });
  const loadRevision = async (
    bytes: Uint8Array,
    release: ProjectBrowserReleaseV1,
  ): Promise<ProjectRevision> => decodeProjectRevision(bytes, release, await loadData(bytes));
  const reserveReloadTarget = transport.reserveReloadTarget;
  /**
   * The host authorizes and retains the successor B before the capsule is written. The
   * reservation names B by the cursor this client was delivered it at; B's revision is then read
   * through the target itself, so a C promoted meanwhile can neither answer nor be substituted.
   */
  const reserveTarget =
    reserveReloadTarget === undefined
      ? undefined
      : async (
          intent: Readonly<{
            predecessorImageId: string;
            successorImageId: string;
          }>,
        ): Promise<ProjectReloadTargetReservation | undefined> => {
          const target = preparing;
          if (
            target === undefined ||
            target.cursor === undefined ||
            !matchesIntent(target.manifest, intent)
          )
            return undefined;
          const grant = await reserveReloadTarget.call(transport, {
            revision: 1,
            kind: "reload-target",
            cursor: target.cursor,
            versionId: target.release.versionId,
          });
          const cancel = (): void => {
            void transport.cancelReloadTarget?.(grant.reloadTargetId).catch(() => undefined);
          };
          try {
            if (!sameProjectBrowserRelease(grant.release, target.release))
              throw new TypeError("reload target release differs");
            const bytes = await transport.readImmutableAsset(
              grant.release,
              grant.release.revision,
              undefined,
              { attemptId: grant.reloadTargetId },
            );
            const targetRevision = await loadRevision(bytes, grant.release);
            if (targetRevision.kind !== "csr" || !matchesIntent(targetRevision.manifest, intent)) {
              throw new TypeError("reload target revision differs from the prepared successor");
            }
          } catch {
            cancel();
            return undefined;
          }
          return Object.freeze({ versionId: grant.release.versionId, cancel });
        };
  /**
   * Set once the document is being replaced. The exact-reload owner posts its own report before
   * that; a later post would race the navigation and repeat it in activity.
   */
  let replacingDocument = false;
  /** Counts started document replacements, so one preparation can tell whether it started one. */
  let replacementsStarted = 0;
  const exactReload =
    options.exactReload ??
    (view?.location === undefined
      ? undefined
      : createProjectExactReload({
          scope: projectReloadScope(view.location),
          storage: {
            getItem: (key) => view.sessionStorage.getItem(key),
            setItem: (key, value) => view.sessionStorage.setItem(key, value),
            removeItem: (key) => view.sessionStorage.removeItem(key),
          },
          async verifyTarget(intent) {
            // With host-authorized targets, resolution checks the successor this installer is
            // preparing; the reservation re-verifies it through the target before any record exists.
            if (reserveTarget !== undefined) {
              return preparing !== undefined && matchesIntent(preparing.manifest, intent);
            }
            const snapshot = await transport.requestSnapshot();
            const bytes = await transport.readImmutableAsset(
              snapshot.release,
              snapshot.release.revision,
            );
            const targetRevision = await loadRevision(bytes, snapshot.release);
            return targetRevision.kind === "csr" && matchesIntent(targetRevision.manifest, intent);
          },
          ...(reserveTarget === undefined ? {} : { reserveTarget }),
          targetPredecessor: (intent) =>
            preparing?.manifest.imageId === intent.successorImageId
              ? preparing.manifest.predecessorImageId
              : undefined,
          preparationId: () => view.crypto.randomUUID() as ExactReloadPreparationId,
          replaceDocument: () => {
            replacingDocument = true;
            workMark("browser.reload-chosen", {
              reason: "exact-reload",
              versionId: preparing?.release.versionId,
              imageId: preparing?.manifest.imageId,
            });
            try {
              view.location.reload();
            } catch (error) {
              replacingDocument = false;
              throw error;
            }
            replacementsStarted += 1;
          },
          postDiagnostic: async (diagnostic) => {
            if (preparing !== undefined)
              await transport.postDiagnostic?.(preparing.release, diagnostic);
          },
        }));
  /** The loader's exact-reload port; a replacement it completes counts for the preparation. */
  const exactReloadPort =
    exactReload === undefined
      ? undefined
      : Object.freeze({
          ...exactReload.port,
          replaceDocument(preparation: Parameters<typeof exactReload.port.replaceDocument>[0]) {
            exactReload.port.replaceDocument(preparation);
            replacementsStarted += 1;
          },
        });
  /**
   * The text of the last notice `report` wrote for a component failure (`SLOT_SCOPED_CODES` with a
   * `slot`). Another writer of the notice (an unreachable feed, a preview refusal) changes its text,
   * so the reads heal never removes a notice it cannot vouch for.
   */
  let slotScopedNoticeText: string | undefined;
  /** The post of the latest report. */
  let lastReport: Promise<unknown> | undefined;
  const report = (
    release: ProjectBrowserReleaseV1,
    diagnostic: ClientRevisionBootDiagnostic,
  ): void => {
    workMark("browser.revision-refused", {
      versionId: release.versionId,
      code: diagnostic.code,
      source: "installer",
      params: JSON.stringify(diagnostic.params),
    });
    const notice = projectNoticeElement(options.document, options.container);
    if (!notice.hasAttribute(PROJECT_REFUSAL_NOTICE_ATTRIBUTE)) {
      const text = `${diagnostic.code}: ${diagnostic.message} ${JSON.stringify(diagnostic.params)}`;
      writeProjectNotice(notice, text);
      slotScopedNoticeText =
        SLOT_SCOPED_CODES.has(diagnostic.code) && typeof diagnostic.params.slot === "string"
          ? text
          : undefined;
    }
    if (replacingDocument || reportsPostedImportRefusal(release, diagnostic)) return;
    lastReport = options.transport.postDiagnostic?.(release, diagnostic).catch(() => undefined);
  };

  /**
   * An authored `import()` the broker refused (KST_DYNAMIC_IMPORT_NOT_ADMITTED) is posted when the
   * broker refuses it, whether or not app code catches it, as the gateway reports what an `Errored`
   * caught while the server rendered (`serverCaught`). It bypasses `report`: no on-page notice, and
   * no boot or update fails for it. Its `detail` makes it an error entry in the event log.
   */
  const importRefused = (refusal: AuthoredImportTargetRefusal): void => {
    if (replacingDocument) return;
    const release = invocationRelease;
    if (release !== importRefusalRelease) {
      importRefusalRelease = release;
      importRefusalsPosted.clear();
    }
    const { importer, authoredSpecifier, tableId } = refusal.repair.params;
    // One post per import per release: a retry loop cannot flood the activity log or push other
    // diagnostics out of the render report's ring.
    const key = `${tableId}\0${authoredSpecifier}`;
    if (importRefusalsPosted.has(key)) return;
    const detail = `import(${JSON.stringify(authoredSpecifier)}) in ${importer}`;
    importRefusalsPosted.set(key, detail);
    void options.transport
      .postDiagnostic?.(release, {
        code: refusal.code,
        fault: refusal.fault,
        message: refusal.message,
        params: { ...refusal.repair.params, detail },
        repairId: refusal.repair.id,
      })
      .catch(() => undefined);
  };

  /** The release `importRefusalsPosted` counts for, and the `detail` of each refused import it posted. */
  let importRefusalRelease: ProjectBrowserReleaseV1 | undefined;
  const importRefusalsPosted = new Map<string, string>();
  /**
   * Whether `diagnostic`, reported for `release`, reports uncaught a refused import already posted
   * for that same release: its text names that import (the refusal's message carries its
   * `detail`). A successor's report is posted even when it fails on an import refused and posted
   * under its predecessor, whose post the successor's render report does not carry. The page
   * events leave it out by the same text (`reportedCoded`).
   */
  const reportsPostedImportRefusal = (
    release: ProjectBrowserReleaseV1,
    diagnostic: ClientRevisionBootDiagnostic,
  ): boolean => {
    if (
      importRefusalsPosted.size === 0 ||
      importRefusalRelease === undefined ||
      !sameProjectBrowserRelease(release, importRefusalRelease)
    )
      return false;
    const { params } = diagnostic;
    const text = [diagnostic.message, params.causeMessage, params.detail].join(" ");
    if (
      !text.includes(AUTHORED_IMPORT_REFUSAL_CODE) &&
      params.causeCode !== AUTHORED_IMPORT_REFUSAL_CODE
    )
      return false;
    for (const detail of importRefusalsPosted.values()) if (text.includes(detail)) return true;
    return false;
  };

  /** The boot whose application stopped: it refuses every in-place update while it is active. */
  let stoppedBoot: object | undefined;
  const stopped = (fault: "user" | "system"): void => {
    if (active === undefined) return;
    stoppedBoot = active.boot;
    // An exact reload already replaces this document.
    if (replacingDocument) return;
    options.onApplicationStopped?.(fault, lastReport);
  };

  const failuresHealed = (after: "boot" | "landing" | "reads"): void => {
    const notice = options.document.querySelector(HEALABLE_NOTICE);
    const text = notice?.textContent ?? "";
    // A fresh render after a failed hydration ran clean, but the hydration still failed.
    if (after === "boot" && text.startsWith("KST_HYDRATION_FAILED:")) return;
    // Recovered reads vouch only for a component failure, which `anySlotFailing` covers: not an
    // action's report, a refused delivery, a failed activation or hydration, or an error with no
    // slot owner.
    if (after === "reads" && (slotScopedNoticeText === undefined || text !== slotScopedNoticeText))
      return;
    // Failing marks are per slot: one instance's clean run clears a slot another instance of it
    // still shows a fallback for.
    if (options.container.querySelector("[data-component-error],[data-read-unavailable]") !== null)
      return;
    if (HEALABLE_NOTICE_CODE.test(text)) notice!.remove();
  };

  const prepareProgramStyles = async (
    release: ProjectBrowserReleaseV1,
    sheet: ReplaceableProjectSheet,
  ): Promise<ProgramStyleTransaction | undefined> => {
    if (options.programStyles === undefined) return undefined;
    if (release.styleIndex === undefined) throw new TypeError("project release has no style index");
    const indexBytes = await transport.readImmutableAsset(release, {
      ...release.styleIndex,
      mediaType: "application/json",
    });
    const index = ownStyleRuleIndexV1(JSON.parse(new TextDecoder().decode(indexBytes)));
    return options.programStyles.prepareRelease(
      sheet as ReplaceableProjectSheet & ProgramStyleSheet,
      index,
      async (epochId, classes) => {
        // The request names this release until its sheet is the installed one, then the installed
        // release, which a later patch that kept the sheet may have advanced (the gateway answers
        // only for a release it retains), and the sheet's own index epoch.
        const gateway = transport.programGateway(() =>
          active?.host.sheet === sheet ? invocationRelease : release,
        );
        const styles = gateway.styles?.bind(gateway);
        if (styles === undefined) throw new TypeError("project gateway has no program style route");
        // The server reads the same digest-bound index, so a KST_STYLE_EPOCH_MISMATCH here cannot be
        // cured by re-asking with its `currentEpochId` (those rules would not match this sheet).
        // The coded refusal is kept.
        // Parts stay under the gateway's request bound, so a large refresh is not a 413.
        return requestProgramStylesV1(epochId, classes, styles);
      },
    );
  };

  const prepareUiIslandRelease = async (
    release: ProjectBrowserReleaseV1,
    revision: UiProjectRevision,
    sheet: ProjectStyleSheetLike,
    adoption: ProjectReleaseAdoption | undefined,
  ): Promise<PreparedProjectRelease> => {
    if (active !== undefined)
      throw new TypeError("UI island document already has a mounted release");
    if (adoption === undefined) throw new TypeError("UI island document has no bootstrap grant");
    if (adoption.releaseImageId === undefined)
      throw new TypeError("UI island bootstrap grant has no server image");
    if (adoption.routeId === undefined)
      throw new TypeError("UI island bootstrap grant has no selected route");
    const hostImageId = asReleaseImageId(adoption.releaseImageId);
    if (adoption.uiPlanDigest !== revision.planDigest) {
      throw new TypeError(
        `UI island plan differs from grant: ${adoption.uiPlanDigest} != ${revision.planDigest}`,
      );
    }
    const boundaries = (id: string): number =>
      adoption.root.querySelectorAll(`solid-frame[data-fid="${id}"]`).length;
    const levelled = uiLevelledRouteChainV1(
      revision.plan,
      revision.nativeData.router,
      adoption.routeId,
    );
    const shaped =
      levelled === null
        ? boundaries(UI_NATIVE_FRAME_ROOT_ID_V1) === 1
        : boundaries(UI_NATIVE_FRAME_ROOT_ID_V1) === 0 &&
          options.uiNavigation !== undefined &&
          levelled.every(
            (level) =>
              level.render !== "server" || boundaries(uiRouteLevelFrameIdV1(level.routeId)) === 1,
          );
    if (!shaped) throw new ProjectUiDocumentShapeRefusal(levelled !== null);
    const preparedHost = adoptProjectDocumentHost({
      document: options.document,
      container: options.container,
      element: adoption.root,
      ...(adoption.stylesheet === null ? {} : { replacesStylesheet: adoption.stylesheet }),
      style: { styleId: revision.styleId, sheet },
      ...(options.adoptedSheetsHost === undefined
        ? {}
        : { adoptedSheetsHost: options.adoptedSheetsHost }),
    });
    if (!preparedHost.ok) throw new ProjectReleasePreparationRefusal(preparedHost.diagnostic);
    const imageId = revision.applicationPlan.imageId;
    const libraryHashes = new Set(revision.library.map((ref) => ref.hash));
    const refs: readonly ModuleImportRef[] = revision.modules.map((ref) =>
      Object.freeze({
        ...ref,
        kind: libraryHashes.has(ref.hash) ? ("library" as const) : ("cold-revision" as const),
      }),
    );
    const brokerOptions = {
      budget: Object.freeze({
        mode: "count-only" as const,
        moduleRecords: Math.max(4096, refs.length),
      }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: (namespaceId: string) => () => {
        throw new ModuleBrokerConfigurationRefusal("project-namespace-unavailable", {
          namespaceId,
        });
      },
      preparationLedger: options.preparationLedger ?? createMemoryModulePreparationLedger(),
      refused: importRefused,
    };
    const broker =
      options.nativeImport === undefined
        ? createProductionModuleBroker(brokerOptions)
        : createModuleBroker({ ...brokerOptions, nativeImport: options.nativeImport });
    const exact = broker.control.prepareExactImage({
      preparationId: `project-ui:${(preparationSequence += 1)}:${release.versionId}`,
      imageId,
      refs,
      context: "boot",
    });
    let handle: UiHandle;
    let frameHost: unknown;
    let applyFrameRecords: (records: AsyncIterable<string>) => Promise<void>;
    /** Puts the page's program host and provider back on the library it ran before this one. */
    let undoLibrary: (() => void) | undefined;
    try {
      libraryTracker.claim(evaluatedLibraryOf(revision));
      const libraryRef = revision.library[0]!;
      const entryModule = revision.plan.modules.find(
        (module) => module.entryKey === revision.plan.browserEntryKey,
      );
      if (entryModule?.side !== "client")
        throw new TypeError("UI browser entry is outside the admitted projection");
      const entryRef = refs.find((ref) => ref.hash === entryModule.digest);
      if (entryRef === undefined) throw new TypeError("UI browser entry module is absent");
      const ecosystemRef = revision.library[1];
      // The link registers the lazy table before any root runs, and island chunks import roots
      // directly, so the entry imports only after the link evaluated.
      const [library, ecosystem] = await Promise.all([
        broker.broker.importServed({ ...libraryRef, kind: "library" }, { imageId }),
        ecosystemRef === undefined
          ? Promise.resolve(undefined)
          : broker.broker.importServed({ ...ecosystemRef, kind: "library" }, { imageId }),
      ]);
      configureServedClientLibraries(
        library as Readonly<Record<string, unknown>>,
        broker.broker,
        libraryTracker,
        libraryRef.hash,
      );
      const projectedModule = await broker.broker.importServed(entryRef, { imageId });
      const runtime = library as Readonly<{
        createUiFrameHost?: () => unknown;
        prepareUiIslandRevision?: (input: Readonly<Record<string, unknown>>) => UiHandle;
        applyGuardedUiFrameResponse?: (
          input: Readonly<{
            records: AsyncIterable<string>;
            frameHost: unknown;
          }>,
        ) => Promise<void>;
      }>;
      if (
        typeof runtime?.createUiFrameHost !== "function" ||
        typeof runtime.prepareUiIslandRevision !== "function" ||
        typeof runtime.applyGuardedUiFrameResponse !== "function"
      ) {
        throw new TypeError("admitted client library has no UI island runtime");
      }
      undoLibrary = options.onLibrary?.(library as Readonly<Record<string, unknown>>) ?? undefined;
      frameHost = runtime.createUiFrameHost();
      applyFrameRecords = (records) => runtime.applyGuardedUiFrameResponse!({ records, frameHost });
      handle = runtime.prepareUiIslandRevision({
        plan: revision.plan,
        nativeData: revision.nativeData,
        routeId: adoption.routeId,
        signalPlan: boundSignalPlan(
          revision.signalPlan,
          hostImageId,
          revision.signalPlan.predecessorImageId,
        ),
        releaseImageId: hostImageId,
        // Program successors name the client image; the island reports it.
        clientImageId: asReleaseImageId(revision.applicationPlan.imageId),
        ...(revision.runtimeTracking === false ? { runtimeTracking: false as const } : {}),
        ...(revision.reactiveJournal === true ? { reactiveJournal: true as const } : {}),
        release: observationRelease(release, revision.applicationPlan.imageId),
        library,
        libraryId: libraryRef.hash,
        ...(ecosystemRef === undefined || ecosystem === undefined
          ? {}
          : {
              ecosystem: Object.freeze({
                libraryIds: ecosystemLibraryIdsFromNamespace(
                  ecosystem as Readonly<Record<string, unknown>>,
                ),
                namespace: ecosystem as Readonly<Record<string, unknown>>,
              }),
            }),
        projectedModule,
        projectedModuleUrl: entryRef.url,
        invocation: invocation!,
        query,
        moduleBroker: broker.broker,
        report: (diagnostic: ClientRevisionBootDiagnostic) => report(release, diagnostic),
        failuresHealed,
        mount: preparedHost.host.mount,
        hydration: adoption.hydration,
        frameHost,
        ...(options.uiNavigation === undefined ? {} : { navigation: options.uiNavigation }),
      });
    } catch (error) {
      try {
        exact.abort();
      } finally {
        try {
          preparedHost.host.dispose();
        } finally {
          undoLibrary?.();
        }
      }
      throw error;
    }
    workMark("browser.revision-prepared", {
      path: "ui-first-mount",
      versionId: release.versionId,
      revisionDigest: release.revision.digest,
      imageId,
    });
    let state: "prepared" | "committed" | "aborted" = "prepared";
    const abort = (): void => {
      if (state !== "prepared") return;
      state = "aborted";
      try {
        handle.dispose();
        exact.abort();
        preparedHost.host.dispose();
      } finally {
        undoLibrary?.();
      }
    };
    return Object.freeze({
      abort,
      async commit() {
        if (state === "committed") return Object.freeze({ outcome: "committed" as const });
        if (state !== "prepared") return Object.freeze({ outcome: "retained-last-good" as const });
        const ended = endPreviewStyle();
        if (!ended.ok) {
          abort();
          return Object.freeze({
            outcome: "rollback-failed" as const,
            diagnostic: ended.diagnostic,
          });
        }
        const begun = beginPreparedProjectDocumentHostActivation(
          preparedHost.host,
          options.container,
        );
        if (!begun.ok) {
          abort();
          return Object.freeze({
            outcome: "retained-last-good" as const,
            diagnostic: begun.diagnostic,
          });
        }
        let hydration: ReturnType<UiHandle["reveal"]> | undefined;
        let rootDiagnostic: ClientRevisionBootDiagnostic | undefined;
        try {
          try {
            hydration = handle.reveal();
          } finally {
            adoption.rootMounted?.();
          }
          const rootOutcome = await hydration.rootOutcome;
          if (!rootOutcome.ok) {
            rootDiagnostic = rootOutcome.diagnostic;
            throw new TypeError(rootDiagnostic.message);
          }
          if (exact.commit().outcome !== "committed")
            throw new TypeError("UI island module head did not commit");
          const hostCommit = begun.activation.commit();
          if (!hostCommit.ok) throw new TypeError(hostCommit.diagnostic.message);
          active = Object.freeze({
            host: preparedHost.host,
            boot: Object.freeze({ dispose: handle.dispose }),
            broker,
            ui: Object.freeze({
              plan: revision.plan,
              planDigest: revision.planDigest,
              nativeDataDigest: revision.nativeDataDigest,
              clientModuleSet: revision.clientModuleSet,
              contracts: revision.contracts,
              frameHost,
              release,
              root: adoption.root,
              handle,
              imageId: hostImageId,
              library: revision.library,
              modules: revision.modules,
              clientImageId: asReleaseImageId(revision.applicationPlan.imageId),
              ...(revision.runtimeTracking === false ? { runtimeTracking: false as const } : {}),
              ...(handle.navigation === undefined ? {} : { navigation: handle.navigation }),
              applyFrameRecords,
            }),
          });
          state = "committed";
          // The server-rendered root is hydrated and committed: this revision is what is shown.
          workMark("browser.revision-applied", {
            path: "ui-first-mount",
            versionId: release.versionId,
            revisionDigest: release.revision.digest,
            imageId,
          });
          void hydration.outcome.then((outcome) => {
            if (!outcome.ok) report(release, outcome.diagnostic);
            adoption.onHydrated?.(outcome);
          });
          return Object.freeze({ outcome: "committed" as const });
        } catch (error) {
          report(release, rootDiagnostic ?? thrownHydrationDiagnostic(error));
          let restored = true;
          try {
            handle.dispose();
          } catch {
            restored = false;
          }
          try {
            if (!begun.activation.rollback().ok) restored = false;
          } catch {
            restored = false;
          }
          try {
            if (exact.abort().outcome !== "aborted") restored = false;
          } catch {
            restored = false;
          }
          try {
            preparedHost.host.dispose();
          } catch {
            restored = false;
          }
          undoLibrary?.();
          state = "aborted";
          return Object.freeze({
            outcome: restored ? ("retained-last-good" as const) : ("rollback-failed" as const),
          });
        }
      },
    });
  };

  /** The server-side value each release was delivered with (`noteServerSide`); none: unknown. */
  const serverSides = new WeakMap<ProjectBrowserReleaseV1, string>();
  const serverSidePort = (release: ProjectBrowserReleaseV1): { serverSide?: string } => {
    const serverSide = serverSides.get(release);
    return serverSide === undefined ? {} : { serverSide };
  };

  /**
   * Interpreted client delivery through this page's gateway. An opening reads the
   * record and units by content URL; a release patch asks for the successor message of `release`.
   */
  const interpretedPorts = (
    release: ProjectBrowserReleaseV1,
  ): { interpreted?: ClientInterpretedDeliveryPortV1 } => {
    const transport = options.transport;
    if (
      transport.readClientData === undefined &&
      transport.requestInterpretedSuccessor === undefined
    )
      return {};
    return {
      interpreted: Object.freeze({
        ...(transport.readClientData === undefined
          ? {}
          : {
              read: (ref: Readonly<{ url: string; hash: string }>) =>
                transport.readClientData!(ref),
            }),
        ...(transport.requestInterpretedSuccessor === undefined
          ? {}
          : {
              successor: (request: Readonly<{ have: string | null; want: string }>) =>
                transport.requestInterpretedSuccessor!(release, request),
            }),
      }),
    };
  };

  const prepareUiSuccessor = async (
    release: ProjectBrowserReleaseV1,
  ): Promise<PreparedUiSuccessor> => {
    const predecessor = active?.ui;
    if (predecessor === undefined || uiSuccessorPending) {
      throw new TypeError("UI successor has no single mounted predecessor");
    }
    uiSuccessorPending = true;
    let programStyleTransaction: ProgramStyleTransaction | undefined;
    try {
      const bytes = await options.transport.readImmutableAsset(release, release.revision);
      const revision = await loadRevision(bytes, release);
      // Each contract element was encoded once at its revision's decode; the comparison is linear.
      const contractStart = workStart();
      if (revision.kind === "ui-islands")
        workCount("browser.ui-successor-contract-compare.modules", revision.modules.length);
      if (
        revision.kind !== "ui-islands" ||
        release.stylesheet.path !== predecessor.release.stylesheet.path ||
        release.stylesheet.digest !== predecessor.release.stylesheet.digest ||
        release.stylesheet.bytes !== predecessor.release.stylesheet.bytes ||
        revision.applicationPlan.predecessorImageId !== predecessor.clientImageId ||
        revision.plan.browserEntryKey !== predecessor.plan.browserEntryKey ||
        // The island's store keeps the setting it was created with; a change reloads.
        revision.runtimeTracking !== predecessor.runtimeTracking ||
        !sameModuleRefs(revision.library, predecessor.library) ||
        !sameModuleRefs(revision.modules, predecessor.modules) ||
        !sameEncodings(revision.contracts.sites, predecessor.contracts.sites) ||
        !sameEncodings(revision.contracts.slots, predecessor.contracts.slots)
      ) {
        throw new TypeError("UI successor changes the retained island or stylesheet contract");
      }
      workEnd("browser.ui-successor-contract-compare", contractStart);
      // B's projected module list equals A's; a changed module reloads into first mount. B's
      // other reads prove release B serves them: the service answers `client-revision.json` only
      // from the primary release with every release header matching, and `openUiFrames`
      // re-asserts B's headers before any record.
      const clientImageId = asReleaseImageId(revision.applicationPlan.imageId);
      const libraryHashes = new Set(revision.library.map((ref) => ref.hash));
      let successorSheet: ReplaceableProjectSheet | undefined;
      // The successor keeps the predecessor's stylesheet; an identical style index also keeps its
      // epoch and positions, so the adopted sheet and its program rules stay as they are.
      const sameStyleIndex =
        release.styleIndex?.digest === predecessor.release.styleIndex?.digest &&
        release.styleIndex?.path === predecessor.release.styleIndex?.path;
      if (options.programStyles !== undefined && !sameStyleIndex) {
        successorSheet = createSheet();
        const css = await transport.readImmutableAsset(release, release.stylesheet);
        await successorSheet.replace(new TextDecoder().decode(css));
        programStyleTransaction = await prepareProgramStyles(release, successorSheet);
      }
      const exact = active!.broker.control.prepareExactImage({
        preparationId: `project-ui-successor:${(preparationSequence += 1)}:${release.versionId}`,
        imageId: clientImageId,
        refs: revision.modules.map((ref) => ({
          ...ref,
          kind: libraryHashes.has(ref.hash) ? ("library" as const) : ("cold-revision" as const),
        })),
        context: "exact-successor",
      });
      workMark("browser.revision-prepared", {
        path: "ui-successor",
        versionId: release.versionId,
        revisionDigest: release.revision.digest,
        imageId: clientImageId,
      });
      let state: "prepared" | "committed" | "aborted" = "prepared";
      let successorImageId: ReturnType<typeof asReleaseImageId> | undefined;
      let binding: ReturnType<UiHandle["prepareBindingSuccessor"]> | undefined;
      return Object.freeze({
        plan: revision.plan,
        planDigest: revision.planDigest,
        nativeDataDigest: revision.nativeDataDigest,
        clientModuleSet: revision.clientModuleSet,
        modules: revision.modules,
        release,
        predecessorImageId: predecessor.imageId,
        clientImageId,
        bindServerImage(imageId: string) {
          if (state !== "prepared" || binding !== undefined || imageId === predecessor.imageId) {
            throw new TypeError("UI successor server image is not a fresh issued image");
          }
          const issuedImageId = asReleaseImageId(imageId);
          const signalPlan = boundSignalPlan(
            revision.signalPlan,
            issuedImageId,
            predecessor.imageId,
          );
          binding = predecessor.handle.prepareBindingSuccessor({
            predecessorImageId: predecessor.imageId,
            successorImageId: issuedImageId,
            successorClientImageId: clientImageId,
            signalPlan,
            nativeData: revision.nativeData,
            release: observationRelease(release, clientImageId),
          });
          successorImageId = issuedImageId;
        },
        commit() {
          if (state !== "prepared" || binding === undefined || successorImageId === undefined) {
            throw new TypeError("UI successor has no issued server image binding");
          }
          try {
            if (active?.ui !== predecessor)
              throw new TypeError("UI successor lost its mounted predecessor");
            if (exact.commit().outcome !== "committed")
              throw new TypeError("UI successor module head did not commit");
            const ended = endPreviewStyle();
            if (!ended.ok) throw new ProjectReleasePreparationRefusal(ended.diagnostic);
            let adopted: ReturnType<typeof beginProjectDocumentStyleActivation> | undefined;
            if (successorSheet !== undefined) {
              adopted = beginProjectDocumentStyleActivation(active.host, {
                styleId: revision.styleId,
                sheet: successorSheet,
              });
              if (!adopted.ok) throw new ProjectReleasePreparationRefusal(adopted.diagnostic);
            }
            try {
              binding.commit();
            } catch (error) {
              if (adopted?.ok) adopted.activation.rollback();
              throw error;
            }
            if (adopted?.ok && !adopted.activation.commit().ok)
              throw new TypeError("UI successor stylesheet did not commit");
            programStyleTransaction?.commit();
            invocationRelease = release;
            active = Object.freeze({
              ...active,
              ui: Object.freeze({
                ...predecessor,
                plan: revision.plan,
                planDigest: revision.planDigest,
                nativeDataDigest: revision.nativeDataDigest,
                clientModuleSet: revision.clientModuleSet,
                contracts: revision.contracts,
                release,
                imageId: successorImageId,
                clientImageId,
                library: revision.library,
                modules: revision.modules,
              }),
            });
            state = "committed";
            workMark("browser.revision-committed", {
              path: "ui-successor",
              versionId: release.versionId,
              revisionDigest: release.revision.digest,
              imageId: clientImageId,
            });
            binding.refreshRetainedQueries();
          } catch (error) {
            state = "aborted";
            programStyleTransaction?.rollback();
            binding.abort();
            throw error;
          } finally {
            uiSuccessorPending = false;
          }
        },
        abort() {
          if (state !== "prepared") return;
          state = "aborted";
          try {
            binding?.abort();
          } finally {
            programStyleTransaction?.rollback();
            exact.abort();
            uiSuccessorPending = false;
          }
        },
      });
    } catch (error) {
      programStyleTransaction?.rollback();
      uiSuccessorPending = false;
      const styled = programStyleDiagnosticV1(error) ?? projectRevisionDataDiagnostic(error);
      if (styled !== undefined) report(release, styled);
      throw error;
    }
  };

  const prepareCore = async (
    release: ProjectBrowserReleaseV1,
    cursor?: ProjectBrowserCursorV1,
    adoption?: ProjectReleaseAdoption,
    preparedStyles?: (transaction: ProgramStyleTransaction) => void,
  ): Promise<PreparedProjectRelease> => {
    if (adoption !== undefined && active !== undefined) {
      throw new TypeError(
        "only a document's first installation can adopt its server-rendered root",
      );
    }
    if (invocation === undefined) {
      invocationRelease = release;
      invocation = options.transport.invocationFor(release, () => invocationRelease);
      query = options.transport.queryFor(release, () => invocationRelease);
    }
    if (adoption !== undefined && !sameProjectBrowserRelease(release, adoption.release)) {
      // Decided before any fetch or import: the server nodes belong to another release. The
      // revision read below is digest-checked against `release` and must name its versionId.
      throw new ProjectBootstrapReleaseMismatch(adoption.release.versionId, release.versionId);
    }
    // A patch whose release names the installed release's stylesheet and style index keeps the
    // adopted sheet and its program rules, as a UI successor does: equal bytes parse to equal
    // rules, and an equal index keeps the epoch and positions of the program rules.
    const kept =
      active !== undefined && active.ui === undefined && sameStyle(release, invocationRelease)
        ? active.host.sheet
        : undefined;
    const [revisionBytes, cssBytes] = await Promise.all([
      options.transport.readImmutableAsset(release, release.revision),
      kept === undefined
        ? options.transport.readImmutableAsset(release, release.stylesheet)
        : undefined,
    ]);
    const revision = await loadRevision(revisionBytes, release);
    if (revision.kind === "ui-islands") serverOwnedDocument = true;
    let sheet = kept;
    let programStyleTransaction: ProgramStyleTransaction | undefined;
    if (sheet === undefined) {
      const read = createSheet();
      await read.replace(new TextDecoder().decode(cssBytes!));
      programStyleTransaction = await prepareProgramStyles(release, read);
      if (programStyleTransaction !== undefined) preparedStyles?.(programStyleTransaction);
      sheet = read;
    }
    if (revision.kind === "ui-islands") {
      return prepareUiIslandRelease(release, revision, sheet, adoption);
    }
    preparing = Object.freeze({ release, cursor, manifest: revision.manifest });
    if (revision.attachmentSupport !== undefined) {
      options.onAttachmentSupport?.(revision.manifest.imageId, revision.attachmentSupport);
    }
    if (active !== undefined) {
      const predecessor = active;
      const previousInvocation = invocationRelease;
      const broker = predecessor.broker;
      for (const table of revision.manifest.authoredImportTables ?? []) {
        broker.control.admitTable(table, { imageId: revision.manifest.imageId });
      }
      const patchDiagnostics: ClientRevisionBootDiagnostic[] = [];
      // Per preparation: a replacement an earlier one started (and that never unloaded this
      // document) says nothing about this one.
      replacingDocument = false;
      const replacementsBefore = replacementsStarted;
      const candidate = await prepareClientPatchRevision(revision.manifest, {
        moduleBroker: broker,
        libraryTracker,
        mount: predecessor.host.mount as HTMLElement,
        invocation,
        query,
        patchPolicy: broker.control,
        ...(exactReloadPort === undefined ? {} : { exactReload: exactReloadPort }),
        ...interpretedPorts(release),
        ...serverSidePort(release),
        // The release is the observation basis of what the revision installs.
        release: observationRelease(release, revision.manifest.imageId),
        failuresHealed,
        stopped,
        report: (diagnostic) => {
          patchDiagnostics.push(diagnostic);
          report(release, diagnostic);
        },
        onBeforeBoot: () => undefined,
      });
      workMark("browser.revision-prepared", {
        path: "csr-patch",
        versionId: release.versionId,
        revisionDigest: release.revision.digest,
        imageId: revision.manifest.imageId,
      });
      // This preparation started replacing the document instead of installing in place. The
      // loader's first check is the same library rule (an evaluated ES module cannot be replaced
      // in place); any other cause is its exact-reload disposition.
      const replacement =
        replacementsStarted === replacementsBefore
          ? undefined
          : Object.freeze({
              reason: libraryReloadRequired(
                libraryTracker.current(),
                evaluatedLibraryOf(revision.manifest),
              )
                ? "library-changed"
                : "exact-reload",
            });
      let terminal: Awaited<ReturnType<PreparedProjectRelease["commit"]>> | undefined;
      let aborted = false;
      return Object.freeze({
        // An in-place patch reveals this client image; program mounts are judged against it.
        successorClientImageId: revision.manifest.imageId,
        ...(replacement === undefined ? {} : { replacingDocument: replacement }),
        abort() {
          if (terminal !== undefined || aborted) return;
          aborted = true;
          candidate.abort();
        },
        commit(participant?: ClientRevealParticipant) {
          if (terminal !== undefined) return terminal;
          if (aborted) return Object.freeze({ outcome: "retained-last-good" as const });
          const ended = endPreviewStyle();
          if (!ended.ok) {
            candidate.abort();
            report(release, {
              ...ended.diagnostic,
              repairId: "report-system-fault",
              params: { reason: ended.diagnostic.reason },
            });
            return (terminal = Object.freeze({
              outcome: "rollback-failed" as const,
              diagnostic: ended.diagnostic,
            }));
          }
          const style = beginProjectDocumentStyleActivation(predecessor.host, {
            styleId: revision.styleId,
            sheet,
          });
          if (!style.ok) {
            candidate.abort();
            report(release, {
              ...style.diagnostic,
              repairId: "report-system-fault",
              params: { reason: style.diagnostic.reason },
            });
            return (terminal = Object.freeze(
              style.predecessorIntact
                ? { outcome: "patch-stopped" as const }
                : { outcome: "rollback-failed" as const, diagnostic: style.diagnostic },
            ));
          }
          invocationRelease = release;
          const result = candidate.commit(participant);
          // The installed image is now the successor's. Any other result leaves the predecessor
          // whole, or an image that is not exact, which the runtime's update refuses.
          if (result.kind === "installed" && active !== undefined)
            active = Object.freeze({
              ...active,
              environmentFollowsInPlace: revision.environmentFollowsInPlace,
            });
          // The update guard stopped the reveal (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE): with an exact-reload port the loader
          // has queued this document's replacement into the release (`patch-loader.ts`). The
          // client reports it `reloading`; the expected stop posts nothing, as a replacement this
          // preparation started posts nothing.
          const replacing =
            result.kind === "failed" &&
            exactReloadPort !== undefined &&
            result.recovery.outcome.kind === "halted" &&
            result.recovery.outcome.haltCode === "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE";
          if (result.kind !== "installed" && !replacing) {
            for (const diagnostic of result.diagnostics) {
              const original = patchDiagnostics.find(
                (row) =>
                  row.code === diagnostic.code &&
                  JSON.stringify(row.params) === JSON.stringify(diagnostic.params),
              );
              report(release, {
                ...diagnostic,
                message: original?.message ?? `${diagnostic.code}: patch ${result.kind}`,
                params:
                  result.kind === "failed"
                    ? {
                        ...diagnostic.params,
                        recovery: result.recovery.outcome.kind,
                        remainingKnown: result.recovery.remaining.totalKnown,
                        remainingPossible: result.recovery.remaining.totalPossible,
                      }
                    : diagnostic.params,
              });
            }
          }
          if (result.kind === "installed") {
            const committed = style.activation.commit();
            if (!committed.ok) {
              return (terminal = Object.freeze({
                outcome: "rollback-failed" as const,
                diagnostic: committed.diagnostic,
              }));
            }
            // The reveal ran synchronously in `candidate.commit` and the stylesheet committed.
            workMark("browser.revision-applied", {
              path: "csr-patch",
              versionId: release.versionId,
              revisionDigest: release.revision.digest,
              imageId: revision.manifest.imageId,
            });
            return (terminal = Object.freeze({ outcome: "committed" as const }));
          }
          invocationRelease = previousInvocation;
          const restored = style.activation.rollback();
          if (!restored.ok) {
            return (terminal = Object.freeze({
              outcome: "rollback-failed" as const,
              diagnostic: restored.diagnostic,
            }));
          }
          return (terminal = Object.freeze({
            outcome: "patch-stopped" as const,
            ...(result.kind === "failed" ? { recovery: result.recovery } : {}),
            ...(replacing ? { replacingDocument: Object.freeze({ reason: "exact-reload" }) } : {}),
          }));
        },
      });
    }
    const style = Object.freeze({ styleId: revision.styleId, sheet });
    const sheetsHost =
      options.adoptedSheetsHost === undefined
        ? {}
        : { adoptedSheetsHost: options.adoptedSheetsHost };
    // An SSR document's first installation adopts the server-rendered root in place; every other
    // cold installation builds its mount off-document.
    const preparedHost =
      adoption === undefined
        ? projectDocumentHost({
            document: options.document,
            container: options.document.createElement("div"),
            style,
            ...sheetsHost,
            ...(options.documentStylesheet?.isConnected === true
              ? { replacesStylesheet: options.documentStylesheet }
              : {}),
          })
        : adoptProjectDocumentHost({
            document: options.document,
            container: options.container,
            element: adoption.root,
            ...(adoption.stylesheet === null ? {} : { replacesStylesheet: adoption.stylesheet }),
            style,
            ...sheetsHost,
          });
    if (!preparedHost.ok) {
      throw new ProjectReleasePreparationRefusal(preparedHost.diagnostic);
    }
    const refs = exactRefs(revision.manifest);
    let libraryNamespace: Readonly<Record<string, unknown>> | undefined;
    const brokerOptions = {
      budget: Object.freeze({
        mode: "count-only" as const,
        moduleRecords: Math.max(4096, moduleBudget(revision.manifest)),
      }),
      estimate: () => Object.freeze({ moduleRecords: 1 }),
      resolveProjectNamespace: (namespaceId: string) => () => {
        let namespace: (() => unknown) | undefined;
        try {
          const currentClient = libraryNamespace?.currentClient;
          if (typeof currentClient === "function") {
            const client = currentClient() as Readonly<{
              projectNamespace?: (id: string) => (() => unknown) | undefined;
            }>;
            namespace = client?.projectNamespace?.(namespaceId);
          }
        } catch {
          // The served library has no installed client during preparation or after disposal.
        }
        if (typeof namespace !== "function") {
          throw new ModuleBrokerConfigurationRefusal("project-namespace-unavailable", {
            namespaceId,
          });
        }
        return namespace();
      },
      preparationLedger: options.preparationLedger ?? createMemoryModulePreparationLedger(),
      refused: importRefused,
    };
    const broker =
      options.nativeImport === undefined
        ? createProductionModuleBroker(brokerOptions)
        : createModuleBroker({ ...brokerOptions, nativeImport: options.nativeImport });
    const exact = broker.control.prepareExactImage({
      preparationId: `project:${(preparationSequence += 1)}:${release.versionId}`,
      imageId: revision.manifest.imageId,
      refs,
      context: active === undefined ? "boot" : "exact-successor",
    });
    for (const table of revision.manifest.authoredImportTables ?? []) {
      broker.control.admitTable(table, { imageId: revision.manifest.imageId });
    }
    const diagnostics: ClientRevisionBootDiagnostic[] = [];
    /**
     * This boot's stop between its reveal and its commit (a first load committing, a hydrating
     * reveal, a successor over a still-active predecessor): followed once the boot is `active`.
     */
    let stopBeforeCommit: "user" | "system" | undefined;
    let coldCommitted = false;
    const coldStopped = (fault: "user" | "system"): void => {
      if (coldCommitted) stopped(fault);
      else stopBeforeCommit ??= fault;
    };
    let cold;
    try {
      // A pending record reserved for another release cannot correspond to this document.
      // FILE (COMMENT, security-finding-triage): a capsule is keyed by release, not user, so one
      // written under another user is imported here when the gateway dropped its target and the
      // fresh document serves the same release. No security grounds: the tab already held it.
      const displaced = exactReload?.reconcileServed(release.versionId);
      if (displaced !== undefined) report(release, displaced);
      const reloadState = exactReload?.begin(revision.manifest);
      invocationRelease = release;
      cold = await prepareClientRevision(revision.manifest, {
        moduleBroker: broker,
        libraryTracker,
        mount: preparedHost.host.mount as HTMLElement,
        invocation,
        initialSlotHashes: revision.slotHashes,
        initialClassScopes: revision.classScopes,
        query,
        patchPolicy: broker.control,
        ...(exactReloadPort === undefined ? {} : { exactReload: exactReloadPort }),
        ...(reloadState === undefined ? {} : { reloadState }),
        ...(adoption === undefined ? {} : { hydration: adoption.hydration }),
        ...interpretedPorts(release),
        ...serverSidePort(release),
        release: observationRelease(release, revision.manifest.imageId),
        failuresHealed,
        stopped: coldStopped,
        report: (diagnostic) => {
          // A component boundary that contained its error shows its fallback, and a fresh render
          // keeps it. A hydration keeps every report fatal: it re-renders fresh on failure.
          if (diagnostic.contained !== true || adoption !== undefined) diagnostics.push(diagnostic);
          report(release, diagnostic);
        },
        onBeforeBoot: () => undefined,
        onLibrary(namespace) {
          libraryNamespace = namespace;
          return options.onLibrary?.(namespace);
        },
      });
      if (diagnostics.length > 0) {
        throw new TypeError(`${diagnostics[0]!.code}: ${diagnostics[0]!.message}`);
      }
      workMark("browser.revision-prepared", {
        path: adoption === undefined ? "csr-cold" : "csr-hydrate",
        versionId: release.versionId,
        revisionDigest: release.revision.digest,
        imageId: revision.manifest.imageId,
      });
    } catch (error) {
      let rollbackFailure: ProjectReleaseRollbackFailure | undefined;
      try {
        const aborted = exact.abort();
        if (aborted.outcome !== "aborted") {
          rollbackFailure = new ProjectReleaseRollbackFailure(
            rollbackDiagnostic(
              "exact image preparation abort could not be confirmed",
              Object.freeze({
                phase: "prepare",
                imageId: revision.manifest.imageId,
                outcome: aborted.outcome,
              }),
            ),
          );
        }
      } catch (abortError) {
        rollbackFailure = new ProjectReleaseRollbackFailure(
          rollbackDiagnostic(
            "exact image preparation abort threw",
            Object.freeze({
              phase: "prepare",
              imageId: revision.manifest.imageId,
              detail: abortError instanceof Error ? abortError.message : String(abortError),
            }),
          ),
        );
      }
      try {
        preparedHost.host.dispose();
      } catch (disposeError) {
        rollbackFailure ??= new ProjectReleaseRollbackFailure(
          rollbackDiagnostic(
            "prepared project host disposal could not be confirmed",
            Object.freeze({
              phase: "prepare-dispose",
              imageId: revision.manifest.imageId,
              detail: disposeError instanceof Error ? disposeError.message : String(disposeError),
            }),
          ),
        );
      }
      throw rollbackFailure ?? error;
    }
    let state: "open" | "committed" | "aborted" = "open";
    let terminal: Awaited<ReturnType<PreparedProjectRelease["commit"]>> | undefined;
    const abort = (): void => {
      if (state !== "open") return;
      state = "aborted";
      let typedFailure: ProjectReleaseRollbackFailure | undefined;
      const diagnosticsBeforeRollback = diagnostics.length;
      try {
        cold.rollback();
      } catch (error) {
        typedFailure = new ProjectReleaseRollbackFailure(
          clientRollbackDiagnostic(
            diagnostics,
            diagnosticsBeforeRollback,
            error,
            revision.manifest.imageId,
          ),
        );
      }
      try {
        const aborted = exact.abort();
        if (aborted.outcome !== "aborted") {
          typedFailure ??= new ProjectReleaseRollbackFailure(
            rollbackDiagnostic(
              "exact image preparation abort could not be confirmed",
              Object.freeze({
                phase: "abort",
                imageId: revision.manifest.imageId,
                outcome: aborted.outcome,
              }),
            ),
          );
        }
      } catch (error) {
        typedFailure ??= new ProjectReleaseRollbackFailure(
          rollbackDiagnostic(
            "exact image preparation abort threw",
            Object.freeze({
              phase: "abort",
              imageId: revision.manifest.imageId,
              detail: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      }
      try {
        preparedHost.host.dispose();
      } catch (error) {
        typedFailure ??= new ProjectReleaseRollbackFailure(
          rollbackDiagnostic(
            "prepared project host disposal could not be confirmed",
            Object.freeze({
              phase: "abort-dispose",
              imageId: revision.manifest.imageId,
              detail: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      }
      if (typedFailure !== undefined) throw typedFailure;
    };
    return Object.freeze({
      async commit() {
        if (terminal !== undefined) return terminal;
        if (state !== "open") return Object.freeze({ outcome: "retained-last-good" as const });
        const ended = endPreviewStyle();
        if (!ended.ok) {
          try {
            abort();
          } catch {
            /* the document's sheets are already unknown */
          }
          return (terminal = Object.freeze({
            outcome: "rollback-failed" as const,
            diagnostic: ended.diagnostic,
          }));
        }
        const begun = beginPreparedProjectDocumentHostActivation(
          preparedHost.host,
          options.container,
        );
        if (!begun.ok) {
          try {
            abort();
            terminal = Object.freeze({
              outcome: "retained-last-good" as const,
              diagnostic: begun.diagnostic,
            });
          } catch (error) {
            terminal = Object.freeze({
              outcome: "rollback-failed" as const,
              diagnostic:
                error instanceof ProjectReleaseRollbackFailure
                  ? error.diagnostic
                  : rollbackDiagnostic(
                      "candidate abort threw after document-host refusal",
                      Object.freeze({
                        phase: "document-host-refusal",
                        imageId: revision.manifest.imageId,
                        detail: error instanceof Error ? error.message : String(error),
                      }),
                    ),
            });
          }
          return terminal;
        }
        let boot: ClientRevisionBootResult | undefined;
        const diagnosticsBeforeReveal = diagnostics.length;
        let hydrationFailure: ClientRevisionBootDiagnostic | undefined;
        try {
          try {
            cold.reveal();
          } catch (error) {
            if (adoption !== undefined) hydrationFailure = thrownHydrationDiagnostic(error);
            throw error;
          } finally {
            // Synchronously after native `hydrate`: the bootstrap's terminal guard may hold
            // still-pending streamed sections before any of them can resume.
            if (adoption !== undefined) {
              try {
                adoption.rootMounted?.();
              } catch {
                /* an observer cannot fail the reveal */
              }
            }
          }
          if (diagnostics.length > 0) {
            if (adoption !== undefined) hydrationFailure = diagnostics[diagnosticsBeforeReveal];
            throw new TypeError(`${diagnostics[0]!.code}: ${diagnostics[0]!.message}`);
          }
          if (adoption !== undefined) {
            // The server nodes are adopted once the root pass claimed every node outside the
            // streamed sections; those hydrate as their fragments arrive. Until then nothing
            // commits and the mount stays fenced (`inert`).
            const outcome = await cold.settleRootHydration?.();
            if (outcome === undefined || !outcome.ok) {
              hydrationFailure = outcome?.diagnostic ?? thrownHydrationDiagnostic(undefined);
              throw new TypeError(hydrationFailure.message);
            }
            if (state !== "open")
              throw new TypeError("the hydrated release was aborted while hydrating");
          }
          if (exact.commit().outcome !== "committed") {
            throw new TypeError("the exact client head did not commit");
          }
          const hostCommit = begun.activation.commit();
          if (!hostCommit.ok) {
            throw new TypeError(hostCommit.diagnostic.message);
          }
          boot = cold.finalize();
          exactReload?.complete();

          const predecessor = active;
          active = Object.freeze({
            host: preparedHost.host,
            boot,
            broker,
            library: libraryNamespace,
            environmentFollowsInPlace: revision.environmentFollowsInPlace,
          });
          state = "committed";
          disposeActive(predecessor);
          terminal = Object.freeze({ outcome: "committed" as const });
          coldCommitted = true;
          if (stopBeforeCommit !== undefined) stopped(stopBeforeCommit);
          // The prepared mount is in the document (or the adopted root hydrated): first mount.
          workMark("browser.revision-applied", {
            path: adoption === undefined ? "csr-cold" : "csr-hydrate",
            versionId: release.versionId,
            revisionDigest: release.revision.digest,
            imageId: revision.manifest.imageId,
          });
          if (adoption !== undefined) {
            // A streamed section that mismatches after the root committed is reported; the
            // page keeps its typed input and the bootstrap is classified incomplete.
            void cold.settleHydration?.().then((outcome) => {
              const full: ClientHydrationOutcomeV1 =
                outcome ??
                Object.freeze({
                  ok: false as const,
                  diagnostic: thrownHydrationDiagnostic(undefined),
                });
              if (!full.ok) report(release, full.diagnostic);
              try {
                adoption.onHydrated?.(full);
              } catch {
                /* an observer cannot affect the committed release */
              }
            });
          }
          return terminal;
        } catch {
          let clientRestored = true;
          let releaseDiagnostic:
            | ProjectDocumentHostDiagnostic
            | ProjectReleaseRollbackDiagnostic
            | undefined;
          try {
            cold.rollback();
          } catch (error) {
            clientRestored = false;
            releaseDiagnostic = clientRollbackDiagnostic(
              diagnostics,
              diagnosticsBeforeReveal,
              error,
              revision.manifest.imageId,
            );
          } finally {
            let documentRestored = false;
            try {
              const restored = begun.activation.rollback();
              documentRestored = restored.ok;
              if (!restored.ok) releaseDiagnostic = restored.diagnostic;
            } catch (error) {
              releaseDiagnostic = rollbackDiagnostic(
                "document-host rollback threw",
                Object.freeze({
                  phase: "document-host-rollback",
                  imageId: revision.manifest.imageId,
                  detail: error instanceof Error ? error.message : String(error),
                }),
              );
            }
            let exactRestored = false;
            try {
              const aborted = exact.abort();
              exactRestored = aborted.outcome === "aborted";
              if (!exactRestored && releaseDiagnostic === undefined) {
                releaseDiagnostic = rollbackDiagnostic(
                  "exact image preparation abort could not be confirmed",
                  Object.freeze({
                    phase: "commit",
                    imageId: revision.manifest.imageId,
                    outcome: aborted.outcome,
                  }),
                );
              }
            } catch (error) {
              if (releaseDiagnostic === undefined) {
                releaseDiagnostic = rollbackDiagnostic(
                  "exact image preparation abort threw",
                  Object.freeze({
                    phase: "commit",
                    imageId: revision.manifest.imageId,
                    detail: error instanceof Error ? error.message : String(error),
                  }),
                );
              }
            }
            let candidateRetired = true;
            try {
              preparedHost.host.dispose();
            } catch (error) {
              candidateRetired = false;
              releaseDiagnostic ??= rollbackDiagnostic(
                "prepared project host disposal could not be confirmed",
                Object.freeze({
                  phase: "commit-dispose",
                  imageId: revision.manifest.imageId,
                  detail: error instanceof Error ? error.message : String(error),
                }),
              );
            }
            state = "aborted";
            const result = Object.freeze({
              outcome:
                documentRestored && clientRestored && exactRestored && candidateRetired
                  ? ("retained-last-good" as const)
                  : ("rollback-failed" as const),
              ...(releaseDiagnostic === undefined ? {} : { diagnostic: releaseDiagnostic }),
            });
            terminal = result;
          }
          if (adoption === undefined || terminal!.outcome !== "retained-last-good")
            return terminal!;
          // Hydration failed and rolled back cleanly: the adopted server root is gone. Report
          // it and render the same exact release fresh under the same attempt, so the page is
          // neither dead nor mixed. The document's one hydration is spent; this render is CSR.
          // A refused or incomplete bootstrap never renders fresh.
          if (hydrationFailure !== undefined && !diagnostics.includes(hydrationFailure))
            report(release, hydrationFailure);
          if (adoption.renderFresh !== undefined && !(await adoption.renderFresh()))
            return terminal!;
          try {
            programStyleTransaction?.rollback();
            const fresh = await prepare(release, cursor);
            terminal = await fresh.commit();
            if (terminal.outcome === "committed") {
              try {
                adoption.onHydrated?.(undefined);
              } catch {
                /* an observer cannot affect the committed release */
              }
            }
          } catch (error) {
            if (error instanceof ProjectReleaseRollbackFailure) {
              terminal = Object.freeze({
                outcome: "rollback-failed" as const,
                diagnostic: error.diagnostic,
              });
            }
          }
          return terminal!;
        }
      },
      abort,
    });
  };

  const prepare = async (
    release: ProjectBrowserReleaseV1,
    cursor?: ProjectBrowserCursorV1,
    adoption?: ProjectReleaseAdoption,
  ): Promise<PreparedProjectRelease> => {
    let styles: ProgramStyleTransaction | undefined;
    try {
      const prepared = await prepareCore(release, cursor, adoption, (transaction) => {
        styles = transaction;
      });
      return Object.freeze({
        ...(prepared.successorClientImageId === undefined
          ? {}
          : { successorClientImageId: prepared.successorClientImageId }),
        ...(prepared.replacingDocument === undefined
          ? {}
          : { replacingDocument: prepared.replacingDocument }),
        // A commit that finishes in its task (a patch) returns its result in that task too, so
        // the client keeps the document unfenced for it (Client delivery: Fence).
        commit(participant?: ClientRevealParticipant) {
          const settle = (outcome: ProjectReleaseCommitResult): ProjectReleaseCommitResult => {
            try {
              if (outcome.outcome === "committed") styles?.commit();
              else styles?.rollback();
              return outcome;
            } catch (error) {
              styles?.rollback();
              throw error;
            }
          };
          let committing: ReturnType<PreparedProjectRelease["commit"]>;
          try {
            committing = prepared.commit(participant);
          } catch (error) {
            styles?.rollback();
            throw error;
          }
          if (typeof (committing as PromiseLike<unknown> | undefined)?.then !== "function")
            return settle(committing as ProjectReleaseCommitResult);
          return Promise.resolve(committing).then(settle, (error: unknown) => {
            styles?.rollback();
            throw error;
          });
        },
        async abort() {
          try {
            await prepared.abort();
          } finally {
            styles?.rollback();
          }
        },
      });
    } catch (error) {
      styles?.rollback();
      throw error;
    }
  };

  return Object.freeze({
    mountedUi: () => active?.ui,
    prepareUiSuccessor,
    serverOwnedDocument: () => serverOwnedDocument,
    beforeDocumentNavigation: () => options.beforeDocumentNavigation?.(),
    beforeDocumentReload: () => options.beforeDocumentReload?.(),
    applicationStopped: () => active !== undefined && active.boot === stoppedBoot,
    async prepareHydrated(
      release: ProjectBrowserReleaseV1,
      adoption: ProjectReleaseAdoption,
      cursor?: ProjectBrowserCursorV1,
    ) {
      try {
        return await prepare(release, cursor, adoption);
      } catch (error) {
        if (error instanceof ProjectBootstrapReleaseMismatch) throw error;
        report(
          release,
          programStyleDiagnosticV1(error) ??
            projectRevisionDataDiagnostic(error) ?? {
              code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
              fault: "system",
              repairId: "report-system-fault",
              message: "Project revision preparation failed",
              params: {
                reason: "hydration-preparation",
                detail: error instanceof Error ? error.message : String(error),
              },
            },
        );
        throw error;
      }
    },
    async prepare(release: ProjectBrowserReleaseV1, cursor?: ProjectBrowserCursorV1) {
      try {
        return await prepare(release, cursor);
      } catch (error) {
        const styled = programStyleDiagnosticV1(error) ?? projectRevisionDataDiagnostic(error);
        report(
          release,
          styled ?? {
            code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
            fault: "system",
            repairId: "report-system-fault",
            message: "Project revision preparation failed",
            params: {
              reason: "patch-preparation",
              detail: error instanceof Error ? error.message : String(error),
            },
          },
        );
        // A `retry-after` style refusal takes the client's bounded retry edge instead of
        // stopping this release for good.
        if (
          active === undefined ||
          error instanceof ProjectReleaseRollbackFailure ||
          styled?.repairId === "retry-after"
        )
          throw error;
        return Object.freeze({
          abort() {},
          commit: () => Object.freeze({ outcome: "patch-stopped" as const }),
        });
      }
    },
    noteServerSide(release: ProjectBrowserReleaseV1, serverSide: string | undefined) {
      if (serverSide === undefined) serverSides.delete(release);
      else serverSides.set(release, serverSide);
    },
    followServerSide(release: ProjectBrowserReleaseV1) {
      // An island document holds no server-side value: its handle's switch always reads.
      if (active?.ui !== undefined) {
        active.ui.handle.followServerSide();
        return;
      }
      const follow = active?.library?.followClientServerSide;
      if (typeof follow === "function") follow(serverSides.get(release));
    },
    refreshEnvironment() {
      // No mounted release: no client code holds the replaced object.
      if (active === undefined) return true;
      // Compiled code is not re-run: only an image proved to hold no value read from the object
      // in compiled code follows in place. Any other reloads, an island release among them.
      if (active.environmentFollowsInPlace !== true) return false;
      const refresh = active.library?.refreshClientEnvironment;
      if (typeof refresh !== "function") return false;
      // As a release's commit: the preview's sheet goes before the page's own code re-runs.
      if (!endPreviewStyle().ok) return false;
      return refresh() === true;
    },
    discardPoisoned() {
      const poisoned = active;
      active = undefined;
      try {
        endPreviewStyle();
      } finally {
        disposeActive(poisoned);
      }
    },
    prepareFresh: prepare,
    previewStyle: previewStylePort,
  });
}
