import type {
  ProjectLifecycleActiveV1,
  ProjectLifecycleInspectResult,
  ProjectLifecycleReconcileResult,
  ProjectReadinessReceiptV1,
  ProjectRuntimeManifestV1,
} from "./project-lifecycle.js";
import type { ProjectDeliveryIntentV4 } from "@karst/authoring/project-session";
import type { ProjectViewSelectionV1 } from "@karst/authoring/project-history-metadata";

import { canonicalDigest, canonicalJson } from "./atomic-store.js";
import type {
  ProjectContentDigest,
  ProjectPublicationArtifactDigest,
  ProjectPublicationClientModule,
  ProjectPublicationReceipt,
  ProjectPublicationRef,
  ProjectPublicationStylesheetGraph,
  ProjectVersionId,
} from "./publication-receipt.js";
import type {
  BoundProjectPublication,
  ProjectPublicationActivationBinding,
  ProjectPublicationActivationSelector,
} from "./publication-store.js";
import { publishEditStage } from "./installed-measurement.js";
import {
  errorDetail,
  isProjectBoundaryDiagnosticError,
  isProjectDiagnosticError,
  isProjectLifecycleDiagnosticError,
  lifecycleDiagnosticError,
  type ProjectDiagnosticError,
  type ProjectLifecycleDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";
import {
  projectPromotionAuthorityFailed,
  projectPromotionHeld,
  type ProjectPromotionAuthorityFailureReason,
  type ProjectPromotionHoldReason,
} from "./diagnostics.js";

type FinalProjectHeadV2 = ProjectDeliveryIntentV4["head"];

function sameFinalProjectHeadV2(left: FinalProjectHeadV2, right: FinalProjectHeadV2): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.walEpoch === right.walEpoch &&
    left.seq === right.seq &&
    left.projectId === right.projectId
  );
}

export interface ProjectPromotionCursor {
  readonly epoch: string;
  readonly seq: number;
}

export interface ProjectPromotionLifecycleBinding {
  readonly generation: number;
  readonly manifestDigest: string;
  readonly readinessDigest: ProjectContentDigest;
  readonly manifest: ProjectRuntimeManifestV1;
  readonly readiness: ProjectReadinessReceiptV1;
}

/** Browser-visible release identity derived only from the accepted publication receipt. */
export interface ProjectBrowserRelease {
  readonly publicationRef: ProjectPublicationRef;
  readonly versionId: ProjectVersionId;
  readonly acceptedHead: FinalProjectHeadV2;
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedRecordId: `aprr3_b3:${string}`;
  readonly clientImageId: ProjectContentDigest;
  readonly coldModule: ProjectPublicationClientModule | null;
  readonly stylesheetGraph: ProjectPublicationStylesheetGraph;
  readonly artifactDigests: readonly ProjectPublicationArtifactDigest[];
}

export interface ProjectPromotionCandidate {
  /** Present for an explicit viewing switch. Generation orders switches independently of source. */
  readonly selection?: ProjectViewSelectionV1;
  readonly acceptedHead: FinalProjectHeadV2;
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedRecordId: `aprr3_b3:${string}`;
  readonly checkpointDigest: ProjectContentDigest;
  /** The publication the release serves, built from accepted history. */
  readonly publication: BoundProjectPublication;
  /** `publication.receipt`. */
  readonly publicationReceipt: ProjectPublicationReceipt;
  readonly lifecycle: ProjectPromotionLifecycleBinding;
  readonly browserRelease: ProjectBrowserRelease;
}

/** A promotion admitted in this service incarnation; nothing persists it. */
export interface ProjectPromotionRecord extends ProjectPromotionCandidate {
  readonly promotionCursor: ProjectPromotionCursor;
  /**
   * The `PUBLIC_` environment the host child serving the record holds (its launch's, then each
   * applied environment change's), read at promotion (`{}` when it has no names); absent when that
   * child was already gone, so its values are unknown. Pages read the values the host's server
   * code and SSR read.
   */
  readonly publicEnvironment?: Readonly<Record<string, string>>;
  /**
   * The opaque server-side value the host child gave the record's activation
   * (`ServerHostActivationReceiptV1.serverSide`), read at promotion; absent when it is unknown (a
   * launch, a child gone). Pages compare it to skip reads after a switch that kept the server side.
   */
  readonly serverSide?: string;
  /**
   * Present when the project was still its empty starter at promotion (`emptyPage`): the page shows
   * nothing, so the document asks Helm's dock to start centred.
   */
  readonly emptyPage?: true;
}

