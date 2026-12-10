import { normalizeProjectModules } from "@karst/nf-transform";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import {
  admittedCallableOccurrencesForModule,
  deriveRetainedCallableFacts,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import {
  analyzeLinkedModuleFacts,
  analyzeModule,
  analyzeProjectCallables,
  renderEffect,
} from "../src/index";

describe("project callable closure", () => {
  it("excludes inert client route construction while retaining the exact server helper closure", async () => {
    const source = [
      'import { defineRoutes as makeRoutes } from "@solidjs/router";',
      'function helper() { return "server"; }',
      'export async function load() { "use server"; return helper(); }',
      "export function App() { return <main />; }",
      'export const routes = makeRoutes([{ path: "/", component: App }]);',
      "",
    ].join("\n");
    const module = await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
    const result = analyzeProjectCallables({
      files: [
        {
          path: "app/main.tsx",
          module,
          imports: [
            { local: "makeRoutes", imported: "defineRoutes", specifier: "@solidjs/router" },
          ],
          authority: {
            foreignImports: [
              {
                local: "makeRoutes",
                imported: "defineRoutes",
                specifier: "@solidjs/router",
              },
            ],
            grants: [],
          },
        },
      ],
      roots: [{ modulePath: "app/main.tsx", localName: "load" }],
    });

    expect(result.closures).toHaveLength(1);
    expect(result.closures[0]!.reachedDeclarations.map((row) => row.localName)).toEqual([
      "load",
      "helper",
    ]);
    expect(result.closures[0]!.capabilityImports).toEqual([]);
    expect(result.closures[0]!.effects).toEqual({
      direct: ["calls app/main.tsx#helper (exact)"],
      transitive: [],
    });
  });

  describe("a module-scope function value on the way to a declaration", () => {
    const closureOf = async (declarations: string, run: string, localName = "run") => {
      const module = await normalizeSource(
        [
          'import { Storage } from "karst/storage";',
          'export async function act() { "use server"; return Storage.grantUpload("x"); }',
          declarations,
          `export async function run() { "use server"; ${run} }`,
          "",
        ].join("\n"),
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      );
      return analyzeProjectCallables({
        files: [
          {
            path: "app/main.ts",
            module,
            imports: [],
            authority: { capabilityImports: [{ local: "Storage", path: ["storage"] }] },
          },
        ],
        roots: [{ modulePath: "app/main.ts", localName }],
      }).closures[0]!;
    };
    /** The closure's effects, without the row of the declared helper the reference form adds. */
    const effectsOf = (closure: Awaited<ReturnType<typeof closureOf>>) =>
      [...closure.effects.direct, ...closure.effects.transitive]
        .filter((effect) => !effect.includes("#helper"))
        .sort();
    const REFERENCE = "function helper() { return act(); }";

    it.each([
      ["const arrow", "const helper = () => act();"],
      ["const function expression", "const helper = function () { return act(); };"],
      [
        "arrow nested in a const arrow",
        "const helper = () => { const inner = () => act(); return inner(); };",
      ],
      ["const arrow to const arrow", "const inner = () => act();\nconst helper = () => inner();"],
      [
        "const arrow declared after its caller",
        "const helper = () => later();\nconst later = () => act();",
      ],
      [
        "declaration to const arrow",
        "const inner = () => act();\nfunction helper() { return inner(); }",
      ],
      ["alias of a const arrow", "const inner = () => act();\nconst helper = inner;"],
      ["a map callback", 'const helper = () => ["a"].map(() => act());'],
      [
        "a function record's field",
        "const box = { h: () => act() };\nconst helper = () => box.h();",
      ],
      [
        "a nested function record's field",
        "const box = { n: 1, inner: { h: function () { return act(); } } };\nconst helper = () => box.inner.h();",
      ],
      [
        "a function record's method",
        "const box = { h() { return act(); } };\nconst helper = () => box.h();",
      ],
      [
        "a function record's async method",
        "const box = { async h() { return act(); } };\nconst helper = () => box.h();",
      ],
      [
        "a function record's method calling another through this",
        "const box = { h() { return this.g(); }, g() { return act(); } };\nconst helper = () => box.h();",
      ],
      [
        "a nested function record's method calling an arrow through this",
        "const box = { inner: { h() { return this.g(); }, g: () => act() } };\nconst helper = () => box.inner.h();",
      ],
    ])("charges the reached call of %s as the declaration form does", async (_form, helper) => {
      const closure = await closureOf(helper, "return helper();");
      const reference = await closureOf(REFERENCE, "return helper();");
      expect(effectsOf(closure)).toEqual(effectsOf(reference));
      expect(effectsOf(closure)).toContain("calls storage.grantUpload (exact)");
      expect(closure.capabilityImports).toEqual(reference.capabilityImports);
    });

    it.each([
      ["defined and never called", "const helper = () => act();", 'return "ok";'],
      [
        "held and never called",
        "const helper = () => act();",
        "const held = helper; return typeof held;",
      ],
      [
        "called only by another export",
        'const helper = () => act();\nexport async function other() { "use server"; return helper(); }',
        'return "ok";',
      ],
    ])("adds nothing for an arrow %s, as for a declaration", async (_form, helper, run) => {
      const closure = await closureOf(helper, run);
      const reference = await closureOf(
        helper.replace("const helper = () => act();", REFERENCE),
        run,
      );
      expect(effectsOf(closure)).toEqual([]);
      expect(effectsOf(reference)).toEqual([]);
      expect(closure.capabilityImports).toEqual([]);
    });

    it.each([
      ["a reached arrow", "const helper = () => task;", "return helper();", ["task"]],
      ["an unreached arrow", "const helper = () => task;", 'return "ok";', []],
    ])("rosters a table import read by %s", async (_form, helper, run, locals) => {
      const module = await normalizeSource(
        [
          'import { task } from "./schema";',
          helper,
          `export async function run() { "use server"; ${run} }`,
          "",
        ].join("\n"),
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      );
      const closure = analyzeProjectCallables({
        files: [
          {
            path: "app/main.ts",
            module,
            imports: [],
            authority: { tableImports: [{ local: "task", entity: "task" }] },
          },
        ],
        roots: [{ modulePath: "app/main.ts", localName: "run" }],
      }).closures[0]!;
      expect(closure.tableImports.map((row) => row.local)).toEqual(locals);
    });

    it.each([
      ["a wrapped callback", "function wrap(f) { return f; }\nconst held = wrap(() => act());"],
      ["a factory's closure", "function make() { return () => act(); }\nconst held = make();"],
      ["a bound declaration", "const held = act.bind(null);"],
    ])("charges %s made at module load to a body that reads it", async (_form, helper) => {
      expect(effectsOf(await closureOf(helper, "return held();"))).toContain(
        "calls storage.grantUpload (exact)",
      );
      const unread = await closureOf(helper, 'return "ok";');
      expect(effectsOf(unread)).toEqual([]);
      expect(unread.capabilityImports).toEqual([]);
    });

    it("charges a load-time value to its reader, not its neighbour's", async () => {
      const closure = await closureOf(
        [
          "function wrap(f) { return f; }",
          'export async function other() { "use server"; return Storage.metadata({ ref: "x" }); }',
          "const held = wrap(() => act());",
          "const neighbour = wrap(() => other());",
        ].join("\n"),
        "return held();",
      );
      expect(effectsOf(closure)).toContain("calls storage.grantUpload (exact)");
      expect(effectsOf(closure).join()).not.toContain("#other");
    });

    it("charges a callback's own effect through a const arrow as through a function", async () => {
      const run = 'return wrap(() => Storage.grantUpload("x"));';
      const closure = await closureOf("const wrap = (f) => f();", run);
      const reference = await closureOf("function wrap(f) { return f(); }", run);
      expect(effectsOf(closure).filter((effect) => !effect.includes("#wrap"))).toEqual(
        effectsOf(reference).filter((effect) => !effect.includes("#wrap")),
      );
      expect(effectsOf(closure)).toContain("calls storage.grantUpload (exact)");
    });

    it("adds nothing for a function record no body reads", async () => {
      const closure = await closureOf("const box = { h: () => act() };", 'return "ok";');
      expect(effectsOf(closure)).toEqual([]);
      expect(closure.capabilityImports).toEqual([]);
    });

    it.each([
      ["arrow field", "h: () => { count += 1; }"],
      ["method", "h() { count += 1; }"],
    ])("charges a function record %s's module-cell write to its reader", async (_form, field) => {
      const closure = await closureOf(
        `let count = 0;\nconst box = { ${field} };`,
        "return box.h();",
      );
      expect(effectsOf(closure)).toContain("writes module:count (exact)");
    });

    // A foreign callee may call a method with any receiver it holds; the record's own fields
    // escaped with it, so `this.g` reaches what they hold.
    it("charges a function record whose method a foreign call receives", async () => {
      const module = await normalizeSource(
        [
          'import { first } from "pkg";',
          'import { Storage } from "karst/storage";',
          'export async function act() { "use server"; return Storage.grantUpload("x"); }',
          "const box = { h() { return this.g(); }, g() { return act(); } };",
          'export async function run() { "use server"; return first(box); }',
          "",
        ].join("\n"),
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      );
      const first = { local: "first", imported: "first", specifier: "pkg" };
      const closure = analyzeProjectCallables({
        files: [
          {
            path: "app/main.ts",
            module,
            imports: [first],
            authority: {
              capabilityImports: [{ local: "Storage", path: ["storage"] }],
              foreignImports: [first],
            },
          },
        ],
        roots: [{ modulePath: "app/main.ts", localName: "run" }],
      }).closures[0]!;
      expect(effectsOf(closure)).toContain("calls storage.grantUpload (exact)");
    });

    // An escaped record's methods run with the record as `this` (#1372 cause 2).
    it.each([
      ["a returned record", "return { n: 1, get() { act(); return this.n; } };"],
      [
        "String",
        "const o = { n: 1, toString() { act(); return String(this.n); } }; return String(o);",
      ],
      [
        "join",
        "const o = { n: 1, toString() { act(); return String(this.n); } }; return [o].join();",
      ],
      [
        "toJSON",
        "const o = { n: 1, toJSON() { act(); return this.n; } }; return JSON.stringify(o);",
      ],
      [
        "Object.keys",
        "const o = { n: 1, get() { act(); return this.n; } }; return Object.keys(o);",
      ],
      [
        "a computed-key method",
        'const k = "g"; const o = { n: 1, [k]() { act(); return this.n + 1; } }; return o;',
      ],
      ["a capability read from this", "return { run: act, m() { return this.run(); } };"],
      [
        "a capability written to this, then called",
        "const q = { a: act }; return { k: () => 1, arm() { this.k = q.a; }, fire() { return this.k(); } };",
      ],
      // The holder can replace `k`, so `this.k(q.a)` hands it `q.a`; no field holds `act`.
      [
        "a capability passed to a function read from this",
        "const q = { a: act }; return { k: (f) => 1, m() { return this.k(q.a); } };",
      ],
    ])("charges an escaped record's method in %s", async (_form, run) => {
      expect(effectsOf(await closureOf("", run))).toContain("calls storage.grantUpload (exact)");
    });

    it("charges nothing when the method's function is not read from this", async () => {
      const run = "const q = { a: act }; const k = (f) => 1; return { k, m() { return k(q.a); } };";
      expect(effectsOf(await closureOf("", run))).toEqual([]);
    });

    // The binding holds only for a call through a record that code the analysis cannot read
    // holds. Such a holder may call a method that escapes alone with any receiver, so that
    // method's `this` stays unknown until opaque callbacks receive unmodelled data; a computed
    // member read through `this` is such a method. The realm's stream holds its source as an
    // ordinary object, which a later closure may change, so the source binds nothing.
    it.each([
      [
        "read after a stream ran its start",
        "const src = { k: (f) => 1, start(c) { this.n = 1; }, pull(c) { return this.k(q.a); } };\n" +
          "new ReadableStream(src);\nreturn first(src.pull);",
      ],
      [
        "read from where its start stored this",
        "const box = { x: null };\n" +
          "const src = { k: (f) => 1, start(c) { box.x = this; }, pull(c) { return this.k(q.a); } };\n" +
          "new ReadableStream(src);\nreturn first(box.x.pull);",
      ],
      [
        "returned by a computed member read",
        'const k = "g"; const o = { n: 1, [k]() { return this.n; } }; return o;',
      ],
      [
        "of a stream source a package callback rewrites",
        "const src = { k: (f) => 1, pull(c) { return this.k(q.a); } };\n" +
          "const s = new ReadableStream(src);\nfirst(() => { src.k = second; });\nreturn new Response(s);",
      ],
      [
        "of a stream source a returned closure rewrites",
        "const src = { k: (f) => 1, pull(c) { return this.k(q.a); } };\n" +
          "const s = new ReadableStream(src);\nreturn [s, () => { src.k = (f) => f(); }];",
      ],
      [
        "of a stream source a returned closure rewrites with its argument",
        "const src = { k: (f) => 1, pull(c) { return this.k(q.a); } };\n" +
          "const s = new ReadableStream(src);\nreturn [s, (g) => { src.k = g; }];",
      ],
    ])("refuses a record method %s", async (_form, run) => {
      const module = await normalizeSource(
        [
          'import { first, second } from "octokit";',
          'import { Storage } from "karst/storage";',
          'export async function act() { "use server"; return Storage.grantUpload("x"); }',
          "const q = { a: act };",
          `export async function run() { "use server"; ${run} }`,
          "",
        ].join("\n"),
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      );
      const first = { local: "first", imported: "first", specifier: "octokit" };
      const second = { local: "second", imported: "second", specifier: "octokit" };
      expect(() =>
        analyzeProjectCallables({
          files: [
            {
              path: "app/main.ts",
              module,
              imports: [first, second],
              authority: {
                capabilityImports: [{ local: "Storage", path: ["storage"] }],
                foreignImports: [first, second],
                plainGlobals: new Set(["ReadableStream", "Response"]),
              },
            },
          ],
          roots: [{ modulePath: "app/main.ts", localName: "run" }],
        }),
      ).toThrow(expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }));
    });

    it("charges a reached arrow's module-cell write", async () => {
      const closure = await closureOf(
        "let count = 0;\nconst helper = () => { count += 1; };",
        "return helper();",
      );
      expect(effectsOf(closure)).toContain("writes module:count (exact)");
    });

    it.each([
      [
        "module-scope",
        'const held = async () => { "use server"; return act(); };',
        "return held();",
      ],
      ["local", "", 'const held = async () => { "use server"; return act(); }; return held();'],
    ])("charges a %s use-server const when called", async (_form, helper, run) => {
      expect(effectsOf(await closureOf(helper, run))).toContain(
        "calls storage.grantUpload (exact)",
      );
    });

    it("charges an arrow only to the declarations that reach it", async () => {
      const closure = await closureOf(
        "const reached = () => 1;\nconst other = () => act();",
        "return reached();",
      );
      expect(effectsOf(closure)).toEqual([]);
      expect(closure.capabilityImports).toEqual([]);
    });
  });

  it("does not omit a route descriptor read by retained server code", async () => {
    const module = await normalizeSource(
      [
        'import { defineRoutes } from "@solidjs/router";',
        "export function App() { return <main />; }",
        'export const routes = defineRoutes([{ path: "/", component: App }]);',
        'export async function inspect() { "use server"; return routes; }',
        "",
      ].join("\n"),
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );

    expect(() =>
      analyzeProjectCallables({
        files: [
          {
            path: "app/main.tsx",
            module,
            imports: [
              {
                local: "defineRoutes",
                imported: "defineRoutes",
                specifier: "@solidjs/router",
              },
            ],
            authority: {
              foreignImports: [
                {
                  local: "defineRoutes",
                  imported: "defineRoutes",
                  specifier: "@solidjs/router",
                },
              ],
              grants: [],
            },
          },
        ],
        roots: [{ modulePath: "app/main.tsx", localName: "inspect" }],
      }),
    ).toThrow(expect.objectContaining({ code: "KST_AMBIENT_AUTHORITY_FORBIDDEN" }));
  });

  it("derives exact compiled Drizzle effects and project-helper reach from canonical NF", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/persist.ts",
          source: [
            'import { drizzle } from "karst/db";',
            'import { task } from "karst/db/schema";',
            "export async function persist(title: string): Promise<boolean> {",
            '  "use server";',
            "  await drizzle.insert(task).values({ title });",
            "  return true;",
            "}",
            "",
          ].join("\n"),
        },
        {
          path: "app/operations.ts",
          source: [
            'import { persist } from "./persist";',
            "export async function addTask(title: string): Promise<boolean> {",
            '  "use server";',
            "  return await persist(title);",
            "}",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsServerTierSpecifier: () => true },
    );
    const result = analyzeProjectCallables({
      files: project.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
        authority:
          file.path === "app/persist.ts"
            ? {
                capabilityImports: [{ local: "drizzle", path: ["db"] }],
                tableImports: [{ local: "task", entity: "task" }],
              }
            : {},
      })),
      roots: [{ modulePath: "app/operations.ts", localName: "addTask" }],
    });

    expect(result.closures).toHaveLength(1);
    const closure = result.closures[0]!;
    expect(closure.runtimeIdentity).toBe("app/operations.ts#addTask");
    expect(closure.effects.direct).toEqual(["calls app/persist.ts#persist (exact)"]);
    expect(closure.effects.transitive).toEqual(["writes task.title (exact)"]);
    expect(
      closure.envelope.effects.map((effect) => `${effect.kind}:${effect.subject}:${effect.tier}`),
    ).toEqual(["calls:app/persist.ts#persist:exact", "writes:task.title:exact"]);
    expect(closure.reachedDeclarations.map((row) => `${row.modulePath}#${row.localName}`)).toEqual([
      "app/operations.ts#addTask",
      "app/persist.ts#persist",
    ]);
    expect(closure.capabilityImports).toEqual([{ local: "drizzle", path: ["db"] }]);
    expect(closure.tableImports).toEqual([{ local: "task", entity: "task" }]);
  });

  // An imported function record is a value of its module: a reader is charged its row.
  // A record's methods run with data from any caller, which may be callback data: a method may
  // pass a parameter on only where the callee is proven to consume it (`persist` keeps it).
  it.each([
    ["(title: string) => persist(String(title))", undefined],
    ["(title: string) => persist(title)", "passes callback data to 'persist'"],
  ])("charges a call through an imported function record %s", async (save, refused) => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/persist.ts",
          source: [
            'import { drizzle } from "karst/db";',
            'import { task } from "karst/db/schema";',
            "export async function persist(title: string): Promise<boolean> {",
            '  "use server";',
            "  await drizzle.insert(task).values({ title });",
            "  return true;",
            "}",
            `export const box = { save: ${save} };`,
            "",
          ].join("\n"),
        },
        {
          path: "app/operations.ts",
          source: [
            'import { box } from "./persist";',
            "export async function addTask(title: string): Promise<boolean> {",
            '  "use server";',
            "  return await box.save(title);",
            "}",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsServerTierSpecifier: () => true },
    );
    const analyze = () =>
      analyzeProjectCallables({
        files: project.files.map((file) => ({
          path: file.path,
          module: file.nf,
          imports: file.imports,
          authority:
            file.path === "app/persist.ts"
              ? {
                  capabilityImports: [{ local: "drizzle", path: ["db"] }],
                  tableImports: [{ local: "task", entity: "task" }],
                }
              : {},
        })),
        roots: [{ modulePath: "app/operations.ts", localName: "addTask" }],
      });
    if (refused !== undefined) {
      expect(analyze).toThrow(refused);
      return;
    }
    const closure = analyze().closures[0]!;
    expect(closure.effects).toEqual({
      direct: ["calls app/persist.ts#box (exact)"],
      transitive: ["calls app/persist.ts#persist (exact)", "writes task.title (exact)"],
    });
    expect(closure.capabilityImports).toEqual([{ local: "drizzle", path: ["db"] }]);
  });

  it("follows an exact imported helper alias and retains its database effects", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/persist.ts",
          source: [
            'import { drizzle } from "karst/db";',
            'import { task } from "karst/db/schema";',
            "export async function persist(title: string): Promise<boolean> {",
            '  "use server";',
            "  await drizzle.insert(task).values({ title });",
            "  return true;",
            "}",
            "",
          ].join("\n"),
        },
        {
          path: "app/operations.ts",
          source: [
            'import { persist } from "./persist";',
            "const write = persist;",
            "export async function addTask(title: string): Promise<boolean> {",
            '  "use server";',
            "  return await write(title);",
            "}",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsServerTierSpecifier: () => true },
    );
    const result = analyzeProjectCallables({
      files: project.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
        authority:
          file.path === "app/persist.ts"
            ? {
                capabilityImports: [{ local: "drizzle", path: ["db"] }],
                tableImports: [{ local: "task", entity: "task" }],
              }
            : {},
      })),
      roots: [{ modulePath: "app/operations.ts", localName: "addTask" }],
    });

    expect(result.closures[0]!.effects).toEqual({
      direct: ["calls app/persist.ts#persist (exact)"],
      transitive: ["writes task.title (exact)"],
    });
    expect(
      result.closures[0]!.envelope.effects.map(
        (effect) => `${effect.kind}:${effect.subject}:${effect.tier}`,
      ),
    ).toEqual(["calls:app/persist.ts#persist:exact", "writes:task.title:exact"]);
  });

  it("treats a closed-literal project import alias as ordinary module data", async () => {
    const valueModule = await normalizeSource("export const value = 1;\n", {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const mainModule = await normalizeSource(
      [
        'import { value } from "./value";',
        "const alias = value;",
        'export async function route() { "use server"; return alias; }',
        "",
      ].join("\n"),
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );

    expect(
      analyzeProjectCallables({
        files: [
          { path: "app/value.ts", module: valueModule, imports: [], authority: {} },
          {
            path: "app/main.ts",
            module: mainModule,
            imports: [{ local: "value", imported: "value", specifier: "./value" }],
            authority: {},
          },
        ],
        roots: [{ modulePath: "app/main.ts", localName: "route" }],
      }).closures[0]!.effects,
    ).toEqual({ direct: [], transitive: [] });
  });

  // The value's own module analyzes its initializer under that module's policy.
  it("does not launder a project import's free call through native runtime policy", async () => {
    const valueModule = await normalizeSource("export const value = makeValue();\n", {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const mainModule = await normalizeSource(
      [
        'import { value } from "./value";',
        "const alias = value;",
        'export async function route() { "use server"; return alias; }',
        "",
      ].join("\n"),
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );

    expect(() =>
      analyzeProjectCallables({
        files: [
          { path: "app/value.ts", module: valueModule, imports: [], authority: {} },
          {
            path: "app/main.ts",
            module: mainModule,
            imports: [{ local: "value", imported: "value", specifier: "./value" }],
            authority: { freeCallRoots: "runtime" },
          },
        ],
        roots: [{ modulePath: "app/main.ts", localName: "route" }],
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_AMBIENT_AUTHORITY_FORBIDDEN",
        meta: { name: "makeValue" },
      }),
    );
  });

  it("defers free calls to runtime only when the executor policy permits them", async () => {
    const module = await normalizeSource(
      'export async function route() { "use server"; return helperNobodyDeclared(); }\n',
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const input = {
      files: [
        {
          path: "app/main.ts",
          module,
          imports: [],
          authority: { freeCallRoots: "runtime" as const },
        },
      ],
      roots: [{ modulePath: "app/main.ts", localName: "route" }],
    };

    expect(analyzeProjectCallables(input).closures[0]!.effects).toEqual({
      direct: [],
      transitive: [],
    });
    expect(() =>
      analyzeProjectCallables({
        ...input,
        files: [{ ...input.files[0]!, authority: {} }],
      }),
    ).toThrow(expect.objectContaining({ code: "KST_AMBIENT_AUTHORITY_FORBIDDEN" }));
  });

  it("charges an imported project helper passed as a callback", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/helper.ts",
          source: "export function helper(): boolean { return true; }\n",
        },
        {
          path: "app/consumer.ts",
          source:
            "export function consume(callback: () => boolean): boolean { return callback(); }\n",
        },
        {
          path: "app/operation.ts",
          source: [
            'import { helper } from "./helper";',
            'import { consume } from "./consumer";',
            "export function run(): boolean {",
            "  return consume(helper);",
            "}",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsServerTierSpecifier: () => true },
    );
    const operation = project.files.find((file) => file.path === "app/operation.ts")!;
    expect(
      analyzeLinkedModuleFacts(operation.nf, {
        modulePath: operation.path,
        linkedImports: [{ local: "helper" }, { local: "consume" }],
      }).lexicalCalls,
    ).toContainEqual({
      caller: { kind: "definition", localName: "run" },
      calleeLocalName: "helper",
      mode: "may-call",
    });

    const closure = analyzeProjectCallables({
      files: project.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
        authority: {},
      })),
      roots: [{ modulePath: "app/operation.ts", localName: "run" }],
    }).closures[0]!;
    // The passed helper's row is in the closure, with no exact call of it from the route.
    expect(closure.effects.direct).toEqual(["calls app/consumer.ts#consume (exact)"]);
    expect(closure.reachedDeclarations.map((row) => `${row.modulePath}#${row.localName}`)).toEqual([
      "app/operation.ts#run",
      "app/helper.ts#helper",
      "app/consumer.ts#consume",
    ]);
  });

  it("includes a resolved same-file may-call in the closure without mixing unrelated authority", async () => {
    const toolsModule = await normalizeSource(
      [
        "export function beforeSettlement(",
        "  callback: (value: number) => unknown,",
        "  value: number,",
        ") {",
        "  return value;",
        "}",
        "",
      ].join("\n"),
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const mainModule = await normalizeSource(
      [
        'import { currentUser } from "karst/auth";',
        'import { beforeSettlement } from "./tools";',
        "export function observeCurrent(next: number) {",
        "  return [next + 1, currentUser().id];",
        "}",
        "export function read(value: number) {",
        "  return beforeSettlement(observeCurrent, value);",
        "}",
        "export function unrelated() {",
        "  return flag();",
        "}",
        "",
      ].join("\n"),
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    expect(
      analyzeLinkedModuleFacts(mainModule, {
        modulePath: "app/main.ts",
        linkedImports: [
          { local: "beforeSettlement" },
          { local: "observeCurrent" },
          { local: "unrelated" },
        ],
        capabilityImports: [
          { local: "currentUser", path: ["me"] },
          { local: "flag", path: ["flag"] },
        ],
      }).lexicalCalls,
    ).toContainEqual({
      caller: { kind: "definition", localName: "read" },
      calleeLocalName: "observeCurrent",
      mode: "may-call",
    });

    const result = analyzeProjectCallables({
      files: [
        { path: "app/tools.ts", module: toolsModule, imports: [], authority: {} },
        {
          path: "app/main.ts",
          module: mainModule,
          imports: [
            { local: "currentUser", imported: "currentUser", specifier: "karst/auth" },
            { local: "beforeSettlement", imported: "beforeSettlement", specifier: "./tools" },
          ],
          authority: {
            capabilityImports: [
              { local: "currentUser", path: ["me"] },
              { local: "flag", path: ["flag"] },
            ],
          },
        },
      ],
      roots: [
        { modulePath: "app/main.ts", localName: "read" },
        { modulePath: "app/main.ts", localName: "unrelated" },
      ],
    });

    expect(result.closures.map((closure) => closure.root.localName)).toEqual(["read", "unrelated"]);
    const read = result.closures[0]!;
    const unrelated = result.closures[1]!;
    expect(read.reachedDeclarations.map((row) => `${row.modulePath}#${row.localName}`)).toEqual([
      "app/main.ts#read",
      "app/main.ts#observeCurrent",
      "app/tools.ts#beforeSettlement",
    ]);
    expect(read.capabilityImports).toEqual([{ local: "currentUser", path: ["me"] }]);
    expect(read.effects).toEqual({
      direct: ["calls app/tools.ts#beforeSettlement (exact)"],
      transitive: ["calls me (exact)"],
    });
    expect(
      read.envelope.effects.map((effect) => `${effect.kind}:${effect.subject}:${effect.tier}`),
    ).toEqual(["calls:app/tools.ts#beforeSettlement:exact", "calls:me:exact"]);
    expect(
      unrelated.reachedDeclarations.map((row) => `${row.modulePath}#${row.localName}`),
    ).toEqual(["app/main.ts#unrelated"]);
    expect(unrelated.capabilityImports).toEqual([{ local: "flag", path: ["flag"] }]);
    expect(unrelated.effects).toEqual({
      direct: ["calls flag (exact)"],
      transitive: [],
    });
    expect(
      unrelated.envelope.effects.map((effect) => `${effect.kind}:${effect.subject}:${effect.tier}`),
    ).toEqual(["calls:flag:exact"]);
  });

  it("terminates a same-file callback cycle with stable reachable order", async () => {
    const module = await normalizeSource(
      [
        "export function consume(callback: () => unknown) { return 0; }",
        "export function left() { return consume(right); }",
        "export function right() { return consume(left); }",
        "",
      ].join("\n"),
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const files = [
      {
        path: "app/cycle.ts",
        module,
        imports: [],
        authority: {},
      },
    ];
    const first = analyzeProjectCallables({
      files,
      roots: [{ modulePath: "app/cycle.ts", localName: "left" }],
    });
    const second = analyzeProjectCallables({
      files,
      roots: [{ modulePath: "app/cycle.ts", localName: "left" }],
    });
    const reached = (result: ReturnType<typeof analyzeProjectCallables>) =>
      result.closures[0]!.reachedDeclarations.map((row) => `${row.modulePath}#${row.localName}`);

    expect(reached(first)).toEqual([
      "app/cycle.ts#left",
      "app/cycle.ts#right",
      "app/cycle.ts#consume",
    ]);
    expect(reached(second)).toEqual(reached(first));
    expect(first.closures[0]!.effects).toEqual({
      direct: ["calls app/cycle.ts#consume (exact)"],
      transitive: ["calls app/cycle.ts#consume (exact)"],
    });
  });

  it("follows a retained factory-result handler through its complete callable body", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/producer.ts",
          source: [
            "export let hits = 0;",
            "export function produce() { hits = hits + 1; }",
            "",
          ].join("\n"),
        },
        {
          path: "app/main.tsx",
          source: [
            'import { produce } from "./producer";',
            "function makeHandler() { return () => produce(); }",
            "const handler = makeHandler();",
            "export function route() { handler(); }",
            "export function App() {",
            "  return <button onClick={handler} onMouseEnter={() => 1}>Run</button>;",
            "}",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsServerTierSpecifier: () => true },
    );
    const main = project.files.find((file) => file.path === "app/main.tsx")!;
    const derived = deriveRetainedCallableFacts({
      files: project.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
      })),
      semanticRoots: {
        retained: [
          {
            owner: { modulePath: main.path, localName: "route" },
            occurrencePath: [],
            role: "callable",
          },
        ],
      },
    });
    if (derived.status === "refused") throw new Error(derived.refusal.diagnostic.code);
    const result = analyzeProjectCallables({
      files: project.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
        authority: {
          admittedCallableOccurrences: admittedCallableOccurrencesForModule(derived, file.path)
            .facts,
        },
      })),
      roots: [{ modulePath: main.path, localName: "route" }],
    });

    const closure = result.closures[0]!;
    expect(closure.reachedDeclarations.map((row) => `${row.modulePath}#${row.localName}`)).toEqual([
      "app/main.tsx#route",
      "app/main.tsx#makeHandler",
      "app/producer.ts#produce",
      // Value reads: `route` reads `handler`, `produce` reads `hits`.
      "app/main.tsx#handler",
      "app/producer.ts#hits",
    ]);
    expect(closure.effects.direct).toContain("calls app/main.tsx#makeHandler (exact)");
    expect(closure.effects.transitive).toEqual([
      "calls app/producer.ts#produce (exact)",
      "reads module:hits (exact)",
      "writes module:hits (exact)",
    ]);
  });
});

