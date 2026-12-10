export type SlotId = string; // produced by clientInputForRevision
export type SiteId = string; // the static token, "s3" / "s7o1"
/** Host/child/site occupancy identity: `${def}#${binder}@${chain.join("/")}`. */
export type SiteOccupancyKey = string;

export interface SiteRecord {
  readonly id: SiteId; // the table's own key, repeated on the value: _$at receives
  readonly nfId: string;
  readonly decl: string; // the RECORD, not the key, and must build a chain link
  // 1-based UTF-16 code units (Babel Position.column + 1), not Babel's 0-based loc.
  readonly span: readonly [line: number, column: number, endLine: number, endColumn: number];
}

export type SiteTable = Readonly<Record<SiteId, SiteRecord>>;

// The printer's sidecar type. Homed here, not in @karst/nf-transform, which implements it in
// packages/nf-transform/src/print.ts and already depends on @karst/atlas.
export interface PrintedNfIdRecord {
  readonly id: string;
  readonly startLine: number;
  readonly startColumn: number;
}

/**
 * Call vs value occurrence in printed text. A call mark is accepted only
 * on an NF Call whose child 0 is a bare Ident; the recorded span is that
 * Ident. Member, Index, nested Call, and any other callee refuse. A value
 * mark is an Ident in expression position. Role is part of the carrier:
 * the parent AST is not consulted.
 */
export type AuthoredUseRole = "call" | "value";

declare const PRINTED_AUTHORED_USE_MARKER_BRAND: unique symbol;

/**
 * Opaque input to {@link PrintedDecl}'s print walk, issued by `@karst/nf-transform`
 * for one exact normalized file and declaration. It selects one NF occurrence
 * by child-index path from that declaration root. Identical NF nodes may share
 * id and object after wire intern, so the path is the selector — never node id,
 * source order, or spelling. Structural construction, cloning, and use against
 * another declaration refuse at runtime.
 */
export interface PrintedAuthoredUseMarker {
  /** Runtime issuance is authenticated by `@karst/nf-transform`; structural copies refuse. */
  readonly [PRINTED_AUTHORED_USE_MARKER_BRAND]: true;
  readonly useSiteId: string;
  readonly nfOccurrencePath: readonly number[];
  readonly role: AuthoredUseRole;
}

/**
 * Exact printed span of one authored use. Coordinates are 1-based UTF-16,
 * inclusive start / exclusive end. Returned records and their roster are
 * frozen. IDs, starts, and spans are unique. There is no
 * printer-introduced-callee sidecar.
 */
export interface PrintedAuthoredUseRecord {
  readonly useSiteId: string;
  readonly role: AuthoredUseRole;
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
}

/** Exact half-open UTF-16 offsets emitted on the declaration's existing printer walk. */
export interface PrintedOccurrenceSpan {
  readonly occurrencePath: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly id: string;
}

export interface PrintedDecl {
  readonly text: string; // === printTopLevelDecl(node)
  readonly occurrenceSpans: readonly PrintedOccurrenceSpan[];
  /** 1-based, inclusive start / exclusive end; columns are UTF-16 code units. */
  readonly nfIdAt: (line: number, column: number) => string | undefined;
  /**
   * Exact-start nfId record, or undefined. Containment `nfIdAt` stays for
   * bijection tests; the client executor consume uses this so a forged string
   * cannot land in the site table.
   */
  readonly nfIdRecordAt: (line: number, column: number) => PrintedNfIdRecord | undefined;
  /**
   * Every answer `nfIdRecordAt` can give, as data: one record per distinct
   * start, in (line, column) order. `nfIdRecordAt` is `exactStartNfIdLookup`
   * over this list, so a copy of the list answers every query identically.
   */
  readonly nfIdRecords: readonly PrintedNfIdRecord[];
  /**
   * Authored call/value uses recorded on the same emission walk as the text.
   * Exact-start consume uses `authoredUseRecordAt`; the full list is the
   * consume roster. There is no printer-introduced-callee sidecar.
   */
  readonly authoredUseRecordAt: (
    line: number,
    column: number,
  ) => PrintedAuthoredUseRecord | undefined;
  readonly authoredUseRecords: readonly PrintedAuthoredUseRecord[];
}

/**
 * Exact-start lookup over printed nfId records. The only reader of
 * {@link PrintedDecl.nfIdRecords}: the printer and every copied table answer
 * through it. A repeated start is refused, never resolved by order.
 */
export function exactStartNfIdLookup(
  records: readonly PrintedNfIdRecord[],
): (line: number, column: number) => PrintedNfIdRecord | undefined {
  const byStart = new Map<string, PrintedNfIdRecord>();
  for (const record of records) {
    const key = `${record.startLine}:${record.startColumn}`;
    if (byStart.has(key)) throw new TypeError(`nfId records repeat start ${key}`);
    byStart.set(key, record);
  }
  return (line, column) => byStart.get(`${line}:${column}`);
}

export class SiteTableError extends Error {
  readonly kind = "id-mismatch" as const;
  constructor(
    readonly key: SiteId,
    readonly id: SiteId,
  ) {
    super(`SiteRecord.id ${id} !== table key ${key}`);
    this.name = "SiteTableError";
  }
}

