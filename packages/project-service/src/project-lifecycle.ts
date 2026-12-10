/** Adapter-neutral lifecycle authority for repository-local project runtimes. */

import { publishEditStage as editStage } from "./installed-measurement.js";

/** Lifecycle isolation or cleanup proof failed (diagnostics.md). */
const KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN = "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN" as const;

type LocalLifecycleFaultPhase = "identity" | "inventory" | "freshness" | "lock" | "transition";

/** Structured producer verdict on whether a failed candidate may be retried. */
type CandidateDisposition = "transient" | "permanent";

declare const projectInstanceIdBrand: unique symbol;

/**
 * The ignored, non-portable project identity. It keeps the
 * established `local-app:` value grammar so existing resource identities are
 * not reminted.
 *
 * The brand proves SYNTAX, not PROVENANCE: any caller can parse
 * `"local-app:anything"`. Code that needs origin must carry it durably and
 * check it; the type system is not that check.
 */
export type ProjectInstanceId = string & { readonly [projectInstanceIdBrand]: true };

interface ProjectInstanceIdentityFailure {
  readonly code: typeof KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN;
  readonly fault: "system";
  readonly message: "durable local lifecycle isolation invariant failed";
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly phase: "identity";
      readonly reason: "malformed-local-app-id" | "identity-mint-port-failed";
    };
  };
}

export type ProjectInstanceIdResult =
  | { readonly ok: true; readonly value: ProjectInstanceId }
  | { readonly ok: false; readonly failure: ProjectInstanceIdentityFailure };

/** Host authority supplies identity material; the lifecycle only validates it. */
export interface ProjectInstanceIdentityMintPort {
  mintLocalAppId(): Promise<string>;
}

const PROJECT_INSTANCE_ID = /^local-app:[a-z0-9][a-z0-9_-]{0,127}$/;

function identityFailure(
  reason: ProjectInstanceIdentityFailure["repair"]["params"]["reason"],
): ProjectInstanceIdResult {
  return {
    ok: false,
    failure: Object.freeze({
      code: KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN,
      fault: "system" as const,
      message: "durable local lifecycle isolation invariant failed" as const,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({ phase: "identity" as const, reason }),
      }),
    }),
  };
}

/**
 * Rehydrates a previously host-minted durable identity. Creation entrypoints
 * must use the mint port and must never accept a raw string as input.
 */
export function parseProjectInstanceId(value: unknown): ProjectInstanceIdResult {
  return typeof value === "string" && PROJECT_INSTANCE_ID.test(value)
    ? { ok: true, value: value as ProjectInstanceId }
    : identityFailure("malformed-local-app-id");
}

/** Validates one value supplied by the injected host mint; a misbehaving port is a typed refusal. */
export async function mintProjectInstanceId(
  port: ProjectInstanceIdentityMintPort,
): Promise<ProjectInstanceIdResult> {
  let minted: string;
  try {
    minted = await port.mintLocalAppId();
  } catch {
    return identityFailure("identity-mint-port-failed");
  }
  return parseProjectInstanceId(minted);
}

export interface ProjectLeaseBindingV1 {
  readonly root: string;
  readonly socketPath: string;
  readonly dev: number;
  readonly ino: number;
  readonly ownershipToken: string;
}

export interface ProjectPublicationBindingV1 {
  readonly publicationRef: string;
  readonly acceptedVersionId: string;
  /**
   * Exact accepted occurrence selected by the publication owner. Older
   * non-project adapters omit all three fields; a selector-bearing adapter
   * supplies all three and lifecycle identity includes every member.
   */
  readonly acceptedHead?: Readonly<{
    readonly sessionId: string;
    readonly walEpoch: string;
    readonly seq: number;
    readonly projectId: string;
  }>;
  readonly acceptedRevisionId?: string;
  readonly acceptedRecordId?: string;
}

export interface ProjectRuntimeManifestV1 {
  readonly adapter: string;
  readonly projectRoot: string;
  readonly lease: ProjectLeaseBindingV1;
  readonly generation: number;
  readonly publicationRef: string;
  readonly acceptedVersionId: string;
  readonly acceptedHead?: ProjectPublicationBindingV1["acceptedHead"];
  readonly acceptedRevisionId?: string;
  readonly acceptedRecordId?: string;
  readonly manifestDigest: string;
  readonly ownedResourceIds: readonly string[];
}

export interface ProjectReadinessReceiptV1 {
  readonly adapter: string;
  readonly projectRoot: string;
  readonly lease: ProjectLeaseBindingV1;
  readonly generation: number;
  readonly publicationRef: string;
  readonly acceptedVersionId: string;
  readonly acceptedHead?: ProjectPublicationBindingV1["acceptedHead"];
  readonly acceptedRevisionId?: string;
  readonly acceptedRecordId?: string;
  readonly manifestDigest: string;
  readonly evidence: unknown;
}

export interface ProjectLifecycleActiveV1 {
  readonly publication: ProjectPublicationBindingV1;
  readonly manifest: ProjectRuntimeManifestV1;
  readonly readiness: ProjectReadinessReceiptV1;
}

export type ProjectLifecyclePhaseV1 =
  | {
      readonly kind: "bootstrapping";
      readonly candidateGeneration: number;
      readonly publication: ProjectPublicationBindingV1;
      readonly previousActive?: ProjectLifecycleActiveV1;
      readonly previousPublication?: ProjectPublicationBindingV1;
      readonly retainedManifests?: readonly ProjectRuntimeManifestV1[];
    }
  | {
      readonly kind: "activating";
      readonly candidate: ProjectRuntimeManifestV1;
      readonly publication: ProjectPublicationBindingV1;
      readonly previousActive?: ProjectLifecycleActiveV1;
      readonly previousPublication?: ProjectPublicationBindingV1;
    }
  | {
      readonly kind: "active";
      readonly active: ProjectLifecycleActiveV1;
      readonly retiring?: ProjectLifecycleActiveV1;
    }
  | {
      readonly kind: "stopped";
      readonly lastAccepted?: ProjectPublicationBindingV1;
      readonly retainedManifests?: readonly ProjectRuntimeManifestV1[];
    };

export interface ProjectLifecycleRecordV2 {
  readonly format: 2;
  readonly projectRoot: string;
  readonly lease: ProjectLeaseBindingV1;
  readonly generation: number;
  readonly phase: ProjectLifecyclePhaseV1;
}

export interface ProjectLifecycleStore {
  /** Stable within one process for every structural holder of this store. */
  readonly serializationKey: string;
  read(): Promise<ProjectLifecycleRecordV2 | null>;
  write(
    record: ProjectLifecycleRecordV2,
    expectedGeneration: number | null,
  ): Promise<"written" | "generation-mismatch">;
}

export type ProjectRuntimeObservation = "ready" | "absent" | "unproved";

