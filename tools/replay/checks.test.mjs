/** The `expect` checks over a finished report, the command line's form, and the driver refusal. */
import assert from "node:assert/strict";
import test from "node:test";

import {
  checkLines,
  distinctChecks,
  evaluateChecks,
  exitCodeOf,
  expectEntry,
  refuseUnseen,
} from "./checks.mjs";
import { journalCounts } from "./finished-run.mjs";
import { parseScenario, expectsOf } from "./scenario.mjs";

const report = {
  calls: [
    { id: "t1.s1", tool: "get_guidance", status: "served", codes: [], console: { errors: 0 } },
    {
      id: "t1.s2",
      tool: "source_edit",
      status: "refused",
      codes: ["KST_TYPE_ERROR"],
      console: { errors: 2, first: "boom" },
    },
    {
      id: "t1.s3",
      tool: "source_edit",
      status: "saved",
      codes: [],
      rendered: { outcome: "not-observed", reason: "timeout" },
      console: { errors: 0 },
    },
    {
      id: "t1.s4",
      tool: "application_write",
      status: "saved",
      codes: [],
      rendered: { outcome: "shown" },
    },
    // A saved write with no render evidence is not judged by `rendered`.
    { id: "t1.s5", tool: "apply_patch", status: "saved", codes: [] },
    // A refused call that is no write.
    { id: "t1.s6", tool: "data_schema", status: "refused", codes: ["KST_TYPE_ERROR"] },
    // A saved file that declares no component: no page can show it.
    {
      id: "t1.s7",
      tool: "source_edit",
      status: "saved",
      codes: [],
      rendered: { outcome: "not-observed", reason: "no-component" },
    },
    // Writes that did not save: answered stale, and a tool error.
    { id: "t1.s8", tool: "application_write", status: "stale", codes: [] },
    { id: "t1.s9", tool: "apply_patch", status: "error", codes: [] },
  ],
  journal: journalCounts([
    { callable: "a#listTasks", kind: "rejected", code: "KST_PREVIEW_BLOCKS_DATA_ACCESS" },
    { callable: "a#listTasks", kind: "rejected", code: "KST_PREVIEW_BLOCKS_DATA_ACCESS" },
    { callable: "a#listProjects", kind: "rejected", code: "KST_PREVIEW_BLOCKS_DATA_ACCESS" },
    { callable: "a#listTasks", kind: "succeeded" },
  ]),
  console: { errors: 3, outsideCalls: 1 },
};

const expects = (...entries) =>
  expectsOf(
    parseScenario(
      JSON.stringify({
        start: { starter: "empty" },
        turns: [{ prompt: "p", messages: [{}] }],
        expect: entries,
      }),
    ),
  );

void test("each check names the calls or counts that fail it", () => {
  assert.deepEqual(
    evaluateChecks(
      expects(
        { "no-diagnostic": "KST_TYPE_ERROR" },
        { "no-diagnostic": "KST_TEST_UNKNOWN" },
        "no-refused-write",
        { "no-journal": "KST_PREVIEW_BLOCKS_DATA_ACCESS" },
        { "no-journal": "KST_TEST_OTHER" },
        { rendered: "shown" },
        "no-console-error",
      ),
      report,
    ),
    [
      {
        check: "no-diagnostic",
        value: "KST_TYPE_ERROR",
        pass: false,
        failures: ["t1.s2", "t1.s6"],
      },
      { check: "no-diagnostic", value: "KST_TEST_UNKNOWN", pass: true, failures: [] },
      {
        check: "no-refused-write",
        value: null,
        pass: false,
        failures: ["t1.s2", "t1.s8", "t1.s9"],
      },
      {
        check: "no-journal",
        value: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
        pass: false,
        failures: [
          { callable: "a#listTasks", rows: 2 },
          { callable: "a#listProjects", rows: 1 },
        ],
      },
      { check: "no-journal", value: "KST_TEST_OTHER", pass: true, failures: [] },
      { check: "rendered", value: "shown", pass: false, failures: ["t1.s3"] },
      {
        check: "no-console-error",
        value: null,
        pass: false,
        failures: ["t1.s2", { outsideCalls: 1 }],
      },
    ],
  );
});

