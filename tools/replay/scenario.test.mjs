/**
 * The scenario file as the tool reads it: the places it gives each call and its checks. The core's
 * `checkScenario` is tested in `packages/project-service/test/replay-scenario.test.ts`.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { callsOf, comparedScenario, expectsOf, parseScenario, stepsOf } from "./scenario.mjs";

const scenario = (fields = {}) => ({
  start: { starter: "empty" },
  turns: [
    {
      prompt: "build a list",
      route: "/",
      messages: [
        {
          ms: 900,
          text: "Reading.",
          calls: [
            { id: "a", tool: "get_guidance", arguments: { topic: "data" } },
            { id: "b", tool: "update_plan", fixedBytes: 26 },
          ],
        },
        {
          calls: [
            {
              id: "c",
              tool: "source_edit",
              arguments: { path: "src/app.tsx" },
              recorded: {
                status: "saved",
                codes: [],
                rendered: { outcome: "not-observed", reason: "timeout" },
              },
            },
          ],
        },
        { text: "Done." },
      ],
    },
    { prompt: "again", messages: [{ calls: [{ id: "d", tool: "source_read", arguments: {} }] }] },
  ],
  ...fields,
});
const parse = (value) => parseScenario(JSON.stringify(value));
void test("a scenario parses, and each call has its turn, step and model step", () => {
  const parsed = parse(scenario({ source: { project: "p", karst: "abc", model: "m" } }));
  assert.deepEqual(
    callsOf(parsed).map(({ turn, step, message, call }) => [call.id, turn, step, message]),
    [
      ["a", 1, 1, 1],
      ["b", 1, 2, 1],
      ["c", 1, 3, 2],
      ["d", 2, 1, 4],
    ],
  );
  assert.equal(stepsOf(parsed), 4);
});

void test("expect lists each check with its value", () => {
  const parsed = parse(
    scenario({
      expect: [
        { "no-journal": "KST_PREVIEW_BLOCKS_DATA_ACCESS" },
        "no-refused-write",
        { rendered: "shown" },
      ],
    }),
  );
  assert.deepEqual(expectsOf(parsed), [
    { check: "no-journal", value: "KST_PREVIEW_BLOCKS_DATA_ACCESS" },
    { check: "no-refused-write", value: null },
    { check: "rendered", value: "shown" },
  ]);
});

void test("a run compares each call with the codes Karst no longer defines marked retired", async () => {
  const recordedRead = {
    status: "read",
    codes: ["KST_READ_INSIDE_TEMPLATE_INSTANCE", "KST_TYPE_ERROR"],
  };
  const scenario = parseScenario(
    JSON.stringify({
      start: { starter: "empty" },
      turns: [
        {
          prompt: "p",
          messages: [
            {
              calls: [
                { id: "t1.s1", tool: "source_read", arguments: {}, recorded: recordedRead },
                { id: "t1.s2", tool: "update_plan", arguments: {} },
              ],
            },
            { text: "done" },
          ],
        },
      ],
    }),
  );
  const compared = await comparedScenario(scenario);
  const [read, plan] = compared.turns[0].messages[0].calls;
  assert.deepEqual(read.recorded, {
    ...recordedRead,
    retired: ["KST_READ_INSIDE_TEMPLATE_INSTANCE"],
  });
  assert.equal(plan.recorded, undefined);
  // The scenario itself is unchanged: the run writes it as it was.
  assert.equal(scenario.turns[0].messages[0].calls[0].recorded.retired, undefined);
  assert.deepEqual(compared.turns[0].messages[1], { text: "done" });
});
