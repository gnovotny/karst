import { describe, expect, it, vi } from "vitest";

import {
  ENCODED_UNIT_RESULT,
  callableIdentityKey,
  encodeTransportValue,
  encodeTransportTuple,
  type ServerCallableContract,
} from "../src/index";
import {
  KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  KST_SERVER_TRANSPORT_UNAVAILABLE,
  KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN,
  KST_SERVER_RESULT_NOT_TRANSPORTABLE,
  createExecutionCoordinator,
  createImmediateRunSet,
  createMemoryJournal,
  createMemoryOperationHost,
  HandlerReject,
  immediateCompletion,
  immediateWroteNothing,
  mintInvocationId,
  mintServerFunctionRef,
  MSG_HANDLER_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  operationResponse,
  uncodedHandlerFailure,
  type DomainOp,
  type ExecutionBindingResolver,
  type JournalPort,
} from "../src/host-surface";

const CONTRACT: ServerCallableContract = {
  callableId: "todo.create",
  version: "1",
  meaning: "create",
  effects: {
    direct: ["store.todo.write"],
    transitive: ["store.todo.read"],
  },
  authorization: {
    narrowing: ["tenant", "session"],
  },
  execution: {
    vehicle: "interpreted-rpc-shell",
    meteringPolicy: "tenant-default",
  },
  args: {
    elements: [{ kind: "object", fields: { title: { kind: "string" } } }],
  },
  result: {
    kind: "object",
    fields: {
      ok: { kind: "literal", value: true },
      id: { kind: "string" },
    },
  },
};

const identityKey = callableIdentityKey(CONTRACT);
const ARGS = [{ title: "a" }];
const RESULT = { ok: true, id: "t1" };

function encodedArgs(): string {
  const result = encodeTransportTuple([{ title: "a" }]);
  if (!result.ok) throw new Error("fixture must encode");
  return result.encoded;
}

function resolver<TContext>(domainOp: DomainOp<TContext>): ExecutionBindingResolver<TContext> {
  return (identity) =>
    callableIdentityKey(identity) === identityKey ? { contract: CONTRACT, domainOp } : undefined;
}

async function accept<TContext>(
  execution: ReturnType<typeof createExecutionCoordinator<TContext>>,
  invocationId: ReturnType<typeof mintInvocationId>,
  domainOp: DomainOp<TContext>,
) {
  return execution.accept({
    invocationId,
    contract: CONTRACT,
    encodedArgs: encodedArgs(),
    frozenArgs: [{ title: "a" }],
    domainOp,
  });
}

/** Counts `get`; a drive that reads durable truth without reason fails its pinned count. */
function countingGets(base: JournalPort): { journal: JournalPort; gets: () => number } {
  let gets = 0;
  return {
    gets: () => gets,
    journal: {
      ...base,
      get(invocationId) {
        gets += 1;
        return base.get(invocationId);
      },
    },
  };
}

