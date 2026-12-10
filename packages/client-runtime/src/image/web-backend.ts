// The Karst-owned `@solidjs/web` wrapper.
//
// HOW IT IS SELECTED. The client already compiles authored JSX with
// `JSX_BACKEND_OPTIONS.moduleName = "@solidjs/web"` (`compile/contracts.ts`), and
// `compile/specifier-rewrite.ts` rewrites that specifier to the client library URL. The library entry
// star-exports `@solidjs/web`, and an explicit named export overrides a star export — so naming
// `template`, `spread`, `insert`, `setAttribute`, `setAttributeNS`, `className`, `style` and
// `setProperty`
// here puts THIS module on the exact identifiers the compiled module imports, with no compile change
// and no new specifier. The pinned external Babel JSX plugin, `@solidjs/web` and the copied Solid
// core are untouched.
//
// WHY THESE AND NOTHING ELSE.
//
//   template     where a body re-run mints a new node, so it is the one seam that can hand back the
//                old one.
//   getNextElement  the same seam for a node native hydration claimed instead of cloning.
//   spread       delegates its children path to the wrapped `insert`, after the attribute effect
//                as upstream orders them. The upstream helper closes over its own insert
//                implementation, so re-exporting it bypasses the slot claim and the host sweep
//                removes spread-provided children as undeclared.
//   insert       where a body re-run re-places its DYNAMIC children — a nested declaration's
//                preserved root, a `<For>` row, a `<Show>` branch. Left to its default `current` of
//                `undefined`, `@solidjs/web` inserts a placeholder and then `replaceChild`s the
//                value onto it, which DETACHES a preserved node on every patch of its parent even
//                though the value did not change. Handing it the live run as `current` turns that
//                into no DOM call at all. `stable-host.ts`'s `noteInsert` computes the run.
//   setAttribute / setAttributeNS / className / style — an attribute the predecessor body set and
//                the successor does not would otherwise linger forever.
//   setProperty  the same, for DOM properties, which no attribute reset can reach.
//   Dynamic / dynamic  runtime observation only: a string `component` makes
//                the backend create the element itself, bypassing `template`; under an observation
//                frame the override hands that element to observation the way `template` hands
//                each clone. With no frame current (a compiled-only or tracking-off page) both are
//                Solid's own functions, called unchanged. `Dynamic` is overridden too because
//                upstream's calls its module-local `dynamic`. `solid-js`'s `dynamicComponent`
//                (the shared core without the tag arm) renders nothing for a string, so it
//                creates no element and needs no override.
//
// WHY `addEvent` IS NOT WRAPPED, THOUGH IT IS STILL NAMED. The plugin routes a handler through
// `addEvent` only when the handler is a BARE IDENTIFIER. Given `onClick={() => editing.set(true)}`
// — the inline bind-position arrow `nf-transform/src/normalize.ts` admits at rung 1.5 — it emits
// `_el$._$$click = () => ...` and `_el$.addEventListener("mouseenter", () => ...)` inline instead, so
// a wrapper here would see neither. Both shapes are handled where they can actually be seen:
// `undoBodyWrites` sweeps every `_$$name` property off a reused node, and a per-node
// `addEventListener` shim records the non-delegated registrations. The name stays on this module's
// export list because the library entry imports it from here.
//
// Every wrapper is a pass-through plus one bookkeeping call. None of them changes what the backend
// does to the node, and with no render scope open the bookkeeping is a WeakMap miss.

import {
  Dynamic as webDynamicComponent,
  className as webClassName,
  dynamic as webDynamic,
  getNextElement as webGetNextElement,
  insert as webInsert,
  spread as webSpread,
  setAttribute as webSetAttribute,
  setAttributeNS as webSetAttributeNS,
  setProperty as webSetProperty,
  style as webStyle,
  template as webTemplate,
} from "@solidjs/web";
import { createComponent, getOwner, omit, type Component } from "solid-js";
import { sharedConfig } from "solid-js/internal";
import { observePackageNode, packageObservationFrame } from "../page-observation";

import {
  isManagedHost,
  lastGoodHostsProtected,
  noteAttributeWrite,
  noteInsert,
  notePropertyWrite,
  noteStyleWrite,
  stableClone,
} from "./stable-host";

export * from "@solidjs/web";
export { addEvent } from "@solidjs/web";
// The interpreter adapter renders an interpreted view through it (`clientSolidWebOf`).
export { withoutViewHostRetention as withoutHostRetention } from "./host-retention-scope";

type CloneFactory = (bypassGuard?: unknown) => Node;

/**
 * `template(html, flag)` returns the per-template clone factory the emitted body calls once per
 * instantiation. Wrapping the FACTORY rather than `template` itself is what keeps the interception
 * at the cloned node: the backend still owns parsing, caching and `importNode`/`cloneNode`.
 */
