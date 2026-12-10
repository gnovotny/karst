/** `extract` over the fixture run: the scenario it writes, and the `.env` value refusal. */
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { tsImport } from "tsx/esm/api";

import { curate, envFindings, extractTo, heldAnswer, main, scenarioOf } from "./extract.mjs";
import {
  CONVERSATION_FILE,
  FIXTURE_CONVERSATION,
  appendEntries,
  fixtureProject,
} from "./fixture-project.mjs";
import { readEnv } from "./finished-run.mjs";
import { checkScenario } from "../../packages/project-service/src/replay-responses.ts";
import { callsOf, parseScenario } from "./scenario.mjs";

const { encodeOperationResult } = await tsImport(
  "../../packages/server-operation/src/canonical-codec.ts",
  import.meta.url,
);

const FILES = { "src/app.tsx": "export default function App() {\n  return null;\n}\n" };
const firstFiles = async () => FILES;
const project = fixtureProject();
/** A folder outside the project for written scenarios. */
const out = mkdtempSync(join(tmpdir(), "karst-replay-out-"));
test.after(() => {
  rmSync(project, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
});

/** The fixture conversation's tool calls in order, read straight from the file. */
const recordedCalls = readFileSync(FIXTURE_CONVERSATION, "utf8")
  .split("\n")
  .filter((line) => line !== "")
  .map((line) => JSON.parse(line))
  .filter((entry) => entry.type === "message" && entry.message.role === "assistant")
  .flatMap((entry) => entry.message.content.filter((part) => part.type === "toolCall"))
  .map((part) => ({ tool: part.name, arguments: part.arguments }));

void test("the scenario holds the run's calls unchanged, with ids, recorded outcomes and start", async () => {
  const warnings = [];
  const scenario = checkScenario(
    await scenarioOf(project, { firstFiles, warn: (line) => warnings.push(line) }),
  );
  // The fixture journal's last write came after the run (`appWritesOf`).
  assert.deepEqual(warnings, [
    "the person's write addNote at 2026-01-01T10:06:00.000Z came after the last turn ended: written after t2.s2",
  ]);
  assert.deepEqual(
    callsOf(scenario).map(({ call }) => ({ tool: call.tool, arguments: call.arguments })),
    recordedCalls,
  );
  assert.deepEqual(scenario.source, {
    project: "notes-fixture",
    model: "fixture-provider/fixture-model",
  });
  assert.deepEqual(scenario.start, {
    starter: "empty",
    files: FILES,
    database: "sqlite",
    sourceMode: "folder",
    envKeys: ["FIXTURE_TOKEN", "EMPTY_KEY"],
  });
  const [first, second] = scenario.turns;
  assert.equal(first.prompt, "build a notes list");
  assert.equal(second.route, "/notes");
  assert.deepEqual(first.messages[0], {
    ms: 1980,
    text: "Reading first.",
    reasoning: "Read the data guidance and the app first.",
    calls: [
      {
        id: "t1.s1",
        tool: "get_guidance",
        arguments: { topic: "data", section: "collections" },
        recorded: { status: "served", codes: [] },
      },
      {
        id: "t1.s2",
        tool: "source_read",
        arguments: { selections: [{ path: "src/app.tsx" }] },
        recorded: { status: "read", codes: [] },
      },
    ],
  });
  assert.deepEqual(
    callsOf(scenario).map(({ call }) => [call.id, call.recorded]),
    [
      ["t1.s1", { status: "served", codes: [] }],
      ["t1.s2", { status: "read", codes: [] }],
      ["t1.s3", { status: "refused", codes: ["KST_TYPE_ERROR"] }],
      ["t1.s4", { status: "saved", codes: [], rendered: { outcome: "partly-shown" } }],
      ["t1.s5", { status: "ok", codes: [] }],
      ["t2.s1", { status: "described", codes: [] }],
      [
        "t2.s2",
        { status: "saved", codes: [], rendered: { outcome: "not-observed", reason: "timeout" } },
      ],
    ],
  );
  assert.deepEqual(first.messages.at(-1), { ms: 990, text: "Built a notes list." });
  assert.deepEqual(second.messages.at(-1), { ms: 890, text: "Added a filter." });
});

void test("the chat's name, its last session_info entry, is the scenario's source.name", async () => {
  const named = fixtureProject();
  try {
    appendEntries(named, [
      { type: "session_info", timestamp: "2026-01-01T10:07:00.000Z", name: "Notes draft" },
      { type: "session_info", timestamp: "2026-01-01T10:08:00.000Z", name: "Notes app" },
    ]);
    const scenario = checkScenario(await scenarioOf(named, { firstFiles, warn: () => undefined }));
    assert.equal(scenario.source.name, "Notes app");
  } finally {
    rmSync(named, { recursive: true, force: true });
  }
});

void test("a .env value in an argument refuses, naming the key and the call, never the value", async () => {
  const leaky = fixtureProject();
  try {
    // The value is the class the second turn's replacement writes; a repeated key's later value
    // is checked too, though Karst reads the first.
    writeFileSync(
      join(leaky, ".env"),
      "SAFE=not-in-the-run\nCLASS_SECRET=unused\nCLASS_SECRET=filtered\n",
    );
    const scenario = await scenarioOf(leaky, { firstFiles });
    assert.deepEqual(scenario.start.envKeys, ["SAFE", "CLASS_SECRET"]);
    assert.deepEqual(envFindings(scenario, readEnv(leaky)), [
      { key: "CLASS_SECRET", where: "t2.s2 arguments.files[0].replacements[0].newText" },
    ]);
    const output = join(out, "leaky.json");
    await assert.rejects(extractTo(leaky, output, { firstFiles }), (error) => {
      assert.match(error.message, /\.env appears in the scenario/u);
      assert.match(error.message, /CLASS_SECRET in t2\.s2 arguments/u);
      assert.doesNotMatch(error.message, /filtered/u);
      return true;
    });
    assert.equal(existsSync(output), false);
  } finally {
    rmSync(leaky, { recursive: true, force: true });
  }
});

void test("a .env value in a start file or a prompt is found there", () => {
  const scenario = {
    start: { files: { "src/a.ts": "const key = 'sk-123';" } },
    turns: [{ prompt: "use sk-123", messages: [{ text: "ok" }] }],
  };
  assert.deepEqual(
    envFindings(scenario, [
      ["API_KEY", "sk-123"],
      ["EMPTY", ""],
    ]),
    [
      { key: "API_KEY", where: "file src/a.ts" },
      { key: "API_KEY", where: "turn 1 prompt" },
    ],
  );
});

void test("the written file parses as a scenario; an existing output or one in the project refuses", async () => {
  const output = join(out, "written.json");
  assert.deepEqual(await extractTo(project, output, { firstFiles }), {
    turns: 2,
    calls: 7,
    files: 1,
  });
  assert.deepEqual(
    parseScenario(readFileSync(output, "utf8")),
    await scenarioOf(project, { firstFiles }),
  );
  await assert.rejects(main([project, "--output", output]), /exists; extract never overwrites/u);
  await assert.rejects(main([project]), /usage: extract PROJECT --output FILE/u);
  const inside = join(project, ".karst", "scenario.json");
  await assert.rejects(extractTo(project, inside, { firstFiles }), /is inside the project/u);
  assert.equal(existsSync(inside), false);
});

void test("a continuation and a steer are written, a stop marked; dropped and incomplete parts warn", async () => {
  const more = fixtureProject();
  try {
    const at = (clock) => `2026-01-01T${clock}Z`;
    const assistant = (start, end, content, stopReason) => ({
      type: "message",
      timestamp: at(end),
      message: {
        role: "assistant",
        content,
        provider: "fixture-provider",
        model: "fixture-model",
        stopReason,
        timestamp: Date.parse(at(start)),
        durationMs: Date.parse(at(end)) - Date.parse(at(start)),
      },
    });
    appendEntries(more, [
      {
        type: "custom_message",
        customType: "karst-turn-end",
        timestamp: at("10:05:09.001"),
        content: [],
        display: false,
        details: { v: 2, runStartedAt: 0, ends: [] },
      },
      {
        type: "custom_message",
        customType: "karst-continuation",
        timestamp: at("10:05:10.000"),
        content: "Automatic continuation; the person did not write this message.",
        display: true,
        details: { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 },
      },
      assistant("10:05:10.010", "10:05:11.000", [{ type: "text", text: "Continuing." }], "stop"),
      {
        type: "message",
        timestamp: at("10:05:11.500"),
        message: {
          role: "user",
          timestamp: Date.parse(at("10:05:11.500")),
          content: [
            { type: "text", text: "also sort it" },
            { type: "image", data: "", mimeType: "image/png" },
          ],
        },
      },
      assistant(
        "10:05:11.510",
        "10:05:12.000",
        [
          { type: "thinking", thinking: "", thinkingSignature: "x", redacted: true },
          {
            type: "toolCall",
            id: "call_z",
            name: "source_read",
            arguments: { selections: [{ path: "src/notes.tsx" }] },
          },
        ],
        "length",
      ),
      {
        type: "custom_message",
        customType: "karst-turn-end",
        timestamp: at("10:05:12.001"),
        content: [],
        display: false,
        details: { v: 2, runStartedAt: 0, ends: [] },
      },
      {
        type: "message",
        timestamp: at("10:05:13.000"),
        message: {
          role: "user",
          timestamp: Date.parse(at("10:05:13.000")),
          content: [{ type: "text", text: "and filter it" }],
        },
      },
      assistant(
        "10:05:13.010",
        "10:05:14.000",
        [{ type: "toolCall", id: "call_y", name: "update_plan", arguments: {} }],
        "toolUse",
      ),
      // The person's Stop: Pi records an empty message, stopped `aborted`.
      assistant("10:05:14.100", "10:05:14.200", [], "aborted"),
    ]);
    const warnings = [];
    const scenario = checkScenario(
      await scenarioOf(more, { firstFiles, warn: (line) => warnings.push(line) }),
    );
    assert.deepEqual(warnings, [
      "turn 4 was sent while the run went on (a steer): written as an ordinary turn",
      "turn 4's prompt carried 1 image: not written",
      "turn 4 message 1 has 1 redacted reasoning part: not written",
      "turn 4 message 1 stopped with length: written",
      "t4.s1 source_read has no result: written with no recorded",
      "t5.s1 update_plan has no result: written with no recorded",
      "the person's write addNote at 2026-01-01T10:06:00.000Z came after the last turn ended: written after t5",
    ]);
    // The continuation, with its recorded note and details.
    assert.deepEqual(scenario.turns[2], {
      kind: "continuation",
      prompt: "Automatic continuation; the person did not write this message.",
      details: { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 },
      messages: [{ ms: 990, text: "Continuing." }],
    });
    // The stopped turn: its empty aborted message is not written.
    assert.deepEqual(scenario.turns[4], {
      prompt: "and filter it",
      stopped: true,
      messages: [{ ms: 990, calls: [{ id: "t5.s1", tool: "update_plan", arguments: {} }] }],
    });
    assert.deepEqual(scenario.turns[3], {
      prompt: "also sort it",
      messages: [
        {
          ms: 490,
          calls: [
            {
              id: "t4.s1",
              tool: "source_read",
              arguments: { selections: [{ path: "src/notes.tsx" }] },
            },
          ],
        },
      ],
    });
    assert.equal(scenario.turns.length, 5);
  } finally {
    rmSync(more, { recursive: true, force: true });
  }
});

void test("a turn's empty final answer is written; a continuation with no recorded details refuses", async () => {
  const at = (clock) => `2026-01-01T${clock}Z`;
  const said = (start, end, content, stopReason) => ({
    type: "message",
    timestamp: at(end),
    message: {
      role: "assistant",
      content,
      provider: "fixture-provider",
      model: "fixture-model",
      stopReason,
      timestamp: Date.parse(at(start)),
      durationMs: Date.parse(at(end)) - Date.parse(at(start)),
    },
  });
  const prompt = (clock, text) => ({
    type: "message",
    timestamp: at(clock),
    message: { role: "user", timestamp: Date.parse(at(clock)), content: [{ type: "text", text }] },
  });
  const turnEnd = (clock) => ({
    type: "custom_message",
    customType: "karst-turn-end",
    timestamp: at(clock),
    content: [],
    display: false,
    details: { v: 2, runStartedAt: 0, ends: [] },
  });
  const note = "Automatic continuation; the person did not write this message. Go on.";
  const details = { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 };
  const project = fixtureProject();
  const header = fixtureProject();
  try {
    appendEntries(project, [
      turnEnd("10:05:09.001"),
      prompt("10:05:10.000", "list them"),
      said(
        "10:05:10.010",
        "10:05:11.000",
        [{ type: "toolCall", id: "call_x", name: "update_plan", arguments: {} }],
        "toolUse",
      ),
      // The model ended its turn with no text: the turn's last request gets this empty answer.
      said("10:05:11.100", "10:05:11.300", [], "stop"),
      turnEnd("10:05:11.301"),
      {
        type: "custom_message",
        customType: "karst-continuation",
        timestamp: at("10:05:12.000"),
        content: note,
        display: true,
        details,
      },
      said("10:05:12.010", "10:05:13.000", [{ type: "text", text: "Done." }], "stop"),
    ]);
    const scenario = checkScenario(await scenarioOf(project, { firstFiles }));
    assert.deepEqual(scenario.turns[2].messages.at(-1), { ms: 200 });
    assert.deepEqual(scenario.turns[3], {
      kind: "continuation",
      prompt: note,
      details,
      messages: [{ ms: 990, text: "Done." }],
    });

    // A continuation read by its header alone, with no karst-continuation entry: no details.
    appendEntries(header, [
      turnEnd("10:05:09.001"),
      prompt("10:05:10.000", note),
      said("10:05:10.010", "10:05:11.000", [{ type: "text", text: "Done." }], "stop"),
    ]);
    await assert.rejects(
      scenarioOf(header, { firstFiles }),
      /turn 3 is an automatic continuation with no recorded details \(no karst-continuation entry\): a replay cannot send it, so no scenario is written/u,
    );
  } finally {
    rmSync(project, { recursive: true, force: true });
    rmSync(header, { recursive: true, force: true });
  }
});

void test("a history store this checkout cannot open refuses KST_HISTORY_INTEGRITY_FAILED and leaves no copy", async () => {
  const junk = fixtureProject();
  try {
    const store = join(junk, ".karst", "state", "accepted-history");
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, "history.sqlite"), "not a SQLite database");
    const copies = () =>
      readdirSync(tmpdir()).filter((name) => name.startsWith("karst-replay-history-"));
    const before = copies();
    await assert.rejects(
      scenarioOf(junk),
      /accepted history does not open here \(KST_HISTORY_INTEGRITY_FAILED\): it was written by another Karst format, or is damaged/u,
    );
    assert.deepEqual(copies(), before);
    assert.deepEqual(readdirSync(store), ["history.sqlite"]);
  } finally {
    rmSync(junk, { recursive: true, force: true });
  }
});

