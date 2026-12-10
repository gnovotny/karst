/**
 * The `agent` driver's call loop over a fake attachment: divergence without a stop, an attachment
 * that lacks a tool, unreplayable calls, unresolved references, the streamed form, and the node
 * reads. The service itself is run by hand (README.md).
 */
import assert from "node:assert/strict";
import test from "node:test";

import { parseScenario } from "../scenario.mjs";
import { deltasOf } from "../../../packages/project-service/src/replay-responses.ts";
import { isUnknownTool, readNodes, replayCalls } from "./agent.mjs";

const ROSTER = `b3:${"a1".repeat(16)}`;
const text = (value) => ({ type: "text", text: JSON.stringify(value) });
const answer = (structuredContent) => ({ content: [text(structuredContent)], structuredContent });
/** A terminal attachment's answer to a tool outside its grant, as a run on the source service printed it. */
const unknown = (name) => ({
  isError: true,
  content: [
    text({
      reason: "KST_TOOL_OUTSIDE_CONVERSATION_GRANT",
      fault: "user",
      repair: { id: "use-conversation-tools", params: { tool: name, preset: "standard" } },
      message: `unknown tool "${name}"`,
    }),
  ],
});

/** A fake attachment answering from `answers` by tool name, recording what it is sent. */
function fakeAgent(answers) {
  const sent = [];
  let invocation = 0;
  return {
    sent,
    invocation: () => `i${String(++invocation)}`,
    preview: (event, id, toolCallId) => sent.push({ preview: event, id, toolCallId }),
    call: async (tool, args, id) => {
      sent.push({ call: tool, args, ...(id === undefined ? {} : { id }) });
      const reply = answers[tool];
      return typeof reply === "function" ? reply(args) : reply;
    },
  };
}

const scenarioOf = (messages) =>
  parseScenario(
    JSON.stringify({ start: { starter: "empty" }, turns: [{ prompt: "p", messages }] }),
  );

const scenario = scenarioOf([
  {
    ms: 800,
    calls: [
      { id: "plan", tool: "update_plan", arguments: { plan: [] } },
      { id: "fixed", tool: "load_tools", fixedBytes: 177 },
      {
        id: "read",
        tool: "application_read",
        arguments: { node: "decl:a#A" },
        recorded: { codes: [] },
      },
    ],
  },
  {
    calls: [
      {
        id: "write",
        tool: "application_write",
        arguments: { target: { $result: "read", pointer: "/elements/0/address" } },
        recorded: { status: "saved", codes: [] },
      },
    ],
  },
  {
    calls: [
      {
        id: "again",
        tool: "application_write",
        arguments: { target: { $result: "write", pointer: "/address" } },
        recorded: { status: "saved", codes: [] },
      },
      { id: "guide", tool: "get_guidance", arguments: { topic: "x" } },
    ],
  },
  {},
]);

const replay = (agent, options = {}, over = scenario) => {
  const served = [];
  const written = new Map();
  return replayCalls({
    scenario: over,
    agent,
    served: async () => served.push(1),
    options: { stream: false, chunkBytes: 4, stopOnDivergence: false, ...options },
    writeText: async (id, value) => written.set(id, value),
  }).then((result) => ({ ...result, served, written }));
};

const answers = {
  update_plan: unknown("update_plan"),
  application_read: answer({ outcome: "read", elements: [{ address: "s:1" }], diagnostics: [] }),
  application_write: answer({ status: "drafted", diagnostics: [{ code: "KST_TYPE_ERROR" }] }),
  get_guidance: { isError: true, content: [{ type: "text", text: "boom" }] },
  source_edit: answer({ status: "saved", diagnostics: [] }),
  mystery: unknown("mystery"),
};

const brief = (rows) =>
  rows.map(({ id, sent, skipped, status, codes, differs }) => ({
    id,
    sent,
    ...(skipped === undefined ? {} : { skipped }),
    ...(status === undefined ? {} : { status, codes }),
    ...(differs === undefined ? {} : { differs }),
  }));

