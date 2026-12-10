import { readFileSync } from "node:fs";

import { hashCanonicalId } from "@karst/crypto";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { authoredRefKey, buildAuthoredIndex } from "../../authoring/src/authored-index.js";
import { phase1AuthoredImpactMatrix } from "../../authoring/src/authoring-impact.js";
import { deriveColdSemanticProject, deriveProject } from "../../authoring/src/project-derive.js";
import type { ProjectSnapshotV3 } from "../../authoring/src/project-revision-values.js";
import { describe, expect, test } from "vitest";

import { projectAuthoringImpactEffectsV1 } from "../src/project-authoring-impact-effects.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const PATH = "app/main.tsx";
const SOURCE = [
  "let hits = 0;",
  "export function producer() { hits = hits + 1; }",
  "function makeHandler() { return () => producer(); }",
  "const handler = makeHandler();",
  "export function App() { return <button onClick={handler}>Run</button>; }",
  "export function unrelatedFactory() {",
  "  function producer() { return 0; }",
  "  return () => producer();",
  "}",
  "",
].join("\n");

describe("project authoring impact retained-callable effects", () => {
  test("captured producer write reaches its owner without retargeting a shadow", async () => {
    const project = await deriveProject([{ path: PATH, source: SOURCE }]);
    const effects = projectAuthoringImpactEffectsV1(project).get(PATH)!;

    expect(effects.functions.makeHandler!.effects).toContainEqual({
      kind: "writes",
      subject: "module:hits",
      tier: "exact",
    });
    expect(effects.functions.unrelatedFactory!.effects).not.toContainEqual({
      kind: "writes",
      subject: "module:hits",
      tier: "exact",
    });
  });

  test("query-backed and package display-row filters admit (#967)", async () => {
    const module = (factory: string) =>
      'import { query } from "@solidjs/router";\n' +
      'import { createOptimisticView } from "karst/reactive-data";\n' +
      'const tasks = query(async (): Promise<readonly { id: string; title: string }[]> => { "use server"; return []; }, "tasks");\n' +
      "export function App() {\n" +
      `  const rows = ${factory}(tasks, () => [], { key: "id" });\n` +
      "  return <p>{rows.rows().filter((row) => row.provisional).length}</p>;\n}";
    const derive = async (factory: string) => {
      const project = await deriveColdSemanticProject(
        [{ path: "src/app.tsx", source: module(factory) }],
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      );
      return projectAuthoringImpactEffectsV1(project);
    };
    const accepted = await derive("createOptimisticView");
    expect(accepted.get("src/app.tsx")!.functions.App).toBeDefined();
    // An unknown package member hands the filter unmodelled rows (#1372).
    const extra = await derive("createOptimisticView.extra");
    expect(extra.get("src/app.tsx")!.functions.App).toBeDefined();
  });

  test("an omitted admitted callback fact refuses impact analysis", async () => {
    const project = await deriveProject([{ path: PATH, source: SOURCE }]);
    const file = project.files[0]!;
    const incomplete = Object.freeze({
      ...project,
      files: Object.freeze([
        Object.freeze({
          ...file,
          module: Object.freeze({
            ...file.module,
            admittedClosures: new Map(),
          }),
        }),
      ]),
    });

    expect(
      [...file.module.admittedClosures.values()].some(
        (closure) =>
          closure.disposition === "retained-compiled" && closure.occurrence.role === "callable",
      ),
    ).toBe(true);
    expect(() => projectAuthoringImpactEffectsV1(incomplete)).toThrow(
      expect.objectContaining({ code: expect.stringMatching(/^KST_[A-Z0-9_]+$/u) }),
    );
  });
});

const HELPER_PATH = "app/actions.ts";
const HELPER_SOURCE = [
  "export function confirmedAction(spec: {",
  "  label: string;",
  "  input: (row: { id: string }) => { id: string };",
  "  run: (input: { id: string }) => void;",
  "}) {",
  "  return {",
  "    label: spec.label,",
  "    capture: (row: { id: string }) => {",
  "      const input = spec.input(row);",
  "      return { invoke: () => spec.run(input) };",
  "    },",
  "  };",
  "}",
  "",
].join("\n");
const CALLER_PATH = "app/View.tsx";
const CALLER_SOURCE = [
  'import { confirmedAction } from "./actions";',
  "let archived = 0;",
  "export function archive(id: string) { archived = archived + id.length; }",
  "export function View() {",
  "  const action = confirmedAction({",
  '    label: "Archive",',
  "    input: (row) => ({ id: row.id }),",
  "    run: (input) => archive(input.id),",
  "  });",
  "  return <Consumer action={action} />;",
  "}",
  "",
].join("\n");

