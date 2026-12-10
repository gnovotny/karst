// A chip stands for one `ChatPick` in the composer's draft: its kind's glyph, its name and a hover
// card, drawn on Karst tokens.
//
// A chip is built in event handlers and effects, where a production build has no Solid owner, so
// it is plain DOM, made by `build` from a tag, a class, attributes and children. Each chip keeps a
// record of its live parts (`ChipRecord`): `updateChip` redraws those from a new `ChipView`, and
// one click listener on the chip runs its buttons by their `data-conversation-action`. Its icon
// slot turns into its remove button on hover or focus; a stale element chip's name is a "select
// again" button. Its hover card (what the agent receives with it, its state on the page) is inside
// it, a popover in the top layer so the editor's scroll box and fade mask do not clip it, and shown
// on hover or focus. Class strings
// stay static literals: the UI stylesheet generator scans them.
//
// A sent message's spellings (`sent-references.ts`) are drawn as read-only chips in its bubble
// (`chipSentSpellings`): no remove button, the kind for a reader, the identity on hover.

import type { ChatPick } from "./chat-pick";
import { spellingIndex } from "./chat-references";
import { chipLabel } from "./composer-draft";
import { registerChip } from "./composer-dom";
import { SELECTED_BADGE } from "./page-highlight";
import { pickSummary, type ChatPickState } from "./page-picks";

/**
 * Each glyph as one stroked path in a 24-unit box: crosshair (the Select element button's), file, blocks, route, square, x and terminal (a Pi command in the `/` list), after lucide.
 */
const GLYPH_PATHS: Readonly<Record<string, string>> = {
  element: "M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0M22 12h-4M6 12H2M12 6V2M12 22v-4",
  file: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7zM14 2v4a2 2 0 0 0 2 2h4",
  catalog:
    "M10 22V7a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5a1 1 0 0 0-1-1H2" +
    "M15 2h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z",
  route:
    "M3 19a3 3 0 1 0 6 0a3 3 0 1 0-6 0M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15" +
    "M15 5a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
  node: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z",
  remove: "M18 6L6 18M6 6l12 12",
  command: "M4 17l6-6-6-6M12 19h8",
};

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
/** How every glyph is painted, as inline style: an outline in the text colour. */
const GLYPH_PAINT = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: "2",
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/** One inline glyph of `GLYPH_PATHS`, painted in the text colour and hidden from readers. */
export function drawGlyph(document: Document, glyph: string, className: string): SVGSVGElement {
  const outline = GLYPH_PATHS[glyph];
  const svg = document.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  Object.assign(svg.style, GLYPH_PAINT);
  if (outline !== undefined) {
    const path = document.createElementNS(SVG_NAMESPACE, "path");
    path.setAttribute("d", outline);
    svg.append(path);
  }
  return svg;
}

/** The glyph a pick's chip and picker row show. */
export function pickGlyph(pick: ChatPick): string {
  if (pick.kind !== "node") return pick.kind;
  return pick.nodeKind === "route" ? "route" : "node";
}

/** What a reader hears before a chip's name (`Page element Header`): a chip has no role to name. */
const KIND_WORDS: Readonly<Record<string, string>> = {
  element: "Page element",
  file: "File",
  catalog: "Component",
  route: "Route",
  node: "Application node",
};

/** How a chip shows its pick now (an element pick's state on the page, its owner notice). */
export interface ChipView {
  readonly state: ChatPickState["kind"] | undefined;
  /** An element pick's number, as its box on the page shows it; none for other picks. */
  readonly number?: number | undefined;
  /** The pick's owner notice (KST_PAGE_SELECTION_OUTSIDE_CHAT), or null. */
  readonly owner: string | null;
  /** "Select again" is disabled with the page's reason. */
  readonly reselectDisabled: boolean;
}

export interface ChipActions {
  remove(chip: HTMLElement, pick: ChatPick): void;
  reselect(pick: ChatPick): void;
}

