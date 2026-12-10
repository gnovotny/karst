import type {
  AcceptedProjectHistoryReadOnlyLoadedRevision,
  AcceptedProjectHistoryReadOnlySelector,
} from "@karst/authoring/accepted-project-history";
import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import {
  acceptedServerArtifactPieceSource,
  decodeAcceptedServerArtifact,
  InterpretedClosureMissingError,
  storedServerRecordOf,
  type IssuedServerRecord,
  type VersionArtifact,
} from "@karst/app-host/publication";

export type AcceptedHistorySelector = AcceptedProjectHistoryReadOnlySelector;

export interface AcceptedHistoryActivationRow {
  readonly v: string;
  readonly acceptedHead: AcceptedHistorySelector["head"];
  readonly acceptedRevisionId: AcceptedHistorySelector["acceptedRevisionId"];
  readonly acceptedRecordId: AcceptedHistorySelector["acceptedRecordId"];
}

/** Activations of one tenant and accepted-history lineage. */
export interface AcceptedHistoryActivationReadPort {
  /** The latest activation of `version` in activation order. */
  readonly forVersion: (
    version: string,
  ) => Promise<AcceptedHistoryActivationRow | null | undefined>;
}

/**
 * Request replay: a request record names the version that served it, and the
 * activation is selected by that version, never by a substrate position.
 */
export interface AcceptedHistoryRequestReadPort extends AcceptedHistoryActivationReadPort {
  /** The `v` of the tenant's request record `requestId`; absent when there is none. */
  readonly servingVersionOf: (requestId: string) => Promise<string | null | undefined>;
}

export type AcceptedHistoryLoadedRevision = AcceptedProjectHistoryReadOnlyLoadedRevision;
export type AcceptedHistoryRecord = AcceptedHistoryLoadedRevision["accepted"];
type AcceptedHistoryMaterial = AcceptedHistoryLoadedRevision["material"];
export type AcceptedHistoryArtifact = Readonly<{
  readonly id: string;
  readonly bytes: Uint8Array;
}>;
export type AcceptedHistoryCompleteMaterial = AcceptedHistoryMaterial &
  Readonly<{ readonly artifacts: readonly AcceptedHistoryArtifact[] }>;

/** Replay receives verified accepted material without durability or WAL authority. */
export interface AcceptedHistoryReadPort {
  readonly loadAcceptedRevisionMaterial: (
    selector: Pick<AcceptedHistorySelector, "acceptedRevisionId" | "acceptedRecordId">,
  ) => Promise<AcceptedHistoryLoadedRevision>;
}

export interface AcceptedHistoryVerificationDeps {
  readonly tenantId: string;
  readonly history: AcceptedHistoryReadPort;
  readonly activations: AcceptedHistoryActivationReadPort;
}

export interface ResolvedAcceptedHistory {
  readonly selector: AcceptedHistorySelector;
  readonly accepted: AcceptedHistoryRecord;
  readonly complete: AcceptedHistoryCompleteMaterial;
  readonly activation?: AcceptedHistoryActivationRow;
}

export interface ResolvedAcceptedActivationHistory extends ResolvedAcceptedHistory {
  readonly activation: AcceptedHistoryActivationRow;
}

export interface ResolvedAcceptedReplayArtifact extends ResolvedAcceptedActivationHistory {
  readonly v: string;
  readonly artifact: VersionArtifact;
  /** The image's server NF record as accepted history recorded it. */
  readonly serverRecord?: IssuedServerRecord;
}

export type AcceptedHistoryResolutionReason =
  | "invalid-selector"
  | "selector-not-found"
  | "selector-mismatch"
  | "missing-object";

export interface AcceptedHistoryResolutionRepair {
  readonly id: string;
  readonly params: Readonly<Record<string, unknown>>;
}

interface PreservedAcceptedHistoryDiagnostic {
  readonly code: "KST_HISTORY_INTEGRITY_FAILED";
  readonly fault: "user" | "system";
  readonly repair: AcceptedHistoryResolutionRepair;
}

export class AcceptedHistoryResolutionError extends Error {
  readonly fault: "user" | "system";
  readonly code:
    | "KST_HISTORY_INTEGRITY_FAILED"
    | "KST_REPLAY_SELECTOR_NOT_FOUND"
    | "KST_REPLAY_SELECTOR_MISMATCH";
  readonly repair: AcceptedHistoryResolutionRepair | null;

  constructor(
    readonly reason: AcceptedHistoryResolutionReason,
    detail: string,
    diagnostic?: PreservedAcceptedHistoryDiagnostic,
  ) {
    super(`accepted-history resolution ${reason}: ${detail}`);
    this.name = "AcceptedHistoryResolutionError";
    this.code =
      diagnostic?.code ??
      (reason === "selector-not-found"
        ? "KST_REPLAY_SELECTOR_NOT_FOUND"
        : "KST_REPLAY_SELECTOR_MISMATCH");
    this.fault = diagnostic?.fault ?? (reason === "selector-not-found" ? "user" : "system");
    this.repair = diagnostic?.repair ?? null;
  }
}

