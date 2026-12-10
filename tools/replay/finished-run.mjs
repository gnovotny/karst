/**
 * Readers of a finished run in a dogfood project (design 3.1): the conversation file, the activity
 * log, the app's invocation journal, the grants' system prompts and the first accepted revision.
 * None writes into the project: a store SQLite would write beside (the journal with a `-wal`, the
 * accepted history) is copied to a temporary folder and read there.
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import { outcomeOf } from "../../packages/chat/src/replay.ts";
import { callId } from "./scenario.mjs";

const REPOSITORY = new URL("../../", import.meta.url);
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const conversationsDirectory = (project) => join(project, ".karst", "state", "conversations");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const readJsonIfPresent = (path) => (existsSync(path) ? readJson(path) : undefined);

/** A result's outcome as a scenario records it: without `replayed`, which only a replay's own result has. */
function recordedOutcome({ replayed: _replayed, ...recorded }) {
  return recorded;
}

/** The project's `karst.config.json` and `.karst/starter.json`, each `undefined` when absent. */

export const projectSettings = (project) => ({
  config: readJsonIfPresent(join(project, "karst.config.json")),
  starter: readJsonIfPresent(join(project, ".karst", "starter.json")),
});

/** Each conversation file of the project, `{id, file}` in file-name order; `id` is its uuid. */
export function conversationsOf(project) {
  const directory = conversationsDirectory(project);
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith(".jsonl"))
    .sort()
    .map((name) => ({ id: name.slice(name.indexOf("_") + 1, -".jsonl".length), file: name }));
}

/**
 * The conversation `wanted` names (its uuid or file name), or the project's only one. Throws when
 * none matches, or when `wanted` is omitted and the project holds several, listing them.
 */
export function pickConversation(project, wanted) {
  const all = conversationsOf(project);
  const list = () => all.map(({ file }) => `  ${file}`).join("\n");
  if (all.length === 0) throw new Error(`${project} holds no conversation file`);
  if (wanted === undefined) {
    if (all.length === 1) return all[0];
    throw new Error(
      `${project} holds ${String(all.length)} conversations; pass --conversation ID:\n${list()}`,
    );
  }
  const found = all.find(({ id, file }) => id === wanted || file === wanted);
  if (found === undefined)
    throw new Error(`no conversation ${wanted}; the project holds:\n${list()}`);
  return found;
}

const PAGE_CONTEXT = /\s*<karst-page-context>[\s\S]*?<\/karst-page-context>\s*$/u;
/** The first line of an automatic continuation's text (`plan-continuation.ts`). */
const CONTINUATION = "Automatic continuation; the person did not write this message.";
const countOf = (content, test) => (Array.isArray(content) ? content.filter(test).length : 0);
const textOf = (content, type, field) =>
  typeof content === "string"
    ? type === "text"
      ? content
      : ""
    : (content ?? [])
        .filter((part) => part.type === type && part.redacted !== true)
        .map((part) => part[field])
        .filter((text) => typeof text === "string" && text !== "")
        .join("\n\n");

/** The accepted record and head a saved write's result names, for the activity log's lines. */
function savedOf(structured) {
  const snapshot = structured?.savedBasis?.snapshot;
  return isRecord(snapshot)
    ? { record: snapshot.accepted?.acceptedRecordId, head: snapshot.head?.projectId }
    : undefined;
}

/**
 * The entries of the conversation's current branch, in order. Pi writes a tree: each entry names
 * its `parentId`, and a rewind (Helm's tree navigation) continues from an earlier entry, so the
 * file also holds abandoned branches. The current branch is the chain from the last entry back to
 * the root. The `session` header and entries with no `id` are kept; a file whose entries name no
 * parent is read in file order.
 */
function currentBranch(entries) {
  if (!entries.some((entry) => typeof entry.parentId === "string")) return entries;
  const byId = new Map(
    entries.filter((entry) => entry.id !== undefined).map((entry) => [entry.id, entry]),
  );
  const chain = new Set();
  for (
    let entry = entries.findLast((item) => item.id !== undefined && item.type !== "session");
    entry !== undefined && !chain.has(entry);
    entry = typeof entry.parentId === "string" ? byId.get(entry.parentId) : undefined
  )
    chain.add(entry);
  return entries.filter(
    (entry) => entry.type === "session" || entry.id === undefined || chain.has(entry),
  );
}

