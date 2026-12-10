/**
 * A browser project's database store on serving (`browser-store-port.ts`), reached by authoring's
 * infrastructure ports over a boundary channel on one `MessageChannel`, as in `loopback` mode: every
 * member crosses with its arguments and answer cloned, refusals keep their code, authoring verifies
 * its lease before a request reaches the store, and serving's close stops only a store opened since
 * authoring's own stop. `browser-{sqlite,pglite}-quota.test.ts` run the real infrastructures
 * through the same ports in `direct` mode.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessageChannel } from "node:worker_threads";

import { SqliteDatabaseFileRefusal } from "@karst/os/sqlite-connection";
import { afterEach, describe, expect, it } from "vitest";

import { createAuthoringEvents } from "../src/authoring-events.js";
import { openServingEndV1 } from "../src/authoring-proxy.js";
import { BrowserPGliteWriterError } from "../src/browser-pglite-remote.js";
import { browserStorageQuotaExceeded } from "../src/diagnostics.js";
import {
  browserPGliteStoreV1,
  browserSqliteStoreV1,
  serveDatabaseStoreV1,
  type ServedDatabaseStoreV1,
} from "../src/browser-store-port.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import type { AuthoringPortsV1, ServingPortsV1 } from "../src/runtime-boundary.js";
import { openAuthoringEndV1 } from "../src/serving-proxy.js";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const binding = Object.freeze({
  kind: "sqlite-browser-store",
  storeName: `.karst-sqlite-${"0".repeat(32)}`,
  projectInstanceId: "local-app:store",
  resourceManifestDigest: `b3:${"1".repeat(32)}`,
  socketPath: ".karst/sockets/sqlite.sock",
  worker: { revision: 1, projectInstanceId: "local-app:store", incarnation: "1", token: "t" },
});

/** A store whose members record their arguments and answer `answers[member]`, or throw it. */
function fakeStore(answers: Record<string, unknown>) {
  const calls: (readonly [string, readonly unknown[]])[] = [];
  const store = Object.fromEntries(
    Object.entries(answers).map(([member, answer]) => [
      member,
      async (...args: unknown[]) => {
        calls.push([member, args]);
        if (answer instanceof Error) throw answer;
        return answer;
      },
    ]),
  ) as ServedDatabaseStoreV1;
  return { store, calls };
}

/** Serving's store over a channel; answers authoring's request port and serving's end. */
async function crossed(store: ServedDatabaseStoreV1) {
  const root = await mkdtemp(join(tmpdir(), "karst-browser-store-port-"));
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "sqlite" } },
      agent: { protocols: ["source-edit"] },
    }),
  );
  const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
  await mkdir(project.socketsDirectory, { recursive: true });
  const lease = await acquireProjectMutationLease(project);
  closers.push(() => rm(root, { recursive: true, force: true }));
  closers.push(() => lease.close());
  const served = serveDatabaseStoreV1(store);
  const { port1, port2 } = new MessageChannel();
  closers.push(() => port1.close());
  const servingEnd = openServingEndV1(port2);
  const authoring = {
    events: createAuthoringEvents(() => undefined),
    portsWired: new Promise(() => undefined),
    controlMembers: new Promise(() => undefined),
    emitActivity: () => undefined,
  } as unknown as AuthoringPortsV1;
  const description = servingEnd.serve({ databaseStore: served.request } as ServingPortsV1);
  expect(description.exposed).toEqual(["serving.databaseStore"]);
  const request = openAuthoringEndV1(port1, authoring, description).databaseStore!;
  return { project, lease, request, served };
}

