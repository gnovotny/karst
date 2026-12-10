/**
 * A source write whose entity declarations equal those of the activation the service last saw
 * acknowledged reads no shape state from the project database: no rename or misfit read at
 * admission, no predecessor read and no prior shape-ordinal read at activation. One runtime on
 * SQLite, driven through its own project source target and accepted delivery. What was used
 * instead equals what the reads answer. The rename-question read of a save that cannot answer
 * questions (an editor's or the invocation engine's) skips the same way. A declared rename, an
 * answer, a choice and an entity change read at admission, and so does an edit on a database whose
 * resource identity changed; the activation after a historical view, a host loss or a restart
 * reads its predecessor back.
 */
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import {
  readProjectServiceAcceptedActivation,
  type DatabasePort,
} from "@karst/app-host/project-database";
import { NO_SHAPE_TRANSITION_READ } from "@karst/app-host/shape-activation";
import { PATCH_SOURCE_ADAPTER_V3 } from "@karst/authoring-surface/source-format-adapters";
import {
  decodeProjectControlReply,
  encodeProjectControlRequest,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
} from "../src/control-protocol.js";
import * as localProcess from "../src/local-process-lifecycle.js";
import * as productionHostActivation from "../src/production-host-activation.js";
import {
  NO_SHAPE_RENAMES,
  type ProjectShapeRenameAssessmentV1,
} from "../src/project-shape-misfits.js";
import * as renameAdmission from "../src/project-shape-rename-admission.js";
import * as projectSourceTargets from "../src/project-source-target.js";
import type { ProjectRuntimeState } from "../src/runtime.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
} from "../src/source-target-authoring.js";
import {
  HOME_PAGE_PATH,
  historySourcedFixture,
  startHistorySourcedRuntime,
  submitSource,
  waitForServed,
  waitForSourceSynchronized,
  type HistorySourcedFixture,
} from "./history-sourced-fixture.js";

const {
  canonicalShapesForPublishedProject,
  PRODUCTION_HOST_PROCESS_TENANT_ID,
  publishedEntitiesFromPublication,
} = productionHostActivation;
type AdapterInput = Parameters<typeof projectSourceTargets.createProjectSourceTargetAdapterV1>[0];
type LifecycleOptions = Parameters<typeof localProcess.createProjectLocalProcessLifecycle>[0];
type Handoff = Parameters<typeof productionHostActivation.bindProductionHostActivationInput>[0];

// Every shape read the runtime issues is counted by kind (`project-service.shape-read.*`).
const READS = ["admission", "predecessor", "prior-shapes"] as const;
const NONE = { admission: 0, predecessor: 0, "prior-shapes": 0 };
const counts = new Map<string, number>();
// Store reads without a carried value, over the whole file: no reader may need one.
const UNCARRIED = [
  "project-service.publication-read.uncarried",
  "project-service.publication-receipt-read.uncarried",
];
const uncarried = new Map<string, number>();
const ADMISSION = "project-service.shape-read.admission";
const SCAN_PASSES = "authoring.workspace-scan.passes";
/** The folder scan passes counted when the first admission read since `counts.clear()` began. */
let passesAtAdmission: number | undefined;
const sink = globalThis as { __karstWorkSinkV1?: unknown };
sink.__karstWorkSinkV1 = {
  count: (name: string, amount: number) => {
    if (name === ADMISSION && !counts.has(ADMISSION))
      passesAtAdmission = counts.get(SCAN_PASSES) ?? 0;
    counts.set(name, (counts.get(name) ?? 0) + amount);
    if (UNCARRIED.includes(name)) uncarried.set(name, (uncarried.get(name) ?? 0) + amount);
  },
  span: () => {},
  mark: () => {},
};
async function reads(run: () => Promise<unknown>) {
  counts.clear();
  await run();
  return Object.fromEntries(
    READS.map((kind) => [kind, counts.get(`project-service.shape-read.${kind}`) ?? 0]),
  );
}

// The runtime's own source target input (its shape assessment and delivery), its process
// lifecycle (database port, host launches) and every activation handoff.
const adapterInputs: AdapterInput[] = [];
const createAdapter = projectSourceTargets.createProjectSourceTargetAdapterV1;
const adapterSpy = vi
  .spyOn(projectSourceTargets, "createProjectSourceTargetAdapterV1")
  .mockImplementation((input) => {
    adapterInputs.push(input);
    return createAdapter(input);
  });
