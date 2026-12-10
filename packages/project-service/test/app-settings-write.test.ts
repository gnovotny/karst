/**
 * `app.update`'s edit of `src/app-config.ts` read through the basis NF (`app-settings-write.ts`):
 * the writes, refusals and reads the coordinator tests in `application-write.test.ts` do not reach,
 * each against the config's NF as the accepted NF holds it.
 */
import { describe, expect, test } from "vitest";

import { appSettingsEditV1, readAppSettingsV1 } from "../src/app-settings-write.js";
import { appConfigNorm } from "./helpers/app-config-norm.js";

const CONFIG = "src/app-config.ts";
const SHEET = {
  path: "src/app.css",
  source: '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n',
};

/** The edit `entry` makes to a project whose config is `config`. */
function edit(config: string, entry: Record<string, unknown>) {
  const files = [{ path: CONFIG, source: config }, SHEET];
  const norm = appConfigNorm(files);
  return appSettingsEditV1(entry as never, files, norm, readAppSettingsV1(files, norm));
}

/** The config text `entry` writes, and that writing it again changes nothing. */
function written(config: string, entry: Record<string, unknown>): string {
  const result = edit(config, entry);
  if (result.kind !== "edit") throw new Error(JSON.stringify(result.diagnostics));
  const text = result.files.find((file) => file.path === CONFIG)?.source ?? config;
  const again = edit(text, entry);
  expect(again.kind === "edit" && again.files).toEqual([]);
  return text;
}

