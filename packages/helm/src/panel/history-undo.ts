// Undo and Redo restore the previous and next revision (plain TS, no JSX). Restores append, so
// "previous" is relative to a position, not to the newest revision: each Undo/Redo restore carries an
// `undo:` or `redo:` operation id, which history records as the revision's origin, and the position
// is what the newest of them restored.
//
//   R1 R2 R3                       position R3
//   Undo -> R4 restores R2         position R2   (Redo would restore R3)
//   Undo -> R5 restores R1         position R1   (Redo would restore R2)
//   Redo -> R6 restores R2         position R2   (Redo would restore R3)
//   edit -> R7                     position R7   (no Redo; Undo restores R1, the state R7 was made on)
//
// A step is a state: an untagged revision, or the revision a tagged one restored. A revision's
// previous state is its predecessor's state. Redo pops the run of tagged revisions since the last
// untagged one: each Undo pushes the state it left, each Redo pops one.

import type { BrowserHistoryValueV1 } from "@karst/authoring-surface/project-history-browser";

import type { HistoryChannel } from "./history-channel";

type RevisionPage = Extract<BrowserHistoryValueV1, { kind: "revisions" }>["page"];
type Entry = RevisionPage["entries"][number];
export type HistorySelector = Entry["annotation"]["accepted"];

/** A state Undo or Redo restores. */
interface UndoRedoTarget {
  readonly selector: HistorySelector;
}

export interface UndoRedoTargets {
  readonly undo: UndoRedoTarget | null;
  readonly redo: UndoRedoTarget | null;
  /** The state the newest revision stands for; null when history is unreadable. */
  readonly position: HistorySelector | null;
  /**
   * The newest revision these targets were planned against; null when history is unreadable. A
   * restore names it, so a revision saved after planning refuses the restore instead of being reverted.
   */
  readonly latest: HistorySelector | null;
}

/** The next page, newest first, after `cursor` (null: the newest page); null when unreadable. */
export type RevisionPageRead = (cursor: RevisionPage["nextCursor"]) => Promise<RevisionPage | null>;

/** The newest page of revisions after `cursor`, through the history route; 100 per page. */
export function revisionPages(send: HistoryChannel["send"]): RevisionPageRead {
  return async (cursor) => {
    const outcome = await send({
      kind: "read_history",
      query: { kind: "revisions", limit: 100, ...(cursor === null ? {} : { cursor }) },
    });
    return outcome.kind === "served" && outcome.value.kind === "revisions"
      ? outcome.value.page
      : null;
  };
}

/**
 * Reads `read`'s pages in order into `entries`. `more` loads the next page and returns its
 * entries; null at the end, and for good once a page is unreadable or history changed since the
 * first page.
 */
export interface RevisionPager {
  readonly entries: readonly Entry[];
  more(): Promise<readonly Entry[] | null>;
}

export function revisionPager(read: RevisionPageRead): RevisionPager {
  const entries: Entry[] = [];
  let cursor: RevisionPage["nextCursor"] = null;
  let stopped = false;
  let observation: number | undefined;
  return {
    entries,
    async more(): Promise<readonly Entry[] | null> {
      if (stopped) return null;
      const page = await read(cursor);
      const failed =
        page === null || (observation !== undefined && page.observationVersion !== observation);
      stopped = failed || page.nextCursor === null;
      if (failed) return null;
      observation = page.observationVersion;
      entries.push(...page.entries);
      cursor = page.nextCursor;
      return page.entries;
    },
  };
}

export function selectorKey(selector: HistorySelector): string {
  return `${selector.acceptedRevisionId}/${selector.acceptedRecordId}`;
}
const key = selectorKey;

/** Whether `entry` is an Undo or Redo restore, as history recorded its origin. */
function step(entry: Entry): "undo" | "redo" | null {
  const origin = entry.annotation.origin;
  return origin === "undo" || origin === "redo" ? origin : null;
}