const lifecycles: {
  readonly options: LifecycleOptions;
  readonly lifecycle: localProcess.ProjectLocalProcessLifecycle;
}[] = [];
const hosts: number[] = [];
/** When set, the SQLite binding the lifecycle sees names this resource manifest digest. */
let replacedDatabaseDigest: `b3:${string}` | undefined;
const createLifecycle = localProcess.createProjectLocalProcessLifecycle;
const lifecycleSpy = vi
  .spyOn(localProcess, "createProjectLocalProcessLifecycle")
  .mockImplementation((options) => {
    const sqlite = options.sqliteDatabase!;
    const lifecycle = createLifecycle({
      ...options,
      sqliteDatabase: {
        ...sqlite,
        binding: async () => {
          const binding = await sqlite.binding();
          return replacedDatabaseDigest === undefined
            ? binding
            : { ...binding, resourceManifestDigest: replacedDatabaseDigest };
        },
      },
      onHostProcessCreated: (processId) => {
        hosts.push(processId);
        options.onHostProcessCreated?.(processId);
      },
    });
    lifecycles.push({ options, lifecycle });
    return lifecycle;
  });
const handoffs: Handoff[] = [];
const bind = productionHostActivation.bindProductionHostActivationInput;
const bindSpy = vi
  .spyOn(productionHostActivation, "bindProductionHostActivationInput")
  .mockImplementation(((handoff: Handoff, mode?: "channel") => {
    handoffs.push(handoff);
    return mode === undefined ? bind(handoff) : bind(handoff, mode);
  }) as typeof bind);

// The runtime's rename-question read, as the saves that cannot answer questions call it.
const renameReads: ProjectShapeRenameAssessmentV1[] = [];
/** The saves each runtime decorates, by their answer ways: an editor's and the engine's. */
const renameWays: (readonly string[])[] = [];
const refuseRenames = renameAdmission.refuseUnansweredShapeRenamesV1;
const renameSpy = vi
  .spyOn(renameAdmission, "refuseUnansweredShapeRenamesV1")
  .mockImplementation((input) => {
    renameReads.push(input.shapeRenames);
    renameWays.push(input.ways);
    return refuseRenames(input);
  });

let fixture: HistorySourcedFixture | undefined;
let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>> | undefined;
afterAll(async () => {
  adapterSpy.mockRestore();
  lifecycleSpy.mockRestore();
  bindSpy.mockRestore();
  renameSpy.mockRestore();
  delete sink.__karstWorkSinkV1;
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
const lifecycle = () => lifecycles.at(-1)!;
const acknowledged = () => lifecycle().lifecycle.acknowledgedShapeActivation?.();

let invocations = 0;
/**
 * One patch of the starter's home page `src/routes/index.tsx` through the runtime's project source
 * target, as an attached agent's.
 */
function patch(lines: string, extra: { readonly renames?: unknown } = {}) {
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
    attachmentKey: "shape-reads",
    ...extra,
  } as never);
}
async function saved(lines: string) {
  const result = await patch(lines);
  expect(result.status, JSON.stringify(result)).toBe("saved");
  await waitForServed(running(), seqOf());
}
/** The home page's `<main>` line; the starter's holds no text. */
const MAIN = (text: string) =>
  text === ""
    ? `  return <main class="min-h-screen" />;`
    : `  return <main class="min-h-screen">${text}</main>;`;
let label = "";
/** A text edit of the `<main>` label: no declaration changes. */
async function retext(next: string) {
  await saved(`-${MAIN(label)}\n+${MAIN(next)}`);
  label = next;
}
const TODO = (fields: string) => `export const Todo = collection("todo", { ${fields} });`;
let fields = `title: { type: "text" }`;

/**
 * What the reads answer now: the database's latest accepted activation, its declarations and
 * its shape ordinals resolved in the database.
 */
async function readBack() {
  const withDatabase = <T>(read: (port: DatabasePort) => Promise<T>) =>
    lifecycle().options.sqliteDatabase!.withDatabasePort(read);
  const latest = await withDatabase((port) =>
    readProjectServiceAcceptedActivation(port, PRODUCTION_HOST_PROCESS_TENANT_ID),
  );
  if (latest === null) throw new Error("No accepted activation");
  const publication = await lifecycle().options.publicationAt(latest.acceptedSelector);
  const entities = publishedEntitiesFromPublication(publication);
  return {
    acceptedRecordId: latest.acceptedSelector.acceptedRecordId,
    entities,
    shapes: await lifecycle().options.resolveShapeActivationRefs!(
      entities,
      canonicalShapesForPublishedProject(publication).map(({ entity, contentId }) => ({
        entity,
        contentId,
      })),
    ),
  };
}

