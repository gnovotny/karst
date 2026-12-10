import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { expect, test } from "vitest";

import { poisonTypeEdges } from "../../nf-transform/test/poison-type-edges";
import { summaryEqualForTest } from "../src/analyze";
import { analyzeModule, renderEffect } from "../src/index";
import { CORPUS_SOURCE } from "./fixtures/corpus";
import { normalizeTestSource } from "./fixtures/normalize-test-source";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const SIGNATURE_SYNTHETIC_FOREIGN_LOCALS = ["plain", "WeakSet"] as const;

const IMPORTED_TEST_ROOT = {
  capabilityImports: [{ local: "ctx", path: [] }],
} as const;

async function analyzeImportedTestRoot(source: string) {
  const root = await normalizeTestSource(
    `import { CapabilityRoot as ctx } from "effects-test-capability";\n${source}`,
    SIGNATURE_SYNTHETIC_FOREIGN_LOCALS,
  );
  return analyzeModule(root, IMPORTED_TEST_ROOT);
}

const golden = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "goldens", "signatures.json"), "utf8"),
) as {
  functions: Record<string, string[]>;
  callEdges: [string, string][];
  moduleState: string[];
};

async function analyzeCorpus() {
  const root = await normalizeSource(CORPUS_SOURCE, { catalogRecords: NO_CATALOG_RECORDS_V1 });
  return analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
}

test("golden effect signatures", async () => {
  const effects = await analyzeCorpus();
  const rendered: Record<string, string[]> = {};
  for (const [name, sig] of Object.entries(effects.functions)) {
    rendered[name] = sig.effects.map(renderEffect).sort();
  }
  expect(rendered).toEqual(golden.functions);
});

test("call edges cover statically resolvable module calls", async () => {
  const effects = await analyzeCorpus();
  const edges = effects.callEdges.map(([f, t]) => [f, t]).sort();
  expect(edges).toEqual([...golden.callEdges].sort());
});

test("module-level mutable state becomes an implicit entity", async () => {
  const effects = await analyzeCorpus();
  expect(effects.moduleState).toEqual(golden.moduleState);
});

test("zero-capability functions infer pure (shared-eligible)", async () => {
  const effects = await analyzeCorpus();
  expect(effects.functions["canMove"]!.effects).toEqual([]);
});

test("analysis is deterministic", async () => {
  const a = JSON.stringify(await analyzeCorpus());
  const b = JSON.stringify(await analyzeCorpus());
  expect(a).toBe(b);
});

