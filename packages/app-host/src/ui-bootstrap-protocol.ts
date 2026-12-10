/**
 * Gateway ↔ host contract for the SSR bootstrap
 * (docs/specs/client-delivery.md#server-rendering).
 *
 * The project gateway (project-service) is the HTTP adapter: it owns the browser identity, the
 * release, the promotion cursor and the browser records. The host owns what only it can know: the
 * exact live image, the captured anonymous session, the query scope and the render. These routes
 * are therefore bearer-authenticated host control routes; the gateway never forwards browser
 * traffic to them.
 *
 * The host answers `open` with NDJSON frames, written as the render writes (progressive
 * release). The host never serializes a `QueryScopeId`, a session or any scope material: the only
 * scope-derived value is the opaque `clientScopeEpoch` digest.
 *
 * This module is dependency-free apart from `@karst/atlas` so project-service can import it
 * without pulling the host runtime.
 */
import {
  copyClientDiagnosticParams,
  ownSsrEvidenceCarriedV1,
  SsrEvidenceCarriageErrorV1,
  type ClientDiagnosticParams,
  type SsrEvidenceCarriedV1,
} from "@karst/atlas";

export const UI_BOOTSTRAP_ROUTE_PREFIX = "/_server/ui-bootstrap";
export const UI_BOOTSTRAP_PATHS_V1 = Object.freeze({
  open: "/_server/ui-bootstrap/open",
  reserve: "/_server/ui-bootstrap/reserve",
  settle: "/_server/ui-bootstrap/settle",
});

/** Same header name as `@karst/browser-shell`'s `PROJECT_BOOTSTRAP_ATTEMPT_HEADER`. */
export const UI_BOOTSTRAP_ATTEMPT_HEADER = "x-karst-bootstrap-attempt";

/** Render deadline, measured by the gateway from document issue. A host constant, not a setting. */
export const UI_BOOTSTRAP_RENDER_DEADLINE_MS = 30_000;
/** Retention after document completion. A host constant, not a setting. */
export const UI_BOOTSTRAP_RETENTION_MS = 60_000;

export const UI_BOOTSTRAP_BOUNDS_V1 = Object.freeze({
  requestBytes: 16 * 1024,
  answerBytes: 16 * 1024 * 1024,
  htmlBytes: 8 * 1024 * 1024,
  hydrationScriptBytes: 4 * 1024 * 1024,
});

/**
 * The exact bytes of `generateHydrationScript()` (no options) from the admitted `@solidjs/web`
 * that the SSR render worker calls. It is the one executable inline script the gateway itself
 * writes (it only installs `_$HY` event capture). The shell's `headHtml` is Solid's head markup,
 * passed through unchanged: for a page's `<Title>` it holds one title script, and it may hold
 * authored `<Script>` bodies. Host and gateway accept exactly these hydration bytes;
 * `ui-bootstrap.test.ts` pins them to the installed renderer, so a Solid upgrade that changes them
 * fails there instead of admitting a new gateway script.
 */
export const UI_BOOTSTRAP_HYDRATION_SCRIPT_V1 =
  '<script>window._$HY||(e=>{let t=e=>e&&e.hasAttribute&&(e.hasAttribute("_hk")?e:t(e.host&&e.host.nodeType?e.host:e.parentNode));' +
  '["click","input"].forEach((o=>document.addEventListener(o,(o=>{if(!e.events)return;let n=o.composedPath&&o.composedPath()[0]||o.target,s=t(n);' +
  "s&&!e.completed.has(s)&&e.events.push([s,o,n])}))))})(_$HY={events:[],completed:new WeakSet," +
  // rc.15: the resolved-value registry swallows a stored promise's rejection (no unhandled rejection).
  "r:new Proxy({},{set:(r,k,v)=>(v instanceof Promise&&v.catch(()=>{}),r[k]=v,!0)}),fe(){}});</script><!--xs-->";

export function isUiBootstrapPathname(pathname: string): boolean {
  return (
    pathname === UI_BOOTSTRAP_ROUTE_PREFIX || pathname.startsWith(`${UI_BOOTSTRAP_ROUTE_PREFIX}/`)
  );
}

export type UiBootstrapAttemptIdV1 = `pba1_${string}`;
const ATTEMPT_ID = /^pba1_[0-9a-f]{32}$/u;

export function ownUiBootstrapAttemptIdV1(value: unknown): UiBootstrapAttemptIdV1 {
  if (typeof value !== "string" || !ATTEMPT_ID.test(value))
    throw new TypeError("bootstrap attempt id is invalid");
  return value as UiBootstrapAttemptIdV1;
}

// ── diagnostics ────────────────────────────────────────────────────────────────

/** Structurally identical to `@karst/browser-shell`'s `BootstrapDiagnosticV1`. */
export interface UiBootstrapDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repairId: string;
  readonly params: ClientDiagnosticParams;
}

/** KST_SSR_BOOTSTRAP_UNAVAILABLE: the issued bootstrap could not produce a document; the pre-render failure outcome. */
export type UiBootstrapUnavailableReason =
  | "selection-moved"
  | "ui-plan-absent"
  | "renderer-unavailable"
  | "renderer-fault"
  | "invalid-render-result"
  | "host-unavailable"
  | "invalid-host-answer";