/** A history control request, as Helm sends it. */
async function history(request: unknown): Promise<{ readonly activation: unknown }> {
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
  const reply = decodeProjectControlReply(bytes);
  if (!reply.ok || reply.result.kind !== "history" || reply.result.result.outcome !== "served")
    throw new Error(JSON.stringify(reply));
  return reply.result.result.value as { readonly activation: unknown };
}

/** The accepted record before `note` was added. */
let beforeNote: { readonly acceptedRevisionId: string; readonly acceptedRecordId: string };

// The cases share the runtime, in order.
it("activates a text edit after an acknowledged activation with no shape read, as the reads would", async () => {
  fixture = await historySourcedFixture({ opening: true });
  started = await startHistorySourcedRuntime(fixture);
  await waitForServed(running(), 0);
  // The first collection creates the database: nothing is acknowledged on it yet.
  const created = await reads(() =>
    saved(
      `-export default function Home() {\n+import { collection } from "karst/db";\n+${TODO(fields)}\n+export default function Home() {`,
    ),
  );
  expect(created).toMatchObject({ admission: 1, predecessor: 1 });
  expect(await acknowledged()).toBeDefined();

  const before = await readBack();
  expect(before.shapes).toHaveLength(1);
  const handoffsBefore = handoffs.length;
  expect(await reads(() => retext("ONE"))).toEqual(NONE);
  // The activation took the predecessor and the ordinals the reads give; the host, which checks
  // both against the database in its activation transaction, accepted it.
  const activation = handoffs.slice(handoffsBefore).at(-1)!;
  expect(activation.previousPublication).toMatchObject({
    acceptedRecordId: before.acceptedRecordId,
  });
  expect(activation.previousShapes).toEqual(before.shapes);
  // The admission read the skip stands for (a choice forces it) answers no rename and no misfit.
  const after = await readBack();
  expect(after.acceptedRecordId).not.toBe(before.acceptedRecordId);
  const read = await reads(async () =>
    expect(
      await adapterInputs.at(-1)!.shapeTransition!(
        after.entities,
        { choices: {} },
        new AbortController().signal,
      ),
    ).toEqual(NO_SHAPE_TRANSITION_READ),
  );
  expect(read).toMatchObject({ admission: 1 });
  // A second text edit chains on the first's acknowledgement.
  expect(await reads(() => retext("TWO"))).toEqual(NONE);
}, 300_000);

it("skips the rename-question read of a save that keeps the acknowledged shape", async () => {
  const signal = new AbortController().signal;
  const { entities } = await readBack();
  const renameRead = renameReads.at(-1)!;
  expect(
    await reads(async () =>
      expect(await renameRead(entities, {}, signal)).toEqual(NO_SHAPE_RENAMES),
    ),
  ).toEqual(NONE);
  // Another shape reads: a removed and an added field may be a rename.
  const [todo] = entities;
  const renamed = [{ ...todo!, fields: { name: todo!.fields.title! } }];
  expect(await reads(() => renameRead(renamed, {}, signal))).toEqual({ ...NONE, admission: 1 });
  // So does a restore's composed rename on the same shape.
  expect(await reads(() => renameRead(entities, { composed: [] }, signal))).toEqual({
    ...NONE,
    admission: 1,
  });
}, 60_000);

it("reads for a declared rename, an answer, a choice and an entity change", async () => {
  const signal = new AbortController().signal;
  const { entities } = await readBack();
  const assess = adapterInputs.at(-1)!.shapeTransition!;
  expect(await reads(() => assess(entities, { answers: {} }, signal))).toMatchObject({
    admission: 1,
  });
  expect(await reads(() => assess(entities, { choices: {} }, signal))).toMatchObject({
    admission: 1,
  });
  // A declared rename on unchanged declarations is read and refused, not skipped and accepted.
  const head = seqOf();
  const renamed = await reads(async () => {
    const result = await patch(`-${MAIN(label)}\n+${MAIN("RENAMED")}`, {
      renames: [{ kind: "field", entity: "todo", from: "title", to: "name" }],
    });
    expect(result.status, JSON.stringify(result)).not.toBe("saved");
    expect(JSON.stringify(result)).toContain("KST_SHAPE_RENAMES_INVALID");
  });
  expect(renamed).toMatchObject({ admission: 1 });
  expect(seqOf()).toBe(head);
  // An entity change reads at admission; its activation chains on the acknowledged predecessor.
  beforeNote = handoffs.at(-1)!.candidateManifest as typeof beforeNote;
  const next = `title: { type: "text" }, note: { type: "text" }`;
  expect(await reads(() => saved(`-${TODO(fields)}\n+${TODO(next)}`))).toEqual({
    ...NONE,
    admission: 1,
  });
  fields = next;
  expect(await reads(() => retext("THREE"))).toEqual(NONE);
}, 300_000);

