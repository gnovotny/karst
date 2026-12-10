import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import {
  declarationLocalNames,
  type NfRecordView,
  type NfProjectEnvelope,
  type PartitionManifest,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { expect, test } from "vitest";

import { coldAdmit } from "../../nf-interpreter/test/record/cold-link";
import {
  analyzeLinkedModuleFacts,
  analyzeModule,
  analyzeProjectCallables,
  projectRecordEffectsByUnit,
  renderEffect,
} from "../src/index";

// `store` is the database capability. It is imported from a neutral
// specifier: KST_SERVER_FUNCTION_INVALID placement admits `karst/db` only inside server
// functions, while class members are module-level code.
const WRITE = "store.insert(task).values({});";
const WRITES = "writes task (exact)";
const FIRST = "calls foreign:pkg#first (envelope)";
const SECOND = "calls foreign:pkg#second (envelope)";
const SIGNAL = "calls foreign:solid-js#createSignal (envelope)";
const GRANT = "calls grant:* (envelope)";

async function analyze(classes: string, body: string, server = true) {
  const root = await normalizeSource(
    `
    import { store, task } from "caps";
    import { first, second, Base } from "pkg";
    import { createSignal } from "solid-js";
    ${classes}
    export async function app(p) { ${server ? '"use server";' : ""} ${body} return 1; }
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  return analyzeModule(root, {
    capabilityImports: [{ local: "store", path: ["db"] }],
    tableImports: [{ local: "task", entity: "task" }],
    foreignImports: [
      { local: "first", specifier: "pkg", imported: "first" },
      { local: "second", specifier: "pkg", imported: "second" },
      { local: "Base", specifier: "pkg", imported: "Base" },
      { local: "createSignal", specifier: "solid-js", imported: "createSignal" },
    ],
  });
}

async function effects(classes: string, body: string, server = true) {
  return (await analyze(classes, body, server)).functions.app!.effects.map(renderEffect);
}

async function refusal(classes: string, body: string) {
  return analyze(classes, body).then(
    () => undefined,
    (error: { code?: string; meta?: { reason?: string } }) => ({
      code: error.code,
      reason: error.meta?.reason,
    }),
  );
}

// Receivers and construction

test("a receiver field write admits with no edge", async () => {
  const counter = "class Counter { value = 0; increment() { this.value++; return this.value; } }";
  expect(await effects(counter, "const c = new Counter(); c.increment(); c.increment();")).toEqual(
    [],
  );
  expect(await effects(counter, "new Counter().increment();", false)).toEqual([]);
});

test("a method's database write reaches the caller of the method", async () => {
  const counter = `class Counter { value = 0; save() { ${WRITE} } }`;
  expect(await effects(counter, "const counter = new Counter(); counter.save();")).toEqual([
    WRITES,
  ]);
  expect(await effects(counter, "const counter = new Counter();")).toEqual([]);
});

test("#private members are members keyed #name: a private call runs on its receiver", async () => {
  const repo = `class Repo { #n = 0; #save() { this.#n++; ${WRITE} } run() { this.#save(); this.#n += 1; } }`;
  expect(await effects(repo, "new Repo().run();")).toEqual([WRITES]);
  expect(await effects(repo, "new Repo();")).toEqual([]);
  // A string key never names a private member: one spelled `#name` is an unknown key, which
  // refuses on a class instance as any computed access does.
  expect(
    await refusal(`class Repo { #save() { ${WRITE} } }`, 'const r = new Repo(); r["#save"]?.();'),
  ).toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
});

test.each([
  [
    "method",
    `class B { #m() { ${WRITE} } run() { this.#m(); } }\nclass D extends B { #m() { return 1; } }`,
  ],
  ["field", "class B { #x = 1; run() { return this.#x; } }\nclass D extends B { #x = 2; }"],
  [
    "getter",
    `class B { get #v() { ${WRITE} return 1; } run() { return this.#v; } }\nclass M extends B {}\nclass D extends M { get #v() { return 2; } }`,
  ],
])(
  "a subclass redeclaring its base's private %s refuses KST_UNSUPPORTED_SOURCE_FORM",
  async (_label, classes) => {
    await expect(analyze(classes, "new D().run();")).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(
        /class 'D' redeclares #\w+, which its base class '(B)' declares/u,
      ),
    });
  },
);

