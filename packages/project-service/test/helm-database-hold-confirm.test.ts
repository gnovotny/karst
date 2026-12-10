/**
 * Helm's `confirm_operation` on a database hold (`confirmHelmDatabaseHoldV1`): the cleanup owner over
 * an in-memory database that holds rows or a retained column. Only the held row plan's id reaches
 * the owner; a column cleanup stays terminal-only, and the reply maps onto Helm's statuses.
 */
import { withOpenQuestions } from "./helpers/open-questions";
import { describe, expect, it, vi } from "vitest";
import type { DatabaseCleanupResultV1 } from "@karst/authoring-surface/database-cleanup-contract";
import type { HelmRowHoldQuestion } from "@karst/chat/protocol";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import {
  dataCreatedResultV1,
  relationNameAsStoredKeyNoticeV1,
} from "@karst/authoring-surface/data-tools-contract";
import { rowHoldView } from "../../chat/src/row-hold-view.js";
import type {
  DatabaseCleanupRowRemovePlanV1,
  DatabaseCleanupRowUpdatePlanV1,
  DatabaseCleanupStoragePlanV1,
} from "@karst/authoring-surface/final-authoring-surface";

import {
  createProjectDatabaseCleanup,
  type ProjectDatabaseCleanupContext,
  type ProjectDatabaseCleanupHold,
} from "../src/project-database-cleanup.js";
import { conversationRowHold, createProgramQuestions } from "../src/program-questions.js";
import type { ToolSurface } from "@karst/authoring-surface/final-authoring-surface";
import { projectionFor } from "../../authoring-surface/src/serving";
import {
  compileConversationGrant,
  createProjectAgentCompositionMaterial,
} from "../src/agent-composition.js";
import { conversationPolicyV1 } from "../src/conversation-policy.js";
import { validateKarstConfiguration } from "../src/definition.js";
import {
  confirmHelmDatabaseHoldV1,
  isDatabaseCleanupOperationIdV1,
} from "../src/project-patch-control.js";

const COLUMN_PLAN: DatabaseCleanupStoragePlanV1 = Object.freeze({
  revision: 1,
  cleanupId: "drop-note",
  entity: "orders",
  scope: "columns",
  columns: Object.freeze([Object.freeze({ field: "note", physical: "note" })]),
});

const ROW_PLAN: DatabaseCleanupRowRemovePlanV1 = Object.freeze({
  revision: 1,
  cleanupId: "rows-c",
  entity: "orders",
  scope: "row-remove",
  columns: Object.freeze([]) as readonly [],
  collection: "orders",
  rows: Object.freeze([
    Object.freeze({ id: "c", cells: Object.freeze({ status: "open" }), cut: Object.freeze([]) }),
  ]),
  labels: Object.freeze({ fields: Object.freeze({}), references: Object.freeze({}) }),
  rowsDigest: "digest-c",
});

