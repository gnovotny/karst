// A provider error's kind and sentence (`provider-error.ts`): Pi's `errorMessage` texts as the
// providers write them, read to one of five kinds, an unsure text reading as a plain error.
import { describe, expect, test } from "vitest";

import { providerErrorKind, providerErrorSentence } from "../src/provider-error";

describe("providerErrorKind", () => {
  test.each([
    // The text seen on karstbox 2026-11-24.
    ["Connection error.: EIO: i/o error (Error: Hyper: channel closed)", "connection"],
    ["read ECONNRESET", "connection"],
    ["socket hang up", "connection"],
    ["fetch failed", "connection"],
    ["Request timed out.", "connection"],
    ["connect ECONNREFUSED 10.0.0.1:503", "connection"],
    ['429 {"type":"error","error":{"type":"rate_limit_error"}}', "rate-limit"],
    ["OpenAI API error (429): Rate limit reached for gpt-5", "rate-limit"],
    ["Too Many Requests", "rate-limit"],
    [
      '529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      "overloaded",
    ],
    ["503: Service Unavailable", "overloaded"],
    ["401 Incorrect API key provided", "login"],
    ["Your authentication token has expired. Please sign in again.", "login"],
    ['{"error":{"code":"invalid_api_key"}}', "login"],
    ["401: invalid bearer token", "login"],
    ["Invalid OAuth token", "login"],
  ] as const)("%s reads as %s", (text, kind) => {
    expect(providerErrorKind(text)).toBe(kind);
  });

  test("a 403 or a refusal is not a login problem", () => {
    expect(providerErrorKind("403 Forbidden")).toBe("other");
    expect(providerErrorKind("Request forbidden: model not available in your region")).toBe(
      "other",
    );
    expect(providerErrorKind("400 prompt contains an invalid token sequence")).toBe("other");
  });

  // pi-ai's `NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN`: account limits Pi never retries.
  test.each([
    "429 You exceeded your current quota (insufficient_quota)",
    '429 {"type":"GoUsageLimitError"}',
    '429 {"type":"FreeUsageLimitError"}',
    "429: Monthly usage limit reached",
    "429 Enable usage from your available balance",
    "429 out of budget",
    "429 quota exceeded",
    "429 check your billing details",
    '429 {"code":"subscription_sharing_usage_limit_exceeded"}',
    '429 {"code":"subscription_sharing_workplace_individual_usage_limit_exceeded"}',
    '429 {"error":{"code": 1308, "message":"Usage limit reached"}}',
  ])("an account limit is not rate limiting, though sent as a 429: %s", (text) => {
    expect(providerErrorKind(text)).toBe("other");
  });

  test("a status inside a longer number, identifier or address is not a status", () => {
    expect(providerErrorKind("request req_4291 failed validation")).toBe("other");
    expect(providerErrorKind("prompt has 15030 tokens, limit 4096")).toBe("other");
  });

  test("an unknown or missing text reads as a plain error", () => {
    expect(providerErrorKind("400 messages: text content blocks must be non-empty")).toBe("other");
    expect(providerErrorKind("")).toBe("other");
    expect(providerErrorKind(undefined)).toBe("other");
  });
});

describe("providerErrorSentence", () => {
  const whole = (kind: Parameters<typeof providerErrorSentence>[0], label: string | null) => {
    const { head, tail } = providerErrorSentence(kind, label);
    return `${head}.${tail}`;
  };

  test("names the provider by its label", () => {
    expect(whole("connection", "OpenAI")).toBe("Connection to OpenAI dropped.");
    expect(whole("rate-limit", "OpenAI")).toBe("OpenAI is rate limiting requests.");
    expect(whole("overloaded", "Anthropic")).toBe("Anthropic is overloaded.");
    expect(whole("login", "OpenAI")).toBe("OpenAI refused the login. Sign in again in Settings.");
    expect(whole("other", "OpenAI")).toBe("OpenAI returned an error.");
  });

  test("without a label it names the model provider", () => {
    expect(whole("connection", null)).toBe("Connection to the model provider dropped.");
    expect(whole("overloaded", null)).toBe("The model provider is overloaded.");
  });
});
