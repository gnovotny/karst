/**
 * Dormant attachment runtime.
 * Emitted hooks call it only in projects with `execution.attachmentHooks` on; the hook ABI is
 * defined in `compile/attachment-hooks.ts`. Nothing here renders, interprets or activates an
 * attachment: with nothing attached it registers native owners, retains their scope accessor
 * factory and supported elements, follows document hydration completion, and lets each event
 * dispatcher fall through to its base handler.
 *
 * HYDRATION IDENTITY. Hydration keys come from owner child-id counters, so nothing here may create
 * an owner, memo, effect or root inside a component body. Registration uses only `getOwner()`,
 * the owner's chain and `onCleanup`, as the `_$origin` port does (`signal-origin.ts`).
 *
 * CONTINUITY. A native body swap disposes a host's owner and registers a new instance
 * with new scope closures. An attachment environment follows its owner across that swap by the
 * instance's continuity token (`continuity()`): a prepared reveal (`beginAttachmentReveal`) hands
 * each predecessor's token to the one successor registered at the same position, the position
 * native signal continuity keys state by: root instance, declaration slot and chain text,
 * translated forward through the reveal's renames and chain moves. When the reveal fails, the
 * restored predecessor bodies take back their own tokens by untranslated position. A position
 * that two predecessors share hands its token to nobody; two successors at one position both take it,
 * so the attachment reports the ambiguity instead of silently resetting.
 */
import { getOwner, onCleanup, type Owner } from "solid-js";
import { sharedConfig } from "solid-js/internal";
import type { ChainMoveV1, SlotId } from "@karst/atlas";

import { chainRootDeclaration, chainRootKey, currentChain } from "./chain";
import { documentHydrationPending } from "./document-hydration";
import { translateSourceChain } from "./signal-continuity";
import {
  inMigrationDomain,
  migrationAnchorsOf,
  type MigrationRowsForTranslation,
} from "./site-migration";

/**
 * One live element of a supported position. `owner` is the native owner that created it: the
 * host's own owner, or a descendant one (a `Show` branch, a `children` getter, a fallback) that
 * can dispose and recreate it while the host lives. Live placement composes under `owner`.
 */
export interface RetainedAttachmentElementV1 {
  readonly slot: number;
  readonly node: Node;
  readonly owner: Owner | null;
}

/**
 * One native owner's registration for one host (component body or native row callback).
 * `e` and `h` are the emitted hook calls; live placement owns `o` and activation.
 */
export class AttachmentInstanceV1 {
  /**
   * Live elements of supported positions, in creation order. A slot can hold several at once
   * (`props.children` read twice) and loses each when its creating owner is disposed.
   */
  r: Set<RetainedAttachmentElementV1> | null = null;
  /** Handler replacements by handler slot; null while nothing is attached. */
  o: ((...args: unknown[]) => unknown)[] | null = null;
  /**
   * Per handler slot, whether the last operand the native lowering received got a dispatcher.
   * `false` (a `handleEvent` object, a runtime array, an absent handler): a replacement in that
   * slot would never run, so activation must refuse it. Undefined: the lowering never ran.
   */
  d: (boolean | undefined)[] | null = null;
  /** True once this owner's region finished hydrating (immediately for client rendering). */
  settled: boolean;
  /** The continuity token, created on first read; a reveal may hand it a predecessor's. */
  t: object | null = null;

  constructor(
    readonly slot: SlotId,
    readonly host: number,
    readonly owner: Owner | null,
    /** Accessor factory over the bindings visible at the host; reads nothing until called. */
    readonly scope: () => object,
    settled: boolean,
    private readonly retained: (
      instance: AttachmentInstanceV1,
      element: RetainedAttachmentElementV1,
    ) => void,
    /** The owner's chain at registration: its position, as native signal continuity keys it. */
    readonly chain: readonly string[] = EMPTY_CHAIN,
  ) {
    this.settled = settled;
  }

  /**
   * This owner's continuity token: equal for the instances of one owner position across native
   * body swaps a prepared reveal paired (see the header), distinct otherwise.
   */
  continuity(): object {
    return (this.t ??= {});
  }

