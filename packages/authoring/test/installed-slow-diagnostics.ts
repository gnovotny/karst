const MAX_DIAGNOSTIC_TEXT_BYTES = 32_000;
const MAX_DIAGNOSTIC_ROWS = 80;
const MAX_BROWSER_HTML_CODE_UNITS = 8_000;
const BROWSER_CAPTURE_TIMEOUT_MS = 2_000;

export interface InstalledErrorSummary {
  readonly name: string;
  readonly message: string;
  readonly stack: string | undefined;
}

export interface InstalledBrowserFailureEvidence {
  readonly pageErrors: readonly string[];
  readonly consoleErrors: readonly string[];
  readonly render: {
    readonly url: string | undefined;
    readonly title: string | undefined;
    readonly readyState: string | undefined;
    readonly html: string | undefined;
    readonly expectedSelectors: Readonly<Record<string, boolean>>;
    readonly captureError: InstalledErrorSummary | undefined;
  };
  readonly network: {
    readonly failedRequests: readonly string[];
  };
}

export interface InstalledFailureDiagnostics {
  readonly original: InstalledErrorSummary;
  readonly restoration: InstalledErrorSummary | undefined;
  readonly cleanup: InstalledErrorSummary | undefined;
  readonly compilerReadinessPhaseTrace: readonly string[];
  readonly browser: InstalledBrowserFailureEvidence | undefined;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function summarizeInstalledError(error: unknown): InstalledErrorSummary {
  const value = asError(error);
  return Object.freeze({
    name: value.name,
    message: boundInstalledDiagnosticText(value.message) ?? "",
    stack: value.stack === undefined ? undefined : boundInstalledDiagnosticText(value.stack),
  });
}

export function boundInstalledDiagnosticText(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return boundUtf8(value, MAX_DIAGNOSTIC_TEXT_BYTES);
}

function boundUtf8(value: string, maximumBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maximumBytes) return value;
  const suffix = "…[truncated]";
  if (maximumBytes < Buffer.byteLength(suffix, "utf8")) return "";
  const prefixBudget = maximumBytes - Buffer.byteLength(suffix, "utf8");
  let low = 0;
  let high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidateEnd =
      middle > 0 && /[\uD800-\uDBFF]/u.test(value[middle - 1]!) ? middle - 1 : middle;
    if (Buffer.byteLength(value.slice(0, candidateEnd), "utf8") <= prefixBudget) low = middle;
    else high = middle - 1;
  }
  let end = low;
  if (end > 0 && /[\uD800-\uDBFF]/u.test(value[end - 1]!)) end -= 1;
  while (Buffer.byteLength(value.slice(0, end), "utf8") > prefixBudget) end -= 1;
  return `${value.slice(0, end)}${suffix}`;
}

function boundInstalledDiagnosticRows(values: readonly string[]): readonly string[] {
  let remainingBytes = MAX_DIAGNOSTIC_TEXT_BYTES;
  const rows: string[] = [];
  const tail = values.slice(-MAX_DIAGNOSTIC_ROWS);
  for (let index = tail.length - 1; index >= 0; index -= 1) {
    if (remainingBytes < Buffer.byteLength("…[truncated]", "utf8")) break;
    const row = boundUtf8(tail[index]!, remainingBytes);
    rows.unshift(row);
    remainingBytes -= Buffer.byteLength(row, "utf8");
  }
  return Object.freeze(rows);
}

export function appendInstalledDiagnosticRow(rows: string[], value: string): void {
  rows.push(boundInstalledDiagnosticText(value) ?? "");
  if (rows.length > MAX_DIAGNOSTIC_ROWS) rows.splice(0, rows.length - MAX_DIAGNOSTIC_ROWS);
}

export function installedDiagnosticUrl(value: string): string {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return "[invalid-url]";
  }
}

export function compilerReadinessPhaseTrace(log: string): readonly string[] {
  const scanTail = log.slice(-(MAX_DIAGNOSTIC_TEXT_BYTES * 4));
  const lines = scanTail
    .split(/\r?\n/u)
    .filter((line) =>
      /(?:phase|ready|readiness|compiler|installedChecker|binding|serve|control)/iu.test(line),
    );
  return boundInstalledDiagnosticRows(lines);
}

