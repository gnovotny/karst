import {
  createComponent,
  createContext,
  createRoot,
  Errored,
  getOwner,
  Loading,
  Reveal,
  untrack,
  useContext,
  type Component,
} from "solid-js";
import { Portal } from "@solidjs/web";
// setContext is the owner-targeted context write at
// signals/src/core/context.ts:63. It is @internal. Importing it is not a
// fork edit. Do not re-export it from the solid-js barrel —
// setContext is not on that barrel, and adding it would be a fork change.
// The Provider form was rejected: 10 divergences (30 across three wrapper
// arms) and a mount graph of 8/63/38 against stock 8/46/24 (0 divergences).
// The lazy children() memo, not the extra root, is why. A child root plus
// setContext keeps each link off its parent owner. Deferred children and
// fallbacks capture only the frozen chain. A later read or callable invocation
// installs that chain under its then-current owner, so teardown follows the
// caller rather than a stale site owner.
// Specifier is solid-js/signals (workspace alias ./signals export) because
// that is the name Node resolves to this file. @solidjs/signals is the
// name inside the fork; from this package it is undeclared and unresolvable,
// and declaring it is forbidden.
import { NoOwnerError, setContext } from "solid-js/signals";

import { indexLink, showLink, siteLink, type SiteRecord, type SlotId } from "@karst/atlas";

import { hoistedChild, isClientSlotRef } from "./child-owner";
import { nativeFor, type NativeListOwner } from "./native-list";
import type { ForRetentionDescriptor } from "../image-shared/for-retention";
import type { ResolvedChainLink } from "./signal-origin";
import { slotOfSiteRecord } from "./sites";
import type { CompiledObservation } from "./compiled-observation";

const EMPTY: readonly string[] = Object.freeze([]);
const authoredByView = new WeakMap<object, object>();

/**
 * The site record that built each link of one frozen chain array.
 *
 * The chain's TEXT carries a bare site id, and site ids repeat across the declarations of one
 * module, so `links` rows keyed by `(declarationSlot, site)` cannot be selected from the text
 * alone. `withLink` is the sole minter of a link, and every caller holds the
 * `SiteRecord`, so the record is recorded here instead of being re-derived downstream.
 *
 * Keyed by the array, not by its text: `withLink` freezes a NEW array per link, and `withChain` /
 * `installChain` re-install that SAME array for deferred and hoisted children, so the entry
 * survives them. The list is index-aligned with the chain text — a parent with no entry
 * contributes `undefined` slots rather than a shorter list, so `resolvedChain` can never return
 * fewer links than the chain has.
 */
const recordsByChain = new WeakMap<readonly string[], readonly (SiteRecord | undefined)[]>();
const EMPTY_RECORDS: readonly (SiteRecord | undefined)[] = Object.freeze([]);

/**
 * The live chain with each link's `(declarationSlot, site)` fact, or `record: null` where there is
 * none — the empty root chain, a link minted before its `_$sites` registration, or a record whose
 * table was never registered. Never throws: an unresolved link is a group the matcher widens, not
 * a refusal.
 */
export function resolvedChain(chain: readonly string[]): readonly ResolvedChainLink[] {
  const records = recordsByChain.get(chain);
  return Object.freeze(
    chain.map((text, index) => {
      const record = records?.[index];
      const slot = record === undefined ? undefined : slotOfSiteRecord(record);
      return Object.freeze({
        text,
        record:
          record === undefined || slot === undefined
            ? null
            : Object.freeze({ declarationSlot: slot, site: record.id }),
      });
    }),
  );
}