/**
 * The conversation's current branch as turns. A turn is one user prompt with the assistant
 * messages and tool results up to the next prompt:
 *
 *     {id, file, project, model, turns: [{kind, prompt, details?, route?, images?, at, end,
 *      messages: [{at, end, ms?, model, stopReason, text?, reasoning?, redacted?, calls: [{id,
 *      step, toolCallId, tool, arguments, result?}]}]}]}
 *
 * `kind` is `prompt` (the person's), `continuation` (Karst's automatic continuation: a
 * `karst-continuation` message, whose `details` the turn keeps, or a user message that starts
 * with its header) or `steer` (a
 * person's message with no `karst-turn-end` since the previous prompt: sent while the run went
 * on). `prompt` is the text without the page-context block Karst appends; `route` is the page's
 * route when it was sent; `images` counts the images it carried, which no reader keeps. Times are
 * epoch milliseconds: a turn runs from `at` to `end`, the run's end its `karst-turn-end` records,
 * else its last message's end; a message runs from `at` (its request) to `end` (its last byte),
 * `ms` is its recorded `durationMs`, and `redacted` counts its redacted reasoning parts. A call's
 * `id` is `callId(turn, step)`; its `result` is `{at, ms, isError, content, recorded, structured,
 * saved?, repeat?}`, where `content` is the result's content blocks (what the model read),
 * `recorded` is `outcomeOf` the result, `structured` the result's structured content (an object;
 * `{}` when it has none), `saved` the accepted record and head a saved write names and `repeat`
 * true on a refusal that repeats the previous one's diagnostics. A call with no result (an
 * interrupted run) has no `result`.
 */
