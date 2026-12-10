// The themes guidance's list of theme variables: one line per color app.update takes, then the
// theme's other colors, none twice; each catalog component a line names uses that variable.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

import { APP_THEME_COLOR_TOKENS_V1 } from "../src/app-settings";
import { GUIDANCE } from "../src/guidance.gen";

const SOLID = fileURLToPath(new URL("../../catalog/src/solid/", import.meta.url));

const SECTION = GUIDANCE.themes!.sections.find((row) => row.heading === "Theme variables")!.text;
/** Where app.update's list ends and the theme's other colors begin. */
const OTHERS = "The theme also has";

/** The served "Theme variables" lines `- \`<token>\`: <text>`, in order: app.update's list, then the theme's others. */
function tokenLines(
  list: "app.update" | "others" | "all" = "all",
): [token: string, text: string][] {
  const [own, others] = SECTION.split(OTHERS);
  const text = list === "all" ? SECTION : list === "app.update" ? own! : others!;
  return [...text.matchAll(/^- `([a-z-]+)`: (.+)$/gmu)].map((match) => [match[1]!, match[2]!]);
}

/** A component name as its catalog file's source, `ui/` or `composite/`. */
function componentSource(name: string): string {
  const file = name.replace(/(?<=[a-z])(?=[A-Z])/gu, "-").toLowerCase();
  for (const directory of ["ui", "composite"])
    try {
      return readFileSync(`${SOLID}${directory}/${file}.tsx`, "utf8");
    } catch {}
  throw new Error(`no catalog component file for ${name}`);
}

describe("the themes guidance's theme variables", () => {
  test("list every color app.update takes, once, in its order", () => {
    expect(tokenLines("app.update").map(([token]) => token)).toEqual([
      ...APP_THEME_COLOR_TOKENS_V1,
    ]);
  });

  test("list the theme's other colors after it, none of them app.update's and none twice", () => {
    const others = tokenLines("others").map(([token]) => token);
    expect(others.length).toBeGreaterThan(0);
    expect(others.filter((token) => APP_THEME_COLOR_TOKENS_V1.includes(token as never))).toEqual(
      [],
    );
    const all = tokenLines().map(([token]) => token);
    expect(new Set(all).size).toBe(all.length);
  });

  test("the tag colors line names components that use each listed tag color and its foreground", () => {
    const line = /^- `tag-<color>` and `tag-<color>-foreground` \(([^)]+)\): (.+)$/mu.exec(SECTION);
    expect(line, "the tag colors line").not.toBeNull();
    const colors = line![1]!.split(", ");
    expect(colors).toHaveLength(9);
    const names = [...line![2]!.matchAll(/\b[A-Z][A-Za-z]+\b/gu)].map(([name]) => name);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names)
      for (const color of colors)
        for (const token of [`tag-${color}`, `tag-${color}-foreground`])
          expect(
            new RegExp(String.raw`-${token}(?![\w-])`, "u").test(componentSource(name)),
            `${name} uses ${token}`,
          ).toBe(true);
  });

  test("name only components that use the variable", () => {
    for (const [token, text] of tokenLines()) {
      // A class naming the variable exactly: `bg-card`, not `bg-card-foreground`.
      const uses = new RegExp(String.raw`-${token}(?![\w-])`, "u");
      for (const [name] of text.matchAll(/\b[A-Z][A-Za-z]+\b/gu))
        expect(uses.test(componentSource(name)), `${name} uses ${token}`).toBe(true);
    }
  });
});
