// A composer draft's text and its chips: `ChatDraft.text` holds U+FFFC where each chip stands and
// `ChatDraft.picks` the chips' picks in that order, so the i-th U+FFFC is the i-th pick. Every
// change of a draft's chips goes through these helpers, so the pairing holds by construction; a
// stored draft is repaired once when read. Plain TS without DOM or Solid.
//
// Example: `{text: "make ￼ use the brand colour from ￼", picks: [header, brandCss]}` sends
// `make @Header use the brand colour from @brand.css` with the two references
// (`serializeDraft`).

import type { ChatPick } from "./chat-pick";
import { tokenMayEndBefore, tokenMayStartAfter, uniqueSpellings } from "./chat-references";

/** U+FFFC OBJECT REPLACEMENT CHARACTER: where a chip stands in a draft's text. */
export const CHIP_MARK = "￼";

/** A draft's text and chips, as the editor and the store exchange them. */
export interface ChipDraft {
  readonly text: string;
  readonly picks: readonly ChatPick[];
}

/** Whether `left` and `right` are the same picks, in order. */
export const samePicks = (left: readonly ChatPick[], right: readonly ChatPick[]): boolean =>
  left.length === right.length && left.every((pick, index) => pick === right[index]);

/** Whether `left` and `right` are the same text and picks. */
export const sameChips = (left: ChipDraft, right: ChipDraft): boolean =>
  left.text === right.text && samePicks(left.picks, right.picks);

/** How many chips `text` marks. */
export function chipCount(text: string): number {
  let count = 0;
  for (const character of text) if (character === CHIP_MARK) count += 1;
  return count;
}

/** What a draft's text holds: nothing, only chips and the spaces beside them, or typed text. */
export type DraftContent = "empty" | "chips" | "text";

export function draftContent(text: string): DraftContent {
  if (text === "") return "empty";
  return text.includes(CHIP_MARK) && !/[^ \uFFFC]/u.test(text) ? "chips" : "text";
}

/** `text` without chip marks: typed, pasted or inserted text never makes a chip. */
export function withoutChipMarks(text: string): string {
  return text.includes(CHIP_MARK) ? text.replaceAll(CHIP_MARK, "") : text;
}

/**
 * `text` and `picks` paired: the leading pairs kept, surplus marks dropped, and one mark appended
 * per surplus pick, spaced apart (after a space when the text does not end in whitespace). The
 * same values when they already pair.
 */
export function pairedDraft(text: string, picks: readonly ChatPick[]): ChipDraft {
  const marks = chipCount(text);
  if (marks === picks.length) return { text, picks };
  if (marks > picks.length) {
    let kept = 0;
    let result = "";
    for (const character of text) {
      if (character !== CHIP_MARK) result += character;
      else if (kept < picks.length) {
        kept += 1;
        result += character;
      }
    }
    return { text: result, picks };
  }
  const surplus = Array.from({ length: picks.length - marks }, () => CHIP_MARK).join(" ");
  const separator = text === "" || /\s$/u.test(text) ? "" : " ";
  return { text: `${text}${separator}${surplus}`, picks };
}

/** The index in `picks` of the chip whose mark is at `offset` of `text` (marks before it). */
function chipIndexAt(text: string, offset: number): number {
  return chipCount(text.slice(0, offset));
}

/**
 * `draft` with `added` chips inserted at text offset `at` (the end when undefined or past it),
 * each followed by a space, and a space before them when the text there does not already
 * separate them.
 */
export function insertChips(draft: ChipDraft, added: readonly ChatPick[], at?: number): ChipDraft {
  if (added.length === 0) return draft;
  const offset = at === undefined || at > draft.text.length ? draft.text.length : Math.max(0, at);
  const before = draft.text.slice(0, offset);
  const after = draft.text.slice(offset);
  const lead = before === "" || /\s$/u.test(before) ? "" : " ";
  const trail = after.startsWith(" ") ? "" : " ";
  const index = chipIndexAt(draft.text, offset);
  return {
    text: `${before}${lead}${added.map(() => CHIP_MARK).join(" ")}${trail}${after}`,
    picks: [...draft.picks.slice(0, index), ...added, ...draft.picks.slice(index)],
  };
}