const at = (clock) => `2026-01-01T${clock}Z`;
const resultEntry = (id, tool, structuredContent) => ({
  type: "message",
  timestamp: at("10:07:02.000"),
  message: {
    role: "toolResult",
    toolCallId: id,
    toolName: tool,
    content: [{ type: "text", text: JSON.stringify(structuredContent) }],
    details: { mcpTool: tool, result: { content: [], structuredContent } },
    isError: false,
    durationMs: 900,
    timestamp: Date.parse(at("10:07:02.000")),
  },
});
const assistantEntry = (content, stopReason) => ({
  type: "message",
  timestamp: at("10:07:01.000"),
  message: {
    role: "assistant",
    content,
    provider: "fixture-provider",
    model: "fixture-model",
    stopReason,
    timestamp: Date.parse(at("10:07:00.500")),
    durationMs: 500,
  },
});
/** Appends a third turn: the person's `prompt`, then `entries`. */
function appendTurn(project, prompt, entries) {
  appendEntries(project, [
    {
      type: "custom_message",
      customType: "karst-turn-end",
      timestamp: at("10:05:09.001"),
      content: [],
      display: false,
      details: { v: 2, runStartedAt: 0, ends: [] },
    },
    {
      type: "message",
      timestamp: at("10:07:00.000"),
      message: {
        role: "user",
        timestamp: Date.parse(at("10:07:00.000")),
        content: [{ type: "text", text: prompt }],
      },
    },
    ...entries,
  ]);
}