export function template(html: string, flag?: number): CloneFactory {
  const make = (webTemplate as unknown as (h: string, f?: number) => CloneFactory)(html, flag);
  return (bypassGuard?: unknown) => {
    const node = stableClone(() => make(bypassGuard));
    // Runtime observation: a clone under a tracked component use resolves to that use. A
    // hydration hit returns a claimed node without this factory: `getNextElement` observes it.
    const owner = getOwner();
    const frame = packageObservationFrame(owner);
    if (frame !== undefined) observePackageNode(node, owner!, frame);
    return node;
  };
}

type DynamicOptions = { readonly static?: boolean };
type DynamicFactory = (
  source: () => unknown,
  options?: DynamicOptions,
) => Component<Record<string, unknown>>;
const solidDynamic = webDynamic as unknown as DynamicFactory;

/** One component per string tag, so an unchanged tag keeps its rendered element. */
const observedTags = new Map<string, Component<Record<string, unknown>>>();

/** Solid's own static element for `tag`, plus the observation `template` gives each clone. */
function observedTag(tag: string): Component<Record<string, unknown>> {
  let known = observedTags.get(tag);
  if (known === undefined) {
    const element = solidDynamic(() => tag, { static: true });
    known = (props) => {
      const node = element(props) as unknown as Node;
      // A claimed server node registers as a clone does: it is the client's from here on.
      const owner = getOwner();
      const frame = packageObservationFrame(owner);
      if (frame !== undefined) observePackageNode(node, owner!, frame);
      return node as unknown as ReturnType<Component>;
    };
    observedTags.set(tag, known);
  }
  return known;
}

/** `@solidjs/web`'s `dynamic`; under an observation frame, a string component renders through `observedTag`. */
export function dynamic(
  source: () => unknown,
  options?: DynamicOptions,
): Component<Record<string, unknown>> {
  if (packageObservationFrame(getOwner()) === undefined) return solidDynamic(source, options);
  return solidDynamic(() => {
    const component = source();
    return typeof component === "string" ? observedTag(component) : component;
  }, options);
}

/** `@solidjs/web`'s `Dynamic` over the observed `dynamic`. */
export function Dynamic(props: Record<string, unknown>): unknown {
  if (packageObservationFrame(getOwner()) === undefined)
    return (webDynamicComponent as unknown as (props: Record<string, unknown>) => unknown)(props);
  return createComponent(
    dynamic(() => props.component),
    (omit as unknown as (props: object, key: string) => Record<string, unknown>)(
      props,
      "component",
    ),
  );
}

/**
 * Whether native hydration claims server nodes at this point: the root pass, or a resumed
 * boundary's claim window for the current owner. The same test `@solidjs/web`'s own
 * `getNextElement` applies before it looks a key up, minus its disconnected-node special case.
 */
export function hydrationClaiming(): boolean {
  return sharedConfig.hydrating === true && (sharedConfig.isClaiming?.() ?? true);
}

let onHydrationMiss: (() => void) | undefined;

/** Observe `getNextElement` key misses while claiming; `undefined` stops observing. */
export function observeHydrationMisses(observer: (() => void) | undefined): void {
  onHydrationMiss = observer;
}

/**
 * Hydratable output reaches every template root through `getNextElement(_tmpl$)`. Without
 * hydration, or on a key miss, the backend calls the factory, so `template` above already does the
 * stable-host bookkeeping. A hydration HIT returns the server node without calling the factory;
 * handing that node to `stableClone` as its donor records it exactly as a first-render clone would
 * be. Without this a successor body after hydration found no host for any claimed node and
 * rebuilt the whole patched subtree, which a cold CSR boot does not do.
 *
 * A factory call while claiming is a key MISS: Solid clones a detached node and reports nothing.
 * It is counted for the hydration session, which fails its outcome on any miss.
 */
export function getNextElement(factory?: CloneFactory): Node {
  let cloned = false;
  const counted =
    factory === undefined
      ? undefined
      : (bypassGuard?: unknown) => {
          cloned = true;
          return factory(bypassGuard);
        };
  const claiming = onHydrationMiss !== undefined && hydrationClaiming();
  const node = (webGetNextElement as unknown as (f?: CloneFactory) => Node)(counted);
  if (cloned && claiming) onHydrationMiss?.();
  if (cloned) return node;
  // Runtime observation of a claim: the server node registers with the client as a clone would
  // (a compiled element's own row replaces this through its tracking table).
  const owner = getOwner();
  const frame = packageObservationFrame(owner);
  if (frame !== undefined) observePackageNode(node, owner!, frame);
  return stableClone(() => node);
}