/** KST_BOOTSTRAP_EXCHANGE_REFUSED: an attempt-scoped exchange named an attempt that is not live for this browser. */
export type UiBootstrapAttemptRefusalReason =
  | "not-issued"
  | "foreign-client"
  | "terminal"
  | "host-released";
/**
 * Why the host released a lease before its gateway settled it. `settle-deadline`: the lease sat
 * idle (reserved, or its document answered) past the retention bound plus a grace without the gateway settling it.
 */
export type UiBootstrapHostReleaseCause =
  | "pin-width-shed"
  | "settle-deadline"
  | "host-closed"
  | "cancelled";

/** KST_RELOAD_TARGET_UNAVAILABLE: the host-authorized exact reload target cannot be served. */
export type UiBootstrapReloadTargetReason =
  | "not-issued"
  | "not-successor"
  | "missing"
  | "terminal"
  | "expired"
  | "selection-moved"
  | "host-unavailable";

function diagnostic(
  code: string,
  fault: UiBootstrapDiagnosticV1["fault"],
  repairId: string,
  params: Record<string, string | number>,
): UiBootstrapDiagnosticV1 {
  return Object.freeze({ code, fault, repairId, params: Object.freeze({ ...params }) });
}

export function uiBootstrapUnavailable(
  reason: UiBootstrapUnavailableReason,
): UiBootstrapDiagnosticV1 {
  return diagnostic("KST_SSR_BOOTSTRAP_UNAVAILABLE", "system", "report-system-fault", { reason });
}

export function uiBootstrapAttemptRefused(
  reason: UiBootstrapAttemptRefusalReason,
  cause?: UiBootstrapHostReleaseCause,
): UiBootstrapDiagnosticV1 {
  return diagnostic(
    "KST_BOOTSTRAP_EXCHANGE_REFUSED",
    "system",
    "reload-current-release",
    cause === undefined ? { reason } : { reason, cause },
  );
}

export function uiBootstrapRenderDeadline(): UiBootstrapDiagnosticV1 {
  return diagnostic("KST_SSR_RENDER_TIMEOUT", "user", "shorten-ssr-render", {
    deadlineMs: UI_BOOTSTRAP_RENDER_DEADLINE_MS,
  });
}

export function uiBootstrapRetentionExpired(): UiBootstrapDiagnosticV1 {
  return diagnostic("KST_BOOTSTRAP_RETENTION_EXPIRED", "system", "reload-current-release", {
    deadlineMs: UI_BOOTSTRAP_RETENTION_MS,
  });
}

export function uiBootstrapReloadTargetUnavailable(
  reason: UiBootstrapReloadTargetReason,
): UiBootstrapDiagnosticV1 {
  return diagnostic("KST_RELOAD_TARGET_UNAVAILABLE", "system", "reload-current-release", {
    reason,
  });
}

/**
 * KST_BOOTSTRAP_RECOVERY_REPORT_REFUSED: a browser recovery report that names a live or transferred attempt but cannot be
 * recorded for the named fragment. Never an HTTP 410: a refused report never reloads the page.
 */
export type UiBootstrapRecoveryRefusalReason =
  | "not-failed-fragment"
  | "already-reported"
  | "window-closed";

export function uiBootstrapRecoveryRefused(
  reason: UiBootstrapRecoveryRefusalReason,
): UiBootstrapDiagnosticV1 {
  return diagnostic("KST_BOOTSTRAP_RECOVERY_REPORT_REFUSED", "system", "report-system-fault", {
    reason,
  });
}

/**
 * KST_SSR_REFUSED_AFTER_SHELL: the shell was already released when the render hit an authority refusal, an image,
 * module or execution authority failure, or a fault no recoverable region owns, so no section can
 * fail in its place (`cause`, e.g. KST_ACTION_DURING_RENDER). Any other fault there fails its section at its
 * boundary instead. The document ends with the refusal record instead of a witness. The cause's own
 * params ride along, with its repair id as `causeRepairId`.
 */
export function uiBootstrapRefusedAfterShell(
  cause: UiBootstrapDiagnosticV1,
): UiBootstrapDiagnosticV1 {
  return Object.freeze({
    code: "KST_SSR_REFUSED_AFTER_SHELL",
    fault: "user",
    repairId: "fix-ssr-render",
    params: Object.freeze({ ...cause.params, cause: cause.code, causeRepairId: cause.repairId }),
  });
}

/** HTTP 410 body for a refused attempt-scoped exchange (`ProjectBootstrapRefusalV1` in browser-shell). */
export function uiBootstrapRefusalBody(value: UiBootstrapDiagnosticV1): {
  readonly revision: 1;
  readonly kind: "bootstrap-refused";
  readonly diagnostic: UiBootstrapDiagnosticV1;
} {
  return Object.freeze({ revision: 1, kind: "bootstrap-refused", diagnostic: value });
}

// ── requests ───────────────────────────────────────────────────────────────────

