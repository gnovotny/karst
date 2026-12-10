/** `trim`: which messages' `ms` it caps, how it shortens reasoning, what it prints and refuses. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { parseScenario } from "./scenario.mjs";
import { main, pacedTime, shortenedReasoning, trimScenario } from "./trim.mjs";

const call = (id, tool) => ({ id, tool, arguments: {} });
const scenario = {
  replay: { title: "Notes", description: "A notes list." },
  start: { starter: "empty" },
  turns: [
    {
      prompt: "build a notes list",
      messages: [
        { ms: 1800, reasoning: "Read first.", calls: [call("t1.s1", "get_guidance")] },
        { ms: 9000, calls: [call("t1.s2", "source_read"), call("t1.s3", "source_edit")] },
        { ms: 200, calls: [call("t1.s4", "app_observe")] },
        { text: "No time recorded." },
        { ms: 2500, text: "Built a notes list." },
      ],
    },
    {
      prompt: "add a filter",
      messages: [
        { ms: 4000, calls: [call("t2.s1", "application_write")] },
        { ms: 3000, calls: [call("t2.s2", "apply_patch")] },
        { ms: 700, calls: [call("t2.s3", "source_edit"), call("t2.s4", "app_observe")] },
      ],
    },
  ],
};

void test("a message with no write is capped; a write, a short message and one with no ms are kept", () => {
  const { scenario: trimmed, capped } = trimScenario(scenario);
  assert.deepEqual(
    trimmed.turns.map((turn) => turn.messages.map((message) => message.ms)),
    [
      [300, 9000, 200, undefined, 300],
      [4000, 3000, 700],
    ],
  );
  assert.deepEqual(capped, [2, 0]);
  // Everything but `ms` is the scenario's own, and the scenario given is unchanged.
  assert.deepEqual(trimmed.turns[0].messages[0], { ...scenario.turns[0].messages[0], ms: 300 });
  assert.deepEqual(trimmed.replay, scenario.replay);
  assert.equal(scenario.turns[0].messages[0].ms, 1800);
  assert.deepEqual(trimScenario(scenario, { capMs: 2000 }).capped, [1, 0]);
});

void test("the command writes the trimmed file and prints each turn's count; it refuses an existing output", async () => {
  const folder = mkdtempSync(join(tmpdir(), "karst-replay-trim-"));
  try {
    const input = join(folder, "in.json");
    const output = join(folder, "out.json");
    writeFileSync(input, JSON.stringify(scenario));
    const printed = [];
    const write = process.stdout.write;
    process.stdout.write = (text) => printed.push(text);
    try {
      assert.equal(main([input, "--output", output, "--cap-ms", "1000"]), 0);
    } finally {
      process.stdout.write = write;
    }
    assert.deepEqual(printed.slice(0, 3), [
      "turn 1: 2 of 5 messages capped\n",
      "turn 2: 0 of 3 messages capped\n",
      "paced at speed 1: messages 0.3 min, reasoning 0.0 min, text 0.0 min, tools not counted\n",
    ]);
    assert.deepEqual(
      parseScenario(readFileSync(output, "utf8")),
      trimScenario(scenario, { capMs: 1000 }).scenario,
    );
    assert.throws(() => main([input, "--output", output]), /exists; trim never overwrites/u);
    const other = join(folder, "other.json");
    assert.throws(() => main([input, "--output", other, "--cap-ms", "1.5"]), /--cap-ms takes/u);
    assert.throws(() => main([input]), /usage: trim FILE --output FILE/u);
    assert.throws(
      () => main([input, "--output", other, "--shown-write-ms", "9000"]),
      /--shown-write-ms and --report go together/u,
    );
    assert.equal(existsSync(other), false);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

void test("write caps: a write the report shows painting gets --shown-write-ms, any other --write-ms", async () => {
  const shown = new Set(["t2.s1"]);
  const { scenario: trimmed, capped } = trimScenario(scenario, {
    writeMs: 2000,
    shownWriteMs: 3500,
    shown,
  });
  assert.deepEqual(
    trimmed.turns.map((turn) => turn.messages.map((message) => message.ms)),
    [
      [300, 2000, 200, undefined, 300],
      [3500, 2000, 700],
    ],
  );
  assert.deepEqual(capped, [3, 2]);
  // With no write cap, writes keep their ms whatever `shown` says.
  assert.equal(trimScenario(scenario, { shown }).scenario.turns[1].messages[0].ms, 4000);

  const folder = mkdtempSync(join(tmpdir(), "karst-replay-trim-"));
  try {
    const input = join(folder, "in.json");
    const report = join(folder, "report.json");
    const output = join(folder, "out.json");
    writeFileSync(input, JSON.stringify(scenario));
    writeFileSync(
      report,
      JSON.stringify({
        calls: [
          { id: "t1.s3", rendered: { outcome: "not-observed", reason: "not-shown" } },
          { id: "t2.s1", rendered: { outcome: "shown" } },
          { id: "t2.s2" },
        ],
      }),
    );
    const write = process.stdout.write;
    process.stdout.write = () => true;
    try {
      main([
        input,
        "--output",
        output,
        "--write-ms",
        "2000",
        "--shown-write-ms",
        "3500",
        "--report",
        report,
      ]);
    } finally {
      process.stdout.write = write;
    }
    assert.deepEqual(parseScenario(readFileSync(output, "utf8")), trimmed);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

void test("reasoning is cut at its last sentence end within the limit, else at the limit with an ellipsis", () => {
  assert.equal(shortenedReasoning("Short.", 10), "Short.");
  assert.equal(shortenedReasoning("One. Two is longer. Three.", 20), "One. Two is longer.");
  assert.equal(shortenedReasoning("Is it v2? Then the API changed.", 12), "Is it v2?");
  assert.equal(shortenedReasoning("a.b no sentence end here", 10), "a.b no sen…");
  const { scenario: trimmed, shortened } = trimScenario(scenario, { reasoningChars: 5 });
  assert.equal(trimmed.turns[0].messages[0].reasoning, "Read…");
  assert.deepEqual(shortened, [1, 0]);
  // Without the option, reasoning stays as recorded.
  assert.equal(trimScenario(scenario).scenario.turns[0].messages[0].reasoning, "Read first.");
});

void test("the paced time adds each message's ms and its reasoning and text at the reading rate", () => {
  assert.deepEqual(pacedTime(scenario), {
    messages: 1800 + 9000 + 200 + 2500 + 4000 + 3000 + 700,
    reasoning: 110,
    text: 360,
  });
});
