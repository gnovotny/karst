/** The forwarding boundary a retained child's detached root hands to everything it owns. */

/**
 * The Solid exports the boundary-key probe calls. ESM image code passes its own `solid-js`;
 * an interpreted library instance passes the served library's copy (`shared-client-adapter.ts`),
 * whose key is a different symbol.
 */
export interface BoundaryRuntime {
  readonly createRoot: <T>(init: (dispose: () => void) => T) => T;
  readonly createErrorBoundary: (
    fn: () => unknown,
    fallback: (error: () => unknown, reset: () => void) => unknown,
  ) => unknown;
  readonly getOwner: () => object | null;
  readonly runWithOwner: <T>(owner: never, fn: () => T) => T;
}

/** The owner field a boundary lives in (`@karst/solid-kernel` `Owner._context`). */
export interface ContextOwner {
  _context: Record<PropertyKey, unknown>;
}

/** The fields of a kernel `Boundary` (`signals/src/boundaries.ts`) Karst reads. */
export interface KernelBoundary {
  readonly _type: number;
  readonly _parent: KernelBoundary | null;
  readonly _fallback?: boolean;
  readonly _owner?: { readonly _config: number; readonly _flags?: number };
  /** The readers it caught or forwards, each mapped to what it waits on. */
  readonly _readers?: ReadonlyMap<object, object>;
  /** Set once a disposed `<Errored>` may hold runs of content that outlives it (BUGS #1610). */
  readonly _reclaimed?: () => void;
}

/** Kernel flags (`solid-kernel` `core/constants.ts`); every runtime copy shares them. */
const REACTIVE_ZOMBIE = 1 << 5;
const REACTIVE_DISPOSED = 1 << 6;
/** `Boundary._type` of an `<Errored>` boundary, and a node's `_statusFlags` bit. */
const STATUS_ERROR = 1 << 1;
const flagsOf = (owner: object): number => (owner as { readonly _flags?: number })._flags ?? 0;

/**
 * Whether `owner` sits in a parked frame: a re-run that has not committed parked it (zombie), and
 * it is not disposed yet. It still reacts and its DOM may still be on screen.
 */
export function isParked(owner: object): boolean {
  return (flagsOf(owner) & (REACTIVE_ZOMBIE | REACTIVE_DISPOSED)) === REACTIVE_ZOMBIE;
}

/** One claim's forwarding state; see {@link ClaimantBoundary.state}. */
export interface ClaimantState {
  readonly claimant: object | null;
  readonly target: KernelBoundary | null;
  readonly shown: { readonly claimant: object; readonly target: KernelBoundary | null } | null;
}

const keys = new WeakMap<object, symbol>();

/**
 * The kernel's module-private `BOUNDARY` context key for `runtime`.
 *
 * Every owner names its nearest boundary as `_context[BOUNDARY]`, and the kernel does not export
 * the symbol (its production description is `""`). The probe builds one real error boundary under
 * a detached throwaway root and takes the one symbol key of its content's context whose value is a
 * boundary owned by exactly that content's owner (`Boundary._owner`). Identity, not shape: no
 * context value but the boundary itself points back at the owner the kernel just created. Once
 * per runtime; the root is disposed before the probe returns.
 */
export function boundaryKey(runtime: BoundaryRuntime): symbol {
  const known = keys.get(runtime.createErrorBoundary);
  if (known !== undefined) return known;
  const found: symbol[] = [];
  runtime.runWithOwner(null as never, () =>
    runtime.createRoot((dispose) => {
      try {
        runtime.createErrorBoundary(
          () => {
            const content = runtime.getOwner() as
              | (ContextOwner & { readonly _parent: object | null })
              | null;
            if (content === null) return;
            for (const key of Object.getOwnPropertySymbols(content._context)) {
              const value = content._context[key] as
                | { readonly _owner?: unknown }
                | null
                | undefined;
              if (typeof value === "object" && value !== null && value._owner === content._parent)
                found.push(key);
            }
          },
          () => undefined,
        );
      } finally {
        dispose();
      }
    }),
  );
  if (found.length !== 1) {
    throw new Error(
      `Solid boundary key probe found ${found.length} candidates; the kernel boundary layout changed`,
    );
  }
  keys.set(runtime.createErrorBoundary, found[0]!);
  return found[0]!;
}