export function insert(
  parent: Node,
  accessor: unknown,
  marker?: Node | null,
  initial?: unknown,
  options?: unknown,
): void {
  // Solid emits `null` for a last-child insert (`marker !== undefined` so the
  // slot is multi). `noteInsert` treats only `undefined` as "no marker", so
  // host tracking must see `undefined` while `@solidjs/web` still sees `null`.
  const current = noteInsert(parent, marker ?? undefined, initial);
  (
    webInsert as unknown as (p: Node, a: unknown, m?: Node | null, i?: unknown, o?: unknown) => void
  )(parent, guardLastGoodAccessor(accessor, current), marker, current, options);
}

type SpreadSource = Record<string, unknown> | (() => Record<string, unknown>);

export function spread(
  node: Element,
  props: SpreadSource | readonly SpreadSource[] = {},
  skipChildren?: boolean,
  skip?: (key: string) => boolean,
): Record<string, unknown> {
  // Attributes first, then children, as `@solidjs/web` orders them (rc.14 `365f37d9`) and as the
  // server's `ssrElement` reads them: a prop getter that mints a hydration id must take it before
  // any child does, or client and server ids diverge.
  const prevProps = (
    webSpread as unknown as (
      n: Element,
      p: SpreadSource | readonly SpreadSource[],
      skipChildren?: boolean,
      skip?: (key: string) => boolean,
    ) => Record<string, unknown>
  )(node, props, true, skip);
  if (!skipChildren && !(skip !== undefined && skip("children"))) {
    insert(node, () => spreadChildren(props));
  }
  return prevProps;
}

/** The children `@solidjs/web`'s `spread` inserts: those of the last source that has the key. */
function spreadChildren(props: SpreadSource | readonly SpreadSource[]): unknown {
  const sources: readonly SpreadSource[] = Array.isArray(props) ? props : [props as SpreadSource];
  for (let i = sources.length - 1; i >= 0; i--) {
    const entry = sources[i];
    const source = typeof entry === "function" ? entry() : entry;
    if (source != null && "children" in source) return source.children;
  }
  return undefined;
}

function lastGoodInsertValue(current: unknown): Node | undefined {
  if (current instanceof Node && isManagedHost(current)) return current;
  return undefined;
}

/**
 * A rejected unlanded sibling's error boundary returns `undefined`, and the
 * existing insert effect would `cleanChildren` last-good. Checking the flag
 * only at this setup call misses every later re-run; wrap the accessor so a
 * protected empty read hands back the managed host instead.
 */
function guardLastGoodAccessor(accessor: unknown, current: unknown): unknown {
  let lastGood = lastGoodInsertValue(current);
  if (typeof accessor !== "function") {
    return holdLastGoodValue(accessor, lastGood);
  }
  const read = accessor as (() => unknown) & { $s?: unknown };
  const guarded: (() => unknown) & { $s?: true } = () => {
    const value = read();
    const managed = lastGoodInsertValue(value);
    if (managed !== undefined) lastGood = managed;
    return holdLastGoodValue(value, lastGood);
  };
  // `scope(fn)` marks an insert accessor `$s`; `@solidjs/web` then opens the insert effect as a
  // scope that owns a hydration id, exactly as the server's `ssrScope` does. Dropping the marker
  // made the effect transparent in the browser and shifted every later sibling key.
  if (read.$s === true) guarded.$s = true;
  return guarded;
}

function holdLastGoodValue(value: unknown, lastGood: Node | undefined): unknown {
  if (lastGood === undefined || !lastGoodHostsProtected()) return value;
  if (value === undefined || value === null) return lastGood;
  return value;
}

export function setAttribute(node: Element, name: string, value: unknown): void {
  if (isManagedHost(node)) noteAttributeWrite(node, name);
  (webSetAttribute as unknown as (n: Element, k: string, v: unknown) => void)(node, name, value);
}

export function setAttributeNS(
  node: Element,
  namespace: string,
  name: string,
  value: unknown,
): void {
  if (isManagedHost(node)) noteAttributeWrite(node, name);
  (webSetAttributeNS as unknown as (n: Element, ns: string, k: string, v: unknown) => void)(
    node,
    namespace,
    name,
    value,
  );
}

export function className(node: Element, value: unknown, prev?: unknown): void {
  if (isManagedHost(node)) noteAttributeWrite(node, "class");
  (webClassName as unknown as (n: Element, v: unknown, p?: unknown) => void)(node, value, prev);
}

export function style(node: Element, value: unknown, prev?: unknown): unknown {
  if (isManagedHost(node)) noteStyleWrite(node);
  return (webStyle as unknown as (n: Element, v: unknown, p?: unknown) => unknown)(
    node,
    value,
    prev,
  );
}

export function setProperty(node: Node, name: string, value: unknown): void {
  if (isManagedHost(node)) notePropertyWrite(node, name);
  (webSetProperty as unknown as (n: Node, k: string, v: unknown) => void)(node, name, value);
}