/** A third turn that asks the person: an answered, a replied and a refused `ask_questions`. */
function askingTurn(project, { replied = false } = {}) {
  const questions = [{ question: "Which colour?", options: [{ label: "Blue" }, { label: "Red" }] }];
  appendTurn(project, "pick a colour", [
    assistantEntry(
      [
        { type: "toolCall", id: "call_q1", name: "ask_questions", arguments: { questions } },
        { type: "toolCall", id: "call_q2", name: "ask_questions", arguments: { questions: [] } },
      ],
      "toolUse",
    ),
    resultEntry("call_q1", "ask_questions", {
      status: replied ? "replied" : "answered",
      ...(replied
        ? { text: "blue, I said" }
        : { answers: [{ custom: "", question: "Which colour?", selected: ["Blue"] }] }),
    }),
    resultEntry("call_q2", "ask_questions", { outcome: "refused", diagnostics: [] }),
    assistantEntry([{ type: "text", text: "Blue it is." }], "stop"),
  ]);
}

/** A misfit's preview answers as a save's KST_PREVIEW_ANSWERS_AT_SAVE note records them. */
const PREVIEW = {
  consent: true,
  choices: { "enum/volunteer/role/front%20desk": { action: "map-value", to: "reception" } },
  renames: { "rename/field/volunteer/name": { action: "rename", to: "fullName" } },
};
/** A preview note on a saved result: `params` beside the subjects it always names. */
const previewNote = (params) => ({
  code: "KST_PREVIEW_ANSWERS_AT_SAVE",
  fault: "user",
  message:
    "Saved with the answers the person gave during this call's preview; nothing was asked again",
  repair: {
    id: "review-preview-answers",
    params: { reason: "applied", reasons: [], subjects: [], count: 0, ...params },
  },
});