export function readConversation(project, wanted) {
  const { id, file } = pickConversation(project, wanted);
  const path = join(conversationsDirectory(project), file);
  const entries = readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, index) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new Error(`${file}: line ${String(index + 1)} is not JSON`);
      }
    });
  const turns = [];
  const calls = new Map();
  const models = new Set();
  let session;
  let route;
  let ended = true;
  const startTurn = (kind, content, at, details) => {
    const text = textOf(content, "text", "text");
    const block = /<karst-page-context>[\s\S]*?Route: ("(?:[^"\\]|\\.)*")/u.exec(text)?.[1];
    const images = countOf(content, (part) => part.type === "image");
    turns.push({
      kind: kind ?? (text.startsWith(CONTINUATION) ? "continuation" : ended ? "prompt" : "steer"),
      prompt: text.replace(PAGE_CONTEXT, ""),
      ...(isRecord(details) ? { details } : {}),
      ...((route ?? block) === undefined ? {} : { route: route ?? JSON.parse(block) }),
      ...(images === 0 ? {} : { images }),
      at,
      messages: [],
      steps: 0,
    });
    route = undefined;
    ended = false;
  };
  for (const entry of currentBranch(entries)) {
    if (entry.type === "session") session = entry;
    if (entry.type === "model_change") models.add(`${entry.provider}/${entry.modelId}`);
    if (entry.type === "custom" && entry.customType === "karst-page-context")
      route = entry.data?.judged?.context?.snapshot?.route ?? route;
    if (entry.type === "custom_message" && entry.customType === "karst-continuation")
      startTurn("continuation", entry.content, Date.parse(entry.timestamp), entry.details);
    if (entry.type === "custom_message" && entry.customType === "karst-turn-end") {
      ended = true;
      const ends = (Array.isArray(entry.details?.ends) ? entry.details.ends : [])
        .map((end) => end?.endedAt)
        .filter((at) => typeof at === "number");
      const turn = turns.at(-1);
      if (turn !== undefined)
        turn.end = ends.length === 0 ? Date.parse(entry.timestamp) : Math.max(...ends);
    }
    if (entry.type !== "message") continue;
    const message = entry.message;
    const at =
      typeof message.timestamp === "number" ? message.timestamp : Date.parse(entry.timestamp);
    if (message.role === "user") startTurn(undefined, message.content, at);
    else if (message.role === "assistant") {
      const turn = turns.at(-1);
      if (turn === undefined)
        throw new Error(`${file}: an assistant message before the first prompt`);
      const text = textOf(message.content, "text", "text");
      const reasoning = textOf(message.content, "thinking", "thinking");
      const redacted = countOf(
        message.content,
        (part) => part.type === "thinking" && part.redacted === true,
      );
      const model = `${String(message.provider)}/${String(message.model)}`;
      models.add(model);
      turn.messages.push({
        at,
        end: Date.parse(entry.timestamp),
        ...(typeof message.durationMs === "number" ? { ms: message.durationMs } : {}),
        model,
        stopReason: message.stopReason,
        ...(text === "" ? {} : { text }),
        ...(reasoning === "" ? {} : { reasoning }),
        ...(redacted === 0 ? {} : { redacted }),
        calls: (Array.isArray(message.content) ? message.content : [])
          .filter((part) => part.type === "toolCall")
          .map((part) => {
            turn.steps += 1;
            const call = {
              id: callId(turns.length, turn.steps),
              step: turn.steps,
              toolCallId: part.id,
              tool: part.name,
              arguments: part.arguments,
            };
            calls.set(part.id, call);
            return call;
          }),
      });
    } else if (message.role === "toolResult") {
      const call = calls.get(message.toolCallId);
      if (call === undefined)
        throw new Error(`${file}: a ${String(message.toolName)} result answers no recorded call`);
      const structured = message.details?.result?.structuredContent ?? message.details;
      const saved = savedOf(structured);
      call.result = {
        at,
        ...(typeof message.durationMs === "number" ? { ms: message.durationMs } : {}),
        isError: message.isError === true,
        content: Array.isArray(message.content) ? message.content : [],
        recorded: recordedOutcome(
          outcomeOf({ isError: message.isError, structuredContent: structured }),
        ),
        structured: isRecord(structured) ? structured : {},
        ...(isRecord(message.details?.result?._meta) ? { meta: message.details.result._meta } : {}),
        ...(saved === undefined ? {} : { saved }),
        ...(isRecord(structured?.repeat) ? { repeat: true } : {}),
      };
    }
  }
  // The chat's name: Pi's last `session_info` entry, on any branch.
  const name = entries.findLast(
    (entry) => entry.type === "session_info" && typeof entry.name === "string" && entry.name !== "",
  )?.name;
  for (const turn of turns) {
    delete turn.steps;
    turn.end ??= turn.messages.at(-1)?.end ?? turn.at;
  }
  return {
    id,
    file,
    project: typeof session?.cwd === "string" ? basename(session.cwd) : basename(project),
    model: [...models].join(", "),
    ...(name === undefined ? {} : { name }),
    turns,
  };
}

const STAMP = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d) (\S+) (.*)$/u;
const QUARTER_HOUR = 15 * 60_000;

/**
 * The lines of `.karst/logs/activity.log`, each `{at, mark, message, detail?}`; `detail` is the
 * line's trailing JSON object. The log stamps whole seconds in the recording host's local time
 * (`logStamp`, `packages/cli/src/project/dev-output.ts`); that host's offset is taken from an
 * `agent-turn: finished` line, whose detail holds the turn's epoch start and wall time, and is
 * this host's offset when the log has none. Empty when the project has no log.
 */
export function readActivityLog(project) {
  const path = join(project, ".karst", "logs", "activity.log");
  if (!existsSync(path)) return [];
  const lines = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const found = STAMP.exec(line);
    if (found === null) continue;
    const [, year, month, day, hour, minute, second, mark, rest] = found;
    const fields = [year, month, day, hour, minute, second].map(Number);
    const brace = rest.indexOf(" {");
    let detail;
    try {
      detail = brace < 0 ? undefined : JSON.parse(rest.slice(brace + 1));
    } catch {
      detail = undefined;
    }
    lines.push({
      wall: Date.UTC(fields[0], fields[1] - 1, fields[2], fields[3], fields[4], fields[5]),
      local: new Date(fields[0], fields[1] - 1, fields[2], fields[3], fields[4], fields[5]),
      mark,
      message: detail === undefined ? rest : rest.slice(0, brace),
      ...(detail === undefined ? {} : { detail }),
    });
  }
  const finished = lines.find(
    (line) =>
      line.message.startsWith("agent-turn: finished") &&
      typeof line.detail?.detail?.startedAt === "number" &&
      typeof line.detail.detail.wallMs === "number",
  );
  const offset =
    finished === undefined
      ? undefined
      : Math.round(
          (finished.wall - finished.detail.detail.startedAt - finished.detail.detail.wallMs) /
            QUARTER_HOUR,
        ) * QUARTER_HOUR;
  return lines.map(({ wall, local, ...line }) => ({
    at: offset === undefined ? local.getTime() : wall - offset,
    ...line,
  }));
}

