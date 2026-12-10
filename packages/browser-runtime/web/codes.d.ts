export interface KarstboxDiagnostic {
  readonly code: `KST_${string}`;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair: { readonly id: string; readonly params: Readonly<Record<string, string>> };
}

export type SupportFeature =
  | "cross-origin-isolation"
  | "shared-array-buffer"
  | "service-worker"
  | "opfs-sync-access-handle"
  | "storage-quota";

export const SUPPORT_FEATURES: readonly SupportFeature[];
export function supportRefusal(feature: SupportFeature): KarstboxDiagnostic;
export function otherTabRefusal(): KarstboxDiagnostic;
export type StoppedReason = "repeated-exit" | "restart-failed" | "teardown-failed" | "site-updated";
export const STOPPED_REASONS: readonly StoppedReason[];
export function stoppedRefusal(reason: StoppedReason): KarstboxDiagnostic;
export function pageViewRefusal(cause: unknown): KarstboxDiagnostic;

export interface CodedError extends Error {
  readonly code: `KST_${string}`;
  readonly fault: "system";
  readonly params: Readonly<Record<string, string>>;
  readonly repair: { readonly id: string; readonly params: Readonly<Record<string, string>> };
}
export function resetFailure(step: string, cause: unknown): CodedError;
export function backupFailure(step: string, cause: unknown): CodedError;
export function starterRefusal(
  reason: "starter-unoffered" | "starter-record-unreadable",
  detail: string,
  cause?: unknown,
): CodedError;
export function storeBusy(
  code: "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT" | "KST_BROWSER_RUNTIME_DATABASE_LOCKED",
  component: "accepted-history" | "browser-sqlite" | "browser-pglite" | "browser-accounts",
): CodedError;

/** A diagnostic as the page shows it: the coded message, with the fault and repair when known. */
export interface PageDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly fault?: "user" | "system";
  readonly repair?: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
}
export function parseCodedLine(line: string): PageDiagnostic | undefined;
export function diagnosticOf(error: unknown, stderr?: string): PageDiagnostic;