describe("project authoring impact imported callback helpers", () => {
  test("instantiates an imported helper with the caller's callbacks", async () => {
    const project = await deriveProject([
      { path: HELPER_PATH, source: HELPER_SOURCE },
      { path: CALLER_PATH, source: CALLER_SOURCE },
    ]);
    const effects = projectAuthoringImpactEffectsV1(project);

    expect(effects.get(HELPER_PATH)!.functions.confirmedAction!.effects).toEqual([]);
    const caller = effects.get(CALLER_PATH)!;
    // The effect of `run`, reached only through the helper's
    // `capture(row).invoke()`, stays on the caller.
    expect(caller.functions.View!.effects).toContainEqual({
      kind: "writes",
      subject: "module:archived",
      tier: "exact",
    });
  });

  const GLOBAL_READING_HELPER = HELPER_SOURCE.replace(
    "      const input = spec.input(row);",
    "      const input = { id: String(spec.input(row).id) };\n      console.log(JSON.stringify(input));",
  );

  test("instantiates an imported helper that reads globals", async () => {
    const project = await deriveProject([
      { path: HELPER_PATH, source: GLOBAL_READING_HELPER },
      { path: CALLER_PATH, source: CALLER_SOURCE },
    ]);
    expect(
      projectAuthoringImpactEffectsV1(project).get(CALLER_PATH)!.functions.View!.effects,
    ).toContainEqual({ kind: "writes", subject: "module:archived", tier: "exact" });
  });

  test("refuses in the helper when the helper's module binds a global the helper reads", async () => {
    const project = await deriveProject([
      { path: HELPER_PATH, source: `import { JSON } from "json5";\n${GLOBAL_READING_HELPER}` },
      { path: CALLER_PATH, source: CALLER_SOURCE },
    ]);
    // The caller does not instantiate a body it misreads; it calls the helper
    // opaquely, whose callbacks read unmodelled data (#1372). The helper's own
    // analysis refuses its returned closure.
    expect(() => projectAuthoringImpactEffectsV1(project)).toThrow(
      expect.objectContaining({
        code: "KST_UNSUPPORTED_SOURCE_FORM",
        message:
          "KST_UNSUPPORTED_SOURCE_FORM: confirmedAction: unknown future callback argument escaped (candidate app/actions.ts:2:1)",
        meta: expect.objectContaining({ localName: "confirmedAction" }),
      }),
    );
  });
});