/** Attributes a host adds to a chip's parts (Helm's `data-helm-*` marks). */
export interface ChipMarks {
  /** The chip, by its pick's state on the page. */
  readonly pick?: (state: ChatPickState["kind"] | undefined) => Readonly<Record<string, string>>;
  /** A stale chip's "select again" button. */
  readonly reselect?: Readonly<Record<string, string>>;
  /** The hover card, and its stale, not-rendered and owner lines. */
  readonly detail?: Readonly<Record<string, string>>;
  readonly stale?: Readonly<Record<string, string>>;
  readonly hidden?: Readonly<Record<string, string>>;
  readonly owner?: Readonly<Record<string, string>>;
}

const CHIP_CLASS =
  "group/chip mx-px inline-flex h-6 max-w-full min-w-0 select-none items-center gap-1 rounded-md border border-transparent bg-border ps-1 pe-1.5 align-middle text-sm leading-4 font-medium whitespace-nowrap text-foreground data-[chip-state=not-rendered]:border-dashed data-[chip-state=not-rendered]:border-muted-foreground/50 data-[chip-state=not-rendered]:bg-transparent data-[chip-state=not-rendered]:text-muted-foreground data-[chip-state=stale]:border-warning data-[chip-state=stale]:bg-transparent data-[chip-state=owner]:border-destructive data-[chip-state=owner]:bg-transparent data-[chip-state=owner]:text-destructive";
const SLOT_CLASS = "relative inline-grid size-4 shrink-0 place-items-center";
const ICON_CLASS = "size-3.5 group-hover/chip:invisible group-focus-within/chip:invisible";
const REMOVE_CLASS =
  "invisible absolute inset-0 inline-grid place-items-center rounded-sm text-muted-foreground group-hover/chip:visible group-focus-within/chip:visible hover:text-foreground focus-visible:visible focus-visible:outline-2 focus-visible:outline-ring";
/** The page box's label (`page-highlight.ts`), at the chip's size. */
const NUMBER_CLASS = "shrink-0 rounded-sm px-1 font-mono text-xs leading-4";
const NAME_CLASS = "min-w-0 max-w-64 truncate";
const RESELECT_CLASS =
  "min-w-0 max-w-64 truncate underline decoration-dotted underline-offset-2 disabled:no-underline";
// A manual popover, opened on the first hover or focus and placed above the chip each time: in the
// top layer, neither the editor's scroll box nor its fade mask (`.chat-composer-input`) clips it.
// The classes still show and hide it; `inset-auto m-0` undo the popover's centring.
const CARD_CLASS =
  "pointer-events-none fixed inset-auto m-0 z-50 hidden w-72 -translate-y-full space-y-1 rounded-md border bg-popover p-2 text-start text-xs font-normal whitespace-normal text-popover-foreground shadow-md group-hover/chip:block group-focus-within/chip:block";

type Attributes = Readonly<Record<string, string>>;

/** An element of `tag` with `className`, `attributes` and `children` (strings become text). */
function build<K extends keyof HTMLElementTagNameMap>(
  document: Document,
  tag: K,
  className: string,
  attributes: Attributes = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  made.className = className;
  for (const name in attributes) made.setAttribute(name, attributes[name]!);
  made.append(...children);
  return made;
}

/** The spoken kind before a chip's name. */
const kindWords = (document: Document, glyph: string): HTMLSpanElement =>
  build(document, "span", "sr-only", {}, `${KIND_WORDS[glyph] ?? ""} `);

/** The hover card's gap above its chip and least distance from the viewport's sides, px. */
const CARD_GAP_PX = 6;
const CARD_MARGIN_PX = 8;
/** The card's width while it is hidden and cannot be measured: its width class, 18rem at 16px. */
const CARD_FALLBACK_WIDTH_PX = 288;

/**
 * Opens a chip's hover card in the top layer and places it just above `chip`: its left edge at the
 * chip's, moved in so it stays inside the viewport on both sides.
 */
function placeCard(chip: HTMLElement, card: HTMLElement): void {
  if (!card.matches(":popover-open")) card.showPopover();
  const box = chip.getBoundingClientRect();
  const width = card.offsetWidth || CARD_FALLBACK_WIDTH_PX;
  const viewport = chip.ownerDocument.documentElement.clientWidth || Number.POSITIVE_INFINITY;
  const left = Math.max(CARD_MARGIN_PX, Math.min(box.left, viewport - width - CARD_MARGIN_PX));
  card.style.left = `${String(left)}px`;
  card.style.top = `${String(box.top - CARD_GAP_PX)}px`;
}