export interface UiBootstrapOpenRequestV1 {
  readonly revision: 1;
  readonly kind: "open";
  readonly attemptId: UiBootstrapAttemptIdV1;
  /** The logical accepted version the gateway selected; the host resolves its exact live image. */
  readonly versionId: string;
  /** Absolute browser URL of the document request (no fragment). */
  readonly url: string;
  /** True when a prior `reserve` already holds the lease (host-authorized reload target). */
  readonly reserved: boolean;
  /**
   * What remains of the render deadline (measured by the gateway from document issue). The host ends the render
   * then: before the shell with KST_SSR_RENDER_TIMEOUT, after it with a `deadline` terminal.
   */
  readonly renderBudgetMs: number;
}

export interface UiBootstrapReserveRequestV1 {
  readonly revision: 1;
  readonly kind: "reserve";
  readonly attemptId: UiBootstrapAttemptIdV1;
  readonly versionId: string;
}

export interface UiBootstrapSettleRequestV1 {
  readonly revision: 1;
  readonly kind: "settle";
  readonly attemptId: UiBootstrapAttemptIdV1;
  readonly outcome: "transferred" | "released";
}

export type UiBootstrapRequestV1 =
  | UiBootstrapOpenRequestV1
  | UiBootstrapReserveRequestV1
  | UiBootstrapSettleRequestV1;

function exactRecord(
  value: unknown,
  required: readonly string[],
  at: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  const record = value as Record<string, unknown>;
  const allowed = new Set(required);
  for (const key of Object.keys(record))
    if (!allowed.has(key)) throw new TypeError(`${at}.${key} is an extra key`);
  for (const key of required)
    if (!Object.hasOwn(record, key)) throw new TypeError(`${at}.${key} is required`);
  return record;
}

function text(value: unknown, at: string, max = 1024): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max)
    throw new TypeError(`${at} is invalid`);
  return value;
}

function ownUrl(value: unknown, at: string): string {
  const raw = text(value, at, 8 * 1024);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new TypeError(`${at} is invalid`);
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.hash !== "" ||
    url.href !== raw
  ) {
    throw new TypeError(`${at} must be an absolute normalized http(s) URL without a fragment`);
  }
  return raw;
}

export function ownUiBootstrapRequestV1(value: unknown): UiBootstrapRequestV1 {
  const kind = (value as { readonly kind?: unknown } | null)?.kind;
  if (kind === "open") {
    const record = exactRecord(
      value,
      ["revision", "kind", "attemptId", "versionId", "url", "reserved", "renderBudgetMs"],
      "ui bootstrap open",
    );
    if (record.revision !== 1 || typeof record.reserved !== "boolean")
      throw new TypeError("ui bootstrap open identity is invalid");
    if (
      typeof record.renderBudgetMs !== "number" ||
      !Number.isSafeInteger(record.renderBudgetMs) ||
      record.renderBudgetMs < 0 ||
      record.renderBudgetMs > UI_BOOTSTRAP_RENDER_DEADLINE_MS
    ) {
      throw new TypeError("ui bootstrap open.renderBudgetMs is invalid");
    }
    return Object.freeze({
      revision: 1,
      kind: "open",
      attemptId: ownUiBootstrapAttemptIdV1(record.attemptId),
      versionId: text(record.versionId, "ui bootstrap open.versionId"),
      url: ownUrl(record.url, "ui bootstrap open.url"),
      reserved: record.reserved,
      renderBudgetMs: record.renderBudgetMs,
    });
  }
  if (kind === "reserve") {
    const record = exactRecord(
      value,
      ["revision", "kind", "attemptId", "versionId"],
      "ui bootstrap reserve",
    );
    if (record.revision !== 1) throw new TypeError("ui bootstrap reserve identity is invalid");
    return Object.freeze({
      revision: 1,
      kind: "reserve",
      attemptId: ownUiBootstrapAttemptIdV1(record.attemptId),
      versionId: text(record.versionId, "ui bootstrap reserve.versionId"),
    });
  }
  if (kind === "settle") {
    const record = exactRecord(
      value,
      ["revision", "kind", "attemptId", "outcome"],
      "ui bootstrap settle",
    );
    if (
      record.revision !== 1 ||
      (record.outcome !== "transferred" && record.outcome !== "released")
    ) {
      throw new TypeError("ui bootstrap settle identity is invalid");
    }
    return Object.freeze({
      revision: 1,
      kind: "settle",
      attemptId: ownUiBootstrapAttemptIdV1(record.attemptId),
      outcome: record.outcome,
    });
  }
  throw new TypeError("ui bootstrap request kind is invalid");
}

// ── reserve / settle results ─────────────────────────────────────────────────────

export type UiBootstrapReserveResultV1 =
  | {
      readonly revision: 1;
      readonly kind: "reserved";
      readonly attemptId: UiBootstrapAttemptIdV1;
      readonly releaseImageId: string;
    }
  | {
      readonly revision: 1;
      readonly kind: "unavailable";
      readonly attemptId: UiBootstrapAttemptIdV1;
      readonly diagnostic: UiBootstrapDiagnosticV1;
    };

export interface UiBootstrapSettleResultV1 {
  readonly revision: 1;
  readonly kind: "settled";
  readonly attemptId: UiBootstrapAttemptIdV1;
  /** False when the host no longer had the lease (already released, shed or never opened). */
  readonly known: boolean;
}