/** The boundary `owner` reports to, or null outside every boundary. */
export function boundaryOf(key: symbol, owner: ContextOwner): KernelBoundary | null {
  return (owner._context[key] as KernelBoundary | undefined) ?? null;
}

/**
 * The boundary a detached root hands to everything it owns, forwarding to the CURRENT claimant's
 * boundary. Used by ESM re-claim (`image/child-owner.ts`, `image/native-list.ts`) and interpreted
 * library instances (`shared-client-adapter.ts`).
 *
 * Every owner reads its boundary from `_context`, and every provider and boundary below the root
 * spread-copies that record when it is created. A retained child whose root named its first
 * claimant's boundary directly keeps reporting to that boundary after it is gone: a keyed `<Show>`
 * retry builds a new `<Loading>` and reclaims the child, whose pending reads then reach the dead
 * boundary instead of the live one, and whose effects are held behind a dead fallback. Every copy
 * below the root captures this object instead, so `retarget` repoints the whole subtree at once.
 *
 * The kernel walks it like any boundary (`catchStatus`, `hiddenBy`, DEV `reportOutsideHold`):
 * `_type` 0 matches no status, so nothing is caught or recorded here; `_readers` stays empty
 * (a cleared status deletes from it); `_fallback` is false, so it hides nothing; `_parent` is the
 * claimant's boundary. A boundary created below the root takes it as its `_parent`.
 *
 * WHILE THE PREVIOUS FRAME IS SHOWN. A reclaim retargets at once, also in a pass that is held
 * while the previous claim's frame stays on screen (its owners are parked zombies until the pass
 * commits and disposes them). Stock has two instances there: the parked one, still updating on
 * screen, and the successor's, under the successor's boundaries. The retained instance is both.
 * `_parent` is the successor's chain, so its errors and pending reads go where the successor
 * instance's go (the previous chain would send errors to a parked `<Errored>`, lost at the commit,
 * and let the child's pending reads hold the frame). `_display` is the previous claim's boundary:
 * the kernel's `heldRun` (fork row in `solid-kernel/README.md`) walks it when deciding whether a
 * run is behind a fallback, so a fresh successor `<Loading>` showing its fallback does not park
 * the render updates of a child that is on screen in the previous frame.
 *
 * `_display` is set only when the child is on screen there: no fallback between the previous
 * claimant's boundary and the boundaries both claims share (a failed first load shows the old
 * `<Errored>` fallback, and then the successor's chain applies throughout). Zombie boundaries never
 * redraw, so that state is fixed for the park and is decided once, at the retarget. It ends when
 * the previous claimant is disposed. A successor claim superseded before the pass commits hands
 * the child back to the parked claim (`state`/`restore`; `image/child-owner.ts` `registerRelease`).
 */
export class ClaimantBoundary {
  readonly _type = 0;
  readonly _readers: ReadonlyMap<never, never> = new Map<never, never>();
  readonly _fallback = false;
  readonly _reveal = null;
  readonly #key: symbol;
  #claimant: object | null;
  #target: KernelBoundary | null;
  /** The previous claim while its parked frame shows the child; see the class doc. */
  #shown: ClaimantState["shown"] = null;

  constructor(key: symbol, claimant: ContextOwner | null) {
    this.#key = key;
    this.#claimant = claimant;
    this.#target = claimant === null ? null : boundaryOf(key, claimant);
  }

  get _parent(): KernelBoundary | null {
    return this.#target;
  }

