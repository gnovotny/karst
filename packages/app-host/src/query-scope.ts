import { types } from "node:util";

import type { QueryScopeId, QueryVersionId } from "@karst/server-operation/query";

import type { ArtifactPins } from "./artifact.js";
import type { RequestCtx } from "./pipeline.js";
import type { AnonymousSessionIncarnation } from "./server-operation-transport.js";

/** Axes carried by the host-minted opaque scope itself. */
export const QUERY_SCOPE_NARROWING = Object.freeze([
  "tenant",
  "activation",
  "anonymous-session",
  "program",
  "user",
] as const);

/**
 * Axes carried beside the scope in `QueryEntryKey`. Query version deliberately
 * has one authority: `QueryEntryKey.versionId`, never a duplicate scope field.
 */
export const QUERY_ENTRY_KEY_NARROWING = Object.freeze(["query-version"] as const);

const QUERY_SCOPE_REFUSAL_REASONS = Object.freeze([
  "tenant-source-unavailable",
  "program-source-unavailable",
  "activation-source-unavailable",
  "anonymous-session-source-unavailable",
  "user-source-unavailable",
  "scope-not-host-minted",
  "scope-narrowing-mismatch",
  "query-version-mismatch",
  "scope-retired",
] as const);

type QueryScopeRefusalReason = (typeof QUERY_SCOPE_REFUSAL_REASONS)[number];

/**
 * A client-visible refusal at the opaque query attachment boundary. No scope
 * value or prior-scope coordinate is copied into the diagnostic.
 */
interface QueryScopeClientRefusal {
  readonly code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED";
  readonly fault: "user";
  readonly message: string;
  readonly repair: {
    readonly id: "use-opaque-query-ref";
    readonly params: {
      readonly reason: QueryScopeRefusalReason;
    };
  };
}

/**
 * The subset of refusal reasons meaning a host authority source was absent at
 * serve time, rather than that client material failed to match. Only these reach
 * KST_QUERY_HOST_AUTHORITY_FAILED; everything else is the client-attributed KST_LIVE_QUERY_ATTACHMENT_REFUSED.
 */
type QueryScopeHostSourceReason = Extract<
  QueryScopeRefusalReason,
  | "tenant-source-unavailable"
  | "program-source-unavailable"
  | "activation-source-unavailable"
  | "anonymous-session-source-unavailable"
  | "user-source-unavailable"
>;

export interface QueryScopeHostFault {
  readonly code: "KST_QUERY_HOST_AUTHORITY_FAILED";
  readonly fault: "system";
  readonly message: string;
  readonly repair: {
    readonly id: "report-system-fault";
    /**
     * HRD-072: the closed token naming which host authority source was
     * missing. Host-configuration fact, not user data — the registry row for
     * KST_QUERY_HOST_AUTHORITY_FAILED documents it. Narrowed to the host-source subset by type, so a
     * client-attributed reason cannot be published under a system fault.
     */
    readonly params: Readonly<{ reason: QueryScopeHostSourceReason }>;
  };
}

type QueryScopeRefusal = QueryScopeClientRefusal | QueryScopeHostFault;

export type QueryScopeMint =
  | { readonly ok: true; readonly scope: QueryScopeId }
  | { readonly ok: false; readonly refusal: QueryScopeRefusal };

declare const queryScopeAuthorizationBrand: unique symbol;

/**
 * A snapshot proving both halves of the attachment identity were checked:
 * host scope by object identity, query version by the sibling entry-key field.
 */
export interface QueryScopeAuthorization {
  readonly scope: QueryScopeId;
  readonly versionId: QueryVersionId;
  readonly [queryScopeAuthorizationBrand]: true;
}

export type QueryScopeAuthorizationResult =
  | {
      readonly ok: true;
      readonly authorization: QueryScopeAuthorization;
    }
  | { readonly ok: false; readonly refusal: QueryScopeRefusal };

interface ScopeNarrowing {
  readonly tenantId: string;
  readonly activationId: string;
  readonly sessionId: string;
  readonly sessionIncarnation: number;
  readonly programId: string;
  /** Null is anonymous: one value of the axis, shared by every signed-out visitor. */
  readonly userId: string | null;
}

