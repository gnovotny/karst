import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { LockedInstance, Lockfile } from "@karst/dependencies/lockfile";
import { hostNativeBindingName } from "@karst/style-engine/project-authority";

import {
  browserRuntimeAuthorityManifest,
  readValidatedBrowserRuntimeProfile,
} from "@karst/os/browser-profile";
import { styleCompileNativeAuthority } from "../../style-engine/test/native-fixture";
import {
  installedStyleCompileAuthority,
  installedStyleNatives,
} from "../src/installed-style-authority.js";
import type { ProjectDependencies } from "../src/project-dependencies.js";
import {
  decodeDependencyDerivation,
  dependencyDerivation,
  encodeDependencyDerivation,
} from "../src/dependency-derivation.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { startNodeProjectService } from "../src/node-project-service.js";
import { validateProjectRoot } from "../src/project-root.js";

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function selectedManifest(): void {
  const root = mkdtempSync(join(tmpdir(), "karst-profile-gate-"));
  roots.push(root);
  const path = join(root, "manifest.json");
  const npm = Object.fromEntries(
    [
      "@tailwindcss/oxide-wasm32-wasi",
      "lightningcss-wasm",
      "esbuild-wasm",
      "@sqlite.org/sqlite-wasm",
    ].map((name) => [name, { version: "1.0.0", integrity: "sha512-YWJjZA==" }]),
  );
  const bytes = Buffer.from(
    JSON.stringify({
      pins: { webc: {}, npm },
      version: "a".repeat(64),
      packs: [],
      authority: browserRuntimeAuthorityManifest({ readinessMs: 30_000, probeMs: 15_000 }, []),
    }),
  );
  writeFileSync(path, bytes);
  vi.stubEnv("KARST_RUNTIME_BOOT_CONFIG", path);
  vi.stubEnv("KARST_RUNTIME_IMAGE_VERSION", "a".repeat(64));
}

/** An npm lockfile holding only the host's native style packages. */
function nativeLock(omit?: string): Lockfile {
  const native = styleCompileNativeAuthority();
  const instance = (
    key: string,
    row: Readonly<{ name: string; version: string; integrity: string }>,
    dependencies: Readonly<Record<string, string>> = {},
  ): LockedInstance => ({
    key,
    name: row.name,
    version: row.version,
    integrity: row.integrity,
    resolved: null,
    dependencies,
    peerDependencies: {},
    dev: false,
    optional: false,
    bundled: false,
    hasInstallScript: null,
    os: [],
    cpu: [],
    libc: [],
  });
  const instances = (["oxide", "lightningcss"] as const)
    .flatMap((role) => {
      const bindingKey = `node_modules/${hostNativeBindingName(role)}`;
      return [
        instance(`node_modules/${native[role].wrapper.name}`, native[role].wrapper, {
          [hostNativeBindingName(role)]: bindingKey,
        }),
        instance(bindingKey, native[role].binding),
      ];
    })
    .filter((row) => row.name !== omit);
  return {
    manager: "npm",
    fileName: "package-lock.json",
    root: {},
    instances: new Map(instances.map((row) => [row.key, row])),
    patches: [],
  };
}

function nativeLockfile(omit?: string): Pick<ProjectDependencies, "styleNatives"> {
  return { styleNatives: installedStyleNatives(nativeLock(omit)) };
}

describe("browser profile installed style bindings", () => {
  it("projects image-pinned wasm style bindings when the installed graph contains only native packages", () => {
    selectedManifest();
    vi.stubEnv("KARST_RUNTIME_PROFILE", "browser-runtime");
    const profile = readValidatedBrowserRuntimeProfile()!;
    const projected = installedStyleCompileAuthority(nativeLockfile(), profile);
    expect(projected.oxide.binding).toMatchObject(profile.substitutePins.oxide);
    expect(projected.lightningcss.binding).toMatchObject(profile.substitutePins.lightningcss);
    const native = installedStyleCompileAuthority(nativeLockfile());
    expect(native.oxide.binding.name).toBe("@tailwindcss/oxide-linux-x64-gnu");
    expect(() =>
      installedStyleCompileAuthority(nativeLockfile("@tailwindcss/oxide"), profile),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_INSTALLED_PACKAGE_MISSING",
        params: expect.objectContaining({ reason: "package-missing" }),
      }),
    );
  });

  it("a stored dependency derivation's style rows build the authority the parse builds", () => {
    const lockfile = nativeLock();
    const checked = `b3:${"4".repeat(52)}`;
    const decoded = decodeDependencyDerivation(
      encodeDependencyDerivation(dependencyDerivation(lockfile, checked)),
      checked,
    )!;
    const parsed = installedStyleNatives(lockfile);
    expect(parsed.oxide.wrapper).not.toBeNull();
    expect(Object.keys(parsed.lightningcss.dependencies)).not.toHaveLength(0);
    expect(decoded.styleNatives).toEqual(parsed);
    expect(installedStyleCompileAuthority({ styleNatives: decoded.styleNatives })).toEqual(
      installedStyleCompileAuthority({ styleNatives: parsed }),
    );
  });
});

describe("browser profile source mode", () => {
  it("refuses a folder-sourced configuration at start, before the lease or any store opens", async () => {
    selectedManifest();
    vi.stubEnv("KARST_RUNTIME_PROFILE", "browser-runtime");
    const root = mkdtempSync(join(tmpdir(), "karst-profile-folder-"));
    roots.push(root);
    writeFileSync(
      join(root, "karst.config.json"),
      JSON.stringify({
        data: { database: { kind: "sqlite" } },
        authoring: { nativeFilesystem: true },
        agent: { protocols: ["patch"] },
      }),
    );
    const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
    await expect(startNodeProjectService(project)).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
      fault: "system",
      params: { component: "browser-runtime-profile", reason: "folder-sourced" },
    });
    expect(readdirSync(root)).toEqual(["karst.config.json"]);
  });
});
