import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { exactOwnRecord } from "../src/atomic-store.js";
import {
  createProgramLifetimes,
  type ProgramLifetimeChange,
  type ProgramLifetimes,
} from "../src/program-lifetimes.js";
import { ownProgramId } from "@karst/authoring-surface/program-id";
import {
  FsProgramStore,
  ProgramStoreError,
  type AcceptedProjectRevisionSelectorV2,
  type ProgramMaterialCodec,
  type ProjectInstanceId,
} from "../src/program-store.js";
import { acquireProjectMutationLease, type ProjectMutationLease } from "../src/mutation-lease.js";
import { interpretedFixture } from "./helpers/program-interpreted-fixture.js";

const cleanup: string[] = [];
const leases: ProjectMutationLease[] = [];

afterEach(async () => {
  for (const lease of leases.splice(0).reverse()) await lease.close().catch(() => undefined);
  for (const path of cleanup.splice(0).reverse()) await rm(path, { recursive: true, force: true });
});

interface TestMaterial {
  readonly text: string;
}

const MATERIAL: ProgramMaterialCodec<TestMaterial> = {
  own(value) {
    const row = exactOwnRecord(value, ["text"], [], "test material");
    if (typeof row.text !== "string") throw new TypeError("test material text must be a string");
    return Object.freeze({ text: row.text });
  },
  moduleTexts: (material) => [material.text],
  maxCanonicalBytes: 1024,
};

const SELECTOR = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
} as AcceptedProjectRevisionSelectorV2;

const P1 = ownProgramId("churn-query-1a2b3c");
const P2 = ownProgramId("churn-chart-4d5e6f");

/** The project's durable program store, as the service opens it. */
async function durableStore(): Promise<FsProgramStore<TestMaterial>> {
  const root = await mkdtemp(join(tmpdir(), "karst-program-lifetimes-"));
  cleanup.push(root);
  const project = Object.freeze({ root, karstDirectory: join(root, ".karst") });
  await mkdir(join(project.karstDirectory, "state"), { recursive: true });
  const lease = await acquireProjectMutationLease(project);
  leases.push(lease);
  return new FsProgramStore(project, lease, {
    projectId: "local-app:alpha" as ProjectInstanceId,
    material: MATERIAL,
  });
}

async function lifetimes(marked: ReadonlySet<string> = new Set()): Promise<{
  owner: ProgramLifetimes;
  store: FsProgramStore<TestMaterial>;
  changes: ProgramLifetimeChange[];
}> {
  const store = await durableStore();
  const owner = createProgramLifetimes({
    durable: store,
    marked: (programId) => marked.has(programId),
  });
  const changes: ProgramLifetimeChange[] = [];
  owner.subscribe((change) => changes.push(change));
  return { owner, store, changes };
}

function ends(changes: readonly ProgramLifetimeChange[]) {
  return changes.map((change) => ({ programId: change.programId, cause: change.cause }));
}

