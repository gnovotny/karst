/**
 * Seams the portable journal contract suite cannot see. Design:
 * docs/specs/data.md#invocation-journal.
 */

import { describe, expect, it } from "vitest";

import {
  ENCODED_UNIT_RESULT,
  encodeTransportValue,
  MSG_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
} from "@karst/server-operation";
import {
  mintInvocationId,
  type InvocationId,
  type SanitizedFault,
} from "@karst/server-operation/host";

import { createPgDatabasePort, type DatabasePort } from "../src/database-port.js";
import {
  transactApplicationAttempt,
  withJournalTxn,
  type ApplicationInvocationAttemptStore,
} from "../src/invocation-attempts.js";
import {
  createInvocationJournalPg,
  InvocationJournalCorruptError,
  InvocationJournalReadError,
  INVOCATION_JOURNAL_DDL,
} from "../src/invocation-journal-pg.js";

// ── fixtures (the portable suite's own envelope, `journal-contract.ts:59-81`) ─

const BINDING = {
  callableId: "op.create",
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
} as const;

function encoded(value: unknown): string {
  const result = encodeTransportValue(value);
  if (!result.ok) throw new Error("fixture must encode");
  return result.encoded;
}

const ENCODED_BINDING = encoded(BINDING);
const ENCODED_ARGS = "karst.server-operation.v1/tuple\n[]";

function envelope(id: InvocationId) {
  return {
    invocationId: id,
    callableId: "op.create",
    version: "1",
    encodedBinding: ENCODED_BINDING,
    encodedArgs: ENCODED_ARGS,
  };
}

// ── a real port over a recording fake connection ────────────────────────────

type Rows = { rows: Array<Record<string, unknown>> };
type Handler = (text: string, values: readonly unknown[]) => Rows | Promise<Rows>;

function fakeDatabase(handler: Handler) {
  const log: string[] = [];
  const released: Array<boolean | Error | undefined> = [];
  const client = {
    async query(
      statement: string | { readonly text: string; readonly values: unknown[] },
      params?: unknown[],
    ): Promise<Rows> {
      const text = typeof statement === "string" ? statement : statement.text;
      log.push(text.trim().split("\n")[0]!.trim());
      return handler(text, typeof statement === "string" ? (params ?? []) : statement.values);
    },
    release(destroy?: boolean | Error): void {
      released.push(destroy);
    },
  };
  return {
    database: createPgDatabasePort({ connect: async () => client }),
    client,
    log,
    released,
  };
}

const NO_ROWS: Rows = { rows: [] };

/** A database that fails the test if it is ever reached. */
const forbiddenDatabase: DatabasePort = {
  transaction: async () => {
    throw new Error("the database must not be reached");
  },
  readSnapshot: async () => {
    throw new Error("the database must not be reached");
  },
  previewSnapshot: async () => {
    throw new Error("the database must not be reached");
  },
  readStatement: async () => {
    throw new Error("the database must not be reached");
  },
};

const noSink = (): void => {};

