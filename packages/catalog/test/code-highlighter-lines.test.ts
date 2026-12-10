// The stream colourer (`lineColourer`): lines coloured in batches, each continuing from the state
// the batch before returned, equal one cold colouring of the same lines (warm = cold).
import { expect, test } from "vitest";

import type { LineState } from "../src/solid/lib/code-highlighter";
import { lineColourer, pathLanguage } from "../src/solid/lib/shiki-highlighter";

// JSX, and a template string and a block comment that run across lines, so a batch that starts
// inside them colours right only from the carried state.
const TSX = [
  'import { For } from "solid-js";',
  "",
  "export default function Board(props: { readonly size: number }) {",
  "  const label = `rows: ${props.size}",
  "    and columns ${props.size * 2}`;",
  "  /* a comment",
  "     across lines */",
  "  return (",
  '    <main class="board">',
  "      <For each={[1, 2, 3]}>{(row) => <div data-row={row}>{label}</div>}</For>",
  "    </main>",
  "  );",
  "}",
];

const CSS = [
  ".board { display: grid; }",
  "/* the light squares,",
  "   then the dark ones */",
  ".square.light { background: #eeeed2; }",
  ".square.dark {",
  "  background: #769656;",
  "}",
];

test.each([
  ["src/routes/index.tsx", TSX],
  ["src/app.css", CSS],
])("%s coloured in batches equals one cold colouring", async (path, lines) => {
  const colour = await lineColourer();
  const language = pathLanguage(path)!;
  const cold = colour(lines, language, null);
  expect(cold.lines).toHaveLength(lines.length);
  expect(new Set(cold.lines.flat().map((token) => token.style)).size).toBeGreaterThan(2);
  for (const size of [1, 2, 3, 5]) {
    const warm: (typeof cold.lines)[number][] = [];
    let state: LineState | null = null;
    for (let at = 0; at < lines.length; at += size) {
      const batch = colour(lines.slice(at, at + size), language, state);
      warm.push(...batch.lines);
      state = batch.state;
    }
    expect({ size, lines: warm }).toEqual({ size, lines: cold.lines });
  }
  // The carried state is what makes it so: a batch started cold inside the comment colours apart.
  const inside = lines.findIndex((line) => line.trimStart().startsWith("/*")) + 1;
  expect(colour(lines.slice(inside), language, null).lines).not.toEqual(cold.lines.slice(inside));
});

test("a token's style carries both themes' colours", async () => {
  const colour = await lineColourer();
  const [line] = colour(["const a = 1;"], "typescript", null).lines;
  expect(line!.map((token) => token.content).join("")).toBe("const a = 1;");
  expect(line![0]!.style).toMatch(/^--shiki-light:#[0-9a-f]{6};--shiki-dark:#[0-9a-f]{6};$/iu);
});
