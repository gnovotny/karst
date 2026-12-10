// The draft's chips without a DOM (`composer-draft.ts`): pairing by order and its repair, chip
// insertion and removal, the spellings a send writes (unique, absent from the typed text, whole
// tokens the decoder finds once), the `@` query, and the editor's undo stack.
import { describe, expect, test } from "vitest";

import { catalogPick, filePick, nodePick, type ChatPick } from "../src/chat-pick";
import { spellingCount } from "../src/chat-references";
import {
  CHIP_MARK as M,
  chipLabel,
  createDraftHistory,
  draftContent,
  draftDisplayText,
  insertChips,
  pairedDraft,
  removeChipAt,
  replaceChip,
  serializeDraft,
  withoutChipMarks,
  withoutFinalChipSpace,
} from "../src/composer-draft";
import { mentionBefore } from "../src/composer-editor";
import { ownHelmCommandRequestV1 } from "../src/protocol";

const brand = filePick("src/styles/brand.css");
const button = catalogPick("Button");
const customers = nodePick({ id: "route:/customers", kind: "route", name: "Customers" });
const home = nodePick({ id: "route:/", kind: "route", name: "Home" });
const list = nodePick({
  id: "decl:routes/customers#CustomerList",
  kind: "component",
  name: "CustomerList",
});

describe("pairing", () => {
  test("a paired draft is returned as it is; surplus marks drop from the end, surplus picks get chips at the end", () => {
    const picks = [brand, button];
    expect(pairedDraft(`a${M}b${M}`, picks)).toEqual({ text: `a${M}b${M}`, picks });
    expect(pairedDraft(`a${M}b${M}c${M}`, picks)).toEqual({ text: `a${M}b${M}c`, picks });
    expect(pairedDraft("hello", picks)).toEqual({ text: `hello ${M} ${M}`, picks });
    expect(pairedDraft("hello\n", picks)).toEqual({ text: `hello\n${M} ${M}`, picks });
    expect(pairedDraft("", [brand])).toEqual({ text: M, picks: [brand] });
    // Picks that landed while a send was answered keep the draft as their chips, spaced apart.
    expect(pairedDraft("", picks)).toEqual({ text: `${M} ${M}`, picks });
    expect(withoutChipMarks(`a${M}b`)).toBe("ab");
  });

  test("a draft is empty, chips and the spaces beside them, or text", () => {
    expect(draftContent("")).toBe("empty");
    for (const text of [M, `${M} `, `${M} ${M}   `, ` ${M}`])
      expect(draftContent(text)).toBe("chips");
    for (const text of [" ", "a", `${M} a`, `${M} \n`]) expect(draftContent(text)).toBe("text");
  });

  test("a chip goes in at a text offset with the spaces that keep it apart, its pick at its mark's index", () => {
    const one = insertChips({ text: "use from", picks: [] }, [brand], 4);
    expect(one).toEqual({ text: `use ${M} from`, picks: [brand] });
    const two = insertChips(one, [button], 0);
    expect(two).toEqual({ text: `${M} use ${M} from`, picks: [button, brand] });
    const end = insertChips(two, [customers, list]);
    expect(end).toEqual({
      text: `${M} use ${M} from ${M} ${M} `,
      picks: [button, brand, customers, list],
    });
    expect(removeChipAt(end, 1)).toEqual({
      text: `${M} use from ${M} ${M} `,
      picks: [button, customers, list],
    });
    expect(removeChipAt(end, 9)).toBe(end);
    const unpaired = { text: "a b", picks: [brand] };
    expect(removeChipAt(unpaired, 0)).toBe(unpaired);
    // Only the spaces beside the removed chip close up; the person's own spaces stay.
    expect(removeChipAt({ text: `keep  two ${M} here  too`, picks: [brand] }, 0)).toEqual({
      text: "keep  two here  too",
      picks: [],
    });
    // A chip that went in without a space before it takes the one after it along: the draft is as it was.
    for (const text of ["", "line\n", "two  "]) {
      const draft = { text, picks: [] };
      expect(removeChipAt(insertChips(draft, [brand]), 0)).toEqual(draft);
    }
    expect(removeChipAt({ text: `${M} ${M} `, picks: [brand, button] }, 0)).toEqual({
      text: `${M} `,
      picks: [button],
    });
    expect(replaceChip(end, brand, home).picks).toEqual([button, home, customers, list]);
  });
});

