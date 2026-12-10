import { expect, test } from "vitest";

import { letHoldsOnlyPrimitives } from "../src/index";
import { moduleStoreSummary, moduleValueStores } from "../src/module-cell";
import { normalizeTestSource } from "./fixtures/normalize-test-source";

test.each([
  ["an absent initializer", "let x;", true],
  ["arithmetic updates", "let x = 0; function f() { x += 1; x++; x = -x; }", true],
  ["string and template writes", 'let x = ""; function f(n) { x = `n${n}`; x = "a"; }', true],
  ["a conditional of primitives", 'let x = 0; function f(a) { x = a ? 1 : "b"; }', true],
  ["a comma ending in a primitive", "let x = 0; function f(g) { x = (g(), 1); }", true],
  ["a container initializer", "let x = [];", false],
  ["an object write", "let x = 0; function f() { x = {}; }", false],
  ["a logical expression with an object", "let x = 0; function f(a) { x = a || {}; }", false],
  ["a call result", "let x = 0; function f(g) { x = g(); }", false],
  ["a shadowing local's object write", "let x = 0; function f() { let x = 0; x = {}; }", false],
  ["a global undefined write", "let x = 0; function f() { x = undefined; x = void 0; }", true],
  ["a parameter named undefined", "let x = 0; function f(undefined) { x = undefined; }", false],
  [
    "a local const named undefined",
    "let x = 0; function f(g) { const undefined = g; x = undefined; }",
    false,
  ],
  [
    "a nested function binding undefined",
    "let x = 0; function f(g) { x = undefined; } function h(undefined) {}",
    false,
  ],
  ["a module const named undefined", "const undefined = {}; let x = undefined;", false],
  ["a destructuring write", "let x = 0; function f() { [x] = [1]; }", false],
  ["a nested object pattern write", "let x = 0; function f(a) { ({ k: [x] } = a); }", false],
  ["a destructuring write of another let", "let x = 0; let y; function f(a) { [y] = a; }", true],
])("a module let holds only primitives: %s", async (_form, source, expected) => {
  expect(letHoldsOnlyPrimitives(await normalizeTestSource(source, []), "x")).toBe(expected);
});

test.each([
  ["a calling arrow to set", 'const m = new Map(); m.set("h", () => g());', ["m"]],
  ["a calling arrow to push", "const l = []; l.push(() => g());", ["l"]],
  ["a calling arrow to unshift", "const l = []; l.unshift(() => g());", ["l"]],
  ["a calling arrow to add", "const s = new Set(); s.add(() => g());", ["s"]],
  ["a calling arrow to splice", "const l = []; l.splice(0, 0, () => g());", ["l"]],
  ["a calling arrow to fill", "const l = [0]; l.fill(() => g());", ["l"]],
  ["an imported callable to set", 'const m = new Map(); m.set("h", imported);', ["m"]],
  ["a module function to push", "const l = []; l.push(g2);", ["l"]],
  [
    "a returned literal to set",
    'function mk() { return () => g(); }\nconst m = new Map(); m.set("h", mk());',
    ["m"],
  ],
  [
    "a parameter returned to set",
    'function id(f) { return f; }\nconst m = new Map(); m.set("h", id(() => g()));',
    ["m"],
  ],
  ["a bound function to set", 'const m = new Map(); m.set("h", g2.bind(null));', ["m"]],
  ["a store inside a helper", "const l = []; function init() { l.push(() => g()); }", ["l"]],
  ["a member assignment", "const o = {}; function f() { o.h = () => g(); }", ["o"]],
  ["an index assignment", "const l = []; function f() { l[0] = g2; }", ["l"]],
  [
    "a push through a local alias",
    "const l = []; function f() { const a = l; a.push(() => g()); }",
    ["l"],
  ],
  [
    "a push through a destructured member",
    "const CFG = { hooks: [] }; function f() { const { hooks } = CFG; hooks.push(() => g()); }",
    ["CFG"],
  ],
  [
    "a push through a module alias of a member",
    "const CFG = { hooks: [] };\nexport const H = CFG.hooks;\nfunction f() { H.push(() => g()); }",
    ["H", "CFG"],
  ],
  [
    "a helper that pushes its parameter",
    "const l = []; function add(f) { l.push(f); } add(() => g());",
    ["l"],
  ],
  [
    "a helper that assigns its parameter",
    "let h = null; function set(f) { h = f; } set(() => g());",
    ["h"],
  ],
  ["a let holding a calling arrow", "let h = () => g();", ["h"]],
  ["a let assigned a calling arrow", "let h = null; function f() { h = () => g(); }", ["h"]],
  ["a let assigned through a pattern", "let h = null; function f() { [h] = [() => g()]; }", ["h"]],
  [
    "a let through a pattern default",
    "let h = null; function f(a) { [h = () => g()] = a; }",
    ["h"],
  ],
  [
    "a member leaf of a pattern",
    "const o = {}; function f() { ({ k: o.h } = { k: () => g() }); }",
    ["o"],
  ],
  ["a let reassigned and called", "let h = null; function f(x) { h = x(); h(); }", ["h"]],
  [
    "a let of a resolver, reassigned and called",
    "let r = null; function f() { new Promise((resolve) => { r = resolve; }); r(); }",
    ["r"],
  ],
  [
    "filter on a let",
    'let todos = []; function f() { return todos.filter((t) => t.title.toLowerCase().includes("a")); }',
    [],
  ],
  ["map on a const", "const todos = []; function f() { return todos.map((t) => g(t)); }", []],
  [
    "sort",
    "let todos = []; function f() { return todos.sort((a, b) => a.t.localeCompare(b.t)); }",
    [],
  ],
  ["find", "let todos = []; function f() { return todos.find((t) => g(t)); }", []],
  ["some", "let todos = []; function f() { return todos.some((t) => g(t)); }", []],
  ["forEach", "const m = new Map(); function f() { m.forEach((v) => g(v)); }", []],
  [
    "a timer handle",
    "let timer = null; timer = setTimeout(() => g(), 10); clearTimeout(timer);",
    [],
  ],
  ["a reassigned map", "let rows = []; rows = rows.map((r) => g(r));", []],
  [
    "a callback's result",
    "function run(cb) { return cb(); }\nlet v = null; v = run(() => g());",
    [],
  ],
  [
    "a helper writing another cell",
    "let hits = 0; function track(fn) { hits += 1; return fn(); }\ntrack(() => String(hits));",
    [],
  ],
  [
    "a helper pushing a value",
    "const log = []; function track(fn) { log.push(Date.now()); return fn(); }\ntrack(() => g());",
    [],
  ],
  [
    "a data result from a helper with a calling arrow",
    'const cache = new Map(); function compute(k) { return [k].map((x) => g(x)); }\ncache.set("a", compute("a"));',
    [],
  ],
  [
    "a parameter shadowing a module function",
    "function user() { return g(); }\nconst log = []; function z(user) { log.push(user); }",
    [],
  ],
  ["data to set", 'const m = new Map(); m.set("a", 1);', []],
  ["a function that makes no call to set", 'const m = new Map(); m.set("f", (x) => x + 1);', []],
  ["a helper's push of data", "const l = []; function add(x) { l.push(x); } add(1);", []],
  ["a counter", "let c = 0; c += 1; c = 5;", []],
  ["a let of a function that makes no call", "let f = (x) => x + 1;", []],
  ["a let of a call's result", "let v = null; function f() { v = g(); }", []],
  ["a let of a promise", "let p = null; function f() { p = new Promise((r) => g(r)); }", []],
] as const)("moduleValueStores: %s", async (_form, source, expected) => {
  const module = await normalizeTestSource(
    `import { imported } from "./dep";\nfunction g() { return 1; }\nfunction g2() { return g(); }\n${source}`,
    [],
  );
  expect([...moduleValueStores(module, new Set(["imported"])).unfollowable.keys()]).toEqual(
    expected,
  );
});