describe("journal reads on a drive", () => {
  const OK: DomainOp = () => ({ ok: true, id: "t1" });

  async function acceptOnto(journal: JournalPort, name: string, domainOp: DomainOp) {
    const execution = createExecutionCoordinator(journal, { resolveBinding: resolver(domainOp) });
    const invocationId = mintInvocationId(`inv:${name}`);
    const accepted = await accept(execution, invocationId, domainOp);
    if (!accepted.ok) throw new Error("expected accepted run");
    return { execution, invocationId, record: accepted.record };
  }

  it.each([
    ["succeeded", OK],
    [
      "failed",
      () => {
        throw new Error("handler failed");
      },
    ],
    [
      "rejected",
      () => {
        throw new HandlerReject({ code: "KST_UNCAUGHT_THROW", fault: "user" });
      },
    ],
  ] as const)("reads nothing for a fresh call that ends %s", async (kind, domainOp) => {
    const base = createMemoryJournal();
    const { journal, gets } = countingGets(base);
    const run = await acceptOnto(journal, `reads-${kind}`, domainOp);

    const driven = await run.execution.driveToTerminal(run.invocationId, run.record);

    expect(driven).toMatchObject({ ok: true, outcome: { kind } });
    expect(gets()).toBe(0);
    expect(await base.get(run.invocationId)).toMatchObject({
      phase: "settled",
      attempts: [{ fence: 1, status: kind === "succeeded" ? "committed" : "rolled-back" }],
      terminal: { kind },
    });
  });

  it("drives a joining accept from the one read that verified it", async () => {
    const base = createMemoryJournal();
    const { journal, gets } = countingGets(base);
    let calls = 0;
    const domainOp: DomainOp = () => {
      calls += 1;
      return { ok: true, id: "t1" };
    };
    const first = await acceptOnto(journal, "reads-join", domainOp);
    const opened = await base.openAttempt(first.invocationId);
    if (!opened.ok) throw new Error("expected open attempt");
    await first.execution.executeAttempt(first.invocationId, opened.value.fence);
    const before = gets();

    const joined = createExecutionCoordinator(journal, { resolveBinding: resolver(domainOp) });
    const accepted = await accept(joined, first.invocationId, domainOp);
    if (!accepted.ok) throw new Error("expected join");
    expect(accepted.record).toMatchObject({ phase: "committed", maxFence: 1 });
    await expect(
      joined.driveToTerminal(first.invocationId, accepted.record),
    ).resolves.toMatchObject({ ok: true, outcome: { kind: "succeeded" } });

    expect(gets() - before).toBe(1);
    expect(calls).toBe(1);
  });

  it("re-reads an in-hand record that shows an open attempt before reporting it in progress", async () => {
    const calls = { count: 0 };
    const domainOp: DomainOp = () => {
      calls.count += 1;
      return { ok: true, id: "t1" };
    };

    // The other actor's attempt committed after the record was read.
    const committedBase = createMemoryJournal();
    const committed = await acceptOnto(committedBase, "open-then-committed", domainOp);
    const fence = await committedBase.openAttempt(committed.invocationId);
    if (!fence.ok) throw new Error("expected open attempt");
    const showsOpen = await committedBase.get(committed.invocationId);
    await committed.execution.executeAttempt(committed.invocationId, fence.value.fence);
    expect(calls.count).toBe(1);
    await expect(
      committed.execution.driveToTerminal(committed.invocationId, showsOpen!),
    ).resolves.toMatchObject({ ok: true, outcome: { kind: "succeeded" } });
    expect(calls.count).toBe(1);

    // The other actor's attempt rolled back after the record was read: the next fence runs.
    calls.count = 0;
    const rolledBase = createMemoryJournal();
    const rolled = await acceptOnto(rolledBase, "open-then-rolled-back", domainOp);
    const first = await rolledBase.openAttempt(rolled.invocationId);
    if (!first.ok) throw new Error("expected open attempt");
    const stale = await rolledBase.get(rolled.invocationId);
    await rolledBase.rollbackAttempt(rolled.invocationId, first.value.fence);
    await expect(
      rolled.execution.driveToTerminal(rolled.invocationId, stale!),
    ).resolves.toMatchObject({ ok: true, outcome: { kind: "succeeded" } });
    expect(calls.count).toBe(1);
    expect((await rolledBase.get(rolled.invocationId))?.committedFence).toBe(2);
  });

  it("lets the journal refuse a drive whose in-hand record went stale", async () => {
    const domainOp = (calls: { count: number }): DomainOp => {
      return () => {
        calls.count += 1;
        return { ok: true, id: "t1" };
      };
    };

    // Another actor opened fence 1 after the accept: the open refuses and durable truth answers.
    const openBase = createMemoryJournal();
    const openCalls = { count: 0 };
    const open = await acceptOnto(openBase, "stale-open", domainOp(openCalls));
    await openBase.openAttempt(open.invocationId);
    await expect(open.execution.driveToTerminal(open.invocationId, open.record)).resolves.toEqual({
      ok: false,
      reason: "attempt-in-progress",
    });
    expect(openCalls.count).toBe(0);

    // Another actor committed fence 1: the drive settles those bytes and runs nothing.
    const committedBase = createMemoryJournal();
    const committedCalls = { count: 0 };
    const committed = await acceptOnto(committedBase, "stale-committed", domainOp(committedCalls));
    const other = await committedBase.openAttempt(committed.invocationId);
    if (!other.ok) throw new Error("expected open attempt");
    await committed.execution.executeAttempt(committed.invocationId, other.value.fence);
    expect(committedCalls.count).toBe(1);
    await expect(
      committed.execution.driveToTerminal(committed.invocationId, committed.record),
    ).resolves.toMatchObject({ ok: true, outcome: { kind: "succeeded" } });
    expect(committedCalls.count).toBe(1);

    // Another actor settled a failure: its terminal is the answer.
    const settledBase = createMemoryJournal();
    const settledCalls = { count: 0 };
    const settled = await acceptOnto(settledBase, "stale-settled", domainOp(settledCalls));
    const failed = await settledBase.openAttempt(settled.invocationId);
    if (!failed.ok) throw new Error("expected open attempt");
    await settledBase.rollbackAttempt(settled.invocationId, failed.value.fence);
    await settledBase.settle(settled.invocationId, {
      kind: "rejected",
      fence: failed.value.fence,
      reject: { code: "KST_UNCAUGHT_THROW", fault: "user" },
    });
    await expect(
      settled.execution.driveToTerminal(settled.invocationId, settled.record),
    ).resolves.toMatchObject({ ok: true, outcome: { kind: "rejected", fence: 1 } });
    expect(settledCalls.count).toBe(0);

    // Another actor rolled fence 1 back: the drive opens the next fence, not fence 1 again.
    const replacedBase = createMemoryJournal();
    const replaced = await acceptOnto(replacedBase, "stale-replaced", domainOp({ count: 0 }));
    const rolled = await replacedBase.openAttempt(replaced.invocationId);
    if (!rolled.ok) throw new Error("expected open attempt");
    await replacedBase.rollbackAttempt(replaced.invocationId, rolled.value.fence);
    await replaced.execution.driveToTerminal(replaced.invocationId, replaced.record);
    expect(await replacedBase.get(replaced.invocationId)).toMatchObject({
      phase: "settled",
      attempts: [
        { fence: 1, status: "rolled-back" },
        { fence: 2, status: "committed" },
      ],
    });
  });

  it.each(["typed", "throw"] as const)(
    "identifies its fence from durable truth after a %s post-write open failure",
    async (mode) => {
      const base = createMemoryJournal();
      const counted = countingGets(base);
      const ambiguous: JournalPort = {
        ...counted.journal,
        async openAttempt(invocationId) {
          await base.openAttempt(invocationId);
          if (mode === "throw") throw new Error("password=hunter2");
          return { ok: false, reason: "adapter-failure" };
        },
      };
      let calls = 0;
      const run = await acceptOnto(ambiguous, `open-landed-${mode}`, () => {
        calls += 1;
        return { ok: true, id: "t1" };
      });

      await expect(
        run.execution.driveToTerminal(run.invocationId, run.record),
      ).resolves.toMatchObject({ ok: true, outcome: { kind: "succeeded" } });

      expect(calls).toBe(1);
      expect(counted.gets()).toBe(1);
      expect(await base.get(run.invocationId)).toMatchObject({
        attempts: [{ fence: 1, status: "committed" }],
      });
    },
  );

  it("runs nothing when an ambiguous open did not land", async () => {
    const base = createMemoryJournal();
    const ambiguous: JournalPort = {
      ...base,
      async openAttempt() {
        throw new Error("password=hunter2");
      },
    };
    let calls = 0;
    const run = await acceptOnto(ambiguous, "open-lost", () => {
      calls += 1;
      return { ok: true, id: "t1" };
    });

    await expect(
      run.execution.driveToTerminal(run.invocationId, run.record),
    ).resolves.toMatchObject({
      ok: false,
      fault: { code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN },
    });

    expect(calls).toBe(0);
    expect(await base.get(run.invocationId)).toMatchObject({ phase: "accepted", maxFence: 0 });
  });

  it("does not claim an attempt that was already open before an ambiguous open", async () => {
    const base = createMemoryJournal();
    const ambiguous: JournalPort = {
      ...base,
      async openAttempt() {
        throw new Error("password=hunter2");
      },
    };
    const run = await acceptOnto(ambiguous, "open-prior", OK);
    await base.openAttempt(run.invocationId);

    await expect(run.execution.openAttempt(run.invocationId)).resolves.toEqual({
      ok: false,
      reason: "adapter-failure",
    });
  });

  it("runs a fence once when an ambiguous open claims another actor's attempt", async () => {
    const base = createMemoryJournal();
    const ambiguous: JournalPort = {
      ...base,
      async openAttempt() {
        throw new Error("password=hunter2");
      },
    };
    let calls = 0;
    const domainOp: DomainOp = () => {
      calls += 1;
      return { ok: true, id: "t1" };
    };
    const run = await acceptOnto(ambiguous, "open-race", domainOp);
    // The in-hand record predates this open, so its fence is above that record's maxFence.
    const racer = await base.openAttempt(run.invocationId);
    if (!racer.ok) throw new Error("expected open attempt");

    await expect(
      run.execution.driveToTerminal(run.invocationId, run.record),
    ).resolves.toMatchObject({ ok: true, outcome: { kind: "succeeded" } });
    const late = createExecutionCoordinator(base, { resolveBinding: resolver(domainOp) });
    await expect(late.executeAttempt(run.invocationId, racer.value.fence)).resolves.toMatchObject({
      ok: false,
    });

    expect(calls).toBe(1);
  });

  it("publishes durable bytes when the commit report disagrees with them", async () => {
    const base = createMemoryJournal();
    const { journal, gets } = countingGets(base);
    const reportedOther = encodeTransportValue({ ok: true, id: "not-this" });
    if (!reportedOther.ok) throw new Error("fixture must encode");
    const lying: JournalPort = {
      ...journal,
      async transactAttempt(invocationId, fence, work) {
        await base.transactAttempt(invocationId, fence, work);
        return {
          ok: true,
          value: { kind: "committed", encodedResult: reportedOther.encoded },
        };
      },
    };
    const run = await acceptOnto(lying, "commit-mismatch", OK);

    await expect(
      run.execution.driveToTerminal(run.invocationId, run.record),
    ).resolves.toMatchObject({
      ok: true,
      outcome: { kind: "succeeded", result: { ok: true, id: "t1" } },
    });

    expect(gets()).toBe(1);
  });

  describe.each([
    [
      "failed",
      (): never => {
        throw new Error("handler failed");
      },
    ],
    [
      "rejected",
      (): never => {
        throw new HandlerReject({ code: "KST_UNCAUGHT_THROW", fault: "user" });
      },
    ],
  ] as const)("settling a %s attempt", (kind, domainOp) => {
    it.each(["typed", "throw"] as const)(
      "publishes the durable terminal after a %s post-write settle failure",
      async (mode) => {
        const base = createMemoryJournal();
        const { journal, gets } = countingGets(base);
        const ambiguous: JournalPort = {
          ...journal,
          async settle(invocationId, outcome) {
            await base.settle(invocationId, outcome);
            if (mode === "throw") throw new Error("password=hunter2");
            return { ok: false, reason: "adapter-failure" };
          },
        };
        const run = await acceptOnto(ambiguous, `settle-landed-${kind}-${mode}`, domainOp);

        await expect(
          run.execution.driveToTerminal(run.invocationId, run.record),
        ).resolves.toMatchObject({ ok: true, outcome: { kind } });

        expect(gets()).toBe(1);
      },
    );

    it("faults with no terminal when the settle did not land", async () => {
      const base = createMemoryJournal();
      const lost: JournalPort = {
        ...base,
        async settle() {
          return { ok: false, reason: "adapter-failure" };
        },
      };
      const run = await acceptOnto(lost, `settle-lost-${kind}`, domainOp);

      await expect(
        run.execution.driveToTerminal(run.invocationId, run.record),
      ).resolves.toMatchObject({
        ok: false,
        fault: {
          code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
          repair: { params: { phase: "settle", fence: 1 } },
        },
      });
      expect((await base.get(run.invocationId))?.terminal).toBeUndefined();
    });

    it("answers stale-fence when another attempt replaced the fence before the settle", async () => {
      const base = createMemoryJournal();
      const raced: JournalPort = {
        ...base,
        async settle(invocationId, outcome) {
          await base.openAttempt(invocationId);
          return base.settle(invocationId, outcome);
        },
      };
      const run = await acceptOnto(raced, `settle-stale-${kind}`, domainOp);

      await expect(run.execution.driveToTerminal(run.invocationId, run.record)).resolves.toEqual({
        ok: false,
        reason: "stale-fence",
      });
      expect((await base.get(run.invocationId))?.terminal).toBeUndefined();
    });

    it("publishes no terminal without durable rollback proof", async () => {
      const base = createMemoryJournal();
      const lying: JournalPort = {
        ...base,
        async transactAttempt() {
          return { ok: true, value: { kind: "rolled-back" } };
        },
      };
      const run = await acceptOnto(lying, `settle-unproven-${kind}`, domainOp);

      await expect(
        run.execution.driveToTerminal(run.invocationId, run.record),
      ).resolves.toMatchObject({
        ok: false,
        fault: {
          code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
          repair: { params: { phase: "fence", fence: 1 } },
        },
      });
      expect((await base.get(run.invocationId))?.terminal).toBeUndefined();
    });
  });
});

