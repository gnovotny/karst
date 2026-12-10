// The composer's input: a `contenteditable` editor (`composer-editor.ts`) over one draft and its
// chips (`composer-chips.ts`), with a placeholder. It grows by CSS `max-height` (its class).
//
// The editor writes each change of the person's into the store at once (text and chips together);
// a draft changed elsewhere (restore, move, a pick landing, a prefill) is shown when it differs
// from what the editor last wrote, the caret kept by offset, never during a composition.
//
// Dictated words (`dictation.ts`) never enter the editor while they may still change, so its
// offsets and undo history never see them. Instead an overlay covers the input: a read-only copy
// of the draft, then the words (those not final yet dimmed), then a caret. Keys still reach the
// editor underneath, and a press on the overlay focuses the editor at the draft's end.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createSignal,
  onCleanup,
  Repeat,
  Show,
  untrack,
  type Accessor,
} from "solid-js";

import { useChat } from "./chat-controller";
import { elementPickNumber, isElementPick, type ChatPick } from "./chat-pick";
import { createChip, updateChip, type ChipActions, type ChipMarks } from "./composer-chips";
import { draftContent, type ChipDraft, type DraftChangeKind } from "./composer-draft";
import { createComposerEditor, type ComposerEditor, type MentionQuery } from "./composer-editor";
import type { DictationWords } from "./dictation";

export interface ComposerInputProps {
  /** The draft shown and the key it is under: a new key forgets the undo history. */
  readonly draft: Accessor<ChipDraft>;
  readonly draftKey: Accessor<unknown>;
  /** A change the person made. */
  readonly change: (draft: ChipDraft, kind: DraftChangeKind) => void;
  readonly keydown?: (event: KeyboardEvent) => boolean;
  readonly submit: (event: KeyboardEvent) => void;
  /** The caret moved, the text changed or the input lost focus; the `@` query before the caret (null: none). */
  readonly mention?: (query: MentionQuery | null) => void;
  readonly label: string;
  readonly placeholder?: string;
  /** Screen-reader text describing the input, linked by `aria-describedby`. */
  readonly hint?: string;
  readonly disabled: boolean;
  /** Static class literal of the editable surface. */
  readonly class?: string;
  /** Attributes on the chips' parts (Helm's marks). */
  readonly marks?: ChipMarks;
  readonly ref?: (editor: ComposerEditor, element: HTMLDivElement) => void;
  /** The words of a running dictation, shown after the draft. */
  readonly dictation?: Accessor<DictationWords | null>;
}

const INPUT_CLASS =
  "min-h-9 w-full overflow-y-auto rounded-md border border-border px-2 py-1 whitespace-pre-wrap break-words text-foreground outline-none";

let hints = 0;

/**
 * Keeps `--chat-composer-above` and `--chat-composer-below` on the input: how many pixels of its
 * text are scrolled out of view above and below it, which the UI stylesheet's fades on
 * `.chat-composer-input` read. Measured on a scroll, a change to its content and a change to its
 * size; each written only when it changes.
 */
function trackHiddenText(element: HTMLElement): () => void {
  let above = -1;
  let below = -1;
  const update = (): void => {
    const nowAbove = Math.max(0, Math.round(element.scrollTop));
    const nowBelow = Math.max(
      0,
      Math.round(element.scrollHeight - element.clientHeight - element.scrollTop),
    );
    if (nowAbove !== above) {
      above = nowAbove;
      element.style.setProperty("--chat-composer-above", `${String(above)}px`);
    }
    if (nowBelow !== below) {
      below = nowBelow;
      element.style.setProperty("--chat-composer-below", `${String(below)}px`);
    }
  };
  update();
  element.addEventListener("scroll", update, { passive: true });
  const content = new MutationObserver(update);
  content.observe(element, { childList: true, characterData: true, subtree: true });
  const size = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
  size?.observe(element);
  return () => {
    element.removeEventListener("scroll", update);
    content.disconnect();
    size?.disconnect();
  };
}

/** The editable surface's state attributes: a disabled input is neither editable nor a tab stop. */
const surfaceState = (disabled: boolean) =>
  disabled
    ? ({ "aria-disabled": "true", contenteditable: "false", tabindex: -1 } as const)
    : ({ "aria-disabled": "false", contenteditable: "true", tabindex: 0 } as const);

