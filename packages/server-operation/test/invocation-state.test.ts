/**
 * Closed state machine, single-flight, reset, disposal.
 */
import { describe, expect, it } from "vitest";

import {
  InvocationOccurrence,
  KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  type InvocationId,
  type InvocationState,
} from "../src/index";
import {
  mintInvocationId,
  systemFault4723,
  validateAndSanitizePublishedFault,
} from "../src/host-surface";

describe("InvocationOccurrence state machine", () => {
  it("publishes the exact frozen pending envelope after an accepted run", () => {
    const h = new InvocationOccurrence();
    const received: unknown[] = [];
    h.onStateChange((state) => received.push(state));
    const id = mintInvocationId("inv:listener-pending");

    h.run({ title: "accepted" }, () => id);

    expect(received).toEqual([h.state]);
    expect(received[0]).toBe(h.state);
    expect(Object.isFrozen(received[0])).toBe(true);
  });

  it("projects idle → pending → succeeded", () => {
    const h = new InvocationOccurrence();
    expect(h.state.status).toBe("idle");
    const id = mintInvocationId("inv:ok");
    expect(h.run({ title: "a" }, () => id)).toBeUndefined();
    expect(h.state).toMatchObject({ status: "pending", invocationId: id });
    expect(h.settleSucceeded(id, { ok: true })).toBeUndefined();
    expect(h.state.status).toBe("succeeded");
    if (h.state.status === "succeeded") {
      expect(h.state.result).toEqual({ ok: true });
    }
  });

  it("settles failed with sanitized fault only", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:fail");
    h.run({}, () => id);
    const fault = systemFault4723({ phase: "attempt", invocationId: String(id) });
    expect(h.settleFailed(id, fault)).toBeUndefined();
    expect(h.state.status).toBe("failed");
    if (h.state.status === "failed") {
      expect(h.state.fault.code).toBe(KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN);
      expect(h.state.fault).not.toHaveProperty("stack");
    }
  });

  it("single-flight: second run on pending returns void without minting", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:sf");
    let mintCount = 0;
    h.run({ a: 1 }, () => {
      mintCount += 1;
      return id;
    });
    const second = h.run({ a: 2 }, () => {
      mintCount += 1;
      return mintInvocationId("inv:sf-2");
    });
    expect(second).toBeUndefined();
    expect(mintCount).toBe(1);
    expect(h.state.status).toBe("pending");
    if (h.state.status === "pending") {
      expect(h.state.invocationId).toBe(id);
    }
  });

  it("reset clears only terminal presentation", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:reset");
    h.run({}, () => id);
    h.settleSucceeded(id, { ok: true });
    h.reset();
    expect(h.state.status).toBe("idle");
    // Next explicit run is allowed with a new identity.
    const id2 = mintInvocationId("inv:reset-2");
    expect(h.run({}, () => id2)).toBeUndefined();
    expect(h.state.status).toBe("pending");
  });

  it("reset does nothing while pending", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:reset-pending");
    h.run({}, () => id);
    h.reset();
    expect(h.state.status).toBe("pending");
  });

  it("post-accept dispose detaches observer — no late settlement", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:dispose");
    h.run({}, () => id);
    h.dispose();
    expect(h.observing).toBe(false);
    const late = h.settleSucceeded(id, { ok: true });
    expect(late).toEqual({
      refused: true,
      reason: "disposed-no-late-settlement",
    });
    expect(h.state.status).toBe("pending");
  });

  it("disposed occurrence refuses all further runs (end-of-life)", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:disposed-run");
    h.run({}, () => id);
    h.settleSucceeded(id, { ok: true });
    h.dispose();
    // Terminal + dispose left observing false; run must not accept pending.
    let lateMintCount = 0;
    const refused = h.run({}, () => {
      lateMintCount += 1;
      return mintInvocationId("inv:disposed-run-2");
    });
    expect(refused).toBeUndefined();
    expect(lateMintCount).toBe(0);
    expect(h.state.status).toBe("succeeded");
    // Disposal is end-of-life for presentation too: reset is inert.
    h.reset();
    expect(h.state.status).toBe("succeeded");
    const still = h.run({}, () => {
      lateMintCount += 1;
      return mintInvocationId("inv:disposed-run-3");
    });
    expect(still).toBeUndefined();
    expect(lateMintCount).toBe(0);
  });

  it("freezes stored input and result against later mutation (nested + arrays)", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:freeze");
    const nested = { title: "a" };
    const tags = [{ k: "t1" }];
    const input = { nested, tags };
    expect(h.run(input, () => id)).toBeUndefined();
    nested.title = "mutated";
    tags[0]!.k = "mutated";
    const pending = h.state;
    expect(pending.status).toBe("pending");
    if (pending.status !== "pending") throw new Error("expected pending");
    expect(pending.input).toEqual({
      nested: { title: "a" },
      tags: [{ k: "t1" }],
    });
    expect(Object.isFrozen(pending.input)).toBe(true);
    const inp = pending.input as { nested: object; tags: object[] };
    expect(Object.isFrozen(inp.nested)).toBe(true);
    expect(Object.isFrozen(inp.tags[0])).toBe(true);
    const child = { id: "t1" };
    const items = [{ n: 1 }];
    const result = { ok: true as const, child, items };
    expect(h.settleSucceeded(id, result)).toBeUndefined();
    child.id = "mutated";
    items[0]!.n = 99;
    const succeeded = h.state;
    expect(succeeded.status).toBe("succeeded");
    if (succeeded.status !== "succeeded") throw new Error("expected succeeded");
    expect(succeeded.result).toEqual({
      ok: true,
      child: { id: "t1" },
      items: [{ n: 1 }],
    });
    expect(Object.isFrozen(succeeded.result)).toBe(true);
    const res = succeeded.result as { child: object; items: object[] };
    expect(Object.isFrozen(res.child)).toBe(true);
    expect(Object.isFrozen(res.items[0])).toBe(true);
  });

  it("A″-Imp: cyclic run input fails closed — no stack overflow, state untouched", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:cycle-run");
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic["self"] = cyclic;
    let mintCount = 0;
    const refused = h.run(cyclic, () => {
      mintCount += 1;
      return id;
    });
    expect(refused).toBeUndefined();
    expect(mintCount).toBe(0);
    expect(h.state.status).toBe("idle");
    // Machine still accepts a later valid run.
    expect(
      h.run({ a: 1 }, () => {
        mintCount += 1;
        return id;
      }),
    ).toBeUndefined();
    expect(mintCount).toBe(1);
    expect(h.state.status).toBe("pending");
  });

  it("A″-Imp: cyclic settleSucceeded result fails closed — remains pending", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:cycle-settle");
    h.run({ a: 1 }, () => id);
    const cyclic: Record<string, unknown> = { ok: true };
    cyclic["self"] = cyclic;
    const refused = h.settleSucceeded(id, cyclic);
    expect(refused).toEqual({ refused: true, reason: "cycle" });
    expect(h.state.status).toBe("pending");
    if (h.state.status === "pending") {
      expect(h.state.input).toEqual({ a: 1 });
    }
  });

  it("contains an unknown structural-copy exception during success settlement", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:copy-trap-settle");
    h.run({ a: 1 }, () => id);

    let ownKeysCalls = 0;
    const timeOfCheckTimeOfUse = new Proxy(
      { ok: true },
      {
        ownKeys(target) {
          ownKeysCalls += 1;
          if (ownKeysCalls >= 4) {
            throw new Error("password=hunter2");
          }
          return Reflect.ownKeys(target);
        },
      },
    );

    let refused: ReturnType<typeof h.settleSucceeded>;
    expect(() => {
      refused = h.settleSucceeded(id, timeOfCheckTimeOfUse);
    }).not.toThrow();
    expect(refused!).toEqual({
      refused: true,
      reason: "exotic",
    });
    expect(h.state.status).toBe("pending");
  });

  it("Map / invalid Date / class instance run input fails closed — no half-applied pending", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:exotic-run");
    let mintCount = 0;
    const mapRefused = h.run(new Map([["k", 1]]), () => {
      mintCount += 1;
      return id;
    });
    expect(mapRefused).toBeUndefined();
    expect(mintCount).toBe(0);
    expect(h.state.status).toBe("idle");
    const dateRefused = h.run(new Date(NaN), () => {
      mintCount += 1;
      return id;
    });
    expect(dateRefused).toBeUndefined();
    expect(mintCount).toBe(0);
    expect(h.state.status).toBe("idle");
    // Valid run still accepted after exotic refusals.
    expect(
      h.run({ a: 1 }, () => {
        mintCount += 1;
        return id;
      }),
    ).toBeUndefined();
    expect(mintCount).toBe(1);
    expect(h.state.status).toBe("pending");
  });

  it("Map / invalid Date settleSucceeded result fails closed — remains pending", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:exotic-settle");
    expect(h.run({ a: 1 }, () => id)).toBeUndefined();
    expect(h.settleSucceeded(id, new Map())).toEqual({
      refused: true,
      reason: "exotic",
    });
    expect(h.state.status).toBe("pending");
    expect(h.settleSucceeded(id, new Date(NaN))).toEqual({
      refused: true,
      reason: "exotic",
    });
    expect(h.state.status).toBe("pending");
  });

  it("settleFailed sanitizes and authority-binds fault presentation", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:freeze-fault-occ");
    expect(h.run({ a: 1 }, () => id)).toBeUndefined();
    const mutableFault = {
      code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
      fault: "system" as const,
      message: "password=hunter2",
      repair: {
        id: "report-system-fault" as const,
        params: {
          phase: "attempt" as const,
          invocationId: "attacker-chosen",
          fence: 999,
          detail: { nested: "original" },
        },
      },
    };
    expect(
      h.settleFailed(id, mutableFault as Parameters<InvocationOccurrence["settleFailed"]>[1]),
    ).toBeUndefined();
    const failed = h.state;
    expect(failed.status).toBe("failed");
    if (failed.status !== "failed") throw new Error("expected failed");
    expect(failed.fault).toEqual(
      systemFault4723({
        phase: "attempt",
        invocationId: String(id),
      }),
    );
    expect(failed.fault.message).not.toMatch(/password|hunter2/i);
    expect(failed.fault.repair.params).not.toHaveProperty("detail");
    expect(failed.fault.repair.params).not.toHaveProperty("fence");
    expect(Object.isFrozen(failed.fault)).toBe(true);
    expect(Object.isFrozen(failed.fault.repair)).toBe(true);
    expect(Object.isFrozen(failed.fault.repair.params)).toBe(true);
  });

  it("settleFailed refuses invalid fault shapes without leaving pending", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:invalid-fault-occ");
    h.run({ a: 1 }, () => id);
    const refused = h.settleFailed(id, {
      code: "KST_TEST_UNKNOWN",
      fault: "system",
      message: "password=hunter2",
      repair: {
        id: "report-system-fault",
        params: { phase: "attempt" },
      },
    });
    expect(refused).toEqual({ refused: true, reason: "invalid-fault" });
    expect(h.state.status).toBe("pending");
  });

  it("fault validation contains reflective Proxy traps as typed refusal", () => {
    const throwing = new Proxy(
      {},
      {
        get() {
          throw new Error("password=hunter2");
        },
      },
    );
    let checked: ReturnType<typeof validateAndSanitizePublishedFault> | undefined;
    expect(() => {
      checked = validateAndSanitizePublishedFault(throwing);
    }).not.toThrow();
    expect(checked).toEqual({ ok: false, reason: "fault-exotic" });
  });

  it("identity reuse after terminal refuses fail-closed", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:id-reuse");
    expect(h.run({ a: 1 }, () => id)).toBeUndefined();
    expect(h.settleSucceeded(id, { ok: true })).toBeUndefined();
    h.reset();
    expect(h.state.status).toBe("idle");
    const reuse = h.run({ a: 2 }, () => id);
    expect(reuse).toBeUndefined();
    expect(h.state.status).toBe("idle");
    // Fresh host-minted id still accepted.
    const id2 = mintInvocationId("inv:id-reuse-2");
    expect(h.run({ a: 2 }, () => id2)).toBeUndefined();
    expect(h.state.status).toBe("pending");
  });

  it("A'-Imp1: mutating state envelope cannot bypass single-flight", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:mutable-state");
    h.run({ a: 1 }, () => id);
    const st = h.state;
    expect(Object.isFrozen(st)).toBe(true);
    // Attempt the reviewer's attack: rewrite status to idle and re-run.
    expect(() => {
      (st as { status: string }).status = "idle";
    }).toThrow();
    expect(h.state.status).toBe("pending");
    let secondMinted = false;
    const secondRun = h.run({ a: 2 }, () => {
      secondMinted = true;
      return mintInvocationId("inv:mutable-state-2");
    });
    expect(secondRun).toBeUndefined();
    expect(secondMinted).toBe(false);
    if (h.state.status === "pending") {
      expect(h.state.invocationId).toBe(id);
    }
  });

  it("A'-Imp2: shallow-frozen outer still deep-copies children", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:shallow-frozen");
    const nested = { child: "original" };
    const input = Object.freeze({ nested });
    expect(h.run(input, () => id)).toBeUndefined();
    // External mutation of the still-live child reference must not rewrite
    // presented state (early-return on isFrozen left children mutable before).
    nested.child = "mutated";
    const pending = h.state;
    expect(pending.status).toBe("pending");
    if (pending.status !== "pending") throw new Error("expected pending");
    expect((pending.input as { nested: { child: string } }).nested.child).toBe("original");
    expect(Object.isFrozen((pending.input as { nested: object }).nested)).toBe(true);
  });

  it("domain not-found is succeeded, not failed", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:domain");
    h.run({ id: "missing" }, () => id);
    // Caller supplies domain result union as success.
    expect(h.settleSucceeded(id, { ok: false, reason: "not-found" })).toBeUndefined();
    expect(h.state.status).toBe("succeeded");
  });
});

