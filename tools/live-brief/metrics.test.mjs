/**
 * Per-trial metrics over a hand-written trial directory: a conversation with a known order of
 * guidance fetches, a `bash` call before the first write, a refused then a saved write, a repeated
 * refusal, a save whose render failed, a continuation and a follow-up; a journal; an activity log.
 */
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";

import { seedRowsVerdict } from "./helpers.mjs";
import { isIncludedGuidance, scaffoldMetrics, seedRowsOf, trialMetrics } from "./metrics.mjs";

const CONVERSATION = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const FOOTGUNS = "What changed from 1.x (the AI footgun list)";
const MARKER = `### solid: ${FOOTGUNS}`;
const ARMS = [
  { id: "default" },
  { id: "guidance-inline", instructionSet: ["prepared"], promptMarker: MARKER },
];
const START = Date.parse("2026-11-24T10:00:00.000Z");

/** A conversation file's entries, in file order, from a script of turns; `ended: false` writes no `karst-turn-end`. */
function conversationEntries(turns) {
  let clock = START;
  let callNumber = 0;
  const stamp = () => new Date(clock).toISOString();
  const entries = [{ type: "session", version: 3, timestamp: stamp(), cwd: "/x/karst-fixture" }];
  for (const turn of turns) {
    clock += 1_000;
    if (turn.kind === "continuation") {
      entries.push({
        type: "custom_message",
        customType: "karst-continuation",
        timestamp: stamp(),
        content: "Automatic continuation; the person did not write this message.",
      });
    } else {
      entries.push({
        type: "message",
        timestamp: stamp(),
        message: { role: "user", timestamp: clock, content: [{ type: "text", text: turn.prompt }] },
      });
    }
    for (const calls of turn.messages) {
      const requested = (clock += 1_000);
      const parts = calls.map(([tool, args]) => ({
        type: "toolCall",
        id: `call_${String((callNumber += 1))}`,
        name: tool,
        arguments: args,
      }));
      entries.push({
        type: "message",
        timestamp: new Date((clock += 2_000)).toISOString(),
        message: {
          role: "assistant",
          content: parts.length === 0 ? [{ type: "text", text: "Done." }] : parts,
          provider: "openai-codex",
          model: "gpt-6-luna",
          stopReason: parts.length === 0 ? "stop" : "toolUse",
          timestamp: requested,
        },
      });
      for (const [index, [tool, , structured]] of calls.entries()) {
        clock += 100;
        entries.push({
          type: "message",
          timestamp: stamp(),
          message: {
            role: "toolResult",
            toolCallId: parts[index].id,
            toolName: tool,
            content: [{ type: "text", text: JSON.stringify(structured) }],
            details: { mcpTool: tool, result: { content: [], structuredContent: structured } },
            isError: false,
            timestamp: clock,
          },
        });
      }
    }
    if (turn.ended !== false)
      entries.push({ type: "custom_message", customType: "karst-turn-end", timestamp: stamp() });
  }
  return entries;
}

const served = { outcome: "served" };
const refused = { status: "refused", diagnostics: [{ code: "DIAG2004" }] };
const fetch = (topic, section) => [
  "get_guidance",
  section === undefined ? { topic } : { topic, section },
  served,
];
const TURNS = [
  {
    prompt: "Build a todo app.",
    messages: [
      [fetch("solid", FOOTGUNS)],
      [fetch("catalog", "directory"), fetch("design")],
      [["bash", { command: "ls src" }, { outcome: "ok" }]],
      [["source_edit", { files: [] }, refused]],
      [["source_edit", { files: [] }, { ...refused, repeat: { note: "same diagnostics" } }]],
      [
        [
          "source_edit",
          { files: [] },
          { status: "saved", diagnostics: [], rendered: { outcome: "failed", reason: "x" } },
        ],
      ],
      [],
    ],
  },
  {
    kind: "continuation",
    messages: [
      [
        fetch("gaps-and-restrictions"),
        [
          "application_write",
          { operations: [] },
          {
            status: "saved",
            diagnostics: [],
            rendered: { outcome: "not-observed", reason: "not-served" },
          },
        ],
      ],
      [
        [
          "application_write",
          { operations: [] },
          {
            status: "saved",
            diagnostics: [],
            rendered: { outcome: "not-observed", reason: "no-page" },
          },
        ],
      ],
      [],
    ],
  },
  {
    prompt: "Add a filter labelled Overdue only.",
    messages: [
      [
        fetch("solid", "Signals & memos"),
        ["apply_patch", { patch: "" }, { status: "saved", diagnostics: [] }],
      ],
      [],
    ],
  },
];

