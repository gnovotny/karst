import { encodeAuthoredSiteRef, decodeAuthoredSiteRef, type AuthoredSiteRef } from "@karst/atlas";
import { ownHelmQuestion, type HelmQuestion } from "@karst/chat/protocol";
/**
 * The page ↔ gateway wire of program mounts. The project
 * gateway owns `/__karst/program/*` (POST JSON, same origin, issued browser client, exact release
 * headers) and forwards each request to the project-service activation port. The page's lifecycle
 * controller (`program-controller.ts`) is the only browser caller.
 *
 * - `open`: gate and issue one client activation for the page's installed release; the answer
 *   carries the program as one `nf-successor/6` message (`successor`).
 *   Every request that is answered with a successor (`open`, `open-revision`, `update`,
 *   `stream`) names the NF record the page runs in the `x-karst-interpreted-have` header
 *   (`none` for a new mount), and the message carries only the units that record lacks.
 * - `call`: one cross-host call by the client activation id and exact entry id.
 * - `release`: release activations (idempotent; also sent with `keepalive` on `pagehide`).
 * - `status`: the settled head and its eligibility against the current source, per program; an
 *   ephemeral program that ended has an `ended` row with no head and its KST_PROGRAM_ENDED (terminal).
 * - `verdict`: before the page reveals a successor release in place, whether each live
 *   activation may rebind to it instead of stopping. The body names the successor; it must be a
 *   release the gateway issued to this client.
 * - `rebind`: after the reveal, move one activation's server route to the successor's
 *   image. A refusal stops that mount.
 * - `update`: follow the saved head in place. The owner moves the server side and
 *   answers a successor message of the head for the SAME activation id and the mount's current image.
 * - `updated`: the mount's in-place update settled; report the revision the instance
 *   now runs, so the owner routes its calls to an activation of exactly that revision.
 * - `stream`: what one activation runs next for its program's declaration stream:
 *   `idle`, the stream's latest `streamed` candidate (an unsaved revision), or `ended` with the
 *   saved revision to return to. Applied in place and reported with `updated`, like `update`.
 *
 * Change notification rides on the project events stream as `event: program` records carrying
 * only a program id: `program-changed` (re-read status) and `program-streamed` (a page mounting
 * the program asks `stream`), to every page that may name the program. A page
 * re-reads status after every (re)connect instead of relying on them.
 */

import { decodeTransportTuple, decodeOperationResult } from "@karst/server-operation";
import { isCanonicalId } from "@karst/crypto";
import type { StyleRuleKey, StyleVariantLabel } from "@karst/style-engine/style-rule-key";
import type { ProgramStylesV1 } from "./program-style-registry";
export type { ProgramStylesV1 } from "./program-style-registry";

import {
  ownProjectBrowserReleaseV1,
  type ProjectBrowserReleaseV1,
} from "./project-browser-protocol";

export const PROGRAM_PATHS_V1 = Object.freeze({
  open: "/__karst/program/open",
  call: "/__karst/program/call",
  release: "/__karst/program/release",
  status: "/__karst/program/status",
  rebind: "/__karst/program/rebind",
  update: "/__karst/program/update",
  updated: "/__karst/program/updated",
  stream: "/__karst/program/stream",
  styles: "/__karst/program/styles",
  /** Open the exact revision an attachment selection names. */
  openRevision: "/__karst/program/open-revision",
} as const);

export type ProgramPathV1 = (typeof PROGRAM_PATHS_V1)[keyof typeof PROGRAM_PATHS_V1];

export function isProgramPathV1(pathname: string): pathname is ProgramPathV1 {
  return Object.values(PROGRAM_PATHS_V1).includes(pathname as ProgramPathV1);
}

/** The gateway's Node bridge admits request bodies up to 32 KiB. */
export const PROGRAM_REQUEST_MAX_BYTES = 32 * 1024;
export const PROGRAM_STATUS_MAX_PROGRAMS = 64;
export const PROGRAM_RELEASE_MAX_ACTIVATIONS = 256;
/** Upper bound on the owner's wait for pending compatibility inside one `open`. */
export const PROGRAM_OPEN_MAX_WAIT_MS = 10_000;
const ID_MAX_CHARS = 256;

/** The SSE event name of a program change on `/__karst/project/events`. */
export const PROGRAM_EVENT_V1 = "program";

/**
 * Document `CustomEvent` the page dispatches for each `program-changed` and
 * `program-generation-changed` record, and once per (re)connect of the events stream (`feed-open`),
 * so Helm workspace (`@karst/chat` `PROGRAM_WORKSPACE_CHANGED_EVENT`) re-reads
 * its program list. The name is the contract.
 */
export const PROGRAM_DOCUMENT_EVENT = "host:program-changed";

/** `<meta name=… content=…>` carrying the content-addressed program runtime module path. */
export const PROGRAM_RUNTIME_META_NAME = "host-program-runtime";

export type ProgramJsonValueV1 =
  | null
  | boolean
  | number
  | string
  | readonly ProgramJsonValueV1[]
  | { readonly [key: string]: ProgramJsonValueV1 };

/** A coded diagnostic as the gateway carries it. */
export interface ProgramWireDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair: {
    readonly id: string;
    readonly params?: { readonly [key: string]: ProgramJsonValueV1 };
  };
}

/**
 * A server refusal or authored throw of one call (`ProgramServerHostErrorV1`). Code fields are
 * present only on a `refusal` the host raised; an `authored` throw carries its name and message.
 */
export interface ProgramCallErrorV1 {
  readonly origin: "refusal" | "authored";
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly fault?: "user" | "system";
  readonly reason?: string;
  readonly field?: string;
  readonly repair?: {
    readonly id: string;
    readonly params?: { readonly [key: string]: ProgramJsonValueV1 };
  };
}

/** One program's saved head and its eligibility against the current source occurrence. */
export type ProgramWireStatusV1 =
  | {
      readonly programId: string;
      readonly head: string;
      readonly eligibility: "eligible" | "pending" | "suspended";
      /** Why the head is not eligible, coded with typed repairs; empty when eligible. */
      readonly diagnostics: readonly ProgramWireDiagnosticV1[];
    }
  | {
      /** An ephemeral program that ended: terminal, with its KST_PROGRAM_ENDED. */
      readonly programId: string;
      readonly head: null;
      readonly eligibility: "ended";
      readonly diagnostics: readonly ProgramWireDiagnosticV1[];
    };

export interface ProgramOpenRequestV1 {
  readonly revision: 1;
  readonly programId: string;
  readonly waitMs?: number;
}

/**
 * Open a client activation of exactly `revisionId` of `programId` for the page's installed release.
 * The owner refuses KST_ATTACHED_REVISION_NOT_EXECUTING unless that revision is an
 * executing entry of the host's current attachment selection for the release's accepted base.
 */
export interface ProgramOpenRevisionRequestV1 {
  readonly revision: 1;
  readonly programId: string;
  readonly revisionId: string;
}

export type ProgramCallTargetV1 =
  | Readonly<{ entryId: string; querySourceId?: never }>
  | Readonly<{ querySourceId: string; entryId?: never }>;

export type ProgramCallV1 = Readonly<{
  activationId: string;
  encodedArgs: string;
}> &
  ProgramCallTargetV1;

export type ProgramCallRequestV1 = Readonly<{ revision: 1 }> & ProgramCallV1;

export interface ProgramReleaseRequestV1 {
  readonly revision: 1;
  readonly activationIds: readonly string[];
}

export interface ProgramStatusRequestV1 {
  readonly revision: 1;
  readonly programIds: readonly string[];
}

/**
 * One `nf-successor/6` message with a `program-client` binding, as the answer's
 * JSON parse produced it. The page checks its head here and decodes it once, in the mount.
 */
export type ProgramSuccessorWireV1 = Readonly<Record<string, unknown>>;

export type ProgramOpenResponseV1 =
  | {
      readonly revision: 1;
      readonly kind: "opened";
      readonly activationId: string;
      readonly revisionId: string;
      /** Every unit of the opened revision's client record. */
      readonly successor: ProgramSuccessorWireV1;
      readonly styles?: ProgramStylesV1;
    }
  | {
      readonly revision: 1;
      readonly kind: "refused";
      readonly diagnostics: readonly ProgramWireDiagnosticV1[];
    };

export type ProgramCallResponseV1 =
  | { readonly revision: 1; readonly kind: "returned"; readonly encodedResult: string }
  | { readonly revision: 1; readonly kind: "failed"; readonly error: ProgramCallErrorV1 };

export interface ProgramReleaseResponseV1 {
  readonly revision: 1;
  readonly kind: "released";
}

export interface ProgramStatusResponseV1 {
  readonly revision: 1;
  readonly kind: "status";
  readonly statuses: readonly ProgramWireStatusV1[];
}

export type ProgramChangedEventV1 =
  | {
      readonly revision: 1;
      readonly kind: "program-question-opened";
      readonly name: string;
      readonly questionId: string;
      readonly question: HelmQuestion;
    }
  | {
      readonly revision: 1;
      readonly kind: "program-question-resolved";
      readonly name: string;
      readonly questionId: string;
    }
  | {
      readonly revision: 1;
      readonly kind: "program-name-bound" | "program-name-freed";
      readonly name: string;
      readonly programId: string;
    }
  | {
      readonly revision: 1;
      /** Change and stream notices reach every page of the project, whether or not it mounts this program. */
      readonly kind: "program-changed" | "program-streamed";
      readonly programId: string;
    }
  | {
      readonly revision: 1;
      /** A generation run of the program started or changed; every page of the project hears it. */
      readonly kind: "program-generation-changed";
      readonly programId: string;
      readonly runId: string;
      readonly status: ProgramGenerationRunStatusV1;
    };

export interface ProgramRebindRequestV1 {
  readonly revision: 1;
  readonly activationId: string;
  /** The release the page revealed in place. */
  readonly successor: ProjectBrowserReleaseV1;
}