test("iterating an instance runs its [Symbol.iterator] method on it; its fields are no elements", async () => {
  const bag = `class Bag { items = [1]; *[Symbol.iterator]() { ${WRITE} yield* this.items; } }`;
  expect(await effects(bag, "const xs = [...new Bag()];")).toEqual([WRITES]);
  expect(await effects(bag, "for (const x of new Bag()) {}")).toEqual([WRITES]);
  expect(await effects(bag, "const b = new Bag();")).toEqual([]);
  // A callback held in a field is not an element, so iterating does not run it.
  const held = `class Held { cb = () => { ${WRITE} }; *[Symbol.iterator]() { yield 1; } }`;
  expect(await effects(held, "for (const x of new Held()) { x; }")).toEqual([]);
});

test("a receiver read back from a signal runs the method by name", async () => {
  expect(
    await effects(
      `class Counter { value = 0; save() { ${WRITE} } }`,
      "const [c] = createSignal(new Counter()); c().save();",
    ),
  ).toEqual([SIGNAL, GRANT, WRITES]);
});

test("unmarked receivers join every authored member of the name", async () => {
  const saver = `class Saver { save() { ${WRITE} } }`;
  expect(await effects(saver, "p.save();")).toEqual([WRITES]);
  expect(await effects(saver, "const xs = [new Saver()]; xs[0].save();")).toEqual([WRITES]);
  expect(
    await effects(saver, "const m = new Map(); m.set(1, new Saver()); m.get(1).save();"),
  ).toEqual([WRITES]);
  expect(await effects(`class G { get v() { ${WRITE} return 1; } }`, "const y = p.v;")).toEqual([
    WRITES,
  ]);
});

test("a capability stored in a field keeps its edge in a method", async () => {
  expect(
    await effects(
      "class Repo { db = store; save() { this.db.insert(task).values({}); } }",
      "new Repo().save();",
    ),
  ).toEqual(["writes db.* (entity)"]);
  expect(
    await effects(
      "class Repo { db; constructor(db) { this.db = db; } save() { this.db.insert(task).values({}); } }",
      "new Repo(store).save();",
    ),
  ).toEqual(["writes db.* (entity)"]);
});

test("a receiver passed to an opaque callee is held foreign", async () => {
  const holder = "class Holder { h = null; set() { this.h = second; } }";
  expect(await effects(holder, "const a = new Holder(); a.set();")).toEqual([]);
  // After `first(a)`, the later write reaches the holder.
  expect(await effects(holder, "const a = new Holder(); first(a); a.set();")).toEqual([
    FIRST,
    SECOND,
    GRANT,
  ]);
  // The holder can run any member of the class on it.
  expect(
    await effects(
      `class Counter { value = 0; increment() { this.value++; } save() { ${WRITE} } }`,
      "first(new Counter());",
    ),
  ).toEqual([FIRST, GRANT, WRITES]);
});

test("extending an imported class escapes the receiver; later writes admit", async () => {
  expect(
    await effects(
      "class E extends Base { status; constructor(m, status) { super(m); this.status = status; } }",
      "new E('x', 1);",
    ),
  ).toEqual(["calls foreign:pkg#Base (envelope)", GRANT]);
  expect(
    await effects(
      "class E extends Base { h = null; constructor() { super(); this.h = second; } }",
      "new E();",
    ),
  ).toEqual(["calls foreign:pkg#Base (envelope)", SECOND, GRANT]);
  expect(
    await effects(
      `class HttpError extends Error {
        status;
        constructor(m, status) { super(m); this.name = this.constructor.name; this.status = status; }
        get retryable() { return this.status >= 500; }
      }`,
      "const e = new HttpError('x', 500); if (e.retryable) {}",
    ),
  ).toEqual([]);
});

test("super calls reach the authored base on the same receiver", async () => {
  expect(
    await effects(
      `class A { constructor() { ${WRITE} } } class B extends A { x = 1; }`,
      "new B();",
    ),
  ).toEqual([WRITES]);
  expect(
    await effects(
      `class A { save() { ${WRITE} } } class B extends A { save() { const f = () => super.save(); f(); } }`,
      "new B().save();",
    ),
  ).toEqual([WRITES]);
  expect(
    await effects(
      `class A { get g() { ${WRITE} return 1; } } class B extends A { get g() { return super.g; } }`,
      "const x = new B().g;",
    ),
  ).toEqual([WRITES]);
});