describe("call edges of a handler reached through an object", () => {
  const APP = "src/app.tsx";
  const seed = new TextEncoder().encode("object-held-callable");
  const snapshot: ProjectSnapshotV3 = {
    revision: 3,
    accepted: {
      acceptedRevisionId: hashCanonicalId("apr2_b3:", seed),
      acceptedRecordId: hashCanonicalId("aprr3_b3:", seed),
    },
    head: {
      sessionId: "object-held-callable",
      walEpoch: "object-held-callable",
      seq: 0,
      projectId: hashCanonicalId("npr2_b3:", seed),
    },
    derivationContextId: hashCanonicalId("dc1_b3:", seed),
  };
  const source = (moduleScope: string, body: string, handler: string) =>
    [
      "let hits = 0;",
      "export function save() { hits = hits + 1; }",
      "function make() { return { setSort: () => save() }; }",
      moduleScope,
      "export function App() {",
      `  ${body}`,
      `  return <button onClick={${handler}}>Go</button>;`,
      "}",
      "",
    ].join("\n");
  /** The effects call edges and App's `calls` cell, from the production producers. */
  const observe = async (
    moduleScope: string,
    body: string,
    handler: string,
    others: readonly { readonly path: string; readonly source: string }[] = [],
  ) => {
    const project = await deriveProject([
      { path: APP, source: source(moduleScope, body, handler) },
      ...others,
    ]);
    const effects = projectAuthoringImpactEffectsV1(project);
    const index = buildAuthoredIndex(project, snapshot);
    const matrix = phase1AuthoredImpactMatrix(index, project, effects, { has: () => false });
    const app = index
      .list()
      .find((entry) => entry.ref.kind === "module-declaration" && entry.ref.name === "App")!.ref;
    const calls = matrix.cells.find(
      (cell) => authoredRefKey(cell.subject) === authoredRefKey(app) && cell.axis === "calls",
    )!.knowledge;
    return {
      edges: effects.get(APP)!.callEdges,
      precision: calls.precision,
      gaps: "gaps" in calls ? calls.gaps.length : 0,
      targets: calls.relations.map((relation) =>
        "name" in relation.to ? relation.to.name : relation.to.kind,
      ),
    };
  };
  const reported = { edges: [["App", "save"]], precision: "unknown", gaps: 0, targets: ["save"] };

  test.each([
    ["a bare identifier", "", "", "save"],
    ["a bare identifier naming a local arrow", "", "const press = () => save();", "press"],
    ["a member of a shorthand literal", "", "const api = { save };", "api.save"],
    ["a member of a keyed literal", "", "const api = { save: save };", "api.save"],
    ["a member holding an arrow", "", "const api = { press: () => save() };", "api.press"],
    ["a member holding a method", "", "const api = { press() { save(); } };", "api.press"],
    [
      "a member of a nested literal",
      "",
      "const api = { actions: { press: () => save() } };",
      "api.actions.press",
    ],
    [
      "a member naming a local arrow",
      "",
      "const press = () => save(); const api = { press };",
      "api.press",
    ],
    ["an arrow calling a shorthand member", "", "const api = { save };", "() => api.save()"],
    [
      "an arrow calling a member arrow",
      "",
      "const api = { press: () => save() };",
      "() => api.press()",
    ],
    ["a member of a module-scope literal", "const api = { press: () => save() };", "", "api.press"],
    [
      "an arrow calling a module-scope member",
      "const api = { press: () => save() };",
      "",
      "() => api.press()",
    ],
    ["a member of a module-scope shorthand literal", "const api = { save };", "", "api.save"],
  ])("%s reports App calls save", async (_name, moduleScope, body, handler) => {
    expect(await observe(moduleScope, body, handler)).toEqual(reported);
  });

  // Not a visible literal: the cell stays `unknown` (every component body carries that declared
  // limitation) and names only what the analysis followed. It never claims an exact empty set.
  test.each([
    [
      "a member of a call result",
      "const table = make();",
      "table.setSort",
      [["App", "make"]],
      ["make"],
    ],
    [
      "an arrow calling a member of a call result",
      "const table = make();",
      "() => table.setSort()",
      [["App", "make"]],
      ["make"],
    ],
    [
      "a member of a reassigned binding",
      "let api = { press: () => save() }; api = { press: () => {} };",
      "api.press",
      [],
      [],
    ],
  ])("%s keeps the degraded report", async (_name, body, handler, edges, targets) => {
    expect(await observe("", body, handler)).toEqual({
      edges,
      precision: "unknown",
      gaps: 0,
      targets,
    });
  });

  test("a name destructured from a literal reports the member it is bound to", async () => {
    // `api.press` is `save`; the outer `press` arrow (calling `make`) is not what the handler calls.
    expect(
      await observe(
        "",
        "const { api } = { api: { press: save }, press: () => make() };",
        "api.press",
      ),
    ).toEqual(reported);
  });

  test("an object imported from another module reports no edge", async () => {
    expect(
      await observe('import { api } from "./api";', "", "api.press", [
        {
          path: "src/api.ts",
          source: "export function other() {}\nexport const api = { press: () => other() };\n",
        },
      ]),
    ).toEqual({ edges: [], precision: "unknown", gaps: 0, targets: [] });
  });
});

