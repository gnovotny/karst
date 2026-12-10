/**
 * A replay's report: the call rows a driver returns, marked for divergence, joined with their byte
 * data into `report.json`, and the table `run` prints. README.md in this folder, "Run", states the
 * fields; every driver writes the same shape and leaves out a field it cannot know.
 */
import { groupTable, kindLine, table } from "./bytes.mjs";
import { checkLines } from "./checks.mjs";

/**
 * `rows` with each row that differs from its record marked: the first `divergence: "first"`, every
 * later one `"downstream"`. A row differs when its `differs` lists a field. Returns the count.
 */
export function markDivergences(rows) {
  let count = 0;
  for (const row of rows)
    if ((row.differs?.length ?? 0) > 0) {
      row.divergence = count === 0 ? "first" : "downstream";
      count += 1;
    }
  return count;
}

/**
 * `journalCounts` (`finished-run.mjs`) as one line: `N rows: kind N, ...; CODE N (callable N,
 * ...)`.
 */
export function journalText(counts) {
  if (counts.total === 0) return "no rows";
  const byCount = (record) => Object.entries(record).sort((left, right) => right[1] - left[1]);
  const kinds = byCount(counts.kinds).map(([kind, n]) => `${kind} ${String(n)}`);
  const codes = Object.entries(counts.codes)
    .sort((left, right) => right[1].total - left[1].total)
    .map(
      ([code, { total, callables }]) =>
        `${code} ${String(total)} (${byCount(callables)
          .map(([callable, n]) => `${callable} ${String(n)}`)
          .join(", ")})`,
    );
  return `${String(counts.total)} ${counts.total === 1 ? "row" : "rows"}: ${kinds.join(", ")}${codes.length === 0 ? "" : `; ${codes.join("; ")}`}`;
}

/** The order of a call row's fields in `report.json`. */
const CALL_FIELDS = [
  "id",
  "turn",
  "step",
  "message",
  "tool",
  "sent",
  "skipped",
  "sentAt",
  "argumentsDoneAt",
  "returnedAt",
  "servedAt",
  "installedAt",
  "reportedAt",
  "status",
  "codes",
  "rendered",
  "recorded",
  "differs",
  "divergence",
  "note",
  "journal",
  "console",
  "cpuMs",
  "load",
  "bytes",
  "weighted",
  "group",
  "blocks",
];

/**
 * `report.json`: `head` (scenario, driver, stream, commit, dirty, host, load, steps and a driver's
 * own fields; `stopped`, the call id a `--stop-on-divergence` run ended at; `error`, why a run ended
 * early), each call row joined with its byte data (`resultsOf`, matched by call id), the byte
 * totals and the count of divergences. Marks the rows' divergences.
 */
export function reportOf({ stopped, error, ...head }, rows, results) {
  const divergences = markDivergences(rows);
  const measures = new Map(results.calls.map((call) => [call.id, call]));
  const calls = rows.map((row) => {
    const joined = { ...row, ...measures.get(row.id) };
    return Object.fromEntries(
      CALL_FIELDS.filter((field) => joined[field] !== undefined).map((field) => [
        field,
        joined[field],
      ]),
    );
  });
  return {
    ...head,
    calls,
    bytes: { groups: results.groups, total: results.total },
    divergences,
    ...(stopped === undefined ? {} : { stopped }),
    ...(error === undefined ? {} : { error }),
  };
}

/** One row's outcome as the table prints it: status, codes and render outcome. */
export const outcomeText = (row) =>
  row.status === undefined
    ? (row.skipped ?? "")
    : [
        row.status,
        ...(row.codes ?? []),
        ...(row.rendered === undefined
          ? []
          : [`${row.rendered.outcome}${row.rendered.reason ? ` (${row.rendered.reason})` : ""}`]),
      ].join(" ");

/** A recorded outcome as the table prints it, or `-` without one. */
const recordedText = (row) =>
  row.recorded === undefined
    ? "-"
    : [
        row.recorded.status ?? "?",
        ...(row.recorded.codes ?? []),
        ...(row.recorded.rendered === undefined
          ? []
          : [
              `${row.recorded.rendered.outcome}${row.recorded.rendered.reason ? ` (${row.recorded.rendered.reason})` : ""}`,
            ]),
      ].join(" ");

/**
 * A row's divergence cell: `first: status, codes`, then its note (`Rendered differently: shown →
 * not-shown`), which is no divergence.
 */
export const divergenceText = (row) =>
  [
    ...(row?.divergence === undefined ? [] : [`${row.divergence}: ${row.differs.join(", ")}`]),
    ...(row?.note === undefined ? [] : [row.note]),
  ].join("; ");

/** Milliseconds from `from` to `to` as a cell, `-` when either is unknown. */
export const msCell = (from, to) =>
  from === undefined || to === undefined ? "-" : String(Math.round(to - from));