export type ProgramRebindResponseV1 =
  | { readonly revision: 1; readonly kind: "rebound" }
  | {
      readonly revision: 1;
      readonly kind: "refused";
      readonly diagnostics: readonly ProgramWireDiagnosticV1[];
    };

export interface ProgramUpdateRequestV1 {
  readonly revision: 1;
  readonly activationId: string;
}

export type ProgramUpdateResponseV1 =
  | {
      readonly revision: 1;
      readonly kind: "issued";
      /** The saved head the message carries. */
      readonly revisionId: string;
      /** The head's client record for the same activation id, against the record the page named. */
      readonly successor: ProgramSuccessorWireV1;
      readonly styles?: ProgramStylesV1;
    }
  | {
      readonly revision: 1;
      readonly kind: "refused";
      readonly diagnostics: readonly ProgramWireDiagnosticV1[];
    };

export interface ProgramUpdatedRequestV1 {
  readonly revision: 1;
  readonly activationId: string;
  /** The revision the instance runs after the update settled. */
  readonly revisionId: string;
}

export type ProgramUpdatedResponseV1 =
  | { readonly revision: 1; readonly kind: "recorded" }
  | {
      readonly revision: 1;
      readonly kind: "refused";
      readonly diagnostics: readonly ProgramWireDiagnosticV1[];
    };

export interface ProgramStreamRequestV1 {
  readonly revision: 1;
  readonly activationId: string;
}

export type ProgramStreamResponseV1 =
  | { readonly revision: 1; readonly kind: "idle" }
  | {
      readonly revision: 1;
      readonly kind: "streamed";
      readonly streamId: string;
      /** The candidate's position in its stream; later is newer. */
      readonly seq: number;
      /** The candidate's unsaved revision id. */
      readonly revisionId: string;
      /** The candidate's client record for the same activation id, against the record the page named. */
      readonly successor: ProgramSuccessorWireV1;
      readonly styles?: ProgramStylesV1;
    }
  | {
      readonly revision: 1;
      readonly kind: "ended";
      readonly streamId: string;
      readonly outcome: "admitted" | "abandoned";
      /** The saved revision the instance returns to: the admitted head, or the revert target. */
      readonly revisionId: string;
      readonly successor: ProgramSuccessorWireV1;
      readonly styles?: ProgramStylesV1;
    }
  | {
      readonly revision: 1;
      readonly kind: "refused";
      readonly diagnostics: readonly ProgramWireDiagnosticV1[];
    };

function exactRecord(
  value: unknown,
  required: readonly string[],
  at: string,
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  const record = value as Record<string, unknown>;
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(record))
    if (!allowed.has(key)) throw new TypeError(`${at}.${key} is an extra key`);
  for (const key of required)
    if (!Object.hasOwn(record, key)) throw new TypeError(`${at}.${key} is required`);
  return record;
}

export interface ProgramStylesRequestV1 {
  readonly epochId: string;
  readonly classes: readonly string[];
}
export type ProgramStylesResponseV1 =
  | { readonly ok: true; readonly styles: ProgramStylesV1 }
  | { readonly ok: false; readonly diagnostics: readonly ProgramWireDiagnosticV1[] };

function ownStyleClasses(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.some((name) => typeof name !== "string" || name.length === 0) ||
    new Set(value).size !== value.length
  )
    throw new TypeError("Program style classes are invalid");
  return Object.freeze([...value] as string[]);
}
function ownVariantLabel(value: unknown): StyleVariantLabel {
  const row = exactRecord(value, ["order", "kind"], "style variant label", [
    "root",
    "selector",
    "variant",
    "modifier",
    "value",
    "arbitrary",
    "direction",
  ]);
  if (
    !Number.isSafeInteger(row.order) ||
    !["arbitrary", "compound", "range", "value"].includes(String(row.kind)) ||
    ["root", "selector", "modifier"].some(
      (name) => row[name] !== undefined && typeof row[name] !== "string",
    ) ||
    (row.value !== undefined && row.value !== null && typeof row.value !== "string") ||
    (row.arbitrary !== undefined && typeof row.arbitrary !== "boolean") ||
    (row.kind === "arbitrary" && typeof row.selector !== "string") ||
    (row.kind !== "arbitrary" && typeof row.root !== "string") ||
    (row.kind === "range" && row.direction !== "asc" && row.direction !== "desc")
  ) {
    throw new TypeError("style variant label is invalid");
  }
  return Object.freeze({
    ...row,
    ...(row.kind === "compound" ? { variant: ownVariantLabel(row.variant) } : {}),
  }) as unknown as StyleVariantLabel;
}
export function ownStyleRuleKeyV1(value: unknown): StyleRuleKey {
  if (
    !Array.isArray(value) ||
    value.length !== 4 ||
    !Array.isArray(value[0]) ||
    !Array.isArray(value[1]) ||
    value[1].some((order) => !Number.isSafeInteger(order) || order < 0) ||
    !Number.isSafeInteger(value[2]) ||
    value[2] > 0 ||
    typeof value[3] !== "string"
  ) {
    throw new TypeError("style rule key is invalid");
  }
  return Object.freeze([
    Object.freeze(value[0].map(ownVariantLabel)),
    Object.freeze([...value[1]]),
    value[2],
    value[3],
  ]);
}
export function ownProgramStylesV1(value: unknown): ProgramStylesV1 {
  const row = exactRecord(
    value,
    ["epochId", "candidates", "classes", "entries", "support"],
    "Program styles",
  );
  if (!Array.isArray(row.entries) || !Array.isArray(row.support))
    throw new TypeError("Program style entries are invalid");
  const candidates = ownStyleClasses(row.candidates),
    classes = ownStyleClasses(row.classes);
  if (classes.some((name) => !candidates.includes(name)))
    throw new TypeError("Program style classes are not requested candidates");
  return Object.freeze({
    epochId: ownId(row.epochId, "Program styles.epochId"),
    candidates,
    classes,
    entries: Object.freeze(
      row.entries.map((value) => {
        const entry = exactRecord(value, ["class", "key", "css"], "Program style entry");
        if (
          typeof entry.class !== "string" ||
          !classes.includes(entry.class) ||
          typeof entry.css !== "string" ||
          entry.css.length === 0
        ) {
          throw new TypeError("Program style entry is invalid");
        }
        return Object.freeze({
          class: entry.class,
          key: ownStyleRuleKeyV1(entry.key),
          css: entry.css,
        });
      }),
    ),
    support: Object.freeze(
      row.support.map((value) => {
        const entry = exactRecord(value, ["id", "css"], "Program style support");
        if (typeof entry.css !== "string" || entry.css.length === 0)
          throw new TypeError("Program style support is invalid");
        return Object.freeze({ id: ownId(entry.id, "Program style support.id"), css: entry.css });
      }),
    ),
  });
}
export function ownProgramStylesRequestV1(value: unknown): ProgramStylesRequestV1 {
  const row = exactRecord(value, ["epochId", "classes"], "Program styles request");
  return Object.freeze({
    epochId: ownId(row.epochId, "Program styles request.epochId"),
    classes: ownStyleClasses(row.classes),
  });
}
export function ownProgramStylesResponseV1(value: unknown): ProgramStylesResponseV1 {
  if ((value as { ok?: unknown } | null)?.ok === true) {
    const row = exactRecord(value, ["ok", "styles"], "Program styles response");
    return Object.freeze({ ok: true, styles: ownProgramStylesV1(row.styles) });
  }
  const row = exactRecord(value, ["ok", "diagnostics"], "Program styles refusal");
  if (row.ok !== false) throw new TypeError("Program styles response is invalid");
  return Object.freeze({
    ok: false,
    diagnostics: ownDiagnostics(row.diagnostics, "Program styles refusal.diagnostics", true),
  });
}

function ownId(value: unknown, at: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > ID_MAX_CHARS ||
    // oxlint-disable-next-line eslint/no-control-regex -- an id may not contain control characters
    /[\0-\x1f]/u.test(value)
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  return value;
}

function ownIds(value: unknown, max: number, at: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > max)
    throw new TypeError(`${at} is invalid`);
  const ids = value.map((id, index) => ownId(id, `${at}[${index}]`));
  if (new Set(ids).size !== ids.length) throw new TypeError(`${at} repeats an id`);
  return Object.freeze(ids);
}

/**
 * The first location where `value` is not exactly representable as JSON, or `null`. `$` names
 * the whole value, `$[0].a` a member. `JSON.stringify` would silently drop or rewrite these.
 */
export function programJsonPathOfV1(
  value: unknown,
  path = "$",
  seen = new Set<object>(),
): string | null {
  if (value === null || typeof value === "boolean" || typeof value === "string") return null;
  if (typeof value === "number")
    return Number.isFinite(value) && !Object.is(value, -0) ? null : path;
  if (typeof value !== "object") return path;
  if (seen.has(value)) return path;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index)) return `${path}[${index}]`;
        const found = programJsonPathOfV1(value[index], `${path}[${index}]`, seen);
        if (found !== null) return found;
      }
      return Reflect.ownKeys(value).length === value.length + 1 ? null : path;
    }
    const prototype = Object.getPrototypeOf(value) as unknown;
    if (prototype !== Object.prototype && prototype !== null) return path;
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") return path;
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!("value" in descriptor) || !descriptor.enumerable) return `${path}.${key}`;
      const found = programJsonPathOfV1(descriptor.value, `${path}.${key}`, seen);
      if (found !== null) return found;
    }
    return null;
  } finally {
    seen.delete(value);
  }
}

function ownJsonParams(value: unknown, at: string): { readonly [key: string]: ProgramJsonValueV1 } {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    programJsonPathOfV1(value) !== null
  ) {
    throw new TypeError(`${at} must be a JSON object`);
  }
  return value as { readonly [key: string]: ProgramJsonValueV1 };
}

