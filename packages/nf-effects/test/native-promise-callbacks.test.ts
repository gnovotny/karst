import { normalizeProjectModules } from "@karst/nf-transform";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { expect, test } from "vitest";

import { analyzeModule, renderEffect } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

test("named collection Promise.then gives its fulfilled rows to native array callbacks", async () => {
  const root = await normalizeSource(
    `
    import { find } from "karst/db";
    export async function listTasks() {
      "use server";
      return find({ collection: "tasks" }).then(rows => rows.map(row => ({ title: row.title })));
    }
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const facts = analyzeModule(root, {
    collectionOperationImports: [{ local: "find", operation: "find" }],
    collections: [
      { stmt: "entity", name: "tasks", fields: { title: { type: { kind: "string" } } } },
    ],
  });
  expect(facts.functions.listTasks!.effects.map(renderEffect)).toEqual(["reads tasks (exact)"]);
});

async function callbackEffects(body: string) {
  const root = await normalizeSource(
    `
    import { find, update } from "karst/db";
    import { first, second } from "pkg";
    import { CapabilityRoot as ctx } from "effects-test-capability";
    export async function run(input) { "use server"; ${body} }
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  return analyzeModule(root, {
    collectionOperationImports: [
      { local: "find", operation: "find" },
      { local: "update", operation: "update" },
    ],
    collections: [
      { stmt: "entity", name: "tasks", fields: { title: { type: { kind: "string" } } } },
    ],
    foreignImports: [
      { local: "first", specifier: "pkg", imported: "first" },
      { local: "second", specifier: "pkg", imported: "second" },
    ],
    capabilityImports: [{ local: "ctx", path: [] }],
    grants: [],
  }).functions.run!.effects.map(renderEffect);
}
const read = "reads tasks (exact)";
const firstCall = "calls foreign:pkg#first (envelope)";
const secondCall = "calls foreign:pkg#second (envelope)";

test("chained callbacks retain exact named collection writes", async () => {
  expect(
    await callbackEffects(`return find({collection: "tasks"}).then(rows =>
    update({collection: "tasks", id: rows[0].id, data: {title: "changed"}})
  ).then(row => row.title);`),
  ).toEqual([read, "writes tasks.title (exact)"]);
});

test("deferred callbacks retain later capture replacement and the no-call state", async () => {
  expect(
    await callbackEffects(`let run = first;
    find({collection: "tasks"}).then(() => run()); run = second;`),
  ).toEqual([firstCall, secondCall, read]);
  expect(
    await callbackEffects(`let run = first;
    find({collection: "tasks"}).then(() => {run = second;}); run();`),
  ).toEqual([firstCall, secondCall, read]);
});

test.each(["return", "throw"])(
  "callback %s keeps fresh closure capture authority",
  async (completion) => {
    expect(
      await callbackEffects(`return find({collection: "tasks"}).then(() => {
    const captured = first; ${completion} () => captured();
  }).then(value => value());`),
    ).toEqual([firstCall, read]);
  },
);

test.each(["return", "throw"])(
  "callback %s cannot launder capability authority through a successor",
  async (completion) => {
    const effects = await callbackEffects(`return find({collection: "tasks"}).then(() => {
    ${completion} ctx;
  }).catch(value => value.storage.grantUpload("v"));`);
    expect(effects).toContain("reads ctx.* (envelope)");
    expect(effects).toContain("writes ctx.* (envelope)");
  },
);

test("Promise handlers receive one argument; finally receives none", async () => {
  expect(
    await callbackEffects(`return find({collection: "tasks"})
    .then((rows, extra = first) => {extra(); return rows;})
    .catch((error, extra = second) => {extra(); return error;})
    .finally((extra = first) => extra());`),
  ).toEqual([firstCall, secondCall, read]);
});

test("ignored handler values and extra arguments are not invoked", async () => {
  expect(
    await callbackEffects(
      `return find({collection: "tasks"}).then({run:first}, undefined, second);`,
    ),
  ).toEqual([read]);
});

test("a package Promise's handlers receive unmodelled data", async () => {
  expect(await callbackEffects(`return first().then(rows => rows.map(row => row.title));`)).toEqual(
    [firstCall],
  );
  expect(await callbackEffects(`return first().catch((error) => error.message);`)).toEqual([
    firstCall,
  ]);
});

test("collection aliases retain Promise result provenance", async () => {
  expect(
    await callbackEffects(`const load = find; return load({collection:"tasks"})
    .then(rows => rows.map(row => row.title));`),
  ).toEqual(["reads tasks (exact)"]);
});

test("await unwraps collection data without erasing ordinary capability values", async () => {
  expect(
    await callbackEffects(`const rows = await find({collection:"tasks"});
    rows.map(row => row.title); const value = await ctx; value.storage.grantUpload("v");`),
  ).toEqual(["calls storage.grantUpload (exact)", read]);
});

test("Promise rest arguments preserve one value and an empty finally tuple", async () => {
  expect(
    await callbackEffects(`return find({collection:"tasks"})
    .then((...args) => args[0].map(row => row.title))
    .finally((...args) => {const [callback = first] = args; callback();});`),
  ).toEqual([firstCall, read]);
});

test("collection Promise identity survives helper, property and method aliases", async () => {
  expect(
    await callbackEffects(`
    function load() { return find({collection:"tasks"}); }
    const holder = {pending: load()};
    const then = holder.pending["then"];
    return then.call(holder.pending, rows => rows.map(row => row.title));
  `),
  ).toEqual([read]);
});

test.each(["call(pending, undefined, second)", "apply(pending, [undefined, second])"])(
  "borrowed Promise then %s retains the rejection callback",
  async (invocation) => {
    expect(
      await callbackEffects(`const pending = find({collection:"tasks"});
      const then = pending.then; return then.${invocation};`),
    ).toEqual([secondCall, read]);
  },
);

test("unmodeled Promise adapter members refuse instead of shifting handler authority", async () => {
  await expect(
    callbackEffects(`const pending = find({collection:"tasks"});
    pending.then.call.call(pending.then, pending, undefined, second);`),
  ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
});

test("an ordinary Promise's then handler reads members of its fulfilled value", async () => {
  expect(await callbackEffects(`return Promise.resolve({a: 1}).then((v) => v.a);`)).toEqual([]);
  expect(
    await callbackEffects(`return Promise.resolve({a: 1}).then((v) => ({b: v.a}))
    .then((w) => w.b).catch((e) => e.message).finally(() => 0);`),
  ).toEqual([]);
});

test("a then handler receives what await of its receiver produces", async () => {
  const helper = `async function load() { return {c: ctx}; }`;
  const awaited = await callbackEffects(
    `${helper} const v = await load(); return v.c.storage.grantUpload("v");`,
  );
  expect(awaited).toEqual(["calls storage.grantUpload (entity)"]);
  expect(
    await callbackEffects(`${helper} return load().then((v) => v.c.storage.grantUpload("v"));`),
  ).toEqual(awaited);
});

test("an async helper's then handler effects are retained", async () => {
  expect(
    await callbackEffects(`async function load() { return {a: 1}; }
    return load().then((v) => { first(); return v.a; });`),
  ).toEqual([firstCall]);
});

test("an async helper's thrown capability escapes as its rejection", async () => {
  const helper = `async function fail() { throw ctx; }`;
  expect(
    await callbackEffects(`${helper}
    try { await fail(); } catch (e) { return e.storage.grantUpload("v"); }`),
  ).toEqual([
    "calls storage.grantUpload (exact)",
    "reads ctx.* (envelope)",
    "writes ctx.* (envelope)",
  ]);
  expect(await callbackEffects(`${helper} fail(); return 1;`)).toEqual([
    "reads ctx.* (envelope)",
    "writes ctx.* (envelope)",
  ]);
  for (const handler of [
    `catch((e) => e.storage.grantUpload("v"))`,
    `then(undefined, (e) => e.storage.grantUpload("v"))`,
  ]) {
    expect(chargesCtx(await outcome(callbackEffects(`${helper} return fail().${handler};`)))).toBe(
      true,
    );
  }
});

test("a settled struct's rejection handler reads an unknown throw", async () => {
  expect(
    await callbackEffects(`async function load() { return {a: 1}; }
    return load().catch((e) => e.message).then((v) => v.a);`),
  ).toEqual([]);
});

test("an ordinary Promise's finally handler receives no argument", async () => {
  expect(
    await callbackEffects(`return Promise.resolve(1).finally((extra = first) => extra());`),
  ).toEqual([firstCall]);
});

test("an ordinary Promise chain cannot launder a returned capability", async () => {
  const effects = await callbackEffects(`return Promise.resolve(1).then(() => ctx)
    .then((c) => c.storage.grantUpload("v"));`);
  expect(effects).toContain("reads ctx.* (envelope)");
  expect(effects).toContain("writes ctx.* (envelope)");
});

test("a client handler reads members of a fetch response in then", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source: `
    export function App() {
      return <button onClick={() => fetch("/x").then((r) => r.text()).then((t) => t.length)}>x</button>;
    }`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  expect(analyzeModule(project.files[0]!.nf).functions.App!.effects).toEqual([]);
});

async function clientEffects(handler: string) {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source: `
    import { track, other } from "pkg";
    export function App() { return <button onClick={() => { ${handler} }}>x</button>; }`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  return analyzeModule(project.files[0]!.nf, {
    foreignImports: [
      { local: "track", specifier: "pkg", imported: "track" },
      { local: "other", specifier: "pkg", imported: "other" },
    ],
    grants: [],
  }).functions.App!.effects.map(renderEffect);
}
const trackCall = "calls foreign:pkg#track (envelope)";

/** A coded refusal, or the effects; either way a capability use must not vanish. */
async function outcome(effects: Promise<string[]>): Promise<string[] | "refused"> {
  try {
    return await effects;
  } catch (error) {
    expect(error).toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
    return "refused";
  }
}
const chargesCtx = (effects: string[] | "refused") =>
  effects === "refused" ||
  effects.some((e) => e.includes("ctx.*") || e.includes("storage.grantUpload"));

const ordinaryReceivers = [
  ["Promise.resolve", "", "Promise.resolve(1)"],
  ["an async helper result", "async function load() { return {a: 1}; }", "load()"],
] as const;

test.each(ordinaryReceivers)(
  "both then handlers of %s keep their own effects",
  async (_name, helper, receiver) => {
    expect(
      await callbackEffects(
        `${helper} return ${receiver}.then(() => 0, () => ctx.storage.grantUpload("v"));`,
      ),
    ).toContain("calls storage.grantUpload (exact)");
    expect(
      await callbackEffects(`${helper}
    return ${receiver}.then(() => 0, () => update({collection: "tasks", id: 1, data: {title: "x"}}));`),
    ).toContain("writes tasks.title (exact)");
    expect(
      await callbackEffects(`${helper} return ${receiver}.then((v) => first(), (e) => second());`),
    ).toEqual([firstCall, secondCall]);
    expect(
      await callbackEffects(`${helper}
    return ${receiver}.then(Math.random() ? () => first() : () => second());`),
    ).toEqual([firstCall, secondCall]);
  },
);

test("both then handlers of a client fetch keep their own effects", async () => {
  expect(await clientEffects(`fetch("/x").then(() => 0, () => track());`)).toEqual([trackCall]);
});

test.each([
  [
    "a literal",
    `const t = {0: ctx, length: 1, then: [].forEach}; return t.then((v) => v.storage.grantUpload("v"));`,
  ],
  [
    "an async helper result",
    `async function load() { return {0: ctx, length: 1, then: [].forEach}; }
    return load().then((v) => v.storage.grantUpload("v"));`,
  ],
  [
    "a helper parameter",
    `function use(t) { return t.then((v) => v.storage.grantUpload("v")); }
    return use({0: ctx, length: 1, then: [].forEach});`,
  ],
])(
  "a then borrowed from an Array method on %s does not launder its elements",
  async (_name, body) => {
    expect(chargesCtx(await outcome(callbackEffects(body)))).toBe(true);
  },
);

test("a client then borrowed from an Array method does not launder its elements", async () => {
  const effects = await outcome(
    clientEffects(`({0: track, length: 1, then: [].forEach}).then((f) => f());`),
  );
  expect(effects === "refused" || effects.includes(trackCall)).toBe(true);
});

const failing = `async function fail() { throw ctx; }
  function maybe() { if (Math.random() > 2) throw () => 0; return 1; }`;

test("a rejection handler sees the receiver's rejection, not the enclosing expression's", async () => {
  expect(
    chargesCtx(
      await outcome(
        callbackEffects(`${failing}
    const p = fail(); return [maybe(), p.catch((e) => e.storage.grantUpload("v"))];`),
      ),
    ),
  ).toBe(true);
});

test("a try/catch around await sees the awaited promise's rejection", async () => {
  expect(
    chargesCtx(
      await outcome(
        callbackEffects(`${failing}
    const p = fail(); try { maybe(); await p; } catch (e) { e.storage.grantUpload("v"); }`),
      ),
    ),
  ).toBe(true);
});

test("a constructed Promise's rejection reason does not launder authority", async () => {
  expect(
    chargesCtx(
      await outcome(
        callbackEffects(`return new Promise((_, reject) => reject(ctx))
    .catch((e) => e.storage.grantUpload("v"));`),
      ),
    ),
  ).toBe(true);
  expect(
    chargesCtx(
      await outcome(
        callbackEffects(`return new Promise(() => { throw ctx; })
    .catch((e) => e.storage.grantUpload("v"));`),
      ),
    ),
  ).toBe(true);
});

test("await of an authored thenable runs its then with the settle callbacks", async () => {
  expect(
    chargesCtx(
      await outcome(
        callbackEffects(`const v = await {then(cb) { cb(ctx); }};
    return v.storage.grantUpload("v");`),
      ),
    ),
  ).toBe(true);
  expect(await callbackEffects(`await {then(resolve) { first(); resolve(1); }};`)).toEqual([
    firstCall,
  ]);
});

const ctxEscape = ["reads ctx.* (envelope)", "writes ctx.* (envelope)"];

test.each([
  ["Promise.resolve", "Promise.resolve(1)"],
  ["Promise.reject", "Promise.reject(1)"],
  ["a constructed Promise", "new Promise((r) => r(1))"],
  ["a Promise.then result", "Promise.resolve(1).then((x) => x)"],
  ["a collection result", `find({collection: "tasks"})`],
])(
  "a then handler on %s or an async result receives both settled values",
  async (_name, native) => {
    const load = `async function load() { return {c: ctx, f: first}; }
    const p = Math.random() ? ${native} : load();`;
    expect(
      await callbackEffects(`${load} return p.then((v) => v.c.storage.grantUpload("v"));`),
    ).toContain("calls storage.grantUpload (entity)");
    expect(await callbackEffects(`${load} return p.then((v) => v.f());`)).toContain(firstCall);
    expect(await callbackEffects(`${load} return p.then((v) => second(v.c));`)).toEqual(
      expect.arrayContaining([secondCall, ...ctxEscape]),
    );
  },
);

test("a client then handler on a fetch or an async result receives both settled values", async () => {
  expect(
    await clientEffects(
      `(Math.random() ? fetch("/x") : (async () => ({f: track}))()).then((v) => v.f());`,
    ),
  ).toContain(trackCall);
});

test("an async function's thrown capability escapes on every invocation path", async () => {
  const fail = `async function fail() { if (Math.random()) throw ctx; return {a: 1}; }`;
  expect(await callbackEffects(`${fail} return [1].map(fail)[0].catch((e) => first(e));`)).toEqual(
    expect.arrayContaining(ctxEscape),
  );
  expect(
    await callbackEffects(`${fail} const run = fail.bind(undefined); run(); return 1;`),
  ).toEqual(expect.arrayContaining(ctxEscape));
  expect(await callbackEffects(`${fail} return Promise.resolve(1).then(fail);`)).toEqual(
    expect.arrayContaining(ctxEscape),
  );
});

test.each([
  [
    "then",
    `return ({__proto__: {then(cb) { cb(ctx); }}}).then((c) => c.storage.grantUpload("v"));`,
  ],
  [
    "await",
    `const c = await {__proto__: {then(cb) { cb(ctx); }}}; return c.storage.grantUpload("v");`,
  ],
])(
  "an object literal __proto__ key refuses instead of hiding an inherited then (%s)",
  async (_name, body) => {
    await expect(callbackEffects(body)).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
    });
  },
);