describe("withJournalTxn — the transaction template", () => {
  it("commits and releases without destroying", async () => {
    const { database, log, released } = fakeDatabase(() => NO_ROWS);
    const run = await withJournalTxn(database, async () => ({ commit: true, result: "value" }));
    expect(run).toEqual({ ran: true, value: "value" });
    expect(log).toEqual(["begin", "commit"]);
    expect(released).toEqual([undefined]);
  });

  it("rolls back when the body asks for it, and still answers its result", async () => {
    const { database, log, released } = fakeDatabase(() => NO_ROWS);
    const run = await withJournalTxn(database, async () => ({ commit: false, result: "refusal" }));
    expect(run).toEqual({ ran: true, value: "refusal" });
    expect(log).toEqual(["begin", "rollback"]);
    expect(released).toEqual([undefined]);
  });

  it("gives the body object rows through the session, with its bind values", async () => {
    const seen: Array<readonly unknown[]> = [];
    const { database, log } = fakeDatabase((_text, values) => {
      seen.push(values);
      return { rows: [{ ok: 1 }] };
    });
    const run = await withJournalTxn(database, async (client) => {
      const result = await client.query("select $1::text as ok", ["t1"]);
      return { commit: true, result: result.rows };
    });
    expect(run).toEqual({ ran: true, value: [{ ok: 1 }] });
    expect(log).toEqual(["begin", "select $1::text as ok", "commit"]);
    expect(seen).toContainEqual(["t1"]);
  });

  it("ABORTS on any throw from the body and answers adapter-failure", async () => {
    const { database, log, released } = fakeDatabase(() => NO_ROWS);
    const run = await withJournalTxn(database, async () => {
      throw new Error("password=hunter2");
    });
    expect(run).toEqual({ ran: false });
    // Measured: without this rollback the next checkout inherits
    // the open transaction.
    expect(log).toEqual(["begin", "rollback"]);
    expect(released).toEqual([undefined]);
  });

  it("DESTROYS the connection when the rollback itself fails", async () => {
    for (const body of [
      async () => {
        throw new Error("boom");
      },
      async () => ({ commit: false, result: "refusal" }),
    ]) {
      const { database, released } = fakeDatabase((text) => {
        if (text === "rollback") throw new Error("connection is dead");
        return NO_ROWS;
      });
      await expect(withJournalTxn(database, body)).resolves.toEqual({ ran: false });
      expect(released).toEqual([expect.any(Error)]);
    }
  });

  it("a failed COMMIT is adapter-failure, never success, and destroys the connection", async () => {
    const { database, released } = fakeDatabase((text) => {
      if (text === "commit") throw new Error("commit failed");
      return NO_ROWS;
    });
    const run = await withJournalTxn(database, async () => ({ commit: true, result: "value" }));
    expect(run).toEqual({ ran: false });
    expect(released).toEqual([expect.any(Error)]);
  });

  it("a failed begin never runs the body", async () => {
    let bodyRan = false;
    const { database, log, released } = fakeDatabase((text) => {
      if (text === "begin") throw new Error("begin failed");
      return NO_ROWS;
    });
    const run = await withJournalTxn(database, async () => {
      bodyRan = true;
      return { commit: true, result: "never" };
    });
    expect(run).toEqual({ ran: false });
    expect(bodyRan).toBe(false);
    expect(log).toEqual(["begin"]);
    expect(released).toHaveLength(1);
  });

  it("a connect failure is coded, and no driver error crosses", async () => {
    const database = createPgDatabasePort({
      connect: async () => {
        throw new Error("ECONNREFUSED 127.0.0.1:54329");
      },
    });
    const run = await withJournalTxn(database, async () => ({ commit: true, result: "never" }));
    expect(run).toEqual({ ran: false });
  });

  it("folds a release failure into ran:false", async () => {
    const { database, client, log } = fakeDatabase(() => NO_ROWS);
    client.release = () => {
      throw new Error("release failed with provider detail");
    };
    await expect(
      withJournalTxn(database, async () => ({ commit: true, result: "value" })),
    ).resolves.toEqual({ ran: false });
    expect(log).toEqual(["begin", "commit"]);
  });

  it("refuses to nest inside another transaction, across port instances", async () => {
    let bodyRan = false;
    const outer = fakeDatabase(() => NO_ROWS);
    const inner = fakeDatabase(() => NO_ROWS);
    const body = async () => {
      bodyRan = true;
      return { commit: true, result: "never" };
    };
    await outer.database.transaction(async () => {
      await expect(withJournalTxn(inner.database, body)).resolves.toEqual({ ran: false });
      await expect(withJournalTxn(outer.database, body)).resolves.toEqual({ ran: false });
    });
    expect(bodyRan).toBe(false);
    expect(inner.log).toEqual([]);
    expect(outer.log).toEqual(["begin", "commit"]);
  });
});

describe("journal methods — the frame's failures are adapter-failure", () => {
  const id = mintInvocationId("inv:unit-frame");
  const claimed: Rows = { rows: [{ invocationId: String(id) }] };

  it.each(["begin", "commit"])("a failed %s is adapter-failure", async (statement) => {
    const { database } = fakeDatabase((text) => {
      if (text === statement) throw new Error("password=hunter2");
      return claimed;
    });
    const journal = createInvocationJournalPg({ database, reportSystemFault: noSink });
    await expect(journal.accept(envelope(id))).resolves.toEqual({
      ok: false,
      reason: "adapter-failure",
    });
  });

  it("a nested entry reports adapter-failure and a named read error, with no statement", async () => {
    const { database, log } = fakeDatabase(() => NO_ROWS);
    const journal = createInvocationJournalPg({ database, reportSystemFault: noSink });
    await database.transaction(async () => {
      await expect(journal.accept(envelope(id))).resolves.toEqual({
        ok: false,
        reason: "adapter-failure",
      });
      await expect(journal.openAttempt(id)).resolves.toEqual({
        ok: false,
        reason: "adapter-failure",
      });
      await expect(journal.get(id)).rejects.toBeInstanceOf(InvocationJournalReadError);
    });
    expect(log).toEqual(["begin", "commit"]);
  });
});

