/**
 * Application requests during a server preview (`docs/specs/execution.md`, Previews): from the
 * start of an apply until its end every page's reads, live refreshes and calls run on the
 * provisional key, and its apply and end carry or fence each live binding (`docs/specs/data.md`,
 * Live refresh).
 * A real interpreted project, Worker, host and SQLite database (PGlite too for the read-only server
 * functions); the anonymous perimeter serves `/_server` as a browser page reaches it.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import type { WorkSinkV1 } from "@karst/crypto/work";
import { mintRowId, projectShape } from "@karst/db/shape";
import {
  encodeTransportTuple,
  MSG_DATA_KST_PREVIEW_BLOCKS_DATA_ACCESS,
  REQUESTER_HEADER,
} from "@karst/server-operation";
import { mintInvocationId } from "@karst/server-operation/host";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import {
  createHttpQueryRefreshTransport,
  type QueryRefreshEvent,
} from "../../client-runtime/src/query-transport.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import {
  applicationTransactionRunnerForHost,
  imageTableKeysForHost,
  querySnapshotAttemptForHost,
  querySnapshotFaultForHost,
  querySnapshotProducerForHost,
  ServerHost,
  unknownQueryBindingDependencyForHost,
  type ServerHostPreviewBindingV1,
} from "../src/host.js";
import { issuedServerRecordOf } from "../src/interpreted-install.js";
import { acceptProductionHostChannelSuccessor } from "../src/production-host-boot.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { createInvocationJournalPg } from "../src/invocation-journal-pg.js";
import { ModuleExecutor } from "../src/module-executor.js";
import { createOperationInvocationService } from "../src/operation-ingress.js";
import { QUERY_REFRESH_BINDING_HEADER } from "../src/query-refresh-binding.js";
import { REPLAY_INVOKE_PATH_V1 } from "../src/replay-invoke-protocol.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";
import { storageStatementReadClient } from "../src/storage/index.js";
import {
  UI_BOOTSTRAP_ATTEMPT_HEADER,
  UI_BOOTSTRAP_PATHS_V1,
} from "../src/ui-bootstrap-protocol.js";
import { runProductionProjectShapeLifecycle } from "../src/shape-activation.js";
import { resolveProjectServiceShapeActivationRefs } from "../src/shape-database.js";
import { openTestEngineDatabase, type TestEngineDatabase } from "./fixtures/test-engine.js";
import { issuedUnitValuesOf } from "./fixtures/nf.js";
import { TEST_PRODUCTION_HOST_LAUNCH } from "./production-host-boot-fixture.js";

const TENANT = "host-preview-requests";
const PINS = Object.freeze({
  programId: "program:host-preview-requests",
  activationId: "activation:host-preview-requests",
});

/** An interpreted project's native-query artifact, as `query-snapshot-producer.test.ts` builds one. */
async function buildInterpreted(
  sources: readonly { readonly path: string; readonly source: string }[],
  version: string,
  effectsAnalysis?: false,
): Promise<VersionArtifact> {
  const project = await deriveProject(sources, {
    routing: undefined,
    artifactPins: PINS,
    ...(effectsAnalysis === undefined ? {} : { effectsAnalysis }),
  });
  const nativeSolidDataOperations = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences!,
    queryReferences: project.nativeRouterQueryReferences!.serverReferences,
    queryCensus: project.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "app/main.tsx#Tasks",
    }),
    routerActions: project.nativeRouterActions!,
  });
  return await buildAcceptedProjectArtifact({
    project,
    tenantId: TENANT,
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      candidateDiscoveryMode: "nf",
      ...(effectsAnalysis === undefined ? {} : { effectsAnalysis }),
    },
    coordinate: { kind: "publication", versionId: version, carrierPath: "app/main.tsx" },
    nativeSolidDataOperations,
  });
}

const ACCEPTED = Object.freeze({
  head: {
    sessionId: "preview-requests",
    walEpoch: "epoch",
    seq: 1,
    projectId: `npr2_b3:${"7".repeat(32)}` as const,
  },
  acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
});
const BUDGETS = { allocPerRequest: 20_000, residueDeadlineMs: 5_000 };
const STORAGE_QUOTA = {
  maxBytes: 1_000_000n,
  maxObjects: 100n,
  maxFileBytes: 4096,
  pendingFraction: 0.5,
  pendingTtlMs: 86_400_000,
  orphanGraceMs: 604_800_000,
  grantTtlMs: 60_000,
};
const BEARER = "host-preview-requests-bearer";
/** The gateway's assertion of a signed-in user; a request with none is anonymous. */
const SIGNER = createUserAssertionSigner(TENANT);
const userHeaders = (user: string | undefined): Record<string, string> =>
  user === undefined
    ? {}
    : {
        "x-karst-user": SIGNER.mint(
          {
            sub: user,
            sid: `session-${user}`,
            name: user,
            email: `${user}@example.test`,
            platformRole: null,
            roles: [],
          },
          Date.now(),
        ),
      };

const MAIN = {
  path: "app/main.tsx",
  source: `"use interpreter";
import { query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { Loading, createMemo } from "solid-js";
import { addTask, allTasks, heldNotes, listNotes, listTasks, noteCount, noteTotal, primeHeld, primeHelper, stashedNotes, taskCount } from "./load";
const tasks = withLiveRefresh(query(listTasks, "tasks"));
const count = withLiveRefresh(query(taskCount, "count"));
const all = withLiveRefresh(query(allTasks, "all"));
const notes = withLiveRefresh(query(listNotes, "notes"));
const noted = withLiveRefresh(query(noteCount, "noted"));
const totalled = withLiveRefresh(query(noteTotal, "totalled"));
const primed = withLiveRefresh(query(primeHelper, "primed"));
const stashed = withLiveRefresh(query(stashedNotes, "stashed"));
const primedHeld = withLiveRefresh(query(primeHeld, "primedHeld"));
const held = withLiveRefresh(query(heldNotes, "held"));
export function Tasks() { const rows = createMemo(() => tasks()); const n = createMemo(() => count()); return <p id="rows">{rows()}{n()}</p>; }
export function All() { const rows = createMemo(() => all()); return <p id="all">{rows()}</p>; }
export function Notes() { const rows = createMemo(() => notes()); const n = createMemo(() => noted()); const t = createMemo(() => totalled()); return <p id="notes">{rows()}{n()}{t()}</p>; }
export function Stash() { const p = createMemo(() => primed()); const s = createMemo(() => stashed()); const q = createMemo(() => primedHeld()); const h = createMemo(() => held()); return <p id="stash">{p()}{s()}{q()}{h()}</p>; }
export default function App() { return <main><button onClick={() => addTask("x")}>add</button><Loading fallback={<i>wait</i>}><All /></Loading><Loading fallback={<i>wait</i>}><Tasks /></Loading><Loading fallback={<i>wait</i>}><Notes /></Loading><Loading fallback={<i>wait</i>}><Stash /></Loading></main>; }`,
};
/** The parts of `load` a case edits on its own; each default is the saved image's. */
interface LoadEdits {
  /** The value `noteFields`, which `listNotes` reaches, returns. */
  readonly noteFields?: string;
  /** `listNotes`'s result type and returned expression. */
  readonly notesType?: string;
  readonly notesReturn?: string;
  /** The value a nameless top-level statement writes to the state `noteTotal` reads. */
  readonly offset?: string;
  /**
   * What `helper` returns: `primeHelper` stores it in `box` for `stashedNotes` to call, and
   * `primeHeld` on the function `holder` through `Reflect` for `heldNotes`.
   */
  readonly helper?: string;
}
/** `listTasks` changes with the candidate's field; `taskCount` and `tag`'s shape do not. */
const load = (select: string, tag: string, edits: LoadEdits = {}) => ({
  path: "app/load.tsx",
  source: `"use interpreter";
import { GET } from "@solidjs/web/server-functions";
import { create, find } from "karst/db";
const state = { offset: 0 };
state.offset = ${edits.offset ?? "0"};
const box: { fn: null | (() => string) } = { fn: null };
function helper(): string { return "${edits.helper ?? "h1"}"; }
function holder(): void {}
function noteFields() { return ${edits.noteFields ?? "{ body: true }"}; }
export const noteCount = GET(async (): Promise<number> => {
  "use server";
  const rows = await find({ collection: "note", select: { id: true } });
  return rows.length;
});
export const noteTotal = GET(async (): Promise<number> => {
  "use server";
  const rows = await find({ collection: "note", select: { id: true } });
  return rows.length + state.offset;
});
export const primeHelper = GET(async (): Promise<number> => {
  "use server";
  if (box.fn === null) box.fn = helper;
  const rows = await find({ collection: "note", select: { id: true } });
  return rows.length;
});
export const stashedNotes = GET(async (): Promise<string> => {
  "use server";
  const rows = await find({ collection: "note", select: { body: true } });
  return JSON.stringify(rows) + (box.fn === null ? "none" : box.fn());
});
export const primeHeld = GET(async (): Promise<number> => {
  "use server";
  if (Reflect.get(holder, "impl") === undefined) Reflect.set(holder, "impl", helper);
  const rows = await find({ collection: "note", select: { id: true } });
  return rows.length;
});
export const heldNotes = GET(async (): Promise<string> => {
  "use server";
  const rows = await find({ collection: "note", select: { body: true } });
  const impl: unknown = Reflect.get(holder, "impl");
  return JSON.stringify(rows) + (typeof impl === "function" ? String(impl()) : "none");
});
export const listTasks = GET(async (): Promise<string> => {
  "use server";
  const rows = await find({ collection: "task", select: ${select} });
  return JSON.stringify(rows);
});
export const allTasks = GET(async (): Promise<string> => {
  "use server";
  const rows = await find({ collection: "task" });
  return rows.map((row) => Object.keys(row).sort().join("+")).join(",");
});
export const taskCount = GET(async (): Promise<number> => {
  "use server";
  const rows = await find({ collection: "task", select: { id: true } });
  return rows.length;
});
export const listNotes = GET(async (): Promise<${edits.notesType ?? "string"}> => {
  "use server";
  const rows = await find({ collection: "note", select: noteFields() });
  return ${edits.notesReturn ?? "JSON.stringify(rows)"};
});
export async function tag(): Promise<string> { "use server"; return "${tag}"; }
export async function addTask(title: string): Promise<boolean> {
  "use server";
  await create({ collection: "task", data: { title } });
  return true;
}
`,
});
/** `extra` declares more collections; `note` replaces the note collection's declaration. */
const schema = (
  fields: string,
  extra = "",
  note = `collection("note", { body: { type: "text" } });`,
) => ({
  path: "app/schema.ts",
  source: `import { collection } from "karst/db";\ncollection("task", { title: { type: "text" }${fields} });\n${note}\n${extra}`,
});
/**
 * The action `stashOnTable` stores `tableHelper`, which returns `value`, on the `note` table object;
 * `tableNotes` reads it back through an `any` alias and calls it.
 */
const table = (value: string) => ({
  path: "app/table.tsx",
  source: `"use interpreter";
import { GET } from "@solidjs/web/server-functions";
import { find } from "karst/db";
import { note } from "karst/db/schema";
function tableHelper(): string { return "${value}"; }
export async function stashOnTable(): Promise<boolean> {
  "use server";
  Reflect.set(note, "h", tableHelper);
  return true;
}
export const tableNotes = GET(async (): Promise<string> => {
  "use server";
  const rows = await find({ collection: "note", select: { body: true } });
  const held: any = note;
  return JSON.stringify(rows) + (typeof held.h === "function" ? String(held.h()) : "none");
});
`,
});
/** `MAIN` with a live query of `tableNotes` and a button that calls `stashOnTable`. */
const TABLE_MAIN = {
  ...MAIN,
  source: `${MAIN.source}
import { stashOnTable, tableNotes } from "./table";
const tabled = withLiveRefresh(query(tableNotes, "tabled"));
export function Table() { const t = createMemo(() => tabled()); return <p id="table"><button onClick={() => stashOnTable()}>stash</button>{t()}</p>; }`,
};
/** An ESM server module (no `"use interpreter"`) whose function returns `value`. */
const esm = (value: string) => ({
  path: "app/stamp.ts",
  source: `import { GET } from "@solidjs/web/server-functions";\nexport const stamp = GET(async (): Promise<string> => { "use server"; return "${value}"; });\n`,
});
const SAVED = [MAIN, load("{ title: true }", "saved"), schema("")];
/** The saved image with one more collection, which no query reads, and another `tag`. */
const LABELLED = [
  MAIN,
  load("{ title: true }", "labelled"),
  schema("", `collection("label", { name: { type: "text" } });\n`),
];
/** Adds a required field with no default: the saved row is a `not-null` misfit. */
const SCORED = [
  MAIN,
  load("{ title: true }", "scored"),
  schema(', score: { type: "number", required: true }'),
];
/** Adds a defaulted field and reads it. */
const CANDIDATE = [
  MAIN,
  load("{ title: true, done: true }", "candidate"),
  schema(', done: { type: "boolean", required: true, default: false }'),
];
/**
 * The candidate's new field and a new collection, `label`, with a module of server functions a page
 * calls directly: three that only read (one per commit mode, one in an authored `transaction`) and
 * one that writes.
 */
