import { describe, expect, it } from "vitest";

import { CODEC_DOMAIN_TUPLE, encodeTransportValue } from "../src/index";
import {
  KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  createMemoryJournal,
  systemFault4723,
  systemFault4724,
  type JournalAcceptRecord,
  mintInvocationId,
} from "../src/host-surface";

const encodedArgs = `${CODEC_DOMAIN_TUPLE}\n[]`;
const encodedBinding = encoded({
  callableId: "todo.create",
  version: "1",
  meaning: "create",
  effects: { direct: ["store.write"], transitive: [] },
  authorization: { narrowing: ["tenant"] },
  execution: {
    vehicle: "interpreted-rpc-shell",
    meteringPolicy: "tenant-default",
  },
  args: { elements: [] },
  result: { kind: "boolean" },
});

function acceptRecord(raw: string): JournalAcceptRecord {
  return {
    invocationId: mintInvocationId(raw),
    callableId: "todo.create",
    version: "1",
    encodedBinding,
    encodedArgs,
  };
}

function encoded(value: unknown): string {
  const result = encodeTransportValue(value);
  if (!result.ok) throw new Error("fixture must encode");
  return result.encoded;
}

describe("async durable journal port", () => {
  it("owns the transaction callback and persists encoded values only", async () => {
    const committedWrites: string[] = [];
    const journal = createMemoryJournal({
      transaction: () => {
        const stagedWrites: string[] = [];
        return {
          context: { stagedWrites },
          commit() {
            committedWrites.push(...stagedWrites);
          },
          rollback() {
            stagedWrites.length = 0;
          },
        };
      },
    });
    const record = acceptRecord("inv:async-port");

    const accepted = journal.accept(record);
    expect(accepted).toBeInstanceOf(Promise);
    await expect(accepted).resolves.toEqual({ ok: true, value: undefined });

    const opened = await journal.openAttempt(record.invocationId);
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error("expected open attempt");

    const resultEncoding = encoded({ id: "t1", ok: true });
    const transacted = await journal.transactAttempt(
      record.invocationId,
      opened.value.fence,
      async (context) => {
        context.stagedWrites.push("todo:t1");
        return {
          kind: "commit",
          encodedResult: resultEncoding,
        };
      },
    );

    expect(transacted).toEqual({
      ok: true,
      value: {
        kind: "committed",
        encodedResult: resultEncoding,
      },
    });
    expect(committedWrites).toEqual(["todo:t1"]);

    const durable = await journal.get(record.invocationId);
    expect(durable).toMatchObject({
      invocationId: record.invocationId,
      phase: "committed",
      committedFence: opened.value.fence,
      encodedResult: resultEncoding,
    });
    expect(durable).not.toHaveProperty("frozenArgs");
    expect(durable).not.toHaveProperty("committedResult");
  });

  it("rolls back the transaction callback before failed settlement", async () => {
    const visibleWrites: string[] = [];
    const journal = createMemoryJournal({
      transaction: () => {
        const stagedWrites: string[] = [];
        return {
          context: {
            write(value: string) {
              stagedWrites.push(value);
            },
          },
          commit() {
            visibleWrites.push(...stagedWrites);
          },
          rollback() {
            stagedWrites.length = 0;
          },
        };
      },
    });
    const record = acceptRecord("inv:async-rollback");
    await journal.accept(record);
    const opened = await journal.openAttempt(record.invocationId);
    if (!opened.ok) throw new Error("expected open attempt");

    const transacted = await journal.transactAttempt(
      record.invocationId,
      opened.value.fence,
      async (transaction) => {
        transaction.write("todo:must-not-commit");
        return { kind: "rollback" };
      },
    );
    expect(transacted).toEqual({
      ok: true,
      value: { kind: "rolled-back" },
    });
    expect(visibleWrites).toEqual([]);

    const fault = systemFault4723({
      phase: "attempt",
      invocationId: String(record.invocationId),
      fence: opened.value.fence,
    });
    await expect(
      journal.settle(record.invocationId, {
        kind: "failed",
        fence: opened.value.fence,
        fault,
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: { kind: "failed", fence: opened.value.fence },
    });
  });

  it("requires rollback proof and valid positive fences", async () => {
    const journal = createMemoryJournal();
    const record = acceptRecord("inv:rollback-proof");
    await journal.accept(record);
    const opened = await journal.openAttempt(record.invocationId);
    if (!opened.ok) throw new Error("expected open attempt");

    const failed = {
      kind: "failed" as const,
      fence: opened.value.fence,
      fault: systemFault4723({
        phase: "attempt",
        invocationId: String(record.invocationId),
        fence: opened.value.fence,
      }),
    };
    await expect(journal.settle(record.invocationId, failed)).resolves.toEqual({
      ok: false,
      reason: "rollback-not-confirmed",
    });
    await expect(journal.rollbackAttempt(record.invocationId, 0)).resolves.toEqual({
      ok: false,
      reason: "invalid-fence",
    });
    await expect(
      journal.transactAttempt(record.invocationId, Number.NaN, async () => ({
        kind: "rollback",
      })),
    ).resolves.toEqual({ ok: false, reason: "invalid-fence" });
  });

  it("contains and refuses hostile or malformed raw accept envelopes", async () => {
    const journal = createMemoryJournal();
    const secret = new Proxy(
      {},
      {
        get() {
          throw new Error("password=hunter2");
        },
        ownKeys() {
          throw new Error("password=hunter2");
        },
      },
    );

    await expect(journal.accept(secret as JournalAcceptRecord)).resolves.toEqual({
      ok: false,
      reason: "invalid-value",
    });

    for (const malformed of [
      {
        invocationId: mintInvocationId("inv:empty-callable"),
        callableId: "",
        version: "1",
        encodedBinding,
        encodedArgs,
      },
      {
        invocationId: mintInvocationId("inv:empty-version"),
        callableId: "todo.create",
        version: "",
        encodedBinding,
        encodedArgs,
      },
      {
        invocationId: mintInvocationId("inv:bad-args"),
        callableId: "todo.create",
        version: "1",
        encodedBinding,
        encodedArgs: 42,
      },
      {
        invocationId: mintInvocationId("inv:extra-field"),
        callableId: "todo.create",
        version: "1",
        encodedBinding,
        encodedArgs,
        tenantSecret: "password=hunter2",
      },
    ]) {
      await expect(journal.accept(malformed as unknown as JournalAcceptRecord)).resolves.toEqual({
        ok: false,
        reason: "invalid-value",
      });
    }
  });

  it("rejects KST_SERVER_TRANSPORT_UNAVAILABLE after durable acceptance", async () => {
    const journal = createMemoryJournal();
    const record = acceptRecord("inv:no-postaccept-4724");
    await journal.accept(record);
    const opened = await journal.openAttempt(record.invocationId);
    if (!opened.ok) throw new Error("expected open attempt");
    await journal.rollbackAttempt(record.invocationId, opened.value.fence);

    const refused = await journal.settle(record.invocationId, {
      kind: "failed",
      fence: opened.value.fence,
      fault: systemFault4724({
        phase: "commit" as unknown as "pre-accept",
      }),
    });
    expect(refused).toEqual({ ok: false, reason: "invalid-fault" });

    const accepted = await journal.settle(record.invocationId, {
      kind: "failed",
      fence: opened.value.fence,
      fault: systemFault4723({
        phase: "commit",
        invocationId: String(record.invocationId),
        fence: opened.value.fence,
      }),
    });
    expect(accepted.ok).toBe(true);
    if (accepted.ok && accepted.value.kind === "failed") {
      expect(accepted.value.fault.code).toBe(KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN);
    }
  });
});
