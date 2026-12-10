/**
 * Harness sink for `@karst/crypto/work`.
 * `installWorkSink` is self-contained so a browser harness can inject its source
 * (`installWorkSink.toString()`) as an init script. Counts and spans aggregate by name;
 * the mark timeline keeps at most `MARK_LIMIT` entries and reports how many it dropped.
 */
export function installWorkSink(
  target = globalThis,
  clock = () => performance.timeOrigin + performance.now(),
) {
  // About 80 marks per edit: enough for several hundred edits in one run.
  const MARK_LIMIT = 65536;
  const counts = new Map();
  const spans = new Map();
  const marks = [];
  let droppedMarks = 0;
  let version = 0;
  const sink = {
    count(name, amount) {
      counts.set(name, (counts.get(name) ?? 0) + amount);
      version++;
    },
    span(name, ms) {
      const row = spans.get(name) ?? { calls: 0, ms: 0 };
      row.calls++;
      row.ms += ms;
      spans.set(name, row);
      version++;
    },
    mark(name, fields) {
      if (marks.length >= MARK_LIMIT) droppedMarks++;
      else
        marks.push({
          name,
          atMs: clock(),
          ...(fields === undefined ? {} : { fields: { ...fields } }),
        });
      version++;
    },
    /**
     * Cumulative totals since installation; the harness subtracts snapshots per edit. A reader that
     * already holds the first `marksFrom` marks gets only the later ones.
     */
    snapshot(marksFrom = 0) {
      return {
        atMs: clock(),
        version,
        counts: Object.fromEntries(counts),
        spans: Object.fromEntries(
          [...spans].map(([name, row]) => [name, { calls: row.calls, ms: row.ms }]),
        ),
        marks: marks.slice(marksFrom),
        droppedMarks,
      };
    },
  };
  Object.defineProperty(target, "__karstWorkSinkV1", { value: sink, configurable: true });
  return sink;
}

/** Totals of `after` minus `before` (cumulative snapshots of one sink); zero rows are omitted. */
export function workDelta(before, after) {
  const counts = {};
  for (const [name, value] of Object.entries(after.counts)) {
    const delta = value - (before?.counts[name] ?? 0);
    if (delta !== 0) counts[name] = delta;
  }
  const spans = {};
  for (const [name, row] of Object.entries(after.spans)) {
    const previous = before?.spans[name] ?? { calls: 0, ms: 0 };
    if (row.calls !== previous.calls) {
      spans[name] = { calls: row.calls - previous.calls, ms: +(row.ms - previous.ms).toFixed(3) };
    }
  }
  return { counts, spans };
}