function ownRepair(value: unknown, at: string): ProgramWireDiagnosticV1["repair"] {
  const record = exactRecord(value, ["id"], at, ["params"]);
  return Object.freeze({
    id: ownId(record.id, `${at}.id`),
    ...(record.params === undefined
      ? {}
      : { params: ownJsonParams(record.params, `${at}.params`) }),
  });
}

export function ownProgramWireDiagnosticV1(
  value: unknown,
  at = "program diagnostic",
): ProgramWireDiagnosticV1 {
  const record = exactRecord(value, ["code", "fault", "message", "repair"], at);
  if (
    typeof record.code !== "string" ||
    !/^KST_[A-Z0-9_]+$/u.test(record.code) ||
    (record.fault !== "user" && record.fault !== "system") ||
    typeof record.message !== "string"
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  return Object.freeze({
    code: record.code,
    fault: record.fault,
    message: record.message,
    repair: ownRepair(record.repair, `${at}.repair`),
  });
}

function ownDiagnostics(
  value: unknown,
  at: string,
  nonEmpty: boolean,
): readonly ProgramWireDiagnosticV1[] {
  if (!Array.isArray(value) || (nonEmpty && value.length === 0))
    throw new TypeError(`${at} is invalid`);
  return Object.freeze(
    value.map((row, index) => ownProgramWireDiagnosticV1(row, `${at}[${index}]`)),
  );
}

export function ownProgramCallErrorV1(
  value: unknown,
  at = "program call error",
): ProgramCallErrorV1 {
  const record = exactRecord(value, ["origin", "name", "message"], at, [
    "code",
    "fault",
    "reason",
    "field",
    "repair",
  ]);
  const coded = ["code", "fault", "reason", "field", "repair"].some(
    (key) => record[key] !== undefined,
  );
  if (
    (record.origin !== "refusal" && record.origin !== "authored") ||
    (record.origin === "authored" && coded) ||
    typeof record.name !== "string" ||
    typeof record.message !== "string" ||
    (record.code !== undefined && typeof record.code !== "string") ||
    (record.fault !== undefined && record.fault !== "user" && record.fault !== "system") ||
    (record.reason !== undefined && typeof record.reason !== "string") ||
    (record.field !== undefined && typeof record.field !== "string")
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  return Object.freeze({
    origin: record.origin,
    name: record.name,
    message: record.message,
    ...(record.code === undefined ? {} : { code: record.code as string }),
    ...(record.fault === undefined ? {} : { fault: record.fault as "user" | "system" }),
    ...(record.reason === undefined ? {} : { reason: record.reason as string }),
    ...(record.field === undefined ? {} : { field: record.field as string }),
    ...(record.repair === undefined ? {} : { repair: ownRepair(record.repair, `${at}.repair`) }),
  });
}

export function ownProgramOpenRequestV1(value: unknown): ProgramOpenRequestV1 {
  const record = exactRecord(value, ["revision", "programId"], "program open request", ["waitMs"]);
  if (record.revision !== 1) throw new TypeError("program open request.revision is invalid");
  if (
    record.waitMs !== undefined &&
    (!Number.isSafeInteger(record.waitMs) ||
      (record.waitMs as number) < 0 ||
      (record.waitMs as number) > PROGRAM_OPEN_MAX_WAIT_MS)
  ) {
    throw new TypeError("program open request.waitMs is invalid");
  }
  return Object.freeze({
    revision: 1,
    programId: ownId(record.programId, "program open request.programId"),
    ...(record.waitMs === undefined ? {} : { waitMs: record.waitMs as number }),
  });
}

export function ownProgramOpenRevisionRequestV1(value: unknown): ProgramOpenRevisionRequestV1 {
  const record = exactRecord(
    value,
    ["revision", "programId", "revisionId"],
    "program open-revision request",
  );
  if (record.revision !== 1)
    throw new TypeError("program open-revision request.revision is invalid");
  if (typeof record.revisionId !== "string" || !isCanonicalId("mpr1_b3:", record.revisionId)) {
    throw new TypeError("program open-revision request.revisionId is invalid");
  }
  return Object.freeze({
    revision: 1,
    programId: ownId(record.programId, "program open-revision request.programId"),
    revisionId: record.revisionId,
  });
}

export function ownProgramCallRequestV1(value: unknown): ProgramCallRequestV1 {
  const record = exactRecord(
    value,
    ["revision", "activationId", "encodedArgs"],
    "program call request",
    ["entryId", "querySourceId"],
  );
  const query = Object.hasOwn(record, "querySourceId");
  if (
    query === Object.hasOwn(record, "entryId") ||
    (query && !isCanonicalId("b3:", record.querySourceId))
  ) {
    throw new TypeError("program call request must name one exact entry or readonly query source");
  }
  const target: ProgramCallTargetV1 = query
    ? { querySourceId: record.querySourceId as string }
    : { entryId: ownId(record.entryId, "program call request.entryId") };
  if (
    record.revision !== 1 ||
    typeof record.encodedArgs !== "string" ||
    !decodeTransportTuple(record.encodedArgs).ok
  ) {
    throw new TypeError("program call request is invalid");
  }
  return Object.freeze({
    revision: 1,
    activationId: ownId(record.activationId, "program call request.activationId"),
    ...target,
    encodedArgs: record.encodedArgs as string,
  });
}

export function ownProgramReleaseRequestV1(value: unknown): ProgramReleaseRequestV1 {
  const record = exactRecord(value, ["revision", "activationIds"], "program release request");
  if (record.revision !== 1) throw new TypeError("program release request.revision is invalid");
  return Object.freeze({
    revision: 1,
    activationIds: ownIds(
      record.activationIds,
      PROGRAM_RELEASE_MAX_ACTIVATIONS,
      "program release request.activationIds",
    ),
  });
}

export function ownProgramStatusRequestV1(value: unknown): ProgramStatusRequestV1 {
  const record = exactRecord(value, ["revision", "programIds"], "program status request");
  if (record.revision !== 1) throw new TypeError("program status request.revision is invalid");
  return Object.freeze({
    revision: 1,
    programIds: ownIds(
      record.programIds,
      PROGRAM_STATUS_MAX_PROGRAMS,
      "program status request.programIds",
    ),
  });
}

export function ownProgramRebindRequestV1(value: unknown): ProgramRebindRequestV1 {
  const record = exactRecord(
    value,
    ["revision", "activationId", "successor"],
    "program rebind request",
  );
  if (record.revision !== 1) throw new TypeError("program rebind request.revision is invalid");
  return Object.freeze({
    revision: 1,
    activationId: ownId(record.activationId, "program rebind request.activationId"),
    successor: ownProjectBrowserReleaseV1(record.successor),
  });
}

export function ownProgramUpdateRequestV1(value: unknown): ProgramUpdateRequestV1 {
  const record = exactRecord(value, ["revision", "activationId"], "program update request");
  if (record.revision !== 1) throw new TypeError("program update request.revision is invalid");
  return Object.freeze({
    revision: 1,
    activationId: ownId(record.activationId, "program update request.activationId"),
  });
}

export function ownProgramUpdatedRequestV1(value: unknown): ProgramUpdatedRequestV1 {
  const record = exactRecord(
    value,
    ["revision", "activationId", "revisionId"],
    "program updated request",
  );
  if (record.revision !== 1) throw new TypeError("program updated request.revision is invalid");
  return Object.freeze({
    revision: 1,
    activationId: ownId(record.activationId, "program updated request.activationId"),
    revisionId: ownId(record.revisionId, "program updated request.revisionId"),
  });
}

export function ownProgramStreamRequestV1(value: unknown): ProgramStreamRequestV1 {
  const record = exactRecord(value, ["revision", "activationId"], "program stream request");
  if (record.revision !== 1) throw new TypeError("program stream request.revision is invalid");
  return Object.freeze({
    revision: 1,
    activationId: ownId(record.activationId, "program stream request.activationId"),
  });
}

/** A stream answer; the gateway sends it and the page reads it with the same check. */
export function ownProgramStreamResponseV1(value: unknown): ProgramStreamResponseV1 {
  const kind = (value as { kind?: unknown } | null)?.kind;
  if (kind === "refused") {
    const record = exactRecord(
      value,
      ["revision", "kind", "diagnostics"],
      "program stream refusal",
    );
    if (record.revision !== 1) throw new TypeError("program stream refusal.revision is invalid");
    return Object.freeze({
      revision: 1,
      kind,
      diagnostics: ownDiagnostics(record.diagnostics, "program stream refusal.diagnostics", true),
    });
  }
  if (kind === "idle") {
    const record = exactRecord(value, ["revision", "kind"], "program stream answer");
    if (record.revision !== 1) throw new TypeError("program stream answer.revision is invalid");
    return Object.freeze({ revision: 1, kind });
  }
  if (kind === "streamed") {
    const record = exactRecord(
      value,
      ["revision", "kind", "streamId", "seq", "revisionId", "successor"],
      "program stream answer",
      ["styles"],
    );
    if (record.revision !== 1 || !Number.isSafeInteger(record.seq) || (record.seq as number) < 1) {
      throw new TypeError("program stream answer is invalid");
    }
    return Object.freeze({
      revision: 1,
      kind,
      seq: record.seq as number,
      successor: ownProgramSuccessorWireV1(record.successor, "program stream answer.successor"),
      ...(record.styles === undefined ? {} : { styles: ownProgramStylesV1(record.styles) }),
      streamId: ownId(record.streamId, "program stream answer.streamId"),
      revisionId: ownId(record.revisionId, "program stream answer.revisionId"),
    });
  }
  const record = exactRecord(
    value,
    ["revision", "kind", "streamId", "outcome", "revisionId", "successor"],
    "program stream answer",
    ["styles"],
  );
  if (
    record.revision !== 1 ||
    kind !== "ended" ||
    (record.outcome !== "admitted" && record.outcome !== "abandoned")
  ) {
    throw new TypeError("program stream answer is invalid");
  }
  return Object.freeze({
    revision: 1,
    kind,
    outcome: record.outcome,
    successor: ownProgramSuccessorWireV1(record.successor, "program stream answer.successor"),
    ...(record.styles === undefined ? {} : { styles: ownProgramStylesV1(record.styles) }),
    streamId: ownId(record.streamId, "program stream answer.streamId"),
    revisionId: ownId(record.revisionId, "program stream answer.revisionId"),
  });
}

export function ownProgramRebindResponseV1(value: unknown): ProgramRebindResponseV1 {
  const kind = (value as { kind?: unknown } | null)?.kind;
  if (kind === "refused") {
    const record = exactRecord(
      value,
      ["revision", "kind", "diagnostics"],
      "program rebind refusal",
    );
    if (record.revision !== 1) throw new TypeError("program rebind refusal.revision is invalid");
    return Object.freeze({
      revision: 1,
      kind,
      diagnostics: ownDiagnostics(record.diagnostics, "program rebind refusal.diagnostics", true),
    });
  }
  const record = exactRecord(value, ["revision", "kind"], "program rebind answer");
  if (record.revision !== 1 || kind !== "rebound")
    throw new TypeError("program rebind answer is invalid");
  return Object.freeze({ revision: 1, kind: "rebound" });
}

export function ownProgramUpdateResponseV1(value: unknown): ProgramUpdateResponseV1 {
  const kind = (value as { kind?: unknown } | null)?.kind;
  if (kind === "refused") {
    const record = exactRecord(
      value,
      ["revision", "kind", "diagnostics"],
      "program update refusal",
    );
    if (record.revision !== 1) throw new TypeError("program update refusal.revision is invalid");
    return Object.freeze({
      revision: 1,
      kind,
      diagnostics: ownDiagnostics(record.diagnostics, "program update refusal.diagnostics", true),
    });
  }
  const record = exactRecord(
    value,
    ["revision", "kind", "revisionId", "successor"],
    "program update answer",
    ["styles"],
  );
  if (record.revision !== 1 || kind !== "issued")
    throw new TypeError("program update answer is invalid");
  return Object.freeze({
    revision: 1,
    kind,
    successor: ownProgramSuccessorWireV1(record.successor, "program update answer.successor"),
    ...(record.styles === undefined ? {} : { styles: ownProgramStylesV1(record.styles) }),
    revisionId: ownId(record.revisionId, "program update answer.revisionId"),
  });
}

export function ownProgramUpdatedResponseV1(value: unknown): ProgramUpdatedResponseV1 {
  const kind = (value as { kind?: unknown } | null)?.kind;
  if (kind === "refused") {
    const record = exactRecord(
      value,
      ["revision", "kind", "diagnostics"],
      "program updated refusal",
    );
    if (record.revision !== 1) throw new TypeError("program updated refusal.revision is invalid");
    return Object.freeze({
      revision: 1,
      kind,
      diagnostics: ownDiagnostics(record.diagnostics, "program updated refusal.diagnostics", true),
    });
  }
  const record = exactRecord(value, ["revision", "kind"], "program updated answer");
  if (record.revision !== 1 || kind !== "recorded")
    throw new TypeError("program updated answer is invalid");
  return Object.freeze({ revision: 1, kind: "recorded" });
}

/** Header value naming the record a page runs for a successor request (`none` for no record). */
export function programHaveHeaderV1(recordId: string | undefined): string {
  return recordId ?? "none";
}

/**
 * The head of one successor-form answer's message: a successor message object with a
 * `program-client` binding. Its record and units are decoded once, by the mount
 * (`@karst/client-runtime` `bindProgramClientSuccessor`, KST_EXECUTION_UNIT_UNDECODABLE when they do not decode).
 */
export function ownProgramSuccessorWireV1(value: unknown, at: string): ProgramSuccessorWireV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  const message = value as Record<string, unknown>;
  const binding = message.binding as { readonly kind?: unknown } | null | undefined;
  if (
    message.abi !== "nf-successor/6" ||
    message.projection !== "client" ||
    typeof binding !== "object" ||
    binding === null ||
    binding.kind !== "program-client"
  ) {
    throw new TypeError(`${at} is not a program client successor message`);
  }
  return message;
}

export function ownProgramOpenResponseV1(value: unknown): ProgramOpenResponseV1 {
  const kind = (value as { kind?: unknown } | null)?.kind;
  if (kind === "refused") {
    const record = exactRecord(value, ["revision", "kind", "diagnostics"], "program open refusal");
    if (record.revision !== 1) throw new TypeError("program open refusal.revision is invalid");
    return Object.freeze({
      revision: 1,
      kind,
      diagnostics: ownDiagnostics(record.diagnostics, "program open refusal.diagnostics", true),
    });
  }
  const record = exactRecord(
    value,
    ["revision", "kind", "activationId", "revisionId", "successor"],
    "program open answer",
    ["styles"],
  );
  if (record.revision !== 1 || kind !== "opened")
    throw new TypeError("program open answer is invalid");
  return Object.freeze({
    revision: 1,
    kind,
    successor: ownProgramSuccessorWireV1(record.successor, "program open answer.successor"),
    ...(record.styles === undefined ? {} : { styles: ownProgramStylesV1(record.styles) }),
    activationId: ownId(record.activationId, "program open answer.activationId"),
    revisionId: ownId(record.revisionId, "program open answer.revisionId"),
  });
}

export function ownProgramCallResponseV1(value: unknown): ProgramCallResponseV1 {
  const kind = (value as { kind?: unknown } | null)?.kind;
  if (kind === "failed") {
    const record = exactRecord(value, ["revision", "kind", "error"], "program call failure");
    if (record.revision !== 1) throw new TypeError("program call failure.revision is invalid");
    return Object.freeze({ revision: 1, kind, error: ownProgramCallErrorV1(record.error) });
  }
  const record = exactRecord(value, ["revision", "kind", "encodedResult"], "program call answer");
  if (
    record.revision !== 1 ||
    kind !== "returned" ||
    typeof record.encodedResult !== "string" ||
    !decodeOperationResult(record.encodedResult).ok
  ) {
    throw new TypeError("program call answer is invalid");
  }
  return Object.freeze({ revision: 1, kind, encodedResult: record.encodedResult as string });
}

export function ownProgramReleaseResponseV1(value: unknown): ProgramReleaseResponseV1 {
  const record = exactRecord(value, ["revision", "kind"], "program release answer");
  if (record.revision !== 1 || record.kind !== "released")
    throw new TypeError("program release answer is invalid");
  return Object.freeze({ revision: 1, kind: "released" });
}

export function ownProgramWireStatusV1(value: unknown, at = "program status"): ProgramWireStatusV1 {
  const record = exactRecord(value, ["programId", "head", "eligibility", "diagnostics"], at);
  const programId = ownId(record.programId, `${at}.programId`);
  if (record.eligibility === "ended") {
    const diagnostics = ownDiagnostics(record.diagnostics, `${at}.diagnostics`, false);
    if (record.head !== null || !diagnostics.some((row) => row.code === "KST_PROGRAM_ENDED")) {
      throw new TypeError(
        `${at} of an ended program must have no head and carry KST_PROGRAM_ENDED`,
      );
    }
    return Object.freeze({ programId, head: null, eligibility: "ended" as const, diagnostics });
  }
  if (
    record.eligibility !== "eligible" &&
    record.eligibility !== "pending" &&
    record.eligibility !== "suspended"
  ) {
    throw new TypeError(`${at}.eligibility is invalid`);
  }
  return Object.freeze({
    programId,
    head: ownId(record.head, `${at}.head`),
    eligibility: record.eligibility,
    diagnostics: ownDiagnostics(record.diagnostics, `${at}.diagnostics`, false),
  });
}

export function ownProgramStatusResponseV1(value: unknown): ProgramStatusResponseV1 {
  const record = exactRecord(value, ["revision", "kind", "statuses"], "program status answer");
  if (
    record.revision !== 1 ||
    record.kind !== "status" ||
    !Array.isArray(record.statuses) ||
    record.statuses.length > PROGRAM_STATUS_MAX_PROGRAMS
  ) {
    throw new TypeError("program status answer is invalid");
  }
  const statuses = record.statuses.map((row, index) =>
    ownProgramWireStatusV1(row, `program status answer.statuses[${index}]`),
  );
  if (new Set(statuses.map((row) => row.programId)).size !== statuses.length) {
    throw new TypeError("program status answer repeats a program");
  }
  return Object.freeze({ revision: 1, kind: "status", statuses: Object.freeze(statuses) });
}

export function ownProgramChangedEventV1(value: unknown): ProgramChangedEventV1 {
  if (
    ["program-question-opened", "program-question-resolved"].includes(
      (value as { kind?: string } | null)?.kind ?? "",
    )
  ) {
    const opened = (value as { kind: string }).kind === "program-question-opened";
    const source = exactRecord(
      value,
      ["revision", "kind", "name", "questionId", ...(opened ? ["question"] : [])],
      "program question event",
    );
    ownRevisionOne(source, "program question event");
    const identity = {
      revision: 1 as const,
      name: ownProgramNameV1(source.name),
      questionId: ownId(source.questionId, "question.questionId"),
    };
    return opened
      ? { ...identity, kind: "program-question-opened", question: ownHelmQuestion(source.question) }
      : { ...identity, kind: "program-question-resolved" };
  }
  if (
    ["program-name-bound", "program-name-freed"].includes(
      (value as { kind?: string } | null)?.kind ?? "",
    )
  ) {
    const record = exactRecord(
      value,
      ["revision", "kind", "name", "programId"],
      "program name event",
    );
    ownRevisionOne(record, "program name event");
    return Object.freeze({
      revision: 1,
      kind: record.kind as "program-name-bound" | "program-name-freed",
      name: ownProgramNameV1(record.name),
      programId: ownProgramId(record.programId, "program name event.programId"),
    });
  }
  if ((value as { kind?: unknown } | null)?.kind === "program-generation-changed") {
    const record = exactRecord(
      value,
      ["revision", "kind", "programId", "runId", "status"],
      "program event",
    );
    if (record.revision !== 1 || !RUN_STATUSES.has(record.status as string)) {
      throw new TypeError("program event identity is invalid");
    }
    return Object.freeze({
      revision: 1,
      kind: "program-generation-changed",
      programId: ownId(record.programId, "program event.programId"),
      runId: ownId(record.runId, "program event.runId"),
      status: record.status as ProgramGenerationRunStatusV1,
    });
  }
  const record = exactRecord(value, ["revision", "kind", "programId"], "program event");
  if (
    record.revision !== 1 ||
    (record.kind !== "program-changed" && record.kind !== "program-streamed")
  ) {
    throw new TypeError("program event identity is invalid");
  }
  return Object.freeze({
    revision: 1,
    kind: record.kind,
    programId: ownId(record.programId, "program event.programId"),
  });
}

// ── Generation ─────────────────────────────────────────
//
// The application's generation requests: `generate`, `generation` (status read), `cancel`,
// `repair` and `retry`, plus Helm workspace's `helm-repair`, and the
// provider's `save` and `release` of an ephemeral program. Same origin,
// issued browser client, POST JSON; unlike the mount routes they
// name no release (a run does not depend on the page's installed release). The gateway binds the
// requesting browser client from the verified request, never from the body, and forwards to the
// project-service generation runner. A runner refusal is an answer (`refused`, HTTP 409) carrying
// its coded diagnostic; the run record never carries another client's id.

export const PROGRAM_GENERATION_PATHS_V1 = Object.freeze({
  generate: "/__karst/program/generate",
  resolveName: "/__karst/program/resolve-name",
  reset: "/__karst/program/reset",
  generation: "/__karst/program/generation",
  cancel: "/__karst/program/cancel",
  repair: "/__karst/program/repair",
  retry: "/__karst/program/retry",
  /**
   * Helm workspace's explicit Repair: always the `helm-repair` origin (its own run
   * cap), and it must name the head the panel displayed. `repair` stays `application`-only.
   */
  helmRepair: "/__karst/program/helm-repair",
  /** Keep an unsaved program durably, against its settled head. */
  save: "/__karst/program/save",
  /**
   * End an unsaved program (`released`); a saved one is unchanged. Not the
   * mount routes' `release`, which releases a page's activations.
   */
  release: "/__karst/program/release-program",
} as const);

export type ProgramGenerationPathV1 =
  (typeof PROGRAM_GENERATION_PATHS_V1)[keyof typeof PROGRAM_GENERATION_PATHS_V1];

export function isProgramGenerationPathV1(pathname: string): pathname is ProgramGenerationPathV1 {
  return Object.values(PROGRAM_GENERATION_PATHS_V1).includes(pathname as ProgramGenerationPathV1);
}

/** The runner's prompt bound; the request body bound (32 KiB) usually binds first. */
export const PROGRAM_GENERATION_PROMPT_MAX_CHARS = 32 * 1024;
/** The runner's repair `problem` bound. */
export const PROGRAM_GENERATION_PROBLEM_MAX_CHARS = 8 * 1024;

/** The Program ID grammar of `@karst/project-service` `ownProgramId`. */
const PROGRAM_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const PROGRAM_ID_MAX = 64;
/** The revision identity grammar of `ownProgramRevisionId`. */
const REVISION_ID = /^mpr1_b3:[0-9a-f]{32}$/u;

export type ProgramGenerationRunStatusV1 =
  | "running"
  | "settled"
  | "exhausted"
  | "cancelled"
  | "interrupted"
  | "failed";
const RUN_STATUSES: ReadonlySet<string> = new Set([
  "running",
  "settled",
  "exhausted",
  "cancelled",
  "interrupted",
  "failed",
]);

/** What a run record carries to a page; never the requesting browser client (a credential). */
export interface ProgramGenerationRunV1 {
  readonly runId: string;
  readonly origin: "application" | "helm-repair";
  readonly status: ProgramGenerationRunStatusV1;
  readonly submissions: number;
  readonly expectedHead: string | null;
  readonly startedAt: string;
  readonly settledAt: string | null;
  readonly settledRevisionId: string | null;
  readonly diagnostics: readonly {
    readonly code: string;
    readonly reason?: string;
    readonly detail?: string;
  }[];
}

export interface ProgramGenerationGenerateRequestV1 {
  readonly revision: 1;
  readonly prompt: string;
  /** Continue this program; a name addresses a host-minted program when this is absent. */
  readonly programId?: string;
  /** With `programId` only: the saved head the caller expects (KST_PROGRAM_HEAD_CONFLICT when another). */
  readonly expectedHead?: string;
  /**
   * For a new name: the new program's persistence (ephemeral when absent). For an existing program: omitted or
   * the named program's own persistence, else KST_PROGRAM_PERSISTENCE_REFUSED.
   */
  readonly persistence?: "ephemeral" | "durable";
  /** The run may ask the user through `await_program` (`onAsk` or `interactive`). */
  readonly interactive?: true;
  /** Resolve or create under this project-local mount name. Exactly one of name and programId. */
  readonly name?: string;
  readonly site?: { readonly address: AuthoredSiteRef; readonly releaseImageId: string };
}

export interface ProgramGenerationProgramRequestV1 {
  readonly revision: 1;
  readonly programId: string;
}

export interface ProgramGenerationCancelRequestV1 {
  readonly revision: 1;
  readonly programId: string;
  /** The run to cancel; the running run when absent. */
  readonly runId?: string;
}

export interface ProgramGenerationRepairRequestV1 {
  readonly revision: 1;
  readonly programId: string;
  /** Only the application origin crosses this route; Helm workspace repairs through its own. */
  readonly origin?: "application";
  readonly problem?: string;
  readonly expectedHead?: string;
}

/** `helm-repair`: the head the panel displayed is required; the origin is the route's. */
export interface ProgramGenerationHelmRepairRequestV1 {
  readonly revision: 1;
  readonly programId: string;
  readonly expectedHead: string;
  readonly problem?: string;
}

export interface ProgramGenerationRetryRequestV1 {
  readonly revision: 1;
  readonly programId: string;
  /** Null expects a program that has no head yet. */
  readonly expectedHead?: string | null;
}

export interface ProgramGenerationSaveRequestV1 {
  readonly revision: 1;
  readonly programId: string;
  /** The settled head to keep; another head refuses KST_PROGRAM_HEAD_CONFLICT with the actual head. */
  readonly expectedHead: string;
}

export interface ProgramGenerationRefusedV1 {
  readonly revision: 1;
  readonly kind: "refused";
  readonly programId: string | null;
  readonly diagnostic: ProgramWireDiagnosticV1;
  /** The program's current or latest run, when one exists. */
  readonly run: ProgramGenerationRunV1 | null;
}

/**
 * A start answer. `joined`: a named create joined another caller's concurrent create of the same
 * name; `programId` and `runId` are that create's, and this request's prompt was not run.
 */
export type ProgramGenerationStartResponseV1 =
  | {
      readonly revision: 1;
      readonly kind: "started";
      readonly programId: string;
      readonly runId: string;
      readonly joined?: true;
    }
  | ProgramGenerationRefusedV1;

export type ProgramGenerationCancelResponseV1 =
  | {
      readonly revision: 1;
      readonly kind: "cancelled";
      readonly programId: string;
      readonly runId: string;
      /** Accepted and pending: the run as it was, usually still `running`; its settlement follows. */
      readonly run: ProgramGenerationRunV1 | null;
    }
  | ProgramGenerationRefusedV1;

/**
 * A save answer: `saved` names the unchanged head, now durable (a repeated save of a completed one
 * answers the same). A refusal carries the service's first diagnostic: KST_PROGRAM_HEAD_CONFLICT (stale head),
 * KST_PROGRAM_ENDED (ended), KST_PROGRAM_SAVE_REFUSED (`already-durable`, `incompatible`) or KST_PROGRAM_SAVE_UNSETTLED (the
 * write failed or its outcome is unknown; saving again resolves it); its `run` is always null.
 */
export type ProgramGenerationSaveResponseV1 =
  | {
      readonly revision: 1;
      readonly kind: "saved";
      readonly programId: string;
      readonly savedHead: string;
    }
  | ProgramGenerationRefusedV1;

/**
 * A release answer: `released` with `persistence: "ephemeral"` ended the program (its mounts
 * stop; its server activations drain afterwards), `"durable"` changed nothing because it is saved.
 * A refusal: KST_PROGRAM_ENDED (already ended), KST_PROGRAM_HEAD_CONFLICT `missing`, or the program store's fault.
 */
export type ProgramGenerationReleaseResponseV1 =
  | {
      readonly revision: 1;
      readonly kind: "released";
      readonly programId: string;
      readonly persistence: "ephemeral" | "durable";
    }
  | ProgramGenerationRefusedV1;

/** Settled head and run status, reported separately; nothing here claims a page rendered anything. */
export interface ProgramGenerationStatusResponseV1 {
  readonly revision: 1;
  readonly kind: "generation";
  readonly programId: string;
  /** The settled head: saved, or in memory for a live ephemeral program. */
  readonly head: string | null;
  /** `ephemeral` for a live or ended unsaved program. */
  readonly persistence: "ephemeral" | "durable";
  /** Equal to `head`. */
  readonly settledHead: string | null;
  /** `head` for a durable program; null while ephemeral. */
  readonly savedHead: string | null;
  /** Derived: `pending` while the reserving run runs, `fulfilled` once a head exists, else `unfulfilled`. */
  readonly reservation: "pending" | "fulfilled" | "unfulfilled" | null;
  readonly run: ProgramGenerationRunV1 | null;
  /**
   * The running run has an open question tagged with its id;
   * derived at status time, so false after a restart.
   */
  readonly asking: boolean;
  /** KST_PROGRAM_GENERATION_RECORD_UNREADABLE: the generation record could not be read or a settlement could not be written. */
  readonly generationUnavailable?: ProgramWireDiagnosticV1;
}

function ownProgramId(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length > PROGRAM_ID_MAX || !PROGRAM_ID.test(value)) {
    throw new TypeError(
      `${at} must be a lowercase kebab-case slug of 1..${String(PROGRAM_ID_MAX)} characters`,
    );
  }
  return value;
}

