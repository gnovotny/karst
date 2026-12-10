// The karstbox page's own refusals (diagnostics.md KST_BROWSER_FEATURE_MISSING–KST_BROWSER_RUNTIME_STOPPED, and KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `reset-failed`,
// `starter-unoffered` and `starter-record-unreadable`),
// shaped like the guest's coded diagnostics: code, fault, message and typed repair.

function diagnostic(code, fault, message, repairId, params) {
  return Object.freeze({
    code,
    fault,
    message: `${code}: ${message}`,
    repair: Object.freeze({ id: repairId, params: Object.freeze({ ...params }) }),
  });
}

/** Closed KST_BROWSER_FEATURE_MISSING features, in the order the support check tests them. */
export const SUPPORT_FEATURES = Object.freeze([
  "cross-origin-isolation",
  "shared-array-buffer",
  "service-worker",
  "opfs-sync-access-handle",
  "storage-quota",
]);

const FEATURE_TEXT = Object.freeze({
  "cross-origin-isolation": "this page is not cross-origin isolated",
  "shared-array-buffer": "SharedArrayBuffer is unavailable",
  "service-worker": "Service Workers are unavailable",
  "opfs-sync-access-handle": "browser file storage is unavailable or blocked",
  "storage-quota": "browser storage has too little free space for the first session",
});

/** KST_BROWSER_FEATURE_MISSING: the support check failed on `feature`. */
export function supportRefusal(feature) {
  if (!SUPPORT_FEATURES.includes(feature))
    throw new TypeError(`unknown support feature ${feature}`);
  const repair =
    feature === "storage-quota"
      ? "free browser storage"
      : feature === "opfs-sync-access-handle"
        ? "open a regular browser window with site storage enabled"
        : "use a current Chrome or Firefox";
  return diagnostic(
    "KST_BROWSER_FEATURE_MISSING",
    "user",
    `Browser support check failed (${feature}): ${FEATURE_TEXT[feature]}; ${repair}`,
    "use-supported-browser",
    { feature },
  );
}

/** KST_BROWSER_RUNTIME_IN_OTHER_TAB: another tab holds the runtime. */
export function otherTabRefusal() {
  return diagnostic(
    "KST_BROWSER_RUNTIME_IN_OTHER_TAB",
    "user",
    "Karst is already running in another tab; close it, or use this tab instead",
    "use-karstbox-tab",
    { component: "karstbox-page" },
  );
}

/** Closed KST_BROWSER_RUNTIME_STOPPED reasons: why the page stopped the runtime and does not restart it by itself. */
export const STOPPED_REASONS = Object.freeze([
  "repeated-exit",
  "restart-failed",
  "teardown-failed",
  "site-updated",
]);

const STOPPED_TEXT = Object.freeze({
  "repeated-exit":
    "the browser runtime stopped after a second unexpected exit within 10 minutes; restart it, or export the project and reset",
  "restart-failed":
    "the browser runtime exited and its automatic restart failed; restart it, or export the project and reset",
  "teardown-failed":
    "the browser runtime could not be closed; reload the page to restart it, or export the project",
  "site-updated":
    "the site was updated and no longer serves the files this page's runtime loads; reload the page to restart it on the update",
});

/** KST_BROWSER_RUNTIME_STOPPED: the runtime stopped and is not restarted automatically, for `reason`. */
export function stoppedRefusal(reason) {
  if (!STOPPED_REASONS.includes(reason)) throw new TypeError(`unknown stopped reason ${reason}`);
  return diagnostic(
    "KST_BROWSER_RUNTIME_STOPPED",
    "user",
    STOPPED_TEXT[reason],
    "restart-browser-runtime",
    {
      component: "karstbox-page",
      reason,
    },
  );
}

/** KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID `page-view-unavailable`: the page could not load or mount its view (`page-view.js`). */
export function pageViewRefusal(cause) {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return diagnostic(
    "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
    "system",
    `browser runtime page-view-unavailable (${detail}); reload the page`,
    "report-system-fault",
    { component: "karstbox-page", reason: "page-view-unavailable" },
  );
}

/** KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `<reason>` of a page store operation that failed at `step`. */
function storeOperationFailure(reason, step, cause) {
  const detail = cause instanceof Error ? cause.message : String(cause);
  const params = { component: "browser-runtime-supervisor", reason };
  return Object.assign(
    new Error(
      `KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor ${reason} (${step}: ${detail})`,
      { cause },
    ),
    {
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      fault: "system",
      params: Object.freeze(params),
      repair: Object.freeze({ id: "report-system-fault", params: Object.freeze(params) }),
    },
  );
}

/** KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `reset-failed`: Reset could not delete one of the project's stores. Nothing restarts. */
export function resetFailure(step, cause) {
  return storeOperationFailure("reset-failed", step, cause);
}

/** KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `backup-failed`: the backup could not read one of the project's stores. Nothing is deleted. */
export function backupFailure(step, cause) {
  return storeOperationFailure("backup-failed", step, cause);
}

/**
 * KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `starter-unoffered` (the project record names a starter this image does not offer) or
 * `starter-record-unreadable` (the record cannot be read or is not a record): nothing starts, and
 * Reset is the way on.
 */
export function starterRefusal(reason, detail, cause) {
  const params = { component: "browser-runtime-supervisor", reason };
  return Object.assign(
    new Error(
      `KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor ${reason} (${detail})`,
      { cause },
    ),
    {
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      fault: "system",
      params: Object.freeze(params),
      repair: Object.freeze({ id: "report-system-fault", params: Object.freeze(params) }),
    },
  );
}

/** A coded error (a `KST_` code) from the stores' own writers, e.g. KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT or KST_BROWSER_RUNTIME_DATABASE_LOCKED lock-unavailable. */
export function storeBusy(code, component) {
  const params = { component, reason: "lock-unavailable" };
  const store =
    component === "accepted-history"
      ? "browser accepted-history"
      : component === "browser-sqlite"
        ? "browser SQLite"
        : component === "browser-accounts"
          ? "browser account store"
          : "browser PGlite";
  return Object.assign(
    new Error(`${code}: ${store} lock-unavailable (a runtime still holds the store)`),
    {
      code,
      fault: "system",
      params: Object.freeze(params),
      repair: Object.freeze({ id: "report-system-fault", params: Object.freeze(params) }),
    },
  );
}

const CODE = /^KST_[A-Z0-9_]+$/u;

/** The last line of `text` that starts with a Karst diagnostic code (the service process's `reportProjectError` line), if any. */
function lastCodedLine(text, code) {
  if (typeof text !== "string") return undefined;
  return text
    .split("\n")
    .map((line) => line.replace(/\r$/u, "").trim())
    .findLast((line) => line.startsWith(`${code}:`) || line.startsWith(`${code} `));
}

/** A `reportProjectError` line's suffix: `[fault=<fault> repair=<id> params=<JSON>]`. */
const REPAIR_SUFFIX = / \[fault=(user|system) repair=([^\s\]]+) params=(\{.*\})\]$/u;

/**
 * A coded line (`KST_…: …`) as `{ code, message, fault?, repair? }`: the service process's
 * `reportProjectError` line ends in its fault, repair id and params, which the launcher reads to
 * class the failure. The whole line stays the message. Undefined for a line without a code.
 */
export function parseCodedLine(line) {
  const code = /^(KST_[A-Z0-9_]+):/u.exec(line)?.[1];
  if (code === undefined) return undefined;
  const suffix = REPAIR_SUFFIX.exec(line);
  let params;
  try {
    params = suffix === null ? undefined : JSON.parse(suffix[3]);
  } catch {
    params = undefined;
  }
  if (params === null || typeof params !== "object" || Array.isArray(params))
    return Object.freeze({ code, message: line });
  return Object.freeze({
    code,
    message: line,
    fault: suffix[1],
    repair: Object.freeze({ id: suffix[2], params: Object.freeze(params) }),
  });
}

/**
 * The page's view of a thrown error: `{ code, message, fault?, repair? }`. A service process that
 * exited with a coded refusal (the supervisor's KST_BROWSER_RUNTIME_SUPERVISOR_FAILED
 * `process-exit` whose cause carries the service process's code) shows the service process's code
 * and its stderr line; any other coded error shows its own code and repair; an uncoded one is
 * KST_BROWSER_RUNTIME_SUPERVISOR_FAILED.
 */
export function diagnosticOf(error, stderr = "") {
  const inner = error?.cause?.code;
  if (typeof inner === "string" && CODE.test(inner)) {
    const line = lastCodedLine(stderr, inner);
    return line === undefined
      ? Object.freeze({
          code: inner,
          message: `${inner}: the service process exited (${error.message})`,
        })
      : (parseCodedLine(line) ?? Object.freeze({ code: inner, message: line }));
  }
  if (typeof error?.code === "string" && CODE.test(error.code)) {
    // An uncoded cause (a failed fetch, a Worker error) is the only account of what went wrong.
    const cause = error.cause === undefined ? "" : ` (${String(error.cause)})`;
    return Object.freeze({
      code: error.code,
      message: `${error.message}${cause}`,
      ...(error.fault === "user" || error.fault === "system" ? { fault: error.fault } : {}),
      ...(typeof error.repair?.id === "string" ? { repair: error.repair } : {}),
    });
  }
  return Object.freeze({
    code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
    message: `KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor launch-failed (${error?.message ?? error})`,
  });
}