void test("no-divergence names the calls that differ; no-unscripted each unscripted or mismatched request once", () => {
  const provider = {
    unscripted: [
      { number: 4, at: 1, kind: "continuation", turn: 1 },
      { number: 7, at: 2, kind: "unplaced", mismatch: ["call ids differ"] },
    ],
    mismatches: [
      { number: 7, at: 2, kind: "unplaced", mismatch: ["call ids differ"] },
      { number: 2, at: 3, kind: "scripted", turn: 1, mismatch: ["model other"] },
    ],
  };
  const calls = [
    { id: "t1.s1", tool: "get_guidance", status: "served", codes: [] },
    { id: "t1.s2", tool: "source_edit", status: "refused", codes: [], differs: ["status"] },
    { id: "t1.s3", tool: "source_edit", skipped: "not reached", differs: ["sent"] },
    { id: "t1.s4", tool: "source_read", skipped: "dropped" },
    // Rendered otherwise, and nothing else: a note, which passes.
    {
      id: "t1.s5",
      tool: "source_edit",
      status: "saved",
      codes: [],
      rendered: { outcome: "not-shown" },
      recorded: { status: "saved", codes: [], rendered: { outcome: "shown" } },
      note: "Rendered differently: shown → not-shown",
    },
  ];
  assert.deepEqual(evaluateChecks(expects("no-divergence", "no-unscripted"), { calls, provider }), [
    { check: "no-divergence", value: null, pass: false, failures: ["t1.s2", "t1.s3"] },
    {
      check: "no-unscripted",
      value: null,
      pass: false,
      failures: [
        { request: 2, kind: "scripted", turn: 1, mismatch: ["model other"] },
        { request: 4, kind: "continuation", turn: 1 },
        { request: 7, kind: "unplaced", mismatch: ["call ids differ"] },
      ],
    },
  ]);
  assert.deepEqual(
    evaluateChecks(expects("no-divergence", "no-unscripted"), {
      calls: [calls[0], calls[3], calls[4]],
      provider: { unscripted: [], mismatches: [] },
    }).map(({ pass }) => pass),
    [true, true],
  );
  // Helm's own stop fails no-divergence, though no call differs.
  const notice = "Replay stopped: step t1.s1 (ask_questions) could not be answered as recorded.";
  assert.deepEqual(evaluateChecks(expects("no-divergence"), { calls: [calls[0]], notice }), [
    { check: "no-divergence", value: null, pass: false, failures: [{ notice }] },
  ]);
  // A report with no provider log never passes no-unscripted.
  assert.deepEqual(evaluateChecks(expects("no-unscripted"), { calls })[0].failures, [
    "no provider log in the report",
  ]);
});

void test("a project with no database yet has an empty journal: no-journal passes", () => {
  const [result] = evaluateChecks(expects({ "no-journal": "KST_PREVIEW_BLOCKS_DATA_ACCESS" }), {
    ...report,
    journal: journalCounts([]),
  });
  assert.equal(result.pass, true);
});

void test("a native query's refusal, which writes no journal row, fails no-journal from the page's answers", () => {
  const [result] = evaluateChecks(expects({ "no-journal": "KST_PREVIEW_BLOCKS_DATA_ACCESS" }), {
    ...report,
    journal: journalCounts([]),
    server: {
      codes: {
        KST_PREVIEW_BLOCKS_DATA_ACCESS: { "/_server/listTasks": 3 },
        KST_TEST_OTHER: { "/_server/x": 1 },
      },
    },
  });
  assert.deepEqual(result.failures, [{ path: "/_server/listTasks", responses: 3 }]);
  assert.equal(result.pass, false);
});

