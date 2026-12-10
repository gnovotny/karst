// The stable intrinsic-host owner.
//
// THE MEASURED DEFECT. Patching the declaration that owns an intrinsic host replaces the host
// outright. `00fd23a5f:tools/browser-probes/results/patch.json` records it in real Chrome at `0b6ffeb35`:
// after `replaceFunctionBody` on `MicroDraft` the field's `sameNode` is false and focus, caret
// selection, an ACTIVE IME composition, the typed draft text and `scrollTop` all go with it. The
// cause is mechanical rather than subtle: a slot body re-run calls `_tmpl$()` again, and
// `@solidjs/web`'s `template` hands back a fresh `cloneNode(true)` every time.
//
// WHY A TAG ALLOWLIST IS NOT THE FIX. Any element can own focus or scroll. The probe cannot
// even use an `<input>`: `<input>`/`<textarea>` are outside `INTRINSIC_SEED_TAGS` and
// `contenteditable` is denied by `attributeVerdict`, so it drives real caret and composition onto a
// seed `<div tabindex="0">`. So this owner preserves ANY element and there is no tag list here.
//
// WHAT IS KEYED, AND WHY NOT `SiteId`. Only COMPONENT tags mint site ids
// (`compile/identity-transform.ts` JSXElement visitor), and every ordinal after an insertion moves —
// the probe's v3 insertion moves `MicroNested` s2 -> s3 and `Button` s3 -> s4. So an intrinsic host
// is keyed by the PERSISTENT site identity: the instance chain in force when its declaration body
// runs (`chain.ts`), which migrates through `rewriteChain` (`site-migration.ts`) exactly like a
// host/child occupancy key. Within one chain a host is identified by the ordinal of its template instantiation in that
// body render, and by the root element's tag. A tag change is an explicit remount, never a match.
// Chain text is identity only within the root instance that started it (`chain.ts` "Root
// instances"): every key is prefixed with that root's key, so two roots with a `<Show>` at `s1`
// never share a record. A root keeps its key across its own body swaps. A re-created bare mount is
// a fresh root and resets, except a client route level re-created with the same route match, which
// gets its predecessor's key and, like any claimant, inherits a host only through this patch's
// exact-successor grant. Site migration rewrites the chain within the roots the plan is anchored at.
//
// WHAT PRESERVATION MEANS HERE. `oldNode === newNode`, and NO DETACH. Identity alone is not the
// property: `removeChild` followed by re-insertion leaves `oldNode === newNode` true while focus,
// selection and an active IME composition are already gone, because the browser observed the node
// leave the tree. So this owner is written to leave every node it preserves exactly where it is.
// The reused tree is reconciled toward the successor body's static shape by applying only the
// AUTHOR's diff — the difference between the predecessor template's pristine clone and the
// successor's. Anything the author did not change is left exactly as the browser and the user left
// it, which is why the typed draft text and the harness's CSSOM scroll geometry survive while
// `>d1<` -> `>d2<` still lands.
//
// THE TWO KINDS OF CHILD. A managed node's children split in two. STATIC children come from the
// template and are this record's own; they are matched to the successor's template by
// `alignChildren` and reused in place. DYNAMIC children are whatever an `insert()` put there — a
// nested declaration's preserved root, a `<For>` row, a `<Show>` branch, an interpolated value —
// and they are NOT this record's to rebuild. They are left alone, and the successor's own `insert`
// is handed the live run as its `current` so `@solidjs/web`'s `insertExpression` sees
// `value === current` and performs no DOM operation at all (`web-backend.ts`'s `insert`).
//
// THE ONE THING THAT STILL HAS TO MOVE. The emitted body walks its template by `firstChild` /
// `nextSibling` immediately after `_tmpl$()` returns — `var _el$2 = _el$.firstChild, _el$3 =
// _el$2.nextSibling;` — so a dynamic child sitting BETWEEN two statics makes every later `_el$n`
// name the wrong node. Those runs are relocated to the end of their parent for the length of the
// traversal and put back by the first `insert` (`unparkAll`). The relocation goes through
// `relocate`, which prefers the platform's state-preserving atomic move (`moveBefore`, Chrome 133+)
// and falls back to `insertBefore` where there is none. A run with no static after it — every
// `<For>` list, every parent whose children are all dynamic — is never touched at all.
//
// WHAT THIS MODULE DOES NOT DO. It installs nothing and adds no coordinator. The install path alone
// drives it from the patch/reveal transaction; see `enterHostRender` and `planHostMigration` for
// the two call sites. With no render scope open the owner is inert and `stableClone` returns the
// backend's own fresh clone, so an unwired tree behaves exactly as it does today rather than
// half-preserving.

import { getOwner, onCleanup } from "solid-js";
import { isPermanentReactiveHalt } from "solid-js/instrument";

import {
  type CurrentClientApplicationPlanV1,
  type CurrentClientRuntimePathV1,
  type SlotId,
} from "@karst/atlas";

import { withoutAttachmentPlacements } from "./attachment-port";
import { chainRootDeclaration, chainRootKey, currentChain } from "./chain";
import { ClientExecutionError } from "./faults";
import {
  hostRetentionDisabled,
  resumeViewHostRetention,
  suspendViewHostRetention,
} from "./host-retention-scope";
import { isRetired } from "./owner-retired";
import { KST_SITE_IDENTITY_CORRESPONDENCE_INVALID } from "./patch-codes";
import {
  inMigrationDomain,
  matchSiteLink,
  migrationAnchors,
  rewriteChain,
  type MigrationJournal,
  type MigrationRows,
} from "./site-migration";

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

/**
 * One live node paired with the predecessor template node it was cloned from. The pair is what
 * makes the author diff computable: `pristine` is what the author wrote last time, `live` is what
 * the browser and the user have since done to it.
 */
interface Mirror {
  readonly pristine: Node;
  readonly live: Node;
  readonly children: Mirror[];
}

/** A contiguous stretch of dynamic children, named by the static child that follows it. */
interface DynamicRun {
  readonly anchor: Node | null;
  readonly nodes: readonly Node[];
}

/**
 * Everything the body that owns a node wrote to it, and the value each write replaced. A successor
 * body re-runs against a node the predecessor already touched, so the predecessor's writes are
 * undone before the successor's land: otherwise a dropped `class={}` would linger forever and a
 * non-delegated listener would be registered twice.
 *
 * Listeners are collected by a per-node `addEventListener` shim rather than by the `addEvent`
 * wrapper, because the JSX plugin only routes a handler through `addEvent` when it is a BARE
 * IDENTIFIER. `onMouseEnter={() => props.tick()}` — the inline bind-position arrow `normalize.ts`
 * explicitly admits at rung 1.5 — emits `_el$.addEventListener("mouseenter", () => ...)` inline,
 * which the wrapper never sees. Delegated handlers need no record at all: they are plain `_$$name`
 * properties and `undoBodyWrites` sweeps every one of them, which also covers
 * `_el$._$$click = () => ...`, the shape the plugin emits for a delegated event with a literal.
 */
interface NodeWrites {
  readonly attrs: Map<string, string | null>;
  readonly props: Map<string, unknown>;
  readonly listeners: Array<{
    readonly name: string;
    readonly handler: EventListenerOrEventListenerObject;
    readonly options: boolean | AddEventListenerOptions | undefined;
  }>;
  styled: boolean;
}

interface HostRecord {
  /** The live root. Its identity is the whole point: it never changes while the record lives. */
  root: Node;
  /** The predecessor template mirrored onto the live tree. */
  tree: Mirror;
  /** Every live node this record owns as a static. Everything else under them is dynamic. */
  statics: Set<Node>;
  /** The pass stamp this record was last claimed under. */
  pass: number;
  owner: object | undefined;
  /** The exact registry SlotNode whose body most recently claimed this host. */
  slotNode: object | undefined;
  /** Exact patch whose phase-one disposal may be reclaimed by its successor drain. */
  deferredReclaim: HostSweepToken | undefined;
  /** Back-link, so a swept or migrated record leaves its chain's table too. */
  state: ChainState;
  ordinal: number;
  /** Slot anchors an `insert` has claimed since this generation began. */
  claimed: Set<Node>;
  /** Dynamic runs standing aside for the open traversal. Empty except mid-pass. */
  parked: DynamicRun[];
  /**
   * This record was re-keyed by site migration and has not yet been claimed under the successor
   * chain. Ordinary same-chain patch carry is represented separately by `deferredReclaim`.
   */
  awaitingReclaim: boolean;
}

interface HostBook {
  /** Keyed by root key plus chain text (`hostKeyOf`). */
  readonly chains: Map<string, ChainState>;
  orphans: Set<HostRecord>;
  /** Patch phase-one scopes currently allowed to grant exact-successor reclaim. */
  readonly reclaimCaptures: HostSweepToken[];
  /** Patch successor/rollback drains currently allowed to consume their own grants. */
  readonly activeReclaims: Set<HostSweepToken>;
  readonly parked: Set<HostRecord>;
  /**
   * Count of in-flight migrate-reclaim windows. A moved host that this generation did not
   * evaluate is skipped until the patch that moved it reveals, which expires never-claimed
   * records. A counter, not a boolean: overlapping patches must not close each other's window.
   */
  reclaimOpen: number;
  passCounter: number;
  readonly scopes: number[];
  readonly touched: Array<Set<HostRecord>>;
  /**
   * Transaction generation. Incremented at the start of an authoritative top-level body pass.
   * A deferred (speculative) pass does not advance it, so it cannot vacate a chain the
   * transaction has not yet evaluated.
   */
  generation: number;
  /** Depth of `deferHostSweep`. Non-zero means a successor evaluation is still owed. */
  deferred: number;
  /**
   * After a failed patch, one non-deferred close must not treat a rejected
   * unlanded sibling as vacancy. Cleared on that close or the next defer.
   */
  protectLastGood: boolean;
  disposals: number;
  /** Chain keys a non-deferred top-level pass tree evaluated. */
  readonly evaluated: Set<string>;
  /** Chain keys that claimed a host during that pass tree. */
  readonly claimed: Set<string>;
}

