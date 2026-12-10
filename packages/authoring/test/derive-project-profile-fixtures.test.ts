import { describe, expect, test } from "vitest";

import {
  LARGE_PROFILE_FILE_COUNT,
  LARGE_PROFILE_LINES_PER_FILE,
  LARGE_PROFILE_SOURCE_BYTES,
  LARGE_PROFILE_TOTAL_LINES,
  largeProfileSources,
} from "./support/derive-project-profile-fixtures";

const ENCODER = new TextEncoder();

function lineCount(source: string): number {
  return source.trimEnd().split("\n").length;
}

describe("derive-project profile fixtures", () => {
  test("keeps the registered large-project recipe at one byte-exact authority", () => {
    const sources = largeProfileSources({
      path: "app/main.tsx",
      source: "export function value() { return 1; }\n",
    });

    expect(sources).toHaveLength(LARGE_PROFILE_FILE_COUNT);
    expect(LARGE_PROFILE_FILE_COUNT).toBe(100);
    expect(LARGE_PROFILE_LINES_PER_FILE).toBe(500);
    expect(LARGE_PROFILE_TOTAL_LINES).toBe(50_000);
    expect(sources.reduce((count, file) => count + lineCount(file.source), 0)).toBe(
      LARGE_PROFILE_TOTAL_LINES,
    );
    expect(sources.reduce((bytes, file) => bytes + ENCODER.encode(file.source).length, 0)).toBe(
      LARGE_PROFILE_SOURCE_BYTES,
    );
    expect(LARGE_PROFILE_SOURCE_BYTES).toBe(1_850_487);
    expect(sources[0]?.source.split("\n")[0]).toBe("export function value() { return 1; }");
    expect(sources[99]?.path).toBe("app/perf/module-099.tsx");
    expect(sources[99]?.source.split("\n")[499]).toBe("// deterministic perf filler 099:499");
  });
});
