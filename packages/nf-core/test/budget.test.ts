import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

// The decoder ships in the client bundle (tens-of-kB budget).
// Its only runtime dependencies are the neutral identity/hash/atlas leaves.

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const packageManifest = (): Record<string, unknown> =>
  JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as Record<string, unknown>;

test("@karst/nf-core has only neutral runtime dependencies", () => {
  const pkg = packageManifest();
  expect(pkg["dependencies"] ?? {}).toEqual({
    "@karst/crypto": "workspace:*",
    "@karst/atlas": "workspace:*",
  });
  expect(pkg["peerDependencies"] ?? {}).toEqual({});
});

test("@karst/nf-core has no optional runtime dependencies", () => {
  expect(packageManifest()["optionalDependencies"] ?? {}).toEqual({});
});

test("@karst/nf-core does not bundle runtime dependencies", () => {
  const pkg = packageManifest();
  expect(pkg["bundledDependencies"] ?? pkg["bundleDependencies"] ?? []).toEqual([]);
});

test("every public export targets package-local source", () => {
  const exports = packageManifest()["exports"] as Record<string, string>;
  expect(Object.values(exports).every((target) => target.startsWith("./src/"))).toBe(true);
});

test("every declared public export target exists", () => {
  const exports = packageManifest()["exports"] as Record<string, string>;
  expect(Object.values(exports).every((target) => existsSync(join(packageDir, target)))).toBe(true);
});

test("@karst/nf-core remains a private workspace package", () => {
  expect(packageManifest()["private"]).toBe(true);
});
