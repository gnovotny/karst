// The highlighter's precompiled grammars color code exactly as Shiki's Oniguruma-converted grammars
// do. A precompiled grammar that drifts (4.2.0's css, html, shellscript and markdown do) must stay
// converted in `shiki-highlighter.ts`.
import { readFileSync } from "node:fs";
import { createHighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import bash from "shiki/langs/bash.mjs";
import css from "shiki/langs/css.mjs";
import html from "shiki/langs/html.mjs";
import javascript from "shiki/langs/javascript.mjs";
import json from "shiki/langs/json.mjs";
import jsx from "shiki/langs/jsx.mjs";
import markdown from "shiki/langs/markdown.mjs";
import tsx from "shiki/langs/tsx.mjs";
import typescript from "shiki/langs/typescript.mjs";
import { expect, test } from "vitest";

import { codeThemes, highlightCode } from "../src/solid/lib/shiki-highlighter";

const source = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

/** One real file or snippet per registered language. */
const SAMPLES: readonly (readonly [language: string, code: string])[] = [
  ["tsx", source("../src/solid/ui/collapsible.tsx")],
  ["jsx", source("../src/karst-mark/karst-mark.js")],
  ["typescript", source("../src/solid/lib/shiki-highlighter.ts")],
  ["javascript", source("../src/karst-mark/karst-mark.js")],
  ["css", source("../src/theme.css")],
  ["json", source("../package.json")],
  [
    "html",
    '<!doctype html>\n<div class="x" onclick="go(1)">\n<script>const a = `${b}`;</script>\n<style>.a:hover > b { color: oklch(0.5 0.1 200); }</style>\n</div>',
  ],
  ["bash", 'for f in *.ts; do echo "$f" | grep -q x && rm -- "$f"; done'],
  ["markdown", "# Title\n\n- **bold** `code`\n\n```ts\nconst a = 1;\n```\n"],
];

test("every language highlights as its Oniguruma-converted grammar does", async () => {
  const converted = await createHighlighterCore({
    themes: [codeThemes.light, codeThemes.dark],
    langs: [bash, css, html, javascript, json, jsx, markdown, tsx, typescript],
    engine: createJavaScriptRegexEngine(),
  });
  for (const [language, code] of SAMPLES) {
    const expected = converted.codeToHtml(code, {
      lang: language,
      themes: { light: "karst-light", dark: "karst-dark" },
      defaultColor: false,
    });
    expect({ language, html: await highlightCode(code, language) }).toEqual({
      language,
      html: expected,
    });
  }
});
