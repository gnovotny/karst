/**
 * Portable async journal contract suite.
 *
 * Memory and every production adapter run the same obligations. The corruption
 * proof is mandatory: adapters provide a test-only seam rather than skipping
 * the missing-committed-data invariant.
 */

import { describe, expect, test } from "vitest";

import {
  CODEC_DOMAIN_TUPLE,
  ENCODED_UNIT_RESULT,
  encodeOperationResponse,
  encodeTransportValue,
  type OperationResponseMetadata,
} from "../canonical-codec";
import {
  MSG_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  systemFault4723,
  systemFault4836,
} from "../failure";
import { mintInvocationId, type InvocationId } from "../identity";
import type { JournalPort, JournalTerminalOutcome } from "../journal";
import { createExecutionCoordinator } from "../execution";
import type { ServerCallableContract } from "../contracts";

export type JournalFactory<TTransactionContext = undefined> = () =>
  | JournalPort<TTransactionContext>
  | Promise<JournalPort<TTransactionContext>>;

export type JournalContractOptions<TJournalContext, TProbeContext> = {
  /** Required adapter-owned proof seam; never skipped. */
  readonly corruptCommittedPayload: (
    journal: JournalPort<TJournalContext>,
    id: InvocationId,
  ) => boolean | Promise<boolean>;
  /**
   * Observable transaction proof, for an adapter whose `transactAttempt` gives
   * `work` a context. Memory binds it to its staged transaction harness.
   */
  readonly createTransactionProbe?: () =>
    | JournalTransactionProbe<TProbeContext>
    | Promise<JournalTransactionProbe<TProbeContext>>;
};

export interface JournalTransactionProbe<TTransactionContext> {
  readonly journal: JournalPort<TTransactionContext>;
  stage(context: TTransactionContext, value: string): void | Promise<void>;
  visible(): readonly string[] | Promise<readonly string[]>;
}

const ENCODED_ARGS = `${CODEC_DOMAIN_TUPLE}\n[]`;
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
  if (!result.ok) throw new Error("contract fixture must encode");
  return result.encoded;
}

const ENCODED_BINDING = encoded(BINDING);

async function acceptFixture<TTransactionContext>(
  journal: JournalPort<TTransactionContext>,
  raw: string,
): Promise<InvocationId> {
  const invocationId = mintInvocationId(raw);
  await expect(
    journal.accept({
      invocationId,
      callableId: "op.create",
      version: "1",
      encodedBinding: ENCODED_BINDING,
      encodedArgs: ENCODED_ARGS,
    }),
  ).resolves.toEqual({ ok: true, value: undefined });
  return invocationId;
}

async function commitFixture<TTransactionContext>(
  journal: JournalPort<TTransactionContext>,
  invocationId: InvocationId,
  value: unknown = { ok: true },
) {
  const opened = await journal.openAttempt(invocationId);
  if (!opened.ok) throw new Error("expected open attempt");
  const encodedResult = encoded(value);
  const committed = await journal.transactAttempt(invocationId, opened.value.fence, async () => ({
    kind: "commit",
    encodedResult,
  }));
  expect(committed).toEqual({
    ok: true,
    value: { kind: "committed", encodedResult },
  });
  return { fence: opened.value.fence, encodedResult };
}

function failed(invocationId: InvocationId, fence: number): JournalTerminalOutcome {
  return {
    kind: "failed",
    fence,
    fault: systemFault4723({
      phase: "attempt",
      invocationId: String(invocationId),
      fence,
    }),
  };
}

function outcomeUnknown(invocationId: InvocationId, fence: number): JournalTerminalOutcome {
  return {
    kind: "outcome-unknown",
    fence,
    fault: systemFault4836({ invocationId: String(invocationId), fence }),
  };
}

function attemptFault(invocationId: InvocationId, fence: number) {
  return systemFault4723({ phase: "attempt", invocationId: String(invocationId), fence });
}

function keptFault(invocationId: InvocationId, fence: number): JournalTerminalOutcome {
  return { kind: "kept-writes", fence, fault: attemptFault(invocationId, fence) };
}