describe("immediate attempts", () => {
  const IMMEDIATE: ServerCallableContract = {
    ...CONTRACT,
    execution: { ...CONTRACT.execution, commit: "autocommit" },
  };

  function immediate(domainOp: DomainOp, runs = createImmediateRunSet()) {
    const journal = createMemoryJournal();
    const execution = createExecutionCoordinator(journal, { immediateRuns: runs });
    return { journal, execution, runs, input: inputFor(IMMEDIATE, domainOp) };
  }

  function inputFor(contract: ServerCallableContract, domainOp: DomainOp, id = "inv:immediate") {
    return {
      invocationId: mintInvocationId(id),
      contract,
      encodedArgs: encodedArgs(),
      frozenArgs: ARGS,
      domainOp,
    };
  }

  async function drive(setup: ReturnType<typeof immediate>) {
    const accepted = await setup.execution.accept(setup.input);
    if (!accepted.ok) throw new Error("expected accept");
    return setup.execution.driveToTerminal(setup.input.invocationId, accepted.record);
  }

  it("commits its result without running the op inside the attempt's transaction", async () => {
    const order: string[] = [];
    const setup = immediate(async () => {
      order.push("op");
      return immediateCompletion(RESULT, async () => {
        order.push("write");
      });
    });
    const driven = await drive(setup);
    expect(driven).toMatchObject({ ok: true, outcome: { kind: "succeeded" } });
    expect(order).toEqual(["op", "write"]);
    expect(await setup.journal.get(setup.input.invocationId)).toMatchObject({
      phase: "settled",
      attempts: [{ fence: 1, status: "committed" }],
    });
  });

  it("keeps the writes of a throw and reports it, leaving the attempt open", async () => {
    const setup = immediate(async () => {
      throw new Error("password=hunter2");
    });
    const driven = await drive(setup);
    expect(driven).toMatchObject({
      ok: true,
      outcome: {
        kind: "kept-writes",
        fence: 1,
        fault: { code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN },
      },
    });
    expect(JSON.stringify(driven)).not.toContain("hunter2");
    expect(await setup.journal.get(setup.input.invocationId)).toMatchObject({
      phase: "settled",
      attempts: [{ fence: 1, status: "open" }],
    });
  });

  it("keeps the writes of a server function's uncoded failure, as phase handler", async () => {
    const setup = immediate(async () => {
      throw uncodedHandlerFailure();
    });
    expect(await drive(setup)).toMatchObject({
      ok: true,
      outcome: {
        kind: "kept-writes",
        fence: 1,
        fault: {
          code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
          repair: { params: { phase: "handler" } },
        },
      },
    });
  });

  it("a typed reject keeps its payload", async () => {
    const setup = immediate(async () => {
      throw new HandlerReject({
        code: "KST_UNCAUGHT_THROW",
        fault: "user",
        thrown: "Error: declined",
        repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
      });
    });
    expect(await drive(setup)).toMatchObject({
      ok: true,
      outcome: {
        kind: "kept-writes",
        reject: { code: "KST_UNCAUGHT_THROW", thrown: "Error: declined" },
      },
    });
  });

  it("a result its contract refuses keeps the writes, with no rollback mark", async () => {
    const setup = immediate(async () => ({ not: "the contract" }));
    expect(await drive(setup)).toMatchObject({
      ok: true,
      outcome: {
        kind: "kept-writes",
        reject: {
          code: KST_SERVER_RESULT_NOT_TRANSPORTABLE,
          fault: "user",
          repair: {
            id: "return-plain-data",
            params: { operation: "create", path: "result.not", type: "string" },
          },
        },
      },
    });
    expect((await setup.journal.get(setup.input.invocationId))?.attempts).toEqual([
      { fence: 1, status: "open" },
    ]);
  });

  it("a failed result write rolls back only that transaction and reports kept writes", async () => {
    const setup = immediate(async () =>
      immediateCompletion(RESULT, async () => {
        throw new Error("request record refused");
      }),
    );
    expect(await drive(setup)).toMatchObject({
      ok: true,
      outcome: {
        kind: "kept-writes",
        fault: { code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN },
      },
    });
    const record = await setup.journal.get(setup.input.invocationId);
    expect(record?.committedFence).toBeUndefined();
    expect(record?.attempts).toEqual([{ fence: 1, status: "open" }]);
  });

  it("a retransmission joins the terminal and never runs the function again", async () => {
    let calls = 0;
    const setup = immediate(async () => {
      calls += 1;
      throw new Error("after two creates");
    });
    const first = await drive(setup);
    const second = await drive(setup);
    expect(second).toEqual(first);
    expect(calls).toBe(1);
  });

  it("a join while it runs on this host is in progress, and observes its terminal", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runs = createImmediateRunSet();
    const setup = immediate(async () => {
      await held;
      return RESULT;
    }, runs);
    const accepted = await setup.execution.accept(setup.input);
    if (!accepted.ok) throw new Error("expected accept");
    const running = setup.execution.driveToTerminal(setup.input.invocationId, accepted.record);
    await vi.waitFor(async () => {
      expect((await setup.journal.get(setup.input.invocationId))?.maxFence).toBe(1);
    });
    // Another version's coordinator on this host shares the running set, not the drive.
    const sibling = createExecutionCoordinator(setup.journal, {
      immediateRuns: runs,
      resolveBinding: () => ({ contract: IMMEDIATE, domainOp: setup.input.domainOp }),
    });
    await expect(sibling.driveToTerminal(setup.input.invocationId)).resolves.toEqual({
      ok: false,
      reason: "attempt-in-progress",
    });
    const observed = sibling.observeTerminal(setup.input.invocationId);
    release();
    await running;
    await expect(observed).resolves.toMatchObject({ kind: "succeeded" });
  });

  it("an open attempt outside this host's running set settles outcome-unknown, and the predecessor changes nothing", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const domainOp: DomainOp = async () => {
      calls += 1;
      await held;
      return RESULT;
    };
    const setup = immediate(domainOp);
    const accepted = await setup.execution.accept(setup.input);
    if (!accepted.ok) throw new Error("expected accept");
    const predecessor = setup.execution.driveToTerminal(setup.input.invocationId, accepted.record);
    await vi.waitFor(async () => {
      expect((await setup.journal.get(setup.input.invocationId))?.maxFence).toBe(1);
    });

    // A successor host: the same journal, its own running set.
    const successor = createExecutionCoordinator(setup.journal, {
      resolveBinding: () => ({ contract: IMMEDIATE, domainOp }),
    });
    const joined = await successor.driveToTerminal(setup.input.invocationId);
    expect(joined).toMatchObject({
      ok: true,
      outcome: {
        kind: "outcome-unknown",
        fence: 1,
        fault: { code: KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN },
      },
    });
    const settled = await setup.journal.get(setup.input.invocationId);

    release();
    // The predecessor's result transaction refuses at the settled phase and reports durable truth.
    expect(await predecessor).toEqual(joined);
    expect(await setup.journal.get(setup.input.invocationId)).toEqual(settled);
    expect(calls).toBe(1);
  });

  it("an observer of a run that ended without a terminal settles outcome-unknown", async () => {
    const setup = immediate(async () => RESULT);
    const accepted = await setup.execution.accept(setup.input);
    if (!accepted.ok) throw new Error("expected accept");
    await setup.execution.openAttempt(setup.input.invocationId);
    await expect(setup.execution.observeTerminal(setup.input.invocationId)).resolves.toMatchObject({
      kind: "outcome-unknown",
    });
  });

  it("an ambiguous fence open settles outcome-unknown instead of running", async () => {
    let calls = 0;
    const domainOp: DomainOp = async () => {
      calls += 1;
      return RESULT;
    };
    const journal = createMemoryJournal();
    // The open commits and its reply is lost: the attempt may be this call's or another actor's.
    const ambiguous: typeof journal = {
      ...journal,
      async openAttempt(invocationId) {
        await journal.openAttempt(invocationId);
        return { ok: false, reason: "adapter-failure" };
      },
    };
    const execution = createExecutionCoordinator(ambiguous);
    const input = inputFor(IMMEDIATE, domainOp);
    const accepted = await execution.accept(input);
    if (!accepted.ok) throw new Error("expected accept");
    await expect(
      execution.driveToTerminal(input.invocationId, accepted.record),
    ).resolves.toMatchObject({
      ok: true,
      outcome: {
        kind: "outcome-unknown",
        fence: 1,
        fault: { code: KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN },
      },
    });
    expect(calls).toBe(0);
  });

  it("an ambiguous fence open on a whole-handler function still adopts its attempt", async () => {
    let calls = 0;
    const domainOp: DomainOp = async () => {
      calls += 1;
      return RESULT;
    };
    const journal = createMemoryJournal();
    const ambiguous: typeof journal = {
      ...journal,
      async openAttempt(invocationId) {
        await journal.openAttempt(invocationId);
        return { ok: false, reason: "adapter-failure" };
      },
    };
    const execution = createExecutionCoordinator(ambiguous);
    const input = inputFor(CONTRACT, domainOp);
    const accepted = await execution.accept(input);
    if (!accepted.ok) throw new Error("expected accept");
    await expect(
      execution.driveToTerminal(input.invocationId, accepted.record),
    ).resolves.toMatchObject({
      ok: true,
      outcome: { kind: "succeeded" },
    });
    expect(calls).toBe(1);
  });

  it("an ambiguous fence open does not adopt a whole-handler fence this host is running", async () => {
    let calls = 0;
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const domainOp: DomainOp = async () => {
      calls += 1;
      await held; // a slow fetch before the body's first database call, holding no lock
      return RESULT;
    };
    const journal = createMemoryJournal();
    const ambiguous: typeof journal = {
      ...journal,
      async openAttempt(invocationId) {
        await journal.openAttempt(invocationId);
        return { ok: false, reason: "adapter-failure" };
      },
    };
    // Two coordinators of one host share its running set.
    const runs = createImmediateRunSet();
    const first = createExecutionCoordinator(ambiguous, { immediateRuns: runs });
    const second = createExecutionCoordinator(ambiguous, {
      immediateRuns: runs,
      resolveBinding: () => ({ contract: CONTRACT, domainOp }),
    });
    const input = inputFor(CONTRACT, domainOp);
    const accepted = await first.accept(input);
    if (!accepted.ok) throw new Error("expected accept");
    const running = first.driveToTerminal(input.invocationId, accepted.record);
    await vi.waitFor(() => expect(calls).toBe(1));

    // A drive from the stale accepted record opens again, ambiguously, above `maxFence` 0.
    expect((await second.accept(input)).ok).toBe(true);
    await expect(second.driveToTerminal(input.invocationId, accepted.record)).resolves.toEqual({
      ok: false,
      reason: "attempt-in-progress",
    });
    release();
    await expect(running).resolves.toMatchObject({ ok: true, outcome: { kind: "succeeded" } });
    expect(calls).toBe(1);
  });

  it("an observer waits between failed settles of outcome-unknown", async () => {
    const setup = immediate(async () => RESULT);
    const accepted = await setup.execution.accept(setup.input);
    if (!accepted.ok) throw new Error("expected accept");
    await setup.execution.openAttempt(setup.input.invocationId);

    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
    }, 1);
    const seen: number[] = [];
    const failing: typeof setup.journal = {
      ...setup.journal,
      settle(invocationId, outcome) {
        seen.push(ticks);
        return seen.length <= 3
          ? Promise.resolve({ ok: false as const, reason: "adapter-failure" as const })
          : setup.journal.settle(invocationId, outcome);
      },
    };
    const observer = createExecutionCoordinator(failing, {
      resolveBinding: () => ({ contract: IMMEDIATE, domainOp: setup.input.domainOp }),
    });
    try {
      await expect(observer.observeTerminal(setup.input.invocationId)).resolves.toMatchObject({
        kind: "outcome-unknown",
      });
    } finally {
      clearInterval(timer);
    }
    expect(seen.length).toBeGreaterThan(3);
    expect(new Set(seen.slice(0, 4)).size).toBe(4);
  });

  it("a reject marked as writing nothing rolls the attempt back and settles rejected", async () => {
    const setup = immediate(async () => {
      throw immediateWroteNothing(
        new HandlerReject({
          code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
          fault: "user",
          thrown: "Error: preview in progress",
          repair: { id: "retry-after", params: { reason: "preview-in-progress" } },
        }),
      );
    });
    expect(await drive(setup)).toMatchObject({
      ok: true,
      outcome: { kind: "rejected", reject: { code: "KST_PREVIEW_BLOCKS_DATA_ACCESS" } },
    });
    expect((await setup.journal.get(setup.input.invocationId))?.attempts).toEqual([
      { fence: 1, status: "rolled-back" },
    ]);
  });

  it("a throw marked as writing nothing whose rollback mark fails keeps the writes", async () => {
    const setup = immediate(async () => {
      throw immediateWroteNothing(new Error("refused before BEGIN"));
    });
    const journal: JournalPort = {
      ...setup.journal,
      rollbackAttempt: async () => ({ ok: false, reason: "adapter-failure" }),
    };
    const execution = createExecutionCoordinator(journal, { immediateRuns: setup.runs });
    const accepted = await execution.accept(setup.input);
    if (!accepted.ok) throw new Error("expected accept");
    await expect(
      execution.driveToTerminal(setup.input.invocationId, accepted.record),
    ).resolves.toMatchObject({
      ok: true,
      outcome: {
        kind: "kept-writes",
        fence: 1,
        fault: { code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN },
      },
    });
    expect((await setup.journal.get(setup.input.invocationId))?.attempts).toEqual([
      { fence: 1, status: "open" },
    ]);
  });

  it("never opens a second fence after a rollback mark", async () => {
    let calls = 0;
    const setup = immediate(async () => {
      calls += 1;
      return RESULT;
    });
    const accepted = await setup.execution.accept(setup.input);
    if (!accepted.ok) throw new Error("expected accept");
    const opened = await setup.execution.openAttempt(setup.input.invocationId);
    if (!opened.ok) throw new Error("expected fence");
    await setup.execution.interruptAttempt(setup.input.invocationId, opened.value.fence);
    await expect(setup.execution.driveToTerminal(setup.input.invocationId)).resolves.toMatchObject({
      ok: true,
      outcome: { kind: "outcome-unknown", fence: 1 },
    });
    expect(calls).toBe(0);
  });

  it("recovers a settled immediate terminal without binding", async () => {
    const setup = immediate(async () => {
      throw new Error("kept");
    });
    await drive(setup);
    const cold = createExecutionCoordinator(setup.journal);
    await expect(cold.recover(setup.input.invocationId)).resolves.toMatchObject({
      ok: true,
      outcome: { kind: "kept-writes" },
    });
  });

  it("a whole-handler open attempt stays in progress with no running-set entry", async () => {
    const journal = createMemoryJournal();
    const execution = createExecutionCoordinator(journal);
    const input = inputFor(CONTRACT, async () => RESULT, "inv:whole-open");
    const accepted = await execution.accept(input);
    if (!accepted.ok) throw new Error("expected accept");
    await execution.openAttempt(input.invocationId);
    await expect(execution.driveToTerminal(input.invocationId)).resolves.toEqual({
      ok: false,
      reason: "attempt-in-progress",
    });
  });
});

