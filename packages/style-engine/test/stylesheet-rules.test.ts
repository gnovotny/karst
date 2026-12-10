import { describe, expect, test } from "vitest";
import {
  addedStylesheetRulesV1,
  selectorNamesClassIdOrElement,
  stylesheetRulesOfSource,
} from "../src/stylesheet-rules";

const rules = (source: string) => {
  const found = stylesheetRulesOfSource("src/app.css", source);
  if (found === null) throw new Error("fixture does not parse");
  return found;
};

/** A stylesheet of only theme material: imports, the scopes app.update writes, tokens, frames and the heading rule. */
const THEME_ONLY = `@import "tailwindcss";
@import "karst/catalog/theme.css";
@import "karst/catalog/themes/violet-bloom.css";

:where(:root):not(.dark) {
  --primary: oklch(0.55 0.12 40);
}
:where(:root).dark {
  --primary: oklch(0.7 0.12 40);
}
:root {
  --font-heading: ui-serif, Georgia, Cambria, "Times New Roman", Times, serif;
  --karst-color-mode: light;
}
.dark {
  --accent: #223344;
}
@theme {
  --color-board-light: #f0d9b5;
  --color-board-dark: #b58863;
}
@keyframes pulse {
  from { color: #fff; }
  to { color: rgb(0 0 0); }
}

@layer base {
  h1,
  h2,
  h3,
  h4,
  h5,
  h6 {
    font-family: var(--font-heading);
  }
}
`;

/** Part of the chess replay's hand-written `src/app.css`: invented classes with raw colors. */
const CHESS = `${THEME_ONLY}
.chess-shell {
  min-height: 100vh;
  background: radial-gradient(circle at top, #3b2f2f, #1a1414);
  color: #f5ead6;
  font-family: Georgia, serif;
}
.board {
  display: grid;
  grid-template-columns: repeat(8, 1fr);
  border: 4px solid #5c4033;
}
.square.light { background: #f0d9b5; }
.square.dark { background: #b58863; }
.square.selected { box-shadow: inset 0 0 0 3px rgba(20, 85, 30, 0.8); }
.status { padding: 0.5rem 1rem; }
@media (min-width: 640px) {
  .board { width: 32rem; }
}
`;

describe("KST_STYLESHEET_RULES rule and raw color counting", () => {
  test("a class, id or element selector is counted; theme scopes, root and attributes are not", () => {
    for (const selector of [
      ".board",
      "#app",
      "button",
      "main > p",
      ".a:hover",
      "li:not(.done)",
      "html.dark",
    ])
      expect(selectorNamesClassIdOrElement(selector), selector).toBe(true);
    for (const selector of [":root", "*", "::selection", '[data-state="open"]', ":where(:root)"])
      expect(selectorNamesClassIdOrElement(selector), selector).toBe(false);
  });

  test("imports, theme scopes, variable rules, @theme, @keyframes and the heading-font layer count no rule", () => {
    expect(rules(THEME_ONLY)).toEqual([]);
  });

  test("the chess stylesheet's class rules count, each with the raw colors its declarations hold", () => {
    expect(rules(CHESS).map((row) => [row.key, row.colors])).toEqual([
      ["{.chess-shell", 3],
      ["{.board", 1],
      ["{.square.light", 1],
      ["{.square.dark", 1],
      ["{.square.selected", 1],
      ["{.status", 0],
      ["@media (min-width: 640px){.board", 0],
    ]);
    expect(addedStylesheetRulesV1(rules(THEME_ONLY), rules(CHESS))).toEqual({
      rules: 7,
      colors: 7,
    });
  });

  test("a color function over a variable is no raw color; oklch, hsl and short hex are", () => {
    const [row] = rules(
      ".a { color: rgb(var(--x)); background: hsl(10 20% 30%); border-color: #abc; outline-color: oklch(0.5 0.1 20); }",
    );
    expect(row!.colors).toBe(3);
  });

  test("rules the basis holds add nothing, a changed declaration included; a new stylesheet adds all", () => {
    const changed = CHESS.replace("#5c4033", "#000000");
    expect(addedStylesheetRulesV1(rules(CHESS), rules(changed))).toEqual({ rules: 0, colors: 0 });
    expect(addedStylesheetRulesV1(undefined, rules(CHESS))).toEqual({ rules: 7, colors: 7 });
    const more = `${CHESS}.status { color: #ff0000; }\n`;
    expect(addedStylesheetRulesV1(rules(CHESS), rules(more))).toEqual({ rules: 1, colors: 1 });
  });

  test("a rule nested in a counted rule counts whatever its selector, and an at-rule's declarations count for its rule", () => {
    expect(
      rules(
        ".btn { color: var(--x); &:hover { background: #f00 } &::before { color: #0f0 } &.on { color: #00f } }",
      ).map((row) => [row.key, row.colors]),
    ).toEqual([
      ["{.btn", 0],
      [".btn{&:hover", 1],
      [".btn{&::before", 1],
      [".btn{&.on", 1],
    ]);
    expect(
      rules(".btn { @media (min-width: 1px) { color: #f00 } }").map((row) => [row.key, row.colors]),
    ).toEqual([["{.btn", 1]]);
  });

  test("strings and url() hold no raw color; a literal color function with a nested calc() is one", () => {
    const colorsOf = (declarations: string) => rules(`.a { ${declarations} }`)[0]!.colors;
    expect(colorsOf('content: "#abc"; mask: url(#fade); background: url("#x.svg")')).toBe(0);
    expect(colorsOf("color: rgb(0 0 0 / calc(.5))")).toBe(1);
    // A relative color from a variable reads the theme: uncounted.
    expect(colorsOf("color: oklch(from var(--p) l c h)")).toBe(0);
    // Named colors are not raw colors.
    expect(colorsOf("color: red; background: white")).toBe(0);
  });

  test("only the theme scopes and .dark may set variables uncounted; an id selector counts", () => {
    expect(rules(".board { --light: #f0d9b5 }").map((row) => [row.key, row.colors])).toEqual([
      ["{.board", 1],
    ]);
    expect(rules(".dark { --accent: #223344 }")).toEqual([]);
    // A list of theme scopes and .dark setting only variables is one combined theme rule.
    expect(rules(":root, .dark { --x: #fff }")).toEqual([]);
    expect(rules(":where(:root):not(.dark),\n:where(:root).dark { --x: #fff; --y: #000 }")).toEqual(
      [],
    );
    expect(rules(":root, .dark { color: #fff }").map((row) => [row.key, row.colors])).toEqual([
      ["{:root, .dark", 1],
    ]);
    expect(rules(":root, .board { --x: #fff }").map((row) => [row.key, row.colors])).toEqual([
      ["{:root, .board", 1],
    ]);
    expect(rules("#app { background: #123456 }").map((row) => [row.key, row.colors])).toEqual([
      ["{#app", 1],
    ]);
  });
});
