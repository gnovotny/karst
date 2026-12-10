// The hoisted owner for an admitted ecosystem child.
//
// THE MEASURED PROBLEM. `_$at(Button, __SITES.s3, "site")` lowers an imported/catalog component to
// `createComponent(Button, props)` INSIDE the authored body. A patch swaps that body
// (`swapSlotBody`), the previous run's owner is disposed, and the next run calls
// `createComponent` again: a second Kobalte `ButtonRoot`, a second `ref` signal, a second
// `<button>` node. The real-Chrome probe recorded exactly that at `0b6ffeb35` -
// `micro-owner-patch-child-remounted` and `micro-insertion-child-remounted`.
//
// THE MECHANISM. The child's reactive owner is created ONCE, detached from every authored body,
// and reclaimed by (persistent site chain, admitted binding identity) on each later body run. The
// props object handed to the child is a stable view whose reads forward to the CURRENT body's
// props, so a patch changes values without reconstructing the child.
//
// WHAT THIS IS NOT. It does not turn an import into an authored declaration, does not widen
// catalog authority, and does not touch the dynamic/unadmitted refusal, which stays at the
// existing authority seam. An authored local component keeps its client slot call: `hoistedChild`
// returns the component unchanged for a `_$ref` slot ref (`isClientSlotRef`), because a slot node is
// already swapped in place and hoisting it would take its instance out of the registry's own
// `entry.live` bookkeeping and reveal posture.
//
// #923 IS NOT WIDENED HERE, and the distinction is easy to lose. The getters this module creates
// are the child owner's OWN prop lowering: `view.label` forwards to `props.label` in the ambient
// scope, so whatever `chain.ts` linked stays linked and whatever it did not still keys under the
// caller. A child reached only THROUGH an authored getter, array, class instance, `Map`, `Set`,
// nested object or frozen property still corresponds under the caller's chain
// (`chain.ts:130-136`). That boundary is inherited, not moved; a case that needs the widening is a
// new HUMAN ruling.
//
// The table is store-scoped (`attachChildOwners` from `installClientExecution`). The runtime calls
// `hoistedChild` from `wrapAt`'s site branch, `planChildMigration`/`applyChildMigration` beside the
// host occupancy migration inside `beginPatch`, and `sweepChildOwners` after a SUCCESSFUL reveal.

import {
  createComponent,
  createMemo,
  createRoot,
  createSignal,
  getOwner,
  isDisposed,
  onCleanup,
  onSettled,
  runWithOwner,
  untrack,
} from "solid-js";
import { ClaimantBoundary, isParked, type ClaimantState } from "../claimant-boundary";
import { isPermanentReactiveHalt } from "solid-js/instrument";
import { sharedConfig } from "solid-js/internal";

import {
  siteOccupancyKey,
  type SiteOccupancyKey,
  type SiteId,
  type SiteRecord,
  type SlotId,
} from "@karst/atlas";

import {
  chainInRootOf,
  chainRootDeclaration,
  chainRootKey,
  currentChain,
  installChain,
} from "./chain";
import { withoutHostRetention } from "./host-retention-scope";
import { isRetired } from "./owner-retired";
import { currentSlotNode } from "./registry";
import {
  inMigrationDomain,
  migrationAnchors,
  planSiteMigration,
  rewriteChain,
  type MigrationJournal,
  type MigrationRows,
} from "./site-migration";
import { imageBoundaryKey } from "./solid-boundary";
import { captureRetainedReclaims, linkRetainedRoot } from "./stable-host";

type ChildComponent = (props: never) => unknown;
type ChildRoot = NonNullable<ReturnType<typeof getOwner>> & {
  readonly _root: true;
  _parentComputed: object | null;
};

// Solid separates computational ancestry from disposal ancestry. Retained roots stay detached
// for disposal, but reads during construction must use the current claimant's async frame.
function computationalParent(owner: ReturnType<typeof getOwner>): object | null {
  if (owner === null) return null;
  const candidate = owner as typeof owner & Partial<Pick<ChildRoot, "_root" | "_parentComputed">>;
  return candidate._root === true ? (candidate._parentComputed ?? null) : owner;
}

/**
 * A client slot ref (`_$ref(id)`'s `ClientRef`). Registered by the registry so this module can tell an
 * authored local component from an admitted ecosystem binding without reading a function name.
 */
const clientSlotRefs = new WeakSet<object>();

export function markClientSlotRef(ref: object): void {
  clientSlotRefs.add(ref);
}

export function isClientSlotRef(value: unknown): boolean {
  return typeof value === "function" && clientSlotRefs.has(value);
}

interface ChildEntry {
  /** The instance chain in force at the site, INCLUDING this site's own link. Frozen. */
  chain: readonly string[];
  /** The root instance's key prefix (`chain.ts` "Root instances"), then the chain text. */
  key: string;
  /** The root instance's key prefix. Site migration rewrites the chain within this root. */
  readonly rootKey: string;
  /** The declaration that started this root; undefined when unrooted. Selects the plan domain. */
  readonly rootDeclaration: SlotId | undefined;
  /** Last link of `chain`; the site token this child is mounted at, after any migration. */
  siteId: SiteId;
  readonly decl: SlotId;
  /** Admitted binding identity. A different component at the same site is a remount. */
  readonly binding: ChildComponent;
  /**
   * A context provider's `value` when it was built ({@link providedValue}); else `NOT_PROVIDER`.
   * The view answers the provider's `value` read with it, so a getter runs once per claim.
   */
  readonly provided: unknown;
  /** The CURRENT body's props object, already linked by `linkDeferredProps`. */
  props: Record<string, unknown>;
  /** Stable memos for chain-installing props, owned by this retained child. */
  deferred: Map<string, () => unknown>;
  /** Invalidates those memos when a successor supplies a new authored getter. */
  refreshDeferred: () => void;
  /** Stable wrappers that install the right retention scope when a component invokes a prop. */
  readonly callables: WeakMap<Function, Function>;
  /** The book descendants may claim; absent for a noncanonical repeated subtree. */
  readonly descendantsBook: ChildBook | undefined;
  /** The props facts the child has observed through its view; see {@link bumpChangedProps}. */
  readonly facts: PropFacts;
  /** The stable view handed to the child once, at construction. */
  readonly view: Record<string, unknown>;
  rendered: unknown;
  readonly dispose: () => void;
  /** The detached root's boundary; undefined when the first claimant had no owner. */
  readonly boundary: ClaimantBoundary | undefined;
  /**
   * The detached root when it is id-aligned (see `createEntry`); its `_idParent` follows the
   * current claimant exactly as `boundary` does.
   */
  aligned: NonNullable<ReturnType<typeof getOwner>> | undefined;
  /** The detached root; `stable-host.ts` follows it to the current claimant. */
  root: ChildRoot | undefined;
  /** Identifies the claim that registered the live release; a newer claim supersedes it. */
  token: object;
  /** The re-run node (slot node or retained deferred memo) it was claimed under, recorded when held. */
  node: object | undefined;
  /** The declaration/deferred evaluation that most recently claimed the retainable identity. */
  claimPass: object | undefined;
  /** The owner of the most recent claim; see {@link claimedThisRun}. */
  claimant: object | null;
  /** The claimant's pass count at that claim (a plain owner has none); see {@link claimedThisRun}. */
  claimantPass: number | undefined;
  /** Its site was called more than once in one run: no later run resumes it. */
  repeated: boolean;
  /** The claim the current one superseded while that claimant is parked; see {@link registerRelease}. */
  previous: Claim | undefined;
  /** Set while held for one coming evaluation of a computation below the re-run node. */
  rerun: RerunHold | undefined;
}

/**
 * A child held for the next evaluation of the computation whose uncommitted evaluation claimed it
 * (see {@link registerRelease}). `node` and `deferred` are that claim's, so the reclaim made by the
 * re-run, which runs outside the body pass, releases as the original claim would.
 */
interface RerunHold {
  readonly owner: object;
  /** The computation's `_depGen` during the evaluation that claimed the child. */
  readonly pass: number;
  readonly node: object;
  readonly deferred: DeferredRun | undefined;
}

/** One claim of an entry, kept so a superseded successor claim can hand the entry back to it. */
interface Claim {
  readonly token: object;
  readonly chain: readonly string[];
  readonly props: Record<string, unknown>;
  readonly node: object | undefined;
  readonly claimPass: object | undefined;
  readonly claimant: object;
  readonly claimantPass: number | undefined;
  readonly forward: ClaimantState | undefined;
  readonly previous: Claim | undefined;
}