describe("preview impact of a module with large data (#6610)", () => {
  const fixture = (name: string) =>
    readFileSync(new URL(`./fixtures/large-data-literal/${name}.txt`, import.meta.url), "utf8");
  const HELLO = 'export async function hello() { "use server"; return 1; }\n';
  const seed = new TextEncoder().encode("large-data-literal");
  const snapshot: ProjectSnapshotV3 = {
    revision: 3,
    accepted: {
      acceptedRevisionId: hashCanonicalId("apr2_b3:", seed),
      acceptedRecordId: hashCanonicalId("aprr3_b3:", seed),
    },
    head: {
      sessionId: "large-data-literal",
      walEpoch: "large-data-literal",
      seq: 0,
      projectId: hashCanonicalId("npr2_b3:", seed),
    },
    derivationContextId: hashCanonicalId("dc1_b3:", seed),
  };

  test("analyzes every module of a project whose data module holds a large profile table", async () => {
    const project = await deriveProject([
      { path: "src/server/pond-db.ts", source: fixture("pond-db.ts") },
      { path: "src/pond/profiles.ts", source: fixture("profiles.ts") },
      { path: "src/pond/ops.ts", source: fixture("ops.ts") },
      { path: "src/server/hello.ts", source: HELLO },
    ]);
    const effects = projectAuthoringImpactEffectsV1(project);
    expect([...effects.keys()].sort()).toEqual([
      "src/pond/ops.ts",
      "src/pond/profiles.ts",
      "src/server/hello.ts",
      "src/server/pond-db.ts",
    ]);
    expect(effects.get("src/pond/profiles.ts")!.functions.profileById).toBeDefined();
  });

  test.each([
    ["a server function", 'export async function run(id: string) { "use server"; WRITE }'],
    ["a function no server function reaches", "export function markSeen(id: string) { WRITE }"],
  ])(
    "a write into a mid-size literal's records in %s admits and keeps dry runs",
    async (_n, fn) => {
      const records = Array.from(
        { length: 30 },
        (_, i) => `{ id: "p${i}", name: "n${i}", tags: ["a"] }`,
      ).join(", ");
      const write = "const p = P.find((r) => r.id === id); if (p) p.name = `seen ${p.name}`;";
      const files = [
        {
          path: "src/server/p.ts",
          source: `export const P = [${records}];\n${fn.replace("WRITE", write)}\n`,
        },
        { path: "src/server/hello.ts", source: HELLO },
      ];
      const artifactPins = { programId: "program:p", activationId: "activation:p" };
      const project = await deriveProject(files, { routing: undefined, artifactPins });
      await buildAcceptedProjectArtifact({
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        project,
        tenantId: "p",
        coordinate: { kind: "module", carrierPath: "src/server/hello.ts" },
      });
      // A later dry run analyzes every module of the accepted revision for preview impact.
      expect([...projectAuthoringImpactEffectsV1(project).keys()].sort()).toEqual([
        "src/server/hello.ts",
        "src/server/p.ts",
      ]);
    },
  );

  test("a module too large to analyze leaves only its own declarations unknown", async () => {
    // Records built by calls are followed exactly, so 200 of them exceed the value bounds.
    const rows = Array.from(
      { length: 200 },
      (_, i) =>
        `{ id: String(${i}), name: "${"n".repeat(i % 40)}", tags: ["${"t".repeat(i % 7)}"], meta: { k: "${"v".repeat(i % 13)}" } }`,
    ).join(", ");
    const ROWS = [
      `export const ROWS = [${rows}];`,
      'export async function count(id: string) { "use server"; return ROWS.filter((row) => row.id === id).length; }',
      "",
    ].join("\n");
    const project = await deriveProject([
      { path: "src/rows.ts", source: ROWS },
      { path: "src/hello.ts", source: HELLO },
    ]);
    const effects = projectAuthoringImpactEffectsV1(project);
    expect([...effects.keys()]).toEqual(["src/hello.ts"]);
    const index = buildAuthoredIndex(project, snapshot);
    const matrix = phase1AuthoredImpactMatrix(index, project, effects, { has: () => false });
    const precisionOf = (name: string) =>
      matrix.cells.find(
        (cell) =>
          cell.subject.kind === "module-declaration" &&
          cell.subject.name === name &&
          cell.axis === "effects",
      )!.knowledge.precision;
    expect(precisionOf("count")).toBe("unknown");
    expect(precisionOf("hello")).not.toBe("unknown");
  });
});
