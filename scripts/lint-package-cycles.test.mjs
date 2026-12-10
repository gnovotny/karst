#!/usr/bin/env node
// Self-test for lint-package-cycles.mjs (auto-discovered by run-script-tests.mjs).
//
// The checker's headline claim is an ABSENCE — "the prod graph is acyclic" — and an absence is
// exactly what a broken checker reports too. A graph builder that dropped every edge, a
// type-only filter that swallowed value imports, or a Tarjan that never revisited the stack
// would all print the same green. So the cases below split into two halves: the ones proving
// the checker still SEES a cycle when one exists (2, 3, 5, 6), and the ones pinning the classifier
// that decides which edges are even eligible (1, 4).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  buildProdGraph,
  duplicateDeclarations,
  findCycles,
  packageOfPath,
  packageOfSpecifier,
  valueImportedPackages,
  workspacePackages,
} from "./lint-package-cycles.mjs";

// 1 · Specifier -> package name. A sub-path import (`@karst/server-operation/query/testing/queries`)
//     still resolves to its PACKAGE; missing this would hide the package edge.
assert.equal(packageOfSpecifier("@karst/catalog"), "@karst/catalog");
assert.equal(
  packageOfSpecifier("@karst/server-operation/query/testing/queries"),
  "@karst/server-operation",
);
assert.equal(packageOfSpecifier("vitest"), "vitest");
assert.equal(packageOfSpecifier("zod/v4"), "zod");
assert.equal(packageOfSpecifier("./store"), null);
assert.equal(packageOfSpecifier("../nodes"), null);
assert.equal(packageOfSpecifier("/abs/path"), null);

// 2 · The value/type classifier. Everything on the left is a runtime edge and must be SEEN;
//     everything on the right creates no runtime dependency and must be ignored. The two
//     dangerous directions are opposite: swallowing a value import hides a real cycle, while
//     counting a type import invents one (and a gate red for an invented reason gets waived).
const valueEdge = [
  ['import { ProjectRuntime } from "@karst/client-runtime";', "a named value import"],
  [
    'import { type A, ProjectRuntime } from "@karst/client-runtime";',
    "a MIXED clause — ProjectRuntime is a value",
  ],
  ['import ProjectRuntime from "@karst/client-runtime";', "a default import"],
  ['import * as rt from "@karst/client-runtime";', "a namespace import"],
  ['import "@karst/client-runtime";', "a side-effect import"],
  ['export { ProjectRuntime } from "@karst/client-runtime";', "a value re-export"],
  ['export * from "@karst/client-runtime";', "a star re-export"],
  ['const m = await import("@karst/client-runtime");', "a dynamic import"],
  ['const m = require("@karst/client-runtime");', "a require call"],
];
for (const [source, why] of valueEdge) {
  assert.ok(
    valueImportedPackages(source).has("@karst/client-runtime"),
    `${why} is a runtime edge and must be seen: ${source}`,
  );
}
const typeOnlyEdge = [
  [
    'import type { ProjectRuntimeDiagnostic } from "@karst/client-runtime";',
    "an `import type` clause",
  ],
  ['import { type A, type B } from "@karst/client-runtime";', "an all-type named clause"],
  [
    'export type { ProjectRuntimeDiagnostic } from "@karst/client-runtime";',
    "an `export type` re-export",
  ],
  ['export { type A, type B } from "@karst/client-runtime";', "an all-type re-export"],
];
for (const [source, why] of typeOnlyEdge) {
  assert.equal(
    valueImportedPackages(source).has("@karst/client-runtime"),
    false,
    `${why} carries no runtime dependency and must be ignored: ${source}`,
  );
}

// 3 · Cycle detection over synthetic graphs. Without the 3-cycle and self-loop rows a detector
//     that only ever compared a node to its direct successors would pass.
const g = (obj) => new Map(Object.entries(obj).map(([k, v]) => [k, new Set(v)]));
assert.deepEqual(findCycles(g({ a: ["b"], b: ["c"], c: [] })), [], "a chain is acyclic");
assert.deepEqual(findCycles(g({ a: ["b"], b: ["a"] })), [["a", "b"]], "a 2-cycle");
assert.deepEqual(findCycles(g({ a: ["b"], b: ["c"], c: ["a"] })), [["a", "b", "c"]], "a 3-cycle");
assert.deepEqual(findCycles(g({ a: ["a"] })), [["a"]], "a self-loop");
assert.deepEqual(
  findCycles(g({ a: ["b", "z"], b: [] })),
  [],
  "an edge to a node outside the graph is not an edge",
);
assert.deepEqual(
  findCycles(g({ a: ["b"], b: ["a"], c: ["d"], d: ["c"] })),
  [
    ["a", "b"],
    ["c", "d"],
  ],
  "two disjoint cycles are both reported, in sorted order",
);

// 4 · Duplicate declarations. The second row is the one that matters: a dep duplicated into
//     devDependencies is only interesting when it is a WORKSPACE package, because that is the
//     case where a devDep-blind reader concludes a cycle is test-only and therefore legal.
const pkgs = (obj) =>
  new Map(
    Object.entries(obj).map(([name, [prod, dev]]) => [
      name,
      { name, prodDeps: new Set(prod), devDeps: new Set(dev) },
    ]),
  );
assert.deepEqual(duplicateDeclarations(pkgs({ a: [["b"], ["b"]], b: [[], []] })), [
  { pkg: "a", dep: "b" },
]);
assert.deepEqual(
  duplicateDeclarations(pkgs({ a: [["vitest"], ["vitest"]], b: [[], []] })),
  [],
  "a duplicated EXTERNAL dep cannot hide a workspace cycle and is not this gate's business",
);
assert.deepEqual(duplicateDeclarations(pkgs({ a: [["b"], []], b: [[], []] })), []);

