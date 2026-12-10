// The stylesheet a preview shows while a `.css` write streams (`partialStylesheetSourceV1`).
import { describe, expect, it } from "vitest";

import { partialStylesheetSourceV1 } from "../src/partial-stylesheet.js";

describe("a streaming stylesheet's preview", () => {
  it("shows a nested block only once its outer brace closes", () => {
    const media = "@media (min-width: 40rem) { .a { color: red; } .b { color: blue; } }\n";
    expect(partialStylesheetSourceV1("", media.slice(0, -3))).toBe("");
    expect(partialStylesheetSourceV1("", media)).toBe(media);
  });

  it("puts every import first: the saved ones, then a new one the written text adds", () => {
    const saved = '@import "tailwindcss";\n.a { color: red; }\n';
    const written = '@import "tailwindcss";\n.b { color: blue; }\n@import "./extra.css";\n.c {';
    expect(partialStylesheetSourceV1(saved, written)).toBe(
      '@import "tailwindcss";\n@import "./extra.css";\n.a { color: red; }\n.b { color: blue; }\n',
    );
  });

  it("keeps the saved imports while a new file's text has none yet, and drops an unclosed comment's tail", () => {
    const saved = '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n';
    expect(partialStylesheetSourceV1(saved, ".board { display: grid; }\n/* the squa")).toBe(
      `${saved}.board { display: grid; }\n`,
    );
  });

  it("names an import by its file: another spelling of a saved one is not added again", () => {
    const saved = '@import "tailwindcss";\n';
    expect(partialStylesheetSourceV1(saved, "@import 'tailwindcss' ;\n.a { color: red; }\n")).toBe(
      `${saved}.a { color: red; }\n`,
    );
    for (const spelling of ['@import"tailwindcss";', '@import /* base */ "tailwindcss";'])
      expect(partialStylesheetSourceV1(saved, `${spelling}\n`)).toBe(saved);
    expect(partialStylesheetSourceV1('@charset "utf-8";\n', "@charset 'utf-8';\n")).toBe(
      '@charset "utf-8";\n',
    );
    expect(partialStylesheetSourceV1(saved, '@import url("./board.css") layer(board);\n')).toBe(
      `${saved}@import url("./board.css") layer(board);\n`,
    );
  });

  it("leaves out a new relative import of a file not written yet", () => {
    const written = '@import "./board.css";\n.a { color: red; }\n';
    expect(partialStylesheetSourceV1("", written, () => false)).toBe(".a { color: red; }\n");
    expect(partialStylesheetSourceV1("", '@import "./a b.css";\n', () => false)).toBe("");
    expect(partialStylesheetSourceV1("", written, (path) => path === "./board.css")).toBe(written);
  });

  it("keeps the layer orders before the saved file's first rule at the top", () => {
    const saved = '@layer reset, base;\n@import "tailwindcss";\n.a { color: red; }\n';
    expect(partialStylesheetSourceV1(saved, ".b { color: blue; }\n")).toBe(
      `${saved}.b { color: blue; }\n`,
    );
  });
});