/**
 * Root instances. A chain is identity only WITHIN the mount that started it.
 *
 * Problem: site ids are numbered per declaration (`s0`, `s1`, ...), so chain TEXT repeats across
 * root instances. A client layout and a client leaf that Router places below it each have an
 * ecosystem child at `s0`; keyed by text alone, the leaf's claim reclaimed the layout's live child
 * (no diagnostic), and two roots each with a `<Show>` at `s1` claimed one host identity (KST_SITE_IDENTITY_CORRESPONDENCE_INVALID).
 *
 * Rule: a declaration instance continues its parent's chain only when an `_$at` site placed a
 * client slot ref directly (`_$at(_$ref(X), site)`, and also `<props.comp />` when the value is a
 * slot ref). Every other mount (the outermost `_$ref`, a Router-placed route component, a `Dynamic`
 * component, an island, a component invoked through a prop) starts a ROOT: a fresh empty chain
 * array installed on its slot node. `withLink` carries the root to every chain derived from it,
 * and the host, child and list books prefix their keys with {@link chainRootKey}, so identity is
 * (root instance, chain within that root).
 *
 * The compiler emits root-anchored runtime paths only through a literal `_$ref("id")` target
 * (`site-observation.ts` `targetSlotOf`, `emit-revision-core.ts` `walkDeclaration`). A slot ref
 * reaching `_$at` any other way still continues the chain here: its placement is the site, which
 * plan rows do address (disposing or renaming the site carries the subtree), but no row names the
 * sites inside it. Plan rows apply only in roots their entry declaration started
 * (`site-migration.ts` `MigrationRows`).
 *
 * A root's key is fresh per mount (a counter), never its position. A position (enclosing chain,
 * declaration, occurrence) is not a correspondence proof: dropping the first of two bare mounts at
 * one position would hand the second the first one's hosts. A bare mount its parent re-creates in a
 * patch therefore resets its nested state unless its owned adapter supplies exact identity through
 * {@link mountRouteLevel}. A client route level (the authored compiler or `ui-route-navigation.ts`)
 * keys its enclosing root and its own route match: route id and the canonical params its path and
 * its ancestors' paths name (`routeLevelParamNamesV1` for authored routes, the admitted
 * `UiRouteV1.params` for UI-island levels). A child's param change keeps the layouts above it. A
 * server Frame island
 * keys its enclosing root, actual Frame address, slot occurrence and typed entity key. A layout
 * rerun can reclaim that same identity; a changed match, Frame or entity resets. Only one live
 * mount may hold each identity (`registry.ts` fails a second claimant closed with KST_SITE_IDENTITY_CORRESPONDENCE_INVALID).
 *
 * A chain derived from the default context (no slot body above it) has no root and keys as bare
 * text, one shared namespace. Production mounts every body through a `_$ref`, so only harnesses
 * that call `_$at` outside any slot body use it.
 */
const rootByChain = new WeakMap<readonly string[], readonly string[]>();
const rootKeys = new WeakMap<readonly string[], string>();
const rootDeclarations = new WeakMap<readonly string[], SlotId>();

/**
 * The key prefix of the root instance `chain` descends from; empty for an unrooted chain. A root
 * key starts and ends with NUL and holds none inside. An unrooted chain's text starts with a site
 * token, never NUL, so a rooted key never aliases an unrooted one even when a row key in the text
 * holds NUL.
 */
export function chainRootKey(chain: readonly string[]): string {
  const root = rootByChain.get(chain);
  return root === undefined ? "" : rootKeys.get(root)!;
}

/** The declaration whose bare mount started `chain`'s root; undefined for an unrooted chain. */
export function chainRootDeclaration(chain: readonly string[]): SlotId | undefined {
  const root = rootByChain.get(chain);
  return root === undefined ? undefined : rootDeclarations.get(root);
}

/**
 * A chain array with the links `links` in the root of `like`. For an identity owner that rewrites
 * a live chain (site migration) and later re-installs it as the chain of a subtree.
 */
export function chainInRootOf(
  links: readonly string[],
  like: readonly string[],
): readonly string[] {
  const next = Object.freeze([...links]);
  const root = rootByChain.get(like);
  if (root !== undefined) rootByChain.set(next, root);
  return next;
}

let nextRoot = 0;

/**
 * The key of a root a bare mount under `chain` starts: fresh for every mount, or, for a client
 * route level, the enclosing root's key followed by the level's exact route match. `route` is JSON
 * text, which holds no raw control character, so neither form holds NUL or the U+0001 separator and
 * a route key never aliases a counter key.
 */
export function rootMountKey(chain: readonly string[], route: string | undefined): string {
  if (route === undefined) return `root:${(nextRoot += 1)}`;
  return `${chainRootKey(chain).slice(1, -1)}\u0001route:${route}`;
}

