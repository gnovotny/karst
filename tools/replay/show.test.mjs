/** `show` over the fixture run: a row per call, each turn's journal, the transcript and prompt. */
import assert from "node:assert/strict";
import { copyFileSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  CONVERSATION_FILE,
  CONVERSATION_ID,
  FIXTURE_CONVERSATION,
  appendEntries,
  fixtureProject,
} from "./fixture-project.mjs";
import {
  journalWindows,
  readActivityLog,
  readConversation,
  readJournal,
  readPrompts,
} from "./finished-run.mjs";
import { callRows, main, namesOf, promptLines, showLines, transcriptLines } from "./show.mjs";

const project = fixtureProject();
test.after(() => rmSync(project, { recursive: true, force: true }));
const run = readConversation(project);
const activity = readActivityLog(project);
const journal = readJournal(project);

void test("a row per call: tool, names, outcome, durations, delivery and rejected journal rows", () => {
  assert.deepEqual(
    callRows(run, { activity, journal }).map(({ turn, cells }) => [turn, ...cells]),
    [
      [0, "t1.s1", "get_guidance", "data § collections", "served", "", "", "5", "1980", "", "", ""],
      [0, "t1.s2", "source_read", "src/app.tsx", "read", "", "", "40", "1980", "", "", ""],
      [
        0,
        "t1.s3",
        "source_edit",
        "src/notes.tsx",
        "refused",
        "KST_TYPE_ERROR",
        "",
        "100",
        "4940",
        "",
        "",
        "",
      ],
      [
        0,
        "t1.s4",
        "source_edit",
        "src/notes.tsx",
        "saved",
        "",
        "partly-shown",
        "300",
        "3890",
        "+0s",
        "+1s",
        "1",
      ],
      [0, "t1.s5", "update_plan", "1 todos", "ok", "", "", "0", "690", "", "", ""],
      [1, "t2.s1", "data_schema", "note", "described", "", "", "9", "980", "", "", ""],
      [
        1,
        "t2.s2",
        "source_edit",
        "src/notes.tsx",
        "saved",
        "",
        "not-observed (timeout)",
        "2100",
        "4980",
        "+0s",
        "+3s",
        "3",
      ],
    ],
  );
});

void test("each turn's journal: the rows of the turn, then those after it, by kind, code and callable", () => {
  const lines = showLines(run, { activity, journal });
  assert.deepEqual(
    lines.filter((line) => line.startsWith("turn ") || line.includes("journal")),
    [
      'turn 1  10:00:01.010Z to 10:00:14.000Z  route /  "build a notes list"',
      "  journal 2 rows: rejected 1, succeeded 1; KST_PREVIEW_BLOCKS_DATA_ACCESS 1 (src/notes.tsx#listNotes 1)",
      "  journal after turn 1: 1 row: succeeded 1",
      'turn 2  10:05:00.010Z to 10:05:09.000Z  route /notes  "add a filter"',
      "  journal 4 rows: rejected 3, succeeded 1; KST_PREVIEW_BLOCKS_DATA_ACCESS 3 (src/notes.tsx#listNotes 2, src/notes.tsx#listTags 1)",
      "  journal after turn 2: 1 row: rejected 1; KST_REQUIRED_FIELD_MISSING 1 (src/notes.tsx#addNote 1)",
      "  journal 9 rows: rejected 5, succeeded 4; KST_PREVIEW_BLOCKS_DATA_ACCESS 4 (src/notes.tsx#listNotes 3, src/notes.tsx#listTags 1); KST_REQUIRED_FIELD_MISSING 1 (src/notes.tsx#addNote 1)",
      "  journal before turn 1: 1 row: succeeded 1",
    ],
  );
  assert.ok(
    lines.includes(
      "totals  7 calls in 2 turns: source_edit 3, get_guidance 1, source_read 1, update_plan 1, data_schema 1",
    ),
  );
  assert.deepEqual(journalWindows(run, journal.rows).turns[1], {
    in: {
      total: 4,
      kinds: { rejected: 3, succeeded: 1 },
      codes: {
        KST_PREVIEW_BLOCKS_DATA_ACCESS: {
          total: 3,
          callables: { "src/notes.tsx#listNotes": 2, "src/notes.tsx#listTags": 1 },
        },
      },
    },
    after: {
      total: 1,
      kinds: { rejected: 1 },
      codes: {
        KST_REQUIRED_FIELD_MISSING: { total: 1, callables: { "src/notes.tsx#addNote": 1 } },
      },
    },
  });
});

