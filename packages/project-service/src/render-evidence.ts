/**
 * Render evidence: the record of what the pages open on a conversation reported, and the answer a
 * saved project write carries from it (`rendered`; Render evidence in `docs/specs/helm.md`).
 * Pure and deterministic: no I/O and no timers. `HelmSession` owns one {@link RenderEvidenceState}
 * per conversation and feeds it with {@link stepRenderEvidence}:
 *
 *     step(state, event) -> state
 *
 * Events are facts the session observed: the activity events `serving` and `delivery-held`, the
 * pages' render reports, the conversation's subscribed browser clients, the pages a wait marked
 * late and the entries of the event log (what its pages reported between an app request's
 * results). {@link renderEvidenceOf} reads the record for one save; the session's wait calls it again
 * on each change until it answers or the cap passes.
 */
import type { AppLogEntryV1 } from "@karst/authoring-surface/app-tools-contract";
import {
  PROJECT_PAGE_EVENT_TEXT_MAX,
  type ProjectBrowserCursorV1,
} from "@karst/browser-shell/project-browser-protocol";
import type {
  SourceTargetPageFailureV1,
  SourceTargetRenderedPageV1,
  SourceTargetRenderedV1,
  SourceTargetServerFailureV1,
} from "@karst/authoring-surface/source-target-contract";
import { INTERP_CODE_FAULT } from "@karst/nf-interpreter/evaluator";

/** `serving` rows and holds kept per conversation, each in a ring. */
export const SERVING_RING = 32;

/** Render reports kept per conversation: one row per client, its newest cursor. */
export const RENDER_REPORT_RING = 16;

/** Event log entries kept per conversation, the newest. */
export const PAGE_LOG_RING = 200;

/** How long a save's result waits for the counted pages' render reports (R2). */
export const RENDER_EVIDENCE_WAIT_MS = 2_000;

/** The bounds of the field: never shed, so it stays small. */
export const RENDERED_MAX_BYTES = 2 * 1024;
const PAGES_MAX = 4;
const FAILURES_MAX = 4;
const SERVER_FAILURES_MAX = 4;
const NOT_SHOWN_MAX = 8;
/** Routes `observe` names at most. */
export const OBSERVE_ROUTES_MAX = 4;

const MESSAGE_LIMIT = 240;
const COMPONENT_LIMIT = 512;
const ID_LIMIT = 256;
const UTF8 = new TextEncoder();

// ─── Reports and counting ────────────────────────────────────────────────────────────────────

/**
 * One diagnostic a page reported, with the fields {@link pageFailureOf} reads. Every field is
 * reporter-controlled, cleaned by the gateway.
 */
export interface PageReport {
  readonly code: string;
  /** The diagnostic's own fault, when the report carries it. */
  readonly fault?: "user" | "system";
  /** `diagnostic.repair.id`: KST_APP_CLIENT_UPDATE_FAILED `fix-client-update` (application) or KST_PROGRAM_CLIENT_UPDATE_FAILED `resubmit-program`. */
  readonly repairId?: string;
  /** The diagnostic's params: `slot`, `declaration`, `causeCode`, `causeMessage`, `detail`, KST_CLIENT_REVISION_DELIVERY_REFUSED `kind`/`fault`. */
  readonly params: Readonly<Record<string, unknown>>;
  /** `diagnostic.message`. */
  readonly message: string;
  /** The page reported it of an unsaved agent preview step, not of the saved code. */
  readonly preview?: true;
}

/**
 * A project module path with a script extension. A segment holds any character but `/`, `\`, `#`
 * and control, format or line-separator characters (project paths admit the rest:
 * `isPortableLogicalPath`), so `src/routes/[id].tsx` and `src/(app)/my page.tsx` match.
 */
const MODULE_SEGMENT = String.raw`[^/\\#\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+`;
const MODULE_PATH_PATTERN = String.raw`${MODULE_SEGMENT}(?:/${MODULE_SEGMENT})*\.(?:tsx|ts|jsx|js|mts|mjs|cts|cjs)`;
const MODULE_PATH = new RegExp(`^${MODULE_PATH_PATTERN}$`, "u");
const IDENTIFIER = String.raw`[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*`;
const SLOT_NAME = new RegExp(
  String.raw`^(?:<module-scope>|${IDENTIFIER}(?:\.${IDENTIFIER})*)$`,
  "u",
);

/**
 * Whether `value` is a declaration slot: a module path, `#`, then `<module-scope>` or a dotted
 * identifier chain (`src/app.tsx#App`, `src/a.ts#Banner.text`), with no `.` or `..` segment and at
 * most 512 UTF-16 units. Anything else in `slot` or `declaration` is junk.
 */
function isPageSlot(value: unknown): value is string {
  if (typeof value !== "string" || value.length > COMPONENT_LIMIT) return false;
  const hash = value.indexOf("#");
  if (hash < 0) return false;
  const path = value.slice(0, hash);
  return (
    MODULE_PATH.test(path) &&
    path.split("/").every((segment) => segment !== "." && segment !== "..") &&
    SLOT_NAME.test(value.slice(hash + 1))
  );
}

const DIAGNOSTIC_CODE = /^KST_[A-Z0-9_]+$/u;

/** A cause code: what the decoder's identifier bound admits, in a charset that quotes plainly. */
const CAUSE_FORMAT = /^[A-Za-z0-9_.:$-]{1,64}$/u;

const LINE_BREAKING = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const INVISIBLE = /\p{Cf}/gu;

/**
 * Report text for quoting: control and line-separator characters become spaces, format characters
 * (bidi overrides, zero-width) are dropped, and text over `limit` UTF-16 units (the decoder's
 * measure) is cut to `limit - 1` units, never inside a surrogate pair, plus `…`. Empty text is
 * undefined.
 */
export function boundedReportText(value: unknown, limit: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(LINE_BREAKING, " ").replace(INVISIBLE, "").trim();
  if (text.length === 0) return undefined;
  if (text.length <= limit) return text;
  const last = text.charCodeAt(limit - 2);
  const cut = last >= 0xd800 && last <= 0xdbff ? limit - 2 : limit - 1;
  return `${text.slice(0, cut)}…`;
}

/**
 * The system faults a component reports for a managed read that failed without its code failing:
 * a deterministic host fault, or a server the page could not reach. Each counts with a `slot` and
 * carries `fault: "system"`.
 */
const SYSTEM_READ_CODES = new Set([
  "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
  "KST_SERVER_TRANSPORT_UNAVAILABLE",
  "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
]);

