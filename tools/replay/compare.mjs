/**
 * `compare BASE_DIR NEW_DIR`: two `run` outputs of one scenario, call by call. README.md in this
 * folder, "Compare", states what it prints.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { NODE_LISTS, table } from "./bytes.mjs";
import { divergenceText, journalText, msCell, outcomeText } from "./report.mjs";

const change = (base, next) => {
  if (base === undefined) return ["-", String(next), "new"];
  if (next === undefined) return [String(base), "-", "gone"];
  const delta = next - base;
  const sign = delta > 0 ? "+" : "";
  const percent = base === 0 ? "" : `${sign}${((delta / base) * 100).toFixed(1)} %`;
  return [String(base), String(next), `${sign}${String(delta)}`, percent];
};

/** A node count's cell: `failed read` for a node whose read did not succeed (null). */
const nodeCell = (counts, list) =>
  counts === undefined ? "-" : counts === null ? "failed read" : String(counts[list]);

/**
 * The save timings compare prints, as the run table does, each `[label, from, to]` over a call
 * row's times: the stream from its item's start (`sentAt`) to its last delta, the others from its
 * last delta.
 */
const SAVE_SPANS = [
  ["stream", "sentAt", "argumentsDoneAt"],
  ["result", "argumentsDoneAt", "returnedAt"],
  ["serving", "argumentsDoneAt", "servedAt"],
  ["install", "argumentsDoneAt", "installedAt"],
  ["report", "argumentsDoneAt", "reportedAt"],
];

/** One side's head line: commit, driver, host, load, divergences and where it stopped. */
const sideLine = (name, report) =>
  `${name}  commit ${String(report.commit).slice(0, 12)}${report.dirty ? " (modified)" : ""}  driver ${String(report.driver)}${report.stream ? " streamed" : ""}  host ${String(report.host)}  load ${report.load?.before[0].toFixed(2) ?? "-"}  divergences ${String(report.divergences)}${report.stopped === undefined ? "" : `  stopped after ${report.stopped}`}${report.error === undefined ? "" : "  (ended early)"}`;

/**
 * The comparison's lines, from each side's `{report, modules, nodes?}`: each side's head with its
 * divergence count; per call both sides' result (status, codes, rendered), marked where they differ,
 * and each side's divergence from the record; each save's times side by side, measured as the run
 * table measures them; each turn's journal, in the turn and after it, on both sides; each call's bytes, each group's bytes and weighted bytes,
 * the totals; every module under `src/` whose bytes differ or that one side lacks; each node count
 * that differs. Refuses two outputs of different scenarios (name, digest or step count) or drivers.
 */