describe("transactAttempt — the attempt frame holds only journal writes", () => {
  const id = mintInvocationId("inv:unit-attempt");

  function attemptDatabase() {
    return fakeDatabase((text) => {
      // The unlocked fence read before `work`.
      if (text.includes('select j."callableId"')) {
        return {
          rows: [
            {
              callableId: "op",
              version: "1",
              encodedBinding: "binding",
              encodedArgs: "args",
              phase: "attempting",
              maxFence: 1,
              committedFence: null,
              encodedResult: null,
              terminalKind: null,
              terminalEncodedResult: null,
              terminalFence: null,
              terminalFault: null,
              attempts: [{ fence: 1, status: "open" }],
            },
          ],
        };
      }
      if (text.includes("for update")) {
        return { rows: [{ phase: "attempting", committedFence: null, maxFence: 1 }] };
      }
      if (text.includes('select "status"')) return { rows: [{ status: "open" }] };
      if (text.includes("returning")) return { rows: [{ fence: 1 }] };
      return NO_ROWS;
    });
  }

  it.each([
    ["commit", { kind: "commit", encodedResult: encoded(true) }],
    ["discard-and-commit", { kind: "discard-and-commit", encodedResult: encoded(true) }],
  ] as const)("%s records the result with no savepoint", async (_label, decision) => {
    const { database, log } = attemptDatabase();
    const journal = createInvocationJournalPg({ database, reportSystemFault: noSink });
    await expect(journal.transactAttempt(id, 1, async () => decision)).resolves.toEqual({
      ok: true,
      value: { kind: "committed", encodedResult: decision.encodedResult },
    });
    expect(log.join("\n")).not.toMatch(/savepoint/i);
    expect(log[log.length - 1]).toBe("commit");
  });

  it("a thrown or rolled-back attempt commits its durable mark, with no savepoint", async () => {
    for (const [work, result] of [
      [
        async () => {
          throw new Error("password=hunter2");
        },
        { ok: false, reason: "adapter-failure" },
      ],
      [async () => ({ kind: "rollback" }) as const, { ok: true, value: { kind: "rolled-back" } }],
    ] as const) {
      const { database, log } = attemptDatabase();
      const journal = createInvocationJournalPg({ database, reportSystemFault: noSink });
      await expect(journal.transactAttempt(id, 1, work)).resolves.toEqual(result);
      expect(log.join("\n")).not.toMatch(/savepoint/i);
      expect(log[log.length - 2]).toBe("update karst.invocation_attempts");
      expect(log[log.length - 1]).toBe("commit");
    }
  });
});

describe("openAttempt — the partial unique index is the second enforcer", () => {
  const id = mintInvocationId("inv:unit-open");

  /**
   * The guard (`select 1 … status='open'`) and the effect (the `insert`) are two
   * statements. Under the row lock nothing can interleave — but the index is
   * what makes the invariant true for a writer that did not take that path, and
   * the SQLSTATE it raises must be mapped, not swallowed.
   */
  function openWith(insertError: unknown) {
    return fakeDatabase((text) => {
      if (text.includes("for update")) {
        return {
          rows: [{ phase: "accepted", committedFence: null, terminalKind: null }],
        };
      }
      if (text.includes("limit 1")) return NO_ROWS; // the guard sees no open attempt
      if (text.includes("update karst.invocation_journal")) {
        return { rows: [{ maxFence: 1 }] };
      }
      if (text.includes("insert into karst.invocation_attempts")) {
        throw insertError;
      }
      return NO_ROWS;
    });
  }

  it("maps 23505 on invocation_attempts_one_open to attempt-already-open", async () => {
    const { database, log } = openWith(
      Object.assign(new Error("duplicate key value"), {
        code: "23505",
        constraint: "invocation_attempts_one_open",
      }),
    );
    const journal = createInvocationJournalPg({ database, reportSystemFault: noSink });
    await expect(journal.openAttempt(id)).resolves.toEqual({
      ok: false,
      reason: "attempt-already-open",
    });
    // The "maxFence" bump is discarded with the frame, the array stays dense, and
    // a caught failed statement is never followed by COMMIT.
    expect(log[log.length - 1]).toBe("rollback");
  });

  it("maps any OTHER unique violation to adapter-failure, never a guessed reason", async () => {
    for (const error of [
      Object.assign(new Error("dup"), {
        code: "23505",
        constraint: "invocation_attempts_pkey",
      }),
      Object.assign(new Error("dup"), {
        code: "23505",
        constraint: "invocation_attempts_one_committed",
      }),
      Object.assign(new Error("check"), {
        code: "23514",
        constraint: "invocation_attempts_one_open",
      }),
      new Error("no sqlstate at all"),
    ]) {
      const { database, log } = openWith(error);
      const journal = createInvocationJournalPg({ database, reportSystemFault: noSink });
      await expect(journal.openAttempt(id)).resolves.toEqual({
        ok: false,
        reason: "adapter-failure",
      });
      expect(log[log.length - 1]).toBe("rollback");
    }
  });

  it("treats a 0-row fence bump under the lock as adapter-failure", async () => {
    const { database } = fakeDatabase((text) => {
      if (text.includes("for update")) {
        return {
          rows: [{ phase: "accepted", committedFence: null, terminalKind: null }],
        };
      }
      if (text.includes("limit 1")) return NO_ROWS;
      return NO_ROWS; // the conditional UPDATE matches nothing
    });
    const journal = createInvocationJournalPg({ database, reportSystemFault: noSink });
    // Unreachable under the lock — so it is an invariant violation,
    // never a guessed `stale-fence`/`already-committed`.
    await expect(journal.openAttempt(id)).resolves.toEqual({
      ok: false,
      reason: "adapter-failure",
    });
  });
});

