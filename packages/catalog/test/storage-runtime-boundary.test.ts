import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const RUNTIME_PATH = "packages/catalog/src/solid/storage-runtime.ts";
// Use the release assembly's existing browser bundler without another catalog dependency.
const { build } = createRequire(join(REPO_ROOT, "packages/karst/package.json"))("esbuild");

type PackageManifest = {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly exports?: Readonly<Record<string, string>>;
};

function repoSource(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

describe("catalog storage runtime boundary", () => {
  it("keeps the runtime private and declares its browser hashing dependency", () => {
    const manifest = JSON.parse(repoSource("packages/catalog/package.json")) as PackageManifest;
    const imports = [...repoSource(RUNTIME_PATH).matchAll(/from\s+["'](@karst\/[^"']+)["']/g)].map(
      (match) => match[1],
    );
    expect(imports).toEqual(["@karst/crypto"]);
    expect(manifest.dependencies?.["@karst/crypto"]).toBe("workspace:*");
    expect(manifest.dependencies?.["@karst/storage"]).toBeUndefined();
    expect(Object.values(manifest.exports ?? {})).not.toContain("./src/solid/storage-runtime.ts");
  });

  it("bundles the complete browser import closure without host or Node modules", async () => {
    const bundle: {
      metafile: {
        inputs: Record<string, unknown>;
        outputs: Record<string, { imports: readonly unknown[] }>;
      };
    } = await build({
      absWorkingDir: REPO_ROOT,
      entryPoints: [RUNTIME_PATH],
      bundle: true,
      write: false,
      platform: "browser",
      format: "esm",
      metafile: true,
    });
    const inputs = Object.keys(bundle.metafile.inputs);
    expect(inputs).toContain(RUNTIME_PATH);
    expect(inputs).toContain("packages/crypto/src/browser.ts");
    expect(
      inputs.filter(
        (path) =>
          path.startsWith("packages/") &&
          path !== RUNTIME_PATH &&
          !path.startsWith("packages/crypto/"),
      ),
    ).toEqual([]);
    expect(Object.values(bundle.metafile.outputs).flatMap((output) => output.imports)).toEqual([]);
  });
});