/**
 * A third turn of streamed saves the person answered during their preview: an `application_write`
 * whose note records the answers, a `source_edit` whose note names only ids (recorded before notes
 * held answers), and an `apply_patch` with no note.
 */
function previewTurn(project) {
  const files = [{ kind: "write", path: "src/app.tsx", source: "export default 1;\n" }];
  appendTurn(project, "rename the role", [
    assistantEntry(
      [
        {
          type: "toolCall",
          id: "call_w",
          name: "application_write",
          arguments: { operations: [] },
        },
        { type: "toolCall", id: "call_e", name: "source_edit", arguments: { files } },
        { type: "toolCall", id: "call_p", name: "apply_patch", arguments: { patch: "x" } },
      ],
      "toolUse",
    ),
    resultEntry("call_w", "application_write", {
      status: "saved",
      diagnostics: [previewNote(PREVIEW)],
    }),
    resultEntry("call_e", "source_edit", {
      status: "saved",
      diagnostics: [previewNote({ misfits: ["enum/volunteer/role/front%20desk"], renames: [] })],
    }),
    resultEntry("call_p", "apply_patch", { status: "saved", diagnostics: [] }),
    assistantEntry([{ type: "text", text: "Renamed." }], "stop"),
  ]);
}

void test("a held call's answer is the result's: answered, skipped, a person's cancel; others name a fault", () => {
  const held = (tool, structured) => heldAnswer({ tool, result: { structured } });
  const answers = [{ custom: "", question: "Q?", selected: ["A"] }];
  assert.deepEqual(held("ask_questions", { status: "answered", answers }), {
    answer: { answers },
  });
  assert.deepEqual(held("ask_questions", { status: "skipped" }), { answer: { skipped: true } });
  assert.deepEqual(held("ask_questions", { status: "replied", text: "no" }), {
    fault: "was answered by a typed message (replied)",
  });
  assert.equal(held("ask_questions", { outcome: "refused", diagnostics: [] }), undefined);
  assert.deepEqual(held("await_program", { status: "answered", value: { n: 1 } }), {
    answer: { value: { n: 1 } },
  });
  // The result's codec bytes are kept beside the JSON copy, whichever value domain they are in: a
  // Date (dated), an undefined field (optional), plain JSON.
  for (const value of [{ at: new Date(0) }, { at: new Date(0), note: undefined }, { n: 1 }]) {
    const result = { status: "answered", value };
    const encoded = encodeOperationResult(result);
    assert.equal(encoded.ok, true);
    const json = JSON.parse(JSON.stringify(result));
    assert.deepEqual(
      heldAnswer({
        tool: "await_program",
        result: {
          structured: json,
          meta: { "io.karst/await-program-result": encoded.encoded },
        },
      }),
      { answer: { value: json.value, encoded: encoded.encoded } },
    );
  }
  // A row request that held rows: confirmed, declined by button; a typed decline is a fault.
  const removed = { operationId: "op-1", preview: { dataLossWarning: "Permanently deletes." } };
  assert.deepEqual(held("data_remove", { ...removed, outcome: "completed" }), {
    answer: { confirm: true },
  });
  assert.deepEqual(held("data_update", { ...removed, outcome: "declined" }), {
    answer: { decline: true },
  });
  assert.deepEqual(held("data_remove", { ...removed, outcome: "declined", reply: "not those" }), {
    fault: "was declined by a typed message (a reply)",
  });
  // No hold: nothing matched, a fill of empty values, a change to rows the chat created; a refusal
  // cannot be told from one before a hold.
  assert.equal(held("data_remove", { outcome: "completed", operationId: null }), undefined);
  for (const [tool, dataLossWarning] of [
    ["data_update", "Fills empty values only; no stored value is overwritten."],
    ["data_update", "Changes only rows this chat created."],
    ["data_remove", "Deletes only rows this chat created."],
  ])
    assert.equal(
      held(tool, { outcome: "completed", operationId: "op-2", preview: { dataLossWarning } }),
      undefined,
    );
  assert.equal(held("data_update", { ...removed, outcome: "stale" }), undefined);
  assert.equal(
    heldAnswer({ tool: "data_remove", result: { isError: true, structured: {} } }),
    undefined,
  );
  assert.deepEqual(held("await_program", { status: "cancelled", reason: "user" }), {
    answer: { cancelled: true },
  });
  assert.deepEqual(held("await_program", { status: "cancelled", reason: "aborted" }), {
    fault: "was cancelled (aborted), not by the person",
  });
  assert.equal(held("source_edit", { status: "saved" }), undefined);
  // A streamed save's answer is what its preview note records.
  assert.deepEqual(held("apply_patch", { status: "saved", diagnostics: [previewNote(PREVIEW)] }), {
    answer: { preview: PREVIEW },
  });
  assert.deepEqual(
    held("source_edit", {
      status: "confirmation-required",
      diagnostics: [previewNote({ reason: "declined", consent: false })],
    }),
    { answer: { preview: { consent: false } } },
  );
  assert.deepEqual(held("source_edit", { status: "saved", diagnostics: [previewNote({})] }), {
    fault: "has a KST_PREVIEW_ANSWERS_AT_SAVE note that records no answers",
  });
  assert.equal(
    heldAnswer({ tool: "source_edit", result: { isError: true, structured: {} } }),
    undefined,
  );
  assert.deepEqual(heldAnswer({ tool: "await_program" }), { fault: "has no result" });
  // A tool error opened no question; a result with no status says so.
  assert.equal(
    heldAnswer({ tool: "ask_questions", result: { isError: true, structured: {} } }),
    undefined,
  );
  assert.deepEqual(held("ask_questions", {}), { fault: "ended with no status" });
});

