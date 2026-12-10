/**
 * The helm driver's rules, with no Pi and no Chrome: the replay file's options, the replay log,
 * where a `--stop-on-divergence` run stopped and the settle rule.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { parseScenario } from "../scenario.mjs";
import { servePlan } from "../../../packages/project-service/src/replay-responses.ts";
import {
  SNAPSHOT_QUIET_MS,
  STREAM_INIT,
  firstDiffering,
  pageInitScripts,
  noticeStep,
  omittedStop,
  placesOf,
  readReplayLog,
  replayOptions,
  sampledAt,
  replayStopLine,
  scriptedContinuations,
  turnSettled,
} from "./helm.mjs";

const scenarioOf = (firstRecorded = { status: "served" }) =>
  parseScenario(
    JSON.stringify({
      start: { starter: "empty" },
      turns: [
        {
          prompt: "build it",
          messages: [
            {
              calls: [
                {
                  id: "t1.s1",
                  tool: "get_guidance",
                  arguments: { topic: "data" },
                  recorded: firstRecorded,
                },
              ],
            },
            {
              calls: [
                {
                  id: "t1.s2",
                  tool: "source_edit",
                  arguments: { files: [] },
                  recorded: { status: "saved", codes: [], rendered: { outcome: "shown" } },
                },
              ],
            },
            {
              calls: [
                {
                  id: "t1.s3",
                  tool: "source_read",
                  arguments: { selections: [] },
                  recorded: { status: "read" },
                },
              ],
            },
          ],
        },
      ],
    }),
  );

/** The replay conversation's results by issued call id, as `issuedCalls` reads them. */
const RESULTS = new Map([
  ["call_t1_m1_c1", { result: { recorded: { status: "served", codes: [] } } }],
  [
    "call_t1_m2_c1",
    { result: { recorded: { status: "saved", codes: [], rendered: { outcome: "shown" } } } },
  ],
]);

void test("--stop-on-divergence: the run stopped at the first result that differs", () => {
  const differing = (scenario, results = RESULTS) => firstDiffering(placesOf(scenario), results);
  assert.equal(differing(scenarioOf()), undefined);
  assert.equal(differing(scenarioOf({ status: "read" })), "t1.s1");
  // A call with no result yet is passed over, as Helm passes it.
  assert.equal(
    differing(scenarioOf({ status: "read" }), new Map([...RESULTS].slice(1))),
    undefined,
  );
  // A save that rendered otherwise, and nothing else, is no divergence: Helm plays on.
  const notShown = new Map(RESULTS);
  notShown.set("call_t1_m2_c1", {
    result: { recorded: { status: "saved", codes: [], rendered: { outcome: "not-shown" } } },
  });
  assert.equal(differing(scenarioOf(), notShown), undefined);
  // A page run the person's navigation ended in the recording, which completes in the replay: the
  // same; a step that ran otherwise is a divergence.
  assert.equal(
    differing(scenarioOf({ status: "served", codes: ["ended:document-replaced"] })),
    undefined,
  );
  assert.equal(
    differing(scenarioOf({ status: "served", codes: ["step-1:target-covered"] })),
    "t1.s1",
  );
});

void test("an ask_questions result with other answers than the recorded ones is where the run stopped", () => {
  const blue = [{ question: "Which colour?", selected: ["Blue"], custom: "" }];
  const scenario = parseScenario(
    JSON.stringify({
      start: { starter: "empty" },
      turns: [
        {
          prompt: "ask",
          messages: [
            {
              calls: [
                {
                  id: "t1.s1",
                  tool: "ask_questions",
                  arguments: {
                    questions: [{ question: "Which colour?", options: [{ label: "Blue" }] }],
                  },
                  recorded: { status: "answered" },
                  answer: { answers: blue },
                },
              ],
            },
          ],
        },
      ],
    }),
  );
  const answered = (answers) =>
    firstDiffering(
      placesOf(scenario),
      new Map([
        [
          "call_t1_m1_c1",
          {
            result: {
              recorded: { status: "answered", codes: [] },
              structured: { status: "answered", answers },
            },
          },
        ],
      ]),
    );
  assert.equal(answered(blue), undefined);
  assert.equal(answered([{ ...blue[0], selected: ["Red"] }]), "t1.s1");
});