test("a constructor's returned object replaces the receiver", async () => {
  expect(
    await effects(
      `class A { constructor() { return { save: () => ${WRITE.slice(0, -1)} }; } save() {} }`,
      "new A().save();",
    ),
  ).toEqual([WRITES]);
  expect(
    await effects(`class A { constructor() { return 1; } save() { ${WRITE} } }`, "new A().save();"),
  ).toEqual([WRITES]);
});

// Accessors, statics and class identity

test("getters, setters and destructuring run accessors", async () => {
  expect(await effects(`class A { set v(x) { ${WRITE} } }`, "const a = new A(); a.v = 1;")).toEqual(
    [WRITES],
  );
  expect(
    await effects(`class A { get g() { ${WRITE} return 1; } }`, "const { g } = new A();"),
  ).toEqual([WRITES]);
  expect(await effects("class A { get v() { return 1; } }", "const a = new A(); a.v = 2;")).toEqual(
    [],
  );
});

test("static members and this.constructor read the class", async () => {
  expect(
    await effects(`class A { static make() { ${WRITE} return new A(); } }`, "A.make();"),
  ).toEqual([WRITES]);
  expect(
    await effects(
      `class A { static save() { ${WRITE} } static run() { this.save(); } }`,
      "A.run();",
    ),
  ).toEqual([WRITES]);
  expect(
    await effects(
      `class A { static save() { ${WRITE} } run() { this.constructor.save(); } }`,
      "new A().run();",
    ),
  ).toEqual([WRITES]);
  expect(
    await effects("class A { static n = 1; static inc() { return A.n + 1; } }", "A.inc();"),
  ).toEqual([]);
  expect(await effects(`class A { static save() { ${WRITE} } }`, "first(A);")).toEqual([
    FIRST,
    GRANT,
    WRITES,
  ]);
  // The holder of a class reads its static fields and may run what they hold.
  const holding = `function save() { ${WRITE} }\nclass A { static h = save; }`;
  expect(await effects(holding, "first(A);")).toEqual([FIRST, GRANT, WRITES]);
  // The holder of an instance reaches its class through `constructor`: statics and construction.
  expect(await effects(holding, "new A();")).toEqual([]);
  expect(await effects(holding, "first(new A());")).toEqual([FIRST, GRANT, WRITES]);
  expect(await effects(`class A { static save() { ${WRITE} } }`, "first(new A());")).toEqual([
    FIRST,
    GRANT,
    WRITES,
  ]);
  expect(
    await effects(`class A { constructor(x) { if (x) { ${WRITE} } } }`, "first(new A(0));"),
  ).toEqual([FIRST, GRANT, WRITES]);
});

test("instanceof with an authored class reads no foreign code", async () => {
  expect(
    await effects(
      "class A {}",
      "const a = new A(); const b = a instanceof A; const c = p instanceof A;",
    ),
  ).toEqual([]);
});

test("a write to a class prototype refuses", async () => {
  expect(
    await refusal("class HttpError extends Error { m() {} }", "HttpError.prototype.m = () => 1;"),
  ).toEqual({ code: "KST_UNSUPPORTED_SOURCE_FORM", reason: "unsupported-member-write" });
});

test("Object.setPrototypeOf(this, X.prototype) re-marks the receiver", async () => {
  expect(
    await effects(
      `class HttpError extends Error {
        constructor(m) { super(m); Object.setPrototypeOf(this, HttpError.prototype); }
        save() { ${WRITE} }
      }`,
      "new HttpError('x').save();",
    ),
  ).toEqual([WRITES]);
});

test("members named like capability operations do not confuse capability calls", async () => {
  expect(
    await effects(
      "class A { get insert() { return 1; } values() { return 2; } }",
      "store.insert(task).values({});",
    ),
  ).toEqual([WRITES]);
});

// Implicit protocol calls