interface ScopeRecord {
  readonly scope: QueryScopeId;
  readonly label: string;
  readonly key: string;
  readonly narrowing: ScopeNarrowing;
  readonly holds: Set<ScopeHoldRecord>;
  readonly runtimes: Set<QueryScopeRetirementRuntime>;
  readonly retiredRuntimes: Set<QueryScopeRetirementRuntime>;
  quarantined: boolean;
  finalizer: ScopeHoldRecord | undefined;
}

interface ScopeHoldRecord {
  readonly record: ScopeRecord;
  readonly releasePin: () => void;
  released: boolean;
  retiring: boolean;
}

interface DataObject {
  readonly keys: readonly string[];
  readonly values: ReadonlyMap<string, unknown>;
}

type DataObjectRead = { readonly ok: true; readonly object: DataObject } | { readonly ok: false };

const REQUEST_KEYS = new Set(["tenantId", "me", "requestId"]);
const PINS_KEYS = new Set(["programId", "activationId"]);
const SESSION_KEYS = new Set(["sessionId", "incarnation"]);
const USER_KEYS = new Set(["id"]);

const records = new WeakMap<object, ScopeRecord>();
const authorizationRecords = new WeakMap<object, ScopeRecord>();
const holdRecords = new WeakMap<object, ScopeHoldRecord>();
const activeByNarrowing = new Map<string, ScopeRecord>();
let nextScopeOrdinal = 0;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isCounter(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * Read a plain data object exactly once. Proxies and accessors are refused so
 * a source cannot answer the guard and the mint/attachment effect differently.
 */
function readDataObject(value: unknown): DataObjectRead {
  try {
    if (value === null || typeof value !== "object" || types.isProxy(value)) {
      return { ok: false };
    }
    const prototype = Object.getPrototypeOf(value) as unknown;
    if (prototype !== Object.prototype && prototype !== null) {
      return { ok: false };
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      return { ok: false };
    }

    const keys = Object.getOwnPropertyNames(value);
    const values = new Map<string, unknown>();
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
        return { ok: false };
      }
      values.set(key, descriptor.value);
    }
    return {
      ok: true,
      object: Object.freeze({
        keys: Object.freeze(keys),
        values,
      }),
    };
  } catch {
    return { ok: false };
  }
}

function hasExactKeys(object: DataObject, expected: ReadonlySet<string>): boolean {
  return object.keys.length === expected.size && object.keys.every((key) => expected.has(key));
}

function readNarrowing(
  request: RequestCtx,
  pins: ArtifactPins | undefined,
  session: AnonymousSessionIncarnation | undefined,
):
  | { readonly ok: true; readonly narrowing: ScopeNarrowing }
  | { readonly ok: false; readonly reason: QueryScopeRefusalReason } {
  const requestRead = readDataObject(request);
  if (
    !requestRead.ok ||
    !hasExactKeys(requestRead.object, REQUEST_KEYS) ||
    !isNonEmptyString(requestRead.object.values.get("tenantId"))
  ) {
    return { ok: false, reason: "tenant-source-unavailable" };
  }
  const tenantId = requestRead.object.values.get("tenantId") as string;

  let userId: string | null = null;
  const me = requestRead.object.values.get("me");
  if (me !== null) {
    const userRead = readDataObject(me);
    if (
      !userRead.ok ||
      !hasExactKeys(userRead.object, USER_KEYS) ||
      !isNonEmptyString(userRead.object.values.get("id"))
    ) {
      return { ok: false, reason: "user-source-unavailable" };
    }
    userId = userRead.object.values.get("id") as string;
  }

  const pinsRead = readDataObject(pins);
  if (
    !pinsRead.ok ||
    !hasExactKeys(pinsRead.object, PINS_KEYS) ||
    !isNonEmptyString(pinsRead.object.values.get("programId"))
  ) {
    return { ok: false, reason: "program-source-unavailable" };
  }
  const programId = pinsRead.object.values.get("programId") as string;
  if (!isNonEmptyString(pinsRead.object.values.get("activationId"))) {
    return { ok: false, reason: "activation-source-unavailable" };
  }
  const activationId = pinsRead.object.values.get("activationId") as string;

  const sessionRead = readDataObject(session);
  if (
    !sessionRead.ok ||
    !hasExactKeys(sessionRead.object, SESSION_KEYS) ||
    !isNonEmptyString(sessionRead.object.values.get("sessionId")) ||
    !isCounter(sessionRead.object.values.get("incarnation"))
  ) {
    return {
      ok: false,
      reason: "anonymous-session-source-unavailable",
    };
  }
  const sessionId = sessionRead.object.values.get("sessionId") as string;
  const sessionIncarnation = sessionRead.object.values.get("incarnation") as number;

  return {
    ok: true,
    narrowing: Object.freeze({
      tenantId,
      activationId,
      sessionId,
      sessionIncarnation,
      programId,
      userId,
    }),
  };
}