interface ChainState {
  /** The exact key under which this state lives in `book.chains`. */
  key: string;
  /** The root instance's key prefix. Site migration rewrites the chain within this root. */
  readonly rootKey: string;
  /** The declaration that started this root; undefined when unrooted. Selects the plan domain. */
  readonly rootDeclaration: SlotId | undefined;
  /** The chain array in force for the open pass. `withLink` freezes a NEW array per evaluation. */
  chain: readonly string[];
  /** The render-scope epoch of the open pass. A slot body's re-run reuses the same chain array. */
  epoch: number;
  cursor: number;
  claimed: Set<number>;
  hosts: Map<number, HostRecord>;
  book: HostBook;
  /** Last authoritative generation that claimed a host under this chain. */
  generation: number;
}

const books = new WeakMap<object, HostBook>();
const liveOwners = new Set<object>();
let currentOwner: object | undefined;
let currentBook: HostBook | undefined;
/**
 * Never-claimed moved hosts waiting for the patch that moved them to finish successor
 * bodies. Keyed by that patch's journal so one settle cannot expire another transaction's
 * entitlement (a FIFO on the book would).
 */
const expireByJournal = new WeakMap<MigrationJournal, HostRecord[]>();
/**
 * The book whose declaration body is evaluating, innermost last.
 *
 * `currentBook` is only the process-default client used by the test/telemetry helpers and by callers
 * that deliberately omit an owner. It cannot select a render book: installing store B makes B
 * current while store A's already-mounted reactive graph can still re-run. The registry therefore
 * passes its owning store into `enterHostRender`, and every clone in that synchronous body reads
 * this stack instead.
 */
interface HostRenderScope {
  readonly book: HostBook | undefined;
  readonly rootSlot: object | undefined;
  /** The enclosing interpreted view's opt-out, suspended while this body renders. */
  readonly viewOptOut: number;
}

const renderingScopes: HostRenderScope[] = [];

export type HostSweepToken = Readonly<{ readonly identity: object }>;

interface HostSweepState {
  readonly book: HostBook;
  readonly eligible: Set<HostRecord>;
  readonly records: Set<HostRecord>;
  readonly claimed: Set<HostRecord>;
}

const hostSweepStates = new WeakMap<HostSweepToken, HostSweepState>();

let recordOfNode = new WeakMap<Node, HostRecord>();
let writesOfNode = new WeakMap<Node, NodeWrites>();
let shimmed = new WeakSet<Node>();
/** Last managed host a slot node produced. Error-boundary empty must not detach it. */
const lastGoodBySlot = new WeakMap<object, Node>();

function newBook(): HostBook {
  return {
    chains: new Map(),
    orphans: new Set(),
    reclaimCaptures: [],
    activeReclaims: new Set(),
    parked: new Set(),
    reclaimOpen: 0,
    passCounter: 0,
    scopes: [],
    touched: [],
    generation: 0,
    deferred: 0,
    protectLastGood: false,
    disposals: 0,
    evaluated: new Set(),
    claimed: new Set(),
  };
}

function bookOf(owner: object | undefined): HostBook | undefined {
  if (owner !== undefined) return books.get(owner);
  return currentBook;
}

/**
 * Bind a host table to `owner` and make it current. The client store is the owner: two stores
 * in one process must not share a chain key, or the second store's first render at that chain
 * resurrects the first store's detached node.
 */
export function attachStableHosts(owner: object): void {
  const existing = books.get(owner);
  if (existing !== undefined) {
    currentOwner = owner;
    currentBook = existing;
    return;
  }
  const book = newBook();
  books.set(owner, book);
  liveOwners.add(owner);
  currentOwner = owner;
  currentBook = book;
}

/** Dispose every record this owner holds. Does not touch another store's table. */
export function releaseStableHosts(owner: object): void {
  const book = books.get(owner);
  if (book === undefined) return;
  try {
    clearBook(book);
  } finally {
    books.delete(owner);
    liveOwners.delete(owner);
    if (currentOwner === owner) {
      const next = [...liveOwners].at(-1);
      currentOwner = next;
      currentBook = next === undefined ? undefined : books.get(next);
    }
  }
}

/**
 * Hold the orphan sweep across the in-flight patch transaction.
 *
 * A patch drives two top-level body calls: the reactive graph re-runs the invalidated
 * declaration as a pending placeholder (`registry.ts` off `runHeap`) and only then does
 * the transaction evaluate the successor (`patch-transaction.ts`). Both closes can claim
 * no host. The first is evidence about nothing. Closing the window before every write-set
 * slot has landed lets an unlanded sibling's pending empty body run as an authoritative
 * vacancy and detach a last-good host the transaction has not yet evaluated. The
 * transaction opens this window at begin and releases it exactly once at rollback or
 * successful settle, so a successor that returns `null` is swept after resume.
 */
export function deferHostSweep(
  owner?: object,
  roots: readonly object[] = [],
): HostSweepToken | undefined {
  const book = bookOf(owner);
  if (book === undefined) return undefined;
  const token: HostSweepToken = Object.freeze({ identity: {} });
  const eligible = new Set<HostRecord>();
  const rootSet = new Set(roots);
  for (const state of book.chains.values()) {
    for (const record of state.hosts.values()) {
      if (record.slotNode !== undefined && belowSlot(record.slotNode, rootSet)) {
        eligible.add(record);
      }
    }
  }
  hostSweepStates.set(token, { book, eligible, records: new Set(), claimed: new Set() });
  book.reclaimCaptures.push(token);
  book.deferred += 1;
  book.protectLastGood = false;
  return token;
}

/**
 * A retained child or native list's detached root mapped to its current claimant.
 * The root has no `_parent`, but its authored descendants still belong to the claimant's
 * subtree for host carry and reveal posture.
 */
const retainedClaimants = new WeakMap<object, object>();

/** Record the current claimant of a detached hoisted-child root. */
export function linkRetainedRoot(root: object, claimant: object | null | undefined): void {
  if (claimant == null) retainedClaimants.delete(root);
  else retainedClaimants.set(root, claimant);
}

/**
 * Whether the instance `slotNode` is displaced: it, or an owner above it across retained roots, is
 * retired. A claimant's re-run parks its previous frame until its commit; an instance below it is
 * released then, so a fresh instance at its chain is no second live one.
 */
export function displaced(slotNode: object): boolean {
  let cursor: object | null = slotNode;
  while (cursor !== null) {
    if (isRetired(cursor)) return true;
    cursor = parentOrRetainedClaimant(cursor);
  }
  return false;
}

/** A displaced slot node -> the current holders of the hosts and route levels taken from it. */
const supersessions = new WeakMap<object, (() => object | undefined)[]>();

/**
 * Record that a fresh slot node took a host or route level from the displaced `previous`; `holder`
 * reads that identity's current holder.
 */
export function supersede(previous: object, holder: () => object | undefined): void {
  const holders = supersessions.get(previous);
  if (holders === undefined) supersessions.set(previous, [holder]);
  else holders.push(holder);
}

/**
 * Whether a slot node's run is skipped: it is displaced (`displaced`) and a live instance holds a
 * host or route level taken from it (`supersede`), as after a provider moved site. It keeps its
 * output until its frame is released; run, it would claim that instance's identities. A displaced
 * node nothing replaced runs: Solid keeps the previous view shown while a newer pass is pending.
 */
export function superseded(slotNode: object): boolean {
  const holders = supersessions.get(slotNode);
  if (holders === undefined || !displaced(slotNode)) return false;
  return holders.some((holder) => {
    const node = holder();
    return node !== undefined && node !== slotNode && !displaced(node);
  });
}

/** Follow native ownership, including a retained root detached for patch survival. */
export function parentOrRetainedClaimant(node: object): object | null {
  const owner = node as { readonly _parent?: object | null };
  return owner._parent ?? retainedClaimants.get(node) ?? null;
}

function belowSlot(node: object, roots: ReadonlySet<object>): boolean {
  let cursor: ({ readonly _parent?: unknown } & object) | null = node;
  while (cursor !== null) {
    if (roots.has(cursor)) return true;
    cursor = parentOrRetainedClaimant(cursor) as ({ readonly _parent?: unknown } & object) | null;
  }
  return false;
}

/**
 * Grant exact-successor reclaim to hosts a retained deferred memo just zombie-disposed.
 *
 * Phase one captures a patch's disposed slots at `exitHostRender`. A hoisted child's retained
 * `children` memo outlives that phase and re-evaluates only when the successor body installs its
 * new getter, so the authored slots it evaluated die after capture has sealed. Without this grant
 * `<Theme><Nested /></Theme>` remounts `Nested`'s host on every patch of the enclosing body, while
 * `<Nested />` directly in that body keeps it. The grant is limited to records the active patch
 * already found eligible (below its write set) and to slots below `scope`, the recomputing memo.
 */