const PROTOCOLS: ReadonlyArray<readonly [string, string, string]> = [
  ["toString", `toString() { ${WRITE} return ""; }`, "const s = `${VALUE}`;"],
  ["then", `then(resolve) { ${WRITE} resolve(1); }`, "await VALUE;"],
  ["toJSON", `toJSON() { ${WRITE} return 1; }`, "JSON.stringify(VALUE);"],
];

for (const [name, member, use] of PROTOCOLS) {
  test(`${name} runs for a class-marked and a signal-read receiver`, async () => {
    const decl = `class C { ${member} }`;
    expect(await effects(decl, `const c = new C(); ${use.replace("VALUE", "c")}`)).toEqual([
      WRITES,
    ]);
    expect(
      await effects(decl, `const [c] = createSignal(new C()); ${use.replace("VALUE", "c()")}`),
    ).toEqual([SIGNAL, GRANT, WRITES]);
  });
}

test("conversions dispatch toString and valueOf by name on unmarked values", async () => {
  const str = `class C { toString() { ${WRITE} return ""; } }`;
  const val = `class C { valueOf() { ${WRITE} return 1; } }`;
  expect(await effects(str, "const s = String(p);")).toEqual([WRITES]);
  expect(await effects(str, "const s = `${p}`;")).toEqual([WRITES]);
  expect(await effects(val, "const s = p + 1;")).toEqual([WRITES]);
  expect(await effects(val, "const s = new C() < 1;")).toEqual([WRITES]);
});

test("engine code given an unmarked value runs its protocols and accessors by name", async () => {
  const val = `class C { valueOf() { ${WRITE} return 1; } }`;
  const then = `class C { then(resolve) { ${WRITE} resolve(1); } }`;
  expect(await effects(val, "const n = Number(p);")).toEqual([WRITES]);
  expect(await effects(val, "const n = Math.max(p, 1);")).toEqual([WRITES]);
  expect(await effects(`class C { set s(v) { ${WRITE} } }`, "Object.assign(p, { s: 1 });")).toEqual(
    [WRITES],
  );
  expect(await effects(then, "await Promise.resolve(p);")).toEqual([WRITES]);
  expect(await effects(then, "await Promise.all([p]);")).toEqual([WRITES]);
  // A member no protocol or accessor names does not run in engine code.
  expect(await effects(`class C { other() { ${WRITE} } }`, "const n = Number(p);")).toEqual([]);
});

test("detached methods and foreign callees reach unmarked values by name", async () => {
  const saver = `class C { save() { ${WRITE} } }`;
  expect(await effects(saver, "const m = p.save; m.call(p);")).toEqual([WRITES]);
  expect(await effects(saver, "first(p);")).toEqual([FIRST, GRANT, WRITES]);
});

// Linked and project-callable analysis

async function linkedRows(
  sources: Readonly<Record<string, string>>,
  freeCallRoots: "reject" | "runtime" = "runtime",
) {
  const normalized = await normalizeProjectModules(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const project: NfProjectEnvelope = {
    files: normalized.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports,
    })),
    exports: projectExportRowsV1(normalized.files),
  };
  const manifest: PartitionManifest = {
    partitionId: "nf",
    projection: "server",
    ownedModules: project.files.map((file) => ({
      modulePath: file.path,
      moduleId: file.module.id,
    })),
    owned: project.files.flatMap((file) =>
      file.module.children.flatMap((declaration) =>
        declarationLocalNames(declaration).map((localName) => ({
          modulePath: file.path,
          localName,
          nodeId: declaration.id,
          cellKind: declaration.kind === "VarDecl" ? ("state" as const) : ("definition" as const),
        })),
      ),
    ),
    entries: [],
    externalPartitions: [],
    partitionDependencyEdges: [],
    environment: [],
  };
  const linked = coldAdmit(project, manifest);
  if (!linked.ok) throw new Error(JSON.stringify(linked.diagnostics));
  const view: NfRecordView = linked.view;
  const modules = view.modules.map((module) =>
    analyzeLinkedModuleFacts(view.project.files.find((file) => file.path === module.path)!.module, {
      modulePath: module.path,
      linkedImports: view.bindings
        .filter(
          (binding) =>
            binding.from.modulePath === module.path &&
            (binding.kind !== "internal-cell" || binding.to.modulePath !== module.path),
        )
        .map((binding) => ({ local: binding.from.localName })),
      freeCallRoots,
    }),
  );
  const result = projectRecordEffectsByUnit({ view, modules, external: [] });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return Object.fromEntries(
    result.value.definitions.map((row) => [
      row.definition.localName,
      row.effective.effects.map(renderEffect),
    ]),
  );
}

