// A provider error as the chat words it: one plain sentence by kind, the raw text kept for Details.
//
// Example: Pi ends an assistant message `error` with "Connection error.: EIO: i/o error (Error:
// Hyper: channel closed)". The kind is `connection`, so the chat reads "Connection to OpenAI
// dropped." and the raw text sits under Details.
//
// Pi's assistant message carries no structured error class: the HTTP status and the transport
// failure live only in `errorMessage` (pi-ai `formatProviderError` writes "<prefix> (429): ..." or
// "429: ..."; SDK messages read "429 Too Many Requests"). The kind is therefore read from the text.
// A text no rule matches, or a quota or billing limit sent as a 429, reads "returned an error":
// the sentence never makes a specific claim the text does not support.

import { createTabStorage } from "./tab-storage";

export type ProviderErrorKind = "connection" | "rate-limit" | "overloaded" | "login" | "other";

/** An HTTP status in the text, not part of a longer number, identifier, address or port. */
function status(...codes: readonly number[]): string {
  return `(?<![a-z0-9_.:-])(?:${codes.join("|")})(?![a-z0-9])`;
}

function pattern(parts: readonly string[]): RegExp {
  return new RegExp(parts.join("|"), "i");
}

// An account limit is not a throttle that passes in seconds: it reads as a plain error, not as rate
// limiting. The list is pi-ai's `NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN`
// (`@earendil-works/pi-ai/dist/utils/retry.js`), copied verbatim.
const ACCOUNT_LIMIT = pattern([
  "GoUsageLimitError",
  "FreeUsageLimitError",
  "Monthly usage limit reached",
  "available balance",
  "insufficient_quota",
  "out of budget",
  "quota exceeded",
  "billing",
  "subscription_sharing_usage_limit_exceeded",
  "subscription_sharing_workplace_individual_usage_limit_exceeded",
  '"code"\\s*:\\s*"?1308(?![0-9])',
]);
// 401 and explicit credential words only: a 403 or "forbidden" also refuses a model, a region or
// content, so it reads as a plain error.
const LOGIN = pattern([
  status(401),
  "unauthori[sz]ed",
  "invalid[ _-]?(?:api[ _-]?key|x-api-key|credentials?)",
  "invalid[ _-]?(?:access|auth|bearer|oauth|refresh)[ _-]?token",
  "incorrect[ _-]?api[ _-]?key",
  "(?:token|credentials?|session)[ _-]?(?:has[ _-]?)?expired",
  "expired[ _-]?(?:token|credentials?|session)",
  "authentication[ _-]?(?:error|failed|required)",
]);
const RATE_LIMIT = pattern([status(429), "rate[ _-]?limit", "too many requests"]);
const OVERLOADED = pattern([status(503, 529), "overloaded"]);
const CONNECTION = pattern([
  "connection[ _-]?(?:error|reset|refused|closed|lost|dropped)",
  "(?<![a-z0-9_])(?:EIO|ECONNRESET|ECONNABORTED|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN)(?![a-z0-9_])",
  "socket hang up",
  "fetch failed",
  "network[ _-]?error",
  "channel closed",
  "other side closed",
  "timed? ?out",
]);

/** The kind of a provider error, read from Pi's `errorMessage`; `other` when none fits. */
export function providerErrorKind(errorMessage: string | undefined): ProviderErrorKind {
  if (errorMessage === undefined || ACCOUNT_LIMIT.test(errorMessage)) return "other";
  if (LOGIN.test(errorMessage)) return "login";
  if (RATE_LIMIT.test(errorMessage)) return "rate-limit";
  if (OVERLOADED.test(errorMessage)) return "overloaded";
  if (CONNECTION.test(errorMessage)) return "connection";
  return "other";
}

/**
 * The error's sentence in two pieces: `head`, the first sentence without its period, and `tail`,
 * what follows that period. `{head}.{tail}` is the whole sentence; a failure after retries reads
 * `{head} after 3 attempts.{tail}`.
 */
export function providerErrorSentence(
  kind: ProviderErrorKind,
  providerLabel: string | null,
): { readonly head: string; readonly tail: string } {
  const provider = providerLabel ?? "the model provider";
  const subject = provider.charAt(0).toUpperCase() + provider.slice(1);
  switch (kind) {
    case "connection":
      return { head: `Connection to ${provider} dropped`, tail: "" };
    case "rate-limit":
      return { head: `${subject} is rate limiting requests`, tail: "" };
    case "overloaded":
      return { head: `${subject} is overloaded`, tail: "" };
    case "login":
      return { head: `${subject} refused the login`, tail: " Sign in again in Settings." };
    case "other":
      return { head: `${subject} returned an error`, tail: "" };
  }
}

/** Provider labels by id, learned from the settings catalogue (`model-picker.tsx`). */
export const PROVIDER_LABELS_STORAGE_KEY = "karst.chat.provider-labels.v1";
const storage = createTabStorage([]);

/** The provider's label as the model picker shows it; null when this tab has not learned it. */
export function storedProviderLabel(provider: string): string | null {
  try {
    const labels: unknown = JSON.parse(storage.read(PROVIDER_LABELS_STORAGE_KEY) ?? "{}");
    if (labels === null || typeof labels !== "object") return null;
    const label = (labels as Record<string, unknown>)[provider];
    return typeof label === "string" && label !== "" ? label : null;
  } catch {
    return null;
  }
}
