/**
 * Grant-derived conservative verdict for directly imported packages.
 * A body the gate cannot read
 * into is bounded by what its module was granted: the foreign callee is
 * recorded, every roster grant is charged at envelope tier, and the reach is
 * published on the signature or as linked module-initialization facts.
 */

import { normalizeProjectModules, parseModuleToProto } from "@karst/nf-transform";
import { classifyProjectSpecifier, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { expect, test } from "vitest";

import {
  analyzeCallableModule,
  analyzeLinkedModuleFacts,
  analyzeModule,
  renderEffect,
  type ForeignImport,
  type GrantDecl,
  type ModuleEffects,
} from "../src/index";

const GRANTS: readonly GrantDecl[] = [{ grant: "dom" }, { grant: "network" }];

/** Foreign = every import that is not a valid in-project relative reference. */
function foreignImportsOf(source: string): ForeignImport[] {
  return parseModuleToProto(source, { catalogRecords: NO_CATALOG_RECORDS_V1 })
    .imports.filter((b) => classifyProjectSpecifier("app/main.tsx", b.specifier) !== "project")
    .map((b) => ({ local: b.local, imported: b.imported, specifier: b.specifier }));
}

async function analyze(
  source: string,
  grants: readonly GrantDecl[] = GRANTS,
): Promise<ModuleEffects> {
  const root = await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
  return analyzeModule(root, {
    foreignImports: foreignImportsOf(source),
    grants,
  });
}

async function analyzeLoad(source: string) {
  return analyzeLinkedModuleFacts(
    await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
    {
      modulePath: "app/main.tsx",
      linkedImports: [],
      foreignImports: foreignImportsOf(source),
      grants: GRANTS,
    },
  );
}

async function analyzeNativeRouterAction(source: string): Promise<ModuleEffects> {
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  return analyzeModule(project.files[0]!.nf, {
    foreignImports: foreignImportsOf(source),
    grants: GRANTS,
  });
}

function rendered(effects: ModuleEffects, name: string): string[] {
  const sig = effects.functions[name];
  if (!sig) throw new Error(`no signature for ${name}`);
  return sig.effects.map(renderEffect).sort();
}

const KOBALTE = `import { Dialog, open } from "@kobalte/core";\n`;

test("an escaping relative import is refused before effects analysis", () => {
  // An import target is a project path, a package or unresolved; an escaping
  // specifier has none, so lowering refuses it and no module can carry it as a foreign import.
  expect(() => foreignImportsOf(`import { open } from "../../outside";`)).toThrow(
    /KST_UNRESOLVED_IMPORT/,
  );
});

test("a call through a foreign import records the callee and charges every grant at envelope tier", async () => {
  const effects = await analyze(`${KOBALTE}function pure() { return open(2); }`);
  expect(rendered(effects, "pure")).toEqual([
    "calls foreign:@kobalte/core#open (envelope)",
    "calls grant:dom (envelope)",
    "calls grant:network (envelope)",
  ]);
});

test("a module with no foreign imports analyzes byte-identically with the options present", async () => {
  const source = `import { CapabilityRoot as ctx } from "effects-test-capability";
function pure() { return ctx.storage.metadata("1"); }
function other() { return pure; }`;
  const root = await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
  const opts = { capabilityImports: [{ local: "ctx", path: [] }] } as const;
  const plain = analyzeModule(root, opts);
  const withOptions = analyzeModule(root, { ...opts, foreignImports: [], grants: GRANTS });
  expect(JSON.stringify(withOptions)).toBe(JSON.stringify(plain));
});

test("a capability import does not promote a sibling foreign import", async () => {
  const root = await normalizeSource(
    `
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
import { open } from "pkg";
async function run() { "use server"; open(); return drizzle.select().from(task); }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const effects = analyzeModule(root, {
    capabilityImports: [{ local: "drizzle", path: ["db"] }],
    tableImports: [{ local: "task", entity: "task" }],
    foreignImports: [{ local: "open", imported: "open", specifier: "pkg" }],
    grants: [],
  });

  expect(rendered(effects, "run")).toEqual([
    "calls foreign:pkg#open (envelope)",
    "reads task (exact)",
  ]);
});

test("member access keeps the foreign taint through to the call", async () => {
  const effects = await analyze(`${KOBALTE}function mem() { return Dialog.Trigger.show(3); }`);
  expect(rendered(effects, "mem")).toEqual([
    "calls foreign:@kobalte/core#Dialog (envelope)",
    "calls grant:dom (envelope)",
    "calls grant:network (envelope)",
  ]);
});

test("a foreign binding escaping into an opaque callee is may-invoked", async () => {
  const effects = await analyze(`${KOBALTE}function e(sink) { sink(open); }`);
  expect(rendered(effects, "e")).toEqual([
    "calls foreign:@kobalte/core#open (envelope)",
    "calls grant:dom (envelope)",
    "calls grant:network (envelope)",
  ]);
});

test("a lexical or top-level declaration shadows the import local", async () => {
  const effects = await analyze(
    `${KOBALTE}function f(open) { return open(1); }\nconst Dialog2 = 1;\nfunction g() { const open = () => 2; return open(); }`,
  );
  expect(rendered(effects, "f")).toEqual([]);
  expect(rendered(effects, "g")).toEqual([]);
});

test("a top-level alias of a foreign import keeps the taint", async () => {
  const effects = await analyze(
    `${KOBALTE}const Trigger = Dialog.Trigger;\nfunction f() { return Trigger(1); }`,
  );
  expect(rendered(effects, "f")).toEqual([
    "calls foreign:@kobalte/core#Dialog (envelope)",
    "calls grant:dom (envelope)",
    "calls grant:network (envelope)",
  ]);
});

test("what a foreign call returns is foreign too — a module-scope client does not launder", async () => {
  const effects = await analyze(
    `import { createClient } from "pkg";
const client = createClient("url");
function f() { return client.get(1); }
function g() { const c = createClient("x"); return c; }
function h() { const c = g(); return c.query(); }`,
  );
  const reach = (name: string) => [
    `calls foreign:pkg#${name} (envelope)`,
    "calls grant:dom (envelope)",
    "calls grant:network (envelope)",
  ];
  expect(rendered(effects, "f")).toEqual(reach("createClient"));
  expect(rendered(effects, "g")).toEqual(reach("createClient"));
  expect(rendered(effects, "h")).toEqual(reach("createClient"));
});

test("iterating a foreign value reaches foreign code", async () => {
  const effects = await analyze(
    `import { items } from "pkg";\nfunction it() { let n = 0; for (const x of items) { n = n + 1; } return n; }`,
  );
  expect(rendered(effects, "it")).toEqual([
    "calls foreign:pkg#items (envelope)",
    "calls grant:dom (envelope)",
    "calls grant:network (envelope)",
  ]);
});

test("reading a property of a foreign value is a reach (getters and proxy traps run foreign code)", async () => {
  const effects = await analyze(
    `import { LIMITS, Dialog } from "pkg";
function rd() { const m = LIMITS.max; return 1; }
function ix(k) { const m = Dialog[k]; return 1; }`,
  );
  expect(rendered(effects, "rd")).toEqual([
    "calls foreign:pkg#LIMITS (envelope)",
    "calls grant:dom (envelope)",
    "calls grant:network (envelope)",
  ]);
  expect(rendered(effects, "ix")).toEqual([
    "calls foreign:pkg#Dialog (envelope)",
    "calls grant:dom (envelope)",
    "calls grant:network (envelope)",
  ]);
});

test("awaiting a foreign value is a reach (a thenable's then runs)", async () => {
  // `await` is admitted only on the server residue lane, hence the marker.
  const effects = await analyze(`import { ready } from "pkg";
async function w(a: string) {
  "use server";
  const r = await ready;
  return 1;
}`);
  expect(rendered(effects, "w")).toEqual([
    "calls foreign:pkg#ready (envelope)",
    "calls grant:dom (envelope)",
    "calls grant:network (envelope)",
  ]);
});

test("coercing a container that holds a foreign value is a reach ({ toString: open } + '', `${[open]}`)", async () => {
  const effects = await analyze(
    `${KOBALTE}function ob() { const o = { toString: open }; return o + ""; }
function ar() { const a = [open]; return \`\${a}\`; }`,
  );
  const reach = [
    "calls foreign:@kobalte/core#open (envelope)",
    "calls grant:dom (envelope)",
    "calls grant:network (envelope)",
  ];
  expect(rendered(effects, "ob")).toEqual(reach);
  expect(rendered(effects, "ar")).toEqual(reach);
});

test("assigning to a member of a foreign value refuses coded (no heap model), never silently", async () => {
  await expect(analyze(`${KOBALTE}function w() { Dialog.open = 1; }`)).rejects.toMatchObject({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
  });
});

test("an unstated roster fails closed: foreign reach is charged with grant:* (everything)", async () => {
  const root = await normalizeSource(`${KOBALTE}function pure() { return open(2); }`, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const effects = analyzeModule(root, {
    foreignImports: [{ local: "open", imported: "open", specifier: "@kobalte/core" }],
  });
  expect(rendered(effects, "pure")).toEqual([
    "calls foreign:@kobalte/core#open (envelope)",
    "calls grant:* (envelope)",
  ]);
});

test("an empty grant roster still records the foreign reach", async () => {
  const effects = await analyze(`${KOBALTE}function pure() { return open(2); }`, []);
  expect(rendered(effects, "pure")).toEqual(["calls foreign:@kobalte/core#open (envelope)"]);
});

test("foreign code reached at module load is published in linked initializer facts", async () => {
  const effects = await analyzeLoad(
    `import { createClient, VERSION, Dialog, init } from "pkg";
const n = +VERSION;
const unused = createClient("url");
const T = Dialog.Trigger;
init();
function f() { return 1; }`,
  );
  expect(effects.directFunctions.f!.effects.map(renderEffect)).toEqual([]);
  expect(effects.moduleInitDirect.map(renderEffect).sort()).toEqual([
    "calls foreign:pkg#Dialog (envelope)",
    "calls foreign:pkg#VERSION (envelope)",
    "calls foreign:pkg#createClient (envelope)",
    "calls foreign:pkg#init (envelope)",
    "calls grant:dom (envelope)",
    "calls grant:network (envelope)",
  ]);
});

test("a foreign call inside a dormant function does not charge module initialization", async () => {
  const effects = await analyzeLoad(`${KOBALTE}const k = 1;\nfunction f() { return open(k); }`);
  expect(effects.moduleInitDirect).toEqual([]);
});

test("the import-roster input contract: unique and disjoint locals, no '#' in a foreign imported name", async () => {
  const root = await normalizeSource(`function f() { return 1; }`, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  expect(() =>
    analyzeModule(root, {
      capabilityImports: [
        { local: "DB", path: ["db"] },
        { local: "DB", path: ["storage"] },
      ],
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_DUPLICATE_IMPORT_LOCAL",
      message: expect.stringMatching(/duplicate capability import local "DB"/),
      meta: { name: "DB" },
    }),
  );
  expect(() =>
    analyzeModule(root, {
      capabilityImports: [{ local: "DB", path: ["db"] }],
      foreignImports: [{ local: "DB", imported: "DB", specifier: "pkg" }],
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_DUPLICATE_IMPORT_LOCAL",
      message: expect.stringMatching(/import local "DB" is both capability and foreign/),
      meta: { name: "DB" },
    }),
  );
  expect(() =>
    analyzeModule(root, {
      foreignImports: [
        { local: "a", imported: "a", specifier: "p" },
        { local: "a", imported: "b", specifier: "q" },
      ],
    }),
  ).toThrow(/duplicate foreign import local "a"/);
  expect(() =>
    analyzeModule(root, {
      foreignImports: [{ local: "a", imported: "a#b", specifier: "p" }],
    }),
  ).toThrow(/imported name "a#b"/);
});

test("a foreign value stored in a module `let` is never silently plain (discard contract)", async () => {
  const source = `${KOBALTE}let cur = open;\nfunction f() { return cur(1); }`;
  // Ordinary analysis leaves the reader without a signature (an impact gap);
  // linked analysis refuses with the module-state repair.
  expect((await analyze(source)).functions.f).toBeUndefined();
  await expect(analyzeLoad(source)).rejects.toMatchObject({
    code: "KST_VALUE_HELD_IN_MODULE_STATE",
    repair: {
      id: "keep-value-out-of-module-state",
      params: expect.objectContaining({ cell: "cur" }),
    },
  });
});

// ---------------------------------------------------------------------------
// Callable-entry analysis (transition computes)
// ---------------------------------------------------------------------------

test("a callable entry reaching a foreign local charges the reach instead of refusing KST_AMBIENT_AUTHORITY_FORBIDDEN", async () => {
  // A transition compute is analyzed as a final-expression callable module, so
  // the owning file's import locals arrive as FREE names. Without the foreign
  // roster a free call root refuses KST_AMBIENT_AUTHORITY_FORBIDDEN ("never silently plain"); on
  // a Solid-vehicle project a compute may reach a package, and the
  // honest answer is the same envelope-tier reach every other body gets.
  const root = await normalizeSource(`(payload) => twMerge(payload.cls)`, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const foreignImports: readonly ForeignImport[] = [
    { local: "twMerge", imported: "twMerge", specifier: "tailwind-merge" },
  ];
  expect(() => analyzeCallableModule(root, { name: "action:0", bindings: {} })).toThrow(
    /KST_AMBIENT_AUTHORITY_FORBIDDEN/,
  );
  const sig = analyzeCallableModule(root, {
    name: "action:0",
    bindings: {},
    foreignImports,
    grants: GRANTS,
  });
  expect(sig.effects.map(renderEffect).sort()).toEqual([
    "calls foreign:tailwind-merge#twMerge (envelope)",
    "calls grant:dom (envelope)",
    "calls grant:network (envelope)",
  ]);
});

test("a callable entry with an empty foreign roster is byte-identical to no roster", async () => {
  const root = await normalizeSource(`(payload) => setFlag(payload.ok)`, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const bindings = { setFlag: { kind: "writes", subject: "node:flag" } } as const;
  const plain = analyzeCallableModule(root, { name: "action:0", bindings });
  const withRoster = analyzeCallableModule(root, {
    name: "action:0",
    bindings,
    foreignImports: [],
    grants: GRANTS,
  });
  expect(JSON.stringify(withRoster)).toBe(JSON.stringify(plain));
});

test.each(["Button", "Dialog"])(
  "a ComponentDecl body that renders imported %s is charged",
  async (tag) => {
    const effects = await analyze(
      `import { ${tag} } from "karst/catalog";\n` +
        `export function App(props: {}) { return <${tag}>Save</${tag}>; }\n` +
        `function view() { return 1; }\n`,
    );
    expect(Object.keys(effects.functions).sort()).toEqual(["App", "view"]);
    expect(rendered(effects, "App")).toEqual([
      `calls foreign:karst/catalog#${tag} (envelope)`,
      "calls grant:dom (envelope)",
      "calls grant:network (envelope)",
    ]);
  },
);

test("a ComponentDecl handler arrow that forwards its delivered argument to an action analyzes", async () => {
  // v0.1 reference TodoRow: `onCommit={(title) => rename(props.todo.id, title)}`
  // with `rename = routerAction(renameTodo)`. The arrow is a platform handler, not an
  // opaque escaped callback — title is delivered event data, not UNKNOWN_ARG.
  const effects = await analyzeNativeRouterAction(`
import { action as routerAction } from "@solidjs/router";
export async function renameTodo(id: string, title: string): Promise<string> {
  "use server";
  return id + title;
}
export function TodoRow(props: { id: string }) {
  const rename = routerAction(renameTodo);
  return <Input onCommit={(title: string) => rename(props.id, title)} />;
}
function view() { return 1; }
`);
  expect(Object.keys(effects.functions).sort()).toEqual(["TodoRow", "renameTodo", "view"]);
  expect(rendered(effects, "TodoRow")).toEqual([
    "calls foreign:@solidjs/router#action (envelope)",
    "calls grant:dom (envelope)",
    "calls grant:network (envelope)",
  ]);
  expect(rendered(effects, "view")).toEqual([]);
});

test("the same handler arrow still charges a foreign tag on the ComponentDecl", async () => {
  const effects = await analyzeNativeRouterAction(
    `import { action as routerAction } from "@solidjs/router";\n` +
      `import { Root as Input } from "@kobalte/core/text-field";\n` +
      `export async function renameTodo(id: string, title: string): Promise<string> {\n` +
      `  "use server";\n` +
      `  return id + title;\n` +
      `}\n` +
      `export function TodoRow(props: { id: string }) {\n` +
      `  const rename = routerAction(renameTodo);\n` +
      `  return <Input onChange={(title: string) => rename(props.id, title)} />;\n` +
      `}\n` +
      `function view() { return 1; }\n`,
  );
  expect(rendered(effects, "TodoRow").sort()).toEqual(
    [
      "calls foreign:@kobalte/core/text-field#Root (envelope)",
      "calls foreign:@solidjs/router#action (envelope)",
      "calls grant:dom (envelope)",
      "calls grant:network (envelope)",
    ].sort(),
  );
});

test("a handler arrow that calls a foreign-reaching helper still charges the ComponentDecl", async () => {
  const effects = await analyze(
    `${KOBALTE}function go(title: string) { return open(title); }\n` +
      `export function App(props: {}) { return <Button onTap={(title: string) => go(title)} />; }\n` +
      `function view() { return 1; }\n`,
  );
  expect(rendered(effects, "App")).toEqual([
    "calls foreign:@kobalte/core#open (envelope)",
    "calls grant:dom (envelope)",
    "calls grant:network (envelope)",
  ]);
});

test("an authored object that reuses $element does not buy handler treatment", async () => {
  // `$element` is a runtime descriptor key and an ordinary ObjectLit field.
  // Forging it must not escape nested fns as PLAIN-arg handlers.
  await expect(
    analyze(`
export function factory() {
  return { $element: 1, handler: (x) => unknown(x) };
}
function view() { return 1; }
`),
  ).rejects.toMatchObject({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
    message: expect.stringMatching(/unknown future callback argument escaped/),
  });
});

test("an import local shadows a same-named injected binding, as module scope requires", async () => {
  // `lookupForeign` runs before `lookupBinding`. That is file-scope lexical: the
  // import statement binds the name, and the injected bindings only classify the
  // names still free after it. A transition bind of the same name is dropped, not
  // merged — merging would report an authority the running module does not have.
  const root = await normalizeSource(`(payload) => act(payload.id)`, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const sig = analyzeCallableModule(root, {
    name: "action:0",
    bindings: { act: { kind: "calls", subject: "grant:timer" } },
    foreignImports: [{ local: "act", imported: "run", specifier: "some-pkg" }],
    grants: [{ grant: "dom" }],
  });
  expect(sig.effects.map(renderEffect).sort()).toEqual([
    "calls foreign:some-pkg#run (envelope)",
    "calls grant:dom (envelope)",
  ]);
});

test("a server callable passing plain data to a package function gains only the foreign reach and the tier grant", async () => {
  // A catalog helper (`karst/catalog/logic`) is foreign code to the gate, granted the open tier
  // (`grant:*`). A capability's result is data: passing it adds the same two edges. The
  // capability itself escapes and widens to its envelope.
  const root = await normalizeSource(
    `
import { currentUser } from "karst/auth";
import { find } from "karst/db";
import { filterBarWhere } from "karst/catalog/logic";
async function base() { "use server"; currentUser(); return find({ collection: "users" }); }
async function plain(filters) { "use server"; currentUser(); return find({ collection: "users", where: filterBarWhere(filters) }); }
async function results() { "use server"; filterBarWhere(currentUser()); return filterBarWhere(await find({ collection: "users" })); }
async function capability() { "use server"; currentUser(); filterBarWhere(find); return find({ collection: "users" }); }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const effects = analyzeModule(root, {
    capabilityImports: [{ local: "currentUser", path: ["me"] }],
    collectionOperationImports: [{ local: "find", operation: "find" }],
    collections: [
      { stmt: "entity", name: "users", fields: { name: { type: { kind: "string" } } } },
    ],
    foreignImports: [
      { local: "filterBarWhere", imported: "filterBarWhere", specifier: "karst/catalog/logic" },
    ],
    grants: [{ grant: "*" }],
  });
  const reach = [
    "calls foreign:karst/catalog/logic#filterBarWhere (envelope)",
    "calls grant:* (envelope)",
  ];
  expect(rendered(effects, "base")).toEqual(["calls me (exact)", "reads users (exact)"]);
  const withReach = [...reach, ...rendered(effects, "base")].sort();
  expect(rendered(effects, "plain")).toEqual(withReach);
  expect(rendered(effects, "results")).toEqual(withReach);
  expect(rendered(effects, "capability")).toEqual(
    [...withReach, "reads db.* (envelope)", "writes db.* (envelope)"].sort(),
  );
});