describe("ephemeral program lifetime records", () => {
  it("release ends an application-created program; later references report KST_PROGRAM_ENDED released", async () => {
    const { owner, changes } = await lifetimes();
    owner.start(P1);

    await expect(owner.end(P1, "released")).resolves.toMatchObject({
      ok: true,
      programId: P1,
      persistence: "ephemeral",
    });

    const ended = changes[0];
    if (ended === undefined) throw new Error("release emitted no change");
    expect(ended).toMatchObject({
      programId: P1,
      cause: "released",
      diagnostic: {
        code: "KST_PROGRAM_ENDED",
        repair: { params: { reason: "released", programId: P1 } },
      },
    });
    expect(owner.ended(P1)).toEqual(ended.diagnostic);
    // An ended ID is never reopened.
    expect(() => owner.start(P1)).toThrow(/never reused/u);
  });

  it("release of a saved program changes nothing and reports durable", async () => {
    const { owner, store, changes } = await lifetimes();
    const saved = ownProgramId("saved-report-7a8b9c");
    const created = await store.create({
      programId: saved,
      scope: "project",
      material: { text: "v1" },
      selector: SELECTOR,
      compatibility: { verdict: "qualified", diagnostics: [] },
      interpreted: interpretedFixture("v1"),
    });
    if (created.kind !== "saved") throw new Error("durable create refused");
    owner.start(P1);

    await expect(owner.end(saved, "released")).resolves.toEqual({
      ok: true,
      programId: saved,
      persistence: "durable",
    });
    await expect(owner.end(saved, "discarded")).resolves.toEqual({
      ok: true,
      programId: saved,
      persistence: "durable",
    });

    expect((await store.open(saved))?.head.revisionId).toBe(created.program.head.revisionId);
    expect(owner.ended(saved)).toBeNull();
    expect(owner.has(P1)).toBe(true);
    expect(ends(changes)).toEqual([]);
  });

  it("ends a program once: a repeated or concurrent end reports KST_PROGRAM_ENDED with the first cause", async () => {
    const { owner, changes } = await lifetimes();
    owner.start(P1);

    const [first, concurrent] = await Promise.all([
      owner.end(P1, "released"),
      owner.end(P1, "discarded"),
    ]);
    const repeated = await owner.end(P1, "released");

    expect(first).toMatchObject({ ok: true, programId: P1, persistence: "ephemeral" });
    for (const later of [concurrent, repeated]) {
      expect(later).toMatchObject({
        ok: false,
        programId: P1,
        diagnostic: {
          code: "KST_PROGRAM_ENDED",
          repair: { params: { reason: "released", programId: P1 } },
        },
      });
    }
    expect(ends(changes)).toEqual([{ programId: P1, cause: "released" }]);
  });

  it("runs every teardown step on end, reports failures and never leaves an unhandled rejection", async () => {
    const store = await durableStore();
    const reported: { owner: string; message: string }[] = [];
    const owner = createProgramLifetimes({
      durable: store,
      teardownFailed: (failure) =>
        reported.push({ owner: failure.owner, message: (failure.error as Error).message }),
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      let drained!: () => void;
      const drain = new Promise<void>((resolve) => {
        drained = resolve;
      });
      const ran: string[] = [];
      owner.teardown("sync", (change) => {
        ran.push(`sync:${change.programId}:${change.cause}`);
      });
      owner.teardown("draining", async (change) => {
        ran.push(`draining:${change.programId}`);
        await drain;
      });
      owner.teardown("throws", () => {
        throw new Error("sync teardown failed");
      });
      owner.teardown("rejects", async () => {
        throw new Error("async teardown failed");
      });
      // An observer's failure is swallowed; a teardown step's never is.
      owner.subscribe(() => {
        throw new Error("observer");
      });
      owner.start(P1);
      owner.start(P2);

      const result = await owner.end(P1, "released");
      // Answered once the record is gone and every step started, before the drain finished.
      if (!result.ok || result.persistence !== "ephemeral") throw new Error(JSON.stringify(result));
      expect(owner.has(P1)).toBe(false);
      expect(ran).toEqual([`sync:${P1}:released`, `draining:${P1}`]);
      let settled = false;
      void result.teardown.then(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(settled).toBe(false);
      drained();
      const failures = await result.teardown;
      expect(
        failures.map((failure) => [
          failure.programId,
          failure.owner,
          (failure.error as Error).message,
        ]),
      ).toEqual([
        [P1, "throws", "sync teardown failed"],
        [P1, "rejects", "async teardown failed"],
      ]);
      expect(reported).toEqual([
        { owner: "throws", message: "sync teardown failed" },
        { owner: "rejects", message: "async teardown failed" },
      ]);
      // Ending P1 tore down nothing of P2: no step saw it, it is live and not ended, and its own end
      // still runs every step for it.
      expect(ran.filter((entry) => entry.includes(P2))).toEqual([]);
      expect(owner.has(P2)).toBe(true);
      expect(owner.ended(P2)).toBeNull();
      const second = await owner.end(P2, "discarded");
      if (!second.ok || second.persistence !== "ephemeral") throw new Error(JSON.stringify(second));
      expect((await second.teardown).map((failure) => [failure.programId, failure.owner])).toEqual([
        [P2, "throws"],
        [P2, "rejects"],
      ]);
      expect(ran.slice(2)).toEqual([`sync:${P2}:discarded`, `draining:${P2}`]);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("an ID with no record and no durable head reports KST_PROGRAM_HEAD_CONFLICT missing", async () => {
    const { owner, changes } = await lifetimes();

    await expect(owner.end(P1, "released")).resolves.toMatchObject({
      ok: false,
      programId: P1,
      diagnostic: {
        code: "KST_PROGRAM_HEAD_CONFLICT",
        repair: { params: { reason: "missing", programId: P1, currentHead: null } },
      },
    });
    expect(changes).toEqual([]);
  });

  it("an ID with an ephemeral marker but no record (a restart ended it) reports KST_PROGRAM_ENDED restart", async () => {
    const { owner, changes } = await lifetimes(new Set([P1]));

    await expect(owner.end(P1, "released")).resolves.toMatchObject({
      ok: false,
      programId: P1,
      diagnostic: {
        code: "KST_PROGRAM_ENDED",
        repair: { id: "generate-fresh-program", params: { reason: "restart", programId: P1 } },
      },
    });
    await expect(owner.end(P2, "discarded")).resolves.toMatchObject({
      ok: false,
      diagnostic: { code: "KST_PROGRAM_HEAD_CONFLICT" },
    });
    expect(changes).toEqual([]);
  });

  it("a durable store fault while reading the head refuses with the store diagnostic and ends nothing", async () => {
    const diagnostic = {
      code: "KST_PROGRAM_STORE_RECORD_INVALID" as const,
      fault: "system" as const,
      message: "Program NF record refused (read-failed)",
      repair: {
        id: "report-system-fault" as const,
        params: { reason: "read-failed" as const, record: "program" as const },
      },
    };
    const owner = createProgramLifetimes({
      durable: {
        open: async () => {
          throw new ProgramStoreError(diagnostic);
        },
      },
    });
    const changes: ProgramLifetimeChange[] = [];
    owner.subscribe((change) => changes.push(change));

    await expect(owner.end(P1, "released")).resolves.toEqual({
      ok: false,
      programId: P1,
      diagnostic,
    });
    expect(changes).toEqual([]);
  });
});

describe("saving a live program", () => {
  it("drops a saved record without ending it, and an end arriving during the save waits for it", async () => {
    const durable = await durableStore();
    const lifetimes = createProgramLifetimes({ durable });
    const changes: ProgramLifetimeChange[] = [];
    const steps: string[] = [];
    lifetimes.subscribe((change) => changes.push(change));
    lifetimes.teardown("probe", (change) => {
      steps.push(change.programId);
    });
    lifetimes.start(P1);
    lifetimes.start(P2);

    // The save holds its gate until its pointer committed; the end (a Discard) waits behind it.
    let commit!: () => void;
    const committed = new Promise<void>((resolve) => {
      commit = resolve;
    });
    const saving = lifetimes.saving(P1, async () => {
      await committed;
      expect(
        await durable.create({
          programId: P1,
          scope: "project",
          material: { text: "v1" },
          selector: SELECTOR,
          compatibility: { verdict: "qualified", diagnostics: [] },
          interpreted: interpretedFixture("v1"),
        }),
      ).toMatchObject({ kind: "saved" });
      return lifetimes.saved(P1);
    });
    const ending = lifetimes.end(P1, "discarded");
    await Promise.resolve();
    expect(lifetimes.has(P1)).toBe(true);
    commit();
    expect(await saving).toBe(true);
    // Saved: no teardown, no event, never ended; the end and every later one report durable.
    expect(await ending).toEqual({ ok: true, programId: P1, persistence: "durable" });
    expect(await lifetimes.end(P1, "released")).toEqual({
      ok: true,
      programId: P1,
      persistence: "durable",
    });
    expect([lifetimes.has(P1), lifetimes.ended(P1), changes, steps]).toEqual([false, null, [], []]);
    expect(lifetimes.saved(P1)).toBe(false);
    // Another program is untouched, and a refused save leaves its record for the end.
    expect(await lifetimes.saving(P2, async () => "refused")).toBe("refused");
    expect(await lifetimes.end(P2, "discarded")).toMatchObject({
      ok: true,
      persistence: "ephemeral",
    });
    expect(steps).toEqual([P2]);
  });

  it("resolves an uncertain save before deciding, and refuses the end while it cannot", async () => {
    const durable = await durableStore();
    let resolve: () => Promise<void> = async () => undefined;
    const lifetimes = createProgramLifetimes({
      durable,
      resolveSave: () => resolve(),
    });
    lifetimes.start(P1);
    const fault = new ProgramStoreError({
      code: "KST_PROGRAM_SAVE_UNSETTLED",
      fault: "system",
      message: "unconfirmed",
      repair: { id: "retry-program-save", params: { outcome: "unknown", programId: P1 } },
    });
    resolve = async () => {
      throw fault;
    };
    expect(await lifetimes.end(P1, "discarded")).toEqual({
      ok: false,
      programId: P1,
      diagnostic: fault.diagnostic,
    });
    expect(lifetimes.has(P1)).toBe(true);
    // Resolved as committed: the resolver completed the save, so the end finds a durable program.
    resolve = async () => {
      lifetimes.saved(P1);
    };
    await durable.create({
      programId: P1,
      scope: "project",
      material: { text: "v1" },
      selector: SELECTOR,
      compatibility: { verdict: "qualified", diagnostics: [] },
      interpreted: interpretedFixture("v1"),
    });
    expect(await lifetimes.end(P1, "discarded")).toEqual({
      ok: true,
      programId: P1,
      persistence: "durable",
    });
  });

  it("a save arriving while an end resolves an uncertain save waits for the end and finds the program ended", async () => {
    const durable = await durableStore();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const lifetimes = createProgramLifetimes({ durable, resolveSave: () => held });
    lifetimes.start(P1);

    // The Discard is resolving an earlier uncertain save (pointer absent); a retried save arrives.
    const ending = lifetimes.end(P1, "discarded");
    const seen: boolean[] = [];
    const retry = lifetimes.saving(P1, async () => {
      seen.push(lifetimes.has(P1));
      return lifetimes.saved(P1);
    });
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(seen).toEqual([]);
    release();
    // The end decided on the live record; the retry then runs against an ended program.
    expect(await ending).toMatchObject({ ok: true, programId: P1, persistence: "ephemeral" });
    expect(await retry).toBe(false);
    expect(seen).toEqual([false]);
    expect(lifetimes.ended(P1)).toMatchObject({
      code: "KST_PROGRAM_ENDED",
      repair: { params: { reason: "discarded" } },
    });
  });
});

/** A schedule the case moves by hand. */
function manualClock() {
  let now = 0;
  const timers = new Set<{ readonly at: number; readonly run: () => void }>();
  return {
    now: () => now,
    schedule(delayMs: number, run: () => void) {
      const timer = { at: now + delayMs, run };
      timers.add(timer);
      return () => {
        timers.delete(timer);
      };
    },
    pending: () => timers.size,
    advance(ms: number) {
      now += ms;
      for (const timer of [...timers].sort((left, right) => left.at - right.at)) {
        if (timer.at > now || !timers.has(timer)) continue;
        timers.delete(timer);
        timer.run();
      }
    },
  };
}

describe("references of an application-created program", () => {
  /** Lifetimes whose program grace is 1 s on a clock the case moves. */
  async function graced(resolveSave?: () => Promise<void>) {
    const store = await durableStore();
    const clock = manualClock();
    const owner = createProgramLifetimes({
      durable: store,
      clock,
      programGraceMs: 1_000,
      ...(resolveSave === undefined ? {} : { resolveSave }),
    });
    const changes: ProgramLifetimeChange[] = [];
    owner.subscribe((change) => changes.push(change));
    /** Moves the clock, then lets an end it started answer. */
    const advance = async (ms: number) => {
      clock.advance(ms);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    };
    return { owner, store, clock, changes, advance };
  }

  it("a reload or a second page keeps it; once nothing has it open for the grace it ends closed", async () => {
    const { owner, changes, advance } = await graced();
    owner.start(P1, "application");
    const creator = owner.reference(P1);
    await advance(5_000);
    // A reload: the old document releases, the new one opens it again within the grace.
    creator();
    await advance(900);
    const reloaded = owner.reference(P1);
    await advance(5_000);
    // A second tab opens it, and the first one closes; a repeated release counts once.
    const second = owner.reference(P1);
    reloaded();
    reloaded();
    await advance(5_000);
    expect([owner.has(P1), ends(changes)]).toEqual([true, []]);
    // Every page closed: the grace runs out.
    second();
    await advance(999);
    expect(owner.has(P1)).toBe(true);
    await advance(1);
    expect(ends(changes)).toEqual([{ programId: P1, cause: "closed" }]);
    expect(owner.ended(P1)).toEqual({
      code: "KST_PROGRAM_ENDED",
      fault: "user",
      message: `Program ${P1} has ended because no page had it open for 10 minutes; generate a fresh program`,
      repair: { id: "generate-fresh-program", params: { reason: "closed", programId: P1 } },
    });
    // A reference to an ended program holds nothing, and its release starts no grace.
    owner.reference(P1)();
    await advance(5_000);
    expect(ends(changes)).toEqual([{ programId: P1, cause: "closed" }]);
  });

  it("a program nothing ever opens ends a grace after its start", async () => {
    const { owner, changes, advance } = await graced();
    owner.start(P1, "application");
    await advance(1_000);
    expect(ends(changes)).toEqual([{ programId: P1, cause: "closed" }]);
  });

  it("release inside the grace ends it once; the grace then ends nothing", async () => {
    const { owner, changes, advance, clock } = await graced();
    owner.start(P1, "application");
    await advance(500);
    expect(await owner.end(P1, "released")).toMatchObject({ ok: true, persistence: "ephemeral" });
    expect(clock.pending()).toBe(0);
    await advance(5_000);
    expect(ends(changes)).toEqual([{ programId: P1, cause: "released" }]);
    expect(await owner.end(P1, "released")).toMatchObject({
      ok: false,
      diagnostic: { code: "KST_PROGRAM_ENDED", repair: { params: { reason: "released" } } },
    });
  });

  it("a save inside the grace keeps it, also a save the grace's end waits for", async () => {
    const { owner, store, changes, advance, clock } = await graced();
    const durable = (programId: typeof P1) =>
      store.create({
        programId,
        scope: "project",
        material: { text: "v1" },
        selector: SELECTOR,
        compatibility: { verdict: "qualified", diagnostics: [] },
        interpreted: interpretedFixture("v1"),
      });
    owner.start(P1, "application");
    await advance(500);
    await owner.saving(P1, async () => {
      await durable(P1);
      return owner.saved(P1);
    });
    expect(clock.pending()).toBe(0);
    // The grace runs out while the second program's save is in flight: the end waits for it and
    // finds a saved program.
    owner.start(P2, "application");
    let finish!: () => void;
    const finishing = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const saving = owner.saving(P2, async () => {
      await finishing;
      await durable(P2);
      return owner.saved(P2);
    });
    await advance(1_000);
    finish();
    expect(await saving).toBe(true);
    await advance(5_000);
    expect([ends(changes), owner.ended(P1), owner.ended(P2)]).toEqual([[], null, null]);
  });

  it("counts no references for a program another origin created", async () => {
    const { owner, changes, advance, clock } = await graced();
    // A Helm conversation create, a `helm-repair` reservation and an attached agent's create.
    owner.start(P1);
    owner.start(P2, "helm-repair");
    owner.reference(P1)();
    await advance(60_000);
    expect([owner.has(P1), owner.has(P2), ends(changes), clock.pending()]).toEqual([
      true,
      true,
      [],
      0,
    ]);
    // A reference to a program with no record holds nothing.
    owner.reference(ownProgramId("never-started-7f7f7f"))();
    expect(clock.pending()).toBe(0);
  });

  it("a grace whose end is refused runs again, and the next one ends it", async () => {
    let refuse = true;
    const { owner, changes, advance, clock } = await graced(async () => {
      if (!refuse) return;
      refuse = false;
      throw new ProgramStoreError({
        code: "KST_PROGRAM_SAVE_UNSETTLED",
        fault: "system",
        message: "unconfirmed",
        repair: { id: "retry-program-save", params: { outcome: "unknown", programId: P1 } },
      });
    });
    owner.start(P1, "application");
    await advance(1_000);
    // The store could not settle an earlier save: the program stays, and its grace starts again.
    expect([owner.has(P1), ends(changes), clock.pending()]).toEqual([true, [], 1]);
    await advance(1_000);
    expect(ends(changes)).toEqual([{ programId: P1, cause: "closed" }]);
  });

  it("a page that opens the program while the grace's end waits for a save keeps it", async () => {
    const { owner, changes, advance, clock } = await graced();
    owner.start(P1, "application");
    let finish!: () => void;
    const finishing = new Promise<void>((resolve) => {
      finish = resolve;
    });
    // A save that does not land: the program stays unsaved.
    const saving = owner.saving(P1, async () => {
      await finishing;
      return false;
    });
    await advance(1_000);
    const page = owner.reference(P1);
    finish();
    expect(await saving).toBe(false);
    await advance(5_000);
    expect([owner.has(P1), ends(changes), clock.pending()]).toEqual([true, [], 0]);
    // The page closes: the grace runs from now.
    page();
    await advance(1_000);
    expect(ends(changes)).toEqual([{ programId: P1, cause: "closed" }]);
  });

  it("a page that opens and closes the program while the grace's end waits for a save gets a full grace", async () => {
    const { owner, changes, advance, clock } = await graced();
    owner.start(P1, "application");
    let finish!: () => void;
    const finishing = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const saving = owner.saving(P1, async () => {
      await finishing;
      return false;
    });
    await advance(1_000);
    // Opened and closed while the end waits: a fresh grace runs from the close.
    owner.reference(P1)();
    await advance(500);
    finish();
    expect(await saving).toBe(false);
    await advance(0);
    expect([owner.has(P1), ends(changes), clock.pending()]).toEqual([true, [], 1]);
    await advance(500);
    expect(ends(changes)).toEqual([{ programId: P1, cause: "closed" }]);
  });
});
