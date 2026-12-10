/**
 * A save's history write overlapping its delivery (history-commit-off-serving-path §3) through the
 * real project runtime and host child. Each save adds a collection, so its host activation commits
 * a shape and an activation row in the project's SQLite database. A save's host prepares while the
 * revision's history write runs; it commits that shape, writes that row and serves only once the
 * write is durable. Each case records what the database and the head hold at the history COMMIT.
 */
import { join } from "node:path";
import { rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { SqliteAcceptedHistoryStore } from "../../authoring/src/accepted-project-history/sqlite-store.js";
import type { FinalProjectDeliveryFaultsV1 } from "../src/project-delivery-adapter.js";
import type { RunningProjectService } from "../src/project-service.js";
import type { ProjectRuntimeState } from "../src/runtime.js";
import {
  HOME_PAGE,
  HOME_PAGE_PATH,
  historySourcedFixture,
  startHistorySourcedRuntime,
  submitSource,
  waitForServed,
  type HistorySourcedFixture,
} from "./history-sourced-fixture.js";
import { observeChildWorkCounters } from "./host-work-counters.js";

let service: RunningProjectService | undefined;
let root: string | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await service?.close();
  service = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
}, 120_000);

async function start(
  selected: HistorySourcedFixture,
  deliveryFaults?: FinalProjectDeliveryFaultsV1,
): Promise<ProjectRuntimeState> {
  const started = await startHistorySourcedRuntime(
    selected,
    [],
    deliveryFaults,
    undefined,
    undefined,
    {
      deliveryRetryBaseMs: 50,
    },
  );
  service = started.service;
  return started.runtime;
}

async function restart(selected: HistorySourcedFixture): Promise<ProjectRuntimeState> {
  await service!.close();
  service = undefined;
  return start(selected);
}

/** A collection's schema module and a server module that uses it. */
function collectionFiles(collection: string) {
  const name = collection[0]!.toUpperCase() + collection.slice(1);
  return [
    {
      path: `src/${collection}-schema.ts`,
      text: `import { collection } from "karst/db";\nexport const ${name} = collection("${collection}", { title: { type: "text", required: true } });\n`,
    },
    {
      path: `src/${collection}-probe.ts`,
      text: `import { create } from "karst/db";\nexport async function add${name}(value: string): Promise<string> {\n  "use server";\n  await create({ collection: "${collection}", data: { title: value }, select: { id: true } });\n  return value;\n}\n`,
    },
  ];
}

let invocation = 0;
/** One `apply_patch` adding `files` on the current head; its structured result. */
async function save(
  runtime: ProjectRuntimeState,
  files: readonly { readonly path: string; readonly text: string }[],
) {
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted session");
  const patch = `*** Begin Patch\n${files
    .map(
      (file) =>
        `*** Add File: ${file.path}\n${file.text
          .replace(/\n$/u, "")
          .split("\n")
          .map((line) => `+${line}`)
          .join("\n")}\n`,
    )
    .join("")}*** End Patch\n`;
  const result = await runtime.agentComposition.surface.call(
    "apply_patch",
    {
      target: { kind: "project" },
      basis: { kind: "project", snapshot: runtime.session.acceptedSnapshot() },
      patch,
    },
    {
      revision: 1,
      transport: "mcp",
      attachment: { revision: 1, client: "other", key: "history-commit-overlap" },
      invocationId: `ati1_b3:${(++invocation).toString(16).padStart(32, "0")}`,
    },
  );
  // oxlint-disable-next-line typescript/no-explicit-any -- tool results are untyped JSON.
  return (result as { structuredContent: any }).structuredContent;
}

/** The project's tables and its activation rows, read beside the host's own connection. */
function database(selected: HistorySourcedFixture) {
  const sqlite = new DatabaseSync(join(selected.root, ".karst/runtime/sqlite"), {
    readOnly: true,
    timeout: 10_000,
  });
  try {
    const tables = (
      sqlite.prepare("select name from sqlite_master where type = 'table'").all() as {
        name: string;
      }[]
    ).map((row) => row.name);
    const activations = (
      sqlite.prepare("select count(*) as count from karst_version_activations").get() as {
        count: number;
      }
    ).count;
    return { tables, activations };
  } finally {
    sqlite.close();
  }
}