interface ChildBook {
  readonly live: Map<string, ChildEntry>;
  readonly held: Map<string, ChildEntry>;
  /** Other store-owned cells held for a successor run's reclaim (interpreted views). */
  readonly released: Set<() => void>;
}

const books = new WeakMap<object, ChildBook>();
const liveOwners = new Set<object>();
let currentOwner: object | undefined;
let currentBook: ChildBook | undefined;
interface ChildRenderFrame {
  readonly book: ChildBook | undefined;
  /** Fresh for one declaration body or deferred-prop evaluation. */
  readonly pass: object;
  /** The pass is running a rolled-back successor's last-good body; see {@link enterLastGoodRun}. */
  lastGood?: boolean;
  /** Set when the pass is one evaluation of a retained deferred memo. */
  readonly deferred?: DeferredRun;
}

/**
 * A retained deferred memo (see {@link lowerDeferred}), the re-run node of the children claimed in
 * its evaluations, as a slot node is for its body's.
 */
interface DeferredRun {
  readonly owner: object;
  /** The pass of the memo's latest evaluation. */
  pass: object | undefined;
  /** Children its coming evaluation may reclaim; that evaluation disposes the ones it does not. */
  readonly held: Map<string, ChildEntry>;
}

const renderingFrames: ChildRenderFrame[] = [];

/**
 * A rolled-back successor body falls back to its last-good body inside the same pass (so hosts
 * stay in one render). The fallback's calls meet the entries the failed candidate claimed in this
 * pass; they get stock-lifetime instances as before, but they are not a repeated site, so the
 * entries stay resumable.
 */
export function enterLastGoodRun(): void {
  const frame = renderingFrames.at(-1);
  if (frame !== undefined) frame.lastGood = true;
}

function newBook(): ChildBook {
  return { live: new Map(), held: new Map(), released: new Set() };
}

function bookOf(owner?: object): ChildBook | undefined {
  if (owner !== undefined) return books.get(owner);
  const frame = renderingFrames.at(-1);
  return frame === undefined ? currentBook : frame.book;
}