void test("--curated writes the bare starter start, no project name, the answers and the replay head", async () => {
  const asking = fixtureProject();
  try {
    rmSync(join(asking, ".env"));
    askingTurn(asking);
    const output = join(out, "curated.json");
    const replay = { title: "Notes", description: "A notes list, then a colour." };
    assert.deepEqual(
      await extractTo(asking, output, {
        firstFiles,
        curated: { starterFiles: firstFiles, replay },
      }),
      { turns: 3, calls: 9, files: 0 },
    );
    const scenario = parseScenario(readFileSync(output, "utf8"));
    assert.deepEqual(Object.keys(scenario), ["replay", "source", "start", "turns", "app"]);
    assert.deepEqual(scenario.replay, replay);
    assert.deepEqual(scenario.source, { model: "fixture-provider/fixture-model" });
    assert.deepEqual(scenario.start, {
      starter: "empty",
      database: "sqlite",
      sourceMode: "folder",
    });
    assert.deepEqual(
      scenario.turns[2].messages[0].calls.map(({ id, answer }) => [id, answer]),
      [
        ["t3.s1", { answers: [{ custom: "", question: "Which colour?", selected: ["Blue"] }] }],
        ["t3.s2", undefined],
      ],
    );
    // Without --curated the answers are written too, and the start is as recorded.
    const plain = await scenarioOf(asking, { firstFiles });
    assert.deepEqual(
      plain.turns[2].messages[0].calls[0].answer,
      scenario.turns[2].messages[0].calls[0].answer,
    );
    assert.deepEqual(plain.start.files, FILES);
  } finally {
    rmSync(asking, { recursive: true, force: true });
  }
});

void test("--rebase-start writes a bare start whatever the history store holds", async () => {
  const rebased = fixtureProject();
  try {
    rmSync(join(rebased, ".env"));
    // A store this checkout cannot open: a rebased start only skips the revision 0 comparison.
    const store = join(rebased, ".karst", "state", "accepted-history");
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, "history.sqlite"), "not a SQLite database");
    const unread = async () => {
      throw new Error("KST_HISTORY_INTEGRITY_FAILED");
    };
    const warnings = [];
    const scenario = await scenarioOf(rebased, {
      firstFiles: unread,
      rebase: {},
      warn: (line) => warnings.push(line),
    });
    assert.deepEqual(warnings.slice(0, 2), [
      "start rebased onto the bare empty starter: the release check compares only each call's status, codes and answer",
      "the history store does not open here: revision 0 is not compared with today's empty starter",
    ]);
    // When it opens, revision 0 is compared with today's starter files.
    const own = { "src/app.tsx": "export default () => null;\n" };
    const noted = async (first) => {
      const lines = [];
      await scenarioOf(rebased, {
        firstFiles: async () => first,
        starterFiles: async () => own,
        rebase: {},
        warn: (line) => lines.push(line),
      });
      return lines[1];
    };
    assert.equal(
      await noted(own),
      "revision 0 equals today's empty starter: no file differs, so the rebase changes nothing",
    );
    assert.equal(
      await noted({ "src/app.tsx": "old", "src/old.ts": "" }),
      "revision 0 differs from today's empty starter at src/app.tsx, src/old.ts",
    );
    assert.deepEqual(scenario.start, {
      starter: "empty",
      database: "sqlite",
      sourceMode: "folder",
    });
    // A named starter is the recorded one, or refuses.
    assert.deepEqual(
      (await scenarioOf(rebased, { firstFiles: unread, rebase: { starter: "empty" } })).start,
      scenario.start,
    );
    await assert.rejects(
      scenarioOf(rebased, { firstFiles: unread, rebase: { starter: "ui-demo" } }),
      /^Error: --starter ui-demo: the project records the empty starter/u,
    );
    // With --curated it passes the bare-starter check without reading the starter's files.
    const output = join(out, "rebased.json");
    await main([
      rebased,
      "--output",
      output,
      "--rebase-start",
      "--curated",
      "--title",
      "Notes",
      "--description",
      "A notes list.",
    ]);
    const written = parseScenario(readFileSync(output, "utf8"));
    assert.deepEqual(written.start, scenario.start);
    assert.deepEqual(written.replay, { title: "Notes", description: "A notes list." });
    // With no recorded starter it needs --starter.
    rmSync(join(rebased, ".karst", "starter.json"));
    await assert.rejects(
      scenarioOf(rebased, { firstFiles: unread, rebase: {} }),
      /records no starter \(\.karst\/starter\.json\); name it with --starter NAME/u,
    );
    assert.equal(
      (await scenarioOf(rebased, { firstFiles: unread, rebase: { starter: "ui-demo" } })).start
        .starter,
      "ui-demo",
    );
    // A starter this checkout's catalog does not hold refuses at extract.
    await assert.rejects(
      scenarioOf(rebased, { firstFiles: unread, rebase: { starter: "ui-dmeo" } }),
      /^Error: --rebase-start: the ui-dmeo starter does not read from this checkout's catalog \(unknown starter "ui-dmeo"\)/u,
    );
    await assert.rejects(
      main([rebased, "--output", join(out, "unused.json"), "--starter", "empty"]),
      /--starter goes with --rebase-start/u,
    );
  } finally {
    rmSync(rebased, { recursive: true, force: true });
  }
});