void test("a Helm stop notice names the step it stopped at", () => {
  assert.equal(
    noticeStep("Replay stopped: step t2.s3 (data_remove) could not be answered as recorded."),
    "t2.s3",
  );
  assert.equal(
    noticeStep("Replay stopped: step t1.s1 (source_edit) differs from the recording."),
    "t1.s1",
  );
  assert.equal(noticeStep("Replay stopped: a question matches no recorded step."), undefined);
  assert.equal(noticeStep(undefined), undefined);
});

void test("--stop-on-divergence stops before an unreplayable call, unless --until comes first", () => {
  const ROSTER = `b3:${"a1".repeat(16)}`;
  const scenario = parseScenario(
    JSON.stringify({
      start: { starter: "empty" },
      turns: [
        {
          prompt: "one",
          messages: [
            {
              calls: [
                { id: "a", tool: "get_guidance", arguments: { topic: "x" } },
                { id: "b", tool: "source_read", arguments: { selections: [] } },
              ],
            },
            {
              calls: [
                { id: "minted", tool: "application_write", arguments: { base: `${ROSTER}:a.ts` } },
                { id: "c", tool: "source_read", arguments: { selections: [] } },
              ],
            },
          ],
        },
      ],
    }),
  );
  const stop = (untilId, dropped) =>
    omittedStop(placesOf(scenario), servePlan(scenario, dropped), untilId);
  assert.deepEqual(stop(), { id: "minted", before: "b" });
  assert.deepEqual(stop("c"), { id: "minted", before: "b" });
  assert.equal(stop("a"), undefined);
  assert.deepEqual(stop(undefined, new Set(["a", "b"])), { id: "minted" });
  // The stop's `before` is written as the replay file's `until`.
  assert.equal(replayOptions({ untilId: "c" }, "b").until, "b");
});

void test("a request's CPU time is read between the samples around it", () => {
  const samples = [
    { at: 100, cpu: 1000, load: 1 },
    { at: 110, cpu: 1040, load: 2 },
    { at: 120, cpu: 1040, load: 3 },
  ];
  assert.deepEqual(sampledAt(samples, 105), { at: 105, cpu: 1020, load: 1 });
  assert.equal(sampledAt(samples, 110).cpu, 1040);
  assert.equal(sampledAt(samples, 90), samples[0]);
  assert.equal(sampledAt(samples, 130), samples[2]);
  assert.equal(sampledAt([], 1), undefined);
});

void test("the run's flags become the replay file's options; no call is deleted", () => {
  assert.deepEqual(replayOptions({ chunkBytes: 4 }), {
    onDivergence: "continue",
    chunkBytes: 4,
    speed: 1,
  });
  assert.deepEqual(
    replayOptions({
      stopOnDivergence: true,
      dropped: new Set(["t1.s2"]),
      untilId: "t1.s3",
      page: { stall: { ms: 2000, id: "t1.s1" }, cpu: 4 },
      chunkBytes: 8,
      intervalMs: 5,
      speed: 3,
    }),
    {
      onDivergence: "stop",
      dropped: ["t1.s2"],
      until: "t1.s3",
      holdBefore: ["t1.s1"],
      chunkBytes: 8,
      intervalMs: 5,
      speed: 3,
    },
  );
});