describe("the browser database store on serving", () => {
  it("carries every SQLite member, with its arguments and answer cloned", async () => {
    const { store, calls } = fakeStore({
      inspect: "present",
      binding,
      validateRetainedBinding: undefined,
      serving: false,
      stop: undefined,
    });
    const { project, lease, request } = await crossed(store);
    const sqlite = browserSqliteStoreV1({ project, lease, request });
    expect(await sqlite.inspect()).toBe("present");
    const answered = await sqlite.binding();
    expect(answered).toEqual(binding);
    expect(answered).not.toBe(binding);
    await sqlite.validateRetainedBinding(answered, true);
    expect(await sqlite.serving()).toBe(false);
    await sqlite.stop();
    expect(calls).toEqual([
      ["inspect", []],
      ["binding", []],
      ["validateRetainedBinding", [binding, true]],
      ["serving", []],
      ["stop", []],
    ]);
  });

  it("carries every PGlite member, ensure's answer the ready binding", async () => {
    const pglite = { kind: "pglite-project", binding: { token: "p" } };
    const { store, calls } = fakeStore({
      inspect: { status: "ready", projectInstanceId: "local-app:store", binding: pglite },
      ensure: pglite,
      binding: pglite,
      validateRetainedBinding: undefined,
      stop: undefined,
    });
    const { project, lease, request } = await crossed(store);
    const port = browserPGliteStoreV1({ project, lease, request });
    expect(await port.inspect()).toEqual({
      status: "ready",
      projectInstanceId: "local-app:store",
      binding: pglite,
    });
    expect(await port.ensure()).toEqual(pglite);
    expect(await port.binding()).toEqual(pglite);
    await port.validateRetainedBinding(pglite as never);
    await port.stop();
    expect(calls.map(([member]) => member)).toEqual([
      "inspect",
      "ensure",
      "binding",
      "validateRetainedBinding",
      "stop",
    ]);
    expect(calls[3]![1]).toEqual([pglite]);
  });

  it("keeps a refusal's code, fault and repair across the channel", async () => {
    const { store } = fakeStore({
      binding: new SqliteDatabaseFileRefusal("/data.sqlite", "absent"),
      ensure: new BrowserPGliteWriterError(),
      stop: browserStorageQuotaExceeded("browser-sqlite", new Error("quota")),
    });
    const { project, lease, request } = await crossed(store);
    await expect(browserSqliteStoreV1({ project, lease, request }).stop()).rejects.toMatchObject({
      code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
      fault: "user",
      repair: { id: "free-browser-storage", params: { component: "browser-sqlite" } },
    });
    await expect(browserSqliteStoreV1({ project, lease, request }).binding()).rejects.toMatchObject(
      {
        name: "SqliteDatabaseFileRefusal",
        code: "KST_SQLITE_FILE_REFUSED",
        fault: "system",
        repair: { id: "replace-sqlite-database-file", params: { reason: "absent" } },
      },
    );
    await expect(browserPGliteStoreV1({ project, lease, request }).ensure()).rejects.toMatchObject({
      message: "KST_BROWSER_RUNTIME_DATABASE_LOCKED: browser PGlite writer lock is unavailable",
      code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED",
      repair: { id: "report-system-fault", params: { reason: "lock-unavailable" } },
    });
  });

  it("refuses an opening request without crossing once authoring's lease is gone", async () => {
    const { store, calls } = fakeStore({ binding, ensure: binding });
    const { project, lease, request } = await crossed(store);
    await lease.close();
    const leaseGone = {
      code: "KST_MUTATION_LEASE_HOST_FAILED",
      repair: { params: { component: "project-mutation-lease" } },
    };
    await expect(browserSqliteStoreV1({ project, lease, request }).binding()).rejects.toMatchObject(
      leaseGone,
    );
    await expect(browserPGliteStoreV1({ project, lease, request }).ensure()).rejects.toMatchObject(
      leaseGone,
    );
    expect(calls).toEqual([]);
  });

  it("stops at serving's close only a store opened since authoring's stop", async () => {
    const { store, calls } = fakeStore({
      inspect: "absent",
      binding,
      serving: false,
      validateRetainedBinding: undefined,
      stop: undefined,
    });
    const { project, lease, request, served } = await crossed(store);
    const sqlite = browserSqliteStoreV1({ project, lease, request });
    // Authoring's lifecycle stops the store before serving's close; reads after it (a status
    // poll) open nothing, so the close stops nothing.
    await sqlite.binding();
    await sqlite.stop();
    await sqlite.inspect();
    await sqlite.serving();
    await sqlite.validateRetainedBinding(binding as never, false);
    await expect(request("withDatabasePort" as never)).rejects.toThrow(
      "the browser database store has no withDatabasePort",
    );
    await served.stop();
    expect(calls.map(([member]) => member)).toEqual([
      "binding",
      "stop",
      "inspect",
      "serving",
      "validateRetainedBinding",
    ]);
    calls.length = 0;
    // Authoring opened it and died: serving's close stops it, once.
    await sqlite.binding();
    await served.stop();
    await served.stop();
    expect(calls.map(([member]) => member)).toEqual(["binding", "stop"]);
  });
});