const SAVED = "export let saved = 0;\n";
const WRITES_SAVED = "writes module:saved (exact)";

test("a linked class row charges every member to a caller in another module", async () => {
  const caller = (body: string) => `import { Repo } from "./a";\nexport function run() { ${body} }`;
  for (const [declaration, body] of [
    ["export class Repo { save() { saved = 1; } }", "new Repo().save();"],
    ["export class Repo { static save() { saved = 1; } }", "Repo.save();"],
    ["export class Repo { get v() { saved = 1; return 1; } }", "return new Repo().v;"],
    // A static getter runs at the read; a static field's function is the class's code.
    ["export class Repo { static get v() { saved = 1; return 1; } }", "return Repo.v + 1;"],
    ["function save() { saved = 1; }\nexport class Repo { static h = save; }", "Repo.h();"],
    // A member the caller never runs directly still reaches it through the instance.
    [
      "export class Repo { f = () => 1; arm() { this.f = () => { saved = 1; }; } fire() { this.f(); } }",
      "new Repo().fire();",
    ],
  ]) {
    const rows = await linkedRows({ "src/a.tsx": SAVED + declaration, "src/b.tsx": caller(body!) });
    expect(rows.Repo).toEqual([WRITES_SAVED]);
    expect(rows.run).toEqual([WRITES_SAVED]);
  }
});

test("a linked subclass of an imported class reaches the base's members", async () => {
  for (const [base, sub] of [
    ["export class Base { constructor() { saved = 1; } }", "class D extends Base { }"],
    [
      "export class Base { save() { saved = 1; } }",
      "class D extends Base { save() { super.save(); } }",
    ],
    ["export class Base { save() { saved = 1; } }", "export class D extends Base { }"],
  ]) {
    const rows = await linkedRows({
      "src/a.tsx": SAVED + base,
      "src/b.tsx": `import { Base } from "./a";\n${sub}\nexport function run() { new D().save?.(); }`,
    });
    expect(rows.D).toEqual([WRITES_SAVED]);
    expect(rows.run).toEqual([WRITES_SAVED]);
  }
});

test("a static inherited from an imported base reaches the base through the subclass", async () => {
  const base = "export class Base { static save() { saved = 1; } }";
  for (const [sub, prelude, body] of [
    ["class D extends Base {}", "", "D.save();"],
    ["class D extends Base {}", "", "const f = D.save; f();"],
    ["class D extends Base { static x = 1; }", "", "D.save();"],
    ["class D extends Base {}", "const d = new D();", "d.constructor.save();"],
  ]) {
    const rows = await linkedRows({
      "src/a.tsx": SAVED + base,
      "src/b.tsx": `import { Base } from "./a";\n${sub}\n${prelude}\nexport function run() { ${body} }`,
    });
    expect(rows.run).toEqual([WRITES_SAVED]);
  }
});

test("interpreted linked analysis admits class receiver writes and local object writes", async () => {
  const counter =
    "export class Counter { value = 0; increment() { this.value++; return this.value; } }";
  expect(await linkedRows({ "src/a.tsx": counter }, "reject")).toEqual({ Counter: [] });
  expect(
    await linkedRows(
      { "src/a.tsx": "export class P { constructor(x) { this.x = x; } }" },
      "reject",
    ),
  ).toEqual({ P: [] });
  expect(
    await linkedRows(
      {
        "src/a.tsx": `export class HttpError extends Error {
          status;
          constructor(m, status) { super(m); this.name = this.constructor.name; this.status = status; }
          get retryable() { return this.status >= 500; }
        }`,
      },
      "reject",
    ),
  ).toEqual({ HttpError: [] });
  const rows = await linkedRows(
    {
      "src/a.tsx": SAVED + "export class Repo { n = 0; save() { this.n++; saved = 1; } }",
      "src/b.tsx": 'import { Repo } from "./a";\nexport function run() { new Repo().save(); }',
    },
    "reject",
  );
  expect(rows.Repo).toEqual([WRITES_SAVED]);
  expect(rows.run).toEqual([WRITES_SAVED]);
  expect(
    await linkedRows(
      { "src/a.tsx": "export function make() { const o = { n: 0 }; o.n = 1; return o; }" },
      "reject",
    ),
  ).toEqual({ make: [] });
  // HypeDAQ's market engine (#6624): a helper fills a local record by a computed key.
  expect(
    await linkedRows(
      {
        "src/a.tsx": `export function quotes(s: string) {
          const out = {} as Record<string, { price: number }>;
          out[s] = { price: 1 };
          return out;
        }`,
      },
      "reject",
    ),
  ).toEqual({ quotes: [] });
  // A function stored into a local object runs where the object's member is called.
  const stored = await linkedRows(
    {
      "src/a.tsx":
        SAVED +
        "function save() { saved = 1; }\nexport function run(k: string) { const o: Record<string, () => void> = {}; o[k] = save; o.x(); }",
    },
    "reject",
  );
  expect(stored.run).toEqual([WRITES_SAVED]);
});

