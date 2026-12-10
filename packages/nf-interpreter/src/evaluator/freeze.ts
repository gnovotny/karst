import {
  InterpError,
  isHostDiagnostic,
  isInterpError,
  isInterpreterHostAbort,
  isInterpretedException,
} from "./errors";
import { isHostHandle } from "./handle";
import { isClassMinted, isRelaxedMinted, isStrictMinted } from "./live-brand";
import {
  authoredMapClear,
  authoredMapSet,
  authoredSetAdd,
  authoredSetClear,
  forEachAuthoredMapEntry,
  forEachAuthoredSetElement,
  isAuthoredInstance,
  isAuthoredMapInstance,
  isAuthoredSetInstance,
  isClosure,
  isMethodRef,
} from "./values";

/**
 * Realm-stable host brand. `instanceof` is the same-realm prototype walk
 * and misses a vm/iframe `Set` / `Date` / view — those still carry the
 * built-in `[[SetData]]` / `[[DateValue]]` / buffer slot `Object.freeze`
 * does not seal. Never `instanceof` a host-supplied value.
 *
 * `Object.prototype.toString` is kept as one arm: a plain object with a
 * spoofed `Set` tag is refused (fail-closed). It is not sufficient alone.
 * The spec algorithm does `Get(O, @@toStringTag)` *before* the builtin
 * slot tag, so an own `Symbol.toStringTag` on a genuine host `Date` makes
 * the brand report `[object Object]` and a tag-only fence would certify a
 * lie. `ArrayBuffer.isView` is the view predicate that survives a spoofed
 * tag. Each other name is OR'd with a prototype-method slot probe that
 * `@@toStringTag` cannot fake (`Date.prototype.getTime.call` reads
 * `[[DateValue]]`, and so on). A Proxy of a `Date` whose `getTime` trap
 * forwards still fails `Date.prototype.getTime.call` — the proxy identity
 * has no slot — and is not branded here. Date.prototype has no
 * `@@toStringTag`, so a Date proxy's toString is `[object Object]` and
 * the `in` gate never opens. A Set/Map proxy whose `get` trap makes
 * toString miss `[object Set]`/`[object Map]` is the same: slot probes
 * throw, the walk admits it. Hiding `has` is not required; that gap
 * is accepted. `Object.freeze` of a TypedArray Proxy is a separate coded
 * refusal at seal.
 *
 * Not the prototype allowlist. That form, as stated (Object.prototype /
 * null / Array.prototype / AUTHORED_INSTANCE_PROTO), would newly refuse
 * HostHandle (`HANDLE_PROTO`), host functions (`Function.prototype`), and
 * every cross-realm `{}` (the other realm's Object.prototype), and would
 * still *admit* `Date.prototype` / `Set.prototype` because those exotic
 * prototypes themselves have `Object.prototype` as [[Prototype]]. Brand
 * plus own-accessor refusal names the unsealable slots the brand
 * can see, without taking those three. A Proxy of an exotic is a
 * different identity and is not those slots; that gap is accepted.
 */
const arrayBufferByteLength = Object.getOwnPropertyDescriptor(
  ArrayBuffer.prototype,
  "byteLength",
)?.get;
const sharedArrayBufferByteLength =
  typeof SharedArrayBuffer === "function"
    ? Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, "byteLength")?.get
    : undefined;
const dataViewByteLength = Object.getOwnPropertyDescriptor(DataView.prototype, "byteLength")?.get;

/** Swallow a rejected-Promise reaction if the probe has to call `then`. */
const IGNORE_REJECTION = (): void => {};
/** Object key for WeakSet/WeakMap slot probes — TS types reject a primitive. */
const WEAK_SLOT_KEY: object = Object.freeze({});

function slotHolds(probe: () => void): boolean {
  try {
    probe();
    return true;
  } catch {
    return false;
  }
}

