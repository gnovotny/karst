/** The report: divergence marking, journal counts, the joined call rows and the printed tables. */
import assert from "node:assert/strict";
import test from "node:test";

import { journalCounts } from "./finished-run.mjs";
import {
  divergenceText,
  journalText,
  markDivergences,
  reportOf,
  runsTable,
  summaryOf,
} from "./report.mjs";

void test("journal counts print as one line by kind, code and callable", () => {
  const counts = journalCounts([
    { callable: "listTasks", kind: "succeeded", at: 1 },
    { callable: "listTasks", kind: "rejected", code: "KST_PREVIEW_BLOCKS_DATA_ACCESS", at: 2 },
    { callable: "listProjects", kind: "rejected", code: "KST_PREVIEW_BLOCKS_DATA_ACCESS", at: 3 },
    { callable: "listTasks", kind: "rejected", code: "KST_PREVIEW_BLOCKS_DATA_ACCESS", at: 4 },
    { callable: "addTask", kind: "failed", at: 5 },
  ]);
  assert.equal(
    journalText(counts),
    "5 rows: rejected 3, succeeded 1, failed 1; KST_PREVIEW_BLOCKS_DATA_ACCESS 3 (listTasks 2, listProjects 1); no code 1 (addTask 1)",
  );
  assert.equal(journalText(journalCounts([])), "no rows");
});

void test("an app write's row keeps its own id: byte data joins the call rows by id", () => {
  const rows = [
    { id: "app save", tool: "app", status: "succeeded", recorded: { status: "succeeded" } },
    { id: "t1.s1", tool: "source_edit", status: "saved", recorded: { status: "saved" } },
  ];
  const results = {
    calls: [{ id: "t1.s1", group: "other", bytes: 300, weighted: 300 }],
    groups: { other: { calls: 1, bytes: 300, weighted: 300 } },
    total: { calls: 1, bytes: 300, weighted: 300 },
  };
  const report = reportOf({ driver: "helm" }, rows, results);
  assert.deepEqual(
    report.calls.map((call) => [call.id, call.bytes]),
    [
      ["app save", undefined],
      ["t1.s1", 300],
    ],
  );
});