function ownDiagnostic(value: unknown, at: string): UiBootstrapDiagnosticV1 {
  const record = exactRecord(value, ["code", "fault", "repairId", "params"], at);
  const params = copyClientDiagnosticParams(record.params);
  if (
    typeof record.code !== "string" ||
    !/^KST_[A-Z0-9_]+$/u.test(record.code) ||
    (record.fault !== "user" && record.fault !== "system") ||
    typeof record.repairId !== "string" ||
    record.repairId.length === 0 ||
    params === undefined
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  return Object.freeze({
    code: record.code,
    fault: record.fault,
    repairId: record.repairId,
    params,
  });
}

export function ownUiBootstrapReserveResultV1(
  value: unknown,
  attemptId: UiBootstrapAttemptIdV1,
): UiBootstrapReserveResultV1 {
  const kind = (value as { readonly kind?: unknown } | null)?.kind;
  if (kind === "reserved") {
    const record = exactRecord(
      value,
      ["revision", "kind", "attemptId", "releaseImageId"],
      "ui bootstrap reserved",
    );
    if (record.revision !== 1 || record.attemptId !== attemptId)
      throw new TypeError("ui bootstrap reserved identity is invalid");
    return Object.freeze({
      revision: 1,
      kind: "reserved",
      attemptId,
      releaseImageId: text(record.releaseImageId, "ui bootstrap reserved.releaseImageId"),
    });
  }
  const record = exactRecord(
    value,
    ["revision", "kind", "attemptId", "diagnostic"],
    "ui bootstrap reserve refusal",
  );
  if (record.revision !== 1 || kind !== "unavailable" || record.attemptId !== attemptId) {
    throw new TypeError("ui bootstrap reserve refusal identity is invalid");
  }
  return Object.freeze({
    revision: 1,
    kind: "unavailable",
    attemptId,
    diagnostic: ownDiagnostic(record.diagnostic, "ui bootstrap reserve refusal.diagnostic"),
  });
}

// ── open answer frames ──────────────────────────────────────────────────────────

export interface UiBootstrapBoundaryV1 {
  readonly declarationSlot: string;
  readonly siteId: string;
}

/**
 * One failed fragment: the native async section rejected during SSR and the document carries
 * Solid's failed-fragment marker for it. `hydrationId` is Solid's boundary id (`ctx.boundary`),
 * the same id the browser reads from `_$HY.r["<id>_fr"]` and reports recovery under; `boundary`
 * is the plan's recoverable region; `diagnostic` is the original server failure.
 */
export interface UiBootstrapFailedFragmentV1 {
  readonly hydrationId: string;
  readonly boundary: UiBootstrapBoundaryV1;
  readonly diagnostic: UiBootstrapDiagnosticV1;
}

/**
 * An authored handled error: the document keeps the authored fallback; the failure is
 * reported independently. `boundary` is the plan's `Errored` region when the owner is one.
 */
export interface UiBootstrapHandledErrorV1 {
  readonly boundary: UiBootstrapBoundaryV1 | null;
  readonly diagnostic: UiBootstrapDiagnosticV1;
}

export interface UiBootstrapRouteV1 {
  readonly pathname: string;
  readonly search: string;
  readonly routeId: string | null;
}

/** Structurally identical to `@karst/browser-shell`'s `BootstrapHydrationV1`. */
export interface UiBootstrapHydrationV1 {
  readonly renderId: "t";
  readonly clientOnlySlots: readonly string[];
  readonly derivedRegions: readonly UiBootstrapBoundaryV1[];
}

/** Host-owned grant facts; the gateway adds browser identity, release and cursor. */
export interface UiBootstrapShellFactsV1 {
  readonly releaseImageId: string;
  readonly uiPlanDigest: string;
  readonly clientScopeEpoch: string;
  readonly route: UiBootstrapRouteV1;
  readonly hydration: UiBootstrapHydrationV1;
}

/** A section still pending at the render deadline after the shell; the browser fails it at its boundary. */
export interface UiBootstrapPendingFragmentV1 {
  readonly hydrationId: string;
  readonly boundary: UiBootstrapBoundaryV1;
}

/**
 * One NDJSON frame of an open answer (progressive release). The sequence is exactly one of:
 *
 *  - one terminal frame before any document byte: `csr`, `unavailable` or `failure`;
 *  - `shell`, then zero or more `chunk`, then one terminal frame after the shell: `final`,
 *    `deadline` (the render deadline passed after the shell), `refused` or `incomplete` (the render
 *    could not finish its document, e.g. its byte bound).
 *
 * `shell.html` is Solid's native synchronous shell; each `chunk.html` is one later Solid write,
 * verbatim. The answer is streamed as the render writes; EOF before a terminal frame is incomplete.
 *
 * `shell` and `chunk` may carry `observation`: the server observation evidence table (attempt =
 * `attemptId`) whose rows that frame's html first names. The gateway writes it as a document
 * block before the html (`encodeSsrEvidenceBlockV1`). The frame decoder owns it as a plain JSON
 * object (at most 8 deep and `SSR_EVIDENCE_BOUNDS_V1.tableBytes`; else `UiBootstrapFrameErrorV1`,
 * KST_SSR_BOOTSTRAP_UNAVAILABLE); a malformed table inside it downgrades in its consumer (KST_SSR_EVIDENCE_MALFORMED), never failing the answer.
 */
export type UiBootstrapFrameV1 =
  | {
      readonly kind: "csr";
      readonly attemptId: UiBootstrapAttemptIdV1;
      readonly reason: "route-unmatched";
    }
  | {
      readonly kind: "unavailable";
      readonly attemptId: UiBootstrapAttemptIdV1;
      readonly diagnostic: UiBootstrapDiagnosticV1;
    }
  | {
      readonly kind: "failure";
      readonly attemptId: UiBootstrapAttemptIdV1;
      /** True only for an eligible failure outside every recoverable boundary (exact-image CSR fallback). */
      readonly eligible: boolean;
      readonly diagnostic: UiBootstrapDiagnosticV1;
      readonly boundary: UiBootstrapBoundaryV1 | null;
    }
  | ({
      readonly kind: "shell";
      readonly attemptId: UiBootstrapAttemptIdV1;
      readonly hydrationScript: string;
      /** Solid's head markup for the document's `<head>` (asset links, `@solidjs/meta` tags). */
      readonly headHtml: string;
      readonly html: string;
      readonly observation?: SsrEvidenceCarriedV1;
    } & UiBootstrapShellFactsV1)
  | {
      readonly kind: "chunk";
      readonly attemptId: UiBootstrapAttemptIdV1;
      readonly html: string;
      readonly observation?: SsrEvidenceCarriedV1;
    }
  | {
      readonly kind: "final";
      readonly attemptId: UiBootstrapAttemptIdV1;
      readonly failedFragments: readonly UiBootstrapFailedFragmentV1[];
      readonly handledErrors: readonly UiBootstrapHandledErrorV1[];
    }
  | {
      readonly kind: "deadline";
      readonly attemptId: UiBootstrapAttemptIdV1;
      readonly failedFragments: readonly UiBootstrapFailedFragmentV1[];
      readonly handledErrors: readonly UiBootstrapHandledErrorV1[];
      readonly pendingFragments: readonly UiBootstrapPendingFragmentV1[];
    }
  | {
      readonly kind: "refused";
      readonly attemptId: UiBootstrapAttemptIdV1;
      /** Earlier section observations; the document remains terminally refused. */
      readonly failedFragments: readonly UiBootstrapFailedFragmentV1[];
      readonly handledErrors: readonly UiBootstrapHandledErrorV1[];
      /** The refusing diagnostic (e.g. KST_ACTION_DURING_RENDER); the gateway reports it as KST_SSR_REFUSED_AFTER_SHELL's cause. */
      readonly diagnostic: UiBootstrapDiagnosticV1;
      readonly boundary: UiBootstrapBoundaryV1 | null;
    }
  | {
      readonly kind: "incomplete";
      readonly attemptId: UiBootstrapAttemptIdV1;
      readonly diagnostic: UiBootstrapDiagnosticV1;
    };

export type UiBootstrapFrameKindV1 = UiBootstrapFrameV1["kind"];
/** Terminal frames before any document byte. */
export const UI_BOOTSTRAP_PRE_SHELL_TERMINALS: ReadonlySet<UiBootstrapFrameKindV1> = new Set([
  "csr",
  "unavailable",
  "failure",
]);
/** Terminal frames after the shell. */
export const UI_BOOTSTRAP_POST_SHELL_TERMINALS: ReadonlySet<UiBootstrapFrameKindV1> = new Set([
  "final",
  "deadline",
  "refused",
  "incomplete",
]);

function ownBoundary(value: unknown, at: string): UiBootstrapBoundaryV1 {
  const record = exactRecord(value, ["declarationSlot", "siteId"], at);
  return Object.freeze({
    declarationSlot: text(record.declarationSlot, `${at}.declarationSlot`),
    siteId: text(record.siteId, `${at}.siteId`),
  });
}

function ownHandledErrors(value: unknown, at: string): readonly UiBootstrapHandledErrorV1[] {
  if (!Array.isArray(value)) throw new TypeError(`${at} must be an array`);
  return Object.freeze(
    value.map((entry, index) => {
      const record = exactRecord(entry, ["boundary", "diagnostic"], `${at}[${index}]`);
      return Object.freeze({
        boundary:
          record.boundary === null
            ? null
            : ownBoundary(record.boundary, `${at}[${index}].boundary`),
        diagnostic: ownDiagnostic(record.diagnostic, `${at}[${index}].diagnostic`),
      });
    }),
  );
}

/** Bounded Solid hydration id; the renderer builds it from the render id and child indices. */
const HYDRATION_ID = /^[A-Za-z0-9_-]{1,256}$/u;

function ownFailedFragments(value: unknown, at: string): readonly UiBootstrapFailedFragmentV1[] {
  if (!Array.isArray(value)) throw new TypeError(`${at} must be an array`);
  const owned = value.map((entry, index) => {
    const record = exactRecord(entry, ["hydrationId", "boundary", "diagnostic"], `${at}[${index}]`);
    if (typeof record.hydrationId !== "string" || !HYDRATION_ID.test(record.hydrationId)) {
      throw new TypeError(`${at}[${index}].hydrationId is invalid`);
    }
    return Object.freeze({
      hydrationId: record.hydrationId,
      boundary: ownBoundary(record.boundary, `${at}[${index}].boundary`),
      diagnostic: ownDiagnostic(record.diagnostic, `${at}[${index}].diagnostic`),
    });
  });
  if (new Set(owned.map((entry) => entry.hydrationId)).size !== owned.length) {
    throw new TypeError(`${at} contains a duplicate hydration id`);
  }
  return Object.freeze(owned);
}

function ownBoundaries(value: unknown, at: string): readonly UiBootstrapBoundaryV1[] {
  if (!Array.isArray(value)) throw new TypeError(`${at} must be an array`);
  const owned = value.map((entry, index) => ownBoundary(entry, `${at}[${index}]`));
  const keys = new Set(owned.map((entry) => `${entry.declarationSlot}\u0000${entry.siteId}`));
  if (keys.size !== owned.length) throw new TypeError(`${at} contains a duplicate boundary`);
  return Object.freeze(owned);
}

function ownRoute(value: unknown): UiBootstrapRouteV1 {
  const record = exactRecord(value, ["pathname", "search", "routeId"], "ui bootstrap shell.route");
  if (
    typeof record.pathname !== "string" ||
    !record.pathname.startsWith("/") ||
    typeof record.search !== "string" ||
    (record.search !== "" && !record.search.startsWith("?")) ||
    (record.routeId !== null && (typeof record.routeId !== "string" || record.routeId.length === 0))
  ) {
    throw new TypeError("ui bootstrap shell.route is invalid");
  }
  return Object.freeze({
    pathname: record.pathname,
    search: record.search,
    routeId: record.routeId as string | null,
  });
}

function ownHydration(value: unknown): UiBootstrapHydrationV1 {
  const record = exactRecord(
    value,
    ["renderId", "clientOnlySlots", "derivedRegions"],
    "ui bootstrap shell.hydration",
  );
  if (record.renderId !== "t" || !Array.isArray(record.clientOnlySlots)) {
    throw new TypeError("ui bootstrap shell.hydration is invalid");
  }
  const clientOnlySlots = record.clientOnlySlots.map((slot, index) =>
    text(slot, `ui bootstrap shell.hydration.clientOnlySlots[${index}]`),
  );
  if (new Set(clientOnlySlots).size !== clientOnlySlots.length) {
    throw new TypeError("ui bootstrap shell.hydration.clientOnlySlots contains a duplicate slot");
  }
  return Object.freeze({
    renderId: "t",
    clientOnlySlots: Object.freeze(clientOnlySlots),
    derivedRegions: ownBoundaries(
      record.derivedRegions,
      "ui bootstrap shell.hydration.derivedRegions",
    ),
  });
}

function ownPendingFragments(value: unknown, at: string): readonly UiBootstrapPendingFragmentV1[] {
  if (!Array.isArray(value)) throw new TypeError(`${at} must be an array`);
  const owned = value.map((entry, index) => {
    const record = exactRecord(entry, ["hydrationId", "boundary"], `${at}[${index}]`);
    if (typeof record.hydrationId !== "string" || !HYDRATION_ID.test(record.hydrationId)) {
      throw new TypeError(`${at}[${index}].hydrationId is invalid`);
    }
    return Object.freeze({
      hydrationId: record.hydrationId,
      boundary: ownBoundary(record.boundary, `${at}[${index}].boundary`),
    });
  });
  if (new Set(owned.map((entry) => entry.hydrationId)).size !== owned.length) {
    throw new TypeError(`${at} contains a duplicate hydration id`);
  }
  return Object.freeze(owned);
}

function ownHtml(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length > UI_BOOTSTRAP_BOUNDS_V1.htmlBytes)
    throw new TypeError(`${at} is invalid`);
  return value;
}

