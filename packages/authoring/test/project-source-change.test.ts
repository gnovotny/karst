import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform";
import { ACCEPTED_PROJECT_SOURCE_LIMITS_V1 } from "@karst/atlas";
import { describe, expect, test } from "vitest";

import { bindProjectChange, canonicalProjectChange } from "../src/project-authoring-contracts";
import {
  SOURCE_CHANGE_KIND_V1,
  SOURCE_UNIT_OPERATIONS_V1,
  canonicalSourceChangeV1,
  decodeSourceChangeV1,
  encodeSourceChangeV1,
} from "../src/project-source-change";

const UTF8 = new TextEncoder();
const DECODE = new TextDecoder();

async function unit(canonicalPath: string, text: string) {
  const bytes = UTF8.encode(text);
  return {
    canonicalPath,
    bytes,
    contentHash: await sourceContentHash(bytes),
  };
}

describe("source change", () => {
  test("requires an exact snapshot before replacing or removing a source unit", async () => {
    const expectedContentHash = await sourceContentHash(UTF8.encode("export const value = 1;\n"));
    const base = {
      kind: "source-change" as const,
      version: 1 as const,
      basis: "current" as const,
    };

    const replacement = {
      ...base,
      changes: [
        {
          operation: "replace-source-unit",
          path: "src/value.ts",
          expectedContentHash,
          source: UTF8.encode("export const value = 2;\n"),
        },
      ],
    };
    const removal = {
      ...base,
      changes: [
        {
          operation: "remove-source-unit",
          path: "src/value.ts",
          expectedContentHash,
        },
      ],
    };
    for (const destructive of [replacement, removal]) {
      expect(() => canonicalProjectChange(destructive)).toThrow(
        /current permits create-only source changes/u,
      );
      expect(() => bindProjectChange(destructive, null as never)).toThrow(
        /current permits create-only source changes/u,
      );
    }
  });

  test("freezes create, replace, and remove as the only source-unit operations", () => {
    expect(SOURCE_CHANGE_KIND_V1).toBe("source-change");
    expect(SOURCE_UNIT_OPERATIONS_V1).toEqual([
      "create-source-unit",
      "replace-source-unit",
      "remove-source-unit",
    ]);
  });

  test("canonicalizes mixed operations by path so caller order does not change identity", async () => {
    const keep = await unit("src/Keep.tsx", "export const keep = 1;\n");
    const oldFile = await unit("src/Old.tsx", "export const old = 1;\n");
    const replacement = UTF8.encode("export const next = 2;\n");
    const created = UTF8.encode("body { color: red; }\n");
    const unordered = {
      kind: "source-change" as const,
      version: 1 as const,
      changes: [
        {
          operation: "replace-source-unit" as const,
          path: "src/Keep.tsx",
          expectedContentHash: keep.contentHash,
          source: replacement,
        },
        {
          operation: "create-source-unit" as const,
          path: "src/styles.css",
          source: created,
        },
        {
          operation: "remove-source-unit" as const,
          path: "src/Old.tsx",
          expectedContentHash: oldFile.contentHash,
        },
      ],
    };
    const reordered = {
      ...unordered,
      changes: [unordered.changes[2]!, unordered.changes[0]!, unordered.changes[1]!],
    };

    const canonical = canonicalSourceChangeV1(unordered);
    expect(canonical.changes.map((change) => change.path)).toEqual([
      "src/Keep.tsx",
      "src/Old.tsx",
      "src/styles.css",
    ]);
    expect(encodeSourceChangeV1(unordered)).toEqual(encodeSourceChangeV1(reordered));
    expect(encodeSourceChangeV1(canonical)).toEqual(encodeSourceChangeV1(unordered));
  });

  test("canonicalizes bounded origin maps independently of caller order and owns their ranges", () => {
    const source = UTF8.encode("export const value = 2;\n");
    const changes = ["src/A.ts", "src/B.ts"].map((path) => ({
      operation: "replace-source-unit" as const,
      path,
      expectedContentHash: `b3:${"a".repeat(32)}` as const,
      source,
    }));
    const first = {
      previous: { modulePath: "src/A.ts", start: 0, end: 4 },
      next: { modulePath: "src/A.ts", start: 0, end: 4 },
    };
    const second = {
      previous: { modulePath: "src/A.ts", start: 8, end: 12 },
      next: { modulePath: "src/A.ts", start: 9, end: 13 },
    };
    const third = {
      previous: { modulePath: "src/B.ts", start: 1, end: 3 },
      next: { modulePath: "src/B.ts", start: 2, end: 4 },
    };
    const unordered = {
      kind: "source-change" as const,
      version: 1 as const,
      changes,
      originMaps: [[third], [second, first]],
    };
    const reordered = {
      ...unordered,
      originMaps: [[first, second], [third]],
    };

    const canonical = canonicalSourceChangeV1(unordered);
    expect(encodeSourceChangeV1(unordered)).toEqual(encodeSourceChangeV1(reordered));
    first.previous.modulePath = "src/Mutated.ts";
    expect(
      canonical.originMaps
        ?.flatMap((map) => map)
        .some((segment) => segment.previous.modulePath === "src/Mutated.ts"),
    ).toBe(false);
    expect(() => {
      (canonical.originMaps![0]![0]!.previous as { start: number }).start = 2;
    }).toThrow();
  });

  test("rejects duplicate, overlapping, and unbounded origin-map populations", () => {
    const source = UTF8.encode("export const value = 2;\n");
    const changes = ["src/A.ts", "src/B.ts"].map((path) => ({
      operation: "replace-source-unit" as const,
      path,
      expectedContentHash: `b3:${"a".repeat(32)}` as const,
      source,
    }));
    const segment = {
      previous: { modulePath: "src/A.ts", start: 0, end: 4 },
      next: { modulePath: "src/A.ts", start: 0, end: 4 },
    };
    const base = { kind: "source-change" as const, version: 1 as const, changes };

    expect(() =>
      canonicalSourceChangeV1({
        ...base,
        originMaps: [[segment], [segment]],
      }),
    ).toThrow(/duplicate origin map/u);
    expect(() =>
      canonicalSourceChangeV1({
        ...base,
        originMaps: [
          [segment],
          [
            {
              previous: { modulePath: "src/A.ts", start: 2, end: 6 },
              next: { modulePath: "src/B.ts", start: 2, end: 6 },
            },
          ],
        ],
      }),
    ).toThrow(/overlap on the previous side/u);
    expect(() =>
      canonicalSourceChangeV1({
        ...base,
        originMaps: [
          Array.from({ length: ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxDeltaRows + 1 }, () => segment),
        ],
      }),
    ).toThrow(/item limit/u);
    expect(() =>
      canonicalSourceChangeV1({
        ...base,
        originMaps: [
          Array.from({ length: 256 }, (_, index) => ({
            previous: { modulePath: "src/A.ts", start: index * 2, end: index * 2 + 1 },
            next: { modulePath: "src/A.ts", start: index * 2, end: index * 2 + 1 },
          })),
          Array.from({ length: 257 }, (_, index) => ({
            previous: { modulePath: "src/B.ts", start: index * 2, end: index * 2 + 1 },
            next: { modulePath: "src/B.ts", start: index * 2, end: index * 2 + 1 },
          })),
        ],
      }),
    ).toThrow(/aggregate segment limit/u);
  });

  test("rejects hostile origin carriers without invoking their accessors", () => {
    const source = UTF8.encode("export const value = 1;\n");
    let reads = 0;
    const hostile = {
      kind: "source-change",
      version: 1,
      changes: [{ operation: "create-source-unit", path: "src/A.ts", source }],
      get originMaps() {
        reads += 1;
        return [];
      },
    };
    expect(() => canonicalSourceChangeV1(hostile)).toThrow(/ordinary enumerable field/u);
    expect(reads).toBe(0);

    const hostileOperation = Object.defineProperty({}, "operation", {
      enumerable: true,
      get() {
        reads += 1;
        return "create-source-unit";
      },
    });
    expect(() =>
      canonicalSourceChangeV1({
        kind: "source-change",
        version: 1,
        changes: [hostileOperation],
      }),
    ).toThrow(/ordinary enumerable field/u);
    expect(reads).toBe(0);

    const oversized: unknown[] = [];
    oversized.length = ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxDeltaRows + 1;
    expect(() =>
      canonicalSourceChangeV1({
        kind: "source-change",
        version: 1,
        changes: [{ operation: "create-source-unit", path: "src/A.ts", source }],
        originMaps: oversized,
      }),
    ).toThrow(/item limit/u);
  });

  test("refuses duplicate paths, empty batches, mixed Project Change kinds, and extra fields", () => {
    const source = UTF8.encode("export const value = 1;\n");
    expect(() =>
      canonicalSourceChangeV1({
        kind: "source-change",
        version: 1,
        changes: [
          { operation: "create-source-unit", path: "src/A.tsx", source },
          {
            operation: "remove-source-unit",
            path: "src/A.tsx",
            expectedContentHash: "b3:" + "a".repeat(32),
          },
        ],
      }),
    ).toThrow(/duplicate source change path "src\/A\.tsx"/u);
    expect(() =>
      canonicalSourceChangeV1({
        kind: "source-change",
        version: 1,
        changes: [],
      }),
    ).toThrow(/source change must contain at least one operation/u);
    expect(() =>
      canonicalSourceChangeV1({
        kind: "source-change",
        version: 1,
        changes: [{ operation: "create-source-unit", path: "src/A.tsx", source, edits: [] }],
      }),
    ).toThrow(/unexpected field/u);
  });

  test("refuses invalid UTF-8, unsupported source kind, and path escape", () => {
    const creating = (path: string, source: Uint8Array) => () =>
      canonicalSourceChangeV1({
        kind: "source-change",
        version: 1,
        changes: [{ operation: "create-source-unit", path, source }],
      });
    expect(creating("src/Bad.tsx", Uint8Array.of(0xff))).toThrow(
      /source change\.changes\[0\]\.source must be UTF-8/u,
    );
    expect(creating("src/App.module.css", UTF8.encode(".private { color: red; }\n"))).toThrow(
      /unsupported source change path "src\/App\.module\.css"/u,
    );
    expect(creating("../escape.tsx", UTF8.encode("export const escaped = 1;\n"))).toThrow(
      /must be a bounded canonical project-relative path/u,
    );
  });

  test("round-trips the canonical source-change codec and rejects trailing bytes", async () => {
    const keep = await unit("src/Keep.tsx", "export const keep = 1;\n");
    const encoded = encodeSourceChangeV1({
      kind: "source-change",
      version: 1,
      changes: [
        {
          operation: "create-source-unit",
          path: "src/styles.css",
          source: UTF8.encode("body { color: red; }\n"),
        },
        {
          operation: "replace-source-unit",
          path: "src/Keep.tsx",
          expectedContentHash: keep.contentHash,
          source: UTF8.encode("export const keep = 2;\n"),
        },
      ],
    });
    const decoded = decodeSourceChangeV1(encoded);
    expect(encodeSourceChangeV1(decoded)).toEqual(encoded);
    expect(decoded.changes.map((change) => change.operation)).toEqual([
      "replace-source-unit",
      "create-source-unit",
    ]);
    expect(hashCanonicalId("b3:", encoded)).toBe("b3:93333e2e13f3cd87f0029b8207b1918e");
    expect(() => decodeSourceChangeV1(Uint8Array.from([...encoded, 0]))).toThrow(/trailing bytes/u);
  });

  test("round-trips a create at the selected source blob byte limit", { timeout: 30_000 }, () => {
    const source = new Uint8Array(ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxSourceBlobBytes);
    const encoded = encodeSourceChangeV1({
      kind: "source-change",
      version: 1,
      changes: [{ operation: "create-source-unit", path: "src/limit.ts", source }],
    });

    expect(encoded.byteLength).toBeGreaterThan(
      ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxSourceBlobBytes,
    );
    const decoded = decodeSourceChangeV1(encoded);
    const created = decoded.changes[0];
    expect(decoded.changes).toHaveLength(1);
    if (created?.operation !== "create-source-unit") {
      throw new Error("expected create-source-unit");
    }
    expect(created.path).toBe("src/limit.ts");
    expect(Buffer.compare(created.source, source)).toBe(0);
  });

  test("admits selected TS/TSX/non-module CSS and refuses .d.ts", () => {
    const source = UTF8.encode("export const value = 1;\n");
    for (const path of ["src/app.ts", "src/App.tsx", "src/styles.css"] as const) {
      expect(
        canonicalSourceChangeV1({
          kind: "source-change",
          version: 1,
          changes: [{ operation: "create-source-unit", path, source }],
        }).changes[0]!.path,
      ).toBe(path);
    }
    expect(() =>
      canonicalSourceChangeV1({
        kind: "source-change",
        version: 1,
        changes: [
          {
            operation: "create-source-unit",
            path: "src/types.d.ts",
            source: UTF8.encode("export interface Row {}\n"),
          },
        ],
      }),
    ).toThrow(/unsupported source change path "src\/types\.d\.ts"/u);
  });

  test("refuses reordered canonical source-change bytes", () => {
    const encoded = encodeSourceChangeV1({
      kind: "source-change",
      version: 1,
      changes: [
        {
          operation: "create-source-unit",
          path: "src/a.ts",
          source: UTF8.encode("export const a = 1;\n"),
        },
        {
          operation: "create-source-unit",
          path: "src/b.ts",
          source: UTF8.encode("export const b = 1;\n"),
        },
      ],
    });
    const reordered = UTF8.encode(
      DECODE.decode(encoded)
        .replace("src/a.ts", "src/x.ts")
        .replace("src/b.ts", "src/a.ts")
        .replace("src/x.ts", "src/b.ts"),
    );
    expect(reordered).not.toEqual(encoded);
    expect(() => decodeSourceChangeV1(reordered)).toThrow(/noncanonical/u);
  });
});
