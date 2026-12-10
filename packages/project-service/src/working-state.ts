// Working state: per-session state the service can start over empty without losing accepted
// history, sources, the database, `.env` or accounts: the conversations, the source-target
// authoring state (drafts and call records), Helm run markers and provider session claims.
//
// A working-state record whose content cannot be read at open (an older or newer build's format or
// kind, not JSON, not its shape; HUMAN rulings 2026-11-24) does not stop the start: its files move
// into a new `unreadable-<UTC time>` folder of its own directory, it opens again empty, and a
// notice file in `state/conversations/set-aside/` names what moved and where until a Helm chat row
// is written after a chat list carried it. The notice lives with the conversations because that folder persists in the browser
// runtime, where the rest of `state/` is memory. A failure to observe or read the record (an errno
// code, or an `AtomicRecordError` marked `io`, anywhere in its causes) is not a content failure
// and still fails the open, moving nothing.
import { constants } from "node:fs";
import { mkdir, open, readdir, readFile, rename, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import type { OwnedDirectory } from "@karst/os";
import { nodeOwnedDirectory } from "@karst/os/node";

import type { ProjectActivityEventV1 } from "./activity.js";
import { AtomicRecordError } from "./atomic-store.js";

/** A working-state record's content cannot be read: not a regular file, not JSON, not its shape. */
export class WorkingStateContentError extends Error {}

const ERRNO = /^E[A-Z0-9]+$/u;

/** An errno code or a read failure the atomic store marked, anywhere in `error`'s causes. */
function ioFailure(error: unknown, depth = 0): boolean {
  if (depth > 8 || error === null || typeof error !== "object") return false;
  if (error instanceof AtomicRecordError && error.io) return true;
  const code = (error as { readonly code?: unknown }).code;
  if (typeof code === "string" && ERRNO.test(code)) return true;
  if (error instanceof AggregateError && error.errors.some((item) => ioFailure(item, depth + 1)))
    return true;
  return ioFailure((error as { readonly cause?: unknown }).cause, depth + 1);
}

/** Whether `error` says a record's content cannot be read, with no read failure among its causes. */
function unreadableContent(error: unknown): boolean {
  return (
    (error instanceof AtomicRecordError || error instanceof WorkingStateContentError) &&
    !ioFailure(error)
  );
}

/** Where a working-state record was moved, what it held, when, and why it could not be read. */
export interface WorkingStateSetAside {
  /** What was moved, as a sentence subject ("Saved chats"). */
  readonly label: string;
  /** When, as an ISO UTC time. */
  readonly at: string;
  /** The new `unreadable-<time>` folder, absolute. */
  readonly folder: string;
  readonly reason: string;
}

const SET_ASIDE_PREFIX = "unreadable-";
/** The notice folder's name in the conversation store, which a conversations set-aside keeps. */
export const SET_ASIDE_NOTICES = "set-aside";
const NOTICE_SCHEMA = "karst.project/working-state-set-aside/2";
const TEXT_MAX_CHARS = 1024;
const NOTICE_FILE = /^[0-9a-f]{32}\.json$/u;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

type DirectoryPort = Pick<OwnedDirectory, "openPath">;

const noticeDirectory = (karstDirectory: string) =>
  join(karstDirectory, "state", "conversations", SET_ASIDE_NOTICES);

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

/** Edge's in-memory directory namespace (the browser runtime's `state/`) refuses fsync with EISDIR. */
async function syncDirectory(path: string, port: DirectoryPort): Promise<void> {
  const handle = await port.openPath(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await handle.sync();
  } catch (error) {
    if (errorCode(error) !== "EISDIR") throw error;
  } finally {
    await handle.close();
  }
}

/** A new `unreadable-<UTC time>` folder in `directory`; a second one in the same millisecond is numbered. */
async function newFolder(directory: string, at: string): Promise<string> {
  const stamp = at.replaceAll(":", "-").replaceAll(".", "-");
  for (let attempt = 1; ; attempt += 1) {
    const folder = join(
      directory,
      `${SET_ASIDE_PREFIX}${stamp}${attempt === 1 ? "" : `-${String(attempt)}`}`,
    );
    try {
      await mkdir(folder, { mode: 0o700 });
      return folder;
    } catch (error) {
      if (errorCode(error) !== "EEXIST" || attempt >= 100) throw error;
    }
  }
}

/** Writes the notice of `aside` as its own file, so set-asides in two threads never race. */
async function writeNotice(
  karstDirectory: string,
  aside: WorkingStateSetAside,
  port: DirectoryPort,
): Promise<void> {
  const directory = noticeDirectory(karstDirectory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const name = globalThis.crypto.randomUUID().replaceAll("-", "");
  const path = join(directory, `${name}.json`);
  const temporary = `${path}.tmp`;
  const file = await open(temporary, "wx", 0o600);
  try {
    await file.writeFile(
      JSON.stringify({
        schema: NOTICE_SCHEMA,
        label: aside.label,
        at: aside.at,
        folder: relative(karstDirectory, aside.folder),
        reason: aside.reason,
      }),
    );
    await file.sync();
  } finally {
    await file.close().catch(() => undefined);
  }
  try {
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  await syncDirectory(directory, port);
}

/**
 * Moves `entries` (names in `directory`, in that order, absent ones skipped) into a new
 * `unreadable-<at>` folder there and returns it; with none of them present it moves nothing and
 * returns undefined. Nothing is deleted.
 */
export async function moveWorkingStateAside(input: {
  readonly directory: string;
  readonly entries: readonly string[];
  readonly at?: string;
  readonly directoryPort?: DirectoryPort;
}): Promise<string | undefined> {
  const present = (await readdir(input.directory).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  })) as string[];
  if (!input.entries.some((name) => present.includes(name))) return undefined;
  const folder = await newFolder(input.directory, input.at ?? new Date().toISOString());
  for (const name of input.entries) {
    try {
      await rename(join(input.directory, name), join(folder, name));
    } catch (moveError) {
      if (errorCode(moveError) !== "ENOENT") throw moveError;
    }
  }
  const port = input.directoryPort ?? nodeOwnedDirectory;
  for (const path of [folder, input.directory]) await syncDirectory(path, port);
  return folder;
}

/**
 * Opens a working-state record with `open`. When its content cannot be read, runs `alongside`
 * (state that names this record's contents moves first, so a move cut short is repeated with this
 * record's; its sentence ends the reason), moves `entries` aside (`moveWorkingStateAside`), writes
 * the notice (`label`; the reason, then `consequence` when given), reports it to `onSetAside` and
 * opens again, now over no record. The entry whose presence makes the record unreadable goes last,
 * so a move cut short is repeated by the next open. Any other failure, a failed move included,
 * throws.
 */
export async function openWorkingState<T>(input: {
  readonly karstDirectory: string;
  readonly directory: string;
  readonly entries: readonly string[] | (() => Promise<readonly string[]>);
  readonly open: () => Promise<T> | T;
  readonly label: string;
  readonly consequence?: string;
  readonly alongside?: () => Promise<string | undefined>;
  readonly onSetAside?: (aside: WorkingStateSetAside) => void;
  readonly directoryPort?: DirectoryPort;
}): Promise<T> {
  try {
    return await input.open();
  } catch (error) {
    if (!unreadableContent(error)) throw error;
    const message = error instanceof Error ? error.message : String(error);
    const port = input.directoryPort ?? nodeOwnedDirectory;
    const at = new Date().toISOString();
    let aside: WorkingStateSetAside | undefined;
    try {
      const moved = await input.alongside?.();
      const tail = [input.consequence, moved].filter((part) => part !== undefined).join(" ");
      // The message is cut first, so what else moved and what forgetting risks stay named.
      const cut = Math.max(0, TEXT_MAX_CHARS - tail.length - 2);
      const reason = (tail === "" ? message : `${message.slice(0, cut)}. ${tail}`).slice(
        0,
        TEXT_MAX_CHARS,
      );
      const entries = typeof input.entries === "function" ? await input.entries() : input.entries;
      const folder = await moveWorkingStateAside({
        directory: input.directory,
        entries,
        at,
        directoryPort: port,
      });
      if (folder !== undefined) {
        aside = Object.freeze({ label: input.label.slice(0, TEXT_MAX_CHARS), at, folder, reason });
        await writeNotice(input.karstDirectory, aside, port);
      }
    } catch (moveError) {
      throw new Error(
        `${message}; it could not be moved aside: ${moveError instanceof Error ? moveError.message : String(moveError)}`,
        { cause: moveError },
      );
    }
    if (aside !== undefined) input.onSetAside?.(aside);
    return await input.open();
  }
}

/** Every entry of `directory` except earlier set-aside folders, `last` (when present) at the end. */
export async function workingStateEntries(
  directory: string,
  last: readonly string[],
  keep: readonly string[] = [],
): Promise<readonly string[]> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  const rest = names.filter(
    (name) => !name.startsWith(SET_ASIDE_PREFIX) && !last.includes(name) && !keep.includes(name),
  );
  return [...rest.sort(), ...last.filter((name) => names.includes(name))];
}

