import { createSha256Stream } from "@karst/crypto";

export interface BlobValue {
  readonly ref: string;
  readonly name?: string;
}

export interface BlobMetadata {
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly cache: "private-no-store";
  readonly url: string;
}

export interface StorageRuntimePort {
  /** `grant` calls server code that returns `Storage.grantUpload(policy)`. */
  upload(input: {
    grant: () => Promise<string>;
    file: File;
    signal: AbortSignal;
  }): Promise<BlobValue>;
  metadata(input: { blob: BlobValue; signal: AbortSignal }): Promise<BlobMetadata>;
  download(input: { blob: BlobValue; ownerDocument: Document }): void;
}

export type StorageFetch = (url: string, init: RequestInit) => Promise<Response>;

type Sha256Hasher = {
  init(): void;
  update(value: Uint8Array): void;
  digest(): string;
};

export type Sha256Factory = () => Promise<Sha256Hasher>;

type StorageRepair = {
  readonly id: string;
  readonly params?: Readonly<Record<string, unknown>>;
};

type StorageRefusal = {
  readonly ok: false;
  readonly reason: string;
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair: StorageRepair;
};

export class StorageComponentError extends Error {
  /**
   * HTTP status when the refusal came from a response. Absent for pure client
   * transport/protocol failures with no response (never fabricated as 0/500).
   */
  readonly status?: number;
  readonly reason: string;
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repair: StorageRepair;

  constructor(status: number | undefined, refusal: StorageRefusal) {
    super(refusal.message);
    this.name = "StorageComponentError";
    if (status !== undefined) this.status = status;
    this.reason = refusal.reason;
    this.code = refusal.code;
    this.fault = refusal.fault;
    this.repair = refusal.repair;
  }
}

const BARE_REF = /^[0-9a-f]{64}$/;
const CANONICAL_REF = /^sha256-[0-9a-f]{64}$/;
const PRIVATE_CACHE = "private,no-store";
const LEDGER_CONTENT_TYPE = "x-karst-storage-content-type";
const DECIMAL_BYTES = /^(0|[1-9][0-9]*)$/;
/**
 * Exact bounded recovery Content-Range for `Range: bytes=0-0`:
 * complete length must be a positive decimal (`bytes 0-0/N`, N ≥ 1).
 */
const CONTENT_RANGE_BOUNDED = /^bytes\s+0-0\/([1-9][0-9]*)$/i;

/** Registered system code for client metadata protocol/transport failures (KST_STORAGE_METADATA_PROTOCOL_FAILED). */
export const METADATA_PROTOCOL_KST_STORAGE_METADATA_PROTOCOL_FAILED =
  "KST_STORAGE_METADATA_PROTOCOL_FAILED";
/** Registered system code for client upload protocol/transport failures (KST_STORAGE_UPLOAD_PROTOCOL_FAILED). */
export const UPLOAD_PROTOCOL_KST_STORAGE_UPLOAD_PROTOCOL_FAILED =
  "KST_STORAGE_UPLOAD_PROTOCOL_FAILED";

/** True for AbortError-shaped rejections (DOMException or plain { name }). */
function isAbortError(err: unknown): boolean {
  if (
    typeof DOMException !== "undefined" &&
    err instanceof DOMException &&
    err.name === "AbortError"
  ) {
    return true;
  }
  return (
    err !== null &&
    typeof err === "object" &&
    "name" in err &&
    (err as { name: string }).name === "AbortError"
  );
}

/**
 * Governed client upload protocol/transport envelope (KST_STORAGE_UPLOAD_PROTOCOL_FAILED).
 * Does not invent an HTTP status when none exists.
 */
export function clientUploadProtocolError(
  cause: unknown,
  options?: { readonly status?: number; readonly reason?: string },
): StorageComponentError {
  const message =
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : "client storage upload protocol/transport failure";
  const reason = options?.reason ?? "upload-protocol";
  return new StorageComponentError(options?.status, {
    ok: false,
    reason,
    code: UPLOAD_PROTOCOL_KST_STORAGE_UPLOAD_PROTOCOL_FAILED,
    fault: "system",
    message,
    repair: { id: "report-system-fault", params: { reason } },
  });
}