void test("--curated refuses a start that is not a bare starter, .env keys and a held call with no answer", async () => {
  const asking = fixtureProject();
  try {
    const warnings = [];
    askingTurn(asking, { replied: true });
    const scenario = await scenarioOf(asking, { firstFiles, warn: (line) => warnings.push(line) });
    assert.deepEqual(warnings, [
      "t3.s1 ask_questions was answered by a typed message (replied): written with no answer",
    ]);
    const other = async () => ({ ...FILES, "src/extra.ts": "" });
    await assert.rejects(curate(scenario, { starterFiles: other }), (error) => {
      assert.equal(
        error.message,
        [
          "the run cannot be curated:",
          "  start is not the bare empty starter: src/extra.ts differ from its own files",
          "  the project's .env holds 2 keys: FIXTURE_TOKEN, EMPTY_KEY",
          "  t3.s1 ask_questions was answered by a typed message (replied), which no replay gives",
        ].join("\n"),
      );
      return true;
    });
    // A held call whose tool failed opened no question and needs no answer.
    const failed = structuredClone(scenario);
    failed.turns[2].messages[0].calls[0].recorded = { status: "error", codes: [] };
    assert.deepEqual(
      (await curate({ ...failed, start: { starter: "empty" } })).turns[2].messages[0].calls[0],
      failed.turns[2].messages[0].calls[0],
    );
    const { starter: _starter, ...noStarter } = scenario.start;
    await assert.rejects(
      curate({ ...scenario, start: noStarter }, { starterFiles: firstFiles }),
      /start names no starter/u,
    );
    const output = join(out, "refused.json");
    await assert.rejects(
      main([asking, "--output", output, "--title", "Notes", "--description", "x"]),
      /--title and --description go together, with --curated/u,
    );
    await assert.rejects(
      main([asking, "--output", output, "--curated", "--title", "Notes"]),
      /--title and --description go together/u,
    );
    assert.equal(existsSync(output), false);
  } finally {
    rmSync(asking, { recursive: true, force: true });
  }
});

void test("a streamed save's preview answers are its answer; --curated refuses a note that records none", async () => {
  const saving = fixtureProject();
  try {
    rmSync(join(saving, ".env"));
    previewTurn(saving);
    const warnings = [];
    const scenario = checkScenario(
      await scenarioOf(saving, { firstFiles, warn: (line) => warnings.push(line) }),
    );
    assert.deepEqual(warnings, [
      "t3.s2 source_edit has a KST_PREVIEW_ANSWERS_AT_SAVE note that records no answers: written with no answer",
    ]);
    assert.deepEqual(
      scenario.turns[2].messages[0].calls.map(({ id, tool, answer }) => [id, tool, answer]),
      [
        ["t3.s1", "application_write", { preview: PREVIEW }],
        ["t3.s2", "source_edit", undefined],
        ["t3.s3", "apply_patch", undefined],
      ],
    );
    await assert.rejects(curate(scenario, { starterFiles: firstFiles }), (error) => {
      assert.equal(
        error.message,
        [
          "the run cannot be curated:",
          "  t3.s2 source_edit waits for the person (its preview's question) and holds no answer (recorded saved)",
        ].join("\n"),
      );
      return true;
    });
    // With the answers recorded, the run curates.
    const answered = structuredClone(scenario);
    answered.turns[2].messages[0].calls[1].answer = { preview: { consent: true } };
    const curated = checkScenario(await curate(answered, { starterFiles: firstFiles }));
    assert.deepEqual(curated.turns[2].messages[0].calls[0].answer, { preview: PREVIEW });
  } finally {
    rmSync(saving, { recursive: true, force: true });
  }
});

/**
 * A third turn of photo calls: a search found photos, a use refused as recorded, and a search whose
 * tool failed, which keeps no result.
 */