const READS = [
  {
    ...MAIN,
    source: MAIN.source
      .replace(
        "import { addTask,",
        'import { addLabel, board, boardNow, grouped, info } from "./reads";\nimport { addTask,',
      )
      .replace(
        '<button onClick={() => addTask("x")}>add</button>',
        '<button onClick={() => { void board(); void boardNow(); void grouped(); void addLabel("x"); void info(""); }}>reads</button>',
      ),
  },
  load("{ title: true, done: true }", "reads"),
  schema(
    ', done: { type: "boolean", required: true, default: false }',
    `collection("label", { name: { type: "text" } });\n`,
  ),
  {
    path: "app/reads.tsx",
    source: `"use server";
"use interpreter";
import { create, find, transaction } from "karst/db";
import { Storage } from "karst/storage";
export async function board(): Promise<string> {
  const labels = await find({ collection: "label", select: { name: true } });
  const tasks = await find({ collection: "task", select: { title: true, done: true } });
  return JSON.stringify({ labels, tasks });
}
export async function boardNow(): Promise<string> {
  "use autocommit";
  return JSON.stringify(await find({ collection: "task", select: { title: true, done: true } }));
}
export async function grouped(): Promise<string> {
  return await transaction(async () =>
    JSON.stringify(await find({ collection: "task", select: { title: true, done: true } })),
  );
}
export async function addLabel(name: string): Promise<boolean> {
  await create({ collection: "label", data: { name } });
  return true;
}
export async function info(ref: string): Promise<string> {
  return JSON.stringify(await Storage.metadata({ ref }));
}
`,
  },
];
/** The candidate's shape under other server records. */
const OTHER = [MAIN, load("{ title: true, done: true }", "other"), CANDIDATE[2]!];
const THIRD = [MAIN, load("{ title: true, done: true }", "third"), CANDIDATE[2]!];
/** Each one edit over the saved image, for what a switch decides about each binding. */
const EDITS = {
  /** `listNotes`'s own body; the tables it reads are unchanged. */
  body: [
    MAIN,
    load("{ title: true }", "saved", { notesReturn: "JSON.stringify(rows) + ''" }),
    schema(""),
  ],
  /** `noteFields`, a declaration `listNotes` reaches and no other query does. */
  reached: [
    MAIN,
    load("{ title: true }", "saved", { noteFields: "{ body: true, id: true }" }),
    schema(""),
  ],
  /** `listNotes`'s result contract. */
  contract: [MAIN, load("{ title: true }", "saved", { notesType: "string | null" }), schema("")],
  /** An access rule alone on `note`, which no query's code reaches. */
  access: [
    MAIN,
    load("{ title: true }", "access"),
    schema(
      "",
      "",
      `collection("note", { body: { type: "text" } }, { access: { read: "public", write: "public" } });`,
    ),
  ],
  /** `note.body` renamed to `text` (the preview's shape names the rename). */
  rename: [
    MAIN,
    load("{ title: true }", "rename"),
    schema("", "", `collection("note", { text: { type: "text" } });`),
  ],
  /** The nameless statement that writes the state `noteTotal` reads. */
  nameless: [MAIN, load("{ title: true }", "saved", { offset: "10" }), schema("")],
  /** `tag` alone: a function no live query calls. */
  unrelated: [MAIN, load("{ title: true }", "unrelated"), schema("")],
  /**
   * `helper` alone: `primeHelper` reaches it as a value, and stores it in `box`; `stashedNotes`
   * reads `box` and calls what it holds, which its version does not cover.
   */
  helper: [MAIN, load("{ title: true }", "saved", { helper: "h2" }), schema("")],
  /** An ESM server module beside the saved code: its own module, not the interpreted record. */
  esm: [MAIN, load("{ title: true }", "saved"), schema(""), esm("1")],
  /** That ESM module's body edited. */
  esmBody: [MAIN, load("{ title: true }", "saved"), schema(""), esm("2")],
  /** An access rule alone on `note`, with every server function the saved one's. */
  accessAlone: [
    MAIN,
    load("{ title: true }", "saved"),
    schema(
      "",
      "",
      `collection("note", { body: { type: "text" } }, { access: { read: "public", write: "public" } });`,
    ),
  ],
  /** The saved image with the table holder beside it. */
  tableSaved: [TABLE_MAIN, load("{ title: true }", "saved"), schema(""), table("h1")],
  /** `tableHelper` alone. */
  tableHelper: [TABLE_MAIN, load("{ title: true }", "saved"), schema(""), table("h2")],
  /** Markup alone, in client code: no server answer can change. */
  client: [
    { ...MAIN, source: MAIN.source.replace('<p id="rows">', '<p id="rows" title="client">') },
    load("{ title: true }", "saved"),
    schema(""),
  ],
} as const;
type EditName = keyof typeof EDITS;

async function unusedLoopbackPort(): Promise<number> {
  const reservation = createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) =>
    reservation.close((error) => (error === undefined ? resolve() : reject(error))),
  );
  return port;
}

const referenceOf = (artifact: VersionArtifact, exportName: string): string =>
  decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations!).serverReferences.find(
    (row) => row.exportName === exportName,
  )!.serverReferenceId;

