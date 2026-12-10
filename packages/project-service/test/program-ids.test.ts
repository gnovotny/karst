/** Host-minted Program IDs, their durable markers and the create index. */
import { permissiveCreateCheckForTest } from "./permissive-ids.js";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { exactOwnRecord } from "../src/atomic-store.js";
import {
  FsProgramGenerationStore,
  ProgramGenerationStoreError,
} from "../src/program-generation-store.js";
import {
  createProgramIds,
  gateProgramWritesV1,
  mintProgramId,
  type ProgramIds,
} from "../src/program-ids.js";
import { createProgramLifetimes } from "../src/program-lifetimes.js";
import {
  MemoryProgramStore,
  type AcceptedProjectRevisionSelectorV2,
  type ProgramMaterialCodec,
  type ProjectInstanceId,
} from "../src/program-store.js";
import { acquireProjectMutationLease, type ProjectMutationLease } from "../src/mutation-lease.js";
import { createMutationGateCounterV1 } from "../src/project-authoring-host.js";
import { interpretedFixture } from "./helpers/program-interpreted-fixture.js";

const cleanup: string[] = [];
const leases: ProjectMutationLease[] = [];

afterEach(async () => {
  for (const lease of leases.splice(0).reverse()) await lease.close().catch(() => undefined);
  for (const path of cleanup.splice(0).reverse()) await rm(path, { recursive: true, force: true });
});

const MATERIAL: ProgramMaterialCodec<{ readonly text: string }> = {
  own(value) {
    const row = exactOwnRecord(value, ["text"], [], "test material");
    if (typeof row.text !== "string") throw new TypeError("test material text must be a string");
    return Object.freeze({ text: row.text });
  },
  maxCanonicalBytes: 1024,
  moduleTexts: (value) => [value.text],
};
const SELECTOR = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
} as AcceptedProjectRevisionSelectorV2;
/** A conversation's tool invocation ID, as an attached agent's create carries it. */
const INVOCATION = `ati1_b3:${"7".repeat(32)}`;

async function lane() {
  const root = await mkdtemp(join(tmpdir(), "karst-program-ids-"));
  cleanup.push(root);
  const project = Object.freeze({ root, karstDirectory: join(root, ".karst") });
  await mkdir(join(project.karstDirectory, "state"), { recursive: true });
  const lease = await acquireProjectMutationLease(project);
  leases.push(lease);
  const durable = new MemoryProgramStore({
    projectId: "local-app:ids" as ProjectInstanceId,
    material: MATERIAL,
    admitUserScope: true,
  });
  const generation = new FsProgramGenerationStore(project, lease, {
    createCheck: permissiveCreateCheckForTest,
    programHead: async (programId) => (await durable.open(programId))?.head.revisionId ?? null,
  });
  /** One service process over the durable state; suffixes come from `suffixes` in order. */
  const start = (
    suffixes: string[] = [],
    port: Pick<FsProgramGenerationStore, "open" | "mark"> = generation,
  ) => {
    let minted = 0;
    const lifetimes = createProgramLifetimes({
      durable,
      marked: (programId) => ids.ephemeral(programId),
    });
    const ids = createProgramIds({
      lifetimes,
      durable,
      generation: port,
      mintSuffix: () => suffixes.shift() ?? `n${String(++minted)}`,
    });
    return {
      ids,
      lifetimes,
      recover: async () => {
        ids.recover(await generation.list());
        return ids;
      },
    };
  };
  return { durable, generation, start };
}