/**
 * Start a root instance: `owner` (a bare-mounted slot node of `declaration`) and its subtree get a
 * fresh chain keyed by `key` ({@link rootMountKey}).
 */
export function startRootChain(owner: object, declaration: SlotId, key: string): void {
  if (key.includes("\0")) throw new TypeError("root key contains NUL");
  const root: readonly string[] = Object.freeze([]);
  rootByChain.set(root, root);
  rootKeys.set(root, `\0${key}\0`);
  rootDeclarations.set(root, declaration);
  setContext(ChainContext, root, owner as never);
}

/** The route match a client route level is being mounted with, for the `_$ref` Router calls. */
let pendingRouteMount: { readonly ref: object; readonly route: string } | undefined;

/**
 * Mount `ref` (a client route level's `_$ref`) through `mount` with the route match `route` (JSON
 * text of the route id and canonical params). The registry's `ClientRef` consumes it when `ref` is
 * called synchronously inside `mount`; any other call sees no route.
 */
export function mountRouteLevel<T>(ref: object, route: string, mount: () => T): T {
  const previous = pendingRouteMount;
  pendingRouteMount = { ref, route };
  try {
    return mount();
  } finally {
    pendingRouteMount = previous;
  }
}

/** The route match `ref` is being mounted with by {@link mountRouteLevel}; consumes it. */
export function routeMountOf(ref: object): string | undefined {
  if (pendingRouteMount?.ref !== ref) return undefined;
  const { route } = pendingRouteMount;
  pendingRouteMount = undefined;
  return route;
}

/**
 * The `_$ref` an `_$at` site is placing right now, keyed by the site's fresh chain array. The
 * registry's `ClientRef` consumes it to tell a placed instance (continues the chain) from a bare
 * mount (starts a root).
 */
const placements = new WeakMap<readonly string[], object>();

/** Whether `ref` is being placed by the `_$at` site that minted `chain`. Consumes the placement. */
export function placedAtSite(chain: readonly string[], ref: object): boolean {
  if (placements.get(chain) !== ref) return false;
  placements.delete(chain);
  return true;
}

// Mechanism (one context-owning child root per link). currentChain / withLink
// are the only seam. Swap this block without touching wrapAt. No owner must
// throw NoOwnerError — do not restore a silent empty-chain fallback.
const ChainContext = createContext<readonly string[]>(EMPTY);

/**
 * The chain in force when each currently-executing slot body was entered, innermost last.
 *
 * Occupancy "declared directly in the slot body" is occupancy whose chain is exactly this - NOT
 * the empty chain. `identity-transform` emits `_$at(_$ref(Slot), __SITES.sN, "site")` for every
 * authored <Slot/>, so body-level host/child occupancy in an ordinary mount has a key like
 * `app/main.tsx#S1#s1@s1`; testing for an empty chain calls those control-flow occupancies and
 * retires them, which protects only the bare `_$ref` shape the browser probe happens to use.
 * `withLink` freezes a NEW array per link, so identity is exact: a `For` row or `Show` branch
 * inside the body has a different array.
 */
const bodyChains: Array<readonly string[]> = [];

export function enterBodyChain(): void {
  bodyChains.push(currentChain());
}

export function exitBodyChain(): void {
  bodyChains.pop();
}

/** Whether the chain in force right now is the one its slot body was entered with. */
export function atBodyChain(): boolean {
  const top = bodyChains.at(-1);
  return top !== undefined && top === currentChain();
}

export function currentChain(): readonly string[] {
  try {
    return useContext(ChainContext);
  } catch (err) {
    // Fork NoOwnerError does not set instance.name (stays "Error").
    // instanceof is the contract; this is log-legibility only.
    if (err instanceof NoOwnerError) err.name = "NoOwnerError";
    throw err;
  }
}

