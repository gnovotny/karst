// The composer's `@` and `/` picker: a listbox hanging from the input card's top edge, ranked rows
// in titled sections (`composer-mentions.ts`), the active row tinted in place. The picker fades in
// when it opens and is gone at once when it closes. The input keeps focus: it names the active row
// by `aria-activedescendant`, and the host's keydown drives `PickerState`.
//
// Class strings stay static literals: the panel stylesheet generator scans this source text; its
// hand CSS holds only the opening fade's keyframes.

import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
  untrack,
  type Accessor,
} from "solid-js";

import type { ChatMarks } from "./chat";
import { drawGlyph, pickGlyph } from "./composer-chips";
import {
  mentionOptions,
  queryMatches,
  type MentionOption,
  type MentionSection,
} from "./composer-mentions";

/**
 * A row's and a section title's height, the list's inset and the gap between sections (CSS px):
 * the list states the height it needs, so the panel has it in its first frame. It shows at most
 * 7 rows (218 px) and scrolls the rest.
 */
const ROW_HEIGHT = 30;
const TITLE_HEIGHT = 24;
const LIST_INSET = 4;
const SECTION_GAP = 4;

/** Which row is active, and whether an arrow key moved it there (only then is it scrolled to). */
export interface PickerState {
  readonly active: Accessor<number>;
  readonly keyMove: () => boolean;
  /** The active row of `options` (undefined: none). */
  current(options: readonly MentionOption[]): MentionOption | undefined;
  /** An arrow key: one row on, wrapping. */
  move(delta: number, count: number): void;
  /** The pointer is over row `index`: it becomes active unless it already is by the pointer. */
  hover(index: number): void;
  /** The query changed or the picker opened: the first row, placed at once. */
  reset(): void;
}

export function createPickerState(): PickerState {
  const [active, setActive] = createSignal(0, { ownedWrite: true });
  // A signal: a host that holds its active row until an arrow moves it follows it.
  const [keyMove, setKeyMove] = createSignal(false, { ownedWrite: true });
  return {
    active,
    keyMove,
    current: (options) => options[untrack(active)],
    move(delta, count) {
      if (count === 0) return;
      setKeyMove(true);
      // Wrapped into 0..count-1 from either end.
      setActive((index) => {
        const next = (index + delta) % count;
        return next < 0 ? next + count : next;
      });
    },
    hover(index) {
      // The pointer resting on the active row leaves a key move's place alone.
      if (untrack(active) === index && !untrack(keyMove)) return;
      setKeyMove(false);
      setActive(index);
    },
    reset() {
      setKeyMove(false);
      setActive(0);
    },
  };
}

export interface ComposerPickerProps {
  readonly sections: Accessor<readonly MentionSection[]>;
  /** The typed query, whose matches the rows mark. */
  readonly query: Accessor<string>;
  /** Shown in the list's place when it has no rows (loading, nothing found, a failure). */
  readonly status: Accessor<string | null>;
  /** Lines under the list: why a source lists nothing here. */
  readonly notes?: Accessor<readonly string[]>;
  readonly state: PickerState;
  /**
   * The host holds its active row: none shows as active and the input names none (a key would
   * choose nothing), and a "Searching…" status shows under the rows.
   */
  readonly searching?: Accessor<boolean>;
  readonly choose: (option: MentionOption) => void;
  /** The input that keeps focus and names the active row. */
  readonly input: Accessor<HTMLElement | undefined>;
  readonly label: string;
  readonly marks?: ChatMarks;
}

let pickerCount = 0;

/** The glyph a row shows: its pick's, else its kind's. */
const rowGlyph = (option: MentionOption): string =>
  option.kind === "pick" ? pickGlyph(option.pick) : option.kind;

/** `text` with each run that matches `query` in a `<mark>`. */
const marked = (text: string, query: string): JSX.Element[] =>
  queryMatches(text, query).map((run) =>
    run.match ? (
      <mark class="bg-transparent font-medium text-foreground">{run.text}</mark>
    ) : (
      run.text
    ),
  );

