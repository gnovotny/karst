import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { blake3_256 } from "@karst/crypto";
import { describe, expect, test } from "vitest";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(PACKAGE_ROOT, "..", "..");
const require = createRequire(import.meta.url);

const EXPECTED_TAILWIND_VERSION = "4.3.2";
const EXPECTED_TAILWIND_INTEGRITY =
  "sha512-WtctNNSH8A9jlMIqxzuYumOHU5uGZyRv0Q5svQl+oEPy5w84YpBxdb7MdqyiSPQge5jTJ6zFQLq0PFygdccSBA==";
const EXPECTED_VIRTUAL_PATHS = [
  "tailwindcss",
  "tailwindcss/theme.css",
  "tailwindcss/preflight.css",
  "tailwindcss/utilities.css",
] as const;

function packageIntegrity(lock: string, packageKey: string): string | undefined {
  const escapedKey = packageKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const row = lock.match(new RegExp(`^  ${escapedKey}:\\n((?:    .*\\n)*)`, "m"));
  return row?.[1]?.match(/^    resolution: \{integrity: ([^}]+)\}$/m)?.[1];
}

function assertTailwindLockPin(lock: string): void {
  expect(packageIntegrity(lock, `tailwindcss@${EXPECTED_TAILWIND_VERSION}`)).toBe(
    EXPECTED_TAILWIND_INTEGRITY,
  );
}

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