function ownRevisionId(value: unknown, at: string): string {
  if (typeof value !== "string" || !REVISION_ID.test(value))
    throw new TypeError(`${at} is not a revision identity`);
  return value;
}

function ownText(value: unknown, max: number, at: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max) {
    throw new TypeError(`${at} must be a non-blank string of at most ${String(max)} characters`);
  }
  return value;
}

function ownRevisionOne(record: Record<string, unknown>, at: string): void {
  if (record.revision !== 1) throw new TypeError(`${at}.revision is invalid`);
}

export function ownProgramGenerationGenerateRequestV1(
  value: unknown,
): ProgramGenerationGenerateRequestV1 {
  const at = "program generation request";
  const record = exactRecord(value, ["revision", "prompt"], at, [
    "programId",
    "expectedHead",
    "persistence",
    "name",
    "site",
    "interactive",
  ]);
  ownRevisionOne(record, at);
  if ((record.name === undefined) === (record.programId === undefined))
    throw new TypeError(`${at} needs exactly name or programId`);
  if (record.expectedHead !== undefined && record.programId === undefined) {
    throw new TypeError(`${at}.expectedHead needs a programId`);
  }
  if (
    record.persistence !== undefined &&
    record.persistence !== "ephemeral" &&
    record.persistence !== "durable"
  ) {
    throw new TypeError(`${at}.persistence must be ephemeral or durable`);
  }
  if (record.interactive !== undefined && record.interactive !== true)
    throw new TypeError(`${at}.interactive must be true`);
  return Object.freeze({
    revision: 1,
    prompt: ownText(record.prompt, PROGRAM_GENERATION_PROMPT_MAX_CHARS, `${at}.prompt`),
    ...(record.programId === undefined
      ? {}
      : { programId: ownProgramId(record.programId, `${at}.programId`) }),
    ...(record.expectedHead === undefined
      ? {}
      : { expectedHead: ownRevisionId(record.expectedHead, `${at}.expectedHead`) }),
    ...(record.persistence === undefined ? {} : { persistence: record.persistence }),
    ...(record.name === undefined ? {} : { name: ownProgramNameV1(record.name) }),
    ...(record.site === undefined ? {} : { site: ownProgramGenerationSiteV1(record.site) }),
    ...(record.interactive === undefined ? {} : { interactive: true }),
  });
}

