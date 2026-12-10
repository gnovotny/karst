import { normalizeSource } from "@karst/nf-transform/normalize-source";
import type { NormNode } from "@karst/nf-core";
import { describe, expect, it } from "vitest";
import { decodeDatabaseCall, drizzle, find, resolveDatabaseImports } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function expression(source: string, prelude = ""): Promise<NormNode> {
  const root = await normalizeSource(
    `async function run(args) { "use server"; ${prelude} ${source}; }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const fn = root.children.find((node) => node.kind === "FuncDecl")!;
  const block = fn.children.find((node) => node.kind === "Block")!;
  return block.children.at(-1)!.children[0]!;
}

const decodeOptions = {
  databaseLocals: ["db"],
  tables: [
    { local: "tasks", entity: "Task" },
    { local: "boards", entity: "Board" },
  ],
  operators: [{ local: "eq", operator: "eq" as const }],
  argsRoots: ["args"],
};

const rawDecodeOptions = {
  ...decodeOptions,
  operators: [...decodeOptions.operators, { local: "rawSql", operator: "sql" as const }],
};

describe("database import resolution", () => {
  it("exposes the collection API without retired database bindings", async () => {
    const runtime = await import("../src/index");
    expect(runtime.collection).toBeTypeOf("function");
    expect(runtime.find).toBeTypeOf("function");
    expect(runtime).not.toHaveProperty("DB");
    expect(runtime).not.toHaveProperty("entity");
    expect(runtime).not.toHaveProperty("t");
  });

  it("follows aliases to the gate-owned generated-schema export", () => {
    expect(
      resolveDatabaseImports(
        [
          { local: "work", imported: "tasks", specifier: "./schema" },
          { local: "equals", imported: "eq", specifier: "drizzle-orm" },
        ],
        [{ specifier: "./schema", exported: "tasks", entity: "Task" }],
      ),
    ).toEqual({
      tables: [{ local: "work", entity: "Task" }],
      operators: [{ local: "equals", operator: "eq" }],
      unresolved: [],
    });
  });

  it("does not treat collection operations or retired helper exports as pure Drizzle imports", () => {
    expect(
      resolveDatabaseImports(
        [
          { local: "equals", imported: "eq", specifier: "karst/db" },
          { local: "asTable", imported: "alias", specifier: "karst/db" },
          { local: "total", imported: "count", specifier: "karst/db" },
        ],
        [],
      ),
    ).toEqual({
      tables: [],
      operators: [],
      unresolved: [],
    });
  });

  it("reports an ambiguous generated export instead of choosing an entity", () => {
    const binding = { local: "rows", imported: "rows", specifier: "./schema" };
    expect(
      resolveDatabaseImports(
        [binding],
        [
          { specifier: "./schema", exported: "rows", entity: "Task" },
          { specifier: "./schema", exported: "rows", entity: "Board" },
        ],
      ),
    ).toEqual({ tables: [], operators: [], unresolved: [binding] });
  });

  it("does not retain the first exact answer when an import local is duplicated", () => {
    const first = { local: "rows", imported: "tasks", specifier: "./schema" };
    const second = { local: "rows", imported: "boards", specifier: "./schema" };
    expect(
      resolveDatabaseImports(
        [first, second],
        [
          { specifier: "./schema", exported: "tasks", entity: "Task" },
          { specifier: "./schema", exported: "boards", entity: "Board" },
        ],
      ),
    ).toEqual({ tables: [], operators: [], unresolved: [first, second] });
  });

  it("recognizes the pure aggregate roster without treating it as unresolved authority", () => {
    const names = ["count", "sum", "avg", "min", "max", "countDistinct", "sql", "gt"] as const;
    expect(
      resolveDatabaseImports(
        names.map((imported) => ({
          local: `local_${imported}`,
          imported,
          specifier: "drizzle-orm",
        })),
        [],
      ),
    ).toEqual({
      tables: [],
      operators: names.map((operator) => ({ local: `local_${operator}`, operator })),
      unresolved: [],
    });
  });

  it("recognizes pg-core alias as a pure operator", () => {
    expect(
      resolveDatabaseImports(
        [{ local: "asTable", imported: "alias", specifier: "drizzle-orm/pg-core" }],
        [],
      ),
    ).toEqual({
      tables: [],
      operators: [{ local: "asTable", operator: "alias" }],
      unresolved: [],
    });
  });
});

describe("Drizzle NF decoding", () => {
  it.each(["selectDistinct", "selectDistinctOn"])("accounts for %s reads", async (method) => {
    expect(
      decodeDatabaseCall(await expression(`db.${method}().from(tasks)`), decodeOptions)?.effects,
    ).toEqual([{ kind: "reads", subject: "Task", tier: "exact" }]);
  });

  it("accounts for CTE reach and mutation returning reads, and decodes no $count", async () => {
    expect(
      decodeDatabaseCall(
        await expression("db.$count(tasks, eq(tasks.id, args.id))"),
        decodeOptions,
      ),
    ).toBeNull();
    expect(
      decodeDatabaseCall(await expression("db.with(args.cte).select().from(tasks)"), decodeOptions)
        ?.effects,
    ).toEqual([
      { kind: "reads", subject: "Task", tier: "exact" },
      { kind: "reads", subject: "db.*", tier: "envelope" },
    ]);
    expect(
      decodeDatabaseCall(
        await expression("db.insert(tasks).values({title:args.title}).returning()"),
        decodeOptions,
      )?.effects,
    ).toEqual([
      { kind: "writes", subject: "Task", tier: "exact", fields: ["title"] },
      { kind: "reads", subject: "Task", tier: "exact" },
    ]);
  });
  it("decodes an exact update", async () => {
    const call = await expression(
      "db.update(tasks).set({ status: args.to }).where(eq(tasks.id, args.taskId))",
    );
    expect(decodeDatabaseCall(call, decodeOptions)).toEqual({
      operation: "update",
      effects: [{ kind: "writes", subject: "Task", tier: "exact", fields: ["status"] }],
    });
  });

  it.each([
    [
      "duplicate where",
      "db.update(tasks).set({ status: args.to }).where(eq(tasks.id, args.taskId)).where(eq(tasks.status, args.to))",
    ],
    [
      "$dynamic duplicate where",
      "db.update(tasks).set({ status: args.to }).$dynamic().where(eq(tasks.id, args.taskId)).where(eq(tasks.status, args.to))",
    ],
  ])("does not derive a single-row subject through %s", async (_name, source) => {
    const call = await expression(source);
    expect(decodeDatabaseCall(call, decodeOptions)).toEqual({
      operation: "update",
      effects: [{ kind: "writes", subject: "Task", tier: "exact", fields: ["status"] }],
    });
  });

  it("widens an unresolved table value to db.*", async () => {
    const call = await expression("db.update(dynamic).set({ status: args.to })");
    expect(decodeDatabaseCall(call, decodeOptions)).toEqual({
      operation: "update",
      effects: [{ kind: "writes", subject: "db.*", tier: "entity", fields: ["status"] }],
    });
  });

  it("emits both conditional table targets at entity tier", async () => {
    const call = await expression(
      "db.delete(args.board ? boards : tasks).where(eq(tasks.id, args.id))",
    );
    expect(decodeDatabaseCall(call, decodeOptions)?.effects).toEqual([
      { kind: "writes", subject: "Board", tier: "entity" },
      { kind: "writes", subject: "Task", tier: "entity" },
    ]);
  });

  it("prices raw execute as read and write db.* at envelope tier", async () => {
    const call = await expression("db.execute(args.statement)");
    expect(decodeDatabaseCall(call, decodeOptions)).toEqual({
      operation: "execute",
      effects: [
        { kind: "reads", subject: "db.*", tier: "envelope" },
        { kind: "writes", subject: "db.*", tier: "envelope" },
      ],
    });
  });

  it("keeps relational query properties wide until step 5 provides export identity", async () => {
    const call = await expression("db.query.tasks.findMany({})");
    expect(decodeDatabaseCall(call, decodeOptions)).toEqual({
      operation: "select",
      effects: [{ kind: "reads", subject: "db.*", tier: "entity" }],
    });
  });

  it("does not let aliases or dynamic relation configs understate the database-wide read", async () => {
    const aliasedOptions = {
      ...decodeOptions,
      tables: [{ local: "tasks", entity: "Board" }],
    };
    for (const call of [
      await expression("db.query.tasks.findMany({ with: { board: true } })"),
      await expression("db.query.tasks.findMany(args.options)"),
    ]) {
      expect(decodeDatabaseCall(call, aliasedOptions)).toEqual({
        operation: "select",
        effects: [{ kind: "reads", subject: "db.*", tier: "entity" }],
      });
    }
  });

  it("adds update from and join sources as reads", async () => {
    const call = await expression(
      "db.update(tasks).set({ status: args.to }).from(boards).leftJoin(dynamic, eq(tasks.id, boards.id))",
    );
    expect(decodeDatabaseCall(call, decodeOptions)?.effects).toEqual([
      { kind: "writes", subject: "Task", tier: "exact", fields: ["status"] },
      { kind: "reads", subject: "Board", tier: "exact" },
      { kind: "reads", subject: "db.*", tier: "entity" },
    ]);
  });

  it("widens expression-position raw SQL reads while retaining the exact update target", async () => {
    const call = await expression(
      "db.update(tasks).set({ status: args.to }).where(rawSql`exists (select 1 from app.secret)`)",
    );
    expect(decodeDatabaseCall(call, rawDecodeOptions)?.effects).toEqual([
      { kind: "writes", subject: "Task", tier: "exact", fields: ["status"] },
      { kind: "reads", subject: "db.*", tier: "envelope" },
    ]);
  });

  it("cannot understate a tagged SQL fragment carried through a local alias", async () => {
    const call = await expression(
      "db.update(tasks).set({ status: args.to }).where(fragment`exists (select 1 from app.secret)`)",
      "const fragment = rawSql;",
    );
    expect(decodeDatabaseCall(call, decodeOptions)?.effects).toEqual([
      { kind: "writes", subject: "Task", tier: "exact", fields: ["status"] },
      { kind: "reads", subject: "db.*", tier: "envelope" },
    ]);
  });

  it.each([
    [
      "stored fragment",
      "db.update(tasks).set({ status: args.to }).where(fragment)",
      "const fragment = rawSql`exists (select 1 from app.secret)`;",
    ],
    ["sql.raw", 'db.update(tasks).set({ status: args.to }).where(rawSql.raw("select 1"))', ""],
    [
      "conditional fragment",
      "db.update(tasks).set({ status: args.to }).where(args.raw ? fragment : eq(tasks.id, args.id))",
      "const fragment = rawSql`exists (select 1 from app.secret)`;",
    ],
    ["returned fragment", "db.update(tasks).set({ status: args.to }).where(makeFragment())", ""],
  ])("widens an unproven %s expression", async (_name, source, prelude) => {
    const call = await expression(source, prelude);
    expect(decodeDatabaseCall(call, rawDecodeOptions)?.effects).toEqual([
      { kind: "writes", subject: "Task", tier: "exact", fields: ["status"] },
      { kind: "reads", subject: "db.*", tier: "envelope" },
    ]);
  });

  it("widens expression-position raw SQL reads beside an exact select source", async () => {
    const call = await expression(
      "db.select({ id: tasks.id }).from(tasks).where(rawSql`exists (select 1 from app.secret)`)",
    );
    expect(decodeDatabaseCall(call, rawDecodeOptions)?.effects).toEqual([
      { kind: "reads", subject: "Task", tier: "exact" },
      { kind: "reads", subject: "db.*", tier: "envelope" },
    ]);
  });

  it("widens an upsert to an entity-wide write", async () => {
    const call = await expression(
      "db.insert(tasks).values({ id: args.id }).onConflictDoUpdate({ target: tasks.id, set: { status: args.to } })",
    );
    expect(decodeDatabaseCall(call, decodeOptions)?.effects).toEqual([
      { kind: "writes", subject: "Task", tier: "exact" },
    ]);
  });

  it("counts insert rows only for a spread-free array literal", async () => {
    const decode = async (values: string) =>
      decodeDatabaseCall(await expression(`db.insert(tasks).values(${values})`), decodeOptions);
    expect(await decode("[{ title: args.a }, { title: args.b }]")).toEqual({
      operation: "insert",
      effects: [{ kind: "writes", subject: "Task", tier: "exact" }],
      literalInsertRows: 2,
    });
    expect((await decode("[]"))?.literalInsertRows).toBe(0);
    expect((await decode("[{ title: args.a }]"))?.literalInsertRows).toBe(1);
    expect(await decode("{ title: args.a }")).not.toHaveProperty("literalInsertRows");
    expect(await decode("args.rows")).not.toHaveProperty("literalInsertRows");
    expect(await decode("[{ title: args.a }, ...args.rows]")).not.toHaveProperty(
      "literalInsertRows",
    );
    expect(
      decodeDatabaseCall(
        await expression("db.update(tasks).set([{ title: args.a }, { title: args.b }])"),
        decodeOptions,
      ),
    ).not.toHaveProperty("literalInsertRows");
  });

  it("keeps grouped aggregates and having on the exact from table", async () => {
    const aggregateOptions = {
      ...decodeOptions,
      operators: [
        ...decodeOptions.operators,
        { local: "count", operator: "count" as const },
        { local: "sum", operator: "sum" as const },
        { local: "gt", operator: "gt" as const },
      ],
    };
    const call = await expression(
      "db.select({ status: tasks.status, total: sum(tasks.priority), n: count() }).from(tasks).groupBy(tasks.status).having(gt(count(), 1))",
    );
    expect(decodeDatabaseCall(call, aggregateOptions)).toEqual({
      operation: "select",
      effects: [{ kind: "reads", subject: "Task", tier: "exact" }],
    });
  });

  it("adds an arbitrary join as a second exact read", async () => {
    const call = await expression(
      "db.select({ title: tasks.title, board: boards.title }).from(tasks).innerJoin(boards, eq(tasks.id, boards.id))",
    );
    expect(decodeDatabaseCall(call, decodeOptions)?.effects).toEqual([
      { kind: "reads", subject: "Task", tier: "exact" },
      { kind: "reads", subject: "Board", tier: "exact" },
    ]);
  });

  it("treats generic alias and eq the same as the untyped forms", async () => {
    const selfJoinOptions = {
      ...decodeOptions,
      operators: [...decodeOptions.operators, { local: "alias", operator: "alias" as const }],
    };
    const untypedJoin = await expression(
      'db.select({ child: tasks.id }).from(tasks).leftJoin(alias(tasks, "parent"), eq(tasks.id, alias(tasks, "parent").id))',
    );
    const typedJoin = await expression(
      'db.select({ child: tasks.id }).from(tasks).leftJoin(alias<typeof tasks>(tasks, "parent"), eq<string>(tasks.id, alias<typeof tasks>(tasks, "parent").id))',
    );
    expect(decodeDatabaseCall(typedJoin, selfJoinOptions)).toEqual(
      decodeDatabaseCall(untypedJoin, selfJoinOptions),
    );
    expect(decodeDatabaseCall(typedJoin, selfJoinOptions)?.effects).toEqual([
      { kind: "reads", subject: "Task", tier: "exact" },
      { kind: "reads", subject: "Task", tier: "exact" },
    ]);

    const untypedUpdate = await expression(
      "db.update(tasks).set({ status: args.to }).where(eq(tasks.id, args.taskId))",
    );
    const typedUpdate = await expression(
      "db.update(tasks).set({ status: args.to }).where(eq<string>(tasks.id, args.taskId))",
    );
    expect(decodeDatabaseCall(typedUpdate, decodeOptions)).toEqual(
      decodeDatabaseCall(untypedUpdate, decodeOptions),
    );
    expect(decodeDatabaseCall(typedUpdate, decodeOptions)).toEqual({
      operation: "update",
      effects: [{ kind: "writes", subject: "Task", tier: "exact", fields: ["status"] }],
    });
  });

  it("resolves a self-join alias to the original table", async () => {
    const selfJoinOptions = {
      ...decodeOptions,
      operators: [...decodeOptions.operators, { local: "alias", operator: "alias" as const }],
    };
    const call = await expression(
      'db.select({ child: tasks.id }).from(tasks).leftJoin(alias(tasks, "parent"), eq(tasks.id, alias(tasks, "parent").id))',
    );
    expect(decodeDatabaseCall(call, selfJoinOptions)?.effects).toEqual([
      { kind: "reads", subject: "Task", tier: "exact" },
      { kind: "reads", subject: "Task", tier: "exact" },
    ]);
  });

  it("does not treat a locally stored alias Ident as an exact table", async () => {
    const selfJoinOptions = {
      ...decodeOptions,
      operators: [...decodeOptions.operators, { local: "alias", operator: "alias" as const }],
    };
    const call = await expression(
      "db.select({ child: tasks.id }).from(tasks).leftJoin(parent, eq(tasks.id, parent.id))",
      'const parent = alias(tasks, "parent");',
    );
    expect(decodeDatabaseCall(call, selfJoinOptions)?.effects).toEqual([
      { kind: "reads", subject: "Task", tier: "exact" },
      { kind: "reads", subject: "db.*", tier: "envelope" },
    ]);
  });

  it("widens one unresolved join while keeping the exact from table", async () => {
    const call = await expression(
      "db.select({ id: tasks.id }).from(tasks).leftJoin(dynamic, eq(tasks.id, tasks.id))",
    );
    expect(decodeDatabaseCall(call, decodeOptions)?.effects).toEqual([
      { kind: "reads", subject: "Task", tier: "exact" },
      { kind: "reads", subject: "db.*", tier: "entity" },
    ]);
  });

  it.each(["leftJoinLateral", "innerJoinLateral"] as const)(
    "adds a resolved %s as a second exact read",
    async (method) => {
      const call = await expression(
        `db.select({ title: tasks.title, board: boards.title }).from(tasks).${method}(boards, eq(tasks.id, boards.id))`,
      );
      expect(decodeDatabaseCall(call, decodeOptions)?.effects).toEqual([
        { kind: "reads", subject: "Task", tier: "exact" },
        { kind: "reads", subject: "Board", tier: "exact" },
      ]);
    },
  );

  it("adds update from and lateral join sources as reads", async () => {
    const call = await expression(
      "db.update(tasks).set({ status: args.to }).from(boards).leftJoinLateral(tasks, eq(tasks.id, boards.id))",
    );
    expect(decodeDatabaseCall(call, decodeOptions)?.effects).toEqual([
      { kind: "writes", subject: "Task", tier: "exact", fields: ["status"] },
      { kind: "reads", subject: "Board", tier: "exact" },
      { kind: "reads", subject: "Task", tier: "exact" },
    ]);
  });

  it("widens one unresolved lateral join while keeping the exact from table", async () => {
    const call = await expression(
      "db.select({ id: tasks.id }).from(tasks).leftJoinLateral(dynamic, eq(tasks.id, tasks.id))",
    );
    expect(decodeDatabaseCall(call, decodeOptions)?.effects).toEqual([
      { kind: "reads", subject: "Task", tier: "exact" },
      { kind: "reads", subject: "db.*", tier: "entity" },
    ]);
  });

  it("widens expression-position raw SQL beside a resolved lateral join", async () => {
    const call = await expression(
      "db.select({ id: tasks.id }).from(tasks).leftJoinLateral(boards, rawSql`exists (select 1 from app.secret)`)",
    );
    expect(decodeDatabaseCall(call, rawDecodeOptions)?.effects).toEqual([
      { kind: "reads", subject: "Task", tier: "exact" },
      { kind: "reads", subject: "Board", tier: "exact" },
      { kind: "reads", subject: "db.*", tier: "envelope" },
    ]);
  });

  it("widens a raw join target beside a proven ON clause to envelope db.*", async () => {
    const call = await expression(
      "db.select({ id: tasks.id }).from(tasks).leftJoinLateral(rawSql`select * from app.secret`, eq(tasks.id, tasks.id))",
    );
    expect(decodeDatabaseCall(call, rawDecodeOptions)?.effects).toEqual([
      { kind: "reads", subject: "Task", tier: "exact" },
      { kind: "reads", subject: "db.*", tier: "envelope" },
    ]);
  });

  it("widens a subquery join target to envelope db.*", async () => {
    const call = await expression(
      "db.select({ id: tasks.id }).from(tasks).leftJoinLateral(db.select({ id: boards.id }).from(boards), eq(tasks.id, tasks.id))",
    );
    expect(decodeDatabaseCall(call, decodeOptions)?.effects).toEqual([
      { kind: "reads", subject: "Task", tier: "exact" },
      { kind: "reads", subject: "db.*", tier: "envelope" },
    ]);
  });

  it("widens a single-arg raw crossJoinLateral to envelope db.*", async () => {
    const call = await expression(
      "db.select({ id: tasks.id }).from(tasks).crossJoinLateral(rawSql`select * from app.secret`)",
    );
    expect(decodeDatabaseCall(call, rawDecodeOptions)?.effects).toEqual([
      { kind: "reads", subject: "Task", tier: "exact" },
      { kind: "reads", subject: "db.*", tier: "envelope" },
    ]);
  });

  it("does not decode an unknown database operation", async () => {
    const call = await expression("db.transaction(args.fn)");
    expect(decodeDatabaseCall(call, decodeOptions)).toBeNull();
  });
});

describe("karst/db outside Karst", () => {
  it("refuses every data call with KST_CAPABILITY_USED_OUTSIDE_REQUEST, marked safe so a production Solid server function keeps the code", () => {
    const thrown: unknown[] = [];
    for (const use of [() => find({ collection: "todo" } as never), () => drizzle.select]) {
      try {
        void use();
      } catch (error) {
        thrown.push(error);
      }
    }
    expect(thrown).toHaveLength(2);
    for (const error of thrown) {
      expect(error).toMatchObject({
        code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
        fault: "user",
        message:
          "KST_CAPABILITY_USED_OUTSIDE_REQUEST: database operations require an active admitted server invocation",
      });
      expect((error as Record<symbol, unknown>)[Symbol.for("solid.SafeError")]).toBe(true);
    }
  });
});