/** Each file of `folder` with its size and modification time. */
const listing = (folder) =>
  readdirSync(folder).map((name) => {
    const { size, mtimeMs } = statSync(join(folder, name));
    return [name, size, mtimeMs];
  });
/** Runs `show` with stdout captured; resolves to its exit code and text. */
async function shown(argv) {
  const write = process.stdout.write;
  let text = "";
  process.stdout.write = (chunk) => {
    text += String(chunk);
    return true;
  };
  try {
    return { code: await main(argv), text };
  } finally {
    process.stdout.write = write;
  }
}
const journalTemps = () =>
  readdirSync(tmpdir()).filter((name) => name.startsWith("karst-replay-journal-"));

void test("show writes nothing into the project, with or without a -wal beside the journal", async () => {
  for (const wal of [false, true]) {
    const at = fixtureProject({ wal });
    try {
      const runtime = join(at, ".karst", "runtime");
      assert.deepEqual(readdirSync(runtime).sort(), wal ? ["sqlite", "sqlite-wal"] : ["sqlite"]);
      const before = listing(runtime);
      const temps = journalTemps();
      const { code, text } = await shown([at]);
      assert.equal(code, 0);
      assert.ok(text.includes("  journal 9 rows: rejected 5, succeeded 4;"), `wal ${String(wal)}`);
      assert.deepEqual(listing(runtime), before, `wal ${String(wal)}: nothing beside the journal`);
      assert.deepEqual(journalTemps(), temps, "the copy of a WAL journal is removed");
    } finally {
      rmSync(at, { recursive: true, force: true });
    }
  }
});

void test("a rewound conversation reads its current branch only", () => {
  const rewound = fixtureProject();
  try {
    const path = join(rewound, ".karst", "state", "conversations", CONVERSATION_FILE);
    // Turn 2's first entry continues from the root's system entry, not from turn 1's end.
    const text = readFileSync(path, "utf8");
    assert.ok(text.includes('"id":"e16","parentId":"e15"'));
    writeFileSync(path, text.replace('"id":"e16","parentId":"e15"', '"id":"e16","parentId":"e2"'));
    const branch = readConversation(rewound);
    assert.deepEqual(
      branch.turns.map(({ prompt }) => prompt),
      ["add a filter"],
    );
    assert.deepEqual(
      branch.turns[0].messages.flatMap(({ calls }) => calls.map(({ id }) => id)),
      ["t1.s1", "t1.s2"],
    );
    assert.equal(branch.project, "notes-fixture");
  } finally {
    rmSync(rewound, { recursive: true, force: true });
  }
});

void test("an automatic continuation and a steer are labelled as such", () => {
  const more = fixtureProject();
  try {
    const at = (clock) => `2026-01-01T${clock}Z`;
    const assistant = (start, end, text) => ({
      type: "message",
      timestamp: at(end),
      message: {
        role: "assistant",
        content: [{ type: "text", text }],
        provider: "fixture-provider",
        model: "fixture-model",
        stopReason: "stop",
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
        content:
          "Automatic continuation; the person did not write this message. Your last turn ended while these steps of your plan were still open:",
        display: true,
        details: { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 },
      },
      assistant("10:05:10.010", "10:05:11.000", "Continuing."),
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
      assistant("10:05:11.510", "10:05:12.000", "Sorted."),
    ]);
    const conversation = readConversation(more);
    assert.deepEqual(
      conversation.turns.map(({ kind, prompt, images }) => [kind, prompt.slice(0, 20), images]),
      [
        ["prompt", "build a notes list", undefined],
        ["prompt", "add a filter", undefined],
        ["continuation", "Automatic continuati", undefined],
        ["steer", "also sort it", 1],
      ],
    );
    assert.equal(conversation.turns[1].end, Date.parse(at("10:05:09.001")));
    const lines = showLines(conversation, { activity, journal: { kind: "sqlite", rows: [] } });
    assert.ok(lines.some((line) => line.startsWith("turn 3 (continuation)  10:05:10.000Z")));
    assert.ok(lines.some((line) => line.startsWith("turn 4 (steer)  10:05:11.500Z")));
  } finally {
    rmSync(more, { recursive: true, force: true });
  }
});

