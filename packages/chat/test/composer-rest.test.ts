// Whether the card composer may rest under the dock's edge: unless something that needs the person
// would hide there. What the draft holds does not keep it up.
import { describe, expect, test } from "vitest";
import type { PreparedAttachment } from "../src/chat-attachments";
import { catalogPick } from "../src/chat-pick";
import { pairedDraft } from "../src/composer-draft";
import { composerMayRest, type ComposerHolds } from "../src/composer-rest";
import type { ChatDraft, ChatSubmissionRecord } from "../src/composer-store";

const EMPTY: ChatDraft = { text: "", pending: [], failed: [] };

const holds = (change: Partial<ComposerHolds> = {}): ComposerHolds => ({
  draft: EMPTY,
  inFlight: () => false,
  adding: false,
  dictating: false,
  selecting: false,
  error: false,
  ...change,
});

const image: PreparedAttachment = {
  kind: "image",
  name: "shot.png",
  image: { type: "image", mimeType: "image/png", data: "" },
  width: 1,
  height: 1,
};

const record = (id: string): ChatSubmissionRecord => ({ id, text: "hello" });

describe("composerMayRest", () => {
  test("an empty composer may rest", () => {
    expect(composerMayRest(holds())).toBe(true);
  });

  test("text, chips and attachments do not hold it", () => {
    const draft: ChatDraft = {
      ...EMPTY,
      ...pairedDraft("add a button\nand a title", [catalogPick("Card")]),
      attachments: [image],
    };
    expect(composerMayRest(holds({ draft }))).toBe(true);
  });

  test("a failed or unconfirmed record holds it; a message on its way does not", () => {
    expect(composerMayRest(holds({ draft: { ...EMPTY, failed: [record("a")] } }))).toBe(false);
    const pending = { ...EMPTY, pending: [record("b")] };
    expect(composerMayRest(holds({ draft: pending, inFlight: () => false }))).toBe(false);
    expect(composerMayRest(holds({ draft: pending, inFlight: (id) => id === "b" }))).toBe(true);
    // One on its way beside one unconfirmed: the unconfirmed one holds it.
    const mixed = { ...EMPTY, pending: [record("c"), record("d")] };
    expect(composerMayRest(holds({ draft: mixed, inFlight: (id) => id === "c" }))).toBe(false);
  });

  test("work under way holds it: an attachment preparing, a dictation", () => {
    expect(composerMayRest(holds({ adding: true }))).toBe(false);
    expect(composerMayRest(holds({ dictating: true }))).toBe(false);
  });

  test("an element being selected for it holds it, with chips in the draft too", () => {
    expect(composerMayRest(holds({ selecting: true }))).toBe(false);
    const draft: ChatDraft = { ...EMPTY, ...pairedDraft("this", [catalogPick("Card")]) };
    expect(composerMayRest(holds({ draft, selecting: true }))).toBe(false);
    expect(composerMayRest(holds({ draft, selecting: false }))).toBe(true);
  });

  test("an error or notice under the input holds it", () => {
    expect(composerMayRest(holds({ error: true }))).toBe(false);
  });
});