/** The store summary of a module defining `source` beside a calling function `g`. */
const summaryOf = async (source: string) =>
  moduleStoreSummary(await normalizeTestSource(`function g() { return 1; }\n${source}`, []));

test.each([
  ["a member write", "this.items = f;", ["S.keep"]],
  ["an array pattern member leaf", "[this.items] = [f];", ["S.keep"]],
  ["an object pattern member leaf", "({ k: this.items } = { k: f });", ["S.keep"]],
  ["a pattern writing a local only", "let a; [a] = [f]; return a;", undefined],
])("moduleStoreSummary: a method writing through this: %s", async (_form, body, expected) => {
  const summary = await summaryOf(`const S = { items: null, keep(f) { ${body} } };`);
  expect(summary.thisKeeping).toEqual(expected);
});

// A local assigned anywhere in the function is no proven built-in array: an iteration callback
// of it may keep the parameter it calls (`iterated`).
test.each([
  ["never assigned", "", { indexes: [] }],
  ["assigned", "rows = other;", { indexes: [0, 1], iterated: [0] }],
  ["assigned through a pattern", "[rows] = [other];", { indexes: [0, 1], iterated: [0] }],
])("moduleStoreSummary: a built-in local %s", async (_form, write, expected) => {
  const summary = await summaryOf(
    `function keep(fn, other) { let rows = [1]; ${write} rows.forEach((r) => fn(r)); }`,
  );
  expect(summary.functions.find(([name]) => name === "keep")?.[1]).toEqual(expected);
});

// A local instance of a holder passes a call of its method to the holder, until it is assigned.
test.each([
  ["never assigned", "", ["S.add"]],
  ["assigned", "s = other;", []],
  ["assigned through a pattern", "[s] = [other];", []],
])("moduleStoreSummary: a local holder instance %s", async (_form, write, expected) => {
  const summary = await summaryOf(
    "class S { l = []; add(f) { this.l.push(f); } }\n" +
      `function run(other) { let s = new S(); ${write} s.add(() => g()); }`,
  );
  expect(
    summary.passes.map((pass) => pass.callee).filter((callee) => callee.startsWith("S")),
  ).toEqual(expected);
});