function hostExoticKind(value: object): string | undefined {
  if (ArrayBuffer.isView(value)) {
    const tag = Object.prototype.toString.call(value);
    if (tag === "[object DataView]") return "DataView";
    if (dataViewByteLength !== undefined && slotHolds(() => dataViewByteLength.call(value))) {
      return "DataView";
    }
    const name = tag.slice(8, -1);
    return name.endsWith("Array") ? name : "TypedArray";
  }
  switch (Object.prototype.toString.call(value)) {
    case "[object Set]":
      return "Set";
    case "[object Map]":
      return "Map";
    case "[object WeakSet]":
      return "WeakSet";
    case "[object WeakMap]":
      return "WeakMap";
    case "[object Date]":
      return "Date";
    case "[object ArrayBuffer]":
      return "ArrayBuffer";
    case "[object SharedArrayBuffer]":
      return "SharedArrayBuffer";
    case "[object Promise]":
      return "Promise";
    case "[object WeakRef]":
      return "WeakRef";
  }
  // Tag missed. OrdinaryToString does Get(@@toStringTag), then the
  // builtin slot tag. `in` is HasProperty, not [[Get]]. Plain records
  // have no tag, so a 40k-deep input must not pay nine throwing slot
  // probes per node. A genuine Date/Set with an own string tag still
  // has `in` true and falls through to the probes. A Proxy usually
  // does not: Date.prototype has no tag, and a Set proxy can make
  // toString miss via `get` alone.
  if (!(Symbol.toStringTag in value)) return undefined;
  // Prototype-method probes read the internal slot and work cross-realm.
  if (slotHolds(() => Date.prototype.getTime.call(value))) return "Date";
  if (slotHolds(() => Set.prototype.has.call(value, 0))) return "Set";
  if (slotHolds(() => Map.prototype.get.call(value, 0))) return "Map";
  if (slotHolds(() => WeakSet.prototype.has.call(value, WEAK_SLOT_KEY))) return "WeakSet";
  if (slotHolds(() => WeakMap.prototype.get.call(value, WEAK_SLOT_KEY))) return "WeakMap";
  if (arrayBufferByteLength !== undefined && slotHolds(() => arrayBufferByteLength.call(value))) {
    return "ArrayBuffer";
  }
  if (
    sharedArrayBufferByteLength !== undefined &&
    slotHolds(() => sharedArrayBufferByteLength.call(value))
  ) {
    return "SharedArrayBuffer";
  }
  if (slotHolds(() => void Promise.prototype.then.call(value, undefined, IGNORE_REJECTION))) {
    return "Promise";
  }
  if (typeof WeakRef === "function" && slotHolds(() => WeakRef.prototype.deref.call(value))) {
    return "WeakRef";
  }
  return undefined;
}

function hostExoticHint(kind: string): string {
  switch (kind) {
    case "Set":
    case "Map":
    case "WeakSet":
    case "WeakMap":
      return "construct with new Set() / new Map()";
    case "Date":
      return "construct with new Date(ms)";
    case "Promise":
      return "return a settled value, not a Promise";
    case "WeakRef":
      return "pass the target as data, not a WeakRef";
    default:
      return "pass a number[]";
  }
}

/** Coded refusal at visit, before children are pushed and before this
 *  node's seal. Matches the host-collection shape: no certificate. */
function refuseUnsealable(value: object): void {
  const hostKind = hostExoticKind(value);
  if (hostKind !== undefined) {
    throw new InterpError(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      `host ${hostKind} cannot cross the freeze boundary; ${hostExoticHint(hostKind)}`,
    );
  }
}

/**
 * Own data values, including non-enumerable names (`Object.hasOwn` /
 * `readProperty` can reach those; `Object.keys` cannot). An own accessor
 * has no stable child: `[[Get]]` can return a new object every time, so
 * the walk cannot seal what a later read observes. Refuse the node —
 * do not `[[Get]]`, do not skip, do not certify.
 *
 * Descriptor `.value` is the data; we never `[[Get]]`, so a getter cannot
 * plant a new own key during the walk (#884) and a defensive-copy getter
 * cannot hand us a snapshot the next read will not see. A Proxy array's
 * `length` getter is not invoked here (the old `for…of` walk is gone).
 */