/** Throws if any record's `id` is not the table key it is stored under. */
export function assertSiteTable(table: SiteTable): void {
  for (const [key, record] of Object.entries(table)) {
    if (record.id !== key) throw new SiteTableError(key, record.id);
  }
}

/** `%`→`%25`, `]`→`%5D`, `[`→`%5B`, `/`→`%2F`, in that order so an escape is never double-escaped. */
export function escapeForItemKey(key: string): string {
  return key.replace(/%/g, "%25").replace(/]/g, "%5D").replace(/\[/g, "%5B").replace(/\//g, "%2F");
}

export function showLink(site: SiteId, branch: boolean): string {
  return `show:${site}:${branch ? "t" : "f"}`;
}

/** A native row occurrence token, allocated once for its Solid owner lifetime. */
export interface RowIdentity {
  readonly identity: number;
}

/**
 * A row whose authored key is a NUMBER, travelling as an object for exactly the reason
 * {@link RowIdentity} does: the marker has to be written AFTER escaping.
 *
 * Solid diffs keyed rows with `===`, so the number `1` and the string `"1"` are two different
 * rows. `String(keyed)` erased that: both produced the link `s3[1]`, so two live `<For>` rows
 * shared one occupancy key, and host/child occupancy under one row overwrote the other. A selector
 * returning a number for some rows and a string for others is ordinary Solid, so the collapse was
 * Karst losing information the client had, not an authoring error.
 *
 * `-0` and `0` deliberately still collapse (`String(-0) === "0"`): `-0 === 0` in Solid's own diff,
 * so they ARE one row and must share one key.
 */
export interface RowNumber {
  readonly numeric: number;
}

/**
 * `s3[<escaped key>]` for an authored string row key, `s3[%n<number>]` for a numeric one, and
 * `s3[%o<n>]` for a minted row identity.
 *
 * THE THREE TAILS ARE MUTUALLY UNREACHABLE, which is what makes the link injective over rows Solid
 * itself distinguishes. `escapeForItemKey` maps `%` to `%25` first, so every `%` surviving in an
 * escaped authored key is followed by `2` or `5`; `%n` and `%o` are therefore unforgeable from a
 * string, and they differ from each other in their second character. An authored `"%o7"` escapes to
 * `%25o7` and an authored `"%n7"` to `%25n7`, neither of which is the minted spelling. A number's
 * decimal form contains none of `%`, `[`, `]` or `/`, so it needs no escaping of its own.
 *
 * ALL THREE ARE THE SAME LINK KIND, and that is load-bearing rather than incidental. None of them
 * is a fifth `<For>` spelling and none needs a fifth `SiteLinkPattern` kind: each starts with
 * `<site>[`, ends with `]`, and carries an opaque client tail, which is exactly what the `for`
 * pattern matches and copies through. A site whose links no pattern matched would be a silent
 * correspondence gap - its subtree would reset on the first insertion above it, with nothing to
 * report.
 */
export function forItemLink(site: SiteId, key: string | RowIdentity | RowNumber): string {
  if (typeof key === "string") return `${site}[${escapeForItemKey(key)}]`;
  if ("identity" in key) {
    if (!Number.isInteger(key.identity) || key.identity < 0) {
      throw new RangeError(
        `row identity must be a non-negative integer, got ${String(key.identity)}`,
      );
    }
    return `${site}[%o${key.identity}]`;
  }
  if (Number.isNaN(key.numeric)) {
    throw new RangeError("row number must not be NaN");
  }
  return `${site}[%n${String(key.numeric)}]`;
}

export function indexLink(site: SiteId, ordinal: number): string {
  // <For keyed={false}> keys by ordinal
  if (!Number.isInteger(ordinal) || ordinal < 0) {
    throw new RangeError(
      `indexLink ordinal must be a non-negative integer, got ${String(ordinal)}`,
    );
  }
  return `${site}#${ordinal}`;
}

export function siteLink(site: SiteId): string {
  return site;
}

/**
 * `` `${def}#${binder}@${chain.join("/")}` ``.
 *
 * String identity for host/child/site occupancy and migration collision checks. Not a reactive
 * cell. THE HEAD MUST NOT CONTAIN `@`, and the guard is not decorative. Every reader splits an
 * occupancy key at the FIRST `@` because a
 * `<For>` row tail may itself contain one - `escapeForItemKey` escapes `%`, `]`, `[` and `/`, not
 * `@`. A `def` cannot contain `@` (`PROJECT_PATH_RE` forbids it) and a binder is normally an
 * identifier, but `client-runtime/src/image/child-owner.ts` puts a CHAIN LINK in the binder
 * position of a synthetic occupancy key. That holds today only because production composition
 * always appends a bare site link there; if it ever ended in a `for` row link, an authored row key
 * containing `@` would move the split into the tail and silently produce a different occupancy
 * key. Refusing here turns that into a loud throw at the one place every occupancy key is spelled.
 */
export function siteOccupancyKey(
  def: SlotId,
  binder: string,
  chain: readonly string[],
): SiteOccupancyKey {
  if (def.includes("@") || binder.includes("@")) {
    throw new RangeError(`site occupancy key head must not contain "@": ${def}#${binder}`);
  }
  return `${def}#${binder}@${chain.join("/")}`;
}
