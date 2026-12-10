import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { previewHostFiles, PREVIEW_HOST_MODULE } from "../../src/preview-host-files";

describe("browser preview host files", () => {
  it("gives the browser image the same preview host files, importing the host from its own URL", async () => {
    const files = await previewHostFiles(PREVIEW_HOST_MODULE);
    expect([...files.keys()].sort()).toEqual(
      ["service-worker-host.js", "service-worker.js", "preview-host.js"].sort(),
    );
    expect(String(files.get("service-worker-host.js"))).toContain(
      'import { createPreviewHost } from "/host/preview/preview-host.js"',
    );
    expect(String(files.get("service-worker.js"))).not.toMatch(/^import /m);
    expect(String(files.get("preview-host.js"))).toBe(
      await readFile(resolve("packages/browser-runtime/src/preview-host.js"), "utf8"),
    );
  });
});
