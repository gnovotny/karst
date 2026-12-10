// @vitest-environment jsdom
// The card composer's error: a leading diagnostic code splits from the message, which starts upper case.
import { describe, expect, test } from "vitest";

import { composerErrorParts } from "../src/composer-error";

describe("composerErrorParts", () => {
  test("splits a leading code and capitalizes the message", () => {
    expect(
      composerErrorParts(
        "KST_CONVERSATION_REQUEST_FAILED: the conversation request failed (transport): prompt failed: Failed to fetch",
      ),
    ).toEqual({
      code: "KST_CONVERSATION_REQUEST_FAILED",
      text: "The conversation request failed (transport): prompt failed: Failed to fetch",
    });
  });
  test("a message without a code is kept whole; a bare code is its own text", () => {
    expect(composerErrorParts("the chat is unavailable: reconnect")).toEqual({
      code: null,
      text: "The chat is unavailable: reconnect",
    });
    expect(composerErrorParts("KST_PI_UNAVAILABLE:")).toEqual({
      code: "KST_PI_UNAVAILABLE",
      text: "KST_PI_UNAVAILABLE",
    });
  });
});
