import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

import { bundleClientExecutorRuntime } from "../scripts/assemble-release.mjs";

const { build } = createRequire(new URL("../package.json", import.meta.url))("esbuild");

test("the installed browser runtime has no embedded or external second Router", async () => {
  const staging = await mkdtemp(join(tmpdir(), "karst-router-runtime-"));
  let metadata;
  try {
    // Use the real release entry and options, observing the build at its existing cache port.
    await bundleClientExecutorRuntime(staging, {
      async esbuild(_unit, options) {
        const result = await build(options);
        metadata = result.metafile;
        return result;
      },
    });
    expect(metadata).toBeDefined();
    expect(
      Object.keys(metadata.inputs).filter((path) =>
        /(?:@solidjs[+/]router|solidjs_router)/u.test(path),
      ),
    ).toEqual([]);
    const output = Object.values(metadata.outputs).find((row) =>
      row.exports.includes("bootClientRevision"),
    );
    expect(output).toBeDefined();
    expect(output.exports).toContain("installRouterRevalidate");
    expect(output.imports.map((row) => row.path)).not.toContain("@solidjs/router");
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
});
