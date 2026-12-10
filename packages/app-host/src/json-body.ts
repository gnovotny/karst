import type { HostRequest } from "./http-exchange.js";

/** What a body reader needs of a request: its declared length and its unread body. */
export type HttpBodySource = Pick<HostRequest, "headers" | "body">;

/** Fixed transport policy for every JSON HTTP body and complete push envelope. */
export const MAX_JSON_BODY_BYTES = 8 * 1024 * 1024;

/** The one shared, self-coded transport-size rejection. */
export class JsonBodyTooLargeError extends Error {
  readonly code = "KST_REQUEST_BODY_TOO_LARGE" as const;
  readonly fault = "user" as const;
  readonly repair = { id: "reduce-request-size" as const };

  constructor() {
    super("KST_REQUEST_BODY_TOO_LARGE: request body exceeds the 8 MiB transport ceiling");
    this.name = "JsonBodyTooLargeError";
  }
}

export function isJsonBodyTooLargeError(error: unknown): error is JsonBodyTooLargeError {
  return error instanceof JsonBodyTooLargeError;
}

function declaredContentLength(req: HttpBodySource): bigint | undefined {
  const value = req.headers["content-length"];
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  return BigInt(value);
}

/**
 * Read one JSON request with bounded retention. Malformed JSON, fatal UTF-8, and
 * stream errors remain uncoded so each caller can apply its existing boundary
 * carrier; only the shared transport-size error owns a diagnostic code here.
 */
export async function readJsonBody(req: HttpBodySource): Promise<unknown> {
  const bytes = await readBodyBytes(req);
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
  return raw === "" ? {} : JSON.parse(raw);
}

/** Read one request body under the shared transport ceiling without decoding it. */
export async function readBodyBytes(req: HttpBodySource): Promise<Uint8Array> {
  return readBoundedBody(req, MAX_JSON_BODY_BYTES, () => new JsonBodyTooLargeError());
}

/**
 * Read a whole request body, refusing with `tooLarge()` past `maxBytes`: at once when the declared
 * length exceeds it, else as soon as the received bytes do. A refusal cancels the rest of the body.
 */
export async function readBoundedBody(
  req: HttpBodySource,
  maxBytes: number,
  tooLarge: () => Error,
): Promise<Uint8Array> {
  if ((declaredContentLength(req) ?? 0n) > BigInt(maxBytes)) throw tooLarge();
  if (req.body === null) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  for await (const chunk of req.body) {
    const nextTotal = totalBytes + chunk.byteLength;
    if (nextTotal > maxBytes) throw tooLarge();
    totalBytes = nextTotal;
    chunks.push(chunk);
  }
  // A fresh, exclusively owned buffer: transport chunks may be views into shared pools.
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
