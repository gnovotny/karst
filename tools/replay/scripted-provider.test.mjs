/**
 * The journey server's chat-title answer, and the replay core's answers (`replayResponder`, the
 * `helm` driver's provider through the product's replay route) to hand-built request bodies (no
 * Pi): requests answered in place, the items each message streams, unscripted requests and
 * references. The core's pure parts (pace, plan, placement), its holds and aborts are tested in
 * `packages/project-service/test/replay-responses.test.ts`; stop and `until` in `replay-route.test.ts`.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  CONTINUATION_HEADER,
  UNSCRIPTED_TEXT,
  deltasOf,
  replayResponder,
  unservable,
} from "../../packages/project-service/src/replay-responses.ts";
import { servedTurn } from "./drivers/helm.mjs";
import { parseScenario } from "./scenario.mjs";
import { startScriptedPiResponsesServer } from "./scripted-provider.mjs";

const ROSTER = `b3:${"a1".repeat(16)}`;
const PAGE = '\n\n<karst-page-context>\nRoute: "/"\n</karst-page-context>';

const scenario = parseScenario(
  JSON.stringify({
    start: { starter: "empty" },
    turns: [
      {
        prompt: "same prompt",
        messages: [
          {
            ms: 30,
            reasoning: "think first",
            text: "looking around",
            calls: [
              { id: "t1.s1", tool: "get_guidance", arguments: { topic: "data" } },
              {
                id: "t1.s2",
                tool: "source_read",
                arguments: { selections: [{ path: "src/a.ts" }] },
              },
            ],
          },
          {
            ms: 5,
            text: "a write on a minted base",
            calls: [
              { id: "t1.s3", tool: "application_write", arguments: { base: `${ROSTER}:src/a.ts` } },
            ],
          },
          { calls: [{ id: "t1.s4", tool: "source_edit", arguments: { files: [] } }] },
          { text: "done one" },
        ],
      },
      {
        prompt: "same prompt",
        messages: [
          { calls: [{ id: "t2.s1", tool: "source_read", arguments: { selections: [] } }] },
        ],
      },
    ],
  }),
);

const user = (text) => ({ role: "user", content: [{ type: "input_text", text }] });
const call = (callId, name) => ({
  type: "function_call",
  id: callId.replace("call_", "fc_"),
  call_id: callId,
  name,
  arguments: "{}",
});
const output = (callId) => ({ type: "function_call_output", call_id: callId, output: "{}" });
const assistant = (text) => ({
  type: "message",
  role: "assistant",
  content: [{ type: "output_text", text }],
});
const SYSTEM = { role: "system", content: "you are a model" };
const TURN1 = [
  SYSTEM,
  user(`same prompt${PAGE}`),
  call("call_t1_m1_c1", "get_guidance"),
  call("call_t1_m1_c2", "source_read"),
  output("call_t1_m1_c1"),
  output("call_t1_m1_c2"),
  call("call_t1_m3_c1", "source_edit"),
  output("call_t1_m3_c1"),
  assistant("done one"),
];

/** The core over `scenario`, its request log, and one request's events (`post`). */
function replayOf(scenario, control = {}) {
  const responder = replayResponder({ scenario });
  const log = [];
  return {
    plan: responder.plan,
    log,
    async post(input, model = "replay") {
      const events = [];
      const body = JSON.stringify({ model, stream: true, input });
      await responder.answer(body, (event) => events.push(event), control, log);
      return events;
    },
  };
}

const shape = (events) =>
  events.map((event) =>
    [event.type.replace("response.", ""), event.output_index, event.item?.type, event.item?.phase]
      .filter((part) => part !== undefined)
      .join(" "),
  );

/** The text the events' `output_text` deltas carry, joined. */
const textOf = (events) =>
  events
    .filter((event) => event.type === "response.output_text.delta")
    .map((event) => event.delta)
    .join("");

/** `count` of `line`: the shape of an item's deltas. */
const times = (count, line) => Array.from({ length: count }, () => line);