test("a lexical binding shadows a same-named capability import", async () => {
  const root = await normalizeSource(
    `
import { drizzle } from "karst/db";
function run(drizzle) { return drizzle.delete("t1"); }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const effects = analyzeModule(root, {
    capabilityImports: [{ local: "drizzle", path: ["db"] }],
  });

  expect(effects.functions["run"]!.effects).toEqual([]);
});

test("Drizzle root aliases widen to db.* instead of inventing method entities", async () => {
  const root = await normalizeSource(
    `
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
async function direct() { "use server"; return drizzle.update(task).set({ status: "x" }); }
async function aliased() { "use server"; const d = drizzle; return d.update(task).set({ status: "x" }); }
async function destructured() { "use server"; const { update } = drizzle; return update(task).set({ status: "x" }); }
async function relationDirect() { "use server"; return drizzle.query.task.findMany({}); }
async function relationDynamic(args) { "use server"; return drizzle.query.task.findMany(args.options); }
async function relation() { "use server"; const d = drizzle; return d.query.task.findMany({}); }
async function raw() { "use server"; const { execute } = drizzle; return execute("select 1"); }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const effects = analyzeModule(root, {
    capabilityImports: [{ local: "drizzle", path: ["db"] }],
    tableImports: [{ local: "task", entity: "task" }],
  });
  const rendered = (name: string): string[] =>
    effects.functions[name]!.effects.map(renderEffect).sort();

  expect(rendered("direct")).toEqual(["writes task.status (exact)"]);
  expect(rendered("aliased")).toEqual(["writes db.* (entity)"]);
  expect(rendered("destructured")).toEqual(["writes db.* (entity)"]);
  expect(rendered("relationDirect")).toEqual(["reads db.* (entity)"]);
  expect(rendered("relationDynamic")).toEqual(["reads db.* (entity)"]);
  expect(rendered("relation")).toEqual(["reads db.* (entity)"]);
  expect(rendered("raw")).toEqual(["reads db.* (envelope)", "writes db.* (envelope)"]);
});

test("a namespace capability import retains exact Drizzle table identity", async () => {
  const root = await normalizeSource(
    `
import * as Store from "karst/db";
import { task } from "karst/db/schema";
async function insertTask(row) { "use server"; Store.drizzle.insert(task).values(row); }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const effects = analyzeModule(root, {
    capabilityImports: [{ local: "Store", path: ["db"], namespaceExport: "drizzle" }],
    tableImports: [{ local: "task", entity: "task" }],
  });

  expect(effects.functions["insertTask"]!.effects).toEqual([
    { kind: "writes", subject: "task", tier: "exact" },
  ]);
});

test("Drizzle grouped aggregates, joins, self-joins, and unresolved joins recover read rosters", async () => {
  const root = await normalizeSource(
    `
import { drizzle } from "karst/db";
import { board, task } from "karst/db/schema";
import { count, eq, gt, sql, sum } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
async function grouped() { "use server"; return drizzle.select({ status: task.status, total: sum(task.points), n: count() }).from(task).groupBy(task.status).having(gt(count(), 1)); }
async function joined() { "use server"; return drizzle.select({ title: task.title, board: board.title }).from(task).innerJoin(board, eq(task.id, board.id)); }
async function selfJoined() { "use server"; return drizzle.select({ child: task.id }).from(task).leftJoin(alias(task, "parent"), eq(task.id, alias(task, "parent").id)); }
async function selfJoinedLocal() { "use server"; const parent = alias(task, "parent"); return drizzle.select({ child: task.id }).from(task).leftJoin(parent, eq(task.id, parent.id)); }
async function unresolved() { "use server"; return drizzle.select({ id: task.id }).from(task).leftJoin(dynamic, eq(task.id, task.id)); }
async function unresolvedSql() { "use server"; return drizzle.select({ id: task.id }).from(task).leftJoin(sql\`secret\`, sql\`true\`); }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const effects = analyzeModule(root, {
    capabilityImports: [{ local: "drizzle", path: ["db"] }],
    tableImports: [
      { local: "task", entity: "task" },
      { local: "board", entity: "board" },
    ],
    drizzleOperatorImports: [
      { local: "count", operator: "count" },
      { local: "eq", operator: "eq" },
      { local: "gt", operator: "gt" },
      { local: "sum", operator: "sum" },
      { local: "alias", operator: "alias" },
      { local: "sql", operator: "sql" },
    ],
    foreignImports: [
      { local: "count", imported: "count", specifier: "drizzle-orm" },
      { local: "eq", imported: "eq", specifier: "drizzle-orm" },
      { local: "gt", imported: "gt", specifier: "drizzle-orm" },
      { local: "sum", imported: "sum", specifier: "drizzle-orm" },
      { local: "alias", imported: "alias", specifier: "drizzle-orm/pg-core" },
      { local: "sql", imported: "sql", specifier: "drizzle-orm" },
    ],
  });
  const rendered = (name: string): string[] =>
    effects.functions[name]!.effects.map(renderEffect).sort();

  expect(rendered("grouped")).toEqual(["reads task (exact)"]);
  expect(rendered("joined")).toEqual(["reads board (exact)", "reads task (exact)"]);
  expect(rendered("selfJoined")).toEqual(["reads task (exact)"]);
  expect(rendered("selfJoinedLocal")).toEqual(["reads db.* (envelope)", "reads task (exact)"]);
  expect(rendered("unresolved")).toEqual(["reads db.* (entity)", "reads task (exact)"]);
  expect(rendered("unresolvedSql")).toEqual(["reads db.* (envelope)", "reads task (exact)"]);
});

test("pure Drizzle aggregates add no package or grant effects", async () => {
  const aggregates = ["count", "sum", "avg", "min", "max", "countDistinct"] as const;
  const root = await normalizeSource(
    `
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
import { count as agg_count, sum as agg_sum, avg as agg_avg, min as agg_min, max as agg_max, countDistinct as agg_countDistinct } from "drizzle-orm";
${aggregates
  .map(
    (name) =>
      `async function run_${name}() { "use server"; return drizzle.select({ value: agg_${name}(task.points) }).from(task); }`,
  )
  .join("\n")}
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const effects = analyzeModule(root, {
    capabilityImports: [{ local: "drizzle", path: ["db"] }],
    tableImports: [{ local: "task", entity: "task" }],
    drizzleOperatorImports: aggregates.map((operator) => ({ local: `agg_${operator}`, operator })),
    foreignImports: aggregates.map((imported) => ({
      local: `agg_${imported}`,
      imported,
      specifier: "drizzle-orm",
    })),
    grants: [{ grant: "network" }],
  });

  for (const aggregate of aggregates) {
    expect(effects.functions[`run_${aggregate}`]!.effects.map(renderEffect)).toEqual([
      "reads task (exact)",
    ]);
  }
});

test("Drizzle sql tags widen only reads and preserve exact builder writes", async () => {
  const root = await normalizeSource(
    `
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
import { eq, sql as rawSql } from "drizzle-orm";
async function exact(args) { "use server"; return drizzle.update(task).set({ status: args.to }).where(eq(task.id, args.id)); }
async function updateRaw(args) { "use server"; return drizzle.update(task).set({ status: args.to }).where(rawSql\`exists (select 1 from app.secret)\`); }
async function updateStored(args) { "use server"; const fragment = rawSql\`exists (select 1 from app.secret)\`; return drizzle.update(task).set({ status: args.to }).where(fragment); }
async function selectRaw() { "use server"; return drizzle.select({ id: task.id }).from(task).where(rawSql\`exists (select 1 from app.secret)\`); }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const effects = analyzeModule(root, {
    capabilityImports: [{ local: "drizzle", path: ["db"] }],
    tableImports: [{ local: "task", entity: "task" }],
    drizzleOperatorImports: [
      { local: "eq", operator: "eq" },
      { local: "rawSql", operator: "sql" },
    ],
    foreignImports: [
      { local: "eq", imported: "eq", specifier: "drizzle-orm" },
      { local: "rawSql", imported: "sql", specifier: "drizzle-orm" },
    ],
  });
  const rendered = (name: string): string[] =>
    effects.functions[name]!.effects.map(renderEffect).sort();

  expect(rendered("exact")).toEqual(["writes task.status (exact)"]);
  expect(rendered("updateRaw")).toEqual(["reads db.* (envelope)", "writes task.status (exact)"]);
  expect(rendered("updateStored")).toEqual(["reads db.* (envelope)", "writes task.status (exact)"]);
  expect(rendered("selectRaw")).toEqual(["reads db.* (envelope)", "reads task (exact)"]);
});

test("an unproven tag cannot launder a capability substitution", async () => {
  const root = await normalizeSource(
    `
import { drizzle } from "karst/db";
async function bad(tag) { "use server"; return tag\`authority: \${drizzle}\`; }
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(() =>
    analyzeModule(root, {
      capabilityImports: [{ local: "drizzle", path: ["db"] }],
    }),
  ).toThrowError(expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }));
});

test("`await` is TRANSPARENT to the signature, and awaiting a CAPABILITY does not launder it", async () => {
  // `await` is admitted only in the residue lane, so every source here carries
  // the marker. Capability imports match how `publish.ts` calls the analyzer.
  const residue = (body: string): string =>
    `async function f(a: string) {\n  "use server";\n  ${body}\n}\n`;
  const sigOf = async (body: string): Promise<string[]> =>
    (await analyzeImportedTestRoot(residue(body))).functions["f"]!.effects.map(renderEffect);

  // (1) Awaiting a capability CALL records what the bare call records.
  expect(await sigOf("return await ctx.storage.metadata(a);")).toEqual(["reads storage (exact)"]);
  expect(await sigOf("return (await ctx.storage.metadata(a)).contentType;")).toEqual([
    "reads storage (exact)",
  ]);

  // (2) The discriminating row, and the reason the arm is not a copy of
  // `Unary`'s observe-and-discard. Awaiting the CAPABILITY ITSELF must keep it
  // a capability. With `observe(...); return PLAIN` this signature is measured
  // as `[]` — a function that mints upload grants declaring no effects at all,
  // which is what `narrowCtx`, shared-eligibility visibility and the authz surface all read.
  expect(await sigOf("const c = await ctx;\n  return c.storage.grantUpload(a);")).toEqual([
    "calls storage.grantUpload (exact)",
  ]);

  // (3) And one step less direct: awaiting `ctx.storage` keeps the exact edge
  // beside the envelope widening its member access already earns.
  expect(await sigOf("const s = await ctx.storage;\n  return s.grantUpload(a);")).toEqual([
    "calls storage.grantUpload (exact)",
    "reads storage.* (envelope)",
    "writes storage.* (envelope)",
  ]);
});

test("Try joins the try path and the catch path — thrown Abs is not laundered", async () => {
  const sigOf = async (body: string): Promise<string[]> =>
    (await analyzeImportedTestRoot(`function f(a: string) {\n  ${body}\n}\n`)).functions[
      "f"
    ]!.effects.map(renderEffect);

  // Discriminating row: the catch binding carries the thrown Abs. Copying If
  // (PLAIN binding, same pre-state both arms) yields [] — a function that
  // mints upload grants declaring none.
  expect(await sigOf("try { throw ctx; } catch (e) { return e.storage.grantUpload(a); }")).toEqual([
    "calls storage.grantUpload (exact)",
  ]);

  // Both may-paths contribute: a grant only on the try path is still recorded.
  expect(await sigOf("try { return ctx.storage.grantUpload(a); } catch (e) { return 1; }")).toEqual(
    ["calls storage.grantUpload (exact)"],
  );

  // A grant only on the catch path is recorded too (join, not try-only).
  expect(await sigOf("try { throw 1; } catch (e) { return ctx.storage.grantUpload(a); }")).toEqual([
    "calls storage.grantUpload (exact)",
  ]);

  // Uncaught throw is still not a return — the capability is not the result.
  expect(await sigOf("try { throw ctx; } finally { }")).toEqual([]);

  // Finally effects run even when the try path throws.
  expect(await sigOf("try { throw 1; } finally { ctx.storage.grantUpload(a); }")).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
});

test("a helper-thrown capability used as a catch binding cannot publish []", async () => {
  // Call joins the callee summary's thrown lane, so this code — no
  // explicit Throw in f — binds e to ctx and publishes exact. Binding e to
  // PLAIN would record nothing on the member call (fail-open, same class as
  // 6055d902f). The closed default stays: a genuinely unknown throw still
  // binds UNKNOWN_THROW and publishes envelope, never [].
  //
  // Executed against the interpreter with a storage capability:
  //   signatures (PLAIN fallback): { g: [], f: [] }
  //   runtime:                     { value: "ok:x", granted: "x" }
  const effects = await analyzeImportedTestRoot(`
    function g() { throw ctx; }
    function f(a: string) {
      try { g(); } catch (e) { return e.storage.grantUpload(a); }
    }
  `);
  const rendered = effects.functions["f"]!.effects.map(renderEffect);
  expect(rendered).toEqual(["calls storage.grantUpload (exact)"]);
  expect(effects.functions["g"]!.effects).toEqual([]);

  // Brief control: `return log(e)` with the inherited pass-through `log`.
  // Exact thrown makes this `return ctx`, which has always escaped as
  // envelope. The code is the brief's; the expectation changed.
  const logEffects = await analyzeImportedTestRoot(`
    function g() { throw ctx; }
    function log(x: string) { return x; }
    function f() { try { g(); } catch (e) { return log(e); } }
  `);
  expect(logEffects.functions["f"]!.effects.map(renderEffect)).toEqual([
    "reads ctx.* (envelope)",
    "writes ctx.* (envelope)",
  ]);

  // Same observation, discarded return: a pass-through log still emits nothing
  // on f because the capability never becomes f's result.
  const observeEffects = await analyzeImportedTestRoot(`
    function g() { throw ctx; }
    function log(x: string) { return x; }
    function f() { try { g(); } catch (e) { log(e); } }
  `);
  expect(observeEffects.functions["f"]!.effects.map(renderEffect)).toEqual([]);

  // Additional control: `log` returns a plain so `return log(e)` is not
  // `return ctx`. Observation stays silent.
  const plainLogEffects = await analyzeImportedTestRoot(`
    function g() { throw ctx; }
    function log(x: string) { return 0; }
    function f() { try { g(); } catch (e) { return log(e); } }
  `);
  expect(plainLogEffects.functions["f"]!.effects.map(renderEffect)).toEqual([]);

  // Third control: a callee whose thrown value is genuinely unknown still
  // binds UNKNOWN_THROW and publishes envelope — never a new silence.
  const unknownRoot = await normalizeSource(
    `
    import { CapabilityRoot as ctx } from "effects-test-capability";
    function g() { throw 1; }
    function f(a: string) {
      try { g(); } catch (e) { return e.storage.grantUpload(a); }
    }
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const unknownEffects = analyzeModule(unknownRoot, {
    capabilityImports: [{ local: "ctx", path: [] }],
  });
  expect(unknownEffects.functions["f"]!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (envelope)",
  ]);
});

test("throw g() of a helper PLAIN return cannot publish []", async () => {
  // g throws ctx; `throw g()` must throw what g threw, not only g's PLAIN
  // return. The old `?? UNKNOWN_THROW` rule bound that PLAIN return and
  // published []. Exact callee-thrown propagation is #872.
  //
  // Executed against the interpreter with a storage capability:
  //   signatures { g: [], f: [] }        runtime { value: "ok:x", granted: "x" }
  const throwCallEffects = await analyzeImportedTestRoot(`
    function g() { throw ctx; }
    function f(a: string) {
      try { throw g(); } catch (e) { return e.storage.grantUpload(a); }
    }
  `);
  expect(throwCallEffects.functions["f"]!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
  expect(throwCallEffects.functions["g"]!.effects).toEqual([]);
});

test("throw x of a helper PLAIN return cannot publish []", async () => {
  // Same hole: the Call's return is stored, then thrown. VarDecl must lift
  // the callee thrown lane so catch binds ctx, not the PLAIN stored in x.
  //
  // Executed against the interpreter with a storage capability:
  //   signatures { g: [], f: [] }        runtime { granted: "x" }
  const throwBoundEffects = await analyzeImportedTestRoot(`
    function g() { throw ctx; }
    function f(a: string) {
      try { const x = g(); throw x; } catch (e) { return e.storage.grantUpload(a); }
    }
  `);
  expect(throwBoundEffects.functions["f"]!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
  expect(throwBoundEffects.functions["g"]!.effects).toEqual([]);
});

test("destructuring an unknown throw cannot publish []", async () => {
  // `e.storage` keeps the unknown-throw path through member(); the pattern
  // projections must do the same, or `const { storage } = e` launders the
  // binding to PLAIN and the grant publishes nothing.
  const sigOf = async (body: string): Promise<string[]> =>
    (
      await analyzeImportedTestRoot(
        `function g() { throw 1; }\nfunction f(a: string) {\n  ${body}\n}\n`,
      )
    ).functions["f"]!.effects.map(renderEffect);
  const envelope = ["calls storage.grantUpload (envelope)"];
  // Same spelling `e[0].storage.grantUpload(a)` already publishes.
  const indexed = ["calls *.storage.grantUpload (envelope)"];

  expect(
    await sigOf("try { g(); } catch (e) { const { storage } = e; return storage.grantUpload(a); }"),
  ).toEqual(envelope);
  expect(
    await sigOf(
      "try { g(); } catch (e) { const { ...rest } = e; return rest.storage.grantUpload(a); }",
    ),
  ).toEqual(envelope);
  expect(
    await sigOf(
      "try { g(); } catch (e) { const [first] = e; return first.storage.grantUpload(a); }",
    ),
  ).toEqual(indexed);
  expect(
    await sigOf(
      "try { g(); } catch (e) { const [head, ...tail] = e; return tail.storage.grantUpload(a); }",
    ),
  ).toEqual(indexed);
});

test("a destructured catch binding carries the thrown Abs per key", async () => {
  const sigOf = async (prelude: string, body: string): Promise<string[]> =>
    (
      await analyzeImportedTestRoot(`${prelude}\nfunction f(a: string) {\n  ${body}\n}\n`)
    ).functions["f"]!.effects.map(renderEffect);

  // Same discriminating row as the Ident binding: PLAIN here publishes [].
  expect(
    await sigOf("", "try { throw ctx; } catch ({ storage }) { return storage.grantUpload(a); }"),
  ).toEqual(["calls storage.grantUpload (exact)"]);

  // Renamed key and default: the default joins, it never replaces.
  expect(
    await sigOf(
      "",
      "try { throw ctx; } catch ({ storage: s = null }) { return s.grantUpload(a); }",
    ),
  ).toEqual(["calls storage.grantUpload (exact)"]);

  // Closed default: an unknown throw stays authority through the pattern.
  expect(
    await sigOf(
      "function g() { throw 1; }",
      "try { g(); } catch ({ storage }) { return storage.grantUpload(a); }",
    ),
  ).toEqual(["calls storage.grantUpload (envelope)"]);
});

test("yield* evaluates to the delegate's return value and walks its operand", async () => {
  const effects = await analyzeImportedTestRoot(`
    function* inner() { yield 1; return ctx; }
    function* viaReturn(a: string) {
      const c = yield* inner();
      return c.storage.grantUpload(a);
    }
    function* viaOperand(a: string) {
      yield* [ctx.storage.grantUpload(a)];
    }
  `);
  const rendered = (name: string): string[] => effects.functions[name]!.effects.map(renderEffect);
  // PLAIN for the delegation result would publish [] here. The generator's
  // returned capability also escapes at its return (it reaches `next()` too).
  expect(rendered("viaReturn")).toEqual([
    "calls storage.grantUpload (exact)",
    "reads ctx.* (envelope)",
    "writes ctx.* (envelope)",
  ]);
  expect(rendered("viaOperand")).toEqual(["calls storage.grantUpload (exact)"]);
});

test("summaryEqual treats a still-moving thrown lane as not yet quiescent", () => {
  // Direct pin: stored prev already has stable returns/effects; only thrown
  // grows. Known-call code cannot expose an omitted comparison (first
  // compute moves returns BOTTOM→PLAIN; eager calls see joined anyway).
  // Deleting `absKey(a.thrown)` from summaryEqual makes the last expect fail.
  expect(summaryEqualForTest({ thrown: "bottom" }, { thrown: "bottom" })).toBe(true);
  expect(summaryEqualForTest({ thrown: "cap" }, { thrown: "cap" })).toBe(true);
  expect(summaryEqualForTest({ thrown: "bottom" }, { thrown: "cap" })).toBe(false);
});

test("a parameter named ctx that receives a plain is not the entry capability", async () => {
  // Public-entry thrown of `g` would treat the param as CAP_ROOT and publish
  // exact grantUpload. Runtime `g(1)` throws 1; e.storage never exists.
  const grantRoot = await normalizeSource(
    `
    import { CapabilityRoot as ctx } from "effects-test-capability";
    function g() { throw ctx; }
    function f(a: string) {
      try { g(1); } catch (e) { return e.storage.grantUpload(a); }
    }
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(grantRoot, { capabilityImports: [{ local: "ctx", path: [] }] }).functions[
      "f"
    ]!.effects.map(renderEffect),
  ).toEqual(["calls storage.grantUpload (exact)"]);

  // Returning the catch binding must not become `return ctx` either.
  const returnRoot = await normalizeSource(
    `
    import { CapabilityRoot as ctx } from "effects-test-capability";
    function g() { throw ctx; }
    function f() { try { g(1); } catch (e) { return e; } }
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(returnRoot, { capabilityImports: [{ local: "ctx", path: [] }] }).functions[
      "f"
    ]!.effects.map(renderEffect),
  ).toEqual(["reads ctx.* (envelope)", "writes ctx.* (envelope)"]);
});

test("a nested helper-thrown capability is exact from the callee summary itself", async () => {
  // Local g captures f's ctx. Its summary thrown is CAP_ROOT; Call joins that
  // lane. This must not depend on public-entry thrown (g is not public).
  const effects = await analyzeImportedTestRoot(`
    function f(a: string) {
      function g() { throw ctx; }
      try { g(); } catch (e) { return e.storage.grantUpload(a); }
    }
  `);
  expect(effects.functions["f"]!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
});

test("a mutually-recursive throwing pair terminates and stays exact", async () => {
  // ping's thrown lane is empty on the first visit through the cycle (pong
  // reads the provisional bottom). pong then publishes throw ctx; the
  // worklist must re-drain ping. This case pins termination and exactness
  // on a mutually-recursive throwing pair. It does not pin summaryEqual's
  // thrown comparison — eager known-calls see the joined summary on the
  // way back even if that comparison is omitted. MAX_SUMMARY_ITERS /
  // MAX_CALL_CONTEXT_DEPTH already bound the SCC; this case must finish,
  // not trip KST_UNSUPPORTED_SOURCE_FORM.
  const effects = await analyzeImportedTestRoot(`
    function ping() { pong(); }
    function pong() { ping(); throw ctx; }
    function f(a: string) {
      try { ping(); } catch (e) { return e.storage.grantUpload(a); }
    }
  `);
  expect(effects.functions["f"]!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
  expect(effects.functions["ping"]!.effects).toEqual([]);
  expect(effects.functions["pong"]!.effects).toEqual([]);

  // Same cycle as locals so thrown moves only on the callee-summary channel.
  const nested = await analyzeImportedTestRoot(`
    function f(a: string) {
      function ping() { pong(); }
      function pong() { ping(); throw ctx; }
      try { ping(); } catch (e) { return e.storage.grantUpload(a); }
    }
  `);
  expect(nested.functions["f"]!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
});

test("thrown-lane growth through a recursive partner is not a silent first-visit answer", async () => {
  // Both members throw only what the other threw, then pong adds ctx after
  // the recursive call. Pins exactness of the rethrow cycle, not
  // summaryEqual's thrown comparison (eager known-calls see joined even
  // when that comparison is deleted).
  const effects = await analyzeImportedTestRoot(`
    function ping() { try { pong(); } catch (e) { throw e; } }
    function pong() { try { ping(); } catch (e) { throw e; } throw ctx; }
    function f(a: string) {
      try { ping(); } catch (e) { return e.storage.grantUpload(a); }
    }
  `);
  expect(effects.functions["f"]!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
});

test("throw 1 plus a member call is the documented unknown-throw over-taint", async () => {
  // A PLAIN explicit throw is also unknown-throw. `throw 1; catch (e) {
  // return e.foo(); }` gains an envelope effect it does not need. Deliberate
  // — not a bug.
  const overTaintRoot = await normalizeSource(
    `
    function f() {
      try { throw 1; } catch (e) { return e.foo(); }
    }
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(analyzeModule(overTaintRoot, {}).functions["f"]!.effects.map(renderEffect)).toEqual([
    "calls foo (envelope)",
  ]);
});

test("Throw observes the operand and is not a return — no capability-laundering hole", async () => {
  const sigOf = async (body: string): Promise<string[]> =>
    (await analyzeImportedTestRoot(`function f(a: string) {\n  ${body}\n}\n`)).functions[
      "f"
    ]!.effects.map(renderEffect);

  // Operand effects are real: a capability call in the thrown value is recorded.
  expect(await sigOf("throw ctx.storage.grantUpload(a);")).toEqual([
    "calls storage.grantUpload (exact)",
  ]);

  // Discriminating row: throw is NOT `return <value>`. A thrown capability
  // must not appear as the function's result, and code after throw is
  // unreachable. Copying Return's arm would record the grant on the second
  // fixture and would treat `throw ctx` as returning a capability.
  expect(await sigOf("throw ctx;")).toEqual([]);
  expect(await sigOf("throw 1;\n  return ctx.storage.grantUpload(a);")).toEqual([]);
});

test("spread is not a refuse-the-kind default — analyzeModule walks the three sites", async () => {
  // Deleting `case "Spread"` reddens here: the default arm throws KST_UNSUPPORTED_SOURCE_FORM
  // `unsupported expression kind 'Spread'`. A code-only interp pin would not.
  const root = await normalizeSource(
    `
    function concat(xs) { return [...xs, 1]; }
    function merge(todo) { return { ...todo, pending: true }; }
    function apply(f, args) { return f(...args); }
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const effects = analyzeModule(root, {});
  expect(effects.functions["concat"]).toBeDefined();
  expect(effects.functions["merge"]).toBeDefined();
  expect(effects.functions["apply"]).toBeDefined();
});

test("use(...[c]) keeps the same storage exact as use(c) — a spread cannot launder a cap", async () => {
  // Mapping `argNodes` 1:1 treats the Spread as one argument (the array), so
  // `use`'s parameter is the array and `c.storage` vanishes from the envelope.
  const root = await normalizeSource(
    `
    import { CapabilityRoot as c } from "effects-test-capability";
    function use(x) { return x.storage.metadata("x"); }
    function viaDirect() { return use(c); }
    function viaSpread() { return use(...[c]); }
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const effects = analyzeModule(root, { capabilityImports: [{ local: "c", path: [] }] });
  const render = (name: string): string[] =>
    effects.functions[name]!.effects.map(renderEffect).sort();
  expect(render("viaDirect")).toContain("reads storage (exact)");
  expect(render("viaSpread")).toEqual(render("viaDirect"));
});

test("destructure / default / rest keep taint beside the direct-member form", async () => {
  const importedSigOf = async (source: string, name = "run"): Promise<string[]> =>
    (await analyzeImportedTestRoot(source)).functions[name]!.effects.map(renderEffect);

  const writeDirect = `function run() { return ctx.storage.grantUpload("v"); }`;
  const writeViaDb = `function run() { const { storage } = ctx; return storage.grantUpload("v"); }`;
  const writeViaDefault = `function update(c = ctx) { return c.storage.grantUpload("v"); }`;
  const writeViaRest = `function take(...xs) { return xs[0].storage.grantUpload("v"); }
function run() { return take(ctx); }`;
  const grantDirect = `function run(view) { return ctx.storage.grantUpload(view); }`;
  const grantViaStorage = `function run(view) { const { storage } = ctx; return storage.grantUpload(view); }`;

  const write = await importedSigOf(writeDirect);
  expect(write).toEqual(["calls storage.grantUpload (exact)"]);
  expect(await importedSigOf(writeViaDb)).toEqual(write);
  expect(await importedSigOf(writeViaDefault, "update")).toEqual(write);
  expect(await importedSigOf(writeViaRest)).toEqual(write);

  const grant = await importedSigOf(grantDirect);
  expect(grant).toEqual(["calls storage.grantUpload (exact)"]);
  expect(await importedSigOf(grantViaStorage)).toEqual(grant);

  const grantViaPatternDefault = await importedSigOf(
    `function run(view) { const { storage = ctx.storage } = {}; return storage.grantUpload(view); }`,
  );
  expect(grantViaPatternDefault).toContain("calls storage.grantUpload (exact)");
});

test("a capability called in a default publishes where the default runs", async () => {
  const helper = `function helper(c = ctx.storage.grantUpload("v")) { return [c]; }`;
  const sigOf = async (source: string, name: string): Promise<string[]> =>
    (await analyzeImportedTestRoot(source)).functions[name]!.effects.map(renderEffect);
  const write = ["calls storage.grantUpload (exact)"];

  expect(await sigOf(helper, "helper")).toEqual(write);
  expect(await sigOf(`${helper}\nfunction run() { return helper(); }`, "run")).toEqual(write);
  expect(await sigOf(`${helper}\nfunction run(v) { return helper(v); }`, "run")).toEqual(write);
  expect(await sigOf(`${helper}\nfunction run() { return helper(() => 1); }`, "run")).toEqual([]);
});

test("a caller that omits a defaulted capability argument publishes the callee write", async () => {
  // #871 named proving check + control, and the supplied-actual rule (it must not
  // join the default). Both must hold; trading one for the other is not a fix.
  const helper = `function helper(c = ctx) { return c.storage.grantUpload("v"); }`;
  const sigOf = async (source: string, name: string): Promise<string[]> =>
    (await analyzeImportedTestRoot(source)).functions[name]!.effects.map(renderEffect);

  const helperWrite = await sigOf(helper, "helper");
  expect(helperWrite).toEqual(["calls storage.grantUpload (exact)"]);

  // #871 named check: omitted actual uses the default.
  expect(await sigOf(`${helper}\nfunction run() { return helper(); }`, "run")).toEqual(helperWrite);

  // #871 control / supplied-actual rule: a supplied non-capability actual does not join ctx.
  expect(await sigOf(`${helper}\nfunction run() { return helper(plain); }`, "run")).toEqual([]);
  expect(await sigOf(`${helper}\nfunction run() { return helper(1); }`, "run")).toEqual([]);
  expect(
    await sigOf(`${helper}\nfunction run() { const local = 1; return helper(local); }`, "run"),
  ).toEqual([]);
  // null is defined — JS does not fire the default.
  expect(await sigOf(`${helper}\nfunction run() { return helper(null); }`, "run")).toEqual([]);

  // Case 1: definite undefined is the omitted-slot actual, not PLAIN.
  expect(await sigOf(`${helper}\nfunction run() { return helper(undefined); }`, "run")).toEqual(
    helperWrite,
  );
  expect(
    await sigOf(`${helper}\nfunction run() { const u = undefined; return helper(u); }`, "run"),
  ).toEqual(helperWrite);
  expect(await sigOf(`${helper}\nfunction run() { return helper(void 0); }`, "run")).toEqual(
    helperWrite,
  );
  expect(await sigOf(`${helper}\nfunction run() { return helper(void ctx); }`, "run")).toEqual(
    helperWrite,
  );
  expect(
    await sigOf(`${helper}\nfunction run() { return helper(...[undefined]); }`, "run"),
  ).toEqual(helperWrite);
  // Unknown arity → absent slot → case 1.
  expect(await sigOf(`${helper}\nfunction run() { return helper(...[]); }`, "run")).toEqual(
    helperWrite,
  );

  // Case 3: present but possibly undefined still joins the default.
  expect(
    await sigOf(
      `${helper}\nfunction run(flag) { return helper(flag ? helper : undefined); }`,
      "run",
    ),
  ).toEqual(helperWrite);
  expect(
    await sigOf(`${helper}\nfunction run(flag) { return helper(flag ? 1 : undefined); }`, "run"),
  ).toEqual(helperWrite);
  expect(
    await sigOf(`${helper}\nfunction run(flag) { return helper(flag ? ctx : undefined); }`, "run"),
  ).toEqual(helperWrite);
  // Public-entry non-defaulted formal is PLAIN ⊔ UNDEF so a forward is case 3.
  expect(await sigOf(`${helper}\nfunction run(x) { return helper(x); }`, "run")).toEqual(
    helperWrite,
  );

  // Site 1: missing field is JS undefined on complete and incomplete structs.
  expect(
    await sigOf(`${helper}\nfunction run() { const obj = {}; return helper(obj.missing); }`, "run"),
  ).toEqual(helperWrite);
  expect(
    await sigOf(
      `${helper}\nfunction run() { const extra = { a: 1 }; const o = { ...extra }; return helper(o.missing); }`,
      "run",
    ),
  ).toEqual(helperWrite);

  // Site 2: missing index / destructure element.
  expect(
    await sigOf(`${helper}\nfunction run() { const a = []; return helper(a[0]); }`, "run"),
  ).toEqual(helperWrite);
  expect(
    await sigOf(`${helper}\nfunction run() { const { m } = {}; return helper(m); }`, "run"),
  ).toEqual(helperWrite);
  expect(
    await sigOf(`${helper}\nfunction run() { const [m] = []; return helper(m); }`, "run"),
  ).toEqual(helperWrite);

  // Site 3: fallthrough and bare `return;` are JS undefined.
  expect(
    await sigOf(`${helper}\nfunction getU() {}\nfunction run() { return helper(getU()); }`, "run"),
  ).toEqual(helperWrite);
  expect(
    await sigOf(
      `${helper}\nfunction getU() { return; }\nfunction run() { return helper(getU()); }`,
      "run",
    ),
  ).toEqual(helperWrite);

  // Site 4: internal omitted non-defaulted arg is undefined. A defaulted
  // non-capability formal stays the default (SAFE: no write).
  expect(
    await sigOf(
      `${helper}\nfunction run(x) { return helper(x); }\nfunction wrap() { return run(); }`,
      "wrap",
    ),
  ).toEqual(helperWrite);
  expect(
    await sigOf(
      `${helper}\nfunction run(x = 1) { return helper(x); }\nfunction wrap() { return run(); }`,
      "wrap",
    ),
  ).toEqual([]);

  // Site 5: unknown-iterable elements may be undefined. Empty array, string
  // chars, and a non-iterable do not convert.
  expect(
    await sigOf(
      `${helper}\nfunction run() { for (const x of new Set([undefined])) return helper(x); }`,
      "run",
    ),
  ).toEqual(helperWrite);
  expect(
    await sigOf(`${helper}\nfunction run(xs) { for (const x of xs) return helper(x); }`, "run"),
  ).toEqual(helperWrite);
  expect(
    await sigOf(
      `${helper}\nfunction run(xs) { for (const x of xs) return helper(x); }\nfunction wrap() { return run([undefined]); }`,
      "wrap",
    ),
  ).toEqual(helperWrite);
  expect(
    await sigOf(`${helper}\nfunction run() { for (const x of []) return helper(x); }`, "run"),
  ).toEqual([]);
  expect(
    await sigOf(`${helper}\nfunction run() { for (const x of "ab") return helper(x); }`, "run"),
  ).toEqual([]);
  expect(
    await sigOf(
      `${helper}\nfunction getIt() { return 1; }\nfunction run() { for (const x of getIt()) return helper(x); }`,
      "run",
    ),
  ).toEqual([]);

  // Yield resume value may be undefined (`g.next()` with no argument).
  expect(await sigOf(`${helper}\nfunction* g() { return helper(yield); }`, "g")).toEqual(
    helperWrite,
  );
  expect(
    await sigOf(`${helper}\nfunction* g() { const x = yield; return helper(x); }`, "g"),
  ).toEqual(helperWrite);
});

test("defined members do not look like UNDEF (#880)", async () => {
  // A member the interpreted runtime treats as defined must not fold to UNDEF,
  // or a defaulted capability parameter publishes a write the runtime never
  // performs. Object.prototype and unlisted Array/Set names are absent on
  // interp (`readProperty` is own-only) — those still fire the default.
  const helper = `function helper(c = ctx) { return c.storage.grantUpload("v"); }`;
  const sigOf = async (source: string, name = "run"): Promise<string[]> =>
    (await analyzeImportedTestRoot(source)).functions[name]!.effects.map(renderEffect);
  const wrap = (body: string): string => `${helper}\nfunction run() { ${body} }`;
  const write = ["calls storage.grantUpload (exact)"];

  // Interp-defined members — must publish [].
  expect(await sigOf(wrap("const xs = [1, 2, 3]; return helper(xs.length);"))).toEqual([]);
  expect(await sigOf(wrap("return helper([].length);"))).toEqual([]);
  expect(await sigOf(wrap("return helper([].push);"))).toEqual([]);
  expect(
    await sigOf(wrap("const xs = [1, 2, 3]; const { length } = xs; return helper(length);")),
  ).toEqual([]);
  expect(await sigOf(wrap("return helper(new Set().size);"))).toEqual([]);
  expect(await sigOf(wrap("return helper(new Set([undefined]).size);"))).toEqual([]);

  // Post-spread known keys (same struct-model class; not a lattice widen).
  expect(await sigOf(wrap("const extra = { a: 1 }; return helper({ ...extra }.a);"))).toEqual([]);
  expect(await sigOf(wrap("const extra = { b: 1 }; return helper({ ...extra, a: 1 }.a);"))).toEqual(
    [],
  );

  // Interp treats these as absent — default fires; must keep publishing. Outside a relaxed unit a
  // gap member (`toString`, `toSorted`) refuses KST_INTERPRETED_FORM_UNSUPPORTED at the read: no continuation, so UNDEF
  // over-approximates it soundly, and `typeof` of it analyzes as before.
  expect(await sigOf(wrap("const xs = [1]; return helper(xs.toSorted);"))).toEqual(write);
  expect(
    await sigOf(
      wrap('const xs = [1]; if (typeof xs.toSorted === "undefined") return helper(); return 1;'),
    ),
  ).toEqual(write);
  expect(await sigOf(wrap("return helper(({}).toString);"))).toEqual(write);
  expect(await sigOf(wrap("return helper([].toString);"))).toEqual(write);
  expect(await sigOf(wrap("return helper([].values);"))).toEqual(write);
  expect(await sigOf(wrap("return helper([].toReversed);"))).toEqual(write);
  expect(
    await sigOf(wrap("const extra = { a: 1 }; return helper({ ...extra }.toString);")),
  ).toEqual(write);
  expect(
    await sigOf(`${helper}\nconst el = <Text />;\nfunction run() { return helper(el.toString); }`),
  ).toEqual(write);
  // `constructor` is BLOCKED_KEYS / KST_PROTOTYPE_MEMBER_AT_RUNTIME — throw, not a defined value.
  // Modelling the throw is out of scope; publishing is the safe over-claim.
  expect(await sigOf(wrap("const obj = {}; return helper(obj.constructor);"))).toEqual(write);

  // Shape is not a blanket "every name is defined": object has no length/push/size.
  expect(await sigOf(wrap("return helper(({}).length);"))).toEqual(write);
  expect(await sigOf(wrap("return helper(({}).push);"))).toEqual(write);
  expect(await sigOf(wrap("return helper(({}).size);"))).toEqual(write);

  // Incomplete array: NF child index after a spread is not a runtime slot.
  expect(await sigOf(wrap("return helper([...[], 1][1]);"))).toEqual(write);
  expect(await sigOf(wrap("const [, x] = [...[], 1]; return helper(x);"))).toEqual(write);

  // Object rest is a plain object; array rest stays an array.
  expect(
    await sigOf(wrap("const xs = [1, 2, 3]; const { ...rest } = xs; return helper(rest.length);")),
  ).toEqual(write);
  expect(
    await sigOf(wrap("const xs = [1, 2, 3]; const { ...rest } = xs; return helper(rest.push);")),
  ).toEqual(write);
  expect(await sigOf(wrap("const { ...r } = new Set(); return helper(r.size);"))).toEqual(write);
  expect(await sigOf(wrap("const { ...r } = new Set(); return helper(r.has);"))).toEqual(write);
  expect(
    await sigOf(wrap("const xs = [1, 2, 3]; const [...rest] = xs; return helper(rest.length);")),
  ).toEqual([]);

  // Five named controls plus the public for-of over-declaration. None may move.
  expect(await sigOf(wrap("return helper(undefined);"))).toEqual(write);
  expect(await sigOf(wrap("const obj = {}; return helper(obj.missing);"))).toEqual(write);
  expect(await sigOf(wrap("return helper(1);"))).toEqual([]);
  expect(await sigOf(wrap("return helper(plain);"))).toEqual([]);
  expect(await sigOf(wrap("return helper(null);"))).toEqual([]);
  expect(
    await sigOf(`${helper}\nfunction run(xs) { for (const x of xs) return helper(x); }`),
  ).toEqual(write);
});

test("unmodellable method-result publishes envelope, not exact (#880 residue)", async () => {
  // `[undefined].at` is a defined MethodRef. The *result* of calling it
  // is unmodelled — the analyzer cannot tell defined from missing. That is
  // UNKNOWN, not UNDEF and not PLAIN. Bind joins the default at envelope
  // tier: a suppressed write (`[]`) is gate-unsafe, an exact write is a
  // false confident claim.
  const helper = `function helper(c = ctx) { return c.storage.grantUpload("v"); }`;
  const sigOf = async (source: string, name = "run"): Promise<string[]> =>
    (await analyzeImportedTestRoot(source)).functions[name]!.effects.map(renderEffect);
  const wrap = (body: string): string => `${helper}\nfunction run() { ${body} }`;
  const envelope = ["calls storage.grantUpload (envelope)"];
  const write = ["calls storage.grantUpload (exact)"];

  expect(await sigOf(wrap("return helper([undefined].at(0));"))).toEqual(envelope);
  expect(await sigOf(wrap("return helper([].pop());"))).toEqual(envelope);
  // Member of an UNKNOWN result stays UNKNOWN (does not refuse KST_UNSUPPORTED_SOURCE_FORM).
  expect(await sigOf(wrap("const x = [undefined].at(0); return helper(x.foo);"))).toEqual(envelope);

  // Definite undefined is still exact — UNKNOWN is not a rewrite of UNDEF.
  expect(await sigOf(wrap("const obj = {}; return helper(obj.missing);"))).toEqual(write);
  // The MethodRef itself remains a defined member.
  expect(await sigOf(wrap("return helper([].at);"))).toEqual([]);

  // A defaulted closure holds capture loc ids, not Abs values. Degrade
  // must taint the fn so its summary is envelope, not a false exact write.
  // `defaultedFn` — default may run (`[undefined].at(0)`). `defaultedFnDefined`
  // — default does not run at runtime (`[1].at(0)` is 1; `1()` throws). Both
  // must be envelope: the analyzer cannot tell them apart.
  const fnHelper = `function helper(f = () => ctx.storage.grantUpload("v")) { return f(); }`;
  expect(await sigOf(`${fnHelper}\nfunction run() { return helper([undefined].at(0)); }`)).toEqual(
    envelope,
  );
  expect(await sigOf(`${fnHelper}\nfunction run() { return helper([1].at(0)); }`)).toEqual(
    envelope,
  );
  expect(
    await sigOf(`function helper(f) { return f(); }\nfunction run() { return helper([1].at(0)); }`),
  ).toEqual([]);
  expect(
    await sigOf(
      `function helper(o = { c: ctx }) { return o.c.storage.grantUpload("v"); }\nfunction run() { return helper([undefined].at(0)); }`,
    ),
  ).toEqual(envelope);

  // Store channel. A marked default that writes ctx (or a writer) into a
  // cell the analyzer keeps. Tag-total degrade left postStore exact; the
  // invariant is every authority channel leaving the marked summary.
  // Four-row control: UNKNOWN-join transports an undegraded store snapshot.
  // helper(1) staying [] proves this is not "the default is always analyzed".
  const stash = (call: string): string => `function run() {
  let held = 0;
  function helper(f = () => { held = ctx; }) { return f(); }
  ${call}
  return held.storage.grantUpload("v");
}`;
  expect(await sigOf(stash("helper([1].at(0));"))).toEqual(envelope);
  expect(await sigOf(stash("helper([undefined].at(0));"))).toEqual(envelope);
  expect(await sigOf(stash("helper(1);"))).toEqual([]);
  expect(await sigOf(stash("helper(undefined);"))).toEqual(write);

  expect(
    await sigOf(`function run() {
  let later = () => 0;
  function helper(f = () => { later = () => ctx.storage.grantUpload("v"); }) { return f(); }
  helper([1].at(0));
  return later();
}`),
  ).toEqual(envelope);
  expect(
    await sigOf(`function run() {
  function helper(slot, f = () => { slot = ctx; }) { f(); return slot; }
  return helper(0, [1].at(0)).storage.grantUpload("v");
}`),
  ).toEqual(envelope);
  expect(
    await sigOf(`function run() {
  let held = 0;
  function helper(f = () => { function inner() { held = ctx; } inner(); }) { return f(); }
  helper([1].at(0));
  return held.storage.grantUpload("v");
}`),
  ).toEqual(envelope);

  // Session channel has two sub-channels. The sessionCellThenAssign
  // pins fact-value marking: helper does not write `cell`; the write appears
  // only after `cell = ctx` reclose may-invokes the absorbed fact. Copying
  // `alt.store` through still leaves that row green. The doorAt1 case
  // pins `alt.store`: helper writes `held = ctx` and `sink(() => held)` so
  // an undegraded alt.store snapshot overwrites the degraded postStore and
  // the later write becomes exact. `sink(() => update)` with no later
  // assign is the effects channel — already envelope before this degrade.
  // helper(1) staying [] on both cases is the distinct-path control
  // (not "the default is always analyzed").
  const sessionCell = (call: string, assign: boolean): string => `function run(sink) {
  let cell = 0;
  function helper(f = () => { sink(() => cell.storage.grantUpload("v")); }) { return f(); }
  ${call}
  ${assign ? "cell = ctx;" : ""}
}`;
  expect(await sigOf(sessionCell("helper([1].at(0));", true))).toEqual(envelope);
  expect(await sigOf(sessionCell("helper(1);", true))).toEqual([]);
  expect(await sigOf(sessionCell("helper([1].at(0));", false))).toEqual([]);

  const doorAt = (call: string): string => `function run(sink) {
  let held = 0;
  function helper(f = () => { held = ctx; sink(() => held); }) { return f(); }
  ${call}
  return held.storage.grantUpload("v");
}`;
  expect(await sigOf(doorAt("helper([1].at(0));"))).toEqual([
    "calls storage.grantUpload (envelope)",
    "reads ctx.* (envelope)",
    "writes ctx.* (envelope)",
  ]);
  expect(await sigOf(doorAt("helper(1);"))).toEqual([]);
});

test("ctx.storage has the closed metadata/grantUpload effect vocabulary", async () => {
  const root = await normalizeSource(
    `
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const inspect = (ref) => ctx.storage.metadata(ref);
    const upload = (view) => ctx.storage.grantUpload(view);
    const unknown = () => ctx.storage.foo();
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const effects = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });

  expect(effects.functions["inspect"]!.effects.map(renderEffect)).toEqual([
    "reads storage (exact)",
  ]);
  expect(effects.functions["upload"]!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
  expect(effects.functions["unknown"]!.effects.map(renderEffect)).toEqual([
    "reads storage.* (envelope)",
    "writes storage.* (envelope)",
  ]);
});

test("primitive-member misses publish exact writes (#881)", async () => {
  // Five shapes that published [] while the runtime writes. A number/string
  // shape (or rest-of-PLAIN as `{}`) makes the missing key UNDEF at exact
  // tier. UNKNOWN would degrade all five to envelope.
  const helper = `function helper(c = ctx) { return c.storage.grantUpload("v"); }`;
  const sigOf = async (source: string, name = "run"): Promise<string[]> =>
    (await analyzeImportedTestRoot(source)).functions[name]!.effects.map(renderEffect);
  const wrap = (body: string): string => `${helper}\nfunction run() { ${body} }`;
  const write = ["calls storage.grantUpload (exact)"];

  expect(await sigOf(wrap('return helper("hi".foo);'))).toEqual(write);
  expect(await sigOf(wrap("return helper((1).foo);"))).toEqual(write);
  expect(await sigOf(wrap('return helper("ab"[2]);'))).toEqual(write);
  expect(await sigOf(wrap("const { ...r } = new Map(); return helper(r.size);"))).toEqual(write);
  expect(await sigOf(wrap("const { ...r } = new Map(); return helper(r.get);"))).toEqual(write);
  expect(await sigOf(wrap('const { ...r } = "hi"; return helper(r.length);'))).toEqual(write);
  expect(await sigOf(wrap("const { ...r } = new Date(); return helper(r.getTime);"))).toEqual(
    write,
  );
  expect(await sigOf(wrap("for (const x of new Set([1])) return helper(x.length);"))).toEqual(
    write,
  );

  // Defined neighbours the same productions cover — must stay [].
  expect(await sigOf(wrap('return helper("hi".length);'))).toEqual([]);
  expect(await sigOf(wrap("return helper((1).toFixed);"))).toEqual([]);
  expect(await sigOf(wrap('return helper("ab"[0]);'))).toEqual([]);
  expect(await sigOf(wrap("return helper(new Map().size);"))).toEqual([]);

  // A key of an unshaped value may be missing, and a built-in instance has no shape.
  expect(await sigOf(wrap("return helper(new Date().getTime);"))).toEqual(write);

  // #880 confinement. Same measurements as the unchanged table.
  expect(await sigOf(wrap("return helper(1);"))).toEqual([]);
  expect(await sigOf(wrap("return helper(plain);"))).toEqual([]);
  expect(await sigOf(wrap("return helper(null);"))).toEqual([]);
});

test("aliased Set constructor publishes the same write as the direct spelling (#881)", async () => {
  // constructedSetAbs was name-gated on Ident "Set". `const S = Set; new S(...)`
  // resolved to PLAIN and evaded the remodel. Gate on the resolved callee.
  const helper = `function helper(c = ctx) { return c.storage.grantUpload("v"); }`;
  const sigOf = async (source: string, name = "run"): Promise<string[]> =>
    (await analyzeImportedTestRoot(source)).functions[name]!.effects.map(renderEffect);
  const write = ["calls storage.grantUpload (exact)"];

  expect(
    await sigOf(
      `${helper}\nfunction run() { for (const x of new Set([undefined])) return helper(x); }`,
    ),
  ).toEqual(write);
  expect(
    await sigOf(
      `${helper}\nfunction run() { const S = Set; for (const x of new S([undefined])) return helper(x); }`,
    ),
  ).toEqual(write);

  // Controls: not `new Map().values()` (that is already envelope). These stay [].
  expect(
    await sigOf(`${helper}\nfunction run() { for (const x of new Map()) return helper(x); }`),
  ).toEqual([]);
  expect(
    await sigOf(`${helper}\nfunction run() { for (const x of new WeakSet()) return helper(x); }`),
  ).toEqual([]);

  expect(await sigOf(`${helper}\nfunction run() { return helper(1); }`)).toEqual([]);
  expect(
    await sigOf(`${helper}\nfunction run() { const local = 1; return helper(local); }`),
  ).toEqual([]);
  expect(await sigOf(`${helper}\nfunction run() { return helper(plain); }`)).toEqual([]);
  expect(await sigOf(`${helper}\nfunction run() { return helper(null); }`)).toEqual([]);
});

test("a for loop publishes the effects of its init, test, body and update", async () => {
  const effectsOf = async (body: string) => {
    const root = await normalizeSource(
      `
      let total = 0;
      let seen = 0;
      let limit = 3;
      let started = 0;
      const run = () => { ${body} };
    `,
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    return analyzeModule(root).functions["run"]!.effects.map(renderEffect).sort();
  };
  expect(await effectsOf("for (started = 1; seen < limit; seen++) { total += 1; }")).toEqual([
    "reads module:limit (exact)",
    "reads module:seen (exact)",
    "reads module:total (exact)",
    "writes module:seen (exact)",
    "writes module:started (exact)",
    "writes module:total (exact)",
  ]);
  // A local loop binding is not a module effect; the body write still is.
  expect(await effectsOf("for (let i = 0; i < 2; i++) { total = i; }")).toEqual([
    "writes module:total (exact)",
  ]);
  // An update reached only through continue is still published.
  expect(await effectsOf("for (let i = 0; i < 2; seen += i) { continue; }")).toEqual([
    "reads module:seen (exact)",
    "writes module:seen (exact)",
  ]);
});

test("an update expression reads and writes its module cell like compound assignment", async () => {
  const effectsOf = async (body: string) => {
    const root = await normalizeSource(
      `
      let nextId = 0;
      const makeId = () => { ${body} };
    `,
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    return analyzeModule(root).functions["makeId"]!.effects.map(renderEffect);
  };
  const compound = await effectsOf("nextId += 1; return nextId;");
  expect(compound).toEqual(["reads module:nextId (exact)", "writes module:nextId (exact)"]);
  expect(await effectsOf("return nextId++;")).toEqual(compound);
  expect(await effectsOf("return --nextId;")).toEqual(compound);
  await expect(
    normalizeSource(
      `
    const nextId = 0;
    const makeId = () => nextId++;
  `,
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    ).then((root) => analyzeModule(root)),
  ).rejects.toMatchObject({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
    message: expect.stringContaining("assignment to immutable module binding 'nextId'"),
  });
});

test("annotations, typeof queries, computed type keys and type arguments leave signatures unchanged", async () => {
  // `seen` (module state) and `KEY` are named only by types in `notify`; `hits` is read at runtime.
  const untyped = `
let seen = 0;
let hits = 0;
const KEY = "k";
function id(v) { return v; }
function notify(task, n) {
  const total = id(n) + hits;
  const peek = 0;
  ctx.email.send({ task: task.k, total, peek });
  return total;
}
function bump() { seen = seen + 1; return seen; }
`;
  const typed = `
let seen = 0;
let hits = 0;
const KEY = "k";
function id<T>(v: T): T { return v; }
function notify(task: { [KEY]: string }, n: number): typeof hits {
  const total: typeof n = id<number>(n) + hits;
  const peek: typeof seen = 0;
  ctx.email.send({ task: task.k, total, peek });
  return total;
}
function bump(): typeof seen { seen = seen + 1; return seen; }
`;
  const rendered = async (source: string) => {
    const effects = await analyzeImportedTestRoot(source);
    return {
      functions: Object.fromEntries(
        Object.entries(effects.functions).map(([name, sig]) => [
          name,
          sig.effects.map(renderEffect).sort(),
        ]),
      ),
      callEdges: effects.callEdges,
      moduleState: effects.moduleState,
    };
  };
  const annotated = await rendered(typed);
  expect(annotated).toEqual(await rendered(untyped));
  expect(annotated.functions["notify"]).toEqual([
    "calls email.send (exact)",
    "reads module:hits (exact)",
  ]);
  // The analysis never reads below a type edge: a copy whose type subtrees throw on any read
  // analyzes the same.
  const root = await normalizeTestSource(
    `import { CapabilityRoot as ctx } from "effects-test-capability";\n${typed}`,
    SIGNATURE_SYNTHETIC_FOREIGN_LOCALS,
  );
  const poisoned = poisonTypeEdges(root);
  expect(poisoned.count).toBeGreaterThanOrEqual(8);
  const effects = analyzeModule(poisoned.node, IMPORTED_TEST_ROOT);
  expect({
    functions: Object.fromEntries(
      Object.entries(effects.functions).map(([name, sig]) => [
        name,
        sig.effects.map(renderEffect).sort(),
      ]),
    ),
    callEdges: effects.callEdges,
    moduleState: effects.moduleState,
  }).toEqual(annotated);
});

test("effects analysis of the type corpus never reads below a type edge", async () => {
  const corpus = new URL("../../nf-transform/test/fixtures/type-corpus/", import.meta.url);
  const outcome = (root: Parameters<typeof analyzeModule>[0]) => {
    try {
      const effects = analyzeModule(root);
      return {
        functions: Object.fromEntries(
          Object.entries(effects.functions).map(([name, sig]) => [
            name,
            sig.effects.map(renderEffect).sort(),
          ]),
        ),
        callEdges: effects.callEdges,
        moduleState: effects.moduleState,
      };
    } catch (error) {
      return { refused: (error as { code?: string }).code ?? String(error) };
    }
  };
  let analyzed = 0;
  let poisonedEdges = 0;
  for (const name of readdirSync(corpus)
    .filter((file) => /\.tsx?$/u.test(file))
    .sort()) {
    const root = await normalizeSource(readFileSync(new URL(name, corpus), "utf8"), {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const poisoned = poisonTypeEdges(root);
    poisonedEdges += poisoned.count;
    const plain = outcome(root);
    if (!("refused" in plain)) analyzed += 1;
    expect(outcome(poisoned.node), name).toEqual(plain);
  }
  expect(analyzed).toBeGreaterThan(5);
  expect(poisonedEdges).toBeGreaterThan(50);
});