export function ownProgramNameV1(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    new TextEncoder().encode(value).byteLength > 128
  )
    throw new TypeError("program name must contain 1..128 UTF-8 bytes");
  return value;
}

function ownProgramGenerationSiteV1(
  value: unknown,
): NonNullable<ProgramGenerationGenerateRequestV1["site"]> {
  const record = exactRecord(value, ["address", "releaseImageId"], "program mount site");
  const address = decodeAuthoredSiteRef(encodeAuthoredSiteRef(record.address as AuthoredSiteRef));
  return Object.freeze({
    address,
    releaseImageId: ownId(record.releaseImageId, "site.releaseImageId"),
  });
}

export interface ProgramGenerationNameRequestV1 {
  readonly revision: 1;
  readonly name: string;
}
export type ProgramGenerationResetRequestV1 = Readonly<{ revision: 1 }> &
  (Readonly<{ name: string; programId?: never }> | Readonly<{ programId: string; name?: never }>);
export type ProgramGenerationResolveResponseV1 = Readonly<{
  revision: 1;
  kind: "resolved";
  programId: string | null;
  settledHead?: string | null;
  question?: HelmQuestion;
  /** Auth enabled, and this caller cannot write the resolved program: its chat is not theirs. */
  writable?: false;
}>;
export type ProgramGenerationResetResponseV1 =
  | Readonly<{ revision: 1; kind: "reset"; programId: string | null }>
  | ProgramGenerationRefusedV1;