/**
 * The `serving` and `client updated` lines that delivered a saved write: the `revision N serving`
 * line of its accepted record and the first `client updated` line of its head. Each is
 * `undefined` when the log has none.
 */
export function deliveryOf(activity, saved) {
  if (saved === undefined) return {};
  return {
    serving: activity.find(
      (line) =>
        /^revision \d+ serving\b/u.test(line.message) && line.detail?.record === saved.record,
    ),
    updated: activity.find(
      (line) => line.message.startsWith("client updated") && line.detail?.project === saved.head,
    ),
  };
}

/** The app database file of a SQLite project (`SQLITE_DATABASE_RELATIVE_PATH`, project-service). */
const SQLITE_DATABASE = join(".karst", "runtime", "sqlite");

/**
 * `read(database)` over a SQLite project's app database, or `undefined` when the file is absent.
 * Without a `-wal` the file is opened read-only and immutable, so SQLite writes nothing beside it.
 * With one, SQLite would write a `-shm` beside it even read-only, so the file and its `-wal` are
 * copied to a temporary folder, read there and removed. A copy taken while a service writes may
 * be torn: read a stopped project.
 */
export function withAppDatabase(project, read) {
  const path = join(project, SQLITE_DATABASE);
  if (!existsSync(path)) return undefined;
  const copy = existsSync(`${path}-wal`)
    ? mkdtempSync(join(tmpdir(), "karst-replay-database-"))
    : undefined;
  let database;
  try {
    if (copy === undefined) {
      const location = pathToFileURL(path);
      location.searchParams.set("immutable", "1");
      database = new DatabaseSync(location, { readOnly: true });
    } else {
      copyFileSync(path, join(copy, "sqlite"));
      copyFileSync(`${path}-wal`, join(copy, "sqlite-wal"));
      database = new DatabaseSync(join(copy, "sqlite"));
    }
    return read(database);
  } finally {
    database?.close();
    if (copy !== undefined) rmSync(copy, { recursive: true, force: true });
  }
}

/**
 * The app's invocation journal: `{kind, rows}` with each row `{callable, kind, code?, at}` in
 * time order (`kind` is the terminal kind, or the phase of an unsettled row; `code` the terminal
 * fault's diagnostic code), or `{kind, note}` for another database kind, which is not read. A
 * project with no database file or no journal table yet has run no server function: `rows` is
 * empty. The file is read through `withAppDatabase`.
 */
export function readJournal(project, settings = projectSettings(project)) {
  const kind = settings.config?.data?.database?.kind ?? "sqlite";
  if (kind !== "sqlite") return { kind, note: `journal not read: ${kind}` };
  const rows = withAppDatabase(project, (database) => {
    const table = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get("karst_invocation_journal");
    if (table === undefined) return [];
    return database
      .prepare(
        "SELECT callableId, phase, terminalKind, terminalFault, createdAt FROM karst_invocation_journal",
      )
      .all()
      .map((row) => {
        const code = faultCode(row.terminalFault);
        return {
          callable: String(row.callableId),
          kind: String(row.terminalKind ?? row.phase),
          ...(code === undefined ? {} : { code }),
          at: timeOf(row.createdAt),
        };
      });
  });
  return { kind, rows: (rows ?? []).sort((left, right) => left.at - right.at) };
}

/** A stored terminal fault's diagnostic code, or undefined. */
function faultCode(terminalFault) {
  try {
    // `kept-writes` stores `{reject}` or `{fault}`; the other failed kinds the fault itself.
    const fault = terminalFault === null ? undefined : JSON.parse(terminalFault);
    const code = fault?.code ?? fault?.reject?.code ?? fault?.fault?.code;
    return code === undefined ? undefined : String(code);
  } catch {
    return undefined;
  }
}

const timeOf = (createdAt) => (typeof createdAt === "number" ? createdAt : Date.parse(createdAt));