export function captureRetainedReclaims(scope: object): void {
  const scopes = new Set([scope]);
  for (const owner of liveOwners) {
    const book = books.get(owner);
    if (book === undefined) continue;
    for (const token of book.activeReclaims) {
      const sweep = hostSweepStates.get(token);
      if (sweep?.book !== book) continue;
      for (const record of sweep.eligible) {
        if (record.deferredReclaim !== undefined) continue;
        if (record.slotNode === undefined || !isRetired(record.slotNode)) continue;
        if (record.owner !== undefined && !isRetired(record.owner)) continue;
        if (!belowSlot(record.slotNode, scopes)) continue;
        record.deferredReclaim = token;
        sweep.records.add(record);
      }
    }
  }
}

/** End phase one: later unrelated owner cleanup cannot acquire this patch's carry authority. */
export function sealHostSweep(token: HostSweepToken | undefined): void {
  if (token === undefined) return;
  const state = hostSweepStates.get(token);
  if (state === undefined) return;
  const index = state.book.reclaimCaptures.lastIndexOf(token);
  if (index !== -1) state.book.reclaimCaptures.splice(index, 1);
}

/** Keep this patch's exact reclaim authority open until commit or rollback settles it. */
export function activateHostReclaims(token: HostSweepToken | undefined): void {
  if (token === undefined) return;
  const state = hostSweepStates.get(token);
  if (state === undefined) return;
  state.book.activeReclaims.add(token);
}

/** Rollback keeps last-good records but removes this failed patch's authority to reclaim them. */
export function clearHostReclaims(token: HostSweepToken | undefined): void {
  if (token === undefined) return;
  const state = hostSweepStates.get(token);
  if (state === undefined) return;
  sealHostSweep(token);
  state.book.activeReclaims.delete(token);
  for (const record of [...state.records]) {
    if (record.deferredReclaim === token) clearDeferredReclaim(record);
  }
  for (const record of [...state.claimed]) {
    if (record.deferredReclaim === token) clearDeferredReclaim(record);
  }
  state.records.clear();
  state.claimed.clear();
  hostSweepStates.delete(token);
}

export function resumeHostSweep(owner?: object): void {
  const book = bookOf(owner);
  if (book !== undefined && book.deferred > 0) book.deferred -= 1;
}

/**
 * A failed patch's rejected unlanded sibling is not an authoritative empty
 * successor. Holds until the next `deferHostSweep` (the next beginPatch): a
 * one-shot clear on the first close lets a later post-settle flush treat the
 * sibling as vacancy and detach last-good.
 */
export function protectLastGoodHosts(owner?: object): void {
  const book = bookOf(owner);
  if (book !== undefined) book.protectLastGood = true;
}

export function lastGoodHostsProtected(owner?: object): boolean {
  return bookOf(owner)?.protectLastGood === true;
}

/** Remember the host this slot instance last produced, for protected empty reads. */
export function rememberLastGoodHost(slotNode: object, value: unknown): void {
  if (value instanceof Node && isManagedHost(value)) lastGoodBySlot.set(slotNode, value);
  else if (value === null) lastGoodBySlot.delete(slotNode);
}

export function lastGoodHostForSlot(slotNode: object): Node | undefined {
  const node = lastGoodBySlot.get(slotNode);
  if (node === undefined || node.parentNode === null) {
    if (node !== undefined) lastGoodBySlot.delete(slotNode);
    return undefined;
  }
  return node;
}

/**
 * Dispose never-claimed moved hosts. Bound to the patch that moved them: successful
 * settle/commit, not a later `beginPatch`. A later mount at the vacated chain must not
 * reuse the detached node.
 *
 * `only` is that patch's moved records. Omitting it disposes every awaiting-reclaim host
 * on the book (test helper). Overlapping patches pass their own list so one settle cannot
 * expire another transaction's entitlement.
 */
/**
 * Run every step. A throwing host operation must not skip later records or leave
 * bookkeeping half-applied. Permanent halt still aborts immediately. The first
 * non-halt error is rethrown after the loop so the transaction coalescer reports
 * one KST_ACTIVATION_TRANSACTION_FAILED.
 */
function exhaustSteps(steps: Iterable<() => void>): void {
  let firstError: unknown;
  for (const step of steps) {
    try {
      step();
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      if (firstError === undefined) firstError = error;
    }
  }
  if (firstError !== undefined) throw firstError;
}

function expireUnclaimedHostMoves(owner?: object, only?: readonly HostRecord[]): void {
  const book = bookOf(owner);
  if (book === undefined) return;
  const steps: Array<() => void> = [];
  if (only !== undefined) {
    for (const record of only) {
      if (!record.awaitingReclaim) continue;
      steps.push(() => disposeRecord(record));
    }
  } else {
    book.reclaimOpen = 0;
    for (const state of [...book.chains.values()]) {
      for (const record of [...state.hosts.values()]) {
        if (!record.awaitingReclaim) continue;
        steps.push(() => disposeRecord(record));
      }
    }
  }
  let firstError: unknown;
  try {
    exhaustSteps(steps);
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    firstError = error;
  }
  for (const [key, state] of [...book.chains]) {
    if (state.hosts.size === 0) book.chains.delete(key);
  }
  if (firstError !== undefined) throw firstError;
}

/**
 * End this patch's migrate-reclaim window after successor bodies have run.
 * Claimed moves keep their node; never-claimed ones cannot be resurrected by a later mount.
 * `journal` is the patch that queued a migration batch at commit. The book-local deferred batch
 * closes only when no overlapping patch still holds the sweep; a neighbour's settle must not
 * drain another in-flight transaction's entitlement.
 */
export function expireUnclaimedHostMovesAfterReveal(
  owner?: object,
  journal?: MigrationJournal,
  sweep?: HostSweepToken,
): void {
  const book = bookOf(owner);
  if (book === undefined) return;
  const deferred = sweep === undefined ? undefined : hostSweepStates.get(sweep);
  sealHostSweep(sweep);
  let firstError: unknown;
  if (deferred?.book === book) {
    const records = [...deferred.records].filter((record) => record.deferredReclaim === sweep);
    try {
      exhaustSteps(records.map((record) => () => disposeRecord(record)));
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      firstError = error;
    }
    deferred.records.clear();
    for (const record of [...deferred.claimed]) {
      if (record.deferredReclaim === sweep) clearDeferredReclaim(record);
    }
    deferred.claimed.clear();
    book.activeReclaims.delete(sweep!);
    hostSweepStates.delete(sweep!);
  }
  if (journal === undefined) {
    for (const [key, state] of [...book.chains]) {
      if (state.hosts.size === 0) book.chains.delete(key);
    }
    if (firstError !== undefined) throw firstError;
    return;
  }
  const batch = expireByJournal.get(journal);
  expireByJournal.delete(journal);
  if (batch !== undefined) {
    if (book.reclaimOpen > 0) book.reclaimOpen -= 1;
    try {
      expireUnclaimedHostMoves(owner, batch);
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      if (firstError === undefined) firstError = error;
    }
  }
  if (firstError !== undefined) throw firstError;
}

/**
 * Open a body-render pass. Its call site is `registry.ts`'s `callBody`, beside the existing
 * `enterBodyChain()` / `exitBodyChain()` pair, which already brackets exactly one evaluation of one
 * declaration body.
 *
 * WHY AN EXPLICIT SCOPE AND NOT A TIMER. A `<For>` row or `<Show>` branch gets a fresh frozen chain
 * ARRAY per evaluation (`chain.ts`'s `withLink`), so array identity alone separates its passes. A
 * slot body's own re-run does NOT: `swapSlotBody` re-runs the body under the same owner and the same
 * context value, so the array is the same object. The epoch is what separates those, and it has to
 * come from the thing that actually starts the run. Three time-based windows were measured and
 * rejected for occupancy identity (`patch/NOTES.md`); this is the same refusal.
 */
export function enterHostRender(owner?: object, rootSlot?: object): void {
  // A test/helper bracket nested inside the production registry bracket inherits the production
  // owner and root slot. At the top level, an omitted owner keeps the historical current-client
  // behaviour.
  const parent = renderingScopes.at(-1);
  const book = owner === undefined && parent !== undefined ? parent.book : bookOf(owner);
  const scope = {
    book,
    rootSlot: rootSlot ?? parent?.rootSlot,
    viewOptOut: suspendViewHostRetention(),
  };
  renderingScopes.push(scope);
  if (book === undefined) return;
  book.passCounter += 1;
  if (book.scopes.length === 0 && book.deferred === 0) {
    book.generation += 1;
    book.evaluated.clear();
    book.claimed.clear();
  }
  book.scopes.push(book.passCounter);
  book.touched.push(new Set());
  if (book.deferred === 0) {
    try {
      book.evaluated.add(hostKeyOf(currentChain()));
    } catch {
      // No owner: not an authored body. Nothing to vacate.
    }
  }
}

