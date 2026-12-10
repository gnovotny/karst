import {
  browserStorageQuotaExceeded,
  isProjectServiceDiagnosticError,
  storageFolderFailed,
  type ProjectServiceDiagnosticError,
  type StorageFolderFailureReason,
} from "./diagnostics.js";

function storageCode(error: unknown, depth: number): "ENOSPC" | "EIO" | undefined {
  if (depth > 8 || typeof error !== "object" || error === null) return undefined;
  const code = (error as { readonly code?: unknown }).code;
  if (code === "ENOSPC") return "ENOSPC";
  const nested = [
    (error as { readonly cause?: unknown }).cause,
    ...(error instanceof AggregateError ? error.errors : []),
  ].map((inner) => storageCode(inner, depth + 1));
  if (nested.includes("ENOSPC")) return "ENOSPC";
  return code === "EIO" || nested.includes("EIO") ? "EIO" : undefined;
}

/**
 * Browser runtime only: the refusal for a write or read that a
 * storage-backed folder (`mount`) failed. The folder handler answers the browser quota with ENOSPC
 * (KST_BROWSER_STORAGE_QUOTA_EXCEEDED) and every other storage failure with EIO (KST_STORAGE_FOLDER_UNAVAILABLE, `reason` saying whether a write
 * did not commit or the folder could not be read). Anywhere in the error's causes counts, because
 * the atomic store wraps the file-system error. Returns the error itself when it is already a
 * project diagnostic, and undefined when it is not a storage failure.
 */
export function storageFolderRefusal(
  error: unknown,
  mount: string,
  reason: StorageFolderFailureReason,
): ProjectServiceDiagnosticError | undefined {
  if (isProjectServiceDiagnosticError(error)) return error;
  const code = storageCode(error, 0);
  if (code === "ENOSPC") return browserStorageQuotaExceeded("storage-folder", error);
  if (code === "EIO") return storageFolderFailed(mount, reason, error);
  return undefined;
}

/**
 * The diagnostic row of a storage-folder refusal (KST_BROWSER_STORAGE_QUOTA_EXCEEDED or KST_STORAGE_FOLDER_UNAVAILABLE for `storage-folder`), so an
 * operation that catches it reports the code and its typed repair instead of a generic fault.
 */
export function storageFolderDiagnostic(error: unknown):
  | {
      readonly code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED" | "KST_STORAGE_FOLDER_UNAVAILABLE";
      readonly fault: "user" | "system";
      readonly message: string;
      readonly repair: ProjectServiceDiagnosticError["repair"];
    }
  | undefined {
  if (
    !isProjectServiceDiagnosticError(error) ||
    (error.code !== "KST_BROWSER_STORAGE_QUOTA_EXCEEDED" &&
      error.code !== "KST_STORAGE_FOLDER_UNAVAILABLE")
  )
    return undefined;
  if ((error.repair.params as { readonly component?: unknown }).component !== "storage-folder")
    return undefined;
  return Object.freeze({
    code: error.code,
    fault: error.fault,
    message: error.message,
    repair: error.repair,
  });
}
