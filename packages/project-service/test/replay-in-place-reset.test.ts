/**
 * Karstbox's in-place replay reset over the real SQLite runtime (`docs/specs/data.md`, Emptying in
 * place): authoring's reset port stops the serving app server and empties the database, and the
 * next accepted revision (the opening's restore, or a save) launches a new host that realizes its
 * shape as on a new database. A restore that changes nothing delivers nothing, so the port serves
 * latest again, which karstbox's delivery activates because it rechecks completed serving. Emptying
 * without the stop refuses the next activation.
 */
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { dirname } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { emptySqliteDatabase, SQLITE_BOOT_DDL } from "@karst/app-host/sqlite-database";
import { PATCH_SOURCE_ADAPTER_V3 } from "@karst/authoring-surface/source-format-adapters";
import {
  decodeProjectControlReply,
  encodeProjectControlRequest,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
} from "../src/control-protocol.js";
import * as localProcess from "../src/local-process-lifecycle.js";
import * as projectDelivery from "../src/project-delivery-adapter.js";
import { databaseCleanupConfirmationPath } from "../src/project-database-cleanup.js";
import * as projectSourceTargets from "../src/project-source-target.js";
import type { ReplayResetPortV1 } from "../src/replay-load.js";
import * as replayReset from "../src/replay-reset.js";
import type { ProjectRuntimeState } from "../src/runtime.js";
import * as sqliteInfrastructure from "../src/sqlite-infrastructure.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
} from "../src/source-target-authoring.js";
import {
  historySourcedFixture,
  startHistorySourcedRuntime,
  waitForServed,
  type HistorySourcedFixture,
} from "./history-sourced-fixture.js";

type AdapterInput = Parameters<typeof projectSourceTargets.createProjectSourceTargetAdapterV1>[0];
const adapterInputs: AdapterInput[] = [];
const createAdapter = projectSourceTargets.createProjectSourceTargetAdapterV1;
const adapterSpy = vi
  .spyOn(projectSourceTargets, "createProjectSourceTargetAdapterV1")
  .mockImplementation((input) => {
    adapterInputs.push(input);
    return createAdapter(input);
  });
const hosts: number[] = [];
const createLifecycle = localProcess.createProjectLocalProcessLifecycle;
const lifecycleSpy = vi
  .spyOn(localProcess, "createProjectLocalProcessLifecycle")
  .mockImplementation((options) =>
    createLifecycle({
      ...options,
      onHostProcessCreated: (processId) => {
        hosts.push(processId);
        options.onHostProcessCreated?.(processId);
      },
    }),
  );
const composed: sqliteInfrastructure.ProjectSqliteLifecycle[] = [];
const createSqlite = sqliteInfrastructure.createProjectSqliteLifecycle;
const sqliteSpy = vi
  .spyOn(sqliteInfrastructure, "createProjectSqliteLifecycle")
  .mockImplementation((options) => {
    const lifecycle = createSqlite(options);
    composed.push(lifecycle);
    return lifecycle;
  });
// In-place loads are karstbox's, whose delivery rechecks completed serving (its browser profile).
const createDelivery = projectDelivery.createFinalProjectDeliveryPortV1;
const deliverySpy = vi
  .spyOn(projectDelivery, "createFinalProjectDeliveryPortV1")
  .mockImplementation((input) => createDelivery({ ...input, recheckCompletedServing: true }));
const resets: ReplayResetPortV1[] = [];
const createReset = replayReset.createReplayReset;
const resetSpy = vi.spyOn(replayReset, "createReplayReset").mockImplementation((dependencies) => {
  const port = createReset(dependencies);
  resets.push(port);
  return port;
});

let fixture: HistorySourcedFixture | undefined;
let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>> | undefined;
afterAll(async () => {
  adapterSpy.mockRestore();
  lifecycleSpy.mockRestore();
  sqliteSpy.mockRestore();
  resetSpy.mockRestore();
  deliverySpy.mockRestore();
  await started?.service.close();
  if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
});

const running = (): ProjectRuntimeState => {
  if (started === undefined) throw new Error("No project runtime");
  return started.runtime;
};
const seqOf = () => {
  const session = running().session;
  if (session.kind !== "ready") throw new Error("No project session");
  return session.acceptedSnapshot().head.seq;
};
/** The runtime's SQLite lifecycle and authoring's reset port. */
const lifecycle = () => composed.at(-1)!;
const reset = () => resets.at(-1)!;

let invocations = 0;
function patch(lines: string) {
  return createSourceTargetAuthoringCoordinatorV1({
    target: { kind: "project" },
    adapter: createAdapter(adapterInputs.at(-1)!),
    backing: createMemorySourceTargetAuthoringBackingV1(),
  }).mutate({
    adapter: PATCH_SOURCE_ADAPTER_V3,
    request: {
      patch: `*** Begin Patch\n*** Update File: src/routes/index.tsx\n@@\n${lines}\n*** End Patch\n`,
    },
    invocationId: `ati1_b3:${(++invocations).toString(16).padStart(32, "0")}`,
    attachmentKey: "in-place-reset",
  } as never);
}
async function saved(lines: string) {
  const result = await patch(lines);
  expect(result.status, JSON.stringify(result)).toBe("saved");
  await waitForServed(running(), seqOf());
}