function narrowingKey(narrowing: ScopeNarrowing): string {
  return JSON.stringify([
    narrowing.tenantId,
    narrowing.activationId,
    narrowing.sessionId,
    narrowing.sessionIncarnation,
    narrowing.programId,
    narrowing.userId,
  ]);
}

function sameNarrowing(left: ScopeNarrowing, right: ScopeNarrowing): boolean {
  return (
    left.tenantId === right.tenantId &&
    left.activationId === right.activationId &&
    left.sessionId === right.sessionId &&
    left.sessionIncarnation === right.sessionIncarnation &&
    left.programId === right.programId &&
    left.userId === right.userId
  );
}

function isHostSourceUnavailable(
  reason: QueryScopeRefusalReason,
): reason is QueryScopeHostSourceReason {
  return (
    reason === "tenant-source-unavailable" ||
    reason === "program-source-unavailable" ||
    reason === "activation-source-unavailable" ||
    reason === "anonymous-session-source-unavailable" ||
    reason === "user-source-unavailable"
  );
}

function refuse(reason: QueryScopeRefusalReason): QueryScopeRefusal {
  if (isHostSourceUnavailable(reason)) {
    return Object.freeze({
      code: "KST_QUERY_HOST_AUTHORITY_FAILED" as const,
      fault: "system" as const,
      message: `live-query host authority unavailable: ${reason}`,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        // HRD-072: the closed reason token names which host authority
        // source was missing. It is host-configuration fact, not user data, and
        // the registry row for KST_QUERY_HOST_AUTHORITY_FAILED documents it.
        params: Object.freeze({ reason }),
      }),
    });
  }
  return Object.freeze({
    code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED" as const,
    fault: "user" as const,
    message: `live-query attachment refused: ${reason}`,
    repair: Object.freeze({
      id: "use-opaque-query-ref" as const,
      params: Object.freeze({ reason }),
    }),
  });
}

/**
 * The sole production `QueryScopeId` construction chokepoint.
 *
 * Inputs are separate host-owned sources, never one client-provided bag. The
 * scope contains no readable fields; its narrowing is retained only in this
 * module and compared by object identity at attachment.
 */
export function mintQueryScope(
  request: RequestCtx,
  pins: ArtifactPins | undefined,
  session: AnonymousSessionIncarnation | undefined,
): QueryScopeMint {
  const read = readNarrowing(request, pins, session);
  if (!read.ok) {
    return { ok: false, refusal: refuse(read.reason) };
  }

  return { ok: true, scope: scopeOf(read.narrowing) };
}

/** The active scope of `narrowing`, minted when it has none. */
function scopeOf(narrowing: ScopeNarrowing): QueryScopeId {
  const key = narrowingKey(narrowing);
  const active = activeByNarrowing.get(key);
  if (active !== undefined && !active.quarantined) return active.scope;

  const scope = Object.freeze(Object.create(null)) as QueryScopeId;
  const record: ScopeRecord = {
    scope,
    label: `query-scope-${++nextScopeOrdinal}`,
    key,
    narrowing,
    holds: new Set(),
    runtimes: new Set(),
    retiredRuntimes: new Set(),
    quarantined: false,
    finalizer: undefined,
  };
  records.set(scope, record);
  activeByNarrowing.set(key, record);
  return scope;
}

/**
 * The scope `scope` names under `session`, another incarnation of the same anonymous session: what
 * {@link mintQueryScope} returns for its request and pins under `session`. A release's carry of a
 * live binding moves it there. Undefined when `scope` is not host-minted or `session` has another
 * session id.
 */
export function queryScopeForSession(
  scope: QueryScopeId,
  session: AnonymousSessionIncarnation,
): QueryScopeId | undefined {
  const record = records.get(scope);
  if (record === undefined || record.narrowing.sessionId !== session.sessionId) return undefined;
  return scopeOf(Object.freeze({ ...record.narrowing, sessionIncarnation: session.incarnation }));
}

