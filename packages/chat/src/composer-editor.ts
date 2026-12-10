// The composer's editing behaviour over its `contenteditable`. Every typed character and line break
// is taken from `beforeinput` and inserted by the editor itself (`composer-dom.ts`), so the draft
// and its chips stay in step; keys that belong to an input method are left alone; Backspace or
// Delete next to a chip removes the chip whole; paste inserts plain text; and a draft changed
// elsewhere is shown with the caret kept at its offset. The `@` list is the composer's
// (`composer-picker.tsx`): it reads `mention()` and inserts through `replaceWithChips`. Dictated
// words show beside the editor (`composer-input.tsx`) and reach it as a draft changed elsewhere
// (`show`), one undo step.
//
// Undo is the editor's own (`createDraftHistory`), not the browser's: chips go in by range
// mutation, which native history does not record, and Chromium's undo of `insertHTML` next to
// chips is unreliable. Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y and the `historyUndo`/`historyRedo`
// input types all use it. Plain TS over the DOM, no Solid: `chat.tsx` mounts it on its
// `contenteditable`.

import type { ChatPick } from "./chat-pick";
import {
  CHIP_MARK,
  chipCount,
  createDraftHistory,
  removeChipAt,
  samePicks,
  serializeDraft,
  withoutChipMarks,
  type ChipDraft,
  type DraftChangeKind,
  type DraftHistoryEntry,
} from "./composer-draft";
import {
  chipBeside,
  chipPosition,
  closeLastLine,
  placeCaret,
  readDraft,
  renderDraft,
  replaceSelection,
  revealCaret,
  selectAll,
  selectionOffsets,
  spliceNodes,
} from "./composer-dom";

