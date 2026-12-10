// Helm's transcript search bar (docs/specs/helm.md#panel-and-composer, Helm only). It floats over
// the log's top right corner: the field with a magnifier, the "n/total" position (announced
// politely), a divider, then buttons for the previous hit, the next hit and closing. In the field,
// Enter goes to the next hit, Shift+Enter to the previous one and Escape closes.

import type { JSX } from "@solidjs/web";
import { ChevronDown, ChevronUp, Search, X } from "@karst/catalog/icons";

import type { TranscriptSearch } from "./transcript-search";

const BUTTON_CLASS =
  "grid h-8 w-[26px] shrink-0 place-items-center rounded-md transition-colors duration-150 hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50";

/** The bar's buttons, left to right. Stepping needs a hit; closing is always offered. */
const BUTTONS: readonly {
  readonly label: string;
  /** A Lucide icon, drawn at 16 px. */
  readonly icon: typeof X;
  readonly press: (search: TranscriptSearch) => void;
  readonly needsHits: boolean;
  readonly class: string;
}[] = [
  {
    label: "Previous match",
    icon: ChevronUp,
    press: (search) => search.previous(),
    needsHits: true,
    class: BUTTON_CLASS,
  },
  {
    label: "Next match",
    icon: ChevronDown,
    press: (search) => search.next(),
    needsHits: true,
    class: BUTTON_CLASS,
  },
  {
    label: "Close search",
    icon: X,
    press: (search) => search.close(),
    needsHits: false,
    class: `${BUTTON_CLASS} mr-[3px]`,
  },
];

/**
 * What a key does in the field, by `KeyboardEvent.key`; any key listed is consumed. Escape also
 * stops there, so the panel's own Escape does not close the panel too.
 */
const FIELD_KEYS: Readonly<
  Record<string, (search: TranscriptSearch, event: KeyboardEvent) => void>
> = {
  Enter: (search, event) => (event.shiftKey ? search.previous() : search.next()),
  Escape: (search, event) => {
    event.stopPropagation();
    search.close();
  },
};

/** The field's fixed attributes: a search box that the browser neither fills nor corrects. */
const FIELD_ATTRIBUTES = {
  type: "search",
  "aria-label": "Find in conversation",
  autocomplete: "off",
  autocapitalize: "none",
  spellcheck: "false",
} as const;

export function SearchBar(props: { readonly search: TranscriptSearch }): JSX.Element {
  const search = props.search;
  const onKeyDown = (event: KeyboardEvent): void => {
    const action = FIELD_KEYS[event.key];
    if (action === undefined) return;
    event.preventDefault();
    action(search, event);
  };
  return (
    <div
      class="absolute top-2 right-3 z-20 flex h-[34px] w-[min(308px,calc(100%-24px))] items-center rounded-lg border border-border bg-popover text-muted-foreground shadow-md"
      role="search"
      aria-label="Search the conversation"
      data-transcript-search=""
    >
      <span class="ml-[11px] shrink-0">
        <Search size={16} />
      </span>
      <input
        {...FIELD_ATTRIBUTES}
        class="h-8 min-w-0 flex-1 bg-transparent px-2 text-sm text-popover-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
        ref={search.input}
        value={search.query()}
        onKeyDown={onKeyDown}
        onInput={(event) => search.setQuery(event.currentTarget.value)}
      />
      <HitPosition search={search} />
      <span class="h-5 w-px shrink-0 bg-border" aria-hidden="true" />
      {BUTTONS.map((button) => (
        <button
          type="button"
          class={button.class}
          aria-label={button.label}
          disabled={button.needsHits && search.total() === 0}
          onClick={() => button.press(search)}
        >
          <button.icon size={16} />
        </button>
      ))}
    </div>
  );
}

/**
 * "n/total", announced politely. Before the first step `current` is -1, and with no hits it stays
 * there, so the bar reads "0/n" or "0/0".
 */
function HitPosition(props: { readonly search: TranscriptSearch }): JSX.Element {
  return (
    <span
      class="min-w-[38px] text-center text-xs tabular-nums"
      data-transcript-search-position=""
      aria-atomic="true"
      aria-live="polite"
    >
      {`${String(props.search.current() + 1)}/${String(props.search.total())}`}
    </span>
  );
}
