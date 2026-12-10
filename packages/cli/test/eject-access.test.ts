/**
 * Access rules in an ejected app: the one eject of a project whose collections declare `access`
 * writes a `db/schema.ts` and a migration; this file applies the migration to PGlite, imports the
 * emitted schema and runs it through `karst/db/postgres` with a `currentUser` provider. The key
 * rows of the rule matrices (`packages/db/test/collection-access.test.ts` for reads,
 * `packages/app-host/test/access-rule-writes.test.ts` for writes) are repeated here, so that the
 * emitted `access` is what is enforced. Provider and reach cases are in
 * `packages/db/test/standalone-access.test.ts`.
 */
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { hashCanonicalId } from "@karst/crypto";
import {
  installStandaloneCollectionDatabase,
  type StandaloneCollectionSchema,
} from "@karst/db/standalone-postgres";
import { runInstalledCollectionOperation } from "@karst/db/collection-runtime";
import ts from "@typescript/typescript6";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { projectManifest } from "../src/create-templates.js";
import { ejectAcceptedProjectV2, NATIVE_SCHEMA_MODULE_PATH } from "../src/eject-v5.js";
import { acceptedRevisionFixture } from "./helpers/accepted-revision-fixture.js";
import { RUNTIME_ARCHIVE } from "./helpers/runtime-archive.js";
import { SANS_FONT_FIXTURE } from "./helpers/sans-font.js";

const encoded = (text: string) => new TextEncoder().encode(text);
const LOCAL_KARST = "file:.karst-release/karst.tgz";
const APP = "export default function App() { return <main>Hello</main>; }\n";

const MEMBER = `{ path: "team.members.user", contains: "$userId" }`;
const COLLECTIONS = `import { collection } from "karst/db";
collection("team", { name: { type: "text" },
  members: { type: "join", collection: "membership", on: "team" } },
  { title: "name", access: { read: { path: "members.user", contains: "$userId" }, write: "none" } });
collection("membership", { team: { type: "relationship", collection: "team" }, user: { type: "text" } },
  { access: { read: "none", write: "none" } });
collection("invoice", { ownerId: { type: "text" }, team: { type: "relationship", collection: "team" },
  status: { type: "enum", values: ["draft", "sent", "paid"], default: "draft" }, amount: { type: "number" } }, {
  access: { ownerField: "ownerId",
    read: { any: [{ role: "accountant" }, ${MEMBER}] },
    create: "authenticated", write: "owner",
    fields: { status: { write: { role: "accountant" } } } } });
collection("bundle", { name: { type: "text" }, posts: { type: "join", collection: "post", on: "bundle" } });
collection("post", { title: { type: "text" }, bundle: { type: "relationship", collection: "bundle" },
  visibility: { type: "enum", values: ["public", "archived"], default: "public" } }, {
  title: "title", access: { read: { any: ["authenticated", { field: "visibility", equals: "public" }] },
    create: { all: ["authenticated", { field: "visibility", equals: "public" }] },
    update: { field: "visibility", equals: "public" }, remove: "none" } });
collection("ref", { name: { type: "text" }, post: { type: "relationship", collection: "post" } });
collection("task", { team: { type: "relationship", collection: "team" }, amount: { type: "number" } }, {
  access: { read: "public", create: ${MEMBER}, update: ${MEMBER}, remove: "public" } });
collection("note", { body: { type: "text" } });
`;

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T1 = uid(1);
const T2 = uid(2);
const [I_ADA, I_BOB, I_CAL] = [uid(11), uid(12), uid(13)];
const BUNDLE = uid(21);
const [P_PUB, P_ARC] = [uid(31), uid(32)];
const [R_ARC, R_PUB] = [uid(61), uid(62)];

type Caller = { id: string; roles: string[] } | null;
const ADA = { id: "ada", roles: [] };
const BOB = { id: "bob", roles: [] };
const ACC = { id: "acc", roles: ["accountant"] };

const run = (method: Parameters<typeof runInstalledCollectionOperation>[0], options: unknown) =>
  runInstalledCollectionOperation<any>(method, options);
