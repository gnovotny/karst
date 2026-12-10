// The composer's `contenteditable` as a draft (`composer-draft.ts`). Plain TS over the DOM, no
// Solid.
//
// A draft map is one recursive pass over the editor's children that lists its spans: each node
// that carries draft characters, with the offset where they start. A text node carries its data,
// a registered chip one U+FFFC, and a `<br>` one `\n`, except the `<br>` that ends its parent,
// which only keeps an empty last line visible. Elements a person cannot type into (a chip the
// editor did not register, any `contenteditable="false"` part) carry nothing, nor does anything
// inside them. Every other element is looked through.
//
// The spans lie in document order with ascending starts, so both directions are binary searches:
// - DOM point to offset: the spans that start before the point count whole; a text node holding
//   the point counts up to it. A point inside a chip counts the chip.
// - Offset to DOM point: the last span starting before the offset holds it (offset 0: the first
//   span). In a text node the point is inside it; a chip or line break is before or after.
//
// Example: `a<chip/><span>b</span><br>c<br>` maps to the spans `a`@0, chip@1, `b`@2, `<br>`@3
// and `c`@4, the text "a￼b\nc"; the point after `b` is offset 3, offset 2 is the point after the
// chip.

import type { ChatPick } from "./chat-pick";
import { CHIP_MARK, type ChipDraft } from "./composer-draft";

/** Marks a chip element; its pick is held by the editor's registry. */
export const CHIP_ATTRIBUTE = "data-chat-chip";

const registry = new WeakMap<Node, ChatPick>();

/** Makes `element` the chip of `pick`. */
export function registerChip(element: HTMLElement, pick: ChatPick): void {
  registry.set(element, pick);
  element.contentEditable = "false";
  element.setAttribute(CHIP_ATTRIBUTE, pick.kind);
}

// Node types and the `Range` comparison constant, spelled out so the module needs no DOM globals.
const ELEMENT = 1;
const TEXT = 3;
const START_TO_START = 0;

interface Span {
  readonly node: Node;
  /** The draft offset of the span's first character. */
  readonly from: number;
  readonly size: number;
  /** A chip's pick. */
  readonly pick?: ChatPick;
}

interface DraftMap {
  readonly spans: readonly Span[];
  readonly text: string;
}

/** Whether nothing inside `element` is draft text. */
const sealed = (element: Element): boolean =>
  element.hasAttribute(CHIP_ATTRIBUTE) || element.getAttribute("contenteditable") === "false";

function mapDraft(root: Node): DraftMap {
  const spans: Span[] = [];
  let text = "";
  const add = (node: Node, characters: string, pick?: ChatPick): void => {
    spans.push({ node, from: text.length, size: characters.length, pick });
    text += characters;
  };
  // The root is entered even when it is not editable itself (a disabled editor).
  const enter = (parent: Node): void => {
    for (let child = parent.firstChild; child !== null; child = child.nextSibling) {
      if (child.nodeType === TEXT) {
        add(child, (child as Text).data);
        continue;
      }
      if (child.nodeType !== ELEMENT) continue;
      const pick = registry.get(child);
      if (pick !== undefined) add(child, CHIP_MARK, pick);
      else if ((child as Element).tagName === "BR") {
        if (child.nextSibling !== null) add(child, "\n");
      } else if (!sealed(child as Element)) enter(child);
    }
  };
  enter(root);
  return { spans, text };
}

/** The first index in `spans` whose span fails `before`; `before` holds for a prefix of them. */
function firstNotBefore(spans: readonly Span[], before: (span: Span) => boolean): number {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (before(spans[middle]!)) low = middle + 1;
    else high = middle;
  }
  return low;
}

function offsetOfPoint(root: Node, map: DraftMap, container: Node, index: number): number {
  if (container.nodeType === TEXT) {
    const own = map.spans.find((span) => span.node === container);
    if (own !== undefined) return own.from + Math.min(index, own.size);
  }
  const document = root.ownerDocument ?? (root as Document);
  const point = document.createRange();
  point.setStart(container, index);
  const edge = document.createRange();
  const startsBefore = (span: Span): boolean => {
    edge.setStartBefore(span.node);
    return edge.compareBoundaryPoints(START_TO_START, point) < 0;
  };
  const next = map.spans[firstNotBefore(map.spans, startsBefore)];
  return next === undefined ? map.text.length : next.from;
}

