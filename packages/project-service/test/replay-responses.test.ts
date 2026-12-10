/**
 * The replay core over hand-built Responses inputs (no Pi): the pace, the served plan, placement by
 * input history, text streamed at the reading rate and held by the control, and one answer read
 * through pi-ai's own Responses parser into the chat state's text part.
 */
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { initialHelmState, readPiOutputLine, reduceHelm, type HelmState } from "@karst/chat/state";
import { test } from "vitest";

import {
  TEXT_CHARS_PER_SECOND,
  checkScenario,
  deltasOf,
  paceOf,
  placeRequest,
  replayResponder,
  servePlan,
  unservable,
  type ReplayControl,
  type ReplayRequestRow,
  type ResponsesEvent,
  type Scenario,
} from "../src/replay-responses.js";

const parseScenario = (text: string) => checkScenario(JSON.parse(text));

const ROSTER = `b3:${"a1".repeat(16)}`;
const PAGE = '\n\n<karst-page-context>\nRoute: "/"\n</karst-page-context>';

const scenario = checkScenario({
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
            { id: "t1.s2", tool: "source_read", arguments: { selections: [{ path: "src/a.ts" }] } },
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
      messages: [{ calls: [{ id: "t2.s1", tool: "source_read", arguments: { selections: [] } }] }],
    },
  ],
});

