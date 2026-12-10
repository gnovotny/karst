import {
  programClientLibraryBytesV1,
  type ProgramClientLibraryMaterialV1,
} from "./program-client-library-material.js";
import {
  encodeTransportTuple,
  decodeOperationResult,
  MSG_PROGRAM_KST_PREVIEW_BLOCKS_DATA_ACCESS,
} from "@karst/server-operation";
import { workCount, workMark, workTimedAsync } from "@karst/crypto/work";
/**
 * Program activation owner.
 * Implements `ProgramActivationPort` for the browser
 * gateway: every new activation passes the reconciler's one gate
 * (`activationBasis`), then this owner issues the client record (a successor message per page basis) and, for a
 * program with server entries, routes the client activation to a host server
 * activation it created or shares.
 *
 * Open: the page's verified release resolves to its promotion's accepted
 * selector, host and server source image (`releases.resolve`). A release that
 * is not the gateway's active record refuses KST_PROGRAM_IMAGE_NOT_CURRENT `image-not-current`
 * (reload); the active release while the gate is at another occurrence
 * (promotion lagging) refuses KST_PROGRAM_ACTIVATION_NOT_READY `release-pending` (retry). The client
 * record is issued for exactly the delivered client image, and the server
 * successor for the same revision, selector and server image. Before the open
 * answers, the gate is asked again: a head or occurrence that moved meanwhile
 * releases the new reference and refuses KST_PROGRAM_ACTIVATION_NOT_READY `head-moved`. An open of a
 * head the image's main does not run yet first advances the main (below).
 *
 * Sharing: one MAIN server activation per (host, program, source image), created
 * once even when opens race (the entry is registered with no await between
 * lookup and insert) and shared by every client activation of that image that
 * runs the main's revision. The main follows the saved head (below);
 * a client still on an older revision is served by a STRAGGLER activation of
 * that revision on the same image. Routing is per client activation, never
 * per entry: every client activation routes to exactly one server activation
 * running exactly its revision.
 *
 * Calls: only the owning browser client calls through its client activation.
 * The entry id is forwarded exactly as the client sent it; it names the
 * declaration's content digest, so a client of revision R reaches R's body.
 *
 * Release: client activations are the server activation's references. When
 * the last one leaves, the server activation retires on the host (`retire`
 * waits for its drain; its source-image hold then ends). A server activation
 * lives only while a client references it. A retirement the host could not
 * be reached for is retried on later opens and releases, a bounded number of
 * times, while that host is still the active one. `releaseClient` also
 * cancels that client's opens still in flight.
 *
 * Head following: `update` requires the
 * gateway to still retain the mount's release, gates the saved head for the
 * mount's own occurrence (the reconciler's gate; for an occurrence that gate does
 * not judge, `image-not-current`, a qualified verdict of the head there, as for
 * a rebind), issues a client successor message for the head
 * against the mount's current client image carrying the SAME activation id,
 * and moves the server side first. Each advance of a main re-reads the saved
 * head and refuses KST_PROGRAM_ACTIVATION_NOT_READY `head-moved` for a target that is no longer it, so
 * a main never moves backwards. The main updates in place (host `update`:
 * same activation, image and profile, the head's selector), so unchanged
 * module state stays; once the host answered, every OTHER client not on the
 * head moves to a straggler of its revision. The requesting mount stays: its
 * page holds its calls until it reports. A KST_PROGRAM_SERVER_UPDATE_REFUSED refusal starts the head as
 * a fresh main and the old main keeps its clients and state as the straggler.
 * KST_SERVER_SUCCESSOR_BASIS_MISMATCH (the host runs a record this owner does not know) and KST_HISTORY_INTEGRITY_FAILED (it no
 * longer holds the units) start the head fresh too, and the requester's lost
 * state is recorded in `routeResets()` with the host's diagnostic.
 * KST_PROGRAM_SERVER_INIT_FAILED (reverted) leaves the main on its revision and refuses KST_PROGRAM_MOUNT_NOT_UPDATED
 * `server-update-failed`; the target is remembered, so a later advance to it
 * (and an open at once) takes the KST_PROGRAM_SERVER_UPDATE_REFUSED path. `update-in-progress` is retried
 * once after a bounded wait for the host's pending update to settle; KST_PREVIEW_BLOCKS_DATA_ACCESS
 * `program` (a server preview holds) every `updateRetryMs` until the preview
 * ends, up to `previewRetryLimitMs`, then KST_PROGRAM_MOUNT_NOT_UPDATED `server-update-failed`. A lost
 * answer or a repeated `update-in-progress` leaves the host state unknown: the
 * main is dropped and retired. The page then reports the revision its instance runs (`updated`):
 * the issued head moves its route to the target's activation (advanced again
 * if that was lost meanwhile); its previous revision sends it to a straggler
 * of that revision when the main moved on. A call that raced a move and met
 * KST_PROGRAM_DISPATCH_REFUSED `superseded-entry` is retried once on the client's route. The last
 * client leaving a straggler retires it.
 *
 * Ephemeral programs: "saved head" here
 * reads as the settled head, which for a live ephemeral program is its settled in-memory revision.
 * The gate, opens, head following, rebinds, server dispatch and previews read it through the
 * service, which selects the store holding the program, so a settled ephemeral head and its
 * admitted server projection activate, update in place and serve as a preview basis exactly as a
 * saved one does. A settled revision whose activation fails is reported apart from the revision a
 * mount keeps running. A program that ended answers KST_PROGRAM_ENDED wherever a missing one answers KST_PROGRAM_HEAD_CONFLICT.
 *
 * Restart: nothing is journaled, and server module state is not durable. When
 * the host answers that a server activation is unknown or retired, a transport
 * failure reaches a host that is no longer the active one, or an update's
 * answer is lost, the route is dropped. The next call, update or report of a
 * client mapped to it re-establishes it: the page's release is resolved again
 * (a host replaced under the same release is picked up), and a fresh activation
 * of the client's revision is claimed on that release's host, shared like an
 * open's. A call the host refused as unknown or retired never ran and is
 * retried once on the new route; one the host abandoned while it ran (KST_PROGRAM_DISPATCH_REFUSED
 * `abandoned-in-flight`: retirement, shed or drain) may have had its effects,
 * so it is never retried and reaches the page as an unknown outcome. Each re-establishment is kept in
 * `routeResets()` with a coded KST_PROGRAM_DISPATCH_REFUSED `retired-activation` (the lost module
 * state). A route the host shed (`pin-width-shed`) on the same host, or one
 * whose release the gateway no longer retains, cannot come back: its calls
 * refuse KST_PROGRAM_DISPATCH_REFUSED with that reason, and the page stops the mount. Every KST_PROGRAM_DISPATCH_REFUSED
 * the page sees names its client activation id, never a server activation id.
 *
 * Rebind: a source edit does not reset a live
 * mount. Before the page reveals a successor release in place it asks
 * `verdicts`: an activation qualifies only when the successor's accepted
 * occurrence has a qualified settled or judged verdict (the reconciler's
 * `occurrenceVerdict`, waited for a bounded time) for exactly the revision the
 * activation runs. The reveal is the head's activation there: it requalifies
 * the head, writing its successor when the unchanged source re-admits to
 * different material; the mount then stops with KST_PROGRAM_ACTIVATION_NOT_READY `successor-pending`
 * and reopens on that successor. A
 * mount behind the saved head is judged for its own revision (a write-nothing
 * requalification); a mount running a streamed candidate is judged for that
 * candidate and for the saved revision its route serves, both re-assembled at
 * the successor.
 * The successor may be any release the gateway still retains a promotion
 * record for, not only the active one: a page installing S1 while S2 is
 * already promoted still rebinds across S1, then across S2. After the reveal,
 * `rebind` asks the same question again and, for a program with server
 * entries, moves the client's route to the successor image's activation
 * running the client's revision (its main, or a straggler), shared and
 * single-flight like an open's. That server successor is issued from the occurrence the
 * verdict was prepared against; an occurrence that does not load refuses KST_PROGRAM_MOUNT_NOT_REBOUND
 * `successor-unavailable`.
 * The predecessor route loses the reference and retires when it was the last
 * one, so the predecessor image drains. Before that claim, a route on the same
 * host running the client's revision is rekeyed in place when the successor
 * image has no activation the client would share: one host update
 * of the same activation, revision and selector against the successor image,
 * on the main's serial queue. The host accepts it only for an
 * unchanged-execution alias of the activation's generation, so module state
 * survives an ordinary in-place publication; the activation then routes under
 * the successor image for every client it serves. A host refusal (KST_PROGRAM_SERVER_UPDATE_REFUSED
 * `image-mismatch`, `invocation-in-flight`) leaves it on its image and the
 * client claims as before, recorded in `routeResets()` with the host's
 * diagnostic; a lost answer drops it like a lost update (KST_PROGRAM_DISPATCH_REFUSED
 * `retired-activation`). A rebind is not a new activation: no
 * client record is issued and the reconciler's eligibility gate
 * (`activationBasis`) is not consulted.
 *
 * Streaming: `streams` is the preview stream port
 * (`program-streams.ts`), fed by the authoring call's standard preparation. Every browser
 * client hears its `streamed` events, and every activation of the program running the stream's
 * expected head gets candidates from `stream`: the latest
 * candidate as a client successor message for the same activation id and its client image, under an
 * unsaved revision id. Nothing is saved and no server activation moves: the client stays routed
 * on its saved revision, and a call to a server entry that revision does not serve refuses
 * KST_PROGRAM_PREVIEW_BUSY `server-entry-unsaved` here, before any host. The page reports the candidate it runs
 * through `updated`; the owner records it beside the saved revision it is routed on. While it
 * runs streamed code, head following refuses KST_PROGRAM_PREVIEW_BUSY `stream-running`. Once
 * the stream it ran is over, `stream` answers `ended`: for `admitted`, the saved head through the
 * head-following path (server first), once; otherwise, or when that did not land, a revert to its
 * saved revision in place. A report of a saved revision clears the streamed record. A stream's
 * lifetime is its authoring call's: a viewer leaving (`releaseClient`) does not
 * end it. A change event whose head is not the stream's expected head abandons it, and so does
 * program end.
 *
 * Program end (`programEnded`): the program's stream is abandoned, its client
 * activations are detached and every server activation of it retires under the drain rules above
 * (in-flight calls finish within the host's drain bound). A later call, update, report, rebind or
 * stream directive naming one of those client activations refuses with the program's KST_PROGRAM_ENDED until
 * its browser releases it, and no server activation of an ended program starts again (`ended`).
 * `status` answers an ended row carrying KST_PROGRAM_ENDED, so a mount re-reading status on the program's
 * change event stops for good.
 */
import { sha256Hex } from "@karst/crypto";

import type { ProjectBrowserReleaseV1 } from "@karst/browser-shell/project-browser-protocol";
import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import { type ProgramObservationSourceBasisV1, type ReleaseImageId } from "@karst/atlas";
import {
  PROGRAM_SERVER_HOST_PATHS_V1,
  programServerHostErrorOf,
  operationTransportPathOf,
  type ProgramServerHostActivateResultV1,
  type ProgramServerHostActivationV1,
  type ProgramServerHostErrorV1,
  type ProgramServerHostInvokeResultV1,
  type ProgramServerHostInvokeV1,
  type ProgramServerHostRetireResultV1,
  type ProgramServerHostUpdateResultV1,
} from "@karst/app-host/program-server-host-protocol";
import { productionDeployReleaseImageId } from "@karst/app-host/production-deploy-artifact";
import {
  MODULE_EXECUTOR_ENVIRONMENT_ABI,
  serializeServedArtifactLayout,
} from "@karst/app-host/publication";

import { ownLocalProcessManifest } from "./local-process-manifest.js";
import {
  issueProgramClientSuccessor,
  type ProgramClientSuccessorIssueResult,
  type ProgramClientRecordV1,
} from "./program-client-successor-issuer.js";
import type {
  ProgramActivationCallRequest,
  ProgramActivationCallResult,
  ProgramActivationOpenRequest,
  ProgramActivationOpenResult,
  ProgramInterpretedFormV1,
  ProgramActivationRebindRequest,
  ProgramActivationRebindResult,
  ProgramActivationStreamRequest,
  ProgramActivationStreamResult,
  ProgramActivationUpdatedRequest,
  ProgramActivationUpdatedResult,
  ProgramActivationUpdateRequest,
  ProgramActivationUpdateResult,
  ProgramActivationVerdict,
  ProgramActivationPort,
  ProgramChangeEvent,
  ProgramEndedStatus,
} from "./program-activation-port.js";
import {
  pendingDiagnostic,
  missingProgramDiagnostic,
  suspendedDiagnostic,
  type ProgramActivationBasis,
  type ProgramOccurrenceVerdict,
  type ProgramReconciler,
  type ProgramStatus,
} from "./program-reconciler.js";
import type { AcceptedProjectRevisionSelectorV2, ProgramDiagnostic } from "./program-records.js";
import { isSuccessorRequired, type ProgramService } from "./program-service.js";
import {
  createProgramStreams,
  programStreamDiagnostic,
  type ProgramStreamPort,
} from "./program-streams.js";
import {
  issueProgramServerSuccessor,
  type ProgramServerBasisV1,
  type ProgramServerSourceImage,
} from "./program-server-successor-issuer.js";
import {
  PRODUCTION_HOST_PROCESS_TENANT_ID,
  productionHostServingArtifact,
} from "./production-host-activation.js";
import type { ProjectPromotionRecord } from "./project-promotion.js";
import type { BoundProjectPublication } from "./publication-store.js";

/** KST_PROGRAM_SERVER_HOST_UNREACHABLE: a host is unreachable; KST_PROGRAM_SERVER_ACTIVATION_NOT_ESTABLISHED: any other routing fault. */
function routingFaultCode(
  reason: ProgramActivationRoutingFaultReason,
): "KST_PROGRAM_SERVER_HOST_UNREACHABLE" | "KST_PROGRAM_SERVER_ACTIVATION_NOT_ESTABLISHED" {
  return reason === "host-unreachable"
    ? "KST_PROGRAM_SERVER_HOST_UNREACHABLE"
    : "KST_PROGRAM_SERVER_ACTIVATION_NOT_ESTABLISHED";
}
const PROGRAM_SERVER_DISPATCH_REFUSED = "KST_PROGRAM_DISPATCH_REFUSED" as const;
/** KST_PROGRAM_MOUNT_NOT_REBOUND: a live mount cannot rebind across a source edit. */
const PROGRAM_MOUNT_NOT_REBOUND = "KST_PROGRAM_MOUNT_NOT_REBOUND" as const;
/** KST_PROGRAM_MOUNT_NOT_UPDATED: a live mount is not updated in place to the saved head. */
const PROGRAM_MOUNT_NOT_UPDATED = "KST_PROGRAM_MOUNT_NOT_UPDATED" as const;
/** KST_PROGRAM_MOUNT_ALREADY_AT_HEAD: the saved head is the revision the mount already runs. */
const PROGRAM_MOUNT_HEAD_RUNNING = "KST_PROGRAM_MOUNT_ALREADY_AT_HEAD" as const;

/** KST_PROGRAM_SERVER_HOST_UNREACHABLE/KST_PROGRAM_SERVER_ACTIVATION_NOT_ESTABLISHED reasons: project-service could not route or establish a program server activation. */
export type ProgramActivationRoutingFaultReason =
  /** The host control request failed in transport, timed out or answered a non-200 refusal. */
  | "host-unreachable"
  /** The host answered with a body that is not the protocol's answer, or an activation that is not the issued one. */
  | "host-answer-invalid"
  /** The release's client or server image could not be established from its publication. */
  | "image-unavailable"
  /** Successor issuance failed inside project-service with an uncoded error. */
  | "issuance-failed";

type DispatchReason =
  | "unknown-activation"
  | "retired-activation"
  | "unknown-entry"
  | "pin-width-shed"
  | "superseded-entry"
  | "abandoned-in-flight";

const DISPATCH_MESSAGES: Readonly<Record<DispatchReason, string>> = Object.freeze({
  "unknown-activation": "is not a live activation of this client",
  "retired-activation": "is no longer live",
  "unknown-entry": "publishes no server entry",
  "pin-width-shed": "lost its server activation: the host shed its image for a live-pin slot",
  "superseded-entry": "called a server entry an in-place update replaced",
  "abandoned-in-flight":
    "lost its server activation while the call ran; the call's outcome is unknown",
});
const DISPATCH_REASONS = new Set<string>(Object.keys(DISPATCH_MESSAGES));
/** Route re-establishments kept for `routeResets()`. */
const ROUTE_RESETS_KEPT = 64;

/** Failed retirements retried on later opens and releases for the same active host. */
const RETIRE_ATTEMPTS = 3;
/** Client activations an ended program's end detached, remembered for their KST_PROGRAM_ENDED until released. */
const ENDED_CLIENTS_REMEMBERED = 1024;
/** Default bound on one host control request; `retire` waits for the host's drain within it. */
const HOST_REQUEST_TIMEOUT_MS = 60_000;
/**
 * Default bound on waiting for a successor occurrence's prepared verdict. Below the
 * page's own reveal bound, so the page receives this owner's coded answer, not its own timeout.
 */
const VERDICT_WAIT_MS = 2_000;
/** Server images kept by publication (the active record's and a few recent ones). */
const SERVER_IMAGES_CACHED = 4;
/** Server records kept per host as successor bases (the newest is the one it activated last). */
const HOST_RECORDS_KEPT = 4;

