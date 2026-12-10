// Bounded, non-secret evidence that a browser Pi turn had started before service exit.
// A marker is cleared by Pi's settled event or an explicit browser Stop, never by shutdown.
// Beside the markers it keeps the count of each conversation's host-queued sends. Their text is in
// one file per conversation under `state/browser-helm-queues/`, so a restart restores the queue;
// the count says how many were lost when that file cannot be read. Markers whose content cannot be
// read are working state: the opener moves them aside with the queues (`openWorkingState`), and so
// does a set-aside of the conversation store, whose chats they name.
import { sha256Hex } from "@karst/crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { WorkingStateContentError } from "./working-state.js";

/** The markers' file and the queues' folder, in `state/`. */
export const HELM_RUN_MARKERS_FILE = "browser-helm-runs.json";
export const HELM_RUN_QUEUES_FOLDER = "browser-helm-queues";

const MAX_RUNS = 256;
const MAX_BYTES = 140_000;
const ID = /^[^\0]{1,512}$/u;

/** A conversation queues at most this many host sends (the service's bound on `queue.host`). */
export const HOST_QUEUE_MAX = 32;
/** A run's reply put back at the queue's head may exceed the bound by one (`requeueRunReply`). */
const STORED_QUEUE_MAX = HOST_QUEUE_MAX + 1;
/** A stored queue is read back up to this size; its sends at their wire bounds fit well within it. */
const MAX_QUEUE_BYTES = STORED_QUEUE_MAX * 1024 * 1024;

/**
 * A conversation's stored host queue: its sends, oldest first, or `lost` when the stored text cannot
 * be read. `count` is the recorded count, null when none was recorded.
 */
export type StoredHostQueue<T> =
  | Readonly<{ kind: "entries"; entries: readonly T[] }>
  | Readonly<{ kind: "lost"; count: number | null }>;

export interface HelmRunMarkers {
  ids(): readonly string[];
  has(sessionId: string): boolean;
  markActive(sessionId: string): void;
  markSettled(sessionId: string): void;
  /** The recorded count of the conversation's host-queued sends (from an earlier run until this run records one). */
  queued(sessionId: string): number;
  /** The conversation's stored host queue, each send through `decode`; a send it refuses makes the queue `lost`. */
  readQueue<T>(sessionId: string, decode: (value: unknown) => T): StoredHostQueue<T>;
  /**
   * Record the conversation's host-queued sends as JSON values: their text first, then their count.
   * None removes both. A failed text write removes the stale text, so a restart reports the count lost.
   */
  setQueue(sessionId: string, entries: readonly unknown[]): void;
}

/** The stored markers' active conversations and queue counts; throws on any content it does not own. */
function ownMarkers(source: string): {
  readonly active: Set<string>;
  readonly queued: Map<string, number>;
} {
  if (source.length > MAX_BYTES) throw new Error("browser run marker exceeds its bound");
  const parsed = JSON.parse(source) as unknown;
  const keys =
    parsed === null || typeof parsed !== "object" || Array.isArray(parsed)
      ? []
      : Object.keys(parsed);
  if (
    keys.length < 2 ||
    keys.some((key) => key !== "revision" && key !== "active" && key !== "queued") ||
    !keys.includes("revision") ||
    !keys.includes("active") ||
    (parsed as { revision?: unknown }).revision !== 1 ||
    !Array.isArray((parsed as { active?: unknown }).active)
  ) {
    throw new Error("browser run marker is invalid");
  }
  const ids = (parsed as { active: unknown[] }).active;
  if (
    ids.length > MAX_RUNS ||
    ids.some((id) => typeof id !== "string" || !ID.test(id)) ||
    new Set(ids).size !== ids.length
  )
    throw new Error("browser run marker identities are invalid");
  const counts = (parsed as { queued?: unknown }).queued;
  if (counts === undefined) return { active: new Set(ids as string[]), queued: new Map() };
  if (counts === null || typeof counts !== "object" || Array.isArray(counts))
    throw new Error("browser run marker queue counts are invalid");
  const entries = Object.entries(counts);
  if (
    entries.length > MAX_RUNS ||
    entries.some(
      ([id, count]) =>
        !ID.test(id) ||
        typeof count !== "number" ||
        !Number.isInteger(count) ||
        count < 1 ||
        count > STORED_QUEUE_MAX,
    )
  )
    throw new Error("browser run marker queue counts are invalid");
  return { active: new Set(ids as string[]), queued: new Map(entries as [string, number][]) };
}