it("reads again after a historical view, a host loss and a restart", async () => {
  // A view's activation (a return to latest is one too) is not remembered: returning reads its
  // predecessor, and the next text edit reads everything once.
  const older = handoffs.at(-2)!.candidateManifest as {
    readonly acceptedRevisionId: string;
    readonly acceptedRecordId: string;
  };
  const viewed = await vi.waitFor(
    () =>
      history({
        kind: "view_revision",
        operationId: "view-older",
        target: {
          kind: "revision",
          selector: {
            acceptedRevisionId: older.acceptedRevisionId,
            acceptedRecordId: older.acceptedRecordId,
          },
        },
      }),
    { timeout: 30_000, interval: 100 },
  );
  expect(viewed.activation, JSON.stringify(viewed)).toMatchObject({ kind: "active" });
  expect(await acknowledged()).toBeUndefined();
  expect(
    await reads(() =>
      history({ kind: "view_revision", operationId: "view-latest", target: { kind: "latest" } }),
    ),
  ).toMatchObject({ predecessor: 1 });
  expect(await acknowledged()).toBeUndefined();
  expect(await reads(() => retext("FOUR"))).toEqual({
    admission: 1,
    predecessor: 1,
    "prior-shapes": 1,
  });
  expect(await reads(() => retext("FOUR-AGAIN"))).toEqual(NONE);

  // A lost host forgets the acknowledgement: recovery reads the predecessor back.
  const status = await running().status();
  if (status.application.kind !== "active") throw new Error(JSON.stringify(status.application));
  const lost = status.application.manifestDigest;
  const launched = hosts.length;
  const recovered = await reads(async () => {
    process.kill(hosts.at(-1)!, "SIGKILL");
    await vi.waitFor(
      async () => {
        expect(hosts.length).toBeGreaterThan(launched);
        const now = await running().status();
        if (now.application.kind !== "active") throw new Error("not recovered");
        expect(now.application.manifestDigest).not.toBe(lost);
        expect(now.promotion.kind).toBe("served");
      },
      { timeout: 60_000, interval: 100 },
    );
  });
  expect(recovered).toMatchObject({ predecessor: 1 });

  // A restore across the entity change reads at admission. Its own activation is then the
  // acknowledged one: the database's latest, with the restored declarations, which a text edit
  // keeps.
  const head = seqOf();
  const restored = await reads(async () => {
    await vi.waitFor(
      () =>
        history({
          kind: "restore_revision",
          operationId: "restore-before-note",
          target: {
            kind: "revision",
            selector: {
              acceptedRevisionId: beforeNote.acceptedRevisionId,
              acceptedRecordId: beforeNote.acceptedRecordId,
            },
          },
        }),
      { timeout: 30_000, interval: 100 },
    );
    await waitForServed(running(), head + 1);
  });
  expect(restored.admission).toBeGreaterThan(0);
  fields = `title: { type: "text" }`;
  label = "TWO";
  expect((await readBack()).entities).toEqual([
    expect.objectContaining({ name: "todo", fields: { title: expect.anything() } }),
  ]);
  expect(await reads(() => retext("RESTORED"))).toEqual(NONE);

  // A new service (a restart, or a reset's) starts with nothing acknowledged: its opening
  // activation reads the predecessor back, and the text edit after it chains on that.
  await started!.service.close();
  started = undefined;
  const reopened = await reads(async () => {
    started = await startHistorySourcedRuntime(fixture!);
    await waitForServed(running(), seqOf());
  });
  expect(reopened).toMatchObject({ predecessor: 1 });
  expect(await reads(() => retext("FIVE"))).toEqual(NONE);
  // Edits, a historical view, a host loss, a restore and a restart: promotion records stay in
  // memory, and every reader takes the served release or accepted history.
  expect(Object.fromEntries(uncarried)).toEqual({});
  expect(existsSync(join(fixture!.root, ".karst", "state", "promotion"))).toBe(false);
  expect(existsSync(join(fixture!.root, ".karst", "state", "lifecycle"))).toBe(true);
}, 300_000);

