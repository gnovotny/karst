/**
 * A SQLite project through a real native project URL: no database process, handlers commit and roll
 * back on the file, it survives a restart, and a file it does not own refuses the start.
 */
import { existsSync, renameSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";

import { readStarter, starterOpeningText } from "@karst/catalog/starters";
import { CHECKOUT_STARTERS } from "./checkout-starters.js";
import {
  HISTORY_SOURCED_ROUTING,
  HOME_PAGE,
  HOME_PAGE_PATH,
  replaceFilePatch,
  startHistorySourcedRuntime,
  submitSource,
  waitForServed,
} from "./history-sourced-fixture.js";

import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "../src/node-project-service.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import { inspectStoppedProject } from "../src/inspect-stopped.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import { openProjectAcceptedHistoryReadOnly } from "../src/accepted-history-read-only.js";
import {
  acceptedServerArtifactPieceSource,
  decodeAcceptedServerArtifact,
} from "@karst/app-host/publication";
import { embeddedTemplate, materializeTemplate } from "../../cli/src/create.js";
import { summarizeProjectStatus } from "../../cli/src/project/dev-output.js";
import {
  decodeProjectControlReply,
  encodeProjectControlRequest,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  type ProjectControlRequest,
} from "../src/control-protocol.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_CLSX_PACKAGE,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
  type ExactFixturePackage,
} from "./project-dependencies-fixture.js";

let root: string | undefined;
let service: RunningNodeProjectService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

const EVENT = "{ request: Request }";

async function projectControl(path: string, request: ProjectControlRequest) {
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const socket = createConnection(path);
    const chunks: Buffer[] = [];
    socket.once("connect", () => socket.end(encodeProjectControlRequest(request)));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);
  });
  return decodeProjectControlReply(bytes);
}

const FILES: Readonly<Record<string, string>> = {
  "src/app.tsx": "export default function App() { return <main>SQLite project</main>; }\n",
  "src/notes.ts": `"use server";
import { collection, find } from "karst/db";
const Notes = collection("notes", { title: { type: "text", required: true } });
export async function titles() {
  return (await find({ collection: "notes", select: { title: true }, sort: [{ title: "asc" }] })).map((row) => row.title);
}
`,
  // The whole handler is one transaction: a throw takes every write with it.
  "src/routes/api/whole.ts": `import { create } from "karst/db";
import { titles } from "../../notes";
export async function GET() { return { titles: await titles() }; }
export async function POST(event: ${EVENT}) {
  const { title, fail } = await event.request.json() as { title: string; fail?: boolean };
  await create({ collection: "notes", data: { title } });
  if (fail === true) throw new Error("the handler fails");
  return { titles: await titles() };
}
`,
  // A transaction inside the handler's transaction rolls back to its start.
  "src/routes/api/grouped.ts": `import { create, transaction } from "karst/db";
export async function POST(event: ${EVENT}) {
  const { title } = await event.request.json() as { title: string };
  await create({ collection: "notes", data: { title: title + "-before" } });
  const outcome = await transaction(async () => {
    await create({ collection: "notes", data: { title: title + "-inner" } });
    throw new Error("the group fails");
  }).catch((error: Error) => error.message);
  return { outcome };
}
`,
  // An immediate handler keeps each write; its transaction still groups.
  "src/routes/api/immediate.ts": `import { create, transaction } from "karst/db";
export async function POST(event: ${EVENT}) {
  "use autocommit";
  const { title } = await event.request.json() as { title: string };
  await create({ collection: "notes", data: { title: title + "-kept" } });
  await transaction(async () => {
    await create({ collection: "notes", data: { title: title + "-grouped-1" } });
    await create({ collection: "notes", data: { title: title + "-grouped-2" } });
  });
  await transaction(async () => {
    await create({ collection: "notes", data: { title: title + "-lost" } });
    throw new Error("the group fails");
  }).catch(() => undefined);
  throw new Error("the handler fails after its saves");
}
`,
  "src/routes/api/namespace.ts": `import * as db from "karst/db";
export function GET() { return db.drizzle.select(); }
`,
};

const configurationOf = (kind: "pglite" | "sqlite") =>
  JSON.stringify({
    data: { database: { kind } },
    agent: { protocols: ["patch"] },
    authoring: { nativeFilesystem: true },
    routing: { directory: "src/routes", pages: "explicit" },
  });

async function nativeProject(
  kind: "pglite" | "sqlite",
  files: Readonly<Record<string, string>> = FILES,
  declarationPackages?: readonly ExactFixturePackage[],
) {
  const directory = (root = await mkdtemp(join(tmpdir(), "karst-sqlite-project-")));
  await writeFile(join(directory, "karst.config.json"), configurationOf(kind));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(directory, path, ".."), { recursive: true });
    await writeFile(join(directory, path), text);
  }
  await installTestReleasePackages(directory);
  const projectDependencies = await installTestDependencies(
    directory,
    undefined,
    declarationPackages === undefined ? {} : { declarationPackages },
  );
  const project = await validateProjectRoot(directory, nodeProjectRootFileSystem);
  return {
    directory,
    project,
    browserPort: await reserveLoopbackPort(),
    dependencies: { ...TEST_NODE_PROJECT_SERVICE_DEPENDENCIES, projectDependencies },
  };
}