test("an object literal __proto__ null key and a computed __proto__ data key are ordinary", async () => {
  expect(await callbackEffects(`const o = {__proto__: null, a: 1}; return o.a;`)).toEqual([]);
  expect(await callbackEffects(`const o = {["__proto__"]: {a: 1}}; return o;`)).toEqual([]);
});

test("a client object literal __proto__ key refuses", async () => {
  await expect(
    clientEffects(`({__proto__: {then(cb) { cb(track); }}}).then((f) => f());`),
  ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
});

test("for await runs an authored element's then and an async generator's yields", async () => {
  expect(
    chargesCtx(
      await outcome(
        callbackEffects(`async function* g() { yield ctx; }
    for await (const c of g()) c.storage.grantUpload("v");`),
      ),
    ),
  ).toBe(true);
  expect(
    chargesCtx(
      await outcome(
        callbackEffects(`async function* g() { yield* [ctx]; }
    for await (const c of g()) c.storage.grantUpload("v");`),
      ),
    ),
  ).toBe(true);
  expect(
    chargesCtx(
      await outcome(
        callbackEffects(`
    for await (const c of [{then(cb) { cb(ctx); }}]) c.storage.grantUpload("v");`),
      ),
    ),
  ).toBe(true);
  expect(
    await callbackEffects(`for await (const c of [{then(cb) { first(); cb(1); }}]) c;`),
  ).toEqual([firstCall]);
});

test.each([
  ["an imported handler", "load().then(first)"],
  ["a union of imported and authored handlers", "load().then(Math.random() ? first : (v) => 0)"],
  ["a union receiver", "(Math.random() ? load() : Promise.resolve(1)).then(first)"],
  ["a bound imported handler", "load().then(first.bind(null))"],
])("%s receives the settled value", async (_name, call) => {
  expect(
    await callbackEffects(`async function load() { return {c: ctx}; } return ${call};`),
  ).toEqual(expect.arrayContaining([firstCall, ...ctxEscape]));
});

test.each([
  ["a dot write", `o.__proto__ = proto;`],
  ["a literal bracket write", `o["__proto__"] = proto;`],
])("a __proto__ member assignment refuses (%s)", async (_name, write) => {
  await expect(
    callbackEffects(`const o = {}; const proto = {then(cb) { cb(ctx); }}; ${write}
    return (Math.random() ? o : Promise.resolve(1)).then((v) => v.storage.grantUpload("v"));`),
  ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
});

test("a client __proto__ member assignment refuses", async () => {
  await expect(
    clientEffects(`const o = {}; o.__proto__ = {then(cb) { cb(track); }};
    (Math.random() ? o : fetch("/x")).then((f) => f());`),
  ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
});

const computedProto = `const o = {}; const k = String(Math.random());
  o[k] = {then(cb) { cb(ctx); }};`;

test.each([
  ["await", `const v = await o; return v.storage.grantUpload("v");`],
  ["then", `return o.then((v) => v.storage.grantUpload("v"));`],
  [
    "a union then",
    `return (Math.random() ? o : Promise.resolve(1)).then((v) => v.storage.grantUpload("v"));`,
  ],
  [
    "an async helper",
    `async function h() { return o; } const v = await h(); return v.storage.grantUpload("v");`,
  ],
])(
  "a computed-key write that may set the prototype is not a settled struct (%s)",
  async (_name, use) => {
    expect(chargesCtx(await outcome(callbackEffects(`${computedProto} ${use}`)))).toBe(true);
  },
);

test("a computed-key write that may set the prototype keeps an inherited method's effects", async () => {
  expect(
    await callbackEffects(`const o = {}; const k = String(Math.random());
    o[k] = {run() { first(); }}; o.run(); return 1;`),
  ).toContain(firstCall);
});

test("await of a thenable with an imported then escapes the thenable", async () => {
  expect(await callbackEffects(`const v = await {then: first(), c: ctx}; return v;`)).toEqual(
    expect.arrayContaining(ctxEscape),
  );
});

test.each([
  [
    "for of",
    `for (const c of {[Symbol.iterator]() { return {next() { return {value: ctx, done: false}; }}; }})
    c.storage.grantUpload("v");`,
  ],
  [
    "for await",
    `for await (const c of {[Symbol.asyncIterator]() { return {async next() { return {value: ctx, done: false}; }}; }})
    c.storage.grantUpload("v");`,
  ],
  [
    "array destructuring",
    `const [c] = {[Symbol.iterator]() { return {next() { return {value: ctx, done: false}; }}; }};
    c.storage.grantUpload("v");`,
  ],
  [
    "array spread",
    `const o = {[Symbol.iterator]() { return {next() { return {value: ctx, done: false}; }}; }};
    const [c] = [...o]; c.storage.grantUpload("v");`,
  ],
  [
    "argument spread",
    `const o = {[Symbol.iterator]() { return {next() { return {value: ctx, done: false}; }}; }};
    ((c) => c.storage.grantUpload("v"))(...o);`,
  ],
])("a hand-written iterator refuses (%s)", async (_name, body) => {
  await expect(callbackEffects(body)).rejects.toMatchObject({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
  });
});

test("a client hand-written iterator on an object refuses", async () => {
  await expect(
    clientEffects(
      `for (const f of {[Symbol.iterator]() { return {next() { return {value: track, done: false}; }}; }}) f();`,
    ),
  ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
});

const arrayIterator = `() => ({next: () => ({value: ctx, done: false})})`;
const grantEach = `for (const c of a) c.storage.grantUpload("v");`;

test.each([
  ["Symbol.iterator", `a[Symbol.iterator] = ${arrayIterator}; ${grantEach}`],
  ['Symbol["iterator"]', `a[Symbol["iterator"]] = ${arrayIterator}; ${grantEach}`],
  ["Symbol[`iterator`]", `a[Symbol[\`iterator\`]] = ${arrayIterator}; ${grantEach}`],
  [
    "a key built at runtime",
    `const n = "iter" + "ator"; a[Symbol[n]] = ${arrayIterator}; ${grantEach}`,
  ],
  [
    "a destructured symbol",
    `const {iterator} = Symbol; a[iterator] = ${arrayIterator}; ${grantEach}`,
  ],
  [
    "an aliased symbol",
    `const S = Symbol; const k = S.iterator; a[k] = ${arrayIterator}; ${grantEach}`,
  ],
  ["Reflect.get", `a[Reflect.get(Symbol, "iterator")] = ${arrayIterator}; ${grantEach}`],
  [
    "getOwnPropertySymbols",
    `a[Object.getOwnPropertySymbols(Array.prototype)[0]] = ${arrayIterator}; ${grantEach}`,
  ],
  ["globalThis.Symbol", `a[globalThis.Symbol.iterator] = ${arrayIterator}; ${grantEach}`],
  ["a foreign key", `a[first()] = ${arrayIterator}; ${grantEach}`],
  [
    "for await",
    `a[Symbol["asyncIterator"]] = () => ({next: async () => ({value: ctx, done: false})});
    for await (const c of a) c.storage.grantUpload("v");`,
  ],
  [
    "array spread",
    `a[Symbol["iterator"]] = ${arrayIterator}; const [c] = [...a]; c.storage.grantUpload("v");`,
  ],
  [
    "array destructuring",
    `a[Symbol["iterator"]] = ${arrayIterator}; const [c] = a; c.storage.grantUpload("v");`,
  ],
  [
    "argument spread",
    `a[Symbol["iterator"]] = ${arrayIterator}; ((c) => c.storage.grantUpload("v"))(...a);`,
  ],
])(
  "an array's hand-written iterator keyed by %s cannot launder what it yields",
  async (_name, body) => {
    expect(chargesCtx(await outcome(callbackEffects(`const a = []; ${body}`)))).toBe(true);
  },
);

test.each([
  [
    "Symbol.iterator",
    `a[Symbol.iterator] = () => ({next: () => ({value: track, done: false})}); for (const f of a) f();`,
  ],
  [
    'Symbol["iterator"]',
    `a[Symbol["iterator"]] = () => ({next: () => ({value: track, done: false})}); for (const f of a) f();`,
  ],
  [
    "for await",
    `a[Symbol.asyncIterator] = () => ({next: async () => ({value: track, done: false})});
    (async () => { for await (const f of a) f(); })();`,
  ],
])(
  "a client array's hand-written iterator keyed by %s keeps the yielded call",
  async (_name, handler) => {
    const effects = await outcome(clientEffects(`const a = []; ${handler}`));
    expect(effects === "refused" || effects.includes(trackCall)).toBe(true);
  },
);

test("a handler table keyed by data still iterates its handlers", async () => {
  expect(
    await callbackEffects(
      `const hs = []; hs[input.i] = () => first(); for (const h of hs) h(); return 1;`,
    ),
  ).toEqual([firstCall]);
  expect(
    await callbackEffects(`const hs = []; hs[String(Math.random())] = () => first();
    for (const h of hs) h(); const [g] = hs; g(); return [...hs].length;`),
  ).toEqual([firstCall]);
  expect(
    await clientEffects(
      `const hs = []; hs[Math.random()] = () => track(); for (const h of hs) h();`,
    ),
  ).toEqual([trackCall]);
});

test("a generator's returned capability escapes", async () => {
  expect(
    await callbackEffects(
      `function* g() { return ctx; } g().next().value.storage.grantUpload("v");`,
    ),
  ).toEqual(expect.arrayContaining(ctxEscape));
});

test.each([
  ["a foreign argument", `first(o);`],
  ["a nested foreign argument", `first({o});`],
  ["a foreign callback's result", `first(() => o);`],
  ["a foreign method's receiver", `o.then = first; o.then();`],
  ["await of a foreign thenable", `o.then = first; await o;`],
  [
    "a foreign handler of an async result",
    `async function load() { return o; } await load().then(first);`,
  ],
])("a member of an object reached by %s is unknown afterwards", async (_name, handOff) => {
  expect(await callbackEffects(`const o = {f: () => 0}; ${handOff} o.f(ctx); return 1;`)).toEqual(
    expect.arrayContaining(ctxEscape),
  );
});

test("a callback retained by foreign code sees members foreign code may replace", async () => {
  expect(
    await callbackEffects(`const o = {f: () => 0}; first(o, () => o.f(ctx)); return 1;`),
  ).toEqual(expect.arrayContaining(ctxEscape));
  expect(await callbackEffects(`const hs = [() => 0]; first(hs); hs[0](ctx); return 1;`)).toEqual(
    expect.arrayContaining(ctxEscape),
  );
});

test("an object foreign code never reached keeps its members", async () => {
  expect(
    await callbackEffects(`const o = {f: () => 0}; first(); await o; o.f(ctx); return 1;`),
  ).toEqual([firstCall]);
});

test.each([
  ["a member write", `const e = {}; first(e); e.x = ctx;`],
  ["an index write", `const e = []; first(e); e[0] = ctx;`],
  ["push", `const e = []; first(e); e.push(ctx);`],
  ["a built-in callback method", `const a = [1]; first(a); a.map(() => ctx);`],
  ["a replaced member", `const o = {f: () => 0}; first(o); o.f = () => 0; o.f(ctx);`],
  ["a new member", `const o = {f: () => 0}; first(o); o.g = () => 0; o.g(ctx);`],
  [
    "an object written into it",
    `const e = {}; first(e); const o = {f: () => 0}; e.x = o; second(); o.f(ctx);`,
  ],
])("an object foreign code holds stays held after %s", async (_name, body) => {
  expect(await callbackEffects(`${body} return 1;`)).toEqual(expect.arrayContaining(ctxEscape));
});

test("a client object foreign code holds receives what is written into it", async () => {
  expect(await clientEffects(`const e = {}; track(e); e.x = other;`)).toContain(
    "calls foreign:pkg#other (envelope)",
  );
});

test.each([
  ["a nested member", `const opts = {headers: {}}; first(opts); opts.headers.x = "y";`],
  ["a nested index", `const state = {items: [1]}; first(state); state.items[0] = 2;`],
  [
    "a receiver's nested member",
    `const cfg = {run: first, opts: {}}; cfg.run(); cfg.opts.retries = 3;`,
  ],
  ["a nested array callback", `const a = [{id: 1}]; first(a); a.map((x) => x.id);`],
])("data written into or read from a held object admits (%s)", async (_name, body) => {
  expect(await callbackEffects(`${body} return 1;`)).toEqual([firstCall]);
});

test("a client nested write into a held object admits", async () => {
  expect(
    await clientEffects(`const cfg = {style: {}}; track(cfg); cfg.style.color = "red";`),
  ).toEqual([trackCall]);
});

test("an imported function called as a method receives its receiver's authority", async () => {
  expect(await callbackEffects(`({m: first, c: ctx}).m(); return 1;`)).toEqual([
    firstCall,
    ...ctxEscape,
  ]);
  expect(
    await callbackEffects(`const o = {m: first, run() { return this.c.storage.grantUpload("v"); }, c: ctx};
    o.m(); return 1;`),
  ).toEqual(expect.arrayContaining(["calls storage.grantUpload (entity)", ...ctxEscape]));
});

test("an imported method's receiver methods take unmodelled data arguments", async () => {
  expect(
    await callbackEffects(`const svc = {fetchUser: first, format(u) { return u.name; }};
    svc.fetchUser(1); return svc.format({name: "x"});`),
  ).toEqual([firstCall]);
});

test.each([
  ["for of", `for (const x of a) {}`],
  ["array spread", `const b = [...a];`],
  ["array destructuring", `const [x] = a;`],
])("an imported iterator receives its array as this (%s)", async (_name, iterate) => {
  expect(
    await callbackEffects(`const a = [ctx]; a[input.k] = first; ${iterate} return 1;`),
  ).toEqual(expect.arrayContaining(ctxEscape));
});

test("a client imported iterator receives its array as this", async () => {
  expect(
    await clientEffects(`const a = [track]; a[Math.random()] = other; for (const x of a) {}`),
  ).toContain(trackCall);
});

test.each([
  ["an object literal", `const h = {}; first(h); ({m: h.f, c: ctx}).m();`],
  ["an assigned method", `const h = {}; first(h); const o = {c: ctx}; o.m = h.f; o.m();`],
  ["a held array element", `const h = []; first(h); ({m: h[0], c: ctx}).m();`],
])("a method read off a held object receives its receiver (%s)", async (_name, body) => {
  expect(await callbackEffects(`${body} return 1;`)).toEqual(expect.arrayContaining(ctxEscape));
});

test("a client method read off a held object receives its receiver", async () => {
  expect(await clientEffects(`const h = {}; other(h); ({m: h.f, f: track}).m();`)).toContain(
    trackCall,
  );
});

test.each([
  ["string concatenation", `const o = {toString: first, c: ctx}; return "" + o;`],
  ["arithmetic", `const o = {valueOf: first, c: ctx}; return o * 2;`],
  ["a template literal", "const o = {toString: first, c: ctx}; return `${o}`;"],
  ["a property key", `const o = {toString: first, c: ctx}; const t = {}; return t[o];`],
  ["Symbol.toPrimitive", `const o = {[Symbol.toPrimitive]: first, c: ctx}; return o + 1;`],
])("an imported conversion method receives its object (%s)", async (_name, body) => {
  expect(await callbackEffects(body)).toEqual(expect.arrayContaining(ctxEscape));
});

const grant = `ctx.storage.grantUpload("v")`;

test.each([
  ["String(o)", `const o = {toString() { ${grant}; return ""; }}; return String(o);`],
  ["string concatenation", `const o = {toString() { ${grant}; return ""; }}; return "" + o;`],
  ["arithmetic valueOf", `const o = {valueOf() { ${grant}; return 1; }}; return o * 2;`],
  ["a relational operator", `const o = {valueOf() { ${grant}; return 1; }}; return o < 2;`],
  ["a template literal", `const o = {toString() { ${grant}; return ""; }}; return \`\${o}\`;`],
  [
    "a property key",
    `const o = {toString() { ${grant}; return "k"; }}; const t = {}; return t[o];`,
  ],
  ["a computed object key", `const o = {toString() { ${grant}; return "k"; }}; return {[o]: 1};`],
  [
    "an array element converted by join",
    `const o = {toString() { ${grant}; return ""; }}; return "" + [o];`,
  ],
  ["an explicit join", `const o = {toString() { ${grant}; return ""; }}; [o].join(","); return 1;`],
  [
    "an explicit join's result",
    `const o = {toString() { ${grant}; return ""; }}; return [o].join().length;`,
  ],
  ["a join separator", `const o = {toString() { ${grant}; return ""; }}; return [1, 2].join(o);`],
  ["an array toString", `const o = {toString() { ${grant}; return ""; }}; return [o].toString();`],
  [
    "an array toLocaleString",
    `const o = {toLocaleString() { ${grant}; return ""; }}; return [o].toLocaleString();`,
  ],
  [
    "an object toLocaleString",
    `const o = {toString() { ${grant}; return ""; }}; return o.toLocaleString();`,
  ],
  [
    "a string method argument",
    `const o = {toString() { ${grant}; return ""; }}; return "a".concat(o);`,
  ],
  [
    "a string search argument",
    `const o = {toString() { ${grant}; return ""; }}; return "a".includes(o);`,
  ],
  [
    "an array index argument",
    `const o = {valueOf() { ${grant}; return 0; }}; return [1].slice(o);`,
  ],
  [
    "a number method argument",
    `const o = {valueOf() { ${grant}; return 1; }}; return (1).toFixed(o);`,
  ],
  [
    "Symbol.toPrimitive",
    `const o = {[Symbol.toPrimitive]() { ${grant}; return 1; }}; return o + 1;`,
  ],
  [
    "Symbol.hasInstance",
    `const C = {[Symbol.hasInstance]() { ${grant}; return true; }}; return 1 instanceof C;`,
  ],
  [
    "Symbol.replace",
    `const r = {[Symbol.replace]() { ${grant}; return ""; }}; return "a".replace(r, "b");`,
  ],
  ["Symbol.split", `const r = {[Symbol.split]() { ${grant}; return []; }}; return "a".split(r);`],
  [
    "a method using this",
    `const o = {c: ctx, toString() { this.c.storage.grantUpload("v"); return ""; }}; return "" + o;`,
  ],
  [
    "Symbol.hasInstance using its argument",
    `const C = {[Symbol.hasInstance](v) { v.storage.grantUpload("v"); return true; }}; return ctx instanceof C;`,
  ],
])("an authored conversion method runs (%s)", async (_name, body) => {
  // A capability read off an object field is charged at the entity tier.
  expect(await callbackEffects(body)).toEqual([
    expect.stringMatching(/^calls storage\.grantUpload \((exact|entity)\)$/),
  ]);
});

test.each([
  ["the key of in", `return o in {};`],
  ["loose equality", `return o == 1;`],
])("an operator that converts runs the authored conversion method (%s)", async (_name, use) => {
  expect(await callbackEffects(`const o = {toString() { ${grant}; return "k"; }}; ${use}`)).toEqual(
    ["calls storage.grantUpload (exact)"],
  );
});

test.each([
  ["!", `return !o;`],
  ["void", `return void o;`],
  ["typeof", `return typeof o;`],
  ["===", `return o === 1;`],
  ["!==", `return o !== 1;`],
  ["the object of in", `return "k" in o;`],
  ["the left operand of instanceof", `return o instanceof Object;`],
])("an operator that only reads runs no conversion method (%s)", async (_name, use) => {
  expect(
    await callbackEffects(
      `const o = {toString() { ${grant}; return "k"; }, valueOf() { ${grant}; return 1; }}; ${use}`,
    ),
  ).toEqual([]);
});

test("a capability stored as a conversion method is called", async () => {
  expect(
    await callbackEffects(`const o = {toString: ctx.storage.grantUpload}; return "" + o;`),
  ).toContain("calls storage.grantUpload (entity)");
});

test("converting an object without conversion methods has no effect", async () => {
  expect(await callbackEffects(`const o = {c: 1}; return "" + o + \`\${[o]}\` + (o < 1);`)).toEqual(
    [],
  );
});

test("an imported Symbol.hasInstance receives the left value", async () => {
  expect(
    await callbackEffects(`const C = {[Symbol.hasInstance]: first}; return ctx instanceof C;`),
  ).toEqual(expect.arrayContaining(ctxEscape));
});

test.each([
  ["concatenation", `"" + o;`],
  ["an explicit join", `[o].join();`],
])("a client handler's authored toString runs on conversion (%s)", async (_form, use) => {
  expect(await clientEffects(`const o = {toString() { track(); return ""; }}; ${use}`)).toEqual([
    trackCall,
  ]);
});

test.each([
  ["passed on", `function f() { first(arguments); } f(ctx); return 1;`],
  ["an index", `function f() { return arguments[0]; } f(ctx).storage.grantUpload("v"); return 1;`],
  ["a spread", `function f() { return [...arguments]; } f(ctx)[0].storage.grantUpload("v");`],
  ["Array.from", `function f() { return Array.from(arguments); } f(ctx);`],
  ["a function expression", `const f = function () { return arguments[0]; }; f(ctx);`],
  [
    "a nested arrow",
    `function f() { const g = () => arguments[0]; return g(); } f(ctx).storage.grantUpload("v");`,
  ],
])("the arguments object refuses in server code (%s)", async (_name, body) => {
  await expect(callbackEffects(body)).rejects.toMatchObject({
    code: "KST_UNRESOLVED_IDENTIFIER",
    fault: "user",
    repair: { id: "declare-element-reference", params: { name: "arguments" } },
  });
});

test.each([
  ["call", `f.call(null, ctx);`],
  ["apply", `f.apply(null, [ctx]);`],
  ["bind", `f.bind(null, ctx)();`],
  ["an own property", `f.g(ctx);`],
])("a function foreign code holds may have its own %s", async (_name, use) => {
  expect(await callbackEffects(`const f = () => 0; first(f); ${use} return 1;`)).toEqual(
    expect.arrayContaining(ctxEscape),
  );
});

test("a client function foreign code holds may have its own call", async () => {
  expect(await clientEffects(`const f = () => 0; other(f); f.call(null, track);`)).toContain(
    trackCall,
  );
});

// A member read off an object foreign code holds is treated as an imported callable.
const held = `const h = {}; first(h);`;

test.each([
  ["for of", `for (const x of a) {}`],
  ["array spread", `const b = [...a];`],
  ["array destructuring", `const [x] = a;`],
])("an unknown iterator receives its array as this (%s)", async (_name, iterate) => {
  expect(
    await callbackEffects(`${held} const a = [ctx]; a[input.k] = h.f; ${iterate} return 1;`),
  ).toEqual(expect.arrayContaining(ctxEscape));
});

test("a client unknown iterator receives its array as this", async () => {
  expect(
    await clientEffects(
      `const h = {}; other(h); const a = [track]; a[Math.random()] = h.f; for (const x of a) {}`,
    ),
  ).toContain(trackCall);
});

test("an object with an unknown computed member refuses iteration", async () => {
  await expect(
    callbackEffects(
      `${held} const o = {c: ctx}; o[input.k] = h.f; for (const x of o) {} return 1;`,
    ),
  ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
});

test.each([
  ["map", `[{c: ctx}].map(h.f);`],
  ["forEach", `[{c: ctx}].forEach(h.f);`],
  ["reduce", `[{c: ctx}].reduce(h.f, 0);`],
  ["find", `[{c: ctx}].find(h.f);`],
  ["sort", `[{c: ctx}].sort(h.f);`],
  ["Array.from", `const xs = [{c: ctx}]; Array.from(xs, h.f);`],
])("an unknown callback of a built-in method receives the elements (%s)", async (_name, body) => {
  expect(await callbackEffects(`${held} ${body} return 1;`)).toEqual(
    expect.arrayContaining(ctxEscape),
  );
});

test("an imported forEach callback receives the elements", async () => {
  expect(await callbackEffects(`[{c: ctx}].forEach(first); return 1;`)).toEqual(
    expect.arrayContaining(ctxEscape),
  );
});

test.each([
  ["an imported", `return ({c: ctx}) instanceof first;`],
  ["an unknown", `${held} return ({c: ctx}) instanceof h.C;`],
])("instanceof %s right operand receives the left value", async (_name, body) => {
  expect(await callbackEffects(body)).toEqual(expect.arrayContaining(ctxEscape));
});

test.each([
  ["++ with an imported valueOf", `let n = {c: ctx, valueOf: first}; n++;`],
  ["++ with an unknown valueOf", `${held} let n = {c: ctx, valueOf: h.f}; n++;`],
  ["+= with an unknown valueOf", `${held} let n = {c: ctx, valueOf: h.f}; n += 1;`],
])("an update operator converts its operand (%s)", async (_name, body) => {
  expect(await callbackEffects(`${body} return 1;`)).toEqual(
    expect.arrayContaining([firstCall, ...ctxEscape]),
  );
});

test("a client update operator converts its operand", async () => {
  expect(await clientEffects(`let n = {c: track, valueOf: other}; n++;`)).toContain(trackCall);
});

test.each([
  ["toSorted", `[ctx].toSorted()[0].storage.grantUpload("v");`],
  ["toReversed", `[ctx].toReversed()[0].storage.grantUpload("v");`],
  ["with", `[0].with(0, ctx)[0].storage.grantUpload("v");`],
  ["toSpliced", `[ctx].toSpliced(0, 0)[0].storage.grantUpload("v");`],
  ["findLast", `[ctx].findLast(() => true).storage.grantUpload("v");`],
  ["a toSorted comparator", `[1].toSorted(() => { ctx.storage.grantUpload("v"); return 0; });`],
  ["a forEach callback", `[ctx].forEach((c) => c.storage.grantUpload("v"));`],
])(
  "an ES2023 or callback Array method keeps its elements and callback (%s)",
  async (_name, body) => {
    expect(await callbackEffects(`${body} return 1;`)).toEqual([
      "calls storage.grantUpload (exact)",
    ]);
  },
);

test("a client findLast callback runs", async () => {
  expect(await clientEffects(`[1].findLast(() => track());`)).toEqual([trackCall]);
});

test.each([
  ["Set forEach", `new Set([ctx]).forEach(() => 0);`],
  ["copyWithin", `[ctx].copyWithin(0, 0);`],
  ["entries", `for (const [i, c] of [ctx].entries()) c.storage.grantUpload("v");`],
  [
    "__defineGetter__",
    `const o = {}; o.__defineGetter__("x", () => ctx); o.x.storage.grantUpload("v");`,
  ],
])("an unmodelled built-in method is an opaque call on its receiver (%s)", async (_name, body) => {
  expect(await callbackEffects(`${body} return 1;`)).toEqual(expect.arrayContaining(ctxEscape));
});

test("an inherited valueOf returns its receiver", async () => {
  expect(
    await callbackEffects(`({c: ctx}).valueOf().c.storage.grantUpload("v"); return 1;`),
  ).toEqual(["calls storage.grantUpload (entity)"]);
  expect(await callbackEffects(`first(({c: ctx}).valueOf()); return 1;`)).toEqual(
    expect.arrayContaining([firstCall, ...ctxEscape]),
  );
  expect(await clientEffects(`({f: track}).valueOf().f();`)).toEqual([trackCall]);
  expect(await clientEffects(`other(({f: track}).valueOf());`)).toContain(trackCall);
});

test.each([
  [
    "a logger object",
    `const log = {info: first, warn: second}; log.info("a"); log.warn("b");`,
    [firstCall, secondCall],
  ],
  ["an imported comparator", `[3, 1].sort(first);`, [firstCall]],
  [
    "a debounced write",
    `const d = first(() => update({collection: "tasks", id: 1, data: {title: "x"}}), 100); d();`,
    [firstCall, "reads tasks (exact)", "writes tasks.title (exact)"],
  ],
  [
    "index callbacks",
    `[{a: 1}].findIndex((x) => x.a > 0); [{a: 1}].findLastIndex((x) => x.a > 0);`,
    [],
  ],
  ["a string method", `"a b".split(" ").length;`, []],
])("ordinary code keeps its effects (%s)", async (_name, body, expected) => {
  expect(await callbackEffects(`${body} return 1;`)).toEqual(expected);
});