/** Open a body boundary whose intrinsic nodes must use ordinary Solid lifetime. */
export function enterUnretainedHostRender(rootSlot?: object): void {
  renderingScopes.push({
    book: undefined,
    rootSlot: rootSlot ?? renderingScopes.at(-1)?.rootSlot,
    viewOptOut: suspendViewHostRetention(),
  });
}

/**
 * Close the innermost body-render pass: put back anything still standing aside, drop the dynamic
 * content of slots this run no longer declares, and sweep records whose owner is gone.
 *
 * The owner sweep runs on EXIT, never on entry: a re-running body's previous owner is parked
 * (zombie, so `isRetired`) while the new run is in flight, so a sweep before the new run reclaims
 * its records would drop a live host. By exit, every host the run still
 * uses has been claimed under the current pass and is skipped.
 *
 * The slot sweep runs here for the same reason it cannot run earlier: a slot is "still declared"
 * exactly when the body called `insert` for it, and the body has only finished calling by now. The
 * calls themselves are synchronous even when the render effect inside `insert` is scheduled, so the
 * claim set is complete at this point whether or not the content has materialised.
 */
export function exitHostRender(): void {
  const scope = renderingScopes.pop();
  if (scope !== undefined) resumeViewHostRetention(scope.viewOptOut);
  const book = scope?.book;
  if (book === undefined) return;
  const closing = book.scopes.pop();
  const mine = book.touched.pop();
  unparkAll(book);
  if (mine !== undefined) for (const record of mine) sweepUnclaimedSlots(record);
  if (book.scopes.length === 0 && book.reclaimCaptures.length !== 0) {
    for (const token of book.reclaimCaptures) {
      const sweep = hostSweepStates.get(token);
      if (sweep?.book !== book) continue;
      for (const record of sweep.eligible) {
        if (record.slotNode === undefined || !isRetired(record.slotNode)) continue;
        // A hoisted component can keep its native owner and DOM alive after the authored
        // slot that first rendered it dies. It needs no reclaim and must not expire at reveal.
        if (record.owner !== undefined && !isRetired(record.owner)) continue;
        clearDeferredReclaim(record);
        record.deferredReclaim = token;
        sweep.records.add(record);
      }
    }
  }
  // WHY A DEFERRED PASS MUST NOT SWEEP. A patch drives TWO top-level body calls: the reactive
  // graph re-runs the invalidated declaration as a pending placeholder, which produces no output,
  // and only then does the transaction evaluate the successor. The old owner is already disposed
  // by the first of those, so every child slot's record is marked and its owner reads disposed —
  // while the run that would reclaim it has not happened yet. Sweeping there disposed a live host
  // and the next clone minted a fresh node: `#micro-label` survived one patch and was remounted
  // on the second.
  //
  // WHY AN AUTHORITATIVE EMPTY PASS MUST SWEEP. The placeholder close and a successor that
  // returns `null` are the same shape from inside this function. Gating on "did this pass claim
  // a host" (`rendered`) left the vacated records in the table, and restoring the JSX handed
  // back the exact detached node. The transaction's `deferHostSweep` window is the generation
  // boundary: while it is open the close decides nothing. After a failed land of one write-set
  // slot, `protectLastGood` is the same refusal for a rejected unlanded sibling: it stays set
  // until the next beginPatch so a post-settle flush cannot vacate last-good.
  //
  // WHY NOT `isDisposed`. A slot body that returns `null` keeps its owner live — the instance
  // is still mounted, it just produced no node. The distinguishing fact is per-chain: this
  // generation evaluated the chain and claimed no host, so the site did not survive.
  let firstError: unknown;
  if (book.deferred === 0 && book.scopes.length === 0 && !book.protectLastGood) {
    const steps: Array<() => void> = [];
    for (const key of book.evaluated) {
      if (book.claimed.has(key)) continue;
      const state = book.chains.get(key);
      if (state === undefined) continue;
      for (const record of [...state.hosts.values()]) {
        steps.push(() => disposeRecord(record));
      }
    }
    for (const record of [...book.orphans]) {
      steps.push(() => {
        if (record.pass === closing) return;
        if (record.owner !== undefined && !isRetired(record.owner)) return;
        // A parent re-run disposes the previous child slot node before the successor child
        // body has run. `onCleanup` marks the still-live migrated host as an orphan while it
        // waits in `book.chains` for reuse. Sweeping it here remounts the host the site roster
        // just moved (V2→V1: `dispose s1` + `rename s2 → s1` killed `#row` at the successor
        // App close, then the later Row body minted a second node).
        //
        // The skip is generation/claim-scoped, not a one-shot set delete: an unrelated close
        // that does not evaluate this chain must not consume the entitlement. If this
        // generation evaluated the moved chain and did not claim it, that is vacancy.
        if (record.awaitingReclaim) {
          const key = record.state.key;
          if (book.claimed.has(key)) {
            record.awaitingReclaim = false;
            return;
          }
          if (book.evaluated.has(key)) {
            disposeRecord(record);
            return;
          }
          if (book.reclaimOpen > 0 && book.chains.get(key) === record.state) return;
        }
        disposeRecord(record);
      });
    }
    try {
      exhaustSteps(steps);
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      firstError = error;
    }
  }
  // A chain whose last host is gone is a chain `planHostMigration` would keep walking forever.
  if (book.scopes.length === 0) {
    for (const [key, state] of [...book.chains]) {
      if (state.hosts.size === 0) book.chains.delete(key);
    }
  }
  if (firstError !== undefined) throw firstError;
}

/** Depth of open render passes. Zero means the owner is inert. */
export function hostRenderDepth(): number {
  return renderingScopes.at(-1)?.book?.scopes.length ?? currentBook?.scopes.length ?? 0;
}

function currentPass(book: HostBook): number {
  if (book.scopes.length === 0) return 0;
  return book.scopes[book.scopes.length - 1]!;
}

function markTouched(record: HostRecord): void {
  const book = record.state.book;
  record.state.generation = book.generation;
  book.claimed.add(record.state.key);
  book.touched[book.touched.length - 1]?.add(record);
}

function chainKeyOf(chain: readonly string[]): string {
  return chain.join("/");
}

/** The live identity of `chain`: its root instance's key, then its text within that root. */
function hostKeyOf(chain: readonly string[]): string {
  return chainRootKey(chain) + chainKeyOf(chain);
}

/**
 * The clone seam. `template()` in the wrapper calls this with the backend's own clone factory;
 * everything else here is bookkeeping around the node that factory produces.
 *
 * With no open pass this is exactly `make()` — the wrapper cannot half-preserve a tree it has no
 * body boundary for, and silently keying every clone off a pass that never advances would hand the
 * second render a node the first still owns.
 */
export function stableClone(make: () => Node): Node {
  if (hostRetentionDisabled()) return make();
  const scope = renderingScopes.at(-1);
  const book = scope?.book;
  if (book === undefined || book.scopes.length === 0) return make();
  let chain: readonly string[];
  try {
    chain = currentChain();
  } catch {
    // No owner: not an authored body render. The backend's behaviour is the honest answer.
    return make();
  }
  const key = hostKeyOf(chain);
  let state = book.chains.get(key);
  if (state === undefined) {
    state = {
      key,
      rootKey: chainRootKey(chain),
      rootDeclaration: chainRootDeclaration(chain),
      chain,
      epoch: 0,
      cursor: 0,
      claimed: new Set(),
      hosts: new Map(),
      book,
      generation: book.generation,
    };
    book.chains.set(key, state);
  }
  const epoch = currentPass(book);
  if (state.chain !== chain || state.epoch !== epoch) beginPass(state, chain, epoch);

  const ordinal = state.cursor;
  state.cursor += 1;
  state.claimed.add(ordinal);

  const donor = make();
  const existing = state.hosts.get(ordinal);
  if (existing !== undefined && existing.slotNode !== scope?.rootSlot) {
    // A stable SlotNode owns ordinary body re-runs. A fresh SlotNode at the same chain is a fresh
    // declaration instance unless the patch transaction or site-migration journal is carrying the
    // exact predecessor forward. Disposal is checked here, while both claimant identities are
    // authoritative; a microtask runs too late because hide -> show can create the successor in
    // the same turn.
    if (existing.slotNode === undefined || !displaced(existing.slotNode)) {
      // Keep last-good claimed so the render boundary's vacancy sweep cannot mutate it while this
      // fail-closed collision propagates through the existing KST_SITE_IDENTITY_CORRESPONDENCE_INVALID invariant path.
      state.claimed.add(ordinal);
      book.claimed.add(key);
      throw new ClientExecutionError(
        KST_SITE_IDENTITY_CORRESPONDENCE_INVALID,
        "two live slot nodes claimed one stable host identity",
        "system",
        { reason: "host-slot-collision", count: String(1) },
      );
    }
    if (scope?.rootSlot !== undefined) {
      supersede(existing.slotNode, () => state.hosts.get(ordinal)?.slotNode);
    }
    const exactDeferred =
      existing.deferredReclaim !== undefined && book.activeReclaims.has(existing.deferredReclaim);
    if (!exactDeferred && !existing.awaitingReclaim) {
      disposeRecord(existing);
      const record = createRecord(donor, epoch, state, ordinal, scope?.rootSlot);
      state.hosts.set(ordinal, record);
      markTouched(record);
      return donor;
    }
  }
  if (existing === undefined || existing.root.nodeName !== donor.nodeName) {
    // A tag change at this occurrence is an explicit remount, not an identity collision.
    if (existing !== undefined) disposeRecord(existing);
    const record = createRecord(donor, epoch, state, ordinal, scope?.rootSlot);
    state.hosts.set(ordinal, record);
    markTouched(record);
    return donor;
  }
  reuse(existing, donor, epoch, scope?.rootSlot);
  markTouched(existing);
  return existing.root;
}

