// The deploy client's Update against a fake Cloudflare API whose D1 query call runs on SQLite, each
// call in one transaction as D1 runs it: the data kept or reset by the recorded migrations, what a
// failure before and after the upload leaves, and an unused database the old Worker races for.
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { CloudflareDeployError } from "../src/cloudflare/deploy-error.js";
import { exportedMigrations, resetSql } from "../src/cloudflare/deploy-schema.js";
import {
  CLOUDFLARE_API,
  updateDeployment,
  type CloudflareDeployFetch,
  type CloudflareUpdateV1,
} from "../src/cloudflare/deploy.js";
import type { CloudflareWorkerBuildV1 } from "../src/cloudflare/worker-build.js";

const TOKEN = "cf-temporary-token-0123456789abcdef";
const FOLDER = "20000101000000_initial";
const bytes = (value: string) => new TextEncoder().encode(value);
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const NOTES = `CREATE TABLE \`author\` (\`id\` text PRIMARY KEY);
--> statement-breakpoint
CREATE TABLE \`note\` (\`id\` text PRIMARY KEY, \`author\` text NOT NULL REFERENCES \`author\`(\`id\`) ON DELETE RESTRICT);`;
const CHANGED = NOTES.replace(
  "`id` text PRIMARY KEY, `author`",
  "`id` text PRIMARY KEY, `due` text, `author`",
);
const migrations = (sql: string) =>
  exportedMigrations(new Map([[`drizzle/${FOLDER}/migration.sql`, bytes(sql)]]));

const BUILD: CloudflareWorkerBuildV1 = {
  worker: {
    name: "renamed-since",
    compatibilityDate: "2026-11-01",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: [{ binding: "DB", databaseName: "renamed-since" }],
    durableObjects: [{ name: "DATA", className: "KarstData" }],
    migrations: [{ tag: "v1", newSqliteClasses: ["KarstData"] }],
  },
  main: "server.js",
  modules: [{ path: "server.js", bytes: bytes("export default { fetch() {} };") }],
  assets: [],
};

const refused = (status: number, code: number): Response =>
  Response.json(
    { success: false, errors: [{ code, message: "refused" }], messages: [], result: null },
    { status },
  );

/** What the Worker does at its first data call: applies a migration whose name is not recorded. */
function workerMigrates(db: DatabaseSync, sql: string): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS __drizzle_migrations (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric, name text, applied_at TEXT)",
  );
  if (db.prepare("SELECT 1 FROM __drizzle_migrations WHERE name = ?").get(FOLDER)) return;
  db.prepare("INSERT INTO __drizzle_migrations VALUES (1, ?, ?, ?, ?)").run(
    sha256(sql),
    Date.UTC(2000, 0, 1),
    FOLDER,
    "2026-12-03T00:00:00.000Z",
  );
  for (const part of sql.split("--> statement-breakpoint")) db.exec(part);
}

/** A live app: its database, used or not, and the API calls. */
function deployed(
  hooks: {
    used?: boolean;
    /** Answers the upload in place of 200. */
    upload?: () => Response | Error;
    /** Runs once the upload landed. */
    uploaded?: (db: DatabaseSync) => void;
    /** Answers a query; `run` executes it. */
    query?: (sql: string, run: () => Response) => Response;
  } = {},
) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON; CREATE TABLE _cf_KV (key TEXT PRIMARY KEY)");
  if (hooks.used !== false) {
    workerMigrates(db, NOTES);
    db.exec("INSERT INTO author VALUES ('a'); INSERT INTO note VALUES ('n', 'a')");
  }
  const calls: string[] = [];
  let metadata: Record<string, unknown> | undefined;
  const run = (sql: string): Response => {
    if (sql.startsWith("SELECT"))
      return Response.json({ success: true, result: [{ results: db.prepare(sql).all() }] });
    try {
      db.exec(`BEGIN;\n${sql}\nCOMMIT;`);
    } catch {
      if (db.isTransaction) db.exec("ROLLBACK");
      return refused(400, 7500);
    }
    return Response.json({ success: true, result: [{ results: [] }] });
  };
  const fetch: CloudflareDeployFetch = async (url, init) => {
    const key = `${init.method ?? "GET"} ${url.slice(`${CLOUDFLARE_API}/accounts/acc`.length)}`;
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    if (key === "POST /d1/database/d1-uuid/query") {
      const { sql } = JSON.parse(init.body as string) as { sql: string };
      calls.push(sql.startsWith("SELECT") ? "read" : "reset");
      return hooks.query === undefined ? run(sql) : hooks.query(sql, () => run(sql));
    }
    calls.push(key);
    if (key !== "PUT /workers/scripts/my-app") return refused(404, 7003);
    const answer = hooks.upload?.() ?? Response.json({ success: true, result: { id: "my-app" } });
    if (answer instanceof Error) throw answer;
    metadata = JSON.parse(
      (init.body as FormData).get("metadata") instanceof Blob
        ? await ((init.body as FormData).get("metadata") as Blob).text()
        : "",
    ) as Record<string, unknown>;
    if (answer.ok) hooks.uploaded?.(db);
    return answer;
  };
  let uploaded = 0;
  const update = (sql: string, over: Partial<CloudflareUpdateV1> = {}, build = BUILD) =>
    updateDeployment(
      build,
      {
        removal: {
          accountId: "acc",
          token: TOKEN,
          workerName: "my-app",
          databaseIds: ["d1-uuid"],
        },
        migrationTag: "v1",
        migrations: migrations(sql),
        resetData: false,
        ...over,
      },
      {
        fetch,
        relayed: false,
        solve: async () => {
          throw new Error("an update creates no account");
        },
        sleep: async () => {},
      },
      () => (uploaded += 1),
    );
  const uploads = () => calls.filter((call) => call.startsWith("PUT")).length;
  const notes = () => db.prepare("SELECT id FROM note").all().length;
  const columns = () =>
    (db.prepare("PRAGMA table_info(note)").all() as { name: string }[]).map((row) => row.name);
  const recorded = () =>
    db.prepare("SELECT id, hash, created_at, name FROM __drizzle_migrations").all();
  return {
    uploaded: () => uploaded,
    db,
    calls,
    update,
    uploads,
    notes,
    columns,
    recorded,
    metadata: () => metadata,
  };
}