const code = async (promise: Promise<unknown>): Promise<string | undefined> => {
  try {
    await promise;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
};

describe("an ejected app enforces its collections' access rules", () => {
  let dir: string;
  let client: PGlite;
  let schema: StandaloneCollectionSchema;
  let database: unknown;
  let who: Caller = null;
  const as = (caller: Caller) => {
    who = caller;
  };
  const ids = async (collection: string, options: object = {}) =>
    ((await run("find", { collection, ...options })) as { id: string }[])
      .map((row) => row.id)
      .sort();
  const count = async (table: string) =>
    Number(
      ((await client.query(`select count(*)::int as n from "${table}"`)).rows[0] as { n: number })
        .n,
    );

  beforeAll(async () => {
    const css = encoded("/* accepted */\n");
    const result = await ejectAcceptedProjectV2({
      loaded: acceptedRevisionFixture(
        [
          { path: "src/App.tsx", kind: "module", text: APP },
          { path: "src/collections.ts", kind: "module", text: COLLECTIONS },
        ],
        [],
        undefined,
        [
          {
            path: "package.json",
            bytes: encoded(projectManifest("portable-app", LOCAL_KARST, "pnpm", "12.3.4", [])),
          },
          {
            path: "pnpm-lock.yaml",
            bytes: encoded("lockfileVersion: '9.0'\n\nimporters:\n  .: {}\n"),
          },
        ],
      ),
      name: "Portable App",
      stylesheet: { contentId: hashCanonicalId("b3:", css), bytes: css },
      release: {
        allowBuilds: [],
        packages: { packages: {}, pins: [], patches: [] },
        sansFont: () => SANS_FONT_FIXTURE,
        runtimeArchive: async () => RUNTIME_ARCHIVE,
      },
      native: { karst: "runtime" },
    });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const text = (body: Uint8Array | string | undefined): string =>
      typeof body === "string" ? body : new TextDecoder().decode(body);

    dir = await mkdtemp(join(tmpdir(), "karst-eject-access-"));
    await symlink(
      fileURLToPath(new URL("../../db/node_modules", import.meta.url)),
      join(dir, "node_modules"),
    );
    const source = text(result.files.get(NATIVE_SCHEMA_MODULE_PATH));
    await writeFile(
      join(dir, "schema.mjs"),
      ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText,
    );
    // The cli does not depend on drizzle: resolve it beside the emitted schema, as the app would.
    await writeFile(join(dir, "driver.mjs"), 'export { drizzle } from "drizzle-orm/pglite";\n');
    const { drizzle } = await import(pathToFileURL(join(dir, "driver.mjs")).href);
    const emitted = await import(pathToFileURL(join(dir, "schema.mjs")).href);
    schema = Object.values(emitted).find(
      (value): value is StandaloneCollectionSchema =>
        typeof value === "object" && value !== null && "collectionSchema" in value,
    )!;

    client = new PGlite();
    for (const [path, body] of result.files)
      if (path.endsWith("migration.sql")) await client.exec(text(body));
    database = drizzle({ client });
    installStandaloneCollectionDatabase(database as never, schema, { currentUser: () => who });

    const exec = (statement: string) => client.exec(statement);
    await exec(`
      insert into team (id, name) values ('${T1}', 'core'), ('${T2}', 'ops');
      insert into membership (id, "teamId", "user") values ('${uid(41)}', '${T1}', 'ada'), ('${uid(42)}', '${T2}', 'bob');
      insert into invoice (id, "ownerId", "teamId", amount) values
        ('${I_ADA}', 'ada', '${T1}', 1), ('${I_BOB}', 'bob', '${T2}', 2), ('${I_CAL}', 'cal', '${T1}', 3);
      insert into bundle (id, name) values ('${BUNDLE}', 'b');
      insert into post (id, title, "bundleId", visibility) values
        ('${P_PUB}', 'a', '${BUNDLE}', 'public'), ('${P_ARC}', 'b', '${BUNDLE}', 'archived');
      insert into ref (id, name, "postId") values ('${R_ARC}', 'R-arc', '${P_ARC}'), ('${R_PUB}', 'R-pub', '${P_PUB}');
    `);
  });
  afterAll(async () => {
    await client?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("emits access into the schema the app connects with", () => {
    expect(schema.collectionSchema.collections.invoice!.access).toMatchObject({
      ownerField: "ownerId",
      write: "owner",
    });
    expect(schema.entities.find((entity) => entity.name === "invoice")!.access).toBeDefined();
    expect(schema.collectionSchema.collections.note!.access).toBeUndefined();
  });

  describe("reads", () => {
    it("a path rule: the team's members read its invoices, signed out reads none, count agrees", async () => {
      as(ADA);
      expect(await ids("invoice")).toEqual([I_ADA, I_CAL].sort());
      expect(await run("count", { collection: "invoice" })).toBe(2);
      as(null);
      expect(await ids("invoice")).toEqual([]);
      expect(await run("count", { collection: "invoice" })).toBe(0);
      as(ACC);
      expect(await ids("invoice")).toEqual([I_ADA, I_BOB, I_CAL].sort());
    });

    it("a field rule: signed out reads the public posts, a signed-in caller reads both", async () => {
      as(null);
      expect(await ids("post")).toEqual([P_PUB]);
      as(ADA);
      expect(await ids("post")).toEqual([P_PUB, P_ARC].sort());
    });

    it("every ranges over the rows the caller can see", async () => {
      const where = { posts: { every: { title: { equals: "a" } } } };
      as(null);
      expect(await ids("bundle", { where })).toEqual([BUNDLE]);
      as(ADA);
      expect(await ids("bundle", { where })).toEqual([]);
    });

    it("a hidden to-one is null with its stored key, and a hidden label is absent", async () => {
      const select = { teamId: true, team: { select: { name: true } } };
      as(ACC);
      expect(
        await run("find", { collection: "invoice", where: { id: { equals: I_BOB } }, select }),
      ).toEqual([{ teamId: T2, team: null }]);
      as(BOB);
      expect(
        await run("find", { collection: "invoice", where: { id: { equals: I_BOB } }, select }),
      ).toEqual([{ teamId: T2, team: { name: "ops" } }]);
      as(ACC);
      const [labelled] = await run("find", {
        collection: "invoice",
        where: { id: { equals: I_BOB } },
        labels: true,
      });
      expect(labelled._labels).toEqual({});
    });
  });

  describe("writes", () => {
    it("update and remove of a hidden row refuse KST_WRITE_TARGET_STALE and change nothing", async () => {
      as(ADA);
      expect(
        await code(run("update", { collection: "invoice", id: I_BOB, data: { amount: 9 } })),
      ).toBe("KST_WRITE_TARGET_STALE");
      expect(await code(run("remove", { collection: "invoice", id: I_BOB }))).toBe(
        "KST_WRITE_TARGET_STALE",
      );
      // Cal's row is readable to ada, and writable only by its owner.
      expect(
        await code(run("update", { collection: "invoice", id: I_CAL, data: { amount: 9 } })),
      ).toBe("KST_WRITE_TARGET_STALE");
      expect(
        (
          await client.query(
            `select amount from invoice where id in ('${I_BOB}', '${I_CAL}') order by amount`,
          )
        ).rows,
      ).toEqual([{ amount: 2 }, { amount: 3 }]);
    });

    it("the post-image refuses KST_ACCESS_RULE_DENIED and rolls the write back", async () => {
      as(ADA);
      expect(
        await code(
          run("update", { collection: "post", id: P_PUB, data: { visibility: "archived" } }),
        ),
      ).toBe("KST_ACCESS_RULE_DENIED");
      expect(
        await code(run("create", { collection: "post", data: { visibility: "archived" } })),
      ).toBe("KST_ACCESS_RULE_DENIED");
      as(null);
      expect(await code(run("create", { collection: "post", data: { title: "x" } }))).toBe(
        "KST_ACCESS_RULE_DENIED",
      );
      expect(
        (await client.query(`select visibility from post where id = '${P_PUB}'`)).rows,
      ).toEqual([{ visibility: "public" }]);
      expect(await count("post")).toBe(2);
    });

    it("a field rule refuses KST_FIELD_ACCESS_DENIED before anything is written", async () => {
      as(ADA);
      expect(
        await code(run("update", { collection: "invoice", id: I_ADA, data: { status: "paid" } })),
      ).toBe("KST_FIELD_ACCESS_DENIED");
      expect(await code(run("create", { collection: "invoice", data: { status: "paid" } }))).toBe(
        "KST_FIELD_ACCESS_DENIED",
      );
      expect(await count("invoice")).toBe(3);
    });

    it("the owner field is stamped, and a caller below author may not name it (KST_OWNER_FIELD_DENIED)", async () => {
      as(ADA);
      const created = await run("create", {
        collection: "invoice",
        data: { teamId: T1, amount: 5 },
      });
      expect(
        (await client.query(`select "ownerId" from invoice where id = '${created.id}'`)).rows,
      ).toEqual([{ ownerId: "ada" }]);
      expect(
        await code(
          run("update", { collection: "invoice", id: created.id, data: { ownerId: "bob" } }),
        ),
      ).toBe("KST_OWNER_FIELD_DENIED");
      expect(
        await code(run("create", { collection: "invoice", data: { ownerId: "bob", amount: 1 } })),
      ).toBe("KST_OWNER_FIELD_DENIED");
      // The owner may update and remove their own row.
      await run("update", { collection: "invoice", id: created.id, data: { amount: 6 } });
      await run("remove", { collection: "invoice", id: created.id });
      expect(await count("invoice")).toBe(3);
    });
  });

  describe("the rest of the read operations", () => {
    it("a count rollup counts the visible linked rows", async () => {
      const counts = async () =>
        (
          await run("find", {
            collection: "bundle",
            select: { id: true },
            rollups: { n: { from: "post", on: "bundleId", count: true } },
          })
        )[0]._rollups;
      as(null);
      expect(await counts()).toEqual({ n: 1 });
      as(ADA);
      expect(await counts()).toEqual({ n: 2 });
    });

    it("a label sort puts a hidden target's stored id where its title would be", async () => {
      const sorted = async () =>
        (
          (await run("find", { collection: "ref", labels: true, sort: [{ postId: "asc" }] })) as {
            name: string;
          }[]
        ).map((row) => row.name);
      // The archived post's title is "b", and its id text sorts before "a" once the title is hidden.
      as(null);
      expect(await sorted()).toEqual(["R-arc", "R-pub"]);
      as(ADA);
      expect(await sorted()).toEqual(["R-pub", "R-arc"]);
    });

    it("relationshipOptions lists the target's visible rows", async () => {
      const options = () => run("relationshipOptions", { collection: "ref", field: "postId" });
      as(null);
      expect(await options()).toEqual([{ value: P_PUB, label: "a" }]);
      as(ADA);
      expect(await options()).toEqual([
        { value: P_PUB, label: "a" },
        { value: P_ARC, label: "b" },
      ]);
    });

    it("some and none ignore a hidden row", async () => {
      const some = { posts: { some: { title: { equals: "b" } } } };
      const none = { posts: { none: { title: { equals: "b" } } } };
      as(null);
      expect(await ids("bundle", { where: some })).toEqual([]);
      expect(await ids("bundle", { where: none })).toEqual([BUNDLE]);
      as(ADA);
      expect(await ids("bundle", { where: some })).toEqual([BUNDLE]);
      expect(await ids("bundle", { where: none })).toEqual([]);
    });

    it("aggregate and distinct see visible rows only", async () => {
      const measures = { total: { sum: "amount" }, rows: { count: true } };
      const total = () => run("aggregate", { collection: "invoice", measures });
      as(ADA);
      expect(await total()).toEqual([{ total: 4, rows: 2 }]);
      as(ACC);
      expect(await total()).toEqual([{ total: 6, rows: 3 }]);
      as(null);
      expect(await total()).toEqual([{ total: null, rows: 0 }]);
      expect(await run("distinct", { collection: "post", field: "visibility" })).toEqual([
        "public",
      ]);
      as(ADA);
      expect(await run("distinct", { collection: "post", field: "visibility" })).toEqual([
        "archived",
        "public",
      ]);
    });
  });

  describe("bulk writes", () => {
    const amounts = async () =>
      (
        await client.query(
          `select "ownerId", amount from invoice where amount >= 777 order by "ownerId"`,
        )
      ).rows;

    it("updateMany and removeMany narrow to the rows the rules allow", async () => {
      // Ada's own row, Bob's (hidden to her), and Cal's (readable to her, not hers to write).
      const rows = [uid(51), uid(52), uid(53)];
      await client.exec(`insert into invoice (id, "ownerId", "teamId", amount) values
        ('${rows[0]}', 'ada', '${T1}', 777), ('${rows[1]}', 'bob', '${T2}', 777), ('${rows[2]}', 'cal', '${T1}', 777)`);
      const where = { id: { in: rows } };
      as(ADA);
      expect(
        await run("updateMany", { collection: "invoice", where, data: { amount: 778 } }),
      ).toEqual({ count: 1 });
      expect(await amounts()).toEqual([
        { ownerId: "ada", amount: 778 },
        { ownerId: "bob", amount: 777 },
        { ownerId: "cal", amount: 777 },
      ]);
      expect(await run("removeMany", { collection: "invoice", where })).toEqual({ count: 1 });
      expect((await amounts()).map((row) => (row as { ownerId: string }).ownerId)).toEqual([
        "bob",
        "cal",
      ]);
      await client.exec(`delete from invoice where amount >= 777`);
    });

    it("updateMany narrows by the update rule, and refuses KST_ACCESS_RULE_DENIED on a row it would leave failing", async () => {
      as(ADA);
      // The archived post fails the update rule, so only the public one is written.
      expect(
        await run("updateMany", { collection: "post", where: {}, data: { title: "t" } }),
      ).toEqual({ count: 1 });
      expect((await client.query(`select title from post order by visibility`)).rows).toEqual([
        { title: "b" },
        { title: "t" },
      ]);
      expect(
        await code(
          run("updateMany", { collection: "post", where: {}, data: { visibility: "archived" } }),
        ),
      ).toBe("KST_ACCESS_RULE_DENIED");
      expect(
        (await client.query(`select title, visibility from post order by visibility`)).rows,
      ).toEqual([
        { title: "b", visibility: "archived" },
        { title: "t", visibility: "public" },
      ]);
      await client.exec(`update post set title = 'a' where id = '${P_PUB}'`);
    });

    it("createMany checks the rows it wrote: a field form reads the returned row, a path form counts", async () => {
      const titles = async () =>
        (
          await client.query(
            `select title from post where title in ('m1', 'm2', 'bad') order by title`,
          )
        ).rows;
      as(ADA);
      // Neither names `visibility`: the default is the column's, read back from the insert.
      expect(
        await run("createMany", { collection: "post", data: [{ title: "m1" }, { title: "m2" }] }),
      ).toEqual({ count: 2 });
      expect(await titles()).toEqual([{ title: "m1" }, { title: "m2" }]);
      expect(
        await code(
          run("createMany", {
            collection: "post",
            data: [{ title: "ok" }, { title: "bad", visibility: "archived" }],
          }),
        ),
      ).toBe("KST_ACCESS_RULE_DENIED");
      expect(await titles()).toEqual([{ title: "m1" }, { title: "m2" }]);
      expect(await count("post")).toBe(4);
      as(null);
      expect(await code(run("createMany", { collection: "post", data: [{ title: "m3" }] }))).toBe(
        "KST_ACCESS_RULE_DENIED",
      );
      await client.exec(`delete from post where title in ('m1', 'm2')`);

      as(ADA);
      expect(
        await run("createMany", {
          collection: "task",
          data: [
            { teamId: T1, amount: 1 },
            { teamId: T1, amount: 2 },
          ],
        }),
      ).toEqual({ count: 2 });
      expect(
        await code(
          run("createMany", {
            collection: "task",
            data: [
              { teamId: T1, amount: 3 },
              { teamId: T2, amount: 4 },
            ],
          }),
        ),
      ).toBe("KST_ACCESS_RULE_DENIED");
      expect(await count("task")).toBe(2);
      await client.exec(`delete from task`);
    });
  });

  it("refuses KST_CURRENT_USER_PROVIDER_MISSING with no provider when an operation reaches a rule, and not otherwise", async () => {
    installStandaloneCollectionDatabase(database as never, schema);
    expect(await code(run("find", { collection: "invoice" }))).toBe(
      "KST_CURRENT_USER_PROVIDER_MISSING",
    );
    expect(await code(run("create", { collection: "post", data: { title: "y" } }))).toBe(
      "KST_CURRENT_USER_PROVIDER_MISSING",
    );
    expect(
      await code(
        run("find", { collection: "bundle", select: { posts: { select: { id: true } } } }),
      ),
    ).toBe("KST_CURRENT_USER_PROVIDER_MISSING");
    expect(await count("post")).toBe(2);
    expect(await run("find", { collection: "note" })).toEqual([]);
    expect(await run("find", { collection: "bundle" })).toHaveLength(1);
  });
});
