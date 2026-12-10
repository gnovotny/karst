// packages/solid-kernel/signals/src/wiring/journal.ts — Karst-authored. Transaction journal, v2.
//
// v1 (tools/solid-journal-overhead, first spike) cost 440–2413% on W1–W3 because every event built
// objects (a TxnRecord with ten arrays per transaction; {producer, ordinal} snapshots and two
// Sets per recompute; a hex string per commit), hashed on the hot path with BigInt FNV, and
// re-derived edge deltas by walking every dep on every recompute. v2 keeps the SAME facts and
// identity-indexed tape; node identity is snapshotted at the hook so rekey/disposal cannot rewrite
// a closed transaction. Raw `_nodeId` never enters the materialized contract. Recording differs:
//
//   * hot path writes ints into one flat Int32Array tape and value references into one array;
//     nothing per event allocates;
//   * an edge change is signalled where it happens (link()'s new-link path, unlinkSubs) by a
//     counter; a recompute walks its dep chain only if that counter moved during the pass, so an
//     unchanged dep set costs zero reads;
//   * values are held by reference and hashed when the journal is READ (primitives are
//     immutable, so this is exact); objects/functions are hashed at commit (they can mutate);
//   * the state root (chained, sorted, authored-cell commits only) is computed at read;
//   * the journal is late-bound through the `wiring/slot.ts` leaf module: `installJournal`
//     claims that slot for one client execution session. A bundle that never claims it
//     carries only the guard sites, not this file. A competing active claim is refused.
//
// Certification mode (per-read stream) is real in v2: it records (consumer, producer) per link()
// call. In v1 it recorded nothing, which is why it measured "within noise".

import { STATUS_PENDING } from "../core/constants.js";
import {
  authoredIdentityOf,
  identityOf,
  isAuthoredCell,
  unbindIdentity,
  type ReactiveIdentity
} from "../core/instrument.js";
import {
  CANONICAL_BUDGET_EXCEEDED,
  encodeCanonicalReactiveValue,
  hashCanonicalReactiveValueWithin,
  UNHASHABLE
} from "./canonical.js";
import { collectTerminalBreachSites, utf8Bytes } from "./breach-sites.js";
import { claimWiring, releaseWiring, wiring } from "./slot.js";
import type {
  JournalConfig,
  JournalDiagnostic,
  JournalOverflowDiagnostic,
  JournalSettlingCapDiagnostic,
  JournalSession,
  StimulusToken,
  Wiring,
  WiringHeap,
  WiringNode
} from "./types.js";

export type {
  JournalConfig,
  JournalDiagnostic,
  JournalLimits,
  JournalOverflowDiagnostic,
  JournalSettlingCapDiagnostic,
  JournalSession,
  StimulusToken
} from "./types.js";

export {
  CANONICAL_BUDGET_EXCEEDED,
  encodeCanonicalReactiveValue,
  UNHASHABLE,
  type CanonicalValueInspection
} from "./canonical.js";
export { TERMINAL_BREACH_SITE_LIMITS } from "./breach-sites.js";

// ------------------------------------------------------------------ read-side donor record shape

export type Cause =
  | { kind: "explicit"; site: string }
  | { kind: "unattributed"; site: string }
  | { kind: "async-resume"; txn: number }
  | { kind: "async-resume-unavailable" };

export interface Edge {
  consumer: ReactiveIdentity;
  producer: ReactiveIdentity;
  ordinal: number;
}