/** One line of a hover card. */
const cardLine = (
  document: Document,
  text: string,
  className: string,
  attributes?: Attributes,
): HTMLSpanElement => build(document, "span", className, attributes, text);

/** Where an element pick stands now, as hover card lines; each a line only in its state. */
const STATE_LINES: readonly {
  readonly shows: (view: ChipView) => string | null;
  readonly className: string;
  readonly mark: string;
  readonly host: (marks: ChipMarks) => Attributes | undefined;
  readonly alert: boolean;
}[] = [
  {
    shows: (view) =>
      view.state === "stale"
        ? "Changed since it was picked: it now renders other source, or the program it was picked in changed. Select it again."
        : null,
    className: "block text-warning-foreground",
    mark: "data-conversation-pick-stale",
    host: (marks) => marks.stale,
    alert: true,
  },
  {
    shows: (view) =>
      view.state === "not-rendered"
        ? "Not shown on the page now; its source is unchanged and is sent as picked."
        : null,
    className: "block text-muted-foreground",
    mark: "data-conversation-pick-hidden",
    host: (marks) => marks.hidden,
    alert: false,
  },
  {
    shows: (view) => view.owner,
    className: "block text-destructive",
    mark: "data-conversation-pick-owner",
    host: (marks) => marks.owner,
    alert: true,
  },
];

/** The hover card's lines: what the agent receives with the chip, and its state on the page. */
function cardLines(
  document: Document,
  pick: ChatPick,
  view: ChipView | undefined,
  marks: ChipMarks = {},
): HTMLSpanElement[] {
  const line = (text: string, className: string, attributes?: Attributes): HTMLSpanElement =>
    cardLine(document, text, className, attributes);
  const identity = (title: string, value: string, valueClass: string): HTMLSpanElement[] => [
    line(title, "block font-medium"),
    line(value, valueClass),
  ];
  switch (pick.kind) {
    case "node":
      return identity(pick.nodeKind, pick.id, "block break-all font-mono text-muted-foreground");
    case "file":
      return identity("File", pick.path, "block break-all font-mono text-muted-foreground");
    case "catalog":
      return identity("Catalog component", pick.name, "block font-mono text-muted-foreground");
    case "element": {
      const summary = pickSummary(pick);
      const lines = [line(summary.location, "block font-medium")];
      if (summary.text !== "") lines.push(line(`"${summary.text}"`, "block break-words"));
      lines.push(line(`on ${summary.route}`, "block text-muted-foreground"));
      if (view === undefined) return lines;
      for (const state of STATE_LINES) {
        const text = state.shows(view);
        if (text === null) continue;
        const attributes = { [state.mark]: "", ...state.host(marks) };
        lines.push(
          line(text, state.className, state.alert ? { role: "alert", ...attributes } : attributes),
        );
      }
      return lines;
    }
  }
}

/** What a chip made here holds: its pick, its host's hooks and the parts a new view redraws. */
interface ChipRecord {
  pick: ChatPick;
  actions: ChipActions;
  marks: ChipMarks | undefined;
  name: HTMLElement;
  /** The number badge, empty and hidden while the view has none. */
  readonly number: HTMLElement;
  readonly card: HTMLElement;
  /** The host marks the chip carries for its current state, so the next state can take them off. */
  hostMarks: readonly string[];
}

const records = new WeakMap<Element, ChipRecord>();

/** The chip's name: plain text, or for a stale element chip its "select again" button. */
function nameOf(
  document: Document,
  pick: ChatPick,
  view: ChipView | undefined,
  marks: ChipMarks | undefined,
): HTMLElement {
  const text = chipLabel(pick).label;
  if (view?.state !== "stale") return build(document, "span", NAME_CLASS, {}, text);
  const button = build(
    document,
    "button",
    RESELECT_CLASS,
    {
      type: "button",
      "data-conversation-action": "reselect-element",
      ...marks?.reselect,
      "aria-label": `Select ${text} again`,
    },
    text,
  );
  // Not a tab stop inside the textbox, as the remove button.
  button.tabIndex = -1;
  button.disabled = view.reselectDisabled;
  return button;
}