/**
 * The refusals of Karst's preview lock (`retry-after`): a component whose server function one of
 * them refused failed because a preview was applied, not because of its code.
 */
const PREVIEW_LOCK_CODES = new Set([
  "KST_PREVIEW_BLOCKS_DATA_ACCESS",
  "KST_PREVIEW_BLOCKS_UPLOAD_GRANT",
]);

/** The component failures whose cause may be the preview lock's. */
const COMPONENT_FAILURE_CODES = new Set([
  "KST_AUTHORED_CODE_FAILED",
  "KST_UNCAUGHT_REACTIVE_ERROR",
  "KST_SSR_RENDER_FAILED",
]);

/** The preview lock code a component failure names as its cause, if any. */
const previewLockCause = (
  code: string,
  params: Readonly<Record<string, unknown>>,
): string | undefined => {
  const cause = params.causeCode;
  return COMPONENT_FAILURE_CODES.has(code) &&
    typeof cause === "string" &&
    PREVIEW_LOCK_CODES.has(cause)
    ? cause
    : undefined;
};

const SLOTTED_CODES = new Set([
  "KST_AUTHORED_CODE_FAILED",
  "KST_UNCAUGHT_REACTIVE_ERROR",
  "KST_SSR_RENDER_FAILED",
  "KST_APP_CLIENT_UPDATE_FAILED",
  ...SYSTEM_READ_CODES,
]);

/**
 * Whether the report's code is one that counts. Counts: KST_AUTHORED_CODE_FAILED or KST_UNCAUGHT_REACTIVE_ERROR with a `slot`;
 * KST_SSR_RENDER_FAILED with a `slot` (a throw an app `Errored` caught while the server rendered the
 * document, which the gateway attaches as `serverCaught` with that `Errored`'s slot);
 * KST_APP_CLIENT_UPDATE_FAILED `fix-client-update`; KST_CLIENT_REVISION_DELIVERY_REFUSED `kind: "evaluate"` (a module-scope throw);
 * KST_QUERY_PRODUCER_INVARIANT_BROKEN with a `slot` (a managed read that failed on a deterministic host fault, which the
 * component's boundary contained: the page shows its fallback; the entry carries `fault: "system"`, so the
 * result's `diagnosticGuide` carries no `stop` for it); KST_SERVER_TRANSPORT_UNAVAILABLE and
 * KST_SERVER_OPERATION_OUTCOME_UNKNOWN with a `slot` (a managed read the page could not reach the server for, likewise
 * `fault: "system"`: the page shows "Could not load." with Retry); an interpreter code whose `INTERP_CODE_FAULT` row is `user` (an
 * uncaught `InterpError` the boundary reports as itself). A `fault` the report carries must agree
 * with the code's own. Everything else is excluded: KST_SIGNAL_STATE_REINITIALIZED, KST_ROLLBACK_STATE_REINITIALIZED, program codes (KST_PROGRAM_CLIENT_INSTANCE_STOPPED,
 * KST_PROGRAM_CLIENT_UPDATE_FAILED `resubmit-program`), other system faults, KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER (no slot owner: Helm's own faults),
 * and a failure whose cause is Karst's preview lock (`PREVIEW_LOCK_CODES`).
 */
function countedCode(report: PageReport): boolean {
  const { code, fault, params } = report;
  switch (code) {
    case "KST_AUTHORED_CODE_FAILED":
    case "KST_UNCAUGHT_REACTIVE_ERROR":
    case "KST_SSR_RENDER_FAILED":
      return (
        fault !== "system" &&
        params.slot !== undefined &&
        previewLockCause(code, params) === undefined
      );
    case "KST_QUERY_PRODUCER_INVARIANT_BROKEN":
    case "KST_SERVER_TRANSPORT_UNAVAILABLE":
    case "KST_SERVER_OPERATION_OUTCOME_UNKNOWN":
      return fault !== "user" && params.slot !== undefined;
    case "KST_APP_CLIENT_UPDATE_FAILED":
      return fault !== "system" && report.repairId === "fix-client-update";
    case "KST_CLIENT_REVISION_DELIVERY_REFUSED":
      return fault !== "user" && params.kind === "evaluate" && params.fault === "user";
    default:
      return (
        Object.hasOwn(INTERP_CODE_FAULT, code) &&
        INTERP_CODE_FAULT[code as keyof typeof INTERP_CODE_FAULT] === "user" &&
        fault !== "system"
      );
  }
}

/**
 * The counting rule: the code counts and, for the codes in `SLOTTED_CODES` (KST_AUTHORED_CODE_FAILED, KST_UNCAUGHT_REACTIVE_ERROR,
 * KST_SSR_RENDER_FAILED, KST_APP_CLIENT_UPDATE_FAILED, KST_QUERY_PRODUCER_INVARIANT_BROKEN), `slot` and `declaration` are declaration slots when present.
 * An entry of a `SYSTEM_READ_CODES` code carries `fault: "system"`. The result is bounded and stripped.
 * A report of an unsaved agent preview step (`preview`) is not the saved code's: none.
 */
export function pageFailureOf(report: PageReport): SourceTargetPageFailureV1 | undefined {
  if (report.preview === true || !countedCode(report)) return undefined;
  const { slot, declaration } = report.params;
  if (SLOTTED_CODES.has(report.code)) {
    if (slot !== undefined && !isPageSlot(slot)) return undefined;
    if (declaration !== undefined && declaration !== null && !isPageSlot(declaration))
      return undefined;
  }
  const component =
    typeof slot === "string" && isPageSlot(slot)
      ? slot
      : typeof declaration === "string" && isPageSlot(declaration)
        ? declaration
        : undefined;
  const causeCode = report.params.causeCode;
  const cause =
    typeof causeCode === "string" && CAUSE_FORMAT.test(causeCode) ? causeCode : undefined;
  const message =
    boundedReportText(report.params.causeMessage, MESSAGE_LIMIT) ??
    boundedReportText(report.params.detail, MESSAGE_LIMIT) ??
    boundedReportText(report.message, MESSAGE_LIMIT);
  return Object.freeze({
    ...(component === undefined ? {} : { component }),
    code: report.code,
    ...(cause === undefined ? {} : { cause }),
    ...(message === undefined ? {} : { message }),
    ...(SYSTEM_READ_CODES.has(report.code) ? { fault: "system" as const } : {}),
  });
}