describe("accept — validation precedes any connection", () => {
  const journal = createInvocationJournalPg({
    database: forbiddenDatabase,
    reportSystemFault: noSink,
  });

  it("refuses a malformed envelope without reaching the database", async () => {
    const cases: Array<Record<string, unknown>> = [
      { ...envelope(mintInvocationId("inv:unit-empty-callable")), callableId: "" },
      { ...envelope(mintInvocationId("inv:unit-empty-version")), version: "" },
      {
        ...envelope(mintInvocationId("inv:unit-extra-key")),
        secret: "password=hunter2",
      },
      {
        ...envelope(mintInvocationId("inv:unit-bad-args")),
        encodedArgs: "karst.server-operation.v1/tuple\n[ ]",
      },
      {
        ...envelope(mintInvocationId("inv:unit-mismatched")),
        encodedBinding: encoded({ ...BINDING, callableId: "op.other" }),
      },
    ];
    for (const input of cases) {
      await expect(journal.accept(input as never)).resolves.toEqual({
        ok: false,
        reason: "invalid-value",
      });
    }
  });

  it("refuses a transparent Proxy (host-surface parity)", async () => {
    const proxy = new Proxy(envelope(mintInvocationId("inv:unit-proxy")), {});
    await expect(journal.accept(proxy as never)).resolves.toEqual({
      ok: false,
      reason: "invalid-value",
    });
  });

  it("refuses a binding with an unknown contract key before the re-encode check", async () => {
    // `validateCallableContract` refuses this as `contract-unknown-key`; it does
    // NOT reach `decodeBinding`'s final byte-compare. That compare remains
    // defense-in-depth for a future decoder/validator that normalizes bytes.
    await expect(
      journal.accept({
        ...envelope(mintInvocationId("inv:unit-fat-binding")),
        encodedBinding: encoded({ ...BINDING, extra: "ignored-by-validator" }),
      } as never),
    ).resolves.toEqual({ ok: false, reason: "invalid-value" });
  });

  it("refuses an old-shape binding whose contract still carries pins", async () => {
    // Pins moved to the artifact; a journaled contract with `pins` is the retired shape.
    await expect(
      journal.accept({
        ...envelope(mintInvocationId("inv:unit-pinned-binding")),
        encodedBinding: encoded({
          ...BINDING,
          pins: { programId: "program:test", activationId: "activation:1" },
        }),
      } as never),
    ).resolves.toEqual({ ok: false, reason: "invalid-value" });
  });

  it("refuses a non-id / invalid fence before any connection, in code order", async () => {
    // memory-journal.ts:399-406 — `isInvocationId` FIRST (a non-id answers
    // not-found whatever the fence), then `validFence`, then `work`.
    await expect(
      journal.transactAttempt("" as InvocationId, Number.NaN, async () => ({
        kind: "rollback",
      })),
    ).resolves.toEqual({ ok: false, reason: "not-found" });
    await expect(
      journal.transactAttempt(mintInvocationId("inv:unit-unknown"), Number.NaN, async () => ({
        kind: "rollback",
      })),
    ).resolves.toEqual({ ok: false, reason: "invalid-fence" });
    await expect(journal.rollbackAttempt(mintInvocationId("inv:unit-unknown"), 0)).resolves.toEqual(
      { ok: false, reason: "invalid-fence" },
    );
    await expect(journal.openAttempt("" as InvocationId)).resolves.toEqual({
      ok: false,
      reason: "not-found",
    });
    await expect(journal.get("" as InvocationId)).resolves.toBeUndefined();
  });
});

