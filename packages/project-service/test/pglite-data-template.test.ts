import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  PGLITE_TEMPLATE_RESTORE_MARKER,
  pgliteDataTemplateKey,
  prunePGliteDataTemplates,
  restorePGliteDataTemplate,
  STALE_AFTER_MS,
} from "../src/pglite-data-template.js";
import {
  applyPGliteBootDdl,
  pgliteBootDdlMarker,
  pgliteOpenOptions,
} from "../src/pglite-transport.js";

let scratch: string;
let pristine: string;
let key: string;

/** Every directory (with a trailing slash) and file below `root`, sorted. */
async function tree(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .map((entry) => {
      const path = join(entry.parentPath, entry.name).slice(root.length + 1);
      return entry.isDirectory() ? `${path}/` : path;
    })
    .sort();
}

async function emptyDirectory(): Promise<string> {
  const path = join(scratch, `data-${globalThis.crypto.randomUUID()}`);
  await mkdir(path, { mode: 0o700 });
  return path;
}

/** A private copy of the pristine template directory, so a case may corrupt or discard it. */
async function templates(): Promise<string> {
  const path = join(scratch, `templates-${globalThis.crypto.randomUUID()}`);
  await cp(pristine, path, { recursive: true });
  return path;
}

/** What the worker's database code observes: server version, boot DDL marker and karst catalog. */
async function observed(data: string): Promise<unknown> {
  const database = new PGlite(data, pgliteOpenOptions(PGlite.defaultStartParams));
  try {
    await database.waitReady;
    const query = async (sql: string) => (await database.query(sql)).rows;
    return {
      version: await query("select current_setting('server_version_num') as version"),
      marker: await query(
        "select obj_description(oid, 'pg_namespace') as marker from pg_namespace where nspname = 'karst'",
      ),
      tables: await query(
        "select table_name from information_schema.tables where table_schema = 'karst' order by 1",
      ),
      constraints: await query(`select conname from pg_constraint
        where connamespace = 'karst'::regnamespace order by 1`),
      databases: await query("select datname from pg_database order by 1"),
    };
  } finally {
    await database.close();
  }
}

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "karst-pglite-template-"));
  pristine = join(scratch, "pristine");
  key = await pgliteDataTemplateKey();
  // A missing template is created on first use.
  await expect(
    restorePGliteDataTemplate({
      dataDirectory: await emptyDirectory(),
      templateDirectory: pristine,
    }),
  ).resolves.toBe("restored");
}, 60_000);

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe("PGlite data templates", () => {
  it("restores a database equal to the one PGlite creates and the worker prepares itself", async () => {
    const normal = await emptyDirectory();
    const created = new PGlite(normal, pgliteOpenOptions(PGlite.defaultStartParams));
    try {
      await created.waitReady;
      await applyPGliteBootDdl(created);
    } finally {
      await created.close();
    }
    const restored = await emptyDirectory();
    await expect(
      restorePGliteDataTemplate({ dataDirectory: restored, templateDirectory: await templates() }),
    ).resolves.toBe("restored");

    expect(await tree(restored)).toEqual(await tree(normal));
    expect(await readFile(join(restored, "PG_VERSION"), "utf8")).toBe(
      await readFile(join(normal, "PG_VERSION"), "utf8"),
    );
    // Byte for byte the template.
    for (const path of await tree(join(pristine, key, "data"))) {
      if (path.endsWith("/")) continue;
      expect(
        (await readFile(join(restored, path))).equals(
          await readFile(join(pristine, key, "data", path)),
        ),
        path,
      ).toBe(true);
    }
    const normalObserved = await observed(normal);
    expect(await observed(restored)).toEqual(normalObserved);
    expect(normalObserved).toMatchObject({ marker: [{ marker: pgliteBootDdlMarker() }] });
    expect(await readdir(restored)).not.toContain(PGLITE_TEMPLATE_RESTORE_MARKER);
  }, 60_000);

  it("leaves existing, absent and unrecognized data directories to PGlite", async () => {
    const templateDirectory = await templates();
    const existing = await emptyDirectory();
    await writeFile(join(existing, "PG_VERSION"), "18\n");
    await expect(
      restorePGliteDataTemplate({ dataDirectory: existing, templateDirectory }),
    ).resolves.toBe("existing");
    expect(await tree(existing)).toEqual(["PG_VERSION"]);

    await expect(
      restorePGliteDataTemplate({ dataDirectory: join(scratch, "absent"), templateDirectory }),
    ).resolves.toBe("unrecognized");

    const unrecognized = await emptyDirectory();
    await writeFile(join(unrecognized, "stray"), "kept");
    await expect(
      restorePGliteDataTemplate({ dataDirectory: unrecognized, templateDirectory }),
    ).resolves.toBe("unrecognized");
    expect(await tree(unrecognized)).toEqual(["stray"]);
  });

  it("clears an interrupted restore and restores again", async () => {
    const data = await emptyDirectory();
    await writeFile(join(data, PGLITE_TEMPLATE_RESTORE_MARKER), `${key}\n`);
    await mkdir(join(data, "global"));
    await writeFile(join(data, "global", "pg_control"), "partial");
    await writeFile(join(data, "PG_VERSION"), "18\n");
    await expect(
      restorePGliteDataTemplate({ dataDirectory: data, templateDirectory: await templates() }),
    ).resolves.toBe("restored");
    expect(await tree(data)).toEqual(await tree(join(pristine, key, "data")));
  });

  it("falls back to PGlite creation and discards a template whose file sizes differ from its manifest", async () => {
    const templateDirectory = await templates();
    const control = join(templateDirectory, key, "data", "global", "pg_control");
    const bytes = await readFile(control);
    await writeFile(control, bytes.subarray(0, bytes.byteLength - 1));
    const data = await emptyDirectory();
    await expect(
      restorePGliteDataTemplate({ dataDirectory: data, templateDirectory }),
    ).resolves.toBe("fallback");
    expect(await readdir(data)).toEqual([]);
    expect(await readdir(templateDirectory)).toEqual([]);
  });

  it("falls back on a template recorded for a different runtime and discards it", async () => {
    const templateDirectory = await templates();
    const manifestPath = join(templateDirectory, key, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { key: string };
    await writeFile(manifestPath, JSON.stringify({ ...manifest, key: "0".repeat(64) }));
    const data = await emptyDirectory();
    await expect(
      restorePGliteDataTemplate({ dataDirectory: data, templateDirectory }),
    ).resolves.toBe("fallback");
    expect(await readdir(data)).toEqual([]);
    expect(await readdir(templateDirectory)).toEqual([]);
  });

  it("removes other keys and abandoned work folders when it creates a template", async () => {
    const templateDirectory = join(scratch, `templates-${globalThis.crypto.randomUUID()}`);
    // A pid whose process has exited.
    const exited = await new Promise<number>((resolve, reject) => {
      const child = execFile(process.execPath, ["-e", ""], (error) => {
        if (error === null) resolve(child.pid!);
        else reject(error);
      });
    });
    const folder = async (name: string, ageMs = 0): Promise<void> => {
      await mkdir(join(templateDirectory, name, "data"), { recursive: true });
      await writeFile(join(templateDirectory, name, "data", "bytes"), "x");
      if (ageMs > 0) {
        const at = new Date(Date.now() - ageMs);
        await utimes(join(templateDirectory, name), at, at);
      }
    };
    const uuid = () => globalThis.crypto.randomUUID();
    const otherKey = "f".repeat(64);
    const deadStaging = `.staging-${String(exited)}-${uuid()}`;
    const deadDiscard = `.discard-${String(exited)}-${uuid()}`;
    const liveStaging = `.staging-${String(process.pid)}-${uuid()}`;
    const reusedPidStaging = `.staging-${String(process.pid)}-${uuid()}`;
    await folder(otherKey);
    await folder(deadStaging);
    await folder(deadDiscard);
    await folder(liveStaging);
    await folder(reusedPidStaging, STALE_AFTER_MS + 60_000);
    await writeFile(join(templateDirectory, "notes"), "kept");

    // Creating the missing template for this key prunes.
    await expect(
      restorePGliteDataTemplate({ dataDirectory: await emptyDirectory(), templateDirectory }),
    ).resolves.toBe("restored");
    expect((await readdir(templateDirectory)).sort()).toEqual([liveStaging, key, "notes"].sort());

    // Never fatal: an unreadable root is ignored.
    await expect(
      prunePGliteDataTemplates(join(scratch, "absent-root"), key),
    ).resolves.toBeUndefined();
  }, 60_000);

  it("falls back when no template can be created", async () => {
    const blocker = join(scratch, `blocker-${globalThis.crypto.randomUUID()}`);
    await writeFile(blocker, "not a directory");
    const data = await emptyDirectory();
    await expect(
      restorePGliteDataTemplate({
        dataDirectory: data,
        templateDirectory: join(blocker, "templates"),
      }),
    ).resolves.toBe("fallback");
    expect(await readdir(data)).toEqual([]);
  });
});