it("reads at admission when the database's resource identity changed", async () => {
  // A database replaced under the same project (a re-provisioned managed Postgres, a restarted
  // PGlite worker) presents another resource identity: a text edit's admission reads it.
  const { entities } = await readBack();
  const assess = adapterInputs.at(-1)!.shapeTransition!;
  const signal = new AbortController().signal;
  expect(await reads(() => assess(entities, {}, signal))).toEqual(NONE);
  replacedDatabaseDigest = `b3:${"0".repeat(32)}`;
  try {
    expect(await acknowledged()).toBeUndefined();
    expect(
      await reads(async () =>
        expect(await assess(entities, {}, signal)).toEqual(NO_SHAPE_TRANSITION_READ),
      ),
    ).toEqual({ ...NONE, admission: 1 });
  } finally {
    replacedDatabaseDigest = undefined;
  }
  expect(await acknowledged()).toBeDefined();
}, 60_000);

it("an editor save and an engine save that keep a collection's shape read none; a rename reads", async () => {
  // A folder project with a collection: the saves derive their entities from their own prepared
  // candidates, as a person's editor and the objects composition make them.
  await started?.service.close();
  started = undefined;
  if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
  const page = (field: string, text: string) =>
    'import { collection } from "karst/db";\n' +
    `${TODO(`${field}: { type: "text" }`)}\n` +
    `export default function Home() {\n  return <main>${text}</main>;\n}\n`;
  fixture = await historySourcedFixture({
    opening: false,
    nativeFilesystem: true,
    files: { [HOME_PAGE_PATH]: page("title", "OPEN") },
  });
  const ways = renameWays.length;
  started = await startHistorySourcedRuntime(fixture);
  await waitForServed(running(), 0);
  expect(renameWays.slice(ways)).toEqual(
    expect.arrayContaining([["agent-declares-renames", "separate-saves"], ["separate-saves"]]),
  );
  expect(await acknowledged()).toBeDefined();
  const path = join(fixture.root, HOME_PAGE_PATH);
  const editor = async (text: string) => {
    const head = seqOf();
    await writeFile(path, text);
    await waitForServed(running(), head + 1);
  };

  expect(await reads(() => editor(page("title", "EDITOR")))).toEqual(NONE);
  const kept = await reads(async () => {
    const result = await submitSource(running(), HOME_PAGE_PATH, page("title", "ENGINE"), "keeps");
    expect(result.kind, JSON.stringify(result)).toBe("accepted");
    await waitForServed(running(), seqOf());
    // The folder holds the engine's save before the editor saves again, as a person's editor
    // shows it: serving does not wait for the folder's installation.
    await waitForSourceSynchronized(running(), seqOf());
  });
  expect(kept).toEqual(NONE);
  expect(await reads(() => editor(page("title", "EDITOR-AGAIN")))).toEqual(NONE);

  // A field rename removes and adds a name the database holds: each save reads it once.
  const head = seqOf();
  const renamedByEngine = await reads(async () => {
    const result = await submitSource(running(), HOME_PAGE_PATH, page("name", "ENGINE"), "renames");
    expect(JSON.stringify(result)).toContain('"reason":"unanswered-rename-questions"');
  });
  expect(renamedByEngine).toMatchObject({ admission: 1 });
  counts.clear();
  await writeFile(path, page("name", "EDITOR"));
  await vi.waitFor(() => expect(counts.get(ADMISSION) ?? 0).toBeGreaterThan(0), {
    timeout: 60_000,
    interval: 100,
  });
  // The hint 75 ms after the save's `change` verifies the folder (a scan pass) after that read, and
  // the binding settles: its unchanged bytes are not assessed again.
  await vi.waitFor(
    async () => {
      expect(counts.get(SCAN_PASSES) ?? 0).toBeGreaterThan(passesAtAdmission!);
      expect((await running().status()).bindingPhase).not.toBe("deriving");
    },
    { timeout: 60_000, interval: 100 },
  );
  expect(counts.get(ADMISSION)).toBe(1);
  expect(seqOf()).toBe(head);
}, 300_000);