/**
 * Install `chain` on the CURRENT owner, for a scope that cannot inherit it.
 *
 * Retained children and native lists use roots created with `runWithOwner(null, ...)`, which
 * detaches them from the authored body so a patch can reclaim them. Detaching from the owner
 * also detaches from the owner-scoped
 * `ChainContext`, so without this the child's whole subtree runs with the EMPTY chain — and
 * everything keyed by chain inside it collides with every other hoisted child in the document.
 * `stableClone` is the concrete loss: two children at two different sites would share one
 * `ChainState` and one ordinal cursor, so disposing one and constructing another could hand the
 * second the first's live root.
 *
 * The chain seam stays this file's (`currentChain` / `withLink`); this exports the write, not the
 * representation. Nothing else may call it — a scope that CAN inherit the chain must.
 */
export function installChain(chain: readonly string[]): void {
  setContext(ChainContext, chain);
}

/**
 * The chain root is Karst bookkeeping with no native SSR counterpart, so it is transparent:
 * `CONFIG_TRANSPARENT` affects only hydration-id allocation (`solid-kernel` `owner.ts` `childId` /
 * `inheritId`). An opaque root consumed one child id per `_$at` site, so every hydration key below
 * the entry differed from the server's (`t7041001` against `t70410010`) and production hydration
 * silently cloned detached nodes instead of claiming the server's.
 */
export function withChain<T>(chain: readonly string[], render: () => T): T {
  if (currentChain() === chain) return render();
  return createRoot(
    () => {
      setContext(ChainContext, chain);
      return render();
    },
    { transparent: true },
  );
}

/** A deferred callable must keep the caller's reactive listener when its chain differs. */
function withTrackedChain<T>(chain: readonly string[], render: () => T): T {
  if (currentChain() === chain) return render();
  const owner = getOwner()!;
  const hadEntry = ChainContext.id in owner._context;
  const previousValue = owner._context[ChainContext.id];
  // setContext clones the record. Descendants created by render keep that chain, while restoring
  // this owner's record keeps later siblings on the caller's chain. No new computation is inserted:
  // a memo here would invoke render once itself and again when its caller invalidates.
  setContext(ChainContext, chain, owner);
  try {
    return render();
  } finally {
    // Restore only the ChainContext entry, not the whole record: `render` runs on this SAME owner
    // (no child owner is created here, unlike `withChain`'s root), so a context write it makes
    // directly against `owner` - not against a child owner it creates - lands on the object this
    // function is about to replace. Overwriting wholesale with the pre-call record would silently
    // discard that write once `render` returns.
    const restored = { ...owner._context };
    if (hadEntry) {
      restored[ChainContext.id] = previousValue;
    } else {
      delete restored[ChainContext.id];
    }
    owner._context = restored;
  }
}

/**
 * Run `render` as a root instance of `declaration` that has no slot node: a direct call of a
 * component (`Row(props)`). The callee's sites and hosts are keyed in a fresh root, so two calls
 * in one caller body never claim one identity, and the caller's reactive listener stays in force
 * as for any function call. The root is new on every call: nothing below it corresponds to an
 * earlier call's subtree, as for a bare mount its parent re-creates.
 *
 * With no owner there is no chain to replace; the call runs as it is.
 */
export function withCallRoot<T>(declaration: SlotId, render: () => T): T {
  if (getOwner() === null) return render();
  const root: readonly string[] = Object.freeze([]);
  rootByChain.set(root, root);
  rootKeys.set(root, `\0${rootMountKey(root, undefined)}\0`);
  rootDeclarations.set(root, declaration);
  return withTrackedChain(root, render);
}

/** The current chain extended by `link`: a new array per call, registered with its root and site. */
function linkedChain(link: string, site: SiteRecord): readonly string[] {
  const parent = currentChain();
  const next = Object.freeze([...parent, link]);
  const root = rootByChain.get(parent);
  if (root !== undefined) rootByChain.set(next, root);
  const parentRecords =
    recordsByChain.get(parent) ??
    // A parent with no entry still occupies its positions, so the list stays index-aligned.
    (parent.length === 0 ? EMPTY_RECORDS : parent.map(() => undefined));
  recordsByChain.set(next, Object.freeze([...parentRecords, site]));
  return next;
}

export function withLink<T>(
  link: string,
  site: SiteRecord,
  render: (chain: readonly string[]) => T,
): T {
  const next = linkedChain(link, site);
  return withChain(next, () => render(next));
}