/** The point beside `node` in its parent. */
function besideNode(node: Node, after: boolean): [Node, number] {
  const parent = node.parentNode!;
  const index = Array.prototype.indexOf.call(parent.childNodes, node);
  return [parent, after ? index + 1 : index];
}

function pointOfOffset(root: Node, map: DraftMap, offset: number): [Node, number] {
  const target = Math.min(Math.max(offset, 0), map.text.length);
  const holder =
    map.spans[Math.max(firstNotBefore(map.spans, (span) => span.from < target) - 1, 0)];
  if (holder === undefined) return [root, root.childNodes.length];
  if (holder.node.nodeType === TEXT) return [holder.node, target - holder.from];
  return besideNode(holder.node, target > holder.from);
}

/** The DOM range over draft offsets `start`..`end` of `root`. */
export function rangeOver(root: HTMLElement, start: number, end: number): Range {
  const map = mapDraft(root);
  const range = root.ownerDocument.createRange();
  range.setStart(...pointOfOffset(root, map, start));
  range.setEnd(...pointOfOffset(root, map, end));
  return range;
}

/** The draft offset of the DOM point (`container`, `index`) in `root`. */
export function draftOffsetOf(root: Node, container: Node, index: number): number {
  return offsetOfPoint(root, mapDraft(root), container, index);
}

/** The draft text under `root` as offsets count it (chips as U+FFFC, line breaks as `\n`). */
export function draftTextOf(root: Node): string {
  return mapDraft(root).text;
}

/**
 * The draft map of `editor` after a typed, pasted or composed U+FFFC is taken out of its text
 * nodes: such a mark is text, never a chip. Each goes by `deleteData`, so the DOM's own range
 * rules move a caret after it back by one.
 */
function scrubbedMap(editor: HTMLElement): DraftMap {
  const map = mapDraft(editor);
  let scrubbed = false;
  for (const { node } of map.spans) {
    if (node.nodeType !== TEXT) continue;
    const text = node as Text;
    const marks = [...text.data.matchAll(/￼/gu)].map((match) => match.index);
    for (const at of marks.reverse()) text.deleteData(at, 1);
    scrubbed ||= marks.length > 0;
  }
  return scrubbed ? mapDraft(editor) : map;
}

/** The editor as a draft: its text with a U+FFFC per chip, and the chips' picks in order. */
export function readDraft(editor: HTMLElement): ChipDraft {
  const { spans, text } = scrubbedMap(editor);
  const picks: ChatPick[] = [];
  for (const span of spans) if (span.pick !== undefined) picks.push(span.pick);
  return { text, picks };
}

/** The selection in an editor as draft offsets: its two ends, and the same in text order. */
export interface SelectionOffsets {
  readonly anchor: number;
  readonly focus: number;
  readonly start: number;
  readonly end: number;
}

/** The selection in `editor` as draft offsets; null when either end is outside it. */
export function selectionOffsets(editor: HTMLElement): SelectionOffsets | null {
  const selection = editor.ownerDocument.getSelection();
  const ends = [
    [selection?.anchorNode, selection?.anchorOffset ?? 0],
    [selection?.focusNode, selection?.focusOffset ?? 0],
  ] as const;
  if (!ends.every(([node]) => node != null && editor.contains(node))) return null;
  const map = mapDraft(editor);
  const [anchor, focus] = ends.map(([node, index]) => offsetOfPoint(editor, map, node!, index));
  return {
    anchor: anchor!,
    focus: focus!,
    start: Math.min(anchor!, focus!),
    end: Math.max(anchor!, focus!),
  };
}

/** Puts a collapsed caret at draft offset `offset` of `editor`. */
export function placeCaret(editor: HTMLElement, offset: number): void {
  editor.ownerDocument.getSelection()?.collapse(...pointOfOffset(editor, mapDraft(editor), offset));
}

/**
 * The line box of the collapsed caret at `range`: its own rect, else that of what follows it on its
 * line (the next character, chip or line break), else null, at the draft's end. A caret at an
 * element boundary or after a line break has an empty rect of its own.
 */