/**
 * `draft` with a last line, starting at `line`, that holds a chip of `pick` (none when null) and
 * then `comment`. The text before it is kept whole, so a caret there keeps its place.
 */
export function appendComment(
  draft: ChipDraft,
  pick: ChatPick | null,
  comment: string,
): ChipDraft & { readonly line: number } {
  const before = draft.text === "" || draft.text.endsWith("\n") ? draft.text : `${draft.text}\n`;
  return {
    text: `${before}${pick === null ? "" : `${CHIP_MARK} `}${withoutChipMarks(comment)}`,
    picks: pick === null ? draft.picks : [...draft.picks, pick],
    line: before.length,
  };
}

/**
 * `draft` without its `index`-th chip and that chip's mark, and without the space after it where
 * the text before needs none (it is empty or ends in whitespace, as `insertChips` judges it); the
 * same draft when there is none.
 */
export function removeChipAt(draft: ChipDraft, index: number): ChipDraft {
  if (index < 0 || index >= draft.picks.length) return draft;
  let at = -1;
  for (let seen = -1; seen < index; seen += 1) at = draft.text.indexOf(CHIP_MARK, at + 1);
  // An unpaired draft may hold fewer marks than picks.
  if (at < 0) return draft;
  const before = draft.text.slice(0, at);
  const after = draft.text.slice(at + 1);
  return {
    text: before + (/(?:^|\s)$/u.test(before) && after.startsWith(" ") ? after.slice(1) : after),
    picks: draft.picks.filter((_, position) => position !== index),
  };
}

/** `draft` with the chip of `old` (by identity) now standing for `next`. */
export function replaceChip(draft: ChipDraft, old: ChatPick, next: ChatPick): ChipDraft {
  const index = draft.picks.indexOf(old);
  return index < 0
    ? draft
    : { text: draft.text, picks: draft.picks.map((pick, at) => (at === index ? next : pick)) };
}

/** What a chip shows and spells: its label, and the slug fallback for a label with no letters. */
export function chipLabel(pick: ChatPick): { readonly label: string; readonly fallback: string } {
  switch (pick.kind) {
    case "element":
      return { label: pick.label, fallback: "element" };
    case "node":
      return pick.nodeKind === "route"
        ? { label: routePath(pick), fallback: "home" }
        : { label: pick.name === "" ? pick.id : pick.name, fallback: pick.nodeKind };
    case "file":
      return { label: pick.path.slice(pick.path.lastIndexOf("/") + 1), fallback: "file" };
    case "catalog":
      return { label: pick.name, fallback: "component" };
  }
}

/** A route node's path: its id after `route:` (`route:/customers` is `/customers`). */
export function routePath(pick: Extract<ChatPick, { readonly kind: "node" }>): string {
  return pick.id.startsWith("route:") ? pick.id.slice("route:".length) : pick.id;
}

/**
 * The message `text` sends: each chip mark replaced by its pick's spelling (`@` and its label's
 * slug, unique in the message and absent from its typed text as sent), with a space added where the
 * text beside the mark would join the spelling into a longer token. `spellings[i]` is the i-th
 * chip's.
 */