export function compareLines(base, next) {
  for (const field of ["scenario", "steps", "scenarioDigest"])
    if (
      (field !== "scenarioDigest" ||
        (base.report[field] !== undefined && next.report[field] !== undefined)) &&
      base.report[field] !== next.report[field]
    )
      throw new Error(
        `the outputs are of different scenarios: ${field} ${String(base.report[field])} and ${String(next.report[field])}`,
      );
  if (base.report.driver !== next.report.driver)
    throw new Error(
      `the outputs are of different drivers: ${String(base.report.driver)} and ${String(next.report.driver)}`,
    );
  const lines = [sideLine("base", base.report), sideLine("new ", next.report)];
  if (base.report.stream !== next.report.stream)
    lines.push("note: one side streamed its calls and the other did not");
  for (const [name, report] of [
    ["base", base.report],
    ["new", next.report],
  ])
    if (report.control !== undefined)
      lines.push(
        `note: ${name} is a control run: ${[
          ...(report.control.varied ?? []).map(({ id }) => `${id} varied`),
          ...(report.control.dropped ?? []).map((id) => `${id} dropped`),
        ].join(", ")}`,
      );
  lines.push("");

  const baseCalls = new Map(base.report.calls.map((call) => [call.id, call]));
  const nextCalls = new Map(next.report.calls.map((call) => [call.id, call]));
  const ids = [...new Set([...baseCalls.keys(), ...nextCalls.keys()])];
  let differing = 0;
  lines.push(
    ...table(
      [
        ["call", "tool", "base result", "new result", "", "base divergence", "new divergence"],
        ...ids.map((id) => {
          const [b, n] = [baseCalls.get(id), nextCalls.get(id)];
          const [bText, nText] = [
            b === undefined ? "-" : outcomeText(b),
            n === undefined ? "-" : outcomeText(n),
          ];
          if (bText !== nText) differing += 1;
          return [
            id,
            (n ?? b).tool,
            bText,
            nText,
            bText === nText ? "" : "*",
            divergenceText(b),
            divergenceText(n),
          ];
        }),
      ],
      7,
    ),
    "",
    differing === 0
      ? `results: every call's status, codes and rendered agree; divergences from the record: base ${String(base.report.divergences)}, new ${String(next.report.divergences)}`
      : `results: ${String(differing)} calls differ (*); divergences from the record: base ${String(base.report.divergences)}, new ${String(next.report.divergences)}`,
    "",
  );

  // A save, on both sides: the agent driver stamps `servedAt` on every sent call.
  const isSave = (call) => call?.status === "saved" || call?.installedAt !== undefined;
  const saves = ids.filter((id) => isSave(baseCalls.get(id)) && isSave(nextCalls.get(id)));
  if (saves.length > 0)
    lines.push(
      "save timings, ms (base / new): stream from the call's item start to its last delta; result, serving, install, report after its last delta",
      ...table(
        [
          ["call", ...SAVE_SPANS.map(([label]) => label)],
          ...saves.map((id) => [
            id,
            ...SAVE_SPANS.map(
              ([, from, to]) =>
                `${msCell(baseCalls.get(id)[from], baseCalls.get(id)[to])} / ${msCell(nextCalls.get(id)[from], nextCalls.get(id)[to])}`,
            ),
          ]),
        ],
        1,
      ),
      "",
    );

  const baseTurns = base.report.turns ?? [];
  const nextTurns = next.report.turns ?? [];
  for (let index = 0; index < Math.max(baseTurns.length, nextTurns.length); index++) {
    const [b, n] = [baseTurns[index], nextTurns[index]];
    const text = (turn, window) =>
      turn?.journal === undefined ? "-" : journalText(turn.journal[window]);
    lines.push(
      `turn ${String(index + 1)} journal in the turn`,
      `  base ${text(b, "in")}`,
      `  new  ${text(n, "in")}`,
      `turn ${String(index + 1)} journal after it`,
      `  base ${text(b, "after")}`,
      `  new  ${text(n, "after")}`,
    );
  }
  if (baseTurns.length + nextTurns.length > 0) lines.push("");

  lines.push(
    ...table([
      ["call", "tool", "base bytes", "new bytes", "change", ""],
      ...ids.map((id) => {
        const call = nextCalls.get(id) ?? baseCalls.get(id);
        return [id, call.tool, ...change(baseCalls.get(id)?.bytes, nextCalls.get(id)?.bytes)];
      }),
    ]),
    "",
  );
  const [baseBytes, nextBytes] = [base.report.bytes, next.report.bytes];
  const groups = Object.keys({ ...baseBytes.groups, ...nextBytes.groups });
  lines.push(
    ...table([
      ["group", "base", "new", "change", "", "weighted base", "weighted new"],
      ...groups.map((group) => {
        const [b, n] = [baseBytes.groups[group], nextBytes.groups[group]];
        return [
          group,
          ...change(b?.bytes, n?.bytes),
          b === undefined ? "-" : b.weighted.toFixed(1),
          n === undefined ? "-" : n.weighted.toFixed(1),
        ];
      }),
      [
        "total",
        ...change(baseBytes.total.bytes, nextBytes.total.bytes),
        baseBytes.total.weighted.toFixed(1),
        nextBytes.total.weighted.toFixed(1),
      ],
    ]),
    "",
  );
  const baseModules = new Map(base.modules.map((m) => [m.path, m.bytes]));
  const nextModules = new Map(next.modules.map((m) => [m.path, m.bytes]));
  const changed = [...new Set([...baseModules.keys(), ...nextModules.keys()])]
    .sort()
    .filter((path) => baseModules.get(path) !== nextModules.get(path));
  lines.push(
    ...(changed.length === 0
      ? ["modules: no file under src/ changed"]
      : table([
          ["module", "base", "new", "change", ""],
          ...changed.map((path) => [path, ...change(baseModules.get(path), nextModules.get(path))]),
        ])),
  );
  const nodeRows = [];
  for (const node of Object.keys({ ...base.nodes, ...next.nodes }))
    for (const list of NODE_LISTS) {
      const [b, n] = [base.nodes?.[node], next.nodes?.[node]];
      const [bCell, nCell] = [nodeCell(b, list), nodeCell(n, list)];
      if (bCell === nCell) continue;
      nodeRows.push(
        typeof b?.[list] === "number" && typeof n?.[list] === "number"
          ? [`${node} ${list}`, ...change(b[list], n[list])]
          : [`${node} ${list}`, bCell, nCell],
      );
    }
  if (nodeRows.length > 0)
    lines.push("", ...table([["node", "base", "new", "change", ""], ...nodeRows]));
  return lines;
}

function readOutput(directory) {
  const json = (name) => JSON.parse(readFileSync(join(directory, name), "utf8"));
  return {
    report: json("report.json"),
    modules: json("modules.json"),
    ...(existsSync(join(directory, "nodes.json")) ? { nodes: json("nodes.json") } : {}),
  };
}

export function main(argv) {
  const [baseDirectory, nextDirectory, ...rest] = argv;
  if (nextDirectory === undefined || rest.length > 0)
    throw new Error("usage: node tools/replay/cli.mjs compare BASE_DIR NEW_DIR");
  const lines = compareLines(readOutput(baseDirectory), readOutput(nextDirectory));
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}