/** The optional `observation` key of a `shell` or `chunk` frame. */
function observedKeys(value: unknown): readonly string[] {
  return value !== null && typeof value === "object" && Object.hasOwn(value, "observation")
    ? ["observation"]
    : [];
}

/**
 * A bootstrap frame refused for a coded reason: KST_SSR_BOOTSTRAP_UNAVAILABLE `invalid-host-answer` naming the malformed
 * `field`. A `TypeError`, so every reader caller already treats it as a refused answer.
 */
export class UiBootstrapFrameErrorV1 extends TypeError {
  readonly diagnostic: UiBootstrapDiagnosticV1 = uiBootstrapUnavailable("invalid-host-answer");
  constructor(readonly field: string) {
    super(`KST_SSR_BOOTSTRAP_UNAVAILABLE: ui bootstrap frame is malformed at ${field}`);
    this.name = "UiBootstrapFrameErrorV1";
  }
}

/** A non-object, over-deep or over-bound `observation` fails the frame (KST_SSR_BOOTSTRAP_UNAVAILABLE at its path). */
function ownObservation(
  record: Record<string, unknown>,
  at: string,
): { readonly observation?: SsrEvidenceCarriedV1 } {
  if (!Object.hasOwn(record, "observation")) return {};
  try {
    return { observation: ownSsrEvidenceCarriedV1(record.observation, `${at}.observation`) };
  } catch (error) {
    if (error instanceof SsrEvidenceCarriageErrorV1) throw new UiBootstrapFrameErrorV1(error.field);
    throw error;
  }
}

