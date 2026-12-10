/** `compare`: two outputs of one scenario, call by call. */
import assert from "node:assert/strict";
import test from "node:test";

import { resultsOf } from "./bytes.mjs";
import { compareLines } from "./compare.mjs";
import { journalCounts } from "./finished-run.mjs";
import { reportOf } from "./report.mjs";
import { parseScenario } from "./scenario.mjs";

const scenario = parseScenario(
  JSON.stringify({
    start: { starter: "empty" },
    turns: [
      {
        prompt: "p",
        messages: [
          { calls: [{ id: "a", tool: "get_guidance", arguments: { topic: "data" } }] },
          { calls: [{ id: "b", tool: "update_plan", fixedBytes: 26 }] },
          { calls: [{ id: "c", tool: "source_read", arguments: { selections: [] } }] },
          {},
        ],
      },
    ],
  }),
);
const rows = (status, recorded) => [
  { id: "a", tool: "get_guidance", sent: true, status: "served", codes: [] },
  { id: "b", tool: "update_plan", sent: false, skipped: "fixed bytes" },
  {
    id: "c",
    tool: "source_read",
    sent: true,
    status,
    codes: [],
    ...(recorded === undefined
      ? {}
      : {
          recorded: { status: recorded },
          ...(recorded === status ? {} : { differs: ["status"] }),
        }),
  },
];
const side = (
  bytes,
  { status = "read", recorded, fields = {}, modules = [], nodes, extra = {} } = {},
) => ({
  report: reportOf(
    { scenario: "s", steps: 4, driver: "agent", ...fields },
    rows(status, recorded).map((row) => ({ ...row, ...extra[row.id] })),
    resultsOf(scenario, [[{ bytes }], null, [{ bytes: 50 }]]),
  ),
  modules,
  ...(nodes === undefined ? {} : { nodes }),
});

void test("a comparison prints each call's and each module's change", () => {
  const lines = compareLines(
    side(100, { modules: [{ path: "src/a.tsx", bytes: 10, lines: 1 }] }),
    side(60, {
      modules: [
        { path: "src/a.tsx", bytes: 10, lines: 1 },
        { path: "src/b.tsx", bytes: 5, lines: 1 },
      ],
    }),
  ).join("\n");
  assert.match(lines, /^a +get_guidance +100 +60 +-40 +-40\.0 %$/mu);
  assert.match(lines, /^c +source_read +50 +50 +0 +0\.0 %$/mu);
  assert.match(lines, /^total +176 +136 +-40/mu);
  assert.match(lines, /^src\/b\.tsx +- +5 +new$/mu);
  assert.doesNotMatch(lines, /^src\/a\.tsx/mu);
  assert.match(
    lines,
    /^results: every call's status, codes and rendered agree; divergences from the record: base 0, new 0$/mu,
  );
});

void test("a comparison marks each call whose result differs, and each side's divergence", () => {
  const lines = compareLines(
    side(100, { recorded: "read" }),
    side(100, { status: "error", recorded: "read", fields: { stopped: "c" } }),
  ).join("\n");
  assert.match(lines, /^call +tool +base result +new result +base divergence +new divergence$/mu);
  assert.match(lines, /^c +source_read +read +error +\* +first: status$/mu);
  assert.match(lines, /^a +get_guidance +served +served$/mu);
  assert.match(lines, /^base .*divergences 0$/mu);
  assert.match(lines, /^new  .*divergences 1 +stopped after c$/mu);
  assert.match(
    lines,
    /^results: 1 calls differ \(\*\); divergences from the record: base 0, new 1$/mu,
  );
});

void test("a note reads in a side's divergence column", () => {
  const lines = compareLines(
    side(100),
    side(100, { extra: { c: { note: "Rendered differently: shown → not-shown" } } }),
  ).join("\n");
  assert.match(lines, /^c +source_read +read +read +Rendered differently: shown → not-shown$/mu);
  assert.match(lines, /divergences from the record: base 0, new 0$/mu);
});

void test("two runs that diverge alike say so beside the agreement", () => {
  const lines = compareLines(
    side(100, { status: "error", recorded: "read" }),
    side(100, { status: "error", recorded: "read" }),
  ).join("\n");
  assert.match(lines, /agree; divergences from the record: base 1, new 1$/mu);
});

void test("saves print their timings side by side and turns their journals", () => {
  const save = (servedAt) => ({
    // A sent call that is no save: the agent driver gives it a `servedAt` too.
    a: { sentAt: 0, servedAt: 10 },
    c: {
      sentAt: 0,
      argumentsDoneAt: 100,
      returnedAt: 500,
      servedAt,
      installedAt: servedAt + 30,
      reportedAt: servedAt + 50,
    },
  });
  const turns = (rejected) => ({
    turns: [
      {
        turn: 1,
        journal: {
          in: journalCounts([
            { callable: "listTasks", kind: "succeeded" },
            ...Array.from({ length: rejected }, () => ({
              callable: "listTasks",
              kind: "rejected",
              code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
            })),
          ]),
          after: journalCounts([]),
        },
      },
    ],
  });
  const lines = compareLines(
    side(100, { extra: save(300), fields: turns(2) }),
    side(100, { extra: save(400), fields: turns(0) }),
  ).join("\n");
  // Each measured as the run table measures it: from the call's last delta.
  assert.match(lines, /^c +100 \/ 100 +400 \/ 400 +200 \/ 300 +230 \/ 330 +250 \/ 350$/mu);
  assert.doesNotMatch(lines, /^a +[-\d]+ \/ /mu);
  assert.match(
    lines,
    /^turn 1 journal in the turn\n {2}base 3 rows: rejected 2, succeeded 1; KST_PREVIEW_BLOCKS_DATA_ACCESS 2 \(listTasks 2\)\n {2}new {2}1 row: succeeded 1$/mu,
  );
  assert.match(lines, /^turn 1 journal after it\n {2}base no rows\n {2}new {2}no rows$/mu);
});

void test("a control run says what it varied and dropped", () => {
  const lines = compareLines(
    side(1),
    side(1, { fields: { control: { varied: [{ id: "c", file: "/x.json" }], dropped: ["a"] } } }),
  ).join("\n");
  assert.match(lines, /^note: new is a control run: c varied, a dropped$/mu);
});

void test("a node whose read failed prints as a failed read", () => {
  const lines = compareLines(
    side(1, { nodes: { "decl:a#A": { elements: 3, values: 1, locals: 0 } } }),
    side(1, { nodes: { "decl:a#A": null } }),
  ).join("\n");
  assert.match(lines, /^decl:a#A elements +3 +failed read$/mu);
});

void test("a comparison refuses outputs of different scenarios or drivers", () => {
  assert.throws(
    () =>
      compareLines(side(1, { fields: { scenario: "a" } }), side(1, { fields: { scenario: "b" } })),
    /different scenarios: scenario a and b/u,
  );
  assert.throws(
    () => compareLines(side(1), side(1, { fields: { steps: 11 } })),
    /different scenarios: steps 4 and 11/u,
  );
  assert.throws(
    () =>
      compareLines(
        side(1, { fields: { scenarioDigest: "sha256:1" } }),
        side(1, { fields: { scenarioDigest: "sha256:2" } }),
      ),
    /different scenarios: scenarioDigest/u,
  );
  assert.throws(
    () => compareLines(side(1), side(1, { fields: { driver: "helm" } })),
    /different drivers: agent and helm/u,
  );
  const noted = compareLines(side(1), side(1, { fields: { stream: true } })).join("\n");
  assert.match(noted, /^note: one side streamed its calls and the other did not$/mu);
});