function beginPass(state: ChainState, chain: readonly string[], epoch: number): void {
  // An ordinal the PREVIOUS pass did not claim is a template this declaration no longer
  // instantiates at this chain. Its host leaves with the site.
  let firstError: unknown;
  try {
    exhaustSteps(
      [...state.hosts].flatMap(([ordinal, record]) =>
        state.claimed.has(ordinal) ? [] : [() => disposeRecord(record)],
      ),
    );
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    firstError = error;
  }
  state.chain = chain;
  state.epoch = epoch;
  state.cursor = 0;
  state.claimed.clear();
  if (firstError !== undefined) throw firstError;
}

function trackOwner(record: HostRecord): void {
  const owner = (getOwner() as object | null) ?? undefined;
  if (owner === undefined) return;
  record.owner = owner;
  onCleanup(() => {
    // `onCleanup` cannot tell a re-run from a disposal, so it only MARKS. `exitHostRender`
    // decides, after the run that might have reclaimed this record has finished.
    record.state.book.orphans.add(record);
  });
}

function clearDeferredReclaim(record: HostRecord): void {
  const token = record.deferredReclaim;
  if (token === undefined) return;
  const state = hostSweepStates.get(token);
  state?.records.delete(record);
  state?.claimed.delete(record);
  record.deferredReclaim = undefined;
}

function consumeDeferredReclaim(record: HostRecord): void {
  const token = record.deferredReclaim;
  if (token === undefined) return;
  const state = hostSweepStates.get(token);
  if (state === undefined || !state.book.activeReclaims.has(token)) {
    clearDeferredReclaim(record);
    return;
  }
  state.records.delete(record);
  state.claimed.add(record);
}

function createRecord(
  root: Node,
  pass: number,
  state: ChainState,
  ordinal: number,
  slotNode: object | undefined,
): HostRecord {
  const record: HostRecord = {
    root,
    tree: undefined as unknown as Mirror,
    statics: new Set(),
    pass,
    owner: undefined,
    slotNode,
    deferredReclaim: undefined,
    state,
    ordinal,
    claimed: new Set(),
    parked: [],
    awaitingReclaim: false,
  };
  record.tree = mirror(root.cloneNode(true), root, record);
  trackOwner(record);
  return record;
}

/** Pair the pristine clone with the live tree. The two are congruent at creation. */
function mirror(pristine: Node, live: Node, record: HostRecord): Mirror {
  register(live, record);
  const children: Mirror[] = [];
  let child = live.firstChild;
  for (let p = pristine.firstChild; p !== null && child !== null; p = p.nextSibling) {
    children.push(mirror(p, child, record));
    child = child.nextSibling;
  }
  return { pristine, live, children };
}

function register(node: Node, record: HostRecord): void {
  record.statics.add(node);
  recordOfNode.set(node, record);
  shimListeners(node);
}

function unregister(node: Node, record: HostRecord): void {
  if (recordOfNode.get(node) === record) recordOfNode.delete(node);
  writesOfNode.delete(node);
}

/** Lift a remint off `key` so last-good restore can occupy it. Put the predecessor's root back. */
function displaceChain(book: HostBook, key: string, keep: ChainState): void {
  const occupant = book.chains.get(key);
  if (occupant === undefined || occupant === keep) return;
  book.chains.delete(key);
  exhaustSteps(
    [...occupant.hosts].map(([ordinal, record]) => () => {
      const remint = record.root;
      const parent = remint.parentNode;
      const before = remint.nextSibling;
      try {
        if (parent !== null) parent.removeChild(remint);
      } finally {
        disposeRecord(record);
      }
      // disposeRecord is a no-op when the record was already replaced; the remint
      // node can still sit in the parent next to the predecessor.
      if (remint.parentNode !== null) remint.parentNode.removeChild(remint);
      const kept = keep.hosts.get(ordinal);
      if (kept !== undefined && parent !== null) {
        parent.insertBefore(kept.root, before);
      }
    }),
  );
}

/** Exactly once: the record leaves its chain table, its nodes stop being managed, the count moves. */
function disposeRecord(record: HostRecord): void {
  if (record.state.hosts.get(record.ordinal) !== record) {
    // Already disposed, or already replaced by a remount. Never counted twice.
    record.state.book.orphans.delete(record);
    record.state.book.parked.delete(record);
    clearDeferredReclaim(record);
    record.awaitingReclaim = false;
    return;
  }
  record.state.hosts.delete(record.ordinal);
  for (const node of record.statics) unregister(node, record);
  record.statics.clear();
  record.parked.length = 0;
  const book = record.state.book;
  book.parked.delete(record);
  book.orphans.delete(record);
  clearDeferredReclaim(record);
  record.awaitingReclaim = false;
  book.disposals += 1;
  const parent = record.root.parentNode;
  if (parent !== null) parent.removeChild(record.root);
}

/** Total host records disposed since the last `clearStableHosts()`. Test/telemetry only. */
export function disposedHostCount(): number {
  return currentBook?.disposals ?? 0;
}

/** Live host records on the current store's table. Test/telemetry only. */
export function stableHostCount(): number {
  const book = currentBook;
  if (book === undefined) return 0;
  let total = 0;
  for (const state of book.chains.values()) total += state.hosts.size;
  return total;
}

/**
 * Chains with a table entry. Test/telemetry only, and the only way to see the leak it exists to
 * pin: a chain whose last host is disposed used to keep its entry forever, so `planHostMigration`
 * walked it on every patch for the life of the store.
 */
export function stableChainCount(): number {
  return currentBook?.chains.size ?? 0;
}

/**
 * The live root this chain's `ordinal`-th template instantiation owns, if any. Test/telemetry only:
 * `chain` is text within a root, so a match in more than one root instance throws.
 */
export function stableHostAt(chain: readonly string[], ordinal: number): Node | undefined {
  const text = chainKeyOf(chain);
  const found = [...(currentBook?.chains.values() ?? [])]
    .filter((state) => state.key.slice(state.rootKey.length) === text)
    .flatMap((state) => {
      const record = state.hosts.get(ordinal);
      return record === undefined ? [] : [record.root];
    });
  if (found.length > 1)
    throw new Error(`stableHostAt: chain ${text} is live in ${found.length} roots`);
  return found[0];
}

/**
 * Drop every record. The client store's `dispose()` owns this.
 *
 * The node tables are REPLACED rather than emptied: a `WeakMap` cannot be cleared, and a stale
 * `recordOfNode` entry would keep `isManagedHost` true for a node no record owns, so the wrapper
 * would go on recording writes nothing will ever undo.
 */
function clearBook(book: HostBook): void {
  const steps: Array<() => void> = [];
  for (const state of [...book.chains.values()]) {
    for (const record of [...state.hosts.values()]) {
      steps.push(() => disposeRecord(record));
    }
  }
  let firstError: unknown;
  try {
    exhaustSteps(steps);
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    firstError = error;
  }
  book.chains.clear();
  book.orphans = new Set();
  book.reclaimCaptures.length = 0;
  book.activeReclaims.clear();
  book.parked.clear();
  book.reclaimOpen = 0;
  book.scopes.length = 0;
  book.touched.length = 0;
  book.deferred = 0;
  book.generation = 0;
  book.passCounter = 0;
  book.disposals = 0;
  book.evaluated.clear();
  book.claimed.clear();
  if (firstError !== undefined) throw firstError;
}

/**
 * Drop every record of every live store. Test/afterEach helper. Production disposal is
 * `releaseStableHosts` on the store that owns the table.
 */
export function clearStableHosts(): void {
  let firstError: unknown;
  try {
    exhaustSteps([...liveOwners].map((owner) => () => releaseStableHosts(owner)));
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    firstError = error;
  }
  renderingScopes.length = 0;
  recordOfNode = new WeakMap();
  writesOfNode = new WeakMap();
  shimmed = new WeakSet();
  if (firstError !== undefined) throw firstError;
}

// ---------------------------------------------------------------------------
// Dynamic children: found, stood aside, put back, and swept when the slot goes.
// ---------------------------------------------------------------------------

/**
 * Move `node` before `before` under `parent` WITHOUT detaching it where the platform can.
 *
 * `insertBefore` on an already-parented node is specified as a removal followed by an insertion, and
 * the removal is what blurs the node, drops its selection and aborts an IME composition.
 * `moveBefore` (Chrome 133+) is the same reposition with the state kept. There is no way to emulate
 * it, so where it is absent this is exactly the old behaviour and no worse.
 */
function relocate(parent: Node, node: Node, before: Node | null): void {
  const move = (parent as { moveBefore?: (n: Node, b: Node | null) => void }).moveBefore;
  if (typeof move === "function") {
    try {
      move.call(parent, node, before);
      return;
    } catch {
      // A disconnected tree cannot take an atomic move. Fall through to the detaching one.
    }
  }
  parent.insertBefore(node, before);
}

