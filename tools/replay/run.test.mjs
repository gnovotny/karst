/**
 * `run`'s arguments: the flags it takes and the ones it refuses; a control run's scenario; what
 * refuses before a start.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { servePlan } from "../../packages/project-service/src/replay-responses.ts";
import { parseScenario } from "./scenario.mjs";
import {
  DEFAULT_RANDOM_SEED,
  controlOf,
  main,
  pageCondition,
  runOptions,
  untilId,
} from "./run.mjs";

const DEFAULTS = {
  stopOnDivergence: false,
  expect: [],
  keep: false,
  vary: [],
  drop: [],
  page: {},
  runs: 1,
  service: "source",
  watch: false,
  headed: false,
};

void test("run takes a file, a new output folder and the driver's flags", () => {
  assert.deepEqual(runOptions(["s.json", "--output", "out", "--driver", "agent"]), {
    file: "s.json",
    output: resolve("out"),
    driver: "agent",
    stream: false,
    chunkBytes: 4,
    intervalMs: undefined,
    speed: undefined,
    ...DEFAULTS,
  });
  const streamed = runOptions([
    "--stream",
    "--chunk-bytes",
    "8",
    "--interval-ms",
    "0",
    "--stop-on-divergence",
    "--output",
    "out",
    "s.json",
  ]);
  assert.equal(streamed.driver, "helm");
  assert.deepEqual(
    [streamed.stream, streamed.chunkBytes, streamed.intervalMs, streamed.stopOnDivergence],
    [true, 8, 0, true],
  );
  // The helm driver always streams, so its pace flags need no --stream.
  const paced = runOptions(["s.json", "--output", "out", "--interval-ms", "5"]);
  assert.deepEqual([paced.driver, paced.stream, paced.intervalMs], ["helm", true, 5]);
  assert.equal(runOptions(["s.json", "--output", "out", "--speed", "10"]).speed, 10);
});

void test("--spans and --cpu-profile profile the service; --cpu-profile implies the spans", () => {
  assert.equal(runOptions(["s.json", "--output", "out"]).profile, undefined);
  assert.deepEqual(runOptions(["s.json", "--output", "out", "--spans"]).profile, { cpu: false });
  assert.deepEqual(runOptions(["s.json", "--output", "out", "--cpu-profile"]).profile, {
    cpu: true,
  });
});

void test("run takes the checks, the stop, the control and the start flags", () => {
  const options = runOptions([
    "s.json",
    "--output",
    "out",
    "--expect",
    "rendered=shown",
    "--expect",
    "no-refused-write",
    "--until",
    "3.4",
    "--keep",
    "--vary",
    "t1.s2=args.json",
    "--drop",
    "t1.s3",
    "--drop",
    "t1.s4",
    "--page",
    "stall:5500@t3.s4",
    "--page",
    "hidden",
    "--page",
    "cpu:4",
    "--database",
    "postgres",
    "--executor",
    "interpreted",
    "--watch",
  ]);
  assert.deepEqual(options.expect, [{ rendered: "shown" }, "no-refused-write"]);
  assert.equal(options.until, "3.4");
  assert.equal(options.keep, true);
  assert.deepEqual(options.vary, [{ id: "t1.s2", file: resolve("args.json") }]);
  assert.deepEqual(options.drop, ["t1.s3", "t1.s4"]);
  assert.deepEqual(options.page, { stall: { ms: 5500, id: "t3.s4" }, hidden: true, cpu: 4 });
  assert.deepEqual(
    [options.database, options.executor, options.service, options.watch, options.runs],
    ["postgres", "interpreted", "source", true, 1],
  );
  assert.equal(runOptions(["s.json", "--output", "o", "--runs", "3"]).runs, 3);
  assert.equal(runOptions(["s.json", "--output", "o", "--service", "release"]).service, "release");
  assert.equal(runOptions(["s.json", "--output", "o", "--service", "head"]).service, "head");
  assert.deepEqual(pageCondition("cpu:2.5"), { cpu: 2.5 });
  assert.equal(runOptions(["s.json", "--output", "o", "--headed"]).headed, true);
  // The page's Math.random seed: a fixed default, a chosen one, or off; the agent driver has none.
  assert.equal(runOptions(["s.json", "--output", "o"]).randomSeed, DEFAULT_RANDOM_SEED);
  assert.equal(runOptions(["s.json", "--output", "o", "--random-seed", "7"]).randomSeed, 7);
  assert.equal(runOptions(["s.json", "--output", "o", "--random-seed", "off"]).randomSeed, null);
  assert.equal("randomSeed" in runOptions(["s.json", "--output", "o", "--driver", "agent"]), false);
});

void test("run refuses unknown flags, missing values and flags that do not fit", () => {
  for (const [argv, message] of [
    [["s.json", "--output", "o", "--until-step", "1.2"], /unknown flag --until-step/u],
    [["s.json"], /usage: node tools\/replay\/cli\.mjs run FILE --output NEW_DIR/u],
    [["s.json", "--output"], /--output needs a value/u],
    [["a.json", "b.json", "--output", "o"], /usage:/u],
    [["s.json", "--output", "o", "--driver", "pi"], /--driver is helm or agent/u],
    [
      ["s.json", "--output", "o", "--driver", "agent", "--chunk-bytes", "4"],
      /--chunk-bytes needs --stream with --driver agent/u,
    ],
    [["s.json", "--output", "o", "--stream", "--chunk-bytes", "0"], /positive integer/u],
    [["s.json", "--output", "o", "--stream", "--interval-ms", "-1"], /non-negative number/u],
    [["s.json", "--output", "o", "--until", "1"], /--until takes TURN.STEP/u],
    [["s.json", "--output", "o", "--until", "0.3"], /--until takes TURN.STEP/u],
    [["s.json", "--output", "o", "--runs", "0"], /--runs takes a positive integer/u],
    [["s.json", "--output", "o", "--runs", "2", "--keep"], /--keep keeps one service/u],
    [["s.json", "--output", "o", "--service", "npm"], /--service is source or release or head/u],
    [
      ["s.json", "--output", "o", "--service", "head", "--watch"],
      /--watch needs --service source/u,
    ],
    [
      ["s.json", "--output", "o", "--service", "release", "--watch"],
      /--watch needs --service source/u,
    ],
    [["s.json", "--output", "o", "--executor", "wasm"], /--executor is esm or interpreted/u],
    [["s.json", "--output", "o", "--vary", "t1.s1"], /--vary takes ID=FILE/u],
    [["s.json", "--output", "o", "--vary", "=f.json"], /--vary takes ID=FILE/u],
    [["s.json", "--output", "o", "--expect", "=x"], /--expect =x: the check is one of/u],
    [["s.json", "--output", "o", "--expect", "fast"], /--expect fast: the check is one of/u],
    [
      ["s.json", "--output", "o", "--expect", "no-journal=x"],
      /--expect no-journal=x: no-journal takes a value matching/u,
    ],
    [
      ["s.json", "--output", "o", "--expect", "no-refused-write=1"],
      /--expect no-refused-write=1: no-refused-write takes no value/u,
    ],
    [["s.json", "--output", "o", "--page", "stall:0@t1.s1"], /--page takes hidden/u],
    [["s.json", "--output", "o", "--page", "cpu:0.5"], /--page takes hidden/u],
    [["s.json", "--output", "o", "--page", "dark"], /--page takes hidden/u],
    [
      ["s.json", "--output", "o", "--page", "cpu:2", "--page", "cpu:3"],
      /--page cpu is given twice/u,
    ],
    [
      ["s.json", "--output", "o", "--driver", "agent", "--page", "hidden"],
      /--page needs --driver helm/u,
    ],
    [["s.json", "--output", "o", "--driver", "agent", "--headed"], /--headed needs --driver helm/u],
    [["s.json", "--output", "o", "--headed", "--runs", "2"], /--headed keeps one window/u],
    [
      ["s.json", "--output", "o", "--driver", "agent", "--random-seed", "1"],
      /--random-seed needs --driver helm/u,
    ],
    ...["-1", "1.5", "4294967296", "on"].map((seed) => [
      ["s.json", "--output", "o", "--random-seed", seed],
      /--random-seed takes an integer from 0 to 4294967295 or off/u,
    ]),
    [["s.json", "--output", "o", "--speed", "0"], /--speed takes a positive number/u],
    [
      ["s.json", "--output", "o", "--speed", "2", "--interval-ms", "0"],
      /--speed scales the recorded pace/u,
    ],
    [["s.json", "--output", "o", "--driver", "agent", "--speed", "2"], /--speed needs --stream/u],
  ])
    assert.throws(() => runOptions(argv), message, argv.join(" "));
});

const scenario = parseScenario(
  JSON.stringify({
    start: { starter: "empty" },
    turns: [
      {
        prompt: "p",
        messages: [
          {
            calls: [
              { id: "a", tool: "get_guidance", arguments: { topic: "data" } },
              { id: "b", tool: "source_read", arguments: { selections: [] } },
            ],
          },
          {
            calls: [
              {
                id: "c",
                tool: "source_edit",
                arguments: { files: [] },
                recorded: { status: "saved" },
              },
            ],
          },
          { text: "done" },
        ],
      },
      { prompt: "q", messages: [{ calls: [{ id: "d", tool: "update_plan", fixedBytes: 26 }] }] },
    ],
  }),
);

void test("a control run varies one call's arguments and drops another", () => {
  const { scenario: controlled, dropped } = controlOf(scenario, {
    vary: [
      { id: "c", args: { files: [{ path: "src/x.ts" }] } },
      { id: "d", args: { plan: [] } },
    ],
    drop: ["b"],
  });
  const calls = controlled.turns.flatMap((turn) => turn.messages.flatMap((m) => m.calls ?? []));
  // The varied call keeps its record; a fixed-bytes call varied gets arguments.
  assert.deepEqual(calls[2], {
    id: "c",
    tool: "source_edit",
    arguments: { files: [{ path: "src/x.ts" }] },
    recorded: { status: "saved" },
  });
  assert.deepEqual(calls[3], { id: "d", tool: "update_plan", arguments: { plan: [] } });
  // The scenario given is unchanged.
  assert.deepEqual(scenario.turns[0].messages[1].calls[0].arguments, { files: [] });
  assert.deepEqual([...dropped], ["b"]);
  // A dropped call is left out of what Pi is served; its message keeps its other call.
  const plan = servePlan(controlled, dropped);
  assert.deepEqual(plan.dropped, [{ id: "b", turn: 1, message: 1 }]);
  assert.deepEqual(
    plan.turns[0].messages.map((m) => [m.index, m.start, m.calls.map((call) => call.id)]),
    [
      [1, 0, ["a"]],
      [2, 1, ["c"]],
      [3, 2, []],
    ],
  );
  // A message left with no call is not served, as an omitted call's is.
  const emptied = servePlan(controlled, new Set(["c"]));
  assert.deepEqual(
    emptied.turns[0].messages.map((m) => m.index),
    [1, 3],
  );
  for (const [control, message] of [
    [{ drop: ["zz"] }, /zz is none/u],
    [{ vary: [{ id: "a", args: { topic: "x" } }], drop: ["a"] }, /at most once/u],
    [{ vary: [{ id: "a", args: [1] }] }, /one JSON object/u],
  ])
    assert.throws(() => controlOf(scenario, control), message);
});

void test("--until names a call by its turn and step", () => {
  assert.equal(untilId(scenario, "1.3"), "c");
  assert.equal(untilId(scenario, "2.1"), "d");
  assert.throws(() => untilId(scenario, "1.4"), /--until 1.4: the scenario has no call there/u);
});

void test("what refuses before a start: a scenario, a check, a call id, an output folder", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "replay-run-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const tracker = new URL("scenarios/task-tracker.json", import.meta.url).pathname;
  const output = join(directory, "out");
  await assert.rejects(
    main([tracker, "--output", output]),
    /the helm driver cannot serve .*\(a fixedBytes call\).*\(a \$result reference at arguments\.[^)]+\).*; run it with --driver agent/u,
  );
  const charts = new URL("scenarios/charts.json", import.meta.url).pathname;
  for (const [argv, message] of [
    [["--expect", "rendered=shown"], /the agent driver cannot evaluate expect rendered=shown/u],
    [["--expect", "no-console-error"], /cannot evaluate expect no-console-error/u],
    [
      ["--expect", "no-journal=KST_PREVIEW_BLOCKS_DATA_ACCESS", "--database", "pglite"],
      /a pglite project's is not read/u,
    ],
    [["--until", "9.1"], /--until 9.1: the scenario has no call there/u],
    [["--drop", "nope"], /nope is none/u],
    [["--vary", `x=${join(directory, "missing.json")}`], /--vary x: .* is not JSON/u],
  ])
    await assert.rejects(
      main([charts, "--driver", "agent", "--output", output, ...argv]),
      message,
      argv.join(" "),
    );
  // A call the helm plan omits as unreplayable is never sent: no --until or stall may name it.
  const minted = join(directory, "minted.json");
  writeFileSync(
    minted,
    JSON.stringify({
      start: { starter: "empty" },
      turns: [
        {
          prompt: "p",
          messages: [
            {
              calls: [
                { id: "a", tool: "get_guidance", arguments: { topic: "x" } },
                {
                  id: "m",
                  tool: "application_write",
                  arguments: { base: `b3:${"a1".repeat(16)}:src/a.ts` },
                },
              ],
            },
          ],
        },
      ],
    }),
  );
  for (const [argv, message] of [
    [["--until", "1.2"], /--until 1.2 names m, which is unreplayable and never sent/u],
    [["--driver", "agent", "--until", "1.2"], /--until 1.2 names m, which is unreplayable/u],
    [["--page", "stall:10@m"], /--page stall names m, which is unreplayable and never sent/u],
  ])
    await assert.rejects(main([minted, "--output", output, ...argv]), message, argv.join(" "));
  writeFileSync(join(directory, "list.json"), "[1]");
  const [first] = parseScenario(readFileSync(charts, "utf8")).turns[0].messages.flatMap(
    (m) => m.calls ?? [],
  );
  await assert.rejects(
    main([
      charts,
      "--driver",
      "agent",
      "--output",
      output,
      "--vary",
      `${first.id}=${join(directory, "list.json")}`,
    ]),
    /one JSON object/u,
  );
  assert.equal(existsSync(output), false);
  const existing = mkdtempSync(join(tmpdir(), "replay-run-"));
  t.after(() => rmSync(existing, { recursive: true, force: true }));
  await assert.rejects(
    main([charts, "--driver", "agent", "--output", existing]),
    /--output names a new directory/u,
  );
});
