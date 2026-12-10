// Only @karst/style-engine may import tailwindcss in production.
// tailwind-merge is forbidden everywhere except the render-time merge
// under packages/catalog/src/solid. Scope: src only. Test files may
// import pinned packages as the differential oracle. tools/tw-pin is not
// under any src. style-data is scanned too.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const FORBIDDEN = ["tailwindcss", "tailwind-merge"];

/**
 * The sole production Tailwind edge is the commissioned style-engine boundary.
 *
 * This is intentionally a source/target pair rather than a package-wide skip or a target-wide
 * waiver: only modules below this exact source root may import tailwindcss, and tailwind-merge is
 * admitted only by the catalog styling row (`packages/catalog/src/solid` → `tailwind-merge`). Tailwind
 * compiler types remain private to the engine.
 */
const ALLOWED_PRODUCTION_TAILWIND_IMPORTS = [
  {
    importer: "packages/style-engine/src",
    target: "tailwindcss",
    reason: "the pinned style engine is the sole production Tailwind semantic authority",
  },
  {
    importer: "packages/catalog/src/solid",
    target: "tailwind-merge",
    reason:
      "The render-time class merge for Solid catalog components; the only production tailwind-merge edge",
  },
] as const;

const DQUOTE = '"';
const SQUOTE = "'";

// Extract module specifiers that follow an import position (from / import /
// require) and return which forbidden packages they name. Hand-scanned: the TS7
// preview compiler mis-parses regex literals that contain quote chars, so this
// avoids regex over the source. A quoted string counts only when the preceding
// token is an import position, so unrelated data strings never trip it.
function importsForbidden(source: string): string[] {
  const hits = new Set<string>();
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch !== DQUOTE && ch !== SQUOTE) continue;
    const end = source.indexOf(ch, i + 1);
    if (end < 0) break;
    const specifier = source.slice(i + 1, end);
    const before = source.slice(Math.max(0, i - 12), i).replace(/[\s(]+$/, "");
    if (
      before.endsWith("from") ||
      before.endsWith("require") ||
      (before.endsWith("import") && !before.endsWith("@import"))
    ) {
      for (const pkg of FORBIDDEN) {
        if (specifier === pkg || specifier.startsWith(pkg + "/")) hits.add(pkg);
      }
    }
    i = end;
  }
  return [...hits];
}

function forbiddenImportsForFile(file: string, source: string): string[] {
  const importer = path.relative(REPO_ROOT, file).split(path.sep).join("/");
  return importsForbidden(source).filter(
    (target) =>
      !ALLOWED_PRODUCTION_TAILWIND_IMPORTS.some(
        (edge) =>
          target === edge.target &&
          (importer === edge.importer || importer.startsWith(edge.importer + "/")),
      ),
  );
}

// All production src TS/JS files under packages/.
function productionSrcFiles(): string[] {
  const roots: string[] = [];
  const packagesDir = path.join(REPO_ROOT, "packages");
  for (const pkg of readdirSync(packagesDir)) {
    const src = path.join(packagesDir, pkg, "src");
    if (safeIsDir(src)) roots.push(src);
  }

  const files: string[] = [];
  for (const root of roots) walk(root, files);
  return files;
}

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (safeIsDir(full)) walk(full, out);
    else if (/\.[cm]?[jt]sx?$/.test(entry)) out.push(full);
  }
}

function safeIsDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

describe("no-tailwind-import lint (upstream-as-oracle boundary)", () => {
  const files = productionSrcFiles();

  test("the scan finds production src files (guards against a broken walker)", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  test("only the named style-engine source/target pair imports Tailwind in production", () => {
    const violations: string[] = [];
    for (const file of files) {
      const hits = forbiddenImportsForFile(file, readFileSync(file, "utf8"));
      if (hits.length)
        violations.push(path.relative(REPO_ROOT, file) + " imports " + hits.join(", "));
    }
    expect(
      violations,
      "production Tailwind imports must stay inside style-engine:\n" + violations.join("\n"),
    ).toEqual([]);
  });

  test("the walker REPORTS a real violation end-to-end (fixture, not just the self-test)", () => {
    // Guards the gap a wrong REPO_ROOT would leave: point the actual walk() at a
    // temp tree containing a genuine offending file and prove it is flagged.
    const dir = mkdtempSync(path.join(tmpdir(), "tw-noimport-"));
    try {
      const srcDir = path.join(dir, "src", "nested");
      mkdirSync(srcDir, { recursive: true });
      writeFileSync(
        path.join(srcDir, "bad.ts"),
        'import { twMerge } from "tailwind-merge";\nexport const x = twMerge;\n',
      );
      writeFileSync(path.join(srcDir, "clean.ts"), "export const y = 1;\n");

      const found: string[] = [];
      walk(path.join(dir, "src"), found);
      expect(found.length).toBe(2);

      const violations: string[] = [];
      for (const file of found) {
        const hits = forbiddenImportsForFile(file, readFileSync(file, "utf8"));
        if (hits.length) violations.push(path.relative(dir, file) + " imports " + hits.join(", "));
      }
      expect(violations.length).toBe(1);
      expect(violations[0]).toContain("bad.ts");
      expect(violations[0]).toContain("tailwind-merge");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the matcher recognises the forbidden shapes (self-test)", () => {
    expect(importsForbidden('import { compile } from "tailwindcss";')).toEqual(["tailwindcss"]);
    expect(importsForbidden('import "tailwindcss/theme.css";')).toEqual(["tailwindcss"]);
    expect(importsForbidden('const x = require("tailwind-merge");')).toEqual(["tailwind-merge"]);
    expect(importsForbidden("export { twMerge } from 'tailwind-merge';")).toEqual([
      "tailwind-merge",
    ]);
    // must NOT match unrelated names or non-specifier string literals
    expect(importsForbidden('const s = "tailwindcss is great";')).toEqual([]);
    expect(importsForbidden('const css = `@import "tailwindcss";`;')).toEqual([]);
    expect(importsForbidden('import x from "my-tailwindcss-helper";')).toEqual([]);
  });

  test("the matcher recognises a dynamic import expression", () => {
    expect(importsForbidden('const compiler = await import("tailwindcss");')).toEqual([
      "tailwindcss",
    ]);
  });

  test("the source/target exception admits only tailwindcss inside style-engine", () => {
    const enginePlant = path.join(REPO_ROOT, "packages/style-engine/src/planted.ts");
    expect(forbiddenImportsForFile(enginePlant, 'import { compile } from "tailwindcss";')).toEqual(
      [],
    );
    expect(
      forbiddenImportsForFile(enginePlant, 'import { twMerge } from "tailwind-merge";'),
    ).toEqual(["tailwind-merge"]);

    const graphPlant = path.join(REPO_ROOT, "packages/nf-transform/src/planted.ts");
    expect(forbiddenImportsForFile(graphPlant, 'import { compile } from "tailwindcss";')).toEqual([
      "tailwindcss",
    ]);
  });
});
