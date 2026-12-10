import { normalizeProjectModules } from "@karst/nf-transform";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { expect, test } from "vitest";

import { analyzeLinkedModuleFacts, analyzeModule, renderEffect } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const first = { local: "first", specifier: "pkg", imported: "first" };
const second = { local: "second", specifier: "pkg", imported: "second" };

async function effects(body: string) {
  const root = await normalizeSource(
    `
    import { first, second } from "pkg";
    export function App() { ${body} return <main />; }
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  return analyzeModule(root, {
    foreignImports: [first, second],
    grants: [],
  }).functions.App!.effects.map(renderEffect);
}

test("object methods retain receiver fields as callable authority", async () => {
  expect(
    await effects(`
    const receiver = { run: first, method() { return this.run; } };
    receiver.method()();
  `),
  ).toEqual(["calls foreign:pkg#first (envelope)"]);
});

test("optional and computed method calls retain exact receiver authority", async () => {
  expect(
    await effects(`
    const receiver = { run: first, method() { this.run(); } };
    receiver?.["method"]?.();
  `),
  ).toEqual(["calls foreign:pkg#first (envelope)"]);
});

test("one method reused by distinct receivers keeps both call effects", async () => {
  expect(
    await effects(`
    const source = { method() { this.run(); } };
    const a = { run: first, method: source.method };
    const b = { run: second, method: source.method };
    a.method(); b.method();
  `),
  ).toEqual(["calls foreign:pkg#first (envelope)", "calls foreign:pkg#second (envelope)"]);
});

test("nested arrows retain their lexical receiver across later method calls", async () => {
  expect(
    await effects(`
    const source = { run: first, method() { return () => this.run(); } };
    const callback = source.method();
    const other = { run: second, callback };
    other.callback();
  `),
  ).toEqual(["calls foreign:pkg#first (envelope)"]);
});

test("a retained arrow keeps its receiver after another invocation of the same method", async () => {
  expect(
    await effects(`
    const source = { run: first, method() { return () => this.run(); } };
    const other = { run: second, method: source.method };
    const callback = source.method();
    other.method();
    callback();
  `),
  ).toEqual(["calls foreign:pkg#first (envelope)"]);
});

test("nested ordinary functions use their own receiver", async () => {
  expect(
    await effects(`
    const source = { run: first, method() {
      function nested() { this.run(); }
      const other = { run: second, nested }; other.nested();
    } };
    source.method();
  `),
  ).toEqual(["calls foreign:pkg#second (envelope)"]);
});

// Code the analysis cannot read calls a callback with a receiver it holds: unmodelled data.
test("a method handed to opaque code reads an unmodelled receiver", async () => {
  expect(
    await effects(`
    const source = { method() { this.run(); } };
    first(source.method);
  `),
  ).toEqual(["calls foreign:pkg#first (envelope)"]);
});

test("a returned arrow keeps the unmodelled receiver of its opaque caller", async () => {
  expect(await effects(`first(function () { return () => this.run(); });`)).toEqual([
    "calls foreign:pkg#first (envelope)",
  ]);
});

test("ordinary nested callbacks do not inherit a method receiver", async () => {
  // Inheriting `source` would call `first`.
  expect(
    await effects(`
    const source = { run: first, method() {
      function callback() { return () => this.run(); }
      second(callback);
    } }; source.method();
  `),
  ).toEqual(["calls foreign:pkg#second (envelope)"]);
});

test.each(["call(receiver, second)", "apply(receiver, [second])", "bind(receiver, second)()"])(
  "borrowed method %s forwards receiver and arguments",
  async (invocation) => {
    expect(
      await effects(`
      const source = { method(callback) { this.run(); callback(); } };
      const receiver = { run: first };
      source.method.${invocation};
    `),
    ).toEqual(["calls foreign:pkg#first (envelope)", "calls foreign:pkg#second (envelope)"]);
  },
);

test("nested binds retain the first receiver and concatenate leading arguments", async () => {
  expect(
    await effects(`
    const source = { method(a, b) { this.run(); a(); b(); } };
    const bound = source.method.bind({run: first}, second);
    const rebound = bound.bind({run: second}, first);
    rebound();
  `),
  ).toEqual(["calls foreign:pkg#first (envelope)", "calls foreign:pkg#second (envelope)"]);
});

test("bound invocation evaluates original defaults under the bound receiver", async () => {
  expect(
    await effects(`
    const source = { method(callback = () => this.run()) { callback(); } };
    const bound = source.method.bind({run: first});
    bound();
  `),
  ).toEqual(["calls foreign:pkg#first (envelope)"]);
});

test("receiver field writes preserve aliased callable authority", async () => {
  expect(
    await effects(`
    const source = { run: first, method() { this.run = second; } };
    source.method(); source.run();
  `),
  ).toEqual(["calls foreign:pkg#second (envelope)"]);
});

test("a method outside its caller updates the caller's receiver alias", async () => {
  expect(
    await effects(`
    const methods = { change() { this.run = second; } };
    if (true) {
      const receiver = {run: first, change: methods.change};
      receiver.change(); receiver.run();
    }
  `),
  ).toEqual(["calls foreign:pkg#second (envelope)"]);
});

test("nested receiver changes update independent caller aliases", async () => {
  expect(
    await effects(`
    const methods = {change() {this.run = second;}, forward() {this.nested.change();}};
    if (true) {
      const nested = {run: first, change: methods.change};
      const receiver = {nested, forward: methods.forward};
      receiver.forward(); nested.run();
    }
  `),
  ).toEqual(["calls foreign:pkg#second (envelope)"]);
});

test("escaped bound receiver mutations join both feasible caller values", async () => {
  expect(
    await effects(`
    const methods = {change() {this.run = second;}};
    if (true) {
      const receiver = {run: first, change: methods.change};
      first(receiver.change.bind(receiver)); receiver.run();
    }
  `),
  ).toEqual(["calls foreign:pkg#first (envelope)", "calls foreign:pkg#second (envelope)"]);
});

test("receiver may-writes stay separate from mutually exclusive callback captures", async () => {
  // `run` is authored: an imported `run` would receive the receiver as `this`
  // and could call `change` itself, so `second` would be reachable.
  expect(
    await effects(`
    const methods = {change() {this.run = second;}};
    if (true) {
      const receiver = {run: () => first(), change: methods.change};
      if (first()) first(receiver.change.bind(receiver));
      else first(() => receiver.run());
    }
  `),
  ).toEqual(["calls foreign:pkg#first (envelope)"]);
});

test("native array callbacks receive the authored thisArg", async () => {
  expect(
    await effects(`
    [1].map(function () { this.run(); }, {run: first});
  `),
  ).toEqual(["calls foreign:pkg#first (envelope)"]);
});

test.each(["callback = () => this.run()", "callback = this.run"])(
  "method parameter default %s retains receiver authority",
  async (parameter) => {
    expect(
      await effects(`
      const source = { run: first, method(${parameter}) { callback(); } };
      source.method();
    `),
    ).toEqual(["calls foreign:pkg#first (envelope)"]);
  },
);

test("foreign array callbacks retain the exact thisArg's callable authority", async () => {
  expect(await effects(`[1].map(first, {run: second});`)).toEqual([
    "calls foreign:pkg#first (envelope)",
    "calls foreign:pkg#second (envelope)",
  ]);
});

test("receiver flow preserves imported capability narrowing facts", async () => {
  const root = await normalizeSource(
    `
    import { CapabilityRoot as ctx } from "effects-test-capability";
    export function run() { "use server";
      const receiver = {ctx, method() { this.ctx.storage.grantUpload("v"); }};
      receiver.method();
    }
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const signature = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] })
    .functions.run!.effects;
  expect(signature).toEqual([
    expect.objectContaining({ kind: "calls", subject: "storage.grantUpload" }),
  ]);
});