function fixture(notices: readonly GateDiagnostic[] = []) {
  let held: ProjectDatabaseCleanupHold | null = null;
  let rows = new Set(["c"]);
  let deletes = 0;
  let confirms = 0;
  let changed = false;
  let failNext = false;
  let failWrite = false;
  /** Holds the delete until it settles: a confirmation running while something else arrives. */
  let gate: Promise<void> | null = null;
  const context = (): ProjectDatabaseCleanupContext => ({
    acceptedHead: Object.freeze({ sessionId: "s", walEpoch: "e", seq: 1, projectId: "p" }),
    basis: {
      projectRoot: "/project",
      database: { kind: "sqlite", identity: "database" },
      acceptedRevisionId: "revision",
      acceptedRecordId: "record",
      activeVersionId: "version",
      activeManifestDigest: "manifest",
      workspaceRevision: "workspace",
    },
    blockingRevisions: () => [],
    drained: true,
    database: {
      list: async () => [COLUMN_PLAN],
      inspect: async (id, plan) =>
        id === COLUMN_PLAN.cleanupId
          ? COLUMN_PLAN
          : id === ROW_PLAN.cleanupId && plan !== undefined && rows.has("c") && !changed
            ? plan
            : null,
      completed: async (plan) => plan.scope === "row-remove" && !rows.has("c"),
      planRows: async () => ({ plan: ROW_PLAN, notices }),
      cleanup: async (plan) => {
        if (plan.scope !== "row-remove") throw new Error("a column cleanup ran from Helm");
        if (gate !== null) await gate;
        deletes += 1;
        rows = new Set();
        if (failNext) {
          failNext = false;
          throw new Error("the acknowledgement was lost");
        }
        return "completed" as const;
      },
      dropRemoved: async () => ({ entities: [], columns: [], kept: [] }),
      pendingRemoved: async () => [],
    },
  });
  /** One service process's owner; a new one over the same hold is a restart. */
  const ownerFor = () =>
    createProjectDatabaseCleanup({
      store: {
        read: async () => held,
        replace: async (value) => {
          if (failWrite) {
            failWrite = false;
            throw new Error("the disk is full");
          }
          held = value;
        },
      },
      withCurrentDatabase: (operation) => operation(context()),
    });
  let owner = ownerFor();
  const counted = {
    status: () => owner.status(),
    confirm: (operationId: string) => {
      confirms += 1;
      return owner.confirm(operationId);
    },
  };
  return {
    get owner() {
      return owner;
    },
    restart: async () => {
      owner = ownerFor();
      await owner.recover();
    },
    /** Holds the next deletes until the returned function runs. */
    gate: () => {
      let open!: () => void;
      gate = new Promise((resolve) => (open = resolve));
      return () => {
        gate = null;
        open();
      };
    },
    confirm: (operationId: string) => confirmHelmDatabaseHoldV1(counted, operationId),
    deletes: () => deletes,
    confirms: () => confirms,
    change: () => {
      changed = true;
    },
    failNext: () => {
      failNext = true;
    },
    /** The next hold write throws. */
    failWrite: () => {
      failWrite = true;
    },
  };
}

const remove = { collection: "orders", where: { id: { in: ["c"] } } };

describe("Helm confirmation of a database hold", () => {
  it("routes only dbc1_ ids", () => {
    expect(isDatabaseCleanupOperationIdV1("dbc1_abc")).toBe(true);
    expect(isDatabaseCleanupOperationIdV1("ati1_b3:abc")).toBe(false);
  });

  it("deletes a held row plan once; a later click on the settled hold returns its outcome", async () => {
    const f = fixture();
    const held = await f.owner.requestRowRemove(remove);
    expect(held.outcome).toBe("confirmation-required");
    const operationId = held.operationId!;
    expect(await f.confirm(operationId)).toEqual({ status: "saved", diagnostics: [] });
    expect(f.deletes()).toBe(1);
    // A reloaded card shows the form again; its click returns the settled outcome, no second write.
    expect(await f.confirm(operationId)).toEqual({ status: "saved", diagnostics: [] });
    expect(f.deletes()).toBe(1);
  });

  it("answers a held column cleanup and an id no longer held unavailable, without reaching the owner", async () => {
    const f = fixture();
    const column = await f.owner.request(COLUMN_PLAN.cleanupId);
    expect(column.outcome).toBe("confirmation-required");
    expect(await f.confirm(column.operationId!)).toEqual({
      status: "unavailable",
      diagnostics: [],
    });
    // The row request replaces the column hold; the column id stays unavailable.
    const rows = await f.owner.requestRowRemove(remove);
    expect(await f.confirm(column.operationId!)).toEqual({
      status: "unavailable",
      diagnostics: [],
    });
    expect(await f.confirm("dbc1_unknown")).toEqual({ status: "unavailable", diagnostics: [] });
    expect(f.confirms()).toBe(0);
    expect(f.deletes()).toBe(0);
    expect(f.owner.status().operation?.operationId).toBe(rows.operationId);
  });

  it("maps a lost reply to uncertain, which a later click settles, and a changed row to refused", async () => {
    const f = fixture();
    const held = await f.owner.requestRowRemove(remove);
    f.failNext();
    const lost = await f.confirm(held.operationId!);
    expect(lost.status).toBe("uncertain");
    expect(lost.diagnostics.map((row) => row.code)).toEqual(["KST_DATA_CHANGE_OUTCOME_UNKNOWN"]);
    expect(await f.confirm(held.operationId!)).toEqual({ status: "saved", diagnostics: [] });
    expect(f.deletes()).toBe(1);

    const g = fixture();
    const stale = await g.owner.requestRowRemove(remove);
    g.change();
    const refused = await g.confirm(stale.operationId!);
    expect(refused.status).toBe("refused");
    expect(refused.diagnostics.map((row) => row.code)).toEqual(["KST_DATA_CHANGE_REFUSED"]);
    expect(g.deletes()).toBe(0);
  });
});