describe("a program's owner", () => {
  const OWNER = "user-ada";

  it("is written into the marker at mint and read back after a restart; a project program has none", async () => {
    const { generation, start } = await lane();
    const ids = await start(["owned", "plain"]).recover();
    const owned = await ids.createMarked({
      hint: "q",
      invocation: "first",
      ownerUserId: OWNER,
    });
    const plain = await ids.createMarked({ hint: "q", invocation: "second" });
    if (!owned.ok || !plain.ok) throw new Error("refused");
    expect(ids.ownerOf(owned.programId)).toBe(OWNER);
    expect(ids.ownerOf(plain.programId)).toBeNull();
    expect(ids.ownerOf("q-unknown")).toBeNull();
    expect((await generation.open(owned.programId))?.marker).toEqual({
      persistence: "ephemeral",
      invocation: "conversation:first",
      ownerUserId: OWNER,
    });
    expect((await generation.open(plain.programId))?.marker).toEqual({
      persistence: "ephemeral",
      invocation: "conversation:second",
    });

    const restarted = await start().recover();
    expect(restarted.ownerOf(owned.programId)).toBe(OWNER);
    expect(restarted.ownerOf(plain.programId)).toBeNull();
  });

  it("stands when an invocation repeats or joins, whatever the later request says", async () => {
    const { generation, start } = await lane();
    const ids = await start(["first"]).recover();
    const created = await ids.createMarked({
      hint: "q",
      invocation: "first",
      name: "report",
      ownerUserId: OWNER,
    });
    if (!created.ok) throw new Error("refused");
    await ids.createMarked({ hint: "q", invocation: "first", ownerUserId: "user-bob" });
    await ids.createMarked({ hint: "q", invocation: "joins", name: "report", ownerUserId: OWNER });
    expect(ids.ownerOf(created.programId)).toBe(OWNER);
    expect((await generation.open(created.programId))?.marker).toMatchObject({
      ownerUserId: OWNER,
      joinedInvocations: ["conversation:joins"],
    });
  });

  it("indexes a durable user program that has no marker from its pointer, with its name", async () => {
    const { durable, start } = await lane();
    expect(
      await durable.create({
        programId: "q-saved",
        scope: "user",
        ownerUserId: OWNER,
        name: "report",
        material: { text: "v" },
        selector: SELECTOR,
        compatibility: { verdict: "qualified", diagnostics: [] },
        interpreted: interpretedFixture("v"),
      }),
    ).toMatchObject({ kind: "saved" });
    const ids = await start().recover();
    expect(ids.ownerOf("q-saved")).toBeNull();
    await ids.recoverNames();
    expect(ids.ownerOf("q-saved")).toBe(OWNER);
    expect(ids.resolveName(OWNER, "report")).toBe("q-saved");
    expect(ids.resolveName(null, "report")).toBeNull();
  });
});