const DB = 'import { drizzle } from "karst/db";\nimport { task } from "karst/db/schema";\n';
const PERSIST =
  DB +
  'export async function persist(title: string) { "use server"; await drizzle.insert(task).values({ title }); }';

async function projectEnvelope(files: Readonly<Record<string, string>>, root: string) {
  const project = await normalizeProjectModules(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsServerTierSpecifier: () => true },
  );
  const result = analyzeProjectCallables({
    files: project.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports,
      authority: file.imports.some((binding) => binding.specifier === "karst/db")
        ? {
            capabilityImports: [{ local: "drizzle", path: ["db"] }],
            tableImports: [{ local: "task", entity: "task" }],
          }
        : {},
    })),
    roots: [{ modulePath: root, localName: "add" }],
  });
  return result.closures[0]!.envelope.effects.map(renderEffect);
}

test("project callable analysis charges a class a server function reaches", async () => {
  expect(
    await projectEnvelope(
      {
        "app/a.ts":
          DB +
          'class Repo { async save(db) { await db.insert(task).values({ title: "x" }); } }\n' +
          'export async function add() { "use server"; await new Repo().save(drizzle); }',
      },
      "app/a.ts",
    ),
  ).toEqual(["calls app/a.ts#Repo (exact)", "reads db.* (envelope)", "writes db.* (envelope)"]);
  expect(
    await projectEnvelope(
      {
        "app/p.ts": PERSIST,
        "app/a.ts":
          'import { persist } from "./p";\nclass Repo { async save() { await persist("x"); } }\n' +
          'export async function add() { "use server"; await new Repo().save(); }',
      },
      "app/a.ts",
    ),
  ).toEqual([
    "calls app/a.ts#Repo (exact)",
    "calls app/p.ts#persist (exact)",
    "writes task.title (exact)",
  ]);
  expect(
    await projectEnvelope(
      {
        "app/p.ts": PERSIST,
        "app/r.ts":
          'import { persist } from "./p";\nexport class Repo { static async save() { await persist("x"); } }',
        "app/a.ts":
          'import { Repo } from "./r";\nexport async function add() { "use server"; await Repo.save(); }',
      },
      "app/a.ts",
    ),
  ).toEqual([
    "calls app/p.ts#persist (exact)",
    "calls app/r.ts#Repo (exact)",
    "writes task.title (exact)",
  ]);
});

