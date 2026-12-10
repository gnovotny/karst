// The launcher view's preload list (`pageViewPreload`): its static release module graph, its
// stylesheets and its Latin DM Sans face, read from the image's staged directories.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { pageViewPreload } from "../src/page-view-preload";

const temp = await mkdtemp(join(tmpdir(), "page-view-preload-"));
afterAll(() => rm(temp, { recursive: true, force: true }));

const hex = (digit: string): string => digit.repeat(32);
const moduleUrl = (digit: string): string => `/m/r/b3-${hex(digit)}.js`;
const stylesheet = (digit: string): string => `/__karst/project/shell/stylesheet/b3:${hex(digit)}`;
const font = (digit: string): string => `/__karst/project/shell/font/b3:${hex(digit)}`;
const face = (family: string, range: string, url: string): string =>
  `@font-face {\n  font-family: "${family}"; font-style: normal;\n  src: url("${url}") format("woff2");\n  unicode-range: ${range};\n}\n`;

/** A staged release library and shell asset directory holding `modules` and `stylesheets`. */
async function stage(
  name: string,
  modules: Record<string, string>,
  stylesheets: Record<string, string>,
): Promise<{ library: string; shell: string }> {
  const library = join(temp, name, "release-library");
  const shell = join(temp, name, "shell-assets");
  await mkdir(library, { recursive: true });
  await mkdir(shell, { recursive: true });
  for (const [digit, code] of Object.entries(modules))
    await writeFile(join(library, `b3-${hex(digit)}.js`), code);
  for (const [digit, css] of Object.entries(stylesheets))
    await writeFile(join(shell, `project.${hex(digit)}.css`), css);
  return { library, shell };
}

const LATIN = "U+0000-00FF,U+0131";
const LATIN_EXT = "U+0100-02BA";
const view = (code: string): Uint8Array => new TextEncoder().encode(code);

describe("launcher view preload", () => {
  it("lists the static module graph breadth first, each once, without dynamic imports", async () => {
    const { library, shell } = await stage(
      "graph",
      {
        a: `import{x}from"${moduleUrl("c")}";export*from"${moduleUrl("d")}";`,
        b: `import"${moduleUrl("c")}";const later=()=>import("${moduleUrl("e")}");`,
        c: `export const x=1;`,
        d: `import{x}from"${moduleUrl("a")}";`,
      },
      {
        f:
          face("DM Sans Variable", LATIN_EXT, font("1")) +
          face("DM Sans Variable", LATIN, font("2")),
      },
    );
    const preload = await pageViewPreload(
      view(`import{a}from"${moduleUrl("a")}";import{b}from"${moduleUrl("b")}";`),
      [stylesheet("f")],
      library,
      shell,
    );
    expect(preload).toEqual({
      modules: [moduleUrl("a"), moduleUrl("b"), moduleUrl("c"), moduleUrl("d")],
      stylesheets: [stylesheet("f")],
      font: font("2"),
    });
  });

  it("fails the build for a missing module or not exactly one Latin DM Sans face", async () => {
    const { library, shell } = await stage(
      "missing",
      { a: "" },
      {
        f: face("Helm Inter", LATIN, font("1")),
        9: face("DM Sans Variable", LATIN, font("2")) + face("DM Sans Variable", LATIN, font("3")),
      },
    );
    await expect(
      pageViewPreload(view(`import"${moduleUrl("b")}";`), [], library, shell),
    ).rejects.toThrow(/ENOENT/u);
    await expect(
      pageViewPreload(view(`import"${moduleUrl("a")}";`), [stylesheet("f")], library, shell),
    ).rejects.toThrow(/0 Latin DM Sans faces/u);
    await expect(
      pageViewPreload(view(`import"${moduleUrl("a")}";`), [stylesheet("9")], library, shell),
    ).rejects.toThrow(/2 Latin DM Sans faces/u);
  });
});