/**
 * A chat's `data_remove` call stays open on a row-hold question until the person answers
 * (`conversationRowHold`): a confirmation, Decline, a typed message or Stop ends it. A caller with
 * no person to ask (no conversation, no tool-call id) gets `confirmation-required` back at once.
 */
describe("a chat's held row call", () => {
  const SESSION = "chat-a";
  const callFixture = (conversation = true, notices: readonly GateDiagnostic[] = []) => {
    const f = fixture(notices);
    const questions = withOpenQuestions(
      createProgramQuestions({
        programExists: async () => false,
        ownerOf: () => null,
        lower: () => {
          throw new Error("no program question here");
        },
        endEphemeral: () => undefined,
        creatingConversation: async () => undefined,
      }),
    );
    /** One chat's calls; a restart starts a new one, as a new process would. */
    const chat = (conversationId = SESSION) =>
      conversationRowHold<{ readonly toolCallId?: string }>({
        questions: () => questions,
        conversation: async () =>
          conversation ? { conversationId, origin: "panel", ownerUserId: null } : undefined,
        // The owner of the moment: a restart replaces it.
        answers: {
          claim: (operationId) => f.owner.claim(operationId),
          decline: (operationId) => f.owner.decline(operationId),
        },
      });
    let held = chat();
    const other = chat("chat-b");
    /** `toolCallId` null: a caller that names no tool call (a terminal's). */
    const call = (signal?: AbortSignal, toolCallId: string | null = "tool-a") =>
      held(() => f.owner.requestRowRemove(remove), { toolCallId: toolCallId ?? undefined }, signal);
    /**
     * A call on a result already requested, as two parallel identical requests have one each; in
     * `chat-b` with `elsewhere`.
     */
    const callOn = (result: DatabaseCleanupResultV1, toolCallId: string, elsewhere = false) =>
      (elsewhere ? other : held)(async () => result, { toolCallId });
    /** The open row-hold question, once the call registered it. */
    const asked = async () => {
      await vi.waitFor(() => expect(questions.open(SESSION)).toHaveLength(1));
      return questions.open(SESSION)[0]!;
    };
    const restartOwner = f.restart;
    const restart = async () => {
      await restartOwner();
      held = chat();
    };
    return Object.assign(f, { questions, call, callOn, asked, restart });
  };
  const outcome = (value: unknown) => (value as DatabaseCleanupResultV1).outcome;

  it("returns the confirmation's outcome when the person confirms", async () => {
    const f = callFixture();
    const call = f.call();
    const question = await f.asked();
    expect(question).toMatchObject({ kind: "row-hold", toolCallId: "tool-a", placement: "chat" });
    const operationId = (question as HelmRowHoldQuestion).hold.operationId!;
    expect(await f.confirm(operationId)).toEqual({ status: "saved", diagnostics: [] });
    expect(outcome(await call)).toBe("completed");
    expect(f.deletes()).toBe(1);
    expect(f.questions.open(SESSION)).toEqual([]);
  });

  it("keeps what the request took in its one reading on the outcome the person gives", async () => {
    const notice = relationNameAsStoredKeyNoticeV1("data_update", "orders", [
      { from: "customer", to: "customerId", at: ["data"] },
    ]);
    const f = callFixture(true, [notice]);
    const call = f.call();
    const question = await f.asked();
    await f.confirm((question as HelmRowHoldQuestion).hold.operationId!);
    expect(await call).toMatchObject({ outcome: "completed", notices: [notice] });

    const replied = f.call();
    await f.asked();
    expect(await f.questions.reply(SESSION, "not that one")).toBe(true);
    expect(await replied).toMatchObject({
      outcome: "declined",
      reply: "not that one",
      notices: [notice],
    });
  });

  it("returns declined on Decline, and declined with the text on a typed message; a later confirm deletes nothing", async () => {
    const f = callFixture();
    const call = f.call();
    const question = await f.asked();
    // A new request refuses while the call waits on its hold; this chat's own calls wait instead.
    const operationId = (question as HelmRowHoldQuestion).hold.operationId!;
    expect(await f.owner.requestRowRemove(remove)).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_DATA_CHANGE_REFUSED",
          message: `Nothing was changed: data change ${operationId} from another chat waits for the person's answer, and only one data change waits at a time. Send this call again after the person answers it.`,
          repair: { params: { reason: "refused" } },
        },
      ],
    });
    expect(f.questions.cancel(question.questionId)).toEqual({ ok: true });
    expect(outcome(await call)).toBe("declined");
    expect((await f.owner.confirm(operationId)).outcome).toBe("declined");

    const replied = f.call();
    await f.asked();
    expect(await f.questions.reply(SESSION, "only the open ones")).toBe(true);
    expect(await replied).toMatchObject({ outcome: "declined", reply: "only the open ones" });
    expect(f.deletes()).toBe(0);
  });

  it("ends the call on Stop and releases the hold, so a later confirmation deletes nothing", async () => {
    const f = callFixture();
    const stop = new AbortController();
    const call = f.call(stop.signal);
    const question = await f.asked();
    stop.abort();
    f.questions.abortConversation(SESSION);
    await expect(call).rejects.toThrow(/stopped|aborted/i);
    const operationId = (question as HelmRowHoldQuestion).hold.operationId!;
    expect(f.owner.status().operation).toMatchObject({ operationId, outcome: "declined" });
    expect(await f.confirm(operationId)).toMatchObject({ status: "refused" });
    expect(f.deletes()).toBe(0);
  });

  it("two identical requests share one hold: another chat's call on it is refused and the first still waits", async () => {
    const f = callFixture();
    const [first, second] = await Promise.all([
      f.owner.requestRowRemove(remove),
      f.owner.requestRowRemove(remove),
    ]);
    expect(second.operationId).toBe(first.operationId);
    const one = f.callOn(first, "tool-a");
    const two = f.callOn(second, "tool-b", true);
    expect(await two).toMatchObject({
      outcome: "refused",
      diagnostics: [{ message: expect.stringContaining("already waits for an answer") }],
    });
    const question = await f.asked();
    expect(question.toolCallId).toBe("tool-a");
    expect(f.owner.status().operation?.outcome).toBe("confirmation-required");
    expect(await f.confirm(first.operationId!)).toEqual({ status: "saved", diagnostics: [] });
    expect(outcome(await one)).toBe("completed");
    expect(f.deletes()).toBe(1);
  });

  it("a confirmation already running wins over a Decline that arrives meanwhile", async () => {
    const f = callFixture();
    const call = f.call();
    const question = await f.asked();
    const operationId = (question as HelmRowHoldQuestion).hold.operationId!;
    const open = f.gate();
    const confirmed = f.confirm(operationId);
    await vi.waitFor(() => expect(f.owner.status().operation?.outcome).toBe("waiting"));
    expect(f.questions.cancel(question.questionId)).toEqual({ ok: true });
    open();
    expect(await confirmed).toEqual({ status: "saved", diagnostics: [] });
    expect(outcome(await call)).toBe("completed");
    expect(f.deletes()).toBe(1);
  });

  it("a lost confirm reply returns unknown, and the card's view of that result settles it", async () => {
    const f = callFixture();
    const call = f.call();
    const question = await f.asked();
    f.failNext();
    expect((await f.confirm((question as HelmRowHoldQuestion).hold.operationId!)).status).toBe(
      "uncertain",
    );
    const lost = (await call) as DatabaseCleanupResultV1;
    expect(lost.outcome).toBe("unknown");
    // Every other data request refuses until this is settled; the card offers the settle.
    expect(await f.owner.requestRowRemove(remove)).toMatchObject({ outcome: "refused" });
    const view = rowHoldView(lost);
    expect(view).toMatchObject({ outcome: "unknown", action: "Delete 1 row" });
    expect(await f.confirm(view!.operationId)).toEqual({ status: "saved", diagnostics: [] });
    expect(f.owner.status().operation?.outcome).toBe("completed");
    expect(f.deletes()).toBe(1);
  });

  it("a restart declines a hold a chat call waited on, and keeps a hold no call waited on", async () => {
    const f = callFixture();
    const stop = new AbortController();
    void f.call(stop.signal).catch(() => undefined);
    const question = await f.asked();
    const waited = (question as HelmRowHoldQuestion).hold.operationId!;
    // The process ends with the call still open: no decline reaches the store.
    await f.restart();
    expect(f.owner.status().operation).toMatchObject({ operationId: waited, outcome: "declined" });
    expect(await f.confirm(waited)).toMatchObject({ status: "refused" });
    expect(f.deletes()).toBe(0);

    const terminal = await f.call(undefined, null);
    expect(outcome(terminal)).toBe("confirmation-required");
    await f.restart();
    const kept = (terminal as DatabaseCleanupResultV1).operationId!;
    expect(f.owner.status().operation).toMatchObject({
      operationId: kept,
      outcome: "confirmation-required",
    });
    expect(await f.confirm(kept)).toEqual({ status: "saved", diagnostics: [] });
    expect(f.deletes()).toBe(1);
  });

  it("a claim whose write fails ends the call with the failure and leaves the hold unclaimed", async () => {
    const f = callFixture();
    const held = await f.owner.requestRowRemove(remove);
    f.failWrite();
    await expect(f.callOn(held, "tool-a")).rejects.toThrow("the disk is full");
    expect(f.questions.open(SESSION)).toEqual([]);
    // Nothing is left waiting: the same request returns the hold, and another call can claim it.
    expect(await f.owner.requestRowRemove(remove)).toEqual(held);
    const call = f.callOn(held, "tool-b");
    expect((await f.asked()).toolCallId).toBe("tool-b");
    expect(await f.confirm(held.operationId!)).toEqual({ status: "saved", diagnostics: [] });
    expect(outcome(await call)).toBe("completed");
  });

  it("returns confirmation-required at once with no conversation or tool-call id to ask in", async () => {
    for (const [f, toolCallId] of [
      [callFixture(false), "tool-a"],
      [callFixture(), null],
    ] as const) {
      const result = await f.call(undefined, toolCallId);
      expect(outcome(result)).toBe("confirmation-required");
      expect(f.questions.open(SESSION)).toEqual([]);
      // `karst confirm` still settles it.
      const operationId = (result as DatabaseCleanupResultV1).operationId!;
      expect(await f.confirm(operationId)).toEqual({ status: "saved", diagnostics: [] });
    }
  });
});