  /** Retain `node` for element slot `slot` for the lifetime of the owner that created it. */
  e(slot: number, node: Node): void {
    const owner = getOwner();
    const element: RetainedAttachmentElementV1 = { slot, node, owner };
    const retained = (this.r ??= new Set());
    retained.add(element);
    // The host's own elements live as long as the registration; a descendant owner's go with it.
    if (owner !== null && owner !== this.owner)
      onCleanup(() => {
        retained.delete(element);
      });
    this.retained(this, element);
  }

  /** Whether handler slot `slot` dispatches; see {@link AttachmentInstanceV1.d}. */
  dispatches(slot: number): boolean | undefined {
    return this.d?.[slot];
  }

  /**
   * The handler operand for handler slot `slot`. A non-function operand (a `handleEvent` object,
   * an absent handler) stays exactly what the native lowering received, and the slot records that
   * it has no dispatcher. A function becomes a dispatcher: with no replacement in the slot it calls
   * `base` with the same receiver and arguments and returns or throws what `base` does.
   */
  h(slot: number, base: unknown): unknown {
    (this.d ??= [])[slot] = typeof base === "function";
    if (typeof base !== "function") return base;
    const instance = this;
    return function attachmentDispatch(this: unknown) {
      const replacements = instance.o;
      const replacement = replacements === null ? undefined : replacements[slot];
      // eslint-disable-next-line prefer-rest-params
      return Reflect.apply(
        replacement ?? (base as (...args: unknown[]) => unknown),
        this,
        arguments,
      );
    };
  }
}

const EMPTY_CHAIN: readonly string[] = Object.freeze([]);

export type AttachmentPort = (
  slot: SlotId,
  host: number,
  scope: () => object,
) => AttachmentInstanceV1;

/** One prepared reveal's continuity pairing; see the header's CONTINUITY. */
interface RevealPairing {
  /** `forward` while the successor runs; `unrestored` after it failed; `restored` once last-good runs again. */
  phase: "forward" | "unrestored" | "restored";
  /** Predecessor tokens by translated position (forward) and by own position (rollback); null: shared. */
  readonly forward: Map<string, object | null>;
  readonly own: Map<string, object | null>;
  /** Instances that took a predecessor token this phase. */
  readonly claimants: Set<AttachmentInstanceV1>;
}

interface AttachmentPortState {
  readonly live: Set<AttachmentInstanceV1>;
  readonly unsettled: Set<AttachmentInstanceV1>;
  /** Unsettled instances created during the document hydration (the rest wait on a Frame claim). */
  readonly awaitingDocument: Set<AttachmentInstanceV1>;
  readonly settledListeners: Set<(instances: readonly AttachmentInstanceV1[]) => void>;
  readonly retainListeners: Set<
    (instance: AttachmentInstanceV1, element: RetainedAttachmentElementV1) => void
  >;
  watched: Promise<boolean> | undefined;
  /** Instances created settled while a listener observes, announced at the next microtask. */
  created: AttachmentInstanceV1[] | undefined;
  /** The prepared reveal in progress, while an activation observes. */
  reveal: RevealPairing | undefined;
}

/** A host's native position: root instance, declaration slot, host ordinal and chain text. */
function positionOf(
  slot: SlotId,
  host: number,
  chain: readonly string[],
  root: readonly string[] = chain,
): string {
  return `${chainRootKey(root)}\u0000${slot}\u0000${String(host)}\u0000${chain.join("/")}`;
}

/** Record `token` at `position`; a second token at one position makes it shared (null). */
function index(map: Map<string, object | null>, position: string, token: object): void {
  map.set(position, map.has(position) ? null : token);
}

/**
 * A registration during a prepared reveal: claim the predecessor token at its position. Every
 * successor at one position takes it, so two of them share it and the attachment's settlement
 * sees the ambiguity (KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS) instead of a silent reset.
 */
function claim(pairing: RevealPairing, instance: AttachmentInstanceV1): void {
  if (pairing.phase === "unrestored") return;
  const position = positionOf(instance.slot, instance.host, instance.chain);
  const token = (pairing.phase === "forward" ? pairing.forward : pairing.own).get(position);
  if (token === undefined || token === null) return;
  instance.t = token;
  pairing.claimants.add(instance);
}

/** Keyed by the port function: `PatchTransaction.view` spreads the store but keeps the port. */
const statesByPort = new WeakMap<AttachmentPort, AttachmentPortState>();