describe("pinned Tailwind authority", () => {
  test("declares and resolves the exact Tailwind and PostCSS production pins", () => {
    const manifest = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8"));
    expect(manifest.dependencies.tailwindcss).toBe(EXPECTED_TAILWIND_VERSION);
    expect(manifest.dependencies.postcss).toBe("8.5.33");

    const tailwindManifest = JSON.parse(
      readFileSync(require.resolve("tailwindcss/package.json"), "utf8"),
    );
    const postcssManifest = JSON.parse(
      readFileSync(require.resolve("postcss/package.json"), "utf8"),
    );
    expect(tailwindManifest.version).toBe(EXPECTED_TAILWIND_VERSION);
    expect(postcssManifest.version).toBe("8.5.33");
  });

  test("pins Tailwind's package-manager integrity in the lockfile", () => {
    const lock = readFileSync(path.join(REPO_ROOT, "pnpm-lock.yaml"), "utf8");
    expect(lock).toContain("  packages/style-engine:");
    assertTailwindLockPin(lock);

    const otherIntegrity = packageIntegrity(lock, "postcss@8.5.33");
    expect(otherIntegrity).toBeDefined();
    const movedIntegrity = lock
      .replace(
        `tailwindcss@${EXPECTED_TAILWIND_VERSION}:\n` +
          `    resolution: {integrity: ${EXPECTED_TAILWIND_INTEGRITY}}`,
        `tailwindcss@${EXPECTED_TAILWIND_VERSION}:\n` +
          `    resolution: {integrity: ${otherIntegrity}}`,
      )
      .replace(
        `postcss@8.5.33:\n    resolution: {integrity: ${otherIntegrity}}`,
        `postcss@8.5.33:\n    resolution: {integrity: ${EXPECTED_TAILWIND_INTEGRITY}}`,
      );
    expect(packageIntegrity(movedIntegrity, "postcss@8.5.33")).toBe(EXPECTED_TAILWIND_INTEGRITY);
    expect(packageIntegrity(movedIntegrity, `tailwindcss@${EXPECTED_TAILWIND_VERSION}`)).toBe(
      otherIntegrity,
    );
    expect(() => assertTailwindLockPin(movedIntegrity)).toThrow();
  });

  test("generated assets retain their exact bytes and BLAKE3 identities", async () => {
    const generated = await import("../src/tailwind-assets.gen");
    expect(generated.TAILWIND_PACKAGE).toEqual({
      name: "tailwindcss",
      version: EXPECTED_TAILWIND_VERSION,
      integrity: EXPECTED_TAILWIND_INTEGRITY,
    });
    expect(generated.TAILWIND_ASSET_PATHS).toEqual(EXPECTED_VIRTUAL_PATHS.slice(0, 4));
    expect(
      Object.values(generated.PINNED_TAILWIND_ASSETS).map((asset) => asset.byteLength),
    ).toEqual([29_557, 19_480, 8_382, 21]);
    for (const asset of Object.values(generated.PINNED_TAILWIND_ASSETS)) {
      expect(asset.bytes.byteLength).toBe(asset.byteLength);
      expect(hex(blake3_256(asset.bytes))).toBe(asset.blake3);
    }
  });

  test("the resolver's virtual path set is exact and stable", async () => {
    const authority = await import("../src/authority");
    expect(authority.TAILWIND_VIRTUAL_PATHS).toEqual(EXPECTED_VIRTUAL_PATHS);
    for (const virtualPath of EXPECTED_VIRTUAL_PATHS) {
      const result = authority.resolveTailwindStylesheet(virtualPath);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.path).toBe(virtualPath);
    }
  });

  test("asset verification rejects a one-byte mutation", async () => {
    const authority = await import("../src/authority");
    const generated = await import("../src/tailwind-assets.gen");
    const index = generated.PINNED_TAILWIND_ASSETS.tailwindcss;
    const changedBytes = index.bytes.slice();
    changedBytes[0] ^= 1;
    const changed = {
      ...generated.PINNED_TAILWIND_ASSETS,
      tailwindcss: { ...index, bytes: changedBytes },
    };
    expect(() => authority.verifyPinnedTailwindAssets(changed)).toThrow(/integrity/i);
  });

  test("refuses an authority naming an unpinned Tailwind build with a coded system fault", async () => {
    const authority = await import("../src/authority");
    const generated = await import("../src/tailwind-assets.gen");

    // The ACCEPTING control: the real pin still passes, so the refusal below is
    // discriminating and not a check that refuses everything.
    expect(() =>
      authority.assertPinnedTailwindMetadata({
        version: generated.TAILWIND_PACKAGE.version,
        packageIntegrity: generated.TAILWIND_PACKAGE.integrity,
      }),
    ).not.toThrow();

    expect(() =>
      authority.assertPinnedTailwindMetadata({
        version: generated.TAILWIND_PACKAGE.version,
        packageIntegrity: `${generated.TAILWIND_PACKAGE.integrity}-forged`,
      }),
    ).toThrowError(
      expect.objectContaining({ code: "KST_STYLE_COMPILER_PIN_MISMATCH", fault: "system" }),
    );
    // The code is in the message too, so a log line that lost the properties
    // still names the diagnostic.
    expect(() =>
      authority.assertPinnedTailwindMetadata({
        version: generated.TAILWIND_PACKAGE.version,
        packageIntegrity: "sha512-not-the-pin",
      }),
    ).toThrow(/^KST_STYLE_COMPILER_PIN_MISMATCH: /);
  });

  test.each([
    "/etc/passwd",
    "file:///tmp/style.css",
    "../theme.css",
    "tailwindcss/../package.json",
    "node_modules/tailwindcss/index.css",
  ])(
    "rejects non-virtual and absolute import path %s without ambient lookup",
    async (specifier) => {
      const authority = await import("../src/authority");
      const result = authority.resolveTailwindStylesheet(specifier);
      expect(result).toMatchObject({
        ok: false,
        diagnostics: [
          {
            code: "KST_STYLE_IMPORT_INVALID",
            fault: "system",
            category: "import-resolution",
          },
        ],
      });

      const implementation = readFileSync(path.join(PACKAGE_ROOT, "src/authority.ts"), "utf8");
      expect(implementation).not.toContain("node:fs");
      expect(implementation).not.toContain("node_modules");
    },
  );

  // This case shells a real `tsrs -p tsconfig.build.json`, so its cost is the compiler's, not the
  // assertion's, and vitest's 5s default is not survivable on a machine running several agents —
  // #899 recorded it reding a whole `ci-local test` lane, which is fail-fast, so one load artifact
  // suppressed `test:slow` and `assert-test-lane-ran` and reported a style-engine defect that did
  // not exist. Measured 2026-08-17 on this 8-core host with `dist/` and `tsconfig.build.tsbuildinfo`
  // both removed (a genuinely cold build): 2366 ms at load average 13.6, against the >5000 ms the
  // field failure took. 60s is ~25x the measured worst case; it is a load fence, not a budget, and
  // it weakens no assertion below.
  test("public declarations expose no Tailwind or unstable compiler type", () => {
    execFileSync("pnpm", ["build"], { cwd: PACKAGE_ROOT, stdio: "pipe" });
    const dist = path.join(PACKAGE_ROOT, "dist");
    const declarationText = readdirSync(dist)
      .filter((name) => name.endsWith(".d.ts"))
      .map((name) => readFileSync(path.join(dist, name), "utf8"))
      .join("\n");
    expect(declarationText).not.toMatch(
      /__unstable__|from ["']tailwindcss|import\(["']tailwindcss/,
    );
  }, 60_000);
});
