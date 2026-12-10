import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC_ROOT = fileURLToPath(new URL("../../src/query", import.meta.url));
// Query code reaches the operation root by relative import, not by package name.
const ALLOWED_KARST = new Set(["@karst/crypto"]);
const FORBIDDEN_WORDS =
  /@rocicorp\/zero|app-host|client-runtime|@karst\/graph|@karst\/authoring|@karst\/oracle|\bdocument\b|\bwindow\b|OptimisticStore/;

function walk(directory: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else if (name.endsWith(".ts")) files.push(path);
  }
  return files;
}

describe("query dependency direction", () => {
  it("src/query imports only @karst/crypto", () => {
    const offenders: string[] = [];
    for (const file of walk(SRC_ROOT)) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/(?:from\s+|import\s*\(\s*)["'](@karst\/[^"']+)["']/g)) {
        if (!ALLOWED_KARST.has(match[1]!)) {
          offenders.push(`${relative(SRC_ROOT, file)}: ${match[1]}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("production source contains no host, UI, Zero, graph, daemon, oracle, DOM, or optimism authority", () => {
    const offenders: string[] = [];
    for (const file of walk(SRC_ROOT).filter((path) => !path.includes(`${join("testing")}`))) {
      const stripped = readFileSync(file, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      if (FORBIDDEN_WORDS.test(stripped)) {
        offenders.push(relative(SRC_ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});
