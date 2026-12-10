// The app stylesheet routes' codec: request bodies and reply envelopes.
import { describe, expect, test } from "vitest";
import {
  APP_STYLESHEET_PATHS_V1,
  isAppStylesheetPathV1,
  parseAppStylesheetReadRequestV1,
  parseAppStylesheetReplyV1,
  parseAppStylesheetWriteRequestV1,
} from "../src/app-stylesheet-protocol";

const basis = { kind: "project", snapshot: {} };
const write = {
  requestId: "r1",
  basis,
  path: "src/app.css",
  text: '@import "karst/catalog/theme.css";\n',
  title: "App theme: Mono",
};

describe("app stylesheet requests", () => {
  test("name their two paths", () => {
    expect(isAppStylesheetPathV1(APP_STYLESHEET_PATHS_V1.read)).toBe(true);
    expect(isAppStylesheetPathV1(APP_STYLESHEET_PATHS_V1.write)).toBe(true);
    expect(isAppStylesheetPathV1("/__karst/application/write")).toBe(false);
  });

  test("a read is exactly {}", () => {
    expect(parseAppStylesheetReadRequestV1({})).toEqual({});
    expect(() => parseAppStylesheetReadRequestV1({ path: "src/app.css" })).toThrow(TypeError);
    expect(() => parseAppStylesheetReadRequestV1([])).toThrow(TypeError);
  });

  test("a write has exact keys, a bounded request id and title, and a basis object", () => {
    expect(parseAppStylesheetWriteRequestV1(write)).toEqual(write);
    for (const bad of [
      { ...write, extra: 1 },
      { ...write, requestId: "" },
      { ...write, requestId: "r".repeat(129) },
      { ...write, basis: "head" },
      { ...write, path: "" },
      { ...write, text: 1 },
      { ...write, title: " " },
      { ...write, title: "t".repeat(201) },
    ])
      expect(() => parseAppStylesheetWriteRequestV1(bad)).toThrow(TypeError);
  });
});

describe("app stylesheet replies", () => {
  const read = { revision: 1, outcome: "stylesheet", basis, path: "src/app.css", text: "" };
  const saved = { revision: 1, outcome: "saved", basis, diagnostics: [] };
  const refused = {
    revision: 1,
    outcome: "refused",
    diagnostics: [
      { code: "KST_APP_STYLESHEET_NOT_UNIQUE", fault: "user", message: "no app stylesheet" },
    ],
  };

  test("a read's and a write's outcomes belong to their own path", () => {
    expect(parseAppStylesheetReplyV1(APP_STYLESHEET_PATHS_V1.read, read)).toBe(read);
    expect(parseAppStylesheetReplyV1(APP_STYLESHEET_PATHS_V1.write, saved)).toBe(saved);
    const unchanged = { ...saved, outcome: "unchanged" };
    expect(parseAppStylesheetReplyV1(APP_STYLESHEET_PATHS_V1.write, unchanged)).toBe(unchanged);
    expect(() => parseAppStylesheetReplyV1(APP_STYLESHEET_PATHS_V1.write, read)).toThrow();
    expect(() => parseAppStylesheetReplyV1(APP_STYLESHEET_PATHS_V1.read, saved)).toThrow();
  });

  test("a refusal is owned as a projection refusal on either path", () => {
    for (const path of Object.values(APP_STYLESHEET_PATHS_V1))
      expect(parseAppStylesheetReplyV1(path, refused)).toBe(refused);
    expect(() =>
      parseAppStylesheetReplyV1(APP_STYLESHEET_PATHS_V1.read, { ...refused, diagnostics: [] }),
    ).toThrow();
  });

  test("a malformed envelope or diagnostic is refused", () => {
    for (const bad of [
      { ...read, revision: 2 },
      { ...read, extra: 1 },
      { ...read, text: null },
    ])
      expect(() => parseAppStylesheetReplyV1(APP_STYLESHEET_PATHS_V1.read, bad)).toThrow();
    expect(() =>
      parseAppStylesheetReplyV1(APP_STYLESHEET_PATHS_V1.write, {
        ...saved,
        diagnostics: [{ code: "oops", fault: "user", message: "" }],
      }),
    ).toThrow();
  });
});