/**
 * `withLink` for a read whose caller must stay subscribed to what it reads. `withLink` renders
 * in a root of its own, which reads untracked; this installs the link on the caller's owner for
 * the read instead, so everything the read creates is keyed under the link and the caller's
 * computation still tracks it.
 */
function withTrackedLink<T>(
  link: string,
  site: SiteRecord,
  render: (chain: readonly string[]) => T,
): T {
  const next = linkedChain(link, site);
  return withTrackedChain(next, () => render(next));
}

function linkDeferredProps(props: Record<string, unknown>, chain: readonly string[]): void {
  const linkedCallables = new WeakMap<Function, Function>();
  const linkedObjects = new WeakMap<object, { authored: object; view: object }>();
  const linkCallable = (value: unknown): unknown => {
    if (typeof value !== "function") return value;
    const authored = (authoredByView.get(value) ?? value) as Function;
    const existing = linkedCallables.get(authored);
    if (existing) return existing;
    const linked = new Proxy(authored, {
      apply(target, receiver, args) {
        const authoredReceiver =
          receiver !== null && (typeof receiver === "object" || typeof receiver === "function")
            ? (authoredByView.get(receiver) ?? receiver)
            : receiver;
        return linkDeferredValue(
          withTrackedChain(chain, () => Reflect.apply(target, authoredReceiver, args)),
        );
      },
    });
    linkedCallables.set(authored, linked);
    linkedCallables.set(linked, linked);
    authoredByView.set(linked, authored);
    return linked;
  };
  const linkDeferredValue = (value: unknown): unknown => {
    const authored =
      value !== null && (typeof value === "object" || typeof value === "function")
        ? (authoredByView.get(value) ?? value)
        : value;
    if (typeof authored === "function") return linkCallable(authored);
    if (authored === null || typeof authored !== "object" || Array.isArray(authored))
      return authored;
    const prototype = Object.getPrototypeOf(authored);
    if (prototype !== Object.prototype && prototype !== null) return authored;
    const existing = linkedObjects.get(authored);
    if (existing) return existing.view;

    // Intentional boundary: at property access, link callable data properties
    // only one level through own enumerable properties of a plain object.
    // Arrays, class instances, Map/Set, and nested objects keep the caller's
    // chain. Accessors are skipped so authored getters run only when called.
    // A non-configurable, non-writable callable (including one on a frozen
    // object) cannot be substituted by a Proxy get trap; it also keeps the
    // caller's chain. The per-site view never rewrites the authored object.
    const linked = new Proxy(authored, {
      get(target, key, receiver) {
        const descriptor = Object.getOwnPropertyDescriptor(target, key);
        if (
          !descriptor?.enumerable ||
          !("value" in descriptor) ||
          typeof descriptor.value !== "function" ||
          (!descriptor.configurable && !descriptor.writable)
        ) {
          return Reflect.get(target, key, receiver);
        }
        return linkCallable(descriptor.value);
      },
    });
    const record = { authored, view: linked };
    linkedObjects.set(authored, record);
    linkedObjects.set(linked, record);
    authoredByView.set(linked, authored);
    return linked;
  };
  const evaluate = (read: () => unknown): unknown =>
    linkDeferredValue(withTrackedChain(chain, read));

  for (const property of ["children", "fallback"] as const) {
    // This configurable-descriptor gate can pass silently on a props Proxy;
    // widening that authored boundary belongs to #923.
    const descriptor = Object.getOwnPropertyDescriptor(props, property);
    if (!descriptor?.configurable) continue;
    if ("value" in descriptor) {
      const value = linkDeferredValue(descriptor.value);
      if (value === descriptor.value) continue;
      Object.defineProperty(props, property, {
        ...descriptor,
        value,
      });
      continue;
    }
    const getter = descriptor.get;
    const setter = descriptor.set;
    Object.defineProperty(props, property, {
      configurable: true,
      enumerable: descriptor.enumerable,
      get: getter
        ? function (this: Record<string, unknown>) {
            return evaluate(() => Reflect.apply(getter, this, []));
          }
        : undefined,
      set: setter
        ? function (this: Record<string, unknown>, next: unknown) {
            Reflect.apply(setter, this, [next]);
          }
        : undefined,
    });
  }
}