const post = (origin: string, path: string, body: unknown) =>
  fetch(`${origin}${path}`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  });

it("starts with no database process, commits on the file, and keeps its data across a restart", async () => {
  const { directory, project, browserPort, dependencies } = await nativeProject("sqlite");
  const file = join(directory, ".karst/runtime/sqlite");
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  const origin = new URL(service.browserUrl).origin;
  const titles = async () => {
    const response = await fetch(`${origin}/api/whole`, {
      headers: { accept: "application/json" },
    });
    const body = await response.text();
    expect(response.status, body).toBe(200);
    return (JSON.parse(body) as { titles: string[] }).titles;
  };
  await expect.poll(titles, { timeout: 120_000, interval: 200 }).toEqual([]);

  const status = await service.status();
  expect(status.data.database).toEqual({ kind: "sqlite", state: "running" });
  expect(status.application).toMatchObject({ kind: "active" });
  expect(existsSync(file)).toBe(true);
  // No worker's state, socket or data directory exists beside the file.
  expect(existsSync(join(directory, ".karst/state/pglite-infrastructure.json"))).toBe(false);
  expect(existsSync(join(directory, ".karst/runtime/pglite"))).toBe(false);

  // Transaction mode: a thrown handler takes its write with it.
  expect((await post(origin, "/api/whole", { title: "a" })).status).toBe(200);
  expect((await post(origin, "/api/whole", { title: "lost", fail: true })).status).toBe(400);
  expect(await titles()).toEqual(["a"]);

  // `transaction` inside a handler's transaction.
  const grouped = await post(origin, "/api/grouped", { title: "b" });
  expect(await grouped.json()).toEqual({ outcome: "the group fails" });
  expect(await titles()).toEqual(["a", "b-before"]);

  // Immediate mode: its saves stand although the handler throws, and its failed group is gone.
  expect((await post(origin, "/api/immediate", { title: "c" })).status).toBe(400);
  expect(await titles()).toEqual(["a", "b-before", "c-grouped-1", "c-grouped-2", "c-kept"]);

  const refused = await fetch(`${origin}/api/namespace`, {
    headers: { accept: "application/json" },
  });
  expect(await refused.json()).toMatchObject({ code: "KST_DRIZZLE_ON_SQLITE_AT_RUNTIME" });

  const accepted = (await service.status()).session;
  await service.close();
  service = undefined;
  const stopped = await inspectStoppedProject(project);
  expect(stopped.data.database).toEqual({ kind: "sqlite", state: "stopped" });

  service = await startNodeProjectService(project, { browserPort }, dependencies);
  expect((await service.status()).session).toEqual(accepted);
  await expect
    .poll(titles, { timeout: 120_000, interval: 200 })
    .toEqual(["a", "b-before", "c-grouped-1", "c-grouped-2", "c-kept"]);
  expect((await service.status()).diagnostics).toEqual([]);

  // Without its instance record the Project Instance Identity adopts the id the file names, so the
  // file opens and its rows serve.
  const instanceRecord = join(directory, ".karst/state/project-instance.json");
  const instance = /local-app:[a-z0-9_-]+/.exec(await readFile(instanceRecord, "utf8"))?.[0];
  expect(instance).toBeDefined();
  await service.close();
  service = undefined;
  await rm(instanceRecord);
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  await expect
    .poll(titles, { timeout: 120_000, interval: 200 })
    .toEqual(["a", "b-before", "c-grouped-1", "c-grouped-2", "c-kept"]);
  expect(await readFile(instanceRecord, "utf8")).toContain(`"${instance}"`);
  expect((await service.status()).diagnostics).toEqual([]);
}, 300_000);

const UNAWAITED_ROUTES: Readonly<Record<string, readonly [imports: string, body: string]>> = {
  seed: [
    "create",
    `const row = await create({ collection: "notes", data: { title: "seed" } });
  return { id: row.id };`,
  ],
  plain: ["create", `void create({ collection: "notes", data: { title: "plain" } });`],
  unique: ["create", `void create({ collection: "tags", data: { label: "unique" } });`],
  grouped: [
    "create, transaction",
    `await transaction(async () => {
    void create({ collection: "notes", data: { title: "grouped" } });
  });`,
  ],
  removed: [
    "create, remove",
    `await create({ collection: "notes", data: { title: "removed" } });
  void remove({ collection: "notes", id: ((await event.request.json()) as { id: string }).id });`,
  ],
  updated: [
    "create, update",
    `await create({ collection: "notes", data: { title: "updated" } });
  void update({
    collection: "notes",
    id: ((await event.request.json()) as { id: string }).id,
    data: { title: "changed" },
  });`,
  ],
  delayed: [
    "create",
    `await Promise.resolve();
  void create({ collection: "notes", data: { title: "delayed" } });`,
  ],
  immediate: [
    "create",
    `"use autocommit";
  void create({ collection: "notes", data: { title: "immediate" } });`,
  ],
};