export interface TxnRecord {
  txnId: number;
  cause: Cause;
  rounds: number;
  capValue: number;
  capVerdict: "ok" | "breached";
  halt?: {
    diagnostic: "KST_SETTLING_ROUND_LIMIT_EXCEEDED";
    sites: readonly ReactiveIdentity[];
    sitesComplete: boolean;
  };
  commits: { cell: ReactiveIdentity; valueHash: string; round: number }[];
  edgesAdded: Edge[];
  edgesRemoved: Edge[];
  staleConservative: ReactiveIdentity[];
  occurrences: Record<string, ReactiveIdentity[]>;
  disposed: ReactiveIdentity[];
  transitions: { kind: "opened" | "parked" | "completed"; id: number }[];
  suspensions: ReactiveIdentity[];
  /** Present when the host deliberately selected authored-only identity coverage. */
  frameworkIdentitiesOmitted?: true;
  heapEmptyAtExit: boolean;
  complete: boolean;
  overflow?: { recordedBytes: number; limit: number; diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED" };
  stateRoot: string | null;
  stateRootUnavailable?:
    | { since: number; diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED" }
    | { since: number; reason: "object-identifier-space-unavailable" };
  dependencyHistoryUnavailable?:
    | { since: number; diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED" }
    | { since: number; reason: "object-identifier-space-unavailable" };
  objectIdentifierSpaceUnavailable?: { since: number };
  /** Certification mode only: every read, in order. Absent otherwise. */
  reads?: { consumer: ReactiveIdentity; producer: ReactiveIdentity }[];
}

export interface RetentionHole {
  readonly kind: "retention-hole";
  readonly first: number;
  readonly last: number;
  readonly reasons: readonly ("count" | "bytes")[];
  readonly before: number | null;
  readonly after: number | null;
}

export interface JournalProofRequest {
  readonly from: number;
  readonly through: number | "latest";
}

export type JournalProofResult =
  | { readonly kind: "complete"; readonly transactions: readonly TxnRecord[] }
  | {
      readonly kind: "incomplete";
      readonly observations: readonly TxnRecord[];
      readonly interruptions: readonly (
        | RetentionHole
        | { readonly kind: "transaction-overflow"; readonly transaction: number; readonly diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED" }
        | ({ readonly kind: "state-root-unavailable" } & (
            | { readonly since: number; readonly diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED" }
            | { readonly since: number; readonly reason: "object-identifier-space-unavailable" }
          ))
        | ({ readonly kind: "dependency-history-unavailable" } & (
            | { readonly since: number; readonly diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED" }
            | { readonly since: number; readonly reason: "object-identifier-space-unavailable" }
          ))
        | { readonly kind: "async-cause-unavailable"; readonly transaction: number }
        | { readonly kind: "transaction-identifier-space-unavailable"; readonly since: number }
        | { readonly kind: "object-identifier-space-unavailable"; readonly since: number }
        | { readonly kind: "open-transaction"; readonly transaction: number }
        | { readonly kind: "discontinuity"; readonly transaction: number }
      )[];
    };

// ------------------------------------------------------------------ the tape

const OP_RECOMPUTE = 1; // [op, consumerIdentityIndex]
const OP_LIST = 2; // [op, consumerIdentityIndex, n, producerIdentityIndex...] — current dep list
const OP_COMMIT = 3; // [op, cellIdentityIndex, round, valueIdx]
const OP_DISPOSED = 4; // [op, identityIndex]
const OP_TRANSITION = 5; // [op, kind, objId]
const OP_SUSPEND = 6; // [op, identityIndex]
const OP_STALE = 7; // [op, consumerIdentityIndex] — errored pass retains previous edges
const OP_READ = 9; // [op, consumerIdentityIndex, producerIdentityIndex] — certification only

// The tape is a list of fixed-size Int32Array blocks: appending never copies, and retention
// drops whole blocks. A position is (block << SHIFT) | offset. An op never straddles a block —
// when fewer than k ints remain the rest of the block is OP_PAD and a new block starts.
const SHIFT = 16;
const BLOCK = 1 << SHIFT;
const MASK = BLOCK - 1;
const OP_PAD = 0;
const REF_BYTES = 8;
const TABLE_ENTRY_BYTES = 16;
const ARRAY_HEADER_BYTES = 16;
const MAP_HEADER_BYTES = 24;
const EMPTY_STRING_TABLE_BYTES = ARRAY_HEADER_BYTES + MAP_HEADER_BYTES;
const INITIAL_ENV_ROWS = 256;
const INITIAL_LIST_CAPACITY = 1 << 12;
const MAX_INT32 = 0x7fffffff;
export const DEFAULT_SETTLING_ROUNDS = 100;
const BUILTIN_SITES = [
  "flush",
  "recompute",
  "commitPendingNode",
  "dispose",
  "asyncWrite",
  "link",
  "overflow"
] as const;
let blocks: (Int32Array | null)[] = [new Int32Array(BLOCK)];
let bi = 0; // current block index
let tape: Int32Array = blocks[0]!; // current block
let tn = 0; // offset in current block
let liveStart = 0; // global position of the first retained op
function pos(): number {
  return (bi << SHIFT) | tn;
}
/** Make room for an op of k ints (k <= BLOCK): pad out this block, open the next. */
function grow(k: number): void {
  if (k > BLOCK) throw new Error(`journal: op of ${k} ints exceeds a block`);
  while (tn < BLOCK) tape[tn++] = OP_PAD;
  bi++;
  tape = new Int32Array(BLOCK);
  blocks[bi] = tape;
  tn = 0;
}
function reserve(k: number): void {
  if (tn + k > BLOCK) grow(k);
}

/** COMMIT valueIdx → the committed value (by reference) or, for objects, its hash at commit.
 *  Same block layout as the tape (positions are (block << SHIFT) | offset). */
let vblocks: (unknown[] | null)[] = [[]];
let vbi = 0;
let vcur: unknown[] = vblocks[0]!;
let vcount = 0; // total values ever pushed since reset (next global index)
/** Sum of `retainedValueBytes` over the values in `vblocks`, kept as values are pushed. Every
 *  reset of `vblocks` zeroes it; compaction rebuilds retained values through `pushValue`. */
let valueStorageBytes = 0;
function pushValue(v: unknown): number {
  if (vcur.length === BLOCK) {
    vbi++;
    vcur = [];
    vblocks[vbi] = vcur;
  }
  vcur.push(v);
  valueStorageBytes += retainedValueBytes(v);
  return vcount++;
}
function valueAt(i: number): unknown {
  return vblocks[i >> SHIFT]![i & MASK];
}
class Hashed {
  constructor(public readonly h: string) {}
}

// Envelope columns, one row per CLOSED transaction.
const E_ID = 0,
  E_KIND = 1,
  E_ARG = 2,
  E_ROUNDS = 3,
  E_CAP = 4,
  E_VERDICT = 5,
  E_HEAP = 6,
  E_START = 7,
  E_VSTART = 8,
  E_COMPLETE = 9,
  E_OVERFLOW_BYTES = 10,
  E_OVERFLOW_LIMIT = 11,
  EW = 12;
let env = new Int32Array(EW * INITIAL_ENV_ROWS);
let en = 0; // closed transactions
let journalConfig: Readonly<JournalConfig> | undefined;
let recordFrameworkIdentities = true;

// ------------------------------------------------------------------ reactive scopes
//
// The journal records the authored reactive scope. A host boundary (Helm) marks
// its owner `host`; every node under that owner is left out: no commit, recompute, disposal,
// async-trim or certification read is recorded for it, no value is hashed, and nothing is charged
// to the active-transaction budget. The nearest marked owner decides, so an owner marked
// `authored` inside a host scope (a program mount in the panel workspace) is recorded
// again. Unmarked owners are authored. A plain signal keeps no owner link: its scope is fixed by
// its creating owner (`_signal`). A host node still appears as the producer in an authored
// consumer's dependency list, so authored dependency evidence stays complete.
let scopeMarks = new WeakMap<object, boolean>();
let scopeCache = new WeakMap<object, boolean>();
let hostScopesMarked = false;
let hostSignals = new WeakSet<object>();

type ScopeNode = {
  _parent?: object | null;
  /** A store slot node's target; a projection's targets name the projection node (`fam.node`). */
  _host?: { readonly fam?: { readonly node?: object | null } | null } | null;
  _parentComputed?: object | null;
};

/**
 * Marks `owner` as the root of a host or authored reactive scope. A boundary marks its own fresh
 * owner before it creates any node under it.
 */
export function markReactiveScope(owner: object, scope: "host" | "authored"): void {
  if (owner === null || (typeof owner !== "object" && typeof owner !== "function")) {
    throw new TypeError("markReactiveScope requires a reactive owner");
  }
  if (scope !== "host" && scope !== "authored") {
    throw new TypeError("markReactiveScope scope is host or authored");
  }
  scopeMarks.set(owner, scope === "host");
  scopeCache = new WeakMap();
  if (scope === "host") hostScopesMarked = true;
}

function ownerIsHost(start: object): boolean {
  let host = false;
  let node: object | null | undefined = start;
  const path: object[] = [];
  while (node != null) {
    const mark = scopeMarks.get(node);
    if (mark !== undefined) {
      host = mark;
      break;
    }
    const cached = scopeCache.get(node);
    if (cached !== undefined) {
      host = cached;
      break;
    }
    path.push(node);
    const like = node as ScopeNode;
    node = like._parent ?? like._host?.fam?.node ?? like._parentComputed;
  }
  for (const visited of path) scopeCache.set(visited, host);
  return host;
}

function isHostScoped(n: object): boolean {
  return hostScopesMarked && (hostSignals.has(n) || ownerIsHost(n));
}

/**
 * Set when a hook skipped a host node; an otherwise empty unattributed transaction is then dropped.
 * Cleared whenever the open transaction's id escapes (a stimulus token, an async-resume cause, a
 * proof read), so a dropped id is never one anything names.
 */
let curHostSkipped = false;

function skipHost(n: object): boolean {
  if (!isHostScoped(n)) return false;
  curHostSkipped = true;
  return true;
}

const CAUSE_EXPLICIT = 0,
  CAUSE_UNATTRIBUTED = 1,
  CAUSE_ASYNC = 2,
  CAUSE_ASYNC_UNAVAILABLE = 3;
let sites: string[] = [];
let siteIx = new Map<string, number>();
let siteTableStorageBytes = EMPTY_STRING_TABLE_BYTES;
function internSite(s: string): number {
  let i = siteIx.get(s);
  if (i === undefined) {
    i = sites.length;
    sites.push(s);
    siteIx.set(s, i);
    siteTableStorageBytes += stringTableEntryBytes(s);
  }
  return i;
}
let SITE_FLUSH: number;
let SITE_RECOMPUTE: number;
let SITE_COMMIT: number;
let SITE_DISPOSE: number;
let SITE_ASYNC: number;
let SITE_LINK: number;
let SITE_OVERFLOW: number;

function resetBuiltinSiteTable(): void {
  sites = [];
  siteIx = new Map();
  siteTableStorageBytes = EMPTY_STRING_TABLE_BYTES;
  SITE_FLUSH = internSite(BUILTIN_SITES[0]);
  SITE_RECOMPUTE = internSite(BUILTIN_SITES[1]);
  SITE_COMMIT = internSite(BUILTIN_SITES[2]);
  SITE_DISPOSE = internSite(BUILTIN_SITES[3]);
  SITE_ASYNC = internSite(BUILTIN_SITES[4]);
  SITE_LINK = internSite(BUILTIN_SITES[5]);
  SITE_OVERFLOW = internSite(BUILTIN_SITES[6]);
}

resetBuiltinSiteTable();

// Journal-owned identity strings. The tape stores indexes into this table at event time; it never
// consults the live node binding while materializing history. Task 3 owns bounding/compacting this
// storage together with the tape.
let identities: ReactiveIdentity[] = [];
let identityIx = new Map<ReactiveIdentity, number>();
let identityTableStorageBytes = EMPTY_STRING_TABLE_BYTES;

function resetIdentityTable(): void {
  identities = [];
  identityIx = new Map();
  identityTableStorageBytes = EMPTY_STRING_TABLE_BYTES;
}

function identityIndexOf(identity: ReactiveIdentity): number {
  let index = identityIx.get(identity);
  if (index === undefined) {
    index = identities.length;
    identities.push(identity);
    identityIx.set(identity, index);
    identityTableStorageBytes += stringTableEntryBytes(identity);
  }
  return index;
}

function identityAtIndex(index: number): ReactiveIdentity {
  const identity = identities[index];
  if (identity === undefined) throw new Error(`journal: missing identity index ${index}`);
  return identity;
}

// The open transaction (scalars only).
let open = false;
let curId = 0,
  curKind = 0,
  curArg = 0,
  curRounds = 0,
  curCap = 0,
  curVerdict = 0,
  curStart = 0,
  curVStart = 0;
let curComplete = true;
let curRecordedBytes = 0;
let curOverflowBytes = 0;
let stateRootUnavailableSince = 0;
let dependencyHistoryUnavailableSince = 0;
let objectDerivedHistoryUnavailableSince = 0;
let objectIdentifierSpaceUnavailableSince = 0;
let transactionIdentifierSpaceUnavailableSince = 0;
let asyncCauseHistoryUnavailable = false;
let nextTxnId = 1;
let hookDepth = 0;
let drainActive = false;
let stimulusDepth = 0;
interface StimulusMetadata {
  readonly authority: number;
  readonly parent: number;
  readonly opened: boolean;
  readonly epoch: number;
  closed: boolean;
}
// The private symbol is module authority. Metadata lives on the caller-owned token, not in a
// journal-owned table; the journal retains only scalar authority/depth/epoch state.
const STIMULUS_METADATA = Symbol("karst.journal.stimulus");
let currentStimulusAuthority = 0;
let nextStimulusAuthority = 1;
let stimulusEpoch = 1;
let edgeSeq = 0;
let nextObjId = 1;
let objIds = new Map<object, number>();
let suspensionByNode = new Map<number, number>();
let retentionHole: RetentionHole | null = null;
let terminalBreach: Readonly<{
  transaction: number;
  sites: readonly ReactiveIdentity[];
  sitesComplete: boolean;
}> | null = null;

// Deterministic journal storage encoding. This is the enforcement model, not an estimate of a
// JavaScript engine's heap layout. Typed buffers charge their exact allocated byteLength. Every
// retained reference/table entry and every UTF-8 payload has one fixed encoded charge.
const ACTIVE_ENVELOPE_BYTES = EW * Int32Array.BYTES_PER_ELEMENT;
/** One final tape block may be allocated but not yet encoded. */
const TAPE_ALLOCATOR_SLACK_BYTES = BLOCK * Int32Array.BYTES_PER_ELEMENT;

function retainedValueBytes(value: unknown): number {
  if (value instanceof Hashed) return REF_BYTES + utf8Bytes(value.h);
  if (typeof value === "string") return REF_BYTES + utf8Bytes(value);
  return REF_BYTES;
}

function identityInsertionBytes(identity: ReactiveIdentity): number {
  return identityIx.has(identity) ? 0 : REF_BYTES + TABLE_ENTRY_BYTES + utf8Bytes(identity);
}

function siteInsertionBytes(site: string): number {
  return siteIx.has(site) ? 0 : REF_BYTES + TABLE_ENTRY_BYTES + utf8Bytes(site);
}

function activeLimit(): number {
  if (journalConfig === undefined) throw new Error("journal: not installed");
  return journalConfig.limits.activeTransactionBytes;
}

function settlingRoundLimit(): number {
  if (journalConfig === undefined) throw new Error("journal: not installed");
  return journalConfig.limits.settlingRounds ?? DEFAULT_SETTLING_ROUNDS;
}

type OverflowParams = JournalOverflowDiagnostic["params"];
type OverflowOperation = OverflowParams["operation"];
type OverflowReason = OverflowParams["reason"];
type OverflowValueKind = NonNullable<OverflowParams["valueKind"]>;

interface OverflowAttempt {
  readonly operation: OverflowOperation;
  readonly reason: OverflowReason;
  readonly attemptedBytes?: number;
  readonly identity?: ReactiveIdentity;
  readonly site?: string;
  readonly valueKind?: OverflowValueKind;
  readonly scratchBytesUsed?: number;
  readonly hashBudgetBytes?: number;
}

function overflowValueKind(value: unknown): OverflowValueKind {
  if (value === null) return "null";
  if (typeof value !== "object") return typeof value;
  try {
    return Array.isArray(value) ? "array" : "object";
  } catch {
    return "object";
  }
}

function emitOverflow(attempt: OverflowAttempt): void {
  const cause: OverflowParams["cause"] = curKind === CAUSE_EXPLICIT ? "explicit" :
    curKind === CAUSE_ASYNC ? "async-resume" :
    curKind === CAUSE_ASYNC_UNAVAILABLE ? "async-resume-unavailable" : "unattributed";
  const site = attempt.site ?? (cause === "explicit" || cause === "unattributed"
    ? sites[curArg]
    : undefined);
  const maxTextLength = 512;
  const diagnostic: JournalOverflowDiagnostic = {
    code: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED",
    fault: "user",
    repairId: "reduce-reactive-transaction",
    params: {
      transaction: String(curId),
      recordedBytes: String(curOverflowBytes),
      limit: String(activeLimit()),
      operation: attempt.operation,
      reason: attempt.reason,
      cause,
      ...(site === undefined ? {} : {
        site: site.slice(0, maxTextLength),
        ...(site.length > maxTextLength ? { siteTruncated: true as const } : {})
      }),
      ...(attempt.identity === undefined ? {} : {
        identity: attempt.identity.slice(0, maxTextLength),
        ...(attempt.identity.length > maxTextLength ? { identityTruncated: true as const } : {})
      }),
      ...(attempt.valueKind === undefined ? {} : { valueKind: attempt.valueKind }),
      availableBytes: String(activeLimit() - curOverflowBytes),
      ...(attempt.attemptedBytes === undefined || !Number.isSafeInteger(attempt.attemptedBytes)
        ? {}
        : { attemptedBytes: String(attempt.attemptedBytes) }),
      ...(attempt.scratchBytesUsed === undefined
        ? {}
        : { scratchBytesUsed: String(attempt.scratchBytesUsed) }),
      ...(attempt.hashBudgetBytes === undefined
        ? {}
        : { hashBudgetBytes: String(attempt.hashBudgetBytes) })
    }
  };
  try {
    journalConfig?.emit(diagnostic);
  } catch {
    // Observability is injected. Its failure must not alter Solid execution or reopen detail.
  }
}

function emitSettlingCap(diagnostic: JournalSettlingCapDiagnostic): void {
  try {
    journalConfig?.emit(diagnostic);
  } catch {
    // The guard has already closed the breached record. Observability failure cannot revive it.
  }
}

function overflowActive(attempt: OverflowAttempt): void {
  if (!curComplete) return;
  curComplete = false;
  curOverflowBytes = curRecordedBytes;
  if (stateRootUnavailableSince === 0) stateRootUnavailableSince = curId;
  if (dependencyHistoryUnavailableSince === 0) dependencyHistoryUnavailableSince = curId;
  emitOverflow(attempt);
}

function historyUnavailableAt(
  transaction: number,
  overflowSince: number
):
  | { since: number; diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED" }
  | { since: number; reason: "object-identifier-space-unavailable" }
  | undefined {
  const overflow = overflowSince !== 0 && transaction >= overflowSince
    ? overflowSince
    : 0;
  const object = objectDerivedHistoryUnavailableSince !== 0 &&
    transaction >= objectDerivedHistoryUnavailableSince
    ? objectDerivedHistoryUnavailableSince
    : 0;
  if (overflow === 0 && object === 0) return undefined;
  if (overflow !== 0 && (object === 0 || overflow <= object)) {
    return { since: overflow, diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED" };
  }
  return { since: object, reason: "object-identifier-space-unavailable" };
}

function preflightActive(
  bytes: number,
  operation: OverflowOperation,
  identity?: ReactiveIdentity,
  scratchBytes = 0,
  maxInts = BLOCK,
  site?: string,
  value?: unknown
): boolean {
  if (!curComplete) return false;
  const attemptedBytes = bytes + scratchBytes;
  const reason: OverflowReason | undefined = maxInts > BLOCK
    ? "operation-too-large"
    : !Number.isSafeInteger(bytes) || !Number.isSafeInteger(scratchBytes) ||
      !Number.isSafeInteger(attemptedBytes)
      ? "unrepresentable-size"
      : curRecordedBytes + attemptedBytes > activeLimit()
        ? "active-byte-limit"
        : undefined;
  if (reason !== undefined) {
    overflowActive({
      operation, reason, attemptedBytes, identity, site,
      valueKind: operation === "commit" ? overflowValueKind(value) : undefined
    });
    return false;
  }
  curRecordedBytes += bytes;
  return true;
}

function preflightScratch(
  scratchBytes: number,
  operation: OverflowOperation,
  identity?: ReactiveIdentity
): boolean {
  if (!curComplete) return false;
  if (!Number.isSafeInteger(scratchBytes) || curRecordedBytes + scratchBytes > activeLimit()) {
    overflowActive({
      operation,
      reason: Number.isSafeInteger(scratchBytes) ? "scratch-byte-limit" : "unrepresentable-size",
      attemptedBytes: scratchBytes,
      identity
    });
    return false;
  }
  return true;
}

/** Encoded tape charge. Full prior blocks are encoded; B covers only the unused final block. */
function tapeAppendBytes(ints: number, offset = tn): number {
  if (ints > BLOCK) return Number.POSITIVE_INFINITY;
  return ints * 4 + (offset + ints > BLOCK ? (BLOCK - offset) * 4 + REF_BYTES : 0);
}

function tapeOffsetAfter(ints: number, offset = tn): number {
  return offset + ints > BLOCK ? ints : offset + ints;
}

function tapePairBytes(firstInts: number, secondInts: number): number {
  return tapeAppendBytes(firstInts) + tapeAppendBytes(secondInts, tapeOffsetAfter(firstInts));
}

function valueInsertionBytes(value: unknown): number {
  return retainedValueBytes(value) +
    (vcur.length === BLOCK ? ARRAY_HEADER_BYTES + REF_BYTES : 0);
}

export let certificationMode = false;

function openTxn(kind: number, arg: number): boolean {
  if (nextTxnId > MAX_INT32) {
    if (transactionIdentifierSpaceUnavailableSince === 0) {
      transactionIdentifierSpaceUnavailableSince = nextTxnId;
    }
    curId = nextTxnId;
    return false;
  }
  open = true;
  curId = nextTxnId++;
  curKind = kind;
  curArg = arg;
  curRounds = 0;
  curCap = settlingRoundLimit();
  curVerdict = 0;
  curStart = pos();
  curVStart = vcount;
  curComplete = true;
  curRecordedBytes = ACTIVE_ENVELOPE_BYTES;
  curOverflowBytes = 0;
  curHostSkipped = false;
  return true;
}

function ensureOpen(kind: number, arg: number): boolean {
  return open || openTxn(kind, arg);
}

function closeTxn(heapEmpty: boolean): void {
  if (!open) return;
  if (
    curHostSkipped && curKind === CAUSE_UNATTRIBUTED && curComplete && curVerdict === 0 &&
    pos() === curStart && vcount === curVStart
  ) {
    // Only host-scoped work ran: the transaction holds no fact. Its id is reused, so the
    // recorded sequence stays contiguous.
    open = false;
    nextTxnId = curId;
    return;
  }
  if ((en + 1) * EW > env.length) {
    const e = new Int32Array(env.length * 2);
    e.set(env.subarray(0, en * EW));
    env = e;
  }
  const b = en * EW;
  env[b + E_ID] = curId;
  env[b + E_KIND] = curKind;
  env[b + E_ARG] = curArg;
  env[b + E_ROUNDS] = curRounds;
  env[b + E_CAP] = curCap;
  env[b + E_VERDICT] = curVerdict;
  env[b + E_HEAP] = heapEmpty ? 1 : 0;
  env[b + E_START] = curStart;
  env[b + E_VSTART] = curVStart;
  env[b + E_COMPLETE] = curComplete ? 1 : 0;
  env[b + E_OVERFLOW_BYTES] = curOverflowBytes;
  env[b + E_OVERFLOW_LIMIT] = curComplete || curOverflowBytes === 0 ? 0 : activeLimit();
  en++;
  open = false;
  compact();
}

const RETENTION_SLACK_DIVISOR = 4;

/** Drop and rebuild closed prefixes until both host bounds hold. */
function compact(): void {
  if (journalConfig === undefined || en === 0) return;
  while (en > 0) {
    const reasons: ("count" | "bytes")[] = [];
    if (en > journalConfig.limits.closedTransactions) reasons.push("count");
    if (journalStorageBytes().total > journalConfig.limits.retainedBytes) reasons.push("bytes");
    if (reasons.length === 0) {
      // A full-drop compaction has no retained successor yet. The first record that now fits is
      // the exact successor of that hole; do not leave `after` as a guessed or stale id.
      if (retentionHole !== null && retentionHole.after === null) {
        retentionHole = { ...retentionHole, after: env[E_ID] };
      }
      return;
    }
    // Each pass rebuilds all retained storage, so a pass drops to a low-water mark (a quarter below
    // the count bound, or a quarter of the records for bytes) instead of to the bound itself:
    // a journal held at its bound then rebuilds once per many closes, not on every close.
    const limit = journalConfig.limits.closedTransactions;
    let drop = Math.max(
      1,
      en - (limit - Math.floor(limit / RETENTION_SLACK_DIVISOR)),
      reasons.includes("bytes") ? Math.floor(en / RETENTION_SLACK_DIVISOR) : 0
    );
    if (drop >= en) drop = en - 1;
    if (drop <= 0) {
      const transaction = env[E_ID];
      retentionHole = {
        kind: "retention-hole",
        first: retentionHole?.first ?? transaction,
        last: transaction,
        reasons: [...new Set([...(retentionHole?.reasons ?? []), ...reasons])],
        before: null,
        after: null
      };
      compactedBefore = transaction;
      if (stateRootUnavailableSince === 0) stateRootUnavailableSince = nextTxnId;
      if (dependencyHistoryUnavailableSince === 0) dependencyHistoryUnavailableSince = nextTxnId;
      blocks = [new Int32Array(BLOCK)];
      bi = 0;
      tape = blocks[0]!;
      tn = 0;
      liveStart = 0;
      vblocks = [[]];
      vbi = 0;
      vcur = vblocks[0]!;
      vcount = 0;
      valueStorageBytes = 0;
      env = new Int32Array(EW * INITIAL_ENV_ROWS);
      en = 0;
      resetIdentityTable();
      resetBuiltinSiteTable();
      clearBaseLists();
      lastListPos = new Int32Array(INITIAL_LIST_CAPACITY).fill(-1);
      lastDisposedTxn.length = 0;
      if (suspensionByNode.size !== 0) asyncCauseHistoryUnavailable = true;
      suspensionByNode.clear();
      objIds = new Map();
      if (journalStorageBytes().total > journalConfig.limits.retainedBytes) {
        throw new RangeError("journal: retained limit cannot hold fixed journal storage");
      }
      return;
    }
    // Preserve only the chained state root. This bounded scan does not materialize transactions,
    // dependency deltas, occurrence objects, or read arrays.
    rootBeforeLive = stateRootThroughPrefix(rootBeforeLive, drop);
    const keepStart = env[drop * EW + E_START];
    const keepVStart = env[drop * EW + E_VSTART];
    const firstRemoved = env[E_ID];
    const lastRemoved = env[(drop - 1) * EW + E_ID];
    const after = env[drop * EW + E_ID];
    compactedBefore = lastRemoved;
    retentionHole = {
      kind: "retention-hole",
      first: retentionHole?.first ?? firstRemoved,
      last: lastRemoved,
      reasons: [...new Set([...(retentionHole?.reasons ?? []), ...reasons])],
      before: null,
      after
    };
    foldLists(liveStart, keepStart);
    liveStart = keepStart;
    for (let b = 0; b < keepStart >> SHIFT; b++) blocks[b] = null;
    for (let b = 0; b < keepVStart >> SHIFT; b++) vblocks[b] = null;
    env.copyWithin(0, drop * EW, en * EW);
    en -= drop;
    rebuildRetainedStorage();
  }
}
let compactedBefore = 0;
let rootBeforeLive = "";

/**
 * Per-consumer dep lists as of the start of the retained tape. LIST is recorded only when a
 * consumer's dep set changes, so the state before the first retained op must be kept somewhere:
 * resetJournal() and compact() fold the ops they discard into this base, and readJournal()
 * replays from it. Without this, a reset would make an unchanged computation look dep-less and
 * its next change look like a fresh add.
 */
let baseLists = new Map<number, number[]>();
/** Storage charged for `baseLists` entries, kept by `setBaseList`/`deleteBaseList`. */
let baseListBytes = 0;
function baseListEntryBytes(list: readonly number[]): number {
  return TABLE_ENTRY_BYTES + ARRAY_HEADER_BYTES + list.length * 4;
}
function setBaseList(consumer: number, list: number[]): void {
  const previous = baseLists.get(consumer);
  if (previous !== undefined) baseListBytes -= baseListEntryBytes(previous);
  baseLists.set(consumer, list);
  baseListBytes += baseListEntryBytes(list);
}
function deleteBaseList(consumer: number): void {
  const previous = baseLists.get(consumer);
  if (previous === undefined) return;
  baseListBytes -= baseListEntryBytes(previous);
  baseLists.delete(consumer);
}
function clearBaseLists(): void {
  baseLists = new Map();
  baseListBytes = 0;
}
/** Transaction id that last recorded each identity's terminal disposal. */
const lastDisposedTxn: number[] = [];
/** Global tape position of each identity's latest retained LIST op (−1: none, or disposed).
 * Dense identity indexes make LIST replacement and disposal bookkeeping allocation-free. */
let lastListPos = new Int32Array(INITIAL_LIST_CAPACITY).fill(-1);
function noteList(id: number, p: number): void {
  if (id >= lastListPos.length) {
    let cap = lastListPos.length * 2;
    while (cap <= id) cap *= 2;
    const t = new Int32Array(cap).fill(-1);
    t.set(lastListPos);
    lastListPos = t;
  }
  lastListPos[id] = p;
}
function foldLists(from: number, to: number): void {
  const lastInPrefix = new Map<number, number>();
  for (let i = from; i < to; ) {
    const b = blocks[i >> SHIFT]!;
    const o = i & MASK;
    if (b[o] === OP_LIST) {
      lastInPrefix.set(b[o + 1], i);
    } else if (b[o] === OP_DISPOSED) {
      lastInPrefix.set(b[o + 1], -1);
    }
    i = stepOp(i);
  }
  // The state at `to` is the last LIST/disposal inside the discarded prefix. A later retained
  // LIST must not suppress this boundary state: readers need it to derive that retained delta.
  for (const [consumer, position] of lastInPrefix) {
    if (position === -1) {
      deleteBaseList(consumer);
      continue;
    }
    const b = blocks[position >> SHIFT]!;
    const o = position & MASK;
    const n = b[o + 2];
    const list = new Array<number>(n);
    for (let k = 0; k < n; k++) list[k] = b[o + 3 + k];
    setBaseList(consumer, list);
  }
}

/** Advance over one op at global position i. */
function stepOp(i: number): number {
  const b = blocks[i >> SHIFT]!;
  const o = i & MASK;
  switch (b[o]) {
    case OP_PAD:
      return (i & ~MASK) + BLOCK; // rest of block is padding
    case OP_RECOMPUTE:
    case OP_DISPOSED:
    case OP_SUSPEND:
    case OP_STALE:
      return i + 2;
    case OP_LIST:
      return i + 3 + b[o + 2];
    case OP_COMMIT:
      return i + 4;
    case OP_TRANSITION:
    case OP_READ:
      return i + 3;
    default:
      throw new Error(`journal: bad op ${b[o]} at ${i}`);
  }
}

export interface JournalStorageUsage {
  readonly tape: number;
  readonly envelopes: number;
  readonly values: number;
  readonly identities: number;
  readonly sites: number;
  readonly dependencyState: number;
  readonly metadata: number;
  readonly total: number;
}

function stringTableBytes(values: readonly string[]): number {
  let bytes = EMPTY_STRING_TABLE_BYTES;
  for (const value of values) bytes += stringTableEntryBytes(value);
  return bytes;
}

function stringTableEntryBytes(value: string): number {
  return REF_BYTES + TABLE_ENTRY_BYTES + utf8Bytes(value);
}

function emptyJournalStorageBytes(): number {
  const tapeBytes = ARRAY_HEADER_BYTES + REF_BYTES + BLOCK * 4;
  const envelopes = EW * INITIAL_ENV_ROWS * 4;
  const valueBytes = ARRAY_HEADER_BYTES + REF_BYTES + ARRAY_HEADER_BYTES;
  const identityBytes = ARRAY_HEADER_BYTES + MAP_HEADER_BYTES;
  const siteBytes = stringTableBytes(BUILTIN_SITES);
  const dependencyBytes =
    MAP_HEADER_BYTES +
    INITIAL_LIST_CAPACITY * 4 +
    ARRAY_HEADER_BYTES +
    MAP_HEADER_BYTES +
    MAP_HEADER_BYTES;
  return tapeBytes + envelopes + valueBytes + identityBytes + siteBytes + dependencyBytes + 128;
}

export function journalStorageBytes(): JournalStorageUsage {
  let tapeBytes = ARRAY_HEADER_BYTES + blocks.length * REF_BYTES;
  for (const block of blocks) if (block !== null) tapeBytes += block.byteLength;
  let valueBytes = ARRAY_HEADER_BYTES + vblocks.length * REF_BYTES + valueStorageBytes;
  for (const block of vblocks) if (block !== null) valueBytes += ARRAY_HEADER_BYTES;
  const identityBytes = identityTableStorageBytes;
  const siteBytes = siteTableStorageBytes;
  let dependencyBytes = MAP_HEADER_BYTES + lastListPos.byteLength + baseListBytes;
  dependencyBytes += ARRAY_HEADER_BYTES + lastDisposedTxn.length * REF_BYTES;
  dependencyBytes += MAP_HEADER_BYTES + suspensionByNode.size * TABLE_ENTRY_BYTES * 2;
  dependencyBytes += MAP_HEADER_BYTES + objIds.size * TABLE_ENTRY_BYTES * 2;
  const metadataBytes =
    128 +
    utf8Bytes(rootBeforeLive) +
    (retentionHole === null ? 0 : 48 + retentionHole.reasons.length * REF_BYTES);
  const envelopes = env.byteLength;
  const total =
    tapeBytes +
    envelopes +
    valueBytes +
    identityBytes +
    siteBytes +
    dependencyBytes +
    metadataBytes;
  return {
    tape: tapeBytes,
    envelopes,
    values: valueBytes,
    identities: identityBytes,
    sites: siteBytes,
    dependencyState: dependencyBytes,
    metadata: metadataBytes,
    total
  };
}

/** Test seam: `journalStorageBytes().total` with values and base lists recounted, not tracked. */
export function recountedJournalStorageBytes(): number {
  let values = 0;
  for (const block of vblocks) if (block !== null) for (const value of block) values += retainedValueBytes(value);
  let lists = 0;
  for (const list of baseLists.values()) lists += baseListEntryBytes(list);
  return journalStorageBytes().total - valueStorageBytes - baseListBytes + values + lists;
}

/** Rebase retained storage after prefix compaction and remap every dense table it references. */
function rebuildRetainedStorage(): void {
  const oldBlocks = blocks;
  const oldVBlocks = vblocks;
  const oldIdentities = identities;
  const oldSites = sites;
  const oldEnv = env;
  const oldBase = baseLists;
  const oldSuspensions = suspensionByNode;
  const oldIdentityBytes = identityTableStorageBytes;
  const oldEnd = pos();
  const oldValueAt = (index: number): unknown => oldVBlocks[index >> SHIFT]![index & MASK];
  const identityRemap = new Int32Array(oldIdentities.length).fill(-1);

  // After prefix folding, source storage is <= 6S. Target storage is <= source and
  // identityRemap is four bytes per old identity, less than that identity's encoded table entry.
  // Root/fold scratch has already been released. Thus rebuild's coded transient is <= 18S;
  // retries discard one target before constructing the next and never accumulate snapshots.
  if (identityRemap.byteLength > oldIdentityBytes) {
    throw new Error("journal: identity remap exceeds its coded source bound");
  }

  blocks = [new Int32Array(BLOCK)];
  bi = 0;
  tape = blocks[0]!;
  tn = 0;
  liveStart = 0;
  vblocks = [[]];
  vbi = 0;
  vcur = vblocks[0]!;
  vcount = 0;
  valueStorageBytes = 0;
  resetIdentityTable();
  clearBaseLists();
  suspensionByNode = new Map();
  lastListPos = new Int32Array(INITIAL_LIST_CAPACITY).fill(-1);
  lastDisposedTxn.length = 0;

  const remapIdentity = (old: number): number => {
    let next = identityRemap[old];
    if (next !== -1) return next;
    const identity = oldIdentities[old];
    if (identity === undefined) throw new Error(`journal: missing compacted identity ${old}`);
    next = identityIndexOf(identity);
    identityRemap[old] = next;
    return next;
  };

  for (const [consumer, producers] of oldBase) {
    const remapped = new Array<number>(producers.length);
    for (let i = 0; i < producers.length; i++) remapped[i] = remapIdentity(producers[i]);
    setBaseList(remapIdentity(consumer), remapped);
  }
  for (const [node, transaction] of oldSuspensions) {
    suspensionByNode.set(remapIdentity(node), transaction);
  }

  resetBuiltinSiteTable();

  let envCapacity = EW * INITIAL_ENV_ROWS;
  while (envCapacity < en * EW) envCapacity *= 2;
  env = new Int32Array(envCapacity);
  for (let r = 0; r < en; r++) {
    const oldRow = r * EW;
    const newRow = r * EW;
    for (let column = 0; column < EW; column++) env[newRow + column] = oldEnv[oldRow + column];
    if (env[newRow + E_KIND] === CAUSE_EXPLICIT || env[newRow + E_KIND] === CAUSE_UNATTRIBUTED) {
      const site = oldSites[oldEnv[oldRow + E_ARG]];
      if (site === undefined) throw new Error("journal: missing compacted cause site");
      env[newRow + E_ARG] = internSite(site);
    }
    env[newRow + E_START] = pos();
    env[newRow + E_VSTART] = vcount;
    let i = oldEnv[oldRow + E_START];
    const end = r + 1 < en ? oldEnv[oldRow + EW + E_START] : oldEnd;
    while (i < end) {
      const source = oldBlocks[i >> SHIFT]!;
      const offset = i & MASK;
      const op = source[offset];
      if (op === OP_PAD) {
        i = (i & ~MASK) + BLOCK;
        continue;
      }
      const next = (() => {
        switch (op) {
          case OP_RECOMPUTE:
          case OP_DISPOSED:
          case OP_SUSPEND:
          case OP_STALE:
            return i + 2;
          case OP_LIST:
            return i + 3 + source[offset + 2];
          case OP_COMMIT:
            return i + 4;
          case OP_TRANSITION:
          case OP_READ:
            return i + 3;
          default:
            throw new Error(`journal: bad compacted op ${op} at ${i}`);
        }
      })();
      const length = next - i;
      reserve(length);
      const newPosition = pos();
      tape[tn++] = op;
      if (op === OP_LIST) {
        const consumer = remapIdentity(source[offset + 1]);
        tape[tn++] = consumer;
        const count = source[offset + 2];
        tape[tn++] = count;
        for (let k = 0; k < count; k++) tape[tn++] = remapIdentity(source[offset + 3 + k]);
        noteList(consumer, newPosition);
      } else if (op === OP_COMMIT) {
        tape[tn++] = remapIdentity(source[offset + 1]);
        tape[tn++] = source[offset + 2];
        tape[tn++] = pushValue(oldValueAt(source[offset + 3]));
      } else if (op === OP_READ) {
        tape[tn++] = remapIdentity(source[offset + 1]);
        tape[tn++] = remapIdentity(source[offset + 2]);
      } else if (op === OP_TRANSITION) {
        tape[tn++] = source[offset + 1];
        tape[tn++] = source[offset + 2];
      } else if (op === OP_DISPOSED) {
        const identity = remapIdentity(source[offset + 1]);
        tape[tn++] = identity;
        if (identity < lastListPos.length) lastListPos[identity] = -1;
      } else {
        tape[tn++] = remapIdentity(source[offset + 1]);
      }
      i = next;
    }
  }
}

function maybeClosePullOnly(): void {
  if (hookDepth === 0 && !drainActive && stimulusDepth === 0 && open) closeTxn(true);
}

function identityFor(n: WiringNode): ReactiveIdentity | undefined {
  return !recordFrameworkIdentities
    ? authoredIdentityOf(n)
    : identityOf(n);
}

function pairIdentityBytes(first: ReactiveIdentity, second: ReactiveIdentity): number {
  return identityInsertionBytes(first) +
    (second === first ? 0 : identityInsertionBytes(second));
}

function predictedIdentityIndex(identity: ReactiveIdentity): number {
  return identityIx.get(identity) ?? identities.length;
}

function lastListGrowthBytes(index: number): number {
  if (index < lastListPos.length) return 0;
  let capacity = lastListPos.length;
  while (capacity <= index) capacity *= 2;
  return (capacity - lastListPos.length) * 4;
}

function dependencyIdentityCount(el: WiringNode): number {
  let count = 0;
  for (let d = el._deps; d; d = d._nextDep as typeof d) {
    if (identityFor(d._dep) !== undefined) count++;
    if (count > BLOCK - 3) return count;
  }
  return count;
}

function identityScratchBytes(maximumEntries: number, arrayEntries: number): number {
  return ARRAY_HEADER_BYTES + arrayEntries * REF_BYTES +
    MAP_HEADER_BYTES + maximumEntries * TABLE_ENTRY_BYTES;
}

interface PreparedIdentities {
  readonly values: ReactiveIdentity[];
  readonly insertionBytes: number;
}

function prepareDependencyIdentities(
  el: WiringNode,
  consumer: ReactiveIdentity,
  count: number
): PreparedIdentities {
  const values = new Array<ReactiveIdentity>(count);
  const seen = new Set<ReactiveIdentity>();
  seen.add(consumer);
  let insertionBytes = identityInsertionBytes(consumer);
  let index = 0;
  for (let d = el._deps; d; d = d._nextDep as typeof d) {
    const identity = identityFor(d._dep);
    if (identity === undefined) continue;
    values[index++] = identity;
    if (!seen.has(identity)) {
      seen.add(identity);
      insertionBytes += identityInsertionBytes(identity);
    }
  }
  return { values, insertionBytes };
}

function pushPreparedList(id: number, dependencies: readonly ReactiveIdentity[]): void {
  const n = dependencies.length;
  reserve(3 + n);
  noteList(id, pos());
  tape[tn++] = OP_LIST;
  tape[tn++] = id;
  tape[tn++] = n;
  for (const dependency of dependencies) tape[tn++] = identityIndexOf(dependency);
}

// Occupied heap slots lie in [0, _max] (insert bumps _max; runHeap drains 0.._max and resets
// it), so this is bounded by graph height, not by the 2000-slot backing array — v1 scanned all
// 2000 slots of both heaps per public flush(), ~5 µs, most of v1's per-flush cost.
function heapHasNodes(heap: WiringHeap): boolean {
  for (let h = 0; h <= heap._max; h++) if (heap._heap[h] !== undefined) return true;
  return false;
}

function objectId(o: object): number | undefined {
  let id = objIds.get(o);
  if (id == null) {
    if (nextObjId > MAX_INT32) {
      if (objectIdentifierSpaceUnavailableSince === 0) {
        objectIdentifierSpaceUnavailableSince = curId;
      }
      if (objectDerivedHistoryUnavailableSince === 0) {
        objectDerivedHistoryUnavailableSince = curId;
      }
      curComplete = false;
      return undefined;
    }
    id = nextObjId++;
    objIds.set(o, id);
  }
  return id;
}

function recordDisposed(identity: ReactiveIdentity): void {
  if (!ensureOpen(CAUSE_UNATTRIBUTED, SITE_DISPOSE)) return;
  const existing = identityIx.get(identity);
  if (existing !== undefined && lastDisposedTxn[existing] === curId) return;
  // Disposal is terminal for pending ancestry even when the evidence record is already
  // incomplete. Do this before the active-byte preflight so an overflow cannot retain the map entry.
  if (existing !== undefined) suspensionByNode.delete(existing);
  const predicted = predictedIdentityIndex(identity);
  const listGrowth = predicted >= lastDisposedTxn.length
    ? (predicted + 1 - lastDisposedTxn.length) * REF_BYTES
    : 0;
  if (!preflightActive(
    tapeAppendBytes(2) +
    identityInsertionBytes(identity) +
    listGrowth,
    "dispose",
    identity
  )) return;
  const id = identityIndexOf(identity);
  lastDisposedTxn[id] = curId;
  reserve(2);
  tape[tn++] = OP_DISPOSED;
  tape[tn++] = id;
  if (id < lastListPos.length) lastListPos[id] = -1;
}

// ------------------------------------------------------------------ the hooks (hot path)

const hooks: Wiring = {
  _certOn: false,

  _recomputeEnter(_el) {
    hookDepth++;
    return edgeSeq;
  },

  _recomputeExit(el, mark) {
    const identity = skipHost(el) ? undefined : identityFor(el);
    if (identity !== undefined) {
      if (!open && !openTxn(CAUSE_UNATTRIBUTED, SITE_RECOMPUTE)) {
        hookDepth--;
        return;
      }
      const changed = edgeSeq !== mark;
      const dependencyCount = changed ? dependencyIdentityCount(el) : 0;
      const listInts = changed ? 3 + dependencyCount : 0;
      const staleInts = el._x?._error ? 2 : 0;
      const suspended = !!((el._statusFlags as number) & STATUS_PENDING || el._x?._inFlight);
      const suspendInts = suspended ? 2 : 0;
      const predicted = predictedIdentityIndex(identity);
      const listGrowth = changed ? lastListGrowthBytes(predicted) : 0;
      const scratchBytes = changed
        ? identityScratchBytes(dependencyCount + 1, dependencyCount) +
          (listGrowth === 0 ? 0 : lastListPos.byteLength)
        : 0;
      if (listInts > BLOCK || !preflightScratch(scratchBytes, "recompute", identity)) {
        if (listInts > BLOCK) {
          overflowActive({ operation: "recompute", reason: "operation-too-large", identity });
        }
        hookDepth--;
        maybeClosePullOnly();
        return;
      }
      const prepared = changed
        ? prepareDependencyIdentities(el, identity, dependencyCount)
        : { values: [] as ReactiveIdentity[], insertionBytes: identityInsertionBytes(identity) };
      const bytes =
        tapePairBytes(listInts, 2 + staleInts + suspendInts) +
        prepared.insertionBytes +
        listGrowth +
        (suspended && !suspensionByNode.has(predicted) ? TABLE_ENTRY_BYTES * 2 : 0);
      if (preflightActive(bytes, "recompute", identity, scratchBytes, Math.max(2, listInts))) {
        const id = identityIndexOf(identity);
        if (listInts !== 0) pushPreparedList(id, prepared.values);
        reserve(2 + staleInts + suspendInts);
        tape[tn++] = OP_RECOMPUTE;
        tape[tn++] = id;
        if (el._x?._error) {
          tape[tn++] = OP_STALE;
          tape[tn++] = id;
        }
        if (suspended) {
          tape[tn++] = OP_SUSPEND;
          tape[tn++] = id;
          suspensionByNode.set(id, curId);
        }
      }
    }
    hookDepth--;
    maybeClosePullOnly();
  },

  _edge() {
    edgeSeq++;
  },

  _read(dep, sub) {
    if (skipHost(sub)) return;
    const consumer = identityFor(sub),
      producer = identityFor(dep);
    if (consumer === undefined || producer === undefined) return;
    if (!ensureOpen(CAUSE_UNATTRIBUTED, SITE_LINK)) return;
    if (!preflightActive(tapeAppendBytes(3) + pairIdentityBytes(consumer, producer), "read", consumer)) return;
    const c = identityIndexOf(consumer),
      p = identityIndexOf(producer);
    reserve(3);
    tape[tn++] = OP_READ;
    tape[tn++] = c;
    tape[tn++] = p;
  },

  _commit(n) {
    if (skipHost(n)) return;
    const identity = identityFor(n);
    if (identity === undefined) return;
    if (!open && !openTxn(CAUSE_UNATTRIBUTED, SITE_COMMIT)) return;
    const v = n._pendingValue;
    const t = typeof v;
    const hashAtCommit = t === "string" || t === "bigint" ||
      (t === "object" && v !== null) || t === "function";
    const hashBytes = hashAtCommit
      ? REF_BYTES + 16 + (vcur.length === BLOCK ? ARRAY_HEADER_BYTES + REF_BYTES : 0)
      : valueInsertionBytes(v);
    const retainedBytes = tapeAppendBytes(4) + identityInsertionBytes(identity) + hashBytes;
    let hash: string | undefined;
    if (hashAtCommit) {
      const scratchLimit = activeLimit() - curRecordedBytes - retainedBytes;
      if (scratchLimit < 0) {
        overflowActive({
          operation: "commit", reason: "active-byte-limit", identity,
          valueKind: overflowValueKind(v), attemptedBytes: retainedBytes
        });
        return;
      }
      const usage: { usedBytes: number; attemptedBytes?: number } = { usedBytes: 0 };
      const hashed = hashCanonicalReactiveValueWithin(
        v,
        scratchLimit,
        journalConfig!.canonicalInspection,
        usage
      );
      if (hashed === CANONICAL_BUDGET_EXCEEDED) {
        overflowActive({
          operation: "commit", reason: "value-hash-budget", identity,
          valueKind: overflowValueKind(v), scratchBytesUsed: usage.usedBytes,
          attemptedBytes: usage.attemptedBytes, hashBudgetBytes: scratchLimit
        });
        return;
      }
      hash = hashed;
    }
    if (!preflightActive(retainedBytes, "commit", identity, 0, BLOCK, undefined, v)) return;
    const retained = hashAtCommit ? new Hashed(hash!) : v;
    const id = identityIndexOf(identity);
    const idx = pushValue(retained);
    if (tn + 4 > BLOCK) grow(4);
    tape[tn++] = OP_COMMIT;
    tape[tn++] = id;
    tape[tn++] = curRounds;
    tape[tn++] = idx;
  },

  _signal(s, owner) {
    if (hostScopesMarked && owner !== null && ownerIsHost(owner)) hostSignals.add(s);
  },

  _disposeEnter(node, self) {
    hookDepth++;
    if (self) {
      const identity = skipHost(node) ? undefined : identityFor(node);
      if (identity !== undefined) {
        recordDisposed(identity);
      }
      // The tape already owns the historical string. Disposal removes only the live lookup.
      unbindIdentity(node);
    }
  },

  _disposeExit() {
    hookDepth--;
    maybeClosePullOnly();
  },

  _executorRetire(identity) {
    recordDisposed(identity);
    maybeClosePullOnly();
  },

  _round() {
    if (!ensureOpen(CAUSE_UNATTRIBUTED, SITE_FLUSH)) return;
    curRounds++;
  },

  _overCap() {
    return open && curRounds >= curCap;
  },

  _breach(dirtyHeap, _scheduled) {
    if (!ensureOpen(CAUSE_UNATTRIBUTED, SITE_FLUSH)) return;
    curVerdict = 1;
    const collected = collectTerminalBreachSites(dirtyHeap, identityFor);
    terminalBreach = Object.freeze({
      transaction: curId,
      sites: collected.sites,
      sitesComplete: collected.sitesComplete
    });
    const diagnostic: JournalSettlingCapDiagnostic = Object.freeze({
      code: "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
      fault: "user",
      repairId: "break-write-cycle",
      params: Object.freeze({
        transaction: String(curId),
        rounds: curRounds,
        limit: curCap,
        sites: collected.sites,
        sitesComplete: collected.sitesComplete
      })
    });
    // The scheduler calls this only while work remains. Closing as non-empty avoids a second
    // heap walk after the terminal collector's one required scan.
    closeTxn(false);
    emitSettlingCap(diagnostic);
  },

  _drainOpen() {
    drainActive = true;
  },

  _drainClose(dirtyHeap, scheduled) {
    drainActive = false;
    // One explicit host stimulus may contain multiple sequential public drains. Scheduler re-entry
    // does not mint a new external cause: the owning endStimulus closes after the final drain.
    // Outside an explicit scope, preserve the donor's outermost-drain close.
    if (open && stimulusDepth === 0) {
      closeTxn(!heapHasNodes(dirtyHeap) && !scheduled);
    }
  },

  _transition(kind, t) {
    if (!ensureOpen(CAUSE_UNATTRIBUTED, SITE_FLUSH)) return;
    const known = objIds.has(t);
    if (!known && nextObjId > MAX_INT32) {
      objectId(t);
      return;
    }
    if (!preflightActive(tapeAppendBytes(3) + (known ? 0 : TABLE_ENTRY_BYTES * 2), "transition")) {
      if (kind === 2) objIds.delete(t);
      return;
    }
    const transitionId = objectId(t);
    if (transitionId === undefined) return;
    reserve(3);
    tape[tn++] = OP_TRANSITION;
    tape[tn++] = kind;
    tape[tn++] = transitionId;
    if (kind === 2) objIds.delete(t);
  },

  _asyncResume(el) {
    // A host resumption opens no async-resume transaction of its own.
    if (skipHost(el)) return;
    const identity = identityFor(el);
    const id = identity === undefined ? undefined : identityIx.get(identity);
    const suspendedFrom = typeof id === "number" ? suspensionByNode.get(id) : undefined;
    if (typeof id === "number") suspensionByNode.delete(id);
    const from =
      suspendedFrom ??
      (en > 0 ? env[(en - 1) * EW + E_ID] : open ? curId : 0);
    // A synchronous thenable may settle while an admitted host stimulus is
    // still active. That settlement belongs to the host transaction; splitting
    // it here would mint an empty async-resume predecessor and lose host ownership.
    if (stimulusDepth > 0) return;
    // `from` may name the open transaction: it is closed as recorded, never dropped.
    curHostSkipped = false;
    if (open) closeTxn(true);
    openTxn(
      suspendedFrom === undefined && asyncCauseHistoryUnavailable
        ? CAUSE_ASYNC_UNAVAILABLE
        : CAUSE_ASYNC,
      from
    );
  },

  _asyncTrimmed(el) {
    if (skipHost(el)) return;
    const identity = identityFor(el);
    if (identity === undefined) return;
    if (!ensureOpen(CAUSE_UNATTRIBUTED, SITE_ASYNC)) return;
    const count = dependencyIdentityCount(el);
    const ints = 3 + count;
    const predicted = predictedIdentityIndex(identity);
    const listGrowth = lastListGrowthBytes(predicted);
    const scratchBytes = identityScratchBytes(count + 1, count) +
      (listGrowth === 0 ? 0 : lastListPos.byteLength);
    if (ints > BLOCK || !preflightScratch(scratchBytes, "async-trim", identity)) {
      if (ints > BLOCK) {
        overflowActive({ operation: "async-trim", reason: "operation-too-large", identity });
      }
      return;
    }
    const prepared = prepareDependencyIdentities(el, identity, count);
    if (!preflightActive(
      tapeAppendBytes(ints) + prepared.insertionBytes + listGrowth,
      "async-trim",
      identity,
      scratchBytes,
      ints
    )) return;
    pushPreparedList(identityIndexOf(identity), prepared.values);
  }
};

// ------------------------------------------------------------------ install / control

function validatedConfig(config: JournalConfig): Readonly<JournalConfig> {
  const limits = config?.limits;
  const settlingRounds = limits?.settlingRounds ?? DEFAULT_SETTLING_ROUNDS;
  const values = [
    limits?.closedTransactions,
    limits?.retainedBytes,
    limits?.activeTransactionBytes,
    settlingRounds
  ];
  if (
    typeof config?.emit !== "function" ||
    (config?.recordFrameworkIdentities !== undefined &&
      typeof config.recordFrameworkIdentities !== "boolean") ||
    typeof config?.canonicalInspection?.ownKeys !== "function" ||
    typeof config?.canonicalInspection?.bigintToString !== "function" ||
    values.some(value => !Number.isSafeInteger(value) || value! <= 0)
  ) {
    throw new TypeError("journal: invalid host configuration");
  }
  if (
    limits.closedTransactions > MAX_INT32 ||
    limits.activeTransactionBytes > MAX_INT32 ||
    limits.retainedBytes > MAX_INT32 ||
    settlingRounds > MAX_INT32
  ) {
    throw new RangeError("journal: host limit is not representable by the coded storage model");
  }
  if (limits.activeTransactionBytes < ACTIVE_ENVELOPE_BYTES) {
    throw new RangeError("journal: active transaction limit cannot hold its overflow marker");
  }
  if (limits.retainedBytes < emptyJournalStorageBytes()) {
    throw new RangeError("journal: retained limit cannot hold empty journal storage");
  }
  // S = R + A + B is the journal-owned open resident+scratch bound. Host-owned canonical key/
  // BigInt inspection is outside this claim; only results admitted by its scalar cap cross into A.
  // Canonical commit scratch is admitted from the unused part of A and released before detail
  // mutates. Every retained commit value that can
  // have proportional canonical syntax is stored as a 16-byte hash/UNHASHABLE marker, so the root
  // scan allocates only a last-write Map, sorted-key vector, sorting workspace, and bounded
  // primitive/hash spelling: <= 2A + 256.
  // Other compaction phases are sequential: env growth <= 3S; prefix fold <= 10S; rebuild
  // source+target+identity-remap <= 18S. A retry replaces its target. Thus C = 18S + 256.
  const openBound = limits.retainedBytes + limits.activeTransactionBytes + TAPE_ALLOCATOR_SLACK_BYTES;
  const compactionBound = 18 * openBound + 256;
  if (!Number.isSafeInteger(openBound) || !Number.isSafeInteger(compactionBound)) {
    throw new RangeError("journal: configured storage bounds are not safely representable");
  }
  return Object.freeze({
    recordFrameworkIdentities: config.recordFrameworkIdentities ?? true,
    limits: Object.freeze({
      closedTransactions: limits.closedTransactions,
      retainedBytes: limits.retainedBytes,
      activeTransactionBytes: limits.activeTransactionBytes,
      settlingRounds
    }),
    emit: config.emit,
    canonicalInspection: Object.freeze({
      ownKeys: config.canonicalInspection.ownKeys,
      bigintToString: config.canonicalInspection.bigintToString
    })
  });
}

export function installJournal(config: JournalConfig): JournalSession {
  const acceptedConfig = validatedConfig(config);
  const token = Object.create(null) as object;
  claimWiring(hooks, token);
  try {
    journalConfig = acceptedConfig;
    resetJournalState(true);
    resetIdentityTable();
    resetBuiltinSiteTable();
    clearBaseLists();
    lastDisposedTxn.length = 0;
    lastListPos = new Int32Array(INITIAL_LIST_CAPACITY).fill(-1);
    suspensionByNode = new Map();
    edgeSeq = 0;
    certificationMode = false;
    hooks._certOn = false;
    if (journalStorageBytes().total > acceptedConfig.limits.retainedBytes) {
      throw new RangeError("journal: retained limit cannot hold initialized journal storage");
    }
    recordFrameworkIdentities = acceptedConfig.recordFrameworkIdentities !== false;
  } catch (error) {
    journalConfig = undefined;
    releaseWiring(token);
    throw error;
  }
  let alive = true;
  const session: JournalSession = {
    dispose() {
      if (!alive) return;
      if (stimulusDepth !== 0) {
        throw new Error("journal: cannot dispose with an active stimulus");
      }
      alive = false;
      releaseWiring(token);
      journalConfig = undefined;
    },
    withStimulus(site, fn) {
      if (!alive) throw new Error("journal: session is disposed");
      return withStimulus(site, fn);
    },
    beginStimulus(site) {
      if (!alive) throw new Error("journal: session is disposed");
      return beginStimulus(site);
    },
    beginSuccessor(parent) {
      if (!alive) throw new Error("journal: session is disposed");
      return beginSuccessor(parent);
    },
    endStimulus(scope) {
      if (!alive) throw new Error("journal: session is disposed");
      endStimulus(scope);
    }
  };
  return session;
}
export function wiringInstalled(): boolean {
  return wiring === hooks;
}

export function setCertificationMode(on: boolean): void {
  certificationMode = on;
  hooks._certOn = on;
}

function resetJournalState(clearUnavailable: boolean): void {
  if (!clearUnavailable) foldLists(liveStart, pos());
  // Resetting transaction ids also restores exact initial typed-buffer capacities. This makes the
  // empty charge used by validation equal to the post-install resident state, even after a prior
  // session grew env or LIST metadata.
  lastListPos = new Int32Array(INITIAL_LIST_CAPACITY).fill(-1);
  blocks = [new Int32Array(BLOCK)];
  bi = 0;
  tape = blocks[0]!;
  tn = 0;
  liveStart = 0;
  vblocks = [[]];
  vbi = 0;
  vcur = vblocks[0]!;
  vcount = 0;
  valueStorageBytes = 0;
  env = new Int32Array(EW * INITIAL_ENV_ROWS);
  en = 0;
  open = false;
  hookDepth = 0;
  drainActive = false;
  stimulusDepth = 0;
  currentStimulusAuthority = 0;
  nextStimulusAuthority = 1;
  stimulusEpoch++;
  lastDisposedTxn.length = 0;
  nextTxnId = 1;
  nextObjId = 1;
  objIds = new Map();
  compactedBefore = 0;
  rootBeforeLive = "";
  retentionHole = null;
  terminalBreach = null;
  if (clearUnavailable) {
    stateRootUnavailableSince = 0;
    dependencyHistoryUnavailableSince = 0;
    objectDerivedHistoryUnavailableSince = 0;
    objectIdentifierSpaceUnavailableSince = 0;
    transactionIdentifierSpaceUnavailableSince = 0;
    asyncCauseHistoryUnavailable = false;
  } else {
    // IDs restart at one. Any earlier poison must cover the entire restarted namespace.
    if (stateRootUnavailableSince !== 0) stateRootUnavailableSince = 1;
    if (dependencyHistoryUnavailableSince !== 0) dependencyHistoryUnavailableSince = 1;
    if (objectDerivedHistoryUnavailableSince !== 0) objectDerivedHistoryUnavailableSince = 1;
    if (objectIdentifierSpaceUnavailableSince !== 0) objectIdentifierSpaceUnavailableSince = 1;
    if (transactionIdentifierSpaceUnavailableSince !== 0) {
      transactionIdentifierSpaceUnavailableSince = 1;
    }
  }
  curComplete = true;
  curRecordedBytes = 0;
  curOverflowBytes = 0;
  if (!clearUnavailable && suspensionByNode.size !== 0) asyncCauseHistoryUnavailable = true;
  suspensionByNode.clear();
}

export function resetJournal(): void {
  resetJournalState(false);
}

/** Test-only boundary seam; this module is private and the function is not exported by a barrel. */
export function __setJournalIdCountersForTest(transaction: number, object: number): void {
  if (
    journalConfig === undefined || open || en !== 0 || objIds.size !== 0 ||
    !Number.isSafeInteger(transaction) || transaction < 1 || transaction > MAX_INT32 ||
    !Number.isSafeInteger(object) || object < 1 || object > MAX_INT32
  ) {
    throw new Error("journal: invalid test identifier boundary state");
  }
  nextTxnId = transaction;
  nextObjId = object;
  transactionIdentifierSpaceUnavailableSince = 0;
  objectIdentifierSpaceUnavailableSince = 0;
  objectDerivedHistoryUnavailableSince = 0;
}

export function journalRecordCount(): number {
  return en + (open ? 1 : 0);
}

export function isDrainActive(): boolean {
  return drainActive;
}

export function beginStimulus(site: string): StimulusToken {
  const shouldOpen = !open;
  // A token names the open transaction it joins, so that transaction is never dropped.
  if (open) curHostSkipped = false;
  const opened = shouldOpen && openTxn(CAUSE_EXPLICIT, SITE_OVERFLOW);
  if (opened) {
    if (preflightActive(siteInsertionBytes(site), "stimulus", undefined, 0, BLOCK, site)) {
      curArg = internSite(site);
    }
  }
  const authority = nextStimulusAuthority++;
  const metadata: StimulusMetadata = {
    authority,
    parent: currentStimulusAuthority,
    opened,
    epoch: stimulusEpoch,
    closed: false
  };
  const token = Object.freeze({
    site,
    transaction: curId,
    [STIMULUS_METADATA]: metadata
  }) as StimulusToken;
  currentStimulusAuthority = authority;
  stimulusDepth++;
  return token;
}

export function beginSuccessor(parent: StimulusToken): StimulusToken {
  const parentMetadata = stimulusMetadataFor(parent);
  if (
    parentMetadata === undefined ||
    parentMetadata.epoch !== stimulusEpoch ||
    !parentMetadata.closed
  ) {
    throw new Error("journal: invalid stimulus parent");
  }
  const shouldOpen = !open;
  if (open) curHostSkipped = false;
  const opened = shouldOpen && openTxn(CAUSE_ASYNC, parent.transaction);
  const authority = nextStimulusAuthority++;
  const metadata: StimulusMetadata = {
    authority,
    parent: currentStimulusAuthority,
    opened,
    epoch: stimulusEpoch,
    closed: false
  };
  const token = Object.freeze({
    site: "async-successor",
    transaction: curId,
    [STIMULUS_METADATA]: metadata
  }) as StimulusToken;
  currentStimulusAuthority = authority;
  stimulusDepth++;
  return token;
}

export function endStimulus(token: StimulusToken): void {
  const metadata = stimulusMetadataFor(token);
  if (
    metadata === undefined ||
    metadata.epoch !== stimulusEpoch ||
    metadata.closed ||
    metadata.authority !== currentStimulusAuthority
  ) {
    throw new Error("journal: stimulus end is not the active scope");
  }
  metadata.closed = true;
  currentStimulusAuthority = metadata.parent;
  stimulusDepth--;
  if (metadata.opened) closeTxn(true);
}

function stimulusMetadataFor(token: StimulusToken): StimulusMetadata | undefined {
  if ((typeof token !== "object" && typeof token !== "function") || token === null) return undefined;
  return (token as StimulusToken & { [STIMULUS_METADATA]?: StimulusMetadata })[STIMULUS_METADATA];
}

export function withStimulus<T>(site: string, fn: () => T): T {
  const token = beginStimulus(site);
  try {
    return fn();
  } finally {
    endStimulus(token);
  }
}

/** Bytes the journal currently holds in its typed buffers (not counting `values` refs). */
export function journalBytes(): { tape: number; env: number; values: number } {
  let tapeBytes = 0;
  for (const b of blocks) if (b) tapeBytes += b.byteLength;
  let vals = 0;
  for (const b of vblocks) if (b) vals += b.length;
  return { tape: tapeBytes, env: env.byteLength, values: vals };
}

// ------------------------------------------------------------------ hashing (read side)

// 64-bit hash as two 32-bit lanes (FNV-1a with two offsets, Math.imul), hex. Not BigInt.
class H64State {
  private a = 0x811c9dc5 | 0;
  private b = 0x01000193 ^ 0x5bd1e995;

  update(value: string): void {
    for (let i = 0; i < value.length; i++) {
      const c = value.charCodeAt(i);
      this.a = Math.imul(this.a ^ c, 0x01000193);
      this.b = Math.imul(this.b ^ c, 0x2f0b6c8b) ^ (this.b >>> 15);
    }
  }

  digest(): string {
    const a = this.a ^ (this.a >>> 16);
    const b = this.b ^ (this.b >>> 13);
    return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
  }
}

function h64(s: string): string {
  const state = new H64State();
  state.update(s);
  return state.digest();
}

export function valueHash(v: unknown): string {
  if (v instanceof Hashed) return v.h;
  const encoded = encodeCanonicalReactiveValue(v);
  if (encoded === UNHASHABLE) return UNHASHABLE;
  return h64(encoded);
}

function computeStateRoot(
  prev: string,
  txnId: number,
  commits: { cell: ReactiveIdentity; valueHash: string }[]
): string {
  // Authored cells only. Last round wins per cell, then sorted by identity
  // so object insertion order cannot change the root.
  const last = new Map<string, string>();
  for (const c of commits) {
    if (!isAuthoredCell(c.cell)) continue;
    last.set(c.cell, c.valueHash);
  }
  return computeStateRootFromLast(prev, txnId, last);
}

function computeStateRootFromLast(
  prev: string,
  txnId: number,
  last: ReadonlyMap<string, string>
): string {
  if (last.size === 0) return prev;
  const sorted = new Array<string>(last.size);
  let index = 0;
  for (const identity of last.keys()) sorted[index++] = identity;
  sorted.sort();
  const state = new H64State();
  state.update(prev);
  state.update("|");
  state.update(String(txnId));
  state.update("|");
  for (let i = 0; i < sorted.length; i++) {
    if (i !== 0) state.update(",");
    const identity = sorted[i];
    state.update(identity);
    state.update(":");
    state.update(last.get(identity)!);
  }
  return state.digest();
}

/**
 * Root-only compaction scan. Commit values with proportional syntax were hashed at admission.
 * For n last writes, Map + key vector + sorting workspace is 56 + 32n encoded bytes; every
 * COMMIT admitted at least 16 tape bytes, so n <= A/16. Finite number spelling plus its hash is
 * <= 164 bytes; roots/delimiters add <= 36, so the phase is <= 2A + 256.
 */
function stateRootThroughPrefix(previous: string, rows: number): string {
  let root = previous;
  for (let r = 0; r < rows; r++) {
    const row = r * EW;
    const transaction = env[row + E_ID];
    if (historyUnavailableAt(transaction, stateRootUnavailableSince) !== undefined) break;
    const last = new Map<string, string>();
    const start = env[row + E_START];
    const end = r + 1 < en ? env[row + EW + E_START] : open ? curStart : pos();
    for (let i = start; i < end; ) {
      const source = blocks[i >> SHIFT]!;
      const offset = i & MASK;
      if (source[offset] === OP_COMMIT) {
        const identity = identityAtIndex(source[offset + 1]);
        if (isAuthoredCell(identity)) last.set(identity, valueHash(valueAt(source[offset + 3])));
      }
      i = stepOp(i);
    }
    root = computeStateRootFromLast(root, transaction, last);
  }
  return root;
}

// ------------------------------------------------------------------ materialization

function causeOf(kind: number, arg: number): Cause {
  if (kind === CAUSE_EXPLICIT) return { kind: "explicit", site: sites[arg] };
  if (kind === CAUSE_ASYNC) return { kind: "async-resume", txn: arg };
  if (kind === CAUSE_ASYNC_UNAVAILABLE) return { kind: "async-resume-unavailable" };
  return { kind: "unattributed", site: sites[arg] };
}

/**
 * Materialize the closed transactions in the private donor shape, upgraded to durable identities
 * and production-owned entrances by Tasks 1–2. This replays LIST state
 * from the journal start so `occurrences` carries each recomputed computation's ordered dep list, and
 * derives `edgesAdded`/`edgesRemoved` (with ordinals) from consecutive lists per consumer.
 * O(journal) per call; this is the read side, not the hot path.
 */
export function readJournal(): readonly TxnRecord[] {
  const out: TxnRecord[] = [];
  const lists = new Map<number, number[]>(baseLists);
  let prevRoot = rootBeforeLive;
  for (let r = 0; r < en; r++) {
    const b = r * EW;
    const start = env[b + E_START];
    const end = r + 1 < en ? env[b + EW + E_START] : open ? curStart : pos();
    const rec: TxnRecord = {
      txnId: env[b + E_ID],
      cause: causeOf(env[b + E_KIND], env[b + E_ARG]),
      rounds: env[b + E_ROUNDS],
      capValue: env[b + E_CAP],
      capVerdict: env[b + E_VERDICT] ? "breached" : "ok",
      commits: [],
      edgesAdded: [],
      edgesRemoved: [],
      staleConservative: [],
      occurrences: {},
      disposed: [],
      transitions: [],
      suspensions: [],
      heapEmptyAtExit: env[b + E_HEAP] === 1,
      complete: env[b + E_COMPLETE] === 1,
      stateRoot: null
    };
    if (!recordFrameworkIdentities) {
      rec.frameworkIdentitiesOmitted = true;
    }
    if (terminalBreach?.transaction === rec.txnId) {
      rec.halt = {
        diagnostic: "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
        sites: terminalBreach.sites,
        sitesComplete: terminalBreach.sitesComplete
      };
    }
    if (!rec.complete && env[b + E_OVERFLOW_LIMIT] !== 0) {
      rec.overflow = {
        recordedBytes: env[b + E_OVERFLOW_BYTES],
        limit: env[b + E_OVERFLOW_LIMIT],
        diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED"
      };
    }
    const stale = new Set<number>();
    const disposed = new Set<number>();
    const suspended = new Set<number>();
    let reads: { consumer: ReactiveIdentity; producer: ReactiveIdentity }[] | null = null;
    // Errored passes retain edges (STALE): removals for that consumer in that
    // pass are dropped. STALE follows the pass's LIST, so a LIST's removals are held until the
    // next op decides them.
    let pendingConsumer = -1;
    let pendingRemoved: Edge[] = [];
    const flushPending = () => {
      if (pendingConsumer !== -1) {
        if (!stale.has(pendingConsumer)) for (const e of pendingRemoved) rec.edgesRemoved.push(e);
        pendingConsumer = -1;
        pendingRemoved = [];
      }
    };
    for (let i = start; i < end; ) {
      const t = blocks[i >> SHIFT]!;
      const o = i & MASK;
      const op = t[o];
      switch (op) {
        case OP_PAD:
          i = (i & ~MASK) + BLOCK;
          break;
        case OP_LIST: {
          flushPending();
          const c = t[o + 1];
          const n = t[o + 2];
          const next: number[] = new Array(n);
          for (let k = 0; k < n; k++) next[k] = t[o + 3 + k];
          const prev = lists.get(c) ?? [];
          const prevSet = new Set(prev);
          const nextSet = new Set(next);
          for (let k = 0; k < next.length; k++)
            if (!prevSet.has(next[k]))
              rec.edgesAdded.push({
                consumer: identityAtIndex(c),
                producer: identityAtIndex(next[k]),
                ordinal: k
              });
          pendingConsumer = c;
          for (let k = 0; k < prev.length; k++)
            if (!nextSet.has(prev[k]))
              pendingRemoved.push({
                consumer: identityAtIndex(c),
                producer: identityAtIndex(prev[k]),
                ordinal: k
              });
          lists.set(c, next);
          i += 3 + n;
          break;
        }
        case OP_RECOMPUTE: {
          const c = t[o + 1];
          rec.occurrences[identityAtIndex(c)] = (lists.get(c) ?? []).map(identityAtIndex);
          i += 2;
          break;
        }
        case OP_STALE: {
          const c = t[o + 1];
          stale.add(c);
          if (pendingConsumer === c) {
            pendingConsumer = -1;
            pendingRemoved = [];
          }
          i += 2;
          break;
        }
        case OP_COMMIT: {
          flushPending();
          rec.commits.push({
            cell: identityAtIndex(t[o + 1]),
            valueHash: valueHash(valueAt(t[o + 3])),
            round: t[o + 2]
          });
          i += 4;
          break;
        }
        case OP_DISPOSED:
          flushPending();
          disposed.add(t[o + 1]);
          lists.delete(t[o + 1]);
          i += 2;
          break;
        case OP_SUSPEND:
          suspended.add(t[o + 1]);
          i += 2;
          break;
        case OP_TRANSITION:
          flushPending();
          rec.transitions.push({
            kind: t[o + 1] === 0 ? "opened" : t[o + 1] === 1 ? "parked" : "completed",
            id: t[o + 2]
          });
          i += 3;
          break;
        case OP_READ:
          (reads ??= []).push({
            consumer: identityAtIndex(t[o + 1]),
            producer: identityAtIndex(t[o + 2])
          });
          i += 3;
          break;
        default:
          throw new Error(`journal: bad op ${op} at ${i}`);
      }
    }
    flushPending();
    rec.staleConservative = [...stale].map(identityAtIndex);
    rec.disposed = [...disposed].map(identityAtIndex);
    rec.suspensions = [...suspended].map(identityAtIndex);
    if (reads) rec.reads = reads;
    const dependencyUnavailable = historyUnavailableAt(
      rec.txnId,
      dependencyHistoryUnavailableSince
    );
    if (dependencyUnavailable !== undefined) {
      rec.dependencyHistoryUnavailable = dependencyUnavailable;
      rec.edgesAdded = [];
      rec.edgesRemoved = [];
      rec.staleConservative = [];
      rec.occurrences = {};
      rec.suspensions = [];
      delete rec.reads;
    }
    if (
      objectIdentifierSpaceUnavailableSince !== 0 &&
      rec.txnId >= objectIdentifierSpaceUnavailableSince
    ) {
      rec.objectIdentifierSpaceUnavailable = { since: objectIdentifierSpaceUnavailableSince };
    }
    const rootUnavailable = historyUnavailableAt(rec.txnId, stateRootUnavailableSince);
    if (rootUnavailable !== undefined) {
      rec.stateRootUnavailable = rootUnavailable;
    } else {
      rec.stateRoot = computeStateRoot(prevRoot, rec.txnId, rec.commits);
      prevRoot = rec.stateRoot;
    }
    out.push(rec);
  }
  return out;
}

/** A proof read is complete only when every requested transaction is closed, retained and detailed. */
export function readJournalProof(request: JournalProofRequest): JournalProofResult {
  if (!Number.isSafeInteger(request.from) || request.from <= 0) {
    throw new TypeError("journal: invalid proof start");
  }
  // The result may name the open transaction, so it is never dropped.
  if (open) curHostSkipped = false;
  const through = request.through === "latest"
    ? Math.max(
        nextTxnId - 1,
        transactionIdentifierSpaceUnavailableSince,
        open ? curId : 0,
        en === 0 ? 0 : env[(en - 1) * EW + E_ID]
      )
    : request.through;
  if (!Number.isSafeInteger(through) || through < request.from) {
    throw new TypeError("journal: invalid proof end");
  }
  const observations = readJournal().filter(
    record => record.txnId >= request.from && record.txnId <= through
  );
  const interruptions: Extract<JournalProofResult, { kind: "incomplete" }>["interruptions"][number][] = [];
  if (
    retentionHole !== null &&
    request.from <= retentionHole.last &&
    through >= retentionHole.first
  ) interruptions.push(retentionHole);
  if (open && request.from <= curId && through >= curId) {
    interruptions.push({ kind: "open-transaction", transaction: curId });
  }
  for (const observation of observations) {
    if (observation.overflow !== undefined) {
      interruptions.push({
        kind: "transaction-overflow",
        transaction: observation.txnId,
        diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED"
      });
    }
    if (observation.cause.kind === "async-resume-unavailable") {
      interruptions.push({
        kind: "async-cause-unavailable",
        transaction: observation.txnId
      });
    }
  }
  const rootUnavailable = historyUnavailableAt(through, stateRootUnavailableSince);
  if (rootUnavailable !== undefined) {
    interruptions.push({
      kind: "state-root-unavailable",
      ...rootUnavailable
    });
  }
  const dependencyUnavailable = historyUnavailableAt(
    through,
    dependencyHistoryUnavailableSince
  );
  if (dependencyUnavailable !== undefined) {
    interruptions.push({
      kind: "dependency-history-unavailable",
      ...dependencyUnavailable
    });
  }
  if (
    transactionIdentifierSpaceUnavailableSince !== 0 &&
    through >= transactionIdentifierSpaceUnavailableSince
  ) {
    interruptions.push({
      kind: "transaction-identifier-space-unavailable",
      since: transactionIdentifierSpaceUnavailableSince
    });
  }
  if (
    objectIdentifierSpaceUnavailableSince !== 0 &&
    through >= objectIdentifierSpaceUnavailableSince
  ) {
    interruptions.push({
      kind: "object-identifier-space-unavailable",
      since: objectIdentifierSpaceUnavailableSince
    });
  }
  let expected = request.from;
  for (const observation of observations) {
    if (observation.txnId !== expected) {
      interruptions.push({ kind: "discontinuity", transaction: expected });
      break;
    }
    expected++;
  }
  if (expected <= through && !(open && expected === curId && through === curId)) {
    interruptions.push({ kind: "discontinuity", transaction: expected });
  }
  return interruptions.length === 0
    ? { kind: "complete", transactions: observations }
    : { kind: "incomplete", observations, interruptions };
}

/** The id of the first retained transaction after a compaction, or 0 if none has happened. */
export function journalCompactedBefore(): number {
  return compactedBefore;
}