/**
 * A deferred child or fallback is handed back to the RENDERER uninvoked, and the renderer calls it
 * after this link has gone out of scope - so everything it declares was keyed with the containing
 * body's chain instead of its own branch's (#937).
 *
 * WHICH `<Show>` CHILDREN REACH THIS, because #937 named the wrong set. `<Show>` picks the
 * narrowed-child form with `child.length > 0` - DECLARED arity - and its `NonZeroParams` type guard
 * (`solid/src/client/flow.ts:12`) tests `Parameters<F>["length"]`. The two disagree in exactly two
 * spellings, and both typecheck: a DEFAULT-valued parameter `{(item = x) => ...}` and a REST
 * parameter `{(...args) => ...}` each declare arity 0 while `Parameters<F>["length"]` is `0 | 1`
 * and `number` respectively, neither of which extends 0. #937's "zero-argument function" is NOT
 * one of them - a bare `{() => ...}` fails `NonZeroParams` and so cannot be authored - and neither
 * is an OPTIONAL `{(item?: T) => ...}`, which compiles to arity 1 and is called in place.
 *
 * The observable defect is a collision: branch occupancy and body occupancy with the same binder
 * name produce one `SiteOccupancyKey`. Since exit 6 the body-level classification (`atBodyChain`)
 * reads that same chain, so branch occupancy wearing the body's chain also became eligible for a
 * hold path meant only for occupancy declared directly in the body.
 *
 * Invoking it eagerly here is not the repair: the renderer needs to call it inside its own tracking
 * scope, and calling it now would evaluate the branch once, unreactively. Hand back a stand-in of
 * the same shape that re-installs the chain at call time - the mechanism this file already uses for
 * deferred props (see the header note: "a later read or callable invocation installs that chain
 * under its then-current owner"). The single-slot memo keeps one identity per authored function so
 * that re-reading the same branch does not hand the renderer a new accessor each time; a different
 * chain replaces it rather than accumulating, so nesting under a long `<For>` cannot grow it.
 *
 * The two `fallback` call sites pass through here for the same reason, and the function arm there
 * is NOT reachable today: `fallback` is typed `SolidElement`, which no function satisfies. A
 * non-function fallback is an unchanged passthrough. It is wired anyway so the three deferral sites
 * do not disagree about a rule that is the renderer's, not the type's.
 */
const deferredLinks = new WeakMap<Function, { chainKey: string; view: Function }>();

function linkDeferredChild(value: unknown, chain: readonly string[]): unknown {
  if (typeof value !== "function") return value;
  const authored = (authoredByView.get(value) ?? value) as Function;
  const chainKey = chain.join("/");
  const memo = deferredLinks.get(authored);
  if (memo?.chainKey === chainKey) return memo.view;
  const view = new Proxy(authored, {
    apply(target, receiver, args) {
      return withTrackedChain(chain, () => Reflect.apply(target, receiver, args));
    },
  });
  deferredLinks.set(authored, { chainKey, view });
  authoredByView.set(view, authored);
  return view;
}

/**
 * One `<Show>` branch, read under the branch's own link.
 *
 * `<Show>` reads `children` and `fallback` inside its value memo, after it picked the branch, so
 * this read is tracked by that memo as in Solid: a reactive read made directly by the branch
 * expression (`{count()}`, `{a() ? <A /> : <B />}`, `<props.icon />`) re-creates the branch when
 * it changes. Reading inside a function child instead would run under `<Show>`'s `untrack` and
 * leave the open branch stale.
 *
 * A function child keeps its shape (declared arity above zero), so `<Show>` calls it untracked
 * with the narrowed value, as it calls the authored one; it runs under this read's chain.
 *
 * The branch content is owned by `<Show>`'s memo, as in Solid, and goes with it when the memo
 * re-runs. No root is inserted for the branch: a root reads untracked.
 */
function showBranch(read: () => unknown, link: string, site: SiteRecord): unknown {
  return withTrackedLink(link, site, (chain) => {
    const child = read();
    return typeof child === "function" && child.length > 0
      ? (item: unknown) => withChain(chain, () => (child as (item: unknown) => unknown)(item))
      : linkDeferredChild(child, chain);
  });
}