export interface ProjectRuntimeProfileAdapter {
  readonly kind: string;
  proveCompleteAbsence(): Promise<boolean>;
  /** Once at recovery, retire proved resources no longer named by the durable record. */
  recoverUnreferencedResources?(retained: readonly ProjectRuntimeManifestV1[]): Promise<void>;
  prepareCandidate(input: {
    readonly projectRoot: string;
    readonly lease: ProjectLeaseBindingV1;
    readonly generation: number;
    readonly publication: ProjectPublicationBindingV1;
    readonly previousActive?: ProjectLifecycleActiveV1;
    readonly previousPublication?: ProjectPublicationBindingV1;
  }): Promise<ProjectRuntimeManifestV1>;
  startAndProveReady(
    manifest: ProjectRuntimeManifestV1,
    publication: ProjectPublicationBindingV1,
    previousPublication?: ProjectPublicationBindingV1,
    previousActive?: ProjectLifecycleActiveV1,
  ): Promise<ProjectReadinessReceiptV1>;
  /** The second channel message, after the activation row is durable. */
  waitForActivationRow?(manifest: ProjectRuntimeManifestV1): Promise<void>;
  /** `explicit-teardown` only stops what the manifest names, so a lost database does not block it. */
  validateManifest(
    manifest: ProjectRuntimeManifestV1,
    recoveryMode?: ProjectLifecycleRecoveryMode,
  ): Promise<void>;
  validateReadiness(
    manifest: ProjectRuntimeManifestV1,
    readiness: ProjectReadinessReceiptV1,
  ): Promise<void>;
  validatePublication(
    publication: ProjectPublicationBindingV1,
    manifest: ProjectRuntimeManifestV1,
    readiness: ProjectReadinessReceiptV1,
  ): Promise<void>;
  observe(manifest: ProjectRuntimeManifestV1): Promise<ProjectRuntimeObservation>;
  cleanupCandidate(
    manifest: ProjectRuntimeManifestV1,
    previousActive?: ProjectLifecycleActiveV1,
  ): Promise<void>;
  /** Candidate acceptance is durable; discard transition-only rollback state. */
  acceptCandidate?(manifest: ProjectRuntimeManifestV1): Promise<void>;
  stop(manifest: ProjectRuntimeManifestV1): Promise<void>;
}

export interface ProjectLifecycleKernelOptions {
  readonly projectRoot: string;
  readonly lease: ProjectLeaseBindingV1;
  readonly verifyLease: () => Promise<void>;
  readonly store: ProjectLifecycleStore;
  readonly adapter: ProjectRuntimeProfileAdapter;
}

export type ProjectLifecycleFailureReason =
  | "lease-mismatch"
  | "record-conflict"
  | "freshness-unproved"
  | "profile-evidence-invalid"
  | "candidate-failed"
  /**
   * The candidate committed its shape activation, then failed to start; the prior keeps serving,
   * but its writes to entities whose shape changed refuse KST_SHAPE_CHANGED_DURING_WRITE until the candidate starts.
   */
  | "candidate-failed-after-shape-activation"
  | "candidate-cleanup-failed"
  | "runtime-unproved";

export const PROJECT_LIFECYCLE_FAILURE_CODE = KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN;

export interface ProjectLifecycleFailure {
  readonly ok: false;
  readonly code: typeof PROJECT_LIFECYCLE_FAILURE_CODE;
  readonly fault: "system";
  readonly message: "durable local lifecycle isolation invariant failed";
  readonly reason: ProjectLifecycleFailureReason;
  readonly detail: string;
  readonly priorActiveRetained: boolean;
  readonly candidateDisposition?: CandidateDisposition;
  readonly sourceDiagnostic?: Readonly<{
    readonly code: string;
    readonly fault: "user" | "system";
    readonly message: string;
    readonly repair?: Readonly<{
      readonly id: string;
      readonly params: Readonly<Record<string, string | readonly string[]>>;
    }>;
  }>;
  readonly repair:
    | {
        readonly id: "report-system-fault";
        readonly params: {
          readonly phase: LocalLifecycleFaultPhase;
          readonly reason: ProjectLifecycleFailureReason;
          readonly evidence: string;
        };
      }
    | {
        /** Start the candidate again, by reconciling the same accepted version, once its failure cause is gone. */
        readonly id: "retry-candidate-start";
        readonly params: {
          readonly phase: "transition";
          readonly reason: "candidate-failed-after-shape-activation";
          readonly evidence: string;
          readonly acceptedVersionId: string;
        };
      };
}

export type ProjectLifecycleInspectResult =
  | {
      readonly ok: true;
      readonly status: "absent" | "stopped" | "active";
      readonly generation: number;
      readonly active?: ProjectLifecycleActiveV1;
    }
  | ProjectLifecycleFailure;

/**
 * The history write of a revision its delivery activates before the write is durable
 * (history-commit-off-serving-path §3). A live host gets the successor's line first and commits,
 * publishes and replies only after `durable`; a launch, and every record naming the revision,
 * waits for the write.
 */
export interface ProjectDurableGateV1 {
  /** Lets the write run now; later calls do nothing. */
  start(): void;
  /** Settles once the write ended: true when the revision is stored and current. */
  readonly durable: Promise<boolean>;
}

/** Starts the gate's write and waits for it; a write that did not land throws. */
export async function requireProjectDurable(gate: ProjectDurableGateV1): Promise<void> {
  gate.start();
  if (!(await gate.durable))
    throw new Error("the revision's history commit did not land; nothing names it");
}

export interface ProjectLifecycleDeliveryTail {
  persist(): Promise<void>;
  retire(): Promise<void>;
  waitForActivationRow(): Promise<void>;
}

export type ProjectLifecycleReconcileResult =
  | {
      readonly ok: true;
      readonly kind: "active" | "idempotent";
      readonly generation: number;
      readonly active: ProjectLifecycleActiveV1;
      readonly retirementPending: boolean;
      readonly tail?: ProjectLifecycleDeliveryTail;
    }
  | ProjectLifecycleFailure;

export interface ProjectLifecycleTransitionObserver {
  clear(): void;
  publish(
    inspection: Extract<ProjectLifecycleInspectResult, { readonly ok: true }>,
  ): void | Promise<void>;
}

export type ProjectLifecycleStopResult =
  | { readonly ok: true; readonly kind: "stopped" | "idempotent"; readonly generation: number }
  | ProjectLifecycleFailure;

export interface ProjectDatabaseCleanupLifecycleEvidenceV1 {
  readonly active: ProjectLifecycleActiveV1;
  readonly retiring?: ProjectLifecycleActiveV1;
}

function sameLease(left: ProjectLeaseBindingV1, right: ProjectLeaseBindingV1): boolean {
  return (
    left.dev === right.dev && left.ino === right.ino && left.ownershipToken === right.ownershipToken
  );
}