void test("requests are placed by their history and answered with the recorded message", async () => {
  const hooks = [];
  const server = replayOf(scenario, {
    callStart: async ({ call: started }) => hooks.push(`start ${started.id}`),
    argumentsDone: async ({ call: done, stream }) => {
      hooks.push(`done ${done.id}`);
      assert.equal(stream.argumentsDoneAt, undefined);
    },
  });

  // Turn 1's first message: reasoning, commentary, then two calls, each its own output index.
  const first = await server.post(TURN1.slice(0, 2));
  assert.deepEqual(shape(first), [
    "created",
    "output_item.added 0 reasoning",
    // Reasoning and text stream in deltas of the argument size (D14).
    ...times(deltasOf("think first", 4).length, "reasoning_summary_text.delta 0"),
    "output_item.done 0 reasoning",
    "output_item.added 1 message commentary",
    ...times(deltasOf("looking around", 4).length, "output_text.delta 1"),
    "output_item.done 1 message commentary",
    "output_item.added 2 function_call",
    ...deltasOf(JSON.stringify({ topic: "data" }), 4).map(() => "function_call_arguments.delta 2"),
    "function_call_arguments.done 2",
    "output_item.done 2 function_call",
    "output_item.added 3 function_call",
    ...deltasOf(JSON.stringify({ selections: [{ path: "src/a.ts" }] }), 4).map(
      () => "function_call_arguments.delta 3",
    ),
    "function_call_arguments.done 3",
    "output_item.done 3 function_call",
    "completed",
  ]);
  const calls = first.filter((event) => event.type === "response.output_item.done").slice(2);
  assert.deepEqual(
    calls.map(({ item }) => [item.id, item.call_id, item.name, item.arguments]),
    [
      ["fc_t1_m1_c1", "call_t1_m1_c1", "get_guidance", '{"topic":"data"}'],
      ["fc_t1_m1_c2", "call_t1_m1_c2", "source_read", '{"selections":[{"path":"src/a.ts"}]}'],
    ],
  );
  assert.equal(
    first
      .filter((event) => event.output_index === 3 && event.delta !== undefined)
      .map((event) => event.delta)
      .join(""),
    '{"selections":[{"path":"src/a.ts"}]}',
  );
  assert.equal(first.at(-1).response.output.length, 4);
  assert.deepEqual(hooks, ["start t1.s1", "done t1.s1", "start t1.s2", "done t1.s2"]);

  // A retry of the same place gets the same message and the same call ids.
  const again = await server.post(TURN1.slice(0, 2));
  assert.deepEqual(shape(again), shape(first));
  assert.equal(
    again.find((event) => event.item?.type === "function_call").item.call_id,
    "call_t1_m1_c1",
  );

  // Two outputs: the omitted write's message is skipped, so the edit comes next.
  const edit = await server.post(TURN1.slice(0, 6));
  assert.deepEqual(
    edit.filter((event) => event.type === "response.output_item.done").map(({ item }) => item.name),
    ["source_edit"],
  );
  // Three outputs: the final answer, as `final_answer`.
  const final = await server.post(TURN1.slice(0, 8));
  assert.deepEqual(shape(final), [
    "created",
    "output_item.added 0 message final_answer",
    ...times(deltasOf("done one", 4).length, "output_text.delta 0"),
    "output_item.done 0 message final_answer",
    "completed",
  ]);
  assert.equal(textOf(final), "done one");

  // An automatic continuation is not a prompt: answered with one line, not scripted.
  const continuation = [...TURN1, user(`${CONTINUATION_HEADER}\nKeep going.`)];
  const continued = await server.post(continuation);
  assert.equal(textOf(continued), UNSCRIPTED_TEXT);

  // The second prompt has the same text: it is turn 2 by count, after the continuation.
  const turn2 = [...continuation, assistant("ok"), user(`same prompt${PAGE}`)];
  const second = await server.post(turn2);
  assert.equal(
    second.find((event) => event.item?.type === "function_call").item.call_id,
    "call_t2_m1_c1",
  );
  // Turn 2 ends on a call: the request after it is past the end.
  const past = await server.post([
    ...turn2,
    call("call_t2_m1_c1", "source_read"),
    output("call_t2_m1_c1"),
  ]);
  assert.equal(textOf(past), UNSCRIPTED_TEXT);
  // A user item that holds no next prompt is foreign.
  await server.post([...turn2, user("more")]);
  // Outputs with ids this server did not issue are a mismatch, still placed and answered.
  const wrong = [
    SYSTEM,
    user("same prompt"),
    call("call_x", "get_guidance"),
    output("call_x"),
    output("call_y"),
  ];
  const mismatched = await server.post(wrong, "another-model");
  assert.equal(
    mismatched.filter((event) => event.type === "response.output_item.done")[0].item.name,
    "source_edit",
  );

  assert.deepEqual(
    server.log.map(({ kind, turn, position, message, retry }) => ({
      kind,
      turn,
      position,
      message,
      ...(retry ? { retry } : {}),
    })),
    [
      { kind: "scripted", turn: 1, position: 0, message: 1 },
      { kind: "scripted", turn: 1, position: 0, message: 1, retry: true },
      { kind: "scripted", turn: 1, position: 2, message: 3 },
      { kind: "scripted", turn: 1, position: 3, message: 4 },
      { kind: "continuation", turn: 1, position: undefined, message: undefined },
      { kind: "scripted", turn: 2, position: 0, message: 1 },
      { kind: "past-end", turn: 2, position: 1, message: undefined },
      { kind: "foreign", turn: 2, position: undefined, message: undefined },
      { kind: "scripted", turn: 1, position: 2, message: 3, retry: true },
    ],
  );
  assert.deepEqual(server.log.at(-1).mismatch, [
    'the outputs carry ["call_x","call_y"] where ["call_t1_m1_c1","call_t1_m1_c2"] were issued',
    'model "another-model" where "replay" is served',
  ]);
  assert.equal(server.log[0].mismatch, undefined);
  const [one, two] = server.log[0].calls;
  assert.deepEqual([one.id, two.id], ["t1.s1", "t1.s2"]);
  assert.ok(one.streamStartAt <= one.argumentsDoneAt && one.argumentsDoneAt <= two.streamStartAt);
  // The first message's 30 ms spread over its two calls' bytes.
  assert.ok(two.argumentsDoneAt - one.streamStartAt >= 25, "the stream took its message's ms");
  assert.equal(servedTurn(server.plan, server.log, 1), true);
  assert.equal(servedTurn(server.plan, server.log, 2), true);
  // A turn whose last message was stopped, aborted or never served is not served.
  const unserved = (row) => servedTurn(server.plan, [{ ...server.log[3], ...row }], 1);
  assert.equal(unserved({}), true);
  assert.equal(unserved({ stopped: true }), false);
  assert.equal(unserved({ aborted: true }), false);
  assert.equal(servedTurn(server.plan, server.log.slice(0, 3), 1), false);
});