/** An `@` being typed before the caret: the text offsets of `@query`, and the query. */
export interface MentionQuery {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

/**
 * The longest `@` query, in characters. Longer than any component name or file name a person
 * types to find one; past it the `@` is taken for prose and the list closes.
 */
const MENTION_QUERY_MAX = 48;

const isSpace = (character: string): boolean => /\s/u.test(character);

/**
 * The `@` query that ends at `caret` in `text`, or null: an `@` at the start or after whitespace,
 * then up to {@link MENTION_QUERY_MAX} characters that are neither whitespace, `@` nor a chip.
 * Found by stepping back from the caret to the `@`.
 */
export function mentionBefore(text: string, caret: number): MentionQuery | null {
  const floor = Math.max(0, caret - MENTION_QUERY_MAX - 1);
  for (let at = caret - 1; at >= floor; at -= 1) {
    const character = text[at]!;
    if (character === "@") {
      if (at > 0 && !isSpace(text[at - 1]!)) return null;
      return { start: at, end: caret, query: text.slice(at + 1, caret) };
    }
    if (character === CHIP_MARK || isSpace(character)) return null;
  }
  return null;
}

export interface ComposerEditorOptions {
  /** The chip element of `pick` (`composer-chips.ts`). */
  chip(pick: ChatPick): HTMLElement;
  /** A change the person made, with how it joins the undo history. */
  change(draft: ChipDraft, kind: DraftChangeKind): void;
  /** Runs first on each key outside composition (the `@` list, a host's completion); true consumes it. */
  keydown?(event: KeyboardEvent): boolean;
  /** Enter outside composition and the `@` list. */
  submit(event: KeyboardEvent): void;
  /** The caret moved or the text changed (the `@` list follows). */
  selection?(): void;
  /** The editor lost the focus and did not get it back within {@link LEAVE_AFTER_MS} (the `@` list closes). */
  blur?(): void;
  disabled(): boolean;
}

export interface ComposerEditor {
  /**
   * Shows `draft` when it differs from what the editor last emitted (restore, move, a pick landing,
   * a prefill), the caret kept by offset, or where `land` put it; deferred while a composition
   * runs. `reset` (another draft is shown) forgets the undo history; otherwise the change is one
   * undo step.
   */
  show(draft: ChipDraft, reset: boolean): void;
  /** Where the caret was when the editor last had it; null before it had one. */
  savedCaret(): number | null;
  /** The next draft shown elsewhere puts the caret at `offset`: after a pick that landed at it. */
  land(offset: number): void;
  /** The `@` query before a collapsed caret, or null. */
  mention(): MentionQuery | null;
  /** Replaces text offsets `start`..`end` with chips of `picks`, each followed by a space. */
  replaceWithChips(start: number, end: number, picks: readonly ChatPick[]): void;
  /** Removes `chip` (an element of this editor) and emits. */
  removeChip(chip: HTMLElement): void;
  /** Focuses the editor, the caret at `caret` (its saved place, else the end, when undefined). */
  focus(caret?: number): void;
  undo(): boolean;
  redo(): boolean;
  /** Whether a composition is running. */
  composing(): boolean;
  dispose(): void;
}

/**
 * Whether `userAgent` is WebKit's own engine: Safari, and every iOS browser (CriOS, FxiOS), which
 * must use it. Chromium also says `AppleWebKit`, so `Chrome/`, `Chromium/`, `Edg/` or `Android`
 * rules it out; iPadOS Safari's desktop mode reads as macOS Safari, which is WebKit too. A user
 * agent check, not feature detection: the composition bug below has no feature to detect.
 */
export function isWebKitEngine(userAgent: string): boolean {
  return /AppleWebKit\//u.test(userAgent) && !/Chrome\/|Chromium\/|Edg\/|Android/u.test(userAgent);
}

/**
 * A key the input method owns: the browser routes it to the IME buffer. The key that opens a
 * composition arrives before `compositionstart` and without `isComposing`; Chromium gives it
 * keyCode 229 and others the key name "Process".
 */
export const forInputMethod = (event: KeyboardEvent): boolean =>
  event.key === "Process" || event.keyCode === 229 || event.isComposing;

/**
 * How soon after a composition ends a WebKit Enter still belongs to it, ms. WebKit sends the
 * committing Enter in the same or the next task; 100 ms covers a busy main thread and is shorter
 * than a person's deliberate second Enter.
 */
const COMPOSITION_ENTER_MS = 100;

/**
 * Judges the unmarked Enter with which WebKit commits a composition after `compositionend`: call
 * `ended` then, and `commits` with each key down, which ends the window.
 */
export function compositionEnter(
  webkit = typeof navigator !== "undefined" && isWebKitEngine(navigator.userAgent),
): { readonly ended: () => void; readonly commits: (event: KeyboardEvent) => boolean } {
  let end: number | undefined;
  return {
    ended() {
      end = Date.now();
    },
    commits(event) {
      const ended = end;
      end = undefined;
      return (
        webkit &&
        event.key === "Enter" &&
        ended !== undefined &&
        Date.now() - ended < COMPOSITION_ENTER_MS
      );
    },
  };
}

/**
 * How long a lost focus may take to come back before the editor counts as left, ms. A menu or
 * dialog that closes hands the focus back within a frame or two; 150 ms leaves room for a slow
 * frame and still closes the `@` list as a direct answer to leaving.
 */
export const LEAVE_AFTER_MS = 150;

/** What a key asks of the editor, before it checks whether that applies here. */
export type KeyCommand =
  | "undo"
  | "redo"
  | "select-all"
  | "delete-backward"
  | "delete-forward"
  | "line-break"
  | "submit";

/** The editor's command for `event`, or null for a key it leaves to the browser. */
export function keyCommand(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
): KeyCommand | null {
  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    const key = event.key.toLowerCase();
    if (key === "z") return event.shiftKey ? "redo" : "undo";
    if (key === "y") return "redo";
    // The draft only, not the page around the editor.
    if (key === "a" && !event.shiftKey) return "select-all";
  }
  switch (event.key) {
    case "Backspace":
      return "delete-backward";
    case "Delete":
      return "delete-forward";
    case "Enter":
      return event.shiftKey ? "line-break" : "submit";
    default:
      return null;
  }
}