async function rows(sql: string): Promise<readonly Record<string, unknown>[]> {
  return lifecycle().withDatabasePort((port) =>
    port.transaction(async (session) => {
      const result = await session.execute({ sql, params: [], result: "rows" });
      return result.rows as readonly Record<string, unknown>[];
    }),
  );
}
const tables = async () =>
  (
    await rows(
      `select name from sqlite_schema where type = 'table' and name not like 'sqlite\\_%' escape '\\' order by name`,
    )
  ).map((row) => String(row.name));
const position = async () =>
  Number((await rows(`select value from karst_control where key = 'position'`))[0]!.value);

/** The tables the store creates when it opens: kept, emptied of rows. */
const BOOT_TABLES = new Set(
  [...SQLITE_BOOT_DDL.matchAll(/create table if not exists (\w+)/giu)].map((match) =>
    match[1]!.toLowerCase(),
  ),
);

async function history(request: unknown) {
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const socket = createConnection(started!.service.controlSocketPath);
    const chunks: Buffer[] = [];
    socket.once("connect", () =>
      socket.end(
        encodeProjectControlRequest({
          protocol: PROJECT_CONTROL_PROTOCOL,
          revision: PROJECT_CONTROL_REVISION,
          method: "history",
          request,
        } as never),
      ),
    );
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);
  });
  return decodeProjectControlReply(bytes);
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const HOME = "export default function Home() {";
const COLLECTIONS = (title: string) =>
  `export const Todo = collection("todo", { title: { type: "${title}" } });\n+export const Tag = collection("tag", { label: { type: "text" }, item: { type: "relationship", collection: "todo" } });`;
const DECLARE = `-${HOME}\n+import { collection } from "karst/db";\n+${COLLECTIONS("text")}\n+${HOME}`;

/**
 * The shape a fresh project's save realizes: ordinal 0, no rows. The activations are the opening's
 * (on the retained database, where a fresh project runs no app server) and the save's.
 */
async function expectFreshShape(): Promise<void> {
  expect(
    await rows(`select entity, ordinal from karst_shape_registry order by entity, ordinal`),
  ).toEqual([
    { entity: "tag", ordinal: 0 },
    { entity: "todo", ordinal: 0 },
  ]);
  expect(await rows(`select count(*) as n from todo`)).toEqual([{ n: 0 }]);
  expect(await rows(`select count(*) as n from karst_version_activations`)).toEqual([{ n: 2 }]);
}

it("empties the database in place; the opening's restore and the next save realize it as new", async () => {
  fixture = await historySourcedFixture({ opening: true, databaseKind: "sqlite" });
  started = await startHistorySourcedRuntime(fixture);
  await waitForServed(running(), 0);

  // A revision that runs an app server on the database, with rows in a referenced table, an
  // upload's quota and a settled data confirmation's file.
  await saved(DECLARE);
  expect(await lifecycle().inspect()).toMatchObject({ ok: true, status: "active" });
  const firstHost = hosts.at(-1)!;
  await rows(`insert into todo (id, title) values ('00000000-0000-4000-8000-000000000001', 'a')`);
  await rows(
    `insert into tag (id, label, "itemId") values ('00000000-0000-4000-8000-000000000002', 'x', '00000000-0000-4000-8000-000000000001')`,
  );
  await rows(
    `update karst_storage_quota set "totalBytes" = 10, "objectCount" = 1 where id = 'singleton'`,
  );
  const confirmation = databaseCleanupConfirmationPath(fixture.project.karstDirectory);
  await mkdir(dirname(confirmation), { recursive: true });
  await writeFile(confirmation, "{}");
  expect(await lifecycle().acknowledgedShapeActivation?.()).toBeDefined();
  const before = await position();

  // The emptying stops the host and leaves only the boot tables, the position not below.
  await expect(reset().emptyDatabase()).resolves.toBeNull();
  await expect(lifecycle().inspect()).resolves.toMatchObject({ ok: true, status: "stopped" });
  expect(await lifecycle().acknowledgedShapeActivation?.()).toBeUndefined();
  await vi.waitFor(() => expect(alive(firstHost)).toBe(false), { timeout: 10_000 });
  expect(new Set(await tables())).toEqual(BOOT_TABLES);
  expect((await rows(`select key from karst_control order by key`)).map((row) => row.key)).toEqual([
    "boot-ddl",
    "position",
    "project-instance",
  ]);
  expect(await position()).toBeGreaterThanOrEqual(before);
  expect(existsSync(confirmation)).toBe(false);
  // The singleton stays, so an upload's quota step still finds its row.
  expect(
    await rows(
      `update karst_storage_quota set "totalBytes" = "totalBytes" + 3, "objectCount" = "objectCount" + 1 where id = 'singleton' returning "totalBytes", "objectCount"`,
    ),
  ).toEqual([{ totalBytes: 3, objectCount: 1 }]);

  // The opening's restore is the next accepted revision: a new host serves it.
  const head = seqOf();
  const hostsBefore = hosts.length;
  await expect(reset().restoreOpening()).resolves.toEqual({ outcome: "accepted" });
  await waitForServed(running(), head + 1);
  await expect(lifecycle().inspect()).resolves.toMatchObject({ ok: true, status: "active" });
  expect(hosts.length).toBe(hostsBefore + 1);
  expect(await tables()).not.toContain("todo");

  // A same-named collection with another field type is accepted as on a fresh project.
  await saved(DECLARE.replace(COLLECTIONS("text"), COLLECTIONS("number")));
  await expectFreshShape();
  expect(await position()).toBeGreaterThan(before);
}, 300_000);

