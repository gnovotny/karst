/**
 * Result bytes: the UTF-8 bytes of each result the model reads, by group, weighted by the model
 * steps that read it again. README.md in this folder, "Result bytes", states the measure.
 */
import { GROUPS } from "../../packages/project-service/src/replay-responses.ts";
import { callsOf, stepsOf } from "./scenario.mjs";

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

/** The group a call without its own `group` is counted under, from its tool. */
const TOOL_GROUPS = Object.freeze({
  source_read: "source-read",
  get_guidance: "guidance",
  template_search: "template-search",
  template_read: "template-read",
});

/** A call's group: its own, else its tool's, else `other`. */
export const groupOf = (call) => call.group ?? TOOL_GROUPS[call.tool] ?? "other";

/**
 * The byte data of a replay: per call `{id, group, bytes, weighted, blocks?}`, per group
 * `{calls, bytes, weighted}`, and the total. `measured` holds, for each call of the scenario
 * reached in order, its text blocks (`blocksOf`), or null when it was not sent: a `fixedBytes` call
 * counts its bytes, any other unsent call 0. A result read first in model step `message` is read by
 * the `later = steps - message` steps that follow (at least 1): once as new input, then `later - 1`
 * times cached at a tenth of the price. Weights are summed in tenths so the totals are exact.
 */
export function resultsOf(scenario, measured) {
  const steps = stepsOf(scenario);
  const groups = Object.fromEntries(
    GROUPS.map((group) => [group, { calls: 0, bytes: 0, weighted: 0 }]),
  );
  let bytesTotal = 0;
  let tenthsTotal = 0;
  const calls = callsOf(scenario)
    .slice(0, measured.length)
    .map(({ message, call }, index) => {
      const blocks = measured[index];
      const bytes =
        blocks === null ? (call.fixedBytes ?? 0) : blocks.reduce((sum, b) => sum + b.bytes, 0);
      const later = Math.max(1, steps - message);
      const tenths = bytes * (9 + later);
      const group = groupOf(call);
      const row = groups[group];
      row.calls += 1;
      row.bytes += bytes;
      row.weighted += tenths;
      bytesTotal += bytes;
      tenthsTotal += tenths;
      return {
        id: call.id,
        group,
        bytes,
        weighted: tenths / 10,
        ...(blocks === null ? {} : { blocks }),
      };
    });
  for (const row of Object.values(groups)) row.weighted /= 10;
  return {
    calls,
    groups,
    total: { calls: calls.length, bytes: bytesTotal, weighted: tenthsTotal / 10 },
  };
}

export const BLOCK_KINDS = Object.freeze([
  "json",
  "module-add",
  "module-update",
  "module-head",
  "source-row",
  "site-list",
  "other",
]);

/**
 * A block's kind, from its own text: the result's JSON; a module a write reported, as an
 * `*** Add File` or `*** Update File` patch, or as its head line alone (a previewed module, or a
 * created one whose text a write does not print); a `source_read` row; or anything else.
 */
export function blockKind(text) {
  const [head, second = ""] = text.split("\n", 2);
  if (text.startsWith("{")) {
    try {
      JSON.parse(text);
      return "json";
    } catch {
      // Not JSON after all.
    }
  }
  if (second.startsWith("*** Add File: ")) return "module-add";
  if (second.startsWith("*** Update File: ")) return "module-update";
  if (/^\S.*  \d+ lines?, showing \d+-\d+/u.test(head) && /^ *\d+\t/u.test(second))
    return "source-row";
  if (!text.includes("\n") && /^\S.*  \d+ lines?(?:,|$)/u.test(head)) return "module-head";
  if (/^(?:elements|values|locals|anchors) b3:[0-9a-f]{32}:\S+$/u.test(head)) return "site-list";
  return "other";
}

/** One block's measure: its UTF-8 bytes, its kind and, but for the JSON, its first line. */
export function blocksOf(content) {
  return content.map((block) => {
    if (block?.type !== "text" || typeof block.text !== "string")
      throw new Error(`a result block is not text: ${JSON.stringify(block)}`);
    const bytes = Buffer.byteLength(block.text);
    const kind = blockKind(block.text);
    if (kind === "json") return { bytes, kind };
    // A site list's head holds the run's roster id; the record keeps the list and module path.
    const head = block.text.split("\n", 1)[0];
    return {
      bytes,
      kind,
      head: kind === "site-list" ? head.replace(/ b3:[0-9a-f]{32}:/u, " ") : head,
    };
  });
}

/** Blocks and bytes per kind over every sent call's `blocks`, as the summary prints them. */
export function kindLine(calls) {
  const kinds = new Map(BLOCK_KINDS.map((kind) => [kind, { blocks: 0, bytes: 0 }]));
  for (const call of calls)
    for (const block of call.blocks ?? []) {
      const row = kinds.get(block.kind);
      row.blocks += 1;
      row.bytes += block.bytes;
    }
  return `blocks: ${[...kinds]
    .map(([kind, row]) => `${kind} ${String(row.blocks)} / ${String(row.bytes)} B`)
    .join(", ")}`;
}

export const NODE_LISTS = Object.freeze(["elements", "values", "locals"]);

/**
 * A `{node}` read page's element, value and local counts: its `counts` when it states them (whole:
 * a plain read after generated code S1, which lists nothing), else its three lists' lengths, which
 * the pages of a read before S1 add up.
 */
export function countsOf(detail, node) {
  if (isRecord(detail.counts) && NODE_LISTS.every((list) => isCount(detail.counts[list])))
    return {
      whole: true,
      counts: Object.fromEntries(NODE_LISTS.map((list) => [list, detail.counts[list]])),
    };
  if (NODE_LISTS.every((list) => Array.isArray(detail[list])))
    return {
      whole: false,
      counts: Object.fromEntries(NODE_LISTS.map((list) => [list, detail[list].length])),
    };
  throw new Error(`the read of ${node} has neither counts nor its three lists`);
}

/** Rows of cells as aligned lines: the first `left` columns left-aligned, the others right-aligned. */
export function table(rows, left = 1) {
  const widths = [];
  for (const row of rows)
    row.forEach((cell, column) => {
      widths[column] = Math.max(widths[column] ?? 0, cell.length);
    });
  return rows.map((row) =>
    row
      .map((cell, column) =>
        column < left ? cell.padEnd(widths[column]) : cell.padStart(widths[column]),
      )
      .join("  ")
      .trimEnd(),
  );
}

/** The group table and totals of `{groups, total}`, as the summary prints them. */
export function groupTable({ groups, total }) {
  const share = (n, of) => (of === 0 ? "-" : `${((n / of) * 100).toFixed(1)} %`);
  return table([
    ["group", "calls", "bytes", "share", "weighted", "weighted share"],
    ...Object.entries(groups).map(([group, row]) => [
      group,
      String(row.calls),
      String(row.bytes),
      share(row.bytes, total.bytes),
      row.weighted.toFixed(1),
      share(row.weighted, total.weighted),
    ]),
    ["total", String(total.calls), String(total.bytes), "", total.weighted.toFixed(1), ""],
  ]).join("\n");
}