export function ownProgramGenerationNameRequestV1(value: unknown): ProgramGenerationNameRequestV1 {
  const record = exactRecord(value, ["revision", "name"], "program name request");
  ownRevisionOne(record, "program name request");
  return Object.freeze({ revision: 1, name: ownProgramNameV1(record.name) });
}
export function ownProgramGenerationResetRequestV1(
  value: unknown,
): ProgramGenerationResetRequestV1 {
  const record = exactRecord(value, ["revision"], "program reset request", ["name", "programId"]);
  ownRevisionOne(record, "program reset request");
  if ((record.name === undefined) === (record.programId === undefined))
    throw new TypeError("reset needs exactly name or programId");
  return record.name === undefined
    ? Object.freeze({ revision: 1, programId: ownProgramId(record.programId, "reset.programId") })
    : Object.freeze({ revision: 1, name: ownProgramNameV1(record.name) });
}
export function ownProgramGenerationResolveResponseV1(
  value: unknown,
): ProgramGenerationResolveResponseV1 {
  const record = exactRecord(value, ["revision", "kind", "programId"], "program name answer", [
    "settledHead",
    "question",
    "writable",
  ]);
  ownRevisionOne(record, "program name answer");
  if (record.kind !== "resolved") throw new TypeError("invalid program name answer");
  if (record.writable !== undefined && record.writable !== false)
    throw new TypeError("invalid program name answer");
  return Object.freeze({
    revision: 1,
    kind: "resolved",
    programId: record.programId === null ? null : ownProgramId(record.programId, "name.programId"),
    ...(record.settledHead === undefined
      ? {}
      : {
          settledHead:
            record.settledHead === null ? null : ownId(record.settledHead, "name.settledHead"),
        }),
    ...(record.question === undefined ? {} : { question: ownHelmQuestion(record.question) }),
    ...(record.writable === undefined ? {} : { writable: false as const }),
  });
}
export function ownProgramGenerationResetResponseV1(
  value: unknown,
): ProgramGenerationResetResponseV1 {
  if ((value as { kind?: unknown } | null)?.kind === "refused")
    return ownRefused(value, "program reset answer");
  const record = exactRecord(value, ["revision", "kind", "programId"], "program reset answer");
  ownRevisionOne(record, "program reset answer");
  if (record.kind !== "reset") throw new TypeError("invalid program reset answer");
  return Object.freeze({
    revision: 1,
    kind: "reset",
    programId: record.programId === null ? null : ownProgramId(record.programId, "reset.programId"),
  });
}

export function ownProgramGenerationProgramRequestV1(
  value: unknown,
): ProgramGenerationProgramRequestV1 {
  const at = "program generation status request";
  const record = exactRecord(value, ["revision", "programId"], at);
  ownRevisionOne(record, at);
  return Object.freeze({
    revision: 1,
    programId: ownProgramId(record.programId, `${at}.programId`),
  });
}

export function ownProgramGenerationSaveRequestV1(value: unknown): ProgramGenerationSaveRequestV1 {
  const at = "program generation save request";
  const record = exactRecord(value, ["revision", "programId", "expectedHead"], at);
  ownRevisionOne(record, at);
  return Object.freeze({
    revision: 1,
    programId: ownProgramId(record.programId, `${at}.programId`),
    expectedHead: ownRevisionId(record.expectedHead, `${at}.expectedHead`),
  });
}

export function ownProgramGenerationCancelRequestV1(
  value: unknown,
): ProgramGenerationCancelRequestV1 {
  const at = "program generation cancel request";
  const record = exactRecord(value, ["revision", "programId"], at, ["runId"]);
  ownRevisionOne(record, at);
  return Object.freeze({
    revision: 1,
    programId: ownProgramId(record.programId, `${at}.programId`),
    ...(record.runId === undefined ? {} : { runId: ownId(record.runId, `${at}.runId`) }),
  });
}

export function ownProgramGenerationRepairRequestV1(
  value: unknown,
): ProgramGenerationRepairRequestV1 {
  const at = "program generation repair request";
  const record = exactRecord(value, ["revision", "programId"], at, [
    "origin",
    "problem",
    "expectedHead",
  ]);
  ownRevisionOne(record, at);
  if (record.origin !== undefined && record.origin !== "application")
    throw new TypeError(`${at}.origin is invalid`);
  return Object.freeze({
    revision: 1,
    programId: ownProgramId(record.programId, `${at}.programId`),
    ...(record.origin === undefined ? {} : { origin: "application" as const }),
    ...(record.problem === undefined
      ? {}
      : {
          problem: ownText(record.problem, PROGRAM_GENERATION_PROBLEM_MAX_CHARS, `${at}.problem`),
        }),
    ...(record.expectedHead === undefined
      ? {}
      : { expectedHead: ownRevisionId(record.expectedHead, `${at}.expectedHead`) }),
  });
}

export function ownProgramGenerationHelmRepairRequestV1(
  value: unknown,
): ProgramGenerationHelmRepairRequestV1 {
  const at = "program generation Helm repair request";
  const record = exactRecord(value, ["revision", "programId", "expectedHead"], at, ["problem"]);
  ownRevisionOne(record, at);
  return Object.freeze({
    revision: 1,
    programId: ownProgramId(record.programId, `${at}.programId`),
    expectedHead: ownRevisionId(record.expectedHead, `${at}.expectedHead`),
    ...(record.problem === undefined
      ? {}
      : {
          problem: ownText(record.problem, PROGRAM_GENERATION_PROBLEM_MAX_CHARS, `${at}.problem`),
        }),
  });
}

