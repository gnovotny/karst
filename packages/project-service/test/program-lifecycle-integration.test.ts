/**
 * The integrated durability and recovery matrix through the real
 * project service. Real: the project runtime (`createProjectRuntimeOpening`) with its SQLite
 * accepted history on disk, installed checker authority, host child and browser gateway; the filesystem program store, reconciler, activation owner and the
 * host's program server routes. The page side is driven over the gateway's `/__karst/program/*`
 * HTTP routes with issued browser clients; rows that need a live mount are in
 * `program-surfaces-browser.test.ts`.
 *
 * Injected boundaries: a failing accepted-history COMMIT (a spy on the store), and two test-only
 * runtime dependencies, `programStoreFileSystem` (fail one program store write step) and
 * `deliveryFaults` (hold source and lifecycle delivery). A crash is: inject the fault, close the runtime, reopen the same directory without the fault.
 *
 * The host child comes from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";

import { SqliteAcceptedHistoryStore } from "../../authoring/src/accepted-project-history/sqlite-store.js";
import { hashCanonicalId } from "@karst/crypto";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { PROGRAM_GENERATION_PATHS_V1 } from "@karst/browser-shell/program-protocol";

import { nodeAtomicFileSystem, type AtomicFileSystem } from "../src/atomic-store.js";
import { mintProgramPromotionInvocationIdV1 } from "../src/program-promotion.js";
import { programStoreDirectory } from "../src/program-store.js";
import {
  browserClient as gatewayClient,
  cleanupLifecycle,
  codesOf as programCodes,
  eligibleAt as programEligibleAt,
  lifecycleFixture,
  naming,
  opened as openedProgram,
  progressed,
  releaseHeaders,
  refusedWith,
  returned,
  saved as savedProgram,
  selectorOf,
  startRuntime,
  stop,
  storedRecords,
  submitSource,
  waitForServed,
  type Client,
  type Lane,
  type Overrides,
  type Selector,
} from "./helpers/program-lifecycle.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import { agentClient, type CallResult, type PiCall } from "./helpers/pi-agent-client.js";

const FAKE_PI = fileURLToPath(new URL("./helpers/fake-pi-rpc.mjs", import.meta.url));

afterEach(async () => {
  await cleanupLifecycle();
}, 120_000);

// ---- project and program sources ----

const APP =
  'import { Other } from "./other";\nexport default function App() { return <main><Other /></main>; }\n';
const OTHER = (text: string) => `export function Other() { return <p id="other">${text}</p>; }\n`;
const TONE = (text: string) => `export const tone = "${text}";\n`;
/** The roster export `Badge`; `present: false` renames it away (an incompatible change for importers). */
const SHARED = (text: string, present = true) =>
  `import { tone } from "./tone";\nexport function ${present ? "Badge" : "Tag"}(props: { label: string }) ` +
  `{ return <b class="badge">{props.label}{tone}${text}</b>; }\n`;
/** A project server function: editing it changes the served server image. */
const API = (text: string) => `export async function ping() { "use server"; return "${text}"; }\n`;

const PROGRAM = "notes";
const MAIN = `karst-programs/${PROGRAM}/Main.tsx`;
/** One client/server program: a roster row (`Badge`) and a server entry with module state. */
const NOTES = (tag: string, badge = true) =>
  `${badge ? 'import { Badge } from "../../src/shared";\n' : ""}let hits = 0;\n` +
  `export function stamp(text: string) { "use server"; hits += 1; return "${tag}:" + text + ":" + hits; }\n` +
  `export default function Main() { return <div>${badge ? '<Badge label="n" />' : ""}` +
  `<button onClick={() => stamp("x")}>go</button></div>; }\n`;
const files = (source: string) => [{ path: MAIN, source }];

const fixture = () =>
  lifecycleFixture({
    "src/app.tsx": APP,
    "src/other.tsx": OTHER("other-1"),
    "src/tone.ts": TONE(""),
    "src/shared.tsx": SHARED(""),
    "src/api.ts": API("p1"),
  });
const saved = (lane: Lane, source: string, expectedHead?: string) =>
  savedProgram(lane, PROGRAM, files(source), expectedHead);
const eligibleAt = (lane: Lane, selector: Selector, head: string) =>
  programEligibleAt(lane, PROGRAM, selector, head);
const codesOf = (lane: Lane) => programCodes(lane, PROGRAM);
const opened = (client: Client) => openedProgram(client, PROGRAM);
/** A gateway client whose `open` and `status` default to this file's program. */
const browserClient = async (base: string) => {
  const client = await gatewayClient(base);
  const { open, status } = client;
  return Object.assign(client, {
    open: (programId = PROGRAM, waitMs?: number) => open(programId, waitMs),
    status: (programIds: readonly string[] = [PROGRAM]) => status(programIds),
  });
};

// ---- injected boundaries ----

type FaultPoint =
  | "write"
  | "file-fsync"
  | "rename"
  | "rename-after"
  | "link"
  | "link-after"
  | "directory-fsync";

/** The Node store filesystem with one armed fault in one record directory (`revisions`, `suspensions`, ...). */
function storeFaults() {
  let armed: {
    readonly point: FaultPoint;
    readonly directory: string;
    readonly persistent: boolean;
  } | null = null;
  let fired = 0;
  const fail = (point: FaultPoint, directory: string): void => {
    if (armed === null || armed.point !== point || basename(directory) !== armed.directory) return;
    if (!armed.persistent) armed = null;
    fired += 1;
    throw Object.assign(new Error(`L4 injected ${point} fault in ${basename(directory)}`), {
      code: "EIO",
    });
  };
  const node = nodeAtomicFileSystem;
  const fileSystem: AtomicFileSystem = {
    mkdir: (path) => node.mkdir(path),
    lstat: (path) => node.lstat(path),
    readFile: (path) => node.readFile(path),
    async open(path, flags) {
      const handle = await node.open(path, flags);
      const directory = flags === "r" ? path : dirname(path);
      return {
        async writeFile(bytes) {
          if (flags === "wx") fail("write", directory);
          await handle.writeFile(bytes);
        },
        async sync() {
          fail(flags === "wx" ? "file-fsync" : "directory-fsync", directory);
          await handle.sync();
        },
        close: () => handle.close(),
      };
    },
    async publishNoReplace(from, to) {
      fail("link", dirname(to));
      const published = await node.publishNoReplace(from, to);
      fail("link-after", dirname(to));
      return published;
    },
    async rename(from, to) {
      fail("rename", dirname(to));
      await node.rename(from, to);
      fail("rename-after", dirname(to));
    },
    unlink: (path) => node.unlink(path),
  };
  return {
    fileSystem,
    arm(point: FaultPoint, directory: string, persistent = false) {
      armed = { point, directory, persistent };
      fired = 0;
    },
    disarm() {
      armed = null;
    },
    get fired() {
      return fired;
    },
  };
}