/**
 * Solid built-ins that must stay in the authored owner tree. They are authored structure, not
 * ecosystem instances: they hold no state a body swap should retain, their subtree is authored
 * content, and any ecosystem child inside it is hoisted under its own site link. Each entry is a
 * measured divergence from stock when hoisted into a detached root:
 *
 * - `Loading` / `Errored`: one that first rendered a failed or pending source did not recover when
 *   the source settled. After a failed load and a retry through a keyed `Show`, a dynamic child
 *   placed directly under `Loading` left the region stale or empty, with no fallback and no error.
 * - `Reveal`: never revealed; its `Loading` children stayed on their fallbacks permanently.
 * - `Portal`: after the same failed load and retry, the portal content never mounted.
 *
 * `Switch`/`Match`, `Repeat` and `Dynamic` matched stock in the same differential and stay hoisted.
 */
function staysInAuthoredTree(component: unknown): boolean {
  return (
    component === Loading || component === Errored || component === Reveal || component === Portal
  );
}

/**
 * `_$at` implementation. Pushes the link at render, not at hoist. Show/For/index
 * wrap children/fallback/the mapper so each branch and row has its own link.
 */
export function wrapAt<P>(
  component: (props: P) => unknown,
  site: SiteRecord,
  kind: "site" | "show" | "for" | "index",
  retention?: ForRetentionDescriptor | false,
  lists?: NativeListOwner,
  observation?: CompiledObservation,
): (props: P) => unknown {
  if (kind === "for")
    return nativeFor(component, site, retention === false ? undefined : retention, lists);
  return function ClientAt(props: P) {
    const Comp = component as Component<Record<string, unknown>>;
    if (kind === "show") {
      const p = props as P & { children?: unknown; fallback?: unknown };
      return createComponent(Comp, {
        get when() {
          return (p as { when?: unknown }).when;
        },
        get keyed() {
          return (p as { keyed?: unknown }).keyed;
        },
        get children() {
          return showBranch(() => p.children, showLink(site.id, true), site);
        },
        get fallback() {
          return showBranch(() => p.fallback, showLink(site.id, false), site);
        },
      });
    }
    if (kind === "index") {
      const p = props as P & {
        children?: unknown;
        each?: unknown;
        keyed?: unknown;
        fallback?: unknown;
      };
      return createComponent(Comp, {
        get each() {
          return p.each;
        },
        get keyed() {
          return p.keyed;
        },
        get fallback() {
          // The link vocabulary is fixed: For/index empty is the site token,
          // not a new `for:<id>:empty` form.
          return withLink(siteLink(site.id), site, (chain) => linkDeferredChild(p.fallback, chain));
        },
        get children() {
          const mapper = p.children as Function;
          return new Proxy(mapper, {
            apply(target, receiver, args) {
              const index = args[1];
              const ordinal = untrack(() =>
                typeof index === "function" ? index() : Number(index),
              );
              return withLink(indexLink(site.id, ordinal), site, () =>
                Reflect.apply(target, receiver, args),
              );
            },
          });
        },
      });
    }
    return withLink(siteLink(site.id), site, (chain) => {
      // Runtime tracking: this link root, and everything placed under it, is in the site's use.
      observation?.enterUse(site);
      const linkedProps = props as Record<string, unknown>;
      linkDeferredProps(linkedProps, chain);
      // An ADMITTED ECOSYSTEM child is hoisted out of the authored body, so a body swap changes
      // its props instead of constructing a second instance of it. Inside `withLink`, because the
      // child is keyed by the instance chain INCLUDING this site's own link - the persistent
      // identity site migration moves - and `currentChain()` only carries that link here.
      //
      // An authored local declaration passes through unchanged: `hoistedChild` returns the
      // component itself for a client slot ref, which the registry marks.
      const child = staysInAuthoredTree(Comp)
        ? Comp
        : hoistedChild(Comp, site, retention !== false);
      // The one placement that continues the chain: see `placedAtSite`.
      if (isClientSlotRef(Comp)) placements.set(chain, Comp);
      return createComponent(child as Component<Record<string, unknown>>, linkedProps);
    });
  };
}