const HOST_PROXY_REFUSAL =
  "host Proxy cannot cross the freeze boundary; pass a plain object or number[]";

function refuseOwnAccessor(key: string | symbol, value: object): never {
  const name = typeof key === "symbol" ? key.toString() : key;
  const hint =
    key === "stack" && Object.prototype.toString.call(value) === "[object Error]"
      ? "host Error.stack is an accessor — return { name, message } as data properties"
      : "pass a data property";
  throw new InterpError(
    "KST_INTERPRETED_FORM_UNSUPPORTED",
    `own accessor '${name}' cannot cross the freeze boundary; ${hint}`,
  );
}

function ownDataValues(value: object): unknown[] {
  const values: unknown[] = [];
  let names: string[];
  try {
    names = Object.getOwnPropertyNames(value);
  } catch {
    // Revoked / exotic Proxy: do not unwrap. Name the shape; remint is not bare.
    throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", HOST_PROXY_REFUSAL);
  }
  for (const key of names) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (desc === undefined) continue;
    if (desc.get !== undefined || desc.set !== undefined) {
      refuseOwnAccessor(key, value);
    }
    values.push(desc.value);
  }
  return values;
}

type OwnEntry = { key: string | symbol; value: unknown; enumerable: boolean };

/** Descriptor walk for rebuild. Same refusals as {@link ownDataValues}, plus
 *  symbol own keys (copy, do not drop). Property *values* come from GOPD
 *  `.value` — never a value-`[[Get]]`. OwnPropertyKeys is once
 *  (`Reflect.ownKeys`); a second `ownKeys` would let a lying trap disagree
 *  with itself. Classification `[[Get]]` of `@@toStringTag` lives in
 *  {@link hostExoticKind}, not here. */
function ownDataEntries(value: object): OwnEntry[] {
  let keys: Array<string | symbol>;
  try {
    keys = Reflect.ownKeys(value);
  } catch {
    throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", HOST_PROXY_REFUSAL);
  }
  const out: OwnEntry[] = [];
  for (const key of keys) pushOwnEntry(value, key, out);
  return out;
}

function pushOwnEntry(value: object, key: string | symbol, out: OwnEntry[]): void {
  let desc: PropertyDescriptor | undefined;
  try {
    desc = Object.getOwnPropertyDescriptor(value, key);
  } catch {
    throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", HOST_PROXY_REFUSAL);
  }
  if (desc === undefined) return;
  if (desc.get !== undefined || desc.set !== undefined) {
    refuseOwnAccessor(key, value);
  }
  out.push({ key, value: desc.value, enumerable: desc.enumerable !== false });
}

/** Worklist frames. `visit` discovers a node; `seal` runs only after every
 *  descendant visit has been processed (LIFO: seal is pushed first). */
type Frame = { kind: "visit"; node: unknown } | { kind: "seal"; node: object };

/**
 * Objects THIS module has fully deep-frozen. Membership is an inductive
 * certificate of a *completed* walk: a node is marked only after
 * `deepFreezeWalk` returns successfully, at which point every object
 * reachable from it has been sealed. `deepFrozen.has(x)` at the start of
 * any LATER call therefore implies x AND its whole reachable subgraph are
 * frozen. That certificate is what makes the boundary short-circuit sound.
 *
 * Freeze itself is post-order and sticky (`Object.freeze` at seal time).
 * An abort can leave earlier siblings frozen-but-uncertified; a retry
 * re-walks and re-freezes them harmlessly. The mark must not be written
 * at seal time: a back-edge from a finished child to an unfinished
 * ancestor would otherwise certify the child while the ancestor is still
 * live (an ordinary parent pointer is enough).
 *
 * Deliberately NOT `Object.isFrozen`: `Object.freeze` is SHALLOW, so the ambient
 * frozen bit cannot distinguish a host's shallowly-frozen input (frozen top,
 * mutable children — must still be walked to honour frozen inputs) from a graph we
 * already deep-froze. A WeakSet keyed on our own completed walks can. WeakSet so
 * frozen graphs stay collectable; we hold no strong reference.
 */