export function createComposerEditor(
  editor: HTMLElement,
  options: ComposerEditorOptions,
): ComposerEditor {
  // Read `editor.ownerDocument` at each use: a node cloned from a template belongs to the
  // template's document until it is attached.
  const history = createDraftHistory();
  const composition = compositionEnter(
    isWebKitEngine(editor.ownerDocument.defaultView?.navigator.userAgent ?? ""),
  );
  // What the editor last emitted or showed.
  let emitted: DraftHistoryEntry = { text: "", picks: [], caret: 0 };
  // The state an undo of the next change returns to: `emitted` outside a composition, the state
  // before it while one runs.
  let undoBase: DraftHistoryEntry = emitted;
  let composing = false;
  // A native edit the editor makes fires `input` synchronously: that emit is the editor's own,
  // with the change's kind.
  let ownEdit = false;
  let deferred: { readonly draft: ChipDraft; readonly reset: boolean } | undefined;
  let saved: number | null = null;
  let landing: number | undefined;
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;

  const focused = (): boolean => editor.ownerDocument.activeElement === editor;
  const caretNow = (): number | null => selectionOffsets(editor)?.focus ?? null;
  // After an edit or a caret the editor placed itself: the browser scrolls only its own moves.
  const reveal = (): void => {
    if (focused()) revealCaret(editor);
  };
  const rememberCaret = (): void => {
    const caret = caretNow();
    if (caret !== null) saved = caret;
  };

  const emit = (kind: DraftChangeKind): void => {
    const next = readDraft(editor);
    // Typing keeps the picks array, so whatever is keyed on it reads nothing again.
    const picks = samePicks(next.picks, emitted.picks) ? emitted.picks : next.picks;
    if (next.text === emitted.text && picks === emitted.picks) return;
    const caret = caretNow() ?? next.text.length;
    if (!composing) history.record(undoBase, kind);
    emitted = { text: next.text, picks, caret };
    if (!composing) undoBase = emitted;
    saved = caret;
    options.change({ text: emitted.text, picks: emitted.picks }, kind);
    options.selection?.();
  };

  /** `text` over the selection, emitted as one change of `kind`. */
  const typeText = (text: string, kind: DraftChangeKind): void => {
    ownEdit = true;
    try {
      replaceSelection(editor, text);
    } finally {
      ownEdit = false;
    }
    reveal();
    emit(kind);
  };

  const restore = (entry: DraftHistoryEntry): void => {
    renderDraft(editor, entry, options.chip);
    emitted = entry;
    undoBase = entry;
    if (focused()) placeCaret(editor, entry.caret);
    reveal();
    saved = entry.caret;
    options.change({ text: entry.text, picks: entry.picks }, "other");
    options.selection?.();
  };

  const show = (draft: ChipDraft, reset: boolean): void => {
    if (reset) history.clear();
    if (draft.text === emitted.text && samePicks(draft.picks, emitted.picks)) {
      // The draft the editor emitted: adopt its picks array so the next emit keeps it.
      emitted = { ...emitted, picks: draft.picks };
      if (!composing) undoBase = emitted;
      return;
    }
    if (composing) {
      deferred = { draft, reset: reset || deferred?.reset === true };
      return;
    }
    const hadFocus = focused();
    const selection = hadFocus ? selectionOffsets(editor) : null;
    if (!reset) history.record(emitted, "other");
    renderDraft(editor, draft, options.chip);
    const length = draft.text.length;
    const caret = reset ? length : Math.min(landing ?? selection?.focus ?? saved ?? length, length);
    landing = undefined;
    emitted = { text: draft.text, picks: draft.picks, caret };
    undoBase = emitted;
    saved = reset ? null : caret;
    if (hadFocus) placeCaret(editor, caret);
    reveal();
    options.selection?.();
  };

  // As `removeChipAt` on the draft: the space after the chip goes with it where none is needed.
  const removeChip = (chip: HTMLElement): void => {
    const draft = readDraft(editor);
    const position = chipPosition(editor, chip);
    if (position === null) return;
    renderDraft(editor, removeChipAt(draft, position.index), options.chip);
    placeCaret(editor, position.offset);
    reveal();
    emit("other");
  };

  const step = (direction: "undo" | "redo"): boolean => {
    const current = { ...emitted, caret: caretNow() ?? emitted.caret };
    const entry = direction === "undo" ? history.undo(current) : history.redo(current);
    if (entry === null) return false;
    restore(entry);
    return true;
  };

  const onBeforeInput = (event: InputEvent): void => {
    if (options.disabled() || composing || event.isComposing) return;
    switch (event.inputType) {
      case "insertText": {
        if (!event.data) return;
        event.preventDefault();
        const text = withoutChipMarks(event.data);
        if (text !== "") typeText(text, /^\S$/u.test(text) ? "word" : "other");
        return;
      }
      case "insertLineBreak":
      case "insertParagraph":
        event.preventDefault();
        typeText("\n", "other");
        return;
      case "historyUndo":
      case "historyRedo":
        event.preventDefault();
        step(event.inputType === "historyUndo" ? "undo" : "redo");
        return;
      // A dropped chip would be a copy the editor does not know; paste carries text.
      case "insertFromDrop":
      case "deleteByDrag":
        event.preventDefault();
        return;
      default:
        // No rich text: bold, italic and the other formats do nothing.
        if (event.inputType.startsWith("format")) event.preventDefault();
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (options.disabled() || composing || forInputMethod(event)) return;
    // WebKit may send the Enter that commits a composition after `compositionend`, unmarked. That
    // Enter sends, chooses and breaks nothing. Other engines mark the key, and there a dead-key
    // accent or a keyboard's word commit must not eat the next Enter.
    if (composition.commits(event)) {
      event.preventDefault();
      return;
    }
    if (options.keydown?.(event) === true) return;
    const command = keyCommand(event);
    switch (command) {
      case "undo":
      case "redo":
        event.preventDefault();
        step(command);
        return;
      case "select-all":
        event.preventDefault();
        selectAll(editor);
        return;
      case "delete-backward":
      case "delete-forward": {
        const chip = chipBeside(editor, command === "delete-backward");
        if (chip === null) return;
        event.preventDefault();
        removeChip(chip);
        return;
      }
      case "line-break":
        event.preventDefault();
        typeText("\n", "other");
        return;
      case "submit":
        event.preventDefault();
        options.submit(event);
        return;
      default:
    }
  };

  // Copy writes the selected chips as their spellings, so pasted text reads as it would be sent.
  const copy = (event: ClipboardEvent, cut: boolean): void => {
    const range = selectionOffsets(editor);
    if (range === null || range.start === range.end || event.clipboardData === null) return;
    const draft = readDraft(editor);
    const before = chipCount(draft.text.slice(0, range.start));
    const text = draft.text.slice(range.start, range.end);
    const picks = draft.picks.slice(before, before + chipCount(text));
    event.preventDefault();
    event.clipboardData.setData("text/plain", serializeDraft({ text, picks }).message);
    if (cut && !options.disabled()) typeText("", "other");
  };
  // Paste inserts plain text only; a typed or pasted U+FFFC never makes a chip.
  const paste = (event: ClipboardEvent): void => {
    event.preventDefault();
    if (options.disabled() || event.clipboardData === null) return;
    const text = withoutChipMarks(
      event.clipboardData.getData("text/plain").replace(/\r\n?/gu, "\n"),
    );
    if (text !== "") typeText(text, "other");
  };

  const compositionEnded = (): void => {
    composing = false;
    composition.ended();
    emit("other");
    // The composed text was emitted while composing: the whole composition is one undo step.
    if (undoBase !== emitted) {
      history.record(undoBase, "other");
      undoBase = emitted;
    }
    const pending = deferred;
    deferred = undefined;
    if (pending !== undefined) show(pending.draft, pending.reset);
  };
  // The editor counts as left only when the focus stays away: a menu that hands it back in time
  // keeps the `@` list it opened open. A press on that list never takes the focus.
  const blurred = (): void => {
    composing = false;
    clearTimeout(leaveTimer);
    leaveTimer = setTimeout(() => {
      if (!editor.ownerDocument.hasFocus() || !focused()) options.blur?.();
    }, LEAVE_AFTER_MS);
  };
  const caretMoved = (): void => {
    if (!focused()) return;
    rememberCaret();
    options.selection?.();
  };

  const listening = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(
    type: K,
    listener: (event: HTMLElementEventMap[K]) => void,
  ): void => editor.addEventListener(type, listener, { signal: listening.signal });
  on("beforeinput", onBeforeInput);
  on("input", () => {
    if (ownEdit) return;
    if (!composing) closeLastLine(editor);
    emit("other");
  });
  on("keydown", onKeyDown);
  on("compositionstart", () => {
    composing = true;
  });
  on("compositionend", compositionEnded);
  on("paste", paste);
  on("copy", (event) => copy(event, false));
  on("cut", (event) => copy(event, true));
  on("drop", (event) => event.preventDefault());
  on("blur", blurred);
  on("click", caretMoved);
  on("keyup", caretMoved);
  on("focus", caretMoved);
  editor.ownerDocument.addEventListener("selectionchange", caretMoved, {
    signal: listening.signal,
  });

  return {
    show,
    savedCaret: () => saved,
    land(offset) {
      landing = offset;
    },
    mention() {
      const selection = selectionOffsets(editor);
      if (selection === null || selection.start !== selection.end) return null;
      return mentionBefore(readDraft(editor).text, selection.focus);
    },
    replaceWithChips(start, end, picks) {
      const document = editor.ownerDocument;
      const nodes = picks.flatMap((pick) => [options.chip(pick), document.createTextNode(" ")]);
      if (!focused()) editor.focus({ preventScroll: true });
      spliceNodes(editor, start, end, nodes);
      reveal();
      emit("other");
    },
    removeChip,
    focus(caret) {
      editor.focus({ preventScroll: true });
      const length = emitted.text.length;
      placeCaret(editor, Math.min(caret ?? saved ?? length, length));
      reveal();
      rememberCaret();
    },
    undo: () => step("undo"),
    redo: () => step("redo"),
    composing: () => composing,
    dispose() {
      clearTimeout(leaveTimer);
      listening.abort();
    },
  };
}
