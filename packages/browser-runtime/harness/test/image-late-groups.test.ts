import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { lateGroup, stripImage } from "../../src/image.js";

describe("image late groups", () => {
  it("defers Pi's bundle and packages, and PGlite's wasm and data, and keeps what boot reads", () => {
    for (const path of [
      "starter/node_modules/@earendil-works/pi-coding-agent/dist/bundle/index.js",
      "karst/node_modules/@earendil-works/chord/dist/context.js",
      "starter/node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm",
    ])
      expect(lateGroup(path), path).toBe("agent");
    for (const path of [
      "node_modules/@electric-sql/pglite/dist/pglite.wasm",
      "starter/node_modules/@electric-sql/pglite/dist/pglite.data",
      "karst/node_modules/@electric-sql/pglite/dist/hstore.tar.gz",
    ])
      expect(lateGroup(path), path).toBe("pglite");
    for (const path of [
      "node_modules/@electric-sql/pglite/dist/index.js",
      "karst/dist/bin.js",
      "starter/node_modules/openai-compat/index.js",
      "starter/src/app.tsx",
      "node_modules/openai/index.mjs",
      // The module executor's prebuilt runtime: the host copies it into its first generation.
      "module-runtime/explicit-browser/worker/__karst/runtime.js",
      // A sqlite project's first start needs its Worker and its dialect, with no late install.
      "providers/sqlite-worker.mjs",
      "node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm",
      "module-runtime/explicit-browser/worker/__karst/collection-dialect-sqlite.js",
    ])
      expect(lateGroup(path), path).toBeUndefined();
    expect(lateGroup("host/browser-node/node.js")).toBe("host");
    // Only a native export reads the release's runtime archive.
    expect(lateGroup("karst/runtime/karst.tgz")).toBe("export");
    // So does a Cloudflare tab build, which also reads the stock packages beside it.
    expect(lateGroup("karst/runtime/node_modules/radix3/dist/index.mjs")).toBe("export");
    expect(lateGroup("karst/runtime/node_modules/radix3/package.json")).toBe("export");
  });

  it("defers packages only Pi reaches, by their innermost installed directory", () => {
    const piOnly = new Set([
      "starter/node_modules/marked/",
      "starter/node_modules/gaxios/node_modules/uuid/",
    ]);
    expect(lateGroup("starter/node_modules/marked/lib/marked.esm.js", piOnly)).toBe("agent");
    expect(lateGroup("starter/node_modules/gaxios/node_modules/uuid/index.js", piOnly)).toBe(
      "agent",
    );
    expect(lateGroup("starter/node_modules/marked-extra/index.js", piOnly)).toBeUndefined();
    expect(lateGroup("karst/node_modules/marked/lib/marked.esm.js", piOnly)).toBeUndefined();
  });

  it("strips Lucide's cjs and esm builds but their entries and the starter's release archives, and keeps what the image uses", async () => {
    const staging = await mkdtemp(join(tmpdir(), "karst-image-strip-"));
    try {
      const lucide = "starter/node_modules/@lucide/solid/dist";
      const files = [
        "starter/.karst-release/karst.tgz",
        "starter/node_modules/karst/runtime/karst.tgz",
        "karst/runtime/karst.tgz",
        `${lucide}/cjs/Icon.js`,
        `${lucide}/cjs/icons/bell.js`,
        `${lucide}/cjs/lucide-solid.js`,
        `${lucide}/esm/Icon.mjs`,
        `${lucide}/esm/icons/bell.mjs`,
        `${lucide}/esm/lucide-solid.mjs`,
        `${lucide}/source/Icon.jsx`,
        `${lucide}/source/icons/bell.jsx`,
        `${lucide}/types/Icon.d.ts`,
        `${lucide}/types/icons/bell.d.ts`,
      ];
      for (const file of files) {
        await mkdir(join(staging, dirname(file)), { recursive: true });
        await writeFile(join(staging, file), "x\n");
      }
      const removed = await stripImage(staging);
      expect([...removed].filter((path) => path.includes("@lucide/solid")).sort()).toEqual([
        `${lucide}/cjs/Icon.js`,
        `${lucide}/cjs/icons/bell.js`,
        `${lucide}/esm/Icon.mjs`,
        `${lucide}/esm/icons/bell.mjs`,
      ]);
      expect(removed.has("starter/.karst-release/karst.tgz")).toBe(true);
      expect(removed.has("starter/node_modules/karst/runtime/karst.tgz")).toBe(true);
      for (const kept of [
        "karst/runtime/karst.tgz",
        // An export's Lucide transform reads these in the Cloudflare tab build.
        `${lucide}/cjs/lucide-solid.js`,
        `${lucide}/esm/lucide-solid.mjs`,
        `${lucide}/source/Icon.jsx`,
        `${lucide}/source/icons/bell.jsx`,
        `${lucide}/types/Icon.d.ts`,
        `${lucide}/types/icons/bell.d.ts`,
      ])
        await expect(stat(join(staging, kept)), kept).resolves.toBeDefined();
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  });
});
