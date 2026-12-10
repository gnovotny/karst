// Runtime signal correspondence: the live-origin
// index behind `_$origin`, and the three client-side plan refusals. Private to the client image;
// nothing here is serialized.
import { getOwner, onCleanup } from "solid-js";

import type { RuntimeSignalPlanV1, SiteId, SiteTable, SlotId } from "@karst/atlas";

import { chainRootDeclaration, chainRootKey, currentChain, resolvedChain } from "./chain";
import { ClientExecutionError } from "./faults";

function rootOf(chain: readonly string[]): {
  readonly rootKey: string;
  readonly rootDeclaration?: SlotId;
} {
  const rootDeclaration = chainRootDeclaration(chain);
  const rootKey = chainRootKey(chain);
  return rootDeclaration === undefined ? { rootKey } : { rootKey, rootDeclaration };
}

/**
 * One live chain link with the site record that built it.
 *
 * The chain text carries a bare site id, and site ids repeat across the declarations of one
 * module (`App/s3`, `Panel/s3`), so the text alone cannot select a `RuntimeSignalPlanV1.links`
 * row. `record` is null when no record was kept for the link; the matcher then treats every
 * same-id, same-kind row as one group.
 */
export interface ResolvedChainLink {
  /** The live link: site id, `show:<site>:t|f`, `<site>[key]` or `<site>#n`. */
  readonly text: string;
  readonly record: { readonly declarationSlot: SlotId; readonly site: SiteId } | null;
}

/** One `_$origin` call that is live right now. */
export interface LiveSignalOrigin {
  /**
   * The AUTHORING declaration slot: the one the compiler wrote into the emitted call, which is the
   * same `declarationSlot` the plan's origin row carries. NOT the slot whose body happens to be
   * executing — a creation authored in `App` may run inside `Panel`'s body, and `Panel` has an
   * `o0` of its own.
   */
  readonly declarationSlot: SlotId;
  /** The image-local `_$origin` token. Equal across images for an unchanged declaration. */
  readonly originId: string;
  readonly chain: readonly ResolvedChainLink[];
  /**
   * The key of the root instance `chain` is within (`chain.ts` "Root instances"); empty for an
   * unrooted chain. The chain text is relative to that root, so a value joins only a target in the
   * same root: a bare mount re-created in a patch is a fresh root and its origins reset.
   */
  readonly rootKey: string;
  /**
   * The declaration whose bare mount started `chain`'s root; absent for an unrooted chain. Plan
   * translations apply only in roots the plan is anchored at.
   */
  readonly rootDeclaration?: SlotId;
  readonly kind: "signal" | "store";
  /** A signal accessor or a closure returning the store proxy. Read only under `untrack`. */
  readonly read: () => unknown;
}

/** `(declarationSlot, originId, chain text)`: the key that separates live instances. */
export function liveOriginKey(
  declarationSlot: SlotId,
  originId: string,
  chainText: readonly string[],
): string {
  return `${declarationSlot}\u0000${originId}\u0000${chainText.join("/")}`;
}

// ---------------------------------------------------------------------------
// The live-origin index (the registration half).
// ---------------------------------------------------------------------------

/**
 * Every live origin, by key. A key holds a SET, not one entry: duplicated children produce
 * identical chains, so `(slot, token, chain)` does not separate them and a
 * map to a single accessor would silently drop one of two live signals.
 */
export type LiveSignalOriginIndex = ReadonlyMap<string, ReadonlySet<LiveSignalOrigin>>;

/**
 * The seam the installer sets for the length of one install attempt: it decides, and seeds, BEFORE the
 * pair is returned. It never sees the pair and cannot change what the port returns — the port
 * always hands back the pair Solid created — so a decision can never substitute a signal. The
 * only thing it can reach is `origin.read`, which is that pair's own accessor.
 */
export type SignalOriginAttempt = (origin: LiveSignalOrigin) => void;

interface LiveOriginState {
  readonly byKey: Map<string, Set<LiveSignalOrigin>>;
  attempt: SignalOriginAttempt | null;
}

export type SignalOriginPort = <P>(declarationSlot: SlotId, originId: string, pair: P) => P;

