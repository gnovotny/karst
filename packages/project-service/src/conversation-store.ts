// The project conversation store: `<karstDirectory>/state/conversations/`
// is Pi's session store (`--session-dir`) for every Pi that Karst launches. The project service
// alone writes `index.json`, which records every conversation the service created, with its owner,
// its instruction set and an application chat's policy; a stored session without an index
// row is a terminal-created chat. Pi owns session parsing; paths stay service-private and
// selection uses the persisted session id. An index whose content the service cannot read is moved
// aside with the stored conversations (`unreadable-<time>/`, `openWorkingState`), the chats start
// empty, and the notices in `set-aside/` name the working state moved aside until a Helm chat row
// is written after a chat list carried them.
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { withoutHostBlocks } from "@karst/chat/classifier-context-block";
import type { OwnedDirectory } from "@karst/os";
import { nodeOwnedDirectory } from "@karst/os/node";

import { PI_SESSION_ID_PATTERN } from "./agent-provider-command.js";
import { ROUTES, type Route } from "@karst/classifier/route-settings";
import type { ConversationOwner, ConversationPresetId } from "./conversation-policy.js";
import { piService } from "./pi-service.js";
import {
  SET_ASIDE_NOTICES,
  WorkingStateContentError,
  clearWorkingStateNotices,
  openWorkingState,
  workingStateEntries,
  type WorkingStateSetAside,
} from "./working-state.js";

export const CONVERSATION_INDEX_SCHEMA = "karst.project/conversations/5" as const;
const INDEX_FILE = "index.json";
const NAME_MAX_BYTES = 128;
const INSTRUCTION_OPTION_MAX_BYTES = 128;
/** At most this many options in a row's selection: the registry's bound (`INSTRUCTION_OPTIONS_MAX`). */
const INSTRUCTION_OPTIONS_MAX = 32;
const INSTRUCTIONS_MAX_BYTES = 8 * 1024;
const USER_ID_MAX_BYTES = 256;

const OWNERS: readonly ConversationOwner[] = ["helm", "application", "program"];

/** A row's stored preset (`conversations.open({ policy })`); no value is the standard policy. */
type ConversationRowPreset = Extract<ConversationPresetId, "reduced">;

/**
 * An application row's policy fields: its preset and overrides. A development row has none (the
 * standard policy); a program row has none either, its policy is derived at launch.
 */
export interface ConversationRowPolicy {
  readonly route?: Route;
  readonly instructions?: string;
  readonly policy?: ConversationRowPreset;
}

/**
 * One service-created conversation. `instructionSet` belongs to Helm rows, and every Helm row has
 * one: the instruction options it attaches with (`[]` the default prompt), sorted, written with the
 * row and changed only until its first message. A program or
 * application row has none and attaches with the project's, so deleting a set never blocks a chat
 * that cannot be replaced (a program's one chat, an application chat reopened by name). `name` belongs to application rows. `ownerUserId` belongs to a
 * user's program chat: its bound program's owner, set when the row is written and never changed. It
 * selects the row's policy, so a role change after that does not.
 */
export interface ConversationIndexRow extends ConversationRowPolicy {
  readonly id: string;
  readonly owner: ConversationOwner;
  readonly instructionSet?: readonly string[];
  readonly name?: string;
  readonly ownerUserId?: string;
  readonly createdAt: string;
}

export interface HelmSessionCatalogEntry {
  readonly id: string;
  readonly path: string;
  readonly name?: string;
  readonly preview: string;
  readonly created: string;
  readonly modified: string;
  readonly parentSessionId?: string;
}

export function conversationStoreDirectory(karstDirectory: string): string {
  return join(resolve(karstDirectory), "state", "conversations");
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

function missing(error: unknown): boolean {
  return errorCode(error) === "ENOENT";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function exactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
): boolean {
  const keys = Object.keys(value);
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  );
}

function boundedText(value: unknown, maxBytes: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !value.includes("\0") &&
    Buffer.byteLength(value, "utf8") <= maxBytes
  );
}

/**
 * A stored selection: option ids, bounded, in the registry's canonical order (sorted, so also
 * distinct). Every writer stores the canonical form; the registry resolves it at attach.
 */
function instructionSelection(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= INSTRUCTION_OPTIONS_MAX &&
    value.every(
      (id, index) =>
        boundedText(id, INSTRUCTION_OPTION_MAX_BYTES) &&
        (index === 0 || (value[index - 1] as string) < id),
    )
  );
}

/** Whether two stored (canonical) selections are the same: the same ids in the same order. */
export function sameStoredSelection(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.length === right.length &&
      left.every((id, index) => id === right[index]))
  );
}