/** A host launched without `PUBLIC_` names: its known, empty public environment. */
const NO_PUBLIC_ENVIRONMENT: Readonly<Record<string, string>> = Object.freeze({});

export type ProjectPromotionReplay =
  | { readonly kind: "replay"; readonly records: readonly ProjectPromotionRecord[] }
  | { readonly kind: "resync"; readonly latest: ProjectPromotionRecord | null };

function hold(
  reason: ProjectPromotionHoldReason,
  evidence: string,
  cause?: unknown,
): ProjectDiagnosticError {
  void cause;
  return projectPromotionHeld(reason, evidence);
}

function fault(
  reason: ProjectPromotionAuthorityFailureReason,
  evidence: string,
  cause?: unknown,
): ProjectDiagnosticError {
  void cause;
  return projectPromotionAuthorityFailed(reason, evidence);
}

function releaseFrom(
  receipt: ProjectPublicationReceipt,
  selector: Readonly<{
    acceptedHead: FinalProjectHeadV2;
    acceptedRevisionId: `apr2_b3:${string}`;
    acceptedRecordId: `aprr3_b3:${string}`;
  }>,
): ProjectBrowserRelease {
  return Object.freeze({
    publicationRef: receipt.publicationRef,
    versionId: receipt.versionId,
    acceptedHead: selector.acceptedHead,
    acceptedRevisionId: selector.acceptedRevisionId,
    acceptedRecordId: selector.acceptedRecordId,
    clientImageId: receipt.clientImageId,
    coldModule: receipt.coldModule,
    stylesheetGraph: receipt.stylesheetGraph,
    artifactDigests: receipt.artifactDigests,
  });
}

/** Candidates `projectPromotionCandidate` built, and the records reserved from them. */
const OWNED_CANDIDATES = new WeakSet<object>();

function isOwned(value: unknown): value is ProjectPromotionCandidate {
  return typeof value === "object" && value !== null && OWNED_CANDIDATES.has(value);
}

/** Equal accepted selector, publication, selection and lifecycle evidence. */
function sameCandidate(left: ProjectPromotionCandidate, right: ProjectPromotionCandidate): boolean {
  return (
    sameFinalProjectHeadV2(left.acceptedHead, right.acceptedHead) &&
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId &&
    left.publicationReceipt.publicationRef === right.publicationReceipt.publicationRef &&
    left.lifecycle.generation === right.lifecycle.generation &&
    left.lifecycle.manifestDigest === right.lifecycle.manifestDigest &&
    left.lifecycle.readinessDigest === right.lifecycle.readinessDigest &&
    canonicalJson(left.selection ?? null) === canonicalJson(right.selection ?? null)
  );
}

function sameAcceptedLineage(left: FinalProjectHeadV2, right: FinalProjectHeadV2): boolean {
  return left.sessionId === right.sessionId && left.walEpoch === right.walEpoch;
}

export interface ProjectPromotionLifecycleAuthority {
  readActive(): Promise<ProjectLifecycleActiveV1 | undefined>;
  reconcileAccepted(
    publication: BoundProjectPublication,
    selector: ProjectPublicationActivationSelector,
  ): Promise<ProjectLifecycleActiveV1>;
}

export function createProjectPromotionLifecycleAuthority(lifecycle: {
  inspect(): Promise<ProjectLifecycleInspectResult>;
  inspectSettled?(): Promise<ProjectLifecycleInspectResult>;
  reconcileAccepted(
    publication: BoundProjectPublication,
    selector: ProjectPublicationActivationSelector,
  ): Promise<ProjectLifecycleReconcileResult>;
}): ProjectPromotionLifecycleAuthority {
  return Object.freeze({
    async readActive() {
      const inspected = await (lifecycle.inspectSettled?.() ?? lifecycle.inspect());
      if (!inspected.ok) throw lifecycleDiagnosticError(inspected);
      return inspected.status === "active" ? inspected.active : undefined;
    },
    async reconcileAccepted(
      publication: BoundProjectPublication,
      selector: ProjectPublicationActivationSelector,
    ) {
      const reconciled = await lifecycle.reconcileAccepted(publication, selector);
      if (!reconciled.ok) throw lifecycleDiagnosticError(reconciled);
      return reconciled.active;
    },
  });
}