/**
 * Keyed by the port function, the way `registryForStore` keys by `_$ref`: `PatchTransaction.view`
 * spreads the store, and the spread carries the same function reference while
 * the store object itself is a different object.
 */
const statesByPort = new WeakMap<SignalOriginPort, LiveOriginState>();

/**
 * The one store-level `_$origin` port (one port serves every image, because emission is
 * head-independent: source alone decides the wrap).
 *
 * It registers, and returns the identical pair on every path. It does not read the signal, does
 * not subscribe, and adds no owner or root: the only thing it costs a stock body is one map entry
 * and one `onCleanup` on the owner that already exists.
 *
 * THE SLOT COMES FROM THE CALL, NEVER FROM THE STACK. The token `oN` is an ordinal local to the
 * declaration whose source the compiler was tagging, and the plan row it must select is keyed by
 * that same declaration. The declaration whose BODY is on the stack is a different question: a
 * `createSignal` authored inside a children expression in `App` first runs when `Panel` reads
 * `props.children`, and `Panel` has an `o0` of its own. Reading the executing slot here would file
 * `App`'s creation under `(Panel, o0)` and decide it against `Panel`'s row — wrong plan row, wrong
 * fingerprint, wrong `transferable`, and `Panel`'s own creation reported as a single-shot
 * contradiction afterwards. So the slot is the argument the compiler wrote, and there is no
 * fallback to the executing slot anywhere: a fallback is exactly that defect.
 */
export function createSignalOriginPort(): SignalOriginPort {
  const state: LiveOriginState = { byKey: new Map(), attempt: null };
  const port: SignalOriginPort = <P>(declarationSlot: SlotId, originId: string, pair: P): P => {
    // Every emitted call carries a non-empty slot literal. Anything else did not come from this
    // compiler, so there is no plan row to address and nothing is registered — the same rule as
    // the non-array pair below.
    if (typeof declarationSlot !== "string" || declarationSlot.length === 0) return pair;
    // The emitted form wraps Solid's pair unchanged. Its first member is a signal accessor or a
    // store proxy; its second is the setter. Anything else has no state this port can address.
    if (
      !Array.isArray(pair) ||
      typeof pair[1] !== "function" ||
      (typeof pair[0] !== "function" && (pair[0] === null || typeof pair[0] !== "object"))
    )
      return pair;
    // `runWithOwner(null, () => createSignal(x))` is valid Solid. With no owner there is no chain
    // to read (`currentChain` throws) and no cleanup to remove the entry, so nothing registers.
    if (getOwner() === null) return pair;
    const chainText = currentChain();
    const created = pair[0];
    const kind = typeof created === "function" ? "signal" : "store";
    const origin: LiveSignalOrigin = Object.freeze({
      declarationSlot,
      originId,
      chain: resolvedChain(chainText),
      ...rootOf(chainText),
      kind,
      read: kind === "signal" ? (created as () => unknown) : () => created,
    });
    // Decide first, register second — the measured order.
    state.attempt?.(origin);
    const key = liveOriginKey(declarationSlot, originId, chainText);
    let live = state.byKey.get(key);
    if (live === undefined) state.byKey.set(key, (live = new Set()));
    live.add(origin);
    const registered = live;
    onCleanup(() => {
      registered.delete(origin);
      if (registered.size === 0 && state.byKey.get(key) === registered) state.byKey.delete(key);
    });
    return pair;
  };
  statesByPort.set(port, state);
  return port;
}

function stateOf(store: { readonly _$origin: SignalOriginPort }): LiveOriginState {
  const state = statesByPort.get(store._$origin);
  if (state === undefined) {
    throw new Error("liveSignalOrigins: ClientExecutionContext has no bound origin port");
  }
  return state;
}

/** Every `_$origin` call this store has live right now. */
export function liveSignalOrigins(store: {
  readonly _$origin: SignalOriginPort;
}): LiveSignalOriginIndex {
  return stateOf(store).byKey;
}

/** Install or clear the installer's per-attempt decision. */
export function setSignalOriginAttempt(
  store: { readonly _$origin: SignalOriginPort },
  attempt: SignalOriginAttempt | null,
): void {
  stateOf(store).attempt = attempt;
}

