/**
 * The code the service process exited with. The service process's CLI reports a refusal as its final stderr line, which starts with
 * the code (`reportProjectError`: "KST_PROJECT_HOST_OPERATION_FAILED: ... [fault=... repair=... params=...]"). Only that
 * final non-empty line counts: an earlier coded line was not the refusal the service process exited on. Undefined
 * when the final line is not coded.
 */
export function lastCodedStderrCode(stderr) {
  const last = finalLine(stderr);
  return last === undefined ? undefined : /^(KST_[A-Z0-9_]+):/.exec(last)?.[1];
}

/**
 * A final stderr line for an `import()` whose module graph could not be fetched: Chrome's "Failed to
 * fetch dynamically imported module" or Firefox's "error loading dynamically imported module". The
 * browser's TypeError carries no code or other field that names this cause, so its message is
 * matched, and only on the final stderr line, in the two refusals it ends a start with: the bin
 * boundary's KST_PROJECT_HOST_OPERATION_FAILED (`renderBinFailure`, cli `bin.ts`) for the service
 * process's own modules, and KST_RUNTIME_OPERATION_FAILED `authoring-worker` (`serving-thread.ts`)
 * for the authoring Worker's entry, whose import error crosses the guest wire as EIO with the
 * browser's text (`wire/error.ts`).
 */
const MODULE_FETCH = "(?:Failed to fetch|error loading) dynamically imported module: ";
const MODULE_FETCH_FAILURES = [
  new RegExp(
    `^KST_PROJECT_HOST_OPERATION_FAILED: project foundation failed at the bin boundary: ${MODULE_FETCH}`,
    "u",
  ),
  new RegExp(
    `^KST_RUNTIME_OPERATION_FAILED: project runtime operation failed \\(authoring-worker\\): the authoring Worker failed: EIO: i/o error \\(TypeError: ${MODULE_FETCH}`,
    "u",
  ),
];

/** Whether the service process exited on a module it or its authoring Worker could not fetch (`MODULE_FETCH_FAILURES`). */
export function failedModuleFetch(stderr) {
  const last = finalLine(stderr);
  return last !== undefined && MODULE_FETCH_FAILURES.some((pattern) => pattern.test(last));
}

function finalLine(stderr) {
  if (typeof stderr !== "string") return undefined;
  return stderr
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .findLast((line) => line.trim() !== "");
}
