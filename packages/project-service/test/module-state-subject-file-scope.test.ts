import { hashCanonicalId } from "@karst/crypto";
import { authoredRefKey, buildAuthoredIndex } from "../../authoring/src/authored-index.js";
import { phase1AuthoredImpactMatrix } from "../../authoring/src/authoring-impact.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import type { ProjectSnapshotV3 } from "../../authoring/src/project-revision-values.js";
import { expect, test } from "vitest";

import { projectAuthoringImpactEffectsV1 } from "../src/project-authoring-impact-effects.js";

// The effect subject `module:<name>` is not path-qualified, and authored impact resolves
// it against the file whose signature carries it. That is sound only while a per-file signature
// names no other file's module state: two files may each declare `let count`.
const A = "app/a.ts";
const B = "app/b.ts";
const COUNT_WRITE = { kind: "writes", subject: "module:count", tier: "exact" };

const seed = new TextEncoder().encode("module-state-subject-file-scope");
const snapshot: ProjectSnapshotV3 = {
  revision: 3,
  accepted: {
    acceptedRevisionId: hashCanonicalId("apr2_b3:", seed),
    acceptedRecordId: hashCanonicalId("aprr3_b3:", seed),
  },
  head: {
    sessionId: "module-state",
    walEpoch: "module-state",
    seq: 0,
    projectId: hashCanonicalId("npr2_b3:", seed),
  },
  derivationContextId: hashCanonicalId("dc1_b3:", seed),
};

test.each([
  ["reads and writes", "count += 1;"],
  ["only writes", "count = 1;"],
])(
  "a caller's signature does not carry an imported function's module state (%s)",
  async (_label, body) => {
    const project = await deriveProject([
      {
        path: A,
        source:
          `let count = 0;\nexport function bump() { ${body} }\n` +
          "export function apply(fn: () => void) { fn(); }\n",
      },
      {
        path: B,
        source:
          'import { apply, bump } from "./a";\nlet count = 0;\n' +
          "export function viaImport() { bump(); }\n" +
          "export function viaHelper() { apply(() => { count = 2; }); }\n",
      },
    ]);
    const effects = projectAuthoringImpactEffectsV1(project);

    expect(effects.get(A)!.functions.bump!.effects).toContainEqual(COUNT_WRITE);
    // `bump` writes the `count` of app/a.ts. The caller declares its own `count`, which it leaves alone.
    expect(effects.get(B)!.functions.viaImport!.effects).toEqual([]);
    // `apply` is instantiated in the caller, although its module declares a `count` too: the write
    // is the callback's, to the `count` of app/b.ts.
    expect(effects.get(B)!.functions.viaHelper!.effects).toEqual([COUNT_WRITE]);

    const index = buildAuthoredIndex(project, snapshot);
    const matrix = phase1AuthoredImpactMatrix(index, project, effects, { has: () => false });
    const declaration = (path: string, name: string) =>
      index
        .list()
        .find(
          (entry) =>
            entry.ref.kind === "module-declaration" &&
            entry.ref.path === path &&
            entry.ref.name === name,
        )!.ref;
    const knowledge = (name: string, axis: "writes" | "calls") =>
      matrix.cells.find(
        (cell) =>
          authoredRefKey(cell.subject) === authoredRefKey(declaration(B, name)) &&
          cell.axis === axis,
      )!.knowledge;
    // Impact reaches the write through the call to app/a.ts#bump, not through a subject bound in app/b.ts.
    expect(knowledge("viaImport", "writes")).toEqual({ precision: "exact", relations: [] });
    expect(knowledge("viaImport", "calls").relations.map((relation) => relation.to)).toEqual([
      declaration(A, "bump"),
    ]);
  },
);

test("a resolver a module-init closure stores in a module let leaves only its readers unknown", async () => {
  const project = await deriveProject([
    {
      path: A,
      source:
        '"use server";\nlet release;\n' +
        "const gate = new Promise((resolve) => { release = resolve; });\n" +
        "export async function open() { release(); }\n" +
        "export async function wait() { await gate; return 1; }\n",
    },
  ]);
  const effects = projectAuthoringImpactEffectsV1(project);
  const index = buildAuthoredIndex(project, snapshot);
  const matrix = phase1AuthoredImpactMatrix(index, project, effects, { has: () => false });
  const precision = (name: string) =>
    matrix.cells.find(
      (cell) =>
        cell.subject.kind === "module-declaration" &&
        cell.subject.path === A &&
        cell.subject.name === name &&
        cell.axis === "calls",
    )!.knowledge.precision;
  // `open` calls a value the analysis cannot follow through the cell: a gap, not a refusal.
  expect(precision("open")).toBe("unknown");
  expect(precision("wait")).toBe("exact");
});

test.each([
  ["directly", []],
  [
    "through a re-export",
    [{ path: "app/re.ts", source: 'export { hook, limit, count } from "./a";\n' }],
  ],
  [
    "through a re-export chain",
    [
      { path: "app/re.ts", source: 'export { hook, limit, count } from "./re2";\n' },
      {
        path: "app/re2.ts",
        source: 'export { hook } from "./a";\nexport { limit, count } from "./a";\n',
      },
    ],
  ],
])(
  "a reader of another module's let is unknown; a reader of its const or primitive let stays exact (%s)",
  async (form, extra) => {
    const via = form === "directly" ? "./a" : "./re";
    const project = await deriveProject([
      {
        path: A,
        source:
          "export let hook: any;\nexport const limit = 3;\nexport let count = 0;\n" +
          "export function setHook(f: any) { hook = f; count += 1; }\n",
      },
      ...extra,
      {
        path: B,
        source:
          `import { count, hook, limit } from "${via}";\n` +
          "export function later() { return hook?.(); }\n" +
          "export function viaLater() { return later(); }\n" +
          "export function bound() { return limit + 1; }\n" +
          "export function counted() { return count + 1; }\n",
      },
    ]);
    const functions = projectAuthoringImpactEffectsV1(project).get(B)!.functions;
    // `count` holds only numbers: its module assigns it nothing but arithmetic results.
    expect(Object.keys(functions).sort()).toEqual(["bound", "counted"]);
  },
);

test("a let written through a parameter named undefined is not plain data to its readers", async () => {
  const project = await deriveProject([
    {
      path: A,
      source:
        "export let hook: any = 0;\nexport function setHook(undefined: any) { hook = undefined; }\n",
    },
    {
      path: B,
      source:
        'import { hook } from "./a";\n' +
        "export function later() { return hook(); }\n" +
        "export function plain() { return 1; }\n",
    },
  ]);
  const functions = projectAuthoringImpactEffectsV1(project).get(B)!.functions;
  expect(Object.keys(functions)).toEqual(["plain"]);
});
