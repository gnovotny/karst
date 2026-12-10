import { describe, expect, test } from "vitest";
import { normalizeSource } from "../src/normalize-source";
import {
  MAX_PROJECT_SOURCE_AST_NODES,
  MAX_PROJECT_SOURCE_FILES,
  MAX_PROJECT_SOURCE_UTF8_BYTES,
  normalizeProjectModules,
  splitFileEnvelope,
} from "../src/project";
import { MAX_NF_DEPTH, NormalizeError } from "../src/proto";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

async function codeOfProject(source: string): Promise<string> {
  try {
    await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    return "OK";
  } catch (e) {
    return e instanceof NormalizeError
      ? e.code
      : `RAW:${(e as Error).constructor?.name ?? typeof e}`;
  }
}

async function errOfProject(
  files: { path: string; source: string }[],
): Promise<NormalizeError | null> {
  try {
    await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    return null;
  } catch (e) {
    return e instanceof NormalizeError ? e : null;
  }
}

describe("F-1 deep type annotations → KST_SOURCE_NESTING_DEPTH_EXCEEDED (never raw RangeError)", () => {
  test("arbitrarily deep number[][]… rejects KST_SOURCE_NESTING_DEPTH_EXCEEDED", async () => {
    const deep = "function f(x: number" + "[]".repeat(1499) + ") { return 0; }";
    expect(await codeOfProject(deep)).toBe("KST_SOURCE_NESTING_DEPTH_EXCEEDED");
    await expect(
      normalizeSource(deep, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({ code: "KST_SOURCE_NESTING_DEPTH_EXCEEDED" });
  });

  test("just-under-bound type annotation admits", async () => {
    const shallow = "function f(x: number" + "[]".repeat(10) + ") { return 0; }";
    expect(await codeOfProject(shallow)).toBe("OK");
    await expect(
      normalizeSource(shallow, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).resolves.toBeTruthy();
  });

  test("binary AST at MAX_NF_DEPTH admits; MAX_NF_DEPTH+1 → KST_SOURCE_NESTING_DEPTH_EXCEEDED (entry AST guard)", async () => {
    const at = (depth: number) => {
      const n = depth - 3;
      return `const x = 1${" + 1".repeat(n)};`;
    };
    expect(await codeOfProject(at(MAX_NF_DEPTH))).toBe("OK");
    expect(await codeOfProject(at(MAX_NF_DEPTH + 1))).toBe("KST_SOURCE_NESTING_DEPTH_EXCEEDED");
  });
});

describe("M-1 / FM-1 ingress budget (KST_PROJECT_TOO_LARGE resource; KST_SOURCE_NESTING_DEPTH_EXCEEDED depth only)", () => {
  test(
    "wide flat source (many statements) refuses KST_PROJECT_TOO_LARGE within node budget",
    { timeout: 20_000 },
    async () => {
      // Each `const xN = 1;` is a handful of AST nodes; exceed MAX_PROJECT_SOURCE_AST_NODES.
      const n = Math.ceil(MAX_PROJECT_SOURCE_AST_NODES / 3) + 50;
      const source = Array.from({ length: n }, (_, i) => `const x${i} = 1;`).join("\n");
      const err = await errOfProject([{ path: "app/main.tsx", source }]);
      expect(err?.code).toBe("KST_PROJECT_TOO_LARGE");
      expect(err?.repair?.params).toMatchObject({
        axis: "ast-nodes",
        limit: MAX_PROJECT_SOURCE_AST_NODES,
      });
    },
  );

  test("enormous array literal refuses KST_PROJECT_TOO_LARGE within node budget", async () => {
    const n = MAX_PROJECT_SOURCE_AST_NODES + 500;
    const source = `const xs = [${Array.from({ length: n }, (_, i) => i).join(",")}];`;
    const err = await errOfProject([{ path: "app/main.tsx", source }]);
    expect(err?.code).toBe("KST_PROJECT_TOO_LARGE");
    expect(err?.repair?.params).toMatchObject({ axis: "ast-nodes" });
  });

  test("oversize source-byte cap refuses KST_PROJECT_TOO_LARGE (hard ceiling above clean-path 1 MiB)", async () => {
    const source = `const s = "${"a".repeat(MAX_PROJECT_SOURCE_UTF8_BYTES + 1)}";`;
    expect(new TextEncoder().encode(source).byteLength).toBeGreaterThan(
      MAX_PROJECT_SOURCE_UTF8_BYTES,
    );
    const err = await errOfProject([{ path: "app/main.tsx", source }]);
    expect(err?.code).toBe("KST_PROJECT_TOO_LARGE");
    expect(err?.repair?.params).toMatchObject({
      axis: "utf8-bytes",
      limit: MAX_PROJECT_SOURCE_UTF8_BYTES,
    });
  });

  test("aggregate multi-file envelope refuses KST_PROJECT_TOO_LARGE (many-small-files cannot bypass)", async () => {
    // Each file stays under the per-file node budget; the running project total exceeds it.
    // ~3 AST nodes per `const xN = 1;` (empirical from the single-file wide test).
    const perFile = Math.ceil(MAX_PROJECT_SOURCE_AST_NODES / 6) + 200;
    const files = [0, 1].map((f) => ({
      path: `app/f${f}.tsx`,
      source: Array.from({ length: perFile }, (_, i) => `const x${f}_${i} = 1;`).join("\n"),
    }));
    const err = await errOfProject(files);
    expect(err?.code).toBe("KST_PROJECT_TOO_LARGE");
    expect(err?.repair?.params).toMatchObject({
      axis: "ast-nodes",
      limit: MAX_PROJECT_SOURCE_AST_NODES,
    });
  });

  test("too many files refuses KST_PROJECT_TOO_LARGE on files axis before path validation or sorting", async () => {
    const files = Array.from({ length: MAX_PROJECT_SOURCE_FILES + 1 }, (_, i) => ({
      path: `app/f${i}.tsx`,
      source: "const x = 1;",
    }));
    const err = await errOfProject(files);
    expect(err?.code).toBe("KST_PROJECT_TOO_LARGE");
    expect(err?.repair?.params).toMatchObject({
      axis: "files",
      limit: MAX_PROJECT_SOURCE_FILES,
      actual: MAX_PROJECT_SOURCE_FILES + 1,
    });
  });

  test("split rejects marker-count overflow before allocating every segment", () => {
    const envelope = Array.from(
      { length: MAX_PROJECT_SOURCE_FILES + 1 },
      (_, i) => `// file: app/f${i}.tsx\n`,
    ).join("");
    expect(() => splitFileEnvelope(envelope)).toThrowError(
      expect.objectContaining({
        code: "KST_PROJECT_TOO_LARGE",
        repair: expect.objectContaining({
          params: expect.objectContaining({ axis: "files", limit: MAX_PROJECT_SOURCE_FILES }),
        }),
      }),
    );
  });

  test("whole-envelope byte accounting includes marker and path bytes", () => {
    const hugePath = `app/${"a".repeat(MAX_PROJECT_SOURCE_UTF8_BYTES)}.tsx`;
    const envelope = `// file: ${hugePath}\n`;
    expect(() => splitFileEnvelope(envelope)).toThrowError(
      expect.objectContaining({
        code: "KST_PROJECT_TOO_LARGE",
        repair: expect.objectContaining({
          params: expect.objectContaining({
            axis: "utf8-bytes",
            limit: MAX_PROJECT_SOURCE_UTF8_BYTES,
          }),
        }),
      }),
    );
  });

  test("direct project ingress counts path bytes before path validation", async () => {
    const hugePath = `app/${"a".repeat(MAX_PROJECT_SOURCE_UTF8_BYTES)}.tsx`;
    const err = await errOfProject([{ path: hugePath, source: "" }]);
    expect(err?.code).toBe("KST_PROJECT_TOO_LARGE");
    expect(err?.repair).toMatchObject({
      id: "reduce-or-split-project",
      params: { axis: "utf8-bytes", limit: MAX_PROJECT_SOURCE_UTF8_BYTES },
    });
  });

  test("normal modules unaffected by ingress budget", async () => {
    const source = [
      "function listCompanies() { return 0; }",
      "const roster = <Text>{listCompanies}</Text>;",
    ].join("\n");
    expect(await codeOfProject(source)).toBe("OK");
  });
});
