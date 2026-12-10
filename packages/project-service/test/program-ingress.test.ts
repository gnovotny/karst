import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import type {
  ProgramHostRequestV1,
  ProgramHostResultV1,
  ProgramSubmitResultV1,
} from "@karst/authoring-surface/program-contract";
import type { ToolInvocationContextV1 } from "@karst/authoring-surface/tool-invocation-context-v1";

import { projectionFor } from "../../authoring-surface/src/serving";
import {
  bindProjectAgentComposition,
  createProjectAgentCompositionMaterial,
} from "../src/agent-composition.js";
import { createProjectServiceProtocolHost } from "../src/agent-server.js";
import { validateKarstConfiguration } from "../src/definition.js";
import { programMaterialCodecV1 } from "../src/program-assembly.js";
import {
  FsProgramGenerationStore,
  programGenerationDirectory,
} from "../src/program-generation-store.js";
import { createProgramIds } from "../src/program-ids.js";
import {
  createProgramIngress,
  type ProgramIngress,
  type ProgramIngressPorts,
} from "../src/program-ingress.js";
import { conversationProgramCaller } from "../src/program-reach.js";
import { createProgramLifetimes } from "../src/program-lifetimes.js";
import { createProgramRestore } from "../src/program-promotion.js";
import { createProgramSaver, type ProgramSaver } from "../src/program-save.js";
import { createSourceTargetQueueV1 } from "../src/source-target-authoring.js";
import type { ProgramStatus } from "../src/program-reconciler.js";
import { createProgramService, type ProgramServicePorts } from "../src/program-service.js";
import {
  FsProgramStore,
  programStoreDirectory,
  type ProjectInstanceId,
} from "../src/program-store.js";
import { acquireProjectMutationLease, type ProjectMutationLease } from "../src/mutation-lease.js";

const cleanup: string[] = [];
const leases: ProjectMutationLease[] = [];

afterEach(async () => {
  for (const lease of leases.splice(0).reverse()) await lease.close().catch(() => undefined);
  for (const path of cleanup.splice(0).reverse()) await rm(path, { recursive: true, force: true });
});

const DURABLE = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
} as AcceptedProjectRevisionSelectorV2;
const APP = {
  "src/Row.tsx": `export function Row(props: { label: string }) { return <li>{props.label}</li>; }\n`,
};
const MAIN = "karst-programs/orders/Main.tsx";
/** A client component calling a new `"use server"` function of the same program. */
const V1 = `import { Row } from "../../src/Row";
export async function total(a: number, b: number) { "use server"; return a + b; }
export function Orders() { return <ul><Row label="orders" /><button onClick={() => total(1, 2)}>Sum</button></ul>; }
`;
const V2 = V1.replace(`label="orders"`, `label="all orders"`);
const V3 = V1.replace(`label="orders"`, `label="recent orders"`);
const PI = Object.freeze({ revision: 1 as const, client: "pi" as const, key: "pi-session-1" });