test("a constructor cannot inherit its member-access object's receiver", async () => {
  await expect(
    effects(`
    const source = { run: first, C: function () { this.run(); } };
    new source.C();
  `),
  ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
});

/** A relaxed server module's directly derived effects for `name`. */
async function serverEffects(source: string, name: string): Promise<string[]> {
  const project = await normalizeProjectModules(
    [
      {
        path: "src/operations.tsx",
        source: `"use server";
"use interpreter";
import {CapabilityRoot as ctx} from "effects-test-capability";
${source}`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  return analyzeLinkedModuleFacts(project.files[0]!.nf, {
    grants: [],
    capabilityImports: [{ local: "ctx", path: [] }],
    modulePath: "src/operations.tsx",
    linkedImports: [],
    // Rows of the relaxed server table the cases call.
    plainGlobals: new Set(["Symbol", "Object", "String"]),
    relaxedMembers: true,
  }).directFunctions[name]!.effects.map(renderEffect);
}

const GRANT = `ctx.storage.grantUpload("v")`;

test.each([
  ["a method call", "run", `export function run() { const o = { m() { ${GRANT}; } }; o.m(); }`],
  [
    "a computed method",
    "run",
    `export function run() { const k = "m"; const o = { [k]() { ${GRANT}; } }; o.m(); }`,
  ],
  [
    "an async method",
    "run",
    `export async function run() { const o = { async m() { await null; ${GRANT}; } }; await o.m(); }`,
  ],
  [
    "a method reached through this",
    "run",
    `export function run() { const o = { m() { this.n(); }, n() { ${GRANT}; } }; o.m(); }`,
  ],
  [
    "a method passed to a native member",
    "run",
    `export function run() { const o = { m() { ${GRANT}; return 0; } }; return [1].toSorted(o.m); }`,
  ],
  ["a returned holder", "run", `export function run() { return { m() { ${GRANT}; } }; }`],
  [
    "a helper's method",
    "h",
    `function h() { const o = { m() { ${GRANT}; } }; return o.m(); }\nexport function run() { return h(); }`,
  ],
  [
    "a conversion method",
    "run",
    `export function run() { const o = { toString() { ${GRANT}; return "a"; } }; return String(o); }`,
  ],
  ...[
    ["plus", `return "" + o;`],
    ["template", "return `${o}`;"],
    ["loose equality", `return o == 1;`],
    ["less than", `return o < 1;`],
    ["unary plus", `return +o;`],
    ["unary minus", `return -o;`],
    ["bitwise not", `return ~o;`],
    ["minus", `return o - 1;`],
    ["join", `return [o].join();`],
    ["sort", `return [o, o].sort();`],
    ["array plus", `return "" + [o];`],
    ["nested array join", `return [[o]].join();`],
    ["update", `let x = o; x++; return x;`],
    ["compound", `let s = ""; s += o; return s;`],
    ["greater or equal on the right", `return 1 >= o;`],
    ["sort with toSorted", `return [o, 1].toSorted();`],
    ["array toString", `return [o].toString();`],
  ].map(([name, use]) => [
    `implicit ${name}`,
    "run",
    `export function run() { const o = { valueOf() { ${GRANT}; return 1; }, toString() { ${GRANT}; return "a"; } }; ${use} }`,
  ]),
  [
    "an array's own join",
    "run",
    `export function run() { const a = [1]; a.join = () => { ${GRANT}; return "a"; }; return "" + a; }`,
  ],
  [
    "an array's own join, explicit toString",
    "run",
    `export function run() { const a = [1]; a.join = () => { ${GRANT}; return "a"; }; return a.toString(); }`,
  ],
  [
    "an array's own join, nested",
    "run",
    `export function run() { const a = [1]; a.join = () => { ${GRANT}; return "a"; }; return [a].join(); }`,
  ],
  [
    "a toString written later",
    "run",
    `export function run() { const o = {}; o.toString = () => { ${GRANT}; return "a"; }; return \`\${o}\`; }`,
  ],
  [
    "a defined Symbol.toPrimitive",
    "run",
    `export function run() { const o = {}; Object.defineProperty(o, Symbol.toPrimitive, { value: () => { ${GRANT}; return 1; } }); return o + 1; }`,
  ],
  [
    "implicit, through a helper",
    "run",
    `function h(x) { return "" + x; }\nexport function run() { return h({ toString() { ${GRANT}; return "a"; } }); }`,
  ],
  [
    "implicit, on a parameter",
    "run",
    `export function run() { const o = { toString() { ${GRANT}; return "a"; } }; const f = (x) => x + ""; return f(o); }`,
  ],
])("a capability call in %s reaches the envelope", async (_name, entry, source) => {
  expect(await serverEffects(source, entry)).toEqual(["calls storage.grantUpload (exact)"]);
});

// The record's own row carries its methods' edges, which the project closure charges to a body
// that reads it (`project-callable.test.ts`).
test.each([
  ["a method", `{ m() { ${GRANT}; } }`],
  ["an async method", `{ async m() { await null; ${GRANT}; } }`],
  ["a method reached through this", `{ m() { this.n(); }, n() { ${GRANT}; } }`],
])(
  "a module-level holder of %s is a function record, as of an arrow field",
  async (_name, record) => {
    const source = (literal: string) => `const o = ${literal};\nexport function run() { o.m(); }`;
    const reference = source(`{ m: () => { ${GRANT}; } }`);
    expect(await serverEffects(source(record), "o")).toEqual(["calls storage.grantUpload (exact)"]);
    expect(await serverEffects(source(record), "run")).toEqual(
      await serverEffects(reference, "run"),
    );
  },
);