void test("a journal the run could not read fails no-journal, never passes it", () => {
  const [result] = evaluateChecks(expects({ "no-journal": "KST_PREVIEW_BLOCKS_DATA_ACCESS" }), {
    ...report,
    journal: { note: "journal not read: postgres" },
  });
  assert.deepEqual(result.failures, ["journal not read: postgres"]);
  assert.equal(result.pass, false);
});

void test("the printed lines say pass or FAIL with the failures", () => {
  assert.deepEqual(
    checkLines(
      evaluateChecks(
        expects(
          { rendered: "shown" },
          { "no-journal": "KST_PREVIEW_BLOCKS_DATA_ACCESS" },
          "no-refused-write",
        ),
        {
          ...report,
          calls: report.calls.filter((call) => call.id !== "t1.s2"),
        },
      ),
    ),
    [
      "expect rendered=shown: FAIL t1.s3",
      'expect no-journal=KST_PREVIEW_BLOCKS_DATA_ACCESS: FAIL {"callable":"a#listTasks","rows":2}, {"callable":"a#listProjects","rows":1}',
      "expect no-refused-write: FAIL t1.s8, t1.s9",
    ],
  );
});

void test("a failed check, or a run that ended early, exits non-zero", () => {
  const passing = evaluateChecks(expects({ "no-diagnostic": "KST_TEST_UNKNOWN" }), report);
  const failing = evaluateChecks(expects({ rendered: "shown" }), report);
  assert.equal(exitCodeOf({ ...report, expect: passing }), 0);
  assert.equal(exitCodeOf({ ...report, expect: [...passing, ...failing] }), 1);
  assert.equal(exitCodeOf({ ...report, expect: passing, error: "timed out" }), 1);
  assert.equal(exitCodeOf({ ...report }), 0);
});

void test("the command line's form and the driver that cannot see a page", () => {
  assert.deepEqual(expectEntry("no-journal=KST_PREVIEW_BLOCKS_DATA_ACCESS"), {
    "no-journal": "KST_PREVIEW_BLOCKS_DATA_ACCESS",
  });
  assert.equal(expectEntry("no-refused-write"), "no-refused-write");
  assert.throws(
    () => refuseUnseen(expects({ rendered: "shown" }, "no-console-error"), "agent"),
    /the agent driver cannot evaluate expect rendered=shown, no-console-error: it opens no page/u,
  );
  assert.throws(
    () => refuseUnseen(expects("no-divergence", "no-unscripted", "no-console-error"), "agent"),
    /cannot evaluate expect no-unscripted, no-console-error: it has no model provider and it opens no page; run it with --driver helm/u,
  );
  refuseUnseen(
    expects(
      { "no-journal": "KST_PREVIEW_BLOCKS_DATA_ACCESS" },
      "no-refused-write",
      "no-divergence",
    ),
    "agent",
  );
  refuseUnseen(expects({ rendered: "shown" }, "no-console-error", "no-unscripted"), "helm");
  // The journal is read from SQLite only.
  assert.throws(
    () =>
      refuseUnseen(expects({ "no-journal": "KST_PREVIEW_BLOCKS_DATA_ACCESS" }), "helm", "pglite"),
    /expect no-journal=KST_PREVIEW_BLOCKS_DATA_ACCESS reads the app's SQLite journal; a pglite project's is not read/u,
  );
  refuseUnseen(expects({ "no-journal": "KST_PREVIEW_BLOCKS_DATA_ACCESS" }), "helm", "sqlite");
});

void test("a check given in the scenario and on the command line is evaluated once", () => {
  assert.deepEqual(
    distinctChecks(
      expects(
        { rendered: "shown" },
        "no-refused-write",
        { rendered: "shown" },
        {
          "no-journal": "KST_PREVIEW_BLOCKS_DATA_ACCESS",
        },
      ),
    ),
    [
      { check: "rendered", value: "shown" },
      { check: "no-refused-write", value: null },
      { check: "no-journal", value: "KST_PREVIEW_BLOCKS_DATA_ACCESS" },
    ],
  );
});
