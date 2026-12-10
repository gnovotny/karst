/**
 * The tests' finished-run project, laid out in a temporary folder from the hand-written files of
 * `fixtures/run/`: `.env` and `.karst/` are ignored by git, so they are written here, and the
 * app's journal database is built with `node:sqlite` rather than committed.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const HERE = new URL("./fixtures/run/", import.meta.url).pathname;
export const CONVERSATION_ID = "11111111-2222-4333-8444-555555555555";
export const CONVERSATION_FILE = `2026-01-01T10-00-00-000Z_${CONVERSATION_ID}.jsonl`;
export const PROMPT_HEX = "0f".repeat(32);
export const FIXTURE_CONVERSATION = join(HERE, "conversation.jsonl");

/** Rows of the fixture journal: `[callable, terminal kind, code, createdAt]`. */
export const JOURNAL = [
  ["src/notes.tsx#listNotes", "succeeded", null, "2026-01-01T09:59:59.500Z"],
  [
    "src/notes.tsx#listNotes",
    "rejected",
    "KST_PREVIEW_BLOCKS_DATA_ACCESS",
    "2026-01-01T10:00:09.000Z",
  ],
  ["src/notes.tsx#listNotes", "succeeded", null, "2026-01-01T10:00:12.500Z"],
  ["src/notes.tsx#addNote", "succeeded", null, "2026-01-01T10:00:20.000Z"],
  [
    "src/notes.tsx#listNotes",
    "rejected",
    "KST_PREVIEW_BLOCKS_DATA_ACCESS",
    "2026-01-01T10:05:02.000Z",
  ],
  [
    "src/notes.tsx#listTags",
    "rejected",
    "KST_PREVIEW_BLOCKS_DATA_ACCESS",
    "2026-01-01T10:05:02.001Z",
  ],
  [
    "src/notes.tsx#listNotes",
    "rejected",
    "KST_PREVIEW_BLOCKS_DATA_ACCESS",
    "2026-01-01T10:05:03.000Z",
  ],
  ["src/notes.tsx#listNotes", "succeeded", null, "2026-01-01T10:05:08.200Z"],
  ["src/notes.tsx#addNote", "rejected", "KST_REQUIRED_FIELD_MISSING", "2026-01-01T10:06:00.000Z"],
];

/** A row's binding as the journal stores it: `addNote` writes, the others read. */
const bindingOf = (callable) =>
  `karst.server-operation.v1/value\n${JSON.stringify({
    meaning: callable.replace(/^.*#/u, ""),
    effects: {
      direct: [callable.endsWith("#addNote") ? "writes note.title (exact)" : "reads note (exact)"],
      transitive: [],
    },
  })}`;

/**
 * Builds the journal database at `path`. With `wal`, it is written in WAL mode and left as a
 * running service leaves it: the rows in `<path>-wal`, not yet checkpointed, and no `-shm`.
 */
function writeJournal(path, wal) {
  const at = wal ? mkdtempSync(join(tmpdir(), "karst-replay-wal-")) : undefined;
  const database = new DatabaseSync(at === undefined ? path : join(at, "sqlite"));
  try {
    if (wal) database.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
    database.exec(
      "CREATE TABLE karst_invocation_journal (invocationId TEXT, callableId TEXT, version TEXT, encodedBinding TEXT, encodedArgs TEXT, phase TEXT, terminalKind TEXT, terminalFault TEXT, createdAt TEXT)",
    );
    const insert = database.prepare(
      "INSERT INTO karst_invocation_journal VALUES (?, ?, 'v1', ?, 'karst.server-operation.v1/tuple\n[]', 'settled', ?, ?, ?)",
    );
    JOURNAL.forEach(([callable, kind, code, createdAt], index) =>
      insert.run(
        `inv:${String(index)}`,
        callable,
        bindingOf(callable),
        kind,
        code === null ? null : JSON.stringify({ code }),
        createdAt,
      ),
    );
    if (at !== undefined) {
      // Copied while the writer is open, so the rows are still only in the WAL.
      copyFileSync(join(at, "sqlite"), path);
      copyFileSync(join(at, "sqlite-wal"), `${path}-wal`);
    }
  } finally {
    database.close();
    if (at !== undefined) rmSync(at, { recursive: true, force: true });
  }
}

/**
 * Appends `entries` to the project's conversation file as Pi does, each with an id and the
 * previous entry as its parent (or `parentId` when the entry names one: a rewind).
 */
export function appendEntries(project, entries) {
  const path = join(project, ".karst", "state", "conversations", CONVERSATION_FILE);
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  let parent = JSON.parse(lines.at(-1)).id;
  for (const [index, entry] of entries.entries()) {
    const id = `x${String(index + 1)}`;
    lines.push(JSON.stringify({ id, parentId: parent, ...entry }));
    parent = id;
  }
  writeFileSync(path, `${lines.join("\n")}\n`);
}

/** A new temporary copy of the fixture project; returns its folder. `wal`: see `writeJournal`. */
export function fixtureProject({ wal = false } = {}) {
  const project = mkdtempSync(join(tmpdir(), "karst-replay-fixture-"));
  const karst = join(project, ".karst");
  for (const folder of ["state/conversations", "logs/agent-prompts", "runtime"])
    mkdirSync(join(karst, folder), { recursive: true });
  const place = (from, to) => copyFileSync(join(HERE, from), join(project, to));
  place("karst.config.json", "karst.config.json");
  place("env", ".env");
  place("starter.json", ".karst/starter.json");
  place("activity.log", ".karst/logs/activity.log");
  place("prompt.md", `.karst/logs/agent-prompts/${PROMPT_HEX}.md`);
  place("conversation.jsonl", `.karst/state/conversations/${CONVERSATION_FILE}`);
  writeJournal(join(karst, "runtime", "sqlite"), wal);
  return project;
}