describe("InvocationOccurrence state listeners", () => {
  it("publishes each successful transition once with the exact frozen state envelope", () => {
    const h = new InvocationOccurrence();
    const received: InvocationState[] = [];
    h.onStateChange((state) => received.push(state));
    const id = mintInvocationId("inv:listener-success");

    h.run({ title: "before" }, () => id);
    const pending = h.state;
    h.settleSucceeded(id, { ok: true });
    const succeeded = h.state;
    h.reset();
    const idle = h.state;

    expect(received).toEqual([pending, succeeded, idle]);
    expect(received[0]).toBe(pending);
    expect(received[1]).toBe(succeeded);
    expect(received[2]).toBe(idle);
    expect(received.every(Object.isFrozen)).toBe(true);
  });

  it("publishes failed settlement once with the exact sanitized envelope", () => {
    const h = new InvocationOccurrence();
    const received: InvocationState[] = [];
    h.onStateChange((state) => received.push(state));
    const id = mintInvocationId("inv:listener-failed");
    const fault = systemFault4723({
      phase: "attempt",
      invocationId: String(id),
    });

    h.run({ title: "before" }, () => id);
    h.settleFailed(id, fault);

    expect(received).toHaveLength(2);
    expect(received[1]).toBe(h.state);
    expect(received[1]).toEqual({
      status: "failed",
      input: { title: "before" },
      fault,
      invocationId: id,
    });
  });

  it("publishes nothing for every refused or no-op occurrence path", () => {
    const h = new InvocationOccurrence();
    const received: InvocationState[] = [];
    h.onStateChange((state) => received.push(state));
    const reused = mintInvocationId("inv:listener-reused");
    const other = mintInvocationId("inv:listener-other");
    const cyclicInput: Record<string, unknown> = {};
    cyclicInput["self"] = cyclicInput;

    h.reset();
    h.run(cyclicInput, () => reused);
    h.run(new Date(NaN), () => reused);
    h.run({}, () => "" as InvocationId);
    expect(received).toEqual([]);

    h.run({ accepted: true }, () => reused);
    expect(received).toHaveLength(1);
    const pending = h.state;

    h.run({ refused: "pending" }, () => other);
    h.reset();
    h.settleSucceeded(other, { ok: true });
    const cyclicResult: Record<string, unknown> = {};
    cyclicResult["self"] = cyclicResult;
    h.settleSucceeded(reused, cyclicResult);
    h.settleSucceeded(reused, new Date(NaN));
    h.settleFailed(reused, {
      code: "KST_TEST_UNKNOWN",
      fault: "system",
      message: "invalid",
      repair: { id: "report-system-fault", params: {} },
    });
    expect(received).toEqual([pending]);

    h.settleSucceeded(reused, { ok: true });
    expect(received).toHaveLength(2);
    const succeeded = h.state;
    h.settleSucceeded(reused, { duplicate: true });
    h.settleFailed(reused, systemFault4723({ phase: "attempt" }));
    expect(received).toEqual([pending, succeeded]);

    h.reset();
    expect(received).toHaveLength(3);
    const idle = h.state;
    h.settleSucceeded(reused, { not: "pending" });
    h.run({ reused: true }, () => reused);
    expect(received).toEqual([pending, succeeded, idle]);

    h.dispose();
    h.run({ disposed: true }, () => other);
    h.settleSucceeded(reused, { late: true });
    h.reset();
    expect(received).toEqual([pending, succeeded, idle]);
  });

  it("supports multiple listeners, idempotent unsubscribe, disposal, and throwing-listener isolation", () => {
    const h = new InvocationOccurrence();
    const first: InvocationState[] = [];
    const second: InvocationState[] = [];
    const removed: InvocationState[] = [];
    h.onStateChange((state) => {
      first.push(state);
      throw new Error("private observer detail");
    });
    h.onStateChange((state) => second.push(state));
    const unsubscribe = h.onStateChange((state) => removed.push(state));
    unsubscribe();
    unsubscribe();

    const id = mintInvocationId("inv:listener-lifecycle");
    expect(() => h.run({ accepted: true }, () => id)).not.toThrow();
    expect(first).toEqual([h.state]);
    expect(second).toEqual([h.state]);
    expect(first[0]).toBe(second[0]);
    expect(removed).toEqual([]);

    h.dispose();
    const inert: InvocationState[] = [];
    const inertUnsubscribe = h.onStateChange((state) => inert.push(state));
    inertUnsubscribe();
    inertUnsubscribe();
    h.settleSucceeded(id, { late: true });
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(inert).toEqual([]);
  });

  it("serializes a legitimate reentrant transition without duplicate or out-of-order delivery", () => {
    const h = new InvocationOccurrence();
    const first: InvocationState[] = [];
    const second: InvocationState[] = [];
    h.onStateChange((state) => {
      first.push(state);
      if (state.status === "succeeded") h.reset();
    });
    h.onStateChange((state) => second.push(state));
    const id = mintInvocationId("inv:listener-reentrant");

    h.run({}, () => id);
    h.settleSucceeded(id, { ok: true });

    expect(first.map(({ status }) => status)).toEqual(["pending", "succeeded", "idle"]);
    expect(second.map(({ status }) => status)).toEqual(["pending", "succeeded", "idle"]);
    expect(first[1]).toBe(second[1]);
    expect(first[2]).toBe(second[2]);
    expect(h.state).toBe(first[2]);
  });

  it("refuses a duplicate success queued from the pending listener", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:listener-double-success");
    const received: InvocationState[] = [];
    const callbackIdentity: boolean[] = [];
    let first: ReturnType<typeof h.settleSucceeded>;
    let second: ReturnType<typeof h.settleSucceeded>;
    h.onStateChange((state) => {
      received.push(state);
      callbackIdentity.push(state === h.state);
      if (state.status === "pending") {
        first = h.settleSucceeded(id, { attempt: "first" });
        second = h.settleSucceeded(id, { attempt: "second" });
      }
    });

    h.run({}, () => id);

    expect(first!).toBeUndefined();
    expect(second!).toEqual({ refused: true, reason: "already-terminal" });
    expect(received.map(({ status }) => status)).toEqual(["pending", "succeeded"]);
    expect(callbackIdentity).toEqual([true, true]);
    expect(h.state).toMatchObject({
      status: "succeeded",
      result: { attempt: "first" },
    });
  });

  it("refuses a failed settlement queued after success from the pending listener", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:listener-success-then-fail");
    const received: InvocationState[] = [];
    let succeeded: ReturnType<typeof h.settleSucceeded>;
    let failed: ReturnType<typeof h.settleFailed>;
    h.onStateChange((state) => {
      received.push(state);
      if (state.status === "pending") {
        succeeded = h.settleSucceeded(id, { ok: true });
        failed = h.settleFailed(
          id,
          systemFault4723({
            phase: "attempt",
            invocationId: String(id),
          }),
        );
      }
    });

    h.run({}, () => id);

    expect(succeeded!).toBeUndefined();
    expect(failed!).toEqual({ refused: true, reason: "already-terminal" });
    expect(received.map(({ status }) => status)).toEqual(["pending", "succeeded"]);
    expect(h.state.status).toBe("succeeded");
  });

  it("publishes only one idle transition when a terminal listener resets twice", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:listener-double-reset");
    const received: InvocationState[] = [];
    h.onStateChange((state) => {
      received.push(state);
      if (state.status === "succeeded") {
        h.reset();
        h.reset();
      }
    });

    h.run({}, () => id);
    h.settleSucceeded(id, { ok: true });

    expect(received.map(({ status }) => status)).toEqual(["pending", "succeeded", "idle"]);
    expect(h.state.status).toBe("idle");
  });

  it("drops a queued terminal transition when the pending listener disposes", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:listener-queued-dispose");
    const received: InvocationState[] = [];
    let settlement: ReturnType<typeof h.settleSucceeded>;
    h.onStateChange((state) => {
      received.push(state);
      if (state.status === "pending") {
        settlement = h.settleSucceeded(id, { late: true });
        h.dispose();
      }
    });

    h.run({}, () => id);

    expect(h.disposed).toBe(true);
    expect(settlement!).toBeUndefined();
    expect(received.map(({ status }) => status)).toEqual(["pending"]);
    expect(h.state.status).toBe("pending");
  });

  it("keeps reset inert when a terminal listener disposes first", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:listener-terminal-dispose");
    const received: InvocationState[] = [];
    h.onStateChange((state) => {
      received.push(state);
      if (state.status === "succeeded") {
        h.dispose();
        h.reset();
      }
    });

    h.run({}, () => id);
    h.settleSucceeded(id, { ok: true });

    expect(h.disposed).toBe(true);
    expect(received.map(({ status }) => status)).toEqual(["pending", "succeeded"]);
    expect(h.state.status).toBe("succeeded");
  });

  it("does not replay pending state to a listener registered late", () => {
    const h = new InvocationOccurrence();
    const id = mintInvocationId("inv:listener-late-registration");
    h.run({}, () => id);
    const received: InvocationState[] = [];

    h.onStateChange((state) => received.push(state));
    expect(received).toEqual([]);
    h.settleSucceeded(id, { ok: true });

    expect(received).toEqual([h.state]);
    expect(received[0]?.status).toBe("succeeded");
  });

  it("admits a fresh run after reentrant settle and reset while refusing a run nested inside mint", () => {
    const h = new InvocationOccurrence();
    const firstId = mintInvocationId("inv:listener-reentrant-first");
    const secondId = mintInvocationId("inv:listener-reentrant-second");
    const forbiddenId = mintInvocationId("inv:listener-mint-nested");
    const received: InvocationState[] = [];
    let nestedMintCount = 0;
    h.onStateChange((state) => {
      received.push(state);
      if (state.status === "pending" && state.invocationId === firstId) {
        h.settleSucceeded(firstId, { ok: true });
      } else if (state.status === "succeeded") {
        h.reset();
        h.run({ generation: 2 }, () => secondId);
      }
    });

    h.run({ generation: 1 }, () => {
      h.run({ forbidden: true }, () => {
        nestedMintCount += 1;
        return forbiddenId;
      });
      return firstId;
    });

    expect(nestedMintCount).toBe(0);
    expect(received.map(({ status }) => status)).toEqual([
      "pending",
      "succeeded",
      "idle",
      "pending",
    ]);
    expect(h.state).toMatchObject({
      status: "pending",
      invocationId: secondId,
      input: { generation: 2 },
    });
  });
});
