// PGlite stays selectable on a browser host while new projects default to SQLite, so its path keeps
// one real proof in Chrome. One browser. The production PGlite Worker on stores of its own: a commit
// survives terminate(), a second writer is refused by the lock and by OPFS handles, a missing store
// file refuses the open, and a Worker blocked inside a checkpoint and ended by a real page reload
// loses nothing; `pglite-checkpoint.test.ts` cuts every other stage on file-backed handles. Then the
// server preview read set with every statement in that Worker. Then a browser host whose
// configuration selects `pglite`: it boots on that store, commits a row through the host child and
// reopens it after a reload, and keeps a row acknowledged the moment before one.
import type { Frame, Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";

import {
  createPGliteDatabasePort,
  type PGliteDatabaseSource,
} from "../../../app-host/src/database-port.js";
import { INVOCATION_JOURNAL_DDL } from "../../../app-host/src/invocation-journal-ddl.js";
import { STORAGE_DDL } from "../../../app-host/src/storage/ddl.js";
import {
  createShapePreviewReadSet,
  SHAPE_PREVIEW_MAIN_READS,
} from "../../../app-host/test/fixtures/shape-preview-read-set.js";
import type { TestEngineDatabase } from "../../../app-host/test/fixtures/test-engine.js";
import { ensureImage } from "../../src/image.js";
import { bundleAgentDriver } from "../scripts/agent-driver-bundle.mjs";
import { harnessStarterConfiguration, openHarness, type Harness } from "../src/harness.js";
import { largeRowSources, submitLargeRow } from "./collection-journey-fixture.js";
import { expected113 } from "./expected-headers.js";
import { shownIn } from "./starter-page.js";

type StoreAnswer = {
  kind: string;
  error?: { code?: string; name?: string; message?: string };
  storage?: boolean;
};

let harness: Harness;
let page: Page;
let frame: Frame;

/** The sandbox frame, sized so the project's Helm panel leaves room for the application. */
async function sandbox(): Promise<Frame> {
  const handle = await page.waitForSelector("iframe#sandbox");
  await handle.evaluate((element) => {
    element.style.width = "1000px";
    element.style.height = "680px";
  });
  const found = await handle.contentFrame();
  if (!found) throw new Error("sandbox iframe is unavailable");
  await found.waitForSelector("html[data-discovery-ready=true]", { state: "attached" });
  return found;
}

/** A step in the current frame; the harness's own `run` holds the pre-reload one. */
const run = <T>(module: string, input: unknown): Promise<T> =>
  frame.evaluate(
    ([name, args]) =>
      (
        window as unknown as { discovery: { run(name: string, input: unknown): Promise<T> } }
      ).discovery.run(name, args),
    [module, input] as const,
  );

const STEP = "pglite-opfs-store.js";

beforeAll(async () => {
  harness = await openHarness({ expected: expected113, image: true });
  page = harness.page;
  frame = await sandbox();
}, 600_000);
afterAll(async () => {
  await harness?.close();
});

it("keeps a commit past terminate, refuses a second writer, and refuses a store missing a file", async () => {
  const store = await run<{
    afterTerminate: { rows: string[] };
    secondByLock: StoreAnswer;
    secondByHandles: StoreAnswer;
    afterClose: { rows?: string[] };
    missingFile: { name: string; answer: StoreAnswer };
  }>(STEP, {});
  expect(store.afterTerminate.rows).toEqual(["committed"]);
  expect(store.secondByLock).toMatchObject({
    kind: "startup-error",
    error: { code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED" },
  });
  expect(store.secondByHandles).toMatchObject({
    kind: "startup-error",
    error: { code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED" },
  });
  expect(store.afterClose.rows).toEqual(["committed"]);
  expect(store.missingFile.answer).toMatchObject({
    kind: "startup-error",
    storage: true,
    error: { name: "NotFoundError" },
  });
}, 180_000);

it("keeps a commit when a page reload ends a Worker blocked inside a checkpoint", async () => {
  const { target } = await run<{ target: unknown }>(STEP, { action: "checkpoint-cut" });
  await page.reload();
  frame = await sandbox();
  expect(await run(STEP, { action: "checkpoint-reopen", target })).toEqual({
    rows: ["checkpoint-committed"],
  });
}, 180_000);

/**
 * Starts the production PGlite Worker on a new store in the sandbox document, as
 * `browser-pglite-remote.ts` does, and keeps its port under `karstPGliteStores`. A string, so the
 * page receives it untransformed.
 */
const START_PGLITE_STORE = `(async () => {
  const { imageBootConfig } = await import("/host/image-boot-config.js");
  const { version } = await imageBootConfig();
  const id = crypto.randomUUID().replaceAll("-", "");
  const directory = ".karst-pglite-" + id;
  const worker = new Worker("/host/image/" + version + "/providers/pglite-worker.mjs", {
    type: "module",
  });
  const channel = new MessageChannel();
  const pending = new Map();
  let nextId = 0;
  const first = new Promise((resolve, reject) => {
    worker.onerror = (event) => reject(new Error("PGlite Worker failed: " + event.message));
    channel.port1.onmessage = ({ data }) => {
      if (typeof data?.id !== "number") return resolve(data);
      pending.get(data.id)?.(data);
      pending.delete(data.id);
    };
  });
  worker.postMessage(
    { kind: "start", mode: "open", storeName: "opfs-ahp://" + directory, workerIdentity: id },
    [channel.port2],
  );
  const answer = await first;
  if (answer?.kind !== "ready") {
    worker.terminate();
    throw new Error("PGlite Worker refused the open: " + JSON.stringify(answer));
  }
  const stores = (globalThis.karstPGliteStores ??= new Map());
  stores.set(id, {
    request: (message) =>
      new Promise((resolve) => {
        const requestId = ++nextId;
        pending.set(requestId, resolve);
        channel.port1.postMessage({ id: requestId, ...message });
      }),
    remove: async () => {
      stores.delete(id);
      channel.port1.close();
      worker.terminate();
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(directory, { recursive: true }).catch(() => undefined);
    },
  });
  return id;
})()`;

interface PGliteStoreWindow {
  readonly karstPGliteStores: Map<
    string,
    { request(message: unknown): Promise<unknown>; remove(): Promise<void> }
  >;
}

type PGliteStoreReply =
  | { readonly ok: true; readonly value?: unknown }
  | { readonly ok: false; readonly error: Record<string, unknown>; readonly fatal?: true };

/**
 * A `TestEngineDatabase` whose every statement runs in the production PGlite Worker, through the
 * protocol `browser-pglite-remote.ts` speaks, with the host tables a boot creates.
 */
async function openPGliteStoreDatabase(): Promise<TestEngineDatabase> {
  const at = frame;
  const store = await at.evaluate<string>(START_PGLITE_STORE);
  const request = async (message: Record<string, unknown>): Promise<any> => {
    const reply = await at.evaluate(
      ([id, body]) =>
        (globalThis as unknown as PGliteStoreWindow).karstPGliteStores.get(id)!.request(body),
      [store, message] as const,
    );
    const answer = reply as PGliteStoreReply;
    if (answer.ok) return answer.value;
    // The remote's decoding: PostgreSQL's fields decide whether the transaction lives on.
    const { message: text, code, severity, constraint } = answer.error;
    throw Object.assign(new Error(String(text)), {
      ...(typeof code === "string" ? { code } : {}),
      ...(typeof severity === "string" ? { severity } : {}),
      ...(typeof constraint === "string" ? { constraint } : {}),
      ...(answer.fatal === true ? { fatal: true } : {}),
    });
  };
  const session = (transaction?: string) => ({
    query: (sql: string, params?: unknown[], options?: { readonly rowMode: unknown }) =>
      request({
        kind: "query",
        sql,
        params,
        options,
        ...(transaction === undefined ? {} : { transaction }),
      }),
  });
  let ordinal = 0;
  const source: PGliteDatabaseSource = {
    ...session(),
    async transaction(callback) {
      const transaction = `t${++ordinal}`;
      await request({ kind: "begin", transaction });
      let result;
      try {
        result = await callback(session(transaction));
      } catch (error) {
        await request({ kind: "rollback", transaction }).catch(() => undefined);
        throw error;
      }
      await request({ kind: "commit", transaction });
      return result;
    },
  };
  await request({
    kind: "exec",
    sql: `create schema if not exists karst;\n${INVOCATION_JOURNAL_DDL}\n${STORAGE_DDL}`,
  });
  const browser = { contextMode: "explicit-browser" } as const;
  return {
    engine: "pglite",
    port: createPGliteDatabasePort(source, browser),
    hostPort: createPGliteDatabasePort(source, { hostWritten: true, ...browser }),
    query: async (sql, params) => request({ kind: "query", sql, params }),
    exec: async (sql) => {
      await request({ kind: "exec", sql });
    },
    close: async () => {
      try {
        await request({ kind: "close" });
      } finally {
        await at.evaluate(
          (id) => (globalThis as unknown as PGliteStoreWindow).karstPGliteStores.get(id)?.remove(),
          store,
        );
      }
    },
  };
}

// Activation, each preview and each saved read run in the Worker. Main reads with access off and
// the Task read rule; Ticket's renames and the row rules follow from main's saved shape.
it("reads every server preview read equal to the read after the save, and leaves no temporary object", async () => {
  const database = await openPGliteStoreDatabase();
  try {
    const readSet = createShapePreviewReadSet(database);
    expect(await readSet.main(["off", "task-rule"])).toMatchObject({
      reads: 2 * SHAPE_PREVIEW_MAIN_READS.length,
      views: 4,
    });
    expect(await readSet.renameOntoDropped()).toMatchObject({ reads: 4, views: 1 });
    expect(await readSet.caseOnlyRename()).toMatchObject({ reads: 2, views: 1 });
    // Each answered row rule kind, previewed as views and then saved.
    expect((await readSet.rowRules()).map((report) => report.views)).toEqual([
      1, 1, 1, 1, 1, 1, 1, 1, 1,
    ]);
    // Each step ended with a statement through the port; the Worker answers one directly too.
    expect((await database.query("select 1 as one")).rows).toEqual([{ one: 1 }]);
  } finally {
    await database.close();
  }
}, 900_000);

it("opens a browser host's selected pglite store, commits a row, and reopens it after a reload", async () => {
  const image = await ensureImage();
  const configuration = await harnessStarterConfiguration(image);
  // The starter's configuration selects SQLite, so this boot's PGlite comes from the override below.
  expect(configuration.data).toMatchObject({ database: { kind: "sqlite" } });
  const workspaceFiles = {
    "karst.config.json": `${JSON.stringify(
      {
        ...configuration,
        data: { ...(configuration.data as object), database: { kind: "pglite" } },
      },
      null,
      2,
    )}\n`,
  };
  const edit = <T>(input: unknown) => run<T>("phase-c-c4-edit.js", input);
  const preview = () => page.frameLocator("#sandbox").frameLocator("#karst-c4-preview");
  const stores = () =>
    frame.evaluate(async () => {
      const names: string[] = [];
      const root = (await navigator.storage.getDirectory()) as unknown as {
        keys(): AsyncIterable<string>;
      };
      for await (const name of root.keys()) names.push(name);
      return {
        pglite: names.filter((name) => name.startsWith(".karst-pglite-")).sort(),
        sqlite: names.filter((name) => name.startsWith(".karst-sqlite-")),
        registries: (await indexedDB.databases())
          .map(({ name }) => name ?? "")
          .filter((name) => /^karst_browser_.*_registry_v1$/u.test(name)),
      };
    });
  const start = async (heading: string | null, driver?: string): Promise<void> => {
    await edit({
      action: "start",
      imageVersion: image.boot.version,
      previewOrigin: harness.origins.preview,
      workspaceFiles,
      ...(driver === undefined ? {} : { driver }),
    });
    running = true;
    await shownIn(preview(), heading).waitFor({ state: "visible", timeout: 180_000 });
  };
  const stop = async (): Promise<void> => {
    expect(await edit({ action: "stop" })).toEqual({ stopped: true });
    running = false;
  };
  const title = `row-${globalThis.crypto.randomUUID()}`;
  let running = false;
  try {
    // The earlier cases' stores are not this project's.
    const before = await stores();
    await start(null, await bundleAgentDriver());
    const written = await edit<{ outcome: string }>({ action: "write", files: largeRowSources });
    expect(written.outcome, JSON.stringify(written)).toBe("accepted");
    await preview()
      .getByText("Todos", { exact: true })
      .waitFor({ state: "visible", timeout: 180_000 });
    // The store Worker this project runs on, and no other.
    const workers = page.workers().map((worker) => new URL(worker.url()).pathname);
    expect(workers.some((path) => path.endsWith("/providers/pglite-worker.mjs"))).toBe(true);
    expect(workers.some((path) => path.endsWith("/providers/sqlite-worker.mjs"))).toBe(false);
    // Helm starts closed in a fresh tab, leaving the narrow preview to the application.
    await preview()
      .locator('[data-helm-shell][data-state="closed"]')
      .waitFor({ state: "attached", timeout: 60_000 });
    await preview().locator("#title").fill(title);
    await preview().locator("#add").click();
    await preview()
      .locator("#status")
      .filter({ hasText: /^(?!idle$|submitting$).+/u })
      .waitFor({ state: "visible", timeout: 90_000 });
    expect(await preview().locator("#status").textContent()).toBe("committed");
    await preview()
      .locator("#todos li", { hasText: title })
      .waitFor({ state: "visible", timeout: 90_000 });
    await stop();

    const opened = await stores();
    expect(opened.pglite.filter((name) => !before.pglite.includes(name))).toHaveLength(1);
    expect(opened.sqlite).toEqual([]);
    // A boot reads both registries to see a kind change, which creates the other one empty.
    expect(opened.registries).toContain("karst_browser_pglite_registry_v1");

    await page.reload();
    frame = await sandbox();
    await start("Todos");
    await preview()
      .locator("#todos li", { hasText: title })
      .waitFor({ state: "visible", timeout: 90_000 });
    expect(await preview().locator("#todos li").allInnerTexts()).toEqual([title]);
    expect(await stores()).toEqual(opened);

    // A row acknowledged the moment before a reload, with no stop: the next boot still has it.
    const large = `large-${globalThis.crypto.randomUUID()}`;
    expect(await submitLargeRow(preview(), large)).toBe(`committed ${large}`);
    await page.reload();
    frame = await sandbox();
    await start("Todos");
    await preview()
      .locator("#todos li", { hasText: large })
      .waitFor({ state: "visible", timeout: 90_000 });
    expect((await preview().locator("#todos li").allInnerTexts()).sort()).toEqual(
      [title, large].sort(),
    );
    await stop();
  } catch (error) {
    const lines = running
      ? await edit<{ lines: { line: string }[] }>({ action: "lines" }).then(
          (row) => row.lines.map((entry) => entry.line).slice(-60),
          (failure: unknown) => String(failure),
        )
      : null;
    console.error("PGLITE_HOST_FAILURE", JSON.stringify({ lines, log: harness.log.slice(-40) }));
    throw error;
  } finally {
    if (running) await edit({ action: "stop" }).catch(() => undefined);
  }
}, 900_000);
