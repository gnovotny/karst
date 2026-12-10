import assert from "node:assert/strict";

import {
  classify,
  deadIndex,
  deadSubjects,
  declarationSpans,
  exportedNames,
  importsOf,
  usesOutsideDeclaration,
} from "./dead-test-subjects.mjs";

const sources = {
  "packages/a/src/x.ts":
    "export function used() {}\nexport function helper() {}\nhelper();\nexport type Shape = {};\n",
  "packages/a/src/gone.ts": "export const gone = 1;\n",
};
const report = {
  issues: [
    {
      file: "packages/a/src/x.ts",
      files: [],
      exports: [{ name: "used" }, { name: "helper" }],
      types: [{ name: "Shape" }],
    },
    {
      file: "packages/a/src/gone.ts",
      files: [{ name: "packages/a/src/gone.ts" }],
      exports: [],
      types: [],
    },
  ],
};
const mentions = (name) =>
  name === "Shape" ? ["packages/a/src/x.ts", "scripts/gen.mjs"] : undefined;
const index = deadIndex(
  report,
  (path) => sources[path],
  mentions,
  () => false,
);
// `helper` is exported for a test but called in its own file, and a script names `Shape`: neither
// is dead behavior.
assert.deepEqual([...index.names.get("packages/a/src/x.ts")], ["used"]);
assert.equal(index.files.has("packages/a/src/gone.ts"), true);

// A class constructing itself or a recursive function is not its own caller; a later use is.
assert.equal(
  usesOutsideDeclaration("export class R { next() { return new R(); } }\n", "R", "m.ts"),
  0,
);
assert.equal(
  usesOutsideDeclaration("export function f(n) { return n && f(n - 1); }\nf(1);\n", "f", "m.ts"),
  1,
);
// Prose does not call anything.
assert.equal(usesOutsideDeclaration("/** R and R */\nexport class R {}\n", "R", "m.ts"), 0);

// Entry-export reports: a barrel's unused re-export is not a caller, a module whose every export is
// dead is a dead file, and the release surface is exempt.
{
  const barrelSources = {
    "packages/b/src/index.ts":
      'export { receiver } from "./receiver";\nexport { kept } from "./kept";\n',
    "packages/b/src/receiver.ts": "export function receiver() {}\nexport type Receipt = {};\n",
    "packages/b/src/kept.ts": "export const kept = 1;\nexport const unusedKept = 2;\n",
    "packages/b/src/public.ts": "export const surface = 1;\n",
  };
  const barrelReport = {
    issues: [
      { file: "packages/b/src/index.ts", files: [], exports: [{ name: "receiver" }], types: [] },
      {
        file: "packages/b/src/receiver.ts",
        files: [],
        exports: [{ name: "receiver" }],
        types: [{ name: "Receipt" }],
      },
      { file: "packages/b/src/kept.ts", files: [], exports: [{ name: "unusedKept" }], types: [] },
      { file: "packages/b/src/public.ts", files: [], exports: [{ name: "surface" }], types: [] },
    ],
  };
  const words = {
    receiver: ["packages/b/src/index.ts", "packages/b/src/receiver.ts"],
    Receipt: ["packages/b/src/receiver.ts"],
  };
  const barrelIndex = deadIndex(
    barrelReport,
    (path) => barrelSources[path],
    (name) => words[name],
    (file) => file === "packages/b/src/public.ts",
  );
  assert.deepEqual(
    [...barrelIndex.names.get("packages/b/src/receiver.ts")],
    ["receiver", "Receipt"],
  );
  assert.equal(barrelIndex.files.has("packages/b/src/receiver.ts"), true);
  assert.equal(barrelIndex.files.has("packages/b/src/kept.ts"), false);
  assert.equal(barrelIndex.files.has("packages/b/src/index.ts"), false);
  assert.equal(barrelIndex.names.has("packages/b/src/public.ts"), false);
  assert.deepEqual(
    exportedNames(
      "export function f() {}\nexport default 1;\nconst g = 1;\nexport { g };\n",
      "m.ts",
    ),
    ["f", "default", "g"],
  );
  assert.equal(exportedNames('export * from "./x";\n', "m.ts"), undefined);
}

const subjects = (entries) => new Map(entries.map(([file, names]) => [file, new Set(names)]));
assert.equal(
  classify(
    subjects([
      ["packages/a/src/x.ts", ["used"]],
      ["packages/a/src/gone.ts", ["*"]],
    ]),
    index,
  ).verdict,
  "dead",
);
assert.deepEqual(classify(subjects([["packages/a/src/x.ts", ["used", "helper"]]]), index), {
  verdict: "partial",
  dead: ["packages/a/src/x.ts#used"],
  live: 1,
});
// A namespace import of a live file stays live; only a whole dead file makes `*` dead.
assert.equal(classify(subjects([["packages/a/src/x.ts", ["*"]]]), index).verdict, "live");

assert.deepEqual(
  importsOf(
    [
      'import a, { b as c, type D } from "./m";',
      'import * as ns from "./n";',
      'import "./side";',
      'export { e } from "./o";',
      'const lazy = await import("./p");',
    ].join("\n"),
    "t.ts",
  ),
  [
    { specifier: "./m", names: ["default", "b", "D"] },
    { specifier: "./n", names: ["*"] },
    { specifier: "./side", names: ["*"] },
    { specifier: "./o", names: ["e"] },
    { specifier: "./p", names: ["*"] },
  ],
);

const grouped = deadSubjects([
  {
    file: "t1.test.ts",
    dead: ["packages/a/src/x.ts#used", "packages/a/src/x.ts#resetState"],
    durationMs: 10,
  },
  { file: "t2.test.ts", dead: ["packages/a/src/x.ts#used"], durationMs: 5 },
]);
assert.deepEqual(
  grouped.map((row) => [row.subject, row.tests.length, row.durationMs, row.testHook]),
  [
    ["packages/a/src/x.ts#used", 2, 15, false],
    ["packages/a/src/x.ts#resetState", 1, 10, true],
  ],
);
const sized = deadSubjects(
  [{ file: "t.test.ts", dead: ["f#small", "f#large"], durationMs: 1 }],
  new Map([
    ["f#small", 3],
    ["f#large", 31],
  ]),
);
assert.deepEqual(
  sized.map((row) => [row.subject, row.lines, row.thin]),
  [
    ["f#large", 31, false],
    ["f#small", 3, true],
  ],
);
assert.deepEqual(
  [
    ...declarationSpans(
      [
        "export function f(a: string): void;",
        "export function f(a: unknown): void {",
        "  return;",
        "}",
        "export const g = 1, h = 2;",
        "export interface I {}",
      ].join("\n"),
      "x.ts",
    ),
  ],
  [
    ["f", 3],
    ["g", 1],
    ["h", 1],
    ["I", 1],
  ],
);
console.log(
  "dead-test-subjects: dead index, classification, import names and subject grouping passed",
);