const deepFrozen = new WeakSet<object>();

/**
 * Deep freeze for values crossing a boundary (docs/specs/product-invariants.md#interpreted-data-and-effects): node inputs, closure
 * arguments crossing from the host, capability arguments and results. Freezes
 * object graphs in place (identity-preserving); stops at Closure/MethodRef
 * wrappers (their captured environments must stay writable — closure state is
 * bindings, not object mutation) and tolerates cycles.
 *
 * Iterative by construction: interpreted code can allocate a deeply
 * nested local within its fuel budget and hand it to a capability, so the
 * freeze walk sees attacker-influenced depth. A recursive walk would overflow
 * the host stack as a non-coded RangeError (a host-stack-dependent outcome);
 * an explicit worklist has no native-recursion limit, so freeze depth never
 * affects determinism. Seal frames roughly double peak stack entries (one
 * visit + one seal per object); that is still O(n) and does not change the
 * determinism argument.
 *
 * A node is certified only after its whole reachable subgraph is, and
 * only if this walk finishes. Visit refuses a host exotic
 * `hostExoticKind` names, and any own accessor, before children are
 * pushed, so a refusal leaves
 * every unfinished ancestor unfrozen and uncertified. Earlier siblings
 * whose subgraphs completed are frozen (post-order `Object.freeze` is
 * sticky) but not marked; frozen-but-uncertified is fine because freeze
 * is idempotent and a retry re-walks. A later `run` over the same
 * identity therefore re-walks rather than short-circuiting past a live
 * hole.
 *
 * Short-circuit (sub-cap s3): boundaries are re-crossed constantly, so a graph
 * we already deep-froze must not be re-walked. `deepFrozen.has(current)` skips
 * such a subgraph in O(1) — a root hit skips the entire graph, eliding both the
 * redundant `Object.freeze` calls and the re-walk. The naive
 * `Object.isFrozen(current)` short-circuit the review directed is UNSOUND here:
 * it would also skip a host's shallowly-frozen input and leave its children
 * mutable, breaking frozen inputs. The WeakSet-of-our-own-walks variant keeps the win
 * for the common re-crossing case while still fully visiting any object we have
 * not ourselves proven deep-frozen — including every shallow host-freeze. The
 * one cost: a host-supplied graph that happens to be fully frozen but was never
 * walked by us is still re-walked once (we cannot prove its depth without it).
 */
export function deepFreeze<T>(value: T): T {
  try {
    return deepFreezeWalk(value);
  } catch (e) {
    if (
      isInterpError(e) ||
      isInterpretedException(e) ||
      isHostDiagnostic(e) ||
      isInterpreterHostAbort(e)
    )
      throw e;
    throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", "uncoded host throw");
  }
}

/**
 * KST_CLASS_INSTANCE_AT_STRICT_CROSSING: a strict copy keeps own data only, so an object whose behavior lives on its prototype
 * chain cannot cross as data. Refused: an authored-class instance (a mint-registry prototype
 * anywhere on the chain), and an object whose chain below its root (a prototype whose own
 * prototype is `null`) defines an accessor, whose copy would read the getter as `undefined`
 * (`if (e.retryable)` silently false). A chain of methods and data only keeps the copy rule
 * (`recordPrototypeMembers`). Runs before the descriptor walk, so it precedes an own-accessor
 * refusal (a host `Error`'s `stack`). Prototypes are read through `[[GetPrototypeOf]]` and
 * descriptors only; a Proxy trap throw is KST_INTERPRETED_FORM_UNSUPPORTED.
 */
function refuseBehaviorPrototype(src: object): void {
  let refusal: string | undefined;
  try {
    refusal = behaviorPrototypeRefusal(src);
  } catch {
    throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", HOST_PROXY_REFUSAL);
  }
  if (refusal !== undefined)
    throw new InterpError("KST_CLASS_INSTANCE_AT_STRICT_CROSSING", refusal);
}