async function lane(
  status?: (programId: string) => Promise<ProgramStatus | null>,
  running?: (programId: string) => readonly `mpr1_b3:${string}`[],
  reach?: Pick<ProgramIngressPorts, "ownerOf" | "mounts">,
) {
  const root = await mkdtemp(join(tmpdir(), "karst-program-ingress-"));
  cleanup.push(root);
  const project = Object.freeze({ root, karstDirectory: join(root, ".karst") });
  await mkdir(join(project.karstDirectory, "state"), { recursive: true });
  const lease = await acquireProjectMutationLease(project);
  leases.push(lease);
  const encoder = new TextEncoder();
  const history: ProgramServicePorts["history"] = {
    readCatalogRecords: () => new Map(),
    accepted: () => ({ ...DURABLE }) as unknown as AcceptedProjectRevisionV3,
    loadAcceptedRevision: async (at) =>
      ({
        kind: "loaded",
        value: {
          ...at,
          admissionConfiguration: {
            defaultExecutor: { client: "esm", server: "esm" },
            interpreterProfile: "relaxed",
            ssr: false,
            candidateDiscoveryMode: "nf",
          },
        },
        material: {
          source: {
            revision: 1,
            files: Object.entries(APP).map(([path, source]) => ({
              path,
              kind: "module",
              bytes: encoder.encode(source),
            })),
          },
        },
        work: {},
      }) as never,
  };
  const store = new FsProgramStore(project, lease, {
    projectId: "local-app:ingress" as ProjectInstanceId,
    material: programMaterialCodecV1(),
  });
  /** One service process over the project's durable state, its ID registry recovered from it. */
  const serviceProcess = async () => {
    let saver: ProgramSaver | undefined;
    const lifetimes = createProgramLifetimes({
      durable: store,
      marked: (programId) => ids.ephemeral(programId),
      resolveSave: async (programId) => saver?.settle(programId),
    });
    const generation: FsProgramGenerationStore = new FsProgramGenerationStore(project, lease, {
      programHead: async (programId) => (await store.open(programId))?.head.revisionId ?? null,
      createCheck: (programId) => ids.runRefusal(programId),
    });
    const ids = createProgramIds({ lifetimes, durable: store, generation });
    ids.recover(await generation.list());
    const service = createProgramService({
      store,
      ids,
      history,
      dependencies: async () => ({ dependsOn: () => false }),
    });
    saver = createProgramSaver({
      queue: createSourceTargetQueueV1(),
      lifetimes,
      service,
      moveAuthoring: async () => undefined,
      saved: async () => undefined,
    });
    const ingress = createProgramIngress({
      service,
      restore: createProgramRestore(service),
      save: (request) => saver.save(request),
      generation,
      ...(status === undefined ? {} : { status }),
      ...(running === undefined ? {} : { running: running as never }),
      ...reach,
    });
    return { ingress, generation, service, ids, lifetimes, saver: saver! };
  };
  return { ...(await serviceProcess()), project, restart: serviceProcess };
}

async function submit(
  ingress: ProgramIngress,
  request: ProgramHostRequestV1["request"],
  attachment: ProgramHostRequestV1["attachment"] = PI,
): Promise<ProgramHostResultV1> {
  return ingress({ request, attachment });
}

function saved(result: ProgramHostResultV1) {
  if (result.kind !== "saved")
    throw new Error(`expected saved, got ${JSON.stringify(result, null, 2)}`);
  return result;
}

function refusedWith(result: ProgramHostResultV1, code: string) {
  if (result.kind !== "refused")
    throw new Error(`expected refused, got ${JSON.stringify(result, null, 2)}`);
  expect(result.diagnostics.map((row) => row.code)).toEqual([code]);
  return result as Extract<ProgramSubmitResultV1, { kind: "refused" }>;
}

const files = (source: string) => [{ path: MAIN, source }];