void test("a $text reference takes its value from the earlier call's output in the request", async () => {
  const referring = parseScenario(
    JSON.stringify({
      start: { starter: "empty" },
      turns: [
        {
          prompt: "p",
          messages: [
            { calls: [{ id: "a", tool: "data_create", arguments: { collection: "contacts" } }] },
            {
              calls: [
                {
                  id: "b",
                  tool: "data_create",
                  arguments: {
                    collection: "deals",
                    data: [{ contactId: { $text: "a", match: '"ids":\\["[^"]*","([^"]*)"' } }],
                  },
                },
              ],
            },
          ],
        },
      ],
    }),
  );
  assert.deepEqual(unservable(referring), []);
  // The model's input carries a result's text, not its structuredContent; a call of the same
  // message has no output yet.
  const refused = parseScenario(
    JSON.stringify({
      start: { starter: "empty" },
      turns: [
        {
          prompt: "p",
          messages: [
            {
              calls: [
                { id: "a", tool: "data_create", arguments: { collection: "contacts" } },
                {
                  id: "b",
                  tool: "data_find",
                  arguments: { id: { $result: "a", pointer: "/ids/0" } },
                },
                { id: "c", tool: "data_find", arguments: { id: { $text: "a", match: "(x)" } } },
              ],
            },
          ],
        },
      ],
    }),
  );
  assert.deepEqual(unservable(refused), [
    { id: "b", reason: "a $result reference at arguments.id" },
    { id: "c", reason: "a $text reference at arguments.id to a call of the same message" },
  ]);
  assert.deepEqual(unservable(referring, new Set(["a"])), [
    { id: "b", reason: "a $text reference at arguments.data[0].contactId to a dropped call" },
  ]);

  const server = replayOf(referring);
  const created = {
    type: "function_call_output",
    call_id: "call_t1_m1_c1",
    output: '{"collection":"contacts","ids":["id-1","id-2"],"outcome":"created"}',
  };
  const served = await server.post([user("p"), call("call_t1_m1_c1", "data_create"), created]);
  assert.equal(
    served.find((event) => event.type === "response.output_item.done").item.arguments,
    '{"collection":"deals","data":[{"contactId":"id-2"}]}',
  );
  // An output the expression does not match: the request is answered unscripted, and logged.
  const missed = await server.post([
    user("p"),
    call("call_t1_m1_c1", "data_create"),
    { ...created, output: '{"outcome":"refused"}' },
  ]);
  assert.equal(textOf(missed), UNSCRIPTED_TEXT);
  assert.equal(server.log[1].kind, "unresolved");
  assert.match(server.log[1].error, /call b: reference to a: .* matches nothing in its text/u);
});