function behaviorPrototypeRefusal(src: object): string | undefined {
  let proto = Reflect.getPrototypeOf(src);
  // This realm's `Array.prototype`: an array copy lands on it too, so nothing is dropped.
  if (proto === Array.prototype) return undefined;
  while (proto !== null) {
    if (isClassMinted(proto)) {
      return `an instance of class '${prototypeOwner(proto) ?? ""}' cannot cross into strict code; pass a plain object of its data`;
    }
    const parent = Reflect.getPrototypeOf(proto);
    if (parent === null) return undefined;
    for (const key of Reflect.ownKeys(proto)) {
      const desc = Reflect.getOwnPropertyDescriptor(proto, key);
      if (desc !== undefined && (desc.get !== undefined || desc.set !== undefined)) {
        const name = typeof key === "symbol" ? key.toString() : key;
        const owner = prototypeOwner(proto);
        return `prototype accessor '${name}'${owner === undefined ? "" : ` of class '${owner}'`} cannot cross into strict code, which copies own data only; pass a plain object with the value as a data property`;
      }
    }
    proto = parent;
  }
  return undefined;
}

/** The class name from the prototype's own data `constructor`, without a `[[Get]]`. */
function prototypeOwner(proto: object): string | undefined {
  const ctor: unknown = Reflect.getOwnPropertyDescriptor(proto, "constructor")?.value;
  const name: unknown =
    typeof ctor === "function" ? Reflect.getOwnPropertyDescriptor(ctor, "name")?.value : undefined;
  return typeof name === "string" && name !== "" ? name : undefined;
}

/**
 * The strict data adapter's pre-walk (`strict-data.ts`) applies the KST_CLASS_INSTANCE_AT_STRICT_CROSSING prototype rule before
 * its own descriptor check, in {@link rebuildIn}'s order: a host exotic is left to the rebuild's
 * KST_INTERPRETED_FORM_UNSUPPORTED refusal.
 */
export function refuseStrictCrossingPrototype(value: object): void {
  if (hostExoticKind(value) !== undefined) return;
  // A trap throw stays uncoded here: the adapter codes it as its own refusal.
  const refusal = behaviorPrototypeRefusal(value);
  if (refusal !== undefined)
    throw new InterpError("KST_CLASS_INSTANCE_AT_STRICT_CROSSING", refusal);
}

/** KST_RELAXED_VALUE_AT_STRICT_CROSSING: a value a relaxed program instance minted never crosses an ordinary boundary. */
function refuseRelaxedMinted(value: object): void {
  if (isRelaxedMinted(value)) {
    throw new InterpError(
      "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
      "a value minted by a relaxed program instance cannot cross into ordinary interpreted execution",
    );
  }
}

function deepFreezeWalk<T>(value: T): T {
  const stack: Frame[] = [{ kind: "visit", node: value }];
  // Per-walk cycle guard. `deepFrozen` used to play this role, but it also
  // certified the node; a back-edge must skip the re-visit without claiming
  // the subgraph is done. The matching seal, already on the stack, still
  // freezes; the mark waits for this walk to return.
  const visiting = new WeakSet<object>();
  // Sealed this walk. Batched into `deepFrozen` only on success: an abort
  // must not certify a finished child that still reaches an unfinished
  // ancestor via a back-edge.
  const sealed: object[] = [];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.kind === "seal") {
      // Every descendant visit has already run (and frozen, or hit visiting).
      // Freeze now (child-first, sticky). Do not mark: the walk may still abort.
      // A Proxy of a TypedArray throws here (`Cannot redefine property: 0`);
      // do not unwrap — coded refusal naming the shape, not a bare remint.
      try {
        Object.freeze(frame.node);
      } catch (e) {
        if (
          isInterpError(e) ||
          isInterpretedException(e) ||
          isHostDiagnostic(e) ||
          isInterpreterHostAbort(e)
        )
          throw e;
        throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", HOST_PROXY_REFUSAL);
      }
      sealed.push(frame.node);
      continue;
    }

    const current = frame.node;
    if (current === null || (typeof current !== "object" && typeof current !== "function"))
      continue;
    refuseRelaxedMinted(current);
    if (isClosure(current) || isMethodRef(current)) continue; // wrappers self-freeze
    if (deepFrozen.has(current)) continue; // our-own certificate: whole subgraph done
    if (visiting.has(current)) continue; // cycle: already scheduled, its seal will run

    // Before this node is frozen, certified, or has children pushed — and
    // while every ancestor's seal is still on the stack.
    refuseUnsealable(current);
    visiting.add(current);
    stack.push({ kind: "seal", node: current });

    const children: unknown[] = [];
    // Backing contents AND own keys. The instance starts empty and stays
    // extensible, so Object.assign can plant keys; walking only the store
    // would certify a graph whose planted values were still mutable.
    forEachAuthoredSetElement(current, (el) => {
      children.push(el);
    });
    forEachAuthoredMapEntry(current, (k, v) => {
      children.push(k);
      children.push(v);
    });
    // Functions expose nothing to `readProperty`. Do not walk their own
    // keys — those are not authored-reachable. Arrays and records: every
    // own string name, including non-enumerable and non-index (#883).
    if (typeof current === "object") {
      for (const child of ownDataValues(current)) children.push(child);
    }
    // Push last-first so LIFO visits in enumeration order. An earlier
    // sibling then seals before a later refusal aborts the walk.
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child !== null && (typeof child === "object" || typeof child === "function")) {
        stack.push({ kind: "visit", node: child });
      }
    }
  }
  for (const node of sealed) deepFrozen.add(node);
  return value;
}