/**
 * A press on a chip's button leaves the editor's caret where it is (the pointer never moves it
 * into the chip); a click on it runs its action without reaching the editor.
 */
function pressInChip(event: PointerEvent): void {
  if ((event.target as Element | null)?.closest?.("button") != null) event.preventDefault();
}
function clickInChip(event: MouseEvent): void {
  const chip = event.currentTarget as HTMLElement;
  const record = records.get(chip);
  const button = (event.target as Element | null)?.closest?.("button");
  if (record === undefined || button == null || !chip.contains(button)) return;
  event.preventDefault();
  event.stopPropagation();
  if (button.getAttribute("data-conversation-action") === "remove-chip")
    record.actions.remove(chip, record.pick);
  else record.actions.reselect(record.pick);
}

/** The chip element of `pick`: registered, so the editor serialises it as the pick's U+FFFC. */
export function createChip(
  document: Document,
  pick: ChatPick,
  actions: ChipActions,
  view?: ChipView,
  marks?: ChipMarks,
): HTMLSpanElement {
  const glyph = pickGlyph(pick);
  const remove = build(
    document,
    "button",
    REMOVE_CLASS,
    {
      type: "button",
      "aria-label": `Remove ${chipLabel(pick).label}`,
      "data-conversation-action": "remove-chip",
    },
    drawGlyph(document, "remove", "size-3"),
  );
  remove.tabIndex = -1;
  const card = build(document, "span", CARD_CLASS, {
    popover: "manual",
    role: "tooltip",
    "data-conversation-pick-detail": "",
    ...marks?.detail,
  });
  const name = nameOf(document, pick, view, marks);
  const number = build(document, "span", NUMBER_CLASS, {
    "aria-hidden": "true",
    "data-conversation-pick-number": "",
  });
  Object.assign(number.style, SELECTED_BADGE);
  const chip = build(
    document,
    "span",
    CHIP_CLASS,
    pick.kind === "node"
      ? { "data-conversation-pick": "", "data-conversation-pick-node": pick.id }
      : { "data-conversation-pick": "" },
    kindWords(document, glyph),
    build(document, "span", SLOT_CLASS, {}, drawGlyph(document, glyph, ICON_CLASS), remove),
    number,
    name,
    card,
  );
  chip.draggable = false;
  registerChip(chip, pick);
  records.set(chip, { pick, actions, marks, name, number, card, hostMarks: [] });
  for (const type of ["pointerenter", "focusin"] as const)
    chip.addEventListener(type, () => placeCard(chip, card));
  chip.addEventListener("pointerdown", pressInChip);
  chip.addEventListener("click", clickInChip);
  updateChip(chip, pick, actions, view, marks);
  return chip;
}

/** The outline `data-chip-state` a view draws: an owner notice outranks the pick's state. */
function outline(view: ChipView | undefined): "stale" | "not-rendered" | "owner" | null {
  if (view?.owner != null) return "owner";
  return view?.state === "stale" || view?.state === "not-rendered" ? view.state : null;
}

const toggle = (element: Element, name: string, value: string | null | undefined): void => {
  if (value == null) element.removeAttribute(name);
  else element.setAttribute(name, value);
};

/** Shows `view` on `chip`: its state outline and marks, its number, its card, a stale chip's "select again". */
export function updateChip(
  chip: HTMLElement,
  pick: ChatPick,
  actions: ChipActions,
  view: ChipView | undefined,
  marks?: ChipMarks,
): void {
  toggle(chip, "data-chip-state", outline(view));
  toggle(chip, "data-conversation-pick-state", view?.state);
  const record = records.get(chip);
  if (record === undefined) return;
  Object.assign(record, { pick, actions, marks });
  // The host's state marks follow the state: one the last state set and this one does not leaves.
  const hostMarks = marks?.pick?.(view?.state) ?? {};
  for (const stale of record.hostMarks) if (!(stale in hostMarks)) chip.removeAttribute(stale);
  for (const name in hostMarks) chip.setAttribute(name, hostMarks[name]!);
  record.hostMarks = Object.keys(hostMarks);
  record.number.hidden = view?.number === undefined;
  record.number.textContent = view?.number === undefined ? "" : String(view.number);
  const isButton = record.name.tagName === "BUTTON";
  if ((view?.state === "stale") !== isButton) {
    const next = nameOf(chip.ownerDocument, pick, view, marks);
    record.name.replaceWith(next);
    record.name = next;
  } else if (isButton)
    (record.name as HTMLButtonElement).disabled = view?.reselectDisabled === true;
  record.card.replaceChildren(...cardLines(chip.ownerDocument, pick, view, marks));
}