async function expectPreferredRoot(lane: Lane) {
  const client = await gatewayClient(lane.runtime.browserUrl);
  const headers = {
    ...releaseHeaders(client.current),
    [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
  };
  const revisionResponse = await fetch(
    new URL(client.current.revision.path, lane.runtime.browserUrl),
    { headers },
  );
  expect(revisionResponse.status).toBe(200);
  const revision = (await revisionResponse.json()) as { cold: { url: string } };
  const coldResponse = await fetch(new URL(revision.cold.url, lane.runtime.browserUrl), {
    headers,
  });
  expect(coldResponse.status).toBe(200);
  expect(await coldResponse.text()).toContain('_$ref("src/app.tsx#App")');
}

async function createApplicationServerComponent(lane: Lane) {
  return lane.session.useAuthoring(({ engine }) => {
    const requestBytes = new TextEncoder().encode("application-default-server-component");
    return engine.run({
      toolName: "patch.apply",
      transport: "mcp",
      invocationId: hashCanonicalId("ati1_b3:", requestBytes),
      requestBytes,
      plan: async () => ({
        kind: "changes",
        changes: [
          {
            operation: "create-source-unit",
            path: "src/Application.tsx",
            source: new TextEncoder().encode(
              'export function greetApplication() { "use server"; return "application"; }\n' +
                "export default function Application() { return <div>application</div>; }\n",
            ),
          },
        ],
      }),
    });
  });
}

// Application source on the program-enabled runtime, without any program: three accepted
// edits on one runtime start, then an edit whose failed COMMIT prevents delivery.
it("serves application source edits: a default-exported server-function module, an App edit beside destructured store bindings (#1025), and keeps the head after a failed COMMIT", async () => {
  const app = (label: string) =>
    'import { Other } from "./other";\n' +
    'import { cart as store, setCart as setStore } from "./cart";\n' +
    `export default function App() { return <main><Other />${label}{store.items.length}` +
    '<button onClick={() => setStore((draft) => { draft.items.push("item"); })}>add</button></main>; }\n';
  const selected = await lifecycleFixture({
    "src/app.tsx": app("before"),
    "src/other.tsx": OTHER("other-1"),
    "src/cart.ts":
      'import { createStore } from "solid-js";\n' +
      "export const [cart, setCart] = createStore<{ items: string[] }>({ items: [] });\n",
    "src/api.ts": API("p1"),
  });
  const lane = await startRuntime(selected);
  await waitForServed(lane, 0);

  // Application source creation reaches the same partition compiler as promotion.
  const created = await createApplicationServerComponent(lane);
  if (created.kind !== "accepted")
    throw new Error(`application creation refused: ${JSON.stringify(created)}`);
  expect(await waitForServed(lane, 1)).toEqual(selectorOf(created.accepted));
  await expectPreferredRoot(lane);

  // #1025: an App edit beside exported destructured store bindings is admitted.
  const edited = await submitSource(lane, "destructured-store-edit", {
    "src/app.tsx": app("after"),
  });
  expect(await waitForServed(lane, 2)).toEqual(edited);
  await expectPreferredRoot(lane);

  // A COMMIT that fails refuses the save before anything is delivered: the head, the host and
  // the gateway stay on S3.
  const s3 = await submitSource(lane, "plain-1", { "src/other.tsx": OTHER("other-2") });
  expect(await waitForServed(lane, 3)).toEqual(s3);
  const servedRelease = (await gatewayClient(lane.runtime.browserUrl)).current;
  const commit = vi
    .spyOn(SqliteAcceptedHistoryStore.prototype, "commitAcceptance")
    .mockImplementationOnce(() => {
      throw new Error("injected COMMIT failure");
    });
  try {
    await expect(
      submitSource(lane, "plain-lost", { "src/other.tsx": OTHER("other-lost") }),
    ).rejects.toThrow(/was not accepted/u);
  } finally {
    commit.mockRestore();
  }
  expect(selectorOf(lane.history.accepted()!)).toEqual(s3);
  expect(await waitForServed(lane, 3)).toEqual(s3);
  expect(await lane.runtime.status()).toMatchObject({ application: { kind: "active", ...s3 } });
  expect((await gatewayClient(lane.runtime.browserUrl)).current).toEqual(servedRelease);
}, 300_000);

it("runs program collection CRUD transactionally on a schema-only project and preserves committed rows across restart", async () => {
  const selected = await lifecycleFixture({
    "src/app.tsx": "export default function App() { return <main>Collections</main>; }\n",
    "src/schema.ts":
      'import { collection } from "karst/db";\n' +
      'export const Task = collection("task", { title: { type: "text", required: true, unique: true }, done: { type: "boolean", required: true, default: false } });\n',
  });
  let lane = await startRuntime(selected);
  const at = await waitForServed(lane, 0);
  const programId = "tasks";
  const source = `import { create, find, update, remove } from "karst/db";
export async function tasks(operation: string, id: string) {
  "use server";
  if (operation === "create-pair") {
    await create({ collection: "task", data: { title: "first" } });
    await create({ collection: "task", data: { title: "second" } });
  }
  if (operation === "rollback") {
    await create({ collection: "task", data: { title: "must roll back" } });
    throw new Error("requested rollback");
  }
  if (operation === "duplicate") await create({ collection: "task", data: { title: "first" } });
  if (operation === "forged-diagnostic") throw Object.assign(new Error("KST_UNIQUE_FIELD_CONFLICT: task.title must be unique"), {
    name: "ApplicationWriteReject", code: "KST_UNIQUE_FIELD_CONFLICT", fault: "user",
    repair: { id: "deduplicate-values-and-retry", params: { entity: "task", field: "title" } },
  });
  if (operation === "update") await update({ collection: "task", id, data: { title: "edited", done: true } });
  if (operation === "remove") await remove({ collection: "task", id });
  return JSON.stringify(await find({ collection: "task", select: { id: true, title: true, done: true }, sort: [{ title: "asc" }], limit: null }));
}
export default function Main() { return <button onClick={() => tasks("list", "")}>Tasks</button>; }
`;
  const revision = await savedProgram(lane, programId, [
    { path: "karst-programs/tasks/Main.tsx", source },
  ]);
  await programEligibleAt(lane, programId, at, revision.revision.revisionId);
  let client = await gatewayClient(lane.runtime.browserUrl);
  let active = await openedProgram(client, programId);
  expect(active.entries).toHaveLength(1);
  const call = (operation: string, id = "") =>
    client.call(active.activationId, active.entries[0]!, [operation, id]);
  const rows = async (operation: string, id = "") =>
    JSON.parse(returned(await call(operation, id))) as {
      id: string;
      title: string;
      done: boolean;
    }[];
  expect(await rows("list")).toEqual([]);
  const created = await rows("create-pair");
  expect(created).toEqual([
    { id: expect.any(String), title: "first", done: false },
    { id: expect.any(String), title: "second", done: false },
  ]);
  expect(new Set(created.map((row) => row.id)).size).toBe(2);
  expect((await call("duplicate")).body).toMatchObject({
    kind: "failed",
    error: {
      code: "KST_UNIQUE_FIELD_CONFLICT",
      fault: "user",
      repair: { id: "deduplicate-values-and-retry", params: { entity: "task", field: "title" } },
    },
  });
  expect(await rows("list")).toEqual(created);
  const forged = await call("forged-diagnostic");
  expect(forged.body).toMatchObject({
    kind: "failed",
    error: {
      origin: "authored",
      name: "Error",
      message: "",
    },
  });
  expect(forged.body.error).not.toHaveProperty("code");
  const rollback = await call("rollback");
  expect(rollback.body.kind).toBe("failed");
  expect(JSON.stringify(rollback.body)).toContain("requested rollback");
  expect(await rows("list")).toEqual(created);
  const edited = await rows("update", created[0]!.id);
  expect(edited).toEqual([{ ...created[0], title: "edited", done: true }, created[1]]);
  expect(await rows("remove", created[1]!.id)).toEqual([edited[0]]);

  const released = active.activationId;
  await client.release([released]);
  await expect
    .poll(() => lane.owner.inspect().filter((row) => row.state !== "gone"), { timeout: 10_000 })
    .toEqual([]);
  expect((await call("create-pair")).status).not.toBe(200);
  active = await openedProgram(client, programId);
  expect(active.activationId).not.toBe(released);
  expect(await rows("list")).toEqual([edited[0]]);
  await client.release([active.activationId]);

  await stop();
  lane = await startRuntime(selected);
  expect(await waitForServed(lane, 0)).toEqual(at);
  await programEligibleAt(lane, programId, at, revision.revision.revisionId);
  client = await gatewayClient(lane.runtime.browserUrl);
  active = await openedProgram(client, programId);
  expect(await rows("list")).toEqual([edited[0]]);
  await client.release([active.activationId]);
}, 300_000);

// ---- the matrix ----

// The rows "changed server function while old clients hold its entry" and "predecessor source
// image drains" are owner semantics: program-activations.test.ts proves them ("keeps an old
// client on its revision while a new client reaches the changed server function", "keeps a
// predecessor image's activation until its last client leaves, then the image drains" and the
// "Program head following" describe's main/straggler rows).
it("restores and promotes against current source", async () => {
  const selected = await fixture();
  const lane = await startRuntime(selected);
  const s0 = await waitForServed(lane, 0);
  const r1 = await saved(lane, NOTES("v1"));
  await eligibleAt(lane, s0, r1.revision.revisionId);
  const r2 = await saved(lane, NOTES("v2"), r1.revision.revisionId);
  await eligibleAt(lane, s0, r2.revision.revisionId);

  const r3 = await saved(lane, NOTES("v3", false), r2.revision.revisionId);
  const s2 = await submitSource(lane, "rename-badge", { "src/shared.tsx": SHARED("", false) });
  await waitForServed(lane, 1);
  await eligibleAt(lane, s2, r3.revision.revisionId);
  const refused = await lane.programHistory.restore({
    programId: PROGRAM,
    revisionId: r1.revision.revisionId,
    expectedHead: r3.revision.revisionId,
  });
  expect(refused).toMatchObject({ kind: "refused", selector: s2 });
  expect(refused.kind === "refused" && refused.diagnostics.length > 0).toBe(true);
  const ids = async () => (await lane.programs.history(PROGRAM))?.map((row) => row.revisionId);
  expect(await ids()).toEqual([
    r3.revision.revisionId,
    r2.revision.revisionId,
    r1.revision.revisionId,
  ]);
  expect(await readFile(join(selected.project.root, "src/shared.tsx"), "utf8")).toBe(
    SHARED("", false),
  );
  const s3 = await submitSource(lane, "restore-badge", { "src/shared.tsx": SHARED("") });
  await waitForServed(lane, 2);
  const restored = await lane.programHistory.restore({
    programId: PROGRAM,
    revisionId: r1.revision.revisionId,
    expectedHead: r3.revision.revisionId,
  });
  if (restored.kind !== "saved") throw new Error(`restore refused: ${JSON.stringify(restored)}`);
  expect(restored).toMatchObject({
    selector: s3,
    isHead: true,
    compatibility: { verdict: "qualified" },
  });
  expect(restored.revision.baseRevisionId).toBe(r3.revision.revisionId);
  expect(restored.revision.material.modules).toEqual(r1.revision.material.modules);
  expect(await ids()).toEqual([
    restored.revision.revisionId,
    r3.revision.revisionId,
    r2.revision.revisionId,
    r1.revision.revisionId,
  ]);
  await eligibleAt(lane, s3, restored.revision.revisionId);

  // Promotion admits a second default-exported component with a server function while preserving
  // the preferred module's App as the generated Router root (backlog #1022).
  const tool = await lane.programs.create({
    programId: "tool",
    files: [
      {
        path: "karst-programs/tool/Tool.tsx",
        source:
          'import { Badge } from "../../src/shared";\n' +
          'export function greetTool(name: string) { "use server"; return "tool:" + name; }\n' +
          'export default function Tool() { return <div><Badge label="t" /><button onClick={() => greetTool("t")}>tool</button></div>; }\n',
      },
    ],
  });
  if (tool.kind !== "saved") throw new Error(`tool save refused: ${JSON.stringify(tool)}`);
  const promoted = await lane.programHistory.promote({
    programId: "tool",
    revisionId: tool.revision.revisionId,
    targetRoot: "src/tools",
    invocationId: mintProgramPromotionInvocationIdV1(),
  });
  if (promoted.kind !== "accepted")
    throw new Error(`promotion refused: ${JSON.stringify(promoted)}`);
  expect(promoted.promoted).toEqual(["src/tools/Tool.tsx"]);
  await waitForServed(lane, 3);
  const promotedSource = await lane.history.loadAcceptedRevision(
    lane.session.acceptedSnapshot().accepted,
  );
  if (promotedSource.kind !== "loaded") throw new Error(JSON.stringify(promotedSource));
  const promotedFile = promotedSource.material.source.files.find(
    (file) => file.path === "src/tools/Tool.tsx",
  );
  // The roster import is re-spelled for the new location.
  expect(new TextDecoder().decode(promotedFile!.bytes)).toContain('from "../shared"');
  expect(await ids()).toHaveLength(4);
  expect((await lane.programs.history("tool"))?.map((row) => row.revisionId)).toEqual([
    tool.revision.revisionId,
  ]);

  await expectPreferredRoot(lane);

  // A subsequent application server declaration must preserve the promoted reference correspondence.
  const created = await createApplicationServerComponent(lane);
  if (created.kind !== "accepted")
    throw new Error(`application creation refused: ${JSON.stringify(created)}`);
  expect(await waitForServed(lane, 4)).toEqual(selectorOf(created.accepted));
  await expectPreferredRoot(lane);
}, 300_000);

it("keeps source accepted and the previous head through failed, uncertain and crashed program writes", async () => {
  const selected = await fixture();
  let faults = storeFaults();
  let lane = await startRuntime(selected, { programStoreFileSystem: faults.fileSystem });
  const s0 = await waitForServed(lane, 0);
  const r1 = await saved(lane, NOTES("v1"));
  await eligibleAt(lane, s0, r1.revision.revisionId);
  const head = async () =>
    (await storedRecords(selected, "programs")).find((row) => row.payload.programId === PROGRAM)
      ?.payload.headRevisionId;
  const ids = async () => (await lane.programs.history(PROGRAM))?.map((row) => row.revisionId);
  const restart = async () => {
    await stop().catch(() => undefined);
    faults = storeFaults();
    lane = await startRuntime(selected, { programStoreFileSystem: faults.fileSystem });
  };

  // Row "Program write fails or result is uncertain": a write that never committed.
  faults.arm("write", "revisions");
  const failed = await lane.programs.update({
    programId: PROGRAM,
    expectedHead: r1.revision.revisionId,
    files: files(NOTES("v2")),
  });
  expect(failed).toMatchObject({
    kind: "unsettled",
    diagnostic: {
      code: "KST_PROGRAM_SAVE_UNSETTLED",
      repair: { params: { outcome: "not-committed" } },
    },
  });
  expect(faults.fired).toBe(1);
  expect(await head()).toBe(r1.revision.revisionId);
  const s1 = await submitSource(lane, "unrelated-1", { "src/other.tsx": OTHER("other-2") });
  await waitForServed(lane, 1);
  await eligibleAt(lane, s1, r1.revision.revisionId);
  const r2 = await saved(lane, NOTES("v2"), r1.revision.revisionId);
  expect(r2).toMatchObject({ resumed: false, selector: s1 });
  // An uncertain one: the head pointer landed, its directory never confirmed durable.
  faults.arm("directory-fsync", "programs", true);
  const uncertain = await lane.programs.update({
    programId: PROGRAM,
    expectedHead: r2.revision.revisionId,
    files: files(NOTES("v3")),
  });
  expect(uncertain).toMatchObject({
    kind: "unsettled",
    diagnostic: { code: "KST_PROGRAM_SAVE_UNSETTLED", repair: { params: { outcome: "unknown" } } },
  });
  const s2 = await submitSource(lane, "unrelated-2", { "src/other.tsx": OTHER("other-3") });
  await waitForServed(lane, 2);
  // Crash; the retry first resolves the actual durable state: the same revision, resumed, once.
  await restart();
  await waitForServed(lane, 2);
  const r3 = await lane.programs.update({
    programId: PROGRAM,
    expectedHead: r2.revision.revisionId,
    files: files(NOTES("v3")),
  });
  if (r3.kind !== "saved") throw new Error(JSON.stringify(r3));
  expect(r3).toMatchObject({ resumed: true, isHead: true });
  expect(await ids()).toEqual([
    r3.revision.revisionId,
    r2.revision.revisionId,
    r1.revision.revisionId,
  ]);
  expect(await storedRecords(selected, "revisions")).toHaveLength(3);
  await eligibleAt(lane, s2, r3.revision.revisionId);

  // Row "source durable, crash before notification or program write": a compatible dependency
  // change (Badge's own import) becomes durable, but its compatibility record cannot be written.
  // The record at S2 grants no activation at S3.
  faults.arm("write", "compatibility", true);
  const s3 = await submitSource(lane, "dependency", { "src/tone.ts": TONE("t") });
  await progressed(lane, "acceptance", s3);
  await waitForServed(lane, 3);
  // The first activation refuses pending; the failed write is reported, never a grant.
  const pending = await browserClient(lane.runtime.browserUrl);
  refusedWith(await pending.open(PROGRAM, 200), "KST_PROGRAM_ACTIVATION_NOT_READY");
  await expect
    .poll(() => codesOf(lane), { timeout: 30_000 })
    .toEqual(
      expect.arrayContaining([
        "KST_PROGRAM_ACTIVATION_NOT_READY",
        "KST_PROGRAM_RECONCILIATION_FAILED",
      ]),
    );
  expect(naming(await storedRecords(selected, "compatibility"), s3)).toEqual([]);
  expect(naming(await storedRecords(selected, "compatibility"), s2)).toHaveLength(1);
  // A restart retains no program basis; the head re-binds cold (`retained-basis-missing`).
  const cold = new Map<string, number>();
  const sinkSlot = globalThis as { __karstWorkSinkV1?: unknown };
  const previousSink = sinkSlot.__karstWorkSinkV1;
  sinkSlot.__karstWorkSinkV1 = {
    count: (name: string, amount = 1) => {
      if (name.startsWith("project-service.program-assembly.cold."))
        cold.set(name, (cold.get(name) ?? 0) + amount);
    },
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    await restart();
    await eligibleAt(lane, s3, r3.revision.revisionId);
    expect(
      naming(await storedRecords(selected, "compatibility"), s3).map((row) => [
        row.payload.revisionId,
        row.payload.verdict,
      ]),
    ).toEqual([[r3.revision.revisionId, "qualified"]]);
    const recovered = await browserClient(lane.runtime.browserUrl);
    const onRecovered = await opened(recovered);
    expect(
      returned(await recovered.call(onRecovered.activationId, onRecovered.entries[0]!, ["s3"])),
    ).toBe("v3:s3:1");
    await recovered.release([onRecovered.activationId]);
  } finally {
    sinkSlot.__karstWorkSinkV1 = previousSink;
  }
  expect([...cold.keys()]).toEqual([
    "project-service.program-assembly.cold.retained-basis-missing",
  ]);

  // Row "Program result durable, crash before publication/repair notice": an incompatible change's
  // first activation settles its record and suspension, whose directory never confirms; crash
  // before any notice.
  faults.arm("directory-fsync", "suspensions", true);
  const s4 = await submitSource(lane, "incompatible", { "src/shared.tsx": SHARED("", false) });
  await progressed(lane, "acceptance", s4);
  await waitForServed(lane, 4);
  expect(naming(await storedRecords(selected, "compatibility"), s4)).toEqual([]);
  const blocked = await browserClient(lane.runtime.browserUrl);
  expect((await blocked.open(PROGRAM, 200)).status).toBe(409);
  await expect
    .poll(async () => naming(await storedRecords(selected, "compatibility"), s4).length, {
      timeout: 30_000,
    })
    .toBe(1);
  await restart();
  // A status read answers from the suspended record and writes nothing: the row stays lost.
  await expect
    .poll(async () => (await lane.reconciler.status(PROGRAM))?.eligibility, { timeout: 30_000 })
    .toBe("suspended");
  expect((await lane.reconciler.status(PROGRAM))!.suspension).toBeNull();
  // Discoverable over the gateway after reconnect, with its codes; no duplicate successor.
  const reconnected = await browserClient(lane.runtime.browserUrl);
  expect((await reconnected.status()).body).toMatchObject({
    kind: "status",
    statuses: [
      {
        programId: PROGRAM,
        head: r3.revision.revisionId,
        eligibility: "suspended",
        diagnostics: expect.arrayContaining([
          expect.objectContaining({ code: "KST_PROGRAM_SUSPENDED" }),
        ]),
      },
    ],
  });
  // The next activation refuses and restores the suspension row.
  refusedWith(await reconnected.open(PROGRAM, 200), "KST_PROGRAM_SUSPENDED");
  await expect
    .poll(async () => (await lane.reconciler.status(PROGRAM))?.suspension?.revisionId ?? null, {
      timeout: 30_000,
    })
    .toBe(r3.revision.revisionId);
  const suspended = await lane.reconciler.status(PROGRAM);
  expect(suspended).toMatchObject({
    head: r3.revision.revisionId,
    selector: s4,
    suspension: { revisionId: r3.revision.revisionId, selector: s4 },
  });
  expect(suspended!.suspension!.diagnostics.length).toBeGreaterThan(0);
  expect(await ids()).toEqual([
    r3.revision.revisionId,
    r2.revision.revisionId,
    r1.revision.revisionId,
  ]);
  expect(await storedRecords(selected, "revisions")).toHaveLength(3);
  expect(
    naming(await storedRecords(selected, "compatibility"), s4).map((row) => row.payload.revisionId),
  ).toEqual([r3.revision.revisionId]);

  // Row "suspension recorded against a non-head revision": a repaired head R4 (no roster row) is
  // saved at S4; the save clears the suspension. A legacy row naming R3 (a `requalify` racing
  // an update) is then injected while stopped, and its rewrite keeps failing, so the reopened
  // reconciler meets it. It neither refuses R4 nor qualifies it: R4's own record does.
  const [suspensionRow] = await storedRecords(selected, "suspensions");
  const suspensionFile = join(
    programStoreDirectory(selected.project.karstDirectory),
    "suspensions",
    suspensionRow!.file,
  );
  const legacyRow = await readFile(suspensionFile);
  const r4 = await saved(lane, NOTES("v4", false), r3.revision.revisionId);
  expect(r4).toMatchObject({ selector: s4, compatibility: { verdict: "qualified" } });
  await eligibleAt(lane, s4, r4.revision.revisionId);
  await stop();
  await writeFile(suspensionFile, legacyRow);
  faults = storeFaults();
  faults.arm("write", "suspensions", true);
  lane = await startRuntime(selected, { programStoreFileSystem: faults.fileSystem });
  await eligibleAt(lane, s4, r4.revision.revisionId);
  const onDisk = (await storedRecords(selected, "suspensions")).map((row) => row.payload.suspended);
  expect(onDisk).toEqual([expect.objectContaining({ revisionId: r3.revision.revisionId })]);
  expect(await lane.reconciler.status(PROGRAM)).toMatchObject({
    head: r4.revision.revisionId,
    suspension: null,
    compatibility: { verdict: "qualified" },
  });
  const repairedClient = await browserClient(lane.runtime.browserUrl);
  const repaired = await opened(repairedClient);
  expect(repaired.revisionId).toBe(r4.revision.revisionId);
  expect(
    returned(await repairedClient.call(repaired.activationId, repaired.entries[0]!, ["r4"])),
  ).toBe("v4:r4:1");
}, 300_000);

// ---- ephemeral program end ----

const PROJECTS_SCHEMA =
  'import { collection } from "karst/db";\n' +
  'export const Projects = collection("projects", { title: { type: "text", required: true } });\n';
/** An ephemeral program writing application data; `wait` holds its call on a loopback endpoint. */
const WRITER = `import { create, find } from "karst/db";
export async function addProject(title: string): Promise<string> {
  "use server";
  return (await create({ collection: "projects", data: { title } })).title as string;
}
export async function titles(): Promise<string> {
  "use server";
  return JSON.stringify((await find({ collection: "projects", select: { title: true }, sort: [{ title: "asc" }], limit: null })).map((row) => row.title));
}
export async function wait(url: string): Promise<string> {
  "use server";
  await create({ collection: "projects", data: { title: "in-flight" } });
  return await (await fetch(url)).text();
}
export default function Main() { return <button onClick={() => { addProject("x"); titles(); wait(""); }}>add</button>; }
`;
/** A durable program reading the same application data. */
const READER = `import { find } from "karst/db";
export async function titles(): Promise<string> {
  "use server";
  return JSON.stringify((await find({ collection: "projects", select: { title: true }, sort: [{ title: "asc" }], limit: null })).map((row) => row.title));
}
export default function Main() { return <button onClick={() => titles()}>titles</button>; }
`;
const addPatch = (path: string, source: string) =>
  `*** Begin Patch\n*** Add File: ${path}\n${source
    .trimEnd()
    .split("\n")
    .map((line) => `+${line}`)
    .join("\n")}\n*** End Patch\n`;
const entryOf = (entries: readonly string[], name: string) => {
  const found = entries.filter((entry) => entry.includes(`#${name}@`));
  if (found.length !== 1) throw new Error(`no single entry ${name} in ${JSON.stringify(entries)}`);
  return found[0]!;
};

it("ends an application-created ephemeral program: drains its call, keeps committed data and the application, and restart ends the rest", async () => {
  const selected = await lifecycleFixture({
    "src/app.tsx": "export default function App() { return <main>Projects</main>; }\n",
    "src/schema.ts": PROJECTS_SCHEMA,
  });
  // The generation run's Pi child never starts (its Pi install waits), so the run is still running
  // when the program ends. While the runtime stops, an install fails at once: a hold that crossed
  // before the stop (loopback) can launch the next run's child after the waiting ones failed.
  const probes: ((error: Error) => void)[] = [];
  let stopping = false;
  const helmLaunch = {
    installPi: () =>
      stopping
        ? Promise.reject(new Error("closed"))
        : new Promise<void>((_resolve, reject) => {
            probes.push(reject);
          }),
  };
  const held: Array<() => void> = [];
  const endpoint = createServer((_request, response) => {
    held.push(() => response.end("drained"));
  });
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${String((endpoint.address() as AddressInfo).port)}/`;
  let agent: Awaited<ReturnType<typeof openAgent>> | undefined;
  try {
    let lane = await startRuntime(selected, { helmLaunch });
    const s0 = await waitForServed(lane, 0);
    const appSource = await readFile(join(selected.project.root, "src/app.tsx"), "utf8");
    const generation = lane.runtime.programGeneration!;
    const lifetimes = lane.runtime.programLifetimes!;

    // An application generates an ephemeral program; an attached agent writes it (R0).
    const generated = await generation.generate({
      prompt: "projects report",
      origin: "application",
      persistence: "ephemeral",
      name: "req-t09",
    });
    if (!generated.ok) throw new Error(JSON.stringify(generated));
    const programId = generated.programId;
    agent = await openAgent(selected.project);
    const written = await agent.call(
      "apply_patch",
      {
        target: { kind: "program", programId },
        patch: addPatch(`karst-programs/${programId}/Main.tsx`, WRITER),
      },
      1,
    );
    expect(written, JSON.stringify(written)).toMatchObject({
      status: "saved",
      persistence: "ephemeral",
      savedHead: null,
    });
    const r0 = written.savedBasis.head as string;
    // A second ephemeral program stays live until the restart; a durable program reads the data.
    const kept = await agent.call(
      "apply_patch",
      {
        target: { kind: "program" },
        basis: { kind: "program", intent: "create", head: null, persistence: "ephemeral" },
        patch: addPatch("karst-programs/kept/Main.tsx", READER),
      },
      2,
    );
    expect(kept, JSON.stringify(kept)).toMatchObject({ status: "saved", persistence: "ephemeral" });
    const keptId = kept.target.programId as string;
    const reader = await agent.call(
      "apply_patch",
      {
        target: { kind: "program", programId: "reader" },
        patch: addPatch("karst-programs/reader/Main.tsx", READER),
      },
      3,
    );
    expect(reader, JSON.stringify(reader)).toMatchObject({
      status: "saved",
      persistence: "durable",
    });
    const readerHead = reader.savedBasis.head as string;

    // A page mounts it and commits a write; a second call is still running when the program ends.
    await programEligibleAt(lane, programId, s0, r0);
    const page = await gatewayClient(lane.runtime.browserUrl);
    const mounted = await openedProgram(page, programId);
    expect(
      returned(
        await page.call(mounted.activationId, entryOf(mounted.entries, "addProject"), [
          "committed",
        ]),
      ),
    ).toBe("committed");
    const inFlight = page.call(mounted.activationId, entryOf(mounted.entries, "wait"), [url]);
    await expect.poll(() => held.length, { timeout: 30_000 }).toBe(1);

    const released = await lifetimes.end(programId as never, "released");
    if (!released.ok || released.persistence !== "ephemeral")
      throw new Error(JSON.stringify(released));
    // `release` answered with the call still running; the teardown waits for its drain.
    let tornDown = false;
    void released.teardown.then(() => {
      tornDown = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(tornDown).toBe(false);
    held.shift()!();
    expect(returned(await inFlight)).toBe("drained");
    expect(await released.teardown).toEqual([]);

    // Every program-owned resource is gone; every reference reports KST_PROGRAM_ENDED `released`.
    const ended = {
      code: "KST_PROGRAM_ENDED",
      repair: { id: "generate-fresh-program", params: { reason: "released", programId } },
    };
    expect(
      lane.owner.inspect().filter((row) => row.programId === programId && row.state !== "gone"),
    ).toEqual([]);
    expect(await lane.programs.open(programId as never)).toBeNull();
    expect((await lane.programs.list()).map((program) => program.programId).sort()).toEqual(
      [keptId, "reader"].sort(),
    );
    expect((await page.status([programId])).body).toEqual({
      revision: 1,
      kind: "status",
      statuses: [
        {
          programId,
          head: null,
          eligibility: "ended",
          diagnostics: [expect.objectContaining(ended)],
        },
      ],
    });
    expect(
      await page.call(mounted.activationId, entryOf(mounted.entries, "titles"), []),
    ).toMatchObject({ status: 409, body: { kind: "failed", error: ended } });
    // The old ID reports the end; the freed name creates a fresh program.
    expect(await generation.status({ programId })).toMatchObject({
      head: null,
      generationUnavailable: ended,
      run: {
        runId: generated.runId,
        status: "cancelled",
        diagnostics: [{ code: "KST_PROGRAM_ENDED", reason: "released" }],
      },
    });
    expect(
      await generation.generate({ prompt: "projects report", origin: "application", programId }),
    ).toMatchObject({ ok: false, diagnostic: ended });
    const fresh = await generation.generate({
      prompt: "projects report",
      origin: "application",
      name: "req-t09",
    });
    expect(fresh).toMatchObject({ ok: true });
    expect(fresh.programId).not.toBe(programId);
    expect(
      await agent.call(
        "apply_patch",
        {
          target: { kind: "program", programId },
          patch: addPatch(`karst-programs/${programId}/Other.tsx`, READER),
        },
        4,
      ),
    ).toMatchObject({ outcome: "refused", diagnostics: [ended] });
    expect(await lifetimes.end(programId as never, "discarded")).toMatchObject({
      ok: false,
      diagnostic: ended,
    });
    // Release of a saved program changes nothing.
    expect(await lifetimes.end("reader" as never, "released")).toEqual({
      ok: true,
      programId: "reader",
      persistence: "durable",
    });

    // Committed application data, the application and the durable program are untouched.
    const reading = await openedProgram(page, "reader");
    expect(
      JSON.parse(returned(await page.call(reading.activationId, reading.entries[0]!, []))),
    ).toEqual(["committed", "in-flight"]);
    expect((await lane.programs.open("reader" as never))?.head.revisionId).toBe(readerHead);
    expect(selectorOf(lane.history.accepted()!)).toEqual(s0);
    expect(await readFile(join(selected.project.root, "src/app.tsx"), "utf8")).toBe(appSource);
    await page.release([reading.activationId]);

    // Restart ends the live one; the data and the durable program remain.
    agent.close();
    agent = undefined;
    stopping = true;
    for (const reject of probes.splice(0)) reject(new Error("closed"));
    await stop();
    stopping = false;
    lane = await startRuntime(selected, { helmLaunch });
    expect(await waitForServed(lane, 0)).toEqual(s0);
    const restarted = {
      code: "KST_PROGRAM_ENDED",
      repair: { params: { reason: "restart", programId: keptId } },
    };
    expect(await lane.programs.open(keptId as never)).toBeNull();
    expect(await lane.runtime.programLifetimes!.end(keptId as never, "discarded")).toMatchObject({
      ok: false,
      diagnostic: restarted,
    });
    const after = await gatewayClient(lane.runtime.browserUrl);
    expect((await after.status([keptId, programId])).body.statuses).toMatchObject([
      { programId: keptId, eligibility: "ended", diagnostics: [restarted] },
      {
        programId,
        eligibility: "ended",
        diagnostics: [{ code: "KST_PROGRAM_ENDED", repair: { params: { reason: "restart" } } }],
      },
    ]);
    await programEligibleAt(lane, "reader", s0, readerHead);
    const again = await openedProgram(after, "reader");
    expect(
      JSON.parse(returned(await after.call(again.activationId, again.entries[0]!, []))),
    ).toEqual(["committed", "in-flight"]);
    await after.release([again.activationId]);
  } finally {
    agent?.close();
    for (const reject of probes.splice(0)) reject(new Error("closed"));
    for (const answer of held.splice(0)) answer();
    endpoint.close();
  }
}, 300_000);

// ---- the program grace: an application journey whose tab dies ----

/**
 * A scripted Pi: each launch runs `fake-pi-rpc.mjs` in tool-turn mode, whose next call this file
 * answers through `PI_FAKE_TOOL_URL`, and whose calls run on the agent socket with the launch's
 * credential. `turns` holds one script per prompt, in order.
 */
async function scriptedPi(root: string) {
  type Turn = (step: number, results: readonly CallResult[]) => Promise<PiCall | undefined>;
  const turns: Turn[] = [];
  const results: CallResult[] = [];
  const launches = new Map<string, string>();
  const clients = new Map<string, Awaited<ReturnType<typeof agentClient>>>();
  let current: Turn = async () => undefined;
  const turnResults: CallResult[] = [];
  const bridge = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on(
      "end",
      () =>
        void (async () => {
          const session = new URL(request.url ?? "/", "http://bridge").searchParams.get("session")!;
          const payload = JSON.parse(body) as {
            phase: string;
            step?: number;
            name?: string;
            arguments?: Record<string, unknown>;
          };
          if (payload.phase === "next") {
            if (payload.step === 0) {
              current = turns.shift() ?? (async () => undefined);
              turnResults.splice(0);
            }
            const call = await current(payload.step!, turnResults);
            response.end(JSON.stringify(call === undefined ? { end: {} } : { call }));
            return;
          }
          // A relaunch writes a new credential: one client per launch file.
          const path = launches.get(session)!;
          let client = clients.get(path);
          if (client === undefined) {
            client = await agentClient(path, session);
            clients.set(path, client);
          }
          // Pi dropping its request (an abort) cancels the call, as Pi's MCP client does.
          const dropped = new AbortController();
          response.on("close", () => {
            if (!response.writableFinished) dropped.abort();
          });
          const result = await client.call(payload.name!, payload.arguments!, dropped.signal);
          results.push(result);
          turnResults.push(result);
          response.end(JSON.stringify(result.value));
        })().catch((error: unknown) => {
          if (!response.destroyed) response.writeHead(500).end(String(error));
        }),
    );
  });
  await new Promise<void>((resolve) => bridge.listen(0, "127.0.0.1", resolve));
  const toolUrl = `http://127.0.0.1:${String((bridge.address() as AddressInfo).port)}/`;
  const helmLaunch: NonNullable<Overrides["helmLaunch"]> = {
    preferences: {
      read: async () => ({ harness: "pi", model: "fake/fake-model", reasoning: "low" }),
      replace: async () => undefined,
    },
    ambientEnv: { PATH: process.env.PATH, HOME: root },
    spawn: (command, env) => {
      const sessionId = command.argv[command.argv.indexOf("--session-id") + 1]!;
      const path = join(dirname(env.KARST_PI_MCP_CONFIG!), "mcp-client.json");
      launches.set(sessionId, path);
      const child = spawn(process.execPath, [FAKE_PI, ...command.argv], {
        cwd: command.cwd,
        env: {
          ...env,
          PI_FAKE_TOOL_URL: `${toolUrl}?session=${encodeURIComponent(sessionId)}`,
          PI_FAKE_SCENARIO: JSON.stringify({
            initialThinkingLevel: "off",
            availableThinkingLevels: ["off"],
          }),
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
      // Pi's MCP connection ends with Pi.
      child.on("exit", () => clients.get(path)?.close());
      return child;
    },
    piExtensionPath: () => "/opt/karst/pi-mcp-extension.js",
    stopGraceMs: 300,
  };
  return {
    helmLaunch,
    turns,
    results,
    close: async () => {
      for (const client of clients.values()) client.close();
      bridge.closeAllConnections();
      await new Promise<void>((resolve) => bridge.close(() => resolve()));
    },
  };
}

/** A page's feed: open while the tab lives; `die` drops the connection with no `pagehide`. */
async function openFeed(base: string, clientId: string) {
  const abort = new AbortController();
  const response = await fetch(new URL("/__karst/project/events", base), {
    headers: { accept: "text/event-stream", [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
    signal: abort.signal,
  });
  if (!response.ok || response.body === null) throw new Error(`events refused ${response.status}`);
  const reader = response.body.getReader();
  void (async () => {
    for (;;) if ((await reader.read()).done) return;
  })().catch(() => undefined);
  return { die: () => abort.abort() };
}

it("ends an application-created program a dead tab had open: its run is cancelled, its question closed and its slot freed", async () => {
  // Shortened graces: a client ends CLIENT_GRACE after its last feed closed, then a program nothing
  // holds ends PROGRAM_GRACE later. A hold is checked by waiting past the program grace.
  const CLIENT_GRACE = 2_000;
  const PROGRAM_GRACE = 3_000;
  const pastGrace = () => new Promise((resolve) => setTimeout(resolve, PROGRAM_GRACE + 1_500));
  const selected = await lifecycleFixture(
    { "src/app.tsx": "export default function App() { return <main>Orders</main>; }\n" },
    { agent: { protocols: ["source-edit"] } },
  );
  const pi = await scriptedPi(selected.project.root);
  try {
    const lane = await startRuntime(selected, {
      helmLaunch: pi.helmLaunch,
      programGraceMs: PROGRAM_GRACE,
      clientGraceMs: CLIENT_GRACE,
    });
    await waitForServed(lane, 0);
    const base = lane.runtime.browserUrl;
    const generation = lane.runtime.programGeneration!;
    const page = await gatewayClient(base);
    const feed = await openFeed(base, page.clientId);
    const generate = async (body: Record<string, unknown>) => {
      const response = await fetch(new URL(PROGRAM_GENERATION_PATHS_V1.generate, base), {
        method: "POST",
        headers: {
          origin: new URL(base).origin,
          "content-type": "application/json",
          [PROJECT_BROWSER_CLIENT_HEADER]: page.clientId,
        },
        body: JSON.stringify({ revision: 1, ...body }),
      });
      const started = (await response.json()) as { programId: string; runId: string };
      expect(started, JSON.stringify(started)).toMatchObject({ kind: "started" });
      return started;
    };
    const alive = async (programId: string) =>
      (await generation.status({ programId })).generationUnavailable;
    const runOf = async (programId: string) => (await generation.status({ programId })).run;

    // The named mount's generate: the run's requesting client holds the program while it runs.
    let writeFirst!: () => void;
    const firstWrite = new Promise<void>((resolve) => {
      writeFirst = resolve;
    });
    let programId = "";
    pi.turns.push(async (step) => {
      if (step > 0) return undefined;
      await firstWrite;
      return {
        name: "source_edit",
        arguments: {
          files: [
            {
              kind: "write",
              path: `karst-programs/${programId}/Main.tsx`,
              source: "export default function Main() { return <p>orders</p>; }\n",
            },
          ],
        },
      };
    });
    const created = await generate({ prompt: "an orders report", name: "orders-report" });
    programId = created.programId;
    await pastGrace();
    expect(await alive(programId)).toBeUndefined();
    writeFirst();
    await expect
      .poll(async () => (await runOf(programId))?.status, { timeout: 90_000 })
      .toBe("settled");

    // The mount opens the program: its activation holds it once the run ended.
    await expect
      .poll(async () => (await page.open(programId)).body.kind, { timeout: 30_000 })
      .toBe("opened");
    await pastGrace();
    expect(await alive(programId)).toBeUndefined();

    // An edit that asks the user: the run waits on its question.
    let form = "";
    pi.turns.push(async (step, results) => {
      if (step === 0)
        return {
          name: "source_edit",
          arguments: {
            target: { kind: "program" },
            basis: { kind: "program", intent: "create", head: null, persistence: "ephemeral" },
            files: [
              {
                kind: "write",
                path: "karst-programs/reason/Main.tsx",
                source: "export default function Main() { return <p>why?</p>; }\n",
              },
            ],
          },
        };
      if (step === 1) {
        form = results[0]!.value.target.programId as string;
        return {
          name: "await_program",
          arguments: { programId: form, result: "string", placement: "dialog" },
        };
      }
      return undefined;
    });
    const edit = await generate({
      prompt: "add a refund reason",
      programId,
      interactive: true,
    });
    await expect
      .poll(async () => (await generation.status({ programId })).asking, { timeout: 90_000 })
      .toBe(true);

    // The tab dies: its feed drops with no pagehide, and its activation is never released.
    const died = Date.now();
    feed.die();
    await expect
      .poll(async () => (await runOf(programId))?.status, { timeout: 60_000 })
      .toBe("cancelled");
    expect(Date.now() - died).toBeGreaterThanOrEqual(CLIENT_GRACE + PROGRAM_GRACE);
    const ended = {
      code: "KST_PROGRAM_ENDED",
      repair: { id: "generate-fresh-program", params: { reason: "closed", programId } },
    };
    // The question closed: Pi's abort cancelled the run's await_program call.
    await expect
      .poll(async () => (await generation.status({ programId })).asking, { timeout: 30_000 })
      .toBe(false);
    expect(await generation.status({ programId })).toMatchObject({
      generationUnavailable: ended,
      run: {
        runId: edit.runId,
        status: "cancelled",
        diagnostics: [{ code: "KST_PROGRAM_ENDED", reason: "closed" }],
      },
    });
    // The run's slot is free.
    expect(generation.claimedRuns()).not.toContain(programId);
    expect(await lane.programs.open(programId as never)).toBeNull();
  } finally {
    await pi.close();
  }
}, 300_000);
