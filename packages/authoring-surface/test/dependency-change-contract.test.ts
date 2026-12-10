/** The dependency status codec: the held and last changes and the accepted direct list. */
import { describe, expect, it } from "vitest";
import {
  ownDependencyChangeResultV2,
  ownDependencyChangeStatusV2,
} from "../src/dependency-change-contract.js";

const entry = (over: Record<string, unknown> = {}) => ({
  name: "left-pad",
  range: "^1.3.0",
  version: "1.3.0",
  dev: false,
  release: false,
  ...over,
});
const status = (direct: unknown) => ({ pending: null, last: null, ended: [], waiting: [], direct });

describe("dependency change status", () => {
  it("owns the direct list, a null version and the dev and release flags", () => {
    const owned = ownDependencyChangeStatusV2(
      status([
        entry({ name: "@types/node", range: "^22.0.0", version: null, dev: true }),
        entry(),
        entry({ name: "solid-js", range: "2.0.0", version: "2.0.0", release: true }),
      ]),
    );
    expect(owned.direct.map((row) => [row.name, row.version, row.dev, row.release])).toEqual([
      ["@types/node", null, true, false],
      ["left-pad", "1.3.0", false, false],
      ["solid-js", "2.0.0", false, true],
    ]);
    expect(Object.isFrozen(owned.direct)).toBe(true);
    expect(Object.isFrozen(owned.direct[0])).toBe(true);
    // An empty specifier is legal in package.json (npm reads it as `*`).
    expect(ownDependencyChangeStatusV2(status([entry({ range: "" })])).direct[0]?.range).toBe("");
    // A legacy registry name that is not lowercase is a manifest's own.
    expect(
      ownDependencyChangeStatusV2(status([entry({ name: "JSONStream" })])).direct,
    ).toHaveLength(1);
  });

  it("refuses a status without the list, and lists past their bounds", () => {
    expect(() =>
      ownDependencyChangeStatusV2({ pending: null, last: null, ended: [], waiting: [] }),
    ).toThrow("dependency change status.direct is required");
    expect(() => ownDependencyChangeStatusV2({ pending: null, last: null, direct: [] })).toThrow(
      "dependency change status.ended is required",
    );
    expect(() =>
      ownDependencyChangeStatusV2({ ...status([]), ended: Array.from({ length: 65 }) }),
    ).toThrow("ended has more than 64 entries");
    const many = Array.from({ length: 1001 }, (_, index) =>
      entry({ name: `p${String(index).padStart(4, "0")}` }),
    );
    expect(() => ownDependencyChangeStatusV2(status(many))).toThrow("more than 1000 entries");
    expect(() => ownDependencyChangeStatusV2(status(many.slice(0, 1000)))).not.toThrow();
    for (const [over, message] of [
      [{ name: "a".repeat(215) }, ".name is longer than 214"],
      [{ range: "x".repeat(2049) }, ".range is longer than 2048"],
      [{ version: "1".repeat(257) }, ".version is longer than 256"],
    ] as const) {
      expect(() => ownDependencyChangeStatusV2(status([entry(over)]))).toThrow(message);
    }
  });

  it("refuses malformed entries", () => {
    for (const [direct, message] of [
      [{}, "direct must be an array"],
      [[entry({ dev: "yes" })], ".dev must be a boolean"],
      [[{ name: "a", range: "1", version: null, dev: false }], ".release is required"],
      [[entry({ release: "no" })], ".release must be a boolean"],
      [[entry({ version: "" })], ".version must be non-empty text"],
      [[entry({ range: 1 })], ".range must be text without NUL"],
      [[entry({ range: "^1\0" })], ".range must be text without NUL"],
      [[entry({ extra: true })], "has unknown field extra"],
      [[entry(), entry()], ".name is not after the previous name"],
      [[entry({ name: "b" }), entry({ name: "a" })], ".name is not after the previous name"],
    ] as const) {
      expect(() => ownDependencyChangeStatusV2(status(direct))).toThrow(message);
    }
  });
});

describe("dependency change result", () => {
  const result = (over: Record<string, unknown> = {}) => ({
    revision: 2,
    outcome: "accepted",
    changeId: "dep1_b3:1",
    origin: "update",
    dependencyIdentity: "b3:1",
    acceptedRevisionId: "apr2_b3:1",
    newPackages: [],
    changed: [
      { name: "left-pad", from: null, to: "1.3.0" },
      { name: "ms", from: "2.1.2", to: "2.1.3" },
      { name: "octokit", from: "4.0.0", to: null },
    ],
    warnings: [],
    diagnostics: [],
    ...over,
  });

  it("owns the direct packages an accepted change moved", () => {
    const owned = ownDependencyChangeResultV2(result());
    expect(owned.changed.map((row) => [row.name, row.from, row.to])).toEqual([
      ["left-pad", null, "1.3.0"],
      ["ms", "2.1.2", "2.1.3"],
      ["octokit", "4.0.0", null],
    ]);
    expect(Object.isFrozen(owned.changed[0])).toBe(true);
  });

  it("refuses a revision 1 result, unsorted or unmoved entries, and changes off an accepted outcome", () => {
    for (const [over, message] of [
      [{ revision: 1 }, ".revision must be 2"],
      [{ changed: undefined }, ".changed is required"],
      [
        {
          changed: [
            { name: "ms", from: "1.0.0", to: "2.0.0" },
            { name: "left-pad", from: null, to: "1.3.0" },
          ],
        },
        ".name is not after the previous name",
      ],
      [{ changed: [{ name: "ms", from: "2.1.2", to: "2.1.2" }] }, "does not change its version"],
      [{ outcome: "unchanged", acceptedRevisionId: null }, ".changed does not match its outcome"],
    ] as const) {
      const value: Record<string, unknown> = result(over);
      if ("changed" in over && over.changed === undefined) delete value.changed;
      expect(() => ownDependencyChangeResultV2(value)).toThrow(message);
    }
  });
});