// ---- chips in a sent message ----

/** A spelling a sent message names, as the transcript draws it (`sent-references.ts`). */
export type SentChip =
  | { readonly kind: "element"; readonly spelling: string; readonly detail: string }
  | { readonly kind: "pick"; readonly spelling: string; readonly pick: ChatPick };

const SENT_CHIP_CLASS =
  "group/chip mx-px inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md bg-border ps-1 pe-1.5 align-middle text-sm leading-4 font-medium whitespace-nowrap text-foreground";

/** A read-only chip for `reference`: its glyph and name, its kind for a reader, its identity on hover. */
export function createSentChip(document: Document, reference: SentChip): HTMLSpanElement {
  const glyph = reference.kind === "element" ? "element" : pickGlyph(reference.pick);
  const card = build(
    document,
    "span",
    CARD_CLASS,
    { popover: "manual", role: "tooltip", "data-conversation-reference-detail": "" },
    ...(reference.kind === "pick"
      ? cardLines(document, reference.pick, undefined)
      : [
          cardLine(document, "Page element", "block font-medium"),
          cardLine(document, reference.detail, "block break-words text-muted-foreground"),
        ]),
  );
  const chip = build(
    document,
    "span",
    SENT_CHIP_CLASS,
    { "data-conversation-reference": reference.spelling },
    build(
      document,
      "span",
      SLOT_CLASS,
      { "aria-hidden": "true" },
      drawGlyph(document, glyph, "size-3.5"),
    ),
    kindWords(document, glyph),
    build(document, "span", NAME_CLASS, {}, reference.spelling.slice(1)),
    card,
  );
  chip.addEventListener("pointerenter", () => placeCard(chip, card));
  return chip;
}

/** Text in these is not prose: a spelling there stays text. */
const NOT_PROSE = "code, pre, a, [data-conversation-reference]";

/**
 * Draws each spelling of `references` in `root`'s text as its chip, at its first whole-token
 * place, and again whenever `root`'s content is drawn anew (a Markdown render). One walk over the
 * prose text serves every spelling not drawn yet: in each text node the earliest of them becomes a
 * chip, and the walk goes on in the text after it. Returns the function that stops watching.
 */
export function chipSentSpellings(root: HTMLElement, references: readonly SentChip[]): () => void {
  const apply = (): void => {
    const document = root.ownerDocument;
    const drawn = new Set(
      [...root.querySelectorAll("[data-conversation-reference]")].map((chip) =>
        chip.getAttribute("data-conversation-reference"),
      ),
    );
    // One chip per spelling: the first reference that spells it.
    const pending = new Map<string, SentChip>();
    for (const reference of references)
      if (!drawn.has(reference.spelling) && !pending.has(reference.spelling))
        pending.set(reference.spelling, reference);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (
      let node = walker.nextNode();
      node !== null && pending.size > 0;
      node = walker.nextNode()
    ) {
      if (node.parentElement?.closest(NOT_PROSE)) continue;
      const text = node.textContent ?? "";
      let first: { readonly reference: SentChip; readonly at: number } | undefined;
      for (const reference of pending.values()) {
        const at = spellingIndex(text, reference.spelling);
        if (at >= 0 && (first === undefined || at < first.at)) first = { reference, at };
      }
      if (first === undefined) continue;
      const { reference, at } = first;
      const after = (node as Text).splitText(at);
      after.textContent = text.slice(at + reference.spelling.length);
      node.parentNode!.insertBefore(createSentChip(document, reference), after);
      pending.delete(reference.spelling);
    }
  };
  const watch = { subtree: true, childList: true, characterData: true };
  const observer = new MutationObserver(() => {
    observer.disconnect();
    apply();
    observer.observe(root, watch);
  });
  apply();
  observer.observe(root, watch);
  return () => observer.disconnect();
}