/**
 * Governed client metadata protocol/transport envelope (KST_STORAGE_METADATA_PROTOCOL_FAILED).
 * Does not invent an HTTP status when none exists.
 */
export function clientMetadataProtocolError(
  cause: unknown,
  options?: { readonly status?: number; readonly reason?: string },
): StorageComponentError {
  const message =
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : "client storage metadata protocol/transport failure";
  const reason = options?.reason ?? "metadata-protocol";
  return new StorageComponentError(options?.status, {
    ok: false,
    reason,
    code: METADATA_PROTOCOL_KST_STORAGE_METADATA_PROTOCOL_FAILED,
    fault: "system",
    message,
    repair: { id: "report-system-fault", params: { reason } },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function canonicalBlobValue(value: unknown): BlobValue {
  if (!isRecord(value)) {
    throw new TypeError("blob value must be an object");
  }
  const keys = Object.keys(value);
  if (keys.some((key) => key !== "ref" && key !== "name")) {
    throw new TypeError("blob value contains unsupported properties");
  }
  if (typeof value.ref !== "string") {
    throw new TypeError("blob ref must be a string");
  }
  const ref = BARE_REF.test(value.ref)
    ? `sha256-${value.ref}`
    : CANONICAL_REF.test(value.ref)
      ? value.ref
      : null;
  if (ref === null) {
    throw new TypeError("blob ref must be 64 lowercase hex with an optional sha256- prefix");
  }
  if (value.name !== undefined && typeof value.name !== "string") {
    throw new TypeError("blob name must be a string when present");
  }
  return value.name === undefined ? { ref } : { ref, name: value.name };
}

export function storageUrl(blob: BlobValue): string {
  return `/storage/${canonicalBlobValue(blob).ref}`;
}

function isStorageRepair(value: unknown): value is StorageRepair {
  if (!isRecord(value) || typeof value.id !== "string") return false;
  return value.params === undefined || isRecord(value.params);
}

function storageRefusal(value: unknown): StorageRefusal | null {
  if (
    !isRecord(value) ||
    value.ok !== false ||
    typeof value.reason !== "string" ||
    typeof value.code !== "string" ||
    (value.fault !== "user" && value.fault !== "system") ||
    typeof value.message !== "string" ||
    !isStorageRepair(value.repair)
  ) {
    return null;
  }
  return value as StorageRefusal;
}

/**
 * Protocol parse fault that still carries an honest HTTP status from a real
 * {@link Response}. Outer catch sites preserve this status on KST_STORAGE_METADATA_PROTOCOL_FAILED/KST_STORAGE_UPLOAD_PROTOCOL_FAILED
 * and never invent 0/500 for pure transport failures (no Response).
 */
class StorageHttpProtocolError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "StorageHttpProtocolError";
    this.status = status;
  }
}

function statusFromProtocolError(err: unknown): number | undefined {
  return err instanceof StorageHttpProtocolError ? err.status : undefined;
}

async function jsonPayload(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new StorageHttpProtocolError(
      response.status,
      `storage response ${response.status} did not contain JSON`,
    );
  }
}

async function successfulJson(response: Response): Promise<Record<string, unknown>> {
  const payload = await jsonPayload(response);
  if (!response.ok) {
    const refusal = storageRefusal(payload);
    if (refusal === null) {
      throw new StorageHttpProtocolError(
        response.status,
        `storage refusal ${response.status} had an invalid envelope`,
      );
    }
    throw new StorageComponentError(response.status, refusal);
  }
  if (!isRecord(payload) || payload.ok !== true) {
    throw new StorageHttpProtocolError(
      response.status,
      `storage success ${response.status} had an invalid envelope`,
    );
  }
  return payload;
}