/**
 * Brands that live outside `values.ts` (authored Error) register here so a
 * rebuild does not unbrand them. HostHandle / Closure / MethodRef / authored
 * Date/Set/Map are detected by their own WeakMaps.
 */
const crossingIdentity = new WeakSet<object>();

export function preserveCrossingIdentity(value: object): void {
  crossingIdentity.add(value);
}

/**
 * `data`: the `strict-data/v1` adapter's rebuild. The walk's own read of each value is the one that
 * crosses, so an executable a host Proxy shows only to this read refuses here.
 */
function isPreservedIdentity(value: object, data = false): boolean {
  if (
    data &&
    (typeof value === "function" || isClosure(value) || isMethodRef(value)) &&
    !isStrictMinted(value)
  )
    throw new InterpError(
      "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
      "executable value cannot enter strict execution",
    );
  if (typeof value === "function") return true;
  if (isClosure(value) || isMethodRef(value) || isHostHandle(value)) return true;
  if (crossingIdentity.has(value)) return true;
  return false;
}

function isBrandedWalked(value: object): boolean {
  return isAuthoredInstance(value) || isAuthoredSetInstance(value) || isAuthoredMapInstance(value);
}

const MAX_ARRAY_INDEX = 0xffffffff - 1;

function isArrayIndexKey(key: string): boolean {
  if (!/^(0|[1-9][0-9]*)$/.test(key)) return false;
  return Number(key) <= MAX_ARRAY_INDEX;
}

type RebuildTag = "array" | "object" | "branded-set" | "branded-map" | "branded";

type RebuildFrame =
  | { kind: "visit"; node: object }
  | {
      kind: "seal";
      src: object;
      copy: object;
      entries: OwnEntry[];
      tag: RebuildTag;
    };

function mappedChild(intern: WeakMap<object, object>, value: unknown): unknown {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
  return intern.get(value) ?? value;
}

function defineData(
  target: object,
  key: string | symbol,
  value: unknown,
  enumerable: boolean,
): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable,
    configurable: true,
  });
}

