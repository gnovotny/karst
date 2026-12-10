// @vitest-environment jsdom
// The composer's `contenteditable` as a draft (`composer-dom.ts`) under jsdom, which has no editing
// commands: text nodes, chips (one U+FFFC each) and line breaks (`\n`, a closing `<br>` none) as
// draft offsets both ways, the chip beside a collapsed caret, rendering with chips reused, and an edit
// without editing commands keeping the chips outside it. Chrome's native edits run in
// `composer-editor-browser.test.ts`.
import { afterEach, describe, expect, test } from "vitest";

import { catalogPick, type ChatPick } from "../src/chat-pick";
import {
  chipBeside,
  chipPosition,
  draftOffsetOf,
  draftTextOf,
  placeCaret,
  rangeOver,
  readDraft,
  registerChip,
  renderDraft,
  replaceSelection,
  selectionOffsets,
  spliceNodes,
} from "../src/composer-dom";

const M = "￼";
const button = catalogPick("Button");
const card = catalogPick("Card");

afterEach(() => document.body.replaceChildren());

function chipOf(pick: ChatPick): HTMLElement {
  const element = document.createElement("span");
  // Text inside a chip is no draft text.
  element.append(document.createTextNode(pick.kind === "catalog" ? pick.name : "x"));
  registerChip(element, pick);
  return element;
}

/** An editor holding `a<chip Button>b<br>c<br>` inside a wrapper span for `b`. */
function editorWithChip() {
  const editor = document.createElement("div");
  editor.contentEditable = "true";
  const a = document.createTextNode("a");
  const chip = chipOf(button);
  const wrapper = document.createElement("span");
  const b = document.createTextNode("b");
  wrapper.append(b);
  const c = document.createTextNode("c");
  editor.append(a, chip, wrapper, document.createElement("br"), c, document.createElement("br"));
  document.body.append(editor);
  return { editor, a, chip, b, c };
}

describe("draft offsets", () => {
  test("a chip is one U+FFFC, a line break `\\n`, a closing `<br>` nothing; nested text counts", () => {
    const { editor } = editorWithChip();
    expect(draftTextOf(editor)).toBe(`a${M}b\nc`);
    expect(readDraft(editor)).toEqual({ text: `a${M}b\nc`, picks: [button] });
  });

  test("DOM point to offset and back", () => {
    const { editor, a, chip, b, c } = editorWithChip();
    expect(draftOffsetOf(editor, a, 1)).toBe(1);
    expect(draftOffsetOf(editor, editor, 1)).toBe(1);
    expect(draftOffsetOf(editor, editor, 2)).toBe(2);
    // A point inside a chip counts the chip.
    expect(draftOffsetOf(editor, chip.firstChild!, 0)).toBe(2);
    expect(draftOffsetOf(editor, b, 1)).toBe(3);
    expect(draftOffsetOf(editor, c, 0)).toBe(4);
    expect(draftOffsetOf(editor, editor, editor.childNodes.length)).toBe(5);
    expect(chipPosition(editor, chip)).toEqual({ offset: 1, index: 0 });
    for (let offset = 0; offset <= 5; offset += 1) {
      const range = rangeOver(editor, offset, offset);
      expect(draftOffsetOf(editor, range.startContainer, range.startOffset)).toBe(offset);
    }
    // Before and after a chip: boundaries in its parent.
    expect(rangeOver(editor, 1, 2).toString()).toBe("Button");
    // Offset 2 is the point after the chip, not the start of the text after it.
    expect(rangeOver(editor, 2, 2).startContainer).toBe(editor);
    placeCaret(editor, 4);
    expect(selectionOffsets(editor)).toEqual({ anchor: 4, focus: 4, start: 4, end: 4 });
    // A backward selection: its ends as made, its range in text order.
    document.getSelection()!.setBaseAndExtent(c, 1, a, 1);
    expect(selectionOffsets(editor)).toEqual({ anchor: 5, focus: 1, start: 1, end: 5 });
    // Past the end clamps to the end of the last piece, before the closing <br>.
    const end = rangeOver(editor, 9, 9);
    expect([end.startContainer, end.startOffset]).toEqual([c, 1]);
  });

  test("a non-editable element that is no known chip is no draft text; a disabled editor still reads", () => {
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "false");
    const copy = document.createElement("span");
    copy.setAttribute("data-chat-chip", "catalog");
    copy.textContent = "Copied";
    editor.append(document.createTextNode("x"), copy, document.createTextNode("y"));
    expect(draftTextOf(editor)).toBe("xy");
  });
});