const FOUND = {
  diagnostics: [],
  outcome: "ok",
  photos: [{ description: "bread", height: 2, id: "p1", photographer: "A", width: 3 }],
};
const REFUSED = {
  diagnostics: [{ code: "KST_PHOTO_SEARCH_UNAVAILABLE" }],
  outcome: "refused",
  photos: [],
};
function photoTurn(project) {
  appendTurn(project, "find photos", [
    assistantEntry(
      [
        { type: "toolCall", id: "call_s", name: "photo_search", arguments: { query: "bread" } },
        { type: "toolCall", id: "call_u", name: "photo_use", arguments: { ids: ["p1"] } },
        { type: "toolCall", id: "call_f", name: "photo_search", arguments: { query: "rye" } },
      ],
      "toolUse",
    ),
    resultEntry("call_s", "photo_search", FOUND),
    resultEntry("call_u", "photo_use", REFUSED),
    {
      ...resultEntry("call_f", "photo_search", {}),
      message: {
        ...resultEntry("call_f", "photo_search", {}).message,
        content: [{ type: "text", text: "photo_search call failed" }],
        details: undefined,
        isError: true,
      },
    },
    assistantEntry([{ type: "text", text: "Found one." }], "stop"),
  ]);
}

void test("a photo call keeps its recorded result; --curated refuses one with none; .env values in it refuse", async () => {
  const photos = fixtureProject();
  try {
    photoTurn(photos);
    const scenario = checkScenario(await scenarioOf(photos, { firstFiles }));
    assert.deepEqual(
      scenario.turns[2].messages[0].calls.map(({ id, tool, recorded, result }) => ({
        id,
        tool,
        recorded,
        result,
      })),
      [
        { id: "t3.s1", tool: "photo_search", recorded: { status: "ok", codes: [] }, result: FOUND },
        {
          id: "t3.s2",
          tool: "photo_use",
          recorded: { status: "refused", codes: ["KST_PHOTO_SEARCH_UNAVAILABLE"] },
          result: REFUSED,
        },
        {
          id: "t3.s3",
          tool: "photo_search",
          recorded: { status: "error", codes: [] },
          result: undefined,
        },
      ],
    );
    // A run without photo calls carries no `result`, so its scenario is what it was.
    assert.equal(
      callsOf(await scenarioOf(project, { firstFiles })).some(({ call }) => "result" in call),
      false,
    );
    await assert.rejects(curate({ ...scenario, start: { starter: "empty" } }), (error) => {
      assert.equal(
        error.message,
        [
          "the run cannot be curated:",
          "  t3.s3 photo_search holds no recorded result, and a replay searches no photos",
        ].join("\n"),
      );
      return true;
    });
    assert.deepEqual(envFindings(scenario, [["PHOTO_SECRET", "bread"]]), [
      { key: "PHOTO_SECRET", where: "t3.s1 arguments.query" },
      { key: "PHOTO_SECRET", where: "t3.s1 result.photos[0].description" },
    ]);
  } finally {
    rmSync(photos, { recursive: true, force: true });
  }
});

void test("a data_create keeps its created ids, an app_act its steps when one was refused; a minted value an earlier result returned is translated", async () => {
  const ids = ["00000000-0000-8000-8000-000000000001", "00000000-0000-8000-8000-000000000002"];
  const covered = [
    { kind: "click", outcome: "ok", target: "Open" },
    { kind: "click", outcome: "target-covered", target: "Move", detail: "covered by html.dark" },
  ];
  const minted = fixtureProject();
  const warnings = [];
  const failed = (id, tool) => ({
    ...resultEntry(id, tool, {}),
    message: {
      ...resultEntry(id, tool, {}).message,
      content: [{ type: "text", text: `${tool} call failed` }],
      details: undefined,
      isError: true,
    },
  });
  try {
    appendTurn(minted, "seed and act", [
      assistantEntry(
        [
          {
            type: "toolCall",
            id: "call_c",
            name: "data_create",
            arguments: { collection: "notes", data: [{ title: "a" }, { title: "b" }] },
          },
          { type: "toolCall", id: "call_o", name: "app_observe", arguments: { route: "/" } },
          // The model had read no result of its own message: nothing here is translated.
          { type: "toolCall", id: "call_x", name: "app_act", arguments: { snapshotId: "page_1" } },
        ],
        "toolUse",
      ),
      resultEntry("call_c", "data_create", { collection: "notes", ids, outcome: "created" }),
      resultEntry("call_o", "app_observe", { outcome: "ok", page: { snapshotId: "page_1" } }),
      resultEntry("call_x", "app_act", {
        outcome: "ok",
        page: { snapshotId: "page_2" },
        steps: [{ kind: "click", outcome: "ok" }],
      }),
      assistantEntry(
        [
          {
            type: "toolCall",
            id: "call_a",
            name: "app_act",
            arguments: { snapshotId: "page_2", steps: [] },
          },
          { type: "toolCall", id: "call_r", name: "data_create", arguments: { collection: "x" } },
        ],
        "toolUse",
      ),
      resultEntry("call_a", "app_act", {
        outcome: "ok",
        page: { snapshotId: "page_3" },
        steps: covered,
      }),
      failed("call_r", "data_create"),
      assistantEntry([{ type: "text", text: "Done." }], "stop"),
    ]);
    const scenario = checkScenario(
      await scenarioOf(minted, { firstFiles, warn: (line) => warnings.push(line) }),
    );
    const calls = scenario.turns[2].messages.flatMap((message) => message.calls ?? []);
    assert.deepEqual(
      calls.map(({ id, result, translate }) => ({ id, result, translate })),
      [
        { id: "t3.s1", result: { ids }, translate: undefined },
        { id: "t3.s2", result: undefined, translate: undefined },
        { id: "t3.s3", result: undefined, translate: undefined },
        // An act whose steps all ran keeps none; one with a refused step keeps them all.
        {
          id: "t3.s4",
          result: { steps: covered },
          translate: [{ path: "arguments.snapshotId", from: "t3.s3", at: "/page/snapshotId" }],
        },
        // A failed create recorded no ids.
        { id: "t3.s5", result: undefined, translate: undefined },
      ],
    );
    assert.deepEqual(warnings, [
      "t3.s3 app_act sends values minted per project that no earlier result returned (or that need two sources), so it is unreplayable: arguments.snapshotId",
    ]);
  } finally {
    rmSync(minted, { recursive: true, force: true });
  }
});