describe("names keyed by owner", () => {
  const ADA = "user-ada";
  const BOB = "user-bob";
  const saved = (programId: string, ownerUserId?: string) => ({
    programId,
    name: "report",
    ...(ownerUserId === undefined
      ? { scope: "project" as const }
      : { scope: "user" as const, ownerUserId }),
    material: { text: "v" },
    selector: SELECTOR,
    compatibility: { verdict: "qualified" as const, diagnostics: [] },
    interpreted: interpretedFixture("v"),
  });

  it("a member's create never joins the project's program, and each owner holds their own", async () => {
    const { start } = await lane();
    const process = start();
    const ids = await process.recover();
    const changes: unknown[] = [];
    ids.subscribeNames((change) => changes.push(change));
    const name = { hint: "q", name: "report" };
    const project = await ids.createMarked({ ...name, invocation: "project" });
    const ada = await ids.createMarked({ ...name, invocation: "ada", ownerUserId: ADA });
    const joined = await ids.createMarked({ ...name, invocation: "joined", ownerUserId: ADA });
    if (!project.ok || !ada.ok) throw new Error("refused");
    expect(project.created && ada.created).toBe(true);
    expect(ada.programId).not.toBe(project.programId);
    expect(joined).toEqual({ ok: true, programId: ada.programId, created: false });

    expect(ids.resolveName(null, "report")).toBe(project.programId);
    expect(ids.resolveName(ADA, "report")).toBe(ada.programId);
    expect(ids.resolveName(BOB, "report")).toBeNull();
    expect(ids.resolveMount(ADA, "report")).toBe(ada.programId);
    expect(ids.resolveMount(BOB, "report")).toBe(project.programId);
    expect(ids.resolveMount(null, "report")).toBe(project.programId);
    expect(ids.nameFor(ada.programId)).toBe("report");
    expect(changes).toEqual([
      { kind: "bound", name: "report", programId: project.programId, ownerUserId: null },
      { kind: "bound", name: "report", programId: ada.programId, ownerUserId: ADA },
    ]);

    // Ending the project's program leaves the member's, and frees only the project's key.
    await process.lifetimes.end(project.programId, "released");
    expect(changes.at(-1)).toEqual({
      kind: "freed",
      name: "report",
      programId: project.programId,
      ownerUserId: null,
    });
    expect(ids.resolveMount(ADA, "report")).toBe(ada.programId);
    expect(ids.resolveMount(BOB, "report")).toBeNull();
  });

  it("resets only the caller's own key, and a member holding none frees nothing", async () => {
    const { durable, start } = await lane();
    const process = start();
    const ids = await process.recover();
    await durable.create(saved("q-project"));
    ids.marked("q-project", { persistence: "durable", invocation: null });
    ids.bindName("report", "q-project");
    const ada = await ids.createMarked({
      hint: "q",
      invocation: "ada",
      name: "report",
      ownerUserId: ADA,
    });
    if (!ada.ok) throw new Error("refused");

    expect(await ids.resetName(BOB, "report")).toEqual({ ok: true, programId: null });
    expect(ids.resolveName(null, "report")).toBe("q-project");
    expect((await durable.open("q-project"))?.name).toBe("report");

    expect(await ids.resetName(ADA, "report")).toEqual({ ok: true, programId: ada.programId });
    expect(process.lifetimes.has(ada.programId)).toBe(false);
    expect(ids.resolveMount(ADA, "report")).toBe("q-project");
    expect((await durable.open("q-project"))?.name).toBe("report");

    expect(await ids.resetName(null, "report")).toEqual({ ok: true, programId: "q-project" });
    expect(ids.resolveMount(ADA, "report")).toBeNull();
  });

  it("a member's lock on a name does not hold another owner's", async () => {
    const { start } = await lane();
    const ids = await start().recover();
    let release!: () => void;
    const held = ids.exclusiveName(
      ADA,
      "report",
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await expect(ids.exclusiveName(null, "report", async () => "ran")).resolves.toBe("ran");
    await expect(ids.exclusiveName(BOB, "report", async () => "ran")).resolves.toBe("ran");
    release();
    await held;
  });

  it("a restart restores each owner's saved name, and they cannot conflict", async () => {
    const { durable, start } = await lane();
    await durable.create(saved("q-project"));
    await durable.create(saved("q-ada", ADA));
    await durable.create(saved("q-bob", BOB));
    const ids = await start().recover();
    await ids.recoverNames();
    expect(ids.resolveName(null, "report")).toBe("q-project");
    expect(ids.resolveName(ADA, "report")).toBe("q-ada");
    expect(ids.resolveName(BOB, "report")).toBe("q-bob");
    expect(ids.resolveMount("user-cid", "report")).toBe("q-project");
    expect(ids.nameFor("q-bob")).toBe("report");
  });
});

describe("minted Program IDs", () => {
  it("keeps a 16-hex suffix within the 64-byte Program ID for any prompt", () => {
    const suffix = "0123456789abcdef";
    expect(mintProgramId("Which customers churned last month?", suffix)).toBe(
      `which-customers-churned-last-${suffix}`,
    );
    const digits = mintProgramId(`${"9".repeat(80)} plus more words`, suffix);
    expect(digits.startsWith("program-9")).toBe(true);
    expect(digits.length).toBeLessThanOrEqual(64);
    expect(mintProgramId("!!!", suffix)).toBe(`program-${suffix}`);
  });

  it("mints again while the ID collides with a marker, a durable head or a generation record", async () => {
    const { durable, generation, start } = await lane();
    await durable.create({
      programId: "q-durable",
      scope: "project",
      material: { text: "v" },
      selector: SELECTOR,
      compatibility: { verdict: "qualified", diagnostics: [] },
      interpreted: interpretedFixture("v"),
    });
    await generation.reserve({
      programId: "q-reserved",
      runId: "run-1",
      origin: "application",
      requestingBrowserClientId: null,
    });
    const process = start(["marked", "marked", "durable", "reserved", "free"]);
    const ids = await process.recover();
    expect(await ids.createMarked({ hint: "q", invocation: "first" })).toEqual({
      ok: true,
      programId: "q-marked",
      created: true,
    });
    await expect(ids.mint("q")).resolves.toBe("q-free");
  });
});

describe("marked creates", () => {
  it("returns the same program for a retried create invocation before a restart and KST_PROGRAM_ENDED after it", async () => {
    const { generation, start } = await lane();
    const before = start();
    const ids = await before.recover();
    // An attached agent's ephemeral create, keyed by its conversation invocation.
    const [first, concurrent] = await Promise.all([
      ids.createMarked({ hint: "churn report", invocation: INVOCATION }),
      ids.createMarked({ hint: "churn report", invocation: INVOCATION }),
    ]);
    expect(first).toEqual({ ok: true, programId: "churn-report-n1", created: true });
    expect(concurrent).toEqual(first);
    expect(await ids.createMarked({ hint: "churn report", invocation: INVOCATION })).toEqual({
      ok: true,
      programId: "churn-report-n1",
      created: false,
    });
    expect(before.lifetimes.has("churn-report-n1")).toBe(true);
    // The marker records the persistence and the creating invocation, never source.
    expect(await generation.open("churn-report-n1")).toEqual({
      programId: "churn-report-n1",
      reservation: null,
      conversation: null,
      creatingConversation: null,
      run: null,
      marker: { persistence: "ephemeral", invocation: `conversation:${INVOCATION}` },
      version: 1,
    });
    expect(ids.runRefusal("churn-report-n1")).toBeNull();

    const after = start();
    const restarted = await after.recover();
    const ended = {
      code: "KST_PROGRAM_ENDED",
      repair: { params: { reason: "restart", programId: "churn-report-n1" } },
    };
    expect(
      await restarted.createMarked({ hint: "churn report", invocation: INVOCATION }),
    ).toMatchObject({ ok: false, programId: "churn-report-n1", diagnostic: ended });
    expect(restarted.ended("churn-report-n1")).toMatchObject(ended);
    expect(restarted.createRefusal("churn-report-n1", null)).toMatchObject(ended);
    expect(restarted.runRefusal("churn-report-n1")).toMatchObject(ended);
    await expect(after.lifetimes.end("churn-report-n1", "discarded")).resolves.toMatchObject({
      ok: false,
      diagnostic: ended,
    });
    // A new invocation mints a fresh program; the ended ID is never reused.
    const fresh = await restarted.createMarked({
      hint: "churn report",
      invocation: `ati1_b3:${"8".repeat(32)}`,
    });
    expect(fresh).toMatchObject({ ok: true, created: true });
    expect(fresh.programId).not.toBe("churn-report-n1");
  });

  it("refuses the create when the marker does not write; the invocation then creates afresh", async () => {
    const { generation, start } = await lane();
    let failures = 1;
    const failing: Pick<FsProgramGenerationStore, "open" | "mark"> = {
      open: (programId) => generation.open(programId),
      mark: async (programId, marker) => {
        if (failures-- > 0)
          throw new ProgramGenerationStoreError("write-failed", "disk full", { programId });
        return generation.mark(programId, marker);
      },
    };
    const process = start([], failing);
    const ids = await process.recover();
    const refused = await ids.createMarked({ hint: "churn", invocation: INVOCATION });
    expect(refused).toMatchObject({
      ok: false,
      programId: null,
      diagnostic: {
        code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE",
        repair: { params: { reason: "write-failed", programId: "churn-n1" } },
      },
    });
    expect(process.lifetimes.has("churn-n1")).toBe(false);
    expect(ids.invocation("conversation", INVOCATION)).toBeUndefined();
    expect(await ids.createMarked({ hint: "churn", invocation: INVOCATION })).toEqual({
      ok: true,
      programId: "churn-n2",
      created: true,
    });
  });

  it("joins different creating invocations under a name and frees that binding on end", async () => {
    const { start } = await lane();
    const process = start();
    const ids = await process.recover();
    const [first, second] = await Promise.all([
      ids.createMarked({ hint: "churn", invocation: "first", name: "report:42" }),
      ids.createMarked({ hint: "churn", invocation: "second", name: "report:42" }),
    ]);
    expect(first).toMatchObject({ ok: true, created: true });
    expect(second.programId).toBe(first.programId);
    expect(ids.resolveName(null, "report:42")).toBe(first.programId);
    await process.lifetimes.end(first.programId!, "released");
    expect(ids.resolveName(null, "report:42")).toBeNull();
    const fresh = await ids.createMarked({ hint: "churn", invocation: "third", name: "report:42" });
    expect(fresh.programId).not.toBe(first.programId);
    expect(
      await ids.createMarked({ hint: "churn", invocation: "first", name: "report:42" }),
    ).toMatchObject({
      ok: false,
      programId: first.programId,
      diagnostic: { code: "KST_PROGRAM_ENDED" },
    });
    expect(
      await ids.createMarked({ hint: "churn", invocation: "second", name: "report:42" }),
    ).toMatchObject({
      ok: false,
      programId: first.programId,
      diagnostic: { code: "KST_PROGRAM_ENDED" },
    });
    expect(ids.resolveName(null, "report:42")).toBe(fresh.programId);
  });

  it("keeps a saved invocation replay from resurrecting a reset name", async () => {
    const { durable, start } = await lane();
    const process = start();
    const ids = await process.recover();
    const request = { hint: "churn", invocation: "first", name: "report" };
    const created = await ids.createMarked(request);
    if (!created.ok) throw new Error("create refused");
    expect(await ids.createMarked({ ...request, invocation: "joined" })).toEqual({
      ok: true,
      programId: created.programId,
      created: false,
    });
    await durable.create({
      programId: created.programId,
      name: request.name,
      scope: "project",
      material: { text: "v" },
      selector: SELECTOR,
      compatibility: { verdict: "qualified", diagnostics: [] },
      interpreted: interpretedFixture("v"),
    });
    ids.saved(created.programId);
    expect(await ids.resetName(null, request.name)).toEqual({
      ok: true,
      programId: created.programId,
    });
    expect(await ids.createMarked(request)).toEqual({
      ok: true,
      programId: created.programId,
      created: false,
    });
    expect(ids.resolveName(null, request.name)).toBeNull();
    expect((await durable.open(created.programId))?.name).toBeUndefined();
    const rebound = await ids.createMarked({ ...request, invocation: "second" });
    expect(rebound).toMatchObject({ ok: true, created: true });
    expect(rebound.programId).not.toBe(created.programId);
    expect(await ids.createMarked(request)).toEqual({
      ok: true,
      programId: created.programId,
      created: false,
    });
    expect(await ids.createMarked({ ...request, invocation: "joined" })).toEqual({
      ok: true,
      programId: created.programId,
      created: false,
    });
    expect(ids.resolveName(null, request.name)).toBe(rebound.programId);
    // Across restart, creator and joining invocations retain the saved ID; neither steals Q's name.
    if (!rebound.ok) throw new Error("rebind refused");
    await durable.create({
      programId: rebound.programId,
      name: request.name,
      scope: "project",
      material: { text: "next" },
      selector: SELECTOR,
      compatibility: { verdict: "qualified", diagnostics: [] },
      interpreted: interpretedFixture("v"),
    });
    ids.saved(rebound.programId);
    const after = start();
    const recovered = await after.recover();
    await recovered.recoverNames();
    for (const invocation of [request.invocation, "joined"]) {
      expect(await recovered.createMarked({ ...request, invocation })).toEqual({
        ok: true,
        programId: created.programId,
        created: false,
      });
    }
    expect(recovered.resolveName(null, request.name)).toBe(rebound.programId);
  });

  it("knows owners only once both startup rebuilds succeeded", async () => {
    const { durable, start } = await lane();
    const process = start();
    expect(process.ids.ownersKnown()).toBe(false);
    await process.recover();
    expect(process.ids.ownersKnown()).toBe(false);
    const list = vi.spyOn(durable, "list").mockRejectedValueOnce(new Error("names unreadable"));
    await expect(process.ids.recoverNames()).rejects.toThrow("names unreadable");
    expect(process.ids.ownersKnown()).toBe(false);
    list.mockRestore();
    await process.ids.recoverNames();
    expect(process.ids.ownersKnown()).toBe(true);
  });

  it("indexes a member's owner when the read settling their marker fails", async () => {
    const { generation, start } = await lane();
    const failing: Pick<FsProgramGenerationStore, "open" | "mark"> = {
      open: async (programId) => {
        throw new ProgramGenerationStoreError("read-failed", "unreadable", { programId });
      },
      mark: (programId, marker) => generation.mark(programId, marker),
    };
    const ids = await start([], failing).recover();
    const marker = { persistence: "ephemeral", invocation: null, ownerUserId: "ada" } as const;
    expect(await ids.settleMarker("unread", marker)).toBe(false);
    expect(ids.ownerOf("unread")).toBe("ada");
    expect(ids.ephemeral("unread")).toBe(false);
    expect(await ids.settleMarker("shared", { persistence: "durable", invocation: null })).toBe(
      false,
    );
    expect(ids.ownerOf("shared")).toBeNull();
  });

  it("starts a lifetime record with the reservation's origin, also for a landed marker it settles", async () => {
    const { generation, start } = await lane();
    const process = start();
    const ids = await process.recover();
    const started = vi.spyOn(process.lifetimes, "start");
    const marker = { persistence: "ephemeral", invocation: null } as const;
    ids.marked("app-direct", marker, "application");
    await generation.mark("app-landed", marker);
    expect(await ids.settleMarker("app-landed", marker, "application")).toBe(true);
    // A conversation create carries no origin.
    ids.marked("conversation-made", marker);
    expect(started.mock.calls).toEqual([
      ["app-direct", "application"],
      ["app-landed", "application"],
      ["conversation-made", undefined],
    ]);
  });

  it("refuses an uncertain marker write, then returns that program for the retried invocation", async () => {
    const { generation, start } = await lane();
    let uncertain = true;
    const flaky: Pick<FsProgramGenerationStore, "open" | "mark"> = {
      open: (programId) => generation.open(programId),
      mark: async (programId, marker) => {
        const record = await generation.mark(programId, marker);
        if (uncertain) {
          uncertain = false;
          throw new ProgramGenerationStoreError("write-failed", "not confirmed durable", {
            programId,
          });
        }
        return record;
      },
    };
    const process = start([], flaky);
    const ids = await process.recover();
    expect(
      await ids.createMarked({ hint: "churn", invocation: INVOCATION, name: "uncertain" }),
    ).toMatchObject({
      ok: false,
      programId: null,
      diagnostic: { code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE" },
    });
    expect(ids.resolveName(null, "uncertain")).toBe("churn-n1");
    expect(ids.invocation("conversation", INVOCATION)).toMatchObject({ programId: "churn-n1" });
    expect(await ids.createMarked({ hint: "churn", invocation: INVOCATION })).toEqual({
      ok: true,
      programId: "churn-n1",
      created: false,
    });
  });

  it("refuses every create until the registry has recovered", async () => {
    const { start } = await lane();
    const { ids } = start();
    expect(ids.recovered()).toBe(false);
    expect(ids.createRefusal("anything", null)).toMatchObject({
      code: "KST_PROGRAM_GENERATION_REFUSED",
      repair: { params: { reason: "generation-unavailable" } },
    });
    expect(ids.runRefusal("anything")).toMatchObject({ code: "KST_PROGRAM_GENERATION_REFUSED" });
    expect(await ids.createMarked({ hint: "x", invocation: INVOCATION })).toMatchObject({
      ok: false,
      programId: null,
      diagnostic: {
        code: "KST_PROGRAM_GENERATION_REFUSED",
        repair: { params: { reason: "generation-unavailable", programId: null } },
      },
    });
  });
});

describe("Program writes in the authoring gate", () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  const unlocked = {
    exclusive: (_programId, operation) => operation(),
    exclusiveName: (_owner, _name, operation) => operation(),
  } as Pick<ProgramIds, "exclusive" | "exclusiveName"> as ProgramIds;

  it("a dependency change waits for a program's write in flight", async () => {
    const gate = createMutationGateCounterV1();
    const ids = gateProgramWritesV1(unlocked, gate.shared);
    const order: string[] = [];
    let finish!: () => void;
    const write = ids.exclusive(mintProgramId("todo", "a1"), async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      order.push("write");
    });
    await tick();
    const change = gate.exclusive(async () => {
      order.push("change");
    });
    await tick();
    expect(order).toEqual([]);
    finish();
    await Promise.all([write, change]);
    expect(order).toEqual(["write", "change"]);
  });

  it("a name lock does not hold the gate, so a named create's write waits for a change queued under it", async () => {
    const gate = createMutationGateCounterV1();
    const ids = gateProgramWritesV1(unlocked, gate.shared);
    const order: string[] = [];
    let change!: Promise<void>;
    // The generation's named create: the name lock, an awaited mint, then the program's lock.
    const created = ids.exclusiveName(null, "todo", async () => {
      await tick();
      change = gate.exclusive(async () => {
        order.push("change");
      });
      return ids.exclusive(mintProgramId("todo", "a1"), async () => {
        order.push("write");
      });
    });
    await created;
    await change;
    expect(order).toEqual(["change", "write"]);
  });
});