export function ownUiBootstrapFrameV1(value: unknown): UiBootstrapFrameV1 {
  const kind = (value as { readonly kind?: unknown } | null)?.kind;
  switch (kind) {
    case "csr": {
      const record = exactRecord(value, ["kind", "attemptId", "reason"], "ui bootstrap csr frame");
      if (record.reason !== "route-unmatched")
        throw new TypeError("ui bootstrap csr frame.reason is invalid");
      return Object.freeze({
        kind,
        attemptId: ownUiBootstrapAttemptIdV1(record.attemptId),
        reason: record.reason,
      });
    }
    case "unavailable":
    case "incomplete": {
      const record = exactRecord(
        value,
        ["kind", "attemptId", "diagnostic"],
        `ui bootstrap ${kind} frame`,
      );
      return Object.freeze({
        kind,
        attemptId: ownUiBootstrapAttemptIdV1(record.attemptId),
        diagnostic: ownDiagnostic(record.diagnostic, `ui bootstrap ${kind} frame.diagnostic`),
      });
    }
    case "failure": {
      const record = exactRecord(
        value,
        ["kind", "attemptId", "eligible", "diagnostic", "boundary"],
        "ui bootstrap failure frame",
      );
      if (typeof record.eligible !== "boolean")
        throw new TypeError("ui bootstrap failure frame.eligible is invalid");
      return Object.freeze({
        kind,
        attemptId: ownUiBootstrapAttemptIdV1(record.attemptId),
        eligible: record.eligible,
        diagnostic: ownDiagnostic(record.diagnostic, "ui bootstrap failure frame.diagnostic"),
        boundary:
          record.boundary === null
            ? null
            : ownBoundary(record.boundary, "ui bootstrap failure frame.boundary"),
      });
    }
    case "shell": {
      const record = exactRecord(
        value,
        [
          "kind",
          "attemptId",
          "releaseImageId",
          "uiPlanDigest",
          "clientScopeEpoch",
          "route",
          "hydration",
          "hydrationScript",
          "headHtml",
          "html",
          ...observedKeys(value),
        ],
        "ui bootstrap shell frame",
      );
      if (
        typeof record.hydrationScript !== "string" ||
        record.hydrationScript.length > UI_BOOTSTRAP_BOUNDS_V1.hydrationScriptBytes
      ) {
        throw new TypeError("ui bootstrap shell frame.hydrationScript is invalid");
      }
      return Object.freeze({
        kind,
        attemptId: ownUiBootstrapAttemptIdV1(record.attemptId),
        releaseImageId: text(record.releaseImageId, "ui bootstrap shell.releaseImageId"),
        uiPlanDigest: text(record.uiPlanDigest, "ui bootstrap shell.uiPlanDigest"),
        clientScopeEpoch: text(record.clientScopeEpoch, "ui bootstrap shell.clientScopeEpoch"),
        route: ownRoute(record.route),
        hydration: ownHydration(record.hydration),
        hydrationScript: record.hydrationScript,
        headHtml: ownHtml(record.headHtml, "ui bootstrap shell frame.headHtml"),
        html: ownHtml(record.html, "ui bootstrap shell frame.html"),
        ...ownObservation(record, "ui bootstrap shell frame"),
      });
    }
    case "chunk": {
      const record = exactRecord(
        value,
        ["kind", "attemptId", "html", ...observedKeys(value)],
        "ui bootstrap chunk frame",
      );
      return Object.freeze({
        kind,
        attemptId: ownUiBootstrapAttemptIdV1(record.attemptId),
        html: ownHtml(record.html, "ui bootstrap chunk frame.html"),
        ...ownObservation(record, "ui bootstrap chunk frame"),
      });
    }
    case "final": {
      const record = exactRecord(
        value,
        ["kind", "attemptId", "failedFragments", "handledErrors"],
        "ui bootstrap final frame",
      );
      return Object.freeze({
        kind,
        attemptId: ownUiBootstrapAttemptIdV1(record.attemptId),
        failedFragments: ownFailedFragments(
          record.failedFragments,
          "ui bootstrap final frame.failedFragments",
        ),
        handledErrors: ownHandledErrors(
          record.handledErrors,
          "ui bootstrap final frame.handledErrors",
        ),
      });
    }
    case "deadline": {
      const record = exactRecord(
        value,
        ["kind", "attemptId", "failedFragments", "handledErrors", "pendingFragments"],
        "ui bootstrap deadline frame",
      );
      const failedFragments = ownFailedFragments(
        record.failedFragments,
        "ui bootstrap deadline frame.failedFragments",
      );
      const pendingFragments = ownPendingFragments(
        record.pendingFragments,
        "ui bootstrap deadline frame.pendingFragments",
      );
      if (
        pendingFragments.some((pending) =>
          failedFragments.some((failed) => failed.hydrationId === pending.hydrationId),
        )
      ) {
        throw new TypeError("ui bootstrap deadline frame lists a fragment as failed and pending");
      }
      return Object.freeze({
        kind,
        attemptId: ownUiBootstrapAttemptIdV1(record.attemptId),
        failedFragments,
        handledErrors: ownHandledErrors(
          record.handledErrors,
          "ui bootstrap deadline frame.handledErrors",
        ),
        pendingFragments,
      });
    }
    case "refused": {
      const record = exactRecord(
        value,
        ["kind", "attemptId", "diagnostic", "boundary", "failedFragments", "handledErrors"],
        "ui bootstrap refused frame",
      );
      return Object.freeze({
        kind,
        attemptId: ownUiBootstrapAttemptIdV1(record.attemptId),
        failedFragments: ownFailedFragments(
          record.failedFragments,
          "ui bootstrap refused frame.failedFragments",
        ),
        handledErrors: ownHandledErrors(
          record.handledErrors,
          "ui bootstrap refused frame.handledErrors",
        ),
        diagnostic: ownDiagnostic(record.diagnostic, "ui bootstrap refused frame.diagnostic"),
        boundary:
          record.boundary === null
            ? null
            : ownBoundary(record.boundary, "ui bootstrap refused frame.boundary"),
      });
    }
    default:
      throw new TypeError("ui bootstrap frame kind is invalid");
  }
}