export async function captureInstalledBrowserFailure(input: {
  readonly page: {
    evaluate<T>(fn: () => T | Promise<T>): Promise<T>;
    evaluate<T, A>(fn: (arg: A) => T | Promise<T>, arg: A): Promise<T>;
  };
  readonly pageErrors: readonly string[];
  readonly consoleErrors: readonly string[];
  readonly failedRequests: readonly string[];
  readonly expectedSelectors?: readonly string[];
}): Promise<InstalledBrowserFailureEvidence> {
  let render: InstalledBrowserFailureEvidence["render"];
  let captureTimeout: NodeJS.Timeout | undefined;
  try {
    const state = await Promise.race([
      input.page.evaluate(
        ({ selectors, maximumHtmlCodeUnits }) => ({
          url: location.href,
          title: document.title,
          readyState: document.readyState,
          html: document.documentElement?.outerHTML.slice(0, maximumHtmlCodeUnits),
          expectedSelectors: Object.fromEntries(
            selectors.map((selector) => [selector, document.querySelector(selector) !== null]),
          ),
        }),
        {
          selectors: (input.expectedSelectors ?? []).slice(-MAX_DIAGNOSTIC_ROWS),
          maximumHtmlCodeUnits: MAX_BROWSER_HTML_CODE_UNITS,
        },
      ),
      new Promise<never>((_resolve, reject) => {
        captureTimeout = setTimeout(
          () => reject(new Error("browser diagnostic capture timed out")),
          BROWSER_CAPTURE_TIMEOUT_MS,
        );
      }),
    ]);
    render = Object.freeze({
      url: boundInstalledDiagnosticText(installedDiagnosticUrl(state.url)),
      title: boundInstalledDiagnosticText(state.title),
      readyState: boundInstalledDiagnosticText(state.readyState),
      html: boundInstalledDiagnosticText(state.html),
      expectedSelectors: Object.freeze(state.expectedSelectors),
      captureError: undefined,
    });
  } catch (error) {
    render = Object.freeze({
      url: undefined,
      title: undefined,
      readyState: undefined,
      html: undefined,
      expectedSelectors: Object.freeze({}),
      captureError: summarizeInstalledError(error),
    });
  } finally {
    if (captureTimeout !== undefined) clearTimeout(captureTimeout);
  }
  return Object.freeze({
    pageErrors: boundInstalledDiagnosticRows(input.pageErrors),
    consoleErrors: boundInstalledDiagnosticRows(input.consoleErrors),
    render,
    network: Object.freeze({
      failedRequests: boundInstalledDiagnosticRows(input.failedRequests),
    }),
  });
}

function priorInstalledFailureDiagnostics(error: Error): InstalledFailureDiagnostics | undefined {
  const value = (error as Error & { readonly diagnostics?: unknown }).diagnostics;
  if (typeof value !== "object" || value === null || !("original" in value)) return undefined;
  return value as InstalledFailureDiagnostics;
}

export function preserveInstalledFailure(
  error: unknown,
  diagnostics: Omit<InstalledFailureDiagnostics, "original">,
): Error {
  const received = asError(error);
  const prior = priorInstalledFailureDiagnostics(received);
  const original =
    prior === undefined || !(received.cause instanceof Error) ? received : received.cause;
  const value = Object.freeze({
    original: prior?.original ?? summarizeInstalledError(original),
    restoration: diagnostics.restoration ?? prior?.restoration,
    cleanup: diagnostics.cleanup ?? prior?.cleanup,
    compilerReadinessPhaseTrace:
      diagnostics.compilerReadinessPhaseTrace.length === 0
        ? (prior?.compilerReadinessPhaseTrace ?? Object.freeze([]))
        : diagnostics.compilerReadinessPhaseTrace,
    browser: diagnostics.browser ?? prior?.browser,
  });
  const rendered = boundInstalledDiagnosticText(JSON.stringify(value)) ?? "{}";
  const preserved = new Error(
    `${value.original.message}\nT7.4 installed diagnostics: ${rendered}`,
    { cause: original },
  );
  Object.defineProperty(preserved, "diagnostics", {
    configurable: false,
    enumerable: false,
    value,
    writable: false,
  });
  return preserved;
}