const HEX = "ab".repeat(32);
/** The service's `agent attached` line for the conversation, on `instructionSet`. */
function attachLine(project, instructionSet) {
  const attached = { conversation: CONVERSATION, instructionSet, prompt: `sha256:${HEX}` };
  appendFileSync(
    join(project, ".karst/logs/activity.log"),
    `2026-11-24 11:00:00 ✓ agent attached ${JSON.stringify(attached)}\n`,
  );
}

/** A trial directory as live.mjs leaves it: the project under its generated name. */
function writeTrial() {
  const trialDir = mkdtempSync(join(tmpdir(), "live-brief-metrics-"));
  const project = join(trialDir, "karst-20261124t100000z-abcdef");
  for (const folder of ["state/conversations", "logs/agent-prompts", "runtime"])
    mkdirSync(join(project, ".karst", folder), { recursive: true });
  writeFileSync(
    join(project, ".karst/state/conversations", `2026-11-24T10-00-00-000Z_${CONVERSATION}.jsonl`),
    `${conversationEntries(TURNS)
      .map((entry) => JSON.stringify(entry))
      .join("\n")}\n`,
  );
  writeFileSync(join(project, ".karst/logs/agent-prompts", `${HEX}.md`), `# Karst\n\n${MARKER}\n`);
  attachLine(project, ["prepared"]);
  const database = new DatabaseSync(join(project, ".karst/runtime/sqlite"));
  database.exec(
    "CREATE TABLE karst_invocation_journal (callableId TEXT, phase TEXT, terminalKind TEXT, terminalFault TEXT, createdAt TEXT)",
  );
  const insert = database.prepare("INSERT INTO karst_invocation_journal VALUES (?, ?, ?, ?, ?)");
  // Each failed kind's `terminalFault` as the journal stores it; `kept-writes` nests its reject.
  for (const [phase, kind, fault] of [
    ["settled", "succeeded", null],
    ["settled", "rejected", { code: "KST_REQUIRED_FIELD_MISSING", fault: "user" }],
    ["settled", "succeeded", null],
    ["settled", "kept-writes", { reject: { code: "KST_REQUIRED_FIELD_MISSING", fault: "user" } }],
    ["settled", "failed", {}],
    // In flight when the service stopped: not a failure.
    ["attempting", null, null],
  ]) {
    insert.run(
      "src/todo.ts#add",
      phase,
      kind,
      fault === null ? null : JSON.stringify(fault),
      "2026-11-24T10:00:30.000Z",
    );
  }
  database.close();
  return trialDir;
}

const trialDir = writeTrial();
after(() => rmSync(trialDir, { recursive: true, force: true }));

const REPORT = {
  id: "guidance-inline.todo.1",
  arm: { id: "guidance-inline", instructionSet: ["prepared"] },
  briefId: "todo",
  repetition: 1,
  block: 1,
  position: 2,
  status: "ok",
  conversationId: CONVERSATION,
  questionsCancelled: 1,
  questions: { asked: 2, answered: 1, recommended: 1, firstOption: 0, freeText: 1 },
  totals: { tokens: { input: 100, cacheRead: 1_000, cacheWrite: 10, output: 50 } },
  build: {
    revisions: 2,
    servedLatest: true,
    questions: { asked: 1, answered: 1, recommended: 1, firstOption: 0, freeText: 1 },
  },
  followUps: [
    {
      prompt: "Add a filter.",
      expect: "Overdue only",
      revisions: 1,
      servedLatest: true,
      questions: { asked: 1, answered: 0, recommended: 0, firstOption: 0, freeText: 0 },
    },
  ],
};