export function openHelmRunMarkers(
  karstDirectory: string,
  options: {
    readonly browserDirectory?: boolean;
    readonly fsync?: typeof fsyncSync;
  } = {},
): HelmRunMarkers {
  const directory = join(karstDirectory, "state");
  const path = join(directory, HELM_RUN_MARKERS_FILE);
  const queues = join(directory, HELM_RUN_QUEUES_FOLDER);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const sync = options.fsync ?? fsyncSync;
  let active = new Set<string>();
  let queued = new Map<string, number>();
  if (existsSync(path)) {
    const source = readFileSync(path, "utf8");
    try {
      ({ active, queued } = ownMarkers(source));
    } catch (error) {
      throw new WorkingStateContentError(error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    }
  }
  const syncDirectory = (target: string): void => {
    const parent = openSync(target, "r");
    try {
      try {
        sync(parent);
      } catch (error) {
        // Edge's in-memory directory namespace rejects fsync with EISDIR. File bytes
        // were synced before rename; the Node path still requires directory fsync.
        if (
          !options.browserDirectory ||
          !(
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            error.code === "EISDIR"
          )
        )
          throw error;
      }
    } finally {
      closeSync(parent);
    }
  };
  /** Write `bytes` to `target` through a synced temporary file and a rename. */
  const writeAtomically = (target: string, bytes: string): void => {
    const temporary = `${target}.${globalThis.crypto.randomUUID().replaceAll("-", "")}.tmp`;
    let renamed = false;
    try {
      const file = openSync(temporary, "wx", 0o600);
      try {
        writeFileSync(file, bytes);
        sync(file);
      } finally {
        closeSync(file);
      }
      renameSync(temporary, target);
      renamed = true;
      syncDirectory(dirname(target));
    } catch (error) {
      if (!renamed)
        try {
          unlinkSync(temporary);
        } catch {
          /* No temp file was created. */
        }
      throw error;
    }
  };
  let writeUnconfirmed = false;
  const persist = (next: Set<string>, nextQueued: Map<string, number> = queued): void => {
    if (writeUnconfirmed) throw new Error("browser run marker write is unconfirmed");
    if (next.size > MAX_RUNS) throw new Error("too many unsettled browser conversations");
    if (nextQueued.size > MAX_RUNS) throw new Error("too many conversations with queued sends");
    const bytes = JSON.stringify({
      revision: 1,
      active: [...next],
      ...(nextQueued.size === 0 ? {} : { queued: Object.fromEntries(nextQueued) }),
    });
    if (bytes.length > MAX_BYTES) throw new Error("browser run marker exceeds its bound");
    try {
      writeAtomically(path, bytes);
      active = next;
      queued = nextQueued;
    } catch (error) {
      writeUnconfirmed = true;
      throw error;
    }
  };
  const setQueued = (sessionId: string, count: number): void => {
    if ((queued.get(sessionId) ?? 0) === count) return;
    const next = new Map(queued);
    if (count === 0) next.delete(sessionId);
    else next.set(sessionId, count);
    persist(active, next);
  };
  const queuePath = (sessionId: string): string => join(queues, `${sha256Hex(sessionId)}.json`);
  /** The queue text this service last wrote per conversation, so an unchanged queue is not written again. */
  const written = new Map<string, string>();
  const validId = (sessionId: string): void => {
    if (!ID.test(sessionId)) throw new Error("browser conversation identity is invalid");
  };
  return Object.freeze({
    ids: () => Object.freeze([...active]),
    has: (sessionId: string) => active.has(sessionId),
    markActive(sessionId: string) {
      validId(sessionId);
      if (active.has(sessionId)) return;
      persist(new Set([...active, sessionId]));
    },
    markSettled(sessionId: string) {
      if (!active.has(sessionId)) return;
      const next = new Set(active);
      next.delete(sessionId);
      persist(next);
    },
    queued: (sessionId: string) => queued.get(sessionId) ?? 0,
    readQueue<T>(sessionId: string, decode: (value: unknown) => T): StoredHostQueue<T> {
      validId(sessionId);
      const count = queued.get(sessionId) ?? null;
      const target = queuePath(sessionId);
      if (!existsSync(target))
        return count === null ? { kind: "entries", entries: [] } : { kind: "lost", count };
      try {
        if (statSync(target).size > MAX_QUEUE_BYTES)
          throw new Error("stored host queue exceeds its bound");
        const parsed = JSON.parse(readFileSync(target, "utf8")) as unknown;
        const record =
          parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
        const keys = Object.keys(record);
        if (
          keys.length !== 3 ||
          record.revision !== 1 ||
          record.conversationId !== sessionId ||
          !Array.isArray(record.entries) ||
          record.entries.length < 1 ||
          record.entries.length > STORED_QUEUE_MAX
        ) {
          throw new Error("stored host queue is invalid");
        }
        return Object.freeze({
          kind: "entries",
          entries: Object.freeze(record.entries.map(decode)),
        });
      } catch {
        return { kind: "lost", count };
      }
    },
    setQueue(sessionId: string, entries: readonly unknown[]) {
      validId(sessionId);
      if (entries.length > STORED_QUEUE_MAX) throw new Error("host queue exceeds its bound");
      const target = queuePath(sessionId);
      if (entries.length === 0) {
        written.delete(sessionId);
        if (existsSync(target)) {
          rmSync(target, { force: true });
          syncDirectory(queues);
        }
      } else {
        const bytes = JSON.stringify({ revision: 1, conversationId: sessionId, entries });
        if (written.get(sessionId) !== bytes) {
          written.delete(sessionId);
          try {
            mkdirSync(queues, { recursive: true, mode: 0o700 });
            writeAtomically(target, bytes);
          } catch (error) {
            // Stale text must not come back at restart; without any, the restart reports the count lost.
            try {
              rmSync(target, { force: true });
            } catch {
              /* The write's error is reported. */
            }
            try {
              setQueued(sessionId, entries.length);
            } catch {
              /* The write's error is reported. */
            }
            throw error;
          }
          written.set(sessionId, bytes);
        }
      }
      setQueued(sessionId, entries.length);
    },
  });
}
