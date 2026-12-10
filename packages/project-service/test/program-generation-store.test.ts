import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  FsProgramGenerationStore,
  ProgramGenerationStoreError,
  programGenerationDirectory,
  programReservationState,
  ownProgramGenerationRecord,
  type ProgramReserveRequest,
} from "../src/program-generation-store.js";
import {
  acquireProjectMutationLease,
  type ProjectMutationLease,
  type ProjectMutationLeaseRoot,
} from "../src/mutation-lease.js";

const cleanup: string[] = [];
const leases: ProjectMutationLease[] = [];

afterEach(async () => {
  for (const lease of leases.splice(0).reverse()) await lease.close().catch(() => undefined);
  for (const path of cleanup.splice(0).reverse()) await rm(path, { recursive: true, force: true });
});

async function lane() {
  const root = await mkdtemp(join(tmpdir(), "karst-generation-store-"));
  cleanup.push(root);
  const project: ProjectMutationLeaseRoot = Object.freeze({
    root,
    karstDirectory: join(root, ".karst"),
  });
  await mkdir(join(project.karstDirectory, "state"), { recursive: true });
  const lease = await acquireProjectMutationLease(project);
  leases.push(lease);
  let tick = 0;
  // Stands in for the program store's head pointer, the only fulfilment authority.
  const heads = new Map<string, string>();
  // Stands in for the ID registry's run check.
  const refused = new Map<
    string,
    {
      code: string;
      fault: "user";
      message: string;
      repair: { id: string; params: Record<string, string> };
    }
  >();
  const create = () =>
    new FsProgramGenerationStore(project, lease, {
      programHead: async (programId) => heads.get(programId) ?? null,
      createCheck: (programId) => refused.get(programId) ?? null,
      now: () => `2026-10-01T00:00:${String(tick++).padStart(2, "0")}.000Z`,
    });
  return { project, heads, refused, create, store: create() };
}

const REV_1 = `mpr1_b3:${"1".repeat(32)}` as const;
const REV_9 = `mpr1_b3:${"9".repeat(32)}` as const;

const conversation = { sessionId: "session-1", path: ".karst/sessions/session-1.jsonl" };

function reserveRequest(overrides: Partial<ProgramReserveRequest> = {}): ProgramReserveRequest {
  return {
    programId: "todo-list",
    runId: "run-1",
    origin: "application",
    requestingBrowserClientId: "tab-1",
    ...overrides,
  };
}

async function refusalOf(operation: Promise<unknown>): Promise<string> {
  try {
    await operation;
  } catch (error) {
    expect(error).toBeInstanceOf(ProgramGenerationStoreError);
    return (error as ProgramGenerationStoreError).reason;
  }
  throw new Error("expected a refusal");
}