it.each(["sqlite", "pglite"] as const)(
  "refuses a write a %s project's handler leaves unawaited, and keeps no row of it",
  async (kind) => {
    const { project, browserPort, dependencies } = await nativeProject(kind, {
      "src/app.tsx": FILES["src/app.tsx"]!,
      "src/notes.ts": `"use server";
import { collection, create, find } from "karst/db";
const Notes = collection("notes", { title: { type: "text", required: true } });
const Tags = collection("tags", { label: { type: "text", required: true, unique: true } });
export async function rows() {
  const notes = await find({ collection: "notes", select: { title: true }, sort: [{ title: "asc" }] });
  const tags = await find({ collection: "tags", select: { label: true } });
  return [...notes.map((row) => row.title), ...tags.map((row) => row.label)];
}
export async function left() {
  void create({ collection: "notes", data: { title: "called" } });
}
`,
      "src/routes/api/rows.ts": `import { rows } from "../../notes";
export async function GET() { return { rows: await rows() }; }
`,
      "src/routes/api/called.ts": `import { left } from "../../notes";
export async function POST() { await left(); return { ok: true }; }
`,
      ...Object.fromEntries(
        Object.entries(UNAWAITED_ROUTES).map(([name, [imports, body]]) => [
          `src/routes/api/${name}.ts`,
          `import { ${imports} } from "karst/db";
export async function POST(event: ${EVENT}) {
  ${body}
  return { ok: true };
}
`,
        ]),
      ),
    });
    service = await startNodeProjectService(project, { browserPort }, dependencies);
    const origin = new URL(service.browserUrl).origin;
    const rows = async () => {
      const response = await fetch(`${origin}/api/rows`, {
        headers: { accept: "application/json" },
      });
      const body = await response.text();
      expect(response.status, body).toBe(200);
      return (JSON.parse(body) as { rows: string[] }).rows;
    };
    await expect.poll(rows, { timeout: 120_000, interval: 200 }).toEqual([]);

    const { id } = (await (await post(origin, "/api/seed", {})).json()) as { id: string };
    expect(await rows()).toEqual(["seed"]);
    for (const [route, code] of [
      ["plain", "KST_CAPABILITY_USED_AFTER_RETURN"],
      ["unique", "KST_CAPABILITY_USED_AFTER_RETURN"],
      ["grouped", "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK"],
      ["removed", "KST_CAPABILITY_USED_AFTER_RETURN"],
      ["updated", "KST_CAPABILITY_USED_AFTER_RETURN"],
      ["delayed", "KST_CAPABILITY_USED_AFTER_RETURN"],
      ["called", "KST_CAPABILITY_USED_AFTER_RETURN"],
    ] as const) {
      const answer = await (await post(origin, `/api/${route}`, { id })).json();
      expect(answer, route).toMatchObject({ code });
      expect(await rows(), route).toEqual(["seed"]);
    }

    // An autocommit handler has no transaction to undo the write: it stands, and is still refused.
    const answer = await (await post(origin, "/api/immediate", {})).json();
    expect(answer).toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
    expect(await rows()).toEqual(["immediate", "seed"]);
  },
  300_000,
);

it("keeps no file for a client-only project", async () => {
  const { directory, project, browserPort, dependencies } = await nativeProject("sqlite", {
    "src/app.tsx": FILES["src/app.tsx"]!,
  });
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  await expect
    .poll(async () => (await service!.status()).application.kind, {
      timeout: 120_000,
      interval: 200,
    })
    .toBe("active");
  expect((await service.status()).data.database).toEqual({
    kind: "sqlite",
    state: "configured-not-started",
  });
  expect(existsSync(join(directory, ".karst/runtime/sqlite"))).toBe(false);
  await service.close();
  service = undefined;
  expect((await inspectStoppedProject(project)).data.database).toEqual({
    kind: "sqlite",
    state: "configured-not-started",
  });
}, 300_000);

