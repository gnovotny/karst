// The JavaScript the image builds itself is written in ASCII, so V8 holds each module at one byte
// per character; non-ASCII the pass cannot rewrite fails the build.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { asciiImageJavaScript, asciiImageModule } from "../src/image.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("image ASCII", () => {
  it("rewrites comments, strings, regexes and identifiers to escapes of the same meaning", () => {
    const text =
      "// a \u2014 b\nconst caf\u00e9 = /[\u00b7]/u;\nexport default [caf\u00e9, '\u2026'];\n";
    const ascii = asciiImageModule(text, "host/page-view.js");
    expect(ascii).not.toMatch(/[\u0080-\uffff]/u);
    expect(ascii).toContain("const caf\\u{e9} = /[\\u00b7]/u;");
    expect(ascii).toContain("'\\u2026'");
  });

  it("refuses non-ASCII the pass keeps", () => {
    expect(() => asciiImageModule("String.raw`\u2014`;\n", "host/x.js")).toThrow(
      /host\/x\.js holds non-ASCII the pass cannot rewrite/u,
    );
  });

  it("rewrites JavaScript files under the named directories and leaves other files", async () => {
    const staging = await mkdtemp(join(tmpdir(), "karst-image-ascii-"));
    roots.push(staging);
    await mkdir(join(staging, "host/browser-node"), { recursive: true });
    await mkdir(join(staging, "karst"), { recursive: true });
    await writeFile(join(staging, "host/browser-node/node.js"), "// \u2014\nexport {};\n");
    await writeFile(join(staging, "host/notes.md"), "\u2014\n");
    await writeFile(join(staging, "karst/kept.js"), "// \u2014\n");
    await asciiImageJavaScript(staging, ["host"]);
    expect(await readFile(join(staging, "host/browser-node/node.js"), "utf8")).toBe(
      "// \\u2014\nexport {};\n",
    );
    expect(await readFile(join(staging, "host/notes.md"), "utf8")).toBe("\u2014\n");
    expect(await readFile(join(staging, "karst/kept.js"), "utf8")).toBe("// \u2014\n");
  });
});
