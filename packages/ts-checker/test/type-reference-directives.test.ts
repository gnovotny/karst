import { describe, expect, test } from "vitest";
import { authoredTypeReferenceDirectives, type VerdictPreparationEvent } from "../src/verdict";

const inspect = (source: string, observe?: (event: VerdictPreparationEvent) => void) =>
  authoredTypeReferenceDirectives("app.tsx", source, observe);

describe("authored type-reference directive scan", () => {
  test("does not parse source without a triple-slash comment", () => {
    const events: VerdictPreparationEvent[] = [];
    expect(
      inspect(
        'import { Show } from "solid-js"; export const App = () => <Show when={true}><p /></Show>;',
        (event) => events.push(event),
      ),
    ).toEqual([]);
    expect(events).toEqual([]);
  });

  test("lets the parser dismiss a triple-slash text that is no directive", () => {
    const events: VerdictPreparationEvent[] = [];
    expect(
      inspect('// /// <reference types="unused" />\nexport const value = 1;', (event) =>
        events.push(event),
      ),
    ).toEqual([]);
    expect(events).toEqual([
      { kind: "source-parsed", path: "app.tsx", purpose: "type-reference-directive" },
    ]);
  });

  test.each([
    '/// <reference types="node" />\nexport const value = 1;',
    "﻿  /// <reference types='../../outside' />\r\nexport const value = 1;",
    '// header\n/// <reference types="/tmp/types" />\nexport const value = 1;',
  ])("reports the directive in %s", (source) => {
    const result = inspect(source);
    expect(result).toHaveLength(1);
    expect(result[0]?.path).toBe("app.tsx");
    expect(source).toContain(result[0]!.specifier);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result[0])).toBe(true);
  });
});
