// The browser image ships epoxy from its pin, never node-worker's third-party CDN. The
// package archive is checked against its npm integrity before it reaches `stageEpoxy`.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { EPOXY_FILES, EPOXY_IMAGE_ROOT, stageEpoxy, type EpoxyPin } from "../src/relay-image.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const FILES = {
  "full.js": Buffer.from("export function init() {}\n"),
  "full.wasm": Buffer.from([0, 97, 115, 109]),
};

/** An extractor writing `files` as the package's `dist/` with its LICENSE. */
function untarWith(files: Record<string, Buffer>) {
  return async (_bytes: Buffer, target: string) => {
    await mkdir(join(target, "dist"), { recursive: true });
    for (const [name, bytes] of Object.entries(files))
      await writeFile(join(target, "dist", name), bytes);
    await writeFile(join(target, "LICENSE"), "MIT License\n");
  };
}

async function staging(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "karst-relay-image-"));
  roots.push(root);
  return root;
}

describe("epoxy in the browser image", () => {
  it("stages the package files and the license under host/epoxy", async () => {
    const root = await staging();
    await stageEpoxy(root, async () => Buffer.alloc(0), untarWith(FILES));
    for (const name of EPOXY_FILES)
      expect(await readFile(join(root, EPOXY_IMAGE_ROOT, name))).toEqual(FILES[name]);
    expect(await readFile(join(root, EPOXY_IMAGE_ROOT, "LICENSE"), "utf8")).toContain("MIT");
  });

  it("pins the MIT npm build by archive integrity", async () => {
    const pins = JSON.parse(
      await readFile(new URL("../image-pins.json", import.meta.url), "utf8"),
    ) as { epoxy: EpoxyPin };
    expect(pins.epoxy).toMatchObject({
      package: "@mercuryworkshop/epoxy-tls",
      version: "3.0.0-alpha.5",
      license: "MIT",
      url: "https://registry.npmjs.org/@mercuryworkshop/epoxy-tls/-/epoxy-tls-3.0.0-alpha.5.tgz",
    });
    expect(pins.epoxy.integrity).toMatch(/^sha512-/u);
    // The browser runtime supervisor hands browser-node exactly this directory as `epoxyBase`.
    const supervisor = await readFile(new URL("../web/supervisor.js", import.meta.url), "utf8");
    expect(supervisor).toContain(`const EPOXY_ROOT = "${EPOXY_IMAGE_ROOT}";`);
  });
});