  /** The chain the child is on screen through, when it differs from `_parent`; see the class doc. */
  get _display(): KernelBoundary | null | undefined {
    const shown = this.#shown;
    if (shown === null) return undefined;
    if (flagsOf(shown.claimant) & REACTIVE_DISPOSED) {
      this.#shown = null;
      return undefined;
    }
    return shown.target;
  }

  /**
   * Whether a node below `root` is errored with an error a disposed `<Errored>` on this chain
   * caught. A held child (its claimant disposed, no successor claim yet) reports to boundaries
   * that are gone: an error it raises then is recorded there and shown nowhere, and nothing
   * delivers it again when a later claim retargets the chain. The caller builds a new instance
   * instead of reclaiming this one.
   */
  lostError(root: object): boolean {
    for (
      let b = this.#target;
      b !== null && b._owner !== undefined && flagsOf(b._owner) & REACTIVE_DISPOSED;
      b = b._parent
    ) {
      if (!(b._type & STATUS_ERROR) || b._readers === undefined) continue;
      for (const reader of b._readers.keys()) {
        if (!(((reader as { readonly _statusFlags?: number })._statusFlags ?? 0) & STATUS_ERROR))
          continue;
        if (flagsOf(reader) & REACTIVE_DISPOSED) continue;
        let owner: object | null | undefined = reader;
        while (owner != null && owner !== root)
          owner = (owner as { readonly _parent?: object | null })._parent;
        if (owner === root) return true;
      }
    }
    return false;
  }

  /** The current claim's state, for {@link restore}. */
  state(): ClaimantState {
    return { claimant: this.#claimant, target: this.#target, shown: this.#shown };
  }

  /**
   * Reinstate a claim's state that a later `retarget` replaced: the later claim was superseded
   * while the earlier claimant's parked frame still shows the child (`image/child-owner.ts`
   * `registerRelease`).
   */
  restore(state: ClaimantState): void {
    this.#claimant = state.claimant;
    this.#target = state.target;
    this.#shown = state.shown;
  }

  /** `context` naming this boundary: the record a detached root takes from its claimant. */
  context(context: Record<PropertyKey, unknown>): Record<PropertyKey, unknown> {
    return { ...context, [this.#key]: this };
  }

  /**
   * Report to `claimant`'s boundary from now on; while the previous claim's parked frame shows the
   * child, display through that claim's boundary (see the class doc). A null claimant keeps the
   * current target.
   */
  retarget(claimant: ContextOwner | null): void {
    if (claimant === null) return;
    const target = boundaryOf(this.#key, claimant);
    if (target === (this as unknown)) return;
    // The claim on screen: a shown one while it lasts, else the latest.
    const shown = this._display === undefined ? null : this.#shown;
    const previous = shown ?? { claimant: this.#claimant, target: this.#target };
    const left = this.#target;
    this.#claimant = claimant;
    this.#target = target;
    this.#shown = null;
    // A disposed `<Errored>` the child reported to holds the runs it withdrew or held behind its
    // fallback: they go now that the child reports here (`releaseDisposed` in the kernel).
    for (let b = left; b != null; b = b._parent) b._reclaimed?.();
    if (previous.claimant === null || previous.target === target || !isParked(previous.claimant))
      return;
    const meet = meetOf(previous.target, target);
    for (let b = previous.target; b !== null && b !== meet; b = b._parent)
      if (b._fallback === true) return;
    this.#shown = { claimant: previous.claimant, target: previous.target };
  }
}

/** The first boundary on `b`'s chain that is also on `a`'s. */
function meetOf(a: KernelBoundary | null, b: KernelBoundary | null): KernelBoundary | null {
  const onA = new Set<KernelBoundary>();
  for (let x = a; x !== null; x = x._parent) onA.add(x);
  for (let x = b; x !== null; x = x._parent) if (onA.has(x)) return x;
  return null;
}
