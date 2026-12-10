/** Maximum UTF-8-independent code-unit length of one host-derived stream name. */
export const MAX_CHANGE_STREAM_ID_LENGTH = 128;
export const MAX_CHANGE_FACT_SCOPE_LENGTH = 256;
export const MAX_CHANGE_FACTS_PER_TRANSACTION = 128;
export const MAX_CHANGE_CURSOR_POSITION_LENGTH = 19;
const MAX_CURSOR_POSITION = (1n << 63n) - 1n;

export type ChangeFactInput =
  | { readonly kind: "none" }
  | { readonly kind: "row"; readonly table: string }
  | { readonly kind: "shape"; readonly scope: string }
  | { readonly kind: "scope-unknown" };

export type ChangeFact = Exclude<ChangeFactInput, { readonly kind: "none" }>;

/** The `shape` scope of a change no table names: it fences every binding. */
export const PROJECT_SHAPE_SCOPE = "project";
const TABLE_SHAPE_SCOPE_PREFIX = "table:";

/** The `shape` scope of one journal table's shape change. */
export function tableShapeScope(table: string): string {
  return `${TABLE_SHAPE_SCOPE_PREFIX}${table}`;
}

/** The journal table a `shape` scope names; undefined for the project scope. */
export function shapeScopeTable(scope: string): string | undefined {
  return scope.startsWith(TABLE_SHAPE_SCOPE_PREFIX)
    ? scope.slice(TABLE_SHAPE_SCOPE_PREFIX.length)
    : undefined;
}

export interface ChangeCursor {
  readonly streamId: string;
  /** Canonical unsigned decimal commit-order position. */
  readonly position: string;
}

export interface ChangeFloor {
  readonly streamId: string;
  /** Inclusive compacted prefix; readers below it require a full snapshot. */
  readonly position: string;
}

export interface FullSnapshotChangeRead {
  readonly type: "full-snapshot";
  readonly reason: "initial" | "stream-mismatch" | "below-floor" | "gap" | "malformed";
  readonly head: ChangeCursor;
  readonly floor: ChangeFloor;
}

export interface IncrementalChangeRead {
  readonly type: "incremental";
  readonly head: ChangeCursor;
  readonly floor: ChangeFloor;
  readonly groups: readonly ChangeFactGroup[];
}

export interface ChangeFactGroup {
  readonly cursor: ChangeCursor;
  readonly facts: readonly ChangeFact[];
}

export type ChangeRead = FullSnapshotChangeRead | IncrementalChangeRead;

export interface ChangeStreamReader {
  read(after?: ChangeCursor): Promise<ChangeRead>;
}

export function changeCursor(streamId: string, position: string): ChangeCursor {
  if (
    typeof streamId !== "string" ||
    streamId.length === 0 ||
    streamId.length > MAX_CHANGE_STREAM_ID_LENGTH ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(streamId)
  ) {
    throw new TypeError("invalid change stream identity");
  }
  if (
    typeof position !== "string" ||
    position.length === 0 ||
    position.length > MAX_CHANGE_CURSOR_POSITION_LENGTH ||
    !/^(0|[1-9][0-9]*)$/.test(position) ||
    BigInt(position) > MAX_CURSOR_POSITION
  ) {
    throw new TypeError("invalid change cursor position");
  }
  return Object.freeze({ streamId, position });
}

/** Admit an untrusted cursor-shaped value without invoking property getters. */
export function admitChangeCursor(value: unknown): ChangeCursor | undefined {
  if (value === null || typeof value !== "object") return undefined;
  try {
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = Reflect.ownKeys(descriptors);
    if (keys.length !== 2 || !keys.includes("streamId") || !keys.includes("position")) {
      return undefined;
    }
    const streamId = descriptors.streamId;
    const position = descriptors.position;
    if (
      streamId === undefined ||
      position === undefined ||
      !("value" in streamId) ||
      !("value" in position)
    ) {
      return undefined;
    }
    return changeCursor(streamId.value as string, position.value as string);
  } catch {
    return undefined;
  }
}

/** Whether a read paired at `have` shows every commit up to `need` (same stream, not before it). */
export function cursorReaches(have: ChangeCursor | undefined, need: ChangeCursor): boolean {
  return (
    have !== undefined &&
    have.streamId === need.streamId &&
    BigInt(have.position) >= BigInt(need.position)
  );
}

export function changeFloor(streamId: string, position: string): ChangeFloor {
  return changeCursor(streamId, position);
}

function boundedScope(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_CHANGE_FACT_SCOPE_LENGTH ||
    // oxlint-disable-next-line eslint/no-control-regex -- the check rejects control characters
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new TypeError(`invalid ${label}`);
  }
  return value;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Validate, deduplicate, order, and freeze one transaction's persisted facts. */
export function canonicalChangeFacts(inputs: readonly ChangeFactInput[]): readonly ChangeFact[] {
  const unique = new Map<string, ChangeFact>();
  for (const input of inputs) {
    if (input === null || typeof input !== "object") {
      throw new TypeError("invalid change fact");
    }
    switch (input.kind) {
      case "none":
        break;
      case "row": {
        const table = boundedScope(input.table, "change fact table");
        unique.set(`0:${table}`, Object.freeze({ kind: "row", table }));
        break;
      }
      case "shape": {
        const scope = boundedScope(input.scope, "change fact scope");
        unique.set(`1:${scope}`, Object.freeze({ kind: "shape", scope }));
        break;
      }
      case "scope-unknown":
        unique.set("2:", Object.freeze({ kind: "scope-unknown" }));
        break;
      default:
        throw new TypeError("invalid change fact kind");
    }
    if (unique.size > MAX_CHANGE_FACTS_PER_TRANSACTION) {
      throw new RangeError("change fact set exceeds transaction bound");
    }
  }
  return Object.freeze(
    [...unique.entries()]
      .sort(([left], [right]) => compareText(left, right))
      .map(([, fact]) => fact),
  );
}

export function changeFactGroup(
  cursor: ChangeCursor,
  facts: readonly ChangeFactInput[],
): ChangeFactGroup {
  const canonicalCursor = admitChangeCursor(cursor);
  if (canonicalCursor === undefined) {
    throw new TypeError("invalid change cursor");
  }
  const canonical = canonicalChangeFacts(facts);
  if (canonical.length === 0) {
    throw new TypeError("a persisted change group must contain a fact");
  }
  return Object.freeze({ cursor: canonicalCursor, facts: canonical });
}