/**
 * A component failure whose cause is Karst's preview lock, as `rendered` lists it and the log
 * logs it: under the lock's own code with its `user` fault (`retry-after`), its component and its
 * cause message. Not counted ({@link pageFailureOf}): the component's code did not fail, but it
 * may still show its error state, so its page shows nothing of the save.
 */
export function previewLockFailureOf(report: PageReport): SourceTargetPageFailureV1 | undefined {
  const lock = previewLockCause(report.code, report.params);
  const slot = report.params.slot;
  if (lock === undefined || typeof slot !== "string" || !isPageSlot(slot)) return undefined;
  const message = boundedReportText(report.params.causeMessage, MESSAGE_LIMIT);
  return Object.freeze({
    component: slot,
    code: lock,
    ...(message === undefined ? {} : { message }),
    fault: "user",
  });
}

/** Whether `failure` is one {@link previewLockFailureOf} lists: it fails no page. */
const lockFailure = (failure: SourceTargetPageFailureV1): boolean =>
  PREVIEW_LOCK_CODES.has(failure.code);

/** A saved project mutation in a framed write tool result. */
export interface SavedProjectMutationV1 {
  readonly request: RenderEvidenceRequestV1;
  /** The result's domain object with `rendered` set on the mutation, where it was found. */
  withRendered(rendered: SourceTargetRenderedV1): Readonly<Record<string, unknown>>;
}

/**
 * The question a framed write tool result asks (S4): for a saved project mutation, its
 * `savedBasis.snapshot.accepted.acceptedRecordId` and the paths it saved (`paths` and
 * `modules[].path`, not a `removed` row's). The MCP result's `structuredContent` is the domain object; a `bash` run carries
 * its writes' `source_edit` result as its one row's `edit`, and `recover_write` its mutation as
 * `result`, which asks with `wait: false`. Undefined when the call saved nothing to the project,
 * or when the mutation names no path (a result rebuilt after a restart, or fitted down to its
 * material fields): no claim is made about nothing.
 */
export function savedProjectRequestOf(result: unknown): SavedProjectMutationV1 | undefined {
  const saved = savedMutationOf(result);
  if (saved === undefined) return undefined;
  const { outer, domain, recovered, row } = saved;
  const savedBasis = recordAt(domain, "savedBasis");
  if (savedBasis?.kind !== "project") return undefined;
  const id = recordAt(recordAt(savedBasis, "snapshot"), "accepted")?.acceptedRecordId;
  if (typeof id !== "string" || id.length === 0 || id.length > ID_LIMIT) return undefined;
  const paths = [
    ...(Array.isArray(domain.paths) ? domain.paths : []),
    ...(Array.isArray(domain.modules)
      ? domain.modules.map((module: unknown) => {
          const row = asRecord(module);
          // No page mounts a module the save removed.
          return row?.change === "removed" ? undefined : row?.path;
        })
      : []),
  ].filter((path): path is string => typeof path === "string" && path.length > 0);
  if (paths.length === 0) return undefined;
  const mutation = domain;
  return {
    request: Object.freeze({
      acceptedRecordId: id,
      paths: Object.freeze([...new Set(paths)]),
      ...(recovered ? { wait: false } : {}),
    }),
    withRendered(rendered) {
      const edited = { ...mutation, rendered };
      if (recovered) return { ...outer, result: edited };
      if (row !== undefined) return { ...outer, rows: [{ ...row, edit: edited }] };
      return edited;
    },
  };
}

/** The `rendered` a framed write tool result's saved mutation carries, found as above. */
export function renderedOf(result: unknown): Readonly<Record<string, unknown>> | undefined {
  return recordAt(savedMutationOf(result)?.domain, "rendered");
}