describe("accept — the divergence sink", () => {
  const id = mintInvocationId("inv:unit-divergent");

  function divergentConnection(stored: Record<string, unknown>) {
    return fakeDatabase((text) => {
      if (text.includes("insert into karst.invocation_journal")) {
        return NO_ROWS; // the claim lost: a row already exists
      }
      if (text.includes('select "callableId"')) return { rows: [stored] };
      return NO_ROWS;
    });
  }

  const same = {
    callableId: "op.create",
    version: "1",
    encodedBinding: ENCODED_BINDING,
    encodedArgs: ENCODED_ARGS,
  };

  it("reports a divergent duplicate through the sink, outside the transaction", async () => {
    const faults: SanitizedFault[] = [];
    const { database, log } = divergentConnection({
      ...same,
      encodedArgs: "karst.server-operation.v1/tuple\n[1]",
    });
    const journal = createInvocationJournalPg({
      database,
      reportSystemFault: (fault) => faults.push(fault),
    });
    await expect(journal.accept(envelope(id))).resolves.toEqual({
      ok: false,
      reason: "duplicate-accept",
    });
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({
      code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
      fault: "system",
      message: MSG_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
      repair: {
        id: "report-system-fault",
        params: { phase: "accept", invocationId: String(id) },
      },
    });
    // The sink ran AFTER the frame closed: host-supplied code must never sit
    // between `begin` and `commit`.
    expect(log[log.length - 1]).toBe("rollback");
  });

  it("does NOT report an identical duplicate", async () => {
    const faults: SanitizedFault[] = [];
    const { database } = divergentConnection(same);
    const journal = createInvocationJournalPg({
      database,
      reportSystemFault: (fault) => faults.push(fault),
    });
    await expect(journal.accept(envelope(id))).resolves.toEqual({
      ok: false,
      reason: "duplicate-accept",
    });
    expect(faults).toEqual([]);
  });

  it("degrades to adapter-failure when the sink throws (never a clean duplicate)", async () => {
    const { database } = divergentConnection({ ...same, version: "2" });
    const journal = createInvocationJournalPg({
      database,
      reportSystemFault: () => {
        throw new Error("sink exploded");
      },
    });
    // A throwing sink means the divergence was NOT recorded; answering a clean
    // `duplicate-accept` would be exactly the silent acceptance the journal
    // forbids, so the wire answer is the coded floor.
    await expect(journal.accept(envelope(id))).resolves.toEqual({
      ok: false,
      reason: "adapter-failure",
    });
  });
});