function ownRow(value: unknown): ConversationIndexRow {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("conversation index row is invalid");
  const row = value as Record<string, unknown>;
  const application = row.owner === "application";
  if (
    !exactKeys(
      row,
      ["id", "owner", "createdAt"],
      ["instructionSet", "name", "ownerUserId", "route", "instructions", "policy"],
    ) ||
    typeof row.id !== "string" ||
    !PI_SESSION_ID_PATTERN.test(row.id) ||
    !(OWNERS as readonly unknown[]).includes(row.owner) ||
    (row.owner === "helm"
      ? !instructionSelection(row.instructionSet)
      : row.instructionSet !== undefined) ||
    typeof row.createdAt !== "string" ||
    Number.isNaN(Date.parse(row.createdAt)) ||
    new Date(row.createdAt).toISOString() !== row.createdAt ||
    (row.name !== undefined &&
      (row.owner !== "application" || !boundedText(row.name, NAME_MAX_BYTES))) ||
    (row.ownerUserId !== undefined &&
      (row.owner !== "program" || !boundedText(row.ownerUserId, USER_ID_MAX_BYTES))) ||
    (row.route !== undefined &&
      (!application || !(ROUTES as readonly unknown[]).includes(row.route))) ||
    (row.instructions !== undefined &&
      (!application || !boundedText(row.instructions, INSTRUCTIONS_MAX_BYTES))) ||
    (row.policy !== undefined && (!application || row.policy !== "reduced"))
  ) {
    throw new Error("conversation index row is invalid");
  }
  return Object.freeze({
    id: row.id,
    owner: row.owner as ConversationOwner,
    ...(row.instructionSet === undefined
      ? {}
      : { instructionSet: Object.freeze([...(row.instructionSet as string[])]) }),
    ...(row.name === undefined ? {} : { name: row.name as string }),
    ...(row.ownerUserId === undefined ? {} : { ownerUserId: row.ownerUserId as string }),
    ...(row.route === undefined ? {} : { route: row.route as Route }),
    ...(row.instructions === undefined ? {} : { instructions: row.instructions as string }),
    ...(row.policy === undefined ? {} : { policy: row.policy as ConversationRowPreset }),
    createdAt: row.createdAt,
  });
}

function ownIndex(value: unknown): readonly ConversationIndexRow[] {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("conversation index is invalid");
  const index = value as Record<string, unknown>;
  if (index.schema !== CONVERSATION_INDEX_SCHEMA)
    throw new Error(
      `conversation index schema ${JSON.stringify(index.schema)?.slice(0, 80) ?? "undefined"} is not ${CONVERSATION_INDEX_SCHEMA}`,
    );
  if (!exactKeys(index, ["schema", "rows"], []) || !Array.isArray(index.rows))
    throw new Error("conversation index is invalid");
  const rows = index.rows.map(ownRow);
  if (new Set(rows.map((row) => row.id)).size !== rows.length)
    throw new Error("conversation index contains duplicate ids");
  return Object.freeze(rows);
}

async function readIndexFile(path: string): Promise<readonly ConversationIndexRow[]> {
  let text: string;
  try {
    const stats = await lstat(path);
    if (!stats.isFile() || stats.isSymbolicLink())
      throw new WorkingStateContentError("conversation index is not a regular file");
    text = await readFile(path, "utf8");
  } catch (error) {
    if (missing(error)) return Object.freeze([]);
    throw error;
  }
  try {
    return ownIndex(JSON.parse(text));
  } catch (error) {
    throw new WorkingStateContentError(errorText(error), { cause: error });
  }
}

/** Read-only view for processes other than the service (the CLI). A missing index is empty. */
export function readConversationIndex(
  karstDirectory: string,
): Promise<readonly ConversationIndexRow[]> {
  return readIndexFile(join(conversationStoreDirectory(karstDirectory), INDEX_FILE));
}

function sameRow(
  left: Omit<ConversationIndexRow, "createdAt">,
  right: Omit<ConversationIndexRow, "createdAt">,
): boolean {
  return (
    left.id === right.id &&
    left.owner === right.owner &&
    sameStoredSelection(left.instructionSet, right.instructionSet) &&
    left.name === right.name &&
    left.ownerUserId === right.ownerUserId &&
    left.route === right.route &&
    left.instructions === right.instructions &&
    left.policy === right.policy
  );
}

/**
 * The index writer: one per project runtime. Writes are serialized and replace the file
 * atomically (temporary file, fsync, rename, directory fsync).
 */
export class ConversationIndex {
  private tail = Promise.resolve();
  /** The set-aside notice files a chat list carried; only these go with the next Helm row. */
  private readonly listedNotices = new Set<string>();

  private constructor(
    private readonly path: string,
    private current: readonly ConversationIndexRow[],
    private readonly directoryPort: Pick<OwnedDirectory, "openPath">,
    private readonly karstDirectory: string,
  ) {}

