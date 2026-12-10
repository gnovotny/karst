/**
 * Result bytes: the weighted totals, block kinds and node counts, the reference forms a measuring
 * scenario uses, and the committed scenarios. The replay itself starts a service and is run by hand
 * (README.md).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  blockKind,
  blocksOf,
  countsOf,
  groupOf,
  groupTable,
  kindLine,
  resultsOf,
} from "./bytes.mjs";
import { callsOf, parseScenario, stepsOf } from "./scenario.mjs";

/** Ten model steps: calls at steps 1, 4 and 9, then a step that calls nothing. */
const scenario = (calls = {}) => ({
  start: { starter: "empty" },
  turns: [
    {
      prompt: "p",
      messages: [
        { calls: calls[1] ?? [{ id: "a", tool: "get_guidance", arguments: { topic: "data" } }] },
        {},
        {},
        { calls: calls[4] ?? [{ id: "b", tool: "update_plan", fixedBytes: 26 }] },
        {},
        {},
        {},
        {},
        { calls: calls[9] ?? [{ id: "c", tool: "source_read", arguments: { selections: [] } }] },
        {},
      ],
    },
  ],
});
const parse = (value) => parseScenario(JSON.stringify(value));

void test("results weigh each result by the steps that read it, summed per group", () => {
  const blocks = [
    [{ bytes: 100 }],
    null,
    [{ bytes: 40 }, { bytes: 10, head: "src/a.tsx  1 lines" }],
  ];
  const results = resultsOf(parse(scenario()), blocks);
  // a: read by 9 later steps, 100 × (1 + 0.1 × 8); b: 6 steps, 26 × 1.5; c: 1 step, 50 × 1.
  assert.deepEqual(
    results.calls.map(({ id, bytes, weighted, group }) => ({ id, bytes, weighted, group })),
    [
      { id: "a", bytes: 100, weighted: 180, group: "guidance" },
      { id: "b", bytes: 26, weighted: 39, group: "other" },
      { id: "c", bytes: 50, weighted: 50, group: "source-read" },
    ],
  );
  assert.deepEqual(results.groups.guidance, { calls: 1, bytes: 100, weighted: 180 });
  assert.deepEqual(results.groups.other, { calls: 1, bytes: 26, weighted: 39 });
  assert.deepEqual(results.groups["source-read"], { calls: 1, bytes: 50, weighted: 50 });
  assert.deepEqual(results.groups["node-read"], { calls: 0, bytes: 0, weighted: 0 });
  assert.deepEqual(results.total, { calls: 3, bytes: 176, weighted: 269 });
  assert.match(groupTable(results), /^total +3 +176 +269\.0$/mu);
  // A run that stopped early counts the calls it reached; an unsent call with arguments counts 0.
  const stopped = resultsOf(parse(scenario()), [null]);
  assert.deepEqual(stopped.total, { calls: 1, bytes: 0, weighted: 0 });
});

void test("a tenth-weighted total stays exact", () => {
  const value = scenario({ 1: [], 4: [], 9: [] });
  value.turns[0].messages[7] = { calls: [{ id: "a", tool: "t", arguments: {} }] };
  // 3 bytes at step 8 of 10, read by 2 steps: 3 × 1.1 is 3.3, not 3.3000000000000003.
  assert.equal(resultsOf(parse(value), [[{ bytes: 3 }]]).total.weighted, 3.3);
});

void test("a call's group is its own, else its tool's, else other", () => {
  assert.equal(groupOf({ tool: "source_read" }), "source-read");
  assert.equal(groupOf({ tool: "get_guidance" }), "guidance");
  assert.equal(groupOf({ tool: "template_search" }), "template-search");
  assert.equal(groupOf({ tool: "template_read" }), "template-read");
  assert.equal(groupOf({ tool: "application_read" }), "other");
  assert.equal(groupOf({ tool: "application_read", group: "node-read" }), "node-read");
});

