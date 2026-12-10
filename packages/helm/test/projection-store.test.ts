import { describe, expect, test } from "vitest";
import type { ApplicationNodeIdV1 } from "@karst/authoring-surface/application-projection-contract";
import type {
  ApplicationProjectionConfirmationV1,
  ApplicationProjectionWriteOutcomeV1,
  ApplicationProjectionWriteRequestV1,
} from "../src/projection-protocol";
import type { ApplicationReply } from "../src/panel/application-channel";
import type { ProjectionChannel } from "../src/panel/projection-channel";
import { acceptKey, diagnosticKey } from "../src/panel/projection-model";
import { createProjectionStore } from "../src/panel/projection-store";
import {
  basisOf,
  detailOf,
  DIAGNOSTICS,
  graphReply,
  PANEL_LISTS,
  ROWS,
  selectorOf,
} from "./projection-fixture";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const saved = (seq: number): ApplicationReply<ApplicationProjectionWriteOutcomeV1> => ({
  kind: "served",
  value: {
    revision: 1,
    outcome: "saved",
    basis: basisOf(seq),
    application: { entries: [] },
    diagnostics: [],
  },
});
const refused = (
  code: string,
  message = "refused",
): ApplicationReply<ApplicationProjectionWriteOutcomeV1> => ({
  kind: "refused",
  diagnostics: [{ code, fault: "user", message }],
});