/** A framed write tool result's saved mutation, where {@link savedProjectRequestOf} says it is. */
function savedMutationOf(result: unknown) {
  const mcp = asRecord(result);
  if (mcp === undefined || mcp.isError === true) return undefined;
  const outer = recordAt(mcp, "structuredContent");
  const recovered = outer?.outcome === "recovered";
  let domain = recovered ? recordAt(outer, "result") : outer;
  const rows = domain?.rows;
  const row = Array.isArray(rows) && rows.length === 1 ? asRecord(rows[0]) : undefined;
  if (row !== undefined) domain = recordAt(row, "edit");
  if (outer === undefined || domain?.status !== "saved") return undefined;
  return { outer, domain, recovered, row };
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

function recordAt(value: unknown, key: string): Readonly<Record<string, unknown>> | undefined {
  return asRecord(asRecord(value)?.[key]);
}

// ─── Render reports ──────────────────────────────────────────────────────────────────────────

/** One diagnostic of a render report, cleaned by the gateway as the diagnostic route cleans one. */
export type RenderReportDiagnostic = PageReport & Readonly<{ fault: "user" | "system" }>;

/**
 * A page's render report on the release at `cursor`, as the gateway admitted it
 * (`POST /__karst/project/render-report`): the cursor was issued to the reporting client,
 * `reloadedFrom` names a client with no live feed, and every string is cleaned and bounded.
 */
export interface RenderReport {
  readonly cursor: ProjectBrowserCursorV1;
  readonly state: "installed" | "held";
  /** The client whose document this one replaced, which reported `reloading`. */
  readonly reloadedFrom?: string;
  /** The document's pathname, without query or fragment. */
  readonly page?: string;
  /** The distinct module paths the page mounted; absent when the page tracks nothing. */
  readonly modules?: readonly string[];
  /** The page's server calls still in flight when it reported. */
  readonly loading: number;
  readonly diagnostics: readonly RenderReportDiagnostic[];
  /**
   * Gateway-owned, not the page's: the handled errors an app `Errored` caught while the server
   * rendered this document (KST_SSR_RENDER_FAILED with that `Errored`'s `slot`), on the document's
   * first report at the attempt's cursor only; the record's row keeps them through the client's
   * later report at that cursor. The browser keeps the server's fallback and reports nothing of
   * them.
   */
  readonly serverCaught?: readonly RenderReportDiagnostic[];
}

/** A conversation's row: the reporting client's newest render report. */
export interface RenderReportRow extends RenderReport {
  readonly clientId: string;
}

function sameCursor(left: ProjectBrowserCursorV1, right: ProjectBrowserCursorV1): boolean {
  return left.epoch === right.epoch && left.seq === right.seq;
}

/** Whether `cursor` is before `kept`: cursors of another epoch are not ordered, so neither is. */
function cursorBefore(cursor: ProjectBrowserCursorV1, kept: ProjectBrowserCursorV1): boolean {
  return cursor.epoch === kept.epoch && cursor.seq < kept.seq;
}

// ─── The record ──────────────────────────────────────────────────────────────────────────────

export type RenderEvidenceEvent =
  /** The accepted record went live under `cursor` (a restart re-serves it under a new one). */
  | {
      readonly kind: "serving";
      readonly acceptedRecordId: string;
      readonly cursor: ProjectBrowserCursorV1;
    }
  /** Its delivery settled without serving, or serving refused the promotion at `refusedPromotion`. */
  | {
      readonly kind: "delivery-held";
      readonly acceptedRecordId: string;
      readonly code: string;
      readonly message: string;
      readonly refusedPromotion?: ProjectBrowserCursorV1;
    }
  /** A newer accepted record took this one's place before it was delivered: no hold of its own. */
  | { readonly kind: "superseded"; readonly acceptedRecordId: string }
  /** A page's render report, with the tab the reporter's carrier named (for its `serverCaught`). */
  | {
      readonly kind: "render-report";
      readonly clientId: string;
      readonly tabId?: string;
      readonly report: RenderReport;
    }
  /** The browser clients subscribed to this conversation, after any change. */
  | { readonly kind: "subscribers"; readonly clientIds: ReadonlySet<string> }
  /** Counted pages that did not report by a wait's cap: not counted until they report again. */
  | { readonly kind: "late"; readonly clientIds: readonly string[] }
  /**
   * Entries for the event log from the document `clientId`, whose carrier named `tabId`, with how
   * many events the document left out before them (`dropped`, its cap on a noisy page).
   */
  | {
      readonly kind: "log";
      readonly clientId: string;
      readonly tabId?: string;
      readonly entries: readonly AppLogEntryV1[];
      readonly dropped?: number;
    }
  /**
   * A result that drove `driven` returned its log ({@link pageLogOf}): those entries and counts
   * are spent, and every other tab's stay for that tab's next result.
   */
  | { readonly kind: "log-returned"; readonly driven: PageLogReader };

interface ServingRow {
  readonly acceptedRecordId: string;
  readonly cursor: ProjectBrowserCursorV1;
}

interface HoldRow {
  readonly acceptedRecordId: string;
  readonly code: string;
  /** At most 240 characters. */
  readonly message: string;
  readonly refusedPromotion?: ProjectBrowserCursorV1;
}

export interface RenderEvidenceState {
  readonly subscribed: ReadonlySet<string>;
  readonly late: ReadonlySet<string>;
  /** Oldest first. */
  readonly serving: readonly ServingRow[];
  /** The newest hold per accepted record, oldest first. */
  readonly holds: readonly HoldRow[];
  /** Records a newer one took the place of, oldest first. */
  readonly superseded: readonly string[];
  readonly renderReports: readonly RenderReportRow[];
  readonly log: PageLogState;
}

/** A document of the log: its client id and the tab its carrier named, absent when it named none. */
export interface PageLogSource {
  readonly clientId: string;
  readonly tabId?: string;
}

/** The document a result drove: it reads the entries of its tab's documents (`pageLogOf`). */
export type PageLogReader = PageLogSource;

/** One entry of the event log with the document it came from. */
export interface PageLogRow extends PageLogSource {
  readonly entry: AppLogEntryV1;
}

/** Entries of one document that are gone before a result returned them. */
export interface PageLogDrop extends PageLogSource {
  readonly count: number;
}

/**
 * The event log: the newest {@link PAGE_LOG_RING} entries of the documents subscribed to the
 * conversation that no result returned yet, whichever tab they are in, and per document how many
 * are gone unreturned. A turn's driven tab is not known when an entry arrives (the entry may
 * precede the turn), so the tab is chosen when a result reads the log ({@link pageLogOf}); a
 * result spends only its own tab's entries and counts.
 */
export interface PageLogState {
  /** Oldest first. */
  readonly rows: readonly PageLogRow[];
  /**
   * Per document, the entries no result returned that are gone: the ring dropped them, or their
   * document did not send them. At most {@link PAGE_LOG_RING} documents, the one counted longest
   * ago forgotten first.
   */
  readonly dropped: readonly PageLogDrop[];
  /**
   * The clients results returned the log for, one per tab (the newest), at most
   * {@link PAGE_LOG_RING}: a tab none of them reads has not had a log yet.
   */
  readonly returned: readonly PageLogReader[];
}

/** Whether the document `source` is one of the tab a result that drove `reader` reads. */
function readBy(source: PageLogSource, reader: PageLogReader): boolean {
  return (
    source.clientId === reader.clientId ||
    (reader.tabId !== undefined && source.tabId === reader.tabId)
  );
}

/** `drops` with `count` more of the document `source`. */
function droppedFrom(
  drops: readonly PageLogDrop[],
  source: PageLogSource,
  count: number,
): readonly PageLogDrop[] {
  if (count === 0) return drops;
  const kept = drops.find(
    (drop) => drop.clientId === source.clientId && drop.tabId === source.tabId,
  );
  const row: PageLogDrop = Object.freeze({
    clientId: source.clientId,
    ...(source.tabId === undefined ? {} : { tabId: source.tabId }),
    count: (kept?.count ?? 0) + count,
  });
  return [...drops.filter((drop) => drop !== kept), row].slice(-PAGE_LOG_RING);
}

function sourceOf(clientId: string, tabId: string | undefined): PageLogSource {
  return { clientId, ...(tabId === undefined ? {} : { tabId }) };
}

/**
 * `log` with `entries` of the document `source` appended and `lost` more of its entries counted:
 * every row is unreturned, so one the ring drops is counted for its own document.
 */
function loggedFrom(
  log: PageLogState,
  source: PageLogSource,
  entries: readonly AppLogEntryV1[],
  lost: number,
): PageLogState {
  const rows = [
    ...log.rows,
    ...entries.map((entry): PageLogRow => Object.freeze({ ...source, entry })),
  ];
  const over = Math.max(0, rows.length - PAGE_LOG_RING);
  let dropped = droppedFrom(log.dropped, source, lost);
  for (const row of rows.slice(0, over)) dropped = droppedFrom(dropped, row, 1);
  return Object.freeze({ ...log, rows: rows.slice(over), dropped });
}

export function initialRenderEvidenceState(): RenderEvidenceState {
  return Object.freeze({
    subscribed: new Set<string>(),
    late: new Set<string>(),
    serving: [],
    holds: [],
    superseded: [],
    renderReports: [],
    log: Object.freeze({ rows: [], dropped: [], returned: [] }),
  });
}

function ring<T>(rows: readonly T[], row: T): readonly T[] {
  return [...rows, row].slice(-SERVING_RING);
}

function newestServing(state: RenderEvidenceState, acceptedRecordId: string) {
  return state.serving.filter((row) => row.acceptedRecordId === acceptedRecordId).at(-1);
}

/** One event's effect on a conversation's record; see the module header. */
export function stepRenderEvidence(
  state: RenderEvidenceState,
  event: RenderEvidenceEvent,
): RenderEvidenceState {
  switch (event.kind) {
    case "serving": {
      const row = Object.freeze({ acceptedRecordId: event.acceptedRecordId, cursor: event.cursor });
      return { ...state, serving: ring(state.serving, row) };
    }
    case "delivery-held": {
      // A hold is the record's when nothing served it, or when it refuses the cursor it was
      // served under (C5): a later `serving` of the same record then supersedes it.
      const served = newestServing(state, event.acceptedRecordId);
      const refused = event.refusedPromotion;
      if (served !== undefined && (refused === undefined || !sameCursor(refused, served.cursor)))
        return state;
      const row: HoldRow = Object.freeze({
        acceptedRecordId: event.acceptedRecordId,
        // The result schema admits only a diagnostic code: an uncoded hold (an error's own
        // `code`, such as `ENOENT`) reads as KST_PROMOTION_STATE_FAILED and keeps its code in its message, as
        // `projectBrowserBootHoldV1` does.
        code: DIAGNOSTIC_CODE.test(event.code) ? event.code : "KST_PROMOTION_STATE_FAILED",
        message:
          boundedReportText(
            DIAGNOSTIC_CODE.test(event.code) ? event.message : `${event.code}: ${event.message}`,
            MESSAGE_LIMIT,
          ) ?? "",
        ...(refused === undefined ? {} : { refusedPromotion: refused }),
      });
      const others = state.holds.filter((kept) => kept.acceptedRecordId !== row.acceptedRecordId);
      return { ...state, holds: ring(others, row) };
    }
    case "superseded":
      return state.superseded.includes(event.acceptedRecordId)
        ? state
        : { ...state, superseded: ring(state.superseded, event.acceptedRecordId) };
    case "render-report": {
      // One row per client: a report for an older cursor than its row's is late and dropped; any
      // other replaces the row and moves it to the newest end. Only a client a conversation wants
      // a report from reaches it (the gateway and `HelmSessionSet.renderReport`), so a full ring
      // drops its oldest row. A report ends the client's late mark. Its `serverCaught` errors
      // that count are the event log's too: the gateway attaches them to one report only, and a
      // replacement reports before it subscribes, so they are not gated on subscription.
      const kept = state.renderReports.find((row) => row.clientId === event.clientId);
      if (kept !== undefined && cursorBefore(event.report.cursor, kept.cursor)) return state;
      // A client reports a cursor twice (`held`, then `installed`): the row keeps what the
      // gateway attached to the first, and the log has it already.
      const carried =
        event.report.serverCaught === undefined &&
        kept?.serverCaught !== undefined &&
        sameCursor(kept.cursor, event.report.cursor)
          ? kept.serverCaught
          : undefined;
      const row: RenderReportRow = Object.freeze({
        ...event.report,
        ...(carried === undefined ? {} : { serverCaught: carried }),
        clientId: event.clientId,
      });
      const rows = [...state.renderReports.filter((other) => other !== kept), row];
      const late = new Set(state.late);
      late.delete(event.clientId);
      const caught = (event.report.serverCaught ?? []).flatMap(
        (report) => pageFailureEntry(report) ?? [],
      );
      return {
        ...state,
        renderReports: rows.slice(-RENDER_REPORT_RING),
        late,
        ...(caught.length === 0
          ? {}
          : { log: loggedFrom(state.log, sourceOf(event.clientId, event.tabId), caught, 0) }),
      };
    }
    case "subscribers":
      return {
        ...state,
        subscribed: new Set(event.clientIds),
        late: new Set([...state.late].filter((id) => event.clientIds.has(id))),
      };
    case "late":
      return { ...state, late: new Set([...state.late, ...event.clientIds]) };
    case "log": {
      // Only a document subscribed to the conversation is heard, as for a render report.
      if (!state.subscribed.has(event.clientId)) return state;
      const lost = event.dropped ?? 0;
      if (event.entries.length === 0 && lost === 0) return state;
      const source = sourceOf(event.clientId, event.tabId);
      return { ...state, log: loggedFrom(state.log, source, event.entries, lost) };
    }
    case "log-returned": {
      const { driven } = event;
      const log = state.log;
      return {
        ...state,
        log: Object.freeze({
          rows: log.rows.filter((row) => !readBy(row, driven)),
          dropped: log.dropped.filter((drop) => !readBy(drop, driven)),
          returned: [
            ...log.returned.filter((reader) => !readBy(reader, driven)),
            Object.freeze({
              clientId: driven.clientId,
              ...(driven.tabId === undefined ? {} : { tabId: driven.tabId }),
            }),
          ].slice(-PAGE_LOG_RING),
        }),
      };
    }
  }
}

// ─── The event log ───────────────────────────────────────────────────────────────────────────

/**
 * The log's `page-failure` entry for a diagnostic a page posted, when {@link pageFailureOf} counts
 * it, with its source site `location` when known.
 */
export function pageFailureEntry(report: PageReport, location?: string): AppLogEntryV1 | undefined {
  const failure = pageFailureOf(report);
  if (failure === undefined) return undefined;
  return Object.freeze({
    kind: "page-failure",
    code: failure.code,
    ...(failure.cause === undefined ? {} : { cause: failure.cause }),
    ...(failure.component === undefined ? {} : { component: failure.component }),
    ...(location === undefined ? {} : { location }),
    ...(failure.message === undefined ? {} : { text: failure.message }),
    ...(failure.fault === undefined ? {} : { fault: failure.fault }),
  });
}

/** A page's token in what the log quotes of a release report: its `reason`. */
const LOG_TOKEN = /^[a-z0-9][a-z0-9-]{0,63}$/u;

/**
 * A source site as the gateway writes one: a module path, then `:line` or `:first-last`. A page can
 * post its own `location` param, so anything else is junk.
 */
const SOURCE_SITE = new RegExp(
  String.raw`^${MODULE_PATH_PATTERN}:[1-9][0-9]{0,8}(?:-[1-9][0-9]{0,8})?$`,
  "u",
);

/**
 * The log's entry for a diagnostic a document posted, as the gateway's `browser-diagnostic`
 * activity event carries it. A diagnostic {@link pageFailureOf} counts is a `page-failure`, as is
 * a slotted failure whose cause is Karst's preview lock, under the lock's own code with its `user`
 * fault (`retry-after`), so the result's guide names it and says to retry. The
 * gateway appends the authored location to the message (` at path:line`, also in
 * `params.location`); the entry's text leaves it out and carries it as `location`, which a chat
 * without the project target is not shown. Any other diagnostic with a cause message or detail is
 * an `error` whose text is its code, its message and that cause (`CODE: message: cause`): the page
 * leaves out an uncaught error a diagnostic posted just before reports, so without it a halted page
 * (KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER, no authored owner) would log nothing, and a detail
 * alone may be only an id (an update refusal's activation id) that says nothing of the failure.
 * Each entry of an event the page marked `preview` (an unsaved preview step's) has `preview: true`.
 */
export function diagnosticLogEntry(event: {
  readonly fault: "user" | "system";
  readonly params: Readonly<Record<string, unknown>>;
  readonly diagnostic: {
    readonly code: string;
    readonly message: string;
    readonly repair?: { readonly id: string };
  };
  readonly preview?: true;
}): AppLogEntryV1 | undefined {
  const { code, message, repair } = event.diagnostic;
  const { location, causeMessage, detail } = event.params;
  const mark = event.preview === true ? { preview: true as const } : {};
  const suffix = typeof location === "string" ? ` at ${location}` : "";
  const said =
    suffix !== "" && message.endsWith(suffix) ? message.slice(0, -suffix.length) : message;
  const failure = pageFailureEntry(
    {
      code,
      fault: event.fault,
      ...(repair === undefined ? {} : { repairId: repair.id }),
      params: event.params,
      message: said,
    },
    typeof location === "string" && location.length <= COMPONENT_LIMIT && SOURCE_SITE.test(location)
      ? location
      : undefined,
  );
  if (failure !== undefined)
    return event.preview === true ? Object.freeze({ ...failure, ...mark }) : failure;
  const lock = previewLockFailureOf({ code, params: event.params, message: said });
  if (lock !== undefined)
    return Object.freeze({
      kind: "page-failure",
      code: lock.code,
      component: lock.component!,
      ...(lock.message === undefined ? {} : { text: lock.message }),
      fault: "user",
      ...mark,
    });
  // The cause: the first of the two that bounds to some text, and the text it was thrown with.
  let raw = "";
  let cause: string | undefined;
  for (const value of [causeMessage, detail]) {
    if (typeof value !== "string") continue;
    cause = boundedReportText(value, PROJECT_PAGE_EVENT_TEXT_MAX);
    if (cause !== undefined) {
      raw = value;
      break;
    }
  }
  if (cause === undefined) return undefined;
  const uncoded = said.startsWith(`${code}: `) ? said.slice(code.length + 2) : said;
  // A message that already says its cause as thrown (a stop's ends with it) is not followed by it
  // again; the bound rewords and cuts the cause, so the thrown text is compared.
  const text = uncoded.includes(raw) ? `${code}: ${uncoded}` : `${code}: ${uncoded}: ${cause}`;
  return Object.freeze({
    kind: "error",
    text: boundedReportText(text, PROJECT_PAGE_EVENT_TEXT_MAX)!,
    ...mark,
  });
}

/**
 * The log's entry for what a document did with a release, as the gateway's `browser-client-state`
 * activity event carries it: `installed`, `held` (it kept its previous one) or `reloading`, with
 * `preview: true` for a reload a stop during an unsaved preview step caused.
 */
export function releaseLogEntry(event: {
  readonly outcome: "installed" | "held" | "reloading";
  readonly reason?: string;
  readonly preview?: true;
}): AppLogEntryV1 {
  return Object.freeze({
    kind: "release",
    state: event.outcome,
    ...(event.reason !== undefined && LOG_TOKEN.test(event.reason) ? { reason: event.reason } : {}),
    ...(event.preview === true ? { preview: true as const } : {}),
  });
}

/** What a result reads of the log. */
export interface PageLogRead {
  /** The driven tab's entries no result returned, oldest first. */
  readonly entries: readonly AppLogEntryV1[];
  /** How many of the driven tab's entries are gone unreturned ({@link PageLogState.dropped}). */
  readonly dropped: number;
  /** No result returned this tab's log before: it starts where the conversation's agent started. */
  readonly first: boolean;
}

/**
 * The log for a result that drove the tab `driven.tabId`: the entries no result returned from that
 * tab's documents (a document the tab reloaded into is another client of the same tab), or from
 * the document `driven.clientId` alone when its carrier named no tab, with how many of theirs are
 * gone. Entries from before the turn began are included: the log runs from result to result, not
 * from turn to turn. The caller steps `log-returned` with `driven` when it returns what it read.
 */
export function pageLogOf(state: RenderEvidenceState, driven: PageLogReader): PageLogRead {
  const { rows, dropped, returned } = state.log;
  return Object.freeze({
    entries: Object.freeze(rows.filter((row) => readBy(row, driven)).map((row) => row.entry)),
    dropped: dropped.reduce((sum, drop) => (readBy(drop, driven) ? sum + drop.count : sum), 0),
    first: !returned.some((reader) => readBy(reader, driven)),
  });
}

// ─── The answer ──────────────────────────────────────────────────────────────────────────────

/** A save's question: its accepted record and the project paths it wrote. */
export interface RenderEvidenceRequestV1 {
  /** `savedBasis.snapshot.accepted.acceptedRecordId` of the saved result. */
  readonly acceptedRecordId: string;
  /**
   * The paths the answer counts. Authoring asks with the saved paths that declare a component in
   * the saved revision (`acceptedComponentPaths`), empty when none does; a page shows no other.
   */
  readonly paths: readonly string[];
  /** `false` (a recovery): answer from what the record holds, without waiting. */
  readonly wait?: boolean;
}

export interface RenderEvidenceInput {
  readonly record: RenderEvidenceState;
  readonly request: RenderEvidenceRequestV1;
  /** The clients on the gateway's feed when the wait started. */
  readonly feed: ReadonlySet<string>;
  /** The rows to read; the record's by default. A wait passes every row it saw, so none is lost. */
  readonly reports?: readonly RenderReportRow[];
  /** The cap passed or the wait ended: a counted page with no report reads `no-report`. */
  readonly final: boolean;
}

export interface RenderEvidenceAnswer {
  /** Undefined while a counted page is still to report and the answer is not final. */
  readonly rendered: SourceTargetRenderedV1 | undefined;
  /** The counted pages with no report at the save's cursor. */
  readonly unreported: readonly string[];
}

interface Page {
  route?: string;
  update: SourceTargetRenderedPageV1["update"];
  shows: string[];
  loading?: number;
  failures: SourceTargetPageFailureV1[];
}

interface Draft {
  outcome: SourceTargetRenderedV1["outcome"];
  reason?: SourceTargetRenderedV1["reason"];
  held?: SourceTargetRenderedV1["held"];
  pages?: Page[];
  notShown?: string[];
  serverFailures?: SourceTargetServerFailureV1[];
  observe?: { routes: string[] };
}

type Omitted = { -readonly [K in keyof NonNullable<SourceTargetRenderedV1["omitted"]>]?: number };

function pageOf(row: RenderReportRow, paths: readonly string[]): Page {
  const held = row.state === "held";
  const modules = new Set(row.modules);
  const diagnostics = [...row.diagnostics, ...(row.serverCaught ?? [])];
  return {
    ...(row.page === undefined ? {} : { route: row.page }),
    update: held ? "kept-previous" : row.reloadedFrom === undefined ? "in-place" : "reloaded",
    // A held page still runs the previous release: what it mounts is not this save's.
    shows: held ? [] : paths.filter((path) => modules.has(path)),
    ...(row.loading > 0 ? { loading: row.loading } : {}),
    // Counted failures first, then the preview lock's: the bounds cut from the end.
    failures: [
      ...diagnostics.flatMap((diagnostic) => pageFailureOf(diagnostic) ?? []),
      ...diagnostics.flatMap((diagnostic) => previewLockFailureOf(diagnostic) ?? []),
    ],
  };
}

/** A page that lists a failure or kept the previous release: listed first, cut last. */
const failing = (page: Page) => page.failures.length > 0 || page.update === "kept-previous";
/** A page that fails the save: one a preview lock refused alone does not. */
const failed = (page: Page) =>
  page.update === "kept-previous" || page.failures.some((failure) => !lockFailure(failure));
/** A page a preview lock refused a component of: it shows nothing of the save. */
const locked = (page: Page) => page.failures.some(lockFailure);

/**
 * The evidence for one save (design §4.2, §4.5), in order: a record a newer one took the place of
 * before delivery is `superseded`; a hold, or no `serving` row for the record, is `not-served`;
 * another record served since is `superseded`; no counted page is `no-page`. A counted page is
 * subscribed, on the feed and not late; it answers with its report at the record's newest cursor,
 * or with the reports of the documents that replaced it there (each a page of its own). `failed`
 * when a page kept the previous release or reported a counted failure; `not-observed`, `timeout`
 * when a page did not report; `not-observed`, `no-component` when the request counts no path;
 * `shown` when the pages with no call in flight show every path, `partly-shown` some; else
 * `not-observed`: `tracking-off` when a page tracks nothing, `still-loading` when a path shows only
 * on pages with calls in flight, else `not-shown`. `notShown` lists every path not shown. A report
 * from any other client is never read.
 */
export function renderEvidenceOf(input: RenderEvidenceInput): RenderEvidenceAnswer {
  const { record, request } = input;
  const settled = (field: Draft, unreported: readonly string[] = []): RenderEvidenceAnswer => ({
    rendered: fitted(field, {}),
    unreported,
  });
  if (record.superseded.includes(request.acceptedRecordId))
    return settled({ outcome: "not-observed", reason: "superseded" });
  const served = newestServing(record, request.acceptedRecordId);
  const hold = record.holds.find((row) => row.acceptedRecordId === request.acceptedRecordId);
  if (
    hold !== undefined &&
    (served === undefined ||
      (hold.refusedPromotion !== undefined && sameCursor(hold.refusedPromotion, served.cursor)))
  )
    return settled({
      outcome: "not-observed",
      reason: "not-served",
      held: { code: hold.code, message: hold.message },
    });
  if (served === undefined) return settled({ outcome: "not-observed", reason: "not-served" });
  if (record.serving.at(-1) !== served)
    return settled({ outcome: "not-observed", reason: "superseded" });
  const counted = [...record.subscribed].filter((id) => input.feed.has(id) && !record.late.has(id));
  if (counted.length === 0) return settled({ outcome: "not-observed", reason: "no-page" });

  const reports = (input.reports ?? record.renderReports).filter((row) =>
    sameCursor(row.cursor, served.cursor),
  );
  const answering = new Set<RenderReportRow>();
  const unreported: string[] = [];
  for (const id of counted) {
    const own = reports.filter((row) => row.clientId === id || row.reloadedFrom === id);
    if (own.length === 0) unreported.push(id);
    for (const row of own) answering.add(row);
  }
  if (unreported.length > 0 && !input.final && request.wait !== false)
    return { rendered: undefined, unreported };

  const paths = [...new Set(request.paths)];
  const pages = [
    ...[...answering].map((row) => pageOf(row, paths)),
    ...unreported.map((): Page => ({ update: "no-report", shows: [], failures: [] })),
  ];
  // Only a page with no call in flight and no component the preview lock refused counts as having
  // shown a path.
  const shown = new Set(
    pages.flatMap((page) => (page.loading === undefined && !locked(page) ? page.shows : [])),
  );
  const lockedOnly = pages.some(
    (page) => locked(page) && page.shows.some((path) => !shown.has(path)),
  );
  const loadingOnly = pages.some((page) => page.shows.some((path) => !shown.has(path)));
  const field: Draft = {
    outcome: "not-observed",
    // Failed pages first, then those only the preview lock refused: the bounds cut from the end.
    pages: [
      ...pages.filter(failed),
      ...pages.filter((page) => failing(page) && !failed(page)),
      ...pages.filter((page) => !failing(page)),
    ],
    notShown: paths.filter((path) => !shown.has(path)),
  };
  if (pages.some(failed)) field.outcome = "failed";
  else if (unreported.length > 0) field.reason = "timeout";
  else if (paths.length === 0) field.reason = "no-component";
  else if (paths.every((path) => shown.has(path))) field.outcome = "shown";
  else if (shown.size > 0) field.outcome = "partly-shown";
  else if ([...answering].some((row) => row.modules === undefined)) field.reason = "tracking-off";
  else if (lockedOnly) field.reason = "preview-lock";
  else if (loadingOnly) field.reason = "still-loading";
  else field.reason = "not-shown";
  return settled(field, unreported);
}

/**
 * `rendered` with the server failures recorded during the call (R7) added: any fails it, though a
 * save that was not served keeps its reason and `held` with the failures listed. Each row is its
 * `entry` and its `text` cleaned and cut to 240 characters as report text is. Fitted again from
 * the counts `rendered.omitted` already holds, so they add up and the bounds hold.
 */
export function withServerFailures(
  rendered: SourceTargetRenderedV1,
  rows: readonly SourceTargetServerFailureV1[],
): SourceTargetRenderedV1 {
  if (rows.length === 0) return rendered;
  const { field, omitted } = redrafted(rendered);
  field.serverFailures = [
    ...(field.serverFailures ?? []),
    ...rows.map(({ entry, text }) => ({
      entry,
      text: boundedReportText(text, MESSAGE_LIMIT) ?? "",
    })),
  ];
  if (field.reason !== "not-served") {
    field.outcome = "failed";
    delete field.reason;
  }
  // A failed answer hints at nothing, and a `not-served` one never did.
  delete field.observe;
  return fitted(field, omitted);
}

/**
 * Whether observing could show more of the save: the pages showed some of its paths
 * (`partly-shown`) or none (`not-shown`). Not `no-page`: with no counted page no tab can observe.
 */
export function observeHinted(rendered: SourceTargetRenderedV1): boolean {
  return (
    rendered.outcome === "partly-shown" ||
    (rendered.outcome === "not-observed" && rendered.reason === "not-shown")
  );
}

/**
 * `rendered` with `observe` naming the first {@link OBSERVE_ROUTES_MAX} of `routes`, distinct,
 * fitted again: routes the bound leaves no room for are cut first, and `observe` stays.
 */
export function withObserve(
  rendered: SourceTargetRenderedV1,
  routes: readonly string[],
): SourceTargetRenderedV1 {
  const { field, omitted } = redrafted(rendered);
  field.observe = { routes: [...new Set(routes)].slice(0, OBSERVE_ROUTES_MAX) };
  return fitted(field, omitted);
}

/**
 * `rendered` as a draft to change and fit again, with the counts its `omitted` holds, so a second
 * fit adds to the first's.
 */
function redrafted(rendered: SourceTargetRenderedV1): { field: Draft; omitted: Omitted } {
  const { pages, notShown, serverFailures, observe, omitted = {}, ...head } = rendered;
  return {
    field: {
      ...head,
      ...(pages === undefined
        ? {}
        : {
            pages: pages.map((page) => ({
              ...page,
              shows: [...page.shows],
              failures: [...page.failures],
            })),
          }),
      ...(notShown === undefined ? {} : { notShown: [...notShown] }),
      ...(serverFailures === undefined ? {} : { serverFailures: [...serverFailures] }),
      ...(observe === undefined ? {} : { observe: { routes: [...observe.routes] } }),
    },
    omitted: { ...omitted },
  };
}

/**
 * The field within its bounds (§2): at most 4 pages, 4 failures per page, 4 server failures and 8
 * `notShown` paths, then at most {@link RENDERED_MAX_BYTES}, cutting in order `observe.routes`
 * from the end, `notShown`, pages with
 * no failure from the end, the `shows` of the others, failures past each page's first, server
 * failures, then pages from the end: a page's last failure goes only when nothing else is left. `outcome`, `reason`, `held`, `observe` itself and a page's `route` and
 * `update` are never cut; `omitted` counts what was, from `omitted` on, `observe.routes` aside.
 */
function fitted(field: Draft, omitted: Omitted): SourceTargetRenderedV1 {
  const cut = (key: keyof Omitted, count = 1) => {
    if (count > 0) omitted[key] = (omitted[key] ?? 0) + count;
  };
  const bound = <T>(list: T[] | undefined, max: number, key: keyof Omitted) => {
    if (list === undefined) return;
    cut(key, list.length - max);
    list.splice(max);
  };
  for (const page of field.pages?.splice(PAGES_MAX) ?? []) {
    cut("pages");
    cut("failures", page.failures.length);
  }
  for (const page of field.pages ?? []) bound(page.failures, FAILURES_MAX, "failures");
  bound(field.serverFailures, SERVER_FAILURES_MAX, "serverFailures");
  bound(field.notShown, NOT_SHOWN_MAX, "notShown");
  const output = (): SourceTargetRenderedV1 => {
    const { pages, notShown, serverFailures, ...head } = field;
    return {
      ...head,
      ...(pages === undefined || pages.length === 0 ? {} : { pages }),
      ...(notShown === undefined || notShown.length === 0 ? {} : { notShown }),
      ...(serverFailures === undefined || serverFailures.length === 0 ? {} : { serverFailures }),
      ...(Object.keys(omitted).length === 0 ? {} : { omitted: { ...omitted } }),
    };
  };
  const removePage = (page: Page) => {
    field.pages!.splice(field.pages!.lastIndexOf(page), 1);
    cut("pages");
    cut("failures", page.failures.length);
  };
  for (let fit = output(); ; fit = output()) {
    if (UTF8.encode(JSON.stringify(fit)).byteLength <= RENDERED_MAX_BYTES)
      return Object.freeze(fit);
    const { pages = [], notShown = [], serverFailures: servers = [] } = field;
    const clean = pages.filter((page) => !failing(page)).at(-1);
    const showing = pages.filter((page) => page.shows.length > 0).at(-1);
    const crowded = pages.filter((page) => page.failures.length > 1).at(-1);
    // A hint, not evidence: its routes go first, uncounted as the cap at 4 is.
    if ((field.observe?.routes.length ?? 0) > 0) field.observe!.routes.pop();
    else if (notShown.length > 0) {
      notShown.pop();
      cut("notShown");
    } else if (clean !== undefined) removePage(clean);
    else if (showing !== undefined) {
      showing.shows.pop();
      cut("shows");
    } else if (crowded !== undefined) {
      crowded.failures.pop();
      cut("failures");
    } else if (servers.length > 0) {
      servers.pop();
      cut("serverFailures");
    } else if (pages.length > 0) removePage(pages.at(-1)!);
    else return Object.freeze(fit);
  }
}