describe("application invocation attempt — joined transaction semantics", () => {
  const id = mintInvocationId("inv:application-attempt");

  function storeFixture(overrides: Partial<ApplicationInvocationAttemptStore> = {}) {
    const calls: string[] = [];
    const store: ApplicationInvocationAttemptStore = {
      lockInvocation: async () => {
        calls.push("lock-invocation");
        return { phase: "attempting", committedFence: null, maxFence: 1 };
      },
      readAttemptStatus: async () => {
        calls.push("read-attempt");
        return "open";
      },
      markAttemptRolledBack: async () => {
        calls.push("mark-rolled-back");
        return true;
      },
      markAttemptCommitted: async () => {
        calls.push("mark-committed");
        return true;
      },
      recordCommittedResult: async () => {
        calls.push("record-result");
        return true;
      },
      rollbackBoundary: async <T>(callback: () => T | Promise<T>): Promise<T> => {
        calls.push("boundary-open");
        try {
          const value = await callback();
          calls.push("boundary-release");
          return value;
        } catch (error) {
          calls.push("boundary-rollback");
          throw error;
        }
      },
      ...overrides,
    };
    return { calls, store };
  }

  it("commits domain work and the durable encoded result inside one private boundary", async () => {
    const { calls, store } = storeFixture();
    const result = await transactApplicationAttempt(store, id, 1, async () => {
      calls.push("domain-work");
      return { kind: "commit", encodedResult: encoded({ ok: true }) };
    });

    expect(result).toEqual({
      result: {
        ok: true,
        value: { kind: "committed", encodedResult: encoded({ ok: true }) },
      },
      rollbackOuter: false,
    });
    expect(calls).toEqual([
      "lock-invocation",
      "read-attempt",
      "boundary-open",
      "domain-work",
      "mark-committed",
      "record-result",
      "boundary-release",
    ]);
  });

  it("records the unit result and refuses a unit spelling that carries a body", async () => {
    const { store } = storeFixture();
    await expect(
      transactApplicationAttempt(store, id, 1, async () => ({
        kind: "commit",
        encodedResult: ENCODED_UNIT_RESULT,
      })),
    ).resolves.toEqual({
      result: {
        ok: true,
        value: { kind: "committed", encodedResult: ENCODED_UNIT_RESULT },
      },
      rollbackOuter: false,
    });

    const refused = storeFixture();
    await expect(
      transactApplicationAttempt(refused.store, id, 1, async () => ({
        kind: "commit",
        encodedResult: `${ENCODED_UNIT_RESULT}null`,
      })),
    ).resolves.toEqual({
      result: { ok: false, reason: "invalid-value" },
      rollbackOuter: false,
    });
    expect(refused.calls.at(-1)).toBe("mark-rolled-back");
  });

  it("rolls domain work back before durably marking the attempt rolled back", async () => {
    const { calls, store } = storeFixture();
    const result = await transactApplicationAttempt(store, id, 1, async () => {
      calls.push("domain-work");
      return { kind: "rollback" };
    });

    expect(result).toEqual({
      result: { ok: true, value: { kind: "rolled-back" } },
      rollbackOuter: false,
    });
    expect(calls).toEqual([
      "lock-invocation",
      "read-attempt",
      "boundary-open",
      "domain-work",
      "boundary-rollback",
      "mark-rolled-back",
    ]);
  });

  it("preserves thrown-work and invalid-value reasons while recording rollback", async () => {
    for (const [label, work, expected] of [
      [
        "throw",
        async () => {
          throw new Error("domain failure");
        },
        { ok: false, reason: "adapter-failure" },
      ],
      [
        "invalid",
        async () => ({ kind: "commit", encodedResult: "not encoded" }),
        { ok: false, reason: "invalid-value" },
      ],
    ] as const) {
      const { calls, store } = storeFixture();
      const result = await transactApplicationAttempt(store, id, 1, work as never);
      expect(result, label).toEqual({ result: expected, rollbackOuter: false });
      expect(calls.at(-1), label).toBe("mark-rolled-back");
    }
  });

  it("keeps guard reason and fence precedence before domain work", async () => {
    const scenarios = [
      {
        label: "missing",
        overrides: { lockInvocation: async () => undefined },
        reason: "not-found",
      },
      {
        label: "committed",
        overrides: {
          lockInvocation: async () => ({
            phase: "committed",
            committedFence: 1,
            maxFence: 1,
          }),
        },
        reason: "already-committed",
      },
      {
        label: "stale",
        overrides: {
          lockInvocation: async () => ({
            phase: "attempting",
            committedFence: null,
            maxFence: 2,
          }),
        },
        reason: "stale-fence",
      },
      {
        label: "closed",
        overrides: { readAttemptStatus: async () => "rolled-back" },
        reason: "attempt-not-open",
      },
    ] as const;
    for (const scenario of scenarios) {
      const { store } = storeFixture(
        scenario.overrides as Partial<ApplicationInvocationAttemptStore>,
      );
      let worked = false;
      const result = await transactApplicationAttempt(store, id, 1, async () => {
        worked = true;
        return { kind: "rollback" };
      });
      expect(result, scenario.label).toEqual({
        result: { ok: false, reason: scenario.reason },
        rollbackOuter: true,
      });
      expect(worked, scenario.label).toBe(false);
    }
  });

  it("requires an outer rollback when commit finalization cannot be proven", async () => {
    const { calls, store } = storeFixture({
      markAttemptCommitted: async () => false,
    });
    const result = await transactApplicationAttempt(store, id, 1, async () => ({
      kind: "commit",
      encodedResult: encoded(true),
    }));

    expect(result).toEqual({
      result: { ok: false, reason: "adapter-failure" },
      rollbackOuter: true,
    });
    expect(calls.at(-1)).toBe("boundary-rollback");
    expect(calls).not.toContain("mark-rolled-back");
  });
});