const user = (text: string) => ({ role: "user", content: [{ type: "input_text", text }] });
const call = (callId: string, name: string) => ({
  type: "function_call",
  id: callId.replace("call_", "fc_"),
  call_id: callId,
  name,
  arguments: "{}",
});
const output = (callId: string) => ({
  type: "function_call_output",
  call_id: callId,
  output: "{}",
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
  { type: "message", role: "assistant", content: [{ type: "output_text", text: "done one" }] },
];

test("the pace spreads a message's ms over its argument bytes, or takes a fixed gap", () => {
  assert.deepEqual(deltasOf('{"a":"bcdef"}', 4), ['{"a', '":"', "bcd", 'ef"}']);
  assert.deepEqual(deltasOf("{}", 4), ["{}"]);
  // The message's calls hold 10 argument bytes (9 and 1): 800 ms over them is 80 ms per byte.
  assert.equal(paceOf(800, ['{"a":"b"}', "x"])("abcd"), 320);
  assert.equal(paceOf(800, ["0123456789"], 5)("abcd"), 5);
  // `speed` divides the recorded pace; an interval replaces it.
  assert.equal(paceOf(800, ['{"a":"b"}', "x"], undefined, 10)("abcd"), 32);
  assert.equal(paceOf(800, ["0123456789"], 5, 10)("abcd"), 5);
  assert.equal(paceOf(undefined, ["0123456789"])("abcd"), 0);
  assert.equal(paceOf(800, [])("abcd"), 0);
  // Bytes, not characters.
  assert.equal(paceOf(100, ["éé"])("é"), 50);
});

test("a delta never splits a surrogate pair; the deltas re-join and their waits sum to ms", () => {
  const text = JSON.stringify({ note: "a😀b😀😀c😀d" });
  for (const chunkBytes of [1, 2, 3, 4, 5, 7]) {
    const deltas = deltasOf(text, chunkBytes);
    assert.equal(deltas.join(""), text);
    for (const delta of deltas) assert.ok(!/\p{Cs}/u.test(delta), JSON.stringify(delta));
    const wait = paceOf(900, [text]);
    assert.ok(Math.abs(deltas.reduce((sum, delta) => sum + wait(delta), 0) - 900) < 1e-6);
  }
});

test("placement counts a user item as turn k's prompt only when it holds that prompt", () => {
  const plan = servePlan(scenario);
  const diagnostic = user("Generation diagnostic: KST_PREVIEW_BLOCKS_DATA_ACCESS in src/a.ts");
  // A foreign item before the prompt is not a prompt; the outputs count from the prompt item.
  assert.deepEqual(placeRequest(plan, [SYSTEM, diagnostic, ...TURN1.slice(1, 6)]), {
    kind: "scripted",
    message: 3,
    turn: 1,
    position: 2,
    foreign: 1,
  });
  // A foreign item last: the request answers it, which the scenario holds no message for.
  assert.deepEqual(placeRequest(plan, [...TURN1.slice(0, 6), diagnostic]), {
    kind: "foreign",
    turn: 1,
    foreign: 1,
  });
  // A second prompt that is not turn 2's.
  assert.deepEqual(placeRequest(plan, [...TURN1, user("more")]), {
    kind: "foreign",
    turn: 1,
    foreign: 1,
  });
  // A foreign item the model went on calling after: the turn's calls still count.
  assert.deepEqual(
    placeRequest(plan, [
      SYSTEM,
      user(`same prompt${PAGE}`),
      call("call_t1_m1_c1", "get_guidance"),
      output("call_t1_m1_c1"),
      diagnostic,
      call("call_t1_m1_c2", "source_read"),
      output("call_t1_m1_c2"),
    ]),
    { kind: "scripted", message: 3, turn: 1, position: 2, foreign: 1 },
  );
  assert.deepEqual(placeRequest(plan, [SYSTEM, diagnostic]), {
    kind: "unplaced",
    foreign: 1,
    mismatch: ["the input holds no prompt of the scenario"],
  });
});

test("a message whose calls are all unreplayable is not served, and positions stay counts", () => {
  const plan = servePlan(scenario);
  assert.deepEqual(plan.omitted, [{ id: "t1.s3", turn: 1, message: 2, paths: ["arguments.base"] }]);
  assert.deepEqual(
    plan.turns[0].messages.map(({ index, start, calls }) => ({
      index,
      start,
      calls: calls.map((entry) => entry.callId),
    })),
    [
      { index: 1, start: 0, calls: ["call_t1_m1_c1", "call_t1_m1_c2"] },
      { index: 3, start: 2, calls: ["call_t1_m3_c1"] },
      { index: 4, start: 3, calls: [] },
    ],
  );
  assert.deepEqual(unservable(scenario), []);
  const measuring = parseScenario(
    JSON.stringify({
      start: { starter: "empty" },
      turns: [
        {
          prompt: "p",
          messages: [
            {
              calls: [
                { id: "a", tool: "update_plan", fixedBytes: 26 },
                { id: "b", tool: "get_guidance", arguments: { topic: "x" } },
                {
                  id: "c",
                  tool: "application_write",
                  arguments: { target: { $result: "b", pointer: "/x" } },
                },
              ],
            },
          ],
        },
      ],
    }),
  );
  assert.deepEqual(unservable(measuring), [
    { id: "a", reason: "a fixedBytes call" },
    { id: "c", reason: "a $result reference at arguments.target" },
  ]);
});

/** A one-turn scenario whose only message is the final answer `text`. */
const answering = (text: string, reasoning?: string): Scenario =>
  checkScenario({
    start: { starter: "empty" },
    turns: [
      { prompt: "p", messages: [{ text, ...(reasoning === undefined ? {} : { reasoning }) }] },
    ],
  });
const request = (prompt = "p") =>
  JSON.stringify({ model: "replay", stream: true, input: [user(prompt)] });

/** One answer's events, each with the time it reached the sink. */
async function answerOf(
  replay: Scenario,
  control: ReplayControl = {},
): Promise<{ at: number; event: ResponsesEvent }[]> {
  const events: { at: number; event: ResponsesEvent }[] = [];
  const log: ReplayRequestRow[] = [];
  await replayResponder({ scenario: replay }).answer(
    request(),
    (event) => events.push({ at: Date.now(), event }),
    control,
    log,
  );
  return events;
}

const TEXT = "The page now lists each order with its total and its due date.";

test("text and reasoning stream in deltas at the reading rate, divided by the speed", async () => {
  const events = await answerOf(answering(TEXT, "Check the list first."));
  const deltas = events.filter(({ event }) => event.type === "response.output_text.delta");
  assert.deepEqual(
    deltas.map(({ event }) => event.delta),
    deltasOf(TEXT, 4),
  );
  assert.ok(deltas.length > 10);
  assert.equal(
    events.filter(({ event }) => event.type === "response.reasoning_summary_text.delta").length,
    deltasOf("Check the list first.", 4).length,
  );
  // Each delta waits its share of the text at the reading rate: the text arrives over time.
  const span = (deltas.at(-1)?.at ?? 0) - (deltas[0]?.at ?? 0);
  const rate = (TEXT.length - (deltasOf(TEXT, 4)[0]?.length ?? 0)) / TEXT_CHARS_PER_SECOND;
  assert.ok(span >= rate * 1000 * 0.9, `the text took ${String(span)} ms`);
  // The message's `ms` does not pace text; the speed does.
  const fast = await answerOf(answering(TEXT), { speed: 4 });
  const fastDeltas = fast.filter(({ event }) => event.type === "response.output_text.delta");
  assert.equal(fastDeltas.length, deltas.length);
  assert.ok((fastDeltas.at(-1)?.at ?? 0) - (fastDeltas[0]?.at ?? 0) >= (rate * 1000 * 0.9) / 4);
});

test("a control hold before a delta pauses the stream until it is released", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let deltas = 0;
  const control: ReplayControl = {
    speed: 100,
    beforeDelta: () => {
      deltas += 1;
      return deltas === 3 ? held : undefined;
    },
  };
  const events: ResponsesEvent[] = [];
  const answered = replayResponder({ scenario: answering(TEXT) }).answer(
    request(),
    (event) => events.push(event),
    control,
    [],
  );
  await new Promise((resolve) => setTimeout(resolve, 150));
  const sent = events.filter((event) => event.type === "response.output_text.delta").length;
  assert.equal(sent, 2, "the stream holds before its third delta");
  release();
  const row = await answered;
  assert.equal(row.kind, "scripted");
  assert.equal(
    events
      .filter((event) => event.type === "response.output_text.delta")
      .map((event) => event.delta)
      .join(""),
    TEXT,
  );
  assert.equal(events.at(-1)?.type, "response.completed");

  // A request `placed` holds paces its answer from the release, not from its arrival.
  const placedEvents = await answerOf(answering(TEXT), {
    placed: () => new Promise((resolve) => setTimeout(resolve, 400)),
  });
  const placedDeltas = placedEvents.filter(
    ({ event }) => event.type === "response.output_text.delta",
  );
  const placedSpan = (placedDeltas.at(-1)?.at ?? 0) - (placedDeltas[0]?.at ?? 0);
  const rate = (TEXT.length - (deltasOf(TEXT, 4)[0]?.length ?? 0)) / TEXT_CHARS_PER_SECOND;
  assert.ok(placedSpan >= rate * 1000 * 0.9, `the held answer took ${String(placedSpan)} ms`);
});

