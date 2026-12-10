// @vitest-environment jsdom
import { render } from "../../solid-kernel/web/web.js";
import { createEffect, mapArray, NotReadyError, onCleanup } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";
import {
  createOptimisticView,
  type OptimisticListView,
  type OptimisticScalarView,
} from "../src/exports/reactive-data/index.js";
import type { QueryReference } from "../src/exports/reactive-data/provider.js";
import type {
  ManagedBaseV1,
  ManagedOptimisticViewSinkV1,
  ManagedPredictionV1,
} from "../src/exports/reactive-data/managed-optimism.js";

const A = "a".repeat(32),
  B = "b".repeat(32);
const providerSymbol = Symbol.for("karst.reactive-data.provider.v1");
const head = (position: number) => ({ streamId: "s", position: String(position) });
const dispatch = (
  sink: ManagedOptimisticViewSinkV1,
  token: string,
  sequence: number,
  operations: readonly ManagedPredictionV1[],
) => sink.dispatch({ token, submission: sequence, sequence, mapping: "mapping", operations });
const receipt = (
  value: unknown,
  position: number,
  roster: readonly string[] = [],
  statuses: readonly ("covered" | "uncovered" | "unknown")[] | null = [],
): ManagedBaseV1 => ({
  value,
  head: head(position),
  rosterRevision: position + 1,
  roster,
  coverage:
    statuses === null
      ? null
      : statuses.map((status, i) =>
          status === "covered"
            ? { token: roster[i]!, status, result: { id: 2 } }
            : { token: roster[i]!, status },
        ),
});

function harness<Q extends QueryReference>(query: Q, build: (host: HTMLElement) => void) {
  const sinks: ManagedOptimisticViewSinkV1[] = [];
  let disposed = 0;
  (globalThis as Record<PropertyKey, unknown>)[providerSymbol] = {
    revision: 1,
    optimism: {
      bindView: (
        _query: QueryReference,
        _args: () => readonly unknown[],
        _options: unknown,
        sink: ManagedOptimisticViewSinkV1,
      ) => {
        sinks.push(sink);
        return () => {
          disposed++;
        };
      },
    },
  };
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => build(host), host);
  return {
    sinks,
    host,
    dispose: () => {
      dispose();
      expect(disposed).toBe(sinks.length);
      host.remove();
    },
  };
}
const query = <T>(name: string, value: T): QueryReference =>
  Object.assign(() => value, { key: name, keyFor: () => name });
async function drain() {
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[providerSymbol];
  document.body.replaceChildren();
});