describe("Program attached-agent ingress", () => {
  it("creates and updates a program with a server function through the real admission service", async () => {
    const { ingress } = await lane();
    const created = saved(
      await submit(ingress, { kind: "create", programId: "orders", files: files(V1) }),
    );
    expect(created).toMatchObject({
      programId: "orders",
      baseRevisionId: null,
      isHead: true,
      resumed: false,
      paths: [MAIN],
      compatibility: { verdict: "qualified", diagnostics: [] },
    });
    expect(created.head).toBe(created.revisionId);

    const updated = saved(
      await submit(ingress, {
        kind: "update",
        programId: "orders",
        expectedHead: created.head,
        files: files(V2),
      }),
    );
    expect(updated).toMatchObject({
      baseRevisionId: created.revisionId,
      head: updated.revisionId,
      isHead: true,
    });

    const history = await ingress({
      request: { kind: "read", query: { kind: "history", programId: "orders" } },
    });
    expect(history).toEqual({
      kind: "history",
      programId: "orders",
      head: updated.revisionId,
      revisions: [
        { revisionId: updated.revisionId, baseRevisionId: created.revisionId, paths: [MAIN] },
        { revisionId: created.revisionId, baseRevisionId: null, paths: [MAIN] },
      ],
    });
    const source = await ingress({
      request: {
        kind: "read",
        query: { kind: "source", programId: "orders", revisionId: created.revisionId },
      },
    });
    expect(source).toMatchObject({ kind: "source", revisionId: created.revisionId, isHead: false });
    // Stored source is the submitted text and keeps the server function.
    expect((source as unknown as { files: { source: string }[] }).files[0]!.source).toContain(
      `"use server"`,
    );
    const unknown = await ingress({
      request: {
        kind: "read",
        query: { kind: "source", programId: "orders", revisionId: `mpr1_b3:${"0".repeat(32)}` },
      },
    });
    expect(
      refusedWith(unknown, "KST_PROGRAM_HISTORY_REQUEST_REFUSED").diagnostics[0]!.repair.params,
    ).toMatchObject({
      reason: "unknown-revision",
      targetRoot: null,
    });
  });

  it("refuses a stale expected head with the current head and saves nothing", async () => {
    const { ingress, service } = await lane();
    const created = saved(
      await submit(ingress, { kind: "create", programId: "orders", files: files(V1) }),
    );
    const updated = saved(
      await submit(ingress, {
        kind: "update",
        programId: "orders",
        expectedHead: created.head,
        files: files(V2),
      }),
    );

    const stale = refusedWith(
      await submit(ingress, {
        kind: "update",
        programId: "orders",
        expectedHead: created.head,
        files: files(V3),
      }),
      "KST_PROGRAM_HEAD_CONFLICT",
    );
    expect(stale.currentHead).toBe(updated.head);
    expect(stale.diagnostics[0]!.repair.params).toEqual({
      reason: "stale-head",
      programId: "orders",
      currentHead: updated.head,
    });
    expect((await service.open("orders"))?.head.revisionId).toBe(updated.head);
  });

  it("allows other writers to save a reserved target and update or restore during generation", async () => {
    const { ingress, generation, service } = await lane();
    await generation.reserve({
      programId: "orders",
      runId: "run-1",
      origin: "application",
      requestingBrowserClientId: null,
    });
    const created = saved(
      await submit(ingress, { kind: "create", programId: "orders", files: files(V1) }),
    );
    const updated = saved(
      await submit(ingress, {
        kind: "update",
        programId: "orders",
        expectedHead: created.head,
        files: files(V2),
      }),
    );
    const restored = saved(
      await submit(ingress, {
        kind: "restore",
        programId: "orders",
        revisionId: created.revisionId,
        expectedHead: updated.head,
      }),
    );
    expect((await service.open("orders"))?.head.revisionId).toBe(restored.head);
    expect((await generation.open("orders"))?.run).toMatchObject({
      status: "running",
      settledRevisionId: null,
    });
    expect(
      await ingress({ request: { kind: "read", query: { kind: "program", programId: "orders" } } }),
    ).toMatchObject({
      kind: "program",
      head: restored.head,
      generation: { reservation: "fulfilled", run: { status: "running" } },
    });
  });

  it("reports an unreadable generation record without blocking actual source saves", async () => {
    const { ingress, service, project } = await lane();
    const created = saved(
      await submit(ingress, { kind: "create", programId: "orders", files: files(V1) }),
    );
    const directory = programGenerationDirectory(project.karstDirectory);
    await writeFile(join(directory, "orders.json"), "{not json\n");
    await writeFile(join(directory, "Not%20An%20Id.json"), "{}\n");
    const updated = saved(
      await submit(ingress, {
        kind: "update",
        programId: "orders",
        expectedHead: created.head,
        files: files(V2),
      }),
    );
    expect((await service.open("orders"))?.head.revisionId).toBe(updated.head);
    expect(await ingress({ request: { kind: "read", query: { kind: "list" } } })).toMatchObject({
      kind: "list",
      programs: [
        {
          programId: "orders",
          head: updated.head,
          generation: null,
          generationUnavailable: { code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE" },
        },
      ],
      unreadable: [
        {
          code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE",
          repair: { params: { programId: null, file: "Not%20An%20Id.json" } },
        },
      ],
    });
    expect(
      await ingress({ request: { kind: "read", query: { kind: "program", programId: "orders" } } }),
    ).toMatchObject({
      kind: "program",
      head: updated.head,
      generation: null,
      generationUnavailable: { code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE" },
    });
  });

  it("refuses a durable create of a live or ended ephemeral ID", async () => {
    const first = await lane();
    const minted = await first.ids.createMarked({
      hint: "orders",
      invocation: `ati1_b3:${"3".repeat(32)}`,
    });
    if (!minted.ok) throw new Error(JSON.stringify(minted));
    const programId = minted.programId;
    const create = (ingress: ProgramIngress) =>
      submit(ingress, {
        kind: "create",
        programId,
        files: [{ path: `karst-programs/${programId}/Main.tsx`, source: V1 }],
      });
    // Live in this process: the program exists, unsaved.
    expect(
      refusedWith(await create(first.ingress), "KST_PROGRAM_HEAD_CONFLICT").diagnostics[0]!.repair
        .params,
    ).toEqual({ reason: "exists", programId, currentHead: null });
    // After a restart it ended; its ID is never reused.
    const next = await first.restart();
    expect(
      refusedWith(await create(next.ingress), "KST_PROGRAM_ENDED").diagnostics[0]!.repair.params,
    ).toEqual({ reason: "restart", programId });
    expect(await next.service.open(programId)).toBeNull();
    expect(await next.generation.open(programId)).toMatchObject({
      creatingConversation: null,
      run: null,
    });
  });

  describe("a chat's caller", () => {
    const OWNERS: Readonly<Record<string, string>> = { ada: "user-ada", bob: "user-bob" };
    const AUTHOR = conversationProgramCaller(undefined);
    const ADA = conversationProgramCaller("user-ada");
    const reached = async () => {
      const mounts: (string | null)[] = [];
      const opened = await lane(undefined, undefined, {
        ownerOf: (programId) => OWNERS[programId] ?? null,
        mounts: async (owner) => {
          mounts.push(owner);
          return [];
        },
      });
      for (const programId of ["orders", "ada", "bob"])
        saved(
          await submit(opened.ingress, {
            kind: "create",
            programId,
            files: [{ path: `karst-programs/${programId}/Main.tsx`, source: V1 }],
          }),
        );
      return { ...opened, mounts };
    };
    const listed = async (
      ingress: ProgramIngress,
      caller?: ReturnType<typeof conversationProgramCaller>,
    ) => {
      const list = await ingress({ request: { kind: "read", query: { kind: "list" } } }, caller);
      if (list.kind !== "list") throw new Error(JSON.stringify(list));
      return list.programs.map((row) => row.programId);
    };

    it("lists a member's chat the project's and its own, an author's the project's, and Helm's everything", async () => {
      const { ingress, mounts } = await reached();
      expect(await listed(ingress, ADA)).toEqual(["ada", "orders"]);
      expect(await listed(ingress, AUTHOR)).toEqual(["orders"]);
      expect(await listed(ingress)).toEqual(["ada", "bob", "orders"]);
      // A name resolves through the caller's own key.
      expect(mounts).toEqual(["user-ada", null, null]);
    });

    it("withholds an undecodable record from a member, since its owner cannot be told", async () => {
      const { ingress, project } = await reached();
      const directory = programGenerationDirectory(project.karstDirectory);
      await writeFile(join(directory, "bob.json"), "{not json\n");
      await writeFile(join(directory, "orders.json"), "{not json\n");
      await writeFile(join(directory, "Not%20An%20Id.json"), "{}\n");
      const list = async (caller: ReturnType<typeof conversationProgramCaller>) =>
        ingress({ request: { kind: "read", query: { kind: "list" } } }, caller);
      expect(await list(ADA)).toMatchObject({
        kind: "list",
        programs: [{ programId: "ada" }],
        unreadable: [],
      });
      expect(await list(AUTHOR)).toMatchObject({
        kind: "list",
        programs: [
          {
            programId: "orders",
            generationUnavailable: { code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE" },
          },
        ],
        unreadable: [{ code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE" }],
      });
    });

    it("answers every read of another's program byte for byte as for an absent one", async () => {
      const { ingress } = await reached();
      const answer = async (
        query: (
          programId: string,
        ) => Extract<ProgramHostRequestV1["request"], { kind: "read" }>["query"],
        programId: string,
        caller: ReturnType<typeof conversationProgramCaller>,
      ) =>
        JSON.stringify(
          await ingress({ request: { kind: "read", query: query(programId) } }, caller),
        ).replaceAll(programId, "ID");
      for (const query of [
        (programId: string) => ({ kind: "program" as const, programId }),
        (programId: string) => ({ kind: "history" as const, programId }),
        (programId: string) => ({ kind: "source" as const, programId }),
      ]) {
        const absent = await answer(query, "no-such", ADA);
        expect(JSON.parse(absent)).toMatchObject({
          kind: "refused",
          diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }],
        });
        expect(await answer(query, "bob", ADA)).toBe(absent);
        expect(await answer(query, "ada", AUTHOR)).toBe(absent);
        // Reached: a project program and its own.
        for (const [id, caller] of [
          ["orders", ADA],
          ["ada", ADA],
          ["orders", AUTHOR],
        ] as const)
          expect(JSON.parse(await answer(query, id, caller)).kind).not.toBe("refused");
      }
    });

    it("refuses a write the caller cannot make as absent, with nothing changed", async () => {
      const { ingress, service } = await reached();
      const head = (await service.open("bob" as never))!.head.revisionId;
      for (const [programId, caller] of [
        ["bob", ADA],
        ["bob", AUTHOR],
        ["orders", ADA],
      ] as const) {
        for (const request of [
          {
            kind: "update",
            programId,
            expectedHead: head,
            files: [{ path: `karst-programs/${programId}/Main.tsx`, source: V2 }],
          },
          { kind: "restore", programId, revisionId: head, expectedHead: head },
          { kind: "save", programId, expectedHead: head },
        ] as ProgramHostRequestV1["request"][]) {
          refusedWith(
            await ingress({ request, attachment: PI }, caller),
            "KST_PROGRAM_HEAD_CONFLICT",
          );
        }
      }
      expect((await service.open("bob" as never))!.head.revisionId).toBe(head);
    });
  });

  it("lists a settled live ephemeral program, marked unsaved, with its in-memory head, and not once it ended", async () => {
    const running = new Map<string, readonly `mpr1_b3:${string}`[]>();
    const { ingress, ids, service, lifetimes } = await lane(
      undefined,
      (programId) => running.get(programId) ?? [],
    );
    const minted = await ids.createMarked({
      hint: "orders",
      invocation: `ati1_b3:${"4".repeat(32)}`,
    });
    if (!minted.ok) throw new Error(JSON.stringify(minted));
    const programId = minted.programId;
    const live = await service.create({
      programId,
      persistence: "ephemeral",
      files: [{ path: `karst-programs/${programId}/Main.tsx`, source: V1 }],
    });
    if (live.kind !== "saved") throw new Error(JSON.stringify(live));
    const durable = saved(
      await submit(ingress, { kind: "create", programId: "orders", files: files(V1) }),
    );
    const list = () => ingress({ request: { kind: "read", query: { kind: "list" } } });
    expect(await list()).toMatchObject({
      kind: "list",
      programs: [
        { programId: "orders", head: durable.head, persistence: "durable" },
        { programId, head: live.head, persistence: "ephemeral" },
      ],
    });
    // The program read says the same, with the revisions its mounts run (none until one reports).
    const read = (id: string) =>
      ingress({ request: { kind: "read", query: { kind: "program", programId: id } } });
    expect(await read(programId)).toMatchObject({
      kind: "program",
      programId,
      head: live.head,
      persistence: "ephemeral",
      runningRevisions: [],
    });
    running.set(programId, [live.head]);
    expect(await read(programId)).toMatchObject({
      persistence: "ephemeral",
      runningRevisions: [live.head],
    });
    expect(await read("orders")).toMatchObject({ persistence: "durable", runningRevisions: [] });
    await lifetimes.end(programId, "discarded");
    expect(await list()).toMatchObject({
      kind: "list",
      programs: [{ programId: "orders", head: durable.head }],
    });
    expect(((await list()) as { programs: readonly unknown[] }).programs).toHaveLength(1);
  });

  it("serves history, source and restore of a live ephemeral program from memory; reads and restore report KST_PROGRAM_ENDED once it ended", async () => {
    const first = await lane();
    const minted = await first.ids.createMarked({
      hint: "orders",
      invocation: `ati1_b3:${"5".repeat(32)}`,
    });
    if (!minted.ok) throw new Error(JSON.stringify(minted));
    const programId = minted.programId;
    const path = `karst-programs/${programId}/Main.tsx`;
    const r0 = await first.service.create({
      programId,
      persistence: "ephemeral",
      files: [{ path, source: V1 }],
    });
    if (r0.kind !== "saved") throw new Error(JSON.stringify(r0));
    const r1 = saved(
      await submit(first.ingress, {
        kind: "update",
        programId,
        expectedHead: r0.head,
        files: [{ path, source: V2 }],
      }),
    );
    const read = (
      ingress: ProgramIngress,
      query: Extract<ProgramHostRequestV1["request"], { kind: "read" }>["query"],
    ) => ingress({ request: { kind: "read", query } });

    expect(await read(first.ingress, { kind: "history", programId })).toEqual({
      kind: "history",
      programId,
      head: r1.head,
      revisions: [
        { revisionId: r1.head, baseRevisionId: r0.head, paths: [path] },
        { revisionId: r0.head, baseRevisionId: null, paths: [path] },
      ],
    });
    expect(await read(first.ingress, { kind: "source", programId, revisionId: r0.head })).toEqual({
      kind: "source",
      programId,
      revisionId: r0.head,
      isHead: false,
      files: [{ path, source: r0.revision.material.modules[0]!.source }],
    });
    // Restore re-admits R0 on the actual settled head and settles an unsaved successor in memory.
    const stale = refusedWith(
      await submit(first.ingress, {
        kind: "restore",
        programId,
        revisionId: r0.head,
        expectedHead: r0.head,
      }),
      "KST_PROGRAM_HEAD_CONFLICT",
    );
    expect(stale.currentHead).toBe(r1.head);
    const restored = saved(
      await submit(first.ingress, {
        kind: "restore",
        programId,
        revisionId: r0.head,
        expectedHead: r1.head,
      }),
    );
    expect(restored).toMatchObject({
      baseRevisionId: r1.head,
      head: restored.revisionId,
      isHead: true,
      paths: [path],
    });
    expect(first.service.persistence(programId)).toBe("ephemeral");
    expect((await first.service.history(programId))?.map((row) => row.revisionId)).toEqual([
      restored.head,
      r1.head,
      r0.head,
    ]);
    expect(await first.service.open(programId)).toMatchObject({
      head: { revisionId: restored.head },
    });
    // Only its marker is on disk: no program revision, head, compatibility or suspension record.
    expect(await readdir(programStoreDirectory(first.project.karstDirectory))).toEqual([
      "generation",
    ]);

    const restoreR0 = (ingress: ProgramIngress) =>
      submit(ingress, {
        kind: "restore",
        programId,
        revisionId: r0.head,
        expectedHead: restored.head,
      });
    const allEnded = async (ingress: ProgramIngress, reason: string) => {
      for (const result of [
        await read(ingress, { kind: "program", programId }),
        await read(ingress, { kind: "history", programId }),
        await read(ingress, { kind: "source", programId }),
        await read(ingress, { kind: "source", programId, revisionId: r0.head }),
        await restoreR0(ingress),
      ])
        expect(refusedWith(result, "KST_PROGRAM_ENDED").diagnostics[0]!.repair.params).toEqual({
          reason,
          programId,
        });
    };
    await first.lifetimes.end(programId, "discarded");
    await allEnded(first.ingress, "discarded");
    // After a restart the marker remains and the chain is gone: still KST_PROGRAM_ENDED, never KST_PROGRAM_HEAD_CONFLICT or KST_PROGRAM_HISTORY_REQUEST_REFUSED.
    await allEnded((await first.restart()).ingress, "restart");
    // A program that never existed keeps its own refusals.
    refusedWith(
      await read(first.ingress, { kind: "history", programId: "absent" }),
      "KST_PROGRAM_HEAD_CONFLICT",
    );
    refusedWith(
      await submit(first.ingress, {
        kind: "restore",
        programId: "absent",
        revisionId: r0.head,
        expectedHead: r0.head,
      }),
      "KST_PROGRAM_HISTORY_REQUEST_REFUSED",
    );
  });

  it("saves another conversation's live ephemeral program through save_program", async () => {
    const first = await lane();
    const minted = await first.ids.createMarked({
      hint: "orders",
      invocation: `ati1_b3:${"6".repeat(32)}`,
    });
    if (!minted.ok) throw new Error(JSON.stringify(minted));
    const programId = minted.programId;
    const path = `karst-programs/${programId}/Main.tsx`;
    const r0 = await first.service.create({
      programId,
      persistence: "ephemeral",
      files: [{ path, source: V1 }],
    });
    if (r0.kind !== "saved") throw new Error(JSON.stringify(r0));
    const r1 = saved(
      await submit(first.ingress, {
        kind: "update",
        programId,
        expectedHead: r0.head,
        files: [{ path, source: V2 }],
      }),
    );
    const material = createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
      }),
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection: projectionFor(undefined),
    });
    const surfaceOf = (ingress: ProgramIngress) =>
      bindProjectAgentComposition(
        material,
        createProjectServiceProtocolHost({
          runtime: undefined,
          acceptedSource: async () => null,
          programs: ingress,
        }),
      ).surface;
    // An attached agent that neither created nor edited the program saves it.
    const context: ToolInvocationContextV1 = {
      revision: 1,
      invocationId: `ati1_b3:${"e".repeat(32)}`,
      transport: "mcp",
      attachment: { revision: 1, client: "other", key: "another-agent" },
    };
    const save = (ingress: ProgramIngress, expectedHead: string) =>
      surfaceOf(ingress).call("save_program", { programId, expectedHead }, context);
    expect(await save(first.ingress, r0.head)).toMatchObject({
      outcome: "served",
      value: {
        kind: "refused",
        currentHead: r1.head,
        diagnostics: [
          {
            code: "KST_PROGRAM_HEAD_CONFLICT",
            repair: { params: { reason: "stale-head", currentHead: r1.head } },
          },
        ],
      },
    });
    const listed = async () =>
      (
        (await first.ingress({ request: { kind: "read", query: { kind: "list" } } })) as {
          programs: readonly { programId: string; persistence: string }[];
        }
      ).programs.find((row) => row.programId === programId);
    expect(await listed()).toMatchObject({ persistence: "ephemeral" });
    const result = await save(first.ingress, r1.head);
    expect(await listed()).toMatchObject({ persistence: "durable" });
    expect(result).toEqual({
      revision: 1,
      outcome: "served",
      value: {
        kind: "saved",
        programId,
        revisionId: r1.head,
        baseRevisionId: r0.head,
        head: r1.head,
        isHead: true,
        resumed: false,
        paths: [path],
        compatibility: { verdict: "qualified", diagnostics: [] },
      },
    });
    expect(await readdir(programStoreDirectory(first.project.karstDirectory))).toEqual([
      "compatibility",
      "generation",
      "programs",
      "records",
      "revisions",
      "units",
    ]);
    expect(await save(first.ingress, r1.head)).toEqual(result);
    expect(await first.lifetimes.end(programId, "released")).toEqual({
      ok: true,
      programId,
      persistence: "durable",
    });
    expect(
      await first.ingress({ request: { kind: "read", query: { kind: "history", programId } } }),
    ).toMatchObject({
      kind: "history",
      head: r1.head,
      revisions: [{ revisionId: r1.head }, { revisionId: r0.head }],
    });

    // Restore after save re-admits R0 as a durable successor.
    const restored = saved(
      await submit(first.ingress, {
        kind: "restore",
        programId,
        revisionId: r0.head,
        expectedHead: r1.head,
      }),
    );
    expect(restored).toMatchObject({ baseRevisionId: r1.head, isHead: true });
    expect((await first.service.history(programId))?.map((row) => row.revisionId)).toEqual([
      restored.head,
      r1.head,
      r0.head,
    ]);

    // After a restart the retry reports saved at the head it named; the program edits as a durable one.
    const restarted = await first.restart();
    expect(await save(restarted.ingress, restored.head)).toMatchObject({
      outcome: "served",
      value: { kind: "saved", head: restored.head, resumed: true },
    });
    expect(
      saved(
        await submit(restarted.ingress, {
          kind: "update",
          programId,
          expectedHead: restored.head,
          files: [{ path, source: V2 }],
        }),
      ).baseRevisionId,
    ).toBe(restored.head);
    // An ended program refuses KST_PROGRAM_ENDED.
    const other = await restarted.ids.createMarked({
      hint: "notes",
      invocation: `ati1_b3:${"7".repeat(32)}`,
    });
    if (!other.ok) throw new Error(JSON.stringify(other));
    await restarted.lifetimes.end(other.programId, "discarded");
    expect(await save(restarted.ingress, r1.head)).toMatchObject({
      value: { kind: "refused", diagnostics: [{ code: "KST_PROGRAM_SAVE_REFUSED" }] },
    });
    expect(
      await surfaceOf(restarted.ingress).call(
        "save_program",
        { programId: other.programId, expectedHead: r1.head },
        context,
      ),
    ).toMatchObject({
      outcome: "served",
      value: {
        kind: "refused",
        diagnostics: [{ code: "KST_PROGRAM_ENDED", repair: { params: { reason: "discarded" } } }],
      },
    });
  });

  it("links a Pi creating conversation once and never reports the key", async () => {
    const { ingress, generation } = await lane();
    const created = saved(
      await submit(ingress, { kind: "create", programId: "orders", files: files(V1) }),
    );
    expect(await generation.open("orders")).toMatchObject({
      reservation: null,
      run: null,
      conversation: null,
      creatingConversation: { attachmentKey: "pi-session-1" },
    });
    // An identical retry from another conversation resumes the save and keeps the first link.
    saved(
      await submit(
        ingress,
        { kind: "create", programId: "orders", files: files(V1) },
        { revision: 1, client: "pi", key: "pi-session-2" },
      ),
    );
    saved(
      await submit(
        ingress,
        { kind: "update", programId: "orders", expectedHead: created.head, files: files(V2) },
        { revision: 1, client: "pi", key: "pi-session-3" },
      ),
    );
    expect((await generation.open("orders"))?.creatingConversation).toEqual({
      attachmentKey: "pi-session-1",
    });

    // A terminal client without a conversation key creates no record.
    saved(
      await submit(
        ingress,
        {
          kind: "create",
          programId: "notes",
          files: [{ path: "karst-programs/notes/Main.tsx", source: V1 }],
        },
        { revision: 1, client: "stdio-proxy" },
      ),
    );
    expect(await generation.open("notes")).toBeUndefined();

    const program = await ingress({
      request: { kind: "read", query: { kind: "program", programId: "orders" } },
    });
    expect(JSON.stringify(program)).not.toContain("pi-session");
    expect(program).toMatchObject({
      kind: "program",
      generation: { reservation: null, run: null },
    });
  });

  it("serves saved reads and restore through the composed protocol host", async () => {
    const status: ProgramStatus = {
      programId: "orders",
      head: `mpr1_b3:${"1".repeat(32)}`,
      selector: DURABLE,
      eligibility: "eligible",
      compatibility: { verdict: "qualified", diagnostics: [] },
      suspension: null,
      diagnostics: [],
    };
    const { ingress } = await lane(async () => status);
    saved(await submit(ingress, { kind: "create", programId: "orders", files: files(V1) }));
    const material = createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
      }),
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection: projectionFor(undefined),
    });
    const { surface } = bindProjectAgentComposition(
      material,
      createProjectServiceProtocolHost({
        runtime: undefined,
        acceptedSource: async () => null,
        programs: ingress,
      }),
    );
    const names = surface.specs.map((spec) => spec.name);
    expect(names).toEqual(
      expect.arrayContaining(["read_programs", "restore_program", "save_program"]),
    );

    const context: ToolInvocationContextV1 = {
      revision: 1,
      invocationId: `ati1_b3:${"d".repeat(32)}`,
      transport: "mcp",
      attachment: PI,
    };
    const program = await surface.call(
      "read_programs",
      { query: { kind: "program", programId: "orders" } },
      context,
    );
    expect(program).toMatchObject({
      outcome: "served",
      value: {
        kind: "program",
        status: {
          eligibility: "eligible",
          compatibility: { verdict: "qualified" },
          suspension: null,
          diagnostics: [],
        },
      },
    });
    const missing = await surface.call(
      "restore_program",
      {
        programId: "absent",
        revisionId: `mpr1_b3:${"2".repeat(32)}`,
        expectedHead: `mpr1_b3:${"3".repeat(32)}`,
      },
      context,
    );
    expect(missing).toMatchObject({
      outcome: "served",
      value: { kind: "refused", diagnostics: [{ code: "KST_PROGRAM_HISTORY_REQUEST_REFUSED" }] },
    });
  });
});