/** The picker; mount it while open, in the composer's `picker` slot. */
export function ComposerPicker(props: ComposerPickerProps): JSX.Element {
  const id = `chat-composer-picker-${String((pickerCount += 1))}`;
  // The same row and section objects while their content stays, so a row the query keeps is not
  // drawn again on each keystroke.
  const rows = new Map<string, MentionOption>();
  const groups = new Map<string, MentionSection>();
  const sections = createMemo((): readonly MentionSection[] =>
    props.sections().map((section) => {
      const options = section.options.map((option) => {
        const kept = rows.get(option.key);
        if (kept?.name === option.name && kept.description === option.description) return kept;
        rows.set(option.key, option);
        return option;
      });
      const kept = groups.get(section.id);
      if (
        kept?.title === section.title &&
        kept.options.length === options.length &&
        kept.options.every((option, at) => option === options[at])
      )
        return kept;
      const made = { ...section, options };
      groups.set(section.id, made);
      return made;
    }),
  );
  const options = createMemo((): readonly MentionOption[] => mentionOptions(sections()));
  // Each row's place in the flat list the arrows walk.
  const places = createMemo(
    () => new Map(options().map((option, index): [string, number] => [option.key, index])),
  );
  const titled = (): boolean => sections().length > 1;
  const rowId = (index: number): string => `${id}-option-${String(index)}`;
  const listId = `${id}-list`;
  // The status mounts empty and takes its text a frame later: a status inserted already filled (a
  // pasted `@query` opens straight onto "Searching…") may not be announced.
  const [announcing, setAnnouncing] = createSignal(false);
  onSettled(() => {
    const frame = requestAnimationFrame(() => setAnnouncing(true));
    return () => cancelAnimationFrame(frame);
  });
  // While the host searches no row is active: a key would choose nothing.
  const holding = (): boolean => props.searching?.() === true;

  // The input names the list and its active row while the picker is open.
  createEffect(
    () => ({
      input: props.input(),
      active: options().length === 0 || holding() ? null : rowId(props.state.active()),
    }),
    ({ input, active }) => {
      if (input === undefined) return;
      input.setAttribute("aria-controls", listId);
      input.setAttribute("aria-autocomplete", "list");
      if (active === null) input.removeAttribute("aria-activedescendant");
      else input.setAttribute("aria-activedescendant", active);
      return () => {
        for (const name of ["aria-controls", "aria-autocomplete", "aria-activedescendant"])
          input.removeAttribute(name);
      };
    },
  );

  /** The list's height: its rows, titles, the gaps between sections and its inset. */
  const height = (): number => {
    const titles = titled() ? sections().length : 0;
    const gaps = Math.max(titles - 1, 0);
    return (
      options().length * ROW_HEIGHT + titles * TITLE_HEIGHT + gaps * SECTION_GAP + 2 * LIST_INSET
    );
  };
  const statusText = (): string => {
    if (!announcing()) return "";
    if (options().length === 0) return props.status() ?? "";
    return holding() ? "Searching…" : "";
  };

  const row = (option: MentionOption): JSX.Element => {
    const place = (): number => places().get(option.key) ?? -1;
    const active = (): boolean => props.state.active() === place();
    let element!: HTMLDivElement;
    // An arrow key that makes this row active scrolls it into view.
    createEffect(
      () => active() && props.state.keyMove(),
      (reached) => {
        if (reached) element.scrollIntoView?.({ block: "nearest" });
      },
    );
    return (
      <div
        ref={element}
        id={rowId(place())}
        role="option"
        aria-selected={active() && !holding() ? "true" : "false"}
        data-option-key={option.key}
        data-option-kind={option.kind}
        // A filtered name dims except its matches, unless the row is active.
        data-dim={props.query() !== "" && !active() ? "" : undefined}
        class="group/option flex h-[30px] w-full cursor-default items-center gap-1.5 rounded-md px-[7px] text-start aria-selected:bg-accent"
        onMouseMove={() => props.state.hover(place())}
        onClick={() => props.choose(option)}
      >
        <span
          aria-hidden="true"
          class="-mx-px grid size-4 flex-none place-items-center text-muted-foreground"
          ref={(slot) => slot.append(drawGlyph(slot.ownerDocument, rowGlyph(option), "size-3.5"))}
        />
        <strong class="min-w-0 max-w-1/2 flex-[0_1_auto] truncate text-sm leading-5 font-medium group-data-[dim]/option:text-muted-foreground">
          {marked(option.name, props.query())}
        </strong>
        <Show when={option.description}>
          {(description) => (
            <span class="min-w-0 flex-[1_1_0] truncate text-xs leading-4 text-muted-foreground group-aria-selected/option:text-foreground">
              {option.kind === "pick" ? marked(description(), props.query()) : description()}
            </span>
          )}
        </Show>
      </div>
    );
  };

  return (
    <div
      data-conversation-picker=""
      {...props.marks}
      class="absolute start-[11px] end-[11px] bottom-[calc(100%-22px)] flex flex-col rounded-[13px] border border-border bg-popover pb-[22px] text-popover-foreground animate-[composer-picker-in_120ms_ease-out_both] motion-reduce:animate-none"
      // The input keeps focus and its caret: a press anywhere on the picker leaves them.
      onPointerDown={(event) => event.preventDefault()}
    >
      <Show when={options().length > 0}>
        {/* Not focusable: the input keeps focus and scrolls the active row into view. */}
        <div
          id={listId}
          role="listbox"
          aria-label={props.label}
          style={{ height: `${String(height())}px` }}
          class="grid max-h-[218px] grid-cols-[minmax(0,1fr)] content-start overflow-y-auto overscroll-contain scroll-py-[15px] p-1 [scrollbar-width:none]"
        >
          <For each={sections()}>
            {(section) => {
              const titleId = `${id}-${section.id}`;
              return (
                <div
                  role="group"
                  aria-labelledby={titled() ? titleId : undefined}
                  aria-label={titled() ? undefined : section.title}
                  class="flex flex-col [&+&]:mt-1"
                >
                  <Show when={titled()}>
                    <div
                      id={titleId}
                      role="presentation"
                      class="flex h-6 items-end justify-between px-[7px] pb-1 text-xs font-medium text-muted-foreground"
                    >
                      <span>{section.title}</span>
                      <span class="tabular-nums">{section.options.length}</span>
                    </div>
                  </Show>
                  <For each={section.options}>{row}</For>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
      {/* One live region for the picker's life: a screen reader announces a status whose text
          changes, and may skip one mounted already filled. In the list's place when it has no
          rows; under the rows while the host searches (its height held while it waits for its
          text); empty (no height) otherwise. */}
      <p
        role="status"
        class={[
          "m-0 px-[11px] text-xs leading-4 text-muted-foreground",
          options().length > 0 ? { "h-5 pt-1": holding() } : "flex h-[38px] items-center",
        ]}
      >
        {statusText()}
      </p>
      <For each={props.notes?.() ?? []}>
        {(note) => <p class="m-0 px-[11px] pt-1 text-xs leading-4 text-muted-foreground">{note}</p>}
      </For>
    </div>
  );
}