void test("a difference describing only the person's tab or navigation is noted, no divergence", async () => {
  // A terminal attachment has no question host, so its saves carry no `rendered`; the person's
  // navigation replaced the page the recorded observe ran on.
  const noted = scenarioOf([
    {
      calls: [
        {
          id: "edit",
          tool: "source_edit",
          arguments: { files: [] },
          recorded: { status: "saved", codes: [], rendered: { outcome: "shown" } },
        },
      ],
    },
    {
      calls: [
        {
          id: "observe",
          tool: "app_observe",
          arguments: {},
          recorded: { status: "ok", codes: ["ended:document-replaced"] },
        },
      ],
    },
    {},
  ]);
  const observed = { ...answers, app_observe: answer({ outcome: "ok", ended: "completed" }) };
  const { rows, stopped } = await replay(fakeAgent(observed), { stopOnDivergence: true }, noted);
  assert.equal(stopped, undefined);
  assert.deepEqual(
    rows.map(({ id, differs, note }) => ({ id, differs, note })),
    [
      { id: "edit", differs: undefined, note: "Rendered differently: shown → none" },
      {
        id: "observe",
        differs: undefined,
        note: "Ended differently: document-replaced → completed",
      },
    ],
  );
});

void test("a differing call marks a difference and the replay goes on", async () => {
  const agent = fakeAgent(answers);
  const { rows, measured, stopped, served, written } = await replay(agent);
  assert.equal(stopped, undefined);
  assert.deepEqual(brief(rows), [
    // The attachment lacks Pi's own tool: not a divergence.
    { id: "plan", sent: false, skipped: "not an attachment tool" },
    { id: "fixed", sent: false, skipped: "fixed bytes" },
    { id: "read", sent: true, status: "read", codes: [] },
    {
      id: "write",
      sent: true,
      status: "refused",
      codes: ["KST_TYPE_ERROR"],
      differs: ["status", "codes"],
    },
    // The refused write returned no address, so the reference finds nothing: not sent.
    {
      id: "again",
      sent: false,
      skipped: "call again: reference to write: /address names nothing in that result",
      differs: ["sent"],
    },
    // A tool error with no record is a row, not a divergence.
    { id: "guide", sent: true, status: "error", codes: [] },
  ]);
  assert.deepEqual(agent.sent.find((entry) => entry.call === "application_write").args, {
    target: "s:1",
  });
  assert.deepEqual(
    measured.map((blocks) => blocks?.length ?? null),
    [null, null, 1, 1, null, 1],
  );
  assert.equal(served.length, 3);
  assert.deepEqual([...written.keys()], ["read", "write", "guide"]);
  const read = rows[2];
  assert.ok(read.sentAt <= read.returnedAt && read.returnedAt <= read.servedAt);
  assert.deepEqual(read.recorded, { codes: [] });
});

void test("the person's app writes never run under this driver: each reads not reached", async () => {
  const app = [
    {
      after: "start",
      invocationId: "inv:1",
      callableId: "c",
      version: "v1",
      args: "[]",
      meaning: "Save",
      recorded: { terminalKind: "succeeded" },
    },
  ];
  const { rows } = await replay(fakeAgent(answers), {}, { ...scenario, app });
  assert.deepEqual(brief(rows).at(-1), {
    id: "app Save inv:1",
    sent: false,
    skipped: "not reached",
    differs: ["sent"],
  });
});

void test("--stop-on-divergence ends at the first differing call", async () => {
  const { rows, measured, stopped } = await replay(fakeAgent(answers), { stopOnDivergence: true });
  assert.equal(stopped, "write");
  assert.deepEqual(
    rows.map((row) => row.id),
    ["plan", "fixed", "read", "write"],
  );
  assert.equal(measured.length, 4);
});

void test("--stop-on-divergence ends at a reference that finds nothing", async () => {
  // A write that diverges on no recorded field, so the reference after it is the first divergence.
  const agent = fakeAgent({
    ...answers,
    application_write: answer({ status: "drafted", diagnostics: [{ code: "KST_TYPE_ERROR" }] }),
  });
  const quiet = scenarioOf([
    { calls: [{ id: "write", tool: "application_write", arguments: { target: "x" } }] },
    {
      calls: [
        {
          id: "again",
          tool: "application_write",
          arguments: { target: { $result: "write", pointer: "/address" } },
          recorded: { status: "saved" },
        },
        { id: "guide", tool: "get_guidance", arguments: { topic: "x" } },
      ],
    },
  ]);
  const { rows, stopped } = await replay(agent, { stopOnDivergence: true }, quiet);
  assert.equal(stopped, "again");
  assert.deepEqual(brief(rows).at(-1), {
    id: "again",
    sent: false,
    skipped: "call again: reference to write: /address names nothing in that result",
    differs: ["sent"],
  });
  assert.equal(
    agent.sent.some((entry) => entry.call === "get_guidance"),
    false,
  );
});

