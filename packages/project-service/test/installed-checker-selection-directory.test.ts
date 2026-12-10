import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, onTestFinished, vi } from "vitest";
import { nodeOwnedDirectory } from "@karst/os/node";
import { browserRuntimeAuthorityManifest } from "@karst/os/browser-profile";

import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { createInstalledCheckerSelectionOwnerV1 } from "../src/installed-checker-selection.js";
import { parseProjectManifest } from "@karst/dependencies/lockfile";
import { EMPTY_VENDOR_LOCK } from "@karst/dependencies/vendor";
import type { ProjectDependencies } from "../src/project-dependencies.js";

const publicationInputs = vi.hoisted(() => [] as unknown[]);
vi.mock("@karst/authoring/project-collection-typings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@karst/authoring/project-collection-typings")>()),
  createFsCandidateTypingsPublisher(input: unknown) {
    publicationInputs.push(input);
    return {
      outputPath: (input as { outputPath: string }).outputPath,
      publish: async () => ({ kind: "obsolete" as const }),
    };
  },
}));

it("selects the owned-directory sync port only under the browser runtime profile", async () => {
  const projectRoot = "/workspace";
  const dependencies: ProjectDependencies = Object.freeze({
    root: projectRoot,
    manifest: parseProjectManifest(new TextEncoder().encode("{}")),
    lockfile: () => null,
    installedPackageNames: new Set<string>(),
    styleNatives: null,
    identity: `b3:${"0".repeat(52)}`,
    release: null,
    releasePackageNames: new Set<string>(),
    vendor: EMPTY_VENDOR_LOCK,
  });
  const serving = createProjectCatalogServing().servingProjection;
  const native = createInstalledCheckerSelectionOwnerV1(dependencies, serving, { checker: "tsrs" });
  await native.close();
  expect(publicationInputs.at(-1)).toEqual({ outputPath: join(projectRoot, "karst-env.d.ts") });

  const npm = Object.fromEntries(
    [
      "@tailwindcss/oxide-wasm32-wasi",
      "lightningcss-wasm",
      "esbuild-wasm",
      "@sqlite.org/sqlite-wasm",
    ].map((name) => [name, { version: "1.0.0", integrity: "sha512-YWJjZA==" }]),
  );
  const bootDirectory = mkdtempSync(join(tmpdir(), "karst-checker-selection-profile-"));
  onTestFinished(() => rmSync(bootDirectory, { recursive: true, force: true }));
  const bootConfig = join(bootDirectory, "boot.json");
  writeFileSync(
    bootConfig,
    JSON.stringify({
      pins: { npm },
      version: "b".repeat(64),
      packs: [],
      authority: browserRuntimeAuthorityManifest({ readinessMs: 30_000, probeMs: 15_000 }, []),
    }),
  );
  vi.stubEnv("KARST_RUNTIME_PROFILE", "browser-runtime");
  vi.stubEnv("KARST_RUNTIME_BOOT_CONFIG", bootConfig);
  vi.stubEnv("KARST_RUNTIME_IMAGE_VERSION", "b".repeat(64));
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const selected = createInstalledCheckerSelectionOwnerV1(dependencies, serving, {
    checker: "tsrs",
  });
  await selected.close();
  expect(publicationInputs.at(-1)).toEqual({
    outputPath: join(projectRoot, "karst-env.d.ts"),
    ownedDirectory: nodeOwnedDirectory,
  });
});
