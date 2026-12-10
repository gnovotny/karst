// The envelope a gate derives before any caller exists has to hold whatever a Worker later reads for
// any caller, or the packet gate refuses the read (KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS) and a dependent query misses a refresh.
// T08-41's static half (docs/specs/access-rules.md#reach).
import {
  type AccessRule,
  type CollectionAccess,
  collectionStatementFromDescriptorsV1,
  type EntityStatement,
  type NormNode,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { describe, expect, it } from "vitest";

import type { AccessContext } from "../src/collection-access";
import {
  collectionsNamedV1,
  decodeCollectionCall,
  resolveCollectionOperationImports,
} from "../src/collection-decoder";
import { collectionDialect as sqliteDialect } from "../src/collection-dialect-sqlite";
import {
  captureCollectionOperation,
  CollectionOperationError,
  installCollectionDatabase,
  runInstalledCollectionOperation,
  type CollectionMethod,
  type CollectionOperationPort,
  type CollectionSchema,
} from "../src/collection-runtime";
import { projectShape } from "../src/shape";

const TEAM_MEMBER: AccessRule = { path: "team.members.user", contains: "$userId" };

/** One roster: to-one, join and multi-hop paths, a titled target and a titleless one. */
function statements(invoice: CollectionAccess): readonly EntityStatement[] {
  const declare = (
    name: string,
    fields: Readonly<Record<string, unknown>>,
    options: { readonly title?: string; readonly access?: CollectionAccess } = {},
  ): EntityStatement => {
    const decoded = collectionStatementFromDescriptorsV1(
      name,
      fields,
      options.title,
      options.access,
    );
    if (!decoded.ok) throw new Error(decoded.refusal.message);
    return decoded.statement;
  };
  return [
    declare(
      "org",
      { name: { type: "text" } },
      { access: { read: { field: "name", equals: "open" } } },
    ),
    declare(
      "team",
      {
        name: { type: "text" },
        org: { type: "relationship", collection: "org" },
        members: { type: "join", collection: "membership", on: "team" },
      },
      { title: "name", access: { read: { path: "members.user", contains: "$userId" } } },
    ),
    // A rule on a rule path's table: a path reads raw joins, so `org` joins only when `membership`
    // is read in its own right.
    declare(
      "membership",
      {
        team: { type: "relationship", collection: "team" },
        user: { type: "text" },
      },
      { access: { read: { path: "team.org.name", contains: "open" } } },
    ),
    declare(
      "invoice",
      {
        ownerId: { type: "text" },
        status: { type: "text" },
        team: { type: "relationship", collection: "team" },
        lines: { type: "join", collection: "line", on: "invoice" },
      },
      { access: invoice },
    ),
    declare(
      "line",
      {
        memo: { type: "text" },
        invoice: { type: "relationship", collection: "invoice" },
      },
      { access: { read: { path: "invoice.team.members.user", contains: "$userId" } } },
    ),
    declare("plain", {
      name: { type: "text" },
      invoice: { type: "relationship", collection: "invoice" },
    }),
  ];
}

function schemaOf(entities: readonly EntityStatement[]): CollectionSchema {
  const facts = projectShape(entities).collectionFacts;
  return {
    generation: facts.generation,
    collections: Object.fromEntries(
      Object.entries(facts.collections).map(([key, collection]) => [
        key,
        {
          key: collection.key,
          entity: collection.entity,
          physicalTable: collection.physicalTable,
          idField: collection.idField,
          fields: Object.fromEntries(
            Object.entries(collection.fields).map(([name, field]) => [
              name,
              {
                physicalName: field.physicalName,
                kind:
                  field.kind === "id"
                    ? ("uuid" as const)
                    : field.kind === "relationship-id"
                      ? ("reference" as const)
                      : field.kind,
              },
            ]),
          ),
          relations: Object.fromEntries(
            Object.entries(collection.relations).map(([name, relation]) => [
              name,
              {
                target: relation.target,
                sourceField: relation.sourceField,
                targetField: relation.targetField,
                cardinality: relation.cardinality,
              },
            ]),
          ),
          ...(collection.title === undefined ? {} : { title: collection.title }),
          ...(collection.access === undefined ? {} : { access: collection.access }),
        },
      ]),
    ),
  };
}

const imports = resolveCollectionOperationImports([
  { local: "db", imported: "*", specifier: "karst/db" },
]);

async function staticReads(
  method: Operation["method"],
  input: Readonly<Record<string, unknown>>,
  collections: readonly EntityStatement[],
): Promise<readonly string[]> {
  const root = await normalizeSource(
    `async function run(args) { "use server"; db.${method}(${JSON.stringify(input)}); }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const fn = root.children.find((node) => node.kind === "FuncDecl")!;
  const block = fn.children.find((node) => node.kind === "Block")!;
  const node: NormNode = block.children.at(-1)!.children[0]!;
  const effects = decodeCollectionCall(node, {
    imports,
    collectionsNamed: collectionsNamedV1(collections),
  })!.effects;
  return effects.filter((effect) => effect.kind === "reads").map((effect) => effect.subject);
}

const CONTEXTS: readonly AccessContext[] = [
  { caller: { id: "ada", roles: [] } },
  { caller: { id: "sam", roles: ["staff"] } },
  { caller: null },
];

const WRITE_RULE: Partial<Record<CollectionMethod, "create" | "update" | "remove">> = {
  create: "create",
  createMany: "create",
  update: "update",
  updateMany: "update",
  remove: "remove",
  removeMany: "remove",
};

/** What one caller's run reads: a capture holds its statements, a write's guard and its row check. */
async function runtimeReads(
  schema: CollectionSchema,
  { method, input }: Operation,
  context: AccessContext,
): Promise<readonly string[]> {
  if (method === "relationshipOptions") {
    const reads: string[] = [];
    const port = {
      transaction: (run: (inner: CollectionOperationPort) => Promise<unknown>) => run(port),
      query: async (statement: { readonly reach: { readonly reads: readonly string[] } }) => {
        reads.push(...statement.reach.reads);
        return [];
      },
    } as unknown as CollectionOperationPort;
    installCollectionDatabase({
      schema,
      entities: [],
      tables: sqliteDialect.tablesOf(schema),
      dialect: sqliteDialect,
      accessContext: () => context,
      port,
    });
    await runInstalledCollectionOperation(method, input);
    return reads;
  }
  try {
    return captureCollectionOperation(schema, method, input, undefined, context).reach.reads;
  } catch (error) {
    // A constant false refuses before it reads, so the reach is what the rest of the operation reads.
    if (!(error instanceof CollectionOperationError) || error.code !== "KST_ACCESS_RULE_DENIED")
      throw error;
    const key = input.collection as string;
    const collection = schema.collections[key]!;
    const open = { ...collection, access: { ...collection.access, create: "public" as const } };
    return captureCollectionOperation(
      { ...schema, collections: { ...schema.collections, [key]: open } },
      method,
      input,
      undefined,
      context,
    ).reach.reads;
  }
}

interface Operation {
  readonly method: CollectionMethod | "relationshipOptions";
  readonly input: Readonly<Record<string, unknown>>;
}

const UUID = "00000000-0000-4000-8000-000000000001";
const ON_INVOICE = { collection: "invoice" };
const TEAM_NAME = { team: { name: { equals: "a" } } };
const NESTED = { team: { select: { name: true } } };

const OPERATIONS: readonly (readonly [string, Operation])[] = (
  [
    ["find", "find", {}],
    ["findOne", "findOne", {}],
    ["findById", "findById", { id: UUID }],
    ["count", "count", {}],
    ["aggregate", "aggregate", { measures: { rows: { count: true } } }],
    ["distinct", "distinct", { field: "status" }],
    ["a select across a to-one", "find", { select: { id: true, ...NESTED } }],
    ["a where across a to-one", "find", { where: TEAM_NAME }],
    ["a where across a join", "find", { where: { lines: { some: { memo: { equals: "a" } } } } }],
    ["every across a join", "find", { where: { lines: { every: { memo: { equals: "a" } } } } }],
    ["labels", "find", { labels: true }],
    ["labels, target out of the selection", "find", { select: { id: true }, labels: true }],
    [
      "rollups",
      "find",
      {
        select: { id: true },
        rollups: {
          n: { from: "line", on: "invoiceId", count: true, where: { memo: { equals: "a" } } },
          m: { from: "plain", on: "invoiceId", count: true },
        },
      },
    ],
    // `line`'s rule crosses invoice, team and membership; a count of every line reads none of them.
    [
      "a rollup counting every linked record",
      "find",
      { select: { id: true }, rollups: { n: { from: "line", on: "invoiceId", count: "all" } } },
    ],
    ["create", "create", { data: { status: "a" } }],
    ["create with a select", "create", { data: { status: "a" }, select: { id: true, ...NESTED } }],
    ["createMany", "createMany", { data: [{ status: "a" }] }],
    ["update", "update", { id: UUID, data: { status: "a" } }],
    ["update with a where", "update", { id: UUID, where: TEAM_NAME, data: { status: "a" } }],
    ["remove", "remove", { id: UUID }],
    ["remove with a select", "remove", { id: UUID, select: { id: true, ...NESTED } }],
    ["updateMany", "updateMany", { where: TEAM_NAME, data: { status: "a" } }],
    ["removeMany", "removeMany", { where: TEAM_NAME }],
  ] as const
)
  .map(
    ([name, method, input]) =>
      [name, { method, input: { ...ON_INVOICE, ...input } }] as readonly [string, Operation],
  )
  .concat([
    [
      "relationshipOptions of a rule-bearing target",
      { method: "relationshipOptions", input: { collection: "plain", field: "invoiceId" } },
    ],
    [
      "relationshipOptions of a target whose rule crosses a join",
      { method: "relationshipOptions", input: { collection: "invoice", field: "teamId" } },
    ],
    [
      "labels on a titleless target with a rule",
      { method: "find", input: { collection: "team", labels: true } },
    ],
  ]);

const RULES: readonly (readonly [string, AccessRule])[] = [
  ["public", "public"],
  ["authenticated", "authenticated"],
  ["none", "none"],
  ["owner", "owner"],
  ["role", { role: "staff" }],
  ["role list", { role: ["staff", "support"] }],
  ["field, the caller", { field: "ownerId", equals: "$userId" }],
  ["field, a literal", { field: "status", equals: "sent" }],
  ["path, one to-one hop", { path: "team.name", contains: "acme" }],
  ["path, to-one then join, the caller", TEAM_MEMBER],
  ["path, to-one then join, a literal", { path: "team.members.user", contains: "u1" }],
  ["path, two to-one hops", { path: "team.org.name", contains: "acme" }],
  ["path, a join first", { path: "lines.memo", contains: "$userId" }],
  ["any", { any: [{ role: "staff" }, TEAM_MEMBER] }],
  ["all", { all: ["authenticated", { path: "team.org.name", contains: "acme" }] }],
  ["nested", { any: [{ all: ["owner", { path: "team.name", contains: "acme" }] }, TEAM_MEMBER] }],
];

describe.each(RULES)("static and runtime reach agree under %s", (_rule, rule) => {
  // Every operation takes this rule, so a read and each write answer through it.
  const access: CollectionAccess = { ownerField: "ownerId", read: rule, write: rule };
  const collections = statements(access);
  const schema = schemaOf(collections);

  it.each(OPERATIONS)("%s", async (_name, operation) => {
    const declared = await staticReads(operation.method, operation.input, collections);
    expect(declared).not.toContain("db.*");

    const reached = new Set<string>();
    for (const context of CONTEXTS)
      for (const read of await runtimeReads(schema, operation, context)) reached.add(read);
    expect([...declared].sort()).toEqual([...reached].sort());

    // With rules off a read is narrower, never wider: the envelope does not depend on auth.
    expect(declared).toEqual(
      expect.arrayContaining([...(await runtimeReads(schema, operation, "off"))]),
    );
  });
});

describe("a rule keyed by operation", () => {
  const WRITES: readonly (readonly [string, Operation["input"]])[] = [
    ["create", { data: { status: "a" } }],
    ["createMany", { data: [{ status: "a" }] }],
    ["update", { id: UUID, data: { status: "a" } }],
    ["updateMany", { where: { status: { equals: "a" } }, data: { status: "a" } }],
    ["remove", { id: UUID }],
    ["removeMany", { where: { status: { equals: "a" } } }],
  ];

  // Decision 17: a named key beats `write`.
  it.each(["create", "update", "remove"] as const)(
    "%s names its own rule, and the others take `write`",
    async (named) => {
      const access: CollectionAccess = { read: "public", [named]: "public", write: TEAM_MEMBER };
      const collections = statements(access);
      const schema = schemaOf(collections);
      for (const [method, input] of WRITES) {
        const operation = {
          method: method as CollectionMethod,
          input: { collection: "invoice", ...input },
        };
        const declared = await staticReads(
          method as CollectionMethod,
          operation.input,
          collections,
        );
        expect([...declared].sort()).toEqual(
          WRITE_RULE[method as CollectionMethod] === named
            ? ["invoice"]
            : ["invoice", "membership", "team"],
        );
        expect([...declared].sort()).toEqual(
          [...(await runtimeReads(schema, operation, CONTEXTS[0]!))].sort(),
        );
      }
    },
  );

  it("an update or remove reads its guard's read rule, and a create does not", async () => {
    // Decision 12: `update` and `remove` targets must pass the read rule; `create` returns its row.
    const collections = statements({ read: TEAM_MEMBER, write: "public" });
    expect(
      await staticReads("create", { collection: "invoice", data: { status: "a" } }, collections),
    ).toEqual(["invoice"]);
    for (const [method, input] of [
      ["update", { id: UUID, data: { status: "a" } }],
      ["updateMany", { where: { status: { equals: "a" } }, data: { status: "a" } }],
      ["remove", { id: UUID }],
      ["removeMany", { where: { status: { equals: "a" } } }],
    ] as const) {
      expect(await staticReads(method, { collection: "invoice", ...input }, collections)).toEqual([
        "invoice",
        "membership",
        "team",
      ]);
    }
  });

  it("a public read on a titleless target leaves the static reach wider, and only that", async () => {
    // Labels ask whether a target has a rule, not what it says; nothing reads the extra table.
    const rule: CollectionAccess = { read: "public" };
    const entities = statements({ read: "public" }).map((entity) =>
      entity.name === "org" ? { ...entity, access: rule } : entity,
    );
    const input = { collection: "team", labels: true };
    expect(await staticReads("find", input, entities)).toContain("org");
    const runtime = await runtimeReads(schemaOf(entities), { method: "find", input }, CONTEXTS[0]!);
    expect(runtime).not.toContain("org");
  });
});
