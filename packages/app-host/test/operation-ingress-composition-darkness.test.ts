import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

function sourceFiles(root: string): readonly string[] {
  const files: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && path.endsWith(".ts")) files.push(path);
    }
  };
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const src = join(root, entry.name, "src");
    try {
      visit(src);
    } catch (error) {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        error.code !== "ENOENT"
      ) {
        throw error;
      }
    }
  }
  return files.sort();
}

function operationInvocationCompositions(root: string): readonly string[] {
  const findings: string[] = [];
  for (const file of sourceFiles(root)) {
    const source = readFileSync(file, "utf8");
    // This static scan is necessarily incomplete; the enabling session's
    // composition gate is the real guarantee. These spellings cover the known
    // direct, bracket/computed-key, and defineProperty composition paths.
    const initializer =
      /\boperationInvocation\s*:|\boperationInvocation\s*[,}]|\[\s*["']operationInvocation["']\s*\]\s*[:=]|\[\s*["']operation["']\s*\+\s*["']Invocation["']\s*\]\s*[:=]|\bObject\s*\.\s*defineProperty\s*\(\s*[^,]+,\s*["']operationInvocation["']\s*,/g;
    for (const match of source.matchAll(initializer)) {
      const line = source.slice(0, match.index).split("\n").length;
      findings.push(`${relative(root, file)}:${line}`);
    }
  }
  return findings;
}

describe("production operation-invocation composition", () => {
  it("pins the production operationInvocation field compositions to main.ts", () => {
    const packages = join(import.meta.dirname, "../..");
    const findings = operationInvocationCompositions(packages);
    // Two sites, both in main.ts and both built by `productionOperationInvocation`: the boot's
    // deferred invocation and a database attach (`StartedHost.attachDatabase`).
    expect(findings).toHaveLength(2);
    for (const finding of findings) expect(finding).toMatch(/^app-host\/src\/main\.ts:\d+$/);

    const main = readFileSync(join(import.meta.dirname, "../src/main.ts"), "utf8");
    expect(main.match(/\bproductionOperationInvocation\s*\(/g)).toHaveLength(3);
    expect(main.match(/\bcreateOperationInvocationService\s*\(/g)).toHaveLength(1);
    expect(main.match(/\bcreateServerOperationRuntime\s*\(/g)).toHaveLength(1);
    expect(main).not.toContain("invokeWithAmbientAuthority");
  });
});