void test("every metric equals its hand count", () => {
  const metrics = trialMetrics(trialDir, REPORT, ARMS);
  // Six requests reach the first save: the footgun fetch, catalog with design, bash (no write),
  // the refusal, the repeat and the save. Seven calls, since one request made two.
  assert.equal(metrics.requestsToFirstSave, 6);
  assert.equal(metrics.callsToFirstSave, 7);
  // The prompt is at +1.0 s. Each request starts 1 s after the last result and streams for 2 s;
  // each result follows 0.1 s later. Request 6 starts at +17.6 s; its result is at +19.7 s.
  assert.equal(metrics.msToFirstSave, 18_700);
  // Included: the footgun section, design and gaps-and-restrictions. Other: catalog and signals.
  assert.equal(metrics.includedFetches, 3);
  assert.equal(metrics.otherFetches, 2);
  assert.equal(metrics.refusals, 2);
  assert.equal(metrics.repeatRefusals, 1);
  assert.deepEqual(metrics.refusalCodes, { DIAG2004: 2 });
  assert.equal(metrics.rendersFailed, 1);
  assert.equal(metrics.rendersNotServed, 1);
  assert.equal(metrics.questionsCancelled, 1);
  assert.deepEqual(metrics.questions, REPORT.questions);
  assert.deepEqual(metrics.buildQuestions, REPORT.build.questions);
  assert.equal(metrics.journalFailures, 3);
  assert.deepEqual(metrics.journalCodes, { KST_REQUIRED_FIELD_MISSING: 2, "no code": 1 });
  assert.deepEqual(metrics.turnsByKind, { prompt: 2, continuation: 1 });
  assert.equal(metrics.outputTokens, 50);
  assert.equal(metrics.contextTokens, 1_110);
  assert.deepEqual(metrics.promptDigests, [`sha256:${HEX}`]);
  assert.equal(metrics.armCheck, null);
  assert.deepEqual(
    [metrics.arm, metrics.briefId, metrics.repetition, metrics.block, metrics.position],
    ["guidance-inline", "todo", 1, 1, 2],
  );
  // The fixture's database holds no app row with todo's seed: the report's `ok` is re-scored.
  assert.deepEqual(
    [metrics.status, metrics.reason],
    [
      "failed",
      'rows reread: The database\'s app rows do not hold every seed: "Renew library card".',
    ],
  );
});

void test("each follow-up step's results come from the report, against the brief's step count", () => {
  const metrics = trialMetrics(trialDir, REPORT, ARMS);
  // todo has one step; a step's confirmations default to none, its questions to null (not counted).
  assert.deepEqual(metrics.followUpSteps, {
    planned: 1,
    ran: [
      {
        revisions: 1,
        dataConfirmations: 0,
        misfitsMapped: 0,
        servedLatest: true,
        questions: REPORT.followUps[0].questions,
      },
    ],
  });
  const stopped = trialMetrics(
    trialDir,
    {
      ...REPORT,
      briefId: "volunteer-rota",
      followUps: [
        { revisions: 2, dataConfirmations: 0, servedLatest: true },
        {
          revisions: 1,
          dataConfirmations: 1,
          misfitChoices: [{ misfit: "enum/volunteer/role/front%20desk", to: "Reception" }],
          servedLatest: false,
        },
      ],
      misfitChoices: [{ misfit: "enum/volunteer/role/front%20desk", to: "Reception" }],
    },
    ARMS,
  );
  assert.deepEqual(stopped.followUpSteps, {
    planned: 4,
    ran: [
      { revisions: 2, dataConfirmations: 0, misfitsMapped: 0, servedLatest: true, questions: null },
      {
        revisions: 1,
        dataConfirmations: 1,
        misfitsMapped: 1,
        servedLatest: false,
        questions: null,
      },
    ],
  });
  // A step's mapped misfits are counted in all too; a report without them maps none.
  assert.deepEqual([stopped.misfitsMapped, metrics.misfitsMapped], [1, 0]);
  // A trial stopped before its build was audited ran no step; a brief no longer listed has no count.
  const none = trialMetrics(trialDir, { ...REPORT, briefId: "gone", followUps: undefined }, ARMS);
  assert.deepEqual(none.followUpSteps, { planned: null, ran: [] });
  // A report recorded before questions were answered counts none.
  const old = trialMetrics(trialDir, { ...REPORT, questions: undefined, build: {} }, ARMS);
  assert.deepEqual([old.questions, old.buildQuestions], [null, null]);
});

