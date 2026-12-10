import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BrowserRuntimeProfileError,
  browserRuntimeAuthorityManifest,
  parseBrowserRuntimeBootConfig,
  readValidatedBrowserRuntimeProfile,
} from "../src/browser-profile.js";

const VERSION = "a".repeat(64);
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const npm = Object.fromEntries(
  [
    "@tailwindcss/oxide-wasm32-wasi",
    "lightningcss-wasm",
    "esbuild-wasm",
    "@sqlite.org/sqlite-wasm",
  ].map((name) => [name, { version: "1.0.0", integrity: "sha512-YWJjZA==" }]),
);
const authority = (excluded: readonly string[] = []) =>
  browserRuntimeAuthorityManifest({ readinessMs: 30_000, probeMs: 15_000 }, excluded);
const config = () => ({ version: VERSION, pins: { npm }, packs: [], authority: authority() });
function boot() {
  const root = mkdtempSync(join(tmpdir(), "karst-browser-profile-"));
  roots.push(root);
  const path = join(root, "boot.json");
  writeFileSync(path, JSON.stringify(config()));
  return { root, path };
}
const selected = (path: string, version = VERSION) => ({
  KARST_RUNTIME_PROFILE: "browser-runtime",
  KARST_RUNTIME_BOOT_CONFIG: path,
  KARST_RUNTIME_IMAGE_VERSION: version,
});

describe("browser runtime profile", () => {
  it("keeps boot config inert without the supervisor profile variable", () => {
    const { path } = boot();
    expect(
      readValidatedBrowserRuntimeProfile({
        KARST_RUNTIME_BOOT_CONFIG: path,
        KARST_RUNTIME_IMAGE_VERSION: VERSION,
      }),
    ).toBeUndefined();
  });
  it("selects version, substitutes and timeouts without a file catalog", () => {
    const { path } = boot();
    expect(readValidatedBrowserRuntimeProfile(selected(path))).toMatchObject({
      bootConfigPath: path,
      imageVersion: VERSION,
      authority: {
        profile: "browser-runtime",
      },
      substitutePins: { oxide: { name: "@tailwindcss/oxide-wasm32-wasi", version: "1.0.0" } },
    });
    expect(readValidatedBrowserRuntimeProfile(selected(path))?.authority.timeouts).toEqual({
      readinessMs: 30_000,
      probeMs: 15_000,
    });
  });
  it("ignores a timeout key it does not read, such as an earlier image's snapshot interval", () => {
    const earlier = config();
    const timeouts = { ...earlier.authority.timeouts, snapshotMs: 1_000 };
    const profile = parseBrowserRuntimeBootConfig(
      { ...earlier, authority: { ...earlier.authority, timeouts } },
      "/runtime/boot.json",
      VERSION,
    );
    expect(profile.authority.timeouts).toEqual({ readinessMs: 30_000, probeMs: 15_000 });
  });
  it("refuses absent or different supervisor bindings with a coded system diagnostic", () => {
    const { path } = boot();
    const cases = [
      [{ KARST_RUNTIME_PROFILE: "browser-runtime" }, "missing-boot-config"],
      [
        { KARST_RUNTIME_PROFILE: "browser-runtime", KARST_RUNTIME_BOOT_CONFIG: path },
        "missing-image-version",
      ],
      [selected(path, "0".repeat(64)), "image-version-mismatch"],
      [selected(join(path, "missing")), "boot-config-unreadable"],
    ] as const;
    for (const [env, reason] of cases) {
      expect(() => readValidatedBrowserRuntimeProfile(env)).toThrowError(
        expect.objectContaining({
          code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
          fault: "system",
          params: { component: "browser-runtime-profile", reason },
        }),
      );
    }
  });
  it("refuses an unbounded or missing timeout", () => {
    for (const timeouts of [
      { readinessMs: 30_000, probeMs: 600_001 },
      { readinessMs: 30_000 } as { readinessMs: number; probeMs: number },
    ]) {
      expect(() => browserRuntimeAuthorityManifest(timeouts, [])).toThrowError(
        BrowserRuntimeProfileError,
      );
    }
  });
  it("refuses an executable exclusion outside the selected mount", () => {
    const { path } = boot();
    expect(() =>
      parseBrowserRuntimeBootConfig(
        { ...config(), authority: authority(["other/pkg/bin"]) },
        path,
        VERSION,
      ),
    ).toThrowError(BrowserRuntimeProfileError);
  });
  it("carries the starter packages behind lowered image files and refuses a malformed entry", () => {
    const loweredPackages = { "@earendil-works/pi-coding-agent": "0.80.1", chalk: "5.6.2" };
    expect(
      parseBrowserRuntimeBootConfig({ ...config(), loweredPackages }, "/runtime/boot.json", VERSION)
        .loweredPackages,
    ).toEqual(loweredPackages);
    expect(
      parseBrowserRuntimeBootConfig(config(), "/runtime/boot.json", VERSION).loweredPackages,
    ).toEqual({});
    for (const bad of [[], { chalk: 5 }, { "a/b/c": "1.0.0" }, { chalk: "" }]) {
      expect(() =>
        parseBrowserRuntimeBootConfig(
          { ...config(), loweredPackages: bad },
          "/runtime/boot.json",
          VERSION,
        ),
      ).toThrowError(BrowserRuntimeProfileError);
    }
  });
  it("reads boot config once per process and image version", () => {
    const { path } = boot();
    const first = readValidatedBrowserRuntimeProfile(selected(path));
    rmSync(path);
    expect(readValidatedBrowserRuntimeProfile(selected(path))).toBe(first);
    expect(() => readValidatedBrowserRuntimeProfile(selected(path, "0".repeat(64)))).toThrowError(
      expect.objectContaining({
        params: { component: "browser-runtime-profile", reason: "boot-config-unreadable" },
      }),
    );
  });
});
