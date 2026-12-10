import { expect, it } from "vitest";
import { createEffect, createProjection, createRoot, createSignal, flush, mapArray } from "../signals/src/index.js";

it.each([true, false].flatMap(trackSource =>
  (["identity", "index", "key"] as const).map(mode => ({ trackSource, mode }))
))("#966: $mode map sees live projection rows (tracks source: $trackSource)", ({ trackSource, mode }) => {
  const seen: Array<string | undefined> = [];
  let setRows!: (rows: Array<{ id: string }>) => void;
  let mapped!: () => Array<{ id: string | undefined }>;
  const dispose = createRoot(dispose => {
    const [rows, publish] = createSignal([{ id: "one" }, { id: "two" }]);
    setRows = publish;
    const projection = createProjection(() => rows().map(row => ({ ...row })), [], { key: null });
    const list = () => { if (trackSource) rows(); return projection; };
    const record = (row: { id: string }) => {
      seen.push(row?.id);
      return row;
    };
    mapped = mode === "identity" ? mapArray(list, record)
      : mode === "index" ? mapArray(list, row => {
        record(row());
        return { get id() { return row()?.id; } };
      }, { keyed: false })
      : mapArray(list, row => {
        record(row());
        return { get id() { return row()?.id; } };
      }, { keyed: row => row?.id });
    createEffect(mapped, () => undefined);
    return dispose;
  });
  try {
    flush();
    expect(mapped().map(row => row.id)).toEqual(["one", "two"]);
    // Removal, final-row removal, growth and a same-length replacement all
    // publish through the same accessor; projection-only readers must stay subscribed.
    for (const ids of [["two"], [], ["three", "four"], ["five", "six"], []]) {
      setRows(ids.map(id => ({ id })));
      flush();
      expect(seen).not.toContain(undefined);
      expect(mapped().map(row => row.id)).toEqual(ids);
    }
  } finally { dispose(); }
});

it("#966: ordinary keyed arrays keep the surviving mapped row's identity", () => {
  const first = { id: "one" }, second = { id: "two" };
  let setRows!: (rows: Array<{ id: string }>) => void;
  let mapped!: () => Array<{ row: { id: string } }>;
  const dispose = createRoot(dispose => {
    const [rows, publish] = createSignal([first, second]);
    setRows = publish;
    mapped = mapArray(rows, row => ({ row }));
    createEffect(mapped, () => undefined);
    return dispose;
  });
  try {
    flush();
    const survivor = mapped()[1];
    setRows([second]);
    flush();
    expect(mapped()).toEqual([{ row: second }]);
    expect(mapped()[0]).toBe(survivor);
    setRows([second, first]);
    flush();
    expect(mapped()[0]).toBe(survivor);
    expect(mapped().map(entry => entry.row)).toEqual([second, first]);
  } finally { dispose(); }
});