void test("the replay log reads request rows in request order, hold and app rows apart", (t) => {
  const project = mkdtempSync(join(tmpdir(), "replay-log-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  assert.deepEqual(readReplayLog(project), { requests: [], holds: [], apps: [] });
  mkdirSync(join(project, ".karst/logs"), { recursive: true });
  const hold = { number: 2, kind: "scripted", held: { kind: "call", id: "t1.s2", at: 5 } };
  const app = {
    app: "Save a deal",
    after: "t1.s1",
    invocationId: "inv:1",
    at: 3,
    recorded: { terminalKind: "succeeded" },
    outcome: { terminalKind: "succeeded" },
  };
  writeFileSync(
    join(project, ".karst/logs/replay.ndjson"),
    [
      JSON.stringify(hold),
      JSON.stringify(app),
      JSON.stringify({ number: 2, at: 4, kind: "scripted" }),
      JSON.stringify({ number: 1, at: 1, kind: "scripted" }),
      // A row still being written.
      '{"number": 3',
    ].join("\n"),
  );
  const { requests, holds, apps } = readReplayLog(project);
  assert.deepEqual(
    requests.map(({ number }) => number),
    [1, 2],
  );
  assert.deepEqual(holds, [hold]);
  assert.deepEqual(apps, [app]);
});

void test("a turn settles after its own agent_start, its settle and Helm's decision", () => {
  const start = { type: "agent_start" };
  const settled = { type: "agent_settled" };
  const decision = (outcome) => ({ type: "continuation", outcome });
  assert.equal(turnSettled([], 0), undefined);
  // The previous turn's tail: a decision before this turn's start is not this turn's.
  assert.equal(turnSettled([decision("not-started"), settled, decision("none")], 0), undefined);
  assert.equal(turnSettled([start, settled], 0), undefined);
  assert.deepEqual(turnSettled([start, settled, decision("none")], 0), { continuations: 0 });
  // `from` skips the rows before the prompt.
  assert.equal(turnSettled([start, settled, decision("none")], 3), undefined);
  // A continuation Helm starts must settle in turn, or end at not-started.
  const continued = [start, settled, decision("starting")];
  assert.equal(turnSettled(continued, 0), undefined);
  assert.deepEqual(turnSettled([...continued, start, settled, decision("none")], 0), {
    continuations: 1,
  });
  // A continuation counts once it starts: one announced and then not started is none (a refused
  // or failed round), so a scripted continuation it was is missing.
  assert.deepEqual(turnSettled([...continued, decision("not-started")], 0), {
    continuations: 0,
  });
  assert.deepEqual(
    turnSettled([...continued, start, settled, decision("starting"), decision("not-started")], 0),
    { continuations: 1 },
  );
  assert.throws(() => turnSettled([start, { type: "ended" }], 0), /Pi exited during the turn/u);
});

void test("a page that reloads mid-turn settles the turn from its snapshot", () => {
  const start = { type: "agent_start" };
  const settled = { type: "agent_settled" };
  const decision = (outcome) => ({ type: "continuation", outcome });
  const snapshot = (connection, atMs = 1_000) => ({ kind: "snapshot", connection, atMs });
  const quiet = 1_000 + SNAPSHOT_QUIET_MS;
  // An idle snapshot after the start settles the turn once the quiet window passed.
  assert.equal(turnSettled([start, snapshot("idle")], 0, quiet - 1), undefined);
  assert.deepEqual(turnSettled([start, snapshot("idle")], 0, quiet), { continuations: 0 });
  // The decision that follows the snapshot settles it at once; one that starts a continuation waits.
  assert.deepEqual(turnSettled([start, snapshot("idle"), decision("none")], 0, 0), {
    continuations: 0,
  });
  assert.equal(turnSettled([start, snapshot("idle"), decision("starting")], 0, quiet), undefined);
  // A running snapshot or a start after a lost decision is a continuation.
  assert.equal(turnSettled([start, settled, snapshot("running")], 0, quiet), undefined);
  assert.deepEqual(
    turnSettled([start, snapshot("idle"), start, settled, decision("none")], 0, quiet),
    { continuations: 1 },
  );
  // A snapshot before the turn's start is not its settle; an ended one is Pi's exit.
  assert.equal(turnSettled([snapshot("idle")], 0, quiet), undefined);
  assert.throws(() => turnSettled([start, snapshot("ended")], 0), /Pi exited during the turn/u);
});

void test("the page's init script reports each preview paint with its route and mount text", () => {
  const rows = [];
  let observed;
  class MutationObserver {
    constructor(callback) {
      observed = { callback };
    }
    observe(target, options) {
      Object.assign(observed, { target, options });
    }
  }
  const document = {};
  runInNewContext(STREAM_INIT, {
    // The script's objects are of its own realm: read them as JSON.
    __replayStream: (row) => rows.push(JSON.parse(JSON.stringify(row))),
    document,
    fetch: () => undefined,
    location: { pathname: "/deals" },
    MutationObserver,
  });
  // One observer on the whole document, for the mount's status attribute only.
  assert.equal(observed.target, document);
  assert.deepEqual(JSON.parse(JSON.stringify(observed.options)), {
    subtree: true,
    attributeFilter: ["data-source-status"],
  });
  const mount = (status, textContent) => ({
    target: { getAttribute: () => status, textContent },
  });
  observed.callback([
    mount("saved", "BLANK"),
    mount("streaming/unsaved", "  Acme CRM\n  Sales overview  "),
    mount("streaming/unsaved", "x".repeat(700)),
  ]);
  // A save's `saved` is no paint; each paint is one row, its text whitespace-collapsed and clipped.
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map(({ kind, route, text }) => ({ kind, route, text })),
    [
      { kind: "preview-applied", route: "/deals", text: "Acme CRM Sales overview" },
      { kind: "preview-applied", route: "/deals", text: "x".repeat(600) },
    ],
  );
  assert.ok(rows.every((row) => typeof row.atMs === "number"));
});

void test("a prompt turn's scripted continuations are the continuation turns right after it", () => {
  const continuation = (note) => ({
    kind: "continuation",
    prompt: note,
    details: { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 },
    messages: [{ text: "ok" }],
  });
  const scenario = parseScenario(
    JSON.stringify({
      start: { starter: "empty" },
      turns: [
        { prompt: "one", messages: [{ text: "ok" }] },
        continuation("a"),
        continuation("b"),
        { prompt: "two", messages: [{ text: "ok" }] },
        { prompt: "three", messages: [{ text: "ok" }] },
        continuation("c"),
      ],
    }),
  );
  const notes = (index) => scriptedContinuations(scenario, index).map((turn) => turn.prompt);
  assert.deepEqual([0, 3, 4, 5].map(notes), [["a", "b"], [], ["c"], []]);
});

void test("a missing continuation names the replay core's last stop reason from the service log", () => {
  const log = [
    "service: running",
    "replay: turn 1 did not end as recorded, so its continuation (turn 2) is not sent; the replay stops",
    "11:48:09 ✓ revision 0 serving",
    "replay: the continuation of turn 3 (turn 4) did not start: no-auth; the replay stops",
  ].join("\n");
  assert.equal(
    replayStopLine(log),
    "the continuation of turn 3 (turn 4) did not start: no-auth; the replay stops",
  );
  assert.equal(replayStopLine("service: running\n"), undefined);
});

void test("the page's seeded Math.random repeats per seed, and off leaves the native one", () => {
  /** A fresh realm's draws after the run's init scripts, as a new document's. */
  const draws = (randomSeed) => {
    const context = {
      document: {},
      fetch: () => undefined,
      MutationObserver: class {
        observe() {}
      },
    };
    for (const script of pageInitScripts({ randomSeed })) runInNewContext(script, context);
    return {
      native: runInNewContext("Math.random.toString().includes('[native code]')", context),
      values: [...runInNewContext("[0, 1, 2, 3].map(() => Math.random())", context)],
    };
  };
  const first = draws(1);
  // mulberry32's published sequence for seed 1.
  assert.deepEqual(
    first.values.slice(0, 3),
    [0.6270739405881613, 0.002735721180215478, 0.5274470399599522],
  );
  assert.equal(first.native, false);
  // Another run, or a reload: a new document starts again from the seed.
  assert.deepEqual(draws(1).values, first.values);
  assert.notDeepEqual(draws(2).values, first.values);
  const off = draws(null);
  assert.equal(off.native, true);
  assert.notDeepEqual(off.values, draws(null).values);
  assert.deepEqual(pageInitScripts({ randomSeed: null }), [STREAM_INIT]);
});