/** A project serving revision 2, whose database holds `tasks`, before the case's save 3. */
async function servingTasks() {
  const selected = await historySourcedFixture({
    opening: true,
    defaultExecutor: { client: "interpreter", server: "interpreter" },
  });
  root = selected.root;
  const runtime = await start(selected);
  await waitForServed(runtime, 0);
  // The first server module attaches the database; the second save realizes `tasks`.
  expect(
    (
      await save(runtime, [
        {
          path: "src/hello.ts",
          text: 'export async function hello() { "use server"; return 1; }\n',
        },
      ])
    ).status,
  ).toBe("saved");
  await waitForServed(runtime, 1);
  expect((await save(runtime, collectionFiles("tasks"))).status).toBe("saved");
  await waitForServed(runtime, 2);
  expect(database(selected).tables).toContain("tasks");
  return { selected, runtime };
}

/**
 * Runs `around` in place of each history COMMIT; `commit` runs the real one. The host child is
 * another process: a synchronous wait here leaves it running.
 */
function aroundCommits(around: (commit: () => void, seq: number) => void) {
  const commitAcceptance = SqliteAcceptedHistoryStore.prototype.commitAcceptance;
  vi.spyOn(SqliteAcceptedHistoryStore.prototype, "commitAcceptance").mockImplementation(function (
    this: SqliteAcceptedHistoryStore,
    ...args
  ) {
    let snapshot: ReturnType<typeof commitAcceptance> | undefined;
    around(() => {
      snapshot = commitAcceptance.apply(this, args);
    }, args[0].entry.headSequence);
    if (snapshot === undefined) throw new Error("the case ran no COMMIT");
    return snapshot;
  });
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

it("a save's host prepares during its history write and commits its shape, writes its row and serves only after the COMMIT", async () => {
  // The host child marks each wait for a `durable` line with its length: its shape transaction's
  // COMMIT and, after it, its reply.
  const spanMarks = process.env.KARST_WORK_SPAN_MARKS;
  process.env.KARST_WORK_SPAN_MARKS = "durable-wait$";
  const child = await observeChildWorkCounters("server-host.");
  try {
    const { selected, runtime } = await servingTasks();
    const atCommit: ReturnType<typeof database>[] = [];
    aroundCommits((commit) => {
      // Time for the host to commit a shape it was not holding for this COMMIT.
      sleep(500);
      atCommit.push(database(selected));
      commit();
    });
    const before = database(selected);
    const saved = await save(runtime, collectionFiles("notes"));
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    await waitForServed(runtime, 3);
    // At the COMMIT the host held its prepared shape transaction open: no table, no row.
    expect(atCommit).toHaveLength(1);
    expect(atCommit[0]!.tables).not.toContain("notes");
    expect(atCommit[0]!.activations).toBe(before.activations);
    const after = database(selected);
    expect(after.tables).toContain("notes");
    expect(after.activations).toBeGreaterThan(before.activations);
    // The host received the successor before the COMMIT and waited for its `durable` line through
    // the held COMMIT.
    await expect
      .poll(
        async () =>
          Math.max(
            0,
            ...(await child.marks("span"))
              .filter((mark) => mark["name"] === "server-host.shape-commit.durable-wait")
              .map((mark) => mark["ms"] as number),
          ),
        { timeout: 10_000 },
      )
      .toBeGreaterThan(400);
  } finally {
    await child.close();
    if (spanMarks === undefined) delete process.env.KARST_WORK_SPAN_MARKS;
    else process.env.KARST_WORK_SPAN_MARKS = spanMarks;
  }
}, 300_000);

it("a history COMMIT that fails after the successor's line serves and writes nothing, and a restart serves the revision before it", async () => {
  const { selected, runtime } = await servingTasks();
  // A crash before the COMMIT: the revision never reaches history.
  let fail = true;
  aroundCommits((commit) => {
    if (!fail) return commit();
    fail = false;
    sleep(300);
    throw new Error("injected crash before the COMMIT");
  });
  const before = database(selected);
  const refused = await save(runtime, collectionFiles("notes"));
  expect(refused.status, JSON.stringify(refused)).not.toBe("saved");
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted session");
  expect(runtime.session.acceptedSnapshot().head.seq).toBe(2);
  // The host discarded its prepared revision: its shape and row never committed.
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(database(selected)).toEqual(before);
  expect((await runtime.status()).delivery).toMatchObject({
    kind: "served",
    acceptedHead: { seq: 2 },
  });

  const restarted = await restart(selected);
  await waitForServed(restarted, 2);
  expect(database(selected)).toEqual(before);
  // The refused save left its files in the draft; the next save is revision 3, delivered as usual.
  const next = await save(restarted, collectionFiles("tags"));
  expect(next.status, JSON.stringify(next)).toBe("saved");
  await waitForServed(restarted, 3);
  expect(database(selected).tables).toContain("tags");
}, 300_000);

it("a crash after the history COMMIT, before the host publishes: a restart delivers the committed revision", async () => {
  const { selected, runtime } = await servingTasks();
  // The COMMIT lands; the service then loses it as a crash would, so the host never gets `durable`.
  let crash = true;
  aroundCommits((commit) => {
    commit();
    if (!crash) return;
    crash = false;
    throw new Error("injected crash after the COMMIT");
  });
  const before = database(selected);
  await save(runtime, collectionFiles("notes"));
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(database(selected)).toEqual(before);

  const restarted = await restart(selected);
  await waitForServed(restarted, 3);
  const after = database(selected);
  expect(after.tables).toContain("notes");
  expect(after.activations).toBeGreaterThan(before.activations);
}, 300_000);

it("the next edit starts its history commit only after this save's write ended", async () => {
  const { runtime } = await servingTasks();
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted session");
  const history = runtime.session.acceptedHistory;
  // Each history commit's call and result. The save's write is held once its delivery started it,
  // until the next edit has been sent.
  const order: string[] = [];
  let writing = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const commit = history.commit.bind(history);
  vi.spyOn(history, "commit").mockImplementation(async (request, signal, overlap) => {
    const call = order.filter((entry) => entry.startsWith("call")).length + 1;
    order.push(`call ${call}`);
    const result = await commit(
      request,
      signal,
      overlap === undefined
        ? undefined
        : {
            prospective: async (value) => {
              await overlap.prospective(value);
              writing = true;
              await held;
            },
          },
    );
    order.push(`result ${call} ${result.kind}`);
    return result;
  });
  const saving = save(runtime, collectionFiles("notes"));
  await expect.poll(() => writing, { timeout: 60_000 }).toBe(true);
  // An engine edit: it reaches history through the session FIFO, which the save holds until its
  // write ends.
  const editing = submitSource(runtime, HOME_PAGE_PATH, HOME_PAGE("Next"), "next-edit");
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  expect(order).toEqual(["call 1"]);
  release();
  expect((await saving).status).toBe("saved");
  expect((await editing).kind).toBe("accepted");
  // The edit's commit starts after the save's result.
  expect(order.slice(0, 3)).toEqual(["call 1", "result 1 accepted", "call 2"]);
}, 300_000);

it("a delivery that ends before its host line arms a retry that serves the committed revision", async () => {
  const selected = await historySourcedFixture({
    opening: true,
    defaultExecutor: { client: "interpreter", server: "interpreter" },
  });
  root = selected.root;
  // The save's first delivery ends at its publication, before the host is sent anything; the
  // write lands after it. The retry finds the revision pending and delivers it.
  let fail = false;
  const runtime = await start(selected, {
    afterPublicationActivation: async () => {
      if (!fail) return;
      fail = false;
      throw new Error("injected publication failure");
    },
  });
  await waitForServed(runtime, 0);
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted session");
  // The write starts a while after the delivery let it, as behind a busy history queue.
  const history = runtime.session.acceptedHistory;
  const commit = history.commit.bind(history);
  vi.spyOn(history, "commit").mockImplementation((request, signal, overlap) =>
    commit(
      request,
      signal,
      overlap === undefined
        ? undefined
        : {
            prospective: async (value) => {
              await overlap.prospective(value);
              await new Promise((resolve) => setTimeout(resolve, 300));
            },
          },
    ),
  );
  fail = true;
  await save(runtime, [
    { path: "src/hello.ts", text: 'export async function hello() { "use server"; return 1; }\n' },
  ]);
  expect(fail).toBe(false);
  expect(runtime.session.acceptedSnapshot().head.seq).toBe(1);
  await waitForServed(runtime, 1);
}, 300_000);