  /**
   * Reads the index. One whose content cannot be read (not a regular file, not JSON, not this
   * schema's rows) does not stop the service (HUMAN ruling 2026-11-24, `openWorkingState`): the
   * index and the stored conversations are moved aside, after `alongside` moved state that names
   * them (its sentence ends the reason), the notice is written, `onSetAside` hears of it, and the
   * store starts empty. An I/O failure, and a failed move, throw.
   */
  static async open(
    karstDirectory: string,
    directoryPort: Pick<OwnedDirectory, "openPath"> = nodeOwnedDirectory,
    onSetAside?: (aside: WorkingStateSetAside) => void,
    alongside?: () => Promise<string | undefined>,
  ): Promise<ConversationIndex> {
    const directory = conversationStoreDirectory(karstDirectory);
    const path = join(directory, INDEX_FILE);
    const rows = await openWorkingState({
      karstDirectory,
      directory,
      // The stored conversations first and the index last; the notices stay.
      entries: () => workingStateEntries(directory, [INDEX_FILE], [SET_ASIDE_NOTICES]),
      open: () => readIndexFile(path),
      label: "Saved chats",
      directoryPort,
      ...(onSetAside === undefined ? {} : { onSetAside }),
      ...(alongside === undefined ? {} : { alongside }),
    });
    return new ConversationIndex(path, rows, directoryPort, karstDirectory);
  }
  rows(): readonly ConversationIndexRow[] {
    return this.current;
  }

  /** A chat list carried these set-aside notice files (`readWorkingStateNotices`). */
  noticesListed(files: readonly string[]): void {
    for (const file of files) this.listedNotices.add(file);
  }

  /** Who created the conversation; undefined for a terminal-created chat (no row). */
  ownerOf(id: string): ConversationOwner | undefined {
    return this.current.find((row) => row.id === id)?.owner;
  }

  /**
   * Record a conversation before its Pi launches. An existing row with the same fields is kept
   * (its `createdAt` included); a different row for the id is refused.
   */
  register(input: Omit<ConversationIndexRow, "createdAt">): Promise<ConversationIndexRow> {
    return this.serial(async () => {
      const row = ownRow({ ...input, createdAt: new Date().toISOString() });
      const existing = this.current.find((entry) => entry.id === row.id);
      if (existing !== undefined) {
        if (sameRow(existing, row)) return existing;
        throw new Error("conversation index already records this id differently");
      }
      const next = Object.freeze([...this.current, row]);
      await this.persist(next);
      this.current = next;
      // The person started a Helm chat: the set-aside notices a list showed go.
      if (row.owner === "helm") {
        const listed = [...this.listedNotices];
        await clearWorkingStateNotices(this.karstDirectory, listed, this.directoryPort);
        for (const file of listed) this.listedNotices.delete(file);
      }
      return row;
    });
  }

  row(id: string): ConversationIndexRow | undefined {
    return this.current.find((row) => row.id === id);
  }

  /** Store the selection `instructionSet` on the Helm chat `id`; undefined when `id` is not one. */
  setInstructionSet(
    id: string,
    instructionSet: readonly string[],
  ): Promise<ConversationIndexRow | undefined> {
    return this.serial(async () => {
      const existing = this.current.find((row) => row.id === id);
      if (existing?.owner !== "helm") return undefined;
      if (sameStoredSelection(existing.instructionSet, instructionSet)) return existing;
      const row = ownRow({ ...existing, instructionSet });
      const next = Object.freeze(this.current.map((entry) => (entry.id === id ? row : entry)));
      await this.persist(next);
      this.current = next;
      return row;
    });
  }

  /** Remove a row: a conversation that never started (a refused fork's), or a deleted chat's. */
  remove(id: string): Promise<void> {
    return this.serial(async () => {
      if (!this.current.some((row) => row.id === id)) return;
      const next = Object.freeze(this.current.filter((row) => row.id !== id));
      await this.persist(next);
      this.current = next;
    });
  }