/**
 * Extract the success `value` object, retaining the originating HTTP status on
 * every validation stage after a received response (never invent 0/500).
 */
function successValue(payload: Record<string, unknown>, status: number): Record<string, unknown> {
  if (!isRecord(payload.value)) {
    throw new StorageHttpProtocolError(status, "storage success value must be an object");
  }
  return payload.value;
}

async function fileSha256(
  file: File,
  signal: AbortSignal,
  createSha256: Sha256Factory,
): Promise<string> {
  signal.throwIfAborted();
  const hasher = await createSha256();
  signal.throwIfAborted();
  hasher.init();
  const reader = file.stream().getReader();
  const cancelOnAbort = (): void => {
    void reader.cancel(signal.reason).catch(() => undefined);
  };
  signal.addEventListener("abort", cancelOnAbort, { once: true });
  try {
    while (true) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      hasher.update(chunk.value);
    }
  } finally {
    signal.removeEventListener("abort", cancelOnAbort);
    reader.releaseLock();
  }
  const digest = hasher.digest();
  if (!BARE_REF.test(digest)) {
    throw new Error("SHA-256 factory returned an invalid digest");
  }
  return `sha256-${digest}`;
}

/**
 * A fresh stream per upload, not one shared instance: the digest is computed
 * across `await`s on a `ReadableStream` reader, so two concurrent uploads on one
 * hasher would interleave each other's chunks. The factory stays `async` because
 * callers inject their own (`Sha256Factory`), and it is no longer WebAssembly.
 */
const defaultSha256: Sha256Factory = async () => createSha256Stream();

function metadataHeader(response: Response, name: string): string {
  const value = response.headers.get(name);
  if (value === null || value === "") {
    throw new Error(`storage metadata response is missing ${name}`);
  }
  return value;
}

function cacheFromHeader(cacheControl: string): "private-no-store" {
  if (cacheControl === PRIVATE_CACHE) return "private-no-store";
  throw new Error("storage metadata response has an unknown cache policy");
}

function sizeFromContentLength(contentLength: string): number {
  if (!DECIMAL_BYTES.test(contentLength)) {
    throw new Error("storage metadata content-length is not a non-negative integer");
  }
  const sizeBytes = Number(contentLength);
  if (!Number.isSafeInteger(sizeBytes)) {
    throw new Error("storage metadata content-length exceeds the safe integer range");
  }
  return sizeBytes;
}

/**
 * A bounded 206 recovery response must carry exact `Content-Range: bytes 0-0/N`
 * with positive complete length N. Never treat the one-byte slice Content-Length
 * as full object size; wrong start/end/zero-total/malformed/wildcard are faults.
 */
function sizeFromRecoveryHeaders(response: Response): number {
  const contentRange = response.headers.get("content-range");
  if (contentRange === null || contentRange === "") {
    throw new Error("storage metadata 206 recovery response is missing content-range");
  }
  const match = CONTENT_RANGE_BOUNDED.exec(contentRange.trim());
  if (match === null) {
    throw new Error("storage metadata content-range is not exact bytes 0-0/N with positive total");
  }
  const total = Number(match[1]);
  if (!Number.isSafeInteger(total) || total <= 0) {
    throw new Error("storage metadata content-range total is not a positive safe integer");
  }
  return total;
}

function metadataFromHeaders(response: Response, url: string, sizeBytes: number): BlobMetadata {
  const contentType = metadataHeader(response, LEDGER_CONTENT_TYPE);
  const cache = cacheFromHeader(metadataHeader(response, "cache-control"));
  return { contentType, sizeBytes, cache, url };
}

/** Cancel any residual body so a recovery race never holds a full-blob stream. */
async function cancelBody(response: Response): Promise<void> {
  const body = response.body;
  if (body !== null && body !== undefined && typeof body.cancel === "function") {
    try {
      await body.cancel();
    } catch {
      // Body may already be closed; recovery must not fail on cancel races.
    }
  }
}