/**
 * Validate client-carried attachment material before any entry or producer is
 * opened. The returned snapshot is the only checked value a later attachment
 * stage needs; caller-owned authority objects are not retained.
 */
export function authorizeQueryScopeAttachment(
  candidate: unknown,
  request: RequestCtx,
  pins: ArtifactPins | undefined,
  session: AnonymousSessionIncarnation | undefined,
  entryVersionId: QueryVersionId,
  artifactQueryVersion: QueryVersionId,
): QueryScopeAuthorizationResult {
  if (candidate === null || typeof candidate !== "object") {
    return {
      ok: false,
      refusal: refuse("scope-not-host-minted"),
    };
  }
  const record = records.get(candidate);
  if (record === undefined) {
    return {
      ok: false,
      refusal: refuse("scope-not-host-minted"),
    };
  }
  if (record.quarantined) {
    return { ok: false, refusal: refuse("scope-retired") };
  }
  const read = readNarrowing(request, pins, session);
  if (!read.ok) {
    return { ok: false, refusal: refuse(read.reason) };
  }
  if (!sameNarrowing(record.narrowing, read.narrowing)) {
    return {
      ok: false,
      refusal: refuse("scope-narrowing-mismatch"),
    };
  }
  if (
    !isNonEmptyString(entryVersionId) ||
    !isNonEmptyString(artifactQueryVersion) ||
    entryVersionId !== artifactQueryVersion
  ) {
    return {
      ok: false,
      refusal: refuse("query-version-mismatch"),
    };
  }
  const authorization = Object.freeze({
    scope: record.scope,
    versionId: entryVersionId,
  }) as QueryScopeAuthorization;
  authorizationRecords.set(authorization, record);
  return { ok: true, authorization };
}

/**
 * Host-side phases for KST_QUERY_SCOPE_RETIREMENT_INVARIANT_BROKEN. This vocabulary is intentionally distinct
 * from artifact admission and `@karst/server-operation/query`'s `QueryFaultPhase`.
 */
type QueryScopeInvariantPhase =
  /** a retirement request did not name one locally minted scope */
  | "retirement-correlation"
  /** the query runtime did not complete scope retirement */
  | "runtime-retirement"
  /** the serving hold did not complete its paired release */
  | "serving-pin-release";

export interface QueryScopeInvariantFault {
  readonly code: "KST_QUERY_SCOPE_RETIREMENT_INVARIANT_BROKEN";
  readonly fault: "system";
  readonly message: string;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly phase: QueryScopeInvariantPhase;
      /** Non-reversible per-process ordinal; never the scope value. */
      readonly scope?: string;
    };
  };
}

export type QueryScopeRetirementResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly faults: readonly QueryScopeInvariantFault[];
    };

export interface QueryScopeRetirementRuntime {
  retireScope(scope: QueryScopeId): void;
}

declare const queryScopeHoldBrand: unique symbol;

/**
 * One attachment's exact hold on a shared authorization-incarnation scope.
 * The release capability stays module-private in `holdRecords`.
 */
export interface QueryScopeHold {
  readonly scope: QueryScopeId;
  readonly [queryScopeHoldBrand]: true;
}

export type QueryScopeHoldResult =
  | { readonly ok: true; readonly hold: QueryScopeHold }
  | {
      readonly ok: false;
      readonly faults: readonly QueryScopeInvariantFault[];
    };

function invariantFault(
  token: string,
  phase: QueryScopeInvariantPhase,
  record?: ScopeRecord,
): QueryScopeInvariantFault {
  return Object.freeze({
    code: "KST_QUERY_SCOPE_RETIREMENT_INVARIANT_BROKEN" as const,
    fault: "system" as const,
    message: `${token}: live-query scope retirement invariant failed`,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({
        phase,
        ...(record === undefined ? {} : { scope: record.label }),
      }),
    }),
  });
}

function emitFault(
  faults: QueryScopeInvariantFault[],
  fault: QueryScopeInvariantFault,
  onFault: ((fault: QueryScopeInvariantFault) => void) | undefined,
): void {
  faults.push(fault);
  try {
    onFault?.(fault);
  } catch {
    // Diagnostics are observational and never become retirement authority.
  }
}

/**
 * Register one attachment pin against an authorization snapshot. The opaque
 * scope remains shared; this hold is the per-attachment lifetime identity.
 */
