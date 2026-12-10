/**
 * A project service starts over working state it cannot read (HUMAN rulings 2026-11-24): the
 * project opens and serves its app, the unreadable record's files are kept in an
 * `unreadable-<time>` folder of its own directory, that state starts empty, one `warn` note says
 * so, and Helm's chat list names every such folder until a new Helm chat starts. Working state is
 * the conversations, the source-target authoring state (drafts and call records), Helm run
 * markers and provider session claims. An I/O failure (an errno code) still fails the start with
 * nothing moved, and so does a durable record it cannot read. A readable record opens unchanged.
 *
 * Real: the project runtime and its browser gateway (`program-lifecycle.ts`). The cases share one
 * project and run in order; each starts the service over the state the previous one left.
 */
import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

import type { SourceTargetV1 } from "@karst/authoring-surface/source-target-contract";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { CONVERSATION_PATHS_V1, ownHelmSessionListV1 } from "@karst/chat/protocol";
import { sha256Hex } from "@karst/crypto";

import { createProjectActivityBus, type ProjectActivityEventV1 } from "../src/activity.js";
import { encodeAtomicEnvelope, slotCodec } from "../src/atomic-store.js";
import {
  CONVERSATION_INDEX_SCHEMA,
  conversationStoreDirectory,
} from "../src/conversation-store.js";
import { openHelmRunMarkers } from "../src/helm-run-marker.js";
import {
  SOURCE_TARGET_AUTHORING_STATE_CODEC_V2,
  createFsSourceTargetAuthoringBackingV1,
  sourceTargetAuthoringKeyV1,
} from "../src/source-target-authoring.js";
import {
  browserClient,
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  stop,
  type Fixture,
} from "./helpers/program-lifecycle.js";

const CREATED_AT = "2026-10-09T00:00:00.000Z";
const notes: Extract<ProjectActivityEventV1, { kind: "note" }>[] = [];
const activity = createProjectActivityBus();
activity.subscribe((event) => {
  if (event.kind === "note" && event.level === "warn" && / could not be read /u.test(event.message))
    notes.push(event);
});

let fixture: Fixture;
let karst: string;
let store: string;

beforeAll(async () => {
  fixture = await lifecycleFixture({
    "src/app.tsx": "export default function App() { return <main>one</main>; }\n",
  });
  karst = fixture.project.karstDirectory;
  store = conversationStoreDirectory(karst);
}, 300_000);

// A failed case leaves no service holding the project for the next.
afterEach(stop, 120_000);

afterAll(async () => {
  await cleanupLifecycle();
}, 120_000);

/** A stored Pi session of this project. */
async function storedSession(id: string): Promise<string> {
  const timestamp = CREATED_AT;
  const text =
    [
      { type: "session", version: 3, id, cwd: fixture.project.root, timestamp },
      {
        type: "message",
        id: "a1",
        parentId: null,
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: `hello ${id}` }],
          timestamp: Date.parse(timestamp),
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n";
  await mkdir(store, { recursive: true });
  await writeFile(join(store, `${id}.jsonl`), text);
  return text;
}