export class MemoryProjectPromotionLifecycleAuthority implements ProjectPromotionLifecycleAuthority {
  #active: ProjectLifecycleActiveV1 | undefined;

  constructor(active?: ProjectLifecycleActiveV1) {
    this.#active = active;
  }

  setActive(active: ProjectLifecycleActiveV1 | undefined): void {
    this.#active = active;
  }

  async readActive(): Promise<ProjectLifecycleActiveV1 | undefined> {
    return this.#active;
  }

  async reconcileAccepted(
    _publication: BoundProjectPublication,
    _selector: ProjectPublicationActivationSelector,
  ): Promise<ProjectLifecycleActiveV1> {
    if (this.#active === undefined) throw new Error("memory lifecycle has no active value");
    return this.#active;
  }
}

/**
 * The candidate that serves `publication` on the exact active lifecycle: the lifecycle must bind
 * the publication and its full accepted selector.
 */
export async function projectPromotionCandidate(input: {
  readonly publication: BoundProjectPublication;
  readonly lifecycle: ProjectLifecycleActiveV1;
  readonly selection?: ProjectViewSelectionV1;
}): Promise<ProjectPromotionCandidate> {
  const receipt = input.publication.receipt;
  try {
    const active = input.lifecycle;
    if (
      active.publication.publicationRef !== receipt.publicationRef ||
      active.publication.acceptedVersionId !== receipt.versionId
    ) {
      throw hold(
        "lifecycle-mismatch",
        "active lifecycle publication differs from the accepted publication receipt",
      );
    }
    const activeSelector = active.manifest as ProjectRuntimeManifestV1 & {
      readonly acceptedHead?: FinalProjectHeadV2;
      readonly acceptedRevisionId?: string;
      readonly acceptedRecordId?: string;
    };
    const readinessSelector = active.readiness as ProjectReadinessReceiptV1 & {
      readonly acceptedHead?: FinalProjectHeadV2;
      readonly acceptedRevisionId?: string;
      readonly acceptedRecordId?: string;
    };
    if (
      activeSelector.acceptedHead === undefined ||
      readinessSelector.acceptedHead === undefined ||
      !sameFinalProjectHeadV2(activeSelector.acceptedHead, receipt.acceptedHead) ||
      !sameFinalProjectHeadV2(readinessSelector.acceptedHead, receipt.acceptedHead) ||
      activeSelector.acceptedRevisionId !== readinessSelector.acceptedRevisionId ||
      activeSelector.acceptedRevisionId !== receipt.acceptedRevisionId ||
      activeSelector.acceptedRecordId !== readinessSelector.acceptedRecordId ||
      !/^aprr3_b3:[0-9a-f]{32}$/u.test(activeSelector.acceptedRecordId ?? "")
    ) {
      throw hold("lifecycle-mismatch", "active lifecycle does not bind the full accepted selector");
    }
    const acceptedRevisionId = activeSelector.acceptedRevisionId as `apr2_b3:${string}`;
    const acceptedRecordId = activeSelector.acceptedRecordId as `aprr3_b3:${string}`;
    const candidate: ProjectPromotionCandidate = Object.freeze({
      ...(input.selection === undefined ? {} : { selection: input.selection }),
      acceptedHead: receipt.acceptedHead,
      acceptedRevisionId,
      acceptedRecordId,
      checkpointDigest: receipt.checkpointDigest,
      publication: input.publication,
      publicationReceipt: receipt,
      lifecycle: Object.freeze({
        generation: active.manifest.generation,
        manifestDigest: active.manifest.manifestDigest,
        readinessDigest: canonicalDigest(active.readiness),
        manifest: active.manifest,
        readiness: active.readiness,
      }),
      browserRelease: releaseFrom(receipt, {
        acceptedHead: receipt.acceptedHead,
        acceptedRevisionId,
        acceptedRecordId,
      }),
    });
    OWNED_CANDIDATES.add(candidate);
    return candidate;
  } catch (error) {
    if (isProjectDiagnosticError(error)) throw error;
    throw hold("lifecycle-mismatch", "active lifecycle evidence is not exact", error);
  }
}

export interface ProjectBrowserReopenRequest {
  readonly promotionCursor: ProjectPromotionCursor;
  readonly release: ProjectBrowserRelease;
  readonly lifecycle: Readonly<{
    generation: number;
    manifestDigest: string;
    readinessDigest: ProjectContentDigest;
  }>;
}

export type ProjectBrowserReopenResult =
  | { readonly kind: "reopened"; readonly request: ProjectBrowserReopenRequest }
  | { readonly kind: "refused" };

export interface ProjectBrowserReopenPort {
  readonly activeRecord?: ProjectPromotionRecord | null;
  /**
   * Post `publication` to serving ahead of its promotion, which serves nothing of it
   * (`ServedReleaseV1.stage`). Absent: a promotion posts its publication.
   */
  stage?(publication: BoundProjectPublication): void;
  reopen(
    request: ProjectBrowserReopenRequest,
    admission?: ProjectBrowserPromotionAdmission,
  ): Promise<ProjectBrowserReopenResult>;
}

export interface ProjectBrowserPromotionAdmission {
  readonly record: ProjectPromotionRecord;
  readonly beforeBroadcast?: () => void;
  readonly onBroadcast?: () => void;
}

export interface ProjectPromotionAdvanceOptions {
  readonly beforeBroadcast?: (record: ProjectPromotionRecord) => void;
  readonly onBroadcast?: (record: ProjectPromotionRecord) => void;
}

export type ProjectPromotionAdvanceResult =
  | {
      readonly kind: "active";
      readonly record: ProjectPromotionRecord;
    }
  | {
      readonly kind: "held";
      readonly record?: ProjectPromotionRecord;
      readonly diagnostic: ProjectDiagnosticError | ProjectLifecycleDiagnosticError;
    };

export function projectBrowserReopenRequest(
  record: ProjectPromotionRecord,
): ProjectBrowserReopenRequest {
  return Object.freeze({
    promotionCursor: record.promotionCursor,
    release: record.browserRelease,
    lifecycle: Object.freeze({
      generation: record.lifecycle.generation,
      manifestDigest: record.lifecycle.manifestDigest,
      readinessDigest: record.lifecycle.readinessDigest,
    }),
  });
}

/**
 * Admits promotions into the served release in one order. Records live in memory: cursors take a
 * fresh epoch per service start, so a browser cursor from an earlier start resynchronizes.
 */
export class ProjectPromotionWorker {
  #quiescing = false;
  #tail: Promise<void> = Promise.resolve();
  readonly #epoch: string;
  #nextSequence = 0;
  #last: ProjectPromotionRecord | undefined;