function caretBox(range: Range): DOMRect | null {
  const own = range.getBoundingClientRect();
  if (own.height > 0) return own;
  const { startContainer: container, startOffset: offset } = range;
  let next: Node | null;
  if (container.nodeType === TEXT) {
    if (offset < (container as Text).length) return characterBox(container as Text, offset);
    next = container.nextSibling;
  } else next = container.childNodes[offset] ?? null;
  if (next instanceof Element) return nonEmpty(next.getBoundingClientRect());
  if (next !== null && next.nodeType === TEXT && (next as Text).length > 0)
    return characterBox(next as Text, 0);
  return null;
}

function characterBox(text: Text, offset: number): DOMRect | null {
  const range = text.ownerDocument.createRange();
  range.setStart(text, offset);
  range.setEnd(text, offset + 1);
  return nonEmpty(range.getBoundingClientRect());
}

const nonEmpty = (box: DOMRect): DOMRect | null => (box.height > 0 ? box : null);

/**
 * Scrolls `editor` the least that shows the caret's line inside its view less its scroll padding.
 * The editor places the caret through the selection after its own edits, which Chrome, unlike
 * Firefox, does not scroll into view.
 */
export function revealCaret(editor: HTMLElement): void {
  const selection = editor.ownerDocument.getSelection();
  if (selection === null || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  // An engine without layout (jsdom) has no range boxes and nothing to scroll.
  if (!editor.contains(range.startContainer) || typeof range.getBoundingClientRect !== "function")
    return;
  const caret = caretBox(range);
  if (caret === null) {
    editor.scrollTop = editor.scrollHeight;
    return;
  }
  const style = editor.ownerDocument.defaultView?.getComputedStyle(editor);
  const padding = (value: string | undefined): number => Number.parseFloat(value ?? "") || 0;
  const top = editor.getBoundingClientRect().top + editor.clientTop;
  const viewTop = top + padding(style?.scrollPaddingTop);
  const viewBottom = top + editor.clientHeight - padding(style?.scrollPaddingBottom);
  if (caret.bottom > viewBottom) editor.scrollTop += caret.bottom - viewBottom;
  else if (caret.top < viewTop) editor.scrollTop -= viewTop - caret.top;
}

/** Selects everything in `editor`, and nothing of the page around it. */
export function selectAll(editor: HTMLElement): void {
  editor.ownerDocument.getSelection()?.selectAllChildren(editor);
}

/** Inserts `nodes` at the collapsed `range`, in order, splitting a text node it is in. */
function insertAt(range: Range, nodes: readonly Node[]): void {
  let parent = range.startContainer;
  let next: Node | null;
  if (parent.nodeType === TEXT) {
    next = (parent as Text).splitText(range.startOffset);
    parent = next.parentNode!;
  } else next = parent.childNodes[range.startOffset] ?? null;
  for (const node of nodes) parent.insertBefore(node, next);
}

const lineBreak = (document: Document): HTMLBRElement => document.createElement("br");

/**
 * A closing `<br>` exactly when the draft ends in a line break, so its last (empty) line shows. A
 * browser's own delete may leave one elsewhere, which would put the placeholder after the chips on
 * the next line.
 */
export function closeLastLine(editor: HTMLElement): void {
  const last = editor.lastChild;
  const closed = last?.nodeName === "BR";
  if (closed === draftTextOf(editor).endsWith("\n")) return;
  if (closed) last!.remove();
  else editor.append(lineBreak(editor.ownerDocument));
}

/** `text` as HTML that shows it as text. */
const htmlText = (text: string): string =>
  text.replace(/[&<>]/gu, (character) => `&#${String(character.charCodeAt(0))};`);

/**
 * Runs the browser's editing command for putting `text` over the selection, which keeps its own
 * caret, spelling and composition handling; false where there is none (jsdom). Text with a line
 * break goes in as HTML: as `insertText` it would be split into blocks, while as HTML each newline
 * stays inside the text of the `white-space: pre-wrap` surface.
 */
function editingCommand(document: Document, text: string): boolean {
  const [command, value] =
    text === ""
      ? ["delete", ""]
      : text.includes("\n")
        ? ["insertHTML", htmlText(text)]
        : ["insertText", text];
  return "execCommand" in document && document.execCommand(command, false, value);
}

/**
 * Replaces the selection with `text` (at the end when the selection is outside the editor), the
 * caret after it. Where the browser has no editing commands the range is edited directly, which
 * leaves the chips outside it in place.
 */
export function replaceSelection(editor: HTMLElement, text: string): void {
  const map = scrubbedMap(editor);
  const selected = selectionOffsets(editor);
  const start = selected?.start ?? map.text.length;
  const end = selected?.end ?? map.text.length;
  const selection = editor.ownerDocument.getSelection();
  if (selected === null) selection?.collapse(...pointOfOffset(editor, map, start));
  if (!editingCommand(editor.ownerDocument, text)) {
    const range = rangeOver(editor, start, end);
    range.deleteContents();
    if (text !== "") insertAt(range, [editor.ownerDocument.createTextNode(text)]);
  }
  closeLastLine(editor);
  // A native delete may leave the caret before the previous newline: the edit decides its place.
  placeCaret(editor, start + text.length);
}

/**
 * Puts `nodes` (chips and text) over draft offsets `start`..`end` of `editor`, the caret after
 * them. A range mutation outside native history: the editor's own history records it.
 */
export function spliceNodes(
  editor: HTMLElement,
  start: number,
  end: number,
  nodes: readonly Node[],
): void {
  const range = rangeOver(editor, start, end);
  range.deleteContents();
  insertAt(range, nodes);
  const last = nodes.at(-1);
  if (last !== undefined) editor.ownerDocument.getSelection()?.collapse(...besideNode(last, true));
}

/**
 * The chip a deletion key removes whole at a collapsed caret in `editor`: the chip the caret is
 * in, else the chip that is the draft character right before the caret (`backward`, Backspace) or
 * right after it (Delete).
 */
export function chipBeside(editor: HTMLElement, backward: boolean): HTMLElement | null {
  const caret = editor.ownerDocument.getSelection();
  if (caret === null || !caret.isCollapsed) return null;
  const { focusNode, focusOffset } = caret;
  if (focusNode === null || !editor.contains(focusNode)) return null;
  for (let up: Node = focusNode; up !== editor; up = up.parentNode!)
    if (registry.has(up)) return up as HTMLElement;
  const map = mapDraft(editor);
  const offset = offsetOfPoint(editor, map, focusNode, focusOffset);
  const wanted = backward ? offset - 1 : offset;
  const span = map.spans.find(
    (candidate) => candidate.pick !== undefined && candidate.from === wanted,
  );
  return (span?.node as HTMLElement | undefined) ?? null;
}

/** Where `chip` stands in `editor`'s draft: its offset and its index among the chips; null if absent. */
export function chipPosition(
  editor: HTMLElement,
  chip: Node,
): { readonly offset: number; readonly index: number } | null {
  const chips = mapDraft(editor).spans.filter((span) => span.pick !== undefined);
  const index = chips.findIndex((span) => span.node === chip);
  return index < 0 ? null : { offset: chips[index]!.from, index };
}

/**
 * Renders `draft` into `editor`: its text, one chip per U+FFFC paired with its pick in order (a
 * mark without a pick is dropped), and a closing `<br>` when it ends in a line break. A chip the
 * editor already shows for a pick is moved, not made again (the earliest first when a pick shows
 * more than once); `chip(pick)` makes the others.
 */
export function renderDraft(
  editor: HTMLElement,
  draft: ChipDraft,
  chip: (pick: ChatPick) => HTMLElement,
): void {
  const document = editor.ownerDocument;
  const shown = mapDraft(editor).spans.filter((span) => span.pick !== undefined);
  const parts = draft.text.split(CHIP_MARK);
  const paired = Math.min(draft.picks.length, parts.length - 1);
  const nodes: Node[] = [];
  const write = (text: string): void => {
    if (text !== "") nodes.push(document.createTextNode(text));
  };
  for (let index = 0; index < paired; index += 1) {
    write(parts[index]!);
    const pick = draft.picks[index]!;
    const reuse = shown.findIndex((span) => span.pick === pick);
    nodes.push(reuse < 0 ? chip(pick) : shown.splice(reuse, 1)[0]!.node);
  }
  write(parts.slice(paired).join(""));
  if (draft.text.endsWith("\n")) nodes.push(lineBreak(document));
  editor.replaceChildren(...nodes);
}
