/**
 * The helm driver's report over what a run leaves, with no Pi and no Chrome: the rows from a
 * provider log, page stream rows, page requests and a replay project (`fixture-project.mjs`), the
 * delivery times and the model tripwire.
 */
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { CONVERSATION_FILE, fixtureProject } from "../fixture-project.mjs";
import { readConversation } from "../finished-run.mjs";
import { parseScenario } from "../scenario.mjs";
import { servePlan } from "../../../packages/project-service/src/replay-responses.ts";
import {
  LOOPBACK_MODEL,
  buildRows,
  deliveryBody,
  offMachineModels,
  pageDelivery,
} from "./helm-report.mjs";
import { placesOf } from "./helm.mjs";

/** 2026-01-01T10:00:00Z: the fixture journal's rows fall around it. */
const T = Date.parse("2026-01-01T10:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();

const scenarioOf = (firstRecorded = { status: "served" }, first = {}) =>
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
                  ...first,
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

/**
 * A replay conversation: the prompt, then t1.s1 (`first`'s tool and result, a guidance read by
 * default) and t1.s2 answered; t1.s3 never ran.
 */
function replayProject({
  model = LOOPBACK_MODEL,
  first = { name: "get_guidance", structured: { outcome: "served" } },
} = {}) {
  const project = fixtureProject();
  const [provider, modelId] = model.split("/");
  const assistant = (id, at, callId, name) => ({
    type: "message",
    id,
    timestamp: iso(at),
    message: {
      role: "assistant",
      content: [{ type: "toolCall", id: `${callId}|${callId.replace("call_", "fc_")}`, name }],
      provider,
      model: modelId,
      stopReason: "toolUse",
      timestamp: at,
    },
  });
  const result = (id, at, callId, name, structured, text) => ({
    type: "message",
    id,
    timestamp: iso(at),
    message: {
      role: "toolResult",
      toolCallId: `${callId}|${callId.replace("call_", "fc_")}`,
      toolName: name,
      content: [{ type: "text", text }],
      details: { result: { structuredContent: structured } },
      isError: false,
      timestamp: at,
    },
  });
  const entries = [
    { type: "session", version: 3, timestamp: iso(T), cwd: project, id: "s" },
    {
      type: "model_change",
      id: "m",
      timestamp: iso(T),
      provider: "karst-replay",
      modelId: "replay",
    },
    {
      type: "message",
      id: "u",
      timestamp: iso(T),
      message: { role: "user", timestamp: T, content: [{ type: "text", text: "build it" }] },
    },
    assistant("a1", T + 400, "call_t1_m1_c1", first.name),
    result("r1", T + 1100, "call_t1_m1_c1", first.name, first.structured, "guidance"),
    assistant("a2", T + 1400, "call_t1_m2_c1", "source_edit"),
    result(
      "r2",
      T + 10_000,
      "call_t1_m2_c1",
      "source_edit",
      {
        status: "saved",
        diagnostics: [],
        rendered: { outcome: "shown" },
        savedBasis: {
          snapshot: { accepted: { acceptedRecordId: "rec-1" }, head: { projectId: "head-1" } },
        },
      },
      "saved",
    ),
  ];
  // No parent ids: the file reads in order.
  writeFileSync(
    join(project, ".karst", "state", "conversations", CONVERSATION_FILE),
    entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
  );
  return project;
}

const CURSOR = { epoch: 1, seq: 4 };

/** What the page and the provider saw; `third` is t1.s3's stream row. */
function observed(scenario, third = { aborted: true }) {
  return {
    scenario,
    places: placesOf(scenario),
    provider: {
      plan: servePlan(scenario),
      log: [
        {
          number: 1,
          at: T + 5,
          kind: "scripted",
          turn: 1,
          position: 0,
          message: 1,
          cpu: 100,
          calls: [
            {
              id: "t1.s1",
              callId: "call_t1_m1_c1",
              streamStartAt: T + 300,
              argumentsDoneAt: T + 380,
            },
          ],
        },
        {
          number: 2,
          at: T + 1150,
          kind: "scripted",
          turn: 1,
          position: 1,
          message: 2,
          cpu: 150,
          calls: [
            {
              id: "t1.s2",
              callId: "call_t1_m2_c1",
              streamStartAt: T + 1200,
              argumentsDoneAt: T + 1380,
            },
          ],
        },
        {
          number: 3,
          at: T + 10_100,
          kind: "scripted",
          turn: 1,
          position: 2,
          message: 3,
          cpu: 300,
          ...(third.aborted ? { aborted: true } : {}),
          calls: [{ id: "t1.s3", callId: "call_t1_m3_c1", streamStartAt: T + 10_200, ...third }],
        },
      ],
    },
    frames: [{ kind: "history", record: "rec-1", cursor: CURSOR, atMs: T + 9_950.4 }],
    requests: [
      {
        method: "POST",
        path: "/_server/x?a=1",
        atMs: T + 3000,
        status: 400,
        codes: ["KST_PREVIEW_BLOCKS_DATA_ACCESS"],
      },
      {
        method: "POST",
        path: "/__karst/project/client-state",
        atMs: T + 9_970,
        body: { kind: "installed", cursor: CURSOR, projectId: "head-1" },
      },
      {
        method: "POST",
        path: "/__karst/project/render-report",
        atMs: T + 9_990,
        body: { cursor: CURSOR },
      },
    ],
    consoleLines: [
      { atMs: T + 2_500, type: "error", text: "boom" },
      { atMs: T + 2_600, type: "log", text: "fine" },
      { atMs: T + 10_500, type: "pageerror", text: "late" },
    ],
    turns: [
      {
        turn: 1,
        prompt: "build it",
        sentAt: T,
        load: 0.5,
        cpuAtStart: 50,
        settledAt: T + 11_000,
        cpuAtEnd: 400,
        complete: false,
        continuations: 0,
      },
    ],
    finalCpu: 500,
  };
}

void test("rows join the provider's streams, the conversation's results and the page's delivery", (t) => {
  const project = replayProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const built = buildRows({ ...observed(scenarioOf()), project });
  const [first, save, third] = built.rows;
  assert.deepEqual(
    { ...first, journal: first.journal.total },
    {
      id: "t1.s1",
      turn: 1,
      step: 1,
      message: 1,
      tool: "get_guidance",
      sent: true,
      sentAt: T + 300,
      argumentsDoneAt: T + 380,
      returnedAt: T + 1100,
      status: "served",
      codes: [],
      recorded: { status: "served" },
      journal: 0,
      console: { errors: 0 },
      cpuMs: 50,
    },
  );
  assert.deepEqual(
    {
      servedAt: save.servedAt,
      installedAt: save.installedAt,
      reportedAt: save.reportedAt,
      status: save.status,
      differs: save.differs,
      console: save.console,
      cpuMs: save.cpuMs,
    },
    {
      servedAt: T + 9_950,
      installedAt: T + 9_970,
      reportedAt: T + 9_990,
      status: "saved",
      differs: undefined,
      console: { errors: 1, first: "boom" },
      cpuMs: 150,
    },
  );
  // The fixture journal's KST_PREVIEW_BLOCKS_DATA_ACCESS row at 10:00:09 falls in the save's window.
  assert.deepEqual(save.journal.codes.KST_PREVIEW_BLOCKS_DATA_ACCESS?.total, 1);
  // An aborted stream delivered nothing: the call was not reached, which the record did reach.
  assert.deepEqual(third, {
    id: "t1.s3",
    turn: 1,
    step: 3,
    message: 3,
    tool: "source_read",
    sent: false,
    skipped: "not reached",
    recorded: { status: "read" },
    differs: ["sent"],
  });
  // Each result's text blocks, measured; none for the call not reached.
  assert.deepEqual(
    built.measured.map((blocks) => blocks?.map((block) => block.bytes) ?? null),
    [[8], [5], null],
  );
  assert.equal(built.texts.get("t1.s1"), "guidance");
  assert.deepEqual(built.console, { errors: 2, outsideCalls: 1 });
  assert.equal(built.turns[0].serverFailures, 1);
  assert.deepEqual(built.server, {
    codes: { KST_PREVIEW_BLOCKS_DATA_ACCESS: { "/_server/x": 1 } },
  });
  assert.equal(built.turns[0].unscripted, 0);
  assert.deepEqual(
    built.provider.aborted.map((row) => row.number),
    [3],
  );
  assert.deepEqual(built.offMachine, []);
});

void test("a stream with no result is a divergence, unless the run failed: then it was not reached", (t) => {
  const project = replayProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const streamed = observed(scenarioOf(), { argumentsDoneAt: T + 10_300 });
  const going = buildRows({ ...streamed, project }).rows[2];
  assert.equal(going.sent, true);
  assert.deepEqual(going.differs, ["result"]);

  const failed = buildRows({ ...streamed, project, error: "timed out waiting for turn 1" });
  // Its arguments streamed: sent, with no result, and no divergence.
  assert.deepEqual(failed.rows[2], {
    id: "t1.s3",
    turn: 1,
    step: 3,
    message: 3,
    tool: "source_read",
    sent: true,
    sentAt: T + 10_200,
    argumentsDoneAt: T + 10_300,
    skipped: "not reached",
    recorded: { status: "read" },
  });
  // The calls before the failure keep what they had.
  assert.equal(failed.rows[1].status, "saved");
  // An aborted stream in a failed run: not sent, not reached, no divergence.
  const aborted = buildRows({ ...observed(scenarioOf()), project, error: "Pi exited" });
  assert.equal(aborted.rows[2].differs, undefined);
  assert.equal(aborted.rows[2].sent, false);
});

void test("an answered ask_questions result differs when its answers are not the recorded ones", (t) => {
  const blue = [{ question: "Which colour?", selected: ["Blue"], custom: "" }];
  const asking = scenarioOf(
    { status: "answered" },
    {
      tool: "ask_questions",
      arguments: { questions: [{ question: "Which colour?", options: [{ label: "Blue" }] }] },
      answer: { answers: blue },
    },
  );
  const differs = (answers) => {
    const project = replayProject({
      first: { name: "ask_questions", structured: { status: "answered", answers } },
    });
    t.after(() => rmSync(project, { recursive: true, force: true }));
    return buildRows({ ...observed(asking), project }).rows[0].differs;
  };
  assert.equal(differs(blue), undefined);
  assert.deepEqual(differs([{ ...blue[0], selected: ["Red"] }]), ["answers"]);
});

void test("a difference describing only the tab or navigation is noted on its row, never a divergence", (t) => {
  const row = (tool, recorded, structured) => {
    const project = replayProject({ first: { name: tool, structured } });
    t.after(() => rmSync(project, { recursive: true, force: true }));
    const scenario = scenarioOf(recorded, {
      tool,
      arguments: tool === "source_edit" ? { files: [] } : {},
    });
    const [first] = buildRows({ ...observed(scenario), project }).rows;
    return { differs: first.differs, note: first.note };
  };
  const shown = { status: "saved", codes: [], rendered: { outcome: "shown" } };
  assert.deepEqual(
    row("source_edit", shown, { status: "saved", rendered: { outcome: "not-shown" } }),
    { differs: undefined, note: "Rendered differently: shown → not-shown" },
  );
  // Refused too: a divergence on status and codes; the note stays.
  assert.deepEqual(
    row("source_edit", shown, {
      status: "drafted",
      diagnostics: [{ code: "KST_X" }],
      rendered: { outcome: "not-shown" },
    }),
    { differs: ["status", "codes"], note: "Rendered differently: shown → not-shown" },
  );
  // The person's navigation replaced the page the recorded observe ran on.
  const replaced = { status: "ok", codes: ["ended:document-replaced"] };
  assert.deepEqual(row("app_observe", replaced, { outcome: "ok", ended: "completed" }), {
    differs: undefined,
    note: "Ended differently: document-replaced → completed",
  });
  // A step that ran otherwise is a divergence on codes.
  assert.deepEqual(
    row(
      "app_act",
      { status: "ok", codes: ["step-1:target-covered"] },
      { outcome: "ok", ended: "completed", steps: [{ outcome: "ok" }] },
    ),
    { differs: ["codes"], note: undefined },
  );
});

void test("a stopped run ends its rows at the call it stopped at", (t) => {
  const project = replayProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const built = buildRows({ ...observed(scenarioOf()), project, stoppedAt: "t1.s2" });
  assert.deepEqual(
    built.rows.map((row) => row.id),
    ["t1.s1", "t1.s2"],
  );
  assert.equal(built.measured.length, 2);
  const dropped = buildRows({
    ...observed(scenarioOf()),
    project,
    dropped: new Set(["t1.s3"]),
  }).rows[2];
  assert.deepEqual(
    { sent: dropped.sent, skipped: dropped.skipped, differs: dropped.differs },
    { sent: false, skipped: "dropped", differs: undefined },
  );
});

void test("the person's app writes stand at their places; a refused or different one differs, one never run was not reached", (t) => {
  const project = replayProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const write = (after, n, recorded = { terminalKind: "succeeded" }) => ({
    after,
    invocationId: `inv:${String(n)}`,
    callableId: "app/deals.tsx#save",
    version: "v1",
    args: "karst.server-operation.v1/tuple\n[]",
    meaning: `save ${String(n)}`,
    recorded,
  });
  const scenario = parseScenario(
    JSON.stringify({
      ...scenarioOf(),
      app: [
        write("t1", 1),
        write("t1.s1", 2),
        write("t1.s1", 3, { terminalKind: "rejected", code: "KST_REFERENCE_CONSTRAINT_VIOLATED" }),
        write("t1.s3", 4),
      ],
    }),
  );
  const ran = (n, outcome, divergence) => ({
    app: `save ${String(n)}`,
    after: scenario.app[n - 1].after,
    invocationId: `inv:${String(n)}`,
    at: T + n,
    recorded: scenario.app[n - 1].recorded,
    outcome,
    ...(divergence ? { divergence: true } : {}),
  });
  const built = buildRows({
    ...observed(scenario),
    project,
    apps: [
      ran(1, { terminalKind: "succeeded" }),
      ran(2, { refused: "KST_SERVER_OPERATION_IDENTITY_REFUSED" }, true),
      ran(3, { terminalKind: "rejected", code: "KST_REFERENCE_CONSTRAINT_VIOLATED" }),
    ],
  });
  assert.deepEqual(
    built.rows.map((row) => row.id),
    [
      "app save 1 inv:1",
      "t1.s1",
      "app save 2 inv:2",
      "app save 3 inv:3",
      "t1.s2",
      "t1.s3",
      "app save 4 inv:4",
    ],
  );
  // The measures stay the calls', in scenario order: the report joins them by call id.
  assert.equal(built.measured.length, 3);
  const apps = built.rows.filter((row) => row.tool === "app");
  assert.deepEqual(
    apps.map(({ status, codes, differs, skipped }) => ({ status, codes, differs, skipped })),
    [
      { status: "succeeded", codes: [], differs: undefined, skipped: undefined },
      {
        status: "refused",
        codes: ["KST_SERVER_OPERATION_IDENTITY_REFUSED"],
        differs: ["app"],
        skipped: undefined,
      },
      {
        status: "rejected",
        codes: ["KST_REFERENCE_CONSTRAINT_VIOLATED"],
        differs: undefined,
        skipped: undefined,
      },
      { status: undefined, codes: undefined, differs: ["sent"], skipped: "not reached" },
    ],
  );
  assert.deepEqual(apps[2].recorded, {
    status: "rejected",
    codes: ["KST_REFERENCE_CONSTRAINT_VIOLATED"],
  });
  // Stopped at t1.s1, the writes that ran after it stay.
  const stopped = buildRows({
    ...observed(scenario),
    project,
    apps: [ran(1, { terminalKind: "succeeded" }), ran(2, { terminalKind: "succeeded" })],
    stoppedAt: "t1.s1",
  });
  assert.deepEqual(
    stopped.rows.map((row) => row.id),
    ["app save 1 inv:1", "t1.s1", "app save 2 inv:2"],
  );
});

void test("the tripwire names every model but the loopback one", (t) => {
  const replay = replayProject();
  const other = replayProject({ model: "openai/gpt-x" });
  t.after(() => {
    rmSync(replay, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  });
  assert.deepEqual(offMachineModels(readConversation(replay)), []);
  assert.deepEqual(offMachineModels(readConversation(other)), ["openai/gpt-x"]);
  assert.deepEqual(buildRows({ ...observed(scenarioOf()), project: other }).offMachine, [
    "openai/gpt-x",
  ]);
  assert.deepEqual(offMachineModels(undefined), []);
});

void test("delivery times: the served status, the install's report, the render report of its cursor", () => {
  assert.deepEqual(pageDelivery(undefined, [], [], []), {});
  const saved = { record: "rec-1", head: "head-1" };
  const frames = [
    { kind: "history", record: "rec-0", cursor: { epoch: 1, seq: 3 }, atMs: 5 },
    { kind: "history", record: "rec-1", cursor: CURSOR, atMs: 10.6 },
  ];
  const render = [
    { atMs: 15, body: { cursor: { epoch: 1, seq: 3 } } },
    { atMs: 30, body: { cursor: CURSOR } },
  ];
  // No install reported: the render report follows the served status's cursor.
  assert.deepEqual(pageDelivery(saved, frames, [], render), { servedAt: 11, reportedAt: 30 });
  const states = [
    { atMs: 12, body: { kind: "installing", cursor: CURSOR, projectId: "head-1" } },
    { atMs: 20, body: { kind: "active", cursor: CURSOR, projectId: "head-1" } },
  ];
  assert.deepEqual(pageDelivery(saved, frames, states, render), {
    servedAt: 11,
    installedAt: 20,
    reportedAt: 30,
  });
  // The whole body is read, however long, and only the fields the times read are kept.
  const body = JSON.stringify({
    kind: "installed",
    cursor: CURSOR,
    projectId: "head-1",
    state: { pages: "x".repeat(10_000) },
  });
  assert.deepEqual(deliveryBody(body), { kind: "installed", cursor: CURSOR, projectId: "head-1" });
  assert.equal(deliveryBody(body.slice(0, 4000)), undefined);
  assert.equal(deliveryBody("null"), undefined);
});

void test("a continuation turn pairs with the continuation the service sent, by its place", (t) => {
  const project = fixtureProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const note = "Automatic continuation; the person did not write this message. Go on.";
  const details = { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 };
  const scenario = parseScenario(
    JSON.stringify({
      start: { starter: "empty" },
      turns: [
        { prompt: "build it", messages: [{ text: "Started." }] },
        { kind: "continuation", prompt: note, details, messages: [{ text: "Done." }] },
      ],
    }),
  );
  const said = (id, at, text) => ({
    type: "message",
    id,
    timestamp: iso(at),
    message: {
      role: "assistant",
      content: [{ type: "text", text }],
      provider: "karst-replay",
      model: "replay",
      stopReason: "stop",
      timestamp: at,
    },
  });
  const turnEnd = (id, at) => ({
    type: "custom_message",
    id,
    timestamp: iso(at),
    customType: "karst-turn-end",
    content: [],
    display: false,
    details: { v: 2, runStartedAt: 0, ends: [] },
  });
  const entries = [
    { type: "session", version: 3, timestamp: iso(T), cwd: project, id: "s" },
    {
      type: "message",
      id: "u",
      timestamp: iso(T),
      message: { role: "user", timestamp: T, content: [{ type: "text", text: "build it" }] },
    },
    said("a1", T + 1_000, "Started."),
    turnEnd("e1", T + 1_100),
    {
      type: "custom_message",
      id: "k",
      timestamp: iso(T + 1_200),
      customType: "karst-continuation",
      content: note,
      display: true,
      details,
    },
    said("a2", T + 2_000, "Done."),
    turnEnd("e2", T + 2_100),
  ];
  writeFileSync(
    join(project, ".karst", "state", "conversations", CONVERSATION_FILE),
    entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
  );
  const row = (number, turn, at) => ({
    number,
    at,
    kind: "scripted",
    turn,
    position: 0,
    message: 1,
    finishedAt: at + 500,
    calls: [],
  });
  const built = buildRows({
    ...observed(scenario),
    project,
    provider: { plan: servePlan(scenario), log: [row(1, 1, T + 5), row(2, 2, T + 1_205)] },
    turns: [
      {
        turn: 1,
        prompt: "build it",
        sentAt: T,
        load: 0.5,
        cpuAtStart: 50,
        settledAt: T + 2_200,
        cpuAtEnd: 400,
        continuations: 1,
      },
    ],
  });
  assert.deepEqual(
    built.turns.map(({ journal: _journal, ...turn }) => turn),
    [
      {
        turn: 1,
        prompt: "build it",
        sentAt: T,
        settledAt: T + 1_100,
        wallMs: 1_100,
        complete: true,
        continuations: 1,
        unscripted: 0,
        serverFailures: 0,
        cpuMs: 350,
        load: 0.5,
      },
      {
        turn: 2,
        kind: "continuation",
        prompt: note,
        sentAt: T + 1_200,
        settledAt: T + 2_100,
        wallMs: 900,
        complete: true,
        unscripted: 0,
        // The fixture's failed /_server request at T + 3 s falls in the last turn's window.
        serverFailures: 1,
      },
    ],
  );
});