// ── Host control client ─────────────────────────────────────────────────────

/** One host process's control endpoint and bearer credential (the promotion manifest's). */
export interface ProgramServerHostRef {
  /** Distinguishes host processes; part of every server activation key. */
  readonly key: string;
  /** `http://127.0.0.1:<port>`. */
  readonly origin: string;
  readonly token: string;
}

/** Thrown by a host client when a request did not produce a protocol answer. */
export class ProgramServerHostTransportError extends Error {
  constructor(
    readonly reason: Extract<
      ProgramActivationRoutingFaultReason,
      "host-unreachable" | "host-answer-invalid"
    >,
    detail: string,
  ) {
    super(`${routingFaultCode(reason)}: program server host control ${reason}: ${detail}`);
    this.name = "ProgramServerHostTransportError";
  }
}

export interface ProgramServerHostClient {
  activate(
    host: ProgramServerHostRef,
    successor: Uint8Array,
  ): Promise<ProgramServerHostActivateResultV1>;
  invoke(
    host: ProgramServerHostRef,
    request: ProgramServerHostInvokeV1,
  ): Promise<ProgramServerHostInvokeResultV1>;
  retire(
    host: ProgramServerHostRef,
    request: { readonly activationId: string },
  ): Promise<ProgramServerHostRetireResultV1>;
  /** Update a live activation in place to the target revision's successor (same activation id and image). */
  update(
    host: ProgramServerHostRef,
    successor: Uint8Array,
  ): Promise<ProgramServerHostUpdateResultV1>;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function refusalOf(
  row: Record<string, unknown>,
): { readonly ok: false; readonly error: ProgramServerHostErrorV1 } | undefined {
  const error = record(row.error);
  if (
    row.ok !== false ||
    error === undefined ||
    typeof error.name !== "string" ||
    typeof error.message !== "string" ||
    (error.origin !== "refusal" && error.origin !== "authored")
  ) {
    return undefined;
  }
  // Only a host refusal carries code fields; an authored throw crosses as name and message.
  return Object.freeze({
    ok: false as const,
    error: programServerHostErrorOf(error, error.origin === "refusal"),
  });
}

function activationOf(value: unknown): ProgramServerHostActivationV1 | undefined {
  const row = record(value);
  if (row === undefined) return undefined;
  const text = (key: string) => typeof row[key] === "string" && (row[key] as string).length > 0;
  if (
    !text("activationId") ||
    !text("programRevisionId") ||
    !text("programInstanceId") ||
    !text("sourceReleaseImageId") ||
    !text("pinnedReleaseImageId") ||
    !text("recordId") ||
    (row.binding !== "exact" && row.binding !== "unchanged-execution-alias") ||
    !Array.isArray(row.entryIds) ||
    !row.entryIds.every((id) => typeof id === "string") ||
    !Array.isArray(row.querySourceIds) ||
    !row.querySourceIds.every((id) => typeof id === "string")
  ) {
    return undefined;
  }
  return Object.freeze({
    activationId: row.activationId as string,
    programRevisionId: row.programRevisionId as string,
    programInstanceId: row.programInstanceId as string,
    sourceReleaseImageId: row.sourceReleaseImageId as string,
    pinnedReleaseImageId: row.pinnedReleaseImageId as string,
    binding: row.binding,
    recordId: row.recordId as string,
    entryIds: Object.freeze([...(row.entryIds as string[])]),
    querySourceIds: Object.freeze([...(row.querySourceIds as string[])]),
  });
}

/**
 * The fetch-backed client of `/__karst/program-server/*`, authenticated with
 * the host's bearer token. Every request is bounded by `timeoutMs`; a timeout
 * is `host-unreachable`.
 */
export function createProgramServerHostClient(options: {
  readonly fetch: typeof fetch;
  readonly timeoutMs?: number;
}): ProgramServerHostClient {
  if (typeof options?.fetch !== "function") {
    throw new TypeError("Program server host control requires an injected fetch capability");
  }
  const timeoutMs = options.timeoutMs ?? HOST_REQUEST_TIMEOUT_MS;
  async function post(
    host: ProgramServerHostRef,
    path: string,
    body: Uint8Array | object,
  ): Promise<Record<string, unknown>> {
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await options.fetch(`${host.origin}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${host.token}`,
          "content-type":
            body instanceof Uint8Array ? "application/octet-stream" : "application/json",
        },
        body: body instanceof Uint8Array ? new Uint8Array(body) : JSON.stringify(body),
        signal,
      });
    } catch (error) {
      throw new ProgramServerHostTransportError(
        "host-unreachable",
        signal.aborted
          ? `${path} timed out after ${String(timeoutMs)}ms`
          : `${path} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (response.status !== 200) {
      let reason = "";
      try {
        const refusal = record((await response.json()) as unknown);
        if (typeof refusal?.reason === "string") reason = ` (${refusal.reason.slice(0, 64)})`;
      } catch {
        // A non-JSON refusal carries no reason token.
      }
      throw new ProgramServerHostTransportError(
        "host-unreachable",
        `${path} answered HTTP ${String(response.status)}${reason}`,
      );
    }
    let answer: Record<string, unknown> | undefined;
    try {
      answer = record((await response.json()) as unknown);
    } catch {
      if (signal.aborted) {
        throw new ProgramServerHostTransportError(
          "host-unreachable",
          `${path} timed out after ${String(timeoutMs)}ms`,
        );
      }
      answer = undefined;
    }
    if (answer === undefined || typeof answer.ok !== "boolean") {
      throw new ProgramServerHostTransportError(
        "host-answer-invalid",
        `${path} answer is not a protocol answer`,
      );
    }
    return answer;
  }
  const invalid = (path: string) =>
    new ProgramServerHostTransportError("host-answer-invalid", `${path} answer is malformed`);
  const refusedOrInvalid = (path: string, answer: Record<string, unknown>) => {
    const refusal = refusalOf(answer);
    if (refusal === undefined) throw invalid(path);
    return refusal;
  };
  return Object.freeze({
    async activate(
      host: ProgramServerHostRef,
      successor: Uint8Array,
    ): Promise<ProgramServerHostActivateResultV1> {
      const path = PROGRAM_SERVER_HOST_PATHS_V1.activate;
      const answer = await post(host, path, successor);
      if (answer.ok === false) return refusedOrInvalid(path, answer);
      const activation = activationOf(answer.activation);
      if (activation === undefined) throw invalid(path);
      return Object.freeze({ ok: true as const, activation });
    },
    async update(
      host: ProgramServerHostRef,
      successor: Uint8Array,
    ): Promise<ProgramServerHostUpdateResultV1> {
      const path = PROGRAM_SERVER_HOST_PATHS_V1.update;
      const answer = await post(host, path, successor);
      if (answer.ok === false) return refusedOrInvalid(path, answer);
      const activation = activationOf(answer.activation);
      if (activation === undefined) throw invalid(path);
      return Object.freeze({ ok: true as const, activation });
    },
    async invoke(
      host: ProgramServerHostRef,
      request: ProgramServerHostInvokeV1,
    ): Promise<ProgramServerHostInvokeResultV1> {
      const path = PROGRAM_SERVER_HOST_PATHS_V1.invoke;
      const encodedArgs = encodeTransportTuple(request.args);
      if (!encodedArgs.ok)
        return {
          ok: false,
          error: {
            origin: "refusal",
            name: "ProgramServerTransportError",
            message: `Server call argument transport refused: ${encodedArgs.failure.reason}`,
            code: "KST_PROGRAM_CALL_VALUE_NOT_JSON",
            fault: "user",
            reason: "argument-not-json",
            repair: {
              id: "resubmit-program",
              params: {
                reason: "argument-not-json",
                activationId: request.activationId,
                ...callTargetOf(request),
                path: operationTransportPathOf(encodedArgs.failure.path),
              },
            },
          },
        };
      const answer = await post(host, path, {
        activationId: request.activationId,
        ...callTargetOf(request),
        encodedArgs: encodedArgs.encoded,
        ...(request.userToken === undefined ? {} : { userToken: request.userToken }),
        ...(request.userScope === undefined ? {} : { userScope: request.userScope }),
      });
      if (answer.ok === false) return refusedOrInvalid(path, answer);
      if (
        Object.keys(answer).sort().join(",") !== "encodedResult,ok" ||
        typeof answer.encodedResult !== "string"
      )
        throw invalid(path);
      const decoded = decodeOperationResult(answer.encodedResult);
      if (!decoded.ok) throw invalid(path);
      return decoded.value === undefined
        ? Object.freeze({ ok: true as const })
        : Object.freeze({ ok: true as const, value: decoded.value });
    },
    async retire(
      host: ProgramServerHostRef,
      request: { readonly activationId: string },
    ): Promise<ProgramServerHostRetireResultV1> {
      const path = PROGRAM_SERVER_HOST_PATHS_V1.retire;
      const answer = await post(host, path, { activationId: request.activationId });
      if (answer.ok === false) return refusedOrInvalid(path, answer);
      return Object.freeze({ ok: true as const });
    },
  });
}

// ── Release resolution ──────────────────────────────────────────────────────

/** What one verified page release activates against. */
export interface ProgramActivationRelease {
  /** The accepted occurrence the release was published from. */
  readonly selector: AcceptedProjectRevisionSelectorV2;
  /** The host process serving the release. */
  readonly host: ProgramServerHostRef;
  /** The publication the release serves. */
  readonly publication: BoundProjectPublication;
  /** The server source image the host serves for the release; read only for a program with server entries. */
  serverImage(): Promise<ProgramServerSourceImage>;
}

export interface ProgramActivationReleases {
  /** The release's activation basis when it is exactly the gateway's active record, else null. */
  resolve(release: ProjectBrowserReleaseV1): Promise<ProgramActivationRelease | null>;
  /**
   * The release's basis when the gateway still retains its promotion record (the
   * active one or a recent one), else null. Only rebind verdicts and rebinds read it.
   */
  resolveRetained(release: ProjectBrowserReleaseV1): Promise<ProgramActivationRelease | null>;
  /** The active record's host key, or null while none is active. */
  activeHostKey(): string | null;
}

/**
 * The server source image the local host boots for `publication`: the same serving artifact,
 * layout and `ReleaseImageId` derivation as `bindProductionHostActivationInput`, under the same
 * process tenant and, as every local-process activation binds it, without the client files the
 * gateway serves.
 */
export async function productionProgramServerSourceImage(
  publication: BoundProjectPublication,
  tenantId: string = PRODUCTION_HOST_PROCESS_TENANT_ID,
): Promise<ProgramServerSourceImage> {
  const artifact = productionHostServingArtifact(publication, tenantId, undefined, true);
  const layout = serializeServedArtifactLayout(artifact);
  const releaseImageId = await productionDeployReleaseImageId(
    artifact,
    MODULE_EXECUTOR_ENVIRONMENT_ABI,
    layout,
  );
  return Object.freeze({ releaseImageId });
}

function hostOf(active: ProjectPromotionRecord): ProgramServerHostRef {
  const manifest = ownLocalProcessManifest(active.lifecycle.manifest);
  if (
    manifest.generation !== active.lifecycle.generation ||
    manifest.manifestDigest !== active.lifecycle.manifestDigest ||
    manifest.publicationRef !== active.browserRelease.publicationRef ||
    manifest.acceptedVersionId !== active.browserRelease.versionId
  ) {
    throw new TypeError("promotion manifest differs from its browser release");
  }
  const origin = `http://${manifest.endpoint.host}:${String(manifest.endpoint.port)}`;
  // The process, not the promotion: a successor generation the same host process serves keeps
  // its token and endpoint (a new process mints a new token), and keeps the program records and
  // units that process holds, so a later activation there names them as its basis.
  return Object.freeze({
    key: `${origin}#${sha256Hex(manifest.token).slice(0, 32)}`,
    origin,
    token: manifest.token,
  });
}

/**
 * Production release resolution: the page's release must be exactly the
 * gateway's admitted promotion record (publication, version and project).
 * Its local-process manifest names the host and bearer token (the same
 * credential the gateway uses for the host's bootstrap and delivery routes),
 * and its publication derives the server source image.
 */
export function createPromotionProgramActivationReleases(options: {
  readonly activeRecord: () => ProjectPromotionRecord | null;
  /** The promotion record the gateway still retains for `release` (active or recent), or null. */
  readonly retainedRecord?: (release: ProjectBrowserReleaseV1) => ProjectPromotionRecord | null;
  readonly tenantId?: string;
}): ProgramActivationReleases {
  /** Server images by publication, a few kept: a rebind may name a recent record beside the active one. */
  const cached = new Map<string, Promise<ProgramServerSourceImage>>();
  const imageOf = (record: ProjectPromotionRecord) => {
    const publicationRef = record.browserRelease.publicationRef;
    let image = cached.get(publicationRef);
    if (image === undefined) {
      const loading = (async () =>
        productionProgramServerSourceImage(record.publication, options.tenantId))();
      image = loading;
      cached.set(publicationRef, loading);
      while (cached.size > SERVER_IMAGES_CACHED) cached.delete(cached.keys().next().value!);
      loading.catch(() => {
        if (cached.get(publicationRef) === loading) cached.delete(publicationRef);
      });
    }
    return image;
  };
  const exactly = (record: ProjectPromotionRecord | null, release: ProjectBrowserReleaseV1) =>
    record !== null &&
    record.browserRelease.publicationRef === release.publicationRef &&
    record.browserRelease.versionId === release.versionId &&
    record.publicationReceipt.projectId === release.projectId;
  const basisOf = (record: ProjectPromotionRecord): ProgramActivationRelease =>
    Object.freeze({
      selector: Object.freeze({
        acceptedRevisionId: record.acceptedRevisionId,
        acceptedRecordId: record.acceptedRecordId,
      }),
      host: hostOf(record),
      publication: record.publication,
      serverImage: () => imageOf(record),
    });
  return Object.freeze({
    async resolve(release: ProjectBrowserReleaseV1): Promise<ProgramActivationRelease | null> {
      const active = options.activeRecord();
      return active !== null && exactly(active, release) ? basisOf(active) : null;
    },
    async resolveRetained(
      release: ProjectBrowserReleaseV1,
    ): Promise<ProgramActivationRelease | null> {
      const active = options.activeRecord();
      if (active !== null && exactly(active, release)) return basisOf(active);
      const retained = options.retainedRecord?.(release) ?? null;
      return retained !== null && exactly(retained, release) ? basisOf(retained) : null;
    },
    activeHostKey(): string | null {
      const active = options.activeRecord();
      if (active === null) return null;
      try {
        return hostOf(active).key;
      } catch {
        return null;
      }
    },
  });
}

// ── Owner ───────────────────────────────────────────────────────────────────

export interface ProgramActivationPorts {
  readonly reconciler: Pick<
    ProgramReconciler,
    "activationBasis" | "occurrenceVerdict" | "status" | "observeChanges"
  >;
  /**
   * The settled head's revision record, read when a qualified verdict at the mount's
   * own occurrence (not the reconciler's gate) admits an update. `ended` tells a program that ended
   * (KST_PROGRAM_ENDED, terminal) from one that does not exist.
   */
  /** `programBasisAt` answers every issue: the program basis an activation record is derived from. */
  readonly programs: Pick<ProgramService, "open" | "ended" | "programBasisAt"> &
    Partial<Pick<ProgramService, "history" | "clientLibrariesAt">>;
  /** Opens and rebinds load the occurrence they issue from. */
  readonly history: Pick<NativeAcceptedProjectHistory, "loadAcceptedRevision">;
  readonly releases: ProgramActivationReleases;
  readonly host: ProgramServerHostClient;
  /** With auth enabled: a program's owner, or null for a project program. A host call says which. */
  readonly ownerOf?: (programId: string) => string | null;
  /** Fresh lowercase UUID per activation (client and server); defaults to `crypto.randomUUID`. */
  readonly newActivationId?: () => string;
  /** Bound on waiting for a successor's prepared verdict (`verdicts`, `rebind`, `update`). Default 2 s. */
  readonly verdictWaitMs?: number;
  /** Assembles a streamed candidate against the current accepted source; saves nothing. */
  /** Fresh stream ids; defaults to `crypto.randomUUID`. */
  readonly newStreamId?: () => string;
  /**
   * Wait before the one retry of a host update refused `update-in-progress` (KST_PROGRAM_SERVER_UPDATE_REFUSED), and between
   * retries of one refused KST_PREVIEW_BLOCKS_DATA_ACCESS `program` (a server preview holds). Default 1 s.
   */
  readonly updateRetryMs?: number;
  /** How long an update refused KST_PREVIEW_BLOCKS_DATA_ACCESS `program` is retried before KST_PROGRAM_MOUNT_NOT_UPDATED. Default 120 s. */
  readonly previewRetryLimitMs?: number;
  /**
   * The program's KST_PROGRAM_ENDED when it ended in this process, else null. No server
   * activation of an ended program starts, and an open that raced the end refuses with it.
   */
  readonly ended?: (programId: string) => ProgramDiagnostic | null;
  /**
   * Take a reference to the program (`ProgramLifetimes.reference`); the answer releases it. Each
   * client activation holds one from its attach to its detach.
   */
  readonly reference?: (programId: string) => () => void;
}

/** A client route re-established after its server activation was lost; kept for status and tests. */
interface ProgramRouteReset {
  readonly activationId: string;
  readonly programId: string;
  readonly lostServerActivationId: string;
  readonly serverActivationId: string;
  /**
   * Why the mount's server state started over: KST_PROGRAM_DISPATCH_REFUSED `retired-activation` of the client for a
   * lost activation, or the host's refusal when its activation could not follow in place (a
   * rekey's KST_PROGRAM_SERVER_UPDATE_REFUSED, an update's KST_SERVER_SUCCESSOR_BASIS_MISMATCH or KST_HISTORY_INTEGRITY_FAILED).
   */
  readonly diagnostic: ProgramDiagnostic;
}

type ServerState = "starting" | "live" | "retiring" | "gone";

export interface ProgramActivations extends ProgramActivationPort {
  /** Live routing, for status and tests: client activations referencing each server activation. */
  inspect(): readonly {
    readonly serverActivationId: string;
    readonly programId: string;
    /** The revision it runs now; an in-place update changes it. */
    readonly revisionId: string;
    readonly sourceReleaseImageId: string;
    /** `main` follows the saved head for its (host, program, image); a `straggler` serves clients on an older revision. */
    readonly role: "main" | "straggler";
    readonly state: ServerState;
    readonly clientActivationIds: readonly string[];
  }[];
  /**
   * The distinct revisions the program's client activations run: each
   * mount's issued revision, moved by its reported updates. A first preview with no settled
   * revision yet is not one; a streamed candidate is reported as the revision it reverts to.
   */
  running(programId: string): readonly string[];
  /** Server activation ids whose retirement is waiting for their host to answer. */
  pendingRetirements(): readonly string[];
  /** The latest route re-establishments, oldest first (at most 64). */
  routeResets(): readonly ProgramRouteReset[];
  /**
   * The exact source basis (program, revision, source id) of a program mount's
   * page observations, named by the page as its activation and the record it runs. Undefined when
   * the activation is not live, no retained record of it matches (at most four are retained), or
   * the record is an unsaved stream candidate or first preview (its output is provisional): an
   * unknown basis, never a guess.
   */
  observationBasis(ref: ProgramObservationMountV1): ProgramObservationSourceBasisV1 | undefined;
  /**
   * The live mounts that run `basis` (for page-target highlighting), as the page names
   * them. A mount counts while its reported revision is the basis revision, it runs no stream
   * candidate, and a retained saved record of it has exactly this source basis.
   */
  observationMounts(basis: ProgramObservationSourceBasisV1): readonly ProgramObservationMountV1[];
  /** The declaration stream port (a generation run feeds it). */
  readonly streams: ProgramStreamPort;
  /**
   * End the program's stream, detach its client activations and retire its
   * server activations. Resolves once the host retired them (in-flight calls drained); rejects when
   * the host left a retirement unanswered after one immediate retry.
   */
  programEnded(programId: string, ended: ProgramDiagnostic): Promise<void>;
}

/** A program mount's page basis: its activation and the record it runs. */
interface ProgramObservationMountV1 {
  readonly activationId: string;
  readonly programRevisionId: string;
  readonly siteRosterId: string;
}

type Ready =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly diagnostics: readonly ProgramDiagnostic[];
      /** Issuance refused because the occurrence did not load (the loader answered `held`). */
      readonly unloaded?: true;
    };