/** Split a managed node's children into the dynamic runs between its statics. */
function dynamicRuns(record: HostRecord, parent: Node): DynamicRun[] {
  const runs: DynamicRun[] = [];
  let run: Node[] = [];
  for (let child = parent.firstChild; child !== null; child = child.nextSibling) {
    if (record.statics.has(child)) {
      if (run.length !== 0) runs.push({ anchor: child, nodes: run });
      run = [];
      continue;
    }
    run.push(child);
  }
  if (run.length !== 0) runs.push({ anchor: null, nodes: run });
  return runs;
}

/**
 * Stand every obstructing dynamic run at the end of its parent so the successor body's
 * `firstChild`/`nextSibling` walk sees its statics adjacent and in order. A run with no static
 * after it obstructs nothing and is not touched.
 */
function parkObstructions(record: HostRecord): void {
  for (const node of record.statics) {
    if (node.firstChild === null) continue;
    for (const run of dynamicRuns(record, node)) {
      if (run.anchor === null) continue;
      record.parked.push(run);
      for (const child of run.nodes) relocate(node, child, null);
    }
  }
  if (record.parked.length !== 0) record.state.book.parked.add(record);
}

/** Put every stood-aside run back in front of its anchor. Idempotent. */
function unparkAll(book: HostBook): void {
  if (book.parked.size === 0) return;
  for (const record of [...book.parked]) {
    for (const run of record.parked) {
      const anchor = run.anchor;
      if (anchor === null) continue;
      const parent = anchor.parentNode;
      if (parent === null) continue;
      for (const child of run.nodes) {
        if (child.parentNode !== parent) continue;
        relocate(parent, child, anchor);
      }
    }
    record.parked.length = 0;
  }
  book.parked.clear();
}

/**
 * Drop the dynamic content of every slot this generation of the body did not declare.
 *
 * Without this, deleting a `<MicroNested />` from the JSX would leave its last render standing
 * forever: no `insert` claims that anchor any more, so nothing else would ever remove it. The claim
 * is recorded by the anchor, not by the nodes, so a scheduled render effect that has not yet put
 * its content in place still counts as declared.
 */
function sweepUnclaimedSlots(record: HostRecord): void {
  for (const node of record.statics) {
    if (node.firstChild === null) continue;
    for (const run of dynamicRuns(record, node)) {
      if (record.claimed.has(run.anchor ?? node)) continue;
      for (const child of run.nodes) {
        if (child.parentNode === node) node.removeChild(child);
      }
    }
  }
}

/**
 * What `insert` should be told is already in this slot, and the note that the slot is still live.
 *
 * Handing `@solidjs/web` the live run as its `current` is the whole no-detach story for dynamic
 * children: `insertExpression` returns immediately on `value === current`, and `reconcileArrays`
 * walks two identical arrays without a single DOM call. Left to its default `current` of
 * `undefined` it inserts a placeholder before the marker and then `replaceChild`s the value onto
 * it, which detaches a nested declaration's preserved root on every patch of its parent.
 *
 * A lone text node is reported as its STRING, not as itself: that is the one shape `insertExpression`
 * updates in place (`parent.firstChild.data = value`) instead of replacing the node.
 */
export function noteInsert(parent: Node, marker: Node | undefined, initial: unknown): unknown {
  const record = recordOfNode.get(parent);
  if (record === undefined) return initial;
  unparkAll(record.state.book);
  record.claimed.add(marker ?? parent);
  // Hydratable client output always passes `getNextMarker`'s current region. Outside an active
  // hydration that value is an empty array, even when this stable host already has a live dynamic
  // run restored in front of the marker. Treat only a populated region as authoritative; the
  // ordinary scan below recovers the preserved run and prevents Solid from detaching it as new.
  if (initial !== undefined && (!Array.isArray(initial) || initial.length !== 0)) return initial;
  const scanned: Node[] = [];
  let node = marker === undefined ? parent.lastChild : marker.previousSibling;
  while (node !== null && !record.statics.has(node)) {
    scanned.push(node);
    node = node.previousSibling;
  }
  // An attached program's placement beside a static is not this slot's run: claimed as `current`,
  // the insert would replace or remove its markers and strand its nodes.
  const nodes = withoutAttachmentPlacements(scanned.reverse());
  if (nodes.length === 0) return undefined;
  if (marker !== undefined) return nodes;
  if (nodes.length === 1 && nodes[0]!.nodeType === TEXT_NODE)
    return (nodes[0] as CharacterData).data;
  return nodes.length === 1 ? nodes[0] : nodes;
}

// ---------------------------------------------------------------------------
// Reuse: apply the author's diff to the live tree, undo the predecessor's writes.
// ---------------------------------------------------------------------------

function reuse(record: HostRecord, donor: Node, pass: number, slotNode: object | undefined): void {
  const carried = new Set(record.statics);
  for (const node of carried) undoBodyWrites(node);
  record.claimed = new Set();
  parkObstructions(record);
  record.statics = new Set();
  record.tree = reconcile(record.tree, record.root, donor.cloneNode(true), donor, record);
  for (const node of carried) {
    if (record.statics.has(node)) continue;
    // Dropped by the successor. Stop tracking it, or a later write to a detached node would be
    // recorded against a record that will never undo it.
    unregister(node, record);
  }
  record.pass = pass;
  record.state.book.orphans.delete(record);
  consumeDeferredReclaim(record);
  record.awaitingReclaim = false;
  record.slotNode = slotNode;
  trackOwner(record);
}

/**
 * Pair the predecessor template's children with the successor's.
 *
 * WHY NOT A KEY STRING. The first shape of this owner keyed a node by its `id` when the id was
 * unique, and by tag plus nth-of-tag otherwise. That makes an `id` part of a node's identity, so
 * renaming a container's id — an ordinary attribute edit `applyAttributeDiff` would apply in
 * place — re-keys it and remounts it and every id-less descendant with it, losing exactly the
 * state this owner exists to keep. Adding an id to an existing element does the same.
 *
 * WHY NOT A BARE ORDINAL EITHER. Both failures the key was built for are real. Retagging
 * `<div id="x">` -> `<section>` renumbers its same-tag siblings, so nth-of-tag hands the next
 * `<div>` the retagged node. Inserting a component before a static shifts every later position, so
 * a bare index hands the field the scroll box.
 *
 * So the pairing is a MATCH, not a name. Children carrying the same id are pinned first — an id is
 * the DOM's own occurrence identity and the authored dialect already uses it — and the gaps between
 * those pins are filled by a longest-common-subsequence over tags, which absorbs an insertion
 * without renumbering anything. A pinned pair whose tags differ is a retag: `reconcile` refuses it
 * and remounts that one node, leaving its siblings pinned where they are.
 */
function alignChildren(olds: readonly Node[], nexts: readonly Node[]): Array<number | undefined> {
  const paired = Array.from<number | undefined>({ length: nexts.length });
  const pins: Array<{ old: number; next: number }> = [];
  const oldIds = uniqueIds(olds);
  const nextIds = uniqueIds(nexts);
  for (const [id, next] of nextIds) {
    const old = oldIds.get(id);
    // Only a pin that keeps the order a pin: two children swapping ids is not an identity claim.
    if (old !== undefined && (pins.length === 0 || pins[pins.length - 1]!.old < old)) {
      pins.push({ old, next });
    }
  }
  let oldLo = 0;
  let nextLo = 0;
  for (const pin of pins) {
    fillByTag(olds, oldLo, pin.old, nexts, nextLo, pin.next, paired);
    paired[pin.next] = pin.old;
    oldLo = pin.old + 1;
    nextLo = pin.next + 1;
  }
  fillByTag(olds, oldLo, olds.length, nexts, nextLo, nexts.length, paired);
  return paired;
}

function uniqueIds(nodes: readonly Node[]): Map<string, number> {
  const seen = new Map<string, number>();
  const duplicated = new Set<string>();
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    if (node.nodeType !== ELEMENT_NODE) continue;
    const id = (node as Element).getAttribute("id");
    if (id === null || id === "") continue;
    if (seen.has(id)) duplicated.add(id);
    else seen.set(id, i);
  }
  for (const id of duplicated) seen.delete(id);
  return seen;
}

/**
 * Whether two template children are the same occurrence when nothing else pins them.
 *
 * The TAG and nothing else. Adding the `id` here is the id-remount defect in miniature: an id edit is an
 * ordinary attribute edit, and making it part of this predicate turns it into a remount of the
 * element and every id-less descendant under it.
 */
function sameOccurrence(a: Node, b: Node): boolean {
  return a.nodeName === b.nodeName;
}

/** Longest common subsequence over `sameOccurrence`, filling one gap between two pins. */
function fillByTag(
  olds: readonly Node[],
  oldLo: number,
  oldHi: number,
  nexts: readonly Node[],
  nextLo: number,
  nextHi: number,
  paired: Array<number | undefined>,
): void {
  const n = oldHi - oldLo;
  const m = nextHi - nextLo;
  if (n <= 0 || m <= 0) return;
  const width = m + 1;
  const table = new Int32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      const at = i * width + j;
      if (sameOccurrence(olds[oldLo + i]!, nexts[nextLo + j]!)) {
        table[at] = table[(i + 1) * width + (j + 1)]! + 1;
      } else {
        const down = table[(i + 1) * width + j]!;
        const right = table[i * width + (j + 1)]!;
        table[at] = down >= right ? down : right;
      }
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (sameOccurrence(olds[oldLo + i]!, nexts[nextLo + j]!)) {
      paired[nextLo + j] = oldLo + i;
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j]! >= table[i * width + (j + 1)]!) {
      i += 1;
    } else {
      j += 1;
    }
  }
}

