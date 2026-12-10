// Pi's markdown view: the catalog Markdown under Helm's no-fetch policy (#972) and the shell's
// highlighter asset.

import type { JSX } from "@solidjs/web";
import { createContext, untrack, useContext } from "solid-js";
import { Markdown as CatalogMarkdown } from "@karst/catalog";

import { createPacedText } from "./paced-text";

/** A grammar state between two lines, opaque (catalog `code-highlighter.ts`, `LineState`). */
export type LineState = { readonly __lineState: never };

/** One coloured token: its text and its `--shiki-light` / `--shiki-dark` style. */
export interface ColouredToken {
  readonly content: string;
  readonly style: string;
}

/**
 * Colours lines continuing from the state the lines before them left (catalog
 * `code-highlighter.ts`, `LineColourer`); synchronous.
 */
export type LineColourer = (
  lines: readonly string[],
  language: string,
  state: LineState | null,
) => {
  readonly lines: readonly (readonly ColouredToken[])[];
  readonly state: LineState | null;
};

/** The catalog's Shiki module as a host serves it (`CodeHighlighter`, catalog `code-highlighter.ts`). */
export type CodeHighlighter = {
  readonly highlightCode: (source: string, language: string) => Promise<string>;
  readonly lineColourer?: () => Promise<LineColourer>;
  readonly pathLanguage?: (path: string | undefined) => string | undefined;
};
type HighlighterHost = Element & { karstLoadHighlighter?: () => Promise<CodeHighlighter> };

/**
 * Helm's highlighter: the shell serves Shiki as a separate asset and installs its loader on the
 * panel element. Code in a document without `[data-helm]` renders plain.
 */
export function panelHighlighter(element: Element): Promise<CodeHighlighter> | undefined {
  // Helm also draws outside `[data-helm]` (the dock, the side panel, portalled dialogs): the
  // document's panel holds the loader for them.
  const panel = (element.closest("[data-helm]") ??
    element.ownerDocument.querySelector("[data-helm]")) as HighlighterHost | null;
  return panel?.karstLoadHighlighter?.();
}

/** How the code below finds its highlighter: `(element) => Promise<CodeHighlighter> | undefined`. */
export type PanelHighlighter = typeof panelHighlighter;

/**
 * The highlighter Markdown and tool bodies use. Unset, the catalog's own lazy Shiki chunk
 * highlights (application chats). Helm's panel provides `panelHighlighter`.
 */
export const PanelHighlighterContext = createContext<PanelHighlighter | null>(null);

/** The provided highlighter, or undefined so the catalog component uses its own. */
export function usePanelHighlighter(): PanelHighlighter | undefined {
  return useContext(PanelHighlighterContext) ?? undefined;
}

/**
 * Compact chat headings over the catalog's Heading scale: h1 18 px, h2 to h6 16 px,
 * semibold.
 */
const CHAT_HEADINGS =
  "[&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&_:is(h1,h2,h3,h4,h5,h6)]:tracking-[-0.1px] [&_h1]:text-lg [&_h1]:leading-6 [&_:is(h2,h3,h4,h5,h6)]:text-base [&_:is(h2,h3,h4,h5,h6)]:leading-[22px]";

/**
 * Render Pi text as safe markdown. `final` switches off provisional stream repair. `paced` shows a
 * streaming part in word steps (`createPacedText`); it is read once, at mount.
 */
export function Markdown(props: {
  readonly text: string;
  readonly final?: boolean;
  readonly class?: string;
  readonly paced?: boolean;
}): JSX.Element {
  const highlighter = usePanelHighlighter();
  const shown = untrack(() => props.paced === true)
    ? createPacedText({ text: () => props.text, final: () => props.final === true })
    : { text: () => props.text, final: () => props.final };
  return (
    <CatalogMarkdown
      text={shown.text()}
      final={shown.final()}
      images="link"
      highlighter={highlighter}
      class={`${CHAT_HEADINGS} ${props.class ?? "text-sm"}`}
    />
  );
}