/** One NDJSON line. Frame values are bounded at their producer; the line is JSON-escaped. */
export function encodeUiBootstrapFrameV1(frame: UiBootstrapFrameV1): string {
  return `${JSON.stringify(frame)}\n`;
}

/**
 * Incremental reader for one open answer. It owns every frame as its line completes and
 * checks the sequence as it goes: every frame names the opened attempt; the answer is a single
 * pre-shell terminal, or `shell`, `chunk*` and one post-shell terminal; the document html stays
 * within its bound; no line or answer exceeds its byte bound; nothing follows the terminal. Any
 * violation throws, and so does {@link end} before the terminal frame (EOF is not success).
 */
export class UiBootstrapFrameReaderV1 {
  readonly #attemptId: UiBootstrapAttemptIdV1;
  readonly #decoder = new TextDecoder("utf-8", { fatal: true });
  #line = "";
  #bytes = 0;
  #html = 0;
  #state: "start" | "shell" | "done" = "start";

  constructor(attemptId: UiBootstrapAttemptIdV1) {
    this.#attemptId = attemptId;
  }

  /** The terminal frame was read. */
  get done(): boolean {
    return this.#state === "done";
  }
  /** The shell frame was read. */
  get shell(): boolean {
    return this.#state !== "start";
  }

  push(bytes: Uint8Array): readonly UiBootstrapFrameV1[] {
    this.#bytes += bytes.byteLength;
    if (this.#bytes > UI_BOOTSTRAP_BOUNDS_V1.answerBytes)
      throw new RangeError("ui bootstrap answer exceeds its byte bound");
    this.#line += this.#decoder.decode(bytes, { stream: true });
    const frames: UiBootstrapFrameV1[] = [];
    for (let newline = this.#line.indexOf("\n"); newline >= 0; newline = this.#line.indexOf("\n")) {
      const line = this.#line.slice(0, newline);
      this.#line = this.#line.slice(newline + 1);
      frames.push(this.#accept(ownUiBootstrapFrameV1(JSON.parse(line) as unknown)));
    }
    return Object.freeze(frames);
  }

  /** EOF: throws when a partial line remains or the terminal frame is missing. */
  end(): void {
    this.#line += this.#decoder.decode();
    if (this.#line.length > 0) throw new TypeError("ui bootstrap answer ends inside a frame");
    if (this.#state !== "done")
      throw new TypeError("ui bootstrap answer ended before its terminal frame");
  }

  #accept(frame: UiBootstrapFrameV1): UiBootstrapFrameV1 {
    if (frame.attemptId !== this.#attemptId)
      throw new TypeError("ui bootstrap answer names another attempt");
    if (this.#state === "done")
      throw new TypeError("ui bootstrap answer continues after its terminal frame");
    if (this.#state === "start") {
      if (UI_BOOTSTRAP_PRE_SHELL_TERMINALS.has(frame.kind)) this.#state = "done";
      else if (frame.kind === "shell") this.#state = "shell";
      else throw new TypeError("ui bootstrap answer sequence is invalid");
    } else if (UI_BOOTSTRAP_POST_SHELL_TERMINALS.has(frame.kind)) {
      this.#state = "done";
    } else if (frame.kind !== "chunk") {
      throw new TypeError("ui bootstrap answer sequence is invalid");
    }
    if (frame.kind === "shell" || frame.kind === "chunk") {
      this.#html += frame.html.length;
      if (this.#html > UI_BOOTSTRAP_BOUNDS_V1.htmlBytes)
        throw new RangeError("ui bootstrap html exceeds its byte bound");
    }
    return frame;
  }
}

/**
 * The frames of one streamed open answer body, owned and sequence-checked as they arrive. Throws
 * on the first violation and at EOF before the terminal frame; returning early cancels the body.
 */
export async function* readUiBootstrapFramesV1(
  body: ReadableStream<Uint8Array>,
  attemptId: UiBootstrapAttemptIdV1,
): AsyncGenerator<UiBootstrapFrameV1, void, undefined> {
  const reader = body.getReader();
  const frames = new UiBootstrapFrameReaderV1(attemptId);
  let finished = false;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      yield* frames.push(next.value);
    }
    finished = true;
    frames.end();
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