test("a client gone mid-answer leaves the row aborted and starts nothing more", async () => {
  // Mid-text: no item end, no completion, and the row reads aborted.
  const gone = new AbortController();
  const events: ResponsesEvent[] = [];
  const row = await replayResponder({ scenario: answering(TEXT) }).answer(
    request(),
    (event) => {
      events.push(event);
      if (events.filter((each) => each.type === "response.output_text.delta").length === 3)
        gone.abort();
    },
    { speed: 100 },
    [],
    gone.signal,
  );
  assert.equal(row.aborted, true);
  assert.equal(events.filter((event) => event.type === "response.output_text.delta").length, 3);
  assert.ok(!events.some((event) => event.type === "response.output_item.done"));
  assert.ok(!events.some((event) => event.type === "response.completed"));

  // Between calls: the next call's `callStart` never runs.
  const twoCalls = checkScenario({
    start: { starter: "empty" },
    turns: [
      {
        prompt: "p",
        messages: [
          {
            calls: [
              { id: "a", tool: "source_read", arguments: {} },
              { id: "b", tool: "source_read", arguments: {} },
            ],
          },
        ],
      },
    ],
  });
  const between = new AbortController();
  const started: string[] = [];
  const calling = await replayResponder({ scenario: twoCalls }).answer(
    request(),
    () => undefined,
    {
      callStart: ({ call: served }) => {
        started.push(served.id);
      },
      argumentsDone: () => between.abort(),
    },
    [],
    between.signal,
  );
  assert.deepEqual(started, ["a"]);
  assert.equal(calling.aborted, true);

  // Mid-text before a call: the call's `callStart` never runs and no call item is sent.
  const textThenCall = checkScenario({
    start: { starter: "empty" },
    turns: [
      {
        prompt: "p",
        messages: [{ text: TEXT, calls: [{ id: "a", tool: "source_read", arguments: {} }] }],
      },
    ],
  });
  const midText = new AbortController();
  const textEvents: ResponsesEvent[] = [];
  const opened: string[] = [];
  const texting = await replayResponder({ scenario: textThenCall }).answer(
    request(),
    (event) => {
      textEvents.push(event);
      if (textEvents.filter((each) => each.type === "response.output_text.delta").length === 3)
        midText.abort();
    },
    { speed: 100, callStart: ({ call: served }) => void opened.push(served.id) },
    [],
    midText.signal,
  );
  assert.equal(texting.aborted, true);
  assert.deepEqual(opened, []);
  assert.ok(
    !textEvents.some(
      (event) =>
        (event.item as { type?: string } | undefined)?.type === "function_call" ||
        event.type === "response.function_call_arguments.delta",
    ),
  );
});