/**
 * The journal's rows of callables that write (a `writes` effect in the row's binding), in time
 * order: `{invocationId, callable, version, args, meaning, kind?, phase, code?, at, requester?}`.
 * `kind` is the row's terminal kind, absent while it has none; `args` the row's encoded
 * arguments, unchanged; `requester` (`agent` or `person`) only when the journal records it. Empty
 * for a project with no SQLite journal.
 */
export function readJournalWrites(project) {
  const rows = withAppDatabase(project, (database) => {
    const columns = new Set(
      database
        .prepare("SELECT name FROM pragma_table_info('karst_invocation_journal')")
        .all()
        .map((column) => column.name),
    );
    if (!columns.has("encodedBinding")) return [];
    const requester = columns.has("requester") ? ", requester" : "";
    return database
      .prepare(
        `SELECT invocationId, callableId, version, encodedBinding, encodedArgs, phase, terminalKind, terminalFault, createdAt${requester} FROM karst_invocation_journal`,
      )
      .all()
      .flatMap((row) => {
        const text = String(row.encodedBinding);
        const binding = JSON.parse(text.slice(text.indexOf("\n") + 1));
        const effects = [
          ...(binding.effects?.direct ?? []),
          ...(binding.effects?.transitive ?? []),
        ];
        if (!effects.some((effect) => String(effect).startsWith("writes "))) return [];
        const code = faultCode(row.terminalFault);
        return [
          {
            invocationId: String(row.invocationId),
            callable: String(row.callableId),
            version: String(row.version),
            args: String(row.encodedArgs),
            meaning: String(binding.meaning ?? row.callableId),
            ...(row.terminalKind === null ? {} : { kind: String(row.terminalKind) }),
            phase: String(row.phase),
            ...(code === undefined ? {} : { code }),
            at: timeOf(row.createdAt),
            ...(row.requester === undefined ? {} : { requester: String(row.requester) }),
          },
        ];
      });
  });
  return (rows ?? []).sort((left, right) => left.at - right.at);
}

/**
 * Journal rows counted: `{total, kinds: {kind: n}, codes: {code: {total, callables: {callable:
 * n}}}}`. `codes` counts the rows that did not succeed, one with no fault code under `no code`.
 * Keys are in first-seen order.
 */
export function journalCounts(rows) {
  const counts = { total: rows.length, kinds: {}, codes: {} };
  for (const row of rows) {
    counts.kinds[row.kind] = (counts.kinds[row.kind] ?? 0) + 1;
    if (row.kind === "succeeded") continue;
    const code = (counts.codes[row.code ?? "no code"] ??= { total: 0, callables: {} });
    code.total += 1;
    code.callables[row.callable] = (code.callables[row.callable] ?? 0) + 1;
  }
  return counts;
}

/**
 * The journal's rows split by the run's turns: `{before, turns: [{in, after}]}`, each a
 * `journalCounts`. `before` counts the rows before the first turn; a turn's `in` the rows from its
 * `at` to its `end`, and `after` those from its end to the next turn's `at` (the last turn's: to
 * the journal's end), which a person's clicks or a later service start wrote.
 */
export function journalWindows(run, rows) {
  const first = run.turns[0]?.at ?? Number.POSITIVE_INFINITY;
  return {
    before: journalCounts(rows.filter((row) => row.at < first)),
    turns: run.turns.map((turn, index) => {
      const next = run.turns[index + 1]?.at ?? Number.POSITIVE_INFINITY;
      const end = Math.min(turn.end, next);
      return {
        in: journalCounts(
          rows.filter((row) => row.at >= turn.at && row.at <= end && row.at < next),
        ),
        after: journalCounts(rows.filter((row) => row.at > end && row.at < next)),
      };
    }),
  };
}

/**
 * The system prompt of each grant the conversation held, `{digest, text}` in grant order: each
 * `agent attached` line of the activity log names its conversation and prompt digest, and
 * `.karst/logs/agent-prompts/<hex>.md` holds that prompt's bytes.
 */