/**
 * After a non-2xx HEAD, recover the coded refusal envelope via a same-origin
 * bounded GET (`Range: bytes=0-0`). HEAD bodies are not a reliable JSON channel.
 *
 * On non-2xx GET: parse JSON and throw the exact {@link StorageComponentError}.
 * On 206: derive metadata from headers/content-range and cancel residual body.
 * On unexpected 2xx full representation: cancel body and fail with KST_STORAGE_METADATA_PROTOCOL_FAILED.
 */
async function recoverMetadataAfterHeadRefusal(
  fetch: StorageFetch,
  url: string,
  signal: AbortSignal,
  headStatus: number,
): Promise<BlobMetadata> {
  const response = await fetch(url, {
    method: "GET",
    credentials: "same-origin",
    signal,
    headers: { Range: "bytes=0-0" },
  });

  if (!response.ok) {
    // Refusal path — JSON body is the authoritative coded envelope.
    const payload = await jsonPayload(response);
    const refusal = storageRefusal(payload);
    if (refusal === null) {
      throw new StorageComponentError(response.status, {
        ok: false,
        reason: "metadata-recovery",
        code: METADATA_PROTOCOL_KST_STORAGE_METADATA_PROTOCOL_FAILED,
        fault: "system",
        message: `storage metadata recovery GET ${response.status} had an invalid refusal envelope (after HEAD ${headStatus})`,
        repair: { id: "report-system-fault", params: { reason: "metadata-recovery" } },
      });
    }
    throw new StorageComponentError(response.status, refusal);
  }

  // Success race: never download the full blob.
  await cancelBody(response);

  if (response.status === 206) {
    let sizeBytes: number;
    try {
      sizeBytes = sizeFromRecoveryHeaders(response);
    } catch {
      // Missing/malformed/unsafe Content-Range after cancel — governed KST_STORAGE_METADATA_PROTOCOL_FAILED.
      throw new StorageComponentError(response.status, {
        ok: false,
        reason: "metadata-protocol",
        code: METADATA_PROTOCOL_KST_STORAGE_METADATA_PROTOCOL_FAILED,
        fault: "system",
        message: `storage metadata recovery GET 206 had missing or malformed Content-Range (after HEAD ${headStatus})`,
        repair: { id: "report-system-fault", params: { reason: "metadata-protocol" } },
      });
    }
    try {
      return metadataFromHeaders(response, url, sizeBytes);
    } catch (error) {
      throw new StorageComponentError(response.status, {
        ok: false,
        reason: "metadata-protocol",
        code: METADATA_PROTOCOL_KST_STORAGE_METADATA_PROTOCOL_FAILED,
        fault: "system",
        message:
          error instanceof Error
            ? error.message
            : `storage metadata recovery GET 206 had invalid metadata headers (after HEAD ${headStatus})`,
        repair: { id: "report-system-fault", params: { reason: "metadata-protocol" } },
      });
    }
  }

  // Honest system fault — a full 200 would risk streaming the whole object.
  throw new StorageComponentError(response.status, {
    ok: false,
    reason: "metadata-protocol",
    code: METADATA_PROTOCOL_KST_STORAGE_METADATA_PROTOCOL_FAILED,
    fault: "system",
    message: `storage metadata recovery GET returned status ${response.status} instead of a bounded 206 Partial Content`,
    repair: { id: "report-system-fault", params: { reason: "metadata-protocol" } },
  });
}