export function runJournalContractSuite<TJournalContext, TProbeContext>(
  factory: JournalFactory<TJournalContext>,
  options: JournalContractOptions<TJournalContext, TProbeContext>,
): void {
  describe("JournalPort contract", () => {
    test("accepts one exact canonical envelope and rejects duplicates", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-accept");
      await expect(
        journal.accept({
          invocationId: id,
          callableId: "op.create",
          version: "1",
          encodedBinding: ENCODED_BINDING,
          encodedArgs: ENCODED_ARGS,
        }),
      ).resolves.toEqual({ ok: false, reason: "duplicate-accept" });
      expect(await journal.get(id)).toMatchObject({
        invocationId: id,
        callableId: "op.create",
        version: "1",
        encodedBinding: ENCODED_BINDING,
        encodedArgs: ENCODED_ARGS,
        phase: "accepted",
      });
    });

    test("raw accept validation is contained, exact, and atomic", async () => {
      const journal = await factory();
      const proxy = new Proxy(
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
      await expect(journal.accept(proxy as never)).resolves.toEqual({
        ok: false,
        reason: "invalid-value",
      });

      const cases = [
        {
          invocationId: mintInvocationId("inv:contract-empty-callable"),
          callableId: "",
          version: "1",
          encodedBinding: ENCODED_BINDING,
          encodedArgs: ENCODED_ARGS,
        },
        {
          invocationId: mintInvocationId("inv:contract-empty-version"),
          callableId: "op.create",
          version: "",
          encodedBinding: ENCODED_BINDING,
          encodedArgs: ENCODED_ARGS,
        },
        {
          invocationId: mintInvocationId("inv:contract-noncanonical"),
          callableId: "op.create",
          version: "1",
          encodedBinding: ENCODED_BINDING,
          encodedArgs: `${CODEC_DOMAIN_TUPLE}\n[ ]`,
        },
        {
          invocationId: mintInvocationId("inv:contract-no-binding"),
          callableId: "op.create",
          version: "1",
          encodedArgs: ENCODED_ARGS,
        },
        {
          invocationId: mintInvocationId("inv:contract-noncanonical-binding"),
          callableId: "op.create",
          version: "1",
          encodedBinding: ENCODED_BINDING.replace("\n", "\n "),
          encodedArgs: ENCODED_ARGS,
        },
        {
          invocationId: mintInvocationId("inv:contract-incomplete-binding"),
          callableId: "op.create",
          version: "1",
          encodedBinding: encoded({
            callableId: "op.create",
            version: "1",
          }),
          encodedArgs: ENCODED_ARGS,
        },
        {
          invocationId: mintInvocationId("inv:contract-mismatched-binding"),
          callableId: "op.create",
          version: "1",
          encodedBinding: encoded({
            ...BINDING,
            callableId: "op.other",
          }),
          encodedArgs: ENCODED_ARGS,
        },
        {
          invocationId: mintInvocationId("inv:contract-mismatched-binding-version"),
          callableId: "op.create",
          version: "1",
          encodedBinding: encoded({
            ...BINDING,
            version: "2",
          }),
          encodedArgs: ENCODED_ARGS,
        },
        {
          invocationId: mintInvocationId("inv:contract-extra"),
          callableId: "op.create",
          version: "1",
          encodedBinding: ENCODED_BINDING,
          encodedArgs: ENCODED_ARGS,
          secret: "password=hunter2",
        },
      ];
      for (const input of cases) {
        await expect(journal.accept(input as never)).resolves.toEqual({
          ok: false,
          reason: "invalid-value",
        });
        expect(await journal.get(input.invocationId)).toBeUndefined();
      }
    });

    test("fences are monotonic and replacement requires confirmed rollback", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-fences");
      const first = await journal.openAttempt(id);
      if (!first.ok) throw new Error("expected first attempt");
      await expect(journal.openAttempt(id)).resolves.toEqual({
        ok: false,
        reason: "attempt-already-open",
      });
      await expect(journal.rollbackAttempt(id, first.value.fence)).resolves.toEqual({
        ok: true,
        value: undefined,
      });
      const second = await journal.openAttempt(id);
      if (!second.ok) throw new Error("expected second attempt");
      expect(second.value.fence).toBe(first.value.fence + 1);
      expect((await journal.get(id))?.attempts).toEqual([
        { fence: 1, status: "rolled-back" },
        { fence: 2, status: "open" },
      ]);
    });

    test("invalid and stale fences refuse without running work", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-invalid-fence");
      // Every adapter this suite runs skips work on a fence it can see is not open.
      let calls = 0;
      const first = await journal.openAttempt(id);
      if (!first.ok) throw new Error("expected attempt");
      await expect(journal.rollbackAttempt(id, 0)).resolves.toEqual({
        ok: false,
        reason: "invalid-fence",
      });
      await expect(
        journal.transactAttempt(id, Number.NaN, async () => {
          calls += 1;
          return { kind: "rollback" };
        }),
      ).resolves.toEqual({ ok: false, reason: "invalid-fence" });
      await journal.rollbackAttempt(id, first.value.fence);
      const second = await journal.openAttempt(id);
      if (!second.ok) throw new Error("expected second attempt");
      await expect(
        journal.transactAttempt(id, first.value.fence, async () => {
          calls += 1;
          return { kind: "commit", encodedResult: encoded(1) };
        }),
      ).resolves.toEqual({ ok: false, reason: "stale-fence" });
      expect(calls).toBe(0);
    });

    test("adapter owns commit callback and persists encoded data only", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-transaction");
      const { fence, encodedResult } = await commitFixture(journal, id, { ok: true, id: "t1" });
      const record = await journal.get(id);
      expect(record).toMatchObject({
        phase: "committed",
        committedFence: fence,
        encodedResult,
      });
      expect(record).not.toHaveProperty("committedResult");
      expect(record).not.toHaveProperty("frozenArgs");
      let calls = 0;
      await expect(
        journal.transactAttempt(id, fence, async () => {
          calls += 1;
          return { kind: "commit", encodedResult };
        }),
      ).resolves.toEqual({ ok: false, reason: "already-committed" });
      expect(calls).toBe(0);
    });

    test("noncanonical transaction result rolls back without a torn commit", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-bad-result");
      const opened = await journal.openAttempt(id);
      if (!opened.ok) throw new Error("expected attempt");
      await expect(
        journal.transactAttempt(id, opened.value.fence, async () => ({
          kind: "commit",
          encodedResult: 'karst.server-operation.v1/value\n{"b":1,"a":2}',
        })),
      ).resolves.toEqual({ ok: false, reason: "invalid-value" });
      const record = await journal.get(id);
      expect(record).toMatchObject({
        phase: "attempting",
        attempts: [{ fence: opened.value.fence, status: "rolled-back" }],
      });
      expect(record).not.toHaveProperty("committedFence");
    });

    test("unit, pre-change value and response-selection results commit, settle and read back exactly", async () => {
      const journal = await factory();
      const response = (value: unknown, metadata: OperationResponseMetadata): string => {
        const encoded = encodeOperationResponse(value, metadata);
        if (!encoded.ok) throw new Error("fixture response must encode");
        return encoded.encoded;
      };
      // A pre-change row carries only value-domain bytes; this literal pins
      // them independently of the current encoder.
      for (const [raw, encodedResult] of [
        ["inv:contract-unit-result", ENCODED_UNIT_RESULT],
        ["inv:contract-pre-unit-value", "karst.server-operation.v1/value\ntrue"],
        ["inv:contract-response-unit", response(undefined, { revalidate: "orders[1],customers" })],
        ["inv:contract-response-value", response({ id: "t1" }, { revalidate: "" })],
        [
          "inv:contract-response-redirect",
          response(undefined, {
            revalidate: "orders",
            redirect: { status: 302, location: "/about" },
          }),
        ],
      ] as const) {
        const id = await acceptFixture(journal, raw);
        const opened = await journal.openAttempt(id);
        if (!opened.ok) throw new Error("expected attempt");
        await expect(
          journal.transactAttempt(id, opened.value.fence, async () => ({
            kind: "commit",
            encodedResult,
          })),
        ).resolves.toEqual({
          ok: true,
          value: { kind: "committed", encodedResult },
        });
        await expect(journal.settle(id, { kind: "succeeded", encodedResult })).resolves.toEqual({
          ok: true,
          value: { kind: "succeeded", encodedResult },
        });
        expect(await journal.get(id)).toMatchObject({
          phase: "settled",
          encodedResult,
          terminal: { kind: "succeeded", encodedResult },
        });
      }

      const aliased = await acceptFixture(journal, "inv:contract-unit-aliased");
      const opened = await journal.openAttempt(aliased);
      if (!opened.ok) throw new Error("expected attempt");
      await expect(
        journal.transactAttempt(aliased, opened.value.fence, async () => ({
          kind: "commit",
          encodedResult: `${ENCODED_UNIT_RESULT}null`,
        })),
      ).resolves.toEqual({ ok: false, reason: "invalid-value" });
      expect(await journal.get(aliased)).not.toHaveProperty("committedFence");
    });

    test("callback throw is contained and its transaction is confirmed rolled back", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-callback-throw");
      const opened = await journal.openAttempt(id);
      if (!opened.ok) throw new Error("expected attempt");
      await expect(
        journal.transactAttempt(id, opened.value.fence, async () => {
          throw new Error("password=hunter2");
        }),
      ).resolves.toEqual({ ok: false, reason: "adapter-failure" });
      expect(await journal.get(id)).toMatchObject({
        attempts: [{ fence: opened.value.fence, status: "rolled-back" }],
      });
    });

    test("an attempt's decision reaches the durable record", async () => {
      for (const mode of ["rollback", "invalid", "throw", "commit", "discard"] as const) {
        const journal = await factory();
        const id = await acceptFixture(journal, `inv:contract-decision-${mode}`);
        const opened = await journal.openAttempt(id);
        if (!opened.ok) throw new Error("expected attempt");
        const encodedResult = encoded({ ok: true, mode });
        const result = await journal.transactAttempt(id, opened.value.fence, async () => {
          if (mode === "throw") throw new Error("password=hunter2");
          if (mode === "invalid") {
            return {
              kind: "commit",
              encodedResult: 'karst.server-operation.v1/value\n{"b":1,"a":2}',
            };
          }
          if (mode === "rollback") return { kind: "rollback" };
          if (mode === "discard") return { kind: "discard-and-commit", encodedResult };
          return { kind: "commit", encodedResult };
        });

        if (mode === "commit" || mode === "discard") {
          expect(result).toEqual({
            ok: true,
            value: { kind: "committed", encodedResult },
          });
          expect(await journal.get(id)).toMatchObject({
            phase: "committed",
            committedFence: opened.value.fence,
            encodedResult,
          });
        } else {
          if (mode === "rollback") {
            expect(result).toEqual({
              ok: true,
              value: { kind: "rolled-back" },
            });
          } else {
            expect(result.ok).toBe(false);
          }
          expect(await journal.get(id)).toMatchObject({
            attempts: [{ fence: opened.value.fence, status: "rolled-back" }],
          });
        }
      }
    });

    test.runIf(options.createTransactionProbe !== undefined)(
      "transaction context publishes only with the journal commit",
      async () => {
        for (const mode of ["rollback", "invalid", "throw", "commit", "discard"] as const) {
          const probe = await options.createTransactionProbe!();
          const id = await acceptFixture(probe.journal, `inv:contract-transaction-${mode}`);
          const opened = await probe.journal.openAttempt(id);
          if (!opened.ok) throw new Error("expected attempt");
          const encodedResult = encoded({ ok: true, mode });
          const result = await probe.journal.transactAttempt(
            id,
            opened.value.fence,
            async (context) => {
              await probe.stage(context, mode);
              if (mode === "throw") {
                throw new Error("password=hunter2");
              }
              if (mode === "invalid") {
                return {
                  kind: "commit",
                  encodedResult: 'karst.server-operation.v1/value\n{"b":1,"a":2}',
                };
              }
              if (mode === "rollback") return { kind: "rollback" };
              if (mode === "discard") return { kind: "discard-and-commit", encodedResult };
              return { kind: "commit", encodedResult };
            },
          );

          if (mode === "commit" || mode === "discard") {
            expect(result).toEqual({
              ok: true,
              value: { kind: "committed", encodedResult },
            });
            // A discarded attempt commits its fence and result but none of its work.
            expect(await probe.visible()).toEqual(mode === "commit" ? ["commit"] : []);
            expect(await probe.journal.get(id)).toMatchObject({
              phase: "committed",
              committedFence: opened.value.fence,
            });
          } else {
            if (mode === "rollback") {
              expect(result).toEqual({
                ok: true,
                value: { kind: "rolled-back" },
              });
            } else {
              expect(result.ok).toBe(false);
            }
            expect(await probe.visible()).toEqual([]);
            expect(await probe.journal.get(id)).toMatchObject({
              attempts: [{ fence: opened.value.fence, status: "rolled-back" }],
            });
          }
        }
      },
    );

    test("failed settlement requires the current fence's rollback proof", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-rollback-proof");
      const opened = await journal.openAttempt(id);
      if (!opened.ok) throw new Error("expected attempt");
      await expect(journal.settle(id, failed(id, opened.value.fence))).resolves.toEqual({
        ok: false,
        reason: "rollback-not-confirmed",
      });
      expect((await journal.get(id))?.terminal).toBeUndefined();
    });

    test("a stale failed settlement cannot poison a newer fence", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-stale-failed");
      const first = await journal.openAttempt(id);
      if (!first.ok) throw new Error("expected attempt");
      await journal.rollbackAttempt(id, first.value.fence);
      const second = await journal.openAttempt(id);
      if (!second.ok) throw new Error("expected second attempt");
      await expect(journal.settle(id, failed(id, first.value.fence))).resolves.toEqual({
        ok: false,
        reason: "stale-fence",
      });
      expect((await journal.get(id))?.terminal).toBeUndefined();
    });

    test("failed settlement accepts KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN only and sanitizes payload", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-failed-fault");
      const opened = await journal.openAttempt(id);
      if (!opened.ok) throw new Error("expected attempt");
      await journal.rollbackAttempt(id, opened.value.fence);
      const mutable = {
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
      };
      const settled = await journal.settle(id, {
        kind: "failed",
        fence: opened.value.fence,
        fault: mutable as never,
      });
      expect(settled.ok).toBe(true);
      const terminal = (await journal.get(id))?.terminal;
      expect(terminal?.kind).toBe("failed");
      if (terminal?.kind === "failed") {
        expect(terminal.fault.message).toBe(MSG_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN);
        expect(terminal.fault.message).not.toMatch(/password|hunter2/i);
        expect(terminal.fault.repair.params).toMatchObject({
          invocationId: String(id),
          fence: opened.value.fence,
        });
      }
    });

    test("KST_SERVER_TRANSPORT_UNAVAILABLE and foreign codes cannot publish after acceptance", async () => {
      const journal = await factory();
      for (const [suffix, code, repair] of [
        ["preaccept", "KST_SERVER_TRANSPORT_UNAVAILABLE", "retry-after"],
        ["foreign", `${"KST_"}${"TEST_UNKNOWN"}`, "report-system-fault"],
      ] as const) {
        const id = await acceptFixture(journal, `inv:contract-invalid-code-${suffix}`);
        const opened = await journal.openAttempt(id);
        if (!opened.ok) throw new Error("expected attempt");
        await journal.rollbackAttempt(id, opened.value.fence);
        const refused = await journal.settle(id, {
          kind: "failed",
          fence: opened.value.fence,
          fault: {
            code,
            fault: "system",
            message: "password=hunter2",
            repair: {
              id: repair,
              params: {
                phase: code === "KST_SERVER_TRANSPORT_UNAVAILABLE" ? "pre-accept" : "attempt",
              },
            },
          } as never,
        });
        expect(refused).toEqual({ ok: false, reason: "invalid-fault" });
        expect((await journal.get(id))?.terminal).toBeUndefined();
      }
    });

    test("rejected settlement accepts a coded handler reject and refuses KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-rejected");
      const opened = await journal.openAttempt(id);
      if (!opened.ok) throw new Error("expected attempt");
      await journal.rollbackAttempt(id, opened.value.fence);
      const settled = await journal.settle(id, {
        kind: "rejected",
        fence: opened.value.fence,
        reject: {
          code: "KST_UNCAUGHT_THROW",
          fault: "user",
          thrown: "Error: validation failed",
          repair: {
            id: "inspect-thrown-value",
            params: { add: [], remove: [] },
          },
        },
      });
      expect(settled.ok).toBe(true);
      const terminal = (await journal.get(id))?.terminal;
      expect(terminal).toMatchObject({
        kind: "rejected",
        reject: {
          code: "KST_UNCAUGHT_THROW",
          fault: "user",
          thrown: "Error: validation failed",
        },
      });

      const refusedId = await acceptFixture(journal, "inv:contract-rejected-4723");
      const refusedOpen = await journal.openAttempt(refusedId);
      if (!refusedOpen.ok) throw new Error("expected attempt");
      await journal.rollbackAttempt(refusedId, refusedOpen.value.fence);
      const refused = await journal.settle(refusedId, {
        kind: "rejected",
        fence: refusedOpen.value.fence,
        reject: {
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          fault: "system",
          thrown: "durable invocation system invariant",
        },
      });
      expect(refused).toEqual({ ok: false, reason: "invalid-fault" });
      expect((await journal.get(refusedId))?.terminal).toBeUndefined();
    });

    test("keep-open rolls back the transaction and marks nothing", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-keep-open");
      const opened = await journal.openAttempt(id);
      if (!opened.ok) throw new Error("expected attempt");
      await expect(
        journal.transactAttempt(id, opened.value.fence, async () => ({ kind: "keep-open" })),
      ).resolves.toEqual({ ok: true, value: { kind: "rolled-back" } });
      expect(await journal.get(id)).toMatchObject({
        phase: "attempting",
        attempts: [{ fence: opened.value.fence, status: "open" }],
      });
      // The fence is still live, so the attempt's result can still commit.
      const encodedResult = encoded(true);
      await expect(
        journal.transactAttempt(id, opened.value.fence, async () => ({
          kind: "commit",
          encodedResult,
        })),
      ).resolves.toEqual({ ok: true, value: { kind: "committed", encodedResult } });
    });

    test("kept-writes settles an open attempt, keeps it open and reads back exactly", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-kept-fault");
      const opened = await journal.openAttempt(id);
      if (!opened.ok) throw new Error("expected attempt");
      const fence = opened.value.fence;
      const raw = keptFault(id, fence);
      const dirty = {
        kind: "kept-writes",
        fence,
        fault: { ...attemptFault(id, fence), message: "password=hunter2" },
      } as const;
      const settled = await journal.settle(id, dirty);
      expect(settled).toEqual({ ok: true, value: raw });
      expect(await journal.get(id)).toMatchObject({
        phase: "settled",
        attempts: [{ fence, status: "open" }],
        terminal: raw,
      });

      const rejectedId = await acceptFixture(journal, "inv:contract-kept-reject");
      const rejectedOpen = await journal.openAttempt(rejectedId);
      if (!rejectedOpen.ok) throw new Error("expected attempt");
      const reject = {
        code: "KST_UNCAUGHT_THROW",
        fault: "user" as const,
        thrown: "Error: validation failed",
        repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
      };
      const kept = { kind: "kept-writes", fence: rejectedOpen.value.fence, reject } as const;
      await expect(journal.settle(rejectedId, kept)).resolves.toEqual({ ok: true, value: kept });
      expect((await journal.get(rejectedId))?.terminal).toEqual(kept);
    });

    test("kept-writes needs an open attempt and refuses another code", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-kept-refused");
      const opened = await journal.openAttempt(id);
      if (!opened.ok) throw new Error("expected attempt");
      const fence = opened.value.fence;
      await expect(
        journal.settle(id, {
          kind: "kept-writes",
          fence,
          fault: systemFault4836({ invocationId: String(id), fence }),
        }),
      ).resolves.toEqual({ ok: false, reason: "invalid-fault" });
      await expect(journal.settle(id, keptFault(id, fence + 1))).resolves.toEqual({
        ok: false,
        reason: "stale-fence",
      });
      await journal.rollbackAttempt(id, fence);
      await expect(journal.settle(id, keptFault(id, fence))).resolves.toEqual({
        ok: false,
        reason: "attempt-not-open",
      });
      expect((await journal.get(id))?.terminal).toBeUndefined();
    });

    test("outcome-unknown settles an open or rolled-back attempt with KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN only", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-unknown");
      const opened = await journal.openAttempt(id);
      if (!opened.ok) throw new Error("expected attempt");
      const fence = opened.value.fence;
      await expect(
        journal.settle(id, { kind: "outcome-unknown", fence, fault: attemptFault(id, fence) }),
      ).resolves.toEqual({ ok: false, reason: "invalid-fault" });
      const unknown = outcomeUnknown(id, fence);
      await expect(journal.settle(id, unknown)).resolves.toEqual({ ok: true, value: unknown });
      expect(await journal.get(id)).toMatchObject({
        phase: "settled",
        attempts: [{ fence, status: "open" }],
        terminal: unknown,
      });

      const rolledId = await acceptFixture(journal, "inv:contract-unknown-rolled");
      const rolledOpen = await journal.openAttempt(rolledId);
      if (!rolledOpen.ok) throw new Error("expected attempt");
      await journal.rollbackAttempt(rolledId, rolledOpen.value.fence);
      const rolled = outcomeUnknown(rolledId, rolledOpen.value.fence);
      await expect(journal.settle(rolledId, rolled)).resolves.toEqual({
        ok: true,
        value: rolled,
      });
    });

    test("an immediate terminal is final: a later settle, attempt or rollback changes nothing", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-immediate-final");
      const opened = await journal.openAttempt(id);
      if (!opened.ok) throw new Error("expected attempt");
      const fence = opened.value.fence;
      const unknown = outcomeUnknown(id, fence);
      await journal.settle(id, unknown);
      const before = await journal.get(id);
      await expect(journal.settle(id, keptFault(id, fence))).resolves.toEqual({
        ok: false,
        reason: "already-settled",
      });
      let ran = false;
      await expect(
        journal.transactAttempt(id, fence, async () => {
          ran = true;
          return { kind: "commit", encodedResult: encoded(true) };
        }),
      ).resolves.toEqual({ ok: false, reason: "already-committed" });
      expect(ran).toBe(false);
      await expect(journal.rollbackAttempt(id, fence)).resolves.toEqual({
        ok: false,
        reason: "attempt-not-open",
      });
      await expect(journal.openAttempt(id)).resolves.toEqual({
        ok: false,
        reason: "already-committed",
      });
      expect(await journal.get(id)).toEqual(before);
    });

    test("a committed invocation refuses both immediate terminals", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-immediate-committed");
      const { fence } = await commitFixture(journal, id);
      for (const outcome of [keptFault(id, fence), outcomeUnknown(id, fence)]) {
        await expect(journal.settle(id, outcome)).resolves.toEqual({
          ok: false,
          reason: "committed-cannot-fail",
        });
      }
    });

    test("success settles only the exact durable encoding", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-success-barrier");
      const { encodedResult } = await commitFixture(journal, id, {
        ok: true,
        id: "t1",
      });
      await expect(
        journal.settle(id, {
          kind: "succeeded",
          encodedResult: encoded({ ok: true, id: "lie" }),
        }),
      ).resolves.toEqual({
        ok: false,
        reason: "commit-result-mismatch",
      });
      expect((await journal.get(id))?.phase).toBe("committed");
      await expect(journal.settle(id, { kind: "succeeded", encodedResult })).resolves.toEqual({
        ok: true,
        value: { kind: "succeeded", encodedResult },
      });
      expect((await journal.get(id))?.phase).toBe("settled");
    });

    test("success without commit and failure after commit refuse", async () => {
      const journal = await factory();
      const uncommitted = await acceptFixture(journal, "inv:contract-success-without-commit");
      await expect(
        journal.settle(uncommitted, {
          kind: "succeeded",
          encodedResult: encoded(1),
        }),
      ).resolves.toEqual({ ok: false, reason: "not-committed" });

      const committed = await acceptFixture(journal, "inv:contract-fail-after-commit");
      const { fence } = await commitFixture(journal, committed, 1);
      await expect(journal.settle(committed, failed(committed, fence))).resolves.toEqual({
        ok: false,
        reason: "committed-cannot-fail",
      });
    });

    test("at most one terminal settlement publishes", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-one-terminal");
      const { encodedResult } = await commitFixture(journal, id, true);
      await journal.settle(id, { kind: "succeeded", encodedResult });
      await expect(journal.settle(id, { kind: "succeeded", encodedResult })).resolves.toEqual({
        ok: false,
        reason: "already-settled",
      });
    });

    test("missing committed bytes fail closed through the required proof seam", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-missing-committed");
      const { encodedResult } = await commitFixture(journal, id, 1);
      expect(await options.corruptCommittedPayload(journal, id)).toBe(true);
      await expect(journal.settle(id, { kind: "succeeded", encodedResult })).resolves.toEqual({
        ok: false,
        reason: "missing-committed-data",
      });
      expect((await journal.get(id))?.phase).toBe("committed");
      expect((await journal.get(id))?.terminal).toBeUndefined();
    });

    test("concurrent callbacks for one fence commit at most once", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-concurrent");
      const opened = await journal.openAttempt(id);
      if (!opened.ok) throw new Error("expected attempt");
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const first = journal.transactAttempt(id, opened.value.fence, async () => {
        await gate;
        return { kind: "commit", encodedResult: encoded("first") };
      });
      const second = journal.transactAttempt(id, opened.value.fence, async () => ({
        kind: "commit",
        encodedResult: encoded("second"),
      }));
      release();
      const results = await Promise.all([first, second]);
      const committed = results.filter((result) => result.ok);
      expect(committed).toHaveLength(1);
      expect(results).toContainEqual({ ok: false, reason: "already-committed" });
      const winner = committed[0]!;
      if (!winner.ok || winner.value.kind !== "committed") throw new Error("expected a commit");
      expect(await journal.get(id)).toMatchObject({
        phase: "committed",
        committedFence: opened.value.fence,
        encodedResult: winner.value.encodedResult,
      });
    });

    test("a later fence during a live callback wins, and the callback records nothing", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-live-rollback-race");
      const opened = await journal.openAttempt(id);
      if (!opened.ok) throw new Error("expected attempt");
      let entered!: () => void;
      const insideWork = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const transacting = journal.transactAttempt(id, opened.value.fence, async () => {
        entered();
        await gate;
        return { kind: "commit", encodedResult: encoded("committed") };
      });
      await insideWork;
      // Work before its first database use holds no lock, so recovery proceeds.
      await expect(journal.rollbackAttempt(id, opened.value.fence)).resolves.toEqual({
        ok: true,
        value: undefined,
      });
      await expect(journal.openAttempt(id)).resolves.toEqual({
        ok: true,
        value: { fence: opened.value.fence + 1 },
      });
      release();
      await expect(transacting).resolves.toEqual({ ok: false, reason: "stale-fence" });
      const record = await journal.get(id);
      expect(record?.committedFence).toBeUndefined();
      expect(record?.attempts).toEqual([
        { fence: opened.value.fence, status: "rolled-back" },
        { fence: opened.value.fence + 1, status: "open" },
      ]);
    });

    test("a retransmission during pre-database work joins the first run", async () => {
      const journal = await factory();
      const invocationId = mintInvocationId("inv:contract-retransmission");
      let runs = 0;
      let entered!: () => void;
      const insideBody = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const contract = BINDING as unknown as ServerCallableContract;
      const domainOp = async () => {
        runs += 1;
        entered();
        await gate; // a slow fetch before the body's first database call
        return true;
      };
      const input = {
        invocationId,
        contract,
        encodedArgs: ENCODED_ARGS,
        frozenArgs: [],
        domainOp,
      };
      // The request and its retransmission, each on its own coordinator, as on two hosts.
      const firstHost = createExecutionCoordinator(journal);
      const secondHost = createExecutionCoordinator(journal, {
        resolveBinding: () => ({ contract, domainOp }),
      });
      const accepted = await firstHost.accept(input);
      if (!accepted.ok) throw new Error("expected acceptance");
      const driving = firstHost.driveToTerminal(invocationId, accepted.record);
      await insideBody;

      const rejoined = await secondHost.accept(input);
      if (!rejoined.ok) throw new Error("expected the duplicate to read the durable record");
      await expect(secondHost.driveToTerminal(invocationId, rejoined.record)).resolves.toEqual({
        ok: false,
        reason: "attempt-in-progress",
      });
      const observed = secondHost.observeTerminal(invocationId);
      release();
      const driven = await driving;
      if (!driven.ok) throw new Error("expected the first run to settle");
      expect(driven.outcome).toMatchObject({ kind: "succeeded", result: true });
      expect(await observed).toEqual(driven.outcome);
      expect(runs).toBe(1);
      expect((await journal.get(invocationId))?.attempts).toEqual([
        { fence: 1, status: "committed" },
      ]);
    });

    test("get and recover return the same immutable snapshot", async () => {
      const journal = await factory();
      const id = await acceptFixture(journal, "inv:contract-recover");
      const got = await journal.get(id);
      const recovered = await journal.recover(id);
      expect(recovered).toEqual(got);
      expect(Object.isFrozen(got)).toBe(true);
      expect(Object.isFrozen(got?.attempts)).toBe(true);
    });
  });
}