export function projectLifecycleFailure(
  reason: ProjectLifecycleFailureReason,
  detail: string,
  priorActiveRetained = false,
  candidateDisposition?: CandidateDisposition,
  sourceDiagnostic?: ProjectLifecycleFailure["sourceDiagnostic"],
  /** The candidate's accepted version, for `candidate-failed-after-shape-activation`'s retry repair. */
  candidateVersionId?: string,
): ProjectLifecycleFailure {
  const phase: LocalLifecycleFaultPhase =
    reason === "freshness-unproved"
      ? "freshness"
      : reason === "lease-mismatch"
        ? "lock"
        : reason === "record-conflict"
          ? "inventory"
          : "transition";
  const evidence = detail.slice(0, 2_000);
  return Object.freeze({
    ok: false as const,
    code: PROJECT_LIFECYCLE_FAILURE_CODE,
    fault: "system" as const,
    message: "durable local lifecycle isolation invariant failed" as const,
    reason,
    detail: evidence,
    priorActiveRetained,
    ...(candidateDisposition === undefined ? {} : { candidateDisposition }),
    ...(sourceDiagnostic === undefined ? {} : { sourceDiagnostic }),
    repair:
      reason === "candidate-failed-after-shape-activation" && candidateVersionId !== undefined
        ? Object.freeze({
            id: "retry-candidate-start" as const,
            params: Object.freeze({
              phase: "transition" as const,
              reason,
              evidence,
              acceptedVersionId: candidateVersionId,
            }),
          })
        : Object.freeze({
            id: "report-system-fault" as const,
            params: Object.freeze({ phase, reason, evidence }),
          }),
  });
}

const failure = projectLifecycleFailure;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The failed candidate's host committed its shape activation before it failed (`shapeActivated`). */
function shapeActivated(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "shapeActivated" in error &&
    error.shapeActivated === true
  );
}

function candidateDisposition(error: unknown): CandidateDisposition | undefined {
  if (typeof error !== "object" || error === null || !("candidateDisposition" in error)) {
    return undefined;
  }
  return error.candidateDisposition === "transient" || error.candidateDisposition === "permanent"
    ? error.candidateDisposition
    : undefined;
}

function sourceDiagnostic(error: unknown): ProjectLifecycleFailure["sourceDiagnostic"] {
  if (
    typeof error !== "object" ||
    error === null ||
    !("code" in error) ||
    typeof error.code !== "string" ||
    !/^KST_[A-Z0-9_]+$/u.test(error.code) ||
    !("fault" in error) ||
    (error.fault !== "user" && error.fault !== "system") ||
    !("message" in error) ||
    typeof error.message !== "string"
  )
    return undefined;
  // A repair's values are strings or string lists (KST_EXISTING_ROWS_VIOLATE_SHAPE `values`); any other shape is no repair.
  const repair =
    "repair" in error &&
    typeof error.repair === "object" &&
    error.repair !== null &&
    "id" in error.repair &&
    typeof error.repair.id === "string" &&
    "params" in error.repair &&
    typeof error.repair.params === "object" &&
    error.repair.params !== null &&
    !Array.isArray(error.repair.params) &&
    Object.values(error.repair.params).every(
      (value) =>
        typeof value === "string" ||
        (Array.isArray(value) && value.every((entry) => typeof entry === "string")),
    )
      ? Object.freeze({
          id: error.repair.id,
          params: Object.freeze(
            Object.fromEntries(
              Object.entries(
                error.repair.params as Readonly<Record<string, string | readonly string[]>>,
              ).map(([key, value]) => [
                key,
                typeof value === "string" ? value : Object.freeze([...value]),
              ]),
            ),
          ),
        })
      : undefined;
  return Object.freeze({
    code: error.code,
    fault: error.fault,
    message: error.message,
    ...(repair === undefined ? {} : { repair }),
  });
}

function record(
  root: string,
  lease: ProjectLeaseBindingV1,
  generation: number,
  phase: ProjectLifecyclePhaseV1,
): ProjectLifecycleRecordV2 {
  return Object.freeze({ format: 2 as const, projectRoot: root, lease, generation, phase });
}

function activeFrom(recordValue: ProjectLifecycleRecordV2): ProjectLifecycleActiveV1 | undefined {
  const phase = recordValue.phase;
  if (phase.kind === "active") return phase.active;
  if (phase.kind === "activating" || phase.kind === "bootstrapping") return phase.previousActive;
  return undefined;
}

function lastAcceptedFrom(
  recordValue: ProjectLifecycleRecordV2,
): ProjectPublicationBindingV1 | undefined {
  const phase = recordValue.phase;
  if (phase.kind === "stopped") return phase.lastAccepted;
  if (phase.kind === "bootstrapping" || phase.kind === "activating") {
    return phase.previousPublication ?? phase.previousActive?.publication;
  }
  return activeFrom(recordValue)?.publication;
}

function sameAcceptedHead(
  left: ProjectPublicationBindingV1["acceptedHead"],
  right: ProjectPublicationBindingV1["acceptedHead"],
): boolean {
  return left === undefined || right === undefined
    ? left === right
    : left.sessionId === right.sessionId &&
        left.walEpoch === right.walEpoch &&
        left.seq === right.seq &&
        left.projectId === right.projectId;
}

function samePublicationIdentity(
  left: ProjectPublicationBindingV1,
  right: ProjectPublicationBindingV1,
): boolean {
  return (
    left.publicationRef === right.publicationRef &&
    left.acceptedVersionId === right.acceptedVersionId &&
    sameAcceptedHead(left.acceptedHead, right.acceptedHead) &&
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId
  );
}

function manifestPublication(manifest: ProjectRuntimeManifestV1): ProjectPublicationBindingV1 {
  return {
    publicationRef: manifest.publicationRef,
    acceptedVersionId: manifest.acceptedVersionId,
    ...(manifest.acceptedHead === undefined ? {} : { acceptedHead: manifest.acceptedHead }),
    ...(manifest.acceptedRevisionId === undefined
      ? {}
      : { acceptedRevisionId: manifest.acceptedRevisionId }),
    ...(manifest.acceptedRecordId === undefined
      ? {}
      : { acceptedRecordId: manifest.acceptedRecordId }),
  };
}

function readinessPublication(readiness: ProjectReadinessReceiptV1): ProjectPublicationBindingV1 {
  return {
    publicationRef: readiness.publicationRef,
    acceptedVersionId: readiness.acceptedVersionId,
    ...(readiness.acceptedHead === undefined ? {} : { acceptedHead: readiness.acceptedHead }),
    ...(readiness.acceptedRevisionId === undefined
      ? {}
      : { acceptedRevisionId: readiness.acceptedRevisionId }),
    ...(readiness.acceptedRecordId === undefined
      ? {}
      : { acceptedRecordId: readiness.acceptedRecordId }),
  };
}

function exactEnvelope(
  manifest: ProjectRuntimeManifestV1,
  _root: string,
  lease: ProjectLeaseBindingV1,
  generation: number,
  publication: ProjectPublicationBindingV1,
  adapter: string,
): boolean {
  return (
    manifest.adapter === adapter &&
    sameLease(manifest.lease, lease) &&
    manifest.generation === generation &&
    samePublicationIdentity(manifestPublication(manifest), publication) &&
    manifest.manifestDigest.length > 0 &&
    new Set(manifest.ownedResourceIds).size === manifest.ownedResourceIds.length
  );
}