it("serves latest again when the restore after the emptying changes nothing", async () => {
  // A Rewind to the opening keeps the collections' tables and rows as retained storage.
  await rows(`insert into todo (id, title) values ('00000000-0000-4000-8000-000000000003', 7)`);
  const opening = (() => {
    const session = running().session;
    if (session.kind !== "ready") throw new Error("No project session");
    return session.acceptedHistory;
  })();
  const zero = await opening.loadAcceptedRecord(await opening.resolveRevisionRef("#0"));
  if (zero.kind !== "loaded") throw new Error("no #0");
  const head = seqOf();
  const rewound = await history({
    kind: "restore_revision",
    operationId: "rewind-to-the-opening",
    target: {
      kind: "revision",
      selector: {
        acceptedRevisionId: zero.value.acceptedRevisionId,
        acceptedRecordId: zero.value.acceptedRecordId,
      },
    },
  });
  expect(rewound, JSON.stringify(rewound)).toMatchObject({
    ok: true,
    result: { kind: "history", result: { outcome: "served", value: { outcome: "accepted" } } },
  });
  await waitForServed(running(), head + 1);
  expect(await rows(`select count(*) as n from todo`)).toEqual([{ n: 1 }]);

  // The emptying stops the host; the restore at the opening's content accepts nothing.
  await expect(reset().emptyDatabase()).resolves.toBeNull();
  await expect(reset().restoreOpening()).resolves.toEqual({ outcome: "unchanged" });
  expect(seqOf()).toBe(head + 1);
  await expect(lifecycle().inspect()).resolves.toMatchObject({ ok: true, status: "stopped" });
  const hostsBefore = hosts.length;
  await expect(reset().serveLatest()).resolves.toBeNull();
  await expect(lifecycle().inspect()).resolves.toMatchObject({ ok: true, status: "active" });
  expect(hosts.length).toBe(hostsBefore + 1);
  expect(alive(hosts.at(-1)!)).toBe(true);
  expect(await tables()).not.toContain("todo");

  await saved(DECLARE.replace(COLLECTIONS("text"), COLLECTIONS("number")));
  await expectFreshShape();
}, 300_000);

it("an emptying without the stop refuses the next activation", async () => {
  // A host launched over a predecessor is not acknowledged (as after a restart); the successor
  // activation on that live host is, as a replay's edits are after the reset.
  await saved(
    `-${HOME}\n+export const Note = collection("note", { body: { type: "text" } });\n+${HOME}`,
  );
  expect(await lifecycle().acknowledgedShapeActivation?.()).toBeDefined();
  await lifecycle().withDatabasePort(emptySqliteDatabase);
  const refusedAt = seqOf();
  await patch(`-${COLLECTIONS("number").split("\n")[0]}\n+${COLLECTIONS("text").split("\n")[0]}`);
  expect(seqOf()).toBe(refusedAt + 1);
  await expect
    .poll(async () => (await running().status()).delivery, { timeout: 60_000, interval: 100 })
    .toMatchObject({ kind: "held", acceptedHead: { seq: refusedAt + 1 } });
  expect(JSON.stringify((await running().status()).delivery)).toContain(
    "conflicting-version-activation-selector",
  );
}, 300_000);

it("a restart between the emptying and the restore serves the emptied database as new", async () => {
  await started?.service.close();
  if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
  fixture = await historySourcedFixture({ opening: true, databaseKind: "sqlite" });
  started = await startHistorySourcedRuntime(fixture);
  await waitForServed(running(), 0);
  await saved(DECLARE);
  await rows(`insert into todo (id, title) values ('00000000-0000-4000-8000-000000000001', 'a')`);
  await expect(reset().emptyDatabase()).resolves.toBeNull();
  const head = seqOf();

  // The service's own close finds the lifecycle already stopped.
  await started.service.close();
  started = undefined;
  started = await startHistorySourcedRuntime(fixture);
  await waitForServed(running(), head);
  await expect(lifecycle().inspect()).resolves.toMatchObject({ ok: true, status: "active" });
  expect(await rows(`select count(*) as n from todo`)).toEqual([{ n: 0 }]);
  expect(await rows(`select entity, ordinal from karst_shape_registry order by entity`)).toEqual([
    { entity: "tag", ordinal: 0 },
    { entity: "todo", ordinal: 0 },
  ]);
}, 300_000);
