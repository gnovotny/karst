import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const WORKSPACE_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const CATALOG_ROOT = join(WORKSPACE_ROOT, "packages/catalog");
const CATALOG_SRC_ROOT = join(CATALOG_ROOT, "src");

const IMPORT_SPECIFIER = /(?:from\s+|import\s*(?:\(\s*)?|require\s*\(\s*)["']([^"']+)["']/g;

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else if (name.endsWith(".ts")) files.push(path);
  }
  return files;
}

function productionText(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
}

function packageJson(packageName: string): {
  readonly dependencies?: Readonly<Record<string, string>>;
} {
  return JSON.parse(
    readFileSync(join(WORKSPACE_ROOT, "packages", packageName, "package.json"), "utf8"),
  ) as { readonly dependencies?: Readonly<Record<string, string>> };
}

describe("catalog dependency direction", () => {
  it("allows no source-relative import to escape catalog", () => {
    const offenders: string[] = [];
    for (const file of walk(CATALOG_SRC_ROOT)) {
      const text = productionText(file);
      for (const match of text.matchAll(IMPORT_SPECIFIER)) {
        const specifier = match[1]!;
        if (!specifier.startsWith(".")) continue;
        const target = resolve(dirname(file), specifier);
        const packageRelative = relative(CATALOG_ROOT, target);
        if (
          packageRelative === ".." ||
          packageRelative.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
          isAbsolute(packageRelative)
        ) {
          offenders.push(`${relative(CATALOG_SRC_ROOT, file)}: ${specifier}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("has no legacy reverse package edges", () => {
    const dependencies = packageJson("catalog").dependencies ?? {};
    expect(dependencies).not.toHaveProperty("@karst/reactive-host");
    expect(dependencies).not.toHaveProperty("@karst/reactive-value");
    expect(dependencies).not.toHaveProperty("@karst/nf-transform");
    expect(dependencies).not.toHaveProperty("@karst/nf-core");
  });

  it.each(["reactive-value", "reactive-host"])(
    "removes the %s legacy facade package",
    (packageName) => {
      expect(existsSync(join(WORKSPACE_ROOT, "packages", packageName))).toBe(false);
    },
  );
});