export function ownProgramGenerationRetryRequestV1(
  value: unknown,
): ProgramGenerationRetryRequestV1 {
  const at = "program generation retry request";
  const record = exactRecord(value, ["revision", "programId"], at, ["expectedHead"]);
  ownRevisionOne(record, at);
  return Object.freeze({
    revision: 1,
    programId: ownProgramId(record.programId, `${at}.programId`),
    ...(record.expectedHead === undefined
      ? {}
      : {
          expectedHead:
            record.expectedHead === null
              ? null
              : ownRevisionId(record.expectedHead, `${at}.expectedHead`),
        }),
  });
}

function ownTimestamp(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64)
    throw new TypeError(`${at} is invalid`);
  return value;
}

export function ownProgramGenerationRunV1(
  value: unknown,
  at = "program generation run",
): ProgramGenerationRunV1 {
  const record = exactRecord(
    value,
    [
      "runId",
      "origin",
      "status",
      "submissions",
      "expectedHead",
      "startedAt",
      "settledAt",
      "settledRevisionId",
      "diagnostics",
    ],
    at,
  );
  if (
    (record.origin !== "application" && record.origin !== "helm-repair") ||
    !RUN_STATUSES.has(record.status as string) ||
    !Number.isSafeInteger(record.submissions) ||
    (record.submissions as number) < 0 ||
    !Array.isArray(record.diagnostics)
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  const diagnostics = record.diagnostics.map((row, index) => {
    const entry = exactRecord(row, ["code"], `${at}.diagnostics[${index}]`, ["reason", "detail"]);
    if (
      typeof entry.code !== "string" ||
      !/^KST_[A-Z0-9_]+$/u.test(entry.code) ||
      (entry.reason !== undefined && typeof entry.reason !== "string") ||
      (entry.detail !== undefined && typeof entry.detail !== "string")
    ) {
      throw new TypeError(`${at}.diagnostics[${index}] is invalid`);
    }
    return Object.freeze({
      code: entry.code,
      ...(entry.reason === undefined ? {} : { reason: entry.reason as string }),
      ...(entry.detail === undefined ? {} : { detail: entry.detail as string }),
    });
  });
  return Object.freeze({
    runId: ownId(record.runId, `${at}.runId`),
    origin: record.origin,
    status: record.status as ProgramGenerationRunStatusV1,
    submissions: record.submissions as number,
    expectedHead:
      record.expectedHead === null
        ? null
        : ownRevisionId(record.expectedHead, `${at}.expectedHead`),
    startedAt: ownTimestamp(record.startedAt, `${at}.startedAt`),
    settledAt: record.settledAt === null ? null : ownTimestamp(record.settledAt, `${at}.settledAt`),
    settledRevisionId:
      record.settledRevisionId === null
        ? null
        : ownRevisionId(record.settledRevisionId, `${at}.settledRevisionId`),
    diagnostics: Object.freeze(diagnostics),
  });
}

function ownRefused(value: unknown, at: string): ProgramGenerationRefusedV1 {
  const record = exactRecord(value, ["revision", "kind", "programId", "diagnostic", "run"], at);
  ownRevisionOne(record, at);
  return Object.freeze({
    revision: 1,
    kind: "refused",
    programId: record.programId === null ? null : ownProgramId(record.programId, `${at}.programId`),
    diagnostic: ownProgramWireDiagnosticV1(record.diagnostic, `${at}.diagnostic`),
    run: record.run === null ? null : ownProgramGenerationRunV1(record.run, `${at}.run`),
  });
}

/** A start answer (`generate`, `repair`, `retry`); the gateway sends it and the page reads it with the same check. */
export function ownProgramGenerationStartResponseV1(
  value: unknown,
): ProgramGenerationStartResponseV1 {
  const at = "program generation answer";
  if ((value as { kind?: unknown } | null)?.kind === "refused") return ownRefused(value, at);
  const record = exactRecord(value, ["revision", "kind", "programId", "runId"], at, ["joined"]);
  ownRevisionOne(record, at);
  if (record.kind !== "started") throw new TypeError(`${at}.kind is invalid`);
  if (record.joined !== undefined && record.joined !== true)
    throw new TypeError(`${at}.joined is invalid`);
  return Object.freeze({
    revision: 1,
    kind: "started",
    programId: ownProgramId(record.programId, `${at}.programId`),
    runId: ownId(record.runId, `${at}.runId`),
    ...(record.joined === true ? { joined: true as const } : {}),
  });
}

export function ownProgramGenerationCancelResponseV1(
  value: unknown,
): ProgramGenerationCancelResponseV1 {
  const at = "program generation cancel answer";
  if ((value as { kind?: unknown } | null)?.kind === "refused") return ownRefused(value, at);
  const record = exactRecord(value, ["revision", "kind", "programId", "runId", "run"], at);
  ownRevisionOne(record, at);
  if (record.kind !== "cancelled") throw new TypeError(`${at}.kind is invalid`);
  return Object.freeze({
    revision: 1,
    kind: "cancelled",
    programId: ownProgramId(record.programId, `${at}.programId`),
    runId: ownId(record.runId, `${at}.runId`),
    run: record.run === null ? null : ownProgramGenerationRunV1(record.run, `${at}.run`),
  });
}

export function ownProgramGenerationSaveResponseV1(
  value: unknown,
): ProgramGenerationSaveResponseV1 {
  const at = "program generation save answer";
  if ((value as { kind?: unknown } | null)?.kind === "refused") return ownRefused(value, at);
  const record = exactRecord(value, ["revision", "kind", "programId", "savedHead"], at);
  ownRevisionOne(record, at);
  if (record.kind !== "saved") throw new TypeError(`${at}.kind is invalid`);
  return Object.freeze({
    revision: 1,
    kind: "saved",
    programId: ownProgramId(record.programId, `${at}.programId`),
    savedHead: ownRevisionId(record.savedHead, `${at}.savedHead`),
  });
}

export function ownProgramGenerationReleaseResponseV1(
  value: unknown,
): ProgramGenerationReleaseResponseV1 {
  const at = "program generation release answer";
  if ((value as { kind?: unknown } | null)?.kind === "refused") return ownRefused(value, at);
  const record = exactRecord(value, ["revision", "kind", "programId", "persistence"], at);
  ownRevisionOne(record, at);
  if (
    record.kind !== "released" ||
    (record.persistence !== "ephemeral" && record.persistence !== "durable")
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  return Object.freeze({
    revision: 1,
    kind: "released",
    programId: ownProgramId(record.programId, `${at}.programId`),
    persistence: record.persistence,
  });
}

export function ownProgramGenerationStatusResponseV1(
  value: unknown,
): ProgramGenerationStatusResponseV1 {
  const at = "program generation status";
  const record = exactRecord(
    value,
    [
      "revision",
      "kind",
      "programId",
      "head",
      "persistence",
      "settledHead",
      "savedHead",
      "reservation",
      "run",
      "asking",
    ],
    at,
    ["generationUnavailable"],
  );
  ownRevisionOne(record, at);
  if (
    record.kind !== "generation" ||
    (record.reservation !== null &&
      record.reservation !== "pending" &&
      record.reservation !== "fulfilled" &&
      record.reservation !== "unfulfilled") ||
    typeof record.asking !== "boolean" ||
    (record.persistence !== "ephemeral" && record.persistence !== "durable")
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  const head = record.head === null ? null : ownRevisionId(record.head, `${at}.head`);
  // The settled head is the head; the saved head is it for a durable program, none while ephemeral.
  if (
    record.settledHead !== head ||
    record.savedHead !== (record.persistence === "durable" ? head : null)
  ) {
    throw new TypeError(`${at} heads disagree with its persistence`);
  }
  return Object.freeze({
    revision: 1,
    kind: "generation",
    programId: ownProgramId(record.programId, `${at}.programId`),
    head,
    persistence: record.persistence,
    settledHead: head,
    savedHead: record.persistence === "durable" ? head : null,
    reservation: record.reservation,
    run: record.run === null ? null : ownProgramGenerationRunV1(record.run, `${at}.run`),
    asking: record.asking,
    ...(record.generationUnavailable === undefined
      ? {}
      : {
          generationUnavailable: ownProgramWireDiagnosticV1(
            record.generationUnavailable,
            `${at}.generationUnavailable`,
          ),
        }),
  });
}

/**
 * The page-side generation gateway. It names no release. Methods throw
 * {@link ProgramGatewayError} (`gateway-unavailable`) when no valid answer arrives; a runner or
 * route gate refusal is an answer (`refused`), not a throw. `signal` aborts the exchange.
 */
export interface ProgramGenerationGatewayPort {
  resolveName(name: string, signal?: AbortSignal): Promise<ProgramGenerationResolveResponseV1>;
  reset(
    request: Omit<ProgramGenerationResetRequestV1, "revision">,
    signal?: AbortSignal,
  ): Promise<ProgramGenerationResetResponseV1>;
  generate(
    request: Omit<ProgramGenerationGenerateRequestV1, "revision">,
    signal?: AbortSignal,
  ): Promise<ProgramGenerationStartResponseV1>;
  generation(programId: string, signal?: AbortSignal): Promise<ProgramGenerationStatusResponseV1>;
  cancel(
    request: Omit<ProgramGenerationCancelRequestV1, "revision">,
    signal?: AbortSignal,
  ): Promise<ProgramGenerationCancelResponseV1>;
  repair(
    request: Omit<ProgramGenerationRepairRequestV1, "revision">,
    signal?: AbortSignal,
  ): Promise<ProgramGenerationStartResponseV1>;
  retry(
    request: Omit<ProgramGenerationRetryRequestV1, "revision">,
    signal?: AbortSignal,
  ): Promise<ProgramGenerationStartResponseV1>;
  save(
    request: Omit<ProgramGenerationSaveRequestV1, "revision">,
    signal?: AbortSignal,
  ): Promise<ProgramGenerationSaveResponseV1>;
  release(programId: string, signal?: AbortSignal): Promise<ProgramGenerationReleaseResponseV1>;
}

/** KST_PROGRAM_MOUNT_HOST_FAILED reasons: the page's program mount host could not reach what a mount needs. */
export type ProgramHostFaultReasonV1 =
  /** The gateway did not answer a program request with a valid response. */
  | "gateway-unavailable"
  /** The program runtime module did not load, or the page has no served client library to bind. */
  | "runtime-unavailable"
  /** The page has no installed release to name in the request. */
  | "no-installed-release";

/** KST_PROGRAM_MOUNT_HOST_FAILED (system): the page's program mount host failed; nothing is mounted by it. */
export function programHostFaultV1(
  reason: ProgramHostFaultReasonV1,
  programId: string,
  detail: string,
): ProgramWireDiagnosticV1 {
  return Object.freeze({
    code: "KST_PROGRAM_MOUNT_HOST_FAILED",
    fault: "system",
    message: `Program mount host failed (${reason}): ${detail}`,
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason, programId }),
    }),
  });
}