async function failure(run: Promise<unknown>): Promise<CloudflareDeployError> {
  const error = await run.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(CloudflareDeployError);
  const coded = error as CloudflareDeployError;
  expect(`${coded.message} ${JSON.stringify(coded.repair)}`).not.toContain(TOKEN);
  return coded;
}

const RECORD = (sql: string) => [
  { id: 1, hash: sha256(sql), created_at: Date.UTC(2000, 0, 1), name: FOLDER },
];

describe("deploy client update", () => {
  it("replaces the listed Worker with its database bound and no Durable Object migration, and keeps the data", async () => {
    for (const resetData of [false, true]) {
      const app = deployed();
      await expect(app.update(NOTES, { resetData })).resolves.toBe("updated");
      expect(app.uploads()).toBe(1);
      expect(app.calls).not.toContain("reset");
      expect(app.metadata()).toMatchObject({
        main_module: "server.js",
        bindings: [
          { name: "DB", type: "d1", id: "d1-uuid" },
          { name: "DATA", type: "durable_object_namespace", class_name: "KarstData" },
        ],
      });
      expect(app.metadata()).not.toHaveProperty("migrations");
      expect(app.notes()).toBe(1);
    }
  });

  it("changes nothing for a changed schema until the reset is allowed, then rebuilds the database after the upload", async () => {
    const app = deployed();
    expect(await failure(app.update(CHANGED))).toMatchObject({
      code: "KST_CLOUDFLARE_UPDATE_RESETS_DATA",
      repair: { params: { uploaded: false } },
    });
    expect(app.uploads()).toBe(0);
    expect(app.notes()).toBe(1);
    app.calls.length = 0;
    await expect(app.update(CHANGED, { resetData: true })).resolves.toBe("updated");
    expect(app.calls.indexOf("reset")).toBeGreaterThan(
      app.calls.indexOf("PUT /workers/scripts/my-app"),
    );
    expect(app.notes()).toBe(0);
    expect(app.columns()).toContain("due");
    expect(app.recorded()).toEqual(RECORD(CHANGED));
    expect(
      app.db.prepare("SELECT name FROM sqlite_master WHERE name = '_cf_KV'").all(),
    ).toHaveLength(1);
    // The new Worker finds its migration recorded.
    workerMigrates(app.db, CHANGED);
    expect(app.recorded()).toHaveLength(1);
  });

  it("keeps the old data when the reset fails, says the new version is up, and the next update resets", async () => {
    let fail = true;
    const app = deployed({
      query: (sql, run) => (fail && !sql.startsWith("SELECT") ? refused(400, 7500) : run()),
    });
    expect((await failure(app.update(CHANGED, { resetData: true }))).code).toBe(
      "KST_CLOUDFLARE_UPDATE_RESET_FAILED",
    );
    expect(app.uploaded()).toBe(1);
    expect(app.notes()).toBe(1);
    fail = false;
    expect((await failure(app.update(CHANGED))).code).toBe("KST_CLOUDFLARE_UPDATE_RESETS_DATA");
    await expect(app.update(CHANGED, { resetData: true })).resolves.toBe("updated");
    expect(app.recorded()).toEqual(RECORD(CHANGED));
  });

  it("settles a reset that landed without an answer by the recorded migration", async () => {
    const app = deployed({
      query: (sql, run) => {
        const answer = run();
        if (!sql.startsWith("SELECT")) throw new TypeError("fetch failed");
        return answer;
      },
    });
    await expect(app.update(CHANGED, { resetData: true })).resolves.toBe("updated");
    expect(app.calls.filter((call) => call === "reset")).toHaveLength(1);
    expect(app.recorded()).toEqual(RECORD(CHANGED));
  });

  it("sets up an unused database itself, and asks when the old Worker applied its schema first", async () => {
    const unused = deployed({ used: false });
    await expect(unused.update(CHANGED)).resolves.toBe("updated");
    workerMigrates(unused.db, NOTES);
    expect(unused.recorded()).toEqual(RECORD(CHANGED));
    expect(unused.columns()).toContain("due");

    const raced = deployed({ used: false, uploaded: (db) => workerMigrates(db, NOTES) });
    expect(await failure(raced.update(CHANGED))).toMatchObject({
      code: "KST_CLOUDFLARE_UPDATE_RESETS_DATA",
      repair: { params: { uploaded: true } },
    });
    expect(raced.columns()).not.toContain("due");
    const failing = deployed({
      used: false,
      query: (sql, run) => (sql.startsWith("SELECT") ? run() : refused(400, 7500)),
    });
    expect((await failure(failing.update(CHANGED))).code).toBe(
      "KST_CLOUDFLARE_UPDATE_RESET_FAILED",
    );
    const won = deployed({ used: false, uploaded: (db) => workerMigrates(db, CHANGED) });
    await expect(won.update(CHANGED)).resolves.toBe("updated");
  });

  it("leaves the database and the running app alone when the upload fails or has no answer", async () => {
    for (const upload of [() => refused(400, 10021), () => new TypeError("fetch failed")]) {
      const app = deployed({ upload });
      const { message } = await failure(app.update(CHANGED, { resetData: true }));
      expect(message.includes("may be up")).toBe(upload() instanceof Error);
      expect(app.uploaded()).toBe(0);
      expect(app.calls.filter((call) => call === "reset" || call.startsWith("DELETE"))).toEqual([]);
      expect(app.notes()).toBe(1);
    }
  });

  it("says the new version may be up when any upload attempt had no answer", async () => {
    let attempts = 0;
    const app = deployed({
      upload: () => (attempts++ === 0 ? new TypeError("fetch failed") : refused(503, 10000)),
    });
    expect((await failure(app.update(NOTES))).message).toContain("may be up");
    const refusing = deployed({ upload: () => refused(503, 10000) });
    expect((await failure(refusing.update(NOTES))).message).not.toContain("may be up");
  });

  it("reports a refused token, and a deploy whose Durable Object or database differs, before any upload", async () => {
    const claimed = deployed({ query: () => refused(403, 10000) });
    await expect(claimed.update(NOTES)).resolves.toBe("token-refused");
    expect(claimed.uploads()).toBe(0);
    // A token Cloudflare accepts a moment later, and a proxy's 403 page, do not end the deploy.
    let early = 3;
    const fresh = deployed({ query: (_sql, run) => (early-- > 0 ? refused(401, 10000) : run()) });
    await expect(fresh.update(NOTES)).resolves.toBe("updated");
    const proxied = deployed({
      query: () => new Response("<html>blocked</html>", { status: 403 }),
    });
    expect((await failure(proxied.update(NOTES))).code).toBe("KST_CLOUDFLARE_API_REFUSED");
    const app = deployed();
    expect((await failure(app.update(NOTES, { migrationTag: "v0" }))).code).toBe(
      "KST_CLOUDFLARE_UPDATE_UNAVAILABLE",
    );
    const bare = { ...BUILD, worker: { ...BUILD.worker, d1Databases: [] } };
    expect((await failure(app.update(NOTES, {}, bare))).code).toBe(
      "KST_CLOUDFLARE_UPDATE_UNAVAILABLE",
    );
    expect(app.calls).toEqual([]);
  });

  it("resets tables that reference each other in either order, and keeps everything when one statement fails", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    workerMigrates(db, NOTES);
    db.exec("INSERT INTO author VALUES ('a'); INSERT INTO note VALUES ('n', 'a')");
    const tables = ["author", "note", "__drizzle_migrations"].map((name) => ({
      type: "table",
      name,
    }));
    const apply = (sql: string) => db.exec(`BEGIN;\n${sql}\nCOMMIT;`);
    expect(() => apply(resetSql(tables, migrations("CREATE TABLE nope ("), new Date()))).toThrow();
    db.exec("ROLLBACK");
    expect(db.prepare("SELECT id FROM note").all()).toHaveLength(1);
    for (const order of [tables, [...tables].reverse()]) {
      apply(resetSql(order, migrations(NOTES), new Date()));
      expect(db.prepare("SELECT id FROM note").all()).toHaveLength(0);
      db.exec("INSERT INTO author VALUES ('a'); INSERT INTO note VALUES ('n', 'a')");
    }
  });
});