/** Starts the service, waits for the app to serve, and reads the chat list as Helm does. */
async function started() {
  notes.splice(0);
  const lane = await startRuntime(fixture, { activity });
  await expect
    .poll(async () => (await lane.runtime.status()).delivery.kind, { timeout: 90_000 })
    .toBe("served");
  // A page bootstraps against the served release, then lists the chats.
  const base = lane.runtime.browserUrl;
  const { clientId } = await browserClient(base);
  const collection = new URL(CONVERSATION_PATHS_V1.collection, base);
  const headers = { [PROJECT_BROWSER_CLIENT_HEADER]: clientId };
  return {
    async list() {
      const response = await fetch(collection, { headers });
      expect(response.status).toBe(200);
      return ownHelmSessionListV1(await response.json());
    },
    /** A new Helm chat, as Helm's first Send creates it (no Pi starts). */
    async create() {
      const response = await fetch(collection, {
        method: "POST",
        headers: { ...headers, origin: new URL(base).origin, "content-type": "application/json" },
        body: JSON.stringify({ id: `create-${String(Date.now())}`, kind: "helm" }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true });
    },
  };
}

const asideFolders = async (directory: string) =>
  (await readdir(directory).catch(() => [] as string[]))
    .filter((name) => name.startsWith("unreadable-"))
    .sort();

/** The one `unreadable-*` folder of `directory` not in `before`, relative to the project root. */
async function newFolder(directory: string, before: readonly string[] = []): Promise<string> {
  const added = (await asideFolders(directory)).filter((name) => !before.includes(name));
  expect(added).toHaveLength(1);
  return relative(fixture.project.root, join(directory, added[0]!));
}

it("starts over a previous schema's index with no chats, its files moved aside", async () => {
  const sessions = { "dev-1": await storedSession("dev-1"), "app-1": await storedSession("app-1") };
  const index = JSON.stringify({
    schema: "karst.project/conversations/3",
    rows: [
      { id: "dev-1", owner: "helm", createdAt: CREATED_AT },
      { id: "app-1", owner: "application", name: "support", createdAt: CREATED_AT },
    ],
  });
  await writeFile(join(store, "index.json"), index);

  const page = await started();
  const folder = await newFolder(store);
  // Helm's chat list is empty and names the folder and the reason until a new chat starts.
  expect(await page.list()).toEqual({
    sessions: [],
    setAside: [
      {
        label: "Saved chats",
        folder,
        reason: expect.stringMatching(/schema "karst\.project\/conversations\/3"/),
      },
    ],
  });
  const moved = join(fixture.project.root, folder);
  expect(await readFile(join(moved, "index.json"), "utf8")).toBe(index);
  for (const [id, text] of Object.entries(sessions))
    expect(await readFile(join(moved, `${id}.jsonl`), "utf8")).toBe(text);
  expect(notes).toEqual([
    {
      kind: "note",
      component: "conversations",
      level: "warn",
      message: `Saved chats could not be read and were moved to ${folder}`,
      detail: { reason: expect.stringMatching(/schema "karst\.project\/conversations\/3"/) },
    },
  ]);
  await page.create();
  expect((await page.list()).setAside).toBeUndefined();
  await stop();
}, 300_000);

it("starts over an index that is not JSON, keeping the earlier folder; the notice outlives a restart until a Helm chat", async () => {
  const earlier = await asideFolders(store);
  const text = await storedSession("dev-2");
  await writeFile(join(store, "index.json"), "{not json");

  let page = await started();
  const folder = await newFolder(store, earlier);
  const listed = {
    sessions: [],
    setAside: [{ label: "Saved chats", folder, reason: expect.stringMatching(/JSON/) }],
  };
  expect(await page.list()).toEqual(listed);
  const moved = join(fixture.project.root, folder);
  expect(await readFile(join(moved, "index.json"), "utf8")).toBe("{not json");
  expect(await readFile(join(moved, "dev-2.jsonl"), "utf8")).toBe(text);
  expect(notes).toEqual([
    expect.objectContaining({ level: "warn", detail: { reason: expect.stringMatching(/JSON/) } }),
  ]);
  await stop();

  // A restart moves nothing and says nothing new; the list still names the folder.
  page = await started();
  expect(await page.list()).toEqual(listed);
  expect(notes).toEqual([]);
  expect(await asideFolders(store)).toHaveLength(earlier.length + 1);
  await page.create();
  expect((await page.list()).setAside).toBeUndefined();
  await stop();
}, 300_000);

const projectTarget = { kind: "project" } as const;
const authoringDirectory = (target: SourceTargetV1 = projectTarget) =>
  join(karst, "outcomes", "source-targets", sourceTargetAuthoringKeyV1(target));

/** A state slot as an older build wrote it: its format, a dirty draft and one call record. */
async function olderAuthoringState(
  format: number,
  target: SourceTargetV1 = projectTarget,
): Promise<Record<string, Buffer>> {
  const directory = authoringDirectory(target);
  await mkdir(join(directory, "invocations"), { recursive: true });
  const slot = encodeAtomicEnvelope(
    {
      sequence: 3,
      value: {
        target,
        drafts: { "draft-a": { dirty: true, generation: 2, changes: [], basis: {} } },
        invocations: {},
      },
    },
    slotCodec({ ...SOURCE_TARGET_AUTHORING_STATE_CODEC_V2, format }),
  );
  await writeFile(join(directory, "state.0.json"), slot);
  await writeFile(join(directory, "invocations", "0123.json"), "{}\n");
  return {
    "state.0.json": Buffer.from(slot),
    "invocations/0123.json": Buffer.from("{}\n"),
  };
}

it("starts over a format-7 authoring state record at the accepted head with no drafts, the record moved aside", async () => {
  const files = await olderAuthoringState(7);

  const page = await started();
  const directory = authoringDirectory();
  const folder = await newFolder(directory);
  for (const [path, bytes] of Object.entries(files))
    expect(await readFile(join(fixture.project.root, folder, path))).toEqual(bytes);
  // Only the folder is left of the old record: the next write starts the record over.
  expect((await readdir(directory)).filter((name) => !name.startsWith("unreadable-"))).toEqual([]);
  const reason = expect.stringMatching(/format 7 is unsupported/);
  expect(notes).toEqual([
    {
      kind: "note",
      component: "source-target-drafts",
      level: "warn",
      message: `Unfinished edit drafts could not be read and were moved to ${folder}`,
      detail: { reason },
    },
  ]);
  expect((await page.list()).setAside).toEqual([
    { label: "Unfinished edit drafts", folder, reason },
  ]);
  await stop();
  // The target has no drafts: the coordinator reads no state, so every draft is a clean one at
  // the accepted head.
  expect(await createFsSourceTargetAuthoringBackingV1(karst, projectTarget).read()).toBeNull();

  // The notice outlives a restart and clears with a new Helm chat.
  const again = await started();
  expect(notes).toEqual([]);
  expect((await again.list()).setAside).toEqual([
    { label: "Unfinished edit drafts", folder, reason },
  ]);
  await again.create();
  expect((await again.list()).setAside).toBeUndefined();
}, 300_000);

it("starts over garbage Helm run markers and provider session claims, each moved aside", async () => {
  const state = join(karst, "state");
  await mkdir(join(state, "browser-helm-queues"), { recursive: true });
  await writeFile(join(state, "browser-helm-runs.json"), "not json");
  await writeFile(join(state, "browser-helm-queues", "abc.json"), "{}");
  await writeFile(join(karst, "provider-session-claims.json"), '{"schema":"other"}');

  const page = await started();
  const markers = await newFolder(state);
  const claims = await newFolder(karst);
  expect(
    await readFile(join(fixture.project.root, markers, "browser-helm-runs.json"), "utf8"),
  ).toBe("not json");
  expect(
    await readFile(join(fixture.project.root, markers, "browser-helm-queues", "abc.json"), "utf8"),
  ).toBe("{}");
  expect(
    await readFile(join(fixture.project.root, claims, "provider-session-claims.json"), "utf8"),
  ).toBe('{"schema":"other"}');
  expect(notes.map((note) => note.message).sort()).toEqual(
    [
      `Studio run markers and unsent queued messages could not be read and were moved to ${markers}`,
      `Provider session claims could not be read and were moved to ${claims}`,
    ].sort(),
  );
  const listed = (await page.list()).setAside ?? [];
  expect(listed.map((row) => row.folder).sort()).toEqual([claims, markers].sort());
  // Forgetting the claims may let a surviving provider process share a chat file with a new run.
  expect(listed.find((row) => row.folder === claims)!.reason).toMatch(
    /outlived a crash .* share a chat file with a new run/u,
  );
  // A notice that cannot be read is not shown and does not fail the list; it is told once.
  notes.length = 0;
  await writeFile(join(store, "set-aside", `${"c".repeat(32)}.json`), "{not json");
  for (let list = 0; list < 2; list += 1)
    expect(((await page.list()).setAside ?? []).map((row) => row.folder).sort()).toEqual(
      [claims, markers].sort(),
    );
  expect(notes).toEqual([
    expect.objectContaining({
      component: "conversations",
      level: "warn",
      message: expect.stringMatching(/^1 set-aside notice\(s\) .* could not be read/u),
    }),
  ]);
  await page.create();
  await stop();
}, 300_000);

it("moves the Helm run markers and unsent queued sends aside with the saved chats they name", async () => {
  const state = join(karst, "state");
  const earlierMarkers = await asideFolders(state);
  const earlierChats = await asideFolders(store);
  await storedSession("dev-4");
  await writeFile(join(store, "index.json"), "{not json");
  const markers = JSON.stringify({ revision: 1, active: ["dev-4"], queued: { "dev-4": 1 } });
  const queue = JSON.stringify({
    revision: 1,
    conversationId: "dev-4",
    entries: [{ text: "unsent" }],
  });
  const queueFile = `${sha256Hex("dev-4")}.json`;
  await mkdir(join(state, "browser-helm-queues"), { recursive: true });
  await writeFile(join(state, "browser-helm-runs.json"), markers);
  await writeFile(join(state, "browser-helm-queues", queueFile), queue);

  const page = await started();
  const chats = await newFolder(store, earlierChats);
  const moved = await newFolder(state, earlierMarkers);
  // Nothing in `state/` names a moved chat; the folder holds the markers and the queued send.
  expect(await readFile(join(fixture.project.root, moved, "browser-helm-runs.json"), "utf8")).toBe(
    markers,
  );
  expect(
    await readFile(join(fixture.project.root, moved, "browser-helm-queues", queueFile), "utf8"),
  ).toBe(queue);
  // One notice, the chats', says where their markers and queued sends went.
  expect((await page.list()).setAside).toEqual([
    {
      label: "Saved chats",
      folder: chats,
      reason: expect.stringContaining(
        `Their Studio run markers and unsent queued messages were moved to ${moved}.`,
      ),
    },
  ]);
  expect(notes.map((note) => note.component)).toEqual(["conversations"]);
  await page.create();
  await stop();
  // A program chat relaunched under a moved id starts with no queued send.
  const reopened = openHelmRunMarkers(karst);
  expect(reopened.ids()).toEqual([]);
  expect(reopened.readQueue("dev-4", (value) => value)).toEqual({ kind: "entries", entries: [] });
}, 300_000);

/**
 * Starts and reads the status, as `karst start` does before it reports the start (its status read
 * is the authoring state's first), and expects one of them to fail on `pattern`, moving nothing in
 * `directories`.
 */
async function failsMovingNothing(directories: readonly string[], pattern: RegExp) {
  const before = await Promise.all(directories.map(asideFolders));
  const start = async () => (await startRuntime(fixture, { activity })).runtime.status();
  await expect(start()).rejects.toThrow(pattern);
  await stop();
  expect(await Promise.all(directories.map(asideFolders))).toEqual(before);
}

it("fails the start on working state it cannot read for I/O, moving nothing", async () => {
  const index = join(store, "index.json");
  await chmod(index, 0o000);
  try {
    await failsMovingNothing([store], /KST_PROJECT_HOST_OPERATION_FAILED[\s\S]*EACCES/);
  } finally {
    await chmod(index, 0o600);
  }

  await olderAuthoringState(7);
  const slot = join(authoringDirectory(), "state.0.json");
  await chmod(slot, 0o000);
  try {
    await failsMovingNothing([authoringDirectory()], /EACCES/);
  } finally {
    await chmod(slot, 0o600);
  }
  // Readable again, the same record is now set aside; a new Helm chat after a list clears its notice.
  const earlier = await asideFolders(authoringDirectory());
  const page = await started();
  await page.list();
  await page.create();
  await newFolder(authoringDirectory(), earlier);
  await stop();

  const markers = join(karst, "state", "browser-helm-runs.json");
  await writeFile(markers, "not json");
  await chmod(markers, 0o000);
  try {
    await failsMovingNothing(
      [join(karst, "state")],
      /KST_PROJECT_HOST_OPERATION_FAILED[\s\S]*EACCES/,
    );
  } finally {
    await chmod(markers, 0o600);
    await writeFile(markers, JSON.stringify({ revision: 1, active: [] }));
  }

  const claims = join(karst, "provider-session-claims.json");
  await writeFile(claims, "not json");
  await chmod(claims, 0o000);
  try {
    await failsMovingNothing([karst], /KST_PROJECT_HOST_OPERATION_FAILED[\s\S]*EACCES/);
  } finally {
    await chmod(claims, 0o600);
    await writeFile(
      claims,
      JSON.stringify({
        schema: "karst.project/provider-session-claims/1",
        claims: [],
        transitions: [],
      }),
    );
  }
}, 300_000);

it("fails the start on a durable record it cannot read, moving nothing", async () => {
  // The project instance id binds saved programs and the database: it is not working state.
  const identity = join(karst, "state", "project-instance.json");
  const bytes = await readFile(identity);
  await writeFile(identity, "not json\n");
  try {
    await failsMovingNothing(
      [join(karst, "state"), karst],
      /project-instance|Project Instance Identity/u,
    );
    expect(await readFile(identity, "utf8")).toBe("not json\n");
  } finally {
    await writeFile(identity, bytes);
  }
}, 300_000);

it("opens a readable index unchanged", async () => {
  const folders = await asideFolders(store);
  await storedSession("dev-3");
  const index = JSON.stringify({
    schema: CONVERSATION_INDEX_SCHEMA,
    rows: [{ id: "dev-3", owner: "helm", instructionSet: [], createdAt: CREATED_AT }],
  });
  await writeFile(join(store, "index.json"), index);

  const list = await (await started()).list();
  expect(list.sessions.map((row) => row.id)).toEqual(["dev-3"]);
  expect(list).not.toHaveProperty("setAside");
  expect(await readFile(join(store, "index.json"), "utf8")).toBe(index);
  expect(await asideFolders(store)).toEqual(folders);
  expect(notes).toEqual([]);
  await stop();
}, 300_000);

it("keeps a notice written after the last chat list through a new Helm chat, until a list names it", async () => {
  // A program's authoring state opens on first use, not at start.
  const program = { kind: "program", programId: "notes" } as const;
  await olderAuthoringState(7, program);
  const page = await started();
  expect((await page.list()).setAside).toBeUndefined();
  const asides: string[] = [];
  await createFsSourceTargetAuthoringBackingV1(karst, program, {}, undefined, undefined, (aside) =>
    asides.push(aside.label),
  ).read();
  expect(asides).toEqual(["Unfinished edit drafts of program notes"]);
  const folder = await newFolder(authoringDirectory(program));

  // The chat started before any list carried the notice: it stays, and the next list names it once.
  await page.create();
  const listed = [
    { label: asides[0], folder, reason: expect.stringMatching(/format 7 is unsupported/) },
  ];
  expect((await page.list()).setAside).toEqual(listed);
  expect((await page.list()).setAside).toEqual(listed);
  await page.create();
  expect((await page.list()).setAside).toBeUndefined();
}, 300_000);