/** The state `entry` stands for: what a tagged restore restored, else the revision itself. */
function state(entry: Entry): UndoRedoTarget {
  const provenance = entry.annotation.restoreProvenance;
  return step(entry) === null || provenance?.kind !== "revision"
    ? { selector: entry.annotation.accepted }
    : { selector: provenance.target };
}

/**
 * Undo and Redo targets for the history `read` serves; null where there is none or it is unreadable.
 * `same(position, state)`: restoring `state` at `position` was answered `unchanged` (same source
 * under the current configuration, as a configuration-only revision has), so Undo skips it.
 */
export async function undoRedoTargets(
  read: RevisionPageRead,
  same: (position: HistorySelector, state: HistorySelector) => boolean = () => false,
): Promise<UndoRedoTargets> {
  const pager = revisionPager(read);
  const entries = pager.entries;
  /** Loads until `entries[index]` exists; false when history has no such entry or changed meanwhile. */
  const reach = async (index: number): Promise<boolean> => {
    while (entries.length <= index && (await pager.more()) !== null);
    return entries.length > index;
  };
  if (!(await reach(0))) return { undo: null, redo: null, position: null, latest: null };

  // The tagged run since the last untagged revision, and the state before it.
  let run = 0;
  while ((await reach(run)) && step(entries[run]!) !== null) run += 1;
  const stack: UndoRedoTarget[] = [];
  let at: UndoRedoTarget | null = entries.length > run ? state(entries[run]!) : null;
  for (let index = run - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (step(entry) === "undo") {
      if (at !== null) stack.push(at);
    } else stack.pop();
    at = state(entry);
  }
  const position = state(entries[0]!);

  // Undo: the state before the position's revision, past states restoring would not change.
  const before = async (target: UndoRedoTarget): Promise<UndoRedoTarget | null> => {
    let found = -1;
    for (let index = 0; found < 0 && (await reach(index)); index += 1) {
      if (key(entries[index]!.annotation.accepted) === key(target.selector)) found = index;
    }
    return found >= 0 && (await reach(found + 1)) ? state(entries[found + 1]!) : null;
  };
  let undo = await before(position);
  while (undo !== null && same(position.selector, undo.selector)) undo = await before(undo);
  const top = stack.at(-1);
  return {
    undo,
    redo: top === undefined || key(top.selector) === key(position.selector) ? null : top,
    position: position.selector,
    latest: entries[0]!.annotation.accepted,
  };
}

/** Bounds the states one Undo passes over when restoring them would change nothing. */
const UNCHANGED_MAX = 50;

/** What one restore of a step did: `unchanged` changed nothing; `asked`: it asked a confirmation. */
export interface StepRestore {
  readonly unchanged: boolean;
  readonly asked: boolean;
}

/**
 * One Undo or Redo of `target`. An Undo answered `unchanged` (same source under the current
 * configuration, as a configuration-only revision has) without asking a confirmation is marked
 * (`skip`) and goes on to the next Undo target (`next`), at most `UNCHANGED_MAX` times. `restore`
 * names the latest the click planned against on every hop: `unchanged` saves nothing, so a moved
 * latest is another writer's revision, and the hop refuses rather than revert it.
 */
export async function runStep(
  direction: "undo" | "redo",
  target: HistorySelector,
  position: HistorySelector | null,
  ports: {
    readonly restore: (target: HistorySelector) => Promise<StepRestore>;
    readonly skip: (position: HistorySelector, state: HistorySelector) => void;
    readonly next: () => Promise<HistorySelector | null>;
  },
): Promise<void> {
  for (let hops = 0, state: HistorySelector | null = target; state !== null; hops += 1) {
    const outcome = await ports.restore(state);
    if (!outcome.unchanged || outcome.asked || direction !== "undo" || position === null) return;
    if (hops >= UNCHANGED_MAX) return;
    ports.skip(position, state);
    state = await ports.next();
  }
}