// pi-ai is Pi's own dependency, not the service's.
const PI_AI = join(
  dirname(
    realpathSync(
      join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), ".."),
    ),
  ),
  "pi-ai/dist",
);

interface PiAiEvent {
  readonly type: string;
  readonly partial?: Record<string, unknown> & { readonly usage?: unknown };
  readonly message?: Record<string, unknown>;
  readonly error?: { readonly errorMessage?: string };
}

test("an answer read through pi-ai streams the chat state's text part in several updates", async () => {
  const replay = replayResponder({ scenario: answering(TEXT) });
  const log: ReplayRequestRow[] = [];
  // The transport every host gives the core: the request body in, the events as SSE out.
  const server = createServer((incoming, response) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      void replay
        .answer(
          Buffer.concat(chunks).toString("utf8"),
          (event) => response.write(`data: ${JSON.stringify(event)}\n\n`),
          { speed: 10 },
          log,
        )
        .then(() => response.end("data: [DONE]\n\n"));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const { streamSimple } = (await import(
      pathToFileURL(join(PI_AI, "api", "openai-responses.js")).href
    )) as {
      streamSimple(model: unknown, context: unknown, options: unknown): AsyncIterable<PiAiEvent>;
    };
    // The `helm` driver's `karst-replay` model entry.
    const model = {
      id: "replay",
      name: "replayed scenario",
      api: "openai-responses",
      provider: "karst-replay",
      baseUrl: `http://127.0.0.1:${String(port)}/v1`,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 16384,
      compat: {
        supportsDeveloperRole: false,
        supportsReasoningEffort: true,
        supportsOpenAIGrammarTools: false,
        supportsStore: false,
        supportsStrictMode: false,
      },
    };
    // Each pi-ai event as Pi's RPC mode writes it (`pi-rpc-mode.js`, `toJsonEvent`), read by the
    // chat state's own line reader and reducer, as the service and the panel apply it.
    let state: HelmState = initialHelmState;
    const apply = (record: unknown) => {
      const { input } = readPiOutputLine(JSON.stringify(record));
      if (input !== null) state = reduceHelm(state, input);
    };
    const texts: string[] = [];
    for await (const event of streamSimple(
      model,
      { messages: [{ role: "user", content: "p", timestamp: 1 }] },
      { apiKey: "replay-loopback" },
    )) {
      if (event.type === "error") assert.fail(event.error?.errorMessage ?? "pi-ai error");
      if (event.type === "start") apply({ type: "message_start", message: event.partial });
      if (event.type === "done") {
        apply({ type: "message_end", message: event.message });
        continue;
      }
      const { partial, ...delta } = event;
      apply({ type: "message_update", usage: partial?.usage, assistantMessageEvent: delta });
      const last = state.messages.at(-1);
      const part =
        last?.role === "assistant" ? last.parts.find((each) => each.kind === "text") : undefined;
      if (part?.kind === "text" && part.text !== texts.at(-1)) texts.push(part.text);
    }
    assert.deepEqual(state.notices, [], "every record decoded and matched");
    assert.equal(log[0]?.kind, "scripted");
    // The text part grew delta by delta, then ended whole.
    assert.ok(texts.length >= deltasOf(TEXT, 4).length, `${String(texts.length)} text updates`);
    assert.equal(texts.at(-1), TEXT);
    const last = state.messages.at(-1);
    assert.equal(last?.role, "assistant");
  } finally {
    server.close();
  }
});