describe("managed optimistic display", () => {
  test("keeps native loading while the initial query is pending, then replays on a checked base", async () => {
    let resolveQuery!: (value: number) => void;
    const pendingQuery = new Promise<number>((resolve) => {
      resolveQuery = resolve;
    });
    const count = query("initial-pending", pendingQuery);
    let view!: OptimisticScalarView;
    const h = harness(count, () => {
      view = createOptimisticView(count, () => []);
    });
    try {
      const sink = h.sinks[0]!;
      expect(view.mode).toBe("managed");
      // Before its first paired base the view is loading on its query.
      expect(() => view.value()).toThrow(NotReadyError);
      expect(dispatch(sink, A, 1, [{ op: "add", by: 1 }])).toBe(true);
      await drain();
      expect(() => view.value()).toThrow(NotReadyError);
      expect(view.pending()).toHaveLength(1);
      resolveQuery(4);
      await pendingQuery;
      await drain();
      // The settled Router value is never a display base: the view stays pending until one.
      expect(() => view.value()).toThrow(NotReadyError);
      expect(sink.base(receipt(4, 1, [A], ["uncovered"]))).toEqual({ accepted: true, retired: [] });
      await drain();
      expect(view.value()).toBe(5);
      expect(view.pending()).toHaveLength(1);
    } finally {
      h.dispose();
    }
  });

  test("a base the driver delivers while binding is the first rendered value, before its query settles", async () => {
    // A hydrated or server-rendered paired read reaches the sink inside `bindView`.
    (globalThis as Record<PropertyKey, unknown>)[providerSymbol] = {
      revision: 1,
      optimism: {
        bindView: (
          _query: QueryReference,
          _args: () => readonly unknown[],
          options: { readonly key?: string },
          sink: ManagedOptimisticViewSinkV1,
        ) => {
          sink.base(receipt(options.key === undefined ? 7 : [{ id: 1, title: "one" }], 1));
          return () => undefined;
        },
      },
    };
    const never = new Promise<never>(() => undefined);
    const frames: unknown[] = [];
    let scalar!: OptimisticScalarView;
    let list!: OptimisticListView<Record<string, unknown>, string | number>;
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = render(() => {
      scalar = createOptimisticView(query("seeded", never), () => []);
      list = createOptimisticView(query("seeded-rows", never), () => [], { key: "id" });
      createEffect(
        () => [scalar.value(), list.rows().map((row) => row.data.title)] as const,
        (frame) => {
          frames.push(frame);
        },
      );
      return null;
    }, host);
    try {
      await drain();
      expect(scalar.value()).toBe(7);
      expect(list.rows().map((row) => [row.key, row.data])).toEqual([
        ["entity:number:1", { title: "one" }],
      ]);
      expect(frames).toEqual([[7, ["one"]]]);
    } finally {
      dispose();
      host.remove();
    }
  });

  test("a list view over a settled query stays pending until a base, then holds it across a reset", async () => {
    let view!: OptimisticListView<Record<string, unknown>, string | number>;
    const tasks = query("settled-tasks", [{ id: 1, title: "router" }]);
    const h = harness(tasks, () => {
      view = createOptimisticView(tasks, () => [], { key: "id" });
      return null;
    });
    try {
      const sink = h.sinks[0]!;
      await drain();
      expect(() => view.rows().length).toThrow(NotReadyError);
      sink.base(receipt([{ id: 1, title: "paired" }], 1));
      await drain();
      expect(view.rows().map((row) => row.data)).toEqual([{ title: "paired" }]);
      // A new lifetime is pending again: like any settled Solid source, it holds the last display.
      sink.reset();
      await drain();
      expect(view.rows().map((row) => row.data)).toEqual([{ title: "paired" }]);
      sink.base(receipt([{ id: 2, title: "next" }], 1));
      await drain();
      expect(view.rows().map((row) => row.data)).toEqual([{ title: "next" }]);
    } finally {
      h.dispose();
    }
  });

  test("a keyed map over a list view sees only live rows when a publication removes one", async () => {
    let view!: OptimisticListView<Record<string, unknown>, string | number>;
    const mapped: unknown[] = [];
    const disposed: unknown[] = [];
    const frames: unknown[][] = [];
    const tasks = query("mapped-tasks", [] as unknown[]);
    const h = harness(tasks, () => {
      view = createOptimisticView(tasks, () => [], { key: "id" });
      // The indexed mapper `<For>` compiles to. Rows are store rows keyed by `key`: a republished
      // row keeps its identity, so its mapper does not run again and its reads update in place.
      const rows = mapArray(
        () => view.rows(),
        (row, _index) => {
          const key = row?.key;
          mapped.push(key);
          onCleanup(() => disposed.push(key));
          return () => `${key}=${String(row.data.title)}`;
        },
      );
      createEffect(
        () => rows().map((title) => title()),
        (frame) => {
          frames.push(frame);
        },
      );
      return null;
    });
    try {
      const sink = h.sinks[0]!;
      sink.base(
        receipt(
          [
            { id: 1, title: "one" },
            { id: 2, title: "two" },
          ],
          1,
        ),
      );
      await drain();
      const second = view.rows()[1];
      sink.base(receipt([{ id: 2, title: "two again" }], 2));
      await drain();
      expect(view.rows().map((row) => row.data)).toEqual([{ title: "two again" }]);
      expect(view.rows()[0]).toBe(second);
      expect(mapped).toEqual(["entity:number:1", "entity:number:2"]);
      expect(disposed).toEqual(["entity:number:1"]);
      expect(frames.at(-1)).toEqual(["entity:number:2=two again"]);
      expect(frames.flat().every((title) => !String(title).startsWith("undefined"))).toBe(true);
    } finally {
      h.dispose();
    }
  });

  test("replays remote increments, covers before reply, and processes equal-head no-op coverage", async () => {
    let view!: OptimisticScalarView;
    const frames: Array<[number | undefined, string[]]> = [];
    const h = harness(query("count", 1), () => {
      view = createOptimisticView(query("count", 1), () => []);
      createEffect(
        () => [view.value(), view.pending().map((entry) => entry.status)] as const,
        (frame) => {
          frames.push([frame[0], frame[1]]);
        },
      );
      return null;
    });
    try {
      const sink = h.sinks[0]!;
      sink.base(receipt(1, 1));
      await drain();
      expect(dispatch(sink, A, 1, [{ op: "add", by: 1 }])).toBe(true);
      await drain();
      expect(view.value()).toBe(2);
      sink.base(receipt(10, 2, [A], ["uncovered"]));
      await drain();
      expect(view.value()).toBe(11);
      sink.base(receipt(11, 3, [A], ["covered"]));
      await drain();
      expect(view.value()).toBe(11);
      expect(view.pending()).toEqual([]);
      expect(frames).not.toContainEqual([12, []]);
      dispatch(sink, B, 2, [{ op: "add", by: 1 }]);
      await drain();
      expect(view.value()).toBe(12);
      sink.base(receipt(11, 3, [B], ["covered"]));
      await drain();
      expect(view.value()).toBe(11);
      expect(view.pending()).toEqual([]);
    } finally {
      h.dispose();
    }
  });

  test("keeps an eligible base for incomplete coverage and retires B before A", async () => {
    let view!: OptimisticScalarView;
    const h = harness(query("count-order", 1), () => {
      view = createOptimisticView(query("count-order", 1), () => []);
      return null;
    });
    try {
      const sink = h.sinks[0]!;
      sink.base(receipt(1, 1));
      await drain();
      dispatch(sink, A, 1, [{ op: "add", by: 1 }]);
      dispatch(sink, B, 2, [{ op: "add", by: 1 }]);
      await drain();
      expect(view.value()).toBe(3);
      expect(sink.base(receipt(2, 2, [B], ["covered"]))).toEqual({ accepted: false, retired: [] });
      await drain();
      expect(view.value()).toBe(3);
      expect(sink.base(receipt(2, 2, [A, B], ["uncovered", "covered"]))).toEqual({
        accepted: true,
        retired: [B],
      });
      await drain();
      expect(view.value()).toBe(3);
      expect(view.pending().map((entry) => entry.sequence)).toEqual([1]);
      expect(sink.base(receipt(3, 3, [A], ["covered"]))).toEqual({ accepted: true, retired: [A] });
      await drain();
      expect(view.value()).toBe(3);
      expect(view.pending()).toEqual([]);
      sink.base(receipt(1, 1, [A], ["uncovered"]));
      await drain();
      expect(view.value()).toBe(3);
    } finally {
      h.dispose();
    }
  });

  test("shows missing targets without resurrection and rejects a partially valid fold atomically", async () => {
    let view!: OptimisticListView<Record<string, unknown>, string | number>;
    const h = harness(query("tasks", [{ id: 1, title: "Old", count: 1 }]), () => {
      view = createOptimisticView(query("tasks", []), () => [], { key: "id" });
      return null;
    });
    try {
      const sink = h.sinks[0]!;
      sink.base(receipt([{ id: 1, title: "Old", count: 1 }], 1));
      await drain();
      dispatch(sink, A, 1, [{ op: "set", key: 9, fields: { title: "Missing" } }]);
      await drain();
      expect(view.rows()).toHaveLength(1);
      expect(view.pending()[0]?.status).toBe("target-missing");
      dispatch(sink, B, 2, [
        { op: "set", key: 1, fields: { title: "Guess" } },
        { op: "add", key: 1, field: "title", by: 1 },
      ]);
      await drain();
      expect(view.rows()[0]?.data.title).toBe("Old");
      expect(view.fault()?.code).toBe("KST_OPTIMISTIC_PREDICTION_INVALID");
      expect(view.fault()?.params).toEqual(expect.objectContaining({ operation: 1 }));
    } finally {
      h.dispose();
    }
  });

  test("moves an inserted row's UI key to its canonical row and preserves a DOM input draft", async () => {
    let view!: OptimisticListView<Record<string, unknown>, string | number>;
    const h = harness(query("create", []), (host) => {
      view = createOptimisticView(query("create", []), () => [], { key: "id" });
      createEffect(
        () => view.rows().map((row) => row.key),
        (rowKeys) => {
          const keys = new Set(
            [...host.querySelectorAll("input")].map((input) => input.getAttribute("data-key")),
          );
          for (const input of host.querySelectorAll("input")) {
            if (!rowKeys.includes(input.dataset.key ?? "")) input.remove();
          }
          for (const rowKey of rowKeys)
            if (!keys.has(rowKey)) {
              const input = document.createElement("input");
              input.dataset.key = rowKey;
              host.append(input);
            }
        },
      );
      return null;
    });
    try {
      const sink = h.sinks[0]!;
      sink.base(receipt([], 1));
      await drain();
      dispatch(sink, A, 1, [
        { op: "insert", row: { title: "Draft" }, resultKey: { path: ["id"], optional: false } },
      ]);
      await drain();
      const previewKey = view.rows()[0]?.key;
      expect(view.rows()[0]?.id).toBeUndefined();
      const input = h.host.querySelector("input")!;
      input.value = "Unsent input";
      sink.base(receipt([{ id: 2, title: "Server" }], 2, [A], ["covered"]));
      await drain();
      expect(view.rows()).toHaveLength(1);
      expect(view.rows()[0]).toEqual(
        expect.objectContaining({ key: previewKey, id: 2, provisional: false }),
      );
      expect(h.host.querySelector("input")).toBe(input);
      expect(input.value).toBe("Unsent input");
    } finally {
      h.dispose();
    }
  });

  test("retirement belongs to each view and an unknown outcome stops replay", async () => {
    let first!: OptimisticScalarView;
    let second!: OptimisticScalarView;
    const count = query("two-views", 1);
    const h = harness(count, () => {
      first = createOptimisticView(count, () => []);
      second = createOptimisticView(count, () => []);
    });
    try {
      const [one, two] = h.sinks;
      for (const sink of h.sinks) sink.base(receipt(1, 1));
      await drain();
      for (const sink of h.sinks) dispatch(sink, A, 1, [{ op: "add", by: 1 }]);
      await drain();
      one!.base(receipt(2, 2, [A], ["covered"]));
      two!.base(receipt(1, 2, [A], ["uncovered"]));
      await drain();
      expect(first.value()).toBe(2);
      expect(first.pending()).toEqual([]);
      expect(second.value()).toBe(2);
      expect(second.pending()).toHaveLength(1);
      two!.outcome(A, "outcome-unknown");
      await drain();
      expect(second.value()).toBe(1);
      expect(second.pending()[0]?.status).toBe("outcome-unknown");
      two!.base(receipt(4, 3, [], null));
      await drain();
      expect(second.value()).toBe(4);
    } finally {
      h.dispose();
    }
  });

  test("existing canonical identity wins and competing creates choose the earliest temporary key", async () => {
    let view!: OptimisticListView<Record<string, unknown>, string | number>;
    const tasks = query("create-collision", []);
    const h = harness(tasks, () => {
      view = createOptimisticView(tasks, () => [], { key: "id" });
    });
    try {
      const sink = h.sinks[0]!;
      sink.base(receipt([], 1));
      await drain();
      const insert: ManagedPredictionV1 = {
        op: "insert",
        row: { title: "Proposed" },
        resultKey: { path: ["id"], optional: false },
      };
      dispatch(sink, A, 1, [insert]);
      dispatch(sink, B, 2, [insert]);
      await drain();
      const firstKey = view.rows()[0]?.key;
      sink.base(receipt([{ id: 2, title: "Canonical" }], 2, [A, B], ["covered", "covered"]));
      await drain();
      expect(view.rows()).toHaveLength(1);
      expect(view.rows()[0]).toEqual(expect.objectContaining({ key: firstKey, id: 2 }));
    } finally {
      h.dispose();
    }

    let existing!: OptimisticListView<Record<string, unknown>, string | number>;
    const h2 = harness(tasks, () => {
      existing = createOptimisticView(tasks, () => [], { key: "id" });
    });
    try {
      const sink = h2.sinks[0]!;
      sink.base(receipt([{ id: 2, title: "Old" }], 1));
      await drain();
      const canonicalKey = existing.rows()[0]?.key;
      dispatch(sink, A, 1, [
        { op: "insert", row: { title: "Proposal" }, resultKey: { path: ["id"], optional: false } },
      ]);
      await drain();
      expect(existing.rows()).toHaveLength(2);
      sink.base(receipt([{ id: 2, title: "Server" }], 2, [A], ["covered"]));
      await drain();
      expect(existing.rows()).toHaveLength(1);
      expect(existing.rows()[0]?.key).toBe(canonicalKey);
    } finally {
      h2.dispose();
    }
  });

  test("malformed paired evidence is a system fault and capacity evidence uses its typed repair", async () => {
    let view!: OptimisticScalarView;
    const count = query("evidence", 1);
    const h = harness(count, () => {
      view = createOptimisticView(count, () => []);
    });
    try {
      const sink = h.sinks[0]!;
      sink.base(receipt(1, 1));
      await drain();
      sink.base({
        ...receipt(2, 2, [A], ["covered"]),
        coverage: [{ token: B, status: "covered", result: 2 }],
      });
      await drain();
      expect(view.value()).toBe(1);
      expect(view.fault()?.code).toBe("KST_QUERY_PRODUCER_INVARIANT_BROKEN");
      expect(view.fault()?.repair.params).toEqual({
        phase: "adapter",
        reason: "query-event-nonconforming",
      });
      dispatch(sink, A, 1, [{ op: "add", by: 1 }]);
      await drain();
      sink.base({
        ...receipt(2, 2, [A], null),
        coverageFault: { axis: "coverage-bytes", actual: 270_000, limit: 262_144 },
      });
      await drain();
      expect(view.value()).toBe(2);
      expect(view.fault()).toEqual(
        expect.objectContaining({
          code: "KST_OPTIMISTIC_PREDICTION_TOO_LARGE",
          params: expect.objectContaining({ axis: "coverage-bytes", actual: 270_000 }),
        }),
      );
    } finally {
      h.dispose();
    }
  });

  test("rejects an invalid first stream head before installing a display base", async () => {
    let view!: OptimisticScalarView;
    const count = query("invalid-first-head", 1);
    const h = harness(count, () => {
      view = createOptimisticView(count, () => []);
    });
    try {
      expect(
        h.sinks[0]!.base({ ...receipt(9, 1), head: { streamId: "s", position: "01" } }),
      ).toEqual({ accepted: false, retired: [] });
      await drain();
      expect(() => view.value()).toThrow(NotReadyError);
      expect(view.fault()?.code).toBe("KST_QUERY_PRODUCER_INVARIANT_BROKEN");
      h.sinks[0]!.base(receipt(1, 1));
      await drain();
      expect(view.value()).toBe(1);
    } finally {
      h.dispose();
    }
  });

  test("an invalid committed create key faults the authored mapping without retiring its prediction", async () => {
    let view!: OptimisticListView<Record<string, unknown>, string | number>;
    const tasks = query("invalid-created-key", []);
    const h = harness(tasks, () => {
      view = createOptimisticView(tasks, () => [], { key: "id" });
    });
    try {
      const sink = h.sinks[0]!;
      sink.base(receipt([], 1));
      await drain();
      dispatch(sink, A, 1, [
        { op: "insert", row: { title: "Draft" }, resultKey: { path: ["id"], optional: false } },
      ]);
      await drain();
      const draftKey = view.rows()[0]!.key;
      const invalid = {
        ...receipt([{ id: 2, title: "Server" }], 2, [A], ["covered"]),
        coverage: [{ token: A, status: "covered" as const, result: { id: {} } }],
      };
      expect(sink.base(invalid)).toEqual({ accepted: false, retired: [] });
      await drain();
      expect(view.rows()[0]!.key).toBe(draftKey);
      expect(view.fault()).toEqual(
        expect.objectContaining({
          code: "KST_OPTIMISTIC_PREDICTION_INVALID",
          params: expect.objectContaining({ mapping: "mapping", reason: "invalid-result-key" }),
        }),
      );
      expect(view.pending()).toHaveLength(1);
    } finally {
      h.dispose();
    }
  });

  test("query lifetime reset clears old base, prediction and row aliases", async () => {
    let view!: OptimisticListView<Record<string, unknown>, string | number>;
    const tasks = query("lifetime", []);
    const h = harness(tasks, () => {
      view = createOptimisticView(tasks, () => [], { key: "id" });
    });
    try {
      const sink = h.sinks[0]!;
      sink.base(receipt([], 1));
      dispatch(sink, A, 1, [
        { op: "insert", row: { title: "Old" }, resultKey: { path: ["id"], optional: false } },
      ]);
      await drain();
      const oldKey = view.rows()[0]!.key;
      sink.base(receipt([{ id: 2, title: "Old" }], 2, [A], ["covered"]));
      await drain();
      expect(view.rows()[0]!.key).toBe(oldKey);

      sink.reset();
      await drain();
      // The new lifetime awaits its base; the display holds while provenance and faults clear.
      expect(view.rows()[0]!.key).toBe(oldKey);
      expect(view.pending()).toEqual([]);
      expect(view.fault()).toBeNull();
      expect(
        sink.base({
          ...receipt([{ id: 2, title: "New" }], 1),
          head: { streamId: "new-lifetime", position: "1" },
        }),
      ).toEqual({ accepted: true, retired: [] });
      await drain();
      expect(view.rows()[0]!.key).not.toBe(oldKey);
      expect(view.rows()[0]!.data.title).toBe("New");
    } finally {
      h.dispose();
    }
  });

  test("template expansion refusal reports a typed view fault without changing its base", async () => {
    let view!: OptimisticScalarView;
    const count = query("expansion", 1);
    const h = harness(count, () => {
      view = createOptimisticView(count, () => []);
    });
    try {
      const sink = h.sinks[0]!;
      sink.base(receipt(1, 1));
      await drain();
      sink.reportPredictionFault({
        mapping: "missing-target",
        operation: 2,
        reason: "missing-field",
        message: "action argument lacks target",
      });
      await drain();
      expect(view.value()).toBe(1);
      expect(view.pending()).toEqual([]);
      expect(view.fault()).toMatchObject({
        code: "KST_OPTIMISTIC_PREDICTION_INVALID",
        fault: "user",
        params: {
          view: "expansion",
          mapping: "missing-target",
          operation: 2,
          reason: "missing-field",
        },
        repair: { id: "fix-optimistic-prediction" },
      });
    } finally {
      h.dispose();
    }
  });

  test("provider replacement applies only to a fresh view lifetime", async () => {
    const firstSinks: ManagedOptimisticViewSinkV1[] = [];
    const secondSinks: ManagedOptimisticViewSinkV1[] = [];
    const provider = (sinks: ManagedOptimisticViewSinkV1[]) => ({
      revision: 1,
      optimism: {
        bindView: (
          _query: QueryReference,
          _args: () => readonly unknown[],
          _options: unknown,
          sink: ManagedOptimisticViewSinkV1,
        ) => {
          sinks.push(sink);
          return () => undefined;
        },
      },
    });
    const count = query("provider-lifetime", 1);
    const firstHost = document.createElement("div");
    const secondHost = document.createElement("div");
    document.body.append(firstHost, secondHost);
    (globalThis as Record<PropertyKey, unknown>)[providerSymbol] = provider(firstSinks);
    let first!: OptimisticScalarView;
    const disposeFirst = render(() => {
      first = createOptimisticView(count, () => []);
      return null;
    }, firstHost);
    let disposeSecond: (() => void) | undefined;
    try {
      (globalThis as Record<PropertyKey, unknown>)[providerSymbol] = provider(secondSinks);
      let second!: OptimisticScalarView;
      disposeSecond = render(() => {
        second = createOptimisticView(count, () => []);
        return null;
      }, secondHost);
      expect(firstSinks).toHaveLength(1);
      expect(secondSinks).toHaveLength(1);
      firstSinks[0]!.base(receipt(3, 1));
      secondSinks[0]!.base(receipt(7, 1));
      await drain();
      expect(first.mode).toBe("managed");
      expect(second.mode).toBe("managed");
      expect(first.value()).toBe(3);
      expect(second.value()).toBe(7);
    } finally {
      disposeSecond?.();
      disposeFirst();
      firstHost.remove();
      secondHost.remove();
    }
  });

  test("local coverage capacity suppresses guesses while committed bases keep advancing", async () => {
    let view!: OptimisticScalarView;
    const count = query("capacity", 1);
    const h = harness(count, () => {
      view = createOptimisticView(count, () => []);
    });
    try {
      const sink = h.sinks[0]!;
      sink.base(receipt(1, 1));
      dispatch(sink, A, 1, [{ op: "add", by: 1 }]);
      await drain();
      expect(view.value()).toBe(2);
      sink.reportCapacity({ axis: "coverage-tokens", actual: 257, limit: 256 });
      await drain();
      expect(view.value()).toBe(1);
      expect(view.fault()).toMatchObject({
        code: "KST_OPTIMISTIC_PREDICTION_TOO_LARGE",
        params: { view: "capacity", axis: "coverage-tokens", actual: 257, limit: 256 },
        repair: { id: "reduce-optimistic-projection" },
      });
      expect(sink.base(receipt(10, 2, [], null))).toEqual({ accepted: true, retired: [] });
      await drain();
      expect(view.value()).toBe(10);
      expect(view.fault()?.code).toBe("KST_OPTIMISTIC_PREDICTION_TOO_LARGE");
      expect(sink.base(receipt(10, 3, [A], ["uncovered"]))).toEqual({
        accepted: true,
        retired: [],
      });
      await drain();
      expect(view.value()).toBe(11);
      expect(view.fault()).toBeNull();
    } finally {
      h.dispose();
    }
  });
});