type ServerRevision = Parameters<typeof issueProgramServerSuccessor>[0]["revision"];

/** What a server activation runs: one revision, issued at one occurrence, against one image. */
interface ServerTarget {
  readonly host: ProgramServerHostRef;
  readonly programId: string;
  readonly revision: ServerRevision;
  /** The occurrence the successor is issued from; the image was published from it. */
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly image: ProgramServerSourceImage;
}

interface ServerActivation {
  /** Routing key: the main key of (host, program, image), or a straggler key adding the revision. */
  key: string;
  /** The main key of (host, program, image); a rekey to another image moves it. */
  mainKey: string;
  readonly activationId: string;
  readonly host: ProgramServerHostRef;
  readonly programId: string;
  /** The source image the host keys it by; a rekey moves it to an alias of the same generation. */
  image: ProgramServerSourceImage;
  /** What it runs now; an in-place update replaces it. */
  target: ServerTarget;
  /** The server record the host runs for it, once activated: the basis of its update messages. */
  record: ProgramServerBasisV1 | undefined;
  /**
   * Client activation ids referencing it: those routed to it, those whose pending update names
   * it, and opens or rebinds still waiting on `ready`. The last reference leaving retires it.
   */
  readonly clients: Set<string>;
  ready: Promise<Ready>;
  state: ServerState;
  /** The host shed it for a live-pin slot: that host does not take the image back for this route. */
  shed: boolean;
  retired: Promise<void> | undefined;
  /** Targets whose in-place update reverted here (KST_PROGRAM_SERVER_INIT_FAILED); a later advance to one starts it fresh. */
  readonly failedTargets: Set<string>;
  /** Images the host refused to rekey it to, with its refusal: each client leaving it for one is reset with it. */
  readonly rekeyRefusals: Map<string, ProgramDiagnostic>;
}

/** Why the main advances: a mount's update (its route is protected) or an open (it has none yet). */
type AdvancePurpose = "update" | "open";

interface ClientActivation {
  readonly activationId: string;
  readonly browserClientId: string;
  readonly programId: string;
  /** The revision the client instance runs: a rebind keeps it, a reported update changes it. */
  revision: ServerRevision;
  /** The release the mount is bound to (occurrence, host, server image); a rebind moves it. */
  release: ProgramActivationRelease;
  /** That release as the gateway issued it; an update requires the gateway to still retain it. */
  page: ProjectBrowserReleaseV1;
  /** The server route: an activation running exactly `revision` on the bound release's image. */
  server: ServerActivation | null;
  /** An issued update the page has not reported yet, and the activation running its revision. */
  pending: { readonly revision: ServerRevision; server: ServerActivation | null } | undefined;
  /** This activation's rebinds, updates and update reports run one at a time. */
  serial: Promise<unknown>;
  /**
   * The declaration stream whose candidates this activation was issued or runs.
   * `revision` and the route stay the saved revision the instance reverts to.
   */
  stream: ClientStream | undefined;
  /** A qualified client preview before this target has any saved revision. */
  previewOnly?: boolean;
  /**
   * The client records this activation was issued, most recent last (at most
   * `CLIENT_RECORDS_BOUND`), by record id: the bases a successor-form request may name.
   */
  readonly records: Map<string, ProgramClientRecordV1>;
  /**
   * By revision id, the client library closure last issued for it on the bound image (its
   * relink, BUGS #1501): the page loads that closure's URLs, lazy chunks included, for as long as
   * a pointer or record names the revision.
   */
  readonly libraries: Map<string, ProgramClientLibraryMaterialV1>;
}

type IssuedClient = Extract<ProgramClientSuccessorIssueResult, { readonly ok: true }>;

/**
 * A mount runs one record and may hold issued ones it has not reported; an evicted basis only
 * costs a full message and the coded reset.
 */
const CLIENT_RECORDS_BOUND = 4;

/** The record's source basis when it is a saved revision's; undefined for an unsaved one. */
function savedBasis(record: ProgramClientRecordV1): ProgramObservationSourceBasisV1 | undefined {
  return record.unsaved === true
    ? undefined
    : (record.sourceBasis as ProgramObservationSourceBasisV1);
}

function rememberRecord(client: ClientActivation, issued: IssuedClient): void {
  client.records.delete(issued.record.id);
  client.records.set(issued.record.id, issued.record);
  while (client.records.size > CLIENT_RECORDS_BOUND)
    client.records.delete(client.records.keys().next().value!);
  const { revisionId, clientLibraries } = issued.record;
  if (clientLibraries === undefined) client.libraries.delete(revisionId);
  else client.libraries.set(revisionId, clientLibraries);
  // Kept while a revision pointer or a record names the revision: at most the records and four pointers.
  const named = new Set<string | undefined>([
    client.revision.revisionId,
    client.pending?.revision.revisionId,
    client.stream?.running?.revisionId,
    client.stream?.issued?.revisionId,
    ...[...client.records.values()].map((record) => record.revisionId),
  ]);
  for (const id of client.libraries.keys()) if (!named.has(id)) client.libraries.delete(id);
}

/** Each record's closure by its revision id; a later record of one revision replaces an earlier. */
function librariesOf(
  records: readonly ProgramClientRecordV1[],
): Map<string, ProgramClientLibraryMaterialV1> {
  return new Map(
    records.flatMap((record) =>
      record.clientLibraries === undefined
        ? []
        : [[record.revisionId, record.clientLibraries] as const],
    ),
  );
}

/**
 * The successor message against the record the page names, looked up among `records` (the
 * records issued to the activation that runs it). An unknown record is no basis: every unit, no
 * evidence, the coded reset.
 */
function successorFor(
  records: Map<string, ProgramClientRecordV1> | undefined,
  issued: IssuedClient,
  form: ProgramInterpretedFormV1,
  stream?: {
    readonly streamId: string;
    readonly seq: number;
    readonly partialProjectionId?: string;
  },
): Uint8Array {
  const basis = form.have === null ? null : (records?.get(form.have) ?? null);
  // The record a mount names is the one it runs: keep it newest so later issues do not evict it.
  if (basis !== null) {
    records!.delete(basis.id);
    records!.set(basis.id, basis);
  }
  return issued.successor({ basis, ...(stream === undefined ? {} : { stream }) });
}

interface ClientStream {
  readonly streamId: string;
  /** The unsaved candidate the page reported its instance runs; a rebind verdict judges it. */
  running: ServerRevision | undefined;
  /** The unsaved candidate last issued and not reported yet. */
  issued: ServerRevision | undefined;
  /** An admitted end already tried the saved head once; the next `ended` reverts. */
  headTried: boolean;
}

interface PendingRetirement {
  readonly host: ProgramServerHostRef;
  attempts: number;
}

type Advanced =
  | { readonly ok: true; readonly server: ServerActivation }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

type InPlace =
  | { readonly kind: "updated" }
  /**
   * The main cannot follow in place (KST_PROGRAM_SERVER_UPDATE_REFUSED) or is gone: a fresh main starts at the target.
   * `reset` is the host refusal recorded as the requester's route reset when it was coded state loss.
   */
  | { readonly kind: "replace"; readonly reset?: ProgramDiagnostic }
  | { readonly kind: "refused"; readonly diagnostics: readonly ProgramDiagnostic[] };

const mainKeyOf = (host: ProgramServerHostRef, programId: string, image: ReleaseImageId): string =>
  ["main", host.key, programId, image].join("\0");
const stragglerKeyOf = (mainKey: string, revisionId: string): string => `${mainKey}\0${revisionId}`;

type CallTarget = { readonly entryId: string } | { readonly querySourceId: string };

function callTargetOf(
  request: ProgramServerHostInvokeV1 | ProgramActivationCallRequest,
): CallTarget {
  return request.querySourceId === undefined
    ? { entryId: request.entryId }
    : { querySourceId: request.querySourceId };
}

function targetParams(
  target: string | CallTarget | null,
): { readonly entryId: string | null } | CallTarget {
  return typeof target === "object" && target !== null ? target : { entryId: target };
}

function routingDiagnostic(
  reason: ProgramActivationRoutingFaultReason,
  activationId: string | null,
  target: string | CallTarget | null,
  detail: string,
): ProgramDiagnostic {
  return Object.freeze({
    code: routingFaultCode(reason),
    fault: "system" as const,
    message: `${routingFaultCode(reason)}: program server activation not routed (${reason}): ${detail.slice(0, 512)}`,
    repair: Object.freeze({
      id: reason === "host-unreachable" ? "retry-after" : "report-system-fault",
      params: Object.freeze({ reason, activationId, ...targetParams(target) }),
    }),
  });
}

function dispatchDiagnostic(
  reason: DispatchReason,
  activationId: string,
  target: string | CallTarget | null,
): ProgramDiagnostic {
  return Object.freeze({
    code: PROGRAM_SERVER_DISPATCH_REFUSED,
    fault: "system" as const,
    message: `KST_PROGRAM_DISPATCH_REFUSED: program activation ${activationId} ${DISPATCH_MESSAGES[reason]}`,
    repair: Object.freeze({
      id: "readmit-program",
      params: Object.freeze({ reason, activationId, ...targetParams(target) }),
    }),
  });
}

/** KST_PROGRAM_MOUNT_NOT_REBOUND `revision-not-judged`: the successor's verdict judges another revision than the one running. */
function notJudgedDiagnostic(
  client: ClientActivation,
  verdict: ProgramOccurrenceVerdict,
): ProgramDiagnostic {
  return Object.freeze({
    code: PROGRAM_MOUNT_NOT_REBOUND,
    fault: "system" as const,
    message:
      `KST_PROGRAM_MOUNT_NOT_REBOUND: program activation ${client.activationId} runs ${client.revision.revisionId}, but the ` +
      `successor source was judged for ${verdict.revisionId}; the mount stops at the reveal`,
    repair: Object.freeze({
      id: "readmit-program",
      params: Object.freeze({
        reason: "revision-not-judged",
        programId: client.programId,
        activationId: client.activationId,
      }),
    }),
  });
}

/** KST_PROGRAM_MOUNT_NOT_REBOUND `successor-unavailable`: the occurrence the rebind verdict judged no longer loads. */
function unavailableDiagnostic(
  client: ClientActivation,
  selector: AcceptedProjectRevisionSelectorV2,
  causeCode: string | null,
): ProgramDiagnostic {
  return Object.freeze({
    code: PROGRAM_MOUNT_NOT_REBOUND,
    fault: "system" as const,
    message:
      `KST_PROGRAM_MOUNT_NOT_REBOUND: program activation ${client.activationId} cannot rebind: accepted occurrence ` +
      `${selector.acceptedRecordId} no longer loads${causeCode === null ? "" : ` (${causeCode})`}`,
    repair: Object.freeze({
      id: "readmit-program",
      params: Object.freeze({
        reason: "successor-unavailable",
        programId: client.programId,
        activationId: client.activationId,
      }),
    }),
  });
}

/** KST_PROGRAM_MOUNT_NOT_UPDATED reasons the owner raises (`head-running` is KST_PROGRAM_MOUNT_ALREADY_AT_HEAD); the page raises `report-failed`. */
type ProgramMountNotUpdatedReason =
  /** The saved head the gate admits is the revision the activation already runs. */
  | "head-running"
  /** The main server activation's in-place update failed (the host's diagnostic follows). */
  | "server-update-failed"
  /** The page reported a revision for an update this owner did not issue, or one a rebind replaced. */
  | "update-not-issued"
  /** The reported revision is neither the running one nor the issued target. */
  | "revision-unexpected";

function notUpdatedDiagnostic(
  reason: ProgramMountNotUpdatedReason,
  programId: string,
  activationId: string,
  revisionId: string | null,
): ProgramDiagnostic {
  const message =
    reason === "head-running"
      ? `the saved head ${revisionId ?? ""} is the revision it already runs`
      : reason === "server-update-failed"
        ? `the server activation did not update in place to ${revisionId ?? ""}; the mount keeps its revision`
        : reason === "update-not-issued"
          ? `no update to ${revisionId ?? ""} was issued for it, or a rebind replaced it`
          : `the reported revision ${revisionId ?? ""} is neither the running one nor the issued target`;
  const code = reason === "head-running" ? PROGRAM_MOUNT_HEAD_RUNNING : PROGRAM_MOUNT_NOT_UPDATED;
  return Object.freeze({
    code,
    fault: "system" as const,
    message: `${code}: program activation ${activationId} of ${programId} not updated: ${message}`,
    repair: Object.freeze({
      id: reason === "head-running" ? "retry-after" : "readmit-program",
      params: Object.freeze({ reason, programId, activationId, revisionId }),
    }),
  });
}

/** KST_PREVIEW_BLOCKS_DATA_ACCESS `program`: an entry call from a page shown a partial preview. */
const partialPreviewRefusal: ProgramDiagnostic = Object.freeze({
  code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
  fault: "user" as const,
  message: MSG_PROGRAM_KST_PREVIEW_BLOCKS_DATA_ACCESS,
  repair: Object.freeze({
    id: "retry-after",
    params: Object.freeze({ reason: "preview-in-progress", use: "program" }),
  }),
});

function hostErrorOf(diagnostic: ProgramDiagnostic): ProgramServerHostErrorV1 {
  const params = diagnostic.repair.params as { readonly reason?: unknown } | undefined;
  return Object.freeze({
    origin: "refusal" as const,
    name: "ProgramActivationError",
    message: diagnostic.message,
    code: diagnostic.code,
    fault: diagnostic.fault,
    ...(typeof params?.reason === "string" ? { reason: params.reason } : {}),
    repair: diagnostic.repair as ProgramServerHostErrorV1["repair"],
  });
}

/** A host refusal as the program diagnostic the open answer carries. */
function diagnosticOfHostError(
  error: ProgramServerHostErrorV1,
  activationId: string,
): ProgramDiagnostic {
  if (
    error.origin !== "refusal" ||
    error.code === undefined ||
    error.fault === undefined ||
    error.repair === undefined
  ) {
    return routingDiagnostic(
      "host-answer-invalid",
      activationId,
      null,
      `host refused the activation without a code: ${error.name}: ${error.message}`,
    );
  }
  return Object.freeze({
    code: error.code,
    fault: error.fault,
    message: error.message,
    repair: Object.freeze({
      id: error.repair.id,
      params: Object.freeze({
        ...error.repair.params,
      }) as ProgramDiagnostic["repair"]["params"],
    }),
  });
}

function transportDiagnostic(
  error: unknown,
  activationId: string,
  target: string | CallTarget | null,
): ProgramDiagnostic {
  if (error instanceof ProgramServerHostTransportError)
    return routingDiagnostic(error.reason, activationId, target, error.message);
  throw error;
}