/**
 * Reconcile one live node toward the successor's pristine shape.
 *
 * `was` carries the predecessor template's untouched clone beside the live node it was cloned onto;
 * `nextPristine` is the successor's. The pair is the AUTHOR's edit; the live node carries the
 * author's edit plus everything the browser, the user and the predecessor body did to it. Applying
 * only the pair's difference is what separates "the author renamed the tag text `d1` -> `d2`"
 * (apply it) from "the user typed into the field" and "the harness set `maxHeight` through CSSOM"
 * (leave both alone).
 */
function reconcile(
  was: Mirror | undefined,
  live: Node,
  nextPristine: Node,
  donor: Node,
  record: HostRecord,
): Mirror {
  register(live, record);
  const children: Mirror[] = [];
  const result: Mirror = { pristine: nextPristine, live, children };

  if (live.nodeType !== ELEMENT_NODE) {
    const before = was === undefined ? undefined : (was.pristine as CharacterData).data;
    const after = (nextPristine as CharacterData).data;
    if (before !== after) (live as CharacterData).data = after;
    return result;
  }

  applyAttributeDiff(
    live as Element,
    was?.pristine as Element | undefined,
    nextPristine as Element,
  );

  const wasChildren = was?.children ?? [];
  const olds = wasChildren.map((child) => child.pristine);
  const nexts = childNodes(nextPristine);
  const donors = childNodes(donor);
  const paired = alignChildren(olds, nexts);

  const placed: Node[] = [];
  const kept = new Set<Mirror>();
  for (let i = 0; i < nexts.length; i += 1) {
    const nextChild = nexts[i]!;
    const donorChild = donors[i]!;
    const at = paired[i];
    const carried = at === undefined ? undefined : wasChildren[at];
    if (
      carried !== undefined &&
      carried.live.parentNode === live &&
      carried.live.nodeName === nextChild.nodeName
    ) {
      children.push(reconcile(carried, carried.live, nextChild, donorChild, record));
      kept.add(carried);
      placed.push(carried.live);
      continue;
    }
    // No live counterpart: adopt the successor's own subtree. This is the explicit remount arm —
    // a tag change lands here, and so does a node a dynamic write destroyed.
    children.push(adopt(nextChild, donorChild, record));
    placed.push(donorChild);
  }

  // The author's own deletions, and nothing else. A predecessor static the successor did not claim
  // is gone from the template — deleted outright, or RETAGGED, in which case its replacement is
  // already standing beside it and `querySelector` would otherwise find the dead one first. Dynamic
  // children are NOT this record's to remove: they are an `insert`'s to reconcile.
  for (const child of wasChildren) {
    if (kept.has(child)) continue;
    if (child.live.parentNode === live) live.removeChild(child.live);
  }

  placeInOrder(live, placed);
  return result;
}

function childNodes(node: Node): Node[] {
  const out: Node[] = [];
  for (let child = node.firstChild; child !== null; child = child.nextSibling) out.push(child);
  return out;
}

function adopt(pristine: Node, live: Node, record: HostRecord): Mirror {
  register(live, record);
  const children: Mirror[] = [];
  let child = live.firstChild;
  for (let p = pristine.firstChild; p !== null && child !== null; p = p.nextSibling) {
    children.push(adopt(p, child, record));
    child = child.nextSibling;
  }
  return { pristine, live, children };
}

/**
 * Put the successor's static children in the successor's order, MOVING AS FEW NODES AS POSSIBLE.
 *
 * The minimality is the requirement, not an optimisation. `insertBefore` on an already-parented node
 * is a remove followed by an insert, and removing the focused element blurs it — so a naive
 * front-to-back placement loses exactly the state this owner exists to keep. The probe's insertion
 * patch is the case: the successor template puts a new comment marker before the field, so a
 * left-to-right walk anchored on that marker decides the field is out of order and moves it, and
 * focus is gone with `oldNode === newNode` still true.
 *
 * So: keep the longest already-correctly-ordered subsequence in place and insert the rest around it.
 * Dynamic children parked at the end are not in `ordered`; new static markers are inserted before
 * that tail so the generated DOM walk still sees the complete static skeleton first.
 */
function placeInOrder(parent: Node, ordered: readonly Node[]): void {
  const position = new Map<Node, number>();
  let index = 0;
  for (let child = parent.firstChild; child !== null; child = child.nextSibling) {
    position.set(child, index);
    index += 1;
  }

  // Longest increasing subsequence over the current positions of the nodes already present.
  const present: Array<{ node: Node; at: number }> = [];
  for (const node of ordered) {
    const at = position.get(node);
    if (at !== undefined) present.push({ node, at });
  }
  const keep = new Set<Node>(longestIncreasing(present));

  // New static markers must precede the parked dynamic tail too. Appending them after that
  // tail makes the emitted firstChild/nextSibling walk bind an old live child as a marker.
  const statics = new Set(ordered);
  let ref: Node | null = null;
  for (
    let child = parent.lastChild;
    child !== null && !statics.has(child);
    child = child.previousSibling
  ) {
    ref = child;
  }
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const node = ordered[i]!;
    if (keep.has(node)) {
      ref = node;
      continue;
    }
    relocate(parent, node, ref);
    ref = node;
  }
}

function longestIncreasing(items: readonly { node: Node; at: number }[]): Node[] {
  if (items.length === 0) return [];
  const tails: number[] = [];
  const previous = Array.from({ length: items.length }, () => -1);
  for (let i = 0; i < items.length; i += 1) {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (items[tails[mid]!]!.at < items[i]!.at) low = mid + 1;
      else high = mid;
    }
    if (low > 0) previous[i] = tails[low - 1]!;
    tails[low] = i;
  }
  const out: Node[] = [];
  let cursor = tails[tails.length - 1]!;
  while (cursor !== -1) {
    out.push(items[cursor]!.node);
    cursor = previous[cursor]!;
  }
  return out;
}

function applyAttributeDiff(live: Element, before: Element | undefined, after: Element): void {
  const next = new Map<string, string>();
  for (const attr of after.attributes) next.set(attr.name, attr.value);
  const prior = new Map<string, string>();
  if (before !== undefined) for (const attr of before.attributes) prior.set(attr.name, attr.value);

  for (const [name, value] of next) {
    // Unchanged by the author: whatever the live node carries now is the browser's or the user's.
    if (prior.get(name) === value) continue;
    if (live.getAttribute(name) !== value) live.setAttribute(name, value);
  }
  for (const name of prior.keys()) {
    if (next.has(name)) continue;
    live.removeAttribute(name);
  }
}

// ---------------------------------------------------------------------------
// The predecessor body's writes, recorded by the wrapper and undone on reuse.
// ---------------------------------------------------------------------------

function writesFor(node: Node): NodeWrites | undefined {
  if (!recordOfNode.has(node)) return undefined;
  let writes = writesOfNode.get(node);
  if (writes === undefined) {
    writes = { attrs: new Map(), props: new Map(), listeners: [], styled: false };
    writesOfNode.set(node, writes);
  }
  return writes;
}

/** Record that the body is about to write `name`, and what it replaces. First write per pass wins. */
export function noteAttributeWrite(node: Element, name: string): void {
  const writes = writesFor(node);
  if (writes === undefined || writes.attrs.has(name)) return;
  writes.attrs.set(name, node.getAttribute(name));
}

export function notePropertyWrite(node: Node, name: string): void {
  const writes = writesFor(node);
  if (writes === undefined || writes.props.has(name)) return;
  writes.props.set(name, (node as unknown as Record<string, unknown>)[name]);
}

export function noteStyleWrite(node: Element): void {
  const writes = writesFor(node);
  if (writes === undefined) return;
  writes.styled = true;
  if (!writes.attrs.has("style")) writes.attrs.set("style", node.getAttribute("style"));
}

/**
 * Shadow `addEventListener` on one managed node so the body's own registrations can be undone.
 *
 * This has to be a per-node shim rather than a wrapper on the backend's `addEvent`, because the JSX
 * plugin routes a handler through `addEvent` only when it is a bare identifier. Given the inline
 * arrow the dialect admits at `normalize.ts`'s rung 1.5 it emits `_el$.addEventListener(...)`
 * directly, and a wrapper on `addEvent` never sees it — so two patches left three registrations of
 * the same handler behind. Only registrations made while a body-render pass is open are recorded:
 * a listener the harness or a later effect adds is the application's, not the body's, and undoing
 * it would be a different bug.
 */
function shimListeners(node: Node): void {
  if (node.nodeType !== ELEMENT_NODE || shimmed.has(node)) return;
  shimmed.add(node);
  const native = node.addEventListener;
  Object.defineProperty(node, "addEventListener", {
    configurable: true,
    enumerable: false,
    writable: true,
    value(
      this: Node,
      name: string,
      handler: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ): void {
      native.call(this, name, handler, options);
      if (handler === null) return;
      const managed = recordOfNode.get(this);
      if (managed === undefined || managed.state.book.scopes.length === 0) return;
      writesFor(this)?.listeners.push({ name, handler, options });
    },
  });
}