describe("app.update's config edit through the basis NF", () => {
  test.each<readonly [string, string, Record<string, unknown>, string]>([
    [
      "a comment trailing the last property's comma stays before the new one",
      'export const app = {\n  name: "A", // brand\n};\n',
      { footer: "F" },
      'export const app = {\n  name: "A", // brand\n  footer: "F",\n};\n',
    ],
    [
      "without a comma, the comma goes before the last property's comment",
      'export const app = {\n  name: "A" /* a */ // b\n};\n',
      { footer: "F" },
      'export const app = {\n  name: "A", /* a */ // b\n  footer: "F"\n};\n',
    ],
    [
      "removing the last property leaves the comment trailing it on its line",
      'export const app = {\n  name: "A",\n  footer: "F" // last\n};\n',
      { footer: null },
      'export const app = {\n  name: "A"\n   // last\n};\n',
    ],
    [
      "a comma-first property goes with its comma",
      'export const app = {\n  name: "A"\n  ,footer: "F"\n};\n',
      { footer: null },
      'export const app = {\n  name: "A"\n  \n};\n',
    ],
    [
      "CRLF lines keep their endings; the new line is a line feed",
      'export const app = {\r\n  name: "A",\r\n  footer: "F",\r\n};\r\n',
      { footer: null, tagline: "T" },
      'export const app = {\r\n  name: "A",\r\n  tagline: "T",\r\n};\r\n',
    ],
    [
      "a value is a JSON string: quotes, a line separator and comment-like text stay inside it",
      'export const app = { name: "A" };\n',
      { name: 'Bread "to go"  // no /* no */' },
      'export const app = { name: "Bread \\"to go\\"  // no /* no */" };\n',
    ],
    [
      "several fields in one entry, in field order, each after the one written before it",
      "export const app = { title: `T` } as const;\n",
      { footer: "F", name: "N", tagline: "G" },
      'export const app = { title: `T`, name: "N", tagline: "G", footer: "F" } as const;\n',
    ],
    [
      "the navigation layout is a property of app like the text fields, set in place",
      'export const app = { name: "A", navLayout: "sidebar" };\n',
      { navLayout: "header" },
      'export const app = { name: "A", navLayout: "header" };\n',
    ],
    [
      "a navigation layout null removes; a new text field goes after the last property",
      'export const app = {\n  name: "A",\n  navLayout: "header",\n};\n',
      { navLayout: null, footer: "F" },
      'export const app = {\n  name: "A",\n  footer: "F",\n};\n',
    ],
    [
      "the last of the only properties leaves an empty object",
      'export const app = { "name": "A" };\n',
      { name: null },
      "export const app = {};\n",
    ],
    [
      "a first property whose comma follows a comment goes with the comment and the comma",
      'export const app = { name: "A" /* c */, footer: "F" };\n',
      { name: null },
      'export const app = {  footer: "F" };\n',
    ],
    [
      "a first property on its own line whose comma follows a line comment",
      'export const app = {\n  name: "A" // c\n  , footer: "F"\n};\n',
      { name: null },
      'export const app = {\n   footer: "F"\n};\n',
    ],
    [
      // NF admits an exported declaration whatever the export's form.
      "an app exported by an export list",
      'const app = { name: "A" };\nexport { app };\n',
      { name: "N" },
      'const app = { name: "N" };\nexport { app };\n',
    ],
    [
      // NF keeps no parentheses: the value inside them is the one written.
      "a parenthesized value is replaced inside its parentheses",
      'export const app = { name: ("A") };\n',
      { name: "N" },
      'export const app = { name: ("N") };\n',
    ],
  ])("%s", (_, config, entry, expected) => {
    expect(written(config, entry)).toBe(expected);
  });

  test.each<readonly [string, string, string]>([
    ["a spread", 'const base = { name: "A" };\nexport const app = { ...base };\n', "spreads"],
    ["a name method", "export const app = { name() { return 1; } };\n", "no name: value"],
    ["a shorthand name", 'const name = "A";\nexport const app = { name };\n', "no name: value"],
    [
      "no object literal",
      "const make = () => ({});\nexport const app = make();\n",
      "object literal",
    ],
    ["no exported app", "export const other = {};\n", "exports no const app"],
    ["only comments", "export const app = { /* brand */ };\n", "holds only comments"],
  ])("%s refuses KST_APP_SETTINGS_UNEDITABLE form", (_, config, message) => {
    const result = edit(config, { name: "N" });
    expect(result).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_APP_SETTINGS_UNEDITABLE",
          repair: { params: { reason: "form", path: CONFIG } },
        },
      ],
    });
    expect(result.kind === "refused" && result.diagnostics[0]!.message).toContain(message);
  });

  test("a config without NF issued for its text is a fault, never read from the text", () => {
    const files = [{ path: CONFIG, source: 'export const app = { name: "A" };\n' }, SHEET];
    const stale = appConfigNorm([{ path: CONFIG, source: 'export const app = { name: "B" };\n' }]);
    expect(() => readAppSettingsV1(files, stale)).toThrow(TypeError);
    expect(() => readAppSettingsV1(files, { files: [] })).toThrow(TypeError);
  });

  test("the read: a string literal's value, other code as its source, a method or shorthand as uneditable, the last of two keys", () => {
    const files = [
      {
        path: CONFIG,
        source:
          'const NAME = "N";\nexport const app = { name: "A", name: NAME, tagline: `T\\u0041`, description: "d" as string, footer() { return ""; } };\n',
      },
      SHEET,
    ];
    expect(readAppSettingsV1(files, appConfigNorm(files)).config).toEqual({
      name: { expression: "NAME" },
      tagline: "TA",
      description: { expression: '"d" as string' },
      footer: { uneditable: "form" },
      navLayout: null,
    });
    const header = [
      { path: CONFIG, source: 'export const app = { navLayout: "header-sidebar" };\n' },
      SHEET,
    ];
    expect(readAppSettingsV1(header, appConfigNorm(header)).config).toMatchObject({
      name: null,
      navLayout: "header-sidebar",
    });
    const spread = [
      { path: CONFIG, source: "const base = {};\nexport const app = { ...base };\n" },
      SHEET,
    ];
    expect(readAppSettingsV1(spread, appConfigNorm(spread)).config).toEqual({
      uneditable: "form",
      path: CONFIG,
    });
  });

  test("the read after an edit is the written text's, and the statement a batch replaces carries the comments left inside it", () => {
    const config = 'export const app = {\n  title: "T", // tab\n  footer: /* old */ "F",\n};\n';
    const named = edit(config, { name: "Northwind", footer: null });
    expect(named).toMatchObject({
      kind: "edit",
      app: {
        config: {
          name: "Northwind",
          footer: null,
          tagline: null,
          description: null,
          navLayout: null,
        },
      },
      appStatement: {
        text: 'export const app = {\n  title: "T", // tab\n  name: "Northwind",\n};',
        commented: true,
      },
    });
    // Removing the property removes the comment inside it.
    const plain = 'export const app = {\n  title: "T",\n  footer: /* old */ "F",\n};\n';
    expect(edit(plain, { footer: null })).toMatchObject({
      appStatement: { text: 'export const app = {\n  title: "T",\n};', commented: false },
    });
    // A theme-only entry leaves the config, so there is no statement to replace.
    const themed = edit(config, { theme: { radius: "1rem" } });
    expect(themed.kind === "edit" && themed.appStatement).toBeUndefined();
  });
});