void test("a dropped call is not sent, and --until ends after its call", async () => {
  const agent = fakeAgent(answers);
  const dropped = await replay(agent, { dropped: new Set(["read"]), untilId: "write" });
  assert.equal(dropped.until, "write");
  assert.deepEqual(brief(dropped.rows), [
    { id: "plan", sent: false, skipped: "not an attachment tool" },
    { id: "fixed", sent: false, skipped: "fixed bytes" },
    { id: "read", sent: false, skipped: "dropped" },
    // Its reference names the dropped call's result: not sent, and it has a record.
    {
      id: "write",
      sent: false,
      skipped: "call write: reference to read: /elements/0/address names nothing in that result",
      differs: ["sent"],
    },
  ]);
  assert.equal(
    agent.sent.some((entry) => entry.call === "application_read"),
    false,
  );
  const sentUntil = await replay(fakeAgent(answers), { untilId: "read" });
  assert.equal(sentUntil.until, "read");
  assert.deepEqual(
    sentUntil.rows.map((row) => row.id),
    ["plan", "fixed", "read"],
  );
  assert.equal(sentUntil.served.length, 1);
  // A call the attachment refuses as one of Pi's own tools still ends the replay.
  const piTool = fakeAgent(answers);
  const atPlan = await replay(piTool, { untilId: "plan" });
  assert.equal(atPlan.until, "plan");
  assert.deepEqual(
    atPlan.rows.map((row) => row.id),
    ["plan"],
  );
  assert.deepEqual(
    piTool.sent.map((entry) => entry.call),
    ["update_plan"],
  );
});

void test("a tool the attachment lacks other than Pi's own, and an unreplayable call, diverge", async () => {
  const over = scenarioOf([
    { calls: [{ id: "odd", tool: "mystery", arguments: {} }] },
    {
      calls: [
        { id: "load", tool: "load_tools", arguments: { groups: ["data"] } },
        { id: "minted", tool: "application_write", arguments: { base: `${ROSTER}:src/a.tsx` } },
        { id: "read", tool: "application_read", arguments: { node: "decl:a#A" } },
      ],
    },
  ]);
  const agent = fakeAgent({ ...answers, load_tools: unknown("load_tools") });
  const { rows, measured } = await replay(agent, {}, over);
  assert.deepEqual(brief(rows), [
    { id: "odd", sent: false, skipped: "not an attachment tool", differs: ["sent"] },
    { id: "load", sent: false, skipped: "not an attachment tool" },
    {
      id: "minted",
      sent: false,
      skipped: "unreplayable: arguments.base",
      differs: ["sent"],
    },
    { id: "read", sent: true, status: "read", codes: [] },
  ]);
  assert.deepEqual(
    measured.map((blocks) => blocks?.length ?? null),
    [null, null, null, 1],
  );
  assert.equal(
    agent.sent.some((entry) => entry.call === "application_write"),
    false,
  );
  const stopped = await replay(fakeAgent(answers), { stopOnDivergence: true }, over);
  assert.equal(stopped.stopped, "odd");
});