/** The composer's `contenteditable` input over `props.draft`. */
export function ComposerInput(props: ComposerInputProps): JSX.Element {
  const { picks } = useChat("ChatComposer");
  const hintId = `chat-composer-hint-${String((hints += 1))}`;
  let element!: HTMLDivElement;
  let editor: ComposerEditor | undefined;
  const marks = untrack(() => props.marks);
  // The chips this editor made, so a state change updates them in place.
  const chips = new Map<ChatPick, HTMLElement>();
  const view = (pick: ChatPick) => {
    const index = untrack(picks.picks).indexOf(pick);
    return {
      state: index < 0 ? undefined : untrack(picks.states)[index]?.kind,
      number:
        index < 0 || !isElementPick(pick)
          ? undefined
          : elementPickNumber(untrack(picks.picks), pick),
      owner: picks.ownerNotice(pick),
      reselectDisabled: untrack(picks.pickUnavailable) !== null,
    };
  };
  const actions: ChipActions = {
    remove(chip) {
      if (editor === undefined) return;
      editor.removeChip(chip);
      editor.focus();
    },
    reselect: (pick) => picks.selectOne(pick),
  };
  const chip = (pick: ChatPick): HTMLElement => {
    const made = createChip(element.ownerDocument, pick, actions, view(pick), marks);
    chips.set(pick, made);
    return made;
  };
  const [content, setContent] = createSignal(draftContent(untrack(props.draft).text), {
    ownedWrite: true,
  });

  let stopTracking: (() => void) | undefined;
  const mount = (node: HTMLDivElement): void => {
    element = node;
    editor = createComposerEditor(node, {
      chip,
      change: (draft, kind) => {
        setContent(draftContent(draft.text));
        props.change(draft, kind);
      },
      keydown: (event) => props.keydown?.(event) === true,
      submit: (event) => props.submit(event),
      selection: () => props.mention?.(editor?.mention() ?? null),
      blur: () => props.mention?.(null),
      disabled: () => props.disabled,
    });
    props.ref?.(editor, node);
    stopTracking = trackHiddenText(node);
  };
  // Under the component's owner: a ref can run without one while hydrating.
  picks.useCaret(
    () => editor?.savedCaret() ?? null,
    (offset) => editor?.land(offset),
  );
  onCleanup(() => {
    editor?.dispose();
    stopTracking?.();
  });

  // A draft changed elsewhere, or another draft shown.
  let shownKey: unknown;
  createEffect(
    () => ({ draft: props.draft(), key: props.draftKey() }),
    ({ draft, key }) => {
      if (editor === undefined) return;
      const reset = key !== shownKey;
      shownKey = key;
      editor.show(draft, reset);
      setContent(draftContent(draft.text));
      for (const pick of chips.keys()) if (!draft.picks.includes(pick)) chips.delete(pick);
    },
  );
  // Each chip shows its pick's state on the page and its owner notice.
  createEffect(
    () => ({ states: picks.states(), list: picks.picks(), unavailable: picks.pickUnavailable() }),
    () => {
      for (const [pick, made] of chips) updateChip(made, pick, actions, view(pick), marks);
    },
  );

  const words = (): DictationWords | null => props.dictation?.() ?? null;
  // The placeholder shows while the draft holds no typed text, and not over dictated words: at the
  // input's start when it is empty, after the last chip (the UI stylesheet's `::after`, which the
  // draft never reads) when it holds only chips.
  const placeholder = (where: "empty" | "chips"): string | undefined =>
    content() === where && words() === null ? props.placeholder : undefined;
  // A press on the dictation cover puts the caret at the draft's end, the focus kept in the input.
  const pressCover = (event: PointerEvent): void => {
    event.preventDefault();
    editor?.focus(untrack(props.draft).text.length);
  };

  return (
    <div
      class="relative flex min-w-0 flex-1"
      data-conversation-dictating={words() === null ? undefined : ""}
    >
      <Show when={placeholder("empty") !== undefined}>
        <span
          aria-hidden="true"
          data-conversation-placeholder=""
          class="pointer-events-none absolute start-2 top-1.5 select-none text-muted-foreground"
        >
          {placeholder("empty")}
        </span>
      </Show>
      <div
        ref={mount}
        role="textbox"
        aria-multiline="true"
        aria-label={props.label}
        aria-placeholder={props.placeholder}
        aria-describedby={props.hint === undefined ? undefined : hintId}
        {...surfaceState(props.disabled)}
        spellcheck={true}
        data-conversation-input=""
        data-placeholder-after={placeholder("chips")}
        class={props.class ?? INPUT_CLASS}
      />
      <Show when={words()}>
        {(heard) => (
          <DictationCover
            class={`${props.class ?? INPUT_CLASS} composer-dictation`}
            words={heard()}
            draft={props.draft().text}
            source={element}
            press={pressCover}
          />
        )}
      </Show>
      <span id={hintId} class="sr-only">
        {props.hint ?? ""}
      </span>
    </div>
  );
}

/**
 * The cover over the input while dictated words show: what the input shows now, copied read-only
 * with its chips, then the words (the last `interim` dimmed as not final yet), then a caret. It
 * follows its end as words arrive; a press on it focuses the input instead.
 */
function DictationCover(props: {
  /** Its class: the input's, and the cover's own. */
  readonly class: string;
  readonly words: DictationWords;
  /** The draft's text, which the copy follows. */
  readonly draft: string;
  /** The input whose content is copied. */
  readonly source: HTMLElement;
  readonly press: (event: PointerEvent) => void;
}): JSX.Element {
  let cover!: HTMLDivElement;
  let copy!: HTMLDivElement;
  createEffect(
    () => props.draft,
    () => {
      const twin = props.source.cloneNode(true);
      // The input's closing <br> shows its empty last line; inline here it would push the words
      // down a line.
      if (twin.lastChild?.nodeName === "BR") twin.lastChild.remove();
      copy.replaceChildren(...twin.childNodes);
    },
  );
  createEffect(
    () => props.words,
    () => {
      cover.scrollTop = cover.scrollHeight;
    },
  );
  // After a draft ending in a visible character the words follow a space.
  const spaced = (): boolean => /\S$/u.test(props.draft);
  // The last `interim` words may still change.
  const interim = (index: number): "" | undefined =>
    index >= props.words.words.length - props.words.interim ? "" : undefined;
  return (
    <div
      class={props.class}
      ref={cover}
      onPointerDown={props.press}
      data-final={props.words.final ? "" : undefined}
    >
      <div class="inline" inert aria-hidden="true" ref={copy} />
      <span aria-live="polite">
        <Repeat count={props.words.words.length}>
          {(index) => (
            <span data-interim={interim(index)} class="composer-dictation-word">
              {`${index > 0 || spaced() ? " " : ""}${props.words.words[index] ?? ""}`}
            </span>
          )}
        </Repeat>
        <span aria-hidden="true" class="composer-dictation-caret rounded-full" />
      </span>
    </div>
  );
}