describe("get — the read path", () => {
  const id = mintInvocationId("inv:unit-read");

  function row(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      callableId: "op.create",
      version: "1",
      encodedBinding: ENCODED_BINDING,
      encodedArgs: ENCODED_ARGS,
      phase: "accepted",
      maxFence: 0,
      committedFence: null,
      encodedResult: null,
      terminalKind: null,
      terminalEncodedResult: null,
      terminalFence: null,
      terminalFault: null,
      attempts: [],
      ...over,
    };
  }

  function journalOver(handler: Handler) {
    const connection = fakeDatabase(handler);
    return {
      journal: createInvocationJournalPg({
        database: connection.database,
        reportSystemFault: noSink,
      }),
      ...connection,
    };
  }

  it("issues ONE statement with no transaction and no lock", async () => {
    const { journal, log, released } = journalOver(() => ({
      rows: [row()],
    }));
    await journal.get(id);
    await journal.recover(id);
    expect(log).toHaveLength(2);
    expect(log[0]).toContain("select");
    expect(log[1]).toContain("select");
    expect(log.join("\n")).not.toMatch(/for update|for share/i);
    expect(released).toEqual([undefined, undefined]);
  });

  it("returns EXACTLY copyDurableRecord's allow-set, frozen, absent keys omitted", async () => {
    const { journal } = journalOver(() => ({
      rows: [
        row({
          phase: "committed",
          maxFence: 1,
          committedFence: 1,
          encodedResult: encoded(true),
          // Extra DATABASE columns are invisible; one extra OBJECT key is a
          // coded KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN acceptance-schema fault naming that key.
          createdAt: new Date(),
          attempts: [{ fence: 1, status: "committed" }],
        }),
      ],
    }));
    const record = await journal.get(id);
    expect(Object.keys(record ?? {}).sort()).toEqual([
      "attempts",
      "callableId",
      "committedFence",
      "encodedArgs",
      "encodedBinding",
      "encodedResult",
      "invocationId",
      "maxFence",
      "phase",
      "version",
    ]);
    expect(record).not.toHaveProperty("terminal");
    expect(record).not.toHaveProperty("createdAt");
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(record?.attempts)).toBe(true);
    expect(Object.isFrozen(record?.attempts[0])).toBe(true);
  });

  it("REBUILDS a failed terminal's fault from constants — raw jsonb never escapes", async () => {
    const { journal } = journalOver(() => ({
      rows: [
        row({
          phase: "settled",
          maxFence: 1,
          attempts: [{ fence: 1, status: "rolled-back" }],
          terminalKind: "failed",
          terminalFence: 1,
          terminalFault: {
            code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
            fault: "system",
            message: "password=hunter2",
            repair: {
              id: "report-system-fault",
              params: {
                phase: "attempt",
                invocationId: "password=hunter2",
                fence: 999,
              },
            },
          },
        }),
      ],
    }));
    const terminal = (await journal.get(id))?.terminal;
    expect(terminal?.kind).toBe("failed");
    if (terminal?.kind === "failed") {
      expect(terminal.fault.message).toBe(MSG_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN);
      expect(JSON.stringify(terminal.fault)).not.toMatch(/password|hunter2/i);
      // Authority is the ROW's, not the column's.
      expect(terminal.fault.repair.params).toEqual({
        phase: "attempt",
        invocationId: String(id),
        fence: 1,
      });
    }
  });

  it("throws a NAMED corrupt error (coded upstream) for an unpublishable fault", async () => {
    for (const fault of [
      {
        code: "KST_TEST_UNKNOWN",
        fault: "system",
        message: "x",
        repair: { id: "report-system-fault", params: { phase: "attempt" } },
      },
      {
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        message: "x",
        repair: { id: "retry-after", params: { phase: "pre-accept" } },
      },
      null,
    ]) {
      const { journal } = journalOver(() => ({
        rows: [
          row({
            phase: "settled",
            maxFence: 1,
            attempts: [{ fence: 1, status: "rolled-back" }],
            terminalKind: "failed",
            terminalFence: 1,
            terminalFault: fault,
          }),
        ],
      }));
      // `get` has no error channel, so returning `undefined` would be a silent
      // lie ("not found"). The coordinator's `callAdapter` codes this throw as
      // `adapter-failure` (execution.ts:232-238).
      await expect(journal.get(id)).rejects.toBeInstanceOf(InvocationJournalCorruptError);
    }
  });

  it("throws a corrupt error for an impossible phase / status / fence", async () => {
    for (const over of [
      { phase: "in-flight" },
      { maxFence: 1, attempts: [{ fence: 1, status: "wedged" }] },
      { maxFence: 1, attempts: [{ fence: 0, status: "open" }] },
      { maxFence: -1 },
    ]) {
      const { journal } = journalOver(() => ({ rows: [row(over)] }));
      await expect(journal.get(id)).rejects.toBeInstanceOf(InvocationJournalCorruptError);
    }
  });

  it("maps an infrastructure read failure to a named error, leaking no driver payload", async () => {
    const { journal, released } = journalOver((text) => {
      if (!text.includes("select j.")) return NO_ROWS;
      throw Object.assign(new Error('relation "karst.x" does not exist'), {
        code: "42P01",
        severity: "ERROR",
        detail: "secret",
      });
    });
    await expect(journal.get(id)).rejects.toBeInstanceOf(InvocationJournalReadError);
    await expect(journal.get(id)).rejects.toThrow(/^invocation journal read failed$/);
    expect(released).toEqual([undefined, undefined]);
  });

  it("maps a lost connection and a failed checkout to the named read error", async () => {
    const lost = new Error("password=hunter2");
    const { journal, released } = journalOver(() => {
      throw lost;
    });
    await expect(journal.get(id)).rejects.toBeInstanceOf(InvocationJournalReadError);
    expect(released).toEqual([lost]);

    const unreachable = createInvocationJournalPg({
      database: createPgDatabasePort({
        connect: async () => Promise.reject(new Error("password=hunter2")),
      }),
      reportSystemFault: noSink,
    });
    await expect(unreachable.get(id)).rejects.toBeInstanceOf(InvocationJournalReadError);
  });

  it("answers the read error for a get inside a transaction", async () => {
    const { database } = fakeDatabase(() => NO_ROWS);
    const journal = createInvocationJournalPg({ database, reportSystemFault: noSink });
    await database.transaction(async () => {
      await expect(journal.get(id)).rejects.toBeInstanceOf(InvocationJournalReadError);
    });
  });

  it("does not read a corrupt row as a read failure, or a read failure as corrupt", async () => {
    const corrupt = journalOver(() => ({ rows: [row({ phase: "in-flight" })] }));
    await expect(corrupt.journal.get(id)).rejects.toBeInstanceOf(InvocationJournalCorruptError);
    const failed = journalOver((text) => {
      if (text.includes("select j.")) throw new Error("connection lost");
      return NO_ROWS;
    });
    await expect(failed.journal.get(id)).rejects.not.toBeInstanceOf(InvocationJournalCorruptError);
  });

  it("folds a read client release failure into a named error", async () => {
    const { database, client } = fakeDatabase(() => NO_ROWS);
    client.release = () => {
      throw new Error("release failed with provider detail");
    };
    const journal = createInvocationJournalPg({ database, reportSystemFault: noSink });
    await expect(journal.get(id)).rejects.toBeInstanceOf(InvocationJournalReadError);
    await expect(journal.recover(id)).rejects.toThrow(/^invocation journal read failed$/);
  });

  it("zero rows is the contract's not-found", async () => {
    const { journal } = journalOver(() => NO_ROWS);
    await expect(journal.get(id)).resolves.toBeUndefined();
    await expect(journal.recover(id)).resolves.toBeUndefined();
  });
});