describe("chips at the caret", () => {
  test("Backspace takes the chip before, Delete the one after; inside text, none", () => {
    const { editor, a, chip, b } = editorWithChip();
    const at = (container: Node, index: number, backward: boolean): HTMLElement | null => {
      document.getSelection()!.collapse(container, index);
      return chipBeside(editor, backward);
    };
    expect(at(a, 1, false)).toBe(chip);
    expect(at(a, 1, true)).toBeNull();
    expect(at(b, 0, true)).toBe(chip);
    expect(at(b, 1, true)).toBeNull();
    expect(at(a, 0, true)).toBeNull();
    expect(at(chip.firstChild!, 1, true)).toBe(chip);
    // A selection removes no chip.
    document.getSelection()!.setBaseAndExtent(a, 0, b, 0);
    expect(chipBeside(editor, true)).toBeNull();
  });
});

describe("writing", () => {
  test("renders a draft with the shown chips reused, a stray mark dropped and a closing <br>", () => {
    const { editor, chip } = editorWithChip();
    renderDraft(editor, { text: `${M} and ${M}\n`, picks: [button, card] }, chipOf);
    expect(editor.firstChild).toBe(chip);
    expect(readDraft(editor)).toEqual({ text: `${M} and ${M}\n`, picks: [button, card] });
    expect(editor.lastChild?.nodeName).toBe("BR");
    renderDraft(editor, { text: `x${M}y${M}`, picks: [card] }, chipOf);
    expect(readDraft(editor)).toEqual({ text: `x${M}y`, picks: [card] });
  });

  test("an edit without editing commands keeps the chips outside the selection", () => {
    const editor = document.createElement("div");
    document.body.append(editor);
    renderDraft(editor, { text: `a${M}b${M}c`, picks: [button, card] }, chipOf);
    const kept = editor.childNodes[1];
    const range = rangeOver(editor, 2, 4);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    replaceSelection(editor, "x\n");
    expect(readDraft(editor)).toEqual({ text: `a${M}x\nc`, picks: [button] });
    expect(editor.childNodes[1]).toBe(kept);
    expect(selectionOffsets(editor)).toMatchObject({ anchor: 4, focus: 4 });
    // A selection outside the editor: the text goes at the end, with a closing <br>.
    document.getSelection()!.removeAllRanges();
    replaceSelection(editor, "\n");
    expect(draftTextOf(editor)).toBe(`a${M}x\nc\n`);
    expect(editor.lastChild?.nodeName).toBe("BR");
  });

  test("a typed U+FFFC is dropped and the caret after it moves back", () => {
    const editor = document.createElement("div");
    document.body.append(editor);
    const text = document.createTextNode(`a${M}b`);
    editor.append(text);
    document.getSelection()!.collapse(text, 3);
    expect(readDraft(editor)).toEqual({ text: "ab", picks: [] });
    expect(selectionOffsets(editor)).toMatchObject({ anchor: 2, focus: 2 });
  });

  test("nodes spliced over a range leave the caret after them", () => {
    const editor = document.createElement("div");
    document.body.append(editor);
    editor.append(document.createTextNode("use @bu now"));
    spliceNodes(editor, 4, 7, [chipOf(button), document.createTextNode(" ")]);
    expect(readDraft(editor)).toEqual({ text: `use ${M}  now`, picks: [button] });
    expect(selectionOffsets(editor)).toMatchObject({ anchor: 6, focus: 6 });
  });
});