export function holdQueryScope(
  authorization: QueryScopeAuthorization,
  runtime: QueryScopeRetirementRuntime,
  releasePin: () => void,
  onFault?: (fault: QueryScopeInvariantFault) => void,
): QueryScopeHoldResult {
  const record =
    authorization !== null && typeof authorization === "object"
      ? authorizationRecords.get(authorization)
      : undefined;
  if (record === undefined || record.quarantined) {
    const faults: QueryScopeInvariantFault[] = [];
    emitFault(
      faults,
      invariantFault("uncorrelated-scope-hold", "retirement-correlation", record),
      onFault,
    );
    try {
      releasePin();
    } catch {
      emitFault(
        faults,
        invariantFault("serving-pin-release-failed", "serving-pin-release", record),
        onFault,
      );
    }
    return { ok: false, faults: Object.freeze(faults) };
  }

  const hold = Object.freeze({
    scope: record.scope,
  }) as QueryScopeHold;
  const held: ScopeHoldRecord = {
    record,
    releasePin,
    released: false,
    retiring: false,
  };
  holdRecords.set(hold, held);
  record.holds.add(held);
  record.runtimes.add(runtime);
  return { ok: true, hold };
}

function refuseRetirementCorrelation(
  token: string,
  record: ScopeRecord | undefined,
  onFault: ((fault: QueryScopeInvariantFault) => void) | undefined,
): QueryScopeRetirementResult {
  const fault = invariantFault(token, "retirement-correlation", record);
  try {
    onFault?.(fault);
  } catch {
    // Diagnostics are observational and never become retirement authority.
  }
  return { ok: false, faults: Object.freeze([fault]) };
}

/**
 * Release one attachment hold. Non-final releases leave the shared scope and
 * peer bindings live. The final release is one ordered retirement act:
 * quarantine first, retire every runtime that observed the scope, then release
 * the final serving pin. Failed legs remain retryable on this exact hold.
 */
export function retireQueryScope(
  candidate: unknown,
  onFault?: (fault: QueryScopeInvariantFault) => void,
): QueryScopeRetirementResult {
  if (candidate === null || typeof candidate !== "object") {
    return refuseRetirementCorrelation("uncorrelated-retirement", undefined, onFault);
  }

  const held = holdRecords.get(candidate);
  if (held === undefined || held.retiring) {
    return refuseRetirementCorrelation(
      held === undefined ? "uncorrelated-retirement" : "reentrant-retirement",
      held?.record,
      onFault,
    );
  }
  const record = held.record;

  if (held.released && record.finalizer !== held) {
    return { ok: true };
  }

  const faults: QueryScopeInvariantFault[] = [];
  held.retiring = true;
  let isFinal = record.finalizer === held;
  if (!isFinal && record.holds.delete(held)) {
    // Claim this leave before invoking any caller-supplied effect. A peer
    // retirement re-entering through releasePin therefore observes the
    // resulting count and elects a finalizer when it removes the last hold.
    isFinal = record.holds.size === 0;
    if (isFinal) {
      record.finalizer = held;
      record.quarantined = true;
      if (activeByNarrowing.get(record.key) === record) {
        activeByNarrowing.delete(record.key);
      }
    }
  }

  if (!isFinal) {
    try {
      try {
        held.releasePin();
        held.released = true;
      } catch {
        emitFault(
          faults,
          invariantFault("serving-pin-release-failed", "serving-pin-release", record),
          onFault,
        );
      }
    } finally {
      held.retiring = false;
    }
    return faults.length === 0 ? { ok: true } : { ok: false, faults: Object.freeze(faults) };
  }

  try {
    for (const runtime of record.runtimes) {
      if (record.retiredRuntimes.has(runtime)) continue;
      try {
        runtime.retireScope(record.scope);
        record.retiredRuntimes.add(runtime);
      } catch {
        emitFault(
          faults,
          invariantFault("runtime-retirement-failed", "runtime-retirement", record),
          onFault,
        );
      }
    }

    if (!held.released) {
      try {
        held.releasePin();
        held.released = true;
      } catch {
        emitFault(
          faults,
          invariantFault("serving-pin-release-failed", "serving-pin-release", record),
          onFault,
        );
      }
    }
  } finally {
    held.retiring = false;
  }

  return faults.length === 0 ? { ok: true } : { ok: false, faults: Object.freeze(faults) };
}