describe("program generation store", () => {
  it("stores the reserving run and derives fulfilment from the program head", async () => {
    const { store, heads } = await lane();
    expect(await store.open("todo-list")).toBeUndefined();

    const reserved = await store.reserve(reserveRequest());
    expect(reserved).toMatchObject({
      programId: "todo-list",
      reservation: { runId: "run-1" },
      conversation: null,
      creatingConversation: null,
      version: 1,
      run: {
        runId: "run-1",
        status: "running",
        submissions: 0,
        expectedHead: null,
        settledAt: null,
      },
    });
    expect(programReservationState(reserved, null)).toBe("pending");

    expect(await store.recordSubmission("todo-list", "run-1")).toBe(1);
    expect(await store.recordSubmission("todo-list", "run-1")).toBe(2);
    heads.set("todo-list", REV_1);

    const settled = await store.settle("todo-list", "run-1", {
      status: "settled",
      settledRevisionId: REV_1,
      diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT", reason: "warn" }],
    });
    expect(settled.reservation).toEqual({ runId: "run-1" });
    expect(programReservationState(settled, REV_1)).toBe("fulfilled");
    expect(settled.version).toBe(4);
    expect(settled.run).toMatchObject({
      status: "settled",
      submissions: 2,
      settledRevisionId: REV_1,
      diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT", reason: "warn" }],
    });
    expect(settled.run?.settledAt).not.toBeNull();
    expect(await store.open("todo-list")).toEqual(settled);
  });

  it("derives reservation state from the record and the head alone", () => {
    const run = (status: "running" | "cancelled") => ({ status }) as never;
    expect(programReservationState(undefined, null)).toBeNull();
    expect(programReservationState({ reservation: null, run: run("running") }, null)).toBeNull();
    expect(
      programReservationState({ reservation: { runId: "r" }, run: run("running") }, null),
    ).toBe("pending");
    expect(
      programReservationState({ reservation: { runId: "r" }, run: run("cancelled") }, null),
    ).toBe("unfulfilled");
    // A head written by any writer fulfils it, even while a later run is running.
    expect(
      programReservationState({ reservation: { runId: "r" }, run: run("running") }, REV_1),
    ).toBe("fulfilled");
  });

  it("allows a fresh reservation after a run ends without a head", async () => {
    const { store } = await lane();
    await store.reserve(reserveRequest());
    const settled = await store.settle("todo-list", "run-1", { status: "cancelled" });
    expect(programReservationState(settled, null)).toBe("unfulfilled");
    expect(settled.run?.status).toBe("cancelled");

    const again = await store.reserve(reserveRequest({ runId: "run-2" }));
    expect(again).toMatchObject({
      reservation: { runId: "run-2" },
      run: { runId: "run-2", status: "running" },
    });
  });

  it("refuses to reserve a program with a head, however its runs ended", async () => {
    const { store, heads } = await lane();
    await store.reserve(reserveRequest());
    heads.set("todo-list", REV_1);
    // Even a run that was not settled as saved cannot reopen an id the program store holds.
    await store.settle("todo-list", "run-1", { status: "interrupted" });
    expect(await refusalOf(store.reserve(reserveRequest({ runId: "run-2" })))).toBe(
      "program-exists",
    );

    const repair = await store.startRun({
      programId: "todo-list",
      runId: "run-3",
      origin: "helm-repair",
      requestingBrowserClientId: null,
      expectedHead: REV_1,
    });
    expect(repair).toMatchObject({
      reservation: { runId: "run-1" },
      conversation: null,
      run: { expectedHead: REV_1 },
    });
    expect(await refusalOf(store.reserve(reserveRequest({ runId: "run-4" })))).toBe("busy");
  });

  it("records a run for a program created without generation with a null reservation", async () => {
    const { store, heads } = await lane();
    heads.set("from-agent", REV_1);
    // The head is re-read under the program's lock: a run never starts against a moved head.
    expect(
      await refusalOf(
        store.startRun({
          programId: "from-agent",
          runId: "run-0",
          origin: "helm-repair",
          requestingBrowserClientId: null,
          expectedHead: REV_9,
        }),
      ),
    ).toBe("stale-head");
    heads.set("from-agent", REV_9);
    const started = await store.startRun({
      programId: "from-agent",
      runId: "run-1",
      origin: "helm-repair",
      requestingBrowserClientId: null,
      expectedHead: REV_9,
    });
    expect(started).toMatchObject({
      reservation: null,
      conversation: null,
      run: { status: "running" },
    });
    const settled = await store.settle("from-agent", "run-1", { status: "failed" });
    expect(settled.reservation).toBeNull();
    expect(programReservationState(settled, REV_9)).toBeNull();
  });

  it("refuses busy while a run is live", async () => {
    const { store } = await lane();
    await store.reserve(reserveRequest());
    expect(await refusalOf(store.reserve(reserveRequest({ runId: "run-2" })))).toBe("busy");
    expect(
      await refusalOf(
        store.startRun({
          programId: "todo-list",
          runId: "run-2",
          origin: "application",
          requestingBrowserClientId: null,
          expectedHead: null,
        }),
      ),
    ).toBe("busy");
    expect((await store.open("todo-list"))?.version).toBe(1);
  });

  it("holds reserve behind the program lock and re-reads the head after it", async () => {
    const { store, heads, create } = await lane();
    let reserved: Promise<unknown> | undefined;
    let settled = false;
    await store.exclusive("todo-list", async () => {
      // Another store instance over the same directory waits for this lock.
      reserved = create()
        .reserve(reserveRequest())
        .finally(() => {
          settled = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(settled).toBe(false);
      heads.set("todo-list", REV_1); // the holder's save lands before the lock is released
    });
    expect(await refusalOf(reserved!)).toBe("program-exists");
    expect(await store.open("todo-list")).toBeUndefined();
    // Locks are per program: another id is not held up.
    await store.exclusive("todo-list", async () => {
      expect((await store.reserve(reserveRequest({ programId: "other" }))).reservation).toEqual({
        runId: "run-1",
      });
    });
  });

  it("counts more than three standard calls and retains confirmed saves while the turn remains running", async () => {
    const { store, create, heads } = await lane();
    await store.reserve(reserveRequest());
    for (const expected of [1, 2, 3, 4, 5])
      expect(await store.recordSubmission("todo-list", "run-1")).toBe(expected);
    heads.set("todo-list", REV_1);
    await store.recordSave("todo-list", "run-1", REV_1);
    expect((await create().open("todo-list"))?.run).toMatchObject({
      status: "running",
      submissions: 5,
      settledRevisionId: REV_1,
      expectedHead: null,
    });
    heads.set("todo-list", REV_9);
    await store.recordSave("todo-list", "run-1", REV_9);
    expect((await store.open("todo-list"))?.run).toMatchObject({
      status: "running",
      settledRevisionId: REV_9,
    });
    const settled = await store.settle("todo-list", "run-1", {
      status: "settled",
      settledRevisionId: REV_9,
    });
    expect(programReservationState(settled, REV_9)).toBe("fulfilled");
  });

  it("refuses submissions and settlement for a run that is not the running run", async () => {
    const { store } = await lane();
    expect(await refusalOf(store.recordSubmission("todo-list", "run-1"))).toBe("not-found");
    await store.reserve(reserveRequest());
    expect(await refusalOf(store.recordSubmission("todo-list", "other-run"))).toBe(
      "run-not-running",
    );
    expect(await refusalOf(store.settle("todo-list", "other-run", { status: "cancelled" }))).toBe(
      "run-not-running",
    );
    await store.settle("todo-list", "run-1", { status: "cancelled" });
    expect(await refusalOf(store.recordSubmission("todo-list", "run-1"))).toBe("run-not-running");
    expect(
      await refusalOf(
        store.settle("todo-list", "run-1", { status: "settled", settledRevisionId: REV_1 }),
      ),
    ).toBe("run-not-running");
  });

  it("refuses inconsistent settle requests without writing", async () => {
    const { store } = await lane();
    await store.reserve(reserveRequest());
    expect(await refusalOf(store.settle("todo-list", "run-1", { status: "settled" }))).toBe(
      "invalid-request",
    );
    expect(
      await refusalOf(
        store.settle("todo-list", "run-1", { status: "failed", settledRevisionId: REV_1 }),
      ),
    ).toBe("invalid-request");
    expect(
      await refusalOf(
        store.settle("todo-list", "run-1", {
          status: "settled",
          settledRevisionId: "rev-1" as never,
        }),
      ),
    ).toBe("invalid-request");
    expect(
      await refusalOf(
        store.settle("todo-list", "run-1", { status: "failed", diagnostics: [{ code: "oops" }] }),
      ),
    ).toBe("invalid-request");
    expect(await refusalOf(store.reserve(reserveRequest({ programId: "Bad Id" })))).toBe(
      "invalid-request",
    );
    expect((await store.open("todo-list"))?.version).toBe(1);
  });

  it("interrupts every running run on startup recovery and leaves reservations as they were", async () => {
    const { store, heads } = await lane();
    await store.reserve(reserveRequest());
    await store.reserve(reserveRequest({ programId: "second", runId: "run-b" }));
    await store.startRun({
      programId: "third",
      runId: "run-c",
      origin: "helm-repair",
      requestingBrowserClientId: null,
      expectedHead: null,
    });
    await store.reserve(reserveRequest({ programId: "done", runId: "run-d" }));
    heads.set("done", REV_1);
    await store.settle("done", "run-d", { status: "settled", settledRevisionId: REV_1 });

    const changed = await store.interruptRunning();
    expect(changed.map((record) => record.programId)).toEqual(["second", "third", "todo-list"]);
    for (const record of changed) {
      expect(record.run?.status).toBe("interrupted");
      expect(record.run?.settledAt).not.toBeNull();
    }
    expect(changed.find((record) => record.programId === "third")?.reservation).toBeNull();
    const todo = changed.find((record) => record.programId === "todo-list")!;
    expect(todo.reservation).toEqual({ runId: "run-1" });
    expect(programReservationState(todo, null)).toBe("unfulfilled");
    expect((await store.open("done"))?.run?.status).toBe("settled");
    expect(await store.interruptRunning()).toEqual([]);
    expect(
      (await store.list()).map((entry) =>
        entry.kind === "record" ? entry.record.programId : entry.file,
      ),
    ).toEqual(["done", "second", "third", "todo-list"]);
  });

  it("links a conversation and refuses an unknown program", async () => {
    const { store } = await lane();
    expect(await refusalOf(store.linkConversation("todo-list", conversation))).toBe("not-found");
    await store.reserve(reserveRequest({ creatingConversation: { attachmentKey: "attach-1" } }));
    const linked = await store.linkConversation("todo-list", conversation);
    expect(linked).toMatchObject({
      conversation,
      creatingConversation: { attachmentKey: "attach-1" },
      version: 2,
    });
  });

  it("creates a link-only record on request, keeps a pathless link and refuses another conversation's", async () => {
    const { store, create } = await lane();
    const minted = { sessionId: "minted-1" };
    expect(
      await store.linkConversation("board", minted, undefined, { createRecord: true }),
    ).toMatchObject({
      programId: "board",
      reservation: null,
      conversation: minted,
      creatingConversation: null,
      run: null,
      version: 1,
    });
    // A minted link has no path until its Pi first starts; it decodes without one.
    const reread = await create().open("board");
    expect(reread?.conversation).toEqual(minted);
    expect(Object.hasOwn(reread!.conversation!, "path")).toBe(false);
    // Its Pi start adds the path; another conversation never replaces the link.
    const started = { sessionId: "minted-1", path: ".karst/sessions/minted-1.jsonl" };
    expect((await store.linkConversation("board", started)).conversation).toEqual(started);
    expect(await refusalOf(store.linkConversation("board", { sessionId: "other" }))).toBe(
      "conflict",
    );
    expect((await store.open("board"))?.conversation).toEqual(started);
  });

  it("a reservation keeps the stored link: only linkConversation writes one", async () => {
    const { store } = await lane();
    const minted = { sessionId: "minted-1" };
    await store.linkConversation("todo-list", minted, undefined, { createRecord: true });
    expect((await store.reserve(reserveRequest())).conversation).toEqual(minted);
    await store.settle("todo-list", "run-1", { status: "cancelled" });
    expect((await store.reserve(reserveRequest({ runId: "run-2" }))).conversation).toEqual(minted);
  });

  it("refuses a malformed record file, never resets it, and lists it as one unreadable row", async () => {
    const { project, store } = await lane();
    await store.reserve(reserveRequest());
    await store.reserve(reserveRequest({ programId: "healthy", runId: "run-h" }));
    const directory = programGenerationDirectory(project.karstDirectory);
    const path = join(directory, "todo-list.json");
    const original = await readFile(path, "utf8");

    for (const damaged of ["{not json\n", original.replace('"running"', '"bogus"')]) {
      await writeFile(path, damaged);
      expect(await refusalOf(store.open("todo-list"))).toBe("record-malformed");
      expect(await refusalOf(store.reserve(reserveRequest({ runId: "run-2" })))).toBe(
        "record-malformed",
      );
      const entries = await store.list();
      expect(entries.map((entry) => entry.kind)).toEqual(["record", "unreadable"]);
      expect(entries[1]).toMatchObject({
        kind: "unreadable",
        programId: "todo-list",
        file: "todo-list.json",
        error: { reason: "record-malformed" },
      });
      // Recovery interrupts the readable run and leaves the damaged file for an operator.
      const interrupted = await store.interruptRunning();
      expect(interrupted.map((record) => record.programId)).toEqual(
        damaged === "{not json\n" ? ["healthy"] : [],
      );
      expect(await readFile(path, "utf8")).toBe(damaged);
    }

    await writeFile(join(directory, "Not%20An%20Id.json"), original);
    expect(
      (await store.list()).find(
        (entry) => entry.kind === "unreadable" && entry.file === "Not%20An%20Id.json",
      ),
    ).toMatchObject({ kind: "unreadable", programId: null, error: { reason: "record-malformed" } });
  });

  it("refuses a record file whose identity names another program", async () => {
    const { project, store } = await lane();
    await store.reserve(reserveRequest());
    const directory = programGenerationDirectory(project.karstDirectory);
    await writeFile(
      join(directory, "other.json"),
      await readFile(join(directory, "todo-list.json")),
    );
    expect(await refusalOf(store.open("other"))).toBe("record-malformed");
  });

  it("refuses a stale expected version as conflict", async () => {
    const { store } = await lane();
    const first = await store.reserve(reserveRequest());
    await store.settle("todo-list", "run-1", { status: "cancelled" });
    expect(
      await refusalOf(store.reserve(reserveRequest({ runId: "run-2", expectedVersion: null }))),
    ).toBe("conflict");
    const second = await store.reserve(
      reserveRequest({ runId: "run-2", expectedVersion: first.version + 1 }),
    );
    await store.recordSubmission("todo-list", "run-2", second.version);
    expect(await refusalOf(store.recordSubmission("todo-list", "run-2", second.version))).toBe(
      "conflict",
    );
    expect(
      await refusalOf(
        store.settle("todo-list", "run-2", { status: "cancelled", expectedVersion: 1 }),
      ),
    ).toBe("conflict");
    expect((await store.open("todo-list"))?.run?.submissions).toBe(1);
  });

  it("serializes concurrent writers from separate store instances", async () => {
    const { create } = await lane();
    const left = create();
    const right = create();
    const results = await Promise.allSettled([
      left.reserve(reserveRequest({ runId: "run-left" })),
      right.reserve(reserveRequest({ runId: "run-right" })),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find(
      (result) => result.status === "rejected",
    ) as PromiseRejectedResult;
    expect((rejected.reason as ProgramGenerationStoreError).reason).toBe("busy");

    const winner = (await left.open("todo-list"))!;
    await Promise.all(
      Array.from({ length: 3 }, (_, index) =>
        (index % 2 === 0 ? left : right).recordSubmission("todo-list", winner.run!.runId),
      ),
    );
    const after = (await right.open("todo-list"))!;
    expect(after.run?.submissions).toBe(3);
    expect(after.version).toBe(winner.version + 3);
  });

  it("persists across new store instances", async () => {
    const { project, create } = await lane();
    const first = create();
    await first.reserve(reserveRequest());
    await first.recordSubmission("todo-list", "run-1");
    await first.settle("todo-list", "run-1", { status: "settled", settledRevisionId: REV_1 });

    const second = create();
    expect(await second.open("todo-list")).toEqual(await first.open("todo-list"));
    expect(await second.list()).toEqual([
      { kind: "record", record: await first.open("todo-list") },
    ]);
    expect(programGenerationDirectory(project.karstDirectory)).toBe(
      join(project.karstDirectory, "state", "programs", "generation"),
    );
  });
});

describe("host-minted ID markers", () => {
  const ENDED = {
    code: "KST_PROGRAM_ENDED",
    fault: "user" as const,
    message: "ended",
    repair: { id: "generate-fresh-program", params: { reason: "restart", programId: "todo-list" } },
  };

  it("writes the marker with the reservation and keeps it through runs, settlement and re-reservation", async () => {
    const { store, create } = await lane();
    const marker = { persistence: "ephemeral" as const, invocation: "req-1" };
    await store.reserve(reserveRequest({ marker, expectedVersion: null }));
    await store.settle("todo-list", "run-1", { status: "cancelled" });
    // A later reservation cannot replace the first marker.
    await store.reserve(
      reserveRequest({ runId: "run-2", marker: { persistence: "durable", invocation: "req-2" } }),
    );
    await store.settle("todo-list", "run-2", { status: "failed" });
    const reopened = await create().open("todo-list");
    expect(reopened).toMatchObject({
      marker,
      reservation: { runId: "run-2" },
      run: { status: "failed" },
    });
    expect(
      (await create().list()).map((entry) =>
        entry.kind === "record" ? entry.record.marker : null,
      ),
    ).toEqual([marker]);
    // A record without a marker decodes as before.
    await store.reserve(reserveRequest({ programId: "plain" }));
    expect(await store.open("plain")).not.toHaveProperty("marker");
  });

  it("marks a conversation's create without a run, once", async () => {
    const { store } = await lane();
    const marker = { persistence: "ephemeral" as const, invocation: "ati1_b3:" + "1".repeat(32) };
    await expect(store.mark("todo-list", marker)).resolves.toMatchObject({
      marker,
      reservation: null,
      run: null,
      version: 1,
    });
    await expect(store.mark("todo-list", marker)).rejects.toMatchObject({ reason: "conflict" });
  });

  it("refuses reserve and startRun with no durable head when the ID check refuses, and not once a head exists", async () => {
    const { store, heads, refused } = await lane();
    refused.set("todo-list", ENDED);
    await expect(store.reserve(reserveRequest())).rejects.toMatchObject({
      reason: "id-refused",
      diagnostic: ENDED,
    });
    await expect(
      store.startRun({
        programId: "todo-list",
        runId: "run-1",
        origin: "application",
        requestingBrowserClientId: null,
        expectedHead: null,
      }),
    ).rejects.toMatchObject({ reason: "id-refused" });
    expect(await store.open("todo-list")).toBeUndefined();
    // A durable head always overrides the marker.
    heads.set("todo-list", REV_1);
    await expect(
      store.startRun({
        programId: "todo-list",
        runId: "run-1",
        origin: "application",
        requestingBrowserClientId: null,
        expectedHead: REV_1,
      }),
    ).resolves.toMatchObject({ run: { status: "running" } });
  });

  it("decodes only an exact marker", () => {
    const record = {
      programId: "todo-list",
      reservation: null,
      conversation: null,
      creatingConversation: null,
      run: null,
      version: 1,
    };
    expect(
      ownProgramGenerationRecord({
        ...record,
        marker: { persistence: "durable", invocation: null },
      }).marker,
    ).toEqual({ persistence: "durable", invocation: null });
    for (const marker of [
      { persistence: "forever", invocation: null },
      { persistence: "ephemeral" },
      { persistence: "ephemeral", invocation: "" },
      { persistence: "ephemeral", invocation: null, source: "x" },
    ]) {
      expect(() => ownProgramGenerationRecord({ ...record, marker })).toThrow(TypeError);
    }
  });
});