function undoBodyWrites(node: Node): void {
  const bag = node as unknown as Record<string, unknown>;
  // Delegated handlers are plain `_$$name` / `_$$nameData` properties, whether the plugin wrote them
  // through `addEvent` (bare identifier) or inline as `_el$._$$click = () => ...` (function
  // literal). Sweeping the properties covers both shapes, so a successor that dropped the event
  // cannot leave the predecessor's handler live. `@solidjs/web`'s own per-node slot tag is a
  // Symbol, so `getOwnPropertyNames` cannot reach it.
  for (const name of Object.getOwnPropertyNames(bag)) {
    if (name.startsWith("_$$")) delete bag[name];
  }
  const writes = writesOfNode.get(node);
  if (writes === undefined) return;
  writesOfNode.delete(node);
  if (node.nodeType === ELEMENT_NODE) {
    const element = node as Element;
    for (const [name, value] of writes.attrs) {
      if (value === null) element.removeAttribute(name);
      else element.setAttribute(name, value);
    }
  }
  for (const [name, value] of writes.props) bag[name] = value;
  for (const listener of writes.listeners) {
    node.removeEventListener(listener.name, listener.handler, listener.options);
  }
  // `style()` memoises the object form it last applied on `_$styles`. Leaving it behind makes the
  // successor's first style write diff against a value the node no longer carries.
  if (writes.styled) delete bag._$styles;
}

/** Whether this node is owned by a live host record (the wrapper's tracking gate). */
export function isManagedHost(node: Node): boolean {
  return recordOfNode.has(node);
}

// ---------------------------------------------------------------------------
// Site migration — the same `rewriteChain` seam host/child occupancy keys migrate through.
// ---------------------------------------------------------------------------

export interface HostMigrationPlan {
  readonly moves: readonly { readonly from: string; readonly to: string }[];
  readonly disposed: readonly string[];
  readonly refusals: readonly [];
  /**
   * Two live chains renamed onto one target, or a rename onto a chain that is live and is neither
   * renamed away nor disposed by this same plan. Refuses; last-good is left untouched.
   */
  readonly collisions: readonly { readonly from: string; readonly to: string }[];
}

function matchSitePath(chain: readonly string[], path: CurrentClientRuntimePathV1): boolean {
  if (path.length === 0 || chain.length < path.length) return false;
  for (let i = 0; i < path.length; i += 1) {
    if (!matchSiteLink(chain[i]!, path[i]!)) return false;
  }
  return true;
}

/**
 * Decide what happens to every live host under this roster. Decide only — nothing is installed,
 * exactly as `planSiteMigration` splits the decision from the installation so the plan can be
 * compared and reported before anything is destroyed.
 *
 * The hoisted child owner holds its own key map and calls `rewriteChain` once per key too. Neither owner
 * traverses the tree a second time and neither borrows the other's structure.
 */
export function planHostMigration(
  applicationPlan: MigrationRows,
  owner?: object,
): HostMigrationPlan {
  const book = bookOf(owner);
  const moves: { from: string; to: string }[] = [];
  const disposed: string[] = [];
  const collisions: { from: string; to: string }[] = [];
  const targets = new Map<string, string[]>();
  if (book === undefined) {
    return {
      moves: Object.freeze([]),
      disposed: Object.freeze([]),
      refusals: Object.freeze([]),
      collisions: Object.freeze([]),
    };
  }

  const anchors = migrationAnchors(applicationPlan);
  for (const [key, state] of book.chains) {
    // Rows are anchored at the entry's root; another root's equal text is not what they name.
    if (!inMigrationDomain(state.rootDeclaration, anchors)) continue;
    if (applicationPlan.disposals.some((row) => matchSitePath(state.chain, row.path))) {
      disposed.push(key);
      continue;
    }
    const rewritten = rewriteChain(state.chain, applicationPlan);
    if (rewritten === undefined) continue;
    const to = state.rootKey + chainKeyOf(rewritten);
    if (to === key) continue;
    targets.set(to, [...(targets.get(to) ?? []), key]);
    moves.push({ from: key, to });
  }

  const goingAway = new Set<string>([...moves.map((move) => move.from), ...disposed]);
  for (const [to, sources] of targets) {
    // Two live chains renamed onto one target, or a rename onto a chain that is live and is
    // neither renamed away nor disposed by this plan. `dispose s1` + `rename s2 -> s1` is the
    // ordinary remove-and-shift; two host sets would not claim one identity.
    const occupied = book.chains.has(to) && !goingAway.has(to);
    if (sources.length === 1 && !occupied) continue;
    for (const from of sources) collisions.push({ from, to });
  }

  moves.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  disposed.sort();
  collisions.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  return {
    moves: Object.freeze(moves.map((move) => Object.freeze({ ...move }))),
    disposed: Object.freeze(disposed),
    refusals: Object.freeze([]),
    collisions: Object.freeze(collisions.map((row) => Object.freeze({ ...row }))),
  };
}

/**
 * Install a plan. A plan carrying a collision installs nothing, so last-good remains intact.
 *
 * Disposals are parked (lifted out of the live table without `disposeRecord`) before moves install,
 * so a legal `dispose s1` + `rename s2 -> s1` cannot overwrite the occupant. With a journal,
 * parked records dispose only at commit; rollback restores them. Without a journal this function
 * commits disposals itself after the moves land. Parked dispose, parked restore, lift invert,
 * and expiry each exhaust every record/state before throwing the first host-operation error.
 *
 * Returns whether the plan was applied.
 */
export function applyHostMigration(
  applicationPlan: Pick<CurrentClientApplicationPlanV1, "renames" | "disposals">,
  plan: HostMigrationPlan,
  owner?: object,
  journal?: MigrationJournal,
): boolean {
  const book = bookOf(owner);
  if (book === undefined) {
    return (
      plan.refusals.length === 0 &&
      plan.collisions.length === 0 &&
      plan.disposed.length === 0 &&
      plan.moves.length === 0
    );
  }
  if (plan.refusals.length !== 0 || plan.collisions.length !== 0) return false;

  const parked: Array<{ key: string; state: ChainState }> = [];
  for (const key of plan.disposed) {
    const state = book.chains.get(key);
    if (state === undefined) continue;
    book.chains.delete(key);
    parked.push({ key, state });
  }

  const lifted: Array<{
    from: string;
    to: string;
    state: ChainState;
    prevChain: readonly string[];
    prevKey: string;
  }> = [];
  const moved: HostRecord[] = [];

  const restoreOneLift = (row: (typeof lifted)[number]): void => {
    if (book.chains.get(row.to) === row.state) book.chains.delete(row.to);
    row.state.chain = row.prevChain;
    row.state.key = row.prevKey;
    try {
      // Last-good invert: a remint at the vacated source is not last-good. Displace it.
      displaceChain(book, row.from, row.state);
    } finally {
      book.chains.set(row.from, row.state);
    }
  };
  const restoreLifts = (): void => {
    const steps: Array<() => void> = [];
    for (let i = lifted.length - 1; i >= 0; i -= 1) {
      const row = lifted[i]!;
      steps.push(() => restoreOneLift(row));
    }
    exhaustSteps(steps);
  };
  const restoreParked = (): void => {
    exhaustSteps(
      parked.map((row) => () => {
        try {
          displaceChain(book, row.key, row.state);
        } finally {
          book.chains.set(row.key, row.state);
        }
      }),
    );
  };
  const disposeParked = (): void => {
    const steps: Array<() => void> = [];
    for (const row of parked) {
      for (const record of [...row.state.hosts.values()]) {
        steps.push(() => disposeRecord(record));
      }
    }
    exhaustSteps(steps);
  };
  const restoreApplied = (): void => {
    exhaustSteps([restoreLifts, restoreParked]);
  };

  try {
    for (const move of plan.moves) {
      if (move.from === move.to) continue;
      const state = book.chains.get(move.from);
      if (state === undefined) continue;
      book.chains.delete(move.from);
      lifted.push({
        from: move.from,
        to: move.to,
        state,
        prevChain: state.chain,
        prevKey: state.key,
      });
    }
    for (const row of lifted) {
      row.state.chain = rewriteChain(row.state.chain, applicationPlan) ?? row.state.chain;
      row.state.key = row.to;
    }
    for (const row of lifted) {
      if (book.chains.has(row.to)) {
        restoreApplied();
        return false;
      }
      book.chains.set(row.to, row.state);
    }
    for (const row of lifted) {
      for (const record of row.state.hosts.values()) {
        record.awaitingReclaim = true;
        moved.push(record);
      }
    }
    if (moved.length !== 0) book.reclaimOpen += 1;
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    restoreApplied();
    throw error;
  }

  if (journal !== undefined) {
    if (parked.length !== 0) journal.park(restoreParked, disposeParked);
    for (const row of lifted) {
      journal.move(() => {
        for (const record of row.state.hosts.values()) record.awaitingReclaim = false;
        restoreOneLift(row);
      });
    }
    if (moved.length !== 0) {
      journal.park(
        () => {
          if (book.reclaimOpen > 0) book.reclaimOpen -= 1;
          for (const record of moved) record.awaitingReclaim = false;
          expireByJournal.delete(journal);
        },
        () => {
          // Successor bodies are only scheduled at land. Expire after they run.
          expireByJournal.set(journal, moved);
        },
      );
    }
  } else {
    disposeParked();
  }
  return true;
}
