import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { browserNodeNotices } from "../scripts/build-browser-node.mjs";

const PACKAGE_ROOT = resolve(import.meta.dirname, "..");

describe("browser-node notices", () => {
  it("carry browser-node's license, the pinned Node license and each bundled package's licenses", async () => {
    const nodeRoot = await mkdtemp(join(tmpdir(), "browser-node-notices-"));
    try {
      await writeFile(join(nodeRoot, "LICENSE"), "Pinned Node license text\n");
      const require = createRequire(join(PACKAGE_ROOT, "package.json"));
      const modules = ["es-module-lexer", "resolve.exports", "cjs-module-lexer"].map((name) =>
        require.resolve(name),
      );
      const notices = await browserNodeNotices(PACKAGE_ROOT, nodeRoot, "v26.13.0", modules);
      expect(notices.startsWith("# packages/browser-runtime/src/node/LICENSE\n\n")).toBe(true);
      expect(notices).toContain("# Node v26.13.0\n\nPinned Node license text\n");
      for (const identity of [
        "es-module-lexer@2.3.2",
        "resolve.exports@2.0.3",
        "cjs-module-lexer@2.2.1",
      ])
        expect(notices).toContain(`# ${identity} — `);
      expect(notices).not.toContain("# rolldown@");
    } finally {
      await rm(nodeRoot, { recursive: true, force: true });
    }
  });
});