void test("a helm report prints the record beside the replay and each save's delivery", () => {
  const head = {
    scenario: "s",
    driver: "helm",
    stream: true,
    pace: { chunkBytes: 4 },
    commit: "abc",
    dirty: false,
    host: "h",
    load: { before: [1, 1, 1], after: [2, 2, 2] },
    steps: 2,
    turns: [
      {
        turn: 1,
        prompt: "build a tracker",
        route: "/",
        wallMs: 12_345,
        complete: true,
        continuations: 0,
        unscripted: 1,
        journal: {
          in: journalCounts([
            { callable: "listTasks", kind: "rejected", code: "KST_PREVIEW_BLOCKS_DATA_ACCESS" },
          ]),
          after: journalCounts([]),
        },
      },
    ],
    provider: {
      model: "karst-replay/replay",
      requests: 3,
      unscripted: [{ number: 3, kind: "continuation", turn: 1 }],
      mismatches: [],
      retries: [],
      omitted: [],
    },
    journal: journalCounts([
      { callable: "listTasks", kind: "rejected", code: "KST_PREVIEW_BLOCKS_DATA_ACCESS" },
    ]),
  };
  const rows = [
    {
      id: "t1.s1",
      turn: 1,
      step: 1,
      message: 1,
      tool: "source_edit",
      sent: true,
      sentAt: 1000,
      argumentsDoneAt: 1800,
      returnedAt: 2100,
      servedAt: 1950,
      installedAt: 1990,
      reportedAt: 2020,
      status: "saved",
      codes: [],
      rendered: { outcome: "shown" },
      recorded: { status: "saved", codes: [], rendered: { outcome: "partly-shown" } },
      note: "Rendered differently: partly-shown → shown",
      journal: journalCounts([
        { callable: "listTasks", kind: "rejected", code: "KST_PREVIEW_BLOCKS_DATA_ACCESS" },
      ]),
    },
  ];
  const results = {
    calls: [{ id: "t1.s1", group: "other", bytes: 300, weighted: 300 }],
    groups: { other: { calls: 1, bytes: 300, weighted: 300 } },
    total: { calls: 1, bytes: 300, weighted: 300 },
  };
  const summary = summaryOf(reportOf(head, rows, results), "s.json");
  assert.match(summary, /^scenario s\.json \(driver helm, streamed, 4-byte deltas\)$/mu);
  assert.match(
    summary,
    /^t1\.s1 +1\.1 +source_edit +saved partly-shown +saved shown +Rendered differently: partly-shown → shown +800 +300 +150 +190 +220 +1 +300$/mu,
  );
  // A rendered-only difference is a note: kept on the row, listed, no divergence.
  const noted = reportOf(head, rows, results);
  assert.equal(noted.divergences, 0);
  assert.equal(noted.calls[0].note, "Rendered differently: partly-shown → shown");
  assert.equal(noted.calls[0].divergence, undefined);
  assert.match(summary, /^divergences 0$/mu);
  assert.match(summary, /^notes, not divergences: t1\.s1$/mu);
  // Beside a divergence the note stays in the cell.
  assert.equal(
    divergenceText({ divergence: "first", differs: ["status"], note: "Ended differently: a → b" }),
    "first: status; Ended differently: a → b",
  );
  assert.match(
    summary,
    /^turn 1 {2}"build a tracker" {2}route \/ {2}wall 12\.3 s {2}unscripted 1$/mu,
  );
  assert.match(
    summary,
    /^ {2}journal in turn 1 row: rejected 1; KST_PREVIEW_BLOCKS_DATA_ACCESS 1 \(listTasks 1\)$/mu,
  );
  assert.match(summary, /^ {2}journal after {3}no rows$/mu);
  assert.match(summary, /^provider karst-replay\/replay: 3 requests, 1 unscripted, 0 mismatched/mu);
  assert.match(summary, /^ {2}request 3 continuation turn 1$/mu);

  // The control, the stop, the checks, the page and a kept service.
  head.turns[0].serverFailures = 4;
  const controlled = {
    ...head,
    service: "source",
    watch: true,
    database: "sqlite",
    control: { varied: [{ id: "t1.s1", file: "/v.json" }], dropped: ["t1.s2"] },
    until: { id: "t1.s1", reached: true },
    console: { errors: 3, outsideCalls: 1 },
    page: { stall: { id: "t1.s1", ms: 5500, requestedAt: 1000, startMs: 1010, endMs: 6510 } },
    kept: { url: "http://127.0.0.1:4000/", pid: 777 },
  };
  const report = reportOf(controlled, rows, results);
  report.expect = [
    { check: "rendered", value: "shown", pass: true, failures: [] },
    {
      check: "no-journal",
      value: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
      pass: false,
      failures: [{ callable: "x", rows: 1 }],
    },
  ];
  const lines = summaryOf(report, "s.json");
  assert.match(lines, /^service source --watch, database sqlite$/mu);
  assert.match(lines, /^control run: t1\.s1 varied from \/v\.json, t1\.s2 dropped$/mu);
  assert.match(lines, /^ {2}failed \/_server responses 4$/mu);
  assert.match(lines, /^console errors 3 \(1 outside every call's window\)$/mu);
  assert.match(
    lines,
    /^page stall 5500 ms at t1\.s1, 10 ms after the driver requested it, for 5500 ms$/mu,
  );
  assert.match(lines, /^divergences 0; stopped at --until t1\.s1$/mu);
  assert.match(
    lines,
    /^expect rendered=shown: pass\nexpect no-journal=KST_PREVIEW_BLOCKS_DATA_ACCESS: FAIL/mu,
  );
  assert.match(lines, /^ {2}stop it: kill -INT 777; anything left: kill -KILL -- -777$/mu);
  const missed = summaryOf(
    reportOf({ ...controlled, until: { id: "t1.s1", reached: false } }, rows, results),
    "s.json",
  );
  assert.match(missed, /; --until t1\.s1 was not reached$/mu);
  const failedStall = summaryOf(
    reportOf(
      {
        ...controlled,
        page: {
          stall: { id: "t1.s1", ms: 5500, requestedAt: 1000, error: "Target crashed\nat x" },
        },
      },
      rows,
      results,
    ),
    "s.json",
  );
  assert.match(failedStall, /^page stall 5500 ms at t1\.s1 \(failed: Target crashed\)$/mu);
});

void test("--runs prints each run's divergences, journal, load and save times", () => {
  const run = (number, load, servedAt, rejected) => ({
    run: number,
    load: { before: [load, 0, 0] },
    divergences: number - 1,
    journal: { total: 10, kinds: rejected === 0 ? { succeeded: 10 } : { rejected } },
    calls: [
      { id: "t1.s1", status: "served" },
      {
        id: "t1.s2",
        status: "saved",
        argumentsDoneAt: 1000,
        returnedAt: 1500,
        servedAt,
        installedAt: servedAt + 20,
        reportedAt: servedAt + 40,
      },
    ],
  });
  assert.deepEqual(
    runsTable([
      run(1, 2.5, 1400, 3),
      { ...run(2, 4, 1300, 0), error: "x" },
      // A run that threw before its report: a row with its error, and the table goes on.
      { run: 3, error: "the source service exited (1)\nstack" },
    ]),
    [
      "runs: each save's result/serving/install/report, ms after its last delta",
      "run  load      divergences  journal  rejected            t1.s2",
      "1    2.50                0       10         3  500/400/420/440",
      "2    4.00  1 (ended early)       10         0  500/300/320/340",
      "3       -           failed        -         -                -",
      "run 3 failed: the source service exited (1)",
    ],
  );
});

void test("the first differing row is the divergence and later ones are downstream", () => {
  const rows = [
    { id: "a" },
    { id: "b", differs: [] },
    { id: "c", differs: ["status", "codes"] },
    { id: "d" },
    { id: "e", differs: ["answers"] },
  ];
  assert.equal(markDivergences(rows), 2);
  assert.deepEqual(
    rows.map((row) => row.divergence),
    [undefined, undefined, "first", undefined, "downstream"],
  );
  assert.equal(markDivergences([{ id: "a", status: "error" }]), 0);
});

void test("a report joins each row with its bytes and leaves out what a driver cannot know", () => {
  const head = {
    scenario: "s",
    driver: "agent",
    stream: false,
    commit: "abc",
    dirty: false,
    host: "h",
    load: { before: [1, 1, 1], after: [2, 2, 2] },
    steps: 3,
  };
  const rows = [
    {
      id: "a",
      turn: 1,
      step: 1,
      message: 1,
      tool: "update_plan",
      sent: false,
      skipped: "fixed bytes",
    },
    {
      id: "b",
      turn: 1,
      step: 2,
      message: 2,
      tool: "application_write",
      sent: true,
      sentAt: 10,
      returnedAt: 20,
      servedAt: 30,
      status: "refused",
      codes: ["KST_TYPE_ERROR"],
      recorded: { status: "saved", codes: [] },
      differs: ["status", "codes"],
    },
  ];
  const results = {
    calls: [
      { id: "a", group: "other", bytes: 26, weighted: 28.6 },
      {
        id: "b",
        group: "module-text",
        bytes: 300,
        weighted: 300,
        blocks: [{ bytes: 300, kind: "json" }],
      },
    ],
    groups: { other: { calls: 1, bytes: 26, weighted: 28.6 } },
    total: { calls: 2, bytes: 326, weighted: 328.6 },
  };
  const report = reportOf({ ...head, stopped: "b" }, rows, results);
  assert.deepEqual(Object.keys(report.calls[0]), [
    "id",
    "turn",
    "step",
    "message",
    "tool",
    "sent",
    "skipped",
    "bytes",
    "weighted",
    "group",
  ]);
  assert.equal(report.calls[1].divergence, "first");
  assert.deepEqual(report.calls[1].blocks, [{ bytes: 300, kind: "json" }]);
  assert.equal(report.divergences, 1);
  assert.equal(report.stopped, "b");
  assert.deepEqual(report.bytes.total, results.total);
  const summary = summaryOf(report, "s.json");
  assert.match(summary, /^a +1\.1 +update_plan +fixed bytes +26$/mu);
  assert.match(
    summary,
    /^b +1\.2 +application_write +refused KST_TYPE_ERROR +first: status, codes +300$/mu,
  );
  assert.match(summary, /^divergences 1; stopped after b$/mu);
  // Helm's stop notice prints under it.
  const notice = "Replay stopped: step b (application_write) could not be answered as recorded.";
  assert.match(
    summaryOf(reportOf({ ...head, stopped: "b", notice }, rows, results), "s.json"),
    /^divergences 1; stopped after b\nHelm shows: Replay stopped: step b .*recorded\.$/mu,
  );
});