function exactActiveEnvelope(
  active: ProjectLifecycleActiveV1,
  _root: string,
  lease: ProjectLeaseBindingV1,
  adapter: string,
): boolean {
  const { publication, manifest, readiness } = active;
  return (
    samePublicationIdentity(publication, manifestPublication(manifest)) &&
    samePublicationIdentity(publication, readinessPublication(readiness)) &&
    manifest.adapter === adapter &&
    readiness.adapter === adapter &&
    sameLease(manifest.lease, lease) &&
    sameLease(readiness.lease, lease) &&
    manifest.generation === readiness.generation &&
    manifest.manifestDigest.length > 0 &&
    manifest.manifestDigest === readiness.manifestDigest
  );
}

// The Project Mutation Lease excludes other processes, not two structural
// facade holders inside its owner. This exact-key queue closes that remaining
// side-effect ordering domain before any adapter process can start.
const PROJECT_LIFECYCLE_TAILS = new Map<string, Promise<void>>();

export type ProjectLifecycleRecoveryMode = "passive" | "explicit-teardown";

/**
 * The kernel is the sole lifecycle policy owner. Callers supply exact authority
 * and one profile adapter; they never select freshness, rollback, or cleanup.
 */
export class ProjectLifecycleKernel {
  readonly #projectRoot: string;
  readonly #lease: ProjectLeaseBindingV1;
  readonly #verifyLease: () => Promise<void>;
  readonly #store: ProjectLifecycleStore;
  readonly #adapter: ProjectRuntimeProfileAdapter;
  readonly #serializationKey: string;
  #activeImage: ProjectLifecycleActiveV1 | undefined;
  #recordGeneration = 0;
  #recoveredUnreferencedResources = false;
  #inactiveFailure: ProjectLifecycleFailure | undefined;
  /** The record has named this lease; before that, a record of another lease is the prior run's. */
  #leaseRecorded = false;

