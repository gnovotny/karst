// The `@` picker's rank and sections (`composer-mentions.ts`): exact, prefix, word prefix,
// contains, then the description, folded for case and diacritics, ties in source order; the
// sections in their order, each at most `SECTION_ROW_LIMIT` rows; the `/` list; the matched parts of
// a row, folded as the rank folds.
import { describe, expect, test } from "vitest";

import { catalogPick, filePick, nodePick } from "../src/chat-pick";
import {
  commandSections,
  ELEMENT_ROW,
  MatchRank,
  matchRank,
  mentionOptions,
  mentionSections,
  queryMatches,
  rankRows,
  SECTION_ROW_LIMIT,
} from "../src/composer-mentions";

describe("rank", () => {
  test("exact, prefix, word prefix, contains, description, every term in either; none is null", () => {
    const row = { name: "card-header", description: "The top of a card" };
    expect(matchRank(row, "card-header")).toBe(0);
    expect(matchRank(row, "car")).toBe(1);
    expect(matchRank(row, "head")).toBe(2);
    expect(matchRank(row, "rd-he")).toBe(3);
    expect(matchRank(row, "top")).toBe(4);
    expect(matchRank(row, "header the")).toBe(5);
    expect(matchRank(row, "footer")).toBeNull();
    expect(matchRank(row, "  ")).toBe(0);
  });

  test("folds case and diacritics; a path's segments are words", () => {
    expect(matchRank({ name: "Résumé" }, "resu")).toBe(1);
    expect(matchRank({ name: "RESUME" }, "résumé")).toBe(0);
    expect(matchRank({ name: "brand.css" }, "css")).toBe(2);
    expect(matchRank({ name: "x", description: "src/styles/brand.css" }, "styles")).toBe(4);
  });

  test("a word starts after a separator or at an upper-case letter after a lower-case one or digit", () => {
    expect(matchRank({ name: "DataTable" }, "table")).toBe(MatchRank.wordPrefix);
    expect(matchRank({ name: "Stable" }, "table")).toBe(MatchRank.contains);
    expect(matchRank({ name: "Heading2Text" }, "text")).toBe(MatchRank.wordPrefix);
    // A later hit at a word start counts, not only the first hit.
    expect(matchRank({ name: "labelLabel" }, "label")).toBe(MatchRank.prefix);
    expect(matchRank({ name: "xlabelLabel" }, "label")).toBe(MatchRank.wordPrefix);
    expect(matchRank({ name: "Card", description: "a box" }, "box card")).toBe(MatchRank.terms);
    expect(matchRank({ name: "Card" }, "box card")).toBeNull();
  });

  test("best first; rows of one rank keep their order", () => {
    const rows = ["Tablet", "Table", "DataTable", "TableRow", "Stable"].map((name) => ({ name }));
    expect(rankRows(rows, "table").map((row) => row.name)).toEqual([
      "Table",
      "Tablet",
      "TableRow",
      "DataTable",
      "Stable",
    ]);
  });
});