/** Bind a child table to `owner` and make it current. The client store is the owner. */
export function attachChildOwners(owner: object): void {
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

/** Dispose every child this owner holds. Does not touch another store's table. */
export function releaseChildOwners(owner: object): void {
  const book = books.get(owner);
  if (book === undefined) return;
  const entries = allEntries(book);
  const released = [...book.released];
  book.live.clear();
  book.held.clear();
  book.released.clear();
  books.delete(owner);
  liveOwners.delete(owner);
  if (currentOwner === owner) {
    const next = [...liveOwners].at(-1);
    currentOwner = next;
    currentBook = next === undefined ? undefined : books.get(next);
  }
  exhaustSteps([...entries.map((entry) => () => disposeEntry(entry)), ...released]);
}

/** The detached root of every live hoisted child, for an error fallback's effect withdraw. */
export function* hoistedChildRoots(): Generator<object> {
  for (const owner of liveOwners) {
    const book = books.get(owner);
    if (book === undefined) continue;
    for (const entry of allEntries(book)) if (entry.root !== undefined) yield entry.root;
  }
}

/**
 * Hold a released store-owned cell, as a body-level child is held, until a successor run reclaims
 * it (the returned cancel) or the next successful reveal's {@link sweepChildOwners} disposes it.
 * `untilSettled` also disposes it when the current reactive pass settles: a release no patch
 * caused (a navigation) has no sweep coming. Without a child book (no client store) it disposes
 * at once.
 */
export function holdUntilSweep(
  owner: object,
  dispose: () => void,
  untilSettled = false,
): () => void {
  const book = books.get(owner);
  if (book === undefined) {
    dispose();
    return () => undefined;
  }
  let held = true;
  const release = (): void => {
    if (!held) return;
    held = false;
    dispose();
  };
  book.released.add(release);
  if (untilSettled) {
    runWithOwner(null, () =>
      onSettled(() => {
        if (!held) return;
        book.released.delete(release);
        release();
      }),
    );
  }
  return () => {
    held = false;
    book.released.delete(release);
  };
}

export function enterChildOwners(owner?: object): void {
  const parent = renderingFrames.at(-1);
  // A compiled callable prop enters its own local slot body with an explicit host owner. When the
  // caller marked that invocation unretained, the nested body must not reattach the store book and
  // make separate itemComponent calls alias again. An ordinary nested body still resolves its
  // explicit owner normally.
  const book =
    parent !== undefined && parent.book === undefined
      ? undefined
      : owner === undefined && parent !== undefined
        ? parent.book
        : bookOf(owner);
  renderingFrames.push({ book, pass: {} });
}

function enterChildOwnerBook(book: ChildBook | undefined): void {
  renderingFrames.push({ book, pass: {} });
}

function enterDeferredRun(book: ChildBook | undefined, run: DeferredRun): void {
  const pass = {};
  run.pass = pass;
  renderingFrames.push({ book, pass, deferred: run });
}

/** End a deferred evaluation: dispose what it held for this evaluation and did not reclaim. */
function exitDeferredRun(book: ChildBook | undefined, run: DeferredRun): void {
  exitChildOwners();
  const held = [...run.held];
  run.held.clear();
  exhaustSteps(
    held.map(([key, entry]) => () => {
      if (book?.held.get(key) !== entry) return;
      book.held.delete(key);
      disposeEntry(entry);
    }),
  );
}

/** Whether a slot minted in the current subtree may attach retained ecosystem children. */
export function childRetentionEnabled(): boolean {
  const frame = renderingFrames.at(-1);
  return (frame === undefined ? currentBook : frame.book) !== undefined;
}

/** Preserve a callable prop's stock-lifetime boundary when its local slot body runs lazily. */
export function enterUnretainedChildOwners(): void {
  enterChildOwnerBook(undefined);
}

export function exitChildOwners(): void {
  renderingFrames.pop();
}

/**
 * A site link is a bare site token (`siteLink(id) === id`, `atlas/src/site-table.ts:145`), and
 * site ids are `s<n>` / `s<n>o<k>`. The other three link kinds are
 * `show:<site>:<t|f>`, `<site>[<escaped>]` and `<site>#<ordinal>`, none of which match.
 */
const SITE_LINK = /^s\d+(?:o\d+)*$/;

/**
 * Whether this child sits DIRECTLY in a slot body rather than inside a control-flow instance.
 *
 * The enclosing scope is the second-to-last link: `['s0','s3']` is a child in the body that `s0`
 * mounts, `['s0','show:s2:t','s3']` is a child in a `<Show>` branch, `['s0','s2[k]','s3']` a child
 * in a `<For>` row. Only the first is held across its owner's disposal - a branch flip or a row
 * removal is a real removal, and holding one would let a re-added branch inherit the deleted
 * instance, which is the occupancy-key collision for chained host/child identities.
 */
export function bodyLevel(chain: readonly string[]): boolean {
  if (chain.length < 2) return true;
  return SITE_LINK.test(chain[chain.length - 2]!);
}

function siteIdOf(chain: readonly string[]): SiteId {
  return (chain[chain.length - 1] ?? "") as SiteId;
}

/** The two props whose getters `linkDeferredProps` installs under an exact site chain. */
const DEFERRED_PROPS = ["children", "fallback"] as const;

/**
 * Keep a deferred prop tracked by the retained child without evaluating it before a
 * compound-component provider exists. The first reader also supplies its
 * boundary (its context record names it) so nested Loading errors continue to the
 * surrounding Errored boundary instead of the authored body's outer one.
 *
 * The memo is allocated on the first read under the retained child root. That first read supplies
 * the semantic parent's context record (Dialog is the concrete case). It must be non-lazy after
 * construction: Solid auto-disposes lazy memos when their last reader disappears, which would
 * dispose the retained descendants during an exact-successor reveal. The memo then
 * reinstalls this body run's exact chain after copying that record, so a reclaimed child tracks
 * successor props rather than falling through `withChain`'s untracked re-entry.
 *
 * HYDRATION IDS. Natively the child evaluates `children` under its reader (a provider's
 * `children()` memo) and those nodes take the reader's hydration ids. This memo is Karst
 * bookkeeping: it is transparent, so it consumes no id of the body, and its `_idParent` (a
 * recorded `solid-kernel` extension) is the reader, so `childId` and the claim-window walk go from
 * anything below it to the reader, as natively. That includes slot bodies that run lazily after
 * this evaluation returned, and every later rerun. Where the reader carries no id the kernel falls
 * back to the upstream `_parent` walk, so this never throws where a stock memo would not.
 * Snapshot scope does not follow `_idParent` (see its kernel doc). The retained memo owns its
 * children so the previous authored body's cleanup cannot dispose a newly claimed descendant.
 *
 * HOST CARRY. A refresh re-evaluates the successor getter after the patch's phase one, so the
 * authored slots the previous evaluation minted die only now. The rerun hands their hosts to the
 * active patch (`captureRetainedReclaims`) exactly as phase one does for slots directly in the
 * patched body. An ordinary reactive rerun of the getter keeps stock remount semantics.
 */
function lowerDeferred(entry: ChildEntry): {
  memos: Map<string, () => unknown>;
  refresh: () => void;
} {
  const lowered = new Map<string, () => unknown>();
  const [version, setVersion] = createSignal(0, { ownedWrite: true });
  const rootOwner = getOwner();
  if (rootOwner === null) return { memos: lowered, refresh: () => undefined };
  for (const key of DEFERRED_PROPS) {
    let reader: NonNullable<ReturnType<typeof getOwner>> | undefined;
    let memo: (() => unknown) | undefined;
    let seen: number | undefined;
    let run: DeferredRun | undefined;
    const compute = () => {
      const current = version();
      const memoOwner = getOwner();
      if (seen !== undefined && current !== seen) {
        if (memoOwner !== null) captureRetainedReclaims(memoOwner);
      }
      seen = current;
      // A deferred getter can rerun after its declaration body has returned. Give that one
      // evaluation its own claim pass so repeated calls at one JSX site are still recognized.
      const book = entry.descendantsBook;
      if (memoOwner === null) enterChildOwnerBook(book);
      else enterDeferredRun(book, (run ??= { owner: memoOwner, pass: undefined, held: new Map() }));
      try {
        if (memoOwner !== null && reader !== undefined) {
          memoOwner._context = reader._context;
          memoOwner._idParent = reader;
        }
        installChain(entry.chain);
        const read = () => Reflect.get(entry.props, key, entry.props);
        return entry.descendantsBook === undefined ? withoutHostRetention(read) : read();
      } finally {
        if (run === undefined) exitChildOwners();
        else exitDeferredRun(book, run);
      }
    };
    lowered.set(key, () => {
      const owner = getOwner();
      if (owner !== null) reader = owner;
      // The initial read supplies the provider context. Once created, this owned memo must
      // survive a temporary loss of readers during an exact-successor reveal.
      memo ??= runWithOwner(rootOwner, () => createMemo(compute, { transparent: true }));
      return memo();
    });
  }
  return { memos: lowered, refresh: () => setVersion((n) => n + 1) };
}

/** The token of a key the props object does not have. */
const ABSENT = Symbol("karst.child-props.absent");

/**
 * One fact a child observed through its props view, and its token when the current props object
 * was installed. A body swap bumps the fact only when the successor resolves it differently.
 */
interface PropFact {
  token: unknown;
  readonly probe: (e: ChildEntry) => unknown;
  readonly read: () => number;
  readonly bump: () => void;
}

/**
 * The facts a child has observed: a key's value (`get`), a key's presence (`has` and the view's
 * descriptor), and the key list (`ownKeys`). Presence is tracked apart from value because
 * `merge`/`omit` views read descriptors inside a component's rendering memo: tracking the value
 * there rebuilt Kobalte's Polymorphic element whenever only its `children` changed.
 */
interface PropFacts {
  readonly value: Map<PropertyKey, PropFact>;
  readonly presence: Map<PropertyKey, PropFact>;
  keys: PropFact | undefined;
}

/**
 * What a read of `key` resolves through: the lowered deferred memo, the getter, the data value,
 * or {@link ABSENT}. The retained deferred memo has stable identity, so compare its authored
 * source getter. Only an unchanged data value or a key
 * absent from both bodies compares equal.
 */
function valueToken(e: ChildEntry, key: PropertyKey): unknown {
  if (typeof key === "string") {
    if (e.deferred.has(key) && Object.prototype.hasOwnProperty.call(e.props, key)) {
      const descriptor = Reflect.getOwnPropertyDescriptor(e.props, key);
      return descriptor?.get ?? descriptor?.value;
    }
  }
  const descriptor = Reflect.getOwnPropertyDescriptor(e.props, key);
  if (descriptor === undefined)
    return Reflect.has(e.props, key) ? Reflect.get(e.props, key) : ABSENT;
  return descriptor.get ?? descriptor.value;
}

/** What `has` and the view's descriptor report for `key`. */
function presenceToken(e: ChildEntry, key: PropertyKey): unknown {
  const descriptor = Reflect.getOwnPropertyDescriptor(e.props, key);
  if (descriptor !== undefined) return descriptor.enumerable ?? true;
  return Reflect.has(e.props, key) ? "inherited" : ABSENT;
}

function keysToken(e: ChildEntry): readonly PropertyKey[] {
  return Reflect.ownKeys(e.props);
}

function sameToken(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return Object.is(a, b);
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

function newFact(e: ChildEntry, probe: (e: ChildEntry) => unknown): PropFact {
  // `ownedWrite`: the bump happens inside the successor body's computation, which is an owned
  // scope. This signal is client bookkeeping, not authored state.
  const [read, write] = createSignal(0, { ownedWrite: true });
  return { token: untrack(() => probe(e)), probe, read, bump: () => write((n) => n + 1) };
}

/** Subscribe the current reader to one observed fact about `key`. */
function observe(
  e: ChildEntry,
  table: Map<PropertyKey, PropFact>,
  key: PropertyKey,
  probe: (e: ChildEntry, key: PropertyKey) => unknown,
): void {
  let fact = table.get(key);
  if (fact === undefined) {
    fact = newFact(e, (entry) => probe(entry, key));
    table.set(key, fact);
  }
  fact.read();
}

function observeKeys(e: ChildEntry): void {
  e.facts.keys ??= newFact(e, keysToken);
  e.facts.keys.read();
}

/**
 * The child wrote or deleted `key` on its current props. No reader re-runs, as on a plain props
 * object, but its facts now hold the written state, so a successor that resolves `key` otherwise
 * re-runs a reader that saw the write.
 */
function retokenAfter(e: ChildEntry, key: PropertyKey, landed: boolean): boolean {
  if (!landed) return false;
  untrack(() => {
    for (const fact of [e.facts.value.get(key), e.facts.presence.get(key), e.facts.keys])
      if (fact !== undefined) fact.token = fact.probe(e);
  });
  return true;
}

/**
 * A successor body installed `e.props`: re-run exactly the readers of facts the successor resolves
 * differently. Bumping every reader instead re-runs a component's writable derived state that read
 * a prop absent from both bodies, and that recomputation discards the component's own write:
 * Kobalte's controllable `open` recomputed to `defaultOpen` and closed an open Dialog (BUG-027).
 * Untracked: this runs inside the claiming body.
 */
function bumpChangedProps(e: ChildEntry, previousDeferredOwn: ReadonlySet<PropertyKey>): void {
  const valueFacts = [...e.facts.value.entries()];
  const otherFacts = [...e.facts.presence.values()];
  if (e.facts.keys !== undefined) otherFacts.push(e.facts.keys);
  untrack(() => {
    for (const [key, fact] of valueFacts) {
      const token = fact.probe(e);
      if (sameToken(fact.token, token)) continue;
      fact.token = token;
      // A retained memo refreshes its own-key source. Bumping the consumer as well can dispose
      // newly claimed descendants after that memo has returned the same corresponding node.
      // A key added or removed must still notify consumers that read only its value.
      if (previousDeferredOwn.has(key) && Object.prototype.hasOwnProperty.call(e.props, key))
        continue;
      fact.bump();
    }
    for (const fact of otherFacts) {
      const token = fact.probe(e);
      if (sameToken(fact.token, token)) continue;
      fact.token = token;
      fact.bump();
    }
  });
}

/** A Solid context (`createContext`): its provider, or a bare record, carrying its symbol `id`. */
export function isSolidContext(value: unknown): value is { id: symbol } {
  return (
    (typeof value === "function" || (typeof value === "object" && value !== null)) &&
    typeof (value as { readonly id?: unknown }).id === "symbol" &&
    "defaultValue" in value
  );
}

/** {@link ChildEntry.provided} for a child that is not a context provider. */
const NOT_PROVIDER = Symbol("not a context provider");

/**
 * Every read forwards to the CURRENT body's props object; nothing is copied. Each read subscribes
 * to its key's version first, so a body swap re-runs the child's readers of every key the
 * successor resolves differently - the previous run's getters are dead closures over a disposed
 * body and must not be retained - and leaves readers of unchanged keys alone.
 *
 * The traps are a full forward (`has`/`ownKeys`/`getOwnPropertyDescriptor`), not just `get`,
 * because ecosystem components split props: the catalog `Button` calls `omit(props, ...)`, and
 * `omit`/`mergeProps` enumerate and re-describe rather than read. Descriptors are reported
 * `configurable: true` over an empty extensible target, which is what the Proxy invariants
 * require for a key the target does not have.
 *
 * A write or delete lands on the current props object, as on stock Solid's plain props object
 * (solid-three assigns `props.ref`); the next body's props do not carry it, and a reader of a key
 * whose value then differs re-runs. Defining a property refuses: a non-configurable define on the
 * empty target would break the Proxy invariants.
 */
function propsView(entry: () => ChildEntry): Record<string, unknown> {
  const target = Object.create(null) as Record<string, unknown>;
  const read = (e: ChildEntry, key: string | symbol): unknown => {
    observe(e, e.facts.value, key, valueToken);
    if (key === "value" && e.provided !== NOT_PROVIDER) return e.provided;
    let value: unknown;
    if (typeof key === "string") {
      const lowered = Object.prototype.hasOwnProperty.call(e.props, key)
        ? e.deferred.get(key)
        : undefined;
      value = lowered === undefined ? Reflect.get(e.props, key, e.props) : lowered();
    } else {
      value = Reflect.get(e.props, key, e.props);
    }
    if (typeof value !== "function") return value;
    const cached = e.callables.get(value);
    if (cached !== undefined) return cached;
    // `children` and `fallback` are one deferred evaluation, so every call within that evaluation
    // shares one pass. Other callable props are commonly row factories (`itemComponent` in Select):
    // each invocation has no compiler-produced row identity, so its returned subtree uses stock
    // Solid lifetime instead of reclaiming another invocation's retained child.
    const book = key === "children" || key === "fallback" ? e.descendantsBook : undefined;
    const linked = new Proxy(value, {
      apply(fn, receiver, args) {
        enterChildOwnerBook(book);
        try {
          const invoke = () => Reflect.apply(fn, receiver, args);
          // An unretained callback subtree must use one lifetime rule. Masking only child owners
          // still lets compiled intrinsic hosts claim the enclosing declaration's stable host
          // key, so repeated itemComponent calls all move and reuse the final row's button.
          return book === undefined ? withoutHostRetention(invoke) : invoke();
        } finally {
          exitChildOwners();
        }
      },
    });
    e.callables.set(value, linked);
    e.callables.set(linked, linked);
    return linked;
  };
  return new Proxy(target, {
    get(_t, key) {
      return read(entry(), key);
    },
    has(_t, key) {
      const e = entry();
      observe(e, e.facts.presence, key, presenceToken);
      return Reflect.has(e.props, key);
    },
    ownKeys() {
      const e = entry();
      observeKeys(e);
      return Reflect.ownKeys(e.props);
    },
    getOwnPropertyDescriptor(_t, key) {
      const e = entry();
      observe(e, e.facts.presence, key, presenceToken);
      const descriptor = Reflect.getOwnPropertyDescriptor(e.props, key);
      if (descriptor === undefined) return undefined;
      return {
        configurable: true,
        enumerable: descriptor.enumerable ?? true,
        get: () => read(entry(), key),
        set: undefined,
      };
    },
    set(_t, key, value) {
      const e = entry();
      return retokenAfter(e, key, Reflect.set(e.props, key, value, e.props));
    },
    defineProperty() {
      return false;
    },
    deleteProperty(_t, key) {
      const e = entry();
      return retokenAfter(e, key, Reflect.deleteProperty(e.props, key));
    },
    getPrototypeOf() {
      return Object.prototype;
    },
  });
}

/**
 * Construct the child under a DETACHED root while preserving the caller's context values.
 *
 * Detached is the whole point: `createRoot` links the new owner into the current owner's child
 * list (`solid-kernel/signals/src/core/owner.ts:328-336`) and `disposeChildren` walks that list, so
 * a root created inside the authored body dies with the body. `runWithOwner(null, ...)` makes the
 * fork's `context` null for the call, so the root has no parent and only `dispose()` reaches it.
 * Before construction, the detached owner takes a copy of the caller's context record whose
 * boundary is a {@link ClaimantBoundary}. That boundary preserves Solid boundary ancestry across
 * reclaims; disposal ownership remains detached. This preserves ordinary compound-component providers (Dialog is the concrete proof)
 * without attaching the child lifecycle to the provider owner.
 *
 * A throw during construction disposes the root and propagates: the site's own error boundary is
 * the authored place for it, and leaving a half-built entry in the book would let the next body
 * run reclaim a child that never rendered.
 */
function createEntry(
  binding: ChildComponent,
  site: SiteRecord,
  chain: readonly string[],
  key: string,
  props: Record<string, unknown>,
  provided: unknown,
  descendantsBook: ChildBook | undefined,
): ChildEntry {
  const inheritedOwner = getOwner();
  const boundary =
    inheritedOwner == null ? undefined : new ClaimantBoundary(imageBoundaryKey(), inheritedOwner);
  let entry!: ChildEntry;
  const view = propsView(() => entry);
  entry = {
    chain,
    key,
    rootKey: chainRootKey(chain),
    rootDeclaration: chainRootDeclaration(chain),
    siteId: siteIdOf(chain),
    decl: site.decl,
    binding,
    provided,
    props,
    deferred: new Map(),
    refreshDeferred: () => undefined,
    callables: new WeakMap(),
    descendantsBook,
    facts: { value: new Map(), presence: new Map(), keys: undefined },
    view,
    rendered: undefined,
    dispose: () => undefined,
    boundary,
    aligned: undefined,
    root: undefined,
    token: {},
    node: undefined,
    claimPass: undefined,
    claimant: null,
    claimantPass: undefined,
    repeated: false,
    previous: undefined,
    rerun: undefined,
  };
  let disposeRoot: (() => void) | undefined;
  // HYDRATION-ID ALIGNMENT. Natively this child is an inline `createComponent` under the authored
  // owner, so its nodes take that owner's next hydration ids. A detached root has no id and no
  // parent: every server key below it would miss (Solid then clones silently), and an owner
  // created below it later could find no id at all. When the authored owner carries an id (a
  // hydrated document; plain CSR trees carry none) the root is created TRANSPARENT with that id,
  // and its `_idParent` (a recorded `solid-kernel` field) is the current claimant. `childId` and
  // `isClaiming` then follow the authored ancestry exactly as for the inline native child, for the
  // root's whole life, while `_parent` stays null for disposal, error delivery and slot-owner
  // lookup, identical to a CSR mount. Its snapshot explicitly joins the native claim scope,
  // which releases it when that claim ends.
  // Registration effects then replay live values after DOM attribute writes are enabled.
  const alignedParent = inheritedOwner?.id != null ? inheritedOwner : undefined;
  try {
    runWithOwner(null, () => {
      createRoot(
        (d) => {
          disposeRoot = d;
          (entry as { dispose: () => void }).dispose = d;
          const detachedOwner = getOwner();
          if (detachedOwner !== null) {
            const root = detachedOwner as ChildRoot;
            root._parentComputed = computationalParent(inheritedOwner);
            entry.root = root;
            linkRetainedRoot(detachedOwner, inheritedOwner);
            if (boundary !== undefined)
              detachedOwner._context = boundary.context(inheritedOwner!._context);
            if (alignedParent !== undefined) {
              detachedOwner._idParent = alignedParent;
              entry.aligned = detachedOwner;
              if (sharedConfig.hydrating && (sharedConfig.isClaiming?.() ?? true)) {
                sharedConfig.registerSnapshotScope?.(detachedOwner);
              }
            }
          }
          // Detaching from the owner also detaches from the owner-scoped chain, so this root
          // starts with the EMPTY chain and everything keyed by chain inside the child collides with
          // every other hoisted child in the document — `stableClone` most concretely, which would
          // share one ordinal cursor across two unrelated sites. Re-install the chain this entry was
          // claimed under. See `chain.ts`'s `installChain` for why that write is exported at all.
          installChain(chain);
          const deferred = lowerDeferred(entry);
          entry.deferred = deferred.memos;
          entry.refreshDeferred = deferred.refresh;
          entry.rendered = createComponent(binding as never, view as never);
        },
        alignedParent === undefined ? undefined : { id: alignedParent.id, transparent: true },
      );
    });
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    if (entry.root !== undefined) entry.root._parentComputed = null;
    disposeRoot?.();
    throw error;
  }
  return entry;
}

function disposeEntry(entry: ChildEntry): void {
  entry.token = {};
  entry.previous = undefined;
  // Drop the last claimant's owner so a disposed root does not keep that body run reachable.
  if (entry.aligned !== undefined) entry.aligned._idParent = null;
  if (entry.root !== undefined) entry.root._parentComputed = null;
  const rendered = entry.rendered;
  try {
    entry.dispose();
  } finally {
    // The child's owner is a detached root, so disposing it does not uninsert the
    // node the parent body placed. A remint displaced on rollback would otherwise
    // leave its DOM next to the restored predecessor. Capture the node before
    // dispose(); createRoot teardown does not move a node the parent already took.
    // Ordinary cleanup throws must not skip this uninsert: later children still run.
    if (rendered instanceof Node && rendered.parentNode !== null) {
      rendered.parentNode.removeChild(rendered);
    }
  }
}

/**
 * Run every step. A throwing cleanup must not skip later children or leave bookkeeping
 * half-applied. Permanent halt still aborts immediately. The first non-halt error is
 * rethrown after the loop so the transaction coalescer reports one KST_ACTIVATION_TRANSACTION_FAILED.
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

/**
 * Whether `entry` was already claimed by the run that is calling its site again: its previous
 * claim is still current and, inside a body pass, it was made in this pass. Outside any pass (a
 * reactive re-run of a body-level expression in its insert effect) the entry is still live when the
 * successor run calls the site: a re-run parks its previous frame (its child owners, flagged
 * zombie, and its cleanups, the claim's release among them) until its commit, so the release has
 * not run yet. That previous claim is over when its claimant is disposed or parked, or when the
 * claimant itself has re-run since (a claim made directly in the re-running computation); the first
 * call then resumes the entry and only a second call in the same run is repeated. A rolled-back
 * candidate's last-good fallback shares the candidate's pass; see {@link enterLastGoodRun}.
 */
function claimedThisRun(entry: ChildEntry, claimPass: object | undefined): boolean {
  if (claimPass !== undefined && entry.claimPass !== claimPass) return false;
  const claimant = entry.claimant as ClaimantFields | null;
  return claimant !== null && !isRetired(claimant) && claimant._depGen === entry.claimantPass;
}

/**
 * The `value` a Solid context provider (`createContext`'s component, which carries the context's
 * `id` and `defaultValue`) is passed; `NOT_PROVIDER` for any other component. The provider reads
 * `value` once, when it is built, and a consumer usually reads the context once too, so a provider
 * kept across a re-run that passes another value would go on serving the previous run's value,
 * whose memos that run's disposal froze (BUGS #6617). Such a claim builds a new provider, and the
 * children it passes mount again under it, as stock Solid re-creates them; a claim that passes the
 * same value keeps the instance.
 */
function providedValue(binding: ChildComponent, props: Record<string, unknown>): unknown {
  return isSolidContext(binding) ? props.value : NOT_PROVIDER;
}

/** A provider a reveal mounted again because its run passed another `value`. */
export interface ProviderRemount {
  readonly declaration: string;
  readonly site: string;
}

/** The open reveal's provider remounts; undefined outside {@link collectProviderRemounts}. */
let providerRemounts: ProviderRemount[] | undefined;

/**
 * Collect the providers {@link claimChild} mounts again for another `value` until the returned
 * function is called; it returns them in claim order. A patch loader opens it around a reveal and
 * publishes the rows only when the reveal installs, so a rollback's remounts are never reported.
 */
export function collectProviderRemounts(): () => readonly ProviderRemount[] {
  const outer = providerRemounts;
  const rows: ProviderRemount[] = [];
  providerRemounts = rows;
  return () => {
    providerRemounts = outer;
    return rows;
  };
}

/** Dispose a kept child; note it when only its provider `value` changed. */
function disposeForValue(entry: ChildEntry, binding: ChildComponent, site: SiteRecord): void {
  if (entry.binding === binding && !entry.repeated)
    providerRemounts?.push({ declaration: site.decl, site: site.id });
  disposeEntry(entry);
}

/** A claimant's recompute-pass counter (`Computed._depGen`); a plain owner has none. */
interface ClaimantFields {
  readonly _depGen?: number;
}

/**
 * Claim the child at this site for the body run that is executing now.
 *
 * The reclaim rule is (chain, binding, re-run node). The chain is the persistent site identity Task
 * 1A migrates, the binding is the admitted component, and the re-run node is the slot node, or the
 * retained deferred memo whose evaluation claimed it. A child held for the next evaluation of a
 * computation below that node is reclaimed only by that evaluation, and keeps its claim's re-run
 * node (see {@link registerRelease}).
 *
 * The node comparison is defence in depth, and saying so is more useful than implying it
 * carries a case: `registerRelease` only HOLDS a child whose re-run node is not disposed, which
 * means that node is re-running, and a chain is unique per live instance - two mounts of one
 * declaration differ in the site or row link that reaches them. No case built here separates the
 * two gates, and mutating this comparison alone leaves every test green. It is kept because the
 * failing direction is a resurrected instance at a live site, and the safe branch costs one
 * reference comparison.
 */
function claimChild(
  binding: ChildComponent,
  site: SiteRecord,
  props: Record<string, unknown>,
): unknown {
  const provided = providedValue(binding, props);
  const chain = currentChain();
  // Chain text repeats across root instances (site ids are per declaration), so the root is part
  // of the key: a nested root's child at `s0` must never reclaim its parent root's child at `s0`.
  const key = chainRootKey(chain) + chain.join("/");
  let deferred = renderingFrames.at(-1)?.deferred;
  let node = deferred?.owner ?? currentSlotNode();
  const book = bookOf();
  if (book === undefined) {
    const entry = createEntry(binding, site, chain, key, props, provided, undefined);
    if (getOwner()) onCleanup(() => disposeEntry(entry));
    return entry.rendered;
  }

  let entry = book.live.get(key);
  const claimPass = renderingFrames.at(-1)?.pass;
  const claimant = getOwner();
  if (entry !== undefined && entry.binding === binding && claimedThisRun(entry, claimPass)) {
    // One site link names one retainable instance. Ordinary JavaScript can invoke the same JSX
    // site repeatedly (an Array.map callback is the installed DatePicker case), but those calls
    // have no For row/key link and therefore no distinct persistent identity. Sharing `entry`
    // aliases every result to one node. Construct later calls under their ambient owner instead:
    // they render with stock lifetime and cannot silently inherit another call's component state.
    // The repeated call has no persistent parent identity, so its descendants cannot correspond
    // to the canonical subtree either. Mask the store book for their deferred getters; otherwise
    // every repeated row would reclaim and move the first row's cells.
    //
    // The retained entry is marked: its site was called more than once in one run, so it names no
    // unique instance either, and no later run may resume it for its first call (dropping the
    // first of `items.map(...)` would hand the second row the first row's state).
    if (renderingFrames.at(-1)?.lastGood !== true) entry.repeated = true;
    const repeated = createEntry(binding, site, chain, key, props, provided, undefined);
    if (claimant !== null) onCleanup(() => disposeEntry(repeated));
    return repeated.rendered;
  }
  if (
    entry !== undefined &&
    (entry.binding !== binding || entry.repeated || !Object.is(entry.provided, provided))
  ) {
    book.live.delete(key);
    disposeForValue(entry, binding, site);
    entry = undefined;
  }
  if (entry === undefined) {
    const rescued = book.held.get(key);
    if (rescued !== undefined) {
      book.held.delete(key);
      const rerun = rescued.rerun;
      rescued.rerun = undefined;
      const resumable =
        rescued.binding === binding &&
        !rescued.repeated &&
        rescued.node !== undefined &&
        (rerun === undefined ? rescued.node === node : reevaluating(rerun, claimant)) &&
        !(rescued.root !== undefined && rescued.boundary?.lostError(rescued.root) === true);
      if (resumable && Object.is(rescued.provided, provided)) {
        entry = rescued;
        if (rerun !== undefined) {
          node = rerun.node;
          deferred = rerun.deferred;
        }
      } else if (resumable) {
        disposeForValue(rescued, binding, site);
      } else {
        disposeEntry(rescued);
      }
    }
  }
  if (entry === undefined) {
    entry = createEntry(binding, site, chain, key, props, provided, book);
  } else {
    entry.previous = parkedClaim(entry);
    entry.boundary?.retarget(claimant);
    linkClaimant(entry, claimant);
  }
  installProps(entry, props, chain);
  entry.chain = chain;
  entry.node = node;
  entry.claimPass = claimPass;
  entry.claimant = claimant;
  entry.claimantPass = (claimant as ClaimantFields | null)?._depGen;
  book.live.set(key, entry);
  registerRelease(book, entry, key, chain, node, deferred);
  return entry.rendered;
}

/** Point the detached root's computational, hydration-id and retained parents at `claimant`. */
function linkClaimant(entry: ChildEntry, claimant: object | null): void {
  if (entry.root !== undefined) entry.root._parentComputed = computationalParent(claimant as never);
  if (entry.aligned !== undefined && claimant !== null) entry.aligned._idParent = claimant as never;
  if (entry.root !== undefined && claimant !== null) linkRetainedRoot(entry.root, claimant);
}

/** Forward the child's view to `props`, re-running readers of the facts that changed. */
function installProps(
  entry: ChildEntry,
  props: Record<string, unknown>,
  chain: readonly string[],
): void {
  if (entry.props === props) return;
  const previousDeferredOwn = new Set<PropertyKey>(
    DEFERRED_PROPS.filter((key) => Object.prototype.hasOwnProperty.call(entry.props, key)),
  );
  entry.props = props;
  entry.chain = chain;
  bumpChangedProps(entry, previousDeferredOwn);
  entry.refreshDeferred();
}

/** The entry's current claim when its claimant is parked (a reclaim is about to supersede it). */
function parkedClaim(entry: ChildEntry): Claim | undefined {
  const claimant = entry.claimant;
  if (claimant === null || !isParked(claimant)) return undefined;
  const previous = entry.previous;
  return {
    token: entry.token,
    chain: entry.chain,
    props: entry.props,
    node: entry.node,
    claimPass: entry.claimPass,
    claimant,
    claimantPass: entry.claimantPass,
    forward: entry.boundary?.state(),
    previous: previous !== undefined && isParked(previous.claimant) ? previous : undefined,
  };
}

/** Make `claim` the entry's current claim again; its own release is live again. */
function restoreClaim(entry: ChildEntry, claim: Claim): void {
  entry.token = claim.token;
  entry.node = claim.node;
  entry.claimPass = claim.claimPass;
  entry.claimant = claim.claimant;
  entry.claimantPass = claim.claimantPass;
  entry.previous = claim.previous;
  if (claim.forward !== undefined) entry.boundary?.restore(claim.forward);
  linkClaimant(entry, claim.claimant);
  installProps(entry, claim.props, claim.chain);
  entry.chain = claim.chain;
}

/**
 * Release the child when the body run that claimed it goes away.
 *
 * A body-level child is HELD rather than disposed: the previous run's owner is disposed
 * immediately BEFORE the successor body evaluates, so disposing here is exactly the remount hoisting
 * exists to remove. The hold is not a window of time - it ends at the next claim under the same
 * slot node, or at `sweepChildOwners()` after a successful reveal.
 *
 * Only a release by the slot node's own re-run is held: the claimant is the node, or dies with the
 * node's re-run (see {@link releaserOf}). Apart from an uncommitted evaluation below the node
 * (#1239, below), every other release disposes at once, because no body pass of the node follows
 * to reclaim it and a held child waits for a patch's sweep - forever on a page that is never
 * patched, with its subtree and every slot instance in it. That covers:
 * - a disposed slot node, which is not a re-run;
 * - a conditional expression re-run (`{shown() && <Badge />}`): no control-flow link, so the chain
 *   is body-level, but the expression's own re-run released it;
 * - a child claimed in another retained child's deferred prop (`['s1[k]', 's2', 's3']`, the
 *   enclosing link is that child's site): its claimant is owned by that child's detached root, so
 *   a row removal, sweep or binding change disposing that root disposes it too.
 *
 * The retained deferred memo is the re-run node of the children its evaluations claim. Its re-run
 * releases a committed evaluation's children after evaluating: a child it resumed from `live` has a
 * newer token, and one it did not claim is disposed. An evaluation that did not commit (it threw
 * on a pending async read after claiming) has its children released BEFORE the re-run evaluates
 * (#1165). Those are held for that one evaluation (`deferred.pass === pass`), which reclaims them
 * or disposes them on exit ({@link exitDeferredRun}). A child that a committed frame shows is not
 * among them: its uncommitted claim superseded a parked one, so the release restores that claim
 * (below), and a later evaluation that goes pending before claiming leaves it shown.
 *
 * AN UNCOMMITTED EVALUATION BELOW THE RE-RUN NODE (#1239). An authored `<Loading>` stays in the
 * authored tree, and its boundary computation evaluates `children`: in
 * `<Loading>{(() => { const c = <Child label={read()} />; read(); return c; })()}</Loading>` the
 * claim sits under that computation, one owner below the slot node. When `read()` resolves, the
 * kernel disposes the pending evaluation's children before the computation evaluates again, so
 * that computation, not the node, is the releaser. A release from a computation between the
 * claimant and the node whose evaluation counter (`_depGen`) still equals the claiming
 * evaluation's is that pre-evaluation disposal: the child is held for the computation's next
 * evaluation ({@link reevaluating}), and disposed when the pass settles if that evaluation does not
 * reclaim it. A release after the computation evaluated again (a committed frame disposed at
 * commit) has a newer counter and disposes.
 *
 * A SUPERSEDED CLAIM WHILE THE PREVIOUS FRAME IS SHOWN. A keyed `<Show>` retry B reclaims the
 * child of branch A in a held pass, while A's frame is parked on screen and still updating (see
 * `ClaimantBoundary`). A second retry C before the pass commits disposes B's frame at once: B was
 * never committed. B's release is not a re-run of the slot node (the Show's computation re-ran),
 * so it would dispose the entry and take its DOM node out of A's frame, where stock keeps A's
 * instance visible and updating until the commit. While the claim B superseded is still parked,
 * B's release hands the entry back to it instead: A's token, claimant, props and boundary state
 * are current again, so C may reclaim it and A's own release settles it otherwise.
 */
function registerRelease(
  book: ChildBook,
  entry: ChildEntry,
  key: string,
  chain: readonly string[],
  node: object | undefined,
  deferred: DeferredRun | undefined,
): void {
  const owner = getOwner();
  if (!owner) return;
  const token = {};
  entry.token = token;
  const pass = deferred?.pass;
  const held = bodyLevel(chain) && node !== undefined;
  const passes = held ? evaluationsBelow(owner, node) : undefined;
  onCleanup(() => {
    if (entry.token !== token) return;
    if (book.live.get(key) !== entry) return;
    const previous = entry.previous;
    if (previous !== undefined && isParked(previous.claimant)) {
      restoreClaim(entry, previous);
      return;
    }
    book.live.delete(key);
    if (held) {
      const releaser = releaserOf(owner);
      if (releaser === node && (deferred === undefined || deferred.pass === pass)) {
        entry.node = node;
        book.held.set(key, entry);
        deferred?.held.set(key, entry);
        return;
      }
      const evaluation = passes?.find(([computation]) => computation === releaser)?.[1];
      if (evaluation !== undefined && passOf(releaser) === evaluation) {
        holdForRerun(book, entry, key, { owner: releaser!, pass: evaluation, node, deferred });
        return;
      }
    }
    disposeEntry(entry);
  });
}

/**
 * Hold `entry` for the coming evaluation of `hold.owner`, which reclaims it
 * ({@link reevaluating}). One it does not reclaim is disposed once the reactive pass settles,
 * because no sweep follows a release no patch caused.
 */
function holdForRerun(book: ChildBook, entry: ChildEntry, key: string, hold: RerunHold): void {
  entry.node = hold.node;
  entry.rerun = hold;
  book.held.set(key, entry);
  runWithOwner(null, () =>
    onSettled(() => {
      if (book.held.get(key) !== entry || entry.rerun !== hold) return;
      book.held.delete(key);
      entry.rerun = undefined;
      disposeEntry(entry);
    }),
  );
}

interface OwnerLinks {
  readonly _parent?: object | null;
  readonly _depGen?: number;
}

/** A computation's evaluation counter (`Computed._depGen`); undefined for a plain owner. */
function passOf(owner: object | null | undefined): number | undefined {
  return (owner as OwnerLinks | null | undefined)?._depGen;
}

/**
 * Every computation from `claimant` up to, not including, `node`, with the evaluation it is in;
 * undefined when `node` is not an owner ancestor (a detached retained root intervenes).
 */
function evaluationsBelow(
  claimant: object,
  node: object,
): ReadonlyArray<readonly [object, number]> | undefined {
  const passes: Array<readonly [object, number]> = [];
  let cursor = claimant as OwnerLinks | null | undefined;
  while (cursor && cursor !== node) {
    const pass = passOf(cursor);
    if (pass !== undefined) passes.push([cursor, pass]);
    cursor = cursor._parent as OwnerLinks | null | undefined;
  }
  return cursor === node ? passes : undefined;
}

/**
 * The owner whose re-run or disposal ran `claimant`'s cleanup. A recompute parks its previous
 * frame's owners as zombies (or disposes them) before their cleanups run, and leaves the
 * recomputing node live; a disposal marks the disposed owner first. So it is the nearest live owner
 * from the claimant up.
 */
function releaserOf(claimant: object): object | null | undefined {
  let cursor = claimant as OwnerLinks | null | undefined;
  while (cursor && isDisposed(cursor as never)) cursor = cursor._parent as OwnerLinks | null;
  return cursor;
}

/**
 * Whether `claimant` is claimed by the evaluation `hold` waits for: the held computation's next
 * evaluation, with `claimant` below it through live owners.
 */
function reevaluating(hold: RerunHold, claimant: object | null): boolean {
  if (isRetired(hold.owner) || passOf(hold.owner) !== hold.pass + 1) return false;
  let cursor = claimant as OwnerLinks | null | undefined;
  while (cursor && cursor !== hold.owner) {
    if (isRetired(cursor)) return false;
    cursor = cursor._parent as OwnerLinks | null | undefined;
  }
  return cursor === hold.owner;
}

/**
 * The `_$at` target for an admitted ecosystem child. `wrapAt`'s site branch is wrapped with
 * this; an authored local slot ref passes through unchanged.
 */
export function hoistedChild<P>(
  component: (props: P) => unknown,
  site: SiteRecord,
  retain = true,
): (props: P) => unknown {
  // The compiler has no invocation identity here. Disable retention before the
  // first claim, including nested compiled slots and deferred child subtrees.
  if (!retain)
    return (props: P) => {
      enterUnretainedChildOwners();
      try {
        return withoutHostRetention(() =>
          createComponent(hoistedChild(component, site) as never, props as never),
        );
      } finally {
        exitChildOwners();
      }
    };
  if (isClientSlotRef(component)) return component;
  return function ClientChild(props: P) {
    return claimChild(
      component as ChildComponent,
      site,
      (props ?? {}) as Record<string, unknown>,
    ) as never;
  };
}

export interface ChildMigrationPlan {
  readonly moves: readonly { readonly from: string; readonly to: string }[];
  readonly disposed: readonly string[];
  /** Non-empty => the caller MUST refuse before flush, exactly as for host occupancy. */
  readonly refusals: readonly [];
  /**
   * Two live child owners renamed onto one key, or a rename onto a key that is live and is neither
   * renamed away nor disposed by this same plan. Non-empty => the caller MUST refuse before flush,
   * and {@link applyChildMigration} installs nothing.
   */
  readonly collisions: readonly { readonly from: string; readonly to: string }[];
}

function allEntries(book: ChildBook): ChildEntry[] {
  return [...book.live.values(), ...book.held.values()];
}

function tableOf(book: ChildBook, name: "live" | "held"): Map<string, ChildEntry> {
  return name === "live" ? book.live : book.held;
}

/** Lift a remint off `key` so last-good restore can occupy it. Put the predecessor's node back. */
function displaceEntry(book: ChildBook, key: string, keep: ChildEntry | undefined): void {
  const occupant = book.live.get(key) ?? book.held.get(key);
  if (occupant === undefined || occupant === keep) return;
  book.live.delete(key);
  book.held.delete(key);
  const rendered = occupant.rendered;
  const parent = rendered instanceof Node ? rendered.parentNode : null;
  const before = rendered instanceof Node ? rendered.nextSibling : null;
  disposeEntry(occupant);
  if (
    keep !== undefined &&
    parent !== null &&
    keep.rendered instanceof Node &&
    keep.rendered.parentNode !== parent
  ) {
    parent.insertBefore(keep.rendered, before);
  }
}

function restoreParkedEntries(
  book: ChildBook,
  parked: ReadonlyArray<{ key: string; entry: ChildEntry; table: "live" | "held" }>,
): void {
  exhaustSteps(
    parked.map((row) => () => {
      try {
        displaceEntry(book, row.key, row.entry);
      } finally {
        tableOf(book, row.table).set(row.key, row.entry);
      }
    }),
  );
}

function disposeParkedEntries(parked: ReadonlyArray<{ entry: ChildEntry }>): void {
  exhaustSteps(parked.map((row) => () => disposeEntry(row.entry)));
}

type RetirementBind = {
  readonly token: object;
  readonly journal: MigrationJournal;
};

const retirementBinds = new WeakMap<ChildBook, RetirementBind[]>();

/**
 * Bind this owner's child-retirement park/restore to `journal` for a synchronous
 * tombstone window. Returns a disposer that removes only this bind, so an
 * overlapping patch cannot steal or delete another patch's journal. Innermost
 * live bind receives parks. Tombstone application then parks instead of
 * disposing, so a later reveal failure can restore original identity.
 */
export function bindChildRetirementJournal(journal: MigrationJournal, owner?: object): () => void {
  const book = bookOf(owner);
  if (book === undefined) return () => undefined;
  let stack = retirementBinds.get(book);
  if (stack === undefined) {
    stack = [];
    retirementBinds.set(book, stack);
  }
  const token = {};
  stack.push({ token, journal });
  return () => {
    const current = retirementBinds.get(book);
    if (current === undefined) return;
    const index = current.findIndex((bind) => bind.token === token);
    if (index === -1) return;
    current.splice(index, 1);
    if (current.length === 0) retirementBinds.delete(book);
  };
}

function boundRetirementJournal(book: ChildBook): MigrationJournal | undefined {
  return retirementBinds.get(book)?.at(-1)?.journal;
}

/**
 * Decide what happens to every child owner under this roster. Decide only - nothing moves.
 *
 * The decision is `planSiteMigration`'s, not a second implementation of it: each entry is offered
 * as one synthetic occupancy key `` `${decl}#${siteId}@${chain}` ``, so disposal-prefix matching,
 * ambiguity precedence and longest-match renaming are the operations site migration already proves.
 * Only the new chain array is taken from `rewriteChain`, which is what `planSiteMigration` used to
 * build the moved key in the first place. Synthetic keys omit the root, so each root instance is
 * planned on its own: two roots' entries at one chain text are two occupants, not one. Only roots
 * the rows are anchored at are planned (`MigrationRows`).
 */
export function planChildMigration(
  applicationPlan: MigrationRows,
  owner?: object,
): ChildMigrationPlan {
  const book = bookOf(owner);
  if (book === undefined) return { moves: [], disposed: [], refusals: [], collisions: [] };
  const entries = allEntries(book);
  if (entries.length === 0) return { moves: [], disposed: [], refusals: [], collisions: [] };
  const byRoot = new Map<string, Map<SiteOccupancyKey, ChildEntry>>();
  const anchors = migrationAnchors(applicationPlan);
  for (const entry of entries) {
    if (!inMigrationDomain(entry.rootDeclaration, anchors)) continue;
    let byKey = byRoot.get(entry.rootKey);
    if (byKey === undefined) byRoot.set(entry.rootKey, (byKey = new Map()));
    byKey.set(siteOccupancyKey(entry.decl, entry.siteId, entry.chain), entry);
  }
  const moves: { from: string; to: string }[] = [];
  const disposed: string[] = [];
  for (const [rootKey, byKey] of byRoot) {
    const plan = planSiteMigration(applicationPlan, byKey.keys());
    for (const move of plan.moves) {
      const entry = byKey.get(move.from);
      if (entry === undefined) continue;
      const next = rewriteChain(entry.chain, applicationPlan);
      if (next === undefined) continue;
      moves.push({ from: entry.key, to: rootKey + next.join("/") });
    }
    for (const key of plan.disposed) {
      const entry = byKey.get(key);
      if (entry !== undefined) disposed.push(entry.key);
    }
  }
  // A convergent rename is the same defect class the `<For>` number/string key collision was: a
  // plan that reports a problem and an apply that installs anyway. Two entries rewritten onto one
  // key would have the second `set` silently overwrite the first, and the overwritten owner's
  // subtree — its nested hosts and children — is gone with no diagnostic. A target that is live and is
  // NEITHER moving away NOR disposed by this same plan is the same overwrite one step removed.
  //
  // The disposal exclusion is not a softening: `applyChildMigration` disposes before it moves, so
  // a target this plan disposes really is free by the time the rename lands. `planHostMigration`
  // uses the same going-away set (disposed plus sources).
  const goingAway = new Set<string>([...moves.map((move) => move.from), ...disposed]);
  const targets = new Map<string, string[]>();
  for (const move of moves) targets.set(move.to, [...(targets.get(move.to) ?? []), move.from]);
  const collisions: { from: string; to: string }[] = [];
  for (const [to, sources] of targets) {
    const occupied = (book.live.has(to) || book.held.has(to)) && !goingAway.has(to);
    if (sources.length === 1 && !occupied) continue;
    for (const from of sources) collisions.push({ from, to });
  }
  collisions.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));

  return {
    moves: Object.freeze(moves.map((move) => Object.freeze({ ...move }))),
    disposed: Object.freeze(disposed),
    refusals: Object.freeze([]),
    collisions: Object.freeze(collisions.map((row) => Object.freeze({ ...row }))),
  };
}