  constructor(
    readonly options: {
      readonly lifecycle: ProjectPromotionLifecycleAuthority;
      readonly browser: ProjectBrowserReopenPort;
      /** Required for explicit viewing switches; checked around the browser side effect. */
      readonly currentSelection?: () => Promise<ProjectViewSelectionV1>;
      /** The cursor epoch of this incarnation; defaults to a fresh UUID. */
      readonly epoch?: string;
      /**
       * The `PUBLIC_` environment of the live host child serving `manifest`
       * (`localProcessPublicEnvironment`), undefined once it is gone. Absent: hosts launch with
       * none, and every record carries `{}`.
       */
      readonly publicEnvironment?: (
        manifest: ProjectRuntimeManifestV1,
      ) => Readonly<Record<string, string>> | undefined;
      /**
       * The server-side value of the live host child's activation of `publicationRef` under
       * `manifest` (`localProcessServerSide`). Absent: every record's is unknown.
       */
      readonly serverSide?: (
        manifest: ProjectRuntimeManifestV1,
        publicationRef: string,
      ) => string | undefined;
      /**
       * Whether the project is still its starter's empty page (`EMPTY_PAGE_STARTER`, untouched).
       * Absent: no record says so.
       */
      readonly emptyPage?: () => boolean;
    },
  ) {
    this.#epoch = options.epoch ?? globalThis.crypto.randomUUID();
  }

  #serialized<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(operation, operation);
    this.#tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  promote(
    candidate: ProjectPromotionCandidate,
    options: ProjectPromotionAdvanceOptions = {},
  ): Promise<ProjectPromotionAdvanceResult> {
    return this.#advance(candidate, "ordinary", options);
  }