/** The warn note an open that set a record aside emits: `<label> could not be read and were moved to <folder>`. */
export function workingStateSetAsideNote(
  projectRoot: string,
  component: string,
  aside: WorkingStateSetAside,
): Extract<ProjectActivityEventV1, { kind: "note" }> {
  return Object.freeze({
    kind: "note",
    component,
    level: "warn",
    message: `${aside.label} could not be read and were moved to ${relative(projectRoot, aside.folder)}`,
    detail: Object.freeze({ reason: aside.reason }),
  });
}

const boundedText = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= TEXT_MAX_CHARS;

/**
 * The newest `max` set-aside records not yet acknowledged, oldest set-aside first, and the count of
 * notices that could not be read or decoded: they are not shown, and never fail the read (a notice
 * is only a notice). `files` names the notice files the answer accounts for: those it returns and
 * those it counts.
 */
export async function readWorkingStateNotices(
  karstDirectory: string,
  max = Number.POSITIVE_INFINITY,
): Promise<{
  readonly setAside: readonly WorkingStateSetAside[];
  readonly unreadable: number;
  readonly files: readonly string[];
}> {
  const directory = noticeDirectory(karstDirectory);
  let names: string[];
  try {
    names = (await readdir(directory)).filter((name) => NOTICE_FILE.test(name));
  } catch (error) {
    return { setAside: [], unreadable: errorCode(error) === "ENOENT" ? 0 : 1, files: [] };
  }
  const notices: { readonly aside: WorkingStateSetAside; readonly file: string }[] = [];
  const counted: string[] = [];
  let unreadable = 0;
  for (const file of names) {
    let notice: Record<string, unknown> | null;
    try {
      notice = JSON.parse(await readFile(join(directory, file), "utf8")) as Record<
        string,
        unknown
      > | null;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        unreadable += 1;
        counted.push(file);
      }
      continue;
    }
    const folder = notice?.folder;
    if (
      notice === null ||
      typeof notice !== "object" ||
      notice.schema !== NOTICE_SCHEMA ||
      !boundedText(notice.label) ||
      typeof notice.at !== "string" ||
      !ISO_TIME.test(notice.at) ||
      !boundedText(folder) ||
      isAbsolute(folder) ||
      folder.split(sep).some((part) => part === ".." || part === "") ||
      !folder.split(sep).at(-1)!.startsWith(SET_ASIDE_PREFIX) ||
      !boundedText(notice.reason)
    ) {
      unreadable += 1;
      counted.push(file);
      continue;
    }
    const aside = Object.freeze({
      label: notice.label,
      at: notice.at,
      folder: join(karstDirectory, folder),
      reason: notice.reason,
    });
    notices.push({ aside, file });
  }
  notices.sort(
    ({ aside: left }, { aside: right }) =>
      left.at.localeCompare(right.at) || left.folder.localeCompare(right.folder),
  );
  const shown = notices.slice(Math.max(0, notices.length - max));
  return {
    setAside: shown.map((notice) => notice.aside),
    unreadable,
    files: [...shown.map((notice) => notice.file), ...counted],
  };
}

/**
 * The person started a Helm chat: the notice `files` a chat list carried go (`readWorkingStateNotices`),
 * so a notice written since the last list stays until one shows it. One that cannot be removed stays.
 */
export async function clearWorkingStateNotices(
  karstDirectory: string,
  files: readonly string[],
  directoryPort: DirectoryPort = nodeOwnedDirectory,
): Promise<void> {
  const directory = noticeDirectory(karstDirectory);
  if (files.length === 0) return;
  try {
    for (const file of files)
      if (NOTICE_FILE.test(file)) await unlink(join(directory, file)).catch(() => undefined);
    await syncDirectory(directory, directoryPort);
  } catch {
    /* Shown again until removed. */
  }
}