void test("a translated call is served with the minted value of the replay's own earlier result", async () => {
  const act = { snapshotId: "page_old", steps: [{ kind: "click", t: 2 }] };
  const turns = (translate) => [
    {
      prompt: "p",
      messages: [
        { calls: [{ id: "o", tool: "app_observe", arguments: {} }] },
        { calls: [{ id: "a", tool: "app_act", arguments: act, ...translate }] },
      ],
    },
  ];
  const translate = {
    translate: [{ path: "arguments.snapshotId", from: "o", at: "/page/snapshotId" }],
  };
  // Without its translation the call is left out as unreplayable; with it, it is served.
  const bare = replayOf(
    parseScenario(JSON.stringify({ start: { starter: "empty" }, turns: turns({}) })),
  );
  assert.deepEqual(bare.plan.omitted, [
    { id: "a", turn: 1, message: 2, paths: ["arguments.snapshotId"] },
  ]);
  const server = replayOf(
    parseScenario(JSON.stringify({ start: { starter: "empty" }, turns: turns(translate) })),
  );
  assert.deepEqual(server.plan.omitted, []);
  const observed = (output) => [
    user("p"),
    call("call_t1_m1_c1", "app_observe"),
    { type: "function_call_output", call_id: "call_t1_m1_c1", output },
  ];
  const argumentsOf = (events) =>
    JSON.parse(events.find((event) => event.type === "response.output_item.done").item.arguments);
  const served = await server.post(observed('{"outcome":"ok","page":{"snapshotId":"page_new"}}'));
  assert.deepEqual(argumentsOf(served), { ...act, snapshotId: "page_new" });
  assert.equal(server.log[0].untranslated, undefined);
  // A result without the path: the recorded value goes out, and the row names it.
  const missed = await server.post(observed('{"outcome":"refused"}'));
  assert.deepEqual(argumentsOf(missed), act);
  assert.deepEqual(server.log[1].untranslated, ["a arguments.snapshotId"]);
});

void test("a journey answers a chat-title request beside its plan, even while a plan request is open", async (t) => {
  const TITLE = { model: "cheap", systemPrompt: "Write a title.", title: "Mortgage calculator" };
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  let reached;
  const holding = new Promise((resolve) => {
    reached = resolve;
  });
  const server = await startScriptedPiResponsesServer(
    {
      model: "main",
      userPrompt: "build it",
      expectedToolNames: ["source_read"],
      finalAssistantText: "done",
      turns: [
        {
          call: { id: "fc_1", callId: "call_1", name: "source_read", arguments: {} },
          expectResult: () => undefined,
        },
      ],
      beforeArgumentsEnd: async () => {
        reached();
        await held;
      },
    },
    { chatTitle: TITLE },
  );
  t.after(() => server.close());
  const request = (model, input, tools) =>
    fetch(`${server.baseUrl}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, stream: true, input, ...(tools ? { tools } : {}) }),
    }).then((response) => response.text());
  const first = request(
    "main",
    [SYSTEM, user("build it")],
    [{ type: "function", name: "source_read" }],
  );
  await holding;
  // The title request arrives while the plan's first request is still streaming.
  const titled = await request("cheap", [
    { role: "developer", content: TITLE.systemPrompt },
    user("build it"),
  ]);
  assert.ok(titled.includes(`"delta":"${TITLE.title}"`), titled);
  release();
  assert.ok((await first).includes('"name":"source_read"'));
  assert.equal(server.titleRequests, 1);
  assert.equal(server.failure, undefined);
  // Another model with any other system message is still the plan's, and fails it.
  await request("cheap", [{ role: "system", content: "something else" }, user("x")]);
  assert.match(String(server.failure?.message), /Responses model "cheap" !== "main"/u);
  assert.equal(server.titleRequests, 1);
});

void test("a journey answers a plan request that also advertises the provider's hosted web search", async (t) => {
  // Under `agent.network: "full"` Pi's `openai` route appends `{type: "web_search"}`
  // (`pi-web-search.ts`); the plan never calls it, so the roster leaves it out.
  const server = await startScriptedPiResponsesServer({
    model: "main",
    userPrompt: "build it",
    expectedToolNames: ["source_read"],
    finalAssistantText: "done",
    turns: [
      {
        call: { id: "fc_1", callId: "call_1", name: "source_read", arguments: {} },
        expectResult: () => undefined,
      },
    ],
  });
  t.after(() => server.close());
  const answered = await fetch(`${server.baseUrl}/responses`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "main",
      stream: true,
      input: [SYSTEM, user("build it")],
      tools: [{ type: "function", name: "source_read" }, { type: "web_search" }],
    }),
  }).then((response) => response.text());
  assert.equal(server.failure, undefined);
  assert.ok(answered.includes('"name":"source_read"'), answered);
});