/**
 * Install a plan. Disposals are parked (lifted out without `disposeEntry`) before a two-pass
 * re-key, so a legal `dispose s1` + `rename s2 -> s1` cannot overwrite or leak the occupant.
 *
 * A plan carrying a refusal or a collision installs NOTHING and returns `false`, exactly as
 * `applyHostMigration` does. The caller is expected to have refused before flush - but "the caller
 * must check" written in a comment is not a guard, and applying such a plan migrates exactly the
 * state-losing subtree the refusal exists for, or overwrites one live owner with another.
 *
 * With a journal, parked entries dispose only at commit; rollback restores them and inverts only
 * applied moves. Without a journal this function commits disposals itself after the moves land.
 * Parked dispose, parked restore, and lift invert each exhaust every entry in plan order before
 * throwing the first cleanup error, so a later child is not left live or unindexed.
 *
 * Returns whether the plan was applied.
 */
export function applyChildMigration(
  plan: ChildMigrationPlan,
  journal?: MigrationJournal,
  owner?: object,
): boolean {
  if (plan.refusals.length !== 0 || plan.collisions.length !== 0) return false;
  const book = bookOf(owner);
  if (book === undefined) {
    return plan.disposed.length === 0 && plan.moves.length === 0;
  }

  const parked: Array<{ key: string; entry: ChildEntry; table: "live" | "held" }> = [];
  for (const key of plan.disposed) {
    const inLive = book.live.get(key);
    if (inLive !== undefined) {
      book.live.delete(key);
      parked.push({ key, entry: inLive, table: "live" });
      continue;
    }
    const inHeld = book.held.get(key);
    if (inHeld !== undefined) {
      book.held.delete(key);
      parked.push({ key, entry: inHeld, table: "held" });
    }
  }

  const lifted: Array<{
    entry: ChildEntry;
    fromKey: string;
    to: string;
    table: "live" | "held";
    prevChain: readonly string[];
    prevSite: SiteId;
  }> = [];

  const restoreOneLift = (row: (typeof lifted)[number]): void => {
    const dest = tableOf(book, row.table);
    if (dest.get(row.to) === row.entry) dest.delete(row.to);
    if (book.live.get(row.to) === row.entry) book.live.delete(row.to);
    if (book.held.get(row.to) === row.entry) book.held.delete(row.to);
    row.entry.chain = row.prevChain;
    row.entry.key = row.fromKey;
    row.entry.siteId = row.prevSite;
    try {
      displaceEntry(book, row.fromKey, row.entry);
    } finally {
      dest.set(row.fromKey, row.entry);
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
    restoreParkedEntries(book, parked);
  };
  const disposeParked = (): void => {
    disposeParkedEntries(parked);
  };
  const restoreApplied = (): void => {
    exhaustSteps([restoreLifts, restoreParked]);
  };

  try {
    for (const move of plan.moves) {
      if (move.from === move.to) continue;
      const inLive = book.live.get(move.from);
      if (inLive !== undefined) {
        book.live.delete(move.from);
        lifted.push({
          entry: inLive,
          fromKey: inLive.key,
          to: move.to,
          table: "live",
          prevChain: inLive.chain,
          prevSite: inLive.siteId,
        });
        continue;
      }
      const inHeld = book.held.get(move.from);
      if (inHeld !== undefined) {
        book.held.delete(move.from);
        lifted.push({
          entry: inHeld,
          fromKey: inHeld.key,
          to: move.to,
          table: "held",
          prevChain: inHeld.chain,
          prevSite: inHeld.siteId,
        });
      }
    }
    for (const row of lifted) {
      if (book.live.has(row.to) || book.held.has(row.to)) {
        restoreApplied();
        return false;
      }
      const text = row.to.slice(row.entry.rootKey.length);
      const chain = chainInRootOf(text.length === 0 ? [] : text.split("/"), row.prevChain);
      row.entry.chain = chain;
      row.entry.key = row.to;
      row.entry.siteId = siteIdOf(chain);
      tableOf(book, row.table).set(row.to, row.entry);
    }
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    restoreApplied();
    throw error;
  }

  if (journal !== undefined) {
    if (parked.length !== 0) journal.park(restoreParked, disposeParked);
    for (const row of lifted) {
      journal.move(() => restoreOneLift(row));
    }
  } else {
    disposeParked();
  }
  return true;
}

/**
 * Dispose every child owner a removed declaration wrote. Called with the tombstone because a
 * removed declaration will not run again, so nothing it wrote is waiting for a re-run and leaving
 * it held would both retain the instance and let a later re-add resurrect it.
 *
 * With a journal — explicit or bound by {@link bindChildRetirementJournal} — entries are parked
 * without dispose so reveal rollback can restore original identity. Ordinary cleanup throws still
 * run later children; a permanent halt aborts immediately. Without a journal this commits disposal
 * itself, after collecting every matching entry.
 */
export function retireChildOwners(decl: SlotId, owner?: object, journal?: MigrationJournal): void {
  const book = bookOf(owner);
  if (book === undefined) return;
  const parked: Array<{ key: string; entry: ChildEntry; table: "live" | "held" }> = [];
  for (const [key, entry] of [...book.live]) {
    if (entry.decl !== decl) continue;
    parked.push({ key, entry, table: "live" });
  }
  for (const [key, entry] of [...book.held]) {
    if (entry.decl !== decl) continue;
    parked.push({ key, entry, table: "held" });
  }
  if (parked.length === 0) return;

  const active = journal ?? boundRetirementJournal(book);
  if (active !== undefined) {
    for (const row of parked) tableOf(book, row.table).delete(row.key);
    active.park(
      () => restoreParkedEntries(book, parked),
      () => disposeParkedEntries(parked),
    );
    return;
  }

  exhaustSteps(
    parked.map((row) => () => {
      try {
        disposeEntry(row.entry);
      } finally {
        tableOf(book, row.table).delete(row.key);
      }
    }),
  );
}

/**
 * Dispose every child whose owner died and whose successor body did not claim it back.
 *
 * Call this after a SUCCESSFUL reveal flush, never after a failed patch: a rollback must retain
 * the last-good child, and the retained hold is exactly what lets a retry that lands the same
 * binding at the same site reclaim the same instance instead of building a second one.
 *
 * Held keys are disposed in sorted order. An early throwing cleanup still runs later entries;
 * bookkeeping is cleared before the first error is rethrown so a retry cannot resurrect them.
 */
export function sweepChildOwners(owner?: object): readonly string[] {
  const book = bookOf(owner);
  if (book === undefined) return [];
  const held = [...book.held.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const swept = held.map(([key]) => key);
  const released = [...book.released];
  book.released.clear();
  let firstError: unknown;
  try {
    exhaustSteps([
      ...held.map(
        ([, entry]) =>
          () =>
            disposeEntry(entry),
      ),
      ...released,
    ]);
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    firstError = error;
  }
  // Only what was swept: a hold made by one of these disposals is not disposed here.
  for (const [key, entry] of held) if (book.held.get(key) === entry) book.held.delete(key);
  if (firstError !== undefined) throw firstError;
  return swept;
}

/**
 * Every live and held chain, as text within its root instance. For diagnosis and tests: two roots
 * may list the same text.
 */
export function childOwnerKeys(owner?: object): {
  readonly live: readonly string[];
  readonly held: readonly string[];
} {
  const book = bookOf(owner);
  if (book === undefined) return { live: [], held: [] };
  const text = (entry: ChildEntry): string => entry.key.slice(entry.rootKey.length);
  return { live: [...book.live.values()].map(text), held: [...book.held.values()].map(text) };
}

/** Drop every child owner of every live store. Test/afterEach helper. */
export function resetChildOwners(): void {
  for (const owner of [...liveOwners]) releaseChildOwners(owner);
  renderingFrames.length = 0;
}