/**
 * Host answers that mean the server activation no longer runs there, refused before dispatch: the
 * call never ran, so it may be dispatched again on a re-established route.
 */
function activationGone(error: ProgramServerHostErrorV1): boolean {
  return (
    error.origin === "refusal" &&
    error.code === PROGRAM_SERVER_DISPATCH_REFUSED &&
    (error.reason === "unknown-activation" ||
      error.reason === "retired-activation" ||
      error.reason === "pin-width-shed")
  );
}

/** The activation was disposed while the call ran: gone too, but the call's outcome is unknown. */
const abandonedInFlight = (error: ProgramServerHostErrorV1): boolean =>
  error.origin === "refusal" &&
  error.code === PROGRAM_SERVER_DISPATCH_REFUSED &&
  error.reason === "abandoned-in-flight";

const refusedBy = (error: ProgramServerHostErrorV1, code: string, reason?: string): boolean =>
  error.origin === "refusal" &&
  error.code === code &&
  (reason === undefined || error.reason === reason);

/** KST_PREVIEW_BLOCKS_DATA_ACCESS `program`: the host refused while a server preview holds; nothing ran or was staged. */
const previewHolds = (error: ProgramServerHostErrorV1): boolean =>
  refusedBy(error, "KST_PREVIEW_BLOCKS_DATA_ACCESS") && error.repair?.params?.use === "program";

/** The host activation must be exactly the issued one, or a client could hold an entry id it does not answer. */
function sameActivation(
  activation: ProgramServerHostActivationV1,
  activationId: string,
  target: ServerTarget,
  record: ProgramServerBasisV1,
): boolean {
  const expected = new Set(target.revision.material.serverEntries.map((entry) => entry.entryId));
  const queries = new Set<string>(
    target.revision.material.nativeQuerySources.map((source) => source.querySourceId),
  );
  return (
    activation.activationId === activationId &&
    activation.recordId === record.id &&
    activation.programRevisionId === target.revision.revisionId &&
    activation.sourceReleaseImageId === target.image.releaseImageId &&
    activation.entryIds.length === expected.size &&
    new Set(activation.entryIds).size === expected.size &&
    activation.entryIds.every((id) => expected.has(id)) &&
    activation.querySourceIds.length === queries.size &&
    new Set(activation.querySourceIds).size === queries.size &&
    activation.querySourceIds.every((id) => queries.has(id))
  );
}

const detailOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Why a program has no head: its KST_PROGRAM_ENDED when it was ephemeral and ended, else KST_PROGRAM_HEAD_CONFLICT `missing`. */
async function goneDiagnostic(
  programs: Pick<ProgramService, "ended">,
  programId: string,
): Promise<ProgramDiagnostic> {
  return (await programs.ended(programId)) ?? missingProgramDiagnostic(programId);
}