function settle(state: AttachmentPortState, instances: readonly AttachmentInstanceV1[]): void {
  const settled = instances.filter((instance) => state.unsettled.delete(instance));
  for (const instance of instances) state.awaitingDocument.delete(instance);
  for (const instance of settled) instance.settled = true;
  if (settled.length === 0) return;
  for (const listener of state.settledListeners) listener(settled);
}

/** The store-level `_$attach` port. */
export function createAttachmentPort(): AttachmentPort {
  const state: AttachmentPortState = {
    live: new Set(),
    unsettled: new Set(),
    awaitingDocument: new Set(),
    settledListeners: new Set(),
    retainListeners: new Set(),
    watched: undefined,
    created: undefined,
    reveal: undefined,
  };
  // Elements a settled host creates later (a re-shown branch) are announced; the ones created
  // before settling are in `r` when the settle notification runs.
  const retained = (instance: AttachmentInstanceV1, element: RetainedAttachmentElementV1) => {
    if (!instance.settled || !state.live.has(instance)) return;
    for (const listener of state.retainListeners) listener(instance, element);
  };
  const port: AttachmentPort = (slot, host, scope) => {
    const owner = getOwner();
    const pending = documentHydrationPending();
    // A claim outside the document hydration (a Solid Frame) also sets `sharedConfig.hydrating`.
    const claiming = pending === undefined && sharedConfig.hydrating === true;
    // Without an owner there is no lifetime to release the entry, so nothing registers.
    if (owner === null)
      return new AttachmentInstanceV1(
        slot,
        host,
        owner,
        scope,
        pending === undefined && !claiming,
        retained,
      );
    const instance = new AttachmentInstanceV1(
      slot,
      host,
      owner,
      scope,
      pending === undefined && !claiming,
      retained,
      currentChain(),
    );
    state.live.add(instance);
    if (state.reveal !== undefined) claim(state.reveal, instance);
    if (instance.settled && state.settledListeners.size > 0) {
      // Created settled (client rendering, a new row after hydration) while an activation
      // observes: announced once its body returned. Nothing is queued while nobody listens.
      if (state.created === undefined) {
        const created: AttachmentInstanceV1[] = (state.created = []);
        queueMicrotask(() => {
          if (state.created === created) state.created = undefined;
          const live = created.filter((item) => state.live.has(item));
          if (live.length === 0) return;
          for (const listener of [...state.settledListeners]) listener(live);
        });
      }
      state.created.push(instance);
    }
    if (!instance.settled) {
      state.unsettled.add(instance);
      if (pending !== undefined) {
        state.awaitingDocument.add(instance);
        if (state.watched !== pending) {
          state.watched = pending;
          void pending.then((ok) => {
            if (state.watched === pending) state.watched = undefined;
            // A failed hydration rolls the tree back; its owners never settle.
            if (ok) settle(state, [...state.awaitingDocument]);
          });
        }
      } else {
        // Solid can drain end callbacks inside the claiming owner; settle outside it.
        const release = () => {
          queueMicrotask(() => settle(state, [instance]));
        };
        const onHydrationEnd = sharedConfig.onHydrationEnd;
        if (onHydrationEnd === undefined) release();
        else onHydrationEnd(release);
      }
    }
    onCleanup(() => {
      state.live.delete(instance);
      state.unsettled.delete(instance);
      state.awaitingDocument.delete(instance);
    });
    return instance;
  };
  statesByPort.set(port, state);
  return port;
}

function stateOf(store: { readonly _$attach: AttachmentPort }): AttachmentPortState {
  const state = statesByPort.get(store._$attach);
  if (state === undefined)
    throw new Error("attachment port: ClientExecutionContext has no bound attachment port");
  return state;
}

/** Every registered native owner instance this store has live right now. */
export function liveAttachmentInstances(store: {
  readonly _$attach: AttachmentPort;
}): ReadonlySet<AttachmentInstanceV1> {
  return stateOf(store).live;
}

/**
 * Observe instances whose region finished hydrating, and, while observed, instances created
 * already settled (client rendering, a row added after hydration), at the microtask after their
 * creation, once the creating body returned. Returns the unsubscribe function.
 */
