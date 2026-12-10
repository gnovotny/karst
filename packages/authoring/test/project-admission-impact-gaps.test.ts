import { describe, expect, test } from "vitest";

import { projectAdmissionImpactGapFactsV1 } from "../src/project-admission-impact-gaps.js";
import type { ResolutionQueryV1 } from "../src/project-resolution-index.js";

function resolution(
  input: Partial<ResolutionQueryV1> &
    Pick<ResolutionQueryV1, "sourcePath" | "specifier" | "status">,
): ResolutionQueryV1 {
  const { sourcePath, specifier, status, ...overrides } = input;
  return Object.freeze({
    sourcePath,
    specifier,
    imported: "value",
    local: "value",
    domain: "project-module",
    status,
    candidates: Object.freeze([]),
    candidateDomain: Object.freeze(["app/missing.ts"]),
    targetPath: null,
    targetId: null,
    ...overrides,
  });
}

describe("prepared admission impact gaps", () => {
  test("projects only addressed unresolved authored frontiers with exact locality work", () => {
    const rows = Object.freeze([
      resolution({ sourcePath: "app/affected.ts", specifier: "./missing", status: "missing" }),
      resolution({
        sourcePath: "app/affected.ts",
        specifier: "solid-js",
        status: "missing",
        domain: "installed-module",
        candidateDomain: Object.freeze([]),
      }),
      resolution({
        sourcePath: "app/unrelated.ts",
        specifier: "./other",
        status: "missing",
        candidateDomain: Object.freeze(["app/other.ts", "app/other.tsx"]),
      }),
    ]);
    const observed: readonly [string, string][] = [];
    const gaps = projectAdmissionImpactGapFactsV1(rows, ["app/affected.ts"], (operation, path) =>
      (observed as [string, string][]).push([operation, path]),
    );

    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({
      ownerPath: "app/affected.ts",
      axis: "imports",
      phase: "resolution",
      mayTargetPaths: ["app/missing.ts"],
    });
    expect(observed.filter(([operation]) => operation === "resolution-row-read")).toEqual([
      ["resolution-row-read", "app/affected.ts"],
      ["resolution-row-read", "app/affected.ts"],
    ]);
    expect(observed).not.toContainEqual(["resolution-row-read", "app/unrelated.ts"]);
  });

  test("binds status and conservative target domain into gap identity", () => {
    const missing = resolution({
      sourcePath: "app/importer.ts",
      specifier: "./target",
      status: "missing",
      candidateDomain: Object.freeze(["app/target.ts"]),
    });
    const escape = resolution({ ...missing, status: "escape", candidateDomain: Object.freeze([]) });
    const wider = resolution({
      ...missing,
      candidateDomain: Object.freeze(["app/target.ts", "app/target.tsx"]),
    });
    const [first, second, third] = [missing, escape, wider].map(
      (row) => projectAdmissionImpactGapFactsV1([row], [row.sourcePath])[0],
    );
    expect(new Set([first?.id, second?.id, third?.id]).size).toBe(3);
    expect(first?.mayTargetPaths).toEqual(["app/target.ts"]);
    expect(second?.mayTargetPaths).toEqual([]);
    expect(third?.mayTargetPaths).toEqual(["app/target.ts", "app/target.tsx"]);
  });
});