  /**
   * Open the application chat named `input.name`, or create one (unnamed without a name). The row
   * stores `route` as given: an omitted route clears a stored one, so the chat follows its override and
   * the project route; `policy` is stored the same way, an omitted one meaning the default
   * policy. An existing named row keeps its instructions unless new ones are given. Serialized, so concurrent opens of one new name join one row. The row is written before any Pi
   * launches for it.
   */
  openApplication(
    input: ConversationRowPolicy & { readonly name?: string },
  ): Promise<ConversationIndexRow> {
    return this.serial(async () => {
      const existing =
        input.name === undefined
          ? undefined
          : this.current.find((row) => row.owner === "application" && row.name === input.name);
      if (existing !== undefined) return this.replacePolicy(existing, input);
      const row = ownRow({
        id: globalThis.crypto.randomUUID(),
        owner: "application",
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.route === undefined ? {} : { route: input.route }),
        ...(input.instructions === undefined || input.instructions.length === 0
          ? {}
          : { instructions: input.instructions }),
        ...(input.policy === undefined ? {} : { policy: input.policy }),
        createdAt: new Date().toISOString(),
      });
      const next = Object.freeze([...this.current, row]);
      await this.persist(next);
      this.current = next;
      return row;
    });
  }

  /**
   * Store the route, preset and explicit instructions on the application chat `id`, as
   * {@link openApplication} does; undefined when `id` is not one.
   */
  updatePolicy(
    id: string,
    input: ConversationRowPolicy,
  ): Promise<ConversationIndexRow | undefined> {
    return this.serial(async () => {
      const existing = this.current.find((row) => row.id === id);
      return existing?.owner === "application" ? this.replacePolicy(existing, input) : undefined;
    });
  }

  private async replacePolicy(
    existing: ConversationIndexRow,
    input: ConversationRowPolicy,
  ): Promise<ConversationIndexRow> {
    const route = input.route;
    const policy = input.policy;
    // Empty instructions clear the stored ones.
    const instructions =
      input.instructions === undefined
        ? existing.instructions
        : input.instructions.length === 0
          ? undefined
          : input.instructions;
    if (
      route === existing.route &&
      instructions === existing.instructions &&
      policy === existing.policy
    )
      return existing;
    const { route: _route, instructions: _instructions, policy: _policy, ...kept } = existing;
    const row = ownRow({
      ...kept,
      ...(route === undefined ? {} : { route }),
      ...(instructions === undefined ? {} : { instructions }),
      ...(policy === undefined ? {} : { policy }),
    });
    const next = Object.freeze(
      this.current.map((entry) => (entry.id === existing.id ? row : entry)),
    );
    await this.persist(next);
    this.current = next;
    return row;
  }

  private async serial<T>(operation: () => Promise<T>): Promise<T> {
    const prior = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prior;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private async persist(rows: readonly ConversationIndexRow[]): Promise<void> {
    const directory = dirname(this.path);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${globalThis.crypto.randomUUID().replaceAll("-", "")}.tmp`;
    const file = await open(temporary, "wx", 0o600);
    let written = false;
    try {
      await file.writeFile(JSON.stringify({ schema: CONVERSATION_INDEX_SCHEMA, rows }));
      await file.sync();
      written = true;
    } finally {
      await file.close().catch(() => undefined);
      if (!written) await unlink(temporary).catch(() => undefined);
    }
    try {
      await rename(temporary, this.path);
      const handle = await this.directoryPort.openPath(
        directory,
        constants.O_RDONLY | constants.O_DIRECTORY,
      );
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
  }
}

/** Every stored conversation of this project root, of every kind. */
export async function listStoredConversations(
  projectRoot: string,
  karstDirectory: string,
): Promise<readonly HelmSessionCatalogEntry[]> {
  const root = resolve(projectRoot);
  const directory = conversationStoreDirectory(karstDirectory);
  // Pi's list API catches readdir failures and returns []. Distinguish a missing store (empty)
  // from an unreadable one, while retaining its session parser and sorting.
  try {
    await readdir(directory);
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
  const sessions = (await piService.call("sessions.list", { root, directory })).filter(
    (session) => session.cwd !== "" && resolve(session.cwd) === root,
  );
  const idsByPath = new Map(sessions.map((session) => [resolve(session.path), session.id]));
  const ids = new Set<string>();
  return sessions.map((session) => {
    if (ids.has(session.id))
      throw new Error("Pi session catalogue contains an ambiguous session id");
    ids.add(session.id);
    const parentSessionId =
      session.parentSessionPath === undefined
        ? undefined
        : idsByPath.get(resolve(session.parentSessionPath));
    return Object.freeze({
      id: session.id,
      path: session.path,
      ...(session.name === undefined ? {} : { name: session.name }),
      // The first user message as the user typed it, without the host blocks sent with it.
      preview: withoutHostBlocks(session.firstMessage).slice(0, 240),
      created: session.created.toISOString(),
      modified: session.modified.toISOString(),
      ...(parentSessionId === undefined ? {} : { parentSessionId }),
    });
  });
}

/** The stored Helm chats: terminal-created ones (no index row) and service-created development rows. */
export async function listDevelopmentConversations(
  projectRoot: string,
  karstDirectory: string,
): Promise<readonly HelmSessionCatalogEntry[]> {
  // The store is listed before the index is read: a row is written before its Pi starts, so a
  // session file this listing sees already has its row.
  const stored = await listStoredConversations(projectRoot, karstDirectory);
  const other = new Set(
    (await readConversationIndex(karstDirectory)).flatMap((row) =>
      row.owner === "helm" ? [] : [row.id],
    ),
  );
  return stored.filter((session) => !other.has(session.id));
}
