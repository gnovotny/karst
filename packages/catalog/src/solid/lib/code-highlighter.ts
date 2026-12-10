/**
 * Turns source into highlighted HTML: one `<pre class="shiki">` whose tokens carry `--shiki-light` /
 * `--shiki-dark`. `lineColourer` colours a stream's lines as they complete (`LineColourer`) and
 * `pathLanguage` names a file's language; both are optional only so a host's stand-in highlighter
 * may leave them out.
 */
export interface CodeHighlighter {
  readonly highlightCode: (source: string, language: string) => Promise<string>;
  readonly lineColourer?: () => Promise<LineColourer>;
  readonly pathLanguage?: (path: string | undefined) => string | undefined;
}

/** A grammar state between two lines: Shiki's `GrammarState`, opaque to its holder. */
export type LineState = { readonly __lineState: never };

/** One coloured token: its text and its `--shiki-light` / `--shiki-dark` style. */
export interface ColouredToken {
  readonly content: string;
  readonly style: string;
}

/**
 * Colours `lines` of `language`, continuing from `state` (the one a previous call returned for the
 * lines before them; null from the start), and returns their tokens and the state after the last
 * line. Synchronous, so a frame colours without awaiting.
 */
export type LineColourer = (
  lines: readonly string[],
  language: string,
  state: LineState | null,
) => {
  readonly lines: readonly (readonly ColouredToken[])[];
  readonly state: LineState | null;
};

/**
 * Supplies the highlighter for code rendered under `element`; `undefined` renders code unhighlighted.
 * It is called only for a supported language.
 */
export type CodeHighlighterLoader = (element: Element) => Promise<CodeHighlighter> | undefined;

/** The catalog's own Shiki module, fetched on the first supported code block. */
export const catalogHighlighter: CodeHighlighterLoader = () => import("./shiki-highlighter");

/** The fixed highlighted languages, aliases resolved; anything else is `text` and stays plain. */
export function codeLanguage(raw: string | undefined): string {
  switch (raw?.toLowerCase()) {
    case "ts":
      return "typescript";
    case "js":
      return "javascript";
    case "sh":
    case "shell":
      return "bash";
    case "md":
    case "markdown":
      return "markdown";
    case "typescript":
    case "tsx":
    case "javascript":
    case "jsx":
    case "json":
    case "css":
    case "html":
    case "bash":
      return raw.toLowerCase();
    default:
      return "text";
  }
}

export { pathLanguage } from "./path-language";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
