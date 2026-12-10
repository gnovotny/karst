// Typing into the composer's `contenteditable` input under jsdom, which has no editing commands:
// the text replaces the input's text, its chips kept before it, with the caret at its end; the
// input event the editor serialises follows (`composer-editor.ts`).
import { flush } from "solid-js";

import { CHIP_ATTRIBUTE, draftTextOf } from "../../src/composer-dom";

/** Replaces the input's text with `value` after its chips, the caret at its end. */
export function typeInto(input: Element, value: string): void {
  const editor = input as HTMLElement;
  editor.focus();
  const chips = [...editor.childNodes].filter(
    (node) => node.nodeType === 1 && (node as Element).hasAttribute(CHIP_ATTRIBUTE),
  );
  const text = editor.ownerDocument.createTextNode(value);
  editor.replaceChildren(...chips, text);
  editor.ownerDocument.getSelection()!.collapse(text, value.length);
  editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
  flush();
}

/** The input's text as the draft holds it (a chip as U+FFFC). */
export function inputValue(input: Element): string {
  return draftTextOf(input);
}