// A server function's call writes its request record to the project database, so an image with
// one starts the database though it declares no collection: interpreted and native alike.
it("starts the database for server functions without a collection and answers their calls", async () => {
  const { directory, project, browserPort, dependencies } = await nativeProject("sqlite", {
    "src/app.tsx": FILES["src/app.tsx"]!,
    "src/ops.server.ts": `"use server";
export function greeting(name: string): string { return "hello " + name; }
`,
    "src/native.server.ts": `"use server";
"use esm";
export function nativeGreeting(name: string): string { return "native " + name; }
`,
  });
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  await expect
    .poll(async () => (await service!.status()).application.kind, {
      timeout: 120_000,
      interval: 200,
    })
    .toBe("active");
  expect((await service.status()).data.database).toEqual({ kind: "sqlite", state: "running" });
  const lifecycle = JSON.parse(
    await readFile(join(directory, ".karst/state/lifecycle/local-process.json"), "utf8"),
  ) as {
    payload: {
      phase: {
        active: { manifest: { endpoint: { host: string; port: number }; token: string } };
      };
    };
  };
  const { endpoint, token } = lifecycle.payload.phase.active.manifest;
  const call = async (path: string) => {
    const response = await fetch(`http://${endpoint.host}:${String(endpoint.port)}/${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      // A one-parameter function takes the whole payload.
      body: JSON.stringify("karst"),
    });
    return { status: response.status, body: (await response.json()) as unknown };
  };
  expect(await call("src/ops.server.ts/greeting")).toEqual({
    status: 200,
    body: { ok: true, value: "hello karst" },
  });
  expect(await call("src/native.server.ts/nativeGreeting")).toEqual({
    status: 200,
    body: { ok: true, value: "native karst" },
  });
}, 300_000);

it("refuses to start on a file another program wrote, and leaves it alone", async () => {
  const { directory, project, browserPort, dependencies } = await nativeProject("sqlite");
  await mkdir(join(directory, ".karst/runtime"), { recursive: true });
  const direct = new DatabaseSync(join(directory, ".karst/runtime/sqlite"));
  direct.exec("create table theirs (id integer); insert into theirs values (1)");
  direct.close();
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  await expect
    .poll(async () => (await service!.status()).diagnostics.map((row) => row.code), {
      timeout: 120_000,
      interval: 200,
    })
    .toContain("KST_SQLITE_FILE_REFUSED");
  const after = new DatabaseSync(join(directory, ".karst/runtime/sqlite"));
  expect(after.prepare("select count(*) as n from theirs").get()).toEqual({ n: 1 });
  after.close();
}, 300_000);

const DRIZZLE_ROUTE = `import { drizzle } from "karst/db";
import { notes } from "karst/db/schema";
export async function GET() { return { rows: await drizzle.select().from(notes) }; }
`;

/** The drizzle route rewritten to collection operations: it passes on SQLite. */
const TITLES_ROUTE = `import { titles } from "../../notes";
export async function GET() { return { titles: await titles() }; }
`;

it("repairs a folder project that used drizzle after a switch to SQLite in place, and never runs its old artifact", async () => {
  const { directory, project, browserPort, dependencies } = await nativeProject("pglite", {
    "src/app.tsx": FILES["src/app.tsx"]!,
    "src/notes.ts": FILES["src/notes.ts"]!,
    "src/routes/api/rows.ts": DRIZZLE_ROUTE,
  });
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  const origin = new URL(service.browserUrl).origin;
  const rows = () => fetch(`${origin}/api/rows`, { headers: { accept: "application/json" } });
  await expect
    .poll(async () => (await rows()).status, { timeout: 120_000, interval: 200 })
    .toBe(200);
  await service.close();
  service = undefined;

  await writeFile(join(directory, "karst.config.json"), configurationOf("sqlite"));
  const switched = await validateProjectRoot(directory, nodeProjectRootFileSystem);
  service = await startNodeProjectService(switched, { browserPort }, dependencies);
  // The start holds (KST_STARTUP_UPGRADE_HELD, then the refusal); the database kind notice is
  // its own owner's row.
  await expect
    .poll(async () => (await service!.status()).diagnostics.map((row) => row.code), {
      timeout: 60_000,
      interval: 200,
    })
    .toEqual([
      "KST_DATABASE_KIND_CHANGED",
      "KST_STARTUP_UPGRADE_HELD",
      "KST_SQL_ON_SQLITE_PROJECT",
    ]);
  const status = await service.status();
  expect(status.diagnostics.find((row) => row.code === "KST_STARTUP_UPGRADE_HELD")?.repair).toEqual(
    {
      id: "repair-held-source",
      params: { reason: "admission-configuration", sourceMode: "folder" },
    },
  );
  expect(status.application.kind).not.toBe("active");
  expect((await rows()).status).toBe(503);
  // Nothing opened the new engine, and the old database is left as it was.
  expect(existsSync(join(directory, ".karst/runtime/sqlite"))).toBe(false);
  expect(existsSync(join(directory, ".karst/runtime/pglite"))).toBe(true);

  // The upgrade preparer re-reads the accepted source without the SQLite policy, so a save that
  // drops the drizzle query is the upgrade: it serves on SQLite without a restart.
  await writeFile(join(directory, "src/routes/api/rows.ts"), TITLES_ROUTE);
  await expect
    .poll(async () => await (await rows()).text(), { timeout: 120_000, interval: 200 })
    .toContain("titles");
  const served = (await service.status()).diagnostics.map((row) => row.code);
  expect(served).not.toContain("KST_STARTUP_UPGRADE_HELD");
  expect(served).not.toContain("KST_SQL_ON_SQLITE_PROJECT");
  expect((await service.status()).session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
  expect(existsSync(join(directory, ".karst/runtime/sqlite"))).toBe(true);
}, 300_000);

it("repairs a history-sourced project that used drizzle after the same switch in place", async () => {
  const directory = (root = await mkdtemp(join(tmpdir(), "karst-sqlite-project-")));
  const configuration = (kind: "pglite" | "sqlite") =>
    JSON.stringify({
      data: { database: { kind } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: false },
      routing: HISTORY_SOURCED_ROUTING,
    });
  await writeFile(join(directory, "karst.config.json"), configuration("pglite"));
  await mkdir(join(directory, ".karst"));
  await writeFile(
    join(directory, ".karst/opening.json"),
    starterOpeningText(readStarter("empty", CHECKOUT_STARTERS)),
  );
  await installTestReleasePackages(directory);
  const installed = await installTestDependencies(directory);
  const browserPort = await reserveLoopbackPort();
  const start = async () => {
    const started = await startHistorySourcedRuntime({
      root: directory,
      project: await validateProjectRoot(directory, nodeProjectRootFileSystem),
      installed,
      browserPort,
    });
    service = started.service as RunningNodeProjectService;
    return started.runtime;
  };
  const opened = await start();
  const seeded = await submitSource(opened, HOME_PAGE_PATH, HOME_PAGE("Seeded"), "seed", [
    { path: "src/notes.ts", text: FILES["src/notes.ts"]! },
    { path: "src/routes/api/rows.ts", text: DRIZZLE_ROUTE },
  ]);
  expect(seeded.kind, JSON.stringify(seeded)).toBe("accepted");
  await waitForServed(opened, 1);
  if (opened.session.kind !== "ready") throw new Error("runtime has no accepted session");
  const seededSnapshot = opened.session.acceptedSnapshot();
  const later = await submitSource(opened, HOME_PAGE_PATH, HOME_PAGE("Later"), "later");
  expect(later.kind, JSON.stringify(later)).toBe("accepted");
  await waitForServed(opened, 2);
  await service!.close();
  service = undefined;

  await writeFile(join(directory, "karst.config.json"), configuration("sqlite"));
  const held = await start();
  const status = await held.status();
  // The start holds (KST_STARTUP_UPGRADE_HELD `admission-configuration`, then the refusal).
  const holdRow = status.diagnostics.find((row) => row.code === "KST_STARTUP_UPGRADE_HELD");
  expect(holdRow?.repair, JSON.stringify(status.diagnostics)).toEqual({
    id: "repair-held-source",
    params: { reason: "admission-configuration", sourceMode: "history" },
  });
  expect(status.diagnostics.map((row) => row.code)).toContain("KST_SQL_ON_SQLITE_PROJECT");
  expect(status.diagnostics.filter((row) => row.fault === "system")).toEqual([]);
  expect(status.session).toMatchObject({ kind: "accepted", head: { seq: 2 } });
  expect(status.promotion).toEqual({ kind: "none" });
  // An engine submit refuses with the hold.
  await expect(
    submitSource(held, HOME_PAGE_PATH, HOME_PAGE("Repair"), "repair"),
  ).rejects.toMatchObject({
    code: "KST_STARTUP_UPGRADE_HELD",
    repair: { params: { reason: "admission-configuration", sourceMode: "history" } },
  });

  // A view of an earlier revision refuses with the hold, before any host opens the new kind's
  // database.
  const viewed = await projectControl(service!.controlSocketPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "history",
    request: {
      kind: "view_revision",
      operationId: "held-view",
      target: {
        kind: "revision",
        selector: {
          acceptedRevisionId: seededSnapshot.accepted.acceptedRevisionId,
          acceptedRecordId: seededSnapshot.accepted.acceptedRecordId,
        },
      },
    },
  });
  expect(JSON.stringify(viewed)).toContain("KST_STARTUP_UPGRADE_HELD");
  expect(existsSync(join(directory, ".karst/runtime/sqlite"))).toBe(false);

  // The agent's draft edit that drops the drizzle query is the upgrade: it serves on SQLite
  // without a restart.
  const agent = await openAgent(await validateProjectRoot(directory, nodeProjectRootFileSystem));
  try {
    const repaired = await agent.call(
      "apply_patch",
      {
        target: { kind: "project" },
        patch: replaceFilePatch("src/routes/api/rows.ts", DRIZZLE_ROUTE, TITLES_ROUTE),
      },
      1,
    );
    expect(repaired, JSON.stringify(repaired)).toMatchObject({ status: "saved" });
  } finally {
    agent.close();
  }
  await waitForServed(held, 3);
  const served = await held.status();
  expect(served.diagnostics.map((row) => row.code)).not.toContain("KST_STARTUP_UPGRADE_HELD");
  expect(served.diagnostics.map((row) => row.code)).not.toContain("KST_SQL_ON_SQLITE_PROJECT");
  expect(existsSync(join(directory, ".karst/runtime/sqlite"))).toBe(true);
}, 300_000);

it("moves a project with collections from PGlite to an empty SQLite file, and leaves PGlite's data", async () => {
  const { directory, project, browserPort, dependencies } = await nativeProject("pglite", {
    "src/app.tsx": FILES["src/app.tsx"]!,
    "src/notes.ts": FILES["src/notes.ts"]!,
    "src/routes/api/whole.ts": FILES["src/routes/api/whole.ts"]!,
  });
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  const origin = new URL(service.browserUrl).origin;
  const titles = async () => {
    const response = await fetch(`${origin}/api/whole`, {
      headers: { accept: "application/json" },
    });
    return response.status === 200
      ? ((await response.json()) as { titles: string[] }).titles
      : response.status;
  };
  await expect.poll(titles, { timeout: 120_000, interval: 200 }).toEqual([]);
  expect((await post(origin, "/api/whole", { title: "on-pglite" })).status).toBe(200);
  await service.close();
  service = undefined;

  await writeFile(join(directory, "karst.config.json"), configurationOf("sqlite"));
  const switched = await validateProjectRoot(directory, nodeProjectRootFileSystem);
  service = await startNodeProjectService(switched, { browserPort }, dependencies);
  await expect.poll(titles, { timeout: 120_000, interval: 200 }).toEqual([]);
  expect((await service.status()).data.database).toEqual({ kind: "sqlite", state: "running" });
  expect(existsSync(join(directory, ".karst/runtime/pglite"))).toBe(true);
  await service.close();
  service = undefined;

  await writeFile(join(directory, "karst.config.json"), configurationOf("pglite"));
  const back = await validateProjectRoot(directory, nodeProjectRootFileSystem);
  service = await startNodeProjectService(back, { browserPort }, dependencies);
  await expect.poll(titles, { timeout: 120_000, interval: 200 }).toEqual(["on-pglite"]);
}, 300_000);

it("serves an interpreted module's karst/db namespace, whose drizzle refuses KST_DRIZZLE_ON_SQLITE_AT_RUNTIME", async () => {
  const { project, browserPort, dependencies } = await nativeProject("sqlite", {
    "src/app.tsx": FILES["src/app.tsx"]!,
    "src/notes.ts": FILES["src/notes.ts"]!,
    "src/routes/api/interpreted.ts": `"use interpreter";
import * as db from "karst/db";
export async function GET() {
  const rows = await db.find({ collection: "notes", select: { title: true } });
  return { titles: rows.map((row) => row.title) };
}
export async function POST(event: ${EVENT}) {
  const { title } = await event.request.json() as { title: string };
  await db.transaction(() => db.create({ collection: "notes", data: { title } }));
  return { ok: true };
}
`,
    "src/routes/api/drizzle.ts": `"use interpreter";
import * as db from "karst/db";
export function GET() { return db.drizzle.select(); }
`,
  });
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  const origin = new URL(service.browserUrl).origin;
  const titles = async () => {
    const response = await fetch(`${origin}/api/interpreted`, {
      headers: { accept: "application/json" },
    });
    const body = await response.text();
    expect(response.status, body).toBe(200);
    return (JSON.parse(body) as { titles: string[] }).titles;
  };
  await expect.poll(titles, { timeout: 120_000, interval: 200 }).toEqual([]);
  expect((await post(origin, "/api/interpreted", { title: "via-namespace" })).status).toBe(200);
  expect(await titles()).toEqual(["via-namespace"]);
  const refused = await fetch(`${origin}/api/drizzle`, { headers: { accept: "application/json" } });
  expect(await refused.json()).toMatchObject({ code: "KST_DRIZZLE_ON_SQLITE_AT_RUNTIME" });
}, 300_000);

it("serves an interpreted module's karst/db/schema namespace on PGlite", async () => {
  const { project, browserPort, dependencies } = await nativeProject("pglite", {
    "src/app.tsx": FILES["src/app.tsx"]!,
    "src/notes.ts": FILES["src/notes.ts"]!,
    "src/routes/api/tables.ts": `"use interpreter";
import { create, drizzle } from "karst/db";
import * as schema from "karst/db/schema";
export function GET() {
  return drizzle.select({ title: schema.notes.title }).from(schema.notes);
}
export async function POST() {
  await create({ collection: "notes", data: { title: "through-schema" } });
  return { ok: true };
}
`,
  });
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  const origin = new URL(service.browserUrl).origin;
  const read = async () => {
    const response = await fetch(`${origin}/api/tables`, {
      headers: { accept: "application/json" },
    });
    const body = await response.text();
    expect(response.status, body).toBe(200);
    return JSON.parse(body) as unknown;
  };
  await expect.poll(read, { timeout: 120_000, interval: 200 }).toEqual([]);
  expect((await post(origin, "/api/tables", {})).status).toBe(200);
  expect(await read()).toEqual([{ title: "through-schema" }]);
}, 300_000);

it("serves an interpreted module's package namespace with its default export", async () => {
  const { project, browserPort, dependencies } = await nativeProject(
    "sqlite",
    {
      "src/app.tsx": FILES["src/app.tsx"]!,
      "src/routes/api/classes.ts": `"use interpreter";
import * as classes from "clsx";
export function GET() {
  return { named: classes.clsx("a", { b: true }), viaDefault: classes.default("c", false && "d") };
}
`,
    },
    [TEST_CLSX_PACKAGE],
  );
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  const origin = new URL(service.browserUrl).origin;
  const read = async () => {
    const response = await fetch(`${origin}/api/classes`, {
      headers: { accept: "application/json" },
    });
    const body = await response.text();
    expect(response.status, body).toBe(200);
    return JSON.parse(body) as unknown;
  };
  await expect
    .poll(read, { timeout: 120_000, interval: 200 })
    .toEqual({ named: "a b", viaDefault: "c" });
}, 300_000);

it.each([
  {
    change: "replaced with another program's file",
    reason: "foreign",
    apply: (file: string) => {
      rmSync(file);
      rmSync(`${file}-wal`, { force: true });
      rmSync(`${file}-shm`, { force: true });
      const foreign = new DatabaseSync(file);
      foreign.exec("create table theirs (id integer)");
      foreign.close();
    },
  },
  {
    change: "replaced with another project's file",
    reason: "other-project",
    apply: (file: string) => {
      const other = new DatabaseSync(file);
      other.exec(
        "update karst_control set value = 'another-project' where key = 'project-instance'",
      );
      other.close();
    },
  },
  {
    change: "removed",
    reason: "absent",
    apply: (file: string) => {
      rmSync(file);
      rmSync(`${file}-wal`, { force: true });
      rmSync(`${file}-shm`, { force: true });
    },
  },
  {
    change: "moved away",
    reason: "absent",
    apply: (file: string) => renameSync(file, `${file}.moved`),
  },
])(
  "refuses KST_SQLITE_FILE_REFUSED $reason on a restart after the served file is $change",
  async ({ apply, reason }) => {
    const { directory, project, browserPort, dependencies } = await nativeProject("sqlite", {
      "src/app.tsx": FILES["src/app.tsx"]!,
      "src/notes.ts": FILES["src/notes.ts"]!,
      "src/routes/api/whole.ts": FILES["src/routes/api/whole.ts"]!,
    });
    const file = join(directory, ".karst/runtime/sqlite");
    service = await startNodeProjectService(project, { browserPort }, dependencies);
    const origin = new URL(service.browserUrl).origin;
    const served = async () =>
      (await fetch(`${origin}/api/whole`, { headers: { accept: "application/json" } })).status;
    await expect.poll(served, { timeout: 120_000, interval: 200 }).toBe(200);
    await service.close();
    service = undefined;

    apply(file);
    service = await startNodeProjectService(project, { browserPort }, dependencies);
    await expect
      .poll(async () => (await service!.status()).diagnostics.map((row) => row.code), {
        timeout: 60_000,
        interval: 200,
      })
      .toContain("KST_SQLITE_FILE_REFUSED");
    const refusal = (await service.status()).diagnostics.find(
      (row) => row.code === "KST_SQLITE_FILE_REFUSED",
    );
    expect(refusal).toMatchObject({
      fault: "system",
      repair: { id: "replace-sqlite-database-file", params: { reason } },
    });
    expect(await served()).toBe(503);
    expect(existsSync(file)).toBe(reason !== "absent");
    // The start block's line: a refused file is open under no host.
    expect((await service.status()).data.database.state).toBe(
      reason === "absent" ? "configured-not-started" : "stopped",
    );

    // A refused project stops cleanly, stays refused, and reports the refusal while stopped.
    await service.close();
    service = undefined;
    if (reason === "absent") {
      expect((await inspectStoppedProject(project)).diagnostics).toContainEqual(
        expect.objectContaining({ code: "KST_SQLITE_FILE_REFUSED", fault: "system" }),
      );
    }
    service = await startNodeProjectService(project, { browserPort }, dependencies);
    await expect
      .poll(async () => (await service!.status()).diagnostics.map((row) => row.code), {
        timeout: 60_000,
        interval: 200,
      })
      .toContain("KST_SQLITE_FILE_REFUSED");
    await service.close();
    service = undefined;

    // Restoring the file serves again from the data it holds.
    if (existsSync(`${file}.moved`)) {
      renameSync(`${file}.moved`, file);
      service = await startNodeProjectService(project, { browserPort }, dependencies);
      await expect.poll(served, { timeout: 120_000, interval: 200 }).toBe(200);
    }
  },
  300_000,
);

it("starts and serves after a stopped folder project gains routing and source files", async () => {
  const { directory, project, browserPort, dependencies } = await nativeProject("sqlite", {
    "src/app.tsx": FILES["src/app.tsx"]!,
  });
  await writeFile(
    join(directory, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "sqlite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: true },
    }),
  );
  const opened = await validateProjectRoot(directory, nodeProjectRootFileSystem);
  service = await startNodeProjectService(opened, { browserPort }, dependencies);
  await expect
    .poll(async () => (await service!.status()).sourceSynchronization.kind, {
      timeout: 120_000,
      interval: 200,
    })
    .toBe("synchronized");
  await service.close();
  service = undefined;

  await writeFile(join(directory, "karst.config.json"), configurationOf("sqlite"));
  for (const path of ["src/notes.ts", "src/routes/api/whole.ts"]) {
    await mkdir(join(directory, path, ".."), { recursive: true });
    await writeFile(join(directory, path), FILES[path]!);
  }
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  const origin = new URL(service.browserUrl).origin;
  await expect
    .poll(
      async () =>
        (await fetch(`${origin}/api/whole`, { headers: { accept: "application/json" } })).status,
      { timeout: 120_000, interval: 200 },
    )
    .toBe(200);
  // The start never installed over them.
  expect(await readFile(join(directory, "src/notes.ts"), "utf8")).toBe(FILES["src/notes.ts"]);
  // The save's own delivery can still be settling (KST_DELIVERY_PENDING) when the route first answers.
  await expect
    .poll(async () => (await service!.status()).diagnostics, { timeout: 60_000, interval: 200 })
    .toEqual([]);
}, 300_000);

it("reports KST_DATABASE_KIND_CHANGED for one service when a kind change starts empty beside retained data", async () => {
  const { directory, project, browserPort, dependencies } = await nativeProject("sqlite", {
    "src/app.tsx": FILES["src/app.tsx"]!,
    "src/notes.ts": FILES["src/notes.ts"]!,
    "src/routes/api/whole.ts": FILES["src/routes/api/whole.ts"]!,
  });
  const retained = join(directory, ".karst/runtime/pglite");
  await mkdir(retained, { recursive: true });
  const notice = async () =>
    (await service!.status()).diagnostics.filter((row) => row.code === "KST_DATABASE_KIND_CHANGED");

  service = await startNodeProjectService(project, { browserPort }, dependencies);
  const origin = new URL(service.browserUrl).origin;
  const served = async () =>
    (await fetch(`${origin}/api/whole`, { headers: { accept: "application/json" } })).status;
  await expect.poll(served, { timeout: 120_000, interval: 200 }).toBe(200);
  expect(await notice()).toEqual([
    expect.objectContaining({
      fault: "user",
      repair: {
        id: "restore-database-kind",
        params: { configured: "sqlite", retained: ["pglite"] },
      },
    }),
  ]);
  await service.close();

  // The configured kind's database now exists, so a later start says nothing.
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  await expect.poll(served, { timeout: 120_000, interval: 200 }).toBe(200);
  expect(await notice()).toEqual([]);
}, 300_000);

it("serves a collection on the SQLite database karst create writes, and its start line is true", async () => {
  const parent = (root = await mkdtemp(join(tmpdir(), "karst-sqlite-project-")));
  const directory = join(parent, "created");
  await materializeTemplate(
    directory,
    embeddedTemplate(
      "created",
      `0.0.0-dev.g${"0".repeat(40)}`,
      "npm",
      "11.18.0",
      "http://127.0.0.1:1/",
      [],
      true,
      "empty",
    ),
  );
  const created = JSON.parse(await readFile(join(directory, "karst.config.json"), "utf8")) as {
    data: { database: { kind: string } };
  };
  expect(created.data.database.kind).toBe("sqlite");
  // No `execution` key: the default executor, the interpreter on both hosts.
  expect(created).not.toHaveProperty("execution");
  // The starter's file pages route `src/routes`, so the route below is an HTTP entry.
  expect(created).toHaveProperty("routing", { directory: "src/routes", pages: "files" });
  await installTestReleasePackages(directory);
  const installed = await installTestDependencies(directory);
  const browserPort = await reserveLoopbackPort();
  const dependencies = {
    ...TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
    projectDependencies: installed,
  };
  const databaseLine = async () => summarizeProjectStatus(await service!.status()).get("database");
  const start = async () => {
    service = await startNodeProjectService(
      await validateProjectRoot(directory, nodeProjectRootFileSystem),
      { browserPort },
      dependencies,
    );
    return new URL(service.browserUrl).origin;
  };

  // The starter declares no collection: nothing opens a database.
  let origin = await start();
  await expect
    .poll(async () => (await service!.status()).sourceSynchronization.kind, {
      timeout: 120_000,
      interval: 200,
    })
    .toBe("synchronized");
  expect((await fetch(origin)).status).toBe(200);
  expect(await databaseLine()).toBe("sqlite configured-not-started");
  expect(existsSync(join(directory, ".karst/runtime/sqlite"))).toBe(false);
  await service!.close();
  service = undefined;

  // An author adds one collection and a route that uses it.
  for (const path of ["src/notes.ts", "src/routes/api/whole.ts"]) {
    await mkdir(join(directory, path, ".."), { recursive: true });
    await writeFile(join(directory, path), FILES[path]!);
  }
  origin = await start();
  const titles = async () => {
    const response = await fetch(`${origin}/api/whole`, {
      headers: { accept: "application/json" },
    });
    return response.status === 200 ? ((await response.json()) as { titles: unknown[] }) : null;
  };
  await expect.poll(titles, { timeout: 120_000, interval: 200 }).toEqual({ titles: [] });
  expect(await databaseLine()).toBe("sqlite running");
  const write = await post(origin, "/api/whole", { title: "first" });
  expect(write.status, await write.clone().text()).toBe(200);
  expect(await titles()).toEqual({ titles: ["first"] });
  expect(existsSync(join(directory, ".karst/runtime/sqlite"))).toBe(true);

  // Its data survives a restart.
  await service!.close();
  service = undefined;
  origin = await start();
  await expect.poll(titles, { timeout: 120_000, interval: 200 }).toEqual({ titles: ["first"] });
  expect(await databaseLine()).toBe("sqlite running");

  // The server ran the project's server code interpreted: its image holds only Karst's own ES
  // modules (capability bridges, schema, interpreter libraries), none of the project's.
  await service!.close();
  service = undefined;
  const history = await openProjectAcceptedHistoryReadOnly(
    await validateProjectRoot(directory, nodeProjectRootFileSystem),
  );
  try {
    const selector = history.currentSelector();
    if (selector === null) throw new Error("no accepted revision");
    const { material } = await history.loadAcceptedRevisionMaterial(selector);
    const server = material.sidecars.find(
      (row) => row.kind === "artifact" && row.id === material.deliveryIntent?.serverArtifactId,
    );
    if (server === undefined || server.kind !== "artifact") throw new Error("no server artifact");
    const artifact = decodeAcceptedServerArtifact(
      server.bytes,
      acceptedServerArtifactPieceSource(material.sidecars.filter((row) => row.kind === "artifact")),
    );
    expect(
      Object.keys(artifact.serverModules ?? {}).filter((path) => !path.startsWith("__karst/")),
    ).toEqual([]);
  } finally {
    await history.close();
  }
}, 300_000);
