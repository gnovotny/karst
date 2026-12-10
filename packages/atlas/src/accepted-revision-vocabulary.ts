/**
 * Accepted-revision vocabulary shared by history, its browser wire and Helm: what made a revision,
 * Helm's Undo and Redo operation ids, and the short form of a revision id. A leaf, so serving and
 * the browser read it without loading `@karst/authoring`.
 */

/**
 * What made a revision. The committing caller names it (`RevisionCommitOriginV1`); history records
 * `opening` for the opening revision. `studio` is a person's Helm edit or Structure gesture,
 * `folder` a save in the project folder, `karst` a start or `karst upgrade` that changed only
 * Karst's derivation context, or a karstbox replay load's restore of the opening.
 */
export const REVISION_ORIGINS_V1 = Object.freeze([
  "opening",
  "agent",
  "studio",
  "folder",
  "restore",
  "undo",
  "redo",
  "dependency",
  "library",
  "karst",
] as const);
export type RevisionOriginV1 = (typeof REVISION_ORIGINS_V1)[number];
/** The origin a successor's committing caller names. */
export type RevisionCommitOriginV1 = Exclude<RevisionOriginV1, "opening">;

export function parseRevisionOriginV1(value: unknown): RevisionOriginV1 {
  if (typeof value !== "string" || !(REVISION_ORIGINS_V1 as readonly string[]).includes(value))
    throw new TypeError("revision origin is invalid");
  return value as RevisionOriginV1;
}

/** Helm's Undo and Redo restore under operation ids with these prefixes. */
export const UNDO_OPERATION_PREFIX = "undo:";
export const REDO_OPERATION_PREFIX = "redo:";

/**
 * A Helm restore's origin: `undo` or `redo` under its Undo and Redo operation ids, else `restore`.
 * Only Helm's browser route reads it; any other caller's restore is `restore` whatever its id.
 */
export function helmRestoreOriginV1(
  operationId: string | undefined,
): Extract<RevisionCommitOriginV1, "restore" | "undo" | "redo"> {
  if (operationId?.startsWith(UNDO_OPERATION_PREFIX)) return "undo";
  if (operationId?.startsWith(REDO_OPERATION_PREFIX)) return "redo";
  return "restore";
}

export const REVISION_ID_PREFIX = "apr2_b3:";
/** The fewest hex characters a short revision id shows, as in git. */
export const MIN_SHORT_REVISION_LENGTH = 7;

/** A revision id's hex digest cut to `length` characters: `apr2_b3:a49aeafb…` reads `a49aeaf`. */
export function shortRevisionId(id: string, length: number): string {
  if (!id.startsWith(REVISION_ID_PREFIX)) throw new TypeError("not an accepted revision id");
  return id.slice(REVISION_ID_PREFIX.length, REVISION_ID_PREFIX.length + length);
}

/**
 * The short length that tells two distinct revision ids apart: one past their common hex prefix,
 * at least `MIN_SHORT_REVISION_LENGTH`.
 */
export function revisionShortLengthBetween(left: string, right: string): number {
  let at = REVISION_ID_PREFIX.length;
  while (at < left.length && at < right.length && left[at] === right[at]) at += 1;
  return Math.max(MIN_SHORT_REVISION_LENGTH, at - REVISION_ID_PREFIX.length + 1);
}

/** The project's short length from its revision ids in ascending order: only neighbours compare. */
export function revisionShortLengthOf(sortedIds: Iterable<string>): number {
  let length = MIN_SHORT_REVISION_LENGTH;
  let previous: string | undefined;
  for (const id of sortedIds) {
    if (previous !== undefined) length = Math.max(length, revisionShortLengthBetween(previous, id));
    previous = id;
  }
  return length;
}