function ownText(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new AcceptedHistoryResolutionError("invalid-selector", `${name} must be non-empty`);
  }
  return value;
}

function ownCanonicalId<P extends string>(
  value: unknown,
  prefix: P,
  name: string,
): `${P}${string}` {
  const text = ownText(value, name);
  if (!isCanonicalId(prefix, text)) {
    throw new AcceptedHistoryResolutionError(
      "invalid-selector",
      `${name} must be a canonical ${prefix} identity`,
    );
  }
  return text as `${P}${string}`;
}

function ownHead(value: unknown): AcceptedHistorySelector["head"] {
  if (typeof value !== "object" || value === null) {
    throw new AcceptedHistoryResolutionError("invalid-selector", "head must be an object");
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(",") !== "projectId,seq,sessionId,walEpoch") {
    throw new AcceptedHistoryResolutionError("invalid-selector", "head has unexpected fields");
  }
  if (!Number.isSafeInteger(record.seq) || (record.seq as number) < 0) {
    throw new AcceptedHistoryResolutionError(
      "invalid-selector",
      "head.seq must be a non-negative integer",
    );
  }
  return Object.freeze({
    sessionId: ownText(record.sessionId, "head.sessionId"),
    walEpoch: ownText(record.walEpoch, "head.walEpoch"),
    seq: record.seq as number,
    projectId: ownCanonicalId(record.projectId, "npr2_b3:", "head.projectId"),
  });
}

function ownSelector(value: AcceptedHistorySelector): AcceptedHistorySelector {
  if (typeof value !== "object" || value === null) {
    throw new AcceptedHistoryResolutionError("invalid-selector", "selector must be an object");
  }
  if (
    Object.keys(value as object)
      .sort()
      .join(",") !== "acceptedRecordId,acceptedRevisionId,head"
  ) {
    throw new AcceptedHistoryResolutionError("invalid-selector", "selector has unexpected fields");
  }
  return Object.freeze({
    head: ownHead(value.head),
    acceptedRevisionId: ownCanonicalId(value.acceptedRevisionId, "apr2_b3:", "acceptedRevisionId"),
    acceptedRecordId: ownCanonicalId(value.acceptedRecordId, "aprr3_b3:", "acceptedRecordId"),
  });
}

function sameHead(
  left: AcceptedHistorySelector["head"],
  right: AcceptedHistorySelector["head"],
): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.walEpoch === right.walEpoch &&
    left.seq === right.seq &&
    left.projectId === right.projectId
  );
}

function sameSelector(left: AcceptedHistorySelector, right: AcceptedHistorySelector): boolean {
  return (
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId &&
    sameHead(left.head, right.head)
  );
}

function selectorFromActivation(value: AcceptedHistoryActivationRow): AcceptedHistorySelector {
  if (typeof value !== "object" || value === null) {
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      "activation row is not an object",
    );
  }
  const record = value as unknown as Record<string, unknown>;
  if (
    Object.keys(record).sort().join(",") !== "acceptedHead,acceptedRecordId,acceptedRevisionId,v"
  ) {
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      "activation row has unexpected fields",
    );
  }
  ownText(record.v, "activation.v");
  return ownSelector({
    head: record.acceptedHead as AcceptedHistorySelector["head"],
    acceptedRevisionId: record.acceptedRevisionId as AcceptedHistorySelector["acceptedRevisionId"],
    acceptedRecordId: record.acceptedRecordId as AcceptedHistorySelector["acceptedRecordId"],
  });
}

function publicIntegrityReason(error: object): unknown {
  if ("reason" in error) {
    return (error as { readonly reason: unknown }).reason;
  }
  if ("repair" in error) {
    const repair = (error as { readonly repair: unknown }).repair;
    if (typeof repair === "object" && repair !== null && "params" in repair) {
      const params = (repair as { readonly params: unknown }).params;
      if (typeof params === "object" && params !== null && "reason" in params) {
        return (params as { readonly reason: unknown }).reason;
      }
    }
  }
  return undefined;
}