function sealRebuild(
  frame: Extract<RebuildFrame, { kind: "seal" }>,
  intern: WeakMap<object, object>,
): void {
  const { src, copy, entries, tag } = frame;
  if (tag === "branded-set") {
    const els: unknown[] = [];
    forEachAuthoredSetElement(src, (el) => {
      els.push(mappedChild(intern, el));
    });
    authoredSetClear(src);
    for (const el of els) authoredSetAdd(src, el);
  } else if (tag === "branded-map") {
    const pairs: [unknown, unknown][] = [];
    forEachAuthoredMapEntry(src, (k, v) => {
      pairs.push([k, v]);
    });
    authoredMapClear(src);
    for (const [k, v] of pairs) authoredMapSet(src, mappedChild(intern, k), mappedChild(intern, v));
  }

  if (tag === "array") {
    const arr = copy as unknown[];
    let length: number | undefined;
    for (const e of entries) {
      if (e.key === "length") {
        if (typeof e.value === "number") length = e.value;
        continue;
      }
      const child = mappedChild(intern, e.value);
      if (typeof e.key === "string" && isArrayIndexKey(e.key)) {
        arr[Number(e.key)] = child;
      } else {
        defineData(arr, e.key, child, e.enumerable);
      }
    }
    if (length !== undefined) arr.length = length;
    Object.freeze(arr);
    return;
  }

  if (tag === "object") {
    for (const e of entries) {
      defineData(copy, e.key, mappedChild(intern, e.value), e.enumerable);
    }
    Object.freeze(copy);
    return;
  }

  // Branded identity: rebind planted own keys only while the instance is
  // still extensible. A second crossing of an already-frozen Set cannot
  // redefine; the store replacement above still runs (WeakMap, not own keys).
  if (!Object.isFrozen(src)) {
    for (const e of entries) {
      defineData(src, e.key, mappedChild(intern, e.value), e.enumerable);
    }
    Object.freeze(src);
  }
}

/**
 * Rebuild a host-originated value as an interpreter-owned frozen copy.
 * Descriptor walk only — property *values* come from GOPD `.value`,
 * never a value-`[[Get]]`. Classification still observes `@@toStringTag` via
 * `Object.prototype.toString` (one `[[Get]]`) and `HasProperty` for the tag
 * fallback. Never `Array.from` / `{...proxy}` / `Object.assign`.
 *
 * Recross is O(n) by design: this walk must **not** consult `deepFrozen`. A
 * pre-frozen Proxy must not short-circuit through. The walk is an accepted
 * unmetered host cost (same class as the old `deepFreeze` walk); do not bill
 * it on the instance meter — that would move every `fuelUsed` pin.
 *
 * Identity-preserved: functions, Closure, MethodRef, HostHandle, authored
 * Date/Set/Map, and anything registered via {@link preserveCrossingIdentity}.
 * Interns within this crossing only. Pass the same intern table to rebuild
 * every value of one crossing (`run()` inputs share one table; `callClosure`
 * args are one walk over the args array).
 *
 * Objects land on `{}`; arrays on `[]` — **our** realm's intrinsics, never
 * `Object.create(Object.getPrototypeOf(host))`, which would carry the host's
 * prototype getters across. `Object.prototype` rather than `null` because a
 * copy must be indistinguishable from an authored `{}`, which this interpreter
 * already gives `Object.prototype`. A null-proto copy is a *second* kind of
 * plain object, and every host-side `getPrototypeOf(v) === Object.prototype`
 * predicate and every `isDeepStrictEqual` against a host-built record silently
 * disagrees with it (`serve-runner.ts` compares an interpreted route's receipt
 * that way). Nothing depends on the null: `readProperty` reads own
 * properties only, whatever the prototype.
 */
export function rebuildIn<T>(value: T, intern?: WeakMap<object, object>, data = false): T {
  try {
    return rebuildInWalk(value, intern, data);
  } catch (e) {
    if (
      isInterpError(e) ||
      isInterpretedException(e) ||
      isHostDiagnostic(e) ||
      isInterpreterHostAbort(e)
    )
      throw e;
    throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", "uncoded host throw");
  }
}

