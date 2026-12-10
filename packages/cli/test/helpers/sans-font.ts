import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const encoder = new TextEncoder();
const face = (file: string, range: string) =>
  `@font-face {\n  font-family: "DM Sans Variable"; font-style: normal; font-display: swap;\n` +
  `  font-weight: 100 1000; src: url("./${file}") format("woff2");\n  unicode-range: ${range};\n}\n`;

/**
 * A release's export copy of DM Sans (`ReleaseEjectPolicyV1.sansFont`) in the shape
 * `packages/browser-shell/build.mjs` writes it: the stylesheet names each face by relative URL.
 */
export const SANS_FONT_FIXTURE: ReadonlyMap<string, Uint8Array> = new Map([
  ["OFL.txt", encoder.encode("SIL OPEN FONT LICENSE Version 1.1\n")],
  [
    "dm-sans.css",
    encoder.encode(
      face("dm-sans-latin-ext-wght-normal.woff2", "U+0100-02BA") +
        face("dm-sans-latin-wght-normal.woff2", "U+0000-00FF"),
    ),
  ],
  ["dm-sans-latin-ext-wght-normal.woff2", encoder.encode("wOF2-latin-ext")],
  ["dm-sans-latin-wght-normal.woff2", encoder.encode("wOF2-latin")],
]);

/** The export copy of DM Sans in an unpacked release package (`frozen/project-browser/sans-font/`). */
export function releaseSansFont(packageRoot: string): ReadonlyMap<string, Uint8Array> {
  const directory = join(packageRoot, "frozen/project-browser/sans-font");
  return new Map(
    readdirSync(directory)
      .sort()
      .map((file) => [file, new Uint8Array(readFileSync(join(directory, file)))]),
  );
}