export function readPrompts(project, conversationId, activity = readActivityLog(project)) {
  const digests = [
    ...new Set(
      activity
        .filter(
          (line) =>
            line.message.startsWith("agent attached") &&
            line.detail?.conversation === conversationId &&
            typeof line.detail.prompt === "string",
        )
        .map((line) => line.detail.prompt),
    ),
  ];
  return digests.map((digest) => {
    const path = join(
      project,
      ".karst",
      "logs",
      "agent-prompts",
      `${digest.replace(/^sha256:/u, "")}.md`,
    );
    return { digest, text: existsSync(path) ? readFileSync(path, "utf8") : undefined };
  });
}

/**
 * `read(history)` over the project's accepted history, copied to a temporary folder and opened with
 * `@karst/authoring`'s read-only opener (no lease, no service), so nothing is written into the
 * project. A store this checkout's format cannot open refuses.
 */
async function withHistory(project, read) {
  const store = join(project, ".karst", "state", "accepted-history");
  if (!existsSync(store)) throw new Error(`${project} has no .karst/state/accepted-history`);
  const { register } = await import("tsx/esm/api");
  register();
  const { openAcceptedProjectHistoryReadOnlyInternal } = await import(
    new URL("packages/authoring/src/accepted-project-history/read-only-internal.ts", REPOSITORY)
      .href
  );
  const copy = await mkdtemp(join(tmpdir(), "karst-replay-history-"));
  try {
    await cp(store, copy, { recursive: true });
    let history;
    try {
      history = await openAcceptedProjectHistoryReadOnlyInternal(copy);
    } catch (error) {
      const codes = (error?.diagnostics ?? []).map((diagnostic) => diagnostic.code).join(", ");
      throw new Error(
        `the project's accepted history does not open here (${codes || String(error?.message)}): it was written by another Karst format, or is damaged; extract needs a checkout of the commit that wrote it`,
      );
    }
    try {
      return await read(history);
    } finally {
      await history.close();
    }
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

/** Every entry of `history`, `until` one returns true (then the entries read so far). */
async function historyEntries(history, until = () => false) {
  const entries = [];
  let cursor;
  do {
    const page = await history.readHistoryPage({
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    });
    entries.push(...page.entries);
    cursor = page.nextCursor ?? undefined;
  } while (!entries.some(until) && cursor !== undefined);
  return entries;
}

/** A history entry's source files as path → text; a file that is not UTF-8 text refuses. */
async function revisionFiles(history, entry) {
  const loaded = await history.loadAcceptedRevisionMaterial(entry.annotation.accepted);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  return Object.fromEntries(
    loaded.material.source.files.map((file) => {
      try {
        return [file.path, decoder.decode(file.bytes)];
      } catch {
        throw new Error(
          `${file.path} in accepted revision ${String(entry.sequence)} is not UTF-8 text`,
        );
      }
    }),
  );
}

/** The source files of the project's first accepted revision (history sequence 0), as path → text. */
export async function readFirstRevisionFiles(project) {
  return withHistory(project, async (history) => {
    const first = (await historyEntries(history, (entry) => entry.sequence === 0)).find(
      (entry) => entry.sequence === 0,
    );
    if (first === undefined)
      throw new Error("the project's accepted history has no first revision");
    return revisionFiles(history, first);
  });
}

/**
 * Every accepted revision of the project in sequence order, each `{sequence, origin, files}`:
 * `origin` as its annotation records it (`opening`, `agent`, ...), `files` path → text.
 */
export async function readRevisions(project) {
  return withHistory(project, async (history) => {
    const entries = (await historyEntries(history)).sort((a, b) => a.sequence - b.sequence);
    const revisions = [];
    for (const entry of entries)
      revisions.push({
        sequence: entry.sequence,
        origin: entry.annotation.origin,
        acceptedAt: entry.annotation.acceptedAt,
        files: await revisionFiles(history, entry),
      });
    return revisions;
  });
}

/**
 * Every `[key, value]` pair of the project's `.env` in file order, each of a repeated key's too
 * (Karst takes the first, `project-env.ts`; every value is checked), or `undefined` when it has
 * none.
 */
export function readEnv(project) {
  const path = join(project, ".env");
  if (!existsSync(path)) return undefined;
  const env = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const found = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*?)\s*$/u.exec(line);
    if (found === null) continue;
    const [, key, raw] = found;
    const quoted = /^(["'])(.*)\1$/u.exec(raw);
    env.push([key, quoted === null ? raw : quoted[2]]);
  }
  return env;
}