  /**
   * A delivery's publication, while its host activates: serving merges and checks it now, so its
   * promotion names it. Nothing is promoted or served; a promotion never waits for it.
   */
  stage(publication: BoundProjectPublication): void {
    if (this.#quiescing) return;
    this.options.browser.stage?.(publication);
  }

  promoteSelection(
    candidate: ProjectPromotionCandidate,
    options: ProjectPromotionAdvanceOptions = {},
  ): Promise<ProjectPromotionAdvanceResult> {
    return this.#advance(candidate, "selection", options);
  }

  /**
   * Promote `candidate` whatever the viewing selection: a recovered host's binding of the served
   * release, or the served record itself, which is promoted again under the next cursor with its
   * host child's current `PUBLIC_` environment (an applied environment change).
   */
  reactivate(
    candidate: ProjectPromotionCandidate,
    options: ProjectPromotionAdvanceOptions = {},
  ): Promise<ProjectPromotionAdvanceResult> {
    return this.#advance(candidate, "reactivate", options);
  }

  /** The served release's record, including a delivery whose durable tail is pending. */
  get currentRecord(): ProjectPromotionRecord | null {
    return this.options.browser.activeRecord ?? null;
  }

  #quiescingHeld(): ProjectPromotionAdvanceResult {
    return Object.freeze({
      kind: "held",
      diagnostic: hold(
        "worker-quiescing",
        "promotion worker no longer admits work during quiescence",
      ),
    });
  }