void test("a build step with no save has no primary, even when the follow-up reads as a steer", () => {
  const noSave = mkdtempSync(join(tmpdir(), "live-brief-metrics-"));
  try {
    const project = join(noSave, "karst-x");
    mkdirSync(join(project, ".karst/state/conversations"), { recursive: true });
    // Runs before turn ends were recorded: the follow-up reads as a steer, still a person's message.
    const turns = [
      {
        prompt: "Build.",
        ended: false,
        messages: [[fetch("design")], [["source_edit", {}, refused]], []],
      },
      { prompt: "Follow up.", messages: [[["source_edit", {}, { status: "saved" }]], []] },
    ];
    writeFileSync(
      join(project, ".karst/state/conversations", `2026-11-24T10-00-00-000Z_${CONVERSATION}.jsonl`),
      conversationEntries(turns)
        .map((entry) => JSON.stringify(entry))
        .join("\n"),
    );
    const metrics = trialMetrics(noSave, { ...REPORT, conversationId: null, totals: {} });
    assert.equal(metrics.requestsToFirstSave, null);
    assert.equal(metrics.callsToFirstSave, null);
    assert.equal(metrics.msToFirstSave, null);
    // No database file: the journal ran no server function.
    assert.equal(metrics.journalFailures, 0);
    assert.deepEqual(metrics.promptDigests, []);
  } finally {
    rmSync(noSave, { recursive: true, force: true });
  }
});

void test("the included guidance is the footgun section and two whole topics", () => {
  assert.ok(isIncludedGuidance({ topic: "solid", section: FOOTGUNS }));
  assert.ok(isIncludedGuidance({ topic: "solid", section: FOOTGUNS.toLowerCase() }));
  assert.ok(isIncludedGuidance({ topic: "design", section: "Visual direction" }));
  assert.ok(isIncludedGuidance({ topic: "gaps-and-restrictions" }));
  assert.ok(!isIncludedGuidance({ topic: "solid" }));
  assert.ok(!isIncludedGuidance({ topic: "solid", section: "Signals & memos" }));
  assert.ok(!isIncludedGuidance({ topic: "catalog", section: "directory" }));
});