void test("the conversation reads as turns with the page-context block stripped", () => {
  assert.equal(run.project, "notes-fixture");
  assert.equal(run.model, "fixture-provider/fixture-model");
  assert.deepEqual(
    run.turns.map(({ prompt, route, messages }) => [prompt, route, messages.length]),
    [
      ["build a notes list", "/", 5],
      ["add a filter", "/notes", 3],
    ],
  );
  const first = run.turns[0].messages[0];
  assert.equal(first.text, "Reading first.");
  assert.equal(first.reasoning, "Read the data guidance and the app first.");
  const transcript = transcriptLines(run);
  assert.ok(transcript.includes("  reasoning: Read the data guidance and the app first."));
  assert.ok(transcript.includes("     <- saved rendered not-observed (timeout)  2100 ms"));
  assert.ok(
    transcript.some((line) => line.endsWith("… (202 chars)")),
    "long arguments are clipped",
  );
});

void test("the header names the conversation's instruction set when its agent attached lines do", () => {
  const header = (log) => showLines(run, { activity: log, journal })[0];
  // The fixture's log predates the field: no instruction set is claimed.
  assert.equal(
    header(activity),
    `conversation ${CONVERSATION_FILE}  project notes-fixture  model fixture-provider/fixture-model`,
  );
  const named = activity.map((line) =>
    line.message.startsWith("agent attached")
      ? { ...line, detail: { ...line.detail, instructionSet: ["probing", "coder"] } }
      : line,
  );
  assert.equal(
    header(named),
    `conversation ${CONVERSATION_FILE}  project notes-fixture  model fixture-provider/fixture-model  instructionSet coder+probing`,
  );
  const plain = activity.map((line) =>
    line.message.startsWith("agent attached")
      ? { ...line, detail: { ...line.detail, instructionSet: [] } }
      : line,
  );
  assert.match(header(plain), /  instructionSet default$/u);
  // Another conversation's line names nothing here.
  const other = activity.map((line) =>
    line.message.startsWith("agent attached")
      ? { ...line, detail: { ...line.detail, conversation: "other", instructionSet: [] } }
      : line,
  );
  assert.ok(!header(other).includes("instructionSet"));
});

void test("the system prompt is the grant's file the activity log names", () => {
  assert.deepEqual(promptLines(readPrompts(project, CONVERSATION_ID, activity), CONVERSATION_ID), [
    `== system prompt sha256:${"0f".repeat(32)}`,
    "You are the fixture's authoring agent.\n",
  ]);
});

void test("a project with several conversations names them and takes --conversation", () => {
  const several = fixtureProject();
  try {
    const second = "2026-01-02T10-00-00-000Z_99999999-2222-4333-8444-555555555555.jsonl";
    copyFileSync(FIXTURE_CONVERSATION, join(several, ".karst", "state", "conversations", second));
    assert.throws(
      () => readConversation(several),
      (error) =>
        /holds 2 conversations; pass --conversation ID/u.test(error.message) &&
        error.message.includes(CONVERSATION_FILE) &&
        error.message.includes(second),
    );
    assert.equal(readConversation(several, CONVERSATION_ID).file, CONVERSATION_FILE);
    assert.equal(readConversation(several, second).id, "99999999-2222-4333-8444-555555555555");
  } finally {
    rmSync(several, { recursive: true, force: true });
  }
});

void test("a project on another database kind gets a note, not an error", () => {
  const other = fixtureProject();
  try {
    writeFileSync(join(other, "karst.config.json"), '{"data":{"database":{"kind":"pglite"}}}');
    assert.deepEqual(readJournal(other), { kind: "pglite", note: "journal not read: pglite" });
    assert.ok(
      showLines(readConversation(other), { activity, journal: readJournal(other) }).includes(
        "  journal not read: pglite",
      ),
    );
  } finally {
    rmSync(other, { recursive: true, force: true });
  }
});

void test("names: paths, node, topic and section, collection, clipped to a short cell", () => {
  assert.equal(
    namesOf({ files: [{ path: "a.ts" }, { path: "b.ts" }, { path: "c.ts" }, { path: "a.ts" }] }),
    "a.ts, b.ts +1",
  );
  assert.equal(namesOf({ node: "decl:app#App" }), "decl:app#App");
  assert.equal(namesOf({}), "");
  assert.equal(namesOf({ topic: "x".repeat(60) }).length, 48);
});
