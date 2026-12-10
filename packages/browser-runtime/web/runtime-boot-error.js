/** KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: the browser runtime supervisor cannot prove an isolated boot or teardown. */
export class BrowserRuntimeBootError extends Error {
  constructor(reason, cause) {
    super(`KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor ${reason}`, { cause });
    this.name = "BrowserRuntimeBootError";
    this.code = "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED";
    this.fault = "system";
    this.params = Object.freeze({ component: "browser-runtime-supervisor", reason });
    this.repair = Object.freeze({ id: "report-system-fault", params: this.params });
  }
}