export function createHttpStorageRuntime(options: {
  readonly fetch: StorageFetch;
  readonly createSha256?: Sha256Factory;
}): StorageRuntimePort {
  const createSha256 = options.createSha256 ?? defaultSha256;

  return {
    async upload({ grant: requestGrant, file, signal }) {
      // A grant refusal comes from server code with its own coded diagnostic;
      // it propagates unchanged rather than as an upload protocol fault.
      const grant = await requestGrant();
      try {
        if (typeof grant !== "string" || grant === "") {
          throw clientUploadProtocolError("storage grant is missing", {
            reason: "upload-protocol",
          });
        }

        const ref = await fileSha256(file, signal, createSha256);
        const uploadResponse = await options.fetch("/storage", {
          method: "POST",
          credentials: "same-origin",
          signal,
          headers: {
            "content-type": file.type || "application/octet-stream",
            "x-karst-grant": grant,
            "x-karst-content-sha256": ref,
            // Percent-encoded: a non-Latin-1 header value makes fetch throw.
            "x-karst-filename": encodeURIComponent(file.name),
          },
          body: file,
        });
        const uploadValue = successValue(
          await successfulJson(uploadResponse),
          uploadResponse.status,
        );
        // Canonicalize returned ref, then require byte-equality with the digest
        // we computed and sent as x-karst-content-sha256 (end-to-end integrity).
        // Status-bearing wrap so missing/malformed ref keep the real 2xx status.
        let blob: BlobValue;
        try {
          blob = canonicalBlobValue({ ref: uploadValue.ref });
        } catch (err) {
          throw new StorageHttpProtocolError(
            uploadResponse.status,
            err instanceof Error ? err.message : "storage upload response ref is invalid",
          );
        }
        if (blob.ref !== ref) {
          throw clientUploadProtocolError(
            "storage upload response ref does not match computed content digest",
            { status: uploadResponse.status, reason: "upload-protocol" },
          );
        }
        return { ref: blob.ref, name: file.name };
      } catch (err) {
        // Preserve abort (AbortError-shaped or any signal.aborted reason) and
        // genuine server refusal envelopes verbatim — never wrap as KST_STORAGE_UPLOAD_PROTOCOL_FAILED.
        if (isAbortError(err) || signal.aborted) throw err;
        if (err instanceof StorageComponentError) throw err;
        // Response-backed protocol faults retain real status; pure transport omits it.
        throw clientUploadProtocolError(err, { status: statusFromProtocolError(err) });
      }
    },

    async metadata({ blob, signal }) {
      try {
        const url = storageUrl(blob);
        const response = await options.fetch(url, {
          method: "HEAD",
          credentials: "same-origin",
          signal,
        });
        if (!response.ok) {
          // Must await so recovery rejections enter this catch (not bare return).
          return await recoverMetadataAfterHeadRefusal(options.fetch, url, signal, response.status);
        }
        try {
          const contentType = metadataHeader(response, LEDGER_CONTENT_TYPE);
          const sizeBytes = sizeFromContentLength(metadataHeader(response, "content-length"));
          const cache = cacheFromHeader(metadataHeader(response, "cache-control"));
          return { contentType, sizeBytes, cache, url };
        } catch (error) {
          // Successful HEAD with invalid headers/cache/size — governed KST_STORAGE_METADATA_PROTOCOL_FAILED.
          // Carry the real response status; never invent one for local parse.
          throw clientMetadataProtocolError(error, {
            status: response.status,
            reason: "metadata-protocol",
          });
        }
      } catch (err) {
        // AbortError-shaped and signal-aborted rejections pass unchanged
        // (abort reason may be a plain Error, not DOMException AbortError).
        if (isAbortError(err) || signal.aborted) throw err;
        if (err instanceof StorageComponentError) throw err;
        // Response-backed protocol faults retain real status; pure transport omits it.
        throw clientMetadataProtocolError(err, { status: statusFromProtocolError(err) });
      }
    },

    download({ blob, ownerDocument }) {
      const canonical = canonicalBlobValue(blob);
      const anchor = ownerDocument.createElement("a");
      anchor.setAttribute("href", storageUrl(canonical));
      anchor.setAttribute("download", canonical.name ?? "download");
      ownerDocument.body.appendChild(anchor);
      try {
        anchor.click();
      } finally {
        anchor.remove();
      }
    },
  };
}