test("an imported class used as data charges the class", async () => {
  const run = (model: string, body: string, extra: Readonly<Record<string, string>> = {}) =>
    projectEnvelope(
      {
        "app/p.ts": PERSIST,
        "app/r.ts": model,
        "app/c.ts": "export function consume(value: unknown) { return value; }",
        "app/a.ts":
          'import { R } from "./r";\nimport { consume } from "./c";\n' +
          `export async function add(x: unknown) { "use server"; ${body} }`,
        ...extra,
      },
      "app/a.ts",
    ).then(
      (envelope) => envelope,
      (error: { code?: string; repair?: unknown; message?: string }) => ({
        code: error.code,
        repair: error.repair,
        message: error.message,
      }),
    );
  const ERROR = 'export class R extends Error { static readonly kind = "http"; }';
  const CALLS_R = ["calls app/r.ts#R (exact)"];
  // A static read is data in any order.
  for (const body of [
    "const e = new R(); return R.kind + e.message;",
    "return R.kind;",
    'return R["kind"];',
  ]) {
    expect(await run(ERROR, body)).toEqual(CALLS_R);
  }
  // Passed on, it goes only where a callee is proven to consume it: `R`'s constructor and
  // `consume`, which returns it, are not.
  const AS_DATA = {
    code: "KST_HELPER_CALL_TARGET_UNRESOLVED",
    repair: { id: "call-project-helper-directly" },
  };
  for (const body of [
    "return new R(R.kind).message;",
    "const k = R.kind; return new R(k).message;",
    "return consume(R.kind);",
  ]) {
    expect(await run(ERROR, body)).toMatchObject(AS_DATA);
  }
  // The refusal names the static read, not the class, and a primitive made from it is data.
  expect(await run(ERROR, "return new R(R.kind).message;")).toMatchObject({
    message: expect.stringContaining(
      "passes 'R.kind', a static of imported 'R', to 'R', which is not shown to only call it",
    ),
  });
  expect(await run(ERROR, "const k = R.kind; return new R(k).message;")).toMatchObject({
    message: expect.stringMatching(/'k', a static of imported 'R'.*such as String\(k\)$/),
  });
  expect(await run(ERROR, "return new R(String(R.kind)).message;")).toEqual(CALLS_R);
  expect(await run(ERROR, "return consume(R);")).toMatchObject({
    message: expect.stringMatching(/passes imported 'R' to 'consume'.*or call 'R' directly$/),
  });
  const PERSIST_R = [
    "calls app/p.ts#persist (exact)",
    "calls app/r.ts#R (exact)",
    "writes task.title (exact)",
  ];
  const persisting = 'import { persist } from "./p";\n';
  // A static getter runs at the read; a static method runs at the call.
  expect(
    await run(
      persisting + 'export class R { static get v() { void persist("x"); return 1; } }',
      "const v = R.v; return v + 1;",
    ),
  ).toEqual(PERSIST_R);
  expect(
    await run(
      persisting + 'export class R { static save() { return persist("x"); } }',
      "return R.save();",
    ),
  ).toEqual(PERSIST_R);
  // A static field's function is the class's code, read, called or passed on.
  const holding =
    persisting + 'function save() { return persist("x"); }\nexport class R { static h = save; }';
  expect(await run(holding, "return R.h();")).toEqual(PERSIST_R);
  expect(await run(holding, "return consume(R.h);")).toMatchObject(AS_DATA);
  // `instanceof` runs no authored code.
  expect(await run(ERROR, "return x instanceof R;")).toEqual([]);
  // The class value itself passed to a callee that may keep it refuses, as an imported function
  // does (project-callable.test.ts): whoever holds it may construct it and run any member.
  expect(await run(ERROR, "return consume(R);")).toMatchObject(AS_DATA);
  const saving = persisting + 'export class R { static save() { return persist("x"); } }';
  expect(await run(saving, "return consume(R);")).toMatchObject(AS_DATA);
  // So does an imported function a static field holds, reached through the class or an instance.
  const holdingImport = persisting + "export class R { static h = persist; }";
  expect(await run(holdingImport, "return R.h();")).toEqual([
    "calls app/r.ts#R (exact)",
    "writes task.title (exact)",
  ]);
  expect(await run(holdingImport, "return consume(new R());")).toEqual([
    "calls app/c.ts#consume (exact)",
    "calls app/r.ts#R (exact)",
    "writes task.title (exact)",
  ]);
});

// Coded refusals

test("class shapes outside the analyzable slice refuse with KST_UNSUPPORTED_SOURCE_FORM", async () => {
  expect(await refusal("class A {}", "const k = A.prototype;")).toMatchObject({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
  });
  expect(await refusal("class A { save() {} }", "const a = new A(); a[p]();")).toMatchObject({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
  });
  expect(await refusal("class A { static n = 1; }", "A.n = 2;")).toEqual({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
    reason: "unsupported-member-write",
  });
  expect(await refusal("class A { static k = 1; } const { k } = A;", "")).toMatchObject({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
  });
});