void test("a block counts UTF-8 bytes and keeps its kind and, but for the JSON, its first line", () => {
  assert.deepEqual(
    blocksOf([
      { type: "text", text: '{"a":"é"}' },
      { type: "text", text: "src/a.tsx  2 lines, showing 1-2\n     1\tx\n     2\ty" },
    ]),
    [
      { bytes: 10, kind: "json" },
      { bytes: 49, kind: "source-row", head: "src/a.tsx  2 lines, showing 1-2" },
    ],
  );
  assert.throws(() => blocksOf([{ type: "image", data: "" }]), /not text/u);
});

void test("a block's kind is read from its own text", () => {
  // The shapes today's results print (model-tool-text.ts), and the head line S2 prints instead.
  const add = "src/b.tsx  51 lines\n*** Add File: src/b.tsx\n+export {};";
  const cut =
    "src/c.tsx  103 lines, 7431 bytes, showing 1-67, continues\n*** Add File: src/c.tsx\n+x";
  const update = "src/app.tsx  24 lines, changed 7\n*** Update File: src/app.tsx\n@@\n-a\n+b";
  const row = "src/a.tsx  103 lines, showing 40-103\n    40\tconst a = 1;";
  assert.equal(blockKind('{"outcome":"read"}'), "json");
  assert.equal(blockKind(add), "module-add");
  assert.equal(blockKind(cut), "module-add");
  assert.equal(blockKind(update), "module-update");
  assert.equal(blockKind(row), "source-row");
  assert.equal(blockKind("src/b.tsx  51 lines, 2895 bytes, generated"), "module-head");
  assert.equal(blockKind("src/b.tsx  51 lines, 2895 bytes"), "module-head");
  assert.equal(blockKind("src/b.assembly.ts  1 line, 66 bytes, generated"), "module-head");
  assert.equal(blockKind("src/c.ts  1 line, showing 1-1\n1\tx"), "source-row");
  assert.equal(
    blockKind('Library templates; pass one as template {"library":"<name>"}:\nA: a'),
    "other",
  );
  assert.equal(blockKind("{not json"), "other");
  assert.equal(
    blockKind(`elements b3:${"0".repeat(32)}:src/routes/tasks/[id].tsx\n#Page:s5 main`),
    "site-list",
  );
  const calls = [{ blocks: blocksOf([{ type: "text", text: add }]) }, { sent: false }];
  assert.match(kindLine(calls), /module-add 1 \/ 55 B/u);
  assert.match(kindLine(calls), /^blocks: json 0 \/ 0 B/u);
});

void test("node counts come from a read's counts, else its three lists, else a throw", () => {
  const lists = { elements: [1, 2], values: [], locals: [1] };
  assert.deepEqual(countsOf(lists, "n"), {
    whole: false,
    counts: { elements: 2, values: 0, locals: 1 },
  });
  // After generated code S1 a plain read states counts and lists nothing.
  assert.deepEqual(countsOf({ counts: { elements: 13, values: 2, locals: 7 } }, "n"), {
    whole: true,
    counts: { elements: 13, values: 2, locals: 7 },
  });
  assert.throws(() => countsOf({ elements: [] }, "n"), /read of n has neither counts nor/u);
  assert.throws(() => countsOf({ counts: { elements: 1 } }, "n"), /neither counts nor/u);
});

void test("the committed scenarios parse with their steps and calls", () => {
  const read = (name) =>
    parseScenario(readFileSync(new URL(`scenarios/${name}.json`, import.meta.url), "utf8"));
  const tracker = read("task-tracker");
  assert.equal(stepsOf(tracker), 30);
  assert.equal(tracker.turns.length, 3);
  const calls = callsOf(tracker);
  assert.equal(calls.length, 35);
  assert.equal(calls.filter(({ call }) => "fixedBytes" in call).length, 10);
  for (const [name, steps, count] of [
    ["element-placement", 5, 4],
    ["crud-two-collections", 3, 2],
    ["charts", 3, 2],
  ]) {
    assert.equal(stepsOf(read(name)), steps, name);
    assert.equal(callsOf(read(name)).length, count, name);
  }
});