// 5 · Discovery and graph construction over a small workspace. The real-tree verdict belongs to
//     the separate CI gate; this fixture proves both workspace roots and both sources of prod edges
//     are visible, then plants a catalog/client-runtime cycle the gate must prevent.
const fixtureRoot = mkdtempSync(join(tmpdir(), "package-cycles-test-"));
const writeFixture = (relative, contents) => {
  const path = join(fixtureRoot, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, "utf8");
};
try {
  writeFixture(
    "packages/catalog/package.json",
    '{"name":"@karst/catalog","dependencies":{"@karst/crypto":"workspace:*"}}\n',
  );
  writeFixture("packages/catalog/src/index.ts", "export const catalog = 1;\n");
  writeFixture("packages/client-runtime/package.json", '{"name":"@karst/client-runtime"}\n');
  writeFixture(
    "packages/client-runtime/src/index.ts",
    'import { catalog } from "@karst/catalog";\nexport { catalog };\n',
  );
  writeFixture("packages/crypto/package.json", '{"name":"@karst/crypto"}\n');

  const fixturePackages = workspacePackages(fixtureRoot);
  assert.deepEqual(
    [...fixturePackages.keys()].sort(),
    ["@karst/catalog", "@karst/client-runtime", "@karst/crypto"],
    "every packages/* member must be discovered",
  );

  const { graph } = buildProdGraph(fixturePackages, fixtureRoot);
  assert.deepEqual(
    [...graph.get("@karst/catalog")],
    ["@karst/crypto"],
    "manifest dependencies must become prod edges",
  );
  assert.deepEqual(
    [...graph.get("@karst/client-runtime")],
    ["@karst/catalog"],
    "value imports must become prod edges",
  );
  assert.deepEqual(findCycles(graph), [], "the one-way fixture must be acyclic");

  const mutated = new Map([...graph].map(([name, edges]) => [name, new Set(edges)]));
  mutated.get("@karst/catalog").add("@karst/client-runtime");
  assert.deepEqual(
    findCycles(mutated),
    [["@karst/catalog", "@karst/client-runtime"]],
    "adding catalog -> client-runtime must be caught; if this passes, the gate is blind",
  );
} finally {
  rmSync(fixtureRoot, { recursive: true, force: true });
}

// 6 · Relative specifiers. A path into a sibling's `src/` is that sibling's edge: `packageOfPath`
//     picks the package whose directory holds the target (a name prefix such as `cat` vs
//     `catalog` is not containment), and the graph sees a relative cross-package import that
//     closes a cycle, while a relative import inside one package, a type-only one across
//     packages, or any import from an authoring-only subtree adds nothing.
const relativeRoot = mkdtempSync(join(tmpdir(), "package-cycles-relative-"));
const writeRelative = (relative, contents) => {
  const path = join(relativeRoot, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, "utf8");
};
try {
  writeRelative(
    "packages/chat/package.json",
    '{"name":"@karst/chat","dependencies":{"karst":"workspace:*"}}\n',
  );
  writeRelative("packages/chat/src/index.ts", 'export { own } from "./own";\n');
  writeRelative("packages/chat/src/own.ts", 'export { index } from "../src/index";\n');
  writeRelative("packages/karst/package.json", '{"name":"karst"}\n');
  writeRelative("packages/karst/src/exports/chat.ts", "export const chat = 1;\n");
  writeRelative("packages/cat/package.json", '{"name":"cat"}\n');
  writeRelative(
    "packages/cat/src/index.ts",
    'import type { chat } from "../../karst/src/exports/chat";\nexport type C = typeof chat;\n',
  );

  const relativePackages = workspacePackages(relativeRoot);
  assert.equal(
    packageOfPath(join(relativeRoot, "packages/chat/src/x.ts"), relativePackages),
    "@karst/chat",
  );
  assert.equal(
    packageOfPath(join(relativeRoot, "packages/catalog/src/x.ts"), relativePackages),
    null,
    "`packages/cat` does not own `packages/catalog`",
  );
  assert.equal(packageOfPath(join(relativeRoot, "scripts/x.mjs"), relativePackages), null);

  const inside = buildProdGraph(relativePackages, relativeRoot).graph;
  assert.deepEqual([...inside.get("@karst/chat")], ["karst"], "relative imports inside chat");
  assert.deepEqual([...inside.get("cat")], [], "a type-only relative import is no edge");
  assert.deepEqual(findCycles(inside), [], "without the reverse import the graph is acyclic");

  writeRelative(
    "packages/karst/src/exports/chat.ts",
    'export { own as chat } from "../../../chat/src/own";\n',
  );
  const { graph: crossing, sites: crossingSites } = buildProdGraph(relativePackages, relativeRoot);
  assert.deepEqual(
    findCycles(crossing),
    [["@karst/chat", "karst"]],
    "a relative import into chat's src/ closes chat <-> karst; if this passes, the gate is blind",
  );
  assert.deepEqual(crossingSites.get("karst -> @karst/chat"), [
    "packages/karst/src/exports/chat.ts",
  ]);
  assert.deepEqual(
    findCycles(
      buildProdGraph(relativePackages, relativeRoot, [
        { directory: "packages/karst/src/exports", extension: ".ts" },
      ]).graph,
    ),
    [],
    "a file in an authoring-only subtree contributes no edge",
  );
} finally {
  rmSync(relativeRoot, { recursive: true, force: true });
}

console.log("lint-package-cycles.test.mjs: ok");