function preservedIntegrityDiagnostic(
  error: object,
  reason: unknown,
): PreservedAcceptedHistoryDiagnostic {
  const fault =
    "fault" in error && (error as { readonly fault: unknown }).fault === "user"
      ? ("user" as const)
      : ("system" as const);
  const repair = "repair" in error ? (error as { readonly repair: unknown }).repair : undefined;
  if (
    typeof repair === "object" &&
    repair !== null &&
    "id" in repair &&
    typeof (repair as { readonly id: unknown }).id === "string" &&
    "params" in repair &&
    typeof (repair as { readonly params: unknown }).params === "object" &&
    (repair as { readonly params: unknown }).params !== null
  ) {
    return Object.freeze({
      code: "KST_HISTORY_INTEGRITY_FAILED" as const,
      fault,
      repair: Object.freeze({
        id: (repair as { readonly id: string }).id,
        params: Object.freeze({
          ...(repair as { readonly params: Readonly<Record<string, unknown>> }).params,
        }),
      }),
    });
  }
  return Object.freeze({
    code: "KST_HISTORY_INTEGRITY_FAILED" as const,
    fault,
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ component: "accepted-history-integrity", reason }),
    }),
  });
}

function ownComplete(
  loaded: AcceptedHistoryLoadedRevision,
  accepted: AcceptedHistoryRecord,
): AcceptedHistoryCompleteMaterial {
  if (
    typeof loaded.material !== "object" ||
    loaded.material === null ||
    !Array.isArray(loaded.material.sidecars)
  ) {
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      "history returned no verified accepted material",
    );
  }
  const intent = loaded.material.deliveryIntent;
  if (
    (accepted.deliveryIntentId === undefined) !== (intent === undefined) ||
    (intent !== undefined &&
      (accepted.deliveryIntentId !== intent.intentId ||
        !sameHead(accepted.head, intent.head) ||
        accepted.sourceManifestId !== intent.sourceManifestId ||
        accepted.projectAssetManifestId !== intent.projectAssetManifestId ||
        accepted.normalizedProjectRevisionId !== intent.normalizedProjectRevisionId))
  ) {
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      "history delivery material does not bind the accepted record",
    );
  }
  const artifacts = loaded.material.sidecars
    .filter((sidecar) => sidecar.kind === "artifact")
    .map((sidecar, index) => {
      if (
        typeof sidecar.id !== "string" ||
        sidecar.id.length === 0 ||
        !(sidecar.bytes instanceof Uint8Array)
      ) {
        throw new AcceptedHistoryResolutionError(
          "selector-mismatch",
          `history returned an invalid artifact sidecar at ${index}`,
        );
      }
      return Object.freeze({ id: sidecar.id, bytes: sidecar.bytes });
    });
  return Object.freeze({
    ...loaded.material,
    artifacts: Object.freeze(artifacts),
  });
}

export async function resolveAcceptedHistory(
  history: AcceptedHistoryReadPort,
  requestedSelector: AcceptedHistorySelector,
): Promise<ResolvedAcceptedHistory> {
  const selector = ownSelector(requestedSelector);
  let loaded: AcceptedHistoryLoadedRevision;
  try {
    loaded = await history.loadAcceptedRevisionMaterial({
      acceptedRevisionId: selector.acceptedRevisionId,
      acceptedRecordId: selector.acceptedRecordId,
    });
  } catch (error) {
    if (error instanceof AcceptedHistoryResolutionError) throw error;
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { readonly code: unknown }).code === "KST_HISTORY_INTEGRITY_FAILED"
    ) {
      const reason = publicIntegrityReason(error);
      throw new AcceptedHistoryResolutionError(
        reason === "missing-closure" || reason === "history-gap"
          ? "missing-object"
          : "selector-mismatch",
        error instanceof Error
          ? error.message
          : "retained accepted material failed integrity verification",
        preservedIntegrityDiagnostic(error, reason),
      );
    }
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      error instanceof Error ? error.message : "accepted history lookup failed",
    );
  }
  if (
    typeof loaded !== "object" ||
    loaded === null ||
    typeof loaded.accepted !== "object" ||
    loaded.accepted === null ||
    loaded.accepted.revision !== 3
  ) {
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      "history returned no final accepted revision",
    );
  }
  const accepted = loaded.accepted;
  const loadedSelector = ownSelector({
    head: accepted.head,
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  if (!sameSelector(selector, loadedSelector)) {
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      "history returned a different accepted occurrence or record",
    );
  }
  return Object.freeze({
    selector,
    accepted,
    complete: ownComplete(loaded, accepted),
  });
}

async function lookup<T>(read: () => Promise<T>, what: string): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      error instanceof Error ? error.message : `${what} lookup failed`,
    );
  }
}

async function activationForVersion(
  activations: AcceptedHistoryActivationReadPort,
  version: string,
): Promise<AcceptedHistoryActivationRow> {
  const activation = await lookup(() => activations.forVersion(version), "activation");
  if (activation === null || activation === undefined || activation.v !== version) {
    throw new AcceptedHistoryResolutionError(
      "selector-not-found",
      `no accepted activation for version ${version}`,
    );
  }
  return activation;
}