export function createProgramActivations(ports: ProgramActivationPorts): ProgramActivations {
  const newActivationId = ports.newActivationId ?? (() => globalThis.crypto.randomUUID());
  /** Routable server activations: one main per (host, program, image), stragglers per older revision. */
  const servers = new Map<string, ServerActivation>();
  /** Per main key, the head advance in progress; advances of one main run one at a time. */
  const advancing = new Map<string, Promise<void>>();
  const clients = new Map<string, ClientActivation>();
  const byBrowser = new Map<string, Set<string>>();
  /** Client activation id → the release of its program reference. */
  const references = new Map<string, () => void>();
  /** Opens in flight per browser client; `releaseClient` cancels them. */
  const opening = new Map<string, Set<{ cancelled: boolean }>>();
  /** Server activation id → a retirement its host did not answer yet. */
  const pendingRetires = new Map<string, PendingRetirement>();
  /** Client activations program end detached, until their browser releases them: their KST_PROGRAM_ENDED. */
  const endedClients = new Map<
    string,
    {
      readonly browserClientId: string;
      readonly programId: string;
      readonly diagnostic: ProgramDiagnostic;
    }
  >();
  const listeners = new Set<(event: ProgramChangeEvent) => void>();
  const pendingEvents = new Set<string>();
  const verdictWaitMs = Math.max(0, ports.verdictWaitMs ?? VERDICT_WAIT_MS);
  const updateRetryMs = Math.max(0, ports.updateRetryMs ?? 1_000);
  const previewRetryLimitMs = Math.max(0, ports.previewRetryLimitMs ?? 120_000);
  const resets: ProgramRouteReset[] = [];
  /**
   * Per host key, the server records the host was answered running, newest last (at most
   * `HOST_RECORDS_KEPT`): a fresh activation's message is computed against the newest, so it
   * carries only the units the host lacks.
   */
  const hostRecords = new Map<string, Map<string, ProgramServerBasisV1>>();
  /** The accepted occurrence a client record is issued from, loaded once per issue. */
  const occurrenceAt = async (selector: AcceptedProjectRevisionSelectorV2) => {
    const loaded = await ports.history.loadAcceptedRevision(selector);
    if (
      loaded.kind === "loaded" &&
      (loaded.value.acceptedRevisionId !== selector.acceptedRevisionId ||
        loaded.value.acceptedRecordId !== selector.acceptedRecordId)
    )
      throw new Error("durable accepted history returned another selector");
    return loaded;
  };
  /** Resolves at the reconciler's next change report; a verdict wait re-reads on it. */
  let wakeChange: () => void = () => undefined;
  let nextChange = new Promise<void>((resolve) => {
    wakeChange = resolve;
  });

  // Change events coalesce per microtask: a save and its settlement both report.
  ports.reconciler.observeChanges((programId) => {
    // A save that moved the head off a stream's base ends that stream.
    void Promise.resolve()
      .then(() => streams.headChanged(programId))
      .catch(() => undefined);
    const wake = wakeChange;
    nextChange = new Promise<void>((resolve) => {
      wakeChange = resolve;
    });
    wake();
    if (pendingEvents.size === 0) {
      queueMicrotask(() => {
        const programIds = [...pendingEvents];
        pendingEvents.clear();
        for (const id of programIds) {
          for (const listener of [...listeners]) {
            try {
              listener(Object.freeze({ programId: id }));
            } catch {
              // A listener failure never reaches reconciliation.
            }
          }
        }
      });
    }
    pendingEvents.add(programId);
  });

  // Streamed notices reach every page; each compatible activation reads the candidate.
  const streams = createProgramStreams({
    programs: ports.programs,
    ...(ports.newStreamId === undefined ? {} : { newStreamId: ports.newStreamId }),
    notify({ programId }) {
      const event: ProgramChangeEvent = Object.freeze({
        programId,
        kind: "streamed" as const,
      });
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch {
          // A listener failure never reaches the stream.
        }
      }
    },
  });

  function hostIsActive(host: ProgramServerHostRef): boolean {
    return ports.releases.activeHostKey() === host.key;
  }

  /**
   * Retire one server activation on its host. A transport failure is kept and
   * retried later, at most `RETIRE_ATTEMPTS` times and only while that host is
   * still the active one; any host answer settles it.
   */
  async function retireOnHost(host: ProgramServerHostRef, activationId: string): Promise<void> {
    try {
      await ports.host.retire(host, { activationId });
      pendingRetires.delete(activationId);
    } catch (error) {
      if (!(error instanceof ProgramServerHostTransportError)) throw error;
      const pending = pendingRetires.get(activationId) ?? { host, attempts: 0 };
      pending.attempts += 1;
      if (pending.attempts >= RETIRE_ATTEMPTS || !hostIsActive(host))
        pendingRetires.delete(activationId);
      else pendingRetires.set(activationId, pending);
    }
  }

  async function retryRetirements(): Promise<void> {
    await Promise.all(
      [...pendingRetires].map(([activationId, pending]) =>
        hostIsActive(pending.host)
          ? retireOnHost(pending.host, activationId)
          : Promise.resolve(void pendingRetires.delete(activationId)),
      ),
    );
  }

  /** The server activation stops routing; later calls through its clients refuse locally. */
  function drop(server: ServerActivation): void {
    if (servers.get(server.key) === server) servers.delete(server.key);
  }

  function lost(server: ServerActivation): void {
    server.state = "gone";
    drop(server);
  }

  /** Retire once no client references it; the host drains in-flight calls under its deadlines. */
  function retire(server: ServerActivation): Promise<void> {
    if (server.retired !== undefined) return server.retired;
    drop(server);
    if (server.state !== "gone") server.state = "retiring";
    server.retired = (async () => {
      const ready = await server.ready;
      if (ready.ok && server.state === "retiring")
        await retireOnHost(server.host, server.activationId);
      server.state = "gone";
    })();
    return server.retired;
  }

  /**
   * `activationId` drops its reference to `server` unless it still routes there or its pending
   * update names it. The last reference leaving retires the server activation.
   */
  function unreference(
    server: ServerActivation | null | undefined,
    activationId: string,
  ): Promise<void> | undefined {
    if (server === null || server === undefined) return undefined;
    const client = clients.get(activationId);
    if (client !== undefined && (client.server === server || client.pending?.server === server))
      return undefined;
    server.clients.delete(activationId);
    return server.clients.size === 0 ? retire(server) : undefined;
  }

  function heldOn(host: ProgramServerHostRef, record: ProgramServerBasisV1): void {
    let held = hostRecords.get(host.key);
    if (held === undefined) {
      held = new Map();
      hostRecords.set(host.key, held);
    }
    held.delete(record.id);
    held.set(record.id, record);
    while (held.size > HOST_RECORDS_KEPT) held.delete(held.keys().next().value!);
  }

  /** A record this owner issued that `host` was answered running, or one a live activation there runs. */
  function knownOn(host: ProgramServerHostRef, id: string): ProgramServerBasisV1 | undefined {
    const held = hostRecords.get(host.key)?.get(id);
    if (held !== undefined) return held;
    for (const server of servers.values())
      if (server.host.key === host.key && server.record?.id === id) return server.record;
    return undefined;
  }

  /**
   * Post `issued` against `basis`; when the host refuses KST_SERVER_SUCCESSOR_BASIS_MISMATCH `program` (its records differ from
   * this owner's view, e.g. after a host restart), resend once against the record it names. An
   * activation resends with every unit when this owner does not know that record or the host names
   * none; an update does not, because the host updates only against the record the activation runs.
   */
  async function postSuccessor(
    host: ProgramServerHostRef,
    issued: Extract<Awaited<ReturnType<typeof issueProgramServerSuccessor>>, { readonly ok: true }>,
    basis: ProgramServerBasisV1 | null,
    post: (bytes: Uint8Array) => Promise<ProgramServerHostActivateResultV1>,
    kind: "activate" | "update",
  ): Promise<ProgramServerHostActivateResultV1> {
    const answer = await post(issued.successor(basis));
    if (answer.ok || !refusedBy(answer.error, "KST_SERVER_SUCCESSOR_BASIS_MISMATCH", "program"))
      return answer;
    const named = answer.error.repair?.params?.runningRecordId;
    const known = typeof named === "string" ? knownOn(host, named) : undefined;
    if (known === undefined && kind === "update") return answer;
    const resendBasis = known ?? null;
    if (resendBasis?.id === basis?.id) return answer;
    return await post(issued.successor(resendBasis));
  }

  function startServer(key: string, target: ServerTarget): ServerActivation {
    const activationId = newActivationId();
    let unloaded = false;
    const load: NativeAcceptedProjectHistory["loadAcceptedRevision"] = async (selector) => {
      const loaded = await ports.history.loadAcceptedRevision(selector);
      if (loaded.kind !== "loaded") unloaded = true;
      return loaded;
    };
    const server: ServerActivation = {
      key,
      mainKey: mainKeyOf(target.host, target.programId, target.image.releaseImageId),
      activationId,
      host: target.host,
      programId: target.programId,
      image: target.image,
      target,
      record: undefined,
      clients: new Set(),
      ready: Promise.resolve({ ok: true }),
      state: "starting",
      shed: false,
      retired: undefined,
      failedTargets: new Set(),
      rekeyRefusals: new Map(),
    };
    const activate = async (): Promise<Ready> => {
      // An ended program never starts a server activation again.
      const gone = ports.ended?.(target.programId) ?? null;
      if (gone !== null) return { ok: false, diagnostics: [gone] };
      let issued: Awaited<ReturnType<typeof issueProgramServerSuccessor>>;
      try {
        issued = await issueProgramServerSuccessor(
          { revision: target.revision, selector: target.selector, image: target.image },
          {
            history: { loadAcceptedRevision: load },
            bases: ports.programs,
            newActivationId: () => activationId,
          },
        );
      } catch (error) {
        return {
          ok: false,
          diagnostics: [routingDiagnostic("issuance-failed", activationId, null, detailOf(error))],
        };
      }
      if (!issued.ok)
        return {
          ok: false,
          diagnostics: issued.diagnostics,
          ...(unloaded ? { unloaded: true as const } : {}),
        };
      let answer: ProgramServerHostActivateResultV1;
      try {
        const held = hostRecords.get(target.host.key);
        const latest = held === undefined ? null : ([...held.values()].at(-1) ?? null);
        answer = await postSuccessor(
          target.host,
          issued,
          latest,
          (bytes) => ports.host.activate(target.host, bytes),
          "activate",
        );
      } catch (error) {
        // The host may have admitted it before the answer was lost.
        await retireOnHost(target.host, activationId);
        return { ok: false, diagnostics: [transportDiagnostic(error, activationId, null)] };
      }
      if (!answer.ok)
        return { ok: false, diagnostics: [diagnosticOfHostError(answer.error, activationId)] };
      if (!sameActivation(answer.activation, activationId, target, issued.record)) {
        await retireOnHost(target.host, activationId);
        return {
          ok: false,
          diagnostics: [
            routingDiagnostic(
              "host-answer-invalid",
              activationId,
              null,
              "host activation differs from the issued record's identity, source image or entries",
            ),
          ],
        };
      }
      server.record = issued.record;
      heldOn(target.host, issued.record);
      return { ok: true };
    };
    server.ready = activate().catch((error: unknown) => ({
      ok: false as const,
      diagnostics: [routingDiagnostic("issuance-failed", activationId, null, detailOf(error))],
    }));
    void server.ready.then((ready) => {
      if (ready.ok) {
        if (server.state === "starting") server.state = "live";
      } else {
        lost(server);
      }
    });
    return server;
  }

  /**
   * The activation a client of `target.revision` routes to on `target.image`, registered with no
   * await between lookup and insert so racing callers share it: the main when it runs that
   * revision or none exists (it starts as the main), else a straggler of that revision.
   */
  function claim(target: ServerTarget): ServerActivation {
    const slot = slotOf(target);
    if (slot.kind === "shared") return slot.server;
    const started = startServer(slot.key, target);
    servers.set(slot.key, started);
    return started;
  }

  /**
   * Where `claim(target)` routes: an activation it shares, or the free key a new one takes (the
   * main key when no main exists, else the straggler key of the revision).
   */
  function slotOf(
    target: ServerTarget,
  ):
    | { readonly kind: "shared"; readonly server: ServerActivation }
    | { readonly kind: "free"; readonly key: string } {
    const mainKey = mainKeyOf(target.host, target.programId, target.image.releaseImageId);
    const main = servers.get(mainKey);
    if (main === undefined) return { kind: "free", key: mainKey };
    if (main.target.revision.revisionId === target.revision.revisionId)
      return { kind: "shared", server: main };
    const key = stragglerKeyOf(mainKey, target.revision.revisionId);
    const straggler = servers.get(key);
    return straggler === undefined ? { kind: "free", key } : { kind: "shared", server: straggler };
  }

  type Rekeyed =
    | { readonly kind: "rekeyed" }
    /** Not attempted: the rebind claims as before (the image already moved, or the slot is taken). */
    | { readonly kind: "skipped" }
    /** The host kept the activation on its image, or lost it: the client starts fresh, coded. */
    | { readonly kind: "reset"; readonly diagnostic: ProgramDiagnostic };

  /**
   * Move `server` in place to `image` on its own host, keeping its activation and module
   * state, when the rebinding client's revision is the one it runs and the successor image has no
   * activation the client would share. The host accepts only an unchanged-execution alias of the
   * activation's generation (else KST_PROGRAM_SERVER_UPDATE_REFUSED `image-mismatch`, nothing moves). Runs on the main's
   * serial queue, so a second client of `server` waits and then finds it moved.
   */
  async function rekeyNow(
    server: ServerActivation,
    client: ClientActivation,
    release: ProgramActivationRelease,
    image: ProgramServerSourceImage,
  ): Promise<Rekeyed> {
    const skipped: Rekeyed = Object.freeze({ kind: "skipped" as const });
    if (
      server.state !== "live" ||
      server.record === undefined ||
      server.host.key !== release.host.key ||
      server.image.releaseImageId === image.releaseImageId ||
      server.target.revision.revisionId !== client.revision.revisionId
    ) {
      return skipped;
    }
    const target: ServerTarget = Object.freeze({
      ...server.target,
      selector: release.selector,
      image,
    });
    if (slotOf(target).kind === "shared") return skipped;
    let issued: Awaited<ReturnType<typeof issueProgramServerSuccessor>>;
    try {
      issued = await issueProgramServerSuccessor(
        { revision: target.revision, selector: target.selector, image },
        {
          history: ports.history,
          bases: ports.programs,
          newActivationId: () => server.activationId,
        },
      );
    } catch {
      // The rebind's own claim issues again and refuses with its code.
      return skipped;
    }
    if (!issued.ok || server.state !== "live" || server.record === undefined) return skipped;
    let answer: ProgramServerHostActivateResultV1;
    try {
      answer = await postSuccessor(
        server.host,
        issued,
        server.record,
        (bytes) => ports.host.update(server.host, bytes),
        "update",
      );
    } catch (error) {
      if (!(error instanceof ProgramServerHostTransportError)) throw error;
      // A lost answer: the host may run it on either image. Its clients re-establish, coded.
      abandon(server);
      return {
        kind: "reset",
        diagnostic: dispatchDiagnostic("retired-activation", client.activationId, null),
      };
    }
    if (!answer.ok) {
      const diagnostic = diagnosticOfHostError(answer.error, server.activationId);
      if (activationGone(answer.error)) {
        lost(server);
        if (answer.error.reason === "pin-width-shed") server.shed = true;
      } else {
        server.rekeyRefusals.set(image.releaseImageId, diagnostic);
      }
      return { kind: "reset", diagnostic };
    }
    if (!sameActivation(answer.activation, server.activationId, target, issued.record)) {
      abandon(server);
      return {
        kind: "reset",
        diagnostic: routingDiagnostic(
          "host-answer-invalid",
          server.activationId,
          null,
          "host rekey answer differs from the issued record's identity, source image or entries",
        ),
      };
    }
    drop(server);
    server.image = image;
    server.mainKey = mainKeyOf(server.host, server.programId, image.releaseImageId);
    server.target = target;
    server.record = issued.record;
    heldOn(server.host, issued.record);
    // The successor slot is taken only when another open claimed it while the host answered: this
    // one then routes its own clients without a key, as a demoted main does.
    const slot = slotOf(target);
    server.key =
      slot.kind === "free" ? slot.key : stragglerKeyOf(server.mainKey, target.revision.revisionId);
    if (slot.kind === "free") servers.set(slot.key, server);
    return Object.freeze({ kind: "rekeyed" as const });
  }

  /** A main that cannot follow in place keeps serving its clients as the straggler of its revision. */
  function demote(server: ServerActivation): void {
    drop(server);
    const key = stragglerKeyOf(server.mainKey, server.target.revision.revisionId);
    server.key = key;
    // An older straggler of the same revision keeps the key; this one still routes its own clients.
    if (!servers.has(key)) servers.set(key, server);
    if (server.clients.size === 0) void retire(server);
  }

  /** The host's state of `server` is unknown (a lost or repeated answer): stop routing to it and retire it. */
  function abandon(server: ServerActivation): void {
    lost(server);
    void retireOnHost(server.host, server.activationId);
  }

  /** What a client of `revision` on `server`'s image runs when it must leave `server` for a straggler. */
  function stragglerTarget(
    server: ServerActivation,
    running: ServerTarget,
    client: ClientActivation,
    revision: ServerRevision,
  ): ServerTarget {
    return revision.revisionId === running.revision.revisionId
      ? running
      : Object.freeze({
          host: server.host,
          programId: server.programId,
          revision,
          selector: client.release.selector,
          image: server.image,
        });
  }

  /**
   * Update the live main in place to `target`. Nothing moves
   * before the host answered. On success every other client whose revision is not the target,
   * routed or pending, moves to a straggler of its revision: one activation runs one revision, and
   * the updated main keeps its unchanged module state for the clients that follow the head. The
   * requesting mount (`holder`) stays: its page holds its calls until it reports, and the report
   * moves it to a straggler only if its instance kept the previous revision. `notHead` answers a
   * refusal once `target` is no longer the saved head; it is read again before each retry of a
   * KST_PREVIEW_BLOCKS_DATA_ACCESS `program` refusal, which may wait for a server preview to end.
   */
  async function updateInPlace(
    current: ServerActivation,
    target: ServerTarget,
    holder: string,
    purpose: AdvancePurpose,
    notHead: () => Promise<Advanced | undefined>,
  ): Promise<InPlace> {
    const refused = (diagnostics: readonly ProgramDiagnostic[]): InPlace =>
      Object.freeze({ kind: "refused" as const, diagnostics: Object.freeze([...diagnostics]) });
    const running = current.target;
    // The same target already reverted here: the main keeps its route, the head starts fresh.
    if (current.failedTargets.has(target.revision.revisionId)) {
      demote(current);
      return { kind: "replace" };
    }
    let issued: Awaited<ReturnType<typeof issueProgramServerSuccessor>>;
    try {
      issued = await issueProgramServerSuccessor(
        { revision: target.revision, selector: target.selector, image: current.image },
        {
          history: ports.history,
          bases: ports.programs,
          newActivationId: () => current.activationId,
        },
      );
    } catch (error) {
      return refused([
        routingDiagnostic("issuance-failed", current.activationId, null, detailOf(error)),
      ]);
    }
    if (!issued.ok) return refused(issued.diagnostics);
    let answer: ProgramServerHostActivateResultV1 | undefined;
    // `update-in-progress` is retried once, after a bounded wait for the host's pending update to
    // settle; a second one means the host is applying an update this owner does not know about.
    // KST_PREVIEW_BLOCKS_DATA_ACCESS `program` is retried until the server preview ends, within `previewRetryLimitMs`.
    const previewRetryUntil = Date.now() + previewRetryLimitMs;
    const retryWait = () => new Promise((resolve) => setTimeout(resolve, updateRetryMs));
    for (let inProgressRetried = false; ;) {
      try {
        // The host runs `current.record` for this activation: the update carries only what it lacks.
        answer = await postSuccessor(
          current.host,
          issued,
          current.record ?? null,
          (bytes) => ports.host.update(current.host, bytes),
          "update",
        );
      } catch (error) {
        // A lost answer: the host may run either revision now.
        abandon(current);
        return refused([transportDiagnostic(error, current.activationId, null)]);
      }
      if (answer.ok) break;
      if (
        refusedBy(answer.error, "KST_PROGRAM_SERVER_UPDATE_REFUSED", "update-in-progress") &&
        !inProgressRetried
      ) {
        inProgressRetried = true;
        await retryWait();
        continue;
      }
      if (previewHolds(answer.error) && Date.now() + updateRetryMs <= previewRetryUntil) {
        workCount("project-service.program.update.preview-retry");
        await retryWait();
        // A head that moved while the preview held belongs to a later advance; the main stays.
        const stale = await notHead();
        if (stale !== undefined && !stale.ok) return refused(stale.diagnostics);
        continue;
      }
      break;
    }
    if (answer === undefined) throw new Error("unreachable: no update answer");
    if (!answer.ok) {
      if (activationGone(answer.error)) {
        lost(current);
        if (answer.error.reason === "pin-width-shed") current.shed = true;
        return { kind: "replace" };
      }
      if (refusedBy(answer.error, "KST_PROGRAM_SERVER_UPDATE_REFUSED", "update-in-progress")) {
        abandon(current);
        return refused([diagnosticOfHostError(answer.error, current.activationId)]);
      }
      // The host does not hold the records this update names (KST_SERVER_SUCCESSOR_BASIS_MISMATCH for a record this owner does
      // not know, KST_HISTORY_INTEGRITY_FAILED for units it no longer holds): the running instance is untouched but
      // cannot follow, so the target starts fresh and the requester's lost state is recorded.
      if (
        refusedBy(answer.error, "KST_SERVER_SUCCESSOR_BASIS_MISMATCH") ||
        refusedBy(answer.error, "KST_HISTORY_INTEGRITY_FAILED")
      ) {
        demote(current);
        return purpose === "update"
          ? { kind: "replace", reset: diagnosticOfHostError(answer.error, current.activationId) }
          : { kind: "replace" };
      }
      // Not appliable in place (module set, roster, statement, profile): a fresh main starts at the
      // target and the old main keeps its clients and their state as the straggler of its revision.
      if (refusedBy(answer.error, "KST_PROGRAM_SERVER_UPDATE_REFUSED")) {
        demote(current);
        return { kind: "replace" };
      }
      if (refusedBy(answer.error, "KST_PROGRAM_SERVER_INIT_FAILED")) {
        // Reverted in place: the main keeps running its revision. A later advance to this target
        // starts it fresh instead; an open has no route of its own to protect, so it does now.
        current.failedTargets.add(target.revision.revisionId);
        if (purpose === "open") {
          demote(current);
          return { kind: "replace" };
        }
      }
      return refused([
        notUpdatedDiagnostic(
          "server-update-failed",
          current.programId,
          holder,
          target.revision.revisionId,
        ),
        diagnosticOfHostError(answer.error, current.activationId),
      ]);
    }
    if (
      !sameActivation(
        answer.activation,
        current.activationId,
        { ...target, image: current.image },
        issued.record,
      )
    ) {
      // The host's instance state is unknown: stop routing to it rather than dispatch against a guess.
      abandon(current);
      return refused([
        routingDiagnostic(
          "host-answer-invalid",
          current.activationId,
          null,
          "host update answer differs from the issued record's identity, source image or entries",
        ),
      ]);
    }
    current.target = Object.freeze({ ...target, image: current.image });
    current.record = issued.record;
    heldOn(current.host, issued.record);
    const next = target.revision.revisionId;
    for (const client of [...clients.values()]) {
      if (client.activationId === holder) continue;
      if (client.server === current && client.revision.revisionId !== next) {
        const straggler = claim(stragglerTarget(current, running, client, client.revision));
        client.server = straggler;
        straggler.clients.add(client.activationId);
      }
      const pending = client.pending;
      if (pending?.server === current && pending.revision.revisionId !== next) {
        const straggler = claim(stragglerTarget(current, running, client, pending.revision));
        pending.server = straggler;
        straggler.clients.add(client.activationId);
      }
      // No retirement here: the holder references the main once this answers.
      if (client.server !== current && client.pending?.server !== current)
        current.clients.delete(client.activationId);
    }
    return { kind: "updated" };
  }

  /**
   * Make the main of (host, program, image) run `target` and reference it for `holder`: the main
   * already runs it, updates in place, or a fresh one starts. Advances of one main are serial, and
   * each re-reads the saved head first: a target that is no longer the head never moves the main.
   */
  function advanceMain(
    target: ServerTarget,
    holder: string,
    purpose: AdvancePurpose,
  ): Promise<Advanced> {
    const key = mainKeyOf(target.host, target.programId, target.image.releaseImageId);
    return onMain(
      key,
      () => advanceNow(target, key, holder, purpose, 0),
      (error): Advanced => ({
        ok: false,
        diagnostics: [routingDiagnostic("issuance-failed", null, null, detailOf(error))],
      }),
    );
  }

  /** `work` runs after the moves of the main `key` already queued (advances and rekeys) settled. */
  function onMain<T>(
    key: string,
    work: () => Promise<T>,
    failed: (error: unknown) => T,
  ): Promise<T> {
    const run = (advancing.get(key) ?? Promise.resolve()).then(work).catch(failed);
    const settled = run.then(() => undefined);
    advancing.set(key, settled);
    void settled.then(() => {
      if (advancing.get(key) === settled) advancing.delete(key);
    });
    return run;
  }

  async function advanceNow(
    target: ServerTarget,
    key: string,
    holder: string,
    purpose: AdvancePurpose,
    attempt: number,
  ): Promise<Advanced> {
    const held = (server: ServerActivation): Advanced => {
      server.clients.add(holder);
      return Object.freeze({ ok: true as const, server });
    };
    const refused = (diagnostics: readonly ProgramDiagnostic[]): Advanced =>
      Object.freeze({ ok: false as const, diagnostics: Object.freeze([...diagnostics]) });
    const notHead = async (): Promise<Advanced | undefined> => {
      const program = await ports.programs.open(target.programId);
      if (program === null)
        return refused([await goneDiagnostic(ports.programs, target.programId)]);
      return program.head.revisionId === target.revision.revisionId
        ? undefined
        : refused([pendingDiagnostic("head-moved", target.programId, target.selector)]);
    };
    const current = servers.get(key);
    /** The holder's coded state loss when its main could not follow in place. */
    let reset: { readonly lost: string; readonly diagnostic: ProgramDiagnostic } | undefined;
    if (current !== undefined) {
      // Referenced while it starts or updates, so no other client's release retires it meanwhile.
      current.clients.add(holder);
      const ready = await current.ready;
      if (ready.ok && current.state === "live" && servers.get(key) === current) {
        if (current.target.revision.revisionId === target.revision.revisionId) return held(current);
        const stale = await notHead();
        if (stale !== undefined) {
          void unreference(current, holder);
          return stale;
        }
        const moved = await updateInPlace(current, target, holder, purpose, notHead);
        if (moved.kind === "updated") return held(current);
        void unreference(current, holder);
        if (moved.kind === "refused") return refused(moved.diagnostics);
        if (moved.reset !== undefined)
          reset = { lost: current.activationId, diagnostic: moved.reset };
      } else {
        void unreference(current, holder);
        // A main claimed while this waited (another open or rebind) is judged again, once.
        const now = servers.get(key);
        if (now !== undefined && now !== current && attempt === 0)
          return advanceNow(target, key, holder, purpose, 1);
        if (now !== undefined && now !== current) {
          return refused([
            routingDiagnostic(
              "issuance-failed",
              null,
              null,
              "the program's main server activation kept changing during the update",
            ),
          ]);
        }
      }
    }
    const stale = await notHead();
    if (stale !== undefined) return stale;
    // Claimed while the head was read: judged again, once.
    if (servers.has(key) && attempt === 0) return advanceNow(target, key, holder, purpose, 1);
    if (servers.has(key)) {
      return refused([
        routingDiagnostic(
          "issuance-failed",
          null,
          null,
          "the program's main server activation kept changing during the update",
        ),
      ]);
    }
    const fresh = startServer(key, target);
    servers.set(key, fresh);
    fresh.clients.add(holder);
    const ready = await fresh.ready;
    if (!ready.ok) {
      fresh.clients.delete(holder);
      return refused(ready.diagnostics);
    }
    if (reset !== undefined)
      recordReset(holder, target.programId, reset.lost, fresh.activationId, reset.diagnostic);
    return Object.freeze({ ok: true as const, server: fresh });
  }

  /** Keep one route re-establishment for `routeResets()`: the client's server state started over. */
  function recordReset(
    activationId: string,
    programId: string,
    lostServerActivationId: string,
    serverActivationId: string,
    diagnostic: ProgramDiagnostic,
  ): void {
    resets.push(
      Object.freeze({
        activationId,
        programId,
        lostServerActivationId,
        serverActivationId,
        diagnostic,
      }),
    );
    while (resets.length > ROUTE_RESETS_KEPT) resets.shift();
  }

  function attach(client: ClientActivation): void {
    clients.set(client.activationId, client);
    let owned = byBrowser.get(client.browserClientId);
    if (owned === undefined) byBrowser.set(client.browserClientId, (owned = new Set()));
    owned.add(client.activationId);
    client.server?.clients.add(client.activationId);
    const reference = ports.reference?.(client.programId);
    if (reference !== undefined) references.set(client.activationId, reference);
  }

  /** Remove one client activation; returns the retirements its references were the last of. */
  function detach(client: ClientActivation): Promise<void> | undefined {
    if (clients.get(client.activationId) !== client) return undefined;
    clients.delete(client.activationId);
    const owned = byBrowser.get(client.browserClientId);
    owned?.delete(client.activationId);
    if (owned?.size === 0) byBrowser.delete(client.browserClientId);
    references.get(client.activationId)?.();
    references.delete(client.activationId);
    const retirements = [
      unreference(client.server, client.activationId),
      unreference(client.pending?.server, client.activationId),
    ].filter((retirement): retirement is Promise<void> => retirement !== undefined);
    return retirements.length === 0 ? undefined : Promise.all(retirements).then(() => undefined);
  }

  /** The gate's refusal, with `image-not-current` for the active release read as promotion lag. */
  function gateRefusal(programId: string, basis: Extract<ProgramActivationBasis, { ok: false }>) {
    return basis.diagnostics.map((row) => {
      const params = row.repair.params as
        | {
            readonly reason?: unknown;
            readonly acceptedRevisionId?: unknown;
            readonly acceptedRecordId?: unknown;
          }
        | undefined;
      if (row.code !== "KST_PROGRAM_IMAGE_NOT_CURRENT" || params?.reason !== "image-not-current")
        return row;
      return pendingDiagnostic(
        "release-pending",
        programId,
        typeof params.acceptedRevisionId === "string" && typeof params.acceptedRecordId === "string"
          ? ({
              acceptedRevisionId: params.acceptedRevisionId,
              acceptedRecordId: params.acceptedRecordId,
            } as AcceptedProjectRevisionSelectorV2)
          : null,
      );
    });
  }

  async function open(request: ProgramActivationOpenRequest): Promise<ProgramActivationOpenResult> {
    const token = { cancelled: false };
    let inFlight = opening.get(request.browserClientId);
    if (inFlight === undefined) opening.set(request.browserClientId, (inFlight = new Set()));
    inFlight.add(token);
    try {
      return await openFor(request, token);
    } finally {
      inFlight.delete(token);
      if (inFlight.size === 0 && opening.get(request.browserClientId) === inFlight)
        opening.delete(request.browserClientId);
    }
  }

  /**
   * The exact revision a selection entry names, issued at
   * the release's occurrence. The gateway checked that the selection for that occurrence executes
   * it; a revision the program's history lacks refuses as missing.
   */
  async function pinnedBasis(
    programId: string,
    revisionId: string,
    selector: AcceptedProjectRevisionSelectorV2,
  ) {
    const history =
      ports.programs.history === undefined
        ? null
        : await ports.programs.history(
            programId as Parameters<NonNullable<typeof ports.programs.history>>[0],
          );
    const revision = history?.find((row) => row.revisionId === revisionId);
    if (revision === undefined) {
      return Object.freeze({
        ok: false as const,
        diagnostics: Object.freeze([
          routingDiagnostic(
            "image-unavailable",
            null,
            null,
            `revision ${revisionId} of ${programId} is not in its history`,
          ),
        ]),
      });
    }
    return Object.freeze({ ok: true as const, selector, revision });
  }

  /**
   * The records issued to a live activation of `browserClientId` that holds `have`: the basis of a
   * new activation's message when the page names a record it runs elsewhere (an attachment's
   * revision update opens a new activation while the running one serves).
   */
  function browserRecords(
    browserClientId: string,
    have: string | null,
  ): Map<string, ProgramClientRecordV1> | undefined {
    if (have === null) return undefined;
    for (const client of clients.values()) {
      if (client.browserClientId === browserClientId && client.records.has(have))
        return client.records;
    }
    return undefined;
  }

  async function openFor(
    request: ProgramActivationOpenRequest,
    token: { readonly cancelled: boolean },
  ): Promise<ProgramActivationOpenResult> {
    const refused = (diagnostics: readonly ProgramDiagnostic[]): ProgramActivationOpenResult =>
      Object.freeze({ ok: false as const, diagnostics: Object.freeze([...diagnostics]) });
    let release: ProgramActivationRelease | null;
    try {
      release = await ports.releases.resolve(request.release);
    } catch (error) {
      return refused([
        routingDiagnostic(
          "image-unavailable",
          null,
          null,
          `release not resolved: ${detailOf(error)}`,
        ),
      ]);
    }
    if (release === null)
      return refused([pendingDiagnostic("image-not-current", request.programId, null)]);
    await retryRetirements();

    const pinned = request.revisionId;
    const savedBasis =
      pinned !== undefined
        ? await pinnedBasis(request.programId, pinned, release.selector)
        : await ports.reconciler.activationBasis({
            programId: request.programId,
            selector: release.selector,
            ...(request.waitMs === undefined ? {} : { waitMs: request.waitMs }),
          });
    const preview = pinned !== undefined ? undefined : streams.active(request.programId);
    // A new program (a durable one before its first save, an ephemeral one before its first
    // settlement) runs its first qualified client candidate; once a settled head exists,
    // the gate's basis is the settled head and a preview reaches its mounts through `stream`.
    // Only a program with no head yet: an ended one (KST_PROGRAM_ENDED) never previews.
    const firstPreview =
      !savedBasis.ok &&
      savedBasis.diagnostics.some(
        (row) =>
          row.code === "KST_PROGRAM_HEAD_CONFLICT" &&
          (row.repair.params as { readonly reason?: unknown } | undefined)?.reason === "missing",
      ) &&
      preview?.expectedHead === null &&
      preview.candidate !== undefined &&
      preview.candidate.material.serverEntries.length === 0 &&
      preview.candidate.material.nativeQuerySources.length === 0;
    const firstCandidate = firstPreview ? preview!.candidate! : undefined;
    const basis = firstPreview
      ? {
          ok: true as const,
          selector: release.selector,
          revision: {
            revisionId: firstCandidate!.revisionId,
            baseRevisionId: null,
            material: firstCandidate!.material,
          },
        }
      : savedBasis;
    if (!basis.ok) return refused(gateRefusal(request.programId, basis));

    // The client image is the one delivered from the gated occurrence.
    const client = await issueProgramClientSuccessor(
      {
        revision: basis.revision,
        occurrence: await occurrenceAt(basis.selector),
        unsaved: firstPreview,
      },
      { bases: ports.programs, newActivationId },
    );
    if (!client.ok) return refused(client.diagnostics);
    const activationId = client.activationId;
    const cancelled = () => refused([dispatchDiagnostic("retired-activation", activationId, null)]);

    let server: ServerActivation | null = null;
    if (
      basis.revision.material.serverEntries.length > 0 ||
      basis.revision.material.nativeQuerySources.length > 0
    ) {
      let image: ProgramServerSourceImage;
      try {
        image = await release.serverImage();
      } catch (error) {
        return refused([
          routingDiagnostic(
            "image-unavailable",
            null,
            null,
            `server image not derived: ${detailOf(error)}`,
          ),
        ]);
      }
      // The browser client left while this open was in flight: register nothing.
      if (token.cancelled) return cancelled();
      const target: ServerTarget = Object.freeze({
        host: release.host,
        programId: request.programId,
        revision: basis.revision,
        selector: basis.selector,
        image,
      });
      const main = servers.get(mainKeyOf(release.host, request.programId, image.releaseImageId));
      // A pinned revision never moves the main: it joins it or runs as a straggler of its revision.
      if (
        pinned !== undefined ||
        main === undefined ||
        main.target.revision.revisionId === basis.revision.revisionId
      ) {
        // No await between lookup and registration: racing opens share one server activation.
        server = claim(target);
      } else {
        // The saved head moved past the main's revision: the main follows it before this client joins.
        const advanced = await advanceMain(target, activationId, "open");
        if (!advanced.ok) return refused(advanced.diagnostics);
        server = advanced.server;
        if (token.cancelled) {
          await unreference(server, activationId);
          return cancelled();
        }
      }
    } else if (token.cancelled) {
      return cancelled();
    }
    // The record the page names, issued to another live activation of this browser, is one this
    // activation may serve too: an attachment reroutes its running record to a new activation after
    // a reveal and releases the old one, and its later revision update names that record.
    const have = request.interpreted.have;
    const named =
      have === null ? undefined : browserRecords(request.browserClientId, have)?.get(have);
    const entry: ClientActivation = {
      activationId,
      browserClientId: request.browserClientId,
      programId: request.programId,
      revision: basis.revision,
      release,
      page: request.release,
      server,
      pending: undefined,
      serial: Promise.resolve(),
      stream: firstPreview
        ? {
            streamId: preview!.streamId,
            running: basis.revision,
            issued: basis.revision,
            headTried: false,
          }
        : undefined,
      ...(firstPreview ? { previewOnly: true } : {}),
      records: new Map([
        ...(named === undefined ? [] : [[named.id, named] as const]),
        [client.record.id, client.record],
      ]),
      libraries: librariesOf([...(named === undefined ? [] : [named]), client.record]),
    };
    attach(entry);

    const ready = server === null ? null : await server.ready;
    // The program ended while this open ran; its end may have detached this
    // reference already. The browser never learns this activation, so no KST_PROGRAM_ENDED is remembered for it.
    const gone = ports.ended?.(request.programId) ?? null;
    if (gone !== null) {
      endedClients.delete(activationId);
      await detach(entry);
      return refused([gone]);
    }
    if (ready !== null && !ready.ok) {
      void detach(entry);
      return refused(ready.diagnostics);
    }
    // `releaseClient` detached the reference while it was starting.
    if (token.cancelled || clients.get(activationId) !== entry) {
      await detach(entry);
      return cancelled();
    }
    if (pinned !== undefined) {
      return Object.freeze({
        ok: true as const,
        activationId,
        revisionId: basis.revision.revisionId,
        successor: successorFor(
          browserRecords(request.browserClientId, request.interpreted.have),
          client,
          request.interpreted,
        ),
        styleCandidates: client.styleCandidates,
      });
    }
    // The gate again, without waiting: a head or occurrence that moved while
    // this open ran would hand the client a revision that is no longer current.
    const again = await ports.reconciler.activationBasis({
      programId: request.programId,
      selector: release.selector,
      waitMs: 0,
    });
    if (
      !firstPreview &&
      (!again.ok ||
        again.revision.revisionId !== basis.revision.revisionId ||
        again.selector.acceptedRevisionId !== basis.selector.acceptedRevisionId ||
        again.selector.acceptedRecordId !== basis.selector.acceptedRecordId)
    ) {
      await detach(entry);
      return refused(
        again.ok
          ? [pendingDiagnostic("head-moved", request.programId, again.selector)]
          : gateRefusal(request.programId, again),
      );
    }
    return Object.freeze({
      ok: true as const,
      activationId,
      revisionId: basis.revision.revisionId,
      successor: successorFor(
        browserRecords(request.browserClientId, request.interpreted.have),
        client,
        request.interpreted,
        firstCandidate === undefined
          ? undefined
          : {
              streamId: preview!.streamId,
              seq: firstCandidate.seq,
              ...(firstCandidate.partialProjectionId === undefined
                ? {}
                : { partialProjectionId: firstCandidate.partialProjectionId }),
            },
      ),
      styleCandidates: client.styleCandidates,
    });
  }

  /** Resolves once the advance of `server`'s main in progress, if any, settled. */
  const advanceSettled = (server: ServerActivation): Promise<void> =>
    advancing.get(server.mainKey) ?? Promise.resolve();

  /**
   * A host dispatch refusal as the page sees it: the client activation id, never the server
   * activation's, and the host's reason when it is one of KST_PROGRAM_DISPATCH_REFUSED's.
   */
  function clientFacing(
    answer: ProgramServerHostInvokeResultV1,
    client: ClientActivation,
    target: CallTarget,
  ): ProgramActivationCallResult {
    if (answer.ok || !refusedBy(answer.error, PROGRAM_SERVER_DISPATCH_REFUSED)) return answer;
    const reason = answer.error.reason;
    if (reason === undefined || !DISPATCH_REASONS.has(reason)) return answer;
    return {
      ok: false,
      error: hostErrorOf(dispatchDiagnostic(reason as DispatchReason, client.activationId, target)),
    };
  }

  async function call(request: ProgramActivationCallRequest): Promise<ProgramActivationCallResult> {
    const target = callTargetOf(request);
    const refuse = (reason: DispatchReason): ProgramActivationCallResult => ({
      ok: false,
      error: hostErrorOf(dispatchDiagnostic(reason, request.activationId, target)),
    });
    const failed = (diagnostic: ProgramDiagnostic): ProgramActivationCallResult => ({
      ok: false,
      error: hostErrorOf(diagnostic),
    });
    const client = clients.get(request.activationId);
    if (client === undefined || client.browserClientId !== request.browserClientId) {
      const gone = endedClient(request.activationId, request.browserClientId);
      return gone === undefined ? refuse("unknown-activation") : failed(gone);
    }
    // A page that shows a partial preview (its own mark, which a program mount's partial sets too,
    // or the gateway's) calls no entry: an entry may write and carries no effects. A query reads.
    if (request.querySourceId === undefined && request.partialPreview === true)
      return failed(partialPreviewRefusal);
    // Streamed client code may name a server entry only its unsaved candidate has.
    // Server declarations apply at save, so such a call never reaches a host.
    const admitted =
      request.querySourceId === undefined
        ? client.revision.material.serverEntries.some((entry) => entry.entryId === request.entryId)
        : client.revision.material.nativeQuerySources.some(
            (source) => source.querySourceId === request.querySourceId,
          );
    if (client.stream !== undefined && !admitted) {
      return failed(
        programStreamDiagnostic("server-entry-unsaved", {
          programId: client.programId,
          streamId: client.stream.streamId,
          activationId: client.activationId,
          ...target,
        }),
      );
    }
    // Query sources require this saved roster. The host owns an entry's supersession history.
    if ((request.querySourceId !== undefined && !admitted) || client.server === null)
      return refuse("unknown-entry");
    const userScope = (ports.ownerOf?.(client.programId) ?? null) !== null;
    const invoke = async (on: ServerActivation): Promise<ProgramServerHostInvokeResultV1> => {
      let answer: ProgramServerHostInvokeResultV1;
      try {
        answer = await ports.host.invoke(on.host, {
          activationId: on.activationId,
          ...target,
          args: request.args,
          ...(request.mintUserToken === undefined ? {} : { userToken: request.mintUserToken() }),
          ...(userScope ? { userScope: true as const } : {}),
        });
      } catch (error) {
        // A host that is no longer the active one does not come back for this route: the next
        // call re-establishes it. This one may have run, so it is not retried.
        if (!hostIsActive(on.host)) lost(on);
        return failed(transportDiagnostic(error, request.activationId, target));
      }
      // The host no longer runs it (restart, shed, retirement while the call ran): stop routing to it.
      if (
        !answer.ok &&
        (activationGone(answer.error) || abandonedInFlight(answer.error)) &&
        on.state === "live"
      ) {
        lost(on);
        if (answer.error.reason === "pin-width-shed") on.shed = true;
      }
      return answer;
    };
    for (let attempt = 0; ; attempt += 1) {
      const routed = await ensureRoute(client);
      if (!routed.ok) return failed(routeFailure(client, routed));
      let server: ServerActivation | null = client.server;
      if (server === null) return refuse("unknown-entry");
      let ready = await server.ready;
      // A rebind or a re-established route moved it while this call waited.
      if (
        (!ready.ok || server.state !== "live") &&
        client.server !== null &&
        client.server !== server
      ) {
        server = client.server;
        ready = await server.ready;
      }
      if (!ready.ok)
        return failed(
          ready.diagnostics[0] ??
            dispatchDiagnostic("retired-activation", client.activationId, null),
        );
      if (server.state !== "live") {
        if (attempt === 0) continue;
        return refuse("retired-activation");
      }
      const answer = await invoke(server);
      // A call the host refused as unknown or retired before dispatch never ran: once more on the
      // re-established route. One abandoned while it ran (`abandoned-in-flight`) is never retried:
      // it may have had its effects; the page gets the unknown outcome and the mount keeps running.
      if (
        !answer.ok &&
        activationGone(answer.error) &&
        attempt === 0 &&
        answer.error.reason !== "pin-width-shed"
      ) {
        continue;
      }
      // The main updated in place while this call was on its way, and the client left it
      // for a straggler of its revision. The route moved, not the entry: retry once on the client's
      // route now, never across revisions.
      if (
        !answer.ok &&
        refusedBy(answer.error, PROGRAM_SERVER_DISPATCH_REFUSED, "superseded-entry")
      ) {
        await advanceSettled(server);
        const moved = client.server;
        if (
          moved !== null &&
          moved !== server &&
          moved.target.revision.revisionId === client.revision.revisionId &&
          (await moved.ready).ok &&
          moved.state === "live"
        ) {
          return clientFacing(await invoke(moved), client, target);
        }
      }
      return clientFacing(answer, client, target);
    }
  }

  async function release(request: {
    readonly browserClientId: string;
    readonly activationIds: readonly string[];
  }): Promise<void> {
    const retirements: Promise<void>[] = [retryRetirements()];
    for (const activationId of request.activationIds) {
      if (endedClients.get(activationId)?.browserClientId === request.browserClientId)
        endedClients.delete(activationId);
      const client = clients.get(activationId);
      if (client === undefined || client.browserClientId !== request.browserClientId) continue;
      const retirement = detach(client);
      if (retirement !== undefined) retirements.push(retirement);
    }
    await Promise.all(retirements);
  }

  /**
   * Why a judged revision does not run at `selector`: KST_PROGRAM_SUSPENDED with the suspension's diagnostics, or,
   * when it only needs the head's qualified successor (KST_PROGRAM_SUCCESSOR_REQUIRED `successor-required`), the retryable
   * KST_PROGRAM_ACTIVATION_NOT_READY `successor-pending`: the activation that judged it writes that successor.
   */
  function refusalOf(
    programId: string,
    verdict: ProgramOccurrenceVerdict,
    selector: AcceptedProjectRevisionSelectorV2,
  ): readonly ProgramDiagnostic[] {
    if (isSuccessorRequired(verdict.diagnostics))
      return [pendingDiagnostic("successor-pending", programId, selector)];
    return [suspendedDiagnostic(programId, verdict.revisionId, selector), ...verdict.diagnostics];
  }

  /** `work` settles by `ms`, or answers `timedOut`. */
  async function within<T, U>(work: Promise<T>, ms: number, timedOut: U): Promise<T | U> {
    if (ms <= 0) return timedOut;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<U>((resolve) => {
          timer = setTimeout(() => resolve(timedOut), ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The reconciler's prepared or settled verdict of the current head at `selector`, waited for up
   * to the bound and re-read at each reconciler change. `pending` when none arrived in time or a
   * store read failed: no verdict is never a qualification.
   */
  async function awaitVerdict(
    programId: string,
    selector: AcceptedProjectRevisionSelectorV2,
    revision?: ServerRevision,
  ): Promise<ProgramOccurrenceVerdict | "missing" | "pending"> {
    const deadline = Date.now() + verdictWaitMs;
    for (;;) {
      const change = nextChange;
      let verdict: ProgramOccurrenceVerdict | "missing" | null | "timeout";
      try {
        verdict = await within(
          revision === undefined
            ? ports.reconciler.occurrenceVerdict(programId, selector)
            : ports.reconciler.occurrenceVerdict(programId, selector, revision),
          deadline - Date.now(),
          "timeout" as const,
        );
      } catch {
        return "pending";
      }
      if (verdict === "timeout") return "pending";
      if (verdict !== null) return verdict;
      if ((await within(change, deadline - Date.now(), "timeout" as const)) === "timeout")
        return "pending";
    }
  }

  /**
   * Whether `client` may rebind to the image published from `selector`: the reconciler's prepared
   * or settled verdict there is `qualified` and judges exactly the revision the client runs (the
   * head's verdict, or a write-nothing one of an older revision). An instance running a streamed
   * candidate needs the candidate qualified there too: its route still serves the saved revision.
   */
  async function verdictFor(
    client: ClientActivation,
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<ProgramActivationVerdict> {
    const refused = (diagnostics: readonly ProgramDiagnostic[]): ProgramActivationVerdict =>
      Object.freeze({
        activationId: client.activationId,
        qualified: false as const,
        diagnostics: Object.freeze([...diagnostics]),
      });
    const judge = async (revision: ServerRevision): Promise<readonly ProgramDiagnostic[]> => {
      const verdict = await awaitVerdict(client.programId, selector, revision);
      if (verdict === "pending")
        return [pendingDiagnostic("compatibility-pending", client.programId, selector)];
      if (verdict === "missing") return [await goneDiagnostic(ports.programs, client.programId)];
      if (verdict.revisionId !== revision.revisionId) return [notJudgedDiagnostic(client, verdict)];
      if (verdict.verdict !== "qualified") return refusalOf(client.programId, verdict, selector);
      return [];
    };
    const running = client.stream?.running;
    const [saved, streamed] = await Promise.all([
      judge(client.revision),
      running === undefined ? Promise.resolve([]) : judge(running),
    ]);
    if (streamed.length > 0) return refused(streamed);
    if (saved.length > 0) return refused(saved);
    return Object.freeze({ activationId: client.activationId, qualified: true as const });
  }

  /**
   * The successor release's activation basis: any release the gateway still retains a promotion
   * record for. `null` for any other release, and a detail string when resolution failed.
   */
  async function resolveSuccessor(
    successor: ProjectBrowserReleaseV1,
  ): Promise<ProgramActivationRelease | null | string> {
    try {
      return await ports.releases.resolveRetained(successor);
    } catch (error) {
      return `successor release not resolved: ${detailOf(error)}`;
    }
  }

  const unresolved = (resolved: null | string, programId: string): ProgramDiagnostic =>
    resolved === null
      ? pendingDiagnostic("image-not-current", programId, null)
      : routingDiagnostic("image-unavailable", null, null, resolved);

  const streamRunning = (client: ClientActivation): ProgramDiagnostic =>
    programStreamDiagnostic("stream-running", {
      programId: client.programId,
      streamId: client.stream?.streamId ?? null,
      activationId: client.activationId,
    });

  const ownedBy = (activationId: string, browserClientId: string): ClientActivation | undefined => {
    const client = clients.get(activationId);
    return client?.browserClientId === browserClientId ? client : undefined;
  };
  /** The KST_PROGRAM_ENDED of a client activation program end detached, for its own browser client. */
  function endedClient(
    activationId: string,
    browserClientId: string,
  ): ProgramDiagnostic | undefined {
    const gone = endedClients.get(activationId);
    return gone?.browserClientId === browserClientId ? gone.diagnostic : undefined;
  }
  /** Why an activation is not this browser client's: its program ended, or it is unknown. */
  const notOwned = (activationId: string, browserClientId: string): ProgramDiagnostic =>
    endedClient(activationId, browserClientId) ??
    dispatchDiagnostic("unknown-activation", activationId, null);

  /** `work` runs after this activation's earlier rebinds, updates and reports settled. */
  function serially<T>(client: ClientActivation, work: () => Promise<T>): Promise<T> {
    const run = client.serial.then(work);
    client.serial = run.catch(() => undefined);
    return run;
  }

  async function rebindNow(
    client: ClientActivation,
    successor: ProjectBrowserReleaseV1,
  ): Promise<ProgramActivationRebindResult> {
    const refused = (diagnostics: readonly ProgramDiagnostic[]): ProgramActivationRebindResult =>
      Object.freeze({ ok: false as const, diagnostics: Object.freeze([...diagnostics]) });
    const rebound = Object.freeze({ ok: true as const });
    const live = () => clients.get(client.activationId) === client;
    const gone = () =>
      refused([dispatchDiagnostic("retired-activation", client.activationId, null)]);
    if (!live()) return gone();
    const release = await resolveSuccessor(successor);
    if (release === null || typeof release === "string")
      return refused([unresolved(release, client.programId)]);
    // The judgement the reveal was admitted on, asked again: a head or verdict that moved since
    // then stops the mount instead of routing it to an unjudged image.
    const judged = await verdictFor(client, release.selector);
    if (!judged.qualified) return refused(judged.diagnostics);
    if (!live()) return gone();
    // An update issued against the predecessor image and not reported yet no longer applies.
    const pending = client.pending;
    client.pending = undefined;
    void unreference(pending?.server, client.activationId);
    const previous = client.server;
    // A client-only program has no server route to move.
    if (previous === null) {
      client.release = release;
      client.page = successor;
      return rebound;
    }
    let image: ProgramServerSourceImage;
    try {
      image = await release.serverImage();
    } catch (error) {
      return refused([
        routingDiagnostic(
          "image-unavailable",
          null,
          null,
          `server image not derived: ${detailOf(error)}`,
        ),
      ]);
    }
    if (!live()) return gone();
    // On the same host, the route's activation moves to the successor image in place.
    let reset: ProgramDiagnostic | undefined;
    if (
      previous.host.key === release.host.key &&
      previous.image.releaseImageId !== image.releaseImageId
    ) {
      const rekeyed = await onMain(
        previous.mainKey,
        () => rekeyNow(previous, client, release, image),
        (error): Rekeyed => ({
          kind: "reset",
          diagnostic: routingDiagnostic(
            "issuance-failed",
            previous.activationId,
            null,
            detailOf(error),
          ),
        }),
      );
      if (!live()) return gone();
      if (rekeyed.kind === "reset") reset = rekeyed.diagnostic;
    }
    // Rekeyed, by this rebind or another client's: the route already runs on the successor image.
    if (
      client.server === previous &&
      previous.state === "live" &&
      previous.host.key === release.host.key &&
      previous.image.releaseImageId === image.releaseImageId &&
      previous.target.revision.revisionId === client.revision.revisionId
    ) {
      client.release = release;
      client.page = successor;
      return rebound;
    }
    // No await between lookup and registration: racing opens and rebinds share one activation.
    const next = claim(
      Object.freeze({
        host: release.host,
        programId: client.programId,
        revision: client.revision,
        // The occurrence the verdict was prepared against.
        selector: release.selector,
        image,
      }),
    );
    if (next === previous) {
      client.release = release;
      client.page = successor;
      return rebound;
    }
    // Referenced while it starts, so another client's last release does not retire it meanwhile.
    next.clients.add(client.activationId);
    const ready = await next.ready;
    if (!ready.ok) {
      void unreference(next, client.activationId);
      // The judged occurrence does not load (history held it): not the
      // history-integrity code, but why the mount cannot rebind.
      return refused(
        ready.unloaded === true
          ? [unavailableDiagnostic(client, release.selector, ready.diagnostics[0]?.code ?? null)]
          : ready.diagnostics,
      );
    }
    // Released while the successor activation started (`detach` dropped the predecessor route), or
    // the successor image's main moved on to another revision meanwhile.
    if (
      !live() ||
      client.server !== previous ||
      next.target.revision.revisionId !== client.revision.revisionId
    ) {
      void unreference(next, client.activationId);
      return live()
        ? refused([
            routingDiagnostic(
              "issuance-failed",
              client.activationId,
              null,
              "the successor image's server activation moved to another revision during the rebind",
            ),
          ])
        : gone();
    }
    client.server = next;
    client.release = release;
    client.page = successor;
    // The route's module state does not come along: never a silent loss. The rekey's own refusal,
    // the one an earlier client's rekey to this image met, else the lost route's KST_PROGRAM_DISPATCH_REFUSED.
    recordReset(
      client.activationId,
      client.programId,
      previous.activationId,
      next.activationId,
      reset ??
        previous.rekeyRefusals.get(image.releaseImageId) ??
        dispatchDiagnostic("retired-activation", client.activationId, null),
    );
    // The last client leaving the predecessor retires it; the host drains it under its deadlines.
    void unreference(previous, client.activationId);
    return rebound;
  }

  function rebind(request: ProgramActivationRebindRequest): Promise<ProgramActivationRebindResult> {
    const client = ownedBy(request.activationId, request.browserClientId);
    if (client === undefined) {
      return Promise.resolve(
        Object.freeze({
          ok: false as const,
          diagnostics: Object.freeze([notOwned(request.activationId, request.browserClientId)]),
        }),
      );
    }
    return serially(client, () => rebindNow(client, request.successor));
  }

  type Routed =
    | { readonly ok: true }
    | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] }
    /** The page's release is no longer retained (null), or resolving it failed (detail). */
    | { readonly ok: false; readonly unresolved: null | string };
  const ROUTED: Routed = Object.freeze({ ok: true as const });

  /** Why a call cannot be routed, as the page sees it. */
  function routeFailure(
    client: ClientActivation,
    routed: Extract<Routed, { ok: false }>,
  ): ProgramDiagnostic {
    if ("diagnostics" in routed)
      return (
        routed.diagnostics[0] ?? dispatchDiagnostic("retired-activation", client.activationId, null)
      );
    // The release is gone with its route: nothing can serve this mount again.
    return routed.unresolved === null
      ? dispatchDiagnostic("retired-activation", client.activationId, null)
      : routingDiagnostic("image-unavailable", client.activationId, null, routed.unresolved);
  }

  /**
   * Keep `client` routed to a live activation of its revision on its release's host.
   * A route that was lost (the host no longer runs it, an update's answer was lost), or whose host
   * is no longer the one the page's release names (a host replaced under the same release), is
   * re-established: the release is resolved again and a fresh activation of the client's revision
   * is claimed there, shared like an open's. Server state is not durable; the reset is recorded.
   * `force` resolves the release even when nothing moved (head following requires it retained).
   */
  async function ensureRoute(client: ClientActivation, force = false): Promise<Routed> {
    const route = client.server;
    const lostRoute = route !== null && (route.state === "gone" || route.state === "retiring");
    const hostMoved =
      (route !== null && !hostIsActive(route.host)) || !hostIsActive(client.release.host);
    if (!force && !lostRoute && !hostMoved) return ROUTED;
    // A rebind may move the page and the release while this resolves: never write them back.
    const { page, release } = client;
    const retained = await resolveSuccessor(page);
    if (clients.get(client.activationId) !== client) {
      return {
        ok: false,
        diagnostics: [dispatchDiagnostic("retired-activation", client.activationId, null)],
      };
    }
    if (client.page !== page || client.release !== release) return ROUTED;
    if (retained === null || typeof retained === "string") {
      // A live route on a host that is no longer the active one still serves while it drains.
      return !lostRoute && !force ? ROUTED : { ok: false, unresolved: retained };
    }
    if (retained.host.key !== release.host.key) client.release = retained;
    if (route === null || client.server !== route) return ROUTED;
    const replaced = route.host.key !== retained.host.key;
    if (!lostRoute && !replaced) return ROUTED;
    // The host shed this image for a live-pin slot: claiming it back would shed another.
    if (route.shed && !replaced) {
      return {
        ok: false,
        diagnostics: [dispatchDiagnostic("pin-width-shed", client.activationId, null)],
      };
    }
    let image: ProgramServerSourceImage;
    try {
      image = await retained.serverImage();
    } catch (error) {
      return {
        ok: false,
        diagnostics: [
          routingDiagnostic(
            "image-unavailable",
            client.activationId,
            null,
            `server image not derived: ${detailOf(error)}`,
          ),
        ],
      };
    }
    if (clients.get(client.activationId) !== client) {
      return {
        ok: false,
        diagnostics: [dispatchDiagnostic("retired-activation", client.activationId, null)],
      };
    }
    if (client.server !== route || (client.release !== retained && client.release !== release))
      return ROUTED;
    // No await between lookup and registration: every client of the lost route shares one activation.
    const fresh = claim(
      Object.freeze({
        host: retained.host,
        programId: client.programId,
        revision: client.revision,
        selector: retained.selector,
        image,
      }),
    );
    client.server = fresh;
    fresh.clients.add(client.activationId);
    void unreference(route, client.activationId);
    recordReset(
      client.activationId,
      client.programId,
      route.activationId,
      fresh.activationId,
      dispatchDiagnostic("retired-activation", client.activationId, null),
    );
    return ROUTED;
  }

  /** The page's release resolved again when its host is no longer the active one (a replaced host). */
  async function refreshRelease(client: ClientActivation): Promise<void> {
    const { page, release } = client;
    if (hostIsActive(release.host)) return;
    const retained = await resolveSuccessor(page);
    if (
      retained !== null &&
      typeof retained !== "string" &&
      retained.host.key !== release.host.key &&
      client.page === page &&
      client.release === release
    ) {
      client.release = retained;
    }
  }

  /**
   * The saved head `client` may update to, and the loader of its bound occurrence. The
   * reconciler's gate at the mount's own occurrence admits it; failing that, as a rebind does, a
   * qualified prepared or settled verdict of the head there (a page that revealed a successor
   * before its promotion).
   */
  async function headFor(
    client: ClientActivation,
  ): Promise<
    | { readonly ok: true; readonly revision: ServerRevision }
    | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] }
  > {
    // The mount's release must still be one the gateway retains a promotion record for; a lost
    // route or a replaced host is re-established first, so the update targets the release's host.
    const routed = await ensureRoute(client, true);
    if (!routed.ok) {
      return {
        ok: false,
        diagnostics:
          "diagnostics" in routed
            ? routed.diagnostics
            : [unresolved(routed.unresolved, client.programId)],
      };
    }
    const selector = client.release.selector;
    const basis = await ports.reconciler.activationBasis({
      programId: client.programId,
      selector,
      waitMs: 0,
    });
    if (basis.ok) return { ok: true, revision: basis.revision };
    // Only an occurrence the gate does not judge (not the current one) falls back to the head's
    // verdict there; any other refusal stands.
    const first = basis.diagnostics[0];
    const reason = (first?.repair.params as { readonly reason?: unknown } | undefined)?.reason;
    if (first?.code !== "KST_PROGRAM_IMAGE_NOT_CURRENT" || reason !== "image-not-current") {
      return { ok: false, diagnostics: basis.diagnostics };
    }
    const verdict = await awaitVerdict(client.programId, selector);
    if (verdict === "pending") return { ok: false, diagnostics: basis.diagnostics };
    if (verdict === "missing")
      return { ok: false, diagnostics: [await goneDiagnostic(ports.programs, client.programId)] };
    if (verdict.verdict !== "qualified")
      return { ok: false, diagnostics: refusalOf(client.programId, verdict, selector) };
    const program = await ports.programs.open(client.programId);
    if (program === null)
      return { ok: false, diagnostics: [await goneDiagnostic(ports.programs, client.programId)] };
    if (program.head.revisionId !== verdict.revisionId) {
      return {
        ok: false,
        diagnostics: [pendingDiagnostic("head-moved", client.programId, selector)],
      };
    }
    return { ok: true, revision: program.head };
  }

  /** The server target of `revision` on the client's bound release, issued from its occurrence. */
  async function clientTarget(
    client: ClientActivation,
    revision: ServerRevision,
  ): Promise<ServerTarget | string> {
    try {
      return Object.freeze({
        host: client.release.host,
        programId: client.programId,
        revision,
        selector: client.release.selector,
        image: await client.release.serverImage(),
      });
    } catch (error) {
      return `server image not derived: ${detailOf(error)}`;
    }
  }

  async function updateNow(
    client: ClientActivation,
    form: ProgramInterpretedFormV1,
  ): Promise<ProgramActivationUpdateResult> {
    return workTimedAsync("project-service.program-activation-update", () =>
      updateNowUntimed(client, form),
    );
  }

  async function updateNowUntimed(
    client: ClientActivation,
    form: ProgramInterpretedFormV1,
  ): Promise<ProgramActivationUpdateResult> {
    const refused = (diagnostics: readonly ProgramDiagnostic[]): ProgramActivationUpdateResult =>
      Object.freeze({ ok: false as const, diagnostics: Object.freeze([...diagnostics]) });
    const live = () => clients.get(client.activationId) === client;
    const gone = () =>
      refused([dispatchDiagnostic("retired-activation", client.activationId, null)]);
    if (!live()) return gone();
    const head = await headFor(client);
    if (!head.ok) return refused(head.diagnostics);
    const target = head.revision;
    if (target.revisionId === client.revision.revisionId) {
      return refused([
        notUpdatedDiagnostic(
          "head-running",
          client.programId,
          client.activationId,
          target.revisionId,
        ),
      ]);
    }
    workMark("project-service.program-target-selected", {
      programId: client.programId,
      activationId: client.activationId,
      revisionId: target.revisionId,
    });
    // The client record first: a head the mount's image cannot link moves nothing on the server.
    const issued = await issueProgramClientSuccessor(
      {
        revision: target,
        occurrence: await occurrenceAt(client.release.selector),
        activationId: client.activationId,
      },
      { bases: ports.programs },
    );
    if (!issued.ok) return refused(issued.diagnostics);
    if (!live()) return gone();
    const successor = successorFor(client.records, issued, form);
    rememberRecord(client, issued);
    // The server side moves before the client does: the main runs the head, other clients still
    // on the running revision are served by a straggler of it. This mount stays where it is: its
    // page holds its calls until it reports.
    let server: ServerActivation | null = null;
    if (target.material.serverEntries.length > 0 || target.material.nativeQuerySources.length > 0) {
      let image: ProgramServerSourceImage;
      try {
        image = await client.release.serverImage();
      } catch (error) {
        return refused([
          routingDiagnostic(
            "image-unavailable",
            null,
            null,
            `server image not derived: ${detailOf(error)}`,
          ),
        ]);
      }
      // Another client's rebind may have rekeyed this mount's route in place to an alias
      // image. The release image then has no main, and a fresh one there would drop the route's
      // module state without a code: advance the route's activation under its image and occurrence.
      const route = client.server;
      const rekeyed =
        route !== null &&
        route.state === "live" &&
        route.host.key === client.release.host.key &&
        route.target.revision.revisionId === client.revision.revisionId &&
        route.image.releaseImageId !== image.releaseImageId;
      const advanced = await advanceMain(
        Object.freeze(
          rekeyed
            ? {
                host: route.host,
                programId: client.programId,
                revision: target,
                selector: route.target.selector,
                image: route.image,
              }
            : {
                host: client.release.host,
                programId: client.programId,
                revision: target,
                selector: client.release.selector,
                image,
              },
        ),
        client.activationId,
        "update",
      );
      if (!advanced.ok) return refused(advanced.diagnostics);
      server = advanced.server;
      if (!live()) {
        void unreference(server, client.activationId);
        return gone();
      }
    }
    const earlier = client.pending;
    client.pending = { revision: target, server };
    if (earlier?.server !== server) void unreference(earlier?.server, client.activationId);
    // Both successors and the server advance are ready. HTTP style preparation and delivery follow.
    workMark("project-service.program-activation-ready", {
      programId: client.programId,
      activationId: client.activationId,
      revisionId: target.revisionId,
    });
    return Object.freeze({
      ok: true as const,
      revisionId: target.revisionId,
      successor,
      styleCandidates: issued.styleCandidates,
    });
  }

  /**
   * A lost route (or one on a replaced host) is re-established; a route whose activation moved off
   * the client's revision is replaced by a straggler of it. A failure surfaces at the next call.
   */
  async function rerouteToRevision(client: ClientActivation): Promise<void> {
    await ensureRoute(client);
    const route = client.server;
    if (route === null || route.target.revision.revisionId === client.revision.revisionId) return;
    const straggler = claim(
      Object.freeze({
        host: route.host,
        programId: client.programId,
        revision: client.revision,
        selector: client.release.selector,
        image: route.image,
      }),
    );
    client.server = straggler;
    straggler.clients.add(client.activationId);
    void unreference(route, client.activationId);
  }

  async function reportNow(
    client: ClientActivation,
    revisionId: string,
  ): Promise<ProgramActivationUpdatedResult> {
    const refused = (diagnostics: readonly ProgramDiagnostic[]): ProgramActivationUpdatedResult =>
      Object.freeze({ ok: false as const, diagnostics: Object.freeze([...diagnostics]) });
    const recorded = Object.freeze({ ok: true as const });
    const live = () => clients.get(client.activationId) === client;
    const gone = () =>
      refused([dispatchDiagnostic("retired-activation", client.activationId, null)]);
    if (!live()) return gone();
    const pending = client.pending;
    // The instance runs a streamed candidate (the one issued, or the one it already
    // ran when an update failed). Its route stays the saved revision; an update to the head that
    // did not land is dropped.
    const own = client.stream;
    if (
      own !== undefined &&
      (revisionId === own.issued?.revisionId || revisionId === own.running?.revisionId) &&
      revisionId !== client.revision.revisionId &&
      revisionId !== pending?.revision.revisionId
    ) {
      own.running = revisionId === own.issued?.revisionId ? own.issued : own.running;
      own.issued = undefined;
      client.pending = undefined;
      // An admitted head that did not apply moved the main on; the client's calls still reach its
      // saved revision, on a straggler of it.
      await rerouteToRevision(client);
      void unreference(pending?.server, client.activationId);
      return recorded;
    }
    if (revisionId === client.revision.revisionId) {
      // The update failed or reverted: the client keeps its revision. It stayed on the main while
      // its update ran; a main that moved on sends it to a straggler of its revision.
      client.stream = undefined;
      client.pending = undefined;
      await rerouteToRevision(client);
      void unreference(pending?.server, client.activationId);
      return recorded;
    }
    if (pending === undefined) {
      return refused([
        notUpdatedDiagnostic(
          "update-not-issued",
          client.programId,
          client.activationId,
          revisionId,
        ),
      ]);
    }
    if (pending.revision.revisionId !== revisionId) {
      return refused([
        notUpdatedDiagnostic(
          "revision-unexpected",
          client.programId,
          client.activationId,
          revisionId,
        ),
      ]);
    }
    // The target's activation was lost (host restart, unknown host state) while the page updated:
    // the instance already runs the target, so the main advances to it again.
    if (pending.server !== null && pending.server.state === "gone") {
      // A host replaced under the same release: the target starts on the release's host now.
      await refreshRelease(client);
      const target = await clientTarget(client, pending.revision);
      if (typeof target === "string")
        return refused([routingDiagnostic("image-unavailable", null, null, target)]);
      const advanced = await advanceMain(target, client.activationId, "update");
      if (!advanced.ok) return refused(advanced.diagnostics);
      if (!live() || client.pending !== pending) {
        void unreference(advanced.server, client.activationId);
        return live()
          ? refused([
              notUpdatedDiagnostic(
                "update-not-issued",
                client.programId,
                client.activationId,
                revisionId,
              ),
            ])
          : gone();
      }
      const lostServer = pending.server;
      pending.server = advanced.server;
      void unreference(lostServer, client.activationId);
    }
    if (pending.server !== null && pending.server.target.revision.revisionId !== revisionId) {
      return refused([
        notUpdatedDiagnostic(
          "revision-unexpected",
          client.programId,
          client.activationId,
          revisionId,
        ),
      ]);
    }
    const previous = client.server;
    client.pending = undefined;
    client.stream = undefined;
    client.revision = pending.revision;
    client.previewOnly = false;
    client.server = pending.server;
    if (previous !== pending.server) void unreference(previous, client.activationId);
    return recorded;
  }

  function update(request: ProgramActivationUpdateRequest): Promise<ProgramActivationUpdateResult> {
    const client = ownedBy(request.activationId, request.browserClientId);
    if (client === undefined) {
      return Promise.resolve(
        Object.freeze({
          ok: false as const,
          diagnostics: Object.freeze([notOwned(request.activationId, request.browserClientId)]),
        }),
      );
    }
    return serially(client, async () => {
      // Head following waits while the stream this activation runs is open.
      const own = client.stream;
      if (own !== undefined && streams.active(client.programId)?.streamId === own.streamId) {
        return Object.freeze({
          ok: false as const,
          diagnostics: Object.freeze([streamRunning(client)]),
        });
      }
      return updateNow(client, request.interpreted);
    });
  }

  function updated(
    request: ProgramActivationUpdatedRequest,
  ): Promise<ProgramActivationUpdatedResult> {
    const client = ownedBy(request.activationId, request.browserClientId);
    if (client === undefined) {
      return Promise.resolve(
        Object.freeze({
          ok: false as const,
          diagnostics: Object.freeze([notOwned(request.activationId, request.browserClientId)]),
        }),
      );
    }
    return serially(client, () => reportNow(client, request.revisionId));
  }

  /** The client record of `revision` for the activation's own id and its bound client image. */
  async function issueFor(
    client: ClientActivation,
    revision: ServerRevision,
    unsaved = false,
  ): Promise<
    IssuedClient | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] }
  > {
    const issued = await issueProgramClientSuccessor(
      {
        revision,
        occurrence: await occurrenceAt(client.release.selector),
        activationId: client.activationId,
        unsaved,
      },
      { bases: ports.programs },
    );
    if (issued.ok) rememberRecord(client, issued);
    return issued;
  }

  /**
   * Every compatible activation receives the latest qualified candidate for its exact saved
   * basis. Once its preview ends, it receives the latest applicable saved head or its saved
   * revision; other saved bases stay idle.
   */
  async function streamNow(
    client: ClientActivation,
    form: ProgramInterpretedFormV1,
  ): Promise<ProgramActivationStreamResult> {
    const refused = (diagnostics: readonly ProgramDiagnostic[]): ProgramActivationStreamResult =>
      Object.freeze({ ok: false as const, diagnostics: Object.freeze([...diagnostics]) });
    if (clients.get(client.activationId) !== client) {
      return refused([dispatchDiagnostic("retired-activation", client.activationId, null)]);
    }
    const open = streams.active(client.programId);
    // Candidates are built on the stream's expected head: only a mount running exactly
    // that saved revision receives them (one behind or ahead of it stays idle).
    const active =
      open !== undefined &&
      (client.revision.revisionId === open.expectedHead ||
        (client.previewOnly === true && open.expectedHead === null))
        ? open
        : undefined;
    const own = client.stream;
    if (own !== undefined && own.streamId !== active?.streamId) {
      const outcome = streams.outcomeOf(own.streamId) ?? "abandoned";
      if (!own.headTried) {
        own.headTried = true;
        const head = await updateNow(client, form);
        if (head.ok) {
          return Object.freeze({
            ok: true as const,
            kind: "ended" as const,
            streamId: own.streamId,
            outcome,
            revisionId: head.revisionId,
            successor: head.successor,
            styleCandidates: head.styleCandidates,
          });
        }
        // An ended program is terminal: no revert keeps its code running.
        if (head.diagnostics.some((row) => row.code === "KST_PROGRAM_ENDED"))
          return refused(head.diagnostics);
      }
      if (client.previewOnly === true) {
        await detach(client);
        return refused([
          programStreamDiagnostic("revert-failed", {
            programId: client.programId,
            streamId: own.streamId,
            activationId: client.activationId,
          }),
        ]);
      }
      const revert = await issueFor(client, client.revision);
      if (!revert.ok) return refused(revert.diagnostics);
      return Object.freeze({
        ok: true as const,
        kind: "ended" as const,
        streamId: own.streamId,
        outcome,
        revisionId: client.revision.revisionId,
        successor: successorFor(client.records, revert, form),
        styleCandidates: revert.styleCandidates,
      });
    }
    const candidate = active?.candidate;
    if (active === undefined || candidate === undefined)
      return Object.freeze({ ok: true as const, kind: "idle" as const });
    const issued = await issueFor(
      client,
      {
        revisionId: candidate.revisionId,
        baseRevisionId: active.expectedHead as ServerRevision["baseRevisionId"],
        material: candidate.material,
      },
      true,
    );
    if (!issued.ok) return refused(issued.diagnostics);
    if (clients.get(client.activationId) !== client) {
      return refused([dispatchDiagnostic("retired-activation", client.activationId, null)]);
    }
    // Recorded before the page runs it: its calls to unsaved server entries refuse from now on.
    const issuedRevision = Object.freeze({
      revisionId: candidate.revisionId,
      baseRevisionId: active.expectedHead as ServerRevision["baseRevisionId"],
      material: candidate.material,
    });
    if (client.stream?.streamId === active.streamId) client.stream.issued = issuedRevision;
    else
      client.stream = {
        streamId: active.streamId,
        running: undefined,
        issued: issuedRevision,
        headTried: false,
      };
    return Object.freeze({
      ok: true as const,
      kind: "streamed" as const,
      streamId: active.streamId,
      seq: candidate.seq,
      revisionId: candidate.revisionId,
      successor: successorFor(client.records, issued, form, {
        streamId: active.streamId,
        seq: candidate.seq,
        ...(candidate.partialProjectionId === undefined
          ? {}
          : { partialProjectionId: candidate.partialProjectionId }),
      }),
      styleCandidates: issued.styleCandidates,
    });
  }

  function stream(request: ProgramActivationStreamRequest): Promise<ProgramActivationStreamResult> {
    const client = ownedBy(request.activationId, request.browserClientId);
    if (client === undefined) {
      return Promise.resolve(
        Object.freeze({
          ok: false as const,
          diagnostics: Object.freeze([notOwned(request.activationId, request.browserClientId)]),
        }),
      );
    }
    return serially(client, () => streamNow(client, request.interpreted));
  }

  async function status(
    programIds: readonly string[],
  ): Promise<readonly (ProgramStatus | ProgramEndedStatus)[]> {
    const rows = await Promise.all(
      [...new Set(programIds)].map(async (programId) => {
        const row = await ports.reconciler.status(programId);
        if (row !== null) return row;
        // An ended program answers a terminal row, so a running mount stops.
        const gone = await ports.programs.ended(programId);
        return gone === null
          ? null
          : Object.freeze({
              programId,
              eligibility: "ended" as const,
              head: null,
              diagnostics: Object.freeze([gone]),
            });
      }),
    );
    return Object.freeze(
      rows.filter((row): row is ProgramStatus | ProgramEndedStatus => row !== null),
    );
  }

  async function programEnded(programId: string, ended: ProgramDiagnostic): Promise<void> {
    streams.programEnded(programId);
    const retirements: Promise<void>[] = [];
    /** Every server activation of the program, including stragglers only its clients reference. */
    const owned = new Set(
      [...servers.values()]
        .filter((server) => server.programId === programId)
        .map((server) => server.activationId),
    );
    for (const client of [...clients.values()]) {
      if (client.programId !== programId) continue;
      for (const server of [client.server, client.pending?.server])
        if (server != null) owned.add(server.activationId);
      endedClients.set(
        client.activationId,
        Object.freeze({
          browserClientId: client.browserClientId,
          programId: client.programId,
          diagnostic: ended,
        }),
      );
      while (endedClients.size > ENDED_CLIENTS_REMEMBERED)
        endedClients.delete(endedClients.keys().next().value!);
      const retirement = detach(client);
      if (retirement !== undefined) retirements.push(retirement);
    }
    for (const server of [...servers.values()])
      if (server.programId === programId) retirements.push(retire(server));
    await Promise.all(retirements);
    // A retirement the host did not answer is retried once now; one still unanswered is this
    // step's failure, so the end reports it (KST_RUNTIME_OPERATION_FAILED) instead of leaving the activation running unseen.
    const unanswered = () => [...owned].filter((activationId) => pendingRetires.has(activationId));
    await Promise.all(
      unanswered().map((activationId) =>
        retireOnHost(pendingRetires.get(activationId)!.host, activationId),
      ),
    );
    const left = unanswered();
    if (left.length > 0) {
      throw new Error(
        `Program ${programId} ended, but its host did not answer the retirement of server activation(s) ` +
          `${left.join(", ")}; they are retried on later opens and releases`,
      );
    }
  }

  return Object.freeze({
    libraryModule(url: string): Uint8Array | undefined {
      for (const client of clients.values()) {
        // The closures the page was issued: a saved revision's admitted closure may bind another
        // extension than the image's (BUGS #1501).
        for (const material of client.libraries.values()) {
          const bytes = programClientLibraryBytesV1(material, url);
          if (bytes !== undefined) return bytes;
        }
      }
      return undefined;
    },
    open,
    call,
    release,
    releaseClient(browserClientId: string): Promise<void> {
      for (const token of opening.get(browserClientId) ?? []) token.cancelled = true;
      // Viewer departure releases activations; the authoring call owns its preview lifetime.
      return release({
        browserClientId,
        activationIds: [...(byBrowser.get(browserClientId) ?? [])],
      });
    },
    status,
    rebind,
    update,
    updated,
    stream,
    streams: Object.freeze({
      begin: streams.begin,
      candidate: streams.candidate,
      end: streams.end,
    }),
    programEnded,
    subscribe(listener: (event: ProgramChangeEvent) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    inspect() {
      const live = new Set<ServerActivation>();
      for (const client of clients.values()) {
        if (client.server !== null) live.add(client.server);
        if (client.pending?.server) live.add(client.pending.server);
      }
      for (const server of servers.values()) live.add(server);
      return Object.freeze(
        [...live].map((server) =>
          Object.freeze({
            serverActivationId: server.activationId,
            programId: server.programId,
            revisionId: server.target.revision.revisionId,
            sourceReleaseImageId: server.image.releaseImageId,
            role: server.key === server.mainKey ? ("main" as const) : ("straggler" as const),
            state: server.state,
            clientActivationIds: Object.freeze([...server.clients]),
          }),
        ),
      );
    },
    running(programId: string) {
      const revisions = new Set<string>();
      for (const client of clients.values()) {
        if (client.programId === programId && client.previewOnly !== true)
          revisions.add(client.revision.revisionId);
      }
      return Object.freeze([...revisions].sort());
    },
    observationBasis(ref: ProgramObservationMountV1): ProgramObservationSourceBasisV1 | undefined {
      for (const record of clients.get(ref.activationId)?.records.values() ?? []) {
        if (
          record.revisionId === ref.programRevisionId &&
          record.record.siteRosterId === ref.siteRosterId
        )
          return savedBasis(record);
      }
      return undefined;
    },
    observationMounts(
      basis: ProgramObservationSourceBasisV1,
    ): readonly ProgramObservationMountV1[] {
      const mounts: ProgramObservationMountV1[] = [];
      for (const client of clients.values()) {
        if (
          client.programId !== basis.programId ||
          client.revision.revisionId !== basis.revisionId ||
          client.previewOnly === true ||
          client.stream?.running !== undefined
        )
          continue;
        for (const record of client.records.values()) {
          const source = savedBasis(record);
          if (
            source !== undefined &&
            source.revisionId === basis.revisionId &&
            source.sourceId === basis.sourceId &&
            record.record.siteRosterId !== null
          ) {
            mounts.push(
              Object.freeze({
                activationId: client.activationId,
                programRevisionId: record.revisionId,
                siteRosterId: record.record.siteRosterId,
              }),
            );
          }
        }
      }
      return Object.freeze(mounts);
    },
    pendingRetirements: () => Object.freeze([...pendingRetires.keys()]),
    routeResets: () => Object.freeze([...resets]),
  });
}