  /** The next cursor of this incarnation; a candidate of another Session lineage is refused. */
  #reserve(candidate: ProjectPromotionCandidate): ProjectPromotionRecord {
    if (
      this.#last !== undefined &&
      !sameAcceptedLineage(this.#last.acceptedHead, candidate.acceptedHead)
    ) {
      throw hold("accepted-head-conflict", "promotion belongs to another Session lineage");
    }
    const publicEnvironment =
      this.options.publicEnvironment === undefined
        ? NO_PUBLIC_ENVIRONMENT
        : this.options.publicEnvironment(candidate.lifecycle.manifest);
    const serverSide = this.options.serverSide?.(
      candidate.lifecycle.manifest,
      candidate.publicationReceipt.publicationRef,
    );
    // A served record promoted again carries its own cursor, environment, server side and empty
    // page: each is replaced.
    const {
      publicEnvironment: _served,
      serverSide: _servedSide,
      emptyPage: _servedEmpty,
      ...identity
    } = candidate as ProjectPromotionRecord;
    const record: ProjectPromotionRecord = Object.freeze({
      ...identity,
      promotionCursor: Object.freeze({ epoch: this.#epoch, seq: this.#nextSequence++ }),
      ...(publicEnvironment === undefined ? {} : { publicEnvironment }),
      ...(serverSide === undefined ? {} : { serverSide }),
      ...(this.options.emptyPage?.() === true ? { emptyPage: true as const } : {}),
    });
    OWNED_CANDIDATES.add(record);
    this.#last = record;
    return record;
  }

  #advance(
    candidate: ProjectPromotionCandidate,
    mode: "ordinary" | "selection" | "reactivate",
    options: ProjectPromotionAdvanceOptions,
  ): Promise<ProjectPromotionAdvanceResult> {
    if (this.#quiescing) return Promise.resolve(this.#quiescingHeld());
    return this.#serialized(async () => {
      let record: ProjectPromotionRecord | undefined;
      try {
        // Delivery already owns the publication and the exact activation reply. Recovery
        // reconciles its restart publication in #reconcile before entering this same path.
        if (!isOwned(candidate))
          throw hold("lifecycle-mismatch", "promotion candidate binding is invalid");
        if (
          (mode === "ordinary" && !(await this.#ordinaryPromotionAllowed())) ||
          (mode === "selection" &&
            (candidate.selection === undefined ||
              !(await this.#selectionCurrent(candidate.selection))))
        ) {
          throw hold("stale-accepted-head", "viewing selection changed before promotion");
        }
        record = this.#reserve(candidate);
        return await this.#reopen(record, options);
      } catch (error) {
        return Object.freeze({
          kind: "held",
          ...(record === undefined ? {} : { record }),
          diagnostic: this.#diagnostic(error),
        });
      }
    });
  }

  /**
   * Serve the restart publication the service chose (the newer of history's newest acknowledged
   * record and the database's committed activation) on a reconciled lifecycle.
   */
  async recover(
    restart: ProjectPublicationActivationBinding,
    options: ProjectPromotionAdvanceOptions = {},
  ): Promise<readonly ProjectPromotionAdvanceResult[]> {
    if (this.#quiescing) return Object.freeze([this.#quiescingHeld()]);
    return this.#serialized(async () => {
      // A delivery in this process (the opening, or a startup admission) promoted before recovery
      // ran, and the served release still holds it: reopening the restart record would broadcast the
      // served release again under a new cursor, or replace it with an older one. A served release reset
      // (rollback) clears it, and recovery then reopens.
      if (this.currentRecord !== null) return Object.freeze([]);
      try {
        const candidate = await this.#reconcile(restart);
        const record = this.#reserve(candidate);
        return Object.freeze([await this.#reopen(record, options)]);
      } catch (error) {
        return Object.freeze([{ kind: "held" as const, diagnostic: this.#diagnostic(error) }]);
      }
    });
  }

  /** Stop admission and wait for every already-admitted promotion side effect. */
  quiesce(): Promise<void> {
    this.#quiescing = true;
    return this.#serialized(async () => undefined);
  }

  async #reconcile({
    publication,
    selector,
  }: ProjectPublicationActivationBinding): Promise<ProjectPromotionCandidate> {
    let active: ProjectLifecycleActiveV1;
    try {
      active = await this.options.lifecycle.reconcileAccepted(publication, selector);
    } catch (error) {
      // A user's refusal, and a database file a host will not open, keep their code and repair.
      if (
        isProjectLifecycleDiagnosticError(error) &&
        (error.fault === "user" || error.code === "KST_SQLITE_FILE_REFUSED")
      )
        throw error;
      throw fault(
        "lifecycle-authority-failed",
        `accepted publication lifecycle reconciliation failed: ${errorDetail(error)}`,
        error,
      );
    }
    const reconciled = await projectPromotionCandidate({ publication, lifecycle: active });
    if (
      reconciled.acceptedRecordId !== selector.acceptedRecordId ||
      !sameFinalProjectHeadV2(reconciled.acceptedHead, selector.head)
    ) {
      throw hold(
        "publication-mismatch",
        "lifecycle reconciliation returned a different accepted publication",
      );
    }
    let current: ProjectLifecycleActiveV1 | undefined;
    try {
      current = await this.options.lifecycle.readActive();
    } catch (error) {
      throw fault(
        "lifecycle-authority-failed",
        `exact lifecycle truth read failed: ${errorDetail(error)}`,
        error,
      );
    }
    if (current === undefined)
      throw hold("lifecycle-mismatch", "no exact active lifecycle truth exists");
    const expected = await projectPromotionCandidate({ publication, lifecycle: current });
    if (!sameCandidate(expected, reconciled)) {
      throw hold(
        "lifecycle-mismatch",
        "promotion lifecycle generation, manifest, or readiness changed",
      );
    }
    return reconciled;
  }

  async #selectionCurrent(expected: ProjectViewSelectionV1): Promise<boolean> {
    if (this.options.currentSelection === undefined) return false;
    const current = await this.options.currentSelection();
    return canonicalJson(current) === canonicalJson(expected);
  }

  async #ordinaryPromotionAllowed(): Promise<boolean> {
    return (
      this.options.currentSelection === undefined ||
      (await this.options.currentSelection()).mode === "latest"
    );
  }

  async #reopen(
    record: ProjectPromotionRecord,
    options: ProjectPromotionAdvanceOptions,
  ): Promise<ProjectPromotionAdvanceResult> {
    const request = projectBrowserReopenRequest(record);
    let result: ProjectBrowserReopenResult;
    try {
      result = await this.options.browser.reopen(request, {
        record,
        beforeBroadcast: () => {
          options.beforeBroadcast?.(record);
        },
        onBroadcast: () => {
          options.onBroadcast?.(record);
        },
      });
    } catch (error) {
      throw isProjectDiagnosticError(error)
        ? error
        : fault("browser-reopen-failed", "browser reopen capability failed", error);
    }
    if (
      result.kind !== "reopened" ||
      (result.request !== request && canonicalJson(result.request) !== canonicalJson(request))
    ) {
      return Object.freeze({
        kind: "held",
        record,
        diagnostic: hold(
          result.kind === "refused" ? "browser-reopen-refused" : "browser-reopen-mismatch",
          "browser reopen refused the exact release",
        ),
      });
    }
    publishEditStage("browser-reopened");
    return Object.freeze({ kind: "active", record });
  }

  #diagnostic(error: unknown): ProjectDiagnosticError | ProjectLifecycleDiagnosticError {
    if (isProjectBoundaryDiagnosticError(error)) return error;
    return fault("state-corrupt", errorDetail(error), error);
  }
}