/**
 * KST_PROGRAM_MOUNT_NOT_REBOUND reasons the page raises. The activation owner raises `revision-not-judged`.
 * - `verdict-missing`: the mount asked to rebind to an image it did not follow.
 * - `rebind-timeout`: the owner did not answer the post-reveal rebind within the page's bound; the
 *   mount stops rather than leaving its queued calls waiting.
 */
export type ProgramNotReboundReasonV1 = "verdict-missing" | "rebind-timeout";

/** KST_PROGRAM_MOUNT_NOT_REBOUND (system): the live mount cannot rebind across this reveal and stops at it. */
export function programNotReboundV1(
  reason: ProgramNotReboundReasonV1,
  programId: string,
  activationId: string,
): ProgramWireDiagnosticV1 {
  return Object.freeze({
    code: "KST_PROGRAM_MOUNT_NOT_REBOUND",
    fault: "system",
    message:
      reason === "rebind-timeout"
        ? `Program ${programId} got no answer to its rebind after the reveal; the mount stops`
        : `Program ${programId} did not follow the revealed image it asked to rebind to; the mount stops`,
    repair: Object.freeze({
      id: "readmit-program",
      params: Object.freeze({ reason, programId, activationId }),
    }),
  });
}

/**
 * KST_PROGRAM_MOUNT_NOT_UPDATED reasons the page raises. The activation owner raises `server-update-failed`,
 * `update-not-issued` and `revision-unexpected` (and `head-running` as KST_PROGRAM_MOUNT_ALREADY_AT_HEAD).
 * - `report-failed`: the mount's in-place update committed but the owner did not record the
 *   revision it now runs (no valid answer within the bound, or a refusal, whose codes follow), so
 *   its server route is not established; the mount stops.
 * - `update-timeout`: the owner's update answer or the mount's in-place update did not settle
 *   within the bound; the calls held behind it would wait unbounded, so the mount stops.
 */
export type ProgramNotUpdatedReasonV1 = "report-failed" | "update-timeout";

/** KST_PROGRAM_MOUNT_NOT_UPDATED (system): the live mount is not updated in place to the saved head. */
export function programNotUpdatedV1(
  reason: ProgramNotUpdatedReasonV1,
  programId: string,
  activationId: string,
  revisionId: string,
): ProgramWireDiagnosticV1 {
  return Object.freeze({
    code: "KST_PROGRAM_MOUNT_NOT_UPDATED",
    fault: "system",
    message:
      reason === "report-failed"
        ? `Program ${programId} updated in place to ${revisionId}, but its server route was not recorded; ` +
          "the mount stops"
        : `Program ${programId} did not settle its in-place update to ${revisionId} in time; the mount stops`,
    repair: Object.freeze({
      id: "readmit-program",
      params: Object.freeze({ reason, programId, activationId, revisionId }),
    }),
  });
}

/**
 * KST_PROGRAM_PREVIEW_REVERT_FAILED `revert-failed` (system): the mount's declaration stream ended, but after
 * applying the owner's `ended` message the instance still runs streamed, unsaved code. The page
 * stops the mount rather than leave unsaved code running. The activation owner and the stream
 * port raise the other stream reasons (KST_PROGRAM_PREVIEW_BUSY, KST_PROGRAM_PREVIEW_HEAD_MOVED, KST_PROGRAM_PREVIEW_REQUEST_INVALID) with the same params.
 */
export function programStreamRevertFailedV1(
  programId: string,
  /** Null when the owner no longer names the stream the instance ran. */
  streamId: string | null,
  activationId: string,
): ProgramWireDiagnosticV1 {
  return Object.freeze({
    code: "KST_PROGRAM_PREVIEW_REVERT_FAILED",
    fault: "system",
    message:
      `KST_PROGRAM_PREVIEW_REVERT_FAILED: program ${programId} still runs streamed, unsaved code after its stream ended; ` +
      "the mount stops",
    repair: Object.freeze({
      id: "readmit-program",
      params: Object.freeze({
        reason: "revert-failed",
        programId,
        streamId,
        activationId,
        entryId: null,
      }),
    }),
  });
}

function programCallTargetParams(target: ProgramCallTargetV1): Readonly<Record<string, string>> {
  return target.querySourceId === undefined
    ? { entryId: target.entryId }
    : { querySourceId: target.querySourceId };
}

/**
 * KST_PROGRAM_CALL_VALUE_NOT_JSON `argument-not-json` (user): a cross-host call's arguments are not exactly representable
 * as JSON. The page refuses before sending, the same verdict the server host gives, instead of
 * letting `JSON.stringify` coerce them.
 */
export function programArgumentsNotJsonV1(
  activationId: string,
  target: ProgramCallTargetV1,
  path: string,
): ProgramWireDiagnosticV1 {
  return Object.freeze({
    code: "KST_PROGRAM_CALL_VALUE_NOT_JSON",
    fault: "user",
    message: `Program cross-host call arguments are not JSON at ${path}`,
    repair: Object.freeze({
      id: "resubmit-program",
      params: Object.freeze({
        reason: "argument-not-json",
        activationId,
        ...programCallTargetParams(target),
        path,
      }),
    }),
  });
}

/**
 * KST_PROGRAM_CALL_VALUE_NOT_JSON `argument-too-large` (user): a cross-host call's JSON request exceeds the gateway's
 * request bound ({@link PROGRAM_REQUEST_MAX_BYTES}). The page refuses before sending; the
 * whole argument list (`$`) is the location.
 */
export function programArgumentsTooLargeV1(
  activationId: string,
  target: ProgramCallTargetV1,
  bytes: number,
  limit: number,
): ProgramWireDiagnosticV1 {
  return Object.freeze({
    code: "KST_PROGRAM_CALL_VALUE_NOT_JSON",
    fault: "user",
    message: `Program cross-host call arguments encode to ${bytes} bytes; the limit is ${limit}`,
    repair: Object.freeze({
      id: "resubmit-program",
      params: Object.freeze({
        reason: "argument-too-large",
        activationId,
        ...programCallTargetParams(target),
        path: "$",
      }),
    }),
  });
}

/** A program gateway exchange that produced no valid answer (mapped to KST_PROGRAM_MOUNT_HOST_FAILED by the controller). */
export class ProgramGatewayError extends Error {
  constructor(
    readonly reason: Extract<
      ProgramHostFaultReasonV1,
      "gateway-unavailable" | "no-installed-release"
    >,
    detail: string,
  ) {
    super(`program gateway ${reason}: ${detail}`);
    this.name = "ProgramGatewayError";
  }
}

/**
 * The page-side program gateway: every request names the page's installed release in the exact
 * release headers. Methods throw {@link ProgramGatewayError} when no valid answer arrives;
 * an owner refusal is an answer (`refused` / `failed`), not a throw.
 */
export interface ProgramGatewayPort {
  styles?(epochId: string, classes: readonly string[]): Promise<ProgramStylesResponseV1>;
  /** A new mount runs no record: the answer's message carries every unit. */
  open(programId: string, waitMs?: number): Promise<ProgramOpenResponseV1>;
  /**
   * An activation of exactly `revisionId` (KST_ATTACHED_REVISION_NOT_EXECUTING
   * otherwise). `have` names the record the page's attachment of that program runs, if any.
   */
  openRevision?(
    programId: string,
    revisionId: string,
    have?: string,
  ): Promise<ProgramOpenResponseV1>;
  call(call: ProgramCallV1): Promise<ProgramCallResponseV1>;
  /** `keepalive` lets the request outlive the document (`pagehide`). */
  release(activationIds: readonly string[], keepalive?: boolean): Promise<void>;
  status(programIds: readonly string[]): Promise<readonly ProgramWireStatusV1[]>;
  rebind(
    activationId: string,
    successor: ProjectBrowserReleaseV1,
  ): Promise<ProgramRebindResponseV1>;
  /**
   * A successor message of the saved head for this activation against `have`, the
   * record the mount runs; the server side moved first.
   */
  update(activationId: string, have: string): Promise<ProgramUpdateResponseV1>;
  /** The revision the instance runs after its in-place update settled. */
  updated(activationId: string, revisionId: string): Promise<ProgramUpdatedResponseV1>;
  /**
   * The activation's next directive for its program's declaration stream; a carried
   * message is issued against `have`, the saved record the mount runs (a candidate always applies
   * against it, never against a previous candidate).
   */
  stream(activationId: string, have: string): Promise<ProgramStreamResponseV1>;
}
