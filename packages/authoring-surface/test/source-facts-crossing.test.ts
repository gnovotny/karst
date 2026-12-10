/**
 * Source facts crossing the authoring-serving boundary (`crossSourceFactsV1`,
 * `receiveSourceFactsV1`): positions in roster row order, bound on receive to the roster the
 * carrier decodes to.
 */
import { describe, expect, it } from "vitest";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModulesSync } from "@karst/nf-transform/project";
import { authenticatedSourceCommentsOf } from "@karst/nf-transform";
import { authoredSiteRoster, decodeAuthoredSiteRoster } from "@karst/atlas";
import {
  createSourceFactsV1,
  crossSourceFactsV1,
  receiveSourceFactsV1,
  type CrossedSourceFactsV1,
  type SourceFactsV1,
} from "../src/source-facts.js";
import { deriveAuthenticatedAuthoredSiteRows } from "../../authoring/src/authored-site-occurrences.js";

const MODULES = [
  {
    path: "src/app.tsx",
    source: [
      'import { Note } from "./note";',
      "// The page.",
      "export default function App() {",
      '  const title = "Hi";',
      "  if (title) console.log(title);",
      "  return <main>",
      "    {/* heading */}",
      "    <h1>{title}</h1>",
      "    <Note />",
      "  </main>;",
      "}",
      "",
    ].join("\n"),
  },
  {
    path: "src/note.tsx",
    source: [
      "export const LIMIT = 3;",
      "/** A note. */",
      "export function Note() {",
      '  return <aside class="note">later</aside>;',
      "}",
      "",
    ].join("\n"),
  },
];

function factsOf(): SourceFactsV1 {
  const norm = normalizeProjectModulesSync(MODULES, { catalogRecords: NO_CATALOG_RECORDS_V1 });
  const roster = authoredSiteRoster({
    revision: 1,
    head: { sessionId: "s", walEpoch: "e", seq: 0, projectId: `npr2_b3:${"c".repeat(32)}` },
    rows: deriveAuthenticatedAuthoredSiteRows(norm),
  });
  const sourceComments = norm.files.map((file) => authenticatedSourceCommentsOf(file)!);
  return createSourceFactsV1({ norm, roster, sourceComments });
}

/** `crossed` through a structured clone, its NormFiles carried beside it as the boundary does. */
function clonedThrough(crossed: CrossedSourceFactsV1): CrossedSourceFactsV1 {
  const files = crossed.modules.map((module) => module.file);
  const clone = structuredClone({
    ...crossed,
    modules: crossed.modules.map((module) => ({ ...module, file: null })),
  });
  return {
    ...clone,
    modules: clone.modules.map((module, index) => ({ ...module, file: files[index]! })),
  };
}

const received = (crossed: CrossedSourceFactsV1): SourceFactsV1 =>
  receiveSourceFactsV1(crossed, decodeAuthoredSiteRoster(crossed.roster));

/** `crossed` with module `path`'s crossed lists replaced by `lists`. */
const withModule = (
  crossed: CrossedSourceFactsV1,
  path: string,
  lists: Partial<Pick<CrossedSourceFactsV1["modules"][number], "jsx" | "declarations">>,
): CrossedSourceFactsV1 => ({
  ...crossed,
  modules: crossed.modules.map((module) =>
    module.path === path ? { ...module, ...lists } : module,
  ),
});