void test("the person's writes through the app are the journal's writing rows no app call ran at, placed after what preceded them", async () => {
  const written = (scenario) =>
    (scenario.app ?? []).map(({ after, invocationId, meaning, recorded }) => [
      after,
      invocationId,
      meaning,
      recorded,
    ]);
  // The fixture's reads are not replayed; its two writes are the person's: no app call ran then.
  const scenario = checkScenario(await scenarioOf(project, { firstFiles }));
  assert.deepEqual(written(scenario), [
    ["t1.s5", "inv:3", "addNote", { terminalKind: "succeeded" }],
    ["t2.s2", "inv:8", "addNote", { terminalKind: "rejected", code: "KST_REQUIRED_FIELD_MISSING" }],
  ]);
  assert.deepEqual(scenario.app[0], {
    after: "t1.s5",
    invocationId: "inv:3",
    callableId: "src/notes.tsx#addNote",
    version: "v1",
    args: "karst.server-operation.v1/tuple\n[]",
    meaning: "addNote",
    recorded: { terminalKind: "succeeded" },
  });

  const other = fixtureProject();
  try {
    const database = new DatabaseSync(join(other, ".karst", "runtime", "sqlite"));
    try {
      // A journal that records who asked: the first write was the agent's.
      database.exec("ALTER TABLE karst_invocation_journal ADD COLUMN requester TEXT");
      database.exec(
        "UPDATE karst_invocation_journal SET requester = CASE invocationId WHEN 'inv:3' THEN 'agent' ELSE 'person' END",
      );
    } finally {
      database.close();
    }
    // A later conversation bounds the run's rows: the write after it is that one's.
    writeFileSync(
      join(other, ".karst", "state", "conversations", "2026-01-01T10-05-30-000Z_later.jsonl"),
      "",
    );
    const bounded = checkScenario(
      await scenarioOf(other, { firstFiles, conversation: "11111111-2222-4333-8444-555555555555" }),
    );
    assert.equal(bounded.app, undefined);
  } finally {
    rmSync(other, { recursive: true, force: true });
  }
});

void test("a person's write during a call's run warns of its guessed place; one with no terminal is not written", async () => {
  const during = fixtureProject();
  try {
    const database = new DatabaseSync(join(during, ".karst", "runtime", "sqlite"));
    try {
      // inv:3 inside t1.s4's run (10:00:12.000 to 10:00:12.300), a source_edit: no app call.
      database.exec(
        "UPDATE karst_invocation_journal SET createdAt = '2026-01-01T10:00:12.100Z' WHERE invocationId = 'inv:3'",
      );
      // inv:8 attempting, with no terminal.
      database.exec(
        "UPDATE karst_invocation_journal SET phase = 'attempting', terminalKind = NULL, terminalFault = NULL WHERE invocationId = 'inv:8'",
      );
    } finally {
      database.close();
    }
    const warnings = [];
    const scenario = checkScenario(
      await scenarioOf(during, { firstFiles, warn: (line) => warnings.push(line) }),
    );
    assert.deepEqual(
      scenario.app.map(({ after, invocationId }) => [after, invocationId]),
      [["t1.s3", "inv:3"]],
    );
    assert.deepEqual(
      warnings.filter((line) => line.startsWith("the person's write")),
      [
        "the person's write addNote at 2026-01-01T10:00:12.100Z came while t1.s4 ran, so its place is a guess: written after t1.s3",
        "the person's write addNote at 2026-01-01T10:06:00.000Z never settled (attempting): not written",
      ],
    );
  } finally {
    rmSync(during, { recursive: true, force: true });
  }
});

void test("an app_act's run makes the writes inside it the agent's, in a journal with no requester", async () => {
  const acting = fixtureProject();
  try {
    const database = new DatabaseSync(join(acting, ".karst", "runtime", "sqlite"));
    try {
      // The first write, moved into t1.s4's run (10:00:12.000 to 10:00:12.300).
      database.exec(
        "UPDATE karst_invocation_journal SET createdAt = '2026-01-01T10:00:12.100Z' WHERE invocationId = 'inv:3'",
      );
    } finally {
      database.close();
    }
    const path = join(acting, ".karst", "state", "conversations", CONVERSATION_FILE);
    writeFileSync(
      path,
      readFileSync(path, "utf8").replaceAll('"name":"source_edit"', '"name":"app_act"'),
    );
    const scenario = checkScenario(await scenarioOf(acting, { firstFiles }));
    assert.deepEqual(
      scenario.app.map(({ invocationId }) => invocationId),
      ["inv:8"],
    );
  } finally {
    rmSync(acting, { recursive: true, force: true });
  }
});