// hand-written.plant-stock.1 (run 20261128T131436991Z-3d32ef, frames 2584-2586): three data_update
// calls sent together; the first was held, the other two refused "waits for the person's answer",
// reached the model after the person confirmed, and were never sent again.
describe("a chat's row calls sent together", () => {
  const SESSION = "chat-a";
  const PLANTS = [
    ["a157b2b7-a141-8c30-bf25-7927a0cbd931", "Thyme", 1.5],
    ["c0db4e89-1901-81bd-af7c-83056ae42d79", "Olive tree", 12],
    ["d7d2ef95-0755-8cc3-92c9-7df2b3b389e3", "Lavender Hidcote", 2],
  ] as const;
  const requests = PLANTS.map(([id, , potLitres]) => ({
    collection: "plant",
    where: { id: { equals: id } },
    data: { potLitres: potLitres as number },
  }));
  const idOf = (where: unknown) => (where as { id: { equals: string } }).id.equals;

  const plantFixture = () => {
    const stored = new Map<string, number>(PLANTS.map(([id]) => [id, 0]));
    const labels = new Map<string, string>(PLANTS.map(([id, label]) => [id, label]));
    let held: ProjectDatabaseCleanupHold | null = null;
    const plan = (id: string, potLitres: number): DatabaseCleanupRowUpdatePlanV1 => ({
      revision: 1,
      cleanupId: `update-${id}`,
      entity: "plant",
      scope: "row-update",
      columns: [],
      collection: "plant",
      after: { potLitres },
      rows: [
        {
          id,
          label: labels.get(id)!,
          before: { potLitres: stored.get(id)! },
          stamped: {},
          cut: [],
        },
      ],
      labels: { fields: { potLitres: "Pot litres" }, references: {} },
      rowsDigest: `rows-${id}-${String(stored.get(id))}`,
      resultDigest: `result-${id}`,
    });
    const owner = createProjectDatabaseCleanup({
      store: {
        read: async () => held,
        replace: async (value) => {
          held = value;
        },
      },
      withCurrentDatabase: (operation) =>
        operation({
          acceptedHead: Object.freeze({ sessionId: "s", walEpoch: "e", seq: 1, projectId: "p" }),
          basis: {
            projectRoot: "/project",
            database: { kind: "sqlite", identity: "database" },
            acceptedRevisionId: "revision",
            acceptedRecordId: "record",
            activeVersionId: "version",
            activeManifestDigest: "manifest",
            workspaceRevision: "workspace",
          },
          blockingRevisions: () => [],
          drained: true,
          database: {
            list: async () => [],
            inspect: async (_id, shown) =>
              shown?.scope === "row-update" &&
              stored.get(shown.rows[0]!.id) === shown.rows[0]!.before.potLitres
                ? shown
                : null,
            completed: async (shown) =>
              shown.scope === "row-update" &&
              stored.get(shown.rows[0]!.id) === shown.after.potLitres,
            planRows: async (request) => ({
              plan: plan(
                idOf(request.options.where),
                (request.options.data as { potLitres: number }).potLitres,
              ),
              notices: [],
            }),
            cleanup: async (shown) => {
              if (shown.scope !== "row-update") throw new Error("not a row update");
              stored.set(shown.rows[0]!.id, shown.after.potLitres as number);
              return "completed" as const;
            },
            dropRemoved: async () => ({ entities: [], columns: [], kept: [] }),
            pendingRemoved: async () => [],
          },
        }),
    });
    const questions = withOpenQuestions(
      createProgramQuestions({
        programExists: async () => false,
        ownerOf: () => null,
        lower: () => {
          throw new Error("no program question here");
        },
        endEphemeral: () => undefined,
        creatingConversation: async () => undefined,
      }),
    );
    const hold = conversationRowHold<{ readonly toolCallId?: string }>({
      questions: () => questions,
      conversation: async () => ({ conversationId: SESSION, origin: "panel", ownerUserId: null }),
      answers: owner,
    });
    /** The calls of one reply, started in order as Pi starts them. */
    const send = (signals: readonly (AbortSignal | undefined)[] = [], sent = requests) =>
      sent.map((request, at) =>
        hold(
          () => owner.requestRowUpdate(request),
          { toolCallId: `tool-${String(at)}` },
          signals[at],
        ),
      );
    /** The one open question, once the call `toolCallId` asked it. */
    const asked = async (toolCallId: string) => {
      await vi.waitFor(() =>
        expect(questions.open(SESSION).map((question) => question.toolCallId)).toEqual([
          toolCallId,
        ]),
      );
      return questions.open(SESSION)[0]! as HelmRowHoldQuestion;
    };
    const confirm = (question: HelmRowHoldQuestion) =>
      confirmHelmDatabaseHoldV1(owner, question.hold.operationId!);
    return { owner, hold, questions, send, asked, confirm, stored: () => [...stored.values()] };
  };
  const outcome = (value: unknown) => (value as DatabaseCleanupResultV1).outcome;

  it("runs them one at a time in the order sent: each asks once the one before is answered", async () => {
    const f = plantFixture();
    const calls = f.send();
    for (const [at, call] of calls.entries()) {
      const question = await f.asked(`tool-${String(at)}`);
      expect(await f.confirm(question)).toEqual({ status: "saved", diagnostics: [] });
      expect(outcome(await call)).toBe("completed");
    }
    expect(f.stored()).toEqual([1.5, 12, 2]);
  });

  it("a decline ends the calls waiting behind it unrun and unasked; a later call runs", async () => {
    const f = plantFixture();
    const [first, ...rest] = f.send();
    const question = await f.asked("tool-0");
    const declined = question.hold.operationId!;
    expect(f.questions.cancel(question.questionId)).toEqual({ ok: true });
    expect(outcome(await first)).toBe("declined");
    for (const call of rest)
      expect(await call).toMatchObject({
        outcome: "refused",
        operationId: null,
        diagnostics: [
          {
            code: "KST_DATA_CHANGE_REFUSED",
            message: `Nothing was changed: the person declined ${declined}, which this call waited behind, so this call did not run. If their answer still asks for this change, send this call again. Check: its outcome is "completed".`,
            repair: { params: { reason: "refused" } },
          },
        ],
      });
    expect(f.questions.open(SESSION)).toEqual([]);
    expect(f.stored()).toEqual([0, 0, 0]);
    const [again] = f.send();
    expect(await f.confirm(await f.asked("tool-0"))).toMatchObject({ status: "saved" });
    expect(outcome(await again)).toBe("completed");
  });

  it("a queued update of the same row previews the value the one before it wrote", async () => {
    const f = plantFixture();
    const [first, second] = f.send([], [requests[0]!, { ...requests[0]!, data: { potLitres: 3 } }]);
    await f.confirm(await f.asked("tool-0"));
    expect(outcome(await first)).toBe("completed");
    const question = await f.asked("tool-1");
    expect(question.hold.preview?.plan).toMatchObject({
      after: { potLitres: 3 },
      rows: [{ before: { potLitres: 1.5 } }],
    });
    await f.confirm(question);
    expect(outcome(await second)).toBe("completed");
    expect(f.stored()).toEqual([3, 0, 0]);
  });

  it("after a decline, a call behind an aborted one still refuses naming the declined one", async () => {
    const f = plantFixture();
    const stop = new AbortController();
    const [first, second, third] = f.send([undefined, stop.signal]);
    const question = await f.asked("tool-0");
    stop.abort();
    await expect(second).rejects.toThrow(/aborted/i);
    expect(f.questions.cancel(question.questionId)).toEqual({ ok: true });
    expect(outcome(await first)).toBe("declined");
    expect(await third).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { message: expect.stringContaining(`declined ${question.hold.operationId!}, which`) },
      ],
    });
    expect(f.questions.open(SESSION)).toEqual([]);
    expect(f.stored()).toEqual([0, 0, 0]);
  });

  it("a conversation grant's data_update calls run through the queue", async () => {
    const f = plantFixture();
    const material = createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["bash", "patch", "source-edit"] },
      }),
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection: projectionFor(undefined),
    });
    const base: ToolSurface = {
      specs: material.manifest.tools,
      has: (name) => name === "data_update",
      call: async (name, args) => {
        if (name !== "data_update") throw new Error(`no ${name} here`);
        return f.owner.requestRowUpdate(args as never);
      },
    };
    const unbound = async () => {
      throw new Error("not this test's port");
    };
    const { surface } = compileConversationGrant(
      { ...material, surface: base },
      { policy: conversationPolicyV1("standard") },
      {
        ask: unbound,
        askQuestions: unbound,
        readPage: unbound,
        readServerFailures: unbound,
        appRequest: unbound,
        holdRows: f.hold,
      },
    );
    const context = (at: number) =>
      ({
        revision: 1,
        invocationId: `ati1_b3:${String(at).repeat(32)}`,
        transport: "mcp",
        toolCallId: `tool-${String(at)}`,
      }) as const;
    const [first, second] = requests
      .slice(0, 2)
      .map((request, at) => surface.call("data_update", request, context(at)));
    await f.confirm(await f.asked("tool-0"));
    expect(outcome(await first)).toBe("completed");
    // The second requested only after the first's answer, so its own hold asks now.
    await f.confirm(await f.asked("tool-1"));
    expect(outcome(await second)).toBe("completed");
    expect(f.stored()).toEqual([1.5, 12, 0]);
  });

  it("a conversation grant's data_update of rows its own data_create made runs at once; any other row still asks", async () => {
    const f = plantFixture();
    const material = createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["bash", "patch", "source-edit"] },
      }),
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection: projectionFor(undefined),
    });
    const [thyme, olive] = PLANTS.map(([id]) => id);
    const created: unknown[] = [
      dataCreatedResultV1("plant", [thyme]),
      dataCreatedResultV1("seed", [olive]),
      { revision: 1, outcome: "uncertain", collection: "plant", diagnostics: [] },
    ];
    const base: ToolSurface = {
      specs: material.manifest.tools,
      has: (name) => name === "data_update" || name === "data_create" || name === "data_remove",
      call: async (name, args, context) => {
        if (name === "data_create") return created.shift();
        // A delete the owner wrote at once: it names the rows it deleted.
        if (name === "data_remove")
          return {
            revision: 1,
            outcome: "completed",
            operationId: "dbc1_removed",
            preview: { plan: { scope: "row-remove", collection: "plant", rows: [{ id: thyme }] } },
            diagnostics: [],
          };
        if (name !== "data_update") throw new Error(`no ${name} here`);
        return f.owner.requestRowUpdate(args as never, context.createdRows);
      },
    };
    const unbound = async () => {
      throw new Error("not this test's port");
    };
    /** One chat's grant; `createdRows` is that chat's record, which outlives its attachments. */
    const grant = (createdRows: Map<string, Set<string>>) =>
      compileConversationGrant(
        { ...material, surface: base },
        { policy: conversationPolicyV1("standard") },
        {
          ask: unbound,
          askQuestions: unbound,
          readPage: unbound,
          readServerFailures: unbound,
          appRequest: unbound,
          holdRows: f.hold,
          createdRows,
        },
      ).surface;
    const context = (at: number) =>
      ({
        revision: 1,
        invocationId: `ati1_b3:${String(at).repeat(32)}`,
        transport: "mcp",
        toolCallId: `tool-${String(at)}`,
      }) as const;
    const chat = new Map<string, Set<string>>();
    const surface = grant(chat);
    // The chat created thyme; olive only in another collection; an uncertain create names no row.
    for (const at of [0, 1, 2])
      await surface.call("data_create", { collection: "plant", data: [{}] }, context(at));
    expect(chat).toEqual(
      new Map([
        ["plant", new Set([thyme])],
        ["seed", new Set([olive])],
      ]),
    );

    expect(outcome(await surface.call("data_update", requests[0]!, context(3)))).toBe("completed");
    expect(f.questions.open(SESSION)).toEqual([]);
    expect(f.stored()).toEqual([1.5, 0, 0]);

    const olivePot = surface.call("data_update", requests[1]!, context(4));
    await f.confirm(await f.asked("tool-4"));
    expect(outcome(await olivePot)).toBe("completed");

    // The same chat's next attachment keeps its record; another chat's grant has none.
    expect(
      outcome(
        await grant(chat).call(
          "data_update",
          { ...requests[0]!, data: { potLitres: 3 } },
          context(5),
        ),
      ),
    ).toBe("completed");
    const other = grant(new Map()).call("data_update", requests[2]!, context(6));
    await f.confirm(await f.asked("tool-6"));
    expect(outcome(await other)).toBe("completed");
    expect(f.stored()).toEqual([3, 12, 2]);

    // A completed delete drops its rows from the chat's record.
    await surface.call("data_remove", { collection: "plant", where: {} }, context(7));
    expect(chat.get("plant")).toEqual(new Set());
    expect(chat.get("seed")).toEqual(new Set([olive]));
  });

  it("a Stop of a waiting call ends it; the calls behind it still wait for the first", async () => {
    const f = plantFixture();
    const stop = new AbortController();
    const [first, second, third] = f.send([undefined, stop.signal]);
    const question = await f.asked("tool-0");
    stop.abort();
    await expect(second).rejects.toThrow(/aborted/i);
    expect(f.questions.open(SESSION).map((open) => open.toolCallId)).toEqual(["tool-0"]);
    await f.confirm(question);
    expect(outcome(await first)).toBe("completed");
    await f.confirm(await f.asked("tool-2"));
    expect(outcome(await third)).toBe("completed");
    expect(f.stored()).toEqual([1.5, 0, 2]);
  });
});