export function serializeDraft(draft: ChipDraft): {
  readonly message: string;
  readonly spellings: readonly string[];
} {
  const paired = pairedDraft(draft.text, draft.picks);
  // The typed text as the message holds it: a spelling, or the space added beside one, keeps a
  // chip's neighbours apart (`x￼@Header` sends `x @Header-2 @Header`).
  const spellings = uniqueSpellings(
    paired.picks.map(chipLabel),
    paired.text.replaceAll(CHIP_MARK, " "),
  );
  const text = paired.text;
  let message = "";
  let index = 0;
  let start = 0;
  for (let at = text.indexOf(CHIP_MARK); at >= 0; at = text.indexOf(CHIP_MARK, start)) {
    message += text.slice(start, at);
    const spelling = spellings[index]!;
    index += 1;
    const next = text.slice(at + 1);
    const lead = tokenMayStartAfter(message) ? "" : " ";
    const trail = next === "" || next.startsWith(CHIP_MARK) || tokenMayEndBefore(next) ? "" : " ";
    message += `${lead}${spelling}${trail}`;
    start = at + 1;
  }
  return { message: message + text.slice(start), spellings };
}

/**
 * `draft` as Send serialises it: the spaces after a final chip dropped, since the one there is
 * the space `insertChips` added. The same draft when it does not end in a chip and spaces.
 */
export function withoutFinalChipSpace(draft: ChipDraft): ChipDraft {
  const text = draft.text.replace(/(?<=\uFFFC) +$/u, "");
  return text === draft.text ? draft : { text, picks: draft.picks };
}

/** The text a sent message shows in the composer's submission rows: its chips spelled. */
export function draftDisplayText(draft: ChipDraft): string {
  return draft.picks.length === 0 && !draft.text.includes(CHIP_MARK)
    ? draft.text
    : serializeDraft(draft).message;
}

// ---------------------------------------------------------------------------------------------
// Undo

/** One undo step: the draft and its caret (a text offset), as the editor emitted them. */
export interface DraftHistoryEntry extends ChipDraft {
  readonly caret: number;
}

/**
 * How a change joins the history: `word` (typing a character that is not whitespace) joins a
 * run of the same; anything else (a space, a line break, a deletion, a chip, a paste) is a step
 * of its own.
 */
export type DraftChangeKind = "word" | "other";

/** At most this many undo steps are kept per editor. */
export const DRAFT_HISTORY_MAX = 200;
/** The undo steps' texts hold at most this many characters together; the oldest go first. */
export const DRAFT_HISTORY_MAX_CHARS = 1_000_000;

/**
 * The editor's own undo stack over serialised drafts: native history cannot be trusted with
 * chips the editor inserts by range mutation. `record` takes each emitted change with the state
 * before it; typing within one word coalesces into one step.
 */
export interface DraftHistory {
  /** Records `before` as the state an undo of this change returns to. */
  record(before: DraftHistoryEntry, kind: DraftChangeKind): void;
  /** The state to return to from `current`, or null when there is none. */
  undo(current: DraftHistoryEntry): DraftHistoryEntry | null;
  /** The state an undo left, or null when there is none. */
  redo(current: DraftHistoryEntry): DraftHistoryEntry | null;
  /** Forgets every step (another draft is shown). */
  clear(): void;
}

export function createDraftHistory(
  max = DRAFT_HISTORY_MAX,
  maxChars = DRAFT_HISTORY_MAX_CHARS,
): DraftHistory {
  let undos: DraftHistoryEntry[] = [];
  let redos: DraftHistoryEntry[] = [];
  let typing = false;
  // The characters `undos` holds; `redos` holds at most as many steps as undo took.
  let held = 0;
  const push = (entry: DraftHistoryEntry): void => {
    undos.push(entry);
    held += entry.text.length;
    while (undos.length > max || (held > maxChars && undos.length > 1))
      held -= undos.shift()!.text.length;
  };
  return {
    record(before, kind) {
      redos = [];
      if (kind === "word" && typing) return;
      typing = kind === "word";
      push(before);
    },
    undo(current) {
      const previous = undos.pop();
      typing = false;
      if (previous === undefined) return null;
      held -= previous.text.length;
      redos.push(current);
      return previous;
    },
    redo(current) {
      const next = redos.pop();
      typing = false;
      if (next === undefined) return null;
      push(current);
      return next;
    },
    clear() {
      undos = [];
      redos = [];
      typing = false;
      held = 0;
    },
  };
}
