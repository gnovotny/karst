// A pinned npm package whose tarball ships no license text gets the checked-in text as its
// `LICENSE` in the image; a tarball that ships one refuses, so a re-pin drops the checked-in copy.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  PIN_LICENSES,
  REPOSITORY_ROOT,
  pinLicensePath,
  stagePinLicense,
  stagePinLicenses,
  type ImagePins,
} from "../src/image.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function target(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "karst-pin-license-"));
  roots.push(root);
  return root;
}

/** The first line each declared license's text opens with. */
const OPENING: Record<string, RegExp> = {
  "Apache-2.0": /Apache License\s+Version 2\.0/u,
  MIT: /^MIT License\n\nCopyright \(c\) /u,
  "MPL-2.0": /Mozilla Public License Version 2\.0/u,
};

describe("image pin licenses", () => {
  it("cover pins and packages they bundle, each with the text of its declared license", async () => {
    const pins = JSON.parse(
      await readFile(new URL("../image-pins.json", import.meta.url), "utf8"),
    ) as ImagePins;
    for (const path of PIN_LICENSES) {
      const [name = path, bundled] = path.split("/node_modules/");
      const pin = pins.npm[name];
      expect(pin, path).toBeDefined();
      // Every package a pin bundles without a text declares MIT in its own package.json.
      const license = bundled === undefined ? pin!.license : "MIT";
      const text = await readFile(join(REPOSITORY_ROOT, pinLicensePath(path)), "utf8");
      expect(text, path).toMatch(OPENING[license]!);
      expect(pinLicensePath(path)).not.toContain("node_modules");
    }
    const mpl = await readFile(join(REPOSITORY_ROOT, pinLicensePath("lightningcss-wasm")), "utf8");
    expect(mpl).toContain(
      `https://github.com/parcel-bundler/lightningcss at tag v${pins.npm["lightningcss-wasm"]!.version}`,
    );
  });

  it("stages the text as the package's LICENSE and refuses a package that ships one", async () => {
    const root = await target();
    await stagePinLicense(root, "lightningcss-wasm");
    expect(await readFile(join(root, "LICENSE"), "utf8")).toBe(
      await readFile(join(REPOSITORY_ROOT, pinLicensePath("lightningcss-wasm")), "utf8"),
    );
    const shipped = await target();
    await writeFile(join(shipped, "LICENSE"), "MIT License\n");
    await expect(stagePinLicense(shipped, "lightningcss-wasm")).rejects.toThrow();
    expect(await readFile(join(shipped, "LICENSE"), "utf8")).toBe("MIT License\n");
  });

  it("stages a bundled package's text inside its pin", async () => {
    const root = await target();
    await mkdir(join(root, "node_modules", "napi-wasm"), { recursive: true });
    await stagePinLicenses(root, "lightningcss-wasm");
    expect(await readFile(join(root, "LICENSE"), "utf8")).toBe(
      await readFile(join(REPOSITORY_ROOT, pinLicensePath("lightningcss-wasm")), "utf8"),
    );
    expect(await readFile(join(root, "node_modules", "napi-wasm", "LICENSE"), "utf8")).toBe(
      await readFile(
        join(REPOSITORY_ROOT, pinLicensePath("lightningcss-wasm/node_modules/napi-wasm")),
        "utf8",
      ),
    );
  });
});
