/**
 * The `expect` checks (design 3.6): a fixed set, each a pure function of a finished report. README.md
 * in this folder, "Expect", states what each one holds.
 */
import { SOURCE_PREVIEW_TOOL_NAMES_V1 } from "../../packages/project-service/src/source-preview-tools.ts";

/**
 * The checks a driver cannot evaluate, by driver, each with why: the `agent` driver opens no page
 * and sends its calls itself, through no model provider.
 */
const UNSEEN = Object.freeze({
  agent: Object.freeze({
    rendered: "it opens no page",
    "no-console-error": "it opens no page",
    "no-unscripted": "it has no model provider",
  }),
  helm: Object.freeze({}),
});

/** A check as the report and the table name it: `name` or `name=value`. */
const checkName = ({ check, value }) => (value === null ? check : `${check}=${value}`);

/**
 * `{check, value}` of a command line's `--expect CHECK[=VALUE]`, as a scenario's `expect` entry
 * writes it: the bare name, or `{name: value}`. The scenario's own check (`checkScenario`) refuses a
 * name or value outside the fixed set.
 */
export function expectEntry(text) {
  const at = text.indexOf("=");
  return at === -1 ? text : { [text.slice(0, at)]: text.slice(at + 1) };
}

/** The checks once each, in their first order: a scenario's and the command line's may repeat one. */
export const distinctChecks = (expects) =>
  expects.filter(
    (entry, index) => expects.findIndex((other) => checkName(other) === checkName(entry)) === index,
  );

/**
 * Throws, before anything starts, naming each check `driver` cannot evaluate, and a `no-journal`
 * check on a project whose `database` kind is not SQLite, whose journal the run cannot read.
 */
export function refuseUnseen(expects, driver, database = "sqlite") {
  const unseen = expects.filter(({ check }) => Object.hasOwn(UNSEEN[driver], check));
  if (unseen.length > 0)
    throw new Error(
      `the ${driver} driver cannot evaluate expect ${unseen.map(checkName).join(", ")}: ${[...new Set(unseen.map(({ check }) => UNSEEN[driver][check]))].join(" and ")}; run it with --driver helm`,
    );
  const journal = expects.filter(({ check }) => check === "no-journal");
  if (journal.length > 0 && database !== "sqlite")
    throw new Error(
      `expect ${journal.map(checkName).join(", ")} reads the app's SQLite journal; a ${database} project's is not read`,
    );
}

/** A write's statuses that mean it was not saved: refused, answered stale, or a tool error. */
const UNSAVED = new Set(["refused", "stale", "error"]);

/** The ids of the report's calls for which `failing(call)` holds. */
const failingCalls = (report, failing) =>
  report.calls.filter((call) => failing(call)).map((call) => call.id);

const EVALUATE = Object.freeze({
  "no-diagnostic": (report, code) => failingCalls(report, (call) => call.codes?.includes(code)),
  "no-refused-write": (report) =>
    failingCalls(
      report,
      (call) => SOURCE_PREVIEW_TOOL_NAMES_V1.has(call.tool) && UNSAVED.has(call.status),
    ),
  "no-journal": (report, code) => {
    // `refuseUnseen` refuses the check for a database whose journal is not read.
    if (report.journal === undefined || report.journal.note !== undefined)
      return [report.journal?.note ?? "no journal in the report"];
    const found = report.journal.codes[code];
    // A native query writes no row: its refusal shows only as a failed `/_server` answer.
    const answered = report.server?.codes?.[code] ?? {};
    return [
      ...(found === undefined
        ? []
        : Object.entries(found.callables).map(([callable, rows]) => ({ callable, rows }))),
      ...Object.entries(answered).map(([path, responses]) => ({ path, responses })),
    ];
  },
  // A saved file that declares no component (`no-component`) is one no page can show.
  rendered: (report, outcome) =>
    failingCalls(
      report,
      (call) =>
        call.status === "saved" &&
        call.rendered !== undefined &&
        call.rendered.reason !== "no-component" &&
        call.rendered.outcome !== outcome,
    ),
  "no-console-error": (report) => [
    ...failingCalls(report, (call) => (call.console?.errors ?? 0) > 0),
    ...(report.console?.outsideCalls > 0 ? [{ outsideCalls: report.console.outsideCalls }] : []),
  ],
  // Helm's own stop (a question no recorded answer answers, a difference) fails it too.
  "no-divergence": (report) => [
    ...failingCalls(report, (call) => (call.differs?.length ?? 0) > 0),
    ...(report.notice === undefined ? [] : [{ notice: report.notice }]),
  ],
  // A request both unscripted and mismatched is named once.
  "no-unscripted": (report) => {
    if (report.provider === undefined) return ["no provider log in the report"];
    const requests = new Map();
    for (const row of [...report.provider.unscripted, ...report.provider.mismatches])
      requests.set(row.number, {
        request: row.number,
        kind: row.kind,
        ...(row.turn === undefined ? {} : { turn: row.turn }),
        ...(row.mismatch === undefined ? {} : { mismatch: row.mismatch }),
        ...(row.error === undefined ? {} : { error: row.error }),
      });
    return [...requests.values()].sort((left, right) => left.request - right.request);
  },
});

/**
 * Each check over the finished `report`: `{check, value, pass, failures}`. `failures` holds the ids
 * of the calls that fail it (for `no-divergence`, those with `differs`, and `{notice}` when Helm
 * showed a stop), or for `no-unscripted`
 * `{request, kind, turn?, mismatch?, error?}` per unscripted or mismatched provider request, or
 * for `no-journal` `{callable, rows}` per callable with rows of the
 * code and `{path, responses}` per `/_server` path whose failed answers carried it, or for `no-console-error` also `{outsideCalls: n}`. A project with no database yet has an
 * empty journal; a journal of another database kind, refused before the start, never passes.
 */
export function evaluateChecks(expects, report) {
  return expects.map(({ check, value }) => {
    const failures = EVALUATE[check](report, value);
    return { check, value, pass: failures.length === 0, failures };
  });
}

/** `run`'s exit code for a finished report: 1 when the run ended early or a check failed, else 0. */
export const exitCodeOf = (report) =>
  report.error !== undefined || (report.expect ?? []).some((result) => !result.pass) ? 1 : 0;

/** The printed lines of `evaluateChecks`' results. */
export function checkLines(results) {
  return results.map(
    (result) =>
      `expect ${checkName(result)}: ${result.pass ? "pass" : `FAIL ${result.failures.map((failure) => (typeof failure === "string" ? failure : JSON.stringify(failure))).join(", ")}`}`,
  );
}