describe("source facts crossing", () => {
  it("received facts equal the created facts and share their row facts", () => {
    const facts = factsOf();
    expect(facts.comments.some((comment) => comment.owner !== null)).toBe(true);
    expect(facts.components.length).toBe(2);
    const crossed = clonedThrough(crossSourceFactsV1(facts));
    const roster = decodeAuthoredSiteRoster(crossed.roster);
    const back = receiveSourceFactsV1(crossed, roster);

    expect(back).toEqual(facts);
    expect(back.roster).toBe(roster);
    back.rows.forEach((fact, index) => {
      expect(fact.address.ref).toBe(roster.rows[index]!.ref);
      expect(Object.isFrozen(fact) && Object.isFrozen(fact.row)).toBe(true);
    });
    const rows = new Set(back.rows);
    const comments = new Set(back.comments);
    for (const holder of [...back.modules, ...back.components]) {
      for (const fact of [...holder.declarations, ...holder.statements, ...holder.jsx])
        expect(rows.has(fact)).toBe(true);
      for (const comment of holder.comments) expect(comments.has(comment)).toBe(true);
    }
    for (const component of back.components) expect(rows.has(component.declaration)).toBe(true);
    const addresses = new Set(back.rows.map((fact) => fact.address));
    for (const comment of back.comments)
      if (comment.owner !== null) expect(addresses.has(comment.owner)).toBe(true);
  });

  it("refuses to cross a fact out of roster position or a comment owner outside the roster", () => {
    const facts = factsOf();
    const [first, second, ...rest] = facts.rows;
    expect(() => crossSourceFactsV1({ ...facts, rows: [second!, first!, ...rest] })).toThrow(
      "source fact 0 is not the fact of roster row 0",
    );
    const owned = facts.comments.findIndex((comment) => comment.owner !== null);
    const comment = facts.comments[owned]!;
    const stranger = { ...comment, owner: { ...comment.owner!, ref: { ...comment.owner!.ref } } };
    expect(() =>
      crossSourceFactsV1({
        ...facts,
        comments: facts.comments.map((item) => (item === comment ? stranger : item)),
      }),
    ).toThrow(`source comment ${owned} owner is not a roster row`);
  });

  it("refuses a row count, position, kind or module that does not match the roster", () => {
    const crossed = crossSourceFactsV1(factsOf());
    const app = crossed.modules.find((module) => module.path === "src/app.tsx")!;
    const note = crossed.modules.find((module) => module.path === "src/note.tsx")!;

    expect(() => received({ ...crossed, rows: crossed.rows.slice(1) })).toThrow(
      `crossed source facts hold ${crossed.rows.length - 1} rows, their roster ${crossed.rows.length}`,
    );
    expect(() => received(withModule(crossed, app.path, { jsx: [crossed.rows.length] }))).toThrow(
      `crossed source fact ${crossed.rows.length} names no row`,
    );
    expect(() => received(withModule(crossed, app.path, { jsx: [-1] }))).toThrow(
      "crossed source fact -1 names no row",
    );
    expect(() => received(withModule(crossed, app.path, { jsx: [app.jsx[0]! + 0.5] }))).toThrow(
      "names no row",
    );
    expect(() => received(withModule(crossed, app.path, { jsx: [app.declarations[0]!] }))).toThrow(
      `crossed source fact ${app.declarations[0]} is not one of "src/app.tsx"'s element rows`,
    );
    expect(() => received(withModule(crossed, app.path, { jsx: [note.jsx[0]!] }))).toThrow(
      `crossed source fact ${note.jsx[0]} is not one of "src/app.tsx"'s element rows`,
    );
    expect(() =>
      received({
        ...crossed,
        components: crossed.components.map((component) => ({
          ...component,
          declaration: component.jsx[0]!,
        })),
      }),
    ).toThrow("'s declaration rows");
    expect(() =>
      received({
        ...crossed,
        comments: crossed.comments.map((comment) => ({ ...comment, owner: crossed.rows.length })),
      }),
    ).toThrow("crossed source comment 0 owner names no row of its module");
    // An owner in another module than its comment.
    const commented = crossed.comments.findIndex(
      (comment) => comment.owner !== null && comment.coverage.path === app.path,
    );
    expect(commented).toBeGreaterThanOrEqual(0);
    expect(() =>
      received({
        ...crossed,
        comments: crossed.comments.map((comment, at) =>
          at === commented ? { ...comment, owner: note.jsx[0]! } : comment,
        ),
      }),
    ).toThrow(`crossed source comment ${commented} owner names no row of its module`);
  });
});