describe("serialise", () => {
  test("each chip is its label's slug spelling, the text around it kept", () => {
    const draft = {
      text: `make ${M} use the colour from ${M}, like ${M}.`,
      picks: [list, brand, button],
    };
    const sent = serializeDraft(draft);
    expect(sent).toEqual({
      message: "make @CustomerList use the colour from @brand.css, like @Button.",
      spellings: ["@CustomerList", "@brand.css", "@Button"],
    });
    for (const spelling of sent.spellings) expect(spellingCount(sent.message, spelling)).toBe(1);
    expect(draftDisplayText(draft)).toBe(sent.message);
    expect(draftDisplayText({ text: "plain", picks: [] })).toBe("plain");
  });

  test("spellings are unique and absent from the typed text; a label with no slug takes its kind; a route its path", () => {
    const sent = serializeDraft({
      text: `@Button and ${M} ${M} ${M} ${M} ${M}`,
      picks: [
        button,
        button,
        customers,
        home,
        nodePick({ id: "n:1", kind: "record", name: "日本" }),
      ],
    });
    expect(sent.spellings).toEqual(["@Button-2", "@Button-3", "@customers", "@home", "@record"]);
    expect(chipLabel(customers)).toEqual({ label: "/customers", fallback: "home" });
  });

  test("text that would join a spelling into a longer token gets a space; the result decodes", () => {
    const sent = serializeDraft({ text: `x${M}y ${M}.${M}`, picks: [brand, button, list] });
    expect(sent.message).toBe("x @brand.css y @Button. @CustomerList");
    for (const spelling of sent.spellings) expect(spellingCount(sent.message, spelling)).toBe(1);
    const command = {
      type: "prompt",
      message: sent.message,
      references: [
        { kind: "file", spelling: sent.spellings[0], path: brand.path },
        { kind: "catalog", spelling: sent.spellings[1], name: "Button" },
        { kind: "catalog", spelling: sent.spellings[2], name: "CustomerList" },
      ],
    };
    expect(ownHelmCommandRequestV1({ id: "r1", command }).command).toEqual(command);
  });

  test("a spelling is unique against the typed text as the message holds it, a chip's neighbours kept apart", () => {
    const header = nodePick({ id: "n:1", kind: "component", name: "Header" });
    const sent = serializeDraft({ text: `x${M}@Header ${M}y`, picks: [header, header] });
    expect(sent.message).toBe("x @Header-2 @Header @Header-3 y");
    for (const spelling of sent.spellings) expect(spellingCount(sent.message, spelling)).toBe(1);
  });

  test("Send drops the spaces after a final chip, and only there", () => {
    const end = { text: `use ${M}  `, picks: [brand] };
    expect(serializeDraft(withoutFinalChipSpace(end)).message).toBe("use @brand.css");
    const inner = { text: `use ${M} here `, picks: [brand] };
    expect(withoutFinalChipSpace(inner)).toBe(inner);
    const line = { text: `use ${M}\n`, picks: [brand] };
    expect(withoutFinalChipSpace(line)).toBe(line);
  });

  test("an unpaired draft is serialised as its repair", () => {
    expect(serializeDraft({ text: "hi", picks: [brand] }).message).toBe("hi @brand.css");
  });
});

describe("the @ query", () => {
  test("starts after the start or whitespace and ends at whitespace, another @ or a chip", () => {
    expect(mentionBefore("@", 1)).toEqual({ start: 0, end: 1, query: "" });
    expect(mentionBefore("use @bra", 8)).toEqual({ start: 4, end: 8, query: "bra" });
    expect(mentionBefore("use @bra", 6)).toEqual({ start: 4, end: 6, query: "b" });
    expect(mentionBefore("me@bra", 6)).toBeNull();
    expect(mentionBefore("@a b", 4)).toBeNull();
    expect(mentionBefore(`${M}@x`, 3)).toBeNull();
    expect(mentionBefore(`a\n@x`, 4)).toEqual({ start: 2, end: 4, query: "x" });
    // A query has at most 48 characters; past that the `@` reads as prose.
    const long = "a".repeat(48);
    expect(mentionBefore(`@${long}`, 49)).toEqual({ start: 0, end: 49, query: long });
    expect(mentionBefore(`@${long}b`, 50)).toBeNull();
  });
});

describe("undo", () => {
  const entry = (text: string, picks: readonly ChatPick[] = [], caret = text.length) => ({
    text,
    picks,
    caret,
  });

  test("typing within a word is one step; a space, a chip or a deletion is a step of its own; redo returns", () => {
    const history = createDraftHistory();
    history.record(entry(""), "word");
    history.record(entry("h"), "word");
    history.record(entry("he"), "word");
    history.record(entry("hey"), "other");
    history.record(entry("hey "), "word");
    history.record(entry("hey y"), "word");
    const withChip = entry(`hey yo ${M} `, [brand]);
    history.record(entry("hey yo"), "other");
    let current = withChip;
    const undone: string[] = [];
    for (let step = history.undo(current); step !== null; step = history.undo(current)) {
      undone.push(step.text);
      current = step;
    }
    expect(undone).toEqual(["hey yo", "hey ", "hey", ""]);
    expect(history.redo(current)?.text).toBe("hey");
    expect(history.redo(entry("hey"))?.text).toBe("hey ");
  });

  test("a new change clears redo; the stack keeps at most its bound; clear forgets all", () => {
    const history = createDraftHistory(3);
    for (const text of ["a", "b", "c", "d", "e"]) history.record(entry(text), "other");
    const undone: string[] = [];
    let current = entry("f");
    for (let step = history.undo(current); step !== null; step = history.undo(current)) {
      undone.push(step.text);
      current = step;
    }
    expect(undone).toEqual(["e", "d", "c"]);
    history.record(entry("x"), "other");
    expect(history.redo(entry("y"))).toBeNull();
    history.clear();
    expect(history.undo(entry("z"))).toBeNull();
  });

  test("the steps' texts are bounded together: the oldest go first, the newest always stays", () => {
    const history = createDraftHistory(200, 10);
    for (const text of ["aaaa", "bbbb", "cccc"]) history.record(entry(text), "other");
    expect(history.undo(entry("d"))?.text).toBe("cccc");
    expect(history.undo(entry("cccc"))?.text).toBe("bbbb");
    expect(history.undo(entry("bbbb"))).toBeNull();
    const large = createDraftHistory(200, 10);
    large.record(entry("x".repeat(50)), "other");
    expect(large.undo(entry("y"))?.text).toHaveLength(50);
  });
});