/** Drop the index with its store. Called from `dispose`, beside the registry and the site book. */
export function clearSignalOrigins(store: { readonly _$origin: SignalOriginPort }): void {
  const state = stateOf(store);
  state.byKey.clear();
  state.attempt = null;
}

// ---------------------------------------------------------------------------
// Plan validation.
// ---------------------------------------------------------------------------

const KST_SIGNAL_INSTALLATION_INCONSISTENT = "KST_SIGNAL_INSTALLATION_INCONSISTENT";

/**
 * A `KST_SIGNAL_INSTALLATION_INCONSISTENT` contradiction in Karst's own authority or proof.
 *
 * The two preparation kinds refuse before any mutation, predecessor untouched. `endpoint-binding`
 * is the one kind raised during the reveal (a refused seed); the frozen row's disposition
 * for it is halt, which is the landed transaction's ordinary successor-failure path.
 */
export function signalInstallationContradiction(
  kind: "origin-inventory" | "key-plan" | "endpoint-binding",
  detail: string,
): ClientExecutionError {
  return new ClientExecutionError(KST_SIGNAL_INSTALLATION_INCONSISTENT, detail, "system", { kind });
}

const contradiction = signalInstallationContradiction;

export interface RuntimeSignalPlanValidation {
  readonly plan: RuntimeSignalPlanV1;
  /**
   * The plan published with the currently installed image, or undefined when none is installed.
   * It is the only inventory a `preserved` reference may name.
   */
  readonly installedPlan?: RuntimeSignalPlanV1 | undefined;
  /** Every declaration slot of the image being installed, with its `_$sites` table. */
  readonly siteTables: ReadonlyMap<SlotId, SiteTable>;
}

const inventoryKey = (declarationSlot: SlotId, originId: string): string =>
  `${declarationSlot}\u0000${originId}`;

/**
 * The three client-side plan refusals, in canonical plan order.
 *
 * Pure: it reads the plan and the image's site tables and returns refusals. It never mutates,
 * publishes or throws, so a caller that refuses leaves the predecessor exactly as it was.
 *
 * It deliberately does NOT restate `validatePatchManifest`, which already binds the plan's
 * `sourceTarget`, `imageId` and `predecessorImageId` to the manifest's.
 */
export function validateRuntimeSignalPlan(
  input: RuntimeSignalPlanValidation,
): readonly ClientExecutionError[] {
  const refusals: ClientExecutionError[] = [];
  const installed = new Set<string>();
  for (const row of input.installedPlan?.origins ?? []) {
    installed.add(inventoryKey(row.declarationSlot, row.originId));
  }

  const seen = new Set<string>();
  for (const origin of input.plan.origins) {
    const key = inventoryKey(origin.declarationSlot, origin.originId);
    if (seen.has(key)) {
      refusals.push(
        contradiction(
          "origin-inventory",
          `runtime signal plan lists origin ${origin.originId} of ${origin.declarationSlot} twice`,
        ),
      );
    }
    seen.add(key);
    // Every `preserved` reference is checked, cold plan included. The codec already refuses a
    // `preserved` origin on a cold plan (`runtime-signal-plan.ts` `ownPredecessor`) and a duplicate
    // above, so both are second guards for a plan that never passed it; preparation names them anyway.
    // With no installed plan the inventory is empty and every claim refuses, which is the honest
    // answer to "preserved from what?".
    if (origin.predecessor.kind !== "preserved") continue;
    const reference = inventoryKey(origin.predecessor.declarationSlot, origin.predecessor.originId);
    if (!installed.has(reference)) {
      refusals.push(
        contradiction(
          "origin-inventory",
          `runtime signal plan preserves origin ${origin.predecessor.originId} of ` +
            `${origin.predecessor.declarationSlot}, which the installed plan does not list`,
        ),
      );
    }
  }

  for (const link of input.plan.links) {
    const table = input.siteTables.get(link.declarationSlot);
    if (table !== undefined && Object.prototype.hasOwnProperty.call(table, link.site)) continue;
    refusals.push(
      contradiction(
        "key-plan",
        `runtime signal plan links site ${link.site} of ${link.declarationSlot}, which that ` +
          "declaration's site table does not hold",
      ),
    );
  }

  return Object.freeze(refusals);
}