/** The call table of a `helm` run: the record beside the replay, and each save's delivery. */
function helmCalls(report) {
  return table(
    [
      [
        "call",
        "at",
        "tool",
        "recorded",
        "replayed",
        "divergence",
        "stream",
        "result",
        "serving",
        "install",
        "report",
        "rejected",
        "bytes",
      ],
      ...report.calls.map((row) => [
        row.id,
        `${String(row.turn)}.${String(row.step)}`,
        row.tool,
        recordedText(row),
        outcomeText(row),
        divergenceText(row),
        msCell(row.sentAt, row.argumentsDoneAt),
        msCell(row.argumentsDoneAt, row.returnedAt),
        msCell(row.argumentsDoneAt, row.servedAt),
        msCell(row.argumentsDoneAt, row.installedAt),
        msCell(row.argumentsDoneAt, row.reportedAt),
        String(row.journal?.kinds.rejected ?? ""),
        String(row.bytes),
      ]),
    ],
    6,
  );
}

/**
 * The `helm` run's lines under its call table: each turn with its journal in the turn (its prompt to
 * its end) and after it (to the next prompt), the provider's requests, and the whole journal.
 */
function helmLines(report) {
  const lines = [];
  for (const turn of report.turns ?? [])
    lines.push(
      `turn ${String(turn.turn)}${turn.kind === "continuation" ? " (continuation)" : ""}  ${JSON.stringify(turn.prompt.length > 60 ? `${turn.prompt.slice(0, 59)}…` : turn.prompt)}  route ${turn.route ?? "-"}  wall ${turn.wallMs === undefined ? "-" : `${(turn.wallMs / 1000).toFixed(1)} s`}${turn.complete ? "" : "  (incomplete)"}${turn.stopped ? "  (stopped)" : ""}${turn.continuations > 0 ? `  continuations ${String(turn.continuations)}` : ""}${turn.unscripted > 0 ? `  unscripted ${String(turn.unscripted)}` : ""}`,
      ...(turn.journal === undefined
        ? []
        : [
            `  journal in turn ${journalText(turn.journal.in)}`,
            `  journal after   ${journalText(turn.journal.after)}`,
          ]),
      ...(turn.serverFailures === undefined
        ? []
        : [`  failed /_server responses ${String(turn.serverFailures)}`]),
    );
  const { provider } = report;
  if (provider !== undefined) {
    lines.push(
      "",
      `provider ${provider.model}: ${String(provider.requests)} requests, ${String(provider.unscripted.length)} unscripted, ${String(provider.mismatches.length)} mismatched, ${String(provider.retries.length)} retried, ${String(provider.aborted?.length ?? 0)} aborted, ${String(provider.omitted.length)} calls omitted as unreplayable`,
    );
    for (const row of [...provider.unscripted, ...provider.mismatches, ...(provider.aborted ?? [])])
      lines.push(
        `  request ${String(row.number)} ${row.kind}${row.turn === undefined ? "" : ` turn ${String(row.turn)}`}${row.position === undefined ? "" : ` position ${String(row.position)}`}${row.foreign === undefined ? "" : ` (${String(row.foreign)} foreign)`}${row.mismatch === undefined ? "" : `: ${row.mismatch.join("; ")}`}${row.aborted ? ": aborted by the client" : ""}`,
      );
    for (const row of provider.omitted) lines.push(`  omitted ${row.id}: ${row.paths.join(", ")}`);
  }
  if (report.journal !== undefined)
    lines.push(
      "",
      report.journal.note ?? `journal ${journalText(report.journal)}`,
      ...(report.journal.before === undefined || report.journal.before.total === 0
        ? []
        : [`  before turn 1: ${journalText(report.journal.before)}`]),
    );
  if (report.console !== undefined)
    lines.push(
      `console errors ${String(report.console.errors)}${report.console.outsideCalls > 0 ? ` (${String(report.console.outsideCalls)} outside every call's window)` : ""}`,
    );
  if (report.page !== undefined) lines.push(pageLine(report.page));
  return lines;
}

/** A run's page condition as one line. */
function pageLine(page) {
  const parts = [];
  if (page.hidden !== undefined) parts.push(`hidden (visibilityState ${String(page.hidden)})`);
  if (page.cpu !== undefined) parts.push(`cpu throttled ${String(page.cpu)}x`);
  if (page.stall !== undefined)
    parts.push(
      `stall ${String(page.stall.ms)} ms at ${page.stall.id}${
        page.stall.error !== undefined
          ? ` (failed: ${page.stall.error.split("\n")[0]})`
          : page.stall.startMs === undefined
            ? " (never started)"
            : `, ${String(Math.round(page.stall.startMs - page.stall.requestedAt))} ms after the driver requested it, for ${String(Math.round(page.stall.endMs - page.stall.startMs))} ms`
      }`,
    );
  return `page ${parts.length === 0 ? "as it is" : parts.join("; ")}`;
}

/** Why a run ended before its last call, as the summary's last line says it. */
function stopText(report) {
  if (report.stopped !== undefined) return `; stopped after ${report.stopped}`;
  if (report.until !== undefined)
    return report.until.reached
      ? `; stopped at --until ${report.until.id}`
      : `; --until ${report.until.id} was not reached`;
  return "";
}

/** The calls with a note, as one line; none when there are none. */
function noteLine(calls) {
  const ids = calls.filter((call) => call.note !== undefined).map((call) => call.id);
  return ids.length === 0 ? [] : [`notes, not divergences: ${ids.join(", ")}`];
}

/** The printed summary of a report (also `summary.txt`). */
export function summaryOf(report, scenarioPath) {
  const load = (averages) => averages.map((n) => n.toFixed(2)).join(" ");
  const helm = report.driver === "helm";
  const calls = helm
    ? helmCalls(report)
    : table(
        [
          ["call", "at", "tool", "result", "divergence", "bytes"],
          ...report.calls.map((row) => [
            row.id,
            `${String(row.turn)}.${String(row.step)}`,
            row.tool,
            outcomeText(row),
            divergenceText(row),
            String(row.bytes),
          ]),
        ],
        5,
      );
  return [
    `scenario ${scenarioPath} (driver ${report.driver}${report.stream ? ", streamed" : ""}${report.pace === undefined ? "" : `, ${String(report.pace.chunkBytes)}-byte deltas${report.pace.intervalMs === undefined ? "" : ` every ${String(report.pace.intervalMs)} ms`}${report.pace.speed === undefined ? "" : `, ${String(report.pace.speed)}x the recorded pace`}`})`,
    `commit ${report.commit}${report.dirty ? " (tracked files modified)" : ""}`,
    `host ${report.host}`,
    `load before ${load(report.load.before)}, after ${load(report.load.after)}`,
    `service ${String(report.service ?? "source")}${report.release === undefined ? "" : ` ${report.release}`}${report.watch ? " --watch" : ""}${report.database === undefined ? "" : `, database ${report.database}`}${report.executor === undefined ? "" : `, executor ${report.executor}`}${report.randomSeed === undefined ? "" : `, Math.random seed ${String(report.randomSeed)}`}${report.run === undefined ? "" : `, run ${String(report.run)} of ${String(report.runs)}`}`,
    ...(report.control === undefined
      ? []
      : [
          `control run: ${[
            ...(report.control.varied ?? []).map(({ id, file }) => `${id} varied from ${file}`),
            ...(report.control.dropped ?? []).map((id) => `${id} dropped`),
          ].join(", ")}`,
        ]),
    "",
    ...calls,
    ...(helm
      ? [
          "",
          "stream: ms from the call's item start to its last delta; result, serving, install, report: ms after the last delta",
          "",
          ...helmLines(report),
        ]
      : report.journal === undefined
        ? []
        : ["", report.journal.note ?? `journal ${journalText(report.journal)}`]),
    "",
    groupTable(report.bytes),
    "",
    kindLine(report.calls),
    "",
    `divergences ${String(report.divergences)}${stopText(report)}`,
    ...noteLine(report.calls),
    ...(report.notice === undefined ? [] : [`Helm shows: ${String(report.notice)}`]),
    ...checkLines(report.expect ?? []),
    ...(report.kept === undefined
      ? []
      : [
          `kept: the service answers at ${report.kept.url}`,
          ...(report.kept.window === undefined
            ? []
            : [
                `  the Chrome window (pid ${String(report.kept.window)}) stays; closing it stops the service`,
              ]),
          `  stop it: kill -INT ${String(report.kept.pid)}; anything left: kill -KILL -- -${String(report.kept.pid)}`,
        ]),
    ...(report.error === undefined ? [] : [`error: ${report.error.split("\n")[0]}`]),
    "",
  ].join("\n");
}

/**
 * The table `--runs N` prints over its runs' reports: per run the 1-minute load before it, its
 * divergences, its journal rows and rejected rows, and each save's times in ms after its last delta
 * as `result/serving/install/report`, one column per call that saved in any run.
 */
export function runsTable(reports) {
  const saves = [
    ...new Set(
      reports.flatMap((report) =>
        (report.calls ?? []).filter((call) => call.status === "saved").map((call) => call.id),
      ),
    ),
  ];
  const timing = (call) =>
    call === undefined
      ? "-"
      : ["returnedAt", "servedAt", "installedAt", "reportedAt"]
          .map((field) => msCell(call.argumentsDoneAt, call[field]))
          .join("/");
  return [
    "runs: each save's result/serving/install/report, ms after its last delta",
    ...table([
      ["run", "load", "divergences", "journal", "rejected", ...saves],
      ...reports.map((report, index) => {
        // A run that threw before its report has only `run` and `error`.
        if (report.calls === undefined)
          return [
            String(report.run ?? index + 1),
            "-",
            "failed",
            "-",
            "-",
            ...saves.map(() => "-"),
          ];
        const calls = new Map(report.calls.map((call) => [call.id, call]));
        return [
          String(report.run ?? index + 1),
          report.load.before[0].toFixed(2),
          `${String(report.divergences)}${report.error === undefined ? "" : " (ended early)"}`,
          String(report.journal?.total ?? "-"),
          String(
            report.journal?.kinds?.rejected ?? (report.journal?.total === undefined ? "-" : 0),
          ),
          ...saves.map((id) => timing(calls.get(id))),
        ];
      }),
    ]),
    ...reports
      .filter((report) => report.calls === undefined)
      .map((report) => `run ${String(report.run)} failed: ${report.error.split("\n")[0]}`),
  ];
}
