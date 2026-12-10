/**
 * A drafted parse or type error names a line and column; on a long line (`:2:1325`) the agent read
 * the file to find it. The refusal now carries the text around the position. The fixtures are
 * drafted results of live-brief runs 2026-11-27 (bab75f ask-first.editorial frame 2173, ee94d6
 * hand-written.kanban frame 1353): the written file and the row as the result carried it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import { withPositionExcerptsV1 } from "../src/draft-position-excerpt.js";

const trial = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/position-excerpt/${name}.json`, import.meta.url), "utf8"),
  ) as { path: string; source: string; diagnostic: GateDiagnostic };

describe("drafted position excerpts", () => {
  it("shows a parse error's position on a long line", () => {
    const { path, source, diagnostic } = trial("editorial-parse");
    const [row] = withPositionExcerptsV1([diagnostic], [{ path, source }]);
    expect(row!.message).toBe(
      `${diagnostic.message}\n` +
        '…<p class="mt-2 text-xs">By Field Notes writers</p></a>)}</div></section></main>}}\n' +
        `${" ".repeat(81)}^`,
    );
  });

  it("shows a type error's position cut to 80 characters on each side", () => {
    const { path, source, diagnostic } = trial("kanban-type");
    const [row] = withPositionExcerptsV1([diagnostic], [{ path, source }]);
    const [, line, caret] = row!.message.split("\n").slice(-3);
    expect(row!.message.startsWith(`${diagnostic.message}\n`)).toBe(true);
    expect(line).toBe(
      '…ss="mt-1 h-9 w-full rounded-md border border-border bg-background px-2 text-sm" value={card.status} disabled={saving()} onChange={e=>change(card.id,e.currentTar…',
    );
    expect(caret).toBe(`${" ".repeat(81)}^`);
    expect(line!.slice(caret!.length - 1)).toMatch(/^value=\{card\.status\}/u);
  });

  it("keeps a short line whole without its indentation, and leaves other rows and unknown files", () => {
    const source = "export function Page() {\n\t  return <p>{count + 1}</p>;\r\n}\n";
    const at = source.indexOf("count");
    const row = (code: string, candidateFile = "src/page.tsx"): GateDiagnostic => ({
      code,
      fault: "user",
      message: "Cannot find name 'count'.",
      repair: { id: "resolve-type-error", params: { candidateFile, candidateStart: at } },
    });
    const files = [{ path: "src/page.tsx", source }];
    expect(withPositionExcerptsV1([row("KST_TYPE_ERROR")], files)[0]!.message).toBe(
      "Cannot find name 'count'.\nreturn <p>{count + 1}</p>;\n           ^",
    );
    const other = row("KST_UNRESOLVED_IDENTIFIER");
    const elsewhere = row("KST_TYPE_ERROR", "src/other.tsx");
    expect(withPositionExcerptsV1([other, elsewhere], files)).toEqual([other, elsewhere]);
    const four = withPositionExcerptsV1(
      [elsewhere, ...Array.from({ length: 4 }, () => row("KST_PARSE_ERROR"))],
      files,
    );
    expect(four.map((entry) => entry.message.includes("\n"))).toEqual([
      false,
      true,
      true,
      true,
      false,
    ]);
  });
});