describe("sections", () => {
  const sources = {
    element: true,
    files: ["src/styles/brand.css", "src/routes/customers.tsx", "README.md"],
    components: [
      { name: "Button", description: "A press target" },
      { name: "Card", description: "" },
    ],
    routes: [
      { id: "route:/", name: "Home" },
      { id: "route:/customers", name: "Customers" },
    ],
  };

  test("Element on page, Files, Components, Routes; a file shows its basename and path", () => {
    const sections = mentionSections(sources, "");
    expect(sections.map((section) => [section.title, section.options.length])).toEqual([
      ["Element on page", 1],
      ["Files", 3],
      ["Components", 2],
      ["Routes", 2],
    ]);
    expect(sections[0]!.options[0]).toBe(ELEMENT_ROW);
    expect(sections[1]!.options[0]).toEqual({
      key: "file:src/styles/brand.css",
      kind: "pick",
      pick: filePick("src/styles/brand.css"),
      name: "brand.css",
      description: "src/styles/brand.css",
    });
    expect(sections[2]!.options.map((option) => option.description)).toEqual([
      "A press target",
      undefined,
    ]);
    expect(sections[3]!.options[1]).toEqual({
      key: "route:/customers",
      kind: "pick",
      pick: nodePick({ id: "route:/customers", kind: "route", name: "Customers" }),
      name: "/customers",
      description: "Customers",
    });
  });

  test("a query ranks each section and drops the empty ones; the element row stays, last, so the best match comes first", () => {
    const sections = mentionSections(sources, "cust");
    expect(sections.map((section) => section.id)).toEqual(["files", "routes", "element"]);
    expect(mentionOptions(sections).map((option) => option.key)).toEqual([
      "file:src/routes/customers.tsx",
      "route:/customers",
      "element",
    ]);
    expect(mentionSections({ ...sources, element: false }, "zzz")).toEqual([]);
  });

  test("what the message already holds is not offered, and does not take a row", () => {
    const attached = [
      filePick("src/styles/brand.css"),
      catalogPick("Button"),
      nodePick({ id: "route:/customers", kind: "route", name: "Renamed" }),
    ];
    expect(
      mentionOptions(mentionSections({ ...sources, attached }, "")).map((option) => option.key),
    ).toEqual([
      "element",
      "file:src/routes/customers.tsx",
      "file:README.md",
      "catalog:Card",
      "route:/",
    ]);
  });

  test(`each section lists at most ${String(SECTION_ROW_LIMIT)} rows; an absent source lists none`, () => {
    const files = Array.from({ length: 12 }, (_, index) => `src/file-${String(index)}.ts`);
    const sections = mentionSections({ files }, "file");
    expect(sections).toHaveLength(1);
    expect(sections[0]!.options).toHaveLength(SECTION_ROW_LIMIT);
    expect(sections[0]!.options.at(-1)!.key).toBe(
      `file:src/file-${String(SECTION_ROW_LIMIT - 1)}.ts`,
    );
    expect(mentionSections({}, "")).toEqual([]);
    expect(mentionSections({ components: [{ name: "Button" }] }, "")[0]!.options[0]).toMatchObject({
      pick: catalogPick("Button"),
    });
  });

  test("the / list ranks Pi's commands in one section", () => {
    const sections = commandSections(
      [{ name: "review", description: "Review a compact diff" }, { name: "compact" }],
      "comp",
    );
    expect(sections.map((section) => section.options.map((option) => option.name))).toEqual([
      ["compact", "review"],
    ]);
    expect(sections[0]!.options[1]).toEqual({
      key: "command:review",
      kind: "command",
      name: "review",
      description: "Review a compact diff",
    });
    expect(commandSections([{ name: "compact" }], "zz")).toEqual([]);
  });
});

describe("match parts", () => {
  test("marks every hit, folded for case and diacritics; none for an empty query", () => {
    expect(queryMatches("CardCard", "card")).toEqual([
      { text: "Card", match: true },
      { text: "Card", match: true },
    ]);
    expect(queryMatches("brand.css", "and")).toEqual([
      { text: "br", match: false },
      { text: "and", match: true },
      { text: ".css", match: false },
    ]);
    expect(queryMatches("Button", "")).toEqual([{ text: "Button", match: false }]);
    expect(queryMatches("İstanbul", "ist")).toEqual([
      { text: "İst", match: true },
      { text: "anbul", match: false },
    ]);
    // A decomposed accent goes with its letter.
    expect(queryMatches("Re\u0301sume\u0301", "resume")).toEqual([
      { text: "Re\u0301sume\u0301", match: true },
    ]);
    expect(queryMatches("Café menu", "e")).toEqual([
      { text: "Caf", match: false },
      { text: "é", match: true },
      { text: " m", match: false },
      { text: "e", match: true },
      { text: "nu", match: false },
    ]);
  });
});