describe("INVOCATION_JOURNAL_DDL", () => {
  it("is karst-internal: it never touches platform or a publication", () => {
    expect(INVOCATION_JOURNAL_DDL).not.toMatch(/\bplatform\b/i);
    expect(INVOCATION_JOURNAL_DDL).toContain("karst.invocation_journal");
    expect(INVOCATION_JOURNAL_DDL).toContain("karst.invocation_attempts");
    expect(INVOCATION_JOURNAL_DDL).not.toMatch(/publication/i);
  });

  it("carries the two partial unique indexes the guards are backed by", () => {
    expect(INVOCATION_JOURNAL_DDL).toContain(
      "create unique index if not exists invocation_attempts_one_open",
    );
    expect(INVOCATION_JOURNAL_DDL).toContain(
      "create unique index if not exists invocation_attempts_one_committed",
    );
  });

  it("rebuilds only the terminal-vocabulary CHECKs; other constraints stay add-if-missing", () => {
    // I5/I7 grew a `rejected` shape. Same-name CHECKs are kept silently on
    // add-if-missing (HRD-095), so those two are drop+add. Nothing else drops.
    expect(INVOCATION_JOURNAL_DDL).toMatch(
      /drop constraint if exists invocation_journal_terminal_shape_ck/,
    );
    expect(INVOCATION_JOURNAL_DDL).toMatch(
      /drop constraint if exists invocation_journal_failed_not_committed_ck/,
    );
    const drops = INVOCATION_JOURNAL_DDL.match(/drop constraint if exists \S+/g) ?? [];
    expect(drops).toEqual([
      "drop constraint if exists invocation_journal_terminal_shape_ck;",
      "drop constraint if exists invocation_journal_failed_not_committed_ck;",
    ]);
    for (const name of [
      "invocation_journal_phase_ck",
      "invocation_journal_max_fence_ck",
      "invocation_journal_committed_fence_ck",
      "invocation_journal_result_requires_commit_ck",
      "invocation_journal_settled_ck",
      "invocation_journal_terminal_fence_ck",
      "invocation_attempts_status_ck",
      "invocation_attempts_fence_ck",
    ]) {
      expect(INVOCATION_JOURNAL_DDL).toContain(`conname = '${name}'`);
      expect(INVOCATION_JOURNAL_DDL).toContain(`add constraint ${name}`);
    }
    expect(INVOCATION_JOURNAL_DDL).toContain("add constraint invocation_journal_terminal_shape_ck");
    expect(INVOCATION_JOURNAL_DDL).toContain(
      "add constraint invocation_journal_failed_not_committed_ck",
    );
    expect(INVOCATION_JOURNAL_DDL).toContain(
      "\"terminalKind\" in ('rejected', 'kept-writes', 'outcome-unknown')",
    );
  });
});