void test("a streamed message sends every call's previews, then the calls in order", async () => {
  const edit = (id, path) => ({
    id,
    tool: "source_edit",
    arguments: { files: [{ path }] },
    recorded: { status: "saved", codes: [] },
  });
  const over = scenarioOf([
    {
      ms: 0,
      calls: [
        edit("a", "src/a.ts"),
        { id: "read", tool: "application_read", arguments: { node: "decl:a#A" } },
        edit("b", "src/b.ts"),
      ],
    },
  ]);
  const agent = fakeAgent(answers);
  const { rows } = await replay(agent, { stream: true, chunkBytes: 8 }, over);
  assert.equal(rows.filter((row) => row.differs !== undefined).length, 0);
  const events = agent.sent.map((entry) =>
    entry.call === undefined
      ? `${entry.toolCallId} ${entry.preview.phase}`
      : `${entry.call}${entry.id === undefined ? "" : ` ${entry.id}`}`,
  );
  const deltas = (call, path) =>
    deltasOf(JSON.stringify({ files: [{ path }] }), 8).map(() => `replay-${call} delta`);
  assert.deepEqual(events, [
    "replay-a start",
    ...deltas("a", "src/a.ts"),
    "replay-a arguments-end",
    "replay-b start",
    ...deltas("b", "src/b.ts"),
    "replay-b arguments-end",
    "source_edit i1",
    "replay-a settled",
    // A read is not streamed.
    "application_read",
    "source_edit i2",
    "replay-b settled",
  ]);
  const previews = agent.sent.filter((entry) => entry.toolCallId === "replay-a");
  assert.ok(previews.every((entry) => entry.id === "i1"));
  assert.equal(previews[0].preview.toolName, "source_edit");
  assert.equal(
    previews
      .filter((entry) => entry.preview.phase === "delta")
      .map((entry) => entry.preview.delta)
      .join(""),
    JSON.stringify({ files: [{ path: "src/a.ts" }] }),
  );
});

void test("a node's counts add up over its pages, and a failed read is null", async () => {
  const pages = {
    "decl:a#A": [
      {
        outcome: "read",
        elements: [1, 2],
        values: [1],
        locals: [],
        continuation: { cursor: "c1" },
      },
      { outcome: "read", elements: [3], values: [], locals: [1, 2] },
    ],
  };
  const agent = fakeAgent({
    application_read: (args) =>
      args.node === "decl:a#A"
        ? answer({ ...pages[args.node][args.cursor === "c1" ? 1 : 0], diagnostics: [] })
        : answer({ outcome: "refused", diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] }),
  });
  assert.deepEqual(await readNodes(agent, ["decl:a#A", "decl:b#B"]), {
    "decl:a#A": { elements: 3, values: 1, locals: 2 },
    "decl:b#B": null,
  });
  assert.deepEqual(
    agent.sent.map((entry) => entry.args),
    [{ node: "decl:a#A" }, { node: "decl:a#A", cursor: "c1" }, { node: "decl:b#B" }],
  );
});

void test("only an unknown-tool refusal reads as a tool the attachment lacks", () => {
  assert.equal(isUnknownTool(unknown("load_tools")), true);
  const uncoded = { reason: "unknown-tool", message: 'unknown tool "x"' };
  assert.equal(isUnknownTool({ isError: true, content: [text(uncoded)] }), true);
  assert.equal(isUnknownTool(answers.get_guidance), false);
  assert.equal(
    isUnknownTool({
      isError: true,
      content: [text({ reason: "KST_TOOL_INVOCATION_CONTEXT_INVALID" })],
    }),
    false,
  );
  assert.equal(isUnknownTool(answer({ reason: "unknown-tool" })), false);
});

void test("a photo call is answered with its recorded result, never sent; one with none diverges", async () => {
  const found = { revision: 1, outcome: "ok", photos: [{ id: "p1" }], diagnostics: [] };
  const photos = scenarioOf([
    {
      calls: [
        {
          id: "search",
          tool: "photo_search",
          arguments: { query: "bread", count: 1 },
          recorded: { status: "ok", codes: [] },
          result: found,
        },
        {
          id: "use",
          tool: "photo_use",
          arguments: { ids: ["p1"] },
          recorded: { status: "ok", codes: [] },
        },
      ],
    },
  ]);
  const agent = fakeAgent({});
  const { rows, written } = await replay(agent, {}, photos);
  assert.deepEqual(brief(rows), [
    { id: "search", sent: true, status: "ok", codes: [] },
    {
      id: "use",
      sent: false,
      skipped: "no recorded result: a replay searches no photos",
      differs: ["sent"],
    },
  ]);
  // The text Pi's replay path gives the model, `modelToolContentV1` of the result: its JSON with
  // sorted keys.
  assert.equal(
    written.get("search"),
    '{"diagnostics":[],"outcome":"ok","photos":[{"id":"p1"}],"revision":1}',
  );
  assert.deepEqual(agent.sent, []);
});