describe("application requests during a server preview", () => {
  let saved: VersionArtifact;
  let candidate: VersionArtifact;
  let scored: VersionArtifact;
  let other: VersionArtifact;
  let third: VersionArtifact;
  /** The candidate's sources under another version: an equal save with its own declarations. */
  let candidateSave: VersionArtifact;
  let reads: VersionArtifact;
  /** {@link READS} under `admission.effectsAnalysis: false`. */
  let readsOff: VersionArtifact;
  /** {@link READS} under another version: an equal save of a `reads` preview. */
  let readsSave: VersionArtifact;
  let labelled: VersionArtifact;
  let store: FsArtifactStore;
  let root: string;
  let database: TestEngineDatabase;
  let host: ServerHost;
  let origin: string;
  let savedImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  let candidateImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  let scoredImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  let otherImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  let thirdImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  let candidateSaveImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  let labelledImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  /** The ESM edit's sources linking one server package: another dependency identity. */
  const packaged = {} as {
    artifact: VersionArtifact;
    image: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  };
  let readsImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  let readsOffImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  let readsSaveImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  /** The next host's database engine. */
  let hostEngine: "sqlite" | "pglite" = "sqlite";
  /** Each of {@link EDITS} built, and its image on the current host's store. */
  const edited = {} as Record<
    EditName,
    { artifact: VersionArtifact; image: Awaited<ReturnType<FsArtifactStore["getImage"]>> }
  >;
  /** Awaited once before the next operation invocation: a case lands a save before a read's snapshot. */
  let beforeInvoke: (() => Promise<void>) | undefined;
  let invocations = 0;
  /** Each operation invocation's answer, in order. */
  const answers: { readonly ok: boolean; readonly code?: string }[] = [];
  /** The anonymous perimeter's records of the requests it refused. */
  const refusals: unknown[] = [];
  /** Set: each snapshot read's body waits this long after its statement, idling the transaction. */
  let idleAfterRead: number | undefined;

  /**
   * A fresh artifact root, SQLite database and host serving the saved image with one task row,
   * replacing the module's `host`, `database` and `origin`.
   */
  /** The next host's disconnect grace; undefined: the production one. */
  let disconnectGraceMs: number | undefined;
  const startHost = async (): Promise<void> => {
    root = await mkdtemp(join(tmpdir(), "karst-host-preview-requests-"));
    // As the project-service child's host: a process-scoped root, written without fsync.
    store = new FsArtifactStore(root, { durable: false });
    for (const artifact of [
      saved,
      candidate,
      scored,
      other,
      third,
      candidateSave,
      labelled,
      reads,
      readsOff,
      readsSave,
    ])
      await store.publish(artifact);
    for (const row of Object.values(edited)) {
      await store.publish(row.artifact);
      row.image = await store.getImage(TENANT, row.artifact.v);
    }
    labelledImage = await store.getImage(TENANT, labelled.v);
    await store.publish(packaged.artifact);
    packaged.image = await store.getImage(TENANT, packaged.artifact.v);
    readsImage = await store.getImage(TENANT, reads.v);
    readsOffImage = await store.getImage(TENANT, readsOff.v);
    readsSaveImage = await store.getImage(TENANT, readsSave.v);
    savedImage = await store.getImage(TENANT, saved.v);
    candidateImage = await store.getImage(TENANT, candidate.v);
    scoredImage = await store.getImage(TENANT, scored.v);
    otherImage = await store.getImage(TENANT, other.v);
    thirdImage = await store.getImage(TENANT, third.v);
    candidateSaveImage = await store.getImage(TENANT, candidateSave.v);
    database = await openTestEngineDatabase(hostEngine, { hostTables: true });
    // An accepted history whose latest activation is the saved image: the preview's views read
    // its tables (with none, every collection is new and reads empty).
    const entities = saved.entities ?? [];
    await runProductionProjectShapeLifecycle({
      port: database.port,
      projection: projectShape(entities),
      tenantId: TENANT,
      activeVersion: saved.v,
      readVersionEntities: async (version) => (version === saved.v ? entities : undefined),
      activationInput: {
        tenantId: TENANT,
        moduleId: saved.v,
        acceptedSelector: ACCEPTED,
        shapes: await resolveProjectServiceShapeActivationRefs(
          database.port,
          entities,
          entities.map((entity) => ({ entity: entity.name, contentId: JSON.stringify(entity) })),
        ),
      },
    });

    const port = await unusedLoopbackPort();
    origin = `http://127.0.0.1:${port}`;
    const perimeter = validateAnonymousPerimeterConfig({
      localAppId: `local-app:${TENANT}`,
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
    let target: ReturnType<typeof createOperationInvocationService> | undefined;
    host = new ServerHost({
      tenantId: TENANT,
      artifactRoot: root,
      processScopedArtifactRoot: true,
      port,
      authToken: BEARER,
      anonymousPerimeter: perimeter.ok,
      userAssertion: createUserAssertionVerifier(SIGNER.verification),
      anonymousPerimeterRecordSink: (record) => {
        refusals.push(record);
      },
      pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
      budgets: BUDGETS,
      enableUiPlanBinding: true,
      artifactPins: PINS,
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      applicationDatabasePort: database.port,
      databaseEngine: hostEngine === "sqlite" ? "sqlite" : "postgres",
      // For `Storage.metadata`; nothing here grants or uploads.
      storageEnabled: true,
      storageDatabase: database.hostPort,
      storageReadClient: storageStatementReadClient(database.hostPort),
      storageQuota: STORAGE_QUOTA,
      storageNewJti: () => globalThis.crypto.randomUUID(),
      nowSource: Date.now,
      spareWorker: false,
      ...(disconnectGraceMs === undefined
        ? {}
        : { queryRefreshDisconnectGraceMs: disconnectGraceMs }),
      operationInvocation: {
        owns: (reference, pinned) => target?.owns(reference, pinned) ?? false,
        invoke: async (...args) => {
          invocations += 1;
          const gate = beforeInvoke;
          beforeInvoke = undefined;
          await gate?.();
          const answer = await target!.invoke(...args);
          answers.push(answer as (typeof answers)[number]);
          return answer;
        },
        invokeRecorded: (...args) => target!.invokeRecorded(...args),
      },
    });
    let next = 0;
    target = createOperationInvocationService({
      serving: host.operationServingAuthority(),
      runtime: createServerOperationRuntime({
        tenantId: TENANT,
        serving: host.operationServingAuthority(),
        querySnapshotAttemptFor: (image) => {
          const attempt = querySnapshotAttemptForHost(host, image);
          const idle = idleAfterRead;
          if (attempt === undefined || idle === undefined) return attempt;
          return {
            transactQuerySnapshotAttempt: (work, signal, callableId) =>
              attempt.transactQuerySnapshotAttempt(
                (ops) =>
                  work({
                    ...ops,
                    executeAuthorized: async (packet) => {
                      const rows = await ops.executeAuthorized(packet);
                      await new Promise((resolve) => setTimeout(resolve, idle));
                      return rows;
                    },
                  }),
                signal,
                callableId,
              ),
          };
        },
        querySnapshotFaultFor: (image) => querySnapshotFaultForHost(host, image),
        sessionStore: { currentSession: () => host.anonymousSessionIncarnation() },
        invocationStore: { currentHandle: () => undefined },
        // As production's: an attempt locks its row in the database's journal table.
        journal: createInvocationJournalPg({
          database: database.hostPort,
          reportSystemFault: () => {},
        }),
        budgets: BUDGETS,
        mintInvocationId: () => mintInvocationId(`inv:host-preview-requests:${++next}`),
      }),
    });
    await host.listen();
    // As a save's activation: the receipt names the accepted record the preview's views check.
    await host.activateAdmitted(
      await host.admitVerifiedRuntimeSuccessor({
        proof: acceptProductionHostChannelSuccessor({
          activationInput: {
            tenantId: TENANT,
            moduleId: saved.v,
            shapes: [],
            acceptedSelector: ACCEPTED,
          },
          activationDigest: `b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
          artifactPins: PINS,
          launch: TEST_PRODUCTION_HOST_LAUNCH,
          publication: {
            publicationRef: `pp1_b3:${"5".repeat(32)}`,
            publicationDigest: `b3:${"6".repeat(32)}`,
            releaseImageId: savedImage.releaseImageId,
          },
        }),
        preparedImage: savedImage,
      }),
    );
    const writer = applicationTransactionRunnerForHost(host, savedImage.releaseImageId)!;
    await writer.transaction(async (transaction) => {
      await transaction.project.insert("task", {
        id: "00000000-0000-4000-8000-000000000001",
        title: "first",
      });
    });
  };

  beforeAll(async () => {
    [saved, candidate, scored, other, third, candidateSave, labelled, reads, readsOff, readsSave] =
      await Promise.all([
        buildInterpreted(SAVED, "preview-requests-saved"),
        buildInterpreted(CANDIDATE, "preview-requests-candidate"),
        buildInterpreted(SCORED, "preview-requests-scored"),
        buildInterpreted(OTHER, "preview-requests-other"),
        buildInterpreted(THIRD, "preview-requests-third"),
        buildInterpreted(CANDIDATE, "preview-requests-candidate-save"),
        buildInterpreted(LABELLED, "preview-requests-labelled"),
        buildInterpreted(READS, "preview-requests-reads"),
        buildInterpreted(READS, "preview-requests-reads-off", false),
        buildInterpreted(READS, "preview-requests-reads-save"),
      ]);
    await Promise.all(
      (Object.keys(EDITS) as EditName[]).map(async (name) => {
        const artifact = await buildInterpreted(EDITS[name], `preview-requests-${name}`);
        edited[name] = { artifact, image: undefined as never };
      }),
    );
    packaged.artifact = Object.freeze({
      ...(await buildInterpreted(EDITS.esm, "preview-requests-packaged")),
      serverPackages: Object.freeze(["drizzle-orm"]),
      serverPackageIdentity: `b3:${"1".repeat(64)}`,
    });
    await startHost();
  }, 300_000);

  const stopHost = async (): Promise<void> => {
    await host?.close();
    await database?.close().catch(() => undefined);
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  };
  afterAll(stopHost);

  const binding = (
    epoch: string,
    basis: ServerHostPreviewBindingV1["basis"] = {
      recordId: saved.serverRecordId!,
      releaseImageId: savedImage.releaseImageId,
    },
  ): ServerHostPreviewBindingV1 => ({ epoch, callId: `call-${epoch}`, basis });

  const applyCandidate = async (
    epoch: string,
    artifact = candidate,
    image = candidateImage,
    shape?: Parameters<ServerHost["applyPreview"]>[4],
    basis?: ServerHostPreviewBindingV1["basis"],
  ): Promise<string> => {
    const issued = issuedServerRecordOf(artifact.serverRecordId!)!;
    const applied = await host.applyPreview(
      binding(epoch, basis),
      image,
      {
        id: issued.id,
        record: issued.record,
        units: issuedUnitValuesOf(issued),
      },
      PINS,
      shape,
    );
    if (applied === undefined || !("key" in applied))
      throw new Error("the candidate's server is the saved one");
    return applied.key;
  };

  /** A page's GET of `reference`, as `user` when named (a verified `x-karst-user`). */
  const read = (reference: string, user?: string) =>
    fetch(
      `${origin}/_server/data/${encodeURIComponent(reference)}?args=${encodeURIComponent("[]")}`,
      { headers: userHeaders(user) },
    );

  const valueOf = async (response: Response): Promise<unknown> => {
    const text = await response.text();
    expect(response.status, text).toBe(200);
    return (JSON.parse(text) as { readonly value: unknown }).value;
  };

  /**
   * Counts the saved calls that wait for a preview's end (`server-host.preview.saved-call-held`),
   * passing every count on to the sink installed before; `restore` puts that one back.
   */
  const observeHeldCalls = () => {
    const work = globalThis as { __karstWorkSinkV1?: WorkSinkV1 };
    const before = work.__karstWorkSinkV1;
    let held = 0;
    work.__karstWorkSinkV1 = {
      count(name, amount) {
        if (name === "server-host.preview.saved-call-held") held += amount;
        before?.count(name, amount);
      },
      span: (...args) => before?.span(...args),
      mark: (...args) => before?.mark(...args),
    };
    return {
      held: () => held,
      restore: () => {
        work.__karstWorkSinkV1 = before;
      },
    };
  };

  const attach = (handle: string, user?: string) => {
    const events: QueryRefreshEvent[] = [];
    const attachment = createHttpQueryRefreshTransport({
      fetch: (body, signal) =>
        fetch(`${origin}/_server/query-refresh`, {
          method: "POST",
          headers: { origin, "content-type": "application/json", ...userHeaders(user) },
          body,
          signal,
        }),
    }).open({ binding: handle }, { publish: (event) => events.push(event) });
    return { events, attachment };
  };

  /**
   * A save of `artifact` over the saved image, as the host child runs it: admitted, then its
   * shape commit beside its activation, which publishes once `publish` settles too. With
   * `activate: false` it commits the shape and never activates; with `commitShape: false` it
   * activates and commits no shape, so `publish` alone decides its outcome.
   */
  const save = async (
    artifact: VersionArtifact,
    image: typeof savedImage,
    options: {
      readonly activate?: false;
      readonly commitShape?: false;
      readonly publish?: Promise<void>;
    } = {},
  ) => {
    const accepted = {
      head: { ...ACCEPTED.head, seq: ACCEPTED.head.seq + 1 },
      acceptedRevisionId: `apr2_b3:${"a".repeat(32)}` as const,
      acceptedRecordId: `aprr3_b3:${"b".repeat(32)}` as const,
    };
    const entities = artifact.entities ?? [];
    const admitted = await host.admitVerifiedRuntimeSuccessor({
      proof: acceptProductionHostChannelSuccessor({
        activationInput: {
          tenantId: TENANT,
          moduleId: artifact.v,
          shapes: [],
          acceptedSelector: accepted,
        },
        activationDigest: `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        artifactPins: PINS,
        launch: TEST_PRODUCTION_HOST_LAUNCH,
        publication: {
          publicationRef: `pp1_b3:${"d".repeat(32)}`,
          publicationDigest: `b3:${"e".repeat(32)}`,
          releaseImageId: image.releaseImageId,
        },
      }),
      preparedImage: image,
    });
    if (options.commitShape === false) {
      const activation = host.activateAdmitted(admitted, options.publish);
      return { shapeCommitted: Promise.resolve(undefined), activation };
    }
    const shapeCommitted = runProductionProjectShapeLifecycle({
      port: database.port,
      projection: projectShape(entities),
      tenantId: TENANT,
      activeVersion: artifact.v,
      readVersionEntities: async (version) =>
        [
          saved,
          candidate,
          other,
          third,
          candidateSave,
          labelled,
          reads,
          readsSave,
          ...Object.values(edited).map((row) => row.artifact),
        ].find((row) => row.v === version)?.entities,
      priorEntities: saved.entities ?? [],
      activationInput: {
        tenantId: TENANT,
        moduleId: artifact.v,
        acceptedSelector: accepted,
        expectedPriorActivation: { moduleId: saved.v, acceptedSelector: ACCEPTED },
        shapes: await resolveProjectServiceShapeActivationRefs(
          database.port,
          entities,
          entities.map((entity) => ({ entity: entity.name, contentId: JSON.stringify(entity) })),
        ),
      },
    });
    if (options.activate === false) return { shapeCommitted, activation: undefined };
    const activation = host.activateAdmitted(
      admitted,
      Promise.all([shapeCommitted, options.publish]),
    );
    return { shapeCommitted, activation };
  };

  let instance = 0;
  /** A page's call of `image`'s server function `exportName` through `/_server`. */
  const callOperation = async (
    image: VersionArtifact,
    exportName: string,
    args: readonly unknown[],
  ) => {
    const encoded = encodeTransportTuple(args);
    if (!encoded.ok) throw new Error(encoded.failure.reason);
    instance += 1;
    const response = await fetch(
      `${origin}/_server/data/${encodeURIComponent(referenceOf(image, exportName))}`,
      {
        method: "POST",
        headers: {
          origin,
          "content-type": "application/json",
          "x-server-function-format": "8",
          "x-server-function-instance": `server-function:${String(instance)}`,
        },
        body: encoded.encoded.slice(encoded.encoded.indexOf("\n") + 1),
      },
    );
    return { status: response.status, body: await response.text() };
  };

  /** A POST of an interpreted server function's route, as an operator client calls it. */
  const callRoute = async (name: string, arg: unknown) => {
    const response = await fetch(`${origin}/app/load.tsx/${name}`, {
      method: "POST",
      headers: { authorization: `Bearer ${BEARER}`, "content-type": "application/json" },
      body: JSON.stringify(arg),
    });
    return { status: response.status, body: (await response.json()) as unknown };
  };

  it("a live refresh during a preview reads through the views; at the abort a stream on the key gets the fence, the key's tables drop once it closes, and the re-read has the saved shape", async () => {
    const listSaved = referenceOf(saved, "listTasks");
    const listCandidate = referenceOf(candidate, "listTasks");
    const before = await read(listSaved);
    const handle = before.headers.get(QUERY_REFRESH_BINDING_HEADER)!;
    expect(await valueOf(before)).toBe(JSON.stringify([{ title: "first" }]));
    const savedStream = attach(handle);
    let previewStream: ReturnType<typeof attach> | undefined;
    try {
      await vi.waitFor(
        () => expect(savedStream.events.map((event) => event.type)).toEqual(["ready"]),
        { timeout: 10_000 },
      );
      const key = await applyCandidate("e1");
      // Fenced in the apply's turn (its binding is gone at once): the page re-reads through the key.
      expect(
        querySnapshotProducerForHost(host, savedImage.releaseImageId)!.lookup(handle),
      ).toBeUndefined();
      await vi.waitFor(
        () => expect(savedStream.events.map((event) => event.type)).toEqual(["ready", "close"]),
        { timeout: 10_000 },
      );
      const during = await read(listCandidate);
      expect(await valueOf(during)).toBe(JSON.stringify([{ title: "first", done: false }]));
      const previewHandle = during.headers.get(QUERY_REFRESH_BINDING_HEADER)!;
      expect(querySnapshotProducerForHost(host, key as never)!.lookup(previewHandle)).toBeDefined();
      // The stream holds a request pin of the key.
      previewStream = attach(previewHandle);
      await vi.waitFor(
        () => expect(previewStream!.events.map((event) => event.type)).toEqual(["ready"]),
        { timeout: 10_000 },
      );

      await expect(host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
      await vi.waitFor(
        () => expect(previewStream!.events.map((event) => event.type)).toEqual(["ready", "close"]),
        { timeout: 10_000 },
      );
      // The host ends the response on its last binding's terminal frame, releasing the pin.
      await vi.waitFor(() => expect(imageTableKeysForHost(host).provisionalImages).toEqual([]), {
        timeout: 10_000,
      });
      expect(querySnapshotProducerForHost(host, key as never)).toBeUndefined();
      expect(await valueOf(await read(listSaved))).toBe(JSON.stringify([{ title: "first" }]));
    } finally {
      savedStream.attachment.dispose();
      previewStream?.attachment.dispose();
      await host.abortPreview("e1");
    }
  }, 120_000);

  describe("a switch carries each binding its successor answers the same, and fences the rest", () => {
    const restart = async () => {
      await stopHost();
      await startHost();
    };
    beforeEach(restart, 300_000);
    // The cases after these expect the saved image a fresh host serves.
    afterAll(restart, 300_000);

    let notes = 0;
    /** A note written through `image`'s runner, as another session's write; its journal position. */
    const writeNote = async (image: string): Promise<string> => {
      notes += 1;
      await applicationTransactionRunnerForHost(host, image as never)!.transaction(
        async (transaction) => {
          await transaction.project.insert("note", {
            id: `00000000-0000-4000-8000-${String(notes).padStart(12, "0")}`,
            body: `note ${String(notes)}`,
          });
        },
      );
      const head = await database.query(`select head from karst_change_stream_heads`);
      return String(head.rows[0]!.head);
    };
    /** A fresh read of `exportName` with its binding attached and answered `ready`. */
    const bound = async (image: VersionArtifact, exportName: string, user?: string) => {
      const response = await read(referenceOf(image, exportName), user);
      const value = await valueOf(response);
      const handle = response.headers.get(QUERY_REFRESH_BINDING_HEADER)!;
      const stream = attach(handle, user);
      await vi.waitFor(() => expect(types(stream)).toEqual(["ready"]), { timeout: 10_000 });
      return { handle, value, stream, streams: [stream] };
    };
    const types = (stream: ReturnType<typeof attach>) => stream.events.map((event) => event.type);
    /** The page's answer to `disconnect`: the same handle attached on whatever requests pin now. */
    const reattach = (binding: Awaited<ReturnType<typeof bound>>, user?: string) => {
      const stream = attach(binding.handle, user);
      binding.streams.push(stream);
      return stream;
    };
    const dirtyAt = (image: string, handle: string) =>
      querySnapshotProducerForHost(host, image as never)!.lookup(handle)?.dirtyHead?.position;

    /** Each switch's decisions in this case: `carried` and `fenced.<reason>` counts. */
    let decisions: Map<string, number>;
    const SINK = "__karstWorkSinkV1";
    beforeEach(() => {
      decisions = new Map();
      (globalThis as Record<string, unknown>)[SINK] = {
        count(name: string, amount: number) {
          const prefix = "server-host.query-binding.";
          if (!name.startsWith(prefix)) return;
          const decision = name.slice(prefix.length);
          if (decision !== "carried" && !decision.startsWith("fenced.")) return;
          decisions.set(decision, (decisions.get(decision) ?? 0) + amount);
        },
        span() {},
        mark() {},
      };
    });
    afterEach(() => {
      delete (globalThis as Record<string, unknown>)[SINK];
    });
    const decided = () => Object.fromEntries([...decisions].sort(([a], [b]) => a.localeCompare(b)));
    const noteEntity = () => saved.entities!.find((row) => "body" in row.fields)!.name;

    it("a binding is carried across a preview's apply and abort, and a write before, during or after either switch reaches it once", async () => {
      const before = await bound(saved, "listNotes");
      const during = await bound(saved, "listNotes");
      const after = await bound(saved, "listNotes");
      const tasks = await bound(saved, "listTasks");
      const count = await bound(saved, "taskCount");
      try {
        // Before the switch: announced on the saved image's stream.
        const first = await writeNote(savedImage.releaseImageId);
        await vi.waitFor(() => expect(types(before.stream)).toEqual(["ready", "refresh"]), {
          timeout: 10_000,
        });

        const key = await applyCandidate("c1");
        // The note queries' version and table are the same under the key: carried, and each stream
        // is told to attach again. `listTasks` changed its body; `taskCount` reads `task`, whose
        // declaration the candidate changed.
        for (const binding of [before, during, after]) {
          await vi.waitFor(() => expect(types(binding.stream).at(-1)).toBe("disconnect"), {
            timeout: 10_000,
          });
          expect(
            querySnapshotProducerForHost(host, savedImage.releaseImageId)!.lookup(binding.handle),
          ).toBeUndefined();
          expect(
            querySnapshotProducerForHost(host, key as never)!.lookup(binding.handle)?.identity
              .releaseImageId,
          ).toBe(key);
        }
        await vi.waitFor(
          () => {
            expect(types(tasks.stream)).toEqual(["ready", "close"]);
            expect(types(count.stream)).toEqual(["ready", "close"]);
          },
          { timeout: 10_000 },
        );

        // During: committed after the carry and before the page attaches again.
        const second = await writeNote(savedImage.releaseImageId);
        const beforeOnKey = reattach(before);
        const duringOnKey = reattach(during);
        const afterOnKey = reattach(after);
        // The first answer of each: the position each was last told of, or the one it missed.
        await vi.waitFor(
          () => {
            expect(types(beforeOnKey)[0]).toBe("refresh");
            expect(types(duringOnKey)[0]).toBe("refresh");
            expect(types(afterOnKey)[0]).toBe("refresh");
          },
          { timeout: 10_000 },
        );
        expect(dirtyAt(key, before.handle)).toBe(second);
        expect(dirtyAt(key, during.handle)).toBe(second);
        expect(Number(second)).toBeGreaterThan(Number(first));

        // After: found by the key's own recovery.
        const third = await writeNote(savedImage.releaseImageId);
        await vi.waitFor(() => expect(dirtyAt(key, after.handle)).toBe(third), {
          timeout: 10_000,
        });
        await vi.waitFor(() => expect(types(afterOnKey)).toEqual(["refresh", "refresh"]), {
          timeout: 10_000,
        });

        // The abort carries them back to the saved image.
        await expect(host.abortPreview("c1")).resolves.toEqual({ kind: "aborted" });
        await vi.waitFor(() => expect(types(afterOnKey).at(-1)).toBe("disconnect"), {
          timeout: 10_000,
        });
        expect(
          querySnapshotProducerForHost(host, savedImage.releaseImageId)!.lookup(after.handle)
            ?.identity.releaseImageId,
        ).toBe(savedImage.releaseImageId);
        const afterOnSaved = reattach(after);
        await vi.waitFor(() => expect(types(afterOnSaved)).toEqual(["refresh"]), {
          timeout: 10_000,
        });
        const fourth = await writeNote(savedImage.releaseImageId);
        await vi.waitFor(
          () => {
            expect(dirtyAt(savedImage.releaseImageId, after.handle)).toBe(fourth);
            expect(types(afterOnSaved)).toEqual(["refresh", "refresh"]);
          },
          { timeout: 10_000 },
        );
      } finally {
        for (const binding of [before, during, after, tasks, count])
          for (const stream of binding.streams) stream.attachment.dispose();
        await host.abortPreview("c1");
      }
    }, 120_000);

    it("a preview that adds a collection carries every binding, and an environment change still reaches a carried one; the release of it fences them all", async () => {
      const list = await bound(saved, "listNotes");
      const tasks = await bound(saved, "listTasks");
      try {
        const key = await applyCandidate("l1", labelled, labelledImage);
        for (const binding of [list, tasks])
          await vi.waitFor(() => expect(types(binding.stream)).toEqual(["ready", "disconnect"]), {
            timeout: 10_000,
          });
        const listOnKey = reattach(list);
        const tasksOnKey = reattach(tasks);
        await vi.waitFor(
          () => {
            expect(types(listOnKey)).toEqual(["ready"]);
            expect(types(tasksOnKey)).toEqual(["ready"]);
          },
          { timeout: 10_000 },
        );
        expect(dirtyAt(key, tasks.handle)).toBeUndefined();
        // Warm = cold: a carried binding attached `ready` keeps the value a fresh read on the
        // successor answers.
        for (const [binding, exportName] of [
          [list, "listNotes"],
          [tasks, "listTasks"],
        ] as const) {
          const fresh = await read(referenceOf(labelled, exportName));
          expect(await valueOf(fresh)).toBe(binding.value);
        }
        host.refreshLiveQueries();
        await vi.waitFor(() => expect(types(tasksOnKey)).toEqual(["ready", "refresh"]), {
          timeout: 10_000,
        });
        expect(dirtyAt(key, tasks.handle)).toBeDefined();
        decisions.clear();
        await expect(host.abortPreview("l1")).resolves.toEqual({ kind: "aborted" });
        // The two fresh reads on the key ran the preview's code; the page's two go back.
        expect(decided()).toEqual({ carried: 2, "fenced.server-code": 2 });
        await vi.waitFor(
          () => expect(types(listOnKey)).toEqual(["ready", "refresh", "disconnect"]),
          { timeout: 10_000 },
        );
        // Still dirty on the saved image: it answers the attach with `refresh`.
        const listOnSaved = reattach(list);
        await vi.waitFor(() => expect(types(listOnSaved)).toEqual(["refresh"]), {
          timeout: 10_000,
        });

        // Its release changes the server execution image (the collection generation), so it
        // fences every binding.
        decisions.clear();
        const { activation } = await save(labelled, labelledImage);
        await activation;
        await vi.waitFor(() => expect(types(listOnSaved)).toEqual(["refresh", "close"]), {
          timeout: 10_000,
        });
        // The two bindings the page attached.
        expect(decided()).toEqual({ "fenced.execution": 2 });
        expect(
          querySnapshotProducerForHost(host, savedImage.releaseImageId)?.lookup(list.handle),
        ).toBeUndefined();
        expect(
          querySnapshotProducerForHost(host, labelledImage.releaseImageId)!.lookup(list.handle),
        ).toBeUndefined();
      } finally {
        for (const binding of [list, tasks])
          for (const stream of binding.streams) stream.attachment.dispose();
        await host.abortPreview("l1");
      }
    }, 120_000);

    it("a carried binding the page attaches beside a fresh one for the same query: both attach, and the one it drops is released by its lease", async () => {
      await stopHost();
      disconnectGraceMs = 500;
      try {
        await startHost();
      } finally {
        disconnectGraceMs = undefined;
      }
      const carried = await bound(saved, "listNotes");
      let fresh: Awaited<ReturnType<typeof bound>> | undefined;
      try {
        const key = await applyCandidate("r1");
        await vi.waitFor(() => expect(types(carried.stream).at(-1)).toBe("disconnect"), {
          timeout: 10_000,
        });
        // The page's re-run reads the query again while its disconnected binding reattaches.
        const reattached = reattach(carried);
        const [again] = await Promise.all([
          bound(candidate, "listNotes"),
          vi.waitFor(() => expect(types(reattached)).toEqual(["ready"]), { timeout: 10_000 }),
        ]);
        fresh = again;
        const producer = querySnapshotProducerForHost(host, key as never)!;
        expect(producer.lookup(carried.handle)).toBeDefined();
        expect(producer.lookup(fresh.handle)).toBeDefined();
        // The page keeps the fresh binding and drops the carried one's stream.
        for (const stream of carried.streams) stream.attachment.dispose();
        await vi.waitFor(() => expect(producer.lookup(carried.handle)).toBeUndefined(), {
          timeout: 10_000,
        });
        expect(producer.lookup(fresh.handle)).toBeDefined();
      } finally {
        for (const stream of [...carried.streams, ...(fresh?.streams ?? [])])
          stream.attachment.dispose();
        await host.abortPreview("r1");
      }
    }, 120_000);

    it("a host restart drops every binding with no frame; its handle attaches to the next host as none", async () => {
      const list = await bound(saved, "listNotes");
      try {
        await restart();
        // The stream ended with its response, not a fence: the page reads again from the next host.
        expect(types(list.stream)).not.toContain("close");
        const again = reattach(list);
        await vi.waitFor(() => expect(types(again)).toEqual(["failure"]), { timeout: 10_000 });
      } finally {
        for (const stream of list.streams) stream.attachment.dispose();
      }
    }, 300_000);

    const disposeAll = (...bindings: (Awaited<ReturnType<typeof bound>> | undefined)[]) => {
      for (const binding of bindings)
        for (const stream of binding?.streams ?? []) stream.attachment.dispose();
    };

    it.each([
      ["an edit to its body, its tables unchanged", "body"],
      ["an edit to a declaration it reaches", "reached"],
      ["a changed result contract", "contract"],
    ] as const)(
      "%s fences as `query`; a query the edit does not reach is carried",
      async (_case, name) => {
        const list = await bound(saved, "listNotes");
        const count = await bound(saved, "noteCount");
        try {
          await applyCandidate(`q-${name}`, edited[name].artifact, edited[name].image);
          await vi.waitFor(
            () => {
              expect(types(list.stream)).toEqual(["ready", "close"]);
              expect(types(count.stream)).toEqual(["ready", "disconnect"]);
            },
            { timeout: 10_000 },
          );
          expect(decided()).toEqual({ carried: 1, "fenced.query": 1 });
        } finally {
          disposeAll(list, count);
          await host.abortPreview(`q-${name}`);
        }
      },
      120_000,
    );

    it("an access rule alone on a table it read fences as `entity`; a binding on another table is carried", async () => {
      const list = await bound(saved, "listNotes");
      const tasks = await bound(saved, "taskCount");
      try {
        await applyCandidate("a1", edited.access.artifact, edited.access.image);
        await vi.waitFor(
          () => {
            expect(types(list.stream)).toEqual(["ready", "close"]);
            expect(types(tasks.stream)).toEqual(["ready", "disconnect"]);
          },
          { timeout: 10_000 },
        );
        expect(decided()).toEqual({ carried: 1, "fenced.entity": 1 });
      } finally {
        disposeAll(list, tasks);
        await host.abortPreview("a1");
      }
    }, 120_000);

    it("a field rename presents its table through a view: a binding reading it is fenced as `view` at the apply, and one minted on the key at the abort", async () => {
      const count = await bound(saved, "noteCount");
      const tasks = await bound(saved, "taskCount");
      let onKey: Awaited<ReturnType<typeof bound>> | undefined;
      try {
        await applyCandidate("v1", edited.rename.artifact, edited.rename.image, {
          renames: [{ kind: "field", entity: noteEntity(), from: "body", to: "text" }],
          rowRules: [],
        });
        await vi.waitFor(
          () => {
            expect(types(count.stream)).toEqual(["ready", "close"]);
            expect(types(tasks.stream)).toEqual(["ready", "disconnect"]);
          },
          { timeout: 10_000 },
        );
        expect(decided()).toEqual({ carried: 1, "fenced.view": 1 });
        onKey = await bound(edited.rename.artifact, "noteCount");
        decisions.clear();
        await expect(host.abortPreview("v1")).resolves.toEqual({ kind: "aborted" });
        await vi.waitFor(() => expect(types(onKey!.stream)).toEqual(["ready", "close"]), {
          timeout: 10_000,
        });
        // `taskCount`'s carried binding goes back with no stream.
        expect(decided()).toEqual({ carried: 1, "fenced.view": 1 });
      } finally {
        disposeAll(count, tasks, onKey);
        await host.abortPreview("v1");
      }
    }, 120_000);

    it("an unknown read dependency is fenced as `unknown` by a preview that adds a collection; a binding on known tables is carried", async () => {
      const raw = await bound(saved, "noteCount");
      const list = await bound(saved, "listNotes");
      try {
        // SQLite serves no `drizzle`, so no query here reads a raw statement's unknown tables.
        unknownQueryBindingDependencyForHost(host, savedImage.releaseImageId, raw.handle);
        await applyCandidate("u1", labelled, labelledImage);
        await vi.waitFor(
          () => {
            expect(types(raw.stream)).toEqual(["ready", "close"]);
            expect(types(list.stream)).toEqual(["ready", "disconnect"]);
          },
          { timeout: 10_000 },
        );
        expect(decided()).toEqual({ carried: 1, "fenced.unknown": 1 });
      } finally {
        disposeAll(raw, list);
        await host.abortPreview("u1");
      }
    }, 120_000);

    // A nameless top-level statement is not in any operation's version, so a binding whose query
    // reads the state it writes is safe to carry only because no in-place update takes the edit.
    it("an edit to a nameless statement that writes state a query reads is held: nothing switches, so nothing is carried", async () => {
      const count = await bound(saved, "noteTotal");
      try {
        await expect(
          applyCandidate("n1", edited.nameless.artifact, edited.nameless.image),
        ).rejects.toMatchObject({
          name: "ServerPreviewHeld",
          reason: "module-statement-changed",
        });
        expect(host.appliedPreviewEpoch()).toBeUndefined();
        expect(decided()).toEqual({});
        expect(types(count.stream)).toEqual(["ready"]);
        expect(
          querySnapshotProducerForHost(host, savedImage.releaseImageId)!.lookup(count.handle),
        ).toBeDefined();
      } finally {
        disposeAll(count);
        await host.abortPreview("n1");
      }
    }, 120_000);

    it("an environment apply ends the preview: its bindings are carried back to the saved image and each reads again at its attach", async () => {
      const list = await bound(saved, "listNotes");
      const carried = await bound(saved, "noteCount");
      let carriedOnKey: ReturnType<typeof attach> | undefined;
      try {
        await applyCandidate("env1", labelled, labelledImage);
        await vi.waitFor(() => expect(types(carried.stream)).toEqual(["ready", "disconnect"]), {
          timeout: 10_000,
        });
        carriedOnKey = reattach(carried);
        await vi.waitFor(() => expect(types(carriedOnKey!)).toEqual(["ready"]), {
          timeout: 10_000,
        });
        const listOnKey = reattach(list);
        await vi.waitFor(() => expect(types(listOnKey)).toEqual(["ready"]), { timeout: 10_000 });
        decisions.clear();
        await expect(
          host.applyEnvironment({
            changes: [["KARST_HOST_ENV_APPLY", "value"]],
            names: ["KARST_HOST_ENV_APPLY"],
          }),
        ).resolves.toMatchObject({ outcome: expect.any(String) });
        expect(host.appliedPreviewEpoch()).toBeUndefined();
        // The preview ended before the new values served, on the same instance; the apply then
        // marked every binding of the host dirty.
        await vi.waitFor(
          () => {
            for (const stream of [carriedOnKey!, listOnKey])
              expect(types(stream)).toEqual(["ready", "disconnect"]);
          },
          { timeout: 10_000 },
        );
        expect(decided()).toEqual({ carried: 2 });
        for (const binding of [carried, list]) {
          const back = reattach(binding);
          await vi.waitFor(() => expect(types(back)).toEqual(["refresh"]), { timeout: 10_000 });
        }
      } finally {
        disposeAll(list, carried);
        await host.abortPreview("env1");
      }
    }, 120_000);

    // A release advances the anonymous session incarnation requests present; in the flip's turn a
    // binding its successor answers the same moves there under the new incarnation.
    it("a client-only release carries every binding: its stream gets `disconnect`, the same handle attaches under the new incarnation with the value a fresh read answers, and writes before and after the reattach each reach it once", async () => {
      const list = await bound(saved, "listNotes");
      const count = await bound(saved, "noteCount");
      try {
        const before = host.anonymousSessionIncarnation()!;
        const { activation } = await save(edited.client.artifact, edited.client.image);
        await activation;
        const next = edited.client.image.releaseImageId;
        for (const binding of [list, count])
          await vi.waitFor(() => expect(types(binding.stream)).toEqual(["ready", "disconnect"]), {
            timeout: 10_000,
          });
        expect(decided()).toEqual({ carried: 2 });
        const after = host.anonymousSessionIncarnation()!;
        expect(after).toEqual({ ...before, incarnation: before.incarnation + 1 });
        for (const binding of [list, count]) {
          expect(
            querySnapshotProducerForHost(host, savedImage.releaseImageId)?.lookup(binding.handle),
          ).toBeUndefined();
          expect(
            querySnapshotProducerForHost(host, next)!.lookup(binding.handle)?.identity,
          ).toMatchObject({ releaseImageId: next, sessionIncarnation: after.incarnation });
        }
        // Warm = cold: the carried value is what the new image answers a fresh read.
        expect(await valueOf(await read(referenceOf(edited.client.artifact, "listNotes")))).toBe(
          list.value,
        );
        expect(await valueOf(await read(referenceOf(edited.client.artifact, "noteCount")))).toBe(
          count.value,
        );

        // Committed after the flip and before the page attaches again.
        const between = await writeNote(next);
        const listAgain = reattach(list);
        const countAgain = reattach(count);
        await vi.waitFor(
          () => {
            expect(types(listAgain)).toEqual(["refresh"]);
            expect(types(countAgain)).toEqual(["refresh"]);
          },
          { timeout: 10_000 },
        );
        expect(dirtyAt(next, list.handle)).toBe(between);
        // Another session's write after the reattach: once on each stream.
        const later = await writeNote(next);
        await vi.waitFor(
          () => {
            expect(dirtyAt(next, list.handle)).toBe(later);
            expect(types(listAgain)).toEqual(["refresh", "refresh"]);
            expect(types(countAgain)).toEqual(["refresh", "refresh"]);
          },
          { timeout: 10_000 },
        );
      } finally {
        disposeAll(list, count);
      }
    }, 120_000);

    // Each edit changes what `listNotes`, or for the nameless statement `noteTotal`, answers, or
    // what the release's execution identity can show unchanged.
    it.each([
      ["an edit to its body", "body", "listNotes", { "fenced.query": 1 }],
      ["an edit to a declaration it reaches", "reached", "listNotes", { "fenced.query": 1 }],
      [
        "a nameless statement's edit, which no in-place update takes",
        "nameless",
        "noteTotal",
        { "fenced.execution": 1 },
      ],
      ["an access rule alone on its table", "accessAlone", "listNotes", { "fenced.execution": 1 }],
      ["a new collection", "labelled", "listNotes", { "fenced.execution": 1 }],
    ] as const)(
      "a release of %s fences it",
      async (_case, name, exportName, expected) => {
        const list = await bound(saved, exportName);
        try {
          const { artifact, image } =
            name === "labelled" ? { artifact: labelled, image: labelledImage } : edited[name];
          // An access rule's shape commit writes a `shape` fact on `note`: a recovery poll before
          // the flip fences the binding as `shape` first. Without it the flip alone decides.
          const { activation } = await save(
            artifact,
            image,
            name === "accessAlone" ? { commitShape: false } : {},
          );
          await activation;
          await vi.waitFor(() => expect(types(list.stream)).toEqual(["ready", "close"]), {
            timeout: 10_000,
          });
          expect(decided()).toEqual(expected);
          // Fenced: the handle attaches nowhere.
          const again = reattach(list);
          await vi.waitFor(() => expect(types(again)).toEqual(["failure"]), { timeout: 10_000 });
        } finally {
          disposeAll(list);
        }
      },
      120_000,
    );

    it.each([
      ["an ESM server module's body", () => edited.esmBody],
      ["the server packages it links", () => packaged],
    ] as const)(
      "a release that changes %s changes the execution image and fences every binding",
      async (_case, next) => {
        // The saved image with the ESM module beside it first: a binding of the image the edit
        // releases over.
        // Neither changes the saved shape: no shape commit, so two saves run in one case.
        await (
          await save(edited.esm.artifact, edited.esm.image, { commitShape: false })
        ).activation;
        const list = await bound(edited.esm.artifact, "listNotes");
        try {
          decisions.clear();
          const { activation } = await save(next().artifact, next().image, { commitShape: false });
          await activation;
          await vi.waitFor(() => expect(types(list.stream)).toEqual(["ready", "close"]), {
            timeout: 10_000,
          });
          expect(decided()).toEqual({ "fenced.execution": 1 });
        } finally {
          disposeAll(list);
        }
      },
      120_000,
    );

    // A query version covers only the declarations its source reaches, and code it does not reach
    // can change its answer through state an in-place update keeps: `primeHelper` stores `helper`
    // in the module cell `box`, `primeHeld` on the function `holder` through `Reflect`, the action
    // `stashOnTable` the table module's `tableHelper` on the `note` table object; `stashedNotes`,
    // `heldNotes` and `tableNotes` call what it holds, which after the helper's edit runs its new
    // body: `[]h1` before, `[]h2` after.
    const HOLDERS = [
      ["a module cell", "helper", "primeHelper", "stashedNotes"],
      ["a function written through `Reflect`", "helper", "primeHeld", "heldNotes"],
      ["a table object an action writes", "tableHelper", "stashOnTable", "tableNotes"],
    ] as const;
    /**
     * Bindings of `reader` and `listNotes`, with `reader` answering through its holder, on the
     * saved image, or for the table holder on the saved image with its module beside it, saved
     * first (with its shape committed when a preview will apply over it). `primed`: the primer
     * query's binding, which reaches `helper` itself.
     */
    const holding = async (
      how: "apply" | "release",
      edit: EditName,
      primer: string | undefined,
      reader: string,
    ) => {
      let base = saved;
      let basis: ServerHostPreviewBindingV1["basis"] | undefined;
      if (edit === "tableHelper") {
        const { artifact, image } = edited.tableSaved;
        await (
          await save(artifact, image, how === "apply" ? {} : { commitShape: false })
        ).activation;
        base = artifact;
        basis = { recordId: artifact.serverRecordId!, releaseImageId: image.releaseImageId };
      }
      const primed =
        primer === "primeHelper" || primer === "primeHeld" ? await bound(base, primer) : undefined;
      if (primer === "stashOnTable")
        expect((await callOperation(base, primer, [])).status).toBe(200);
      const stashed = await bound(base, reader);
      const list = await bound(base, "listNotes");
      if (primer !== undefined) expect(stashed.value).toMatch(/h1$/u);
      return {
        base,
        basis,
        primed,
        stashed,
        list,
        all: [stashed, list, ...(primed ? [primed] : [])],
      };
    };

    // A release of other interpreted server code fences every binding: none was read under its
    // record. A primer query that reaches `helper` reports `query`, which is checked first.
    it.each([
      ...HOLDERS,
      ["no holder: an unrelated server function", "unrelated", undefined, "noteTotal"],
    ] as const)(
      "at the release of server code a query calls through %s, every binding fences as `server-code`, and the read after it answers a fresh read",
      async (_store, edit, primer, reader) => {
        const { primed, stashed, all } = await holding("release", edit, primer, reader);
        try {
          decisions.clear();
          await (
            await save(edited[edit].artifact, edited[edit].image)
          ).activation;
          await vi.waitFor(
            () => {
              for (const binding of all) expect(types(binding.stream)).toEqual(["ready", "close"]);
            },
            { timeout: 10_000 },
          );
          expect(decided()).toEqual({
            ...(primed === undefined ? {} : { "fenced.query": 1 }),
            "fenced.server-code": 2,
          });
          // What the page reads after the fence: a fresh read, not the value a carry would keep.
          const fresh = await valueOf(await read(referenceOf(edited[edit].artifact, reader)));
          expect(fresh).toBe(
            primer === undefined ? stashed.value : String(stashed.value).replace(/h1$/u, "h2"),
          );
        } finally {
          disposeAll(...all);
        }
      },
      120_000,
    );

    // The accepted preview limit: a preview's apply compares query versions, not server records,
    // so a binding whose answer the edit changes only through a holder is carried with its
    // pre-edit answer while the preview's code answers another. The save that commits the preview,
    // or the preview's end, fences it (below); the next step's replacement keeps it. A fix changes
    // this case.
    it.each(HOLDERS)(
      "at the apply of an edit to a function a query calls through %s, that query is carried and holds its pre-edit answer until the save",
      async (_store, edit, primer, reader) => {
        const { basis, primed, stashed, list, all } = await holding("apply", edit, primer, reader);
        try {
          decisions.clear();
          await applyCandidate(
            "limit",
            edited[edit].artifact,
            edited[edit].image,
            undefined,
            basis,
          );
          await vi.waitFor(
            () => {
              for (const binding of [stashed, list])
                expect(types(binding.stream)).toEqual(["ready", "disconnect"]);
              if (primed !== undefined) expect(types(primed.stream)).toEqual(["ready", "close"]);
            },
            { timeout: 10_000 },
          );
          expect(decided()).toEqual({
            carried: 2,
            ...(primed === undefined ? {} : { "fenced.query": 1 }),
          });
          const again = reattach(stashed);
          await vi.waitFor(() => expect(types(again)).toEqual(["ready"]), { timeout: 10_000 });
          // The page keeps `[]h1`; the preview's code answers `[]h2`.
          expect(stashed.value).toMatch(/h1$/u);
          expect(await valueOf(await read(referenceOf(edited[edit].artifact, reader)))).toBe(
            String(stashed.value).replace(/h1$/u, "h2"),
          );
        } finally {
          disposeAll(...all);
          await host.abortPreview("limit");
        }
      },
      120_000,
    );

    // The save that commits the preview runs the preview's record, so the key and the release
    // agree; what decides is the record a binding's answer was read under. A binding carried into
    // the preview from the saved image holds an answer the saved code computed, so it fences; one
    // minted under the preview is carried.
    it.each(HOLDERS)(
      "at a save that commits an edit to a function a query calls through %s, a binding carried into the preview fences as `server-code` and the read after it answers a fresh read; one minted under the preview is carried",
      async (_store, edit, primer, reader) => {
        const { basis, stashed, list, all } = await holding("apply", edit, primer, reader);
        let onKey: Awaited<ReturnType<typeof bound>> | undefined;
        try {
          await applyCandidate(
            "commit",
            edited[edit].artifact,
            edited[edit].image,
            undefined,
            basis,
          );
          for (const binding of [stashed, list])
            await vi.waitFor(() => expect(types(binding.stream).at(-1)).toBe("disconnect"), {
              timeout: 10_000,
            });
          const stashedOnKey = reattach(stashed);
          const listOnKey = reattach(list);
          await vi.waitFor(
            () => {
              expect(types(stashedOnKey)).toEqual(["ready"]);
              expect(types(listOnKey)).toEqual(["ready"]);
            },
            { timeout: 10_000 },
          );
          onKey = await bound(edited[edit].artifact, "listNotes");
          decisions.clear();
          const { activation } = await save(edited[edit].artifact, edited[edit].image, {
            commitShape: false,
          });
          await expect(activation).resolves.toMatchObject({ execution: { kind: "updated" } });
          await vi.waitFor(
            () => {
              expect(types(stashedOnKey)).toEqual(["ready", "close"]);
              expect(types(listOnKey)).toEqual(["ready", "close"]);
              expect(types(onKey!.stream).at(-1)).toBe("disconnect");
            },
            { timeout: 10_000 },
          );
          expect(decided()).toEqual({ carried: 1, "fenced.server-code": 2 });
          const fresh = await valueOf(await read(referenceOf(edited[edit].artifact, reader)));
          expect(fresh).toBe(String(stashed.value).replace(/h1$/u, "h2"));
        } finally {
          disposeAll(...all, onKey);
          await host.abortPreview("commit");
        }
      },
      120_000,
    );

    // Warm = cold at a preview's end: an answer the preview's code computed fences, so the page's
    // read after it is the saved code's; one the saved code computed, carried into the preview and
    // back, is what a fresh read on the saved image answers. Carried back instead, the binding
    // minted under the preview would attach `ready` on the saved image holding `[]h2`.
    it.each(HOLDERS)(
      "warm = cold at the abort of an edit to a function a query calls through %s: a binding minted under the preview fences as `server-code` and the read after it answers a fresh read on the saved image; one carried into the preview is carried back and attaches `ready` with that value",
      async (_store, edit, primer, reader) => {
        const { base, basis, stashed, list, all } = await holding("apply", edit, primer, reader);
        let onKey: Awaited<ReturnType<typeof bound>> | undefined;
        try {
          const key = await applyCandidate(
            "w1",
            edited[edit].artifact,
            edited[edit].image,
            undefined,
            basis,
          );
          for (const binding of [stashed, list])
            await vi.waitFor(() => expect(types(binding.stream).at(-1)).toBe("disconnect"), {
              timeout: 10_000,
            });
          const stashedOnKey = reattach(stashed);
          await vi.waitFor(() => expect(types(stashedOnKey)).toEqual(["ready"]), {
            timeout: 10_000,
          });
          onKey = await bound(edited[edit].artifact, reader);
          expect(onKey.value).toBe(String(stashed.value).replace(/h1$/u, "h2"));
          decisions.clear();
          await expect(host.abortPreview("w1")).resolves.toEqual({ kind: "aborted" });
          await vi.waitFor(
            () => {
              expect(types(onKey!.stream)).toEqual(["ready", "close"]);
              expect(types(stashedOnKey)).toEqual(["ready", "disconnect"]);
            },
            { timeout: 10_000 },
          );
          // `listNotes` went to the key with no stream there and comes back the same way.
          expect(decided()).toEqual({ carried: 2, "fenced.server-code": 1 });
          // The old responses ended on the frames: the key's pin is gone with no client action.
          await vi.waitFor(
            () => expect(imageTableKeysForHost(host).provisionalImages).toEqual([]),
            { timeout: 10_000 },
          );
          expect(querySnapshotProducerForHost(host, key as never)).toBeUndefined();
          const fresh = await valueOf(await read(referenceOf(base, reader)));
          expect(fresh).toBe(stashed.value);
          const back = reattach(stashed);
          await vi.waitFor(() => expect(types(back)).toEqual(["ready"]), { timeout: 10_000 });
          // The fenced handle attaches nowhere: the page reads again.
          const gone = reattach(onKey);
          await vi.waitFor(() => expect(types(gone)).toEqual(["failure"]), { timeout: 10_000 });
        } finally {
          disposeAll(...all, onKey);
          await host.abortPreview("w1");
        }
      },
      120_000,
    );

    // One streamed preview step replaced by the next compares no records: the next candidate's
    // apply takes every binding on, as at a preview's apply.
    it("a preview step replaced by the next carries every binding, one minted under the replaced step too", async () => {
      const list = await bound(saved, "listNotes");
      let onKey: Awaited<ReturnType<typeof bound>> | undefined;
      try {
        const first = await applyCandidate("p2", edited.unrelated.artifact, edited.unrelated.image);
        await vi.waitFor(() => expect(types(list.stream)).toEqual(["ready", "disconnect"]), {
          timeout: 10_000,
        });
        const listOnKey = reattach(list);
        await vi.waitFor(() => expect(types(listOnKey)).toEqual(["ready"]), { timeout: 10_000 });
        onKey = await bound(edited.unrelated.artifact, "listNotes");
        decisions.clear();
        const second = await applyCandidate("p2", edited.helper.artifact, edited.helper.image);
        expect(second).not.toBe(first);
        await vi.waitFor(
          () => {
            expect(types(listOnKey)).toEqual(["ready", "disconnect"]);
            expect(types(onKey!.stream)).toEqual(["ready", "disconnect"]);
          },
          { timeout: 10_000 },
        );
        // Each binding moves twice: to the saved image at the replaced step's end, then to the
        // next step's key at its apply.
        expect(decided()).toEqual({ carried: 4 });
        for (const binding of [list, onKey]) {
          expect(
            querySnapshotProducerForHost(host, second as never)!.lookup(binding.handle),
          ).toBeDefined();
          const again = reattach(binding);
          await vi.waitFor(() => expect(types(again)).toEqual(["ready"]), { timeout: 10_000 });
        }
      } finally {
        disposeAll(list, onKey);
        await host.abortPreview("p2");
      }
    }, 120_000);

    it("a binding carried into a preview and back by its abort is still read under the saved record: a UI-only release after it carries it; one minted under the preview was fenced at the abort", async () => {
      const list = await bound(saved, "listNotes");
      let minted: Awaited<ReturnType<typeof bound>> | undefined;
      try {
        await applyCandidate("s1", edited.unrelated.artifact, edited.unrelated.image);
        await vi.waitFor(() => expect(types(list.stream)).toEqual(["ready", "disconnect"]), {
          timeout: 10_000,
        });
        const onKey = reattach(list);
        await vi.waitFor(() => expect(types(onKey)).toEqual(["ready"]), { timeout: 10_000 });
        minted = await bound(edited.unrelated.artifact, "listNotes");
        decisions.clear();
        await expect(host.abortPreview("s1")).resolves.toEqual({ kind: "aborted" });
        await vi.waitFor(
          () => {
            expect(types(onKey)).toEqual(["ready", "disconnect"]);
            expect(types(minted!.stream)).toEqual(["ready", "close"]);
          },
          { timeout: 10_000 },
        );
        expect(decided()).toEqual({ carried: 1, "fenced.server-code": 1 });
        const back = reattach(list);
        await vi.waitFor(() => expect(types(back)).toEqual(["ready"]), { timeout: 10_000 });
        decisions.clear();
        await (
          await save(edited.client.artifact, edited.client.image)
        ).activation;
        await vi.waitFor(() => expect(types(back)).toEqual(["ready", "disconnect"]), {
          timeout: 10_000,
        });
        expect(decided()).toEqual({ carried: 1 });
      } finally {
        disposeAll(list, minted);
        await host.abortPreview("s1");
      }
    }, 120_000);

    it("a carried binding attaches only for the user it read as: another user's page and a signed-out one are refused, its own user's attaches", async () => {
      const list = await bound(saved, "listNotes", "ada");
      try {
        const { activation } = await save(edited.client.artifact, edited.client.image);
        await activation;
        await vi.waitFor(() => expect(types(list.stream)).toEqual(["ready", "disconnect"]), {
          timeout: 10_000,
        });
        expect(decided()).toEqual({ carried: 1 });
        const other = attach(list.handle, "bob");
        const signedOut = attach(list.handle);
        try {
          await vi.waitFor(
            () => {
              expect(types(other)).toEqual(["failure"]);
              expect(types(signedOut)).toEqual(["failure"]);
            },
            { timeout: 10_000 },
          );
        } finally {
          other.attachment.dispose();
          signedOut.attachment.dispose();
        }
        const own = reattach(list, "ada");
        await vi.waitFor(() => expect(types(own)).toEqual(["ready"]), { timeout: 10_000 });
      } finally {
        disposeAll(list);
      }
    }, 120_000);

    // The refresh route pins the image before it reads the body, and mints the request's session
    // under the image it pinned. A release's flip between the two moves the binding on: the
    // request finds no binding on the image it pinned, and the host's other image holds it.
    it("an attach whose body arrives after a release's flip carried its binding answers `close`, for its own user only", async () => {
      const list = await bound(saved, "listNotes");
      const post = (user?: string) => {
        const body = JSON.stringify({ bindings: [list.handle] });
        const sent = httpRequest(`${origin}/_server/query-refresh`, {
          method: "POST",
          headers: {
            origin,
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
            ...userHeaders(user),
          },
        });
        const answer = new Promise<{ status: number; first: string }>((resolve, reject) => {
          sent.on("error", reject);
          sent.on("response", (response) => {
            let text = "";
            response.setEncoding("utf8");
            response.on("data", (chunk: string) => {
              text += chunk;
              if (text.includes("\n")) {
                resolve({ status: response.statusCode!, first: text.split("\n")[0]! });
                response.destroy();
              }
            });
            response.on("end", () =>
              resolve({ status: response.statusCode!, first: text.split("\n")[0]! }),
            );
          });
        });
        // Headers and the body's first byte: the host pins the saved image and waits for the rest.
        sent.write(body.slice(0, 1));
        return { finish: () => sent.end(body.slice(1)), answer };
      };
      const own = post();
      const other = post("bob");
      try {
        await new Promise((resolve) => setTimeout(resolve, 200));
        const { activation } = await save(edited.client.artifact, edited.client.image);
        void activation;
        await vi.waitFor(() => expect(types(list.stream)).toEqual(["ready", "disconnect"]), {
          timeout: 10_000,
        });
        own.finish();
        other.finish();
        const [mine, theirs] = await Promise.all([own.answer, other.answer]);
        expect(mine.status).toBe(200);
        expect(JSON.parse(mine.first)).toEqual({
          index: 0,
          event: { type: "close", generation: 1 },
        });
        // Another user's request could not attach it: refused as for any binding it cannot.
        expect(theirs.status).not.toBe(200);
        await activation;
      } finally {
        disposeAll(list);
      }
    }, 120_000);

    it("a save that commits a preview of an unrelated server function carries a binding minted under the preview to its image under the incarnation its flip advances to, and a write after it reaches it once; one carried into the preview fences as `server-code`", async () => {
      const onSaved = await bound(saved, "listNotes");
      let onKey: Awaited<ReturnType<typeof bound>> | undefined;
      try {
        const key = await applyCandidate("c3", edited.unrelated.artifact, edited.unrelated.image);
        await vi.waitFor(() => expect(types(onSaved.stream)).toEqual(["ready", "disconnect"]), {
          timeout: 10_000,
        });
        const savedOnKey = reattach(onSaved);
        await vi.waitFor(() => expect(types(savedOnKey)).toEqual(["ready"]), { timeout: 10_000 });
        onKey = await bound(edited.unrelated.artifact, "listNotes");
        const before = host.anonymousSessionIncarnation()!;
        decisions.clear();
        const { activation } = await save(edited.unrelated.artifact, edited.unrelated.image, {
          commitShape: false,
        });
        await expect(activation).resolves.toMatchObject({ execution: { kind: "updated" } });
        expect(decided()).toEqual({ carried: 1, "fenced.server-code": 1 });
        const next = edited.unrelated.image.releaseImageId;
        await vi.waitFor(
          () => {
            expect(types(savedOnKey)).toEqual(["ready", "close"]);
            expect(types(onKey!.stream).at(-1)).toBe("disconnect");
          },
          { timeout: 10_000 },
        );
        expect(querySnapshotProducerForHost(host, key as never)?.lookup(onKey.handle)).toBe(
          undefined,
        );
        expect(
          querySnapshotProducerForHost(host, next)!.lookup(onKey.handle)?.identity,
        ).toMatchObject({ releaseImageId: next, sessionIncarnation: before.incarnation + 1 });
        const again = reattach(onKey);
        await vi.waitFor(() => expect(types(again)).toEqual(["ready"]), { timeout: 10_000 });
        // Another session's write after the reattach: once on its stream.
        const written = await writeNote(next);
        await vi.waitFor(
          () => {
            expect(dirtyAt(next, onKey!.handle)).toBe(written);
            expect(types(again)).toEqual(["ready", "refresh"]);
          },
          { timeout: 10_000 },
        );
      } finally {
        disposeAll(onSaved, onKey);
        await host.abortPreview("c3");
      }
    }, 120_000);

    // The candidate adds a field: the save updates the schema in place under another execution
    // image, so nothing read under the preview is carried.
    it("a save that commits the preview fences every binding read under it", async () => {
      const key = await applyCandidate("c2");
      const list = await bound(candidate, "listNotes");
      const tasks = await bound(candidate, "listTasks");
      try {
        decisions.clear();
        const { activation } = await save(candidateSave, candidateSaveImage);
        await expect(activation).resolves.toMatchObject({ execution: { kind: "updated" } });
        expect(decided()).toEqual({ "fenced.execution": 2 });
        await vi.waitFor(
          () => {
            expect(types(list.stream)).toEqual(["ready", "close"]);
            expect(types(tasks.stream)).toEqual(["ready", "close"]);
          },
          { timeout: 10_000 },
        );
        for (const image of [key, savedImage.releaseImageId, candidateSaveImage.releaseImageId])
          for (const binding of [list, tasks])
            expect(
              querySnapshotProducerForHost(host, image as never)?.lookup(binding.handle),
            ).toBeUndefined();
      } finally {
        for (const binding of [list, tasks])
          for (const stream of binding.streams) stream.attachment.dispose();
      }
    }, 120_000);

    it("a saved call to an entry the preview changed waits for the save that commits the preview, then meets a stale reference as after any save", async () => {
      await applyCandidate("c4");
      const sink = observeHeldCalls();
      try {
        let answered = false;
        const changed = read(referenceOf(saved, "listTasks")).then((response) => {
          answered = true;
          return response;
        });
        await vi.waitFor(() => expect(answered || sink.held() > 0).toBe(true), {
          timeout: 10_000,
        });
        expect(answered).toBe(false);
        const { activation } = await save(candidateSave, candidateSaveImage);
        await expect(activation).resolves.toMatchObject({ execution: { kind: "updated" } });
        expect((await changed).status).toBe(403);
        expect(sink.held()).toBe(1);
      } finally {
        sink.restore();
      }
    }, 120_000);
  });

  // The receipt's server-side value is what the page compares to skip, after a release, its reads
  // of queries with no live binding: kept only while the server side answers alike.
  describe("an activation's server-side value", () => {
    const restart = async () => {
      await stopHost();
      await startHost();
    };
    beforeEach(restart, 300_000);
    // The cases after these expect the saved image a fresh host serves.
    afterAll(restart, 300_000);

    /** The saved image's value, then the value of a release of `artifact` over it. */
    const released = async (artifact: VersionArtifact, image: typeof savedImage) => {
      const before = host.currentActivationReceipt()!;
      expect(before.revision).toBe(2);
      const receipt = await (await save(artifact, image, { commitShape: false })).activation!;
      return { before: before.serverSide, after: receipt.serverSide, receipt };
    };

    it("a client-only edit keeps it", async () => {
      expect(edited.client.artifact.serverRecordId).toBe(saved.serverRecordId);
      const { before, after } = await released(edited.client.artifact, edited.client.image);
      expect(after).toBe(before);
    }, 120_000);

    it.each([
      ["an edit to a query's body", "body"],
      ["an edit to a declaration a query reaches", "reached"],
      ["an access rule alone on a table no query's code reaches", "access"],
      ["a nameless statement's edit, whose state a query reads", "nameless"],
    ] as const)(
      "%s gives a new one",
      async (_case, name) => {
        const { before, after } = await released(edited[name].artifact, edited[name].image);
        expect(after).not.toBe(before);
      },
      120_000,
    );

    it("an ESM server module's body edit gives a new one, though the interpreted record stays", async () => {
      await released(edited.esm.artifact, edited.esm.image);
      expect(edited.esmBody.artifact.serverRecordId).toBe(edited.esm.artifact.serverRecordId);
      const { before, after } = await released(edited.esmBody.artifact, edited.esmBody.image);
      expect(after).not.toBe(before);
    }, 120_000);

    it("an access rule alone gives a new one through the execution image, though the record stays", async () => {
      expect(edited.accessAlone.artifact.serverRecordId).toBe(saved.serverRecordId);
      const { before, after, receipt } = await released(
        edited.accessAlone.artifact,
        edited.accessAlone.image,
      );
      expect(receipt.execution).toMatchObject({
        stateReset: { reason: "execution-image-changed" },
      });
      expect(after).not.toBe(before);
    }, 120_000);

    it("admission.effectsAnalysis off alone in an interpreted project gives a new one through the record", async () => {
      const off = await buildInterpreted(SAVED, "preview-requests-saved-effects-off", false);
      expect(off.effectsAnalysis).toBe(false);
      expect(off.serverRecordId).not.toBe(saved.serverRecordId);
      await store.publish(off);
      const { before, after } = await released(off, await store.getImage(TENANT, off.v));
      expect(after).not.toBe(before);
    }, 300_000);

    it("admission.effectsAnalysis off alone gives a new one through the execution image: its route envelopes", async () => {
      // A project with no interpreted server code: no record to tell the two apart.
      const sources = [
        {
          path: "app/main.tsx",
          source: `import { query } from "@solidjs/router";
import { createMemo, Loading } from "solid-js";
import { stamp } from "./stamp";
const stamped = query(stamp, "stamp");
export function Tasks() { const v = createMemo(() => stamped()); return <p id="rows">{v()}</p>; }
export default function App() { return <main><Loading fallback={<i>wait</i>}><Tasks /></Loading></main>; }`,
        },
        schema(""),
        esm("1"),
      ];
      const on = await buildInterpreted(sources, "preview-requests-effects-on");
      const off = await buildInterpreted(sources, "preview-requests-effects-off", false);
      expect([on.serverRecordId, off.serverRecordId, off.effectsAnalysis]).toEqual([
        undefined,
        undefined,
        false,
      ]);
      for (const artifact of [on, off]) await store.publish(artifact);
      await released(on, await store.getImage(TENANT, on.v));
      const { before, after } = await released(off, await store.getImage(TENANT, off.v));
      expect(after).not.toBe(before);
    }, 300_000);

    it("a server preview applied and aborted gives the next activation a new one, a client-only edit too", async () => {
      const before = host.currentActivationReceipt()!.serverSide;
      // While applied, requests that pin the saved image run on the preview's key.
      await applyCandidate("side1");
      await host.abortPreview("side1");
      expect(host.currentActivationReceipt()!.serverSide).toBe(before);
      const { after } = await released(edited.client.artifact, edited.client.image);
      expect(after).not.toBe(before);
    }, 120_000);

    it("the active image's receipt reused with no activation keeps its value, the one an applied environment renewed too", async () => {
      const before = host.currentActivationReceipt()!;
      expect(host.reusedActivationReceipt()).toBe(before);
      await host.applyEnvironment({ changes: [["PREVIEW_REQUESTS_KEY", "2"]], names: [] });
      const renewed = host.currentActivationReceipt()!;
      expect(renewed.serverSide).not.toBe(before.serverSide);
      expect(host.reusedActivationReceipt()).toBe(renewed);
    }, 120_000);

    it("a new collection gives a new one", async () => {
      const { before, after } = await released(labelled, labelledImage);
      expect(after).not.toBe(before);
    }, 120_000);

    it("an applied environment answers a new one, which the active receipt and the next activation of a client-only edit keep", async () => {
      const before = host.currentActivationReceipt()!;
      const applied = await host.applyEnvironment({
        changes: [["PREVIEW_REQUESTS_KEY", "1"]],
        names: [],
      });
      expect(applied).toMatchObject({
        outcome: expect.stringMatching(/^(in-place|generation)$/),
        serverSide: expect.any(String),
      });
      const renewed = "serverSide" in applied ? applied.serverSide : undefined;
      expect(renewed).not.toBe(before.serverSide);
      // The pages' switch: the receipt the service promotes from holds it at once.
      const receipt = host.currentActivationReceipt()!;
      expect(receipt).toEqual({ ...before, execution: receipt.execution, serverSide: renewed });
      const { after } = await released(edited.client.artifact, edited.client.image);
      expect(after).toBe(renewed);
    }, 120_000);

    it("a fresh execution instance gives a new one, though its record is the saved one", async () => {
      const before = host.currentActivationReceipt()!;
      // A stop and a new host: the same image under a new incarnation.
      await restart();
      const again = host.currentActivationReceipt()!;
      expect(again.releaseImageId).toBe(before.releaseImageId);
      expect(again.execution).not.toEqual(before.execution);
      expect(again.serverSide).not.toBe(before.serverSide);
    }, 300_000);
  });

  describe("the candidate's renames and row rules", () => {
    const apply = (
      epoch: string,
      image: typeof candidateImage,
      artifact: VersionArtifact,
      shape: Parameters<ServerHost["applyPreview"]>[4],
    ) => {
      const issued = issuedServerRecordOf(artifact.serverRecordId!)!;
      return host.applyPreview(
        binding(epoch),
        image,
        {
          id: issued.id,
          record: issued.record,
          units: issuedUnitValuesOf(issued),
        },
        PINS,
        shape,
      );
    };
    const nothingApplied = () => {
      expect(host.appliedPreviewEpoch()).toBeUndefined();
      expect(imageTableKeysForHost(host).provisionalImages).toEqual([]);
    };

    it("reach its database binding, which derives the transition with them as activation would", async () => {
      // A rename naming no saved collection refuses KST_SHAPE_RENAMES_INVALID.
      await expect(
        apply("e-rename", candidateImage, candidate, {
          renames: [{ kind: "entity", from: "Absent", to: "Present" }],
          rowRules: [],
        }),
      ).rejects.toMatchObject({ code: "KST_SHAPE_RENAMES_INVALID" });
      nothingApplied();
      // A set-value the field does not take refuses KST_SHAPE_ROW_RULE_INVALID.
      const entity = scored.entities!.find((row) => "score" in row.fields)!.name;
      await expect(
        apply("e-rule", scoredImage, scored, {
          renames: [],
          rowRules: [{ misfit: `not-null/${entity}/score`, action: "set-value", value: "two" }],
        }),
      ).rejects.toMatchObject({ code: "KST_SHAPE_ROW_RULE_INVALID" });
      nothingApplied();
    }, 60_000);

    it("the applied update's record under other renames or rules replaces it; under the same ones it is current", async () => {
      const none = { renames: [], rowRules: [] };
      // A rule whose misfit the transition lacks is skipped, but it is still another input.
      const other = {
        renames: [],
        rowRules: [{ misfit: "not-null/Absent/field", action: "delete-rows" as const }],
      };
      const first = await apply("e-same", candidateImage, candidate, none);
      try {
        expect(first).toMatchObject({ key: expect.any(String) });
        await expect(apply("e-same", candidateImage, candidate, none)).resolves.toBeUndefined();
        const second = await apply("e-same", candidateImage, candidate, other);
        expect(second).toMatchObject({ key: expect.any(String) });
        expect((second as { key: string }).key).not.toBe((first as { key: string }).key);
        expect(host.appliedPreviewEpoch()).toBe("e-same");
      } finally {
        await host.abortPreview("e-same");
      }
    }, 60_000);
  });

  it("a saved id of an unchanged entry runs on the provisional image; a saved id of a body-changed entry waits for the preview's abort and runs the saved body", async () => {
    // As a page that left the preview before the server's abort: it runs the saved code.
    const savedList = await valueOf(await read(referenceOf(saved, "listTasks")));
    await applyCandidate("e2");
    const sink = observeHeldCalls();
    let aborted = false;
    try {
      expect(await valueOf(await read(referenceOf(saved, "taskCount")))).toBe(1);
      // An id neither image admits stays unknown to the perimeter.
      const unknown = await read(`sha256:${"0".repeat(64)}`);
      expect(unknown.status).toBe(403);
      // Its reference id hashes the callable's version; only the candidate's is admitted.
      refusals.length = 0;
      let answered = false;
      const changed = read(referenceOf(saved, "listTasks")).then((response) => {
        answered = true;
        return response;
      });
      await vi.waitFor(() => expect(answered || sink.held() > 0).toBe(true), { timeout: 10_000 });
      expect(answered).toBe(false);
      await host.abortPreview("e2");
      aborted = true;
      expect(await valueOf(await changed)).toBe(savedList);
      expect(sink.held()).toBe(1);
      // The perimeter records it served under the saved image.
      expect(refusals).toEqual([expect.objectContaining({ v: saved.v })]);
    } finally {
      sink.restore();
      if (!aborted) await host.abortPreview("e2");
    }
  }, 120_000);

  it("a saved call the preview lacks waits on across a same-epoch replacement that lacks it too, and runs the saved body after the abort", async () => {
    const savedList = await valueOf(await read(referenceOf(saved, "listTasks")));
    const first = await applyCandidate("e2r");
    const sink = observeHeldCalls();
    let aborted = false;
    try {
      let answered = false;
      const changed = read(referenceOf(saved, "listTasks")).then((response) => {
        answered = true;
        return response;
      });
      await vi.waitFor(() => expect(answered || sink.held() > 0).toBe(true), { timeout: 10_000 });
      // Another input of the same candidate replaces the key; the call waits on its successor.
      const second = await applyCandidate("e2r", candidate, candidateImage, {
        renames: [],
        rowRules: [{ misfit: "not-null/Absent/field", action: "delete-rows" }],
      });
      expect(second).not.toBe(first);
      await vi.waitFor(() => expect(answered || sink.held() > 1).toBe(true), { timeout: 10_000 });
      expect(answered).toBe(false);
      await host.abortPreview("e2r");
      aborted = true;
      expect(await valueOf(await changed)).toBe(savedList);
      expect(sink.held()).toBe(2);
    } finally {
      sink.restore();
      if (!aborted) await host.abortPreview("e2r");
    }
  }, 120_000);

  it("a call during a preview runs the provisional entry, and its request record names the preview pin", async () => {
    expect(await callRoute("tag", null)).toEqual({
      status: 200,
      body: { ok: true, value: "saved" },
    });
    await applyCandidate("e3");
    try {
      expect(await callRoute("tag", null)).toEqual({
        status: 200,
        body: { ok: true, value: "candidate" },
      });
    } finally {
      await host.abortPreview("e3");
    }
    const records = (
      await database.query(
        "select v, pin from karst_request_records where route = 'app/load.tsx/tag' order by rowid",
      )
    ).rows.map((row) => ({ v: row.v, pin: JSON.parse(String(row.pin)) as unknown }));
    expect(records).toEqual([
      { v: saved.v, pin: { source: "default" } },
      { v: candidate.v, pin: { source: "preview" } },
    ]);
  }, 120_000);

  it("a page's write under the preview refuses KST_PREVIEW_BLOCKS_DATA_ACCESS and writes nothing", async () => {
    await applyCandidate("e5");
    try {
      const refused = await callOperation(candidate, "addTask", ["second"]);
      expect(refused.status).toBe(400);
      // The page shows the fixed message, which says why and when to retry.
      expect(JSON.parse(refused.body)).toMatchObject({
        code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
        fault: "user",
        message: MSG_DATA_KST_PREVIEW_BLOCKS_DATA_ACCESS,
        repair: { params: { reason: "preview-in-progress", use: "transaction" } },
      });
    } finally {
      await host.abortPreview("e5");
    }
    expect((await database.query("select title from task")).rows).toEqual([{ title: "first" }]);
  }, 120_000);

  it("a page's call marked as the agent's journals so; a replay sends a recorded write again, by bearer only, and its row gets the recorded id", async () => {
    const encoded = encodeTransportTuple(["by the agent"]);
    if (!encoded.ok) throw new Error(encoded.failure.reason);
    const marked = await fetch(
      `${origin}/_server/data/${encodeURIComponent(referenceOf(saved, "addTask"))}`,
      {
        method: "POST",
        headers: {
          origin,
          "content-type": "application/json",
          "x-server-function-format": "8",
          "x-server-function-instance": "server-function:replay-marked",
          [REQUESTER_HEADER]: "agent",
        },
        body: encoded.encoded.slice(encoded.encoded.indexOf("\n") + 1),
      },
    );
    expect(marked.status).toBe(200);
    expect((await callOperation(saved, "addTask", ["by the person"])).status).toBe(200);
    const journal = async () =>
      (
        await database.query(
          `select "invocationId", "callableId", "version", "encodedArgs", "requester", "terminalKind"
             from karst_invocation_journal where "callableId" like '%addTask%' order by rowid`,
        )
      ).rows;
    const by = async (title: string) =>
      (await journal()).find((row) => String(row.encodedArgs).includes(title));
    const agent = await by("by the agent");
    const person = await by("by the person");
    expect([agent?.requester, person?.requester]).toEqual(["agent", "person"]);

    // The person's write, as a replay sends it again under the id the recording gave it.
    const recorded = "inv:0d6f1c3e-5b7a-4c2d-9e8f-1a2b3c4d5e6f";
    const body = JSON.stringify({
      invocationId: recorded,
      callableId: person!.callableId,
      version: person!.version,
      encodedArgs: person!.encodedArgs,
    });
    const send = (headers: Record<string, string>) =>
      fetch(`${origin}${REPLAY_INVOKE_PATH_V1}`, { method: "POST", headers, body });
    // A page holds no bearer: refused before anything runs.
    expect((await send({})).status).toBe(401);
    expect((await send({ authorization: "Bearer not-the-token" })).status).toBe(401);
    const rowsOf = async (id: string) =>
      (await journal()).filter((row) => row.invocationId === id).length;
    expect(await rowsOf(recorded)).toBe(0);
    const bearer = { authorization: `Bearer ${BEARER}`, "content-type": "application/json" };
    const ran = await send(bearer);
    expect(await ran.json()).toEqual({ ok: true, value: { terminalKind: "succeeded" } });
    expect((await journal()).find((row) => row.invocationId === recorded)).toMatchObject({
      requester: "person",
      terminalKind: "succeeded",
    });
    const rows = (await database.query("select id, title from task where title = 'by the person'"))
      .rows;
    expect(rows).toContainEqual({ id: mintRowId(recorded, 0), title: "by the person" });
    // Sent again, it joins the recorded call and writes nothing more.
    expect(await (await send(bearer)).json()).toEqual({
      ok: true,
      value: { terminalKind: "succeeded" },
    });
    expect(await rowsOf(recorded)).toBe(1);
    expect(
      (await database.query("select id from task where title = 'by the person'")).rows,
    ).toHaveLength(2);
    // A callable this image does not serve at that version is refused before acceptance.
    const unknown = await fetch(`${origin}${REPLAY_INVOKE_PATH_V1}`, {
      method: "POST",
      headers: bearer,
      body: JSON.stringify({ ...JSON.parse(body), version: "no-such-version" }),
    });
    expect(await unknown.json()).toEqual({
      ok: true,
      value: { refused: "KST_SERVER_OPERATION_IDENTITY_REFUSED" },
    });
    // The later cases read the task rows as the suite seeded them.
    await database.query("delete from task where title in ('by the agent', 'by the person')");
  }, 120_000);

  // SQLite and PGlite, not `SQL_TEST_ENGINES`: the read snapshot and its idle limit are per-adapter
  // code, and these two are the engines a project's host runs in process.
  describe.each(["sqlite", "pglite"] as const)(
    "a page's server function that only reads, during a preview, on %s",
    (engine) => {
      if (engine === "pglite") {
        const restartOn = (next: typeof hostEngine) => async () => {
          await stopHost();
          hostEngine = next;
          await startHost();
        };
        beforeAll(restartOn("pglite"), 300_000);
        // The cases after these run on SQLite.
        afterAll(restartOn("sqlite"), 300_000);
      }
      /** A Karst table's name on this engine. */
      const karst = (table: string) => (engine === "sqlite" ? `karst_${table}` : `karst.${table}`);
      /** Each journal row in the order this host minted its invocation id (`…:<n>`). */
      const journalRows = async () =>
        (
          await database.query(
            `select "invocationId" as id, "callableId" as callable, "terminalKind" as kind from ${karst("invocation_journal")}`,
          )
        ).rows
          .map((row) => ({
            n: Number(String(row.id).replace(/^.*:/u, "")),
            callable: String(row.callable).replace(/^.*#/u, ""),
            kind: row.kind,
          }))
          // The rows this suite's host minted (`inv:<n>`), not a replay's recorded `inv:<uuid>`.
          .filter((row) => Number.isFinite(row.n))
          .sort((a, b) => a.n - b.n);
      /** The journal rows minted after `after`, by callable. */
      const journalSince = async (after: number) =>
        (await journalRows())
          .filter((row) => row.n > after)
          .map(({ callable, kind }) => ({ callable, kind }));
      const lastRow = async () => Math.max(0, ...(await journalRows()).map((row) => row.n));
      const answerOf = (answer: { readonly status: number; readonly body: string }) => {
        expect(answer.status, answer.body).toBe(200);
        return answer.body;
      };
      const ROWS = [{ title: "first", done: false }];
      const operationRecords = async () =>
        Number(
          (
            await database.query(
              `select count(*) as n from ${karst("request_records")} where route = '[server-operation]'`,
            )
          ).rows[0]!.n,
        );

      it("reads the candidate's new collection and field through the views and settles succeeded, in both commit modes and in an authored transaction; a write still refuses", async () => {
        await applyCandidate("r1", reads, readsImage);
        const after = await lastRow();
        const records = await operationRecords();
        try {
          expect(answerOf(await callOperation(reads, "board", []))).toContain(
            JSON.stringify(JSON.stringify({ labels: [], tasks: ROWS })),
          );
          expect(answerOf(await callOperation(reads, "boardNow", []))).toContain(
            JSON.stringify(JSON.stringify(ROWS)),
          );
          expect(answerOf(await callOperation(reads, "grouped", []))).toContain(
            JSON.stringify(JSON.stringify(ROWS)),
          );
          const refused = await callOperation(reads, "addLabel", ["x"]);
          expect(JSON.parse(refused.body)).toMatchObject({
            code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
            repair: { params: { reason: "preview-in-progress", use: "transaction" } },
          });
        } finally {
          await host.abortPreview("r1");
        }
        expect(await journalSince(after)).toEqual([
          { callable: expect.stringContaining("board"), kind: "succeeded" },
          { callable: expect.stringContaining("boardNow"), kind: "succeeded" },
          { callable: expect.stringContaining("grouped"), kind: "succeeded" },
          { callable: expect.stringContaining("addLabel"), kind: "rejected" },
        ]);
        // A preview read writes no request record, as a query writes none; nothing reached the
        // saved tables.
        expect(await operationRecords()).toBe(records);
        expect((await database.query("select title from task")).rows).toEqual([{ title: "first" }]);
      }, 120_000);

      it("a read whose transaction idles past its limit refuses KST_PREVIEW_BLOCKS_DATA_ACCESS read, not a system fault", async () => {
        await applyCandidate("r2", reads, readsImage);
        const after = await lastRow();
        idleAfterRead = 1_500;
        try {
          for (const name of ["board", "boardNow"]) {
            const refused = await callOperation(reads, name, []);
            expect(JSON.parse(refused.body)).toMatchObject({
              code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
              fault: "user",
              repair: { params: { reason: "preview-in-progress", use: "read" } },
            });
          }
        } finally {
          idleAfterRead = undefined;
          await host.abortPreview("r2");
        }
        expect((await journalSince(after)).map((row) => row.kind)).toEqual([
          "rejected",
          "rejected",
        ]);
      }, 120_000);

      it("under admission.effectsAnalysis: false the same function refuses KST_PREVIEW_BLOCKS_DATA_ACCESS before its transaction begins", async () => {
        await applyCandidate("r3", readsOff, readsOffImage);
        try {
          const refused = await callOperation(readsOff, "board", []);
          expect(JSON.parse(refused.body)).toMatchObject({
            code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
            repair: { params: { reason: "preview-in-progress", use: "transaction" } },
          });
        } finally {
          await host.abortPreview("r3");
        }
      }, 120_000);

      it("Storage.metadata reads the ledger in the read snapshot: an object stored before the preview, one stored during it, and none", async () => {
        // Another session's upload, as the upload lane leaves it.
        const stored = async (digit: string, size: number) => {
          const hash = `sha256-${digit.repeat(64)}`;
          await database.exec(
            `insert into ${karst("storage_object")} (hash, "sizeBytes", "contentType", state, "createdAt") values ('${hash}', ${String(size)}, 'image/png', 'pending', '2026-11-21T00:00:00.000Z')`,
          );
          return hash;
        };
        const metadata = (size: number) =>
          JSON.stringify(JSON.stringify({ size, contentType: "image/png", state: "pending" }));
        const before = await stored("b", 12);
        await applyCandidate("r4", reads, readsImage);
        const after = await lastRow();
        try {
          // On the provisional key only the snapshot path reads storage; any other refuses KST_PREVIEW_BLOCKS_DATA_ACCESS.
          expect(answerOf(await callOperation(reads, "info", [before]))).toContain(metadata(12));
          expect(answerOf(await callOperation(reads, "info", [await stored("c", 34)]))).toContain(
            metadata(34),
          );
          const missing = await callOperation(reads, "info", [`sha256-${"d".repeat(64)}`]);
          expect(JSON.parse(missing.body)).toMatchObject({
            code: "KST_STORAGE_ACCESS_DENIED",
            fault: "user",
            repair: { params: { reason: "not-found" } },
          });
        } finally {
          await host.abortPreview("r4");
        }
        expect((await journalSince(after)).map((row) => row.kind)).toEqual([
          "succeeded",
          "succeeded",
          "rejected",
        ]);
      }, 120_000);
    },
  );

  it("a UI render read of the saved image during a preview reads through the provisional image", async () => {
    const reference = referenceOf(saved, "allTasks");
    // Unchanged body: one id in both images; the candidate's views add `done`.
    expect(referenceOf(candidate, "allTasks")).toBe(reference);
    // The render itself is the executor's; only its read crosses back to the host.
    const bodies: string[] = [];
    vi.spyOn(ModuleExecutor.prototype, "renderUi").mockImplementation(async (_version, request) => {
      const answer = await request.read!({ serverReferenceId: reference, args: [] });
      bodies.push(new TextDecoder().decode(answer.body));
      return { kind: "unmatched" };
    });
    // A bootstrap lease's pin, taken before the apply (the authority's pin maps to the key after).
    const pinned = host.operationServingAuthority().pin();
    expect(pinned.releaseImageId).toBe(savedImage.releaseImageId);
    const render = () =>
      host.uiRenderWorkerPort().render({
        attemptId: `pba1_${"f".repeat(32)}`,
        releaseImageId: pinned.releaseImageId,
        pinned,
        uiPlan: undefined as never,
        url: `${origin}/`,
        session: host.anonymousSessionIncarnation(),
        me: null,
        scope: null,
        hydration: undefined as never,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: undefined as never,
        retainQueryBinding: () => undefined,
      });
    try {
      await applyCandidate("e6");
      try {
        await render();
      } finally {
        await host.abortPreview("e6");
      }
      await render();
    } finally {
      pinned.release();
      vi.restoreAllMocks();
    }
    // The read answers the Solid body: the value itself.
    expect(bodies.map((body) => JSON.parse(body) as unknown)).toEqual([
      "done+id+title",
      "id+title",
    ]);
  }, 120_000);

  it("an issued bootstrap's exact pin reads through the provisional image", async () => {
    const attemptId = `pba1_${"c".repeat(32)}`;
    const reserved = await fetch(`${origin}${UI_BOOTSTRAP_PATHS_V1.reserve}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${BEARER}` },
      body: JSON.stringify({ revision: 1, kind: "reserve", attemptId, versionId: saved.v }),
    });
    expect(await reserved.json()).toMatchObject({
      kind: "reserved",
      releaseImageId: savedImage.releaseImageId,
    });
    await applyCandidate("e4");
    try {
      const response = await fetch(
        `${origin}/_server/data/${encodeURIComponent(referenceOf(candidate, "listTasks"))}?args=${encodeURIComponent("[]")}`,
        { headers: { [UI_BOOTSTRAP_ATTEMPT_HEADER]: attemptId } },
      );
      expect(await valueOf(response)).toBe(JSON.stringify([{ title: "first", done: false }]));
    } finally {
      await host.abortPreview("e4");
    }
  }, 120_000);

  // Each case starts its own host and database: its save moves the served image.
  describe("a preview's read whose snapshot opens after a save's activation (BUGS #1479)", () => {
    let previewEnds: [string, string][] = [];
    beforeEach(async () => {
      await stopHost();
      await startHost();
      previewEnds = [];
      host.onPreviewEnded((epoch, reason) => previewEnds.push([epoch, reason]));
    }, 300_000);

    /**
     * Apply `preview` over the saved image, then start a read of its `listTasks` that holds its
     * pin of the key and waits before it invokes the query until `release`.
     */
    const heldRead = async (
      epoch: string,
      preview: VersionArtifact,
      previewImage: typeof savedImage,
    ) => {
      const issued = issuedServerRecordOf(preview.serverRecordId!)!;
      const applied = await host.applyPreview(
        binding(epoch),
        previewImage,
        {
          id: issued.id,
          record: issued.record,
          units: issuedUnitValuesOf(issued),
        },
        PINS,
      );
      expect(applied).toMatchObject({ key: expect.any(String) });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let reached!: () => void;
      const pinned = new Promise<void>((resolve) => (reached = resolve));
      beforeInvoke = async () => {
        reached();
        await gate;
      };
      const before = invocations;
      answers.length = 0;
      const response = read(referenceOf(preview, "listTasks"));
      await pinned;
      return { response, release, invocations: () => invocations - before };
    };

    const expectRefused = async (response: Response) =>
      expect(JSON.parse(await response.text())).toMatchObject({
        code: "KST_SHAPE_CHANGED_DURING_WRITE",
        fault: "system",
      });
    const ROWS = JSON.stringify([{ title: "first", done: false }]);
    /** The read's first answer is the preview transaction's refusal. */
    const refusedOnKey = () =>
      vi.waitFor(
        () =>
          expect(answers.map((answer) => answer.code)).toEqual(["KST_SHAPE_CHANGED_DURING_WRITE"]),
        {
          timeout: 10_000,
        },
      );

    it("an equal save that commits the preview first: the read answers the rows under the saved image", async () => {
      // Its own declarations, equal in content to the preview's.
      expect(candidateSave.entities).not.toBe(candidate.entities);
      expect(candidateSave.entities).toEqual(candidate.entities);
      const held = await heldRead("e7", candidate, candidateImage);
      // The save commits the preview (an in-place update) with no previewEnded.
      const { activation } = await save(candidateSave, candidateSaveImage);
      await expect(activation).resolves.toMatchObject({ execution: { kind: "updated" } });
      expect(host.appliedPreviewEpoch()).toBeUndefined();
      expect(previewEnds).toEqual([]);
      held.release();
      const response = await held.response;
      expect(await valueOf(response)).toBe(ROWS);
      // Refused on the key, then read once more on the saved image, where its binding lives.
      expect(answers.map((answer) => answer.code)).toEqual([
        "KST_SHAPE_CHANGED_DURING_WRITE",
        undefined,
      ]);
      expect(held.invocations()).toBe(2);
      const handle = response.headers.get(QUERY_REFRESH_BINDING_HEADER)!;
      expect(
        querySnapshotProducerForHost(host, candidateSaveImage.releaseImageId)!.lookup(handle),
      ).toBeDefined();
      await vi.waitFor(() => expect(imageTableKeysForHost(host).provisionalImages).toEqual([]), {
        timeout: 10_000,
      });
    }, 120_000);

    it("a refusal while the equal save's activation holds its publish waits for it, then answers the rows", async () => {
      const held = await heldRead("e10", candidate, candidateImage);
      let publish!: () => void;
      const { shapeCommitted, activation } = await save(candidateSave, candidateSaveImage, {
        publish: new Promise<void>((resolve) => (publish = resolve)),
      });
      await shapeCommitted;
      held.release();
      await refusedOnKey();
      expect(host.appliedPreviewEpoch()).toBe("e10");
      publish();
      await expect(activation).resolves.toMatchObject({ execution: { kind: "updated" } });
      expect(await valueOf(await held.response)).toBe(ROWS);
      expect(held.invocations()).toBe(2);
    }, 120_000);

    it("a read that arrives while the equal save's activation runs waits for it and reads once, on the saved image: no preview transaction runs beside the shape commit", async () => {
      const issued = issuedServerRecordOf(candidate.serverRecordId!)!;
      await host.applyPreview(
        binding("e12"),
        candidateImage,
        {
          id: issued.id,
          record: issued.record,
          units: issuedUnitValuesOf(issued),
        },
        PINS,
      );
      let publish!: () => void;
      const { shapeCommitted, activation } = await save(candidateSave, candidateSaveImage, {
        publish: new Promise<void>((resolve) => (publish = resolve)),
      });
      const before = invocations;
      answers.length = 0;
      const response = read(referenceOf(candidate, "listTasks"));
      await shapeCommitted;
      // Time for the read to reach the host while the activation holds its publish.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(invocations - before).toBe(0);
      publish();
      await expect(activation).resolves.toMatchObject({ execution: { kind: "updated" } });
      const answered = await response;
      expect(await valueOf(answered)).toBe(ROWS);
      // A read on the key would have answered first, rows or KST_SHAPE_CHANGED_DURING_WRITE.
      expect(answers.map((answer) => answer.code)).toEqual([undefined]);
      expect(invocations - before).toBe(1);
      const handle = answered.headers.get(QUERY_REFRESH_BINDING_HEADER)!;
      expect(
        querySnapshotProducerForHost(host, candidateSaveImage.releaseImageId)!.lookup(handle),
      ).toBeDefined();
    }, 120_000);

    it("a read-only server function called while the equal save's activation runs waits for it and answers on the saved image, not with the preview's refusal", async () => {
      await applyCandidate("e15", reads, readsImage);
      let publish!: () => void;
      const { shapeCommitted, activation } = await save(readsSave, readsSaveImage, {
        publish: new Promise<void>((resolve) => (publish = resolve)),
      });
      const before = invocations;
      answers.length = 0;
      const called = callOperation(reads, "board", []);
      await shapeCommitted;
      // Time for the call to reach the host while the activation holds its publish.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(invocations - before).toBe(0);
      publish();
      await expect(activation).resolves.toMatchObject({ execution: { kind: "updated" } });
      const answered = await called;
      expect(answered.status, answered.body).toBe(200);
      expect(answered.body).toContain(
        JSON.stringify(JSON.stringify({ labels: [], tasks: [{ title: "first", done: false }] })),
      );
      // A call on the key would have refused KST_PREVIEW_BLOCKS_DATA_ACCESS read.
      expect(answers.map((answer) => answer.code)).toEqual([undefined]);
      expect(invocations - before).toBe(1);
    }, 120_000);

    /**
     * Applies {@link READS} as the preview (under `shape` when given), starts a save of `artifact`
     * whose publish waits, and calls the preview's `addLabel` once the save's shape committed. The
     * call waits for the activation; `finish` publishes and answers the call.
     */
    const writeDuringActivation = async (
      epoch: string,
      artifact: VersionArtifact,
      image: typeof savedImage,
      shape?: Parameters<ServerHost["applyPreview"]>[4],
    ) => {
      await applyCandidate(epoch, reads, readsImage, shape);
      let publish!: () => void;
      const { shapeCommitted, activation } = await save(artifact, image, {
        publish: new Promise<void>((resolve) => (publish = resolve)),
      });
      const before = invocations;
      answers.length = 0;
      const called = callOperation(reads, "addLabel", ["x"]);
      await shapeCommitted;
      // Time for the call to reach the host while the activation holds its publish.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(invocations - before).toBe(0);
      return {
        finish: async () => {
          publish();
          await expect(activation).resolves.toMatchObject({ execution: expect.any(Object) });
          return { answered: await called, invocations: invocations - before };
        },
      };
    };
    const labels = async () =>
      (await database.query("select name from label")).rows.map((row) => row.name);

    it("a preview's write called while the equal save's activation runs waits for it and commits on the saved image", async () => {
      const { finish } = await writeDuringActivation("e16", readsSave, readsSaveImage);
      const { answered, invocations: ran } = await finish();
      expect(answered.status, answered.body).toBe(200);
      expect(answers.map((answer) => answer.code)).toEqual([undefined]);
      expect(ran).toBe(1);
      expect(await labels()).toEqual(["x"]);
    }, 120_000);

    it("a preview's write called while another record's save activates still refuses; the saved tables are unchanged", async () => {
      const { finish } = await writeDuringActivation("e17", labelled, labelledImage);
      const { answered, invocations: ran } = await finish();
      expect(previewEnds).toEqual([["e17", "activation"]]);
      // The save ended the preview: its reference names nothing served, as after any save.
      expect(answered.status).not.toBe(200);
      expect(JSON.parse(answered.body)).toMatchObject({
        ok: false,
        code: "KST_ANONYMOUS_REQUEST_REFUSED",
      });
      expect(ran).toBe(0);
      expect(await labels()).toEqual([]);
    }, 120_000);

    it("a preview's write under row rules called while the equal save's activation runs still refuses; the saved tables are unchanged", async () => {
      // A rule whose misfit the transition lacks is skipped, but the save may not share its answers.
      const { finish } = await writeDuringActivation("e18", readsSave, readsSaveImage, {
        renames: [],
        rowRules: [{ misfit: "not-null/Absent/field", action: "delete-rows" }],
      });
      const { answered, invocations: ran } = await finish();
      // The save committed the preview and ended its key, but does not stand in for it: the
      // call's reference names nothing served, as after any save.
      expect(answered.status).not.toBe(200);
      expect(JSON.parse(answered.body)).toMatchObject({
        ok: false,
        code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
        repair: { params: { reason: "unknown-server-reference" } },
      });
      // The invocation service refused it before acceptance.
      expect(ran).toBe(1);
      expect(answers.map((answer) => answer.code)).toEqual([
        "KST_SERVER_OPERATION_IDENTITY_REFUSED",
      ]);
      expect(await labels()).toEqual([]);
    }, 120_000);

    it("a read that waits through an activation that fails reads the preview's rows on its key", async () => {
      const key = await applyCandidate("e13");
      let fail!: (error: Error) => void;
      const { activation } = await save(candidateSave, candidateSaveImage, {
        commitShape: false,
        publish: new Promise<void>((_, reject) => (fail = reject)),
      });
      void activation?.catch(() => undefined);
      const before = invocations;
      answers.length = 0;
      const response = read(referenceOf(candidate, "listTasks"));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(invocations - before).toBe(0);
      fail(new Error("the save's commit failed"));
      await expect(activation).rejects.toThrow("the save's commit failed");
      const answered = await response;
      expect(await valueOf(answered)).toBe(ROWS);
      expect(answers.map((answer) => answer.code)).toEqual([undefined]);
      expect(host.appliedPreviewEpoch()).toBe("e13");
      const handle = answered.headers.get(QUERY_REFRESH_BINDING_HEADER)!;
      expect(querySnapshotProducerForHost(host, key as never)!.lookup(handle)).toBeDefined();
      await host.abortPreview("e13");
    }, 120_000);

    it("a render read during an activation refuses KST_SHAPE_CHANGED_DURING_WRITE before its preview transaction begins (BUGS #1480)", async () => {
      const reference = referenceOf(saved, "allTasks");
      const bodies: string[] = [];
      vi.spyOn(ModuleExecutor.prototype, "renderUi").mockImplementation(
        async (_version, request) => {
          const answer = await request.read!({ serverReferenceId: reference, args: [] });
          bodies.push(new TextDecoder().decode(answer.body));
          return { kind: "unmatched" };
        },
      );
      // A bootstrap lease's pin, taken before the apply, as a render's is.
      const pinned = host.operationServingAuthority().pin();
      let publish!: () => void;
      try {
        await applyCandidate("e14");
        const { activation } = await save(candidateSave, candidateSaveImage, {
          commitShape: false,
          publish: new Promise<void>((resolve) => (publish = resolve)),
        });
        await host.uiRenderWorkerPort().render({
          attemptId: `pba1_${"e".repeat(32)}`,
          releaseImageId: pinned.releaseImageId,
          pinned,
          uiPlan: undefined as never,
          url: `${origin}/`,
          session: host.anonymousSessionIncarnation(),
          me: null,
          scope: null,
          hydration: undefined as never,
          signal: new AbortController().signal,
          deadline: new AbortController().signal,
          emit: undefined as never,
          retainQueryBinding: () => undefined,
        });
        publish();
        await activation;
      } finally {
        pinned.release();
        vi.restoreAllMocks();
      }
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toContain("KST_SHAPE_CHANGED_DURING_WRITE");
    }, 120_000);

    it("a host that closes while the read waits for the activation: the read refuses KST_SHAPE_CHANGED_DURING_WRITE", async () => {
      const held = await heldRead("e11", candidate, candidateImage);
      let publish!: () => void;
      const { shapeCommitted, activation } = await save(candidateSave, candidateSaveImage, {
        publish: new Promise<void>((resolve) => (publish = resolve)),
      });
      void activation?.catch(() => undefined);
      await shapeCommitted;
      held.release();
      await refusedOnKey();
      const closed = host.close();
      await expectRefused(await held.response);
      expect(held.invocations()).toBe(1);
      // The held publish lets the activation, and so the close, settle.
      publish();
      await closed;
    }, 120_000);

    it("a save of another record ends the preview: the read still refuses KST_SHAPE_CHANGED_DURING_WRITE", async () => {
      const held = await heldRead("e8", other, otherImage);
      await expect((await save(third, thirdImage)).activation).resolves.toBeDefined();
      expect(host.appliedPreviewEpoch()).toBeUndefined();
      expect(previewEnds).toEqual([["e8", "activation"]]);
      held.release();
      await expectRefused(await held.response);
      expect(held.invocations()).toBe(1);
    }, 120_000);

    it("a save admitted and never activated, its shape committed: the read refuses KST_SHAPE_CHANGED_DURING_WRITE at once", async () => {
      const held = await heldRead("e9", candidate, candidateImage);
      await (
        await save(candidateSave, candidateSaveImage, { activate: false })
      ).shapeCommitted;
      // The preview is still applied: nothing committed it, and nothing runs to wait for.
      expect(host.appliedPreviewEpoch()).toBe("e9");
      held.release();
      await expectRefused(await held.response);
      expect(held.invocations()).toBe(1);
      await host.abortPreview("e9");
    }, 60_000);
  });
});