  constructor(options: ProjectLifecycleKernelOptions) {
    this.#projectRoot = options.projectRoot;
    this.#lease = Object.freeze({ ...options.lease });
    this.#verifyLease = options.verifyLease;
    this.#store = options.store;
    this.#adapter = options.adapter;
    this.#serializationKey = [
      this.#projectRoot,
      this.#lease.socketPath,
      `${this.#lease.dev}:${this.#lease.ino}`,
      this.#lease.ownershipToken,
      this.#store.serializationKey,
    ].join("\0");
  }

  #serialized<T>(operation: () => Promise<T>): Promise<T> {
    const prior = PROJECT_LIFECYCLE_TAILS.get(this.#serializationKey) ?? Promise.resolve();
    const run = prior.then(operation, operation);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    PROJECT_LIFECYCLE_TAILS.set(this.#serializationKey, tail);
    void tail.finally(() => {
      if (PROJECT_LIFECYCLE_TAILS.get(this.#serializationKey) === tail) {
        PROJECT_LIFECYCLE_TAILS.delete(this.#serializationKey);
      }
    });
    return run;
  }

  async #write(
    current: ProjectLifecycleRecordV2 | null,
    phase: ProjectLifecyclePhaseV1,
  ): Promise<ProjectLifecycleRecordV2> {
    const next = record(this.#projectRoot, this.#lease, (current?.generation ?? 0) + 1, phase);
    if ((await this.#store.write(next, current?.generation ?? null)) !== "written") {
      throw new Error("project lifecycle generation changed");
    }
    this.#recordGeneration = next.generation;
    this.#leaseRecorded = true;
    if (phase.kind === "active") {
      this.#activeImage = phase.active;
      this.#inactiveFailure = undefined;
    } else if (phase.kind === "stopped") {
      this.#activeImage = undefined;
      this.#inactiveFailure = undefined;
    }
    return next;
  }

  async #ownedRecord(
    validatePublication = true,
    recoveryMode: ProjectLifecycleRecoveryMode = "passive",
  ): Promise<ProjectLifecycleRecordV2 | null | ProjectLifecycleFailure> {
    await this.#verifyLease();
    editStage("lifecycle-lease-verified");
    let current = await this.#store.read();
    this.#recordGeneration = current?.generation ?? 0;
    editStage("lifecycle-record-read");
    if (!this.#recoveredUnreferencedResources) {
      try {
        await this.#adapter.recoverUnreferencedResources?.(
          current === null ? [] : this.#manifests(current),
        );
        this.#recoveredUnreferencedResources = true;
      } catch (error) {
        return failure("runtime-unproved", `orphan runtime recovery failed: ${message(error)}`);
      }
    }
    if (current === null) return null;
    if (sameLease(current.lease, this.#lease)) {
      this.#leaseRecorded = true;
      return this.#recoverCurrentLease(current, validatePublication, recoveryMode);
    }

    // A new lease never adopts a process. Exact recorded resources are stopped,
    // then absence is proved before the durable epoch moves to the new owner.
    let manifests = this.#manifests(current);
    let lastAccepted = lastAcceptedFrom(current);
    try {
      if (current.phase.kind === "activating") {
        const { candidate, previousActive, previousPublication, publication } = current.phase;
        await this.#adapter.validateManifest(candidate);
        await this.#adapter.cleanupCandidate(candidate, previousActive);
        if ((await this.#adapter.observe(candidate)) !== "absent") {
          return failure("candidate-cleanup-failed", "prior-lease candidate absence is not proved");
        }
        manifests =
          previousActive === undefined
            ? Object.freeze([candidate])
            : Object.freeze([previousActive.manifest]);
        lastAccepted = previousPublication ?? previousActive?.publication ?? publication;
      }
      for (const manifest of manifests) {
        await this.#adapter.validateManifest(manifest, recoveryMode);
        await this.#adapter.stop(manifest);
        if ((await this.#adapter.observe(manifest)) !== "absent") {
          return failure("runtime-unproved", "prior-lease runtime absence is not proved");
        }
      }
    } catch (error) {
      return failure(
        "runtime-unproved",
        `prior-lease reconciliation failed: ${message(error)}`,
        false,
        undefined,
        sourceDiagnostic(error),
      );
    }
    current = await this.#write(
      current,
      Object.freeze({
        kind: "stopped" as const,
        ...(lastAccepted === undefined ? {} : { lastAccepted }),
        ...(manifests.length === 0 ? {} : { retainedManifests: manifests }),
      }),
    );
    return current;
  }

  #manifests(current: ProjectLifecycleRecordV2): readonly ProjectRuntimeManifestV1[] {
    const phase = current.phase;
    if (phase.kind === "active") {
      return Object.freeze([
        phase.active.manifest,
        ...(phase.retiring === undefined ? [] : [phase.retiring.manifest]),
      ]);
    }
    if (phase.kind === "activating") {
      return Object.freeze([
        phase.candidate,
        ...(phase.previousActive === undefined ? [] : [phase.previousActive.manifest]),
      ]);
    }
    if (phase.kind === "bootstrapping" && phase.previousActive !== undefined) {
      return Object.freeze([phase.previousActive.manifest]);
    }
    return phase.retainedManifests ?? Object.freeze([]);
  }

  async #recoverCurrentLease(
    current: ProjectLifecycleRecordV2,
    validatePublication: boolean,
    recoveryMode: ProjectLifecycleRecoveryMode,
  ): Promise<ProjectLifecycleRecordV2 | ProjectLifecycleFailure> {
    const phase = current.phase;
    if (phase.kind === "bootstrapping") {
      if (phase.previousActive !== undefined) {
        if (
          !exactActiveEnvelope(
            phase.previousActive,
            current.projectRoot,
            current.lease,
            this.#adapter.kind,
          )
        ) {
          return failure(
            "profile-evidence-invalid",
            "bootstrap prior-active evidence fields do not correspond",
          );
        }
        try {
          await this.#adapter.validateManifest(phase.previousActive.manifest);
          await this.#adapter.validateReadiness(
            phase.previousActive.manifest,
            phase.previousActive.readiness,
          );
          if (validatePublication) {
            await this.#adapter.validatePublication(
              phase.previousActive.publication,
              phase.previousActive.manifest,
              phase.previousActive.readiness,
            );
          }
          if ((await this.#adapter.observe(phase.previousActive.manifest)) !== "ready") {
            return failure(
              "runtime-unproved",
              "bootstrap recovery could not prove the prior active runtime",
            );
          }
          return this.#write(
            current,
            Object.freeze({ kind: "active" as const, active: phase.previousActive }),
          );
        } catch (error) {
          return failure(
            "runtime-unproved",
            `bootstrap prior-active recovery failed: ${message(error)}`,
          );
        }
      }
      try {
        if (!(await this.#adapter.proveCompleteAbsence())) {
          return failure(
            "freshness-unproved",
            "bootstrap recovery could not prove complete absence",
          );
        }
        return this.#write(
          current,
          Object.freeze({
            kind: "stopped" as const,
            ...(phase.previousPublication === undefined
              ? {}
              : { lastAccepted: phase.previousPublication }),
            ...(phase.retainedManifests === undefined
              ? {}
              : { retainedManifests: phase.retainedManifests }),
          }),
        );
      } catch (error) {
        return failure("freshness-unproved", `bootstrap recovery failed: ${message(error)}`);
      }
    }
    if (phase.kind === "activating") {
      if (phase.previousActive !== undefined) {
        if (
          !exactActiveEnvelope(
            phase.previousActive,
            current.projectRoot,
            current.lease,
            this.#adapter.kind,
          )
        ) {
          return failure(
            "profile-evidence-invalid",
            "activating prior-active evidence fields do not correspond",
          );
        }
        try {
          await this.#adapter.validateManifest(phase.previousActive.manifest);
          await this.#adapter.validateReadiness(
            phase.previousActive.manifest,
            phase.previousActive.readiness,
          );
          if (validatePublication) {
            await this.#adapter.validatePublication(
              phase.previousActive.publication,
              phase.previousActive.manifest,
              phase.previousActive.readiness,
            );
          }
        } catch (error) {
          return failure(
            "profile-evidence-invalid",
            `activating prior-active evidence is invalid: ${message(error)}`,
          );
        }
      }
      try {
        await this.#adapter.validateManifest(phase.candidate);
        await this.#adapter.cleanupCandidate(phase.candidate, phase.previousActive);
        if ((await this.#adapter.observe(phase.candidate)) !== "absent") {
          return failure("candidate-cleanup-failed", "interrupted candidate absence is not proved");
        }
      } catch (error) {
        return failure(
          "candidate-cleanup-failed",
          `interrupted candidate cleanup failed: ${message(error)}`,
        );
      }
      if (phase.previousActive !== undefined) {
        const prior = await this.#adapter.observe(phase.previousActive.manifest);
        if (prior === "unproved")
          return failure("runtime-unproved", "prior active runtime is unproved");
        if (prior === "ready") {
          return this.#write(
            current,
            Object.freeze({ kind: "active" as const, active: phase.previousActive }),
          );
        }
        const stopFailure = await this.#stopAbsentPrior(phase.previousActive.manifest);
        if (stopFailure !== undefined) return stopFailure;
      }
      return this.#write(
        current,
        Object.freeze({
          kind: "stopped" as const,
          ...(phase.previousPublication !== undefined
            ? { lastAccepted: phase.previousPublication }
            : phase.previousActive === undefined
              ? {}
              : { lastAccepted: phase.previousActive.publication }),
          retainedManifests: Object.freeze([phase.previousActive?.manifest ?? phase.candidate]),
        }),
      );
    }
    if (phase.kind === "active") {
      if (
        !exactActiveEnvelope(
          phase.active,
          current.projectRoot,
          current.lease,
          this.#adapter.kind,
        ) ||
        (phase.retiring !== undefined &&
          !exactActiveEnvelope(
            phase.retiring,
            current.projectRoot,
            current.lease,
            this.#adapter.kind,
          ))
      ) {
        return failure(
          "profile-evidence-invalid",
          "active runtime evidence fields do not correspond",
        );
      }
      try {
        await this.#adapter.validateManifest(phase.active.manifest, recoveryMode);
        editStage("lifecycle-manifest-validated");
        await this.#adapter.validateReadiness(phase.active.manifest, phase.active.readiness);
        if (validatePublication) {
          await this.#adapter.validatePublication(
            phase.active.publication,
            phase.active.manifest,
            phase.active.readiness,
          );
          editStage("lifecycle-publication-validated");
        }
        if (phase.retiring !== undefined) {
          await this.#adapter.validateManifest(phase.retiring.manifest);
          await this.#adapter.validateReadiness(phase.retiring.manifest, phase.retiring.readiness);
          if (validatePublication) {
            await this.#adapter.validatePublication(
              phase.retiring.publication,
              phase.retiring.manifest,
              phase.retiring.readiness,
            );
          }
        }
      } catch (error) {
        return failure(
          "profile-evidence-invalid",
          message(error),
          false,
          undefined,
          sourceDiagnostic(error),
        );
      }
      if (recoveryMode === "explicit-teardown") return current;
      const observed = await this.#adapter.observe(phase.active.manifest);
      editStage("lifecycle-observed");
      if (observed === "unproved") {
        return failure("runtime-unproved", "active runtime liveness is unproved");
      }
      if (observed === "absent") {
        try {
          const manifests = [
            phase.active.manifest,
            ...(phase.retiring === undefined ? [] : [phase.retiring.manifest]),
          ];
          for (const manifest of manifests) {
            await this.#adapter.stop(manifest);
            if ((await this.#adapter.observe(manifest)) !== "absent") {
              return failure("runtime-unproved", "active/retiring runtime absence is unproved");
            }
          }
          return this.#write(
            current,
            Object.freeze({
              kind: "stopped" as const,
              lastAccepted: phase.active.publication,
              retainedManifests: Object.freeze(manifests),
            }),
          );
        } catch (error) {
          return failure(
            "runtime-unproved",
            `active/retiring runtime reconciliation failed: ${message(error)}`,
          );
        }
      }
      try {
        await this.#adapter.acceptCandidate?.(phase.active.manifest);
      } catch (error) {
        return failure(
          "candidate-cleanup-failed",
          `accepted candidate cleanup failed: ${message(error)}`,
          true,
        );
      }
      if (phase.retiring !== undefined) {
        try {
          await this.#adapter.stop(phase.retiring.manifest);
          if ((await this.#adapter.observe(phase.retiring.manifest)) !== "absent") {
            return failure("runtime-unproved", "retiring runtime absence is not proved", true);
          }
          return this.#write(
            current,
            Object.freeze({ kind: "active" as const, active: phase.active }),
          );
        } catch (error) {
          return failure(
            "runtime-unproved",
            `retiring runtime cleanup failed: ${message(error)}`,
            true,
          );
        }
      }
    }
    return current;
  }

  /**
   * A failed candidate's prior runtime was observed absent: nothing serves it any more. Stop its
   * manifest, which removes the files it still owns, before the record names it as retained. An
   * active runtime found absent is handled the same way.
   */
  async #stopAbsentPrior(
    manifest: ProjectRuntimeManifestV1,
  ): Promise<ProjectLifecycleFailure | undefined> {
    try {
      await this.#adapter.stop(manifest);
      if ((await this.#adapter.observe(manifest)) === "absent") return undefined;
      return failure("runtime-unproved", "absent prior runtime remains observable after its stop");
    } catch (error) {
      return failure("runtime-unproved", `absent prior runtime cleanup failed: ${message(error)}`);
    }
  }

  inspect(): Promise<ProjectLifecycleInspectResult> {
    if (this.#inactiveFailure !== undefined) return Promise.resolve(this.#inactiveFailure);
    if (this.#activeImage !== undefined)
      return Promise.resolve(
        Object.freeze({
          ok: true as const,
          status: "active" as const,
          generation: this.#recordGeneration,
          active: this.#activeImage,
        }),
      );
    return this.#serialized(async () => {
      try {
        const current = await this.#ownedRecord();
        if (current === null) {
          if (!(await this.#adapter.proveCompleteAbsence())) {
            return failure("freshness-unproved", "recordless runtime absence is not complete");
          }
          return Object.freeze({ ok: true as const, status: "absent" as const, generation: 0 });
        }
        if ("ok" in current) return current;
        if (current.phase.kind === "active") {
          this.#activeImage = current.phase.active;
          return Object.freeze({
            ok: true as const,
            status: "active" as const,
            generation: current.generation,
            active: current.phase.active,
          });
        }
        return Object.freeze({
          ok: true as const,
          status: "stopped" as const,
          generation: current.generation,
        });
      } catch (error) {
        return failure("record-conflict", message(error));
      }
    });
  }

  /** Read current lifecycle evidence without waiting for a reconciliation or changing it. */
  async inspectSnapshot(): Promise<ProjectLifecycleInspectResult> {
    if (this.#inactiveFailure !== undefined) return this.#inactiveFailure;
    if (this.#activeImage !== undefined)
      return Object.freeze({
        ok: true as const,
        status: "active" as const,
        generation: this.#recordGeneration,
        active: this.#activeImage,
      });
    try {
      await this.#verifyLease();
      const current = await this.#store.read();
      if (current === null) {
        if (!(await this.#adapter.proveCompleteAbsence())) {
          return failure("freshness-unproved", "recordless runtime absence is not complete");
        }
        return Object.freeze({ ok: true as const, status: "absent" as const, generation: 0 });
      }
      if (!sameLease(current.lease, this.#lease)) {
        if (this.#leaseRecorded) {
          return failure("lease-mismatch", "lifecycle record differs from the live project lease");
        }
        // The prior run's record, which the first lifecycle operation of this lease takes over
        // (`#ownedRecord`); a start that holds serving runs none. It reads as the stopped state that
        // takeover records once every runtime it names is absent.
        for (const manifest of this.#manifests(current)) {
          if ((await this.#adapter.observe(manifest)) !== "absent") {
            return failure("runtime-unproved", "prior-lease runtime not proved absent");
          }
        }
        return Object.freeze({
          ok: true as const,
          status: "stopped" as const,
          generation: current.generation,
        });
      }
      this.#leaseRecorded = true;
      const active = activeFrom(current);
      if (active === undefined) {
        return Object.freeze({
          ok: true as const,
          status: "stopped" as const,
          generation: current.generation,
        });
      }
      if (
        !exactActiveEnvelope(active, this.#projectRoot, this.#lease, this.#adapter.kind) ||
        (await this.#adapter.observe(active.manifest)) !== "ready"
      ) {
        return failure(
          "runtime-unproved",
          "current lifecycle snapshot does not prove an active runtime",
        );
      }
      return Object.freeze({
        ok: true as const,
        status: "active" as const,
        generation: current.generation,
        active,
      });
    } catch (error) {
      return failure("record-conflict", message(error));
    }
  }

  /**
   * The current in-memory image, or the recorded identity before this owner has activated one.
   * A known stop failure never falls back to a stale durable active record.
   */
  readActiveRecord(): Promise<ProjectLifecycleActiveV1 | undefined> {
    if (this.#inactiveFailure !== undefined) return Promise.resolve(undefined);
    if (this.#activeImage !== undefined) return Promise.resolve(this.#activeImage);
    return this.#serialized(async () => {
      if (this.#inactiveFailure !== undefined) return undefined;
      if (this.#activeImage !== undefined) return this.#activeImage;
      await this.#verifyLease();
      const current = await this.#store.read();
      if (
        current === null ||
        current.phase.kind !== "active" ||
        !sameLease(current.lease, this.#lease)
      ) {
        return undefined;
      }
      const active = current.phase.active;
      return exactActiveEnvelope(active, this.#projectRoot, this.#lease, this.#adapter.kind)
        ? active
        : undefined;
    });
  }

  /** Re-prove one active identity without entering the lifecycle mutation queue. */
  async observeActive(active: ProjectLifecycleActiveV1): Promise<ProjectRuntimeObservation> {
    if (!exactActiveEnvelope(active, this.#projectRoot, this.#lease, this.#adapter.kind)) {
      return "unproved";
    }
    try {
      return await this.#adapter.observe(active.manifest);
    } catch {
      return "unproved";
    }
  }

  /**
   * Hold the lifecycle's existing control-plane fence across a database
   * cleanup eligibility check and its transaction. This path deliberately
   * does not call lifecycle recovery: cleanup requires a selected active
   * host and must never start, stop, drain, or retire a process. A
   * retained retiring predecessor that is still ready is reported to the
   * cleanup owner so its exact admitted shape can make the preview ineligible
   * without hiding the plan or changing lifecycle state. Proved absence means
   * that predecessor is already drained and is therefore omitted.
   */
  withDatabaseCleanup<T>(
    operation: (evidence: ProjectDatabaseCleanupLifecycleEvidenceV1) => Promise<T>,
  ): Promise<T | ProjectLifecycleFailure> {
    return this.#serialized(async () => {
      let evidence: ProjectDatabaseCleanupLifecycleEvidenceV1;
      try {
        await this.#verifyLease();
        const current = await this.#store.read();
        if (current === null) {
          return failure(
            "runtime-unproved",
            "database cleanup requires one active application runtime",
          );
        }
        if (!sameLease(current.lease, this.#lease)) {
          return failure(
            "lease-mismatch",
            "database cleanup lifecycle record differs from the live project lease",
          );
        }
        if (current.phase.kind !== "active") {
          return failure("runtime-unproved", "database cleanup requires an active runtime");
        }
        const active = current.phase.active;
        const retiring = current.phase.retiring;
        if (!exactActiveEnvelope(active, this.#projectRoot, this.#lease, this.#adapter.kind)) {
          return failure(
            "profile-evidence-invalid",
            "database cleanup active evidence fields do not correspond",
          );
        }
        await this.#adapter.validateManifest(active.manifest);
        await this.#adapter.validateReadiness(active.manifest, active.readiness);
        await this.#adapter.validatePublication(
          active.publication,
          active.manifest,
          active.readiness,
        );
        if ((await this.#adapter.observe(active.manifest)) !== "ready") {
          return failure(
            "runtime-unproved",
            "database cleanup could not prove the exact active runtime ready",
          );
        }
        let liveRetiring: ProjectLifecycleActiveV1 | undefined;
        if (retiring !== undefined) {
          if (!exactActiveEnvelope(retiring, this.#projectRoot, this.#lease, this.#adapter.kind)) {
            return failure(
              "profile-evidence-invalid",
              "database cleanup retiring evidence fields do not correspond",
            );
          }
          await this.#adapter.validateManifest(retiring.manifest);
          await this.#adapter.validateReadiness(retiring.manifest, retiring.readiness);
          await this.#adapter.validatePublication(
            retiring.publication,
            retiring.manifest,
            retiring.readiness,
          );
          const observation = await this.#adapter.observe(retiring.manifest);
          if (observation === "unproved") {
            return failure(
              "runtime-unproved",
              "database cleanup could not prove the retiring runtime state",
            );
          }
          if (observation === "ready") liveRetiring = retiring;
        }
        evidence = Object.freeze({
          active,
          ...(liveRetiring === undefined ? {} : { retiring: liveRetiring }),
        });
      } catch (error) {
        return failure(
          "runtime-unproved",
          `database cleanup lifecycle fence failed: ${message(error)}`,
        );
      }
      return operation(evidence);
    });
  }

  reconcileAccepted(
    publication: ProjectPublicationBindingV1,
    transitionObserver?: ProjectLifecycleTransitionObserver,
    deferRecords = false,
    /** Awaited before the first record that names `publication` (a launch's). */
    beforeRecords?: () => Promise<void>,
  ): Promise<ProjectLifecycleReconcileResult> {
    editStage("reconcile-requested");
    return this.#serialized(async () => {
      editStage("reconcile-started");
      let current: ProjectLifecycleRecordV2 | null;
      const writeObserved = async (
        basis: ProjectLifecycleRecordV2 | null,
        phase: ProjectLifecyclePhaseV1,
      ): Promise<ProjectLifecycleRecordV2> => {
        transitionObserver?.clear();
        const next = await this.#write(basis, phase);
        if (transitionObserver !== undefined) {
          const active = activeFrom(next);
          await transitionObserver.publish(
            active === undefined
              ? Object.freeze({
                  ok: true as const,
                  status: "stopped" as const,
                  generation: next.generation,
                })
              : Object.freeze({
                  ok: true as const,
                  status: "active" as const,
                  generation: next.generation,
                  active,
                }),
          );
        }
        return next;
      };
      try {
        const resident = this.#activeImage;
        const owned = resident === undefined ? await this.#ownedRecord() : await this.#store.read();
        if (owned !== null && "ok" in owned) return owned;
        current = owned;
        this.#recordGeneration = current?.generation ?? 0;
        if (
          !deferRecords &&
          current?.phase.kind === "active" &&
          samePublicationIdentity((resident ?? current.phase.active).publication, publication)
        ) {
          return Object.freeze({
            ok: true as const,
            kind: "idempotent" as const,
            generation: current.generation,
            active: resident ?? current.phase.active,
            retirementPending: current.phase.retiring !== undefined,
          });
        }
        const previousActive = resident ?? (current === null ? undefined : activeFrom(current));
        const previousPublication =
          resident?.publication ?? (current === null ? undefined : lastAcceptedFrom(current));
        const predecessorPublication =
          previousActive?.publication ??
          (previousPublication !== undefined &&
          !samePublicationIdentity(previousPublication, publication)
            ? previousPublication
            : undefined);
        const retainedManifests =
          current?.phase.kind === "stopped" ? current.phase.retainedManifests : undefined;
        if (current === null && !(await this.#adapter.proveCompleteAbsence())) {
          return failure(
            "freshness-unproved",
            "first activation requires complete owned-resource absence",
          );
        }
        const candidateGeneration =
          Math.max(current?.generation ?? 0, resident?.manifest.generation ?? 0) + 1;
        const recordBootstrap = async (): Promise<void> => {
          current = await writeObserved(
            current,
            Object.freeze({
              kind: "bootstrapping" as const,
              candidateGeneration,
              publication,
              ...(previousActive === undefined ? {} : { previousActive }),
              ...(previousActive !== undefined || previousPublication === undefined
                ? {}
                : { previousPublication }),
              ...(previousActive !== undefined || retainedManifests === undefined
                ? {}
                : { retainedManifests }),
            }),
          );
        };
        if (resident === undefined) {
          await beforeRecords?.();
          await recordBootstrap();
        }
        let manifest: ProjectRuntimeManifestV1;
        try {
          manifest = await this.#adapter.prepareCandidate({
            projectRoot: this.#projectRoot,
            lease: this.#lease,
            generation: candidateGeneration,
            publication,
            ...(previousActive === undefined ? {} : { previousActive }),
            ...(predecessorPublication === undefined
              ? {}
              : {
                  previousPublication: predecessorPublication,
                }),
          });
          if (
            !exactEnvelope(
              manifest,
              this.#projectRoot,
              this.#lease,
              candidateGeneration,
              publication,
              this.#adapter.kind,
            )
          )
            throw new Error("candidate manifest envelope differs from lifecycle authority");
          await this.#adapter.validateManifest(manifest);
          editStage("candidate-prepared");
        } catch (error) {
          await writeObserved(
            current,
            previousActive === undefined
              ? Object.freeze({
                  kind: "stopped" as const,
                  ...(previousPublication === undefined
                    ? {}
                    : { lastAccepted: previousPublication }),
                  ...(retainedManifests === undefined ? {} : { retainedManifests }),
                })
              : Object.freeze({ kind: "active" as const, active: previousActive }),
          );
          return failure(
            "profile-evidence-invalid",
            `candidate preparation failed: ${message(error)}`,
            previousActive !== undefined,
            undefined,
            sourceDiagnostic(error),
          );
        }
        const live =
          previousActive !== undefined &&
          "token" in manifest &&
          typeof manifest.token === "string" &&
          manifest.token.length > 0 &&
          "token" in previousActive.manifest &&
          manifest.token === previousActive.manifest.token;
        if (!live && resident !== undefined) {
          await beforeRecords?.();
          await recordBootstrap();
        }
        if (!live)
          current = await writeObserved(
            current,
            Object.freeze({
              kind: "activating" as const,
              candidate: manifest,
              publication,
              ...(previousActive === undefined ? {} : { previousActive }),
              ...(previousActive !== undefined || previousPublication === undefined
                ? {}
                : { previousPublication }),
            }),
          );
        let readiness: ProjectReadinessReceiptV1;
        editStage("activating-recorded");
        try {
          readiness = await this.#adapter.startAndProveReady(
            manifest,
            publication,
            predecessorPublication,
            previousActive,
          );
          if (!live) await this.#adapter.validateReadiness(manifest, readiness);
        } catch (error) {
          try {
            await this.#adapter.cleanupCandidate(manifest, previousActive);
            if ((await this.#adapter.observe(manifest)) !== "absent")
              throw new Error("candidate remains observable");
          } catch (cleanupError) {
            return failure(
              "candidate-cleanup-failed",
              `candidate failed (${message(error)}); cleanup failed (${message(cleanupError)})`,
              previousActive !== undefined,
            );
          }
          let retained = false;
          if (previousActive !== undefined) {
            const priorObservation = await this.#adapter.observe(previousActive.manifest);
            retained = priorObservation === "ready";
            if (priorObservation === "unproved") {
              return failure(
                "runtime-unproved",
                "candidate was removed but the prior active runtime is unproved",
              );
            }
            if (!retained) {
              const stopFailure = await this.#stopAbsentPrior(previousActive.manifest);
              if (stopFailure !== undefined) return stopFailure;
            }
          }
          await writeObserved(
            current,
            retained && previousActive !== undefined
              ? Object.freeze({ kind: "active" as const, active: previousActive })
              : Object.freeze({
                  kind: "stopped" as const,
                  ...(previousPublication !== undefined
                    ? { lastAccepted: previousPublication }
                    : previousActive === undefined
                      ? {}
                      : { lastAccepted: previousActive.publication }),
                  retainedManifests: Object.freeze([previousActive?.manifest ?? manifest]),
                }),
          );
          // A retained prior whose database moved to the candidate's shape serves, but cannot write
          // what changed: the failure says so and names the retry instead of reporting it intact.
          const superseded = retained && shapeActivated(error);
          return failure(
            superseded ? "candidate-failed-after-shape-activation" : "candidate-failed",
            message(error),
            retained,
            candidateDisposition(error),
            sourceDiagnostic(error),
            superseded ? publication.acceptedVersionId : undefined,
          );
        }
        const active = Object.freeze({ publication, manifest, readiness });
        // The reply, including a reply later found stale, owns the host's current image.
        this.#activeImage = active;
        this.#inactiveFailure = undefined;
        let persisted = false;
        let retired = previousActive === undefined;
        const persist = async (): Promise<void> => {
          if (persisted) return;
          if (this.#activeImage !== active)
            throw new Error("activation image changed before its durable tail");
          current = await (deferRecords ? this.#write.bind(this) : writeObserved)(
            current,
            Object.freeze({
              kind: "active" as const,
              active,
              ...(previousActive === undefined ? {} : { retiring: previousActive }),
            }),
          );
          persisted = true;
          await this.#adapter.acceptCandidate?.(manifest);
        };
        const retire = async (): Promise<void> => {
          if (retired) return;
          await this.#adapter.stop(previousActive!.manifest);
          retired = true;
        };
        const waitForActivationRow = async (): Promise<void> => {
          await this.#adapter.waitForActivationRow?.(manifest);
        };
        const tail: ProjectLifecycleDeliveryTail = Object.freeze({
          persist: () => this.#serialized(persist),
          retire: () => this.#serialized(retire),
          waitForActivationRow,
        });
        if (!deferRecords) {
          // Reconciliation already owns the kernel lock; only the exported tail re-enters it.
          await persist();
          await retire();
          await waitForActivationRow();
        }
        return Object.freeze({
          ok: true as const,
          kind: "active" as const,
          generation: current?.generation ?? candidateGeneration,
          active,
          retirementPending: !retired,
          ...(deferRecords ? { tail } : {}),
        });
      } catch (error) {
        return failure("record-conflict", message(error));
      }
    });
  }

  stop(): Promise<ProjectLifecycleStopResult> {
    return this.#serialized(async () => {
      try {
        const resident = this.#activeImage;
        const owned =
          resident === undefined && this.#inactiveFailure === undefined
            ? await this.#ownedRecord(false, "explicit-teardown")
            : await this.#store.read();
        if (owned === null)
          return Object.freeze({ ok: true as const, kind: "idempotent" as const, generation: 0 });
        if ("ok" in owned) return owned;
        if (owned.phase.kind === "stopped" && resident === undefined) {
          return Object.freeze({
            ok: true as const,
            kind: "idempotent" as const,
            generation: owned.generation,
          });
        }
        const manifests = [
          ...new Map(
            [
              ...this.#manifests(owned),
              ...(this.#activeImage === undefined ? [] : [this.#activeImage.manifest]),
            ].map((manifest) => [manifest.manifestDigest, manifest]),
          ).values(),
        ];
        this.#activeImage = undefined;
        this.#inactiveFailure = failure("runtime-unproved", "runtime stop has not durably settled");
        for (const manifest of manifests) {
          await this.#adapter.stop(manifest);
          if ((await this.#adapter.observe(manifest)) !== "absent") {
            return failure("runtime-unproved", "stop did not prove exact runtime absence");
          }
        }
        const next = await this.#write(
          owned,
          Object.freeze({
            kind: "stopped" as const,
            ...(lastAcceptedFrom(owned) === undefined
              ? {}
              : { lastAccepted: lastAcceptedFrom(owned) }),
            ...(manifests.length === 0 ? {} : { retainedManifests: manifests }),
          }),
        );
        return Object.freeze({
          ok: true as const,
          kind: "stopped" as const,
          generation: next.generation,
        });
      } catch (error) {
        return failure("runtime-unproved", message(error));
      }
    });
  }
}