export function onAttachmentInstancesSettled(
  store: { readonly _$attach: AttachmentPort },
  listener: (instances: readonly AttachmentInstanceV1[]) => void,
): () => void {
  const listeners = stateOf(store).settledListeners;
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Observe elements a settled, live host retains after it settled, with the owner that created
 * them. Returns the unsubscribe function.
 */
export function onAttachmentElementRetained(
  store: { readonly _$attach: AttachmentPort },
  listener: (instance: AttachmentInstanceV1, element: RetainedAttachmentElementV1) => void,
): () => void {
  const listeners = stateOf(store).retainListeners;
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Live placement ranges by start marker: the end marker. */
const placementRanges = new WeakMap<Node, Node>();

/**
 * Record a placement's marked range. The range sits among a native element's siblings, and its
 * nodes belong to the attachment: no native slot may take them as its own children.
 */
export function markAttachmentPlacementRange(start: Node, end: Node): void {
  placementRanges.set(start, end);
}

/**
 * `nodes` (one parent's children, in document order) without the placement ranges they contain,
 * markers included. A start marker whose end is not among them is kept.
 */
export function withoutAttachmentPlacements(nodes: readonly Node[]): Node[] {
  const kept: Node[] = [];
  for (let index = 0; index < nodes.length; index += 1) {
    const end = placementRanges.get(nodes[index]!);
    const at = end === undefined ? -1 : nodes.indexOf(end, index + 1);
    if (at === -1) kept.push(nodes[index]!);
    else index = at;
  }
  return kept;
}

/** The attempt `beginAttachmentReveal` opens; the patch loader drives it with its reveal. */
export interface AttachmentRevealAttempt {
  /** The reveal failed: successors give their tokens back; nothing is claimed until the restore. */
  rollback(): void;
  /** Every last-good body is the predecessor's again: re-run ones take their own tokens back. */
  lastGoodRestored(): void;
  close(): void;
}

const NO_ATTEMPT: AttachmentRevealAttempt = Object.freeze({
  rollback() {},
  lastGoodRestored() {},
  close() {},
});

/**
 * Open the continuity pairing of one prepared reveal, before any successor body runs. `plan`
 * and `moves` are the reveal's application plan and signal-plan chain moves, which translate a
 * predecessor's chain into the successor's spelling exactly as native signal continuity does
 * (`signal-continuity.ts` `capturedSourceOf`). With no activation observing, nothing is paired.
 */
export function beginAttachmentReveal(
  store: { readonly _$attach: AttachmentPort },
  plan: MigrationRowsForTranslation | undefined,
  moves: readonly ChainMoveV1[] | undefined,
): AttachmentRevealAttempt {
  const state = statesByPort.get(store._$attach);
  if (state === undefined || state.settledListeners.size === 0 || state.reveal !== undefined)
    return NO_ATTEMPT;
  const anchors = migrationAnchorsOf(plan);
  const pairing: RevealPairing = {
    phase: "forward",
    forward: new Map(),
    own: new Map(),
    claimants: new Set(),
  };
  for (const instance of state.live) {
    const token = instance.continuity();
    index(pairing.own, positionOf(instance.slot, instance.host, instance.chain), token);
    const chain = inMigrationDomain(chainRootDeclaration(instance.chain), anchors)
      ? translateSourceChain(instance.chain, plan?.renames ?? [], moves ?? [])
      : instance.chain;
    // A retired placement has no successor spelling: nothing continues it.
    if (chain !== null)
      index(
        pairing.forward,
        positionOf(instance.slot, instance.host, chain, instance.chain),
        token,
      );
  }
  state.reveal = pairing;
  return Object.freeze({
    rollback() {
      if (state.reveal !== pairing || pairing.phase !== "forward") return;
      pairing.phase = "unrestored";
      for (const claimant of pairing.claimants) claimant.t = null;
      pairing.claimants.clear();
    },
    lastGoodRestored() {
      if (state.reveal !== pairing || pairing.phase !== "unrestored") return;
      pairing.phase = "restored";
    },
    close() {
      if (state.reveal === pairing) state.reveal = undefined;
    },
  });
}

/** Store disposal: forget every registration. */
export function clearAttachmentInstances(store: { readonly _$attach: AttachmentPort }): void {
  const state = stateOf(store);
  state.live.clear();
  state.unsettled.clear();
  state.awaitingDocument.clear();
  state.settledListeners.clear();
  state.retainListeners.clear();
  state.watched = undefined;
  state.created = undefined;
  state.reveal = undefined;
}