describe("parameter defaults", () => {
  const callables = async (declarations: string, body: string, params = "") => {
    const module = await normalizeSource(
      [
        'import { currentUser, other } from "karst/auth";',
        'import { find, update } from "karst/db";',
        declarations,
        `export async function run(${params}) { "use server"; ${body} }`,
        "",
      ].join("\n"),
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    return analyzeProjectCallables({
      files: [
        {
          path: "app/main.ts",
          module,
          imports: [],
          authority: {
            capabilityImports: [
              { local: "currentUser", path: ["me"] },
              { local: "other", path: ["other"] },
            ],
            collectionOperationImports: [
              { local: "find", operation: "find" },
              { local: "update", operation: "update" },
            ],
          },
        },
      ],
      roots: [{ modulePath: "app/main.ts", localName: "run" }],
    }).closures[0]!;
  };
  const effectsOf = (closure: Awaited<ReturnType<typeof callables>>) =>
    [...closure.effects.direct, ...closure.effects.transitive].sort();
  const callsOf = (closure: Awaited<ReturnType<typeof callables>>) =>
    effectsOf(closure).filter((effect) => effect.startsWith("calls "));
  const ME = ["calls me (exact)"];

  it.each([
    ["arrow", "const inner = (x = currentUser()) => [x]; return inner();"],
    ["arrow block body", "const inner = (x = currentUser()) => { return [x]; }; return inner();"],
    ["function declaration", "function inner(x = currentUser()) { return [x]; } return inner();"],
    [
      "function expression",
      "const inner = function (x = currentUser()) { return [x]; }; return inner();",
    ],
    ["object method", "const o = { m(x = currentUser()) { return [x]; } }; return o.m();"],
    [
      "closure nested in a closure",
      "const outer = () => { const inner = (x = currentUser()) => [x]; return inner(); }; return outer();",
    ],
    [
      "default in a default",
      "const inner = (f = (g = currentUser()) => [g]) => f(); return inner();",
    ],
    [
      "default closure called in the body",
      "const inner = (f = () => currentUser()) => f(); return inner();",
    ],
    [
      "earlier parameter holding the default's result",
      "const inner = (a = currentUser(), b = a) => [b]; return inner();",
    ],
    [
      "earlier parameter called by a later default",
      "const inner = (f = currentUser, y = f()) => [y]; return inner();",
    ],
    [
      "default closure reading an earlier parameter",
      "const inner = (y = currentUser, f = () => y()) => f(); return inner();",
    ],
    [
      "default closure reading a later parameter",
      "const inner = (f = () => y, y = currentUser) => f()(); return inner();",
    ],
    [
      "whole destructured parameter",
      "const inner = ({ a } = currentUser()) => [a]; return inner();",
    ],
    ["destructured property", "const inner = ({ a = currentUser() }) => [a]; return inner({});"],
    [
      "destructured array element",
      "const inner = ([a = currentUser()] = []) => [a]; return inner();",
    ],
    [
      "destructured method parameter",
      "const o = { m({ a } = currentUser()) { return [a]; } }; return o.m();",
    ],
    ["an explicit undefined", "const inner = (x = currentUser()) => [x]; return inner(undefined);"],
    [
      "a native callback's missing argument",
      "return [1].map((v, i, a, x = currentUser()) => [x]);",
    ],
  ])("charges a capability called in a default that runs: %s", async (_label, body) => {
    const closure = await callables("", body);
    expect(callsOf(closure)).toEqual(ME);
    expect(closure.capabilityImports).toEqual([{ local: "currentUser", path: ["me"] }]);
  });

  it("charges every default's capability, and a write made in a default", async () => {
    expect(
      callsOf(
        await callables(
          "",
          "const inner = (a = currentUser(), b = other()) => [a, b]; return inner();",
        ),
      ),
    ).toEqual(["calls me (exact)", "calls other (exact)"]);
    const write = await callables(
      "",
      'const inner = (x = update({ collection: "tasks", id: "1", data: { title: "t" } })) => [x]; return inner();',
    );
    expect(effectsOf(write)).toContain("writes db.* (envelope)");
  });

  it.each([
    ["an uncalled function", "const inner = (x = currentUser()) => [x]; return 1;"],
    [
      "a default closure the body never calls",
      "const inner = (f = () => currentUser()) => 1; return inner();",
    ],
    ["a function argument", "const inner = (x = currentUser()) => [x]; return inner(() => 1);"],
    ["an object argument", "const inner = ({ a } = currentUser()) => [a]; return inner({ a: 1 });"],
    ["a null argument", "const inner = (x = currentUser()) => [x]; return inner(null);"],
    ["a literal argument", "const inner = (x = currentUser()) => [x]; return inner(1);"],
  ])("does not charge a default that cannot run: %s", async (_label, body) => {
    expect(callsOf(await callables("", body))).toEqual([]);
  });

  it.each([
    ["a route parameter", "return inner(p);"],
    ["a possibly undefined argument", "return inner(p ? 1 : undefined);"],
    // A member read of an unshaped value and a computed value are plain alike: either may be
    // undefined as far as the analysis knows, so the default may run.
    ["a member of a route parameter", "return inner(p.x);"],
    ["a destructured route parameter", "const { x } = p; return inner(x);"],
    ["a computed argument", "return inner(p + 1);"],
  ])("charges a default that may run: %s", async (_label, call) => {
    const closure = await callables("", `const inner = (x = currentUser()) => [x]; ${call}`, "p");
    expect(callsOf(closure)).toEqual(ME);
  });

  it.each([
    ["no capability", "const inner = (x = 1) => [x]; return inner();"],
    ["a local call", "const g = () => 1; const inner = (x = g()) => [x]; return inner();"],
    ["an earlier parameter", "const inner = (a, b = a) => [b]; return inner(1);"],
    ["a destructured parameter", "const inner = ({ a = 1 } = {}) => [a]; return inner();"],
  ])("derives nothing for a default of %s", async (_label, body) => {
    const closure = await callables("", body);
    expect(effectsOf(closure)).toEqual([]);
    expect(closure.capabilityImports).toEqual([]);
  });

  // A key of an unshaped value may be missing, so the default may bind: the parameter holds it too.
  it.each([
    ["a member of a route parameter", "inner(p.x)"],
    ["a nested member of a route parameter", "inner(p.x.y)"],
    ["a computed member of a route parameter", "inner(p[0])"],
    ["a destructured key of a route parameter", "(({ x }) => inner(x))(p)"],
    ["a destructured element of a route parameter", "(([x]) => inner(x))(p)"],
  ])("runs what a default holds for %s", async (_label, call) => {
    const body = `const inner = (f = currentUser) => f(); return ${call};`;
    expect(callsOf(await callables("", body, "p"))).toEqual(ME);
    const closure = await callables(
      "",
      `const inner = (w = () => update({ collection: "tasks", id: "1", data: { title: "t" } })) => w(); return ${call};`,
      "p",
    );
    expect(effectsOf(closure)).toContain("writes db.* (envelope)");
  });

  // The analysis keeps a value the run time has removed or never held, so it cannot prove these
  // arguments defined: the default may bind.
  it.each([
    ["a filtered element", "const hs = [() => 1]; return inner(hs.filter((h) => h.ok)[0]);"],
    ["an element after shift", "const q = [() => 1]; q.shift(); return inner(q[0]);"],
    ["an element after pop", "const q = [() => 1]; q.pop(); return inner(q[0]);"],
    ["an element after splice", "const q = [() => 1]; q.splice(0, 1); return inner(q[0]);"],
    ["an element after truncation", "const q = [() => 1]; q.length = 0; return inner(q[0]);"],
    ["at past the end", "return inner([() => 1].at(5));"],
    ["a sliced element", "return inner([() => 1].slice(1)[0]);"],
    ["a flattened element", "return inner([() => 1].flat()[1]);"],
    ["a filled element", "return inner([() => 1].fill(undefined)[0]);"],
    ["a concatenated element", "return inner([() => 1].concat([])[3]);"],
    ["a function's member", "const g = () => 1; return inner(g.meta);"],
    ["a function's computed member", 'const g = () => 1; return inner(g["x"]);'],
    ["a function's destructured key", "const g = () => 1; const { x } = g; return inner(x);"],
    ["a function's destructured element", "const g = () => 1; const [a] = g; return inner(a);"],
  ])("runs what a default holds for a read that may hold nothing: %s", async (_label, body) => {
    const closure = await callables("", `const inner = (f = currentUser) => f(); ${body}`);
    expect(callsOf(closure)).toEqual(ME);
  });

  describe("an optional client prop", () => {
    const clientEffects = async (body: string, jsx: string) => {
      const module = await normalizeSource(
        [
          'import { track, notify } from "pkg";',
          `export function App(props: { x?: number }) { ${body} return <p>{${jsx}}</p>; }`,
          "",
        ].join("\n"),
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      );
      return analyzeModule(module, {
        foreignImports: [{ local: "track", specifier: "pkg", imported: "track" }],
        capabilityImports: [{ local: "notify", path: ["notify"] }],
        grants: [],
      }).functions.App!.effects.map(renderEffect);
    };

    it.each([
      ["a member", "", "props.x"],
      ["a destructured key", "const { x } = props;", "x"],
    ])("runs a call in a default for %s", async (_label, read, arg) => {
      expect(
        await clientEffects(`${read} const fmt = (y = track()) => y;`, `fmt(${arg})`),
      ).toContain("calls foreign:pkg#track (envelope)");
    });

    it("binds what a default holds", async () => {
      const effects = await clientEffects("const inner = (f = notify) => f();", "inner(props.x)");
      expect(effects).toEqual(
        expect.arrayContaining([
          "calls notify (exact)",
          "reads notify.* (envelope)",
          "writes notify.* (envelope)",
        ]),
      );
      expect(await clientEffects("const inner = (f = track) => f();", "inner(props.x)")).toContain(
        "calls foreign:pkg#track (envelope)",
      );
    });
  });

  // A default that escapes a callback checkpoints state while later parameters are unbound. The
  // bound value must replace that dead zone everywhere the checkpoint reached.
  it.each([
    [
      "a Promise chain and a later parameter",
      "const load = (p2 = Promise.resolve(1).then((v) => v), s = 1) => p2.then((v) => v + s); return load();",
      [],
    ],
    [
      "an opaque call whose callback reads the bound parameter",
      "const load = (rows = args.fetch(() => 1)) => args.each(() => rows); return load();",
      [],
    ],
    [
      "a capability call whose callback reads the bound parameter",
      "const load = (me = other(() => 1)) => args.each(() => me); return load();",
      ["calls other (exact)"],
    ],
  ])(
    "admits a parameter read after a default escaped a callback: %s",
    async (_label, body, calls) => {
      expect(callsOf(await callables("", body, "args"))).toEqual(expect.arrayContaining(calls));
    },
  );

  describe("a native callback's element", () => {
    const WRITE = '() => update({ collection: "tasks", id: "1", data: { title: "t" } })';
    const INNER = `const inner = (w = ${WRITE}) => w();`;

    it.each([
      ["a helper's default", `${INNER} return p.rows.map((r) => inner(r));`],
      ["the callback's own default", `return p.rows.map((w = ${WRITE}) => w());`],
    ])("may be undefined and bind %s", async (_label, body) => {
      expect(effectsOf(await callables("", body, "p"))).toEqual(
        expect.arrayContaining(["reads db.* (envelope)", "writes db.* (envelope)"]),
      );
    });

    it("from a database read may bind a default that writes", async () => {
      const closure = await callables(
        "",
        `${INNER} const rows = await find({ collection: "tasks" }); return rows.map((r) => inner(r));`,
      );
      expect(effectsOf(closure)).toEqual(
        expect.arrayContaining(["reads db.* (envelope)", "writes db.* (envelope)"]),
      );
    });
  });

  it("carries an argument to a later default that reads its parameter", async () => {
    expect(
      callsOf(await callables("", "const inner = (f, g = f) => g(); return inner(currentUser);")),
    ).toEqual(ME);
  });

  it("charges a default in a module function, with what it reaches", async () => {
    const module = await normalizeSource(
      [
        'import { currentUser, other } from "karst/auth";',
        "function helper() { return currentUser(); }",
        "const inner = (x = helper()) => [x];",
        "function declared(y = other()) { return [y]; }",
        "export function run() { return [inner(), declared()]; }",
        "",
      ].join("\n"),
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const closure = analyzeProjectCallables({
      files: [
        {
          path: "app/main.ts",
          module,
          imports: [],
          authority: {
            capabilityImports: [
              { local: "currentUser", path: ["me"] },
              { local: "other", path: ["other"] },
            ],
          },
        },
      ],
      roots: [{ modulePath: "app/main.ts", localName: "run" }],
    }).closures[0]!;
    expect(callsOf(closure)).toEqual(
      expect.arrayContaining(["calls me (exact)", "calls other (exact)"]),
    );
    expect(closure.reachedDeclarations.map((row) => row.localName).sort()).toEqual([
      "declared",
      "helper",
      "inner",
      "run",
    ]);
  });

  it("charges a default of a function another module declares", async () => {
    const tools = await normalizeSource(
      'import { currentUser } from "karst/auth";\nexport function tool(x = currentUser()) { return [x]; }\n',
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const main = await normalizeSource(
      'import { tool } from "./tools";\nexport async function run() { "use server"; return tool(); }\n',
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const closure = analyzeProjectCallables({
      files: [
        {
          path: "app/tools.ts",
          module: tools,
          imports: [],
          authority: { capabilityImports: [{ local: "currentUser", path: ["me"] }] },
        },
        {
          path: "app/main.ts",
          module: main,
          imports: [{ local: "tool", imported: "tool", specifier: "./tools" }],
          authority: {},
        },
      ],
      roots: [{ modulePath: "app/main.ts", localName: "run" }],
    }).closures[0]!;
    expect(closure.capabilityImports).toEqual([{ local: "currentUser", path: ["me"] }]);
    expect(closure.effects.transitive).toContain("calls me (exact)");
  });

  it.each([
    // The default ran: its write is the only value `op` can hold.
    ["an omitted argument", "inner()", ["calls other (exact)"]],
    // The default did not run: the write did not happen.
    ["a function argument", "inner(() => 1)", ["calls me (exact)"]],
    // Either: both values reach the later call.
    [
      "a possibly undefined argument",
      "inner(p ? 1 : undefined)",
      ["calls me (exact)", "calls other (exact)"],
    ],
    ["a literal argument", "inner(1)", ["calls me (exact)"]],
    ["a member of a route parameter", "inner(p.x)", ["calls me (exact)", "calls other (exact)"]],
  ])("keeps state a default writes only where it ran: %s", async (_label, call, calls) => {
    const closure = await callables(
      "",
      `let op = currentUser; const inner = (x = (op = other)) => x; ${call}; return op();`,
      "p",
    );
    expect(callsOf(closure)).toEqual(calls);
  });

  it("keeps state a destructuring default writes only where it may have run", async () => {
    const closure = await callables(
      "",
      "let op = currentUser; const inner = ({ a = (op = other) }) => a; inner(p); return op();",
      "p",
    );
    expect(callsOf(closure)).toEqual(["calls me (exact)", "calls other (exact)"]);
  });

  it.each([
    ["itself", "const inner = (x = x) => [x]; return inner();", "x"],
    ["a later parameter", "const inner = (a = b, b = 1) => [a, b]; return inner();", "b"],
    ["itself in a pattern", "const inner = ({ a = a }) => [a]; return inner({});", "a"],
    [
      "a later parameter through a closure",
      "const inner = (f = () => y, y = f()) => y; return inner();",
      "y",
    ],
    [
      "a later parameter by assignment",
      "const inner = (a = (b = 1), b) => [a, b]; return inner();",
      "b",
    ],
  ])("refuses a default that reads %s before it is bound", async (_label, body, name) => {
    await expect(callables("", body)).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      fault: "user",
      repair: { id: "fix-parse-error", params: { name } },
    });
  });

  it("admits a later parameter's name when the default that reads it cannot run", async () => {
    const closure = await callables(
      "",
      "const inner = (a = b, b = currentUser) => [a, b()]; return inner(() => 1);",
    );
    expect(callsOf(closure)).toEqual(ME);
  });
});