describe("async execution and recovery", () => {
  it("rebinds accepted and rolled-back work after a cold restart", async () => {
    const journal = createMemoryJournal();
    let calls = 0;
    const domainOp: DomainOp = () => {
      calls += 1;
      return { ok: true, id: "t1" };
    };

    const acceptedId = mintInvocationId("inv:cold-accepted");
    const first = createExecutionCoordinator(journal);
    await expect(accept(first, acceptedId, domainOp)).resolves.toMatchObject({
      ok: true,
    });

    const coldAccepted = createExecutionCoordinator(journal, {
      resolveBinding: resolver(domainOp),
    });
    expect(await coldAccepted.isAccepted(acceptedId)).toBe(true);
    const acceptedRecovery = await coldAccepted.recover(acceptedId);
    expect(acceptedRecovery).toMatchObject({
      ok: true,
      outcome: { kind: "succeeded", result: { ok: true, id: "t1" } },
    });
    expect(calls).toBe(1);

    const rolledBackId = mintInvocationId("inv:cold-rolled-back");
    await accept(first, rolledBackId, domainOp);
    const opened = await first.openAttempt(rolledBackId);
    if (!opened.ok) throw new Error("expected open attempt");
    await first.interruptAttempt(rolledBackId, opened.value.fence);

    const coldRolledBack = createExecutionCoordinator(journal, {
      resolveBinding: resolver(domainOp),
    });
    const rolledBackRecovery = await coldRolledBack.recover(rolledBackId);
    expect(rolledBackRecovery).toMatchObject({
      ok: true,
      outcome: { kind: "succeeded" },
    });
    expect((await journal.get(rolledBackId))?.committedFence).toBe(2);
    expect(calls).toBe(2);
  });

  it("rebinds a clean duplicate through the host resolver, not caller code", async () => {
    const journal = createMemoryJournal();
    const invocationId = mintInvocationId("inv:cold-duplicate");
    const authoritative: DomainOp = () => ({ ok: true, id: "authority" });
    const first = createExecutionCoordinator(journal);
    await accept(first, invocationId, authoritative);

    let callerExecuted = false;
    const caller: DomainOp = () => {
      callerExecuted = true;
      throw new Error("caller duplicate must not become callable meaning");
    };
    const cold = createExecutionCoordinator(journal, {
      resolveBinding: resolver(authoritative),
    });
    await expect(accept(cold, invocationId, caller)).resolves.toMatchObject({ ok: true });
    expect(await cold.driveToTerminal(invocationId)).toMatchObject({
      ok: true,
      outcome: {
        kind: "succeeded",
        result: { ok: true, id: "authority" },
      },
    });
    expect(callerExecuted).toBe(false);
  });

  it("refuses cold recovery when the durable callable meaning changed", async () => {
    const journal = createMemoryJournal();
    const invocationId = mintInvocationId("inv:cold-binding-mismatch");
    const first = createExecutionCoordinator(journal);
    await accept(first, invocationId, () => ({ ok: true, id: "original" }));

    const changed: ServerCallableContract = {
      ...CONTRACT,
      effects: {
        direct: ["store.admin.write"],
        transitive: [],
      },
    };
    let reboundCalls = 0;
    const cold = createExecutionCoordinator(journal, {
      resolveBinding: () => ({
        contract: changed,
        domainOp: () => {
          reboundCalls += 1;
          return { ok: true, id: "retargeted" };
        },
      }),
    });

    const recovered = await cold.recover(invocationId);
    expect(recovered.ok).toBe(false);
    expect(reboundCalls).toBe(0);
    expect((await journal.get(invocationId))?.phase).toBe("accepted");
  });

  it.each([
    ["omitted", { ok: true, id: "t1" }, undefined],
    ["named", { ok: true, id: "t1" }, "orders[1],customers"],
    ["none", { ok: true, id: "t1" }, ""],
    // `reload(...)`: a unit result with a selection.
    ["unit named", undefined, "orders"],
  ] as const)(
    "settles a committed cold record without re-executing (%s selection)",
    async (name, value, revalidate) => {
      // Crash after commit, before settlement: the selection is part of the committed
      // `encodedResult`, so cold recovery replays it without another domain write.
      const journal = createMemoryJournal();
      let calls = 0;
      const domainOp: DomainOp = () => {
        calls += 1;
        return revalidate === undefined ? value : operationResponse(value, { revalidate });
      };
      // The unit result is legal only under the canonical result contract.
      const contract: ServerCallableContract =
        value === undefined ? { ...CONTRACT, result: { kind: "canonical" } } : CONTRACT;
      const bind: ExecutionBindingResolver<undefined> = (identity) =>
        callableIdentityKey(identity) === callableIdentityKey(contract)
          ? { contract, domainOp }
          : undefined;
      const invocationId = mintInvocationId(`inv:cold-committed-${name.replace(" ", "-")}`);
      const first = createExecutionCoordinator(journal);
      await first.accept({
        invocationId,
        contract,
        encodedArgs: encodedArgs(),
        frozenArgs: [{ title: "a" }],
        domainOp,
      });
      const opened = await first.openAttempt(invocationId);
      if (!opened.ok) throw new Error("expected open attempt");
      await expect(first.executeAttempt(invocationId, opened.value.fence)).resolves.toEqual({
        ok: true,
        state: "committed",
      });
      const committed = await journal.get(invocationId);
      expect(committed?.phase).toBe("committed");
      const plain = encodeTransportValue({ ok: true, id: "t1" });
      if (!plain.ok) throw new Error("fixture must encode");
      if (revalidate === undefined) expect(committed?.encodedResult).toBe(plain.encoded);
      else expect(committed?.encodedResult).not.toBe(plain.encoded);

      const cold = createExecutionCoordinator(journal, { resolveBinding: bind });
      const recovered = await cold.recover(invocationId);
      if (!recovered.ok || !("outcome" in recovered) || recovered.outcome.kind !== "succeeded") {
        throw new Error("expected recovered success");
      }
      expect(recovered.outcome.result).toEqual(value);
      expect(recovered.outcome.revalidate).toBe(revalidate);
      expect(recovered.outcome.encodedResult).toBe(committed?.encodedResult);
      expect(calls).toBe(1);
      expect(cold.metrics(invocationId)).toMatchObject({
        attemptCount: 1,
        commitCount: 1,
        terminalCount: 1,
      });
      // A repeated drive replays the settled terminal with the same selection.
      const replayed = await createExecutionCoordinator(journal, {
        resolveBinding: bind,
      }).driveToTerminal(invocationId);
      expect(replayed).toEqual(recovered);
      expect(calls).toBe(1);
    },
  );

  it("commits and replays a thrown redirect under an exact result contract", async () => {
    // A typed export has an exact result contract; its thrown redirect carries no value.
    const journal = createMemoryJournal();
    let calls = 0;
    const redirect = { status: 302, location: "/about" } as const;
    const domainOp: DomainOp = () => {
      calls += 1;
      return operationResponse(undefined, { redirect });
    };
    const invocationId = mintInvocationId("inv:exact-contract-redirect");
    const first = createExecutionCoordinator(journal);
    await accept(first, invocationId, domainOp);
    const opened = await first.openAttempt(invocationId);
    if (!opened.ok) throw new Error("expected open attempt");
    await expect(first.executeAttempt(invocationId, opened.value.fence)).resolves.toEqual({
      ok: true,
      state: "committed",
    });
    const settled = await first.driveToTerminal(invocationId);
    if (!settled.ok || !("outcome" in settled) || settled.outcome.kind !== "succeeded") {
      throw new Error("expected redirect success");
    }
    expect(settled.outcome).toMatchObject({ result: undefined, redirect });

    // Cold replay decodes the committed redirect without re-executing.
    const cold = createExecutionCoordinator(journal, { resolveBinding: resolver(domainOp) });
    const recovered = await cold.driveToTerminal(invocationId);
    expect(recovered).toEqual(settled);
    expect(calls).toBe(1);
  });

  it("does not invent rollback proof for an open cold attempt", async () => {
    const journal = createMemoryJournal();
    const domainOp: DomainOp = () => ({ ok: true, id: "t1" });
    const invocationId = mintInvocationId("inv:cold-open");
    const first = createExecutionCoordinator(journal);
    await accept(first, invocationId, domainOp);
    await first.openAttempt(invocationId);

    const cold = createExecutionCoordinator(journal, {
      resolveBinding: resolver(domainOp),
    });
    const recovered = await cold.recover(invocationId);
    expect(recovered).toEqual({
      ok: false,
      reason: "attempt-in-progress",
    });
    expect((await journal.get(invocationId))?.committedFence).toBeUndefined();
  });

  it("reports a cross-coordinator live attempt as pending, then converges", async () => {
    const journal = createMemoryJournal();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const insideWork = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const domainOp: DomainOp = async () => {
      entered();
      await gate;
      return { ok: true, id: "t1" };
    };
    const invocationId = mintInvocationId("inv:cross-coordinator-live");
    const first = createExecutionCoordinator(journal);
    await accept(first, invocationId, domainOp);
    const driving = first.driveToTerminal(invocationId);
    await insideWork;

    const cold = createExecutionCoordinator(journal, {
      resolveBinding: resolver(domainOp),
    });
    await expect(cold.driveToTerminal(invocationId)).resolves.toEqual({
      ok: false,
      reason: "attempt-in-progress",
    });

    release();
    await expect(driving).resolves.toMatchObject({
      ok: true,
      outcome: { kind: "succeeded" },
    });
    await expect(cold.driveToTerminal(invocationId)).resolves.toMatchObject({
      ok: true,
      outcome: { kind: "succeeded" },
    });
  });

  it("threads the host Proxy detector through result validation", async () => {
    const host = createMemoryOperationHost({
      catalog: new Map([[identityKey, CONTRACT]]),
      domainOps: new Map([[identityKey, () => new Proxy({ ok: true, id: "secret" }, {})]]),
    });
    const ref = mintServerFunctionRef({
      callableId: CONTRACT.callableId,
      version: CONTRACT.version,
    });
    const accepted = await host.acceptRun(ref, [{ title: "a" }]);
    if (!accepted.ok) throw new Error("expected accepted run");
    const driven = await host.execution.driveToTerminal(accepted.invocationId);
    expect(driven).toMatchObject({
      ok: true,
      outcome: {
        kind: "rejected",
        reject: {
          code: KST_SERVER_RESULT_NOT_TRANSPORTABLE,
          repair: { params: { operation: "create", path: "result", type: "Proxy" } },
        },
      },
    });
  });

  it("passes the adapter-owned transaction context to the domain operation", async () => {
    const committedWrites: string[] = [];
    const journal = createMemoryJournal({
      transaction: () => {
        const writes: string[] = [];
        return {
          context: { writes },
          commit() {
            committedWrites.push(...writes);
          },
          rollback() {
            writes.length = 0;
          },
        };
      },
    });
    const invocationId = mintInvocationId("inv:transaction-context");
    const domainOp: DomainOp<{ writes: string[] }> = (_args, transaction) => {
      transaction.writes.push("todo:t1");
      return { ok: true, id: "t1" };
    };
    const execution = createExecutionCoordinator(journal);
    await accept(execution, invocationId, domainOp);
    const driven = await execution.driveToTerminal(invocationId);
    expect(driven).toMatchObject({
      ok: true,
      outcome: { kind: "succeeded" },
    });
    expect(committedWrites).toEqual(["todo:t1"]);
  });

  it("preserves transaction-context types through the Node host wrapper", async () => {
    const committedWrites: string[] = [];
    const journal = createMemoryJournal({
      transaction: () => {
        const writes: string[] = [];
        return {
          context: { writes },
          commit() {
            committedWrites.push(...writes);
          },
          rollback() {
            writes.length = 0;
          },
        };
      },
    });
    const host = createMemoryOperationHost<{ writes: string[] }>({
      catalog: new Map([[identityKey, CONTRACT]]),
      journal,
      domainOps: new Map([
        [
          identityKey,
          (_args, transaction) => {
            transaction.writes.push("typed");
            return { ok: true, id: "t1" };
          },
        ],
      ]),
    });
    const accepted = await host.acceptRun(
      mintServerFunctionRef({
        callableId: CONTRACT.callableId,
        version: CONTRACT.version,
      }),
      [{ title: "a" }],
    );
    if (!accepted.ok) throw new Error("expected accepted run");
    await expect(host.execution.driveToTerminal(accepted.invocationId)).resolves.toMatchObject({
      ok: true,
    });
    expect(committedWrites).toEqual(["typed"]);
  });

  it("reconciles typed and thrown post-write adapter failures from durable truth", async () => {
    for (const mode of ["typed", "throw"] as const) {
      const base = createMemoryJournal();
      let failAccept = true;
      let failCommit = true;
      let failSettle = true;
      const ambiguous: JournalPort = {
        ...base,
        async accept(record) {
          const result = await base.accept(record);
          if (result.ok && failAccept) {
            failAccept = false;
            if (mode === "throw") throw new Error("password=hunter2");
            return { ok: false, reason: "adapter-failure" };
          }
          return result;
        },
        async transactAttempt(invocationId, fence, work) {
          const result = await base.transactAttempt(invocationId, fence, work);
          if (result.ok && result.value.kind === "committed" && failCommit) {
            failCommit = false;
            if (mode === "throw") throw new Error("password=hunter2");
            return { ok: false, reason: "adapter-failure" };
          }
          return result;
        },
        async settle(invocationId, outcome) {
          const result = await base.settle(invocationId, outcome);
          if (result.ok && failSettle) {
            failSettle = false;
            if (mode === "throw") throw new Error("password=hunter2");
            return { ok: false, reason: "adapter-failure" };
          }
          return result;
        },
      };

      const domainOp: DomainOp = () => ({ ok: true, id: "t1" });
      const execution = createExecutionCoordinator(ambiguous, {
        resolveBinding: resolver(domainOp),
      });
      const invocationId = mintInvocationId(`inv:${mode}-ambiguous`);
      const accepted = await accept(execution, invocationId, domainOp);
      if (!accepted.ok) throw new Error("expected accepted run");
      const driven = await execution.driveToTerminal(invocationId, accepted.record);
      expect(driven).toMatchObject({
        ok: true,
        outcome: {
          kind: "succeeded",
          result: { ok: true, id: "t1" },
        },
      });
      expect((await base.get(invocationId))?.phase).toBe("settled");
    }
  });

  it("contains malformed fulfilled journal envelopes", async () => {
    const base = createMemoryJournal();
    const invocationId = mintInvocationId("inv:fulfilled-hostile");
    const domainOp: DomainOp = () => ({ ok: true, id: "t1" });
    const acceptedBy = createExecutionCoordinator(base);
    await accept(acceptedBy, invocationId, domainOp);

    const hostile: JournalPort = {
      ...base,
      async openAttempt() {
        return Object.defineProperty({ ok: true }, "value", {
          enumerable: true,
          get() {
            throw new Error("password=hunter2");
          },
        }) as never;
      },
    };
    const cold = createExecutionCoordinator(hostile, {
      resolveBinding: resolver(domainOp),
    });
    await expect(cold.driveToTerminal(invocationId)).resolves.toMatchObject({
      ok: false,
      fault: { code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN },
    });

    const unknownReason: JournalPort = {
      ...base,
      async openAttempt() {
        return { ok: false, reason: "password=hunter2" } as never;
      },
    };
    const closed = createExecutionCoordinator(unknownReason);
    await expect(closed.openAttempt(invocationId)).resolves.toEqual({
      ok: false,
      reason: "adapter-failure",
    });
  });

  it("names an unrecognized durable-record key at the acceptance boundary", async () => {
    const base = createMemoryJournal();
    const invocationId = mintInvocationId("inv:durable-unknown-key");
    const domainOp: DomainOp = () => ({ ok: true, id: "t1" });
    await accept(createExecutionCoordinator(base), invocationId, domainOp);

    const unknownKey: JournalPort = {
      ...base,
      async recover(id) {
        const record = await base.recover(id);
        return record === undefined
          ? undefined
          : ({ ...record, fixtureSchemaAddition: true } as never);
      },
    };
    const execution = createExecutionCoordinator(unknownKey, {
      resolveBinding: resolver(domainOp),
    });

    await expect(execution.recover(invocationId)).resolves.toEqual({
      ok: false,
      fault: {
        code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
        fault: "system",
        message: "durable invocation system invariant",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "accept",
            invocationId: String(invocationId),
            key: "fixtureSchemaAddition",
          },
        },
      },
    });
  });

  it("keeps malformed durable records on the existing recovery refusal", async () => {
    const base = createMemoryJournal();
    const invocationId = mintInvocationId("inv:durable-malformed");
    const domainOp: DomainOp = () => ({ ok: true, id: "t1" });
    await accept(createExecutionCoordinator(base), invocationId, domainOp);

    const malformed: JournalPort = {
      ...base,
      async recover(id) {
        const record = await base.recover(id);
        return record === undefined ? undefined : ({ ...record, phase: "not-a-phase" } as never);
      },
    };
    const execution = createExecutionCoordinator(malformed, {
      resolveBinding: resolver(domainOp),
    });

    await expect(execution.recover(invocationId)).resolves.toMatchObject({
      ok: false,
      fault: {
        code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
        repair: {
          params: {
            phase: "recover",
            invocationId: String(invocationId),
          },
        },
      },
    });
  });

  it("rejects impossible durable commit histories", async () => {
    const domainOp: DomainOp = () => ({ ok: true, id: "t1" });
    const encodedResult = encodeTransportValue({ ok: true, id: "t1" });
    const encodedBinding = encodeTransportValue(CONTRACT);
    if (!encodedResult.ok) throw new Error("fixture must encode");
    if (!encodedBinding.ok) throw new Error("binding fixture must encode");

    const failAfterCommitId = mintInvocationId("inv:corrupt-fail-after-commit");
    const failedHistory = {
      invocationId: failAfterCommitId,
      callableId: CONTRACT.callableId,
      version: CONTRACT.version,
      encodedBinding: encodedBinding.encoded,
      encodedArgs: encodedArgs(),
      phase: "settled",
      attempts: [
        { fence: 1, status: "committed" },
        { fence: 2, status: "rolled-back" },
      ],
      maxFence: 2,
      terminal: {
        kind: "failed",
        fence: 2,
        fault: {
          code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
          fault: "system",
          message: "durable invocation system invariant",
          repair: {
            id: "report-system-fault",
            params: {
              phase: "attempt",
              invocationId: String(failAfterCommitId),
              fence: 2,
            },
          },
        },
      },
    } as const;

    const twoCommitId = mintInvocationId("inv:corrupt-two-commits");
    const twoCommitHistory = {
      invocationId: twoCommitId,
      callableId: CONTRACT.callableId,
      version: CONTRACT.version,
      encodedBinding: encodedBinding.encoded,
      encodedArgs: encodedArgs(),
      phase: "settled",
      attempts: [
        { fence: 1, status: "committed" },
        { fence: 2, status: "committed" },
      ],
      maxFence: 2,
      committedFence: 2,
      encodedResult: encodedResult.encoded,
      terminal: {
        kind: "succeeded",
        encodedResult: encodedResult.encoded,
      },
    } as const;

    for (const [invocationId, record] of [
      [failAfterCommitId, failedHistory],
      [twoCommitId, twoCommitHistory],
    ] as const) {
      const base = createMemoryJournal();
      const corrupt: JournalPort = {
        ...base,
        async recover(id) {
          return id === invocationId ? (record as never) : undefined;
        },
      };
      const execution = createExecutionCoordinator(corrupt, {
        resolveBinding: resolver(domainOp),
      });
      await expect(execution.recover(invocationId)).resolves.toMatchObject({
        ok: false,
        fault: { code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN },
      });
    }
  });

  it("contains a pre-write adapter throw without fabricating acceptance", async () => {
    const base = createMemoryJournal();
    const throwing: JournalPort = {
      ...base,
      async accept() {
        throw new Error("password=hunter2");
      },
    };
    const domainOp: DomainOp = () => ({ ok: true, id: "t1" });
    const execution = createExecutionCoordinator(throwing, {
      resolveBinding: resolver(domainOp),
    });
    const invocationId = mintInvocationId("inv:prewrite-throw");
    const result = await accept(execution, invocationId, domainOp);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.fault.code).toBe(KST_SERVER_TRANSPORT_UNAVAILABLE);
    expect(await base.get(invocationId)).toBeUndefined();
  });

  it("keeps every pre-write adapter failure transition-free", async () => {
    const domainOp: DomainOp = () => ({ ok: true, id: "t1" });

    const openBase = createMemoryJournal();
    const openThrowing: JournalPort = {
      ...openBase,
      async openAttempt() {
        throw new Error("password=hunter2");
      },
    };
    const openExecution = createExecutionCoordinator(openThrowing);
    const openId = mintInvocationId("inv:prewrite-open");
    await accept(openExecution, openId, domainOp);
    const openResult = await openExecution.driveToTerminal(openId);
    expect(openResult.ok).toBe(false);
    expect((await openBase.get(openId))?.phase).toBe("accepted");

    const transactBase = createMemoryJournal();
    const transactThrowing: JournalPort = {
      ...transactBase,
      async transactAttempt() {
        throw new Error("password=hunter2");
      },
    };
    const transactExecution = createExecutionCoordinator(transactThrowing);
    const transactId = mintInvocationId("inv:prewrite-transact");
    await accept(transactExecution, transactId, domainOp);
    const transactResult = await transactExecution.driveToTerminal(transactId);
    expect(transactResult.ok).toBe(false);
    expect(await transactBase.get(transactId)).toMatchObject({
      phase: "attempting",
      attempts: [{ fence: 1, status: "open" }],
    });

    const settleBase = createMemoryJournal();
    const settleThrowing: JournalPort = {
      ...settleBase,
      async settle() {
        throw new Error("password=hunter2");
      },
    };
    const settleExecution = createExecutionCoordinator(settleThrowing);
    const settleId = mintInvocationId("inv:prewrite-settle");
    await accept(settleExecution, settleId, domainOp);
    const opened = await settleExecution.openAttempt(settleId);
    if (!opened.ok) throw new Error("expected open attempt");
    await settleExecution.executeAttempt(settleId, opened.value.fence);
    const settleResult = await settleExecution.settleFromCommit(settleId);
    expect(settleResult.ok).toBe(false);
    expect(await settleBase.get(settleId)).toMatchObject({
      phase: "committed",
      committedFence: opened.value.fence,
    });
    expect((await settleBase.get(settleId))?.terminal).toBeUndefined();

    const rollbackBase = createMemoryJournal();
    const rollbackThrowing: JournalPort = {
      ...rollbackBase,
      async rollbackAttempt() {
        throw new Error("password=hunter2");
      },
    };
    const rollbackExecution = createExecutionCoordinator(rollbackThrowing);
    const rollbackId = mintInvocationId("inv:prewrite-rollback");
    await accept(rollbackExecution, rollbackId, domainOp);
    const rollbackOpened = await rollbackExecution.openAttempt(rollbackId);
    if (!rollbackOpened.ok) throw new Error("expected open attempt");
    await expect(
      rollbackExecution.interruptAttempt(rollbackId, rollbackOpened.value.fence),
    ).resolves.toEqual({ ok: false, reason: "adapter-failure" });
    expect(await rollbackBase.get(rollbackId)).toMatchObject({
      attempts: [{ fence: rollbackOpened.value.fence, status: "open" }],
    });
  });

  describe("unit result", () => {
    const CANONICAL: ServerCallableContract = {
      ...CONTRACT,
      callableId: "todo.seed",
      result: { kind: "canonical" },
    };

    function canonicalResolver(domainOp: DomainOp): ExecutionBindingResolver<undefined> {
      return (identity) =>
        identity.callableId === CANONICAL.callableId
          ? { contract: CANONICAL, domainOp }
          : undefined;
    }

    async function drive(
      contract: ServerCallableContract,
      raw: string,
      domainOp: DomainOp,
      journal = createMemoryJournal(),
    ) {
      const execution = createExecutionCoordinator(journal);
      const invocationId = mintInvocationId(raw);
      await expect(
        execution.accept({
          invocationId,
          contract,
          encodedArgs: encodedArgs(),
          frozenArgs: [{ title: "a" }],
          domainOp,
        }),
      ).resolves.toMatchObject({ ok: true });
      return { invocationId, journal, driven: await execution.driveToTerminal(invocationId) };
    }

    it("commits undefined as the unit and replays it after a cold restart", async () => {
      let calls = 0;
      const domainOp: DomainOp = () => {
        calls += 1;
        return undefined;
      };
      const { invocationId, journal, driven } = await drive(CANONICAL, "inv:unit-commit", domainOp);
      expect(driven).toEqual({
        ok: true,
        outcome: { kind: "succeeded", encodedResult: ENCODED_UNIT_RESULT, result: undefined },
      });
      expect(await journal.get(invocationId)).toMatchObject({
        phase: "settled",
        encodedResult: ENCODED_UNIT_RESULT,
        terminal: { kind: "succeeded", encodedResult: ENCODED_UNIT_RESULT },
      });

      const cold = createExecutionCoordinator(journal, {
        resolveBinding: canonicalResolver(domainOp),
      });
      await expect(cold.recover(invocationId)).resolves.toEqual({
        ok: true,
        outcome: { kind: "succeeded", encodedResult: ENCODED_UNIT_RESULT, result: undefined },
      });
      expect(calls).toBe(1);
    });

    it("keeps explicit null distinct from the unit", async () => {
      const { driven } = await drive(CANONICAL, "inv:unit-null", () => null);
      expect(driven).toEqual({
        ok: true,
        outcome: {
          kind: "succeeded",
          encodedResult: "karst.server-operation.v1/value\nnull",
          result: null,
        },
      });
    });

    it("commits explicit undefined record fields and replays their presence after restart", async () => {
      let calls = 0;
      const domainOp: DomainOp = () => {
        calls += 1;
        return { value: undefined };
      };
      const { invocationId, journal, driven } = await drive(
        CANONICAL,
        "inv:optional-record",
        domainOp,
      );
      expect(driven).toMatchObject({ ok: true, outcome: { kind: "succeeded" } });
      expect(driven).toHaveProperty("outcome.result.value", undefined);
      const record = await journal.get(invocationId);
      expect(record).toMatchObject({ phase: "settled", committedFence: 1 });
      expect(record?.encodedResult).toContain("karst.server-operation.v1/value/optional\n");

      const cold = createExecutionCoordinator(journal, {
        resolveBinding: canonicalResolver(domainOp),
      });
      const recovered = await cold.recover(invocationId);
      expect(recovered).toEqual(driven);
      expect(recovered).toHaveProperty("outcome.result.value", undefined);
      expect(calls).toBe(1);
    });

    it("settles a server function's uncoded failure as phase handler, with no invariant message", async () => {
      const { invocationId, journal, driven } = await drive(CONTRACT, "inv:handler-failure", () => {
        throw uncodedHandlerFailure();
      });
      expect(driven).toMatchObject({
        ok: true,
        outcome: {
          kind: "failed",
          fault: {
            code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
            message: MSG_HANDLER_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
            repair: { params: { phase: "handler" } },
          },
        },
      });
      expect(await journal.get(invocationId)).toMatchObject({ terminal: { kind: "failed" } });
    });

    it("rolls back undefined array slots, and undefined under an exact result contract", async () => {
      for (const [contract, raw, domainOp, params] of [
        [
          CANONICAL,
          "inv:unit-array",
          () => [undefined],
          { operation: "create", path: "result[0]", type: "undefined" },
        ],
        [
          CONTRACT,
          "inv:unit-typed",
          () => undefined,
          { operation: "create", path: "result", type: "undefined", expected: "object" },
        ],
      ] as const) {
        const { invocationId, journal, driven } = await drive(contract, raw, domainOp);
        expect(driven, raw).toMatchObject({
          ok: true,
          outcome: {
            kind: "rejected",
            reject: {
              code: KST_SERVER_RESULT_NOT_TRANSPORTABLE,
              fault: "user",
              repair: { id: "return-plain-data", params },
            },
          },
        });
        expect(await journal.get(invocationId), raw).not.toHaveProperty("committedFence");
      }
    });

    it("settles a committed-but-unsettled unit row on cold recovery", async () => {
      const journal = createMemoryJournal();
      const invocationId = mintInvocationId("inv:unit-cold-committed");
      let calls = 0;
      const domainOp: DomainOp = () => {
        calls += 1;
        return undefined;
      };
      const first = createExecutionCoordinator(journal);
      await expect(
        first.accept({
          invocationId,
          contract: CANONICAL,
          encodedArgs: encodedArgs(),
          frozenArgs: [{ title: "a" }],
          domainOp,
        }),
      ).resolves.toMatchObject({ ok: true });
      const opened = await journal.openAttempt(invocationId);
      if (!opened.ok) throw new Error("expected open attempt");
      await expect(
        journal.transactAttempt(invocationId, opened.value.fence, async () => ({
          kind: "commit",
          encodedResult: ENCODED_UNIT_RESULT,
        })),
      ).resolves.toEqual({
        ok: true,
        value: { kind: "committed", encodedResult: ENCODED_UNIT_RESULT },
      });
      expect(await journal.get(invocationId)).toMatchObject({ phase: "committed" });

      const cold = createExecutionCoordinator(journal, {
        resolveBinding: canonicalResolver(domainOp),
      });
      await expect(cold.recover(invocationId)).resolves.toEqual({
        ok: true,
        outcome: { kind: "succeeded", encodedResult: ENCODED_UNIT_RESULT, result: undefined },
      });
      expect(await journal.get(invocationId)).toMatchObject({
        phase: "settled",
        terminal: { kind: "succeeded", encodedResult: ENCODED_UNIT_RESULT },
      });
      expect(calls).toBe(0);
    });

    it("recovers a pre-change committed value-domain row unchanged", async () => {
      const journal = createMemoryJournal();
      const invocationId = mintInvocationId("inv:unit-pre-change");
      const legacy = 'karst.server-operation.v1/value\n{"id":"t1","ok":true}';
      const first = createExecutionCoordinator(journal);
      await accept(first, invocationId, () => ({ ok: true, id: "unused" }));
      const opened = await journal.openAttempt(invocationId);
      if (!opened.ok) throw new Error("expected open attempt");
      await expect(
        journal.transactAttempt(invocationId, opened.value.fence, async () => ({
          kind: "commit",
          encodedResult: legacy,
        })),
      ).resolves.toEqual({
        ok: true,
        value: { kind: "committed", encodedResult: legacy },
      });

      const cold = createExecutionCoordinator(journal, {
        resolveBinding: resolver(() => ({ ok: true, id: "unused" })),
      });
      await expect(cold.recover(invocationId)).resolves.toEqual({
        ok: true,
        outcome: { kind: "succeeded", encodedResult: legacy, result: { ok: true, id: "t1" } },
      });
    });
  });
});