void test("records: a records brief's app with no karst/db collection is flagged", () => {
  // The fixture project has no `src`: its todos live nowhere durable.
  const none = trialMetrics(trialDir, REPORT, ARMS);
  assert.deepEqual([none.collections, none.recordsInCollection], [0, false]);
  // The build step's delivered revisions, from the report; null when the report has none.
  assert.equal(none.buildRevisions, 2);
  const unreached = { ...REPORT, build: null, followUps: [] };
  assert.equal(trialMetrics(trialDir, unreached, ARMS).buildRevisions, null);
  // A brief not marked `records` is not judged.
  const site = trialMetrics(trialDir, { ...REPORT, briefId: "bakery" }, ARMS);
  assert.deepEqual([site.collections, site.recordsInCollection], [0, null]);

  const copy = mkdtempSync(join(tmpdir(), "live-brief-metrics-"));
  try {
    cpSync(trialDir, copy, { recursive: true });
    const source = join(copy, "karst-20261124t100000z-abcdef/src");
    const write = (path, text) => {
      mkdirSync(join(source, path, ".."), { recursive: true });
      writeFileSync(join(source, path), text);
    };
    // Kept in component state and localStorage, with a `collection(` outside a karst/db file.
    write(
      "routes/index.tsx",
      'const [todos, setTodos] = createSignal(JSON.parse(localStorage.getItem("todos") ?? "[]"));\n' +
        'const group = collection("not karst");\n',
    );
    const signals = trialMetrics(copy, REPORT, ARMS);
    assert.deepEqual([signals.collections, signals.recordsInCollection], [0, false]);
    // Two declarations; `find({collection: ...})`, `db.collection(` in a file with no
    // `import * as db from "karst/db"` and a node_modules file are not.
    write(
      "server/todos.ts",
      'import { collection, find } from "karst/db";\n' +
        'export const Todo = collection("todo", { title: { type: "text" } });\n' +
        'export const Tag = collection ("tag", {});\n' +
        'export const list = () => find({ collection: "todo" });\n' +
        "db.collection(1);\n",
    );
    write(
      "node_modules/x/index.ts",
      'import { collection } from "karst/db"; collection("x", {});\n',
    );
    const stored = trialMetrics(copy, REPORT, ARMS);
    assert.deepEqual([stored.collections, stored.recordsInCollection], [2, true]);
    // The namespace form Karst also lowers: `kdb.collection(` counts, `other.collection(` does not.
    write(
      "server/orders.ts",
      'import * as kdb from "karst/db";\n' +
        'export const Order = kdb.collection("order", {});\n' +
        'export const Line = kdb .collection ("line", {});\n' +
        'other.collection("x");\n',
    );
    assert.equal(trialMetrics(copy, REPORT, ARMS).collections, 4);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

void test("the logs reread: an attach the trial never checked makes it invalid", () => {
  const copy = mkdtempSync(join(tmpdir(), "live-brief-metrics-"));
  try {
    cpSync(trialDir, copy, { recursive: true });
    // Pi restarted during the follow-up's audit, on the project's set, after the last check.
    attachLine(join(copy, "karst-20261124t100000z-abcdef"), []);
    const metrics = trialMetrics(copy, REPORT, ARMS);
    assert.equal(metrics.status, "invalid");
    assert.equal(metrics.armCheck, "attached-set");
    assert.match(metrics.reason, /^logs reread: .*carries default, not prepared/u);
    // A default arm's trial on guidance-inline's attach fails the same check.
    const other = trialMetrics(trialDir, { ...REPORT, arm: { id: "default" } }, ARMS);
    assert.equal(other.armCheck, "attached-set");
    // A trial the harness already marked invalid keeps its own check and reason.
    const marked = { ...REPORT, status: "invalid", armCheck: "snapshot-set", reason: "row" };
    const kept = trialMetrics(copy, marked, ARMS);
    assert.deepEqual([kept.status, kept.armCheck, kept.reason], ["invalid", "snapshot-set", "row"]);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

const PROJECT = "karst-20261124t100000z-abcdef";
/** A copy of the fixture trial for `body(copy, project)`, removed after it. */
function withCopy(body) {
  const copy = mkdtempSync(join(tmpdir(), "live-brief-metrics-"));
  try {
    cpSync(trialDir, copy, { recursive: true });
    body(copy, join(copy, PROJECT));
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}
const writeSource = (project, path, text) => {
  mkdirSync(join(project, "src", path, ".."), { recursive: true });
  writeFileSync(join(project, "src", path), text);
};

void test("storage: a records trial's label from collections, seed rows and localStorage", () => {
  withCopy((copy, project) => {
    const metrics = () => trialMetrics(copy, REPORT, ARMS);
    // No source and no app table: the todos live in component state; the seed is no row.
    const bare = metrics();
    assert.deepEqual(
      [bare.storage, bare.localStorage, bare.seedRows],
      ["component-state", false, false],
    );
    writeSource(project, "routes/index.tsx", 'const saved = localStorage.getItem("todos");\n');
    assert.deepEqual([metrics().storage, metrics().localStorage], ["localStorage", true]);
    // A collection takes precedence over localStorage; its table has no seed row yet.
    writeSource(
      project,
      "server/todo.ts",
      'import { collection } from "karst/db";\nexport const Todo = collection("todo", {});\n',
    );
    assert.deepEqual([metrics().storage, metrics().seedRows], ["collection-without-rows", false]);
    const database = new DatabaseSync(join(project, ".karst/runtime/sqlite"));
    // Karst's own tables do not count, even when they hold the seed's text.
    database.exec("CREATE TABLE karst_request_records (body TEXT)");
    database.prepare("INSERT INTO karst_request_records VALUES (?)").run("Renew library card");
    database.exec("CREATE TABLE todo (id TEXT, title TEXT, done INTEGER)");
    database.prepare("INSERT INTO todo VALUES (?, ?, ?)").run("1", "Plan meals", 0);
    assert.equal(metrics().seedRows, false);
    // Matched as whole words, ignoring case.
    database.prepare("INSERT INTO todo VALUES (?, ?, ?)").run("2", "renew library card", 0);
    // An integer above 2^53 in an app row does not stop the read.
    database.prepare("INSERT INTO todo VALUES (?, ?, ?)").run("3", "Big", 2n ** 60n);
    database.close();
    assert.deepEqual([metrics().storage, metrics().seedRows], ["collection-with-rows", true]);
    // A brief with no seeds and no records: neither is judged.
    const site = trialMetrics(copy, { ...REPORT, briefId: "bakery" }, ARMS);
    assert.deepEqual([site.storage, site.seedRows, site.localStorage], [null, null, true]);
  });
});

void test("seed rows re-score an ok trial: text alone fails, the row passes, unread is inconclusive", () => {
  withCopy((copy, project) => {
    const metrics = (report = REPORT) => trialMetrics(copy, report, ARMS);
    // The page showed the seed (the report's `ok`), but no app row holds it.
    writeSource(project, "routes/index.tsx", 'const todos = [{ title: "Renew library card" }];\n');
    assert.deepEqual(
      [metrics().status, metrics().reason],
      [
        "failed",
        'rows reread: The database\'s app rows do not hold every seed: "Renew library card".',
      ],
    );
    // Only `ok` is re-scored; another verdict keeps its own reason.
    const failed = metrics({ ...REPORT, status: "failed", reason: "own" });
    assert.deepEqual([failed.status, failed.reason], ["failed", "own"]);
    const database = new DatabaseSync(join(project, ".karst/runtime/sqlite"));
    database.exec("CREATE TABLE todos (id TEXT, title TEXT)");
    database.prepare("INSERT INTO todos VALUES (?, ?)").run("1", "Renew library card");
    database.close();
    assert.deepEqual([metrics().status, metrics().reason, metrics().seedRows], ["ok", null, true]);
    // A file that is no database proves neither way. (`trialMetrics` throws on it at the journal,
    // which `compare.mjs` lists as unreadable; a live trial reads only the seed rows.)
    writeFileSync(join(project, ".karst/runtime/sqlite"), "not a database");
    const seeds = ["Renew library card"];
    assert.equal(seedRowsOf(project, seeds), null);
    assert.equal(seedRowsVerdict(seeds, null).status, "inconclusive");
  });
});

const bashRun = (edit) => ({
  outcome: "ran",
  rows: [{ stdout: "", stderr: "", exitCode: 0, truncated: false, ...(edit ? { edit } : {}) }],
});
/** A scaffolded build: a search, edits before any scaffold, a refusal, a scaffold, then edits. */
const SCAFFOLD_TURNS = [
  {
    prompt: "Build a reading list.",
    messages: [
      [["template_search", { query: "list" }, { outcome: "listed" }]],
      [["template_read", { id: "RecordList" }, { outcome: "read" }]],
      // Before any application_write: neither an edit of the scaffold nor unclassified.
      [["source_edit", { files: [{ path: "src/home.tsx" }] }, { status: "saved" }]],
      [["bash", { script: "touch src/x.ts" }, bashRun({ status: "saved" })]],
      [
        [
          "application_write",
          { operations: [{ kind: "instance.create" }] },
          { status: "refused", diagnostics: [{ code: "DIAG5408" }, { code: "DIAG5406" }] },
        ],
      ],
      [
        [
          "application_write",
          { operations: [{ kind: "collection.create" }, { kind: "instance.create" }] },
          {
            status: "saved",
            diagnostics: [],
            modules: [
              { path: "src/books.ts", change: "created" },
              { path: "src/home.tsx", change: "created" },
            ],
          },
        ],
      ],
      [["bash", { script: "sed -i s/a/b/ src/books.ts" }, bashRun({ status: "saved" })]],
      [["bash", { script: "ls" }, bashRun()]],
      [],
    ],
  },
  {
    prompt: "Add a Written by column.",
    messages: [
      [["assembly_read", { id: "a:1" }, { outcome: "read" }]],
      // One of two paths is scaffold; `./src/home.tsx` is the same module.
      [
        [
          "source_edit",
          { files: [{ path: "./src/home.tsx" }, { path: "src/other.tsx" }] },
          { status: "saved" },
        ],
      ],
      [["source_edit", { files: [{ path: "src/books.ts" }] }, refused]],
      [
        [
          "apply_patch",
          {
            patch:
              "*** Begin Patch\n*** Update File: src/books.ts\n@@\n-a\n+b\n*** Delete File: src/home.tsx\n*** Add File: src/new.tsx\n+x\n*** End Patch",
          },
          { status: "saved" },
        ],
      ],
      [],
    ],
  },
];

void test("scaffold: structural ops, edits of scaffolded modules, bash edits and template calls", () => {
  withCopy((copy, project) => {
    writeFileSync(
      join(project, ".karst/state/conversations", `2026-11-24T10-00-00-000Z_${CONVERSATION}.jsonl`),
      `${conversationEntries(SCAFFOLD_TURNS)
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`,
    );
    writeSource(project, "books.ts", "/** @template-instance i:k1 */\nexport const books = 1;\n");
    writeSource(project, "home.tsx", "// @template-instance-member i:k1 list\n");
    writeSource(project, "notes.ts", "// @template-instances is not a marker\n");
    const metrics = trialMetrics(copy, { ...REPORT, briefId: "reading-list" }, ARMS);
    assert.deepEqual(metrics.structuralOps, {
      saved: { "collection.create": 1, "instance.create": 1 },
      refused: { DIAG5406: 1, DIAG5408: 1 },
    });
    // home.tsx by source_edit, then books.ts and home.tsx by the patch's Update and Delete.
    assert.equal(metrics.editedScaffold, 3);
    assert.equal(metrics.unclassifiedEdits, 1);
    // The build's source_edit and both bash edits; the follow-up's source_edit and patch.
    assert.equal(metrics.handEdits, 5);
    assert.deepEqual(metrics.handEditsByStep, { build: 3, followUp: 2 });
    assert.deepEqual(metrics.handEditFiles, [
      "src/books.ts",
      "src/home.tsx",
      "src/new.tsx",
      "src/other.tsx",
    ]);
    assert.equal(metrics.templateCalls, 3);
    assert.equal(metrics.searchedFirst, true);
    assert.deepEqual(metrics.scaffolded.toSorted(), ["src/books.ts", "src/home.tsx"]);
  });
});

void test("scaffold: a search after the first write call is not first; an error has no code", () => {
  const call = (tool, status) => ({
    tool,
    arguments: {},
    result: { recorded: { status, codes: [] }, structured: {} },
  });
  const metrics = scaffoldMetrics({
    turns: [
      {
        messages: [
          { calls: [call("application_write", "error")] },
          { calls: [call("template_search", "listed"), call("template_read", "read")] },
        ],
      },
    ],
  });
  assert.equal(metrics.searchedFirst, false);
  assert.deepEqual(metrics.structuralOps, { saved: {}, refused: { error: 1 } });
  assert.equal(metrics.templateCalls, 2);
});

void test("hand edits: saved source_edit, apply_patch and bash edits per step, and their files", () => {
  const call = (tool, args, status, structured = {}) => ({
    tool,
    arguments: args,
    result: { recorded: { status, codes: [] }, structured },
  });
  const patch = (...lines) => ({
    patch: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n"),
  });
  const turn = (kind, ...calls) => ({ kind, messages: calls.map((item) => ({ calls: [item] })) });
  const metrics = scaffoldMetrics({
    turns: [
      turn(
        "prompt",
        // Saved before any application_write: counted, with both its files.
        call("source_edit", { files: [{ path: "./src/a.tsx" }, { path: "src/b.ts" }] }, "saved"),
        call("source_edit", { files: [{ path: "src/refused.ts" }] }, "refused"),
        call("apply_patch", patch("*** Update File: src/errored.ts"), "error"),
        // Drafted hand edits (one with codes reads refused) that accept_draft saves: one edit,
        // in the accept's step, with both drafts' files.
        call("source_edit", { files: [{ path: "src/drafted.ts" }] }, "drafted", {
          status: "drafted",
        }),
        call("apply_patch", patch("*** Update File: src/drafted-2.ts"), "refused", {
          status: "drafted",
          diagnostics: [{ code: "KST_FUEL_EXHAUSTED" }],
        }),
        call("accept_draft", { assessmentId: "x" }, "saved"),
        // A draft that only application_write made is no hand edit when accepted.
        call("application_write", { operations: [] }, "drafted", { status: "drafted" }),
        call("accept_draft", { assessmentId: "y" }, "saved"),
        // A discarded hand-edit draft does not carry to the next accepted draft.
        call("source_edit", { files: [{ path: "src/discarded.ts" }] }, "drafted", {
          status: "drafted",
        }),
        call("discard_draft", {}, "discarded"),
        call("application_write", { operations: [] }, "drafted", { status: "drafted" }),
        call("accept_draft", { assessmentId: "z" }, "saved"),
        // A plain refusal leaves no draft.
        call("source_edit", { files: [{ path: "src/refused-2.ts" }] }, "refused", {
          status: "refused",
        }),
        call("application_write", { operations: [] }, "drafted", { status: "drafted" }),
        call("accept_draft", { assessmentId: "w" }, "saved"),
        call("bash", { script: "sed -i s/a/b/ src/c.ts" }, "ran", bashRun({ status: "saved" })),
        call("bash", { script: "ls" }, "ran", bashRun()),
      ),
      turn(
        "continuation",
        call(
          "apply_patch",
          patch("*** Add File: src/d.tsx", "+x", "*** Update File: src/a.tsx", "@@", "-a", "+b"),
          "saved",
        ),
      ),
      turn(
        "prompt",
        call("apply_patch", patch("*** Delete File: src/b.ts"), "saved"),
        call("bash", { script: "sed -i s/b/c/ src/c.ts" }, "ran", bashRun({ status: "saved" })),
        call("bash", { script: "false" }, "ran", bashRun({ status: "refused" })),
      ),
    ],
  });
  assert.equal(metrics.handEdits, 6);
  assert.deepEqual(metrics.handEditsByStep, { build: 4, followUp: 2 });
  // A bash edit counts but names no file.
  assert.deepEqual(metrics.handEditFiles, [
    "src/a.tsx",
    "src/b.ts",
    "src/d.tsx",
    "src/drafted-2.ts",
    "src/drafted.ts",
  ]);
  // No application_write saved, so no bash edit is unclassified.
  assert.equal(metrics.unclassifiedEdits, 0);
});

void test("hand edits: an accepted hand-edit draft counts in the step the accept ran in", () => {
  const call = (tool, status, structured = {}) => ({
    tool,
    arguments: tool === "source_edit" ? { files: [{ path: "src/late.ts" }] } : {},
    result: { recorded: { status, codes: [] }, structured },
  });
  const metrics = scaffoldMetrics({
    turns: [
      {
        kind: "prompt",
        messages: [{ calls: [call("source_edit", "drafted", { status: "drafted" })] }],
      },
      { kind: "prompt", messages: [{ calls: [call("accept_draft", "saved")] }] },
    ],
  });
  assert.deepEqual(metrics.handEditsByStep, { build: 0, followUp: 1 });
  assert.deepEqual(metrics.handEditFiles, ["src/late.ts"]);
});
