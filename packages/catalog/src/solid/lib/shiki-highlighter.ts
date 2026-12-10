import {
  createHighlighterCore,
  type GrammarState,
  type HighlighterCore,
  type ThemeRegistrationRaw,
} from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import githubDark from "shiki/themes/github-dark.mjs";
import githubLight from "shiki/themes/github-light.mjs";
import bash from "shiki/langs/bash.mjs";
import css from "shiki/langs/css.mjs";
import html from "shiki/langs/html.mjs";
import markdown from "shiki/langs/markdown.mjs";
// Grammars whose patterns are already JavaScript regexes, which the regex engine uses as they are
// instead of converting each Oniguruma pattern on first use: a page's first TSX highlight drops
// from ~165 ms to ~93 ms. Precompiled css, html, shellscript (bash) and markdown color code
// differently from their converted forms in 4.2.0 (bash stops after the first command, css leaves
// selectors plain), so those stay converted; `code-highlighter-grammars.test.ts` checks the rest.
import javascript from "@shikijs/langs-precompiled/javascript";
import json from "@shikijs/langs-precompiled/json";
import jsx from "@shikijs/langs-precompiled/jsx";
import tsx from "@shikijs/langs-precompiled/tsx";
import typescript from "@shikijs/langs-precompiled/typescript";

import type { LineColourer, LineState } from "./code-highlighter";

/**
 * Token colors that GitHub's themes draw below 4.5:1 on the code background (`--background`) or
 * on CodeBlock's diff tints, and what replaces them. Light: the darkened GitHub Primer light colors
 * of openclaw's highlight palette (`ui/src/styles/base.css`, `--hljs-*`, MIT; values only). Dark:
 * Primer's gray 4, the comment gray that also reads 4.69:1 on an added line's tint (`--success`;
 * `github-dark-default`'s `#8b949e` reads 4.19:1 there).
 */
const READABLE: Readonly<Record<"light" | "dark", Readonly<Record<string, string>>>> = {
  light: {
    "#d73a49": "#b81b27", // keyword, storage
    "#e36209": "#953800", // variable, changed
    "#22863a": "#116329", // tag, inserted, regexp escape
    "#6a737d": "#57606a", // comment
  },
  dark: {
    "#6a737d": "#959da5", // comment
  },
};

/**
 * Scopes GitHub draws as near-background text on a colored background (`^M`, ignored diff lines).
 * No token background is painted here (`theme.css`), so their text would vanish; they take the
 * color of their enclosing scope instead.
 */
const INVERSE = new Set(["carriage-return", "markup.ignored", "markup.untracked"]);

/** `theme` with its failing token colors replaced, inverse scopes dropped and no token background. */
function readable(theme: ThemeRegistrationRaw, kind: "light" | "dark"): ThemeRegistrationRaw {
  const colors = READABLE[kind];
  return {
    ...theme,
    name: `karst-${kind}`,
    tokenColors: (theme.tokenColors ?? []).flatMap((entry) => {
      const scopes = typeof entry.scope === "string" ? [entry.scope] : (entry.scope ?? []);
      if (scopes.some((scope) => INVERSE.has(scope))) return [];
      const { background: _, foreground, ...settings } = entry.settings;
      if (foreground === undefined) return [{ ...entry, settings }];
      const color = colors[foreground.toLowerCase()] ?? foreground;
      return [{ ...entry, settings: { ...settings, foreground: color } }];
    }),
  };
}

/**
 * The code themes: GitHub light and dark, every token color at least 4.5:1 on `--background` and on
 * CodeBlock's diff tints.
 */
export const codeThemes = {
  light: readable(githubLight, "light"),
  dark: readable(githubDark, "dark"),
} as const;

let highlighterPromise: Promise<HighlighterCore> | undefined;

const THEMES = { light: "karst-light", dark: "karst-dark" } as const;

function loadHighlighter(): Promise<HighlighterCore> {
  return (highlighterPromise ??= createHighlighterCore({
    themes: [codeThemes.light, codeThemes.dark],
    // The converted html module also carries converted javascript and css, its embedded
    // languages; only its own grammar is registered, so embedded scripts use precompiled javascript.
    langs: [
      ...bash,
      ...css,
      ...html.filter((grammar) => grammar.name === "html"),
      ...javascript,
      ...json,
      ...jsx,
      ...markdown,
      ...tsx,
      ...typescript,
    ],
    engine: createJavaScriptRegexEngine(),
  }));
}

/**
 * Loaded on the first supported code block: a lazy catalog chunk, and Helm's separate shell asset.
 * Colors are the `--shiki-light` / `--shiki-dark` variables only; `theme.css` picks one per theme.
 */
export async function highlightCode(source: string, language: string): Promise<string> {
  return (await loadHighlighter()).codeToHtml(source, {
    lang: language,
    themes: THEMES,
    defaultColor: false,
  });
}

/** A token's `--shiki-light` / `--shiki-dark` variables as a style attribute. */
function styleOf(style: Readonly<Record<string, string>> | undefined): string {
  if (style === undefined) return "";
  let text = "";
  for (const name in style) text += `${name}:${style[name]!};`;
  return text;
}

/**
 * The stream colourer (`LineColourer`), once the shared highlighter has loaded. Its lines are joined
 * with `\n` and no trailing newline, so the state returned is the one after the last line; a line of
 * 1,000 characters or more stays plain.
 */
export async function lineColourer(): Promise<LineColourer> {
  const highlighter = await loadHighlighter();
  return (lines, language, state) => {
    const result = highlighter.codeToTokens(lines.join("\n"), {
      lang: language,
      themes: THEMES,
      defaultColor: false,
      tokenizeMaxLineLength: 1000,
      ...(state === null ? {} : { grammarState: state as unknown as GrammarState }),
    });
    return {
      lines: result.tokens.map((line) =>
        line.map((token) => ({ content: token.content, style: styleOf(token.htmlStyle) })),
      ),
      state: (result.grammarState as unknown as LineState | undefined) ?? null,
    };
  };
}

export { pathLanguage } from "./path-language";