/**
 * Resolve the accepted occurrence a request served under: the activation of
 * the version its request record names. Activations of one version share its
 * server artifact and shapes; the latest of them is reported, which need not be
 * the occurrence live when the request was served.
 */
export async function resolveAcceptedHistoryForRequest(
  history: AcceptedHistoryReadPort,
  activations: AcceptedHistoryRequestReadPort,
  requestId: string,
): Promise<ResolvedAcceptedActivationHistory> {
  const request = ownText(requestId, "requestId");
  const version = await lookup(() => activations.servingVersionOf(request), "request record");
  if (version === null || version === undefined) {
    throw new AcceptedHistoryResolutionError("selector-not-found", `no request record ${request}`);
  }
  return resolveAcceptedHistoryForActivation(
    history,
    await activationForVersion(activations, ownText(version, "request record v")),
  );
}

export async function resolveAcceptedHistoryForActivation(
  history: AcceptedHistoryReadPort,
  activation: AcceptedHistoryActivationRow,
): Promise<ResolvedAcceptedActivationHistory> {
  const resolved = await resolveAcceptedHistory(history, selectorFromActivation(activation));
  return Object.freeze({
    ...resolved,
    activation: Object.freeze({
      ...activation,
      acceptedHead: resolved.selector.head,
    }),
  });
}

function requireReplayArtifact(
  resolved: ResolvedAcceptedActivationHistory,
): ResolvedAcceptedReplayArtifact {
  const selectedVersion = ownText(resolved.activation.v, "activation.v");
  const intent = resolved.complete.deliveryIntent;
  if (intent === undefined) {
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      `accepted activation ${selectedVersion} has no delivery intent`,
    );
  }
  const retained = resolved.complete.artifacts.find(
    (candidate) => candidate.id === intent.serverArtifactId,
  );
  if (retained === undefined) {
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      `delivery server artifact ${intent.serverArtifactId} is not retained`,
    );
  }
  // Bytes equal to the accepted id decode to the artifact admitted when they were encoded.
  if (hashCanonicalId("b3:", retained.bytes) !== intent.serverArtifactId) {
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      "retained server artifact bytes do not match delivery intent identity",
    );
  }
  let artifact: VersionArtifact;
  try {
    artifact = decodeAcceptedServerArtifact(
      retained.bytes,
      acceptedServerArtifactPieceSource(resolved.complete.artifacts),
    );
  } catch (error) {
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      error instanceof Error ? error.message : "server artifact is not decodable",
    );
  }
  if (artifact.v !== selectedVersion) {
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      `activation version ${selectedVersion} does not match retained server artifact ${artifact.v}`,
    );
  }
  const recordId = artifact.serverRecordId;
  if (recordId === undefined) return Object.freeze({ ...resolved, v: selectedVersion, artifact });
  if (intent.interpreted?.serverRecordId !== recordId) {
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      `delivery intent does not carry the server artifact's NF record ${recordId}`,
    );
  }
  // The intent's record and unit ids are required artifacts of the accepted revision, so the
  // loaded material holds them. History verified that material against its committed ids when it
  // loaded it; `storedServerRecordOf` relies on that and checks no ids.
  const artifacts = new Map(
    resolved.complete.artifacts.map((candidate) => [candidate.id, candidate.bytes]),
  );
  let serverRecord: IssuedServerRecord;
  try {
    serverRecord = storedServerRecordOf(recordId, (id) => artifacts.get(id));
  } catch (error) {
    if (error instanceof InterpretedClosureMissingError) {
      throw new AcceptedHistoryResolutionError(
        "missing-object",
        error.message,
        preservedIntegrityDiagnostic(error, "missing-closure"),
      );
    }
    throw new AcceptedHistoryResolutionError(
      "selector-mismatch",
      error instanceof Error ? error.message : "server NF record is not decodable",
    );
  }
  return Object.freeze({ ...resolved, v: selectedVersion, artifact, serverRecord });
}

export async function resolveAcceptedHistoryForVersion(
  history: AcceptedHistoryReadPort,
  activations: AcceptedHistoryActivationReadPort,
  version: string,
): Promise<ResolvedAcceptedReplayArtifact> {
  return requireReplayArtifact(
    await resolveAcceptedHistoryForActivation(
      history,
      await activationForVersion(activations, ownText(version, "version")),
    ),
  );
}

export interface AcceptedHistoryResolver {
  readonly resolve: (selector: AcceptedHistorySelector) => Promise<ResolvedAcceptedHistory>;
}

export function createAcceptedHistoryResolver(
  history: AcceptedHistoryReadPort,
): AcceptedHistoryResolver {
  return Object.freeze({
    resolve: (selector: AcceptedHistorySelector) => resolveAcceptedHistory(history, selector),
  });
}
