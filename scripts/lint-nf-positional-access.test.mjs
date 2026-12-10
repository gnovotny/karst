#!/usr/bin/env node
// scripts/lint-nf-positional-access.test.mjs — self-test for the NF positional-access guard.
//
// Collected by `run-script-tests.mjs`. Fixtures run in a temp repo so no shared file is edited.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  GENERATED_PATHS,
  NON_NF,
  WALKERS,
  forPackage,
  main,
  malformedNonNf,
  malformedWalkers,
  scan,
  scanSource,
  scanTree,
  summarize,
} from "./lint-nf-positional-access.mjs";

let failures = 0;
let checks = 0;
const check = (name, fn) => {
  checks += 1;
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${error.message}`);
  }
};

/** Fixture repos hold none of the checked-in entries, which would be reported as stale. */
const NO_WALKERS = [];
const NO_NON_NF = [];

const kinds = (src) => scanSource(src, "packages/x/src/a.ts").map((v) => `${v.prop}:${v.kind}`);

console.log("lint-nf-positional-access.test: access kinds");

check("classifies every access form", () => {
  assert.deepEqual(kinds("function f(n){ return n.children[0]; }"), ["children:index"]);
  assert.deepEqual(kinds("function f(n,i){ return n.atoms[i]; }"), ["atoms:index"]);
  assert.deepEqual(kinds("function f(n){ return n.children[n.children.length - 1]; }"), [
    "children:index",
    "children:length",
  ]);
  assert.deepEqual(kinds("const f=(n)=>n.children.at(-1);"), ["children:at"]);
  assert.deepEqual(kinds("const f=(n)=>n.children.slice(1);"), ["children:slice"]);
  assert.deepEqual(kinds("const f=(n)=>n.children.find((c)=>c);"), ["children:search"]);
  assert.deepEqual(kinds("const f=(n)=>n.children.map((c)=>c);"), ["children:iterate"]);
  assert.deepEqual(kinds("function f(n){ for (const c of n.children) c; }"), ["children:for-of"]);
  assert.deepEqual(kinds("const f=(n)=>[...n.children];"), ["children:spread"]);
  assert.deepEqual(kinds("const f=(n)=>g(n.children);"), ["children:argument"]);
  assert.deepEqual(kinds("const f=(n)=>{ const [a,b] = n.children; };"), ["children:destructure"]);
  assert.deepEqual(kinds("const f=(n)=>{ const { children: [a] } = n; };"), [
    "children:destructure",
  ]);
  assert.deepEqual(kinds("const f=(n)=>{ const { atoms } = n; };"), ["atoms:destructure"]);
  assert.deepEqual(kinds("const f=(n)=>n['children'][0];"), ["children:index"]);
  assert.deepEqual(kinds("const f=(n)=>(n.children as X[])[0];"), ["children:index"]);
  assert.deepEqual(kinds("const f=(n)=>n.children!.length;"), ["children:length"]);
});

check("childAt with a constant index is a positional read; a loop index is not", () => {
  assert.deepEqual(kinds("const f=(n)=>childAt(n, 1);"), ["children:childAt-constant"]);
  assert.deepEqual(kinds("const f=(n)=>w.childAt(n, -1);"), ["children:childAt-constant"]);
  assert.deepEqual(kinds("const f=(n)=>childAt(n, childCount(n) - 1);"), [
    "children:childAt-constant",
  ]);
  assert.deepEqual(
    kinds("function f(n){ for (let i = 0; i < childCount(n); i++) childAt(n, i); }"),
    [],
  );
});

check("atomAt with a constant index is a positional read; a recorded index is not", () => {
  assert.deepEqual(kinds("const f=(n)=>atomAt(n, 0);"), ["atoms:atomAt-constant"]);
  assert.deepEqual(kinds("const f=(n)=>atomAt(n, atomCount(n) - 1);"), ["atoms:atomAt-constant"]);
  assert.deepEqual(kinds("const f=(n, row)=>atomAt(n, row.atom);"), []);
});

check("object construction and unrelated names are not flagged", () => {
  assert.deepEqual(
    kinds("const o = { children: [], atoms: [] }; const children = 1; children + 1;"),
    [],
  );
  assert.deepEqual(kinds("const f=(n)=>n.child[0];"), []);
});

check("enclosing function names are stable and ignore anonymous callbacks", () => {
  const v = scanSource(
    "class K { m(n){ return n.children.map((c)=>c.atoms[0]); } }\nconst arrow=(n)=>n.atoms[1];\nn.atoms[2];",
    "packages/x/src/a.ts",
  );
  assert.deepEqual(
    v.map((x) => x.fn),
    ["K.m", "K.m", "arrow", "<module>"],
  );
});

console.log("lint-nf-positional-access.test: tree and allowlists");

function fixtureRepo(files) {
  const root = mkdtempSync(join(tmpdir(), "lint-nf-positional-"));
  for (const [rel, text] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
  return root;
}

const quiet = (fn) => {
  const log = console.log;
  const err = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
    console.error = err;
  }
};

check("generated paths and test files are exempt; others are keyed", () => {
  const root = fixtureRepo({
    [`${GENERATED_PATHS[0]}a.ts`]: "export const f=(n)=>n.children[0];",
    "packages/x/src/b.ts": "export function g(n){ return n.children[0] + n.atoms[0]; }",
    "packages/x/src/b.test.ts": "n.children[0];",
    "packages/x/test/c.ts": "n.children[0];",
  });
  try {
    assert.deepEqual(scanTree(root, NO_WALKERS, NO_NON_NF), {
      "packages/x/src/b.ts|g|atoms|index": 1,
      "packages/x/src/b.ts|g|children|index": 1,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

check("the check fails on any violation and passes on none", () => {
  const root = fixtureRepo({
    "packages/x/src/b.ts": "export function g(n){ return n.children[0] + n.children[1]; }",
  });
  try {
    assert.equal(
      quiet(() => main([], root, NO_WALKERS, NO_NON_NF)),
      1,
    );
    assert.equal(summarize(scanTree(root, NO_WALKERS, NO_NON_NF)).total, 2);
    writeFileSync(
      join(root, "packages/x/src/b.ts"),
      "export function g(n){ return childAt(n, i); }",
    );
    assert.equal(
      quiet(() => main([], root, NO_WALKERS, NO_NON_NF)),
      0,
    );
    assert.equal(
      quiet(() => main(["--summary"], root, NO_WALKERS, NO_NON_NF)),
      0,
    );
    assert.equal(
      quiet(() => main(["--bogus"], root, NO_WALKERS, NO_NON_NF)),
      2,
    );
    assert.equal(
      quiet(() => main(["--update"], root, NO_WALKERS, NO_NON_NF)),
      2,
      "report mode is gone",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

check("registered walkers are exempt per function; stale or unjustified entries fail", () => {
  assert.deepEqual(
    WALKERS.filter((w) => malformedWalkers([w]).length > 0),
    [],
    "checked-in WALKERS are well formed",
  );
  const root = fixtureRepo({
    "packages/x/src/codec.ts":
      "export function encode(n){ return [n.atoms, n.children.map(encode)]; }\n" +
      "export function other(n){ return n.children[0]; }",
  });
  const walkers = [{ walker: "packages/x/src/codec.ts#encode", why: "serializes whole nodes" }];
  try {
    assert.deepEqual(scan(root, walkers, NO_NON_NF), {
      counts: { "packages/x/src/codec.ts|other|children|index": 1 },
      unused: [],
    });
    assert.equal(
      quiet(() => main([], root, walkers, NO_NON_NF)),
      1,
      "other is still a violation",
    );
    const both = [
      ...walkers,
      { walker: "packages/x/src/codec.ts#other", why: "reads whole nodes" },
    ];
    assert.equal(
      quiet(() => main([], root, both, NO_NON_NF)),
      0,
    );
    const stale = [...both, { walker: "packages/x/src/codec.ts#decode", why: "reads whole nodes" }];
    assert.deepEqual(scan(root, stale, NO_NON_NF).unused, [
      "WALKERS packages/x/src/codec.ts#decode: exempts nothing",
    ]);
    assert.equal(
      quiet(() => main([], root, stale, NO_NON_NF)),
      1,
      "an entry exempting nothing fails",
    );
    assert.equal(
      quiet(() =>
        main([], root, [{ walker: "packages/x/src/codec.ts#encode", why: " " }], NO_NON_NF),
      ),
      1,
      "an entry needs a reason",
    );
    assert.equal(
      quiet(() => main([], root, [{ walker: "src/codec.ts", why: "x" }], NO_NON_NF)),
      1,
      "an entry is a package source path",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

check("NON_NF exempts a directory, a file, a function, or an exact key up to its count", () => {
  assert.deepEqual(
    NON_NF.filter((e) => malformedNonNf([e]).length > 0),
    [],
    "checked-in NON_NF entries are well formed",
  );
  const root = fixtureRepo({
    "packages/dom/src/a.ts": "export function f(el){ return el.children[0]; }",
    "packages/dom/src/sub/b.ts": "export function g(el){ return el.children.length; }",
    "packages/x/src/tree.ts": "export function t(n){ return n.children[0]; }",
    "packages/x/src/tree.tsx": "export function t(n){ return n.children[0]; }",
    "packages/x/src/mixed.ts":
      "export function route(r){ return r.children.map(route); }\n" +
      "export function m(n, ts){ for (const c of ts.children) c; return n.children[1]; }",
  });
  const entries = [
    { scope: "packages/dom/", why: "DOM" },
    { scope: "packages/x/src/tree.ts", why: "own tree" },
    { scope: "packages/x/src/mixed.ts#route", why: "route tree" },
    { scope: "packages/x/src/mixed.ts|m|children|for-of", count: 1, why: "TypeScript AST" },
  ];
  try {
    assert.deepEqual(
      scan(root, NO_WALKERS, entries),
      {
        counts: {
          "packages/x/src/mixed.ts|m|children|index": 1,
          "packages/x/src/tree.tsx|t|children|index": 1,
        },
        unused: [],
      },
      "a file entry is exact; the NF read beside an exact key still fails",
    );
    writeFileSync(
      join(root, "packages/x/src/mixed.ts"),
      "export function route(r){ return r.children.map(route); }\n" +
        "export function m(n, ts){ for (const c of ts.children) c; for (const d of ts.children) d; return 0; }",
    );
    assert.deepEqual(
      Object.keys(scanTree(root, NO_WALKERS, entries)),
      ["packages/x/src/mixed.ts|m|children|for-of", "packages/x/src/tree.tsx|t|children|index"],
      "accesses beyond the count are violations",
    );
    writeFileSync(join(root, "packages/x/src/tree.tsx"), "export const t = 1;");
    writeFileSync(
      join(root, "packages/x/src/mixed.ts"),
      "export function route(r){ return r.children.map(route); }",
    );
    assert.deepEqual(scan(root, NO_WALKERS, entries).unused, [
      "NON_NF packages/x/src/mixed.ts|m|children|for-of: exempts 0 of count 1",
    ]);
    assert.equal(
      quiet(() => main([], root, NO_WALKERS, entries)),
      1,
      "a stale exact key fails",
    );
    assert.equal(
      quiet(() => main([], root, NO_WALKERS, entries.slice(0, 3))),
      0,
    );
    const loose = [...entries.slice(0, 3), { scope: "packages/x/src/gone.ts", why: "x" }];
    assert.deepEqual(scan(root, NO_WALKERS, loose).unused, [
      "NON_NF packages/x/src/gone.ts: exempts nothing",
    ]);
    assert.equal(
      quiet(() => main([], root, NO_WALKERS, loose)),
      1,
      "an entry exempting nothing fails",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

check("malformed NON_NF entries fail the check", () => {
  const bad = [
    { scope: "packages/x/src/a.ts", why: "" },
    { scope: "packages/x/src/a.ts" },
    { scope: "src/a.ts", why: "x" },
    { scope: "packages/x", why: "x" },
    { scope: "packages/x/src/a.ts", count: 1, why: "x" },
    { scope: "packages/x/src/a.ts#f", count: 2, why: "x" },
    { scope: "packages/x/src/a.ts|f|children|index", why: "x" },
    { scope: "packages/x/src/a.ts|f|children|index", count: 0, why: "x" },
    { scope: "packages/x/src/a.ts|f|nodes|index", count: 1, why: "x" },
  ];
  assert.deepEqual(malformedNonNf(bad), bad);
  const good = [
    { scope: "packages/x/", why: "x" },
    { scope: "packages/x/src/sub/", why: "x" },
    { scope: "packages/x/src/a.tsx", why: "x" },
    { scope: "packages/x/src/a.ts#K.m", why: "x" },
    { scope: "packages/x/src/a.ts|<module>|atoms|for-of", count: 2, why: "x" },
  ];
  assert.deepEqual(malformedNonNf(good), []);
  const root = fixtureRepo({ "packages/x/src/a.ts": "export const a = 1;" });
  try {
    for (const entry of bad)
      assert.equal(
        quiet(() => main([], root, NO_WALKERS, [entry])),
        1,
        JSON.stringify(entry),
      );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

check("--summary scopes to one package", () => {
  const root = fixtureRepo({
    "packages/a/src/x.ts": "export function f(n){ return n.children[0]; }",
    "packages/b/src/y.ts": "export function g(n){ return n.atoms[0] + n.children.length; }",
  });
  try {
    const counts = scanTree(root, NO_WALKERS, NO_NON_NF);
    assert.deepEqual(Object.keys(forPackage(counts, "a")), [
      "packages/a/src/x.ts|f|children|index",
    ]);
    assert.deepEqual(summarize(forPackage(counts, "b")).byFile, {
      "packages/b/src/y.ts": { children: 1, atoms: 1 },
    });
    assert.equal(
      quiet(() => main(["--summary", "--package", "b"], root, NO_WALKERS, NO_NON_NF)),
      0,
    );
    assert.equal(
      quiet(() => main(["--package", "a"], root, NO_WALKERS, NO_NON_NF)),
      2,
      "--package needs --summary",
    );
    assert.equal(
      quiet(() => main(["--summary", "--package"], root, NO_WALKERS, NO_NON_NF)),
      2,
      "--package needs a name",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

if (failures > 0) {
  console.error(`\nlint-nf-positional-access.test: ${failures}/${checks} check(s) failed.`);
  process.exit(1);
}
console.log(`\nlint-nf-positional-access.test: all ${checks} checks passed.`);
