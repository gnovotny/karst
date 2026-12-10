// What a client gets from a library response: store faults coded, session tokens removed.
import { accountStoreUnavailableResponse } from "./diagnostics.js";

/**
 * The library's sign-up answers a failed insert 422 with this code, where other routes answer 500.
 * A duplicate email has its own code and stays a user error.
 */
const STORE_FAULT_BODY_CODE = "FAILED_TO_CREATE_USER";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Drops the raw session token: it is the cookie's secret part, and the cookie stays HttpOnly. */
function withoutSessionToken(body: Record<string, unknown>): void {
  delete body.token;
  if (isRecord(body.session)) delete body.session.token;
}

/**
 * A 5xx, including an empty body, is how the library reports a store fault. Only a parsed JSON body
 * is re-serialized; anything else keeps its bytes. `Set-Cookie` headers carry over one by one.
 */
export async function answerFromLibrary(response: Response): Promise<Response> {
  if (response.status >= 500) return accountStoreUnavailableResponse();
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  const init = { status: response.status, statusText: response.statusText, headers };
  const isJson = headers.get("content-type")?.split(";", 1)[0]?.trim() === "application/json";
  if (!isJson) return new Response(response.body, init);
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return new Response(text, init);
  }
  if (!isRecord(body)) return new Response(text, init);
  if (response.status === 422 && body.code === STORE_FAULT_BODY_CODE) {
    return accountStoreUnavailableResponse();
  }
  withoutSessionToken(body);
  headers.delete("content-length");
  return new Response(JSON.stringify(body), init);
}
