/** A refused or failed runtime start: KST_BROWSER_RUNTIME_SUPERVISOR_FAILED with its `reason`. */
export class BrowserRuntimeBootError extends Error {
  constructor(reason: string, cause?: unknown);
  readonly code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED";
  readonly fault: "system";
  readonly params: Readonly<{ component: "browser-runtime-supervisor"; reason: string }>;
  readonly repair: Readonly<{
    id: "report-system-fault";
    params: BrowserRuntimeBootError["params"];
  }>;
}