/** A store over a scripted channel and a status source the test drives. */
function harness(options: { visible?: boolean } = {}) {
  let seq = 1;
  let rows = ROWS;
  const graphs: number[] = [];
  const writes: ApplicationProjectionWriteRequestV1[] = [];
  const writeReplies: ApplicationReply<ApplicationProjectionWriteOutcomeV1>[] = [];
  const reads: unknown[] = [];
  const readReplies: ApplicationReply<never>[] = [];
  const channel: ProjectionChannel = {
    graph: async () => {
      graphs.push(seq);
      return { kind: "served", value: graphReply(seq, { rows }) };
    },
    read: async (request) => {
      reads.push(request);
      const scripted = readReplies.shift();
      if (scripted !== undefined) return scripted;
      const node = request.node as ApplicationNodeIdV1;
      const page =
        request.cursor === undefined
          ? detailOf(node, [{ kind: "renders", from: "decl:app#App", to: node }], "ap1_next")
          : detailOf(node, [{ kind: "uses", from: node, to: "decl:billing/invoice#total" }]);
      return {
        kind: "served",
        value: { revision: 1, outcome: "read", basis: basisOf(seq), result: page },
      };
    },
    write: async (request) => {
      writes.push(request);
      return writeReplies.shift() ?? saved(seq);
    },
    element: async () => ({ kind: "unavailable" }),
    catalog: async () => ({ kind: "unavailable" }),
    rebase: () => Promise.reject(new Error("the store does not rebase")),
    check: () => Promise.reject(new Error("the store does not check")),
  };
  let listener: ((status: { latest: ReturnType<typeof selectorOf> | null }) => void) | undefined;
  let ids = 0;
  const store = createProjectionStore({
    channel,
    visible: options.visible ?? true,
    requestId: () => `r${String(++ids)}`,
    status: {
      subscribe: (next) => {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    },
  });
  return {
    store,
    graphs,
    writes,
    writeReplies,
    reads,
    readReplies,
    accept: (next: number, nextRows = rows) => {
      seq = next;
      rows = nextRows;
      listener?.({ latest: selectorOf(next) });
    },
    moveHead: (next: number) => {
      seq = next;
    },
  };
}

describe("projection store", () => {
  test("reads the graph once, then again only when history names another accepted revision", async () => {
    const h = harness();
    await settle();
    h.accept(1);
    await settle();
    expect(h.graphs).toEqual([1]);
    h.accept(2);
    await settle();
    expect(h.graphs).toEqual([1, 2]);
    expect(h.store.view()?.key).toBe(
      `${selectorOf(2).acceptedRevisionId}/${selectorOf(2).acceptedRecordId}`,
    );
  });

  test("a hidden tab reads on its next show", async () => {
    const h = harness({ visible: false });
    await settle();
    h.accept(2);
    await settle();
    expect(h.graphs).toEqual([]);
    h.store.setVisible(true);
    await settle();
    expect(h.graphs).toEqual([2]);
  });

  test("a reload keeps the selection while the node exists and reads its detail at the new basis", async () => {
    const h = harness();
    await settle();
    h.store.select("decl:ledger#Entry");
    await settle();
    expect(h.store.detail("decl:ledger#Entry")?.phase).toBe("ready");
    h.accept(2);
    await settle();
    expect(h.store.selected()).toBe("decl:ledger#Entry");
    expect(h.reads).toEqual([
      { node: "decl:ledger#Entry", ...PANEL_LISTS },
      { node: "decl:ledger#Entry", ...PANEL_LISTS },
    ]);
    h.accept(
      3,
      ROWS.filter((row) => row.id !== "decl:ledger#Entry"),
    );
    await settle();
    expect(h.store.selected()).toBeNull();
  });

  test("a selection names a node of the graph; anything else keeps the current one and says so", async () => {
    const h = harness();
    expect(h.store.select("decl:ledger#Entry")).toBe(false);
    await settle();
    expect(h.store.select("decl:ledger#Entry")).toBe(true);
    expect(h.store.select("decl:nowhere#X")).toBe(false);
    await settle();
    expect(h.store.selected()).toBe("decl:ledger#Entry");
    expect(h.store.select(null)).toBe(true);
    await settle();
    expect(h.store.selected()).toBeNull();
  });

  test("a detail read at another basis than the graph's reads the graph again, then the detail at the new basis", async () => {
    const h = harness();
    await settle();
    h.moveHead(2);
    h.store.select("decl:ledger#Entry");
    await settle();
    expect(h.graphs).toEqual([1, 2]);
    expect(h.reads).toEqual([
      { node: "decl:ledger#Entry", ...PANEL_LISTS },
      { node: "decl:ledger#Entry", ...PANEL_LISTS },
    ]);
    expect(h.store.detail("decl:ledger#Entry")?.phase).toBe("ready");
  });

  test("a stale cursor (KST_SOURCE_TARGET_STALE) reads the graph and the detail again", async () => {
    const h = harness();
    await settle();
    h.store.select("decl:ledger#Entry");
    await settle();
    h.readReplies.push(refused("KST_SOURCE_TARGET_STALE") as ApplicationReply<never>);
    h.store.loadMoreDetail("decl:ledger#Entry");
    h.store.loadMoreDetail("decl:ledger#Entry");
    await settle();
    expect(h.graphs).toEqual([1, 1]);
    expect(h.reads).toEqual([
      { node: "decl:ledger#Entry", ...PANEL_LISTS },
      { node: "decl:ledger#Entry", ...PANEL_LISTS, cursor: "ap1_next" },
      { node: "decl:ledger#Entry", ...PANEL_LISTS },
    ]);
    expect(h.store.detail("decl:ledger#Entry")?.phase).toBe("ready");
  });

  test("detail pages append edges from the continuation", async () => {
    const h = harness();
    await settle();
    h.store.select("decl:billing/invoice#Invoice");
    await settle();
    h.store.loadMoreDetail("decl:billing/invoice#Invoice");
    await settle();
    const entry = h.store.detail("decl:billing/invoice#Invoice");
    expect(entry?.phase === "ready" ? entry.detail.edges.map((edge) => edge.kind) : entry).toEqual([
      "renders",
      "uses",
    ]);
    expect(entry?.phase === "ready" ? entry.detail.continuation : "no").toBeUndefined();
    expect(h.reads.at(-1)).toEqual({
      node: "decl:billing/invoice#Invoice",
      ...PANEL_LISTS,
      cursor: "ap1_next",
    });
  });

  test("a saved repair sends the shown basis with a new request id and reads the graph at the saved revision", async () => {
    const h = harness();
    await settle();
    h.moveHead(2);
    h.writeReplies.push(saved(2));
    h.store.repair(acceptKey("decl:billing/invoice#total"), [
      { kind: "member.tag", node: "decl:billing/invoice#total", area: "billing" },
    ]);
    await settle();
    expect(h.writes).toEqual([
      {
        requestId: "r1",
        basis: basisOf(1),
        operations: [{ kind: "member.tag", node: "decl:billing/invoice#total", area: "billing" }],
      },
    ]);
    expect(h.graphs).toEqual([1, 2]);
    expect(h.store.repairState(acceptKey("decl:billing/invoice#total"))).toBeUndefined();
    // The status for the saved revision arrives after the reread: nothing more to read.
    h.accept(2);
    await settle();
    expect(h.graphs).toEqual([1, 2]);
  });

  test("a stale basis reads the graph again and keeps the row's choice; saving again is a new request at the new basis", async () => {
    const h = harness();
    await settle();
    const key = diagnosticKey(
      DIAGNOSTICS.find((diagnostic) => diagnostic.reason === "conflicting-tags")!,
    );
    h.moveHead(2);
    h.writeReplies.push(refused("KST_SOURCE_TARGET_STALE"));
    h.store.repair(
      key,
      [{ kind: "member.move", node: "decl:lib/badge#Badge", area: "billing" }],
      "billing",
    );
    await settle();
    expect(h.store.repairState(key)).toEqual({ phase: "stale", choice: "billing" });
    expect(h.graphs).toEqual([1, 2]);
    h.store.repair(
      key,
      [{ kind: "member.move", node: "decl:lib/badge#Badge", area: "billing" }],
      "billing",
    );
    await settle();
    expect(h.writes.map((write) => [write.requestId, write.basis])).toEqual([
      ["r1", basisOf(1)],
      ["r2", basisOf(2)],
    ]);
  });

  test("a refusal stays in its row; an unknown outcome retries with the same request", async () => {
    const h = harness();
    await settle();
    const key = acceptKey("decl:billing/invoice#total");
    const operations = [
      { kind: "member.tag", node: "decl:billing/invoice#total", area: "billing" },
    ] as const;
    h.writeReplies.push(refused("KST_SOURCE_REQUEST_INVALID", "not that"));
    h.store.repair(key, operations);
    await settle();
    expect(h.store.repairState(key)).toEqual({
      phase: "refused",
      message: "KST_SOURCE_REQUEST_INVALID: not that",
    });
    h.writeReplies.push({ kind: "unknown", message: "offline" });
    h.store.repair(key, operations);
    await settle();
    expect(h.store.repairState(key)?.phase).toBe("unknown");
    h.store.retryRepair(key);
    await settle();
    expect(h.writes.map((write) => write.requestId)).toEqual(["r1", "r2", "r2"]);
    expect(h.writes[2]).toBe(h.writes[1]);
  });

  test("a repair whose save asks for confirmation saved nothing; confirming sends it again with the confirmation under a new request id", async () => {
    const h = harness();
    await settle();
    const key = diagnosticKey(
      DIAGNOSTICS.find((diagnostic) => diagnostic.reason === "conflicting-tags")!,
    );
    const operations = [
      { kind: "member.move", node: "decl:lib/badge#Badge", area: "billing" },
    ] as const;
    const asks = (
      confirmation: Pick<ApplicationProjectionConfirmationV1, "reasons" | "misfits">,
    ): ApplicationReply<ApplicationProjectionWriteOutcomeV1> => ({
      kind: "served",
      value: {
        revision: 1,
        outcome: "confirmation-required",
        basis: basisOf(1),
        diagnostics: [],
        confirmation: { operationId: "ati1_b3:op", assessmentId: "aa2_b3:a", ...confirmation },
      },
    });
    h.writeReplies.push(asks({ reasons: ["blast-radius-budget-exceeded"], misfits: [] }));
    h.store.repair(key, operations, "billing");
    await settle();
    expect(h.store.repairState(key)).toMatchObject({
      phase: "confirm",
      message: "Nothing was saved: this change needs confirmation; blast-radius-budget-exceeded",
      choice: "billing",
    });
    expect(h.graphs).toEqual([1]);
    h.moveHead(2);
    h.writeReplies.push(saved(2));
    h.store.confirmRepair(key);
    await settle();
    expect(h.writes).toEqual([
      { requestId: "r1", basis: basisOf(1), operations },
      {
        requestId: "r2",
        basis: basisOf(1),
        operations,
        confirmation: { assessmentId: "aa2_b3:a", reasons: ["blast-radius-budget-exceeded"] },
      },
    ]);
    expect(h.store.repairState(key)).toBeUndefined();
    expect(h.graphs).toEqual([1, 2]);

    // Misfits are not a write's to answer: the repair shows what it asks as a refusal.
    h.writeReplies.push(
      asks({
        reasons: [],
        misfits: [
          {
            id: "m1",
            kind: "enum",
            entity: "notes",
            field: "kind",
            value: "old",
            rows: 1,
            options: [],
          },
        ],
      }),
    );
    h.store.repair(key, operations, "billing");
    await settle();
    expect(h.store.repairState(key)).toEqual({
      phase: "refused",
      message:
        "Nothing was saved: this change needs confirmation; 1 row(s) of application data do not fit",
      choice: "billing",
    });
    h.store.confirmRepair(key);
    await settle();
    expect(h.writes).toHaveLength(3);
  });
});