function rebuildInWalk<T>(
  value: T,
  sharedIntern: WeakMap<object, object> | undefined,
  data: boolean,
): T {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
  const intern = sharedIntern ?? new WeakMap<object, object>();
  const mapped = intern.get(value);
  if (mapped !== undefined) return mapped as T;
  refuseRelaxedMinted(value);
  if (isPreservedIdentity(value, data)) {
    intern.set(value, value);
    return value;
  }

  const stack: RebuildFrame[] = [{ kind: "visit", node: value }];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.kind === "seal") {
      try {
        sealRebuild(frame, intern);
      } catch (e) {
        if (
          isInterpError(e) ||
          isInterpretedException(e) ||
          isHostDiagnostic(e) ||
          isInterpreterHostAbort(e)
        )
          throw e;
        throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", HOST_PROXY_REFUSAL);
      }
      continue;
    }

    const src = frame.node;
    if (intern.has(src)) continue;
    refuseRelaxedMinted(src);
    if (isPreservedIdentity(src, data)) {
      intern.set(src, src);
      continue;
    }

    refuseUnsealable(src);

    if (isBrandedWalked(src)) {
      intern.set(src, src);
      const entries = ownDataEntries(src);
      const tag: RebuildTag = isAuthoredSetInstance(src)
        ? "branded-set"
        : isAuthoredMapInstance(src)
          ? "branded-map"
          : "branded";
      stack.push({ kind: "seal", src, copy: src, entries, tag });
      pushRebuildChildren(stack, intern, entries);
      if (tag === "branded-set") {
        forEachAuthoredSetElement(src, (el) => pushVisit(stack, intern, el));
      } else if (tag === "branded-map") {
        forEachAuthoredMapEntry(src, (k, v) => {
          pushVisit(stack, intern, k);
          pushVisit(stack, intern, v);
        });
      }
      continue;
    }

    refuseBehaviorPrototype(src);
    const asArray = Array.isArray(src);
    const copy: object = asArray ? [] : {};
    intern.set(src, copy);
    if (!asArray) recordPrototypeMembers(src, copy);
    const entries = ownDataEntries(src);
    stack.push({
      kind: "seal",
      src,
      copy,
      entries,
      tag: asArray ? "array" : "object",
    });
    pushRebuildChildren(stack, intern, entries);
  }

  return (intern.get(value) ?? value) as T;
}

/** Host prototype -> the string member names of its chain below the root, interned. */
const prototypeChainMembers = new WeakMap<object, ReadonlySet<string>>();
/** Rebuilt copy -> the member names its source inherited from a non-plain prototype chain. */
const copyPrototypeMembers = new WeakMap<object, ReadonlySet<string>>();

/**
 * A copy keeps own data only. When its source inherited from a prototype that
 * is neither `null` nor a root (a prototype whose own prototype is `null`,
 * such as any realm's `Object.prototype`), record that chain's string member
 * names, so a read of one (`d.plus` on a copied class instance) refuses
 * instead of silently reading `undefined`.
 */
function recordPrototypeMembers(src: object, copy: object): void {
  let first: object | null;
  try {
    first = Reflect.getPrototypeOf(src);
    if (first === null || Reflect.getPrototypeOf(first) === null) return;
    let names = prototypeChainMembers.get(first);
    if (names === undefined) {
      const collected = new Set<string>();
      for (
        let proto: object | null = first;
        proto !== null && Reflect.getPrototypeOf(proto) !== null;
        proto = Reflect.getPrototypeOf(proto)
      ) {
        for (const key of Reflect.ownKeys(proto)) if (typeof key === "string") collected.add(key);
      }
      names = collected;
      prototypeChainMembers.set(first, names);
    }
    copyPrototypeMembers.set(copy, names);
  } catch {
    throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", HOST_PROXY_REFUSAL);
  }
}

/** The prototype member names recorded for a rebuilt copy, else undefined. */
export function rebuiltCopyPrototypeMembers(value: object): ReadonlySet<string> | undefined {
  return copyPrototypeMembers.get(value);
}

function pushRebuildChildren(
  stack: RebuildFrame[],
  intern: WeakMap<object, object>,
  entries: OwnEntry[],
): void {
  for (let i = entries.length - 1; i >= 0; i--) {
    pushVisit(stack, intern, entries[i]!.value);
  }
}

function pushVisit(stack: RebuildFrame[], intern: WeakMap<object, object>, child: unknown): void {
  if (child === null || (typeof child !== "object" && typeof child !== "function")) return;
  if (intern.has(child)) return;
  stack.push({ kind: "visit", node: child });
}
