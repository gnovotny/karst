/**
 * Dependency-light leaf: no @karst/* runtime imports in src/
 * outside src/query/, no DOM, Zero, or Postgres. `.` barrel module graph is browser-safe
 * (no `node:util` / Node builtins).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import * as publicSurface from "../src/index";

const SRC_ROOT = fileURLToPath(new URL("../src", import.meta.url));
const INDEX = join(SRC_ROOT, "index.ts");

const FORBIDDEN_PACKAGE =
  /from\s+["']@karst\/[^"']+["']|import\s+["']@karst\/[^"']+["']|import\s*\(\s*["']@karst\/[^"']+["']\s*\)|require\s*\(\s*["']@karst\//;

const FORBIDDEN_INFRA =
  /from\s+["'](?:pg|postgres|@rocicorp\/zero|zero|jsdom|happy-dom|react-dom)["']|from\s+["'][^"']*\/node_modules\/(?:pg|postgres)/;

const FORBIDDEN_DOM = /\bdocument\b|\bwindow\b|\bHTMLElement\b|\bquerySelector\b/;

/** Node builtin / node: protocol imports forbidden on the public `.` graph. */
const NODE_BUILTIN_IMPORT =
  /from\s+["']node:[^"']+["']|import\s+["']node:[^"']+["']|from\s+["'](?:fs|path|util|crypto|os|child_process|worker_threads|net|http|https|stream|buffer|events|url|module|assert|perf_hooks|async_hooks|v8|vm)["']|import\s*\(\s*["']node:/;

/** Query code may import `@karst/crypto`; test/query/dependency-direction.test.ts owns its rule. */
const QUERY_ROOT = join(SRC_ROOT, "query");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (p === QUERY_ROOT) continue;
    if (statSync(p).isDirectory()) {
      out.push(...walk(p));
    } else if (name.endsWith(".ts")) {
      out.push(p);
    }
  }
  return out;
}

/**
 * Resolve relative `./foo` imports from a module (static only).
 */
function collectReachableFromIndex(): string[] {
  const seen = new Set<string>();
  const queue: string[] = [INDEX];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/from\s+["'](\.[^"']+)["']/g)) {
      const spec = m[1]!;
      // Resolve .ts extension.
      let resolved = join(file, "..", spec);
      if (!resolved.endsWith(".ts")) {
        if (statSync(resolved + ".ts", { throwIfNoEntry: false })) {
          resolved = resolved + ".ts";
        } else if (statSync(join(resolved, "index.ts"), { throwIfNoEntry: false })) {
          resolved = join(resolved, "index.ts");
        } else {
          continue;
        }
      }
      // Stay under src/ and never enter testing/ via public barrel.
      if (!resolved.startsWith(SRC_ROOT)) continue;
      if (resolved.includes(`${join("testing")}`)) continue;
      queue.push(resolved);
    }
  }
  return [...seen];
}

describe("dependency direction", () => {
  it("src/** imports no other @karst/* runtime packages", () => {
    const files = walk(SRC_ROOT);
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      const rel = relative(SRC_ROOT, file);
      if (FORBIDDEN_PACKAGE.test(text)) {
        offenders.push(`${rel}: @karst/* runtime import`);
      }
      if (FORBIDDEN_INFRA.test(text)) {
        offenders.push(`${rel}: forbidden infra import`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("production modules do not reference DOM globals as ambient authority", () => {
    const prodFiles = walk(SRC_ROOT).filter((f) => !f.includes(`${join("testing")}`));
    const offenders: string[] = [];
    for (const file of prodFiles) {
      const text = readFileSync(file, "utf8");
      const stripped = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      if (FORBIDDEN_DOM.test(stripped)) {
        offenders.push(relative(SRC_ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("src/ including testing/ imports no @karst/* packages at all", () => {
    const files = walk(SRC_ROOT);
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      const staticMatches = text.matchAll(/from\s+["'](@karst\/[^"']+)["']/g);
      for (const m of staticMatches) {
        offenders.push(`${relative(SRC_ROOT, file)}: ${m[1]}`);
      }
      const dynamicMatches = text.matchAll(/import\s*\(\s*["'](@karst\/[^"']+)["']\s*\)/g);
      for (const m of dynamicMatches) {
        offenders.push(`${relative(SRC_ROOT, file)}: dynamic ${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("browser-resolution: `.` barrel graph has no node:util / Node builtins", () => {
    const reachable = collectReachableFromIndex();
    expect(reachable.length).toBeGreaterThan(0);
    // Core `.` surface must be reachable.
    const rels = reachable.map((f) => relative(SRC_ROOT, f));
    expect(rels).toContain("index.ts");
    expect(rels).toContain("transport-walk.ts");
    expect(rels).toContain("transport-value.ts");
    expect(rels).toContain("canonical-codec.ts");
    // host-surface is NOT on the `.` barrel.
    expect(rels).not.toContain("host-surface.ts");

    const offenders: string[] = [];
    for (const file of reachable) {
      const text = readFileSync(file, "utf8");
      // Strip comments so docs mentioning node:util do not false-positive.
      const stripped = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      if (NODE_BUILTIN_IMPORT.test(stripped)) {
        offenders.push(relative(SRC_ROOT, file));
      }
      if (/node:util/.test(stripped)) {
        offenders.push(`${relative(SRC_ROOT, file)}: node:util`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps journal, execution, and host factories off the consumer-safe root", () => {
    for (const privileged of [
      "createExecutionCoordinator",
      "createMemoryJournal",
      "createMemoryOperationHost",
      "systemFault4723",
      "systemFault4724",
      "systemFault4836",
      "validateAndSanitizePublishedFault",
      "validateCatalogRef",
    ]) {
      expect(publicSurface).not.toHaveProperty(privileged);
    }
  });
});
