import {
  createMemo,
  createRoot,
  createSignal,
  getOwner,
  onCleanup,
  runWithOwner,
  untrack,
} from "solid-js";
import { isPermanentReactiveHalt } from "solid-js/instrument";
import { forItemLink, siteLink, type SiteRecord, type RuntimeSignalPlanV1 } from "@karst/atlas";
import type { ForRetentionDescriptor } from "../image-shared/for-retention";
import {
  chainRootDeclaration,
  chainRootKey,
  currentChain,
  installChain,
  resolvedChain,
  withChain,
  withLink,
} from "./chain";
import { ClaimantBoundary } from "../claimant-boundary";
import { isLinkSingleShot, translateSourceChain } from "./signal-continuity";
import {
  inMigrationDomain,
  matchSitePath,
  migrationAnchorsOf,
  type MigrationRowsForTranslation,
} from "./site-migration";
import { slotOfSiteRecord } from "./sites";
import { imageBoundaryKey } from "./solid-boundary";
import { captureRetainedReclaims, linkRetainedRoot } from "./stable-host";

type Owner = NonNullable<ReturnType<typeof getOwner>>;
type Props = Record<string, unknown>;
type Mapper = (...args: unknown[]) => unknown;
// A token identifies a native lifetime, never a row value or a creation ordinal
// reused by a fresh list. In particular, equal native keys get distinct tokens.
let nextOccurrence = 0;

interface Entry {
  chain: readonly string[];
  site: SiteRecord;
  readonly component: (props: Props) => unknown;
  readonly proof: string | undefined;
  props: Props;
  mapper: Mapper | undefined;
  arity: number | undefined;
  keyed: unknown;
  hasFallback: boolean;
  fallbackActive: object | undefined;
  rendered: () => unknown;
  dispose: () => void;
  bump: () => void;
  boundary: ClaimantBoundary;
  root: Owner | undefined;
  release: object;
  held: boolean;
}

export interface NativeListOwner {
  readonly entries: Set<Entry>;
  attempt:
    | { readonly candidates: Map<Entry, string>; readonly plan: RuntimeSignalPlanV1 }
    | undefined;
}
const owners = new WeakMap<object, NativeListOwner>();
const liveOwners = new Set<NativeListOwner>();

/** The origin port is shared by a store and its prepared transaction view. */
export function attachNativeLists(port: object): NativeListOwner {
  const owner: NativeListOwner = { entries: new Set(), attempt: undefined };
  owners.set(port, owner);
  liveOwners.add(owner);
  return owner;
}

/** The detached root of every live row, for an error fallback's effect withdraw. */
export function* nativeListRoots(): Generator<object> {
  for (const owner of liveOwners)
    for (const entry of owner.entries) if (entry.root !== undefined) yield entry.root;
}

/**
 * Detached rows outlive their old parent during installation. Let a pending
 * list claim rebuild its mapper before explicitly updating those old slots.
 * Depth only orders nested lists; it does not authorize correspondence.
 */
export function pendingNativeListDepth(port: object, node: Owner): number | undefined {
  const attempt = owners.get(port)?.attempt;
  if (attempt === undefined) return undefined;
  for (let parent: Owner | null = node; parent !== null; parent = parent._parent) {
    for (const entry of attempt.candidates.keys()) {
      if (entry.root === parent) return entry.chain.length;
    }
  }
  return undefined;
}

function drop(owner: NativeListOwner, entry: Entry): void {
  if (!owner.entries.delete(entry)) return;
  owner.attempt?.candidates.delete(entry);
  if (entry.root !== undefined) {
    linkRetainedRoot(entry.root, null);
    entry.root._idParent = null;
  }
  entry.dispose();
}

function disposeEntries(owner: NativeListOwner, entries: Iterable<Entry>): void {
  let failure: unknown;
  for (const entry of entries) {
    try {
      drop(owner, entry);
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      failure ??= error;
    }
  }
  if (failure !== undefined) throw failure;
}

export function releaseNativeLists(port: object): void {
  const owner = owners.get(port);
  if (owner === undefined) return;
  owners.delete(port);
  liveOwners.delete(owner);
  owner.attempt = undefined;
  disposeEntries(owner, [...owner.entries]);
}

/** `root` is the chain's root instance (`chain.ts` "Root instances"); chain text repeats across roots. */
function keyOf(
  chain: readonly string[],
  site: SiteRecord,
  id = site.id,
  root = chainRootKey(chain),
): string {
  return JSON.stringify([root, chain, slotOfSiteRecord(site), id]);
}

/**
 * Reuse is limited to this synchronous installation. The same certified chain
 * translations as signal capture decide the successor address. No second site
 * matcher, counter pairing, or value cache survives the attempt.
 */
export function beginNativeListAttempt(
  port: object,
  plan: RuntimeSignalPlanV1,
  applicationPlan?: MigrationRowsForTranslation,
): () => void {
  const owner = owners.get(port);
  if (owner === undefined) return () => undefined;
  if (owner.attempt !== undefined) throw new Error("native list attempt already open");
  const candidates = new Map<Entry, string>();
  const anchors = migrationAnchorsOf(applicationPlan);
  for (const entry of owner.entries) {
    // Moves are anchored at the entry's root; a list in another root is never what they prove.
    if (!inMigrationDomain(chainRootDeclaration(entry.chain), anchors)) continue;
    const source = [...entry.chain, forItemLink(entry.site.id, { identity: 0 })];
    // No move is also the representation of missing predecessor observations.
    // Require the producer's exact list-placement proof, including unchanged
    // For paths; an ancestor prefix cannot authorize this list.
    if (
      !plan.moves.some(
        (move) =>
          move.to !== null &&
          move.from.length === source.length &&
          matchSitePath(source, move.from),
      )
    )
      continue;
    const translated = translateSourceChain(source, applicationPlan?.renames ?? [], plan.moves);
    if (translated === null) continue;
    const row = translated.at(-1)!;
    const id = row.slice(0, row.indexOf("["));
    const fact = plan.links.find(
      (link) =>
        link.declarationSlot === slotOfSiteRecord(entry.site) &&
        link.site === id &&
        link.kind === "for",
    );
    if (
      fact === undefined ||
      fact.placement.kind === "unproved" ||
      (fact.placement.kind === "passed-children" && !fact.placement.receiversSingleShot)
    )
      continue;
    candidates.set(
      entry,
      keyOf(translated.slice(0, -1), entry.site, id, chainRootKey(entry.chain)),
    );
  }
  // Freeze ambiguity at attempt entry. Disposal or an earlier claim must never
  // turn two predecessor instances at one address into a unique predecessor.
  const counts = new Map<string, number>();
  for (const key of candidates.values()) counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const [entry, key] of candidates) if (counts.get(key) !== 1) candidates.delete(entry);
  const attempt = { candidates, plan };
  owner.attempt = attempt;
  return () => {
    if (owner.attempt !== attempt) return;
    owner.attempt = undefined;
    disposeEntries(
      owner,
      [...owner.entries].filter((entry) => entry.held),
    );
  };
}

function makeEntry(
  book: NativeListOwner,
  component: (props: Props) => unknown,
  site: SiteRecord,
  props: Props,
  proof: string | undefined,
  parent: Owner,
  chain: readonly string[],
): Entry {
  const entry: Entry = {
    chain,
    site,
    component,
    proof,
    props,
    mapper: undefined,
    arity: undefined,
    keyed: undefined,
    hasFallback: false,
    fallbackActive: undefined,
    rendered: () => undefined,
    dispose: () => undefined,
    bump: () => undefined,
    boundary: new ClaimantBoundary(imageBoundaryKey(), parent),
    root: undefined,
    release: {},
    held: false,
  };
  try {
    runWithOwner(null, () =>
      createRoot(
        (dispose) => {
          entry.dispose = dispose;
          const root = getOwner()!;
          entry.root = root;
          linkRetainedRoot(root, parent);
          root._context = entry.boundary.context(parent._context);
          if (parent.id != null) root._idParent = parent;
          installChain(chain);
          const [revision, setRevision] = createSignal(0, { ownedWrite: true });
          entry.bump = () => {
            setRevision((n) => n + 1);
          };
          const view = new Proxy(
            {},
            {
              has(_target, property) {
                const present = Reflect.has(entry.props, property);
                if (property === "fallback") entry.hasFallback = present;
                return present;
              },
              get(_target, property) {
                if (property === "each" || property === "fallback") {
                  // Native computations copy context when created; a retained list
                  // must evaluate successor getters under its new parent context.
                  getOwner()!._context = entry.root!._context;
                }
                if (property === "fallback") {
                  const fallback = {};
                  entry.fallbackActive = fallback;
                  onCleanup(() => {
                    if (entry.fallbackActive === fallback) entry.fallbackActive = undefined;
                  });
                  // Return the exact value: mapArray uses its truthiness to decide
                  // whether the next empty pass recreates the fallback owner.
                  return withChain(entry.chain, () =>
                    withLink(siteLink(entry.site.id), entry.site, () =>
                      Reflect.get(entry.props, property, entry.props),
                    ),
                  );
                }
                if (property === "each") revision();
                const value = Reflect.get(entry.props, property, entry.props);
                if (property === "keyed") entry.keyed = value;
                if (property !== "children") return value;
                entry.mapper = value as Mapper;
                // Proxy the already-read function. Native sees its real arity, and
                // authored proxy traps are observed only when native reads them.
                return new Proxy(value as Mapper, {
                  get(target, property) {
                    const observed = Reflect.get(target, property, target);
                    if (property === "length") entry.arity = observed;
                    return observed;
                  },
                  apply(_target, receiver, args) {
                    const occurrence = ++nextOccurrence;
                    let seen: number | undefined;
                    const row = createMemo(
                      () => {
                        const current = revision();
                        // Mapper replacement disposes old slots after phase one. Carry
                        // only hosts already authorized by the active patch's write set.
                        if (seen !== undefined && current !== seen)
                          captureRetainedReclaims(getOwner()!);
                        seen = current;
                        getOwner()!._context = entry.root!._context;
                        return untrack(() =>
                          withChain(entry.chain, () =>
                            withLink(
                              forItemLink(entry.site.id, { identity: occurrence }),
                              entry.site,
                              () => Reflect.apply(entry.mapper!, receiver, args),
                            ),
                          ),
                        );
                      },
                      { transparent: true },
                    );
                    // A memo stores exceptions. Read now so native mapArray sees a
                    // failed mapper and aborts/disposes its staged rows atomically.
                    row();
                    return row;
                  },
                });
              },
            },
          );
          entry.rendered = component(view) as () => unknown;
        },
        parent.id == null ? { transparent: true } : { id: parent.id, transparent: true },
      ),
    );
  } catch (error) {
    entry.dispose();
    throw error;
  }
  book.entries.add(entry);
  return entry;
}

/** No authored key selector is invoked by this adapter. Solid owns reconciliation. */
export function nativeFor<P>(
  component: (props: P) => unknown,
  site: SiteRecord,
  descriptor?: ForRetentionDescriptor,
  owner?: NativeListOwner,
): (props: P) => unknown {
  const proof = descriptor === undefined ? undefined : JSON.stringify(descriptor.selectorPath);
  // Direct wrapAt callers have native lifetimes but no cross-install authority.
  const book = owner ?? { entries: new Set<Entry>(), attempt: undefined };
  const binding = component as (props: Props) => unknown;
  return (authored: P) => {
    const parent = getOwner();
    const chain = currentChain();
    if (parent === null) throw new Error("native For requires an owner");
    const key = keyOf(chain, site);
    const attempt = book.attempt;
    const slot = slotOfSiteRecord(site);
    const proved =
      attempt !== undefined &&
      slot !== undefined &&
      [
        ...resolvedChain(chain),
        {
          text: forItemLink(site.id, { identity: 0 }),
          record: { declarationSlot: slot, site: site.id },
        },
      ].every((link) => isLinkSingleShot(attempt.plan.links, link));
    const candidates = !proved
      ? []
      : [...attempt.candidates].filter(
          ([entry, target]) => entry.component === binding && target === key,
        );
    let entry = candidates.length === 1 ? candidates[0]![0] : undefined;
    let props = authored as Props;
    let activate: (() => void) | undefined;
    if (entry !== undefined) {
      book.attempt?.candidates.delete(entry); // One claim; repeated invocations never alias it.
      const hasFallback = "fallback" in props;
      const keyed = props.keyed;
      const equivalent =
        keyed === entry.keyed ||
        (typeof keyed === "function" &&
          typeof entry.keyed === "function" &&
          proof !== undefined &&
          proof === entry.proof);
      if (equivalent && hasFallback === entry.hasFallback && !entry.fallbackActive) {
        const reused = entry;
        reused.held = false;
        reused.chain = chain;
        reused.site = site;
        reused.boundary.retarget(parent);
        if (reused.root !== undefined) {
          linkRetainedRoot(reused.root, parent);
          reused.root._context = reused.boundary.context(parent._context);
          if (parent.id != null) reused.root._idParent = parent;
        }
        activate = () => {
          if (reused.mapper !== undefined) {
            const mapper = props.children as Mapper;
            const arity = mapper.length;
            if (arity > 1 !== reused.arity! > 1) {
              // A new index argument needs a new native map. Replay cached
              // observations internally, without re-reading authored getters.
              const original = props;
              const cachedMapper = new Proxy(mapper, {
                get: (target, p) => (p === "length" ? arity : Reflect.get(target, p, target)),
              });
              props = new Proxy(
                {},
                {
                  has: (_, p) => (p === "fallback" ? hasFallback : Reflect.has(original, p)),
                  get: (_, p) =>
                    p === "keyed"
                      ? keyed
                      : p === "children"
                        ? cachedMapper
                        : Reflect.get(original, p, original),
                },
              );
              drop(book, reused);
              entry = makeEntry(book, binding, site, props, proof, parent, chain);
              return;
            }
            reused.mapper = mapper;
            reused.arity = arity;
          }
          reused.props = props;
          reused.bump();
        };
      } else {
        // Changed native options remount. A currently empty fallback also
        // remounts: there are no row occurrences to carry, and native captures
        // the fallback result until that empty lifetime ends.
        // The native options reads above have already happened in native order.
        const original = props;
        props = new Proxy(
          {},
          {
            has: (_, p) => (p === "fallback" ? hasFallback : Reflect.has(original, p)),
            get: (_, p) => (p === "keyed" ? keyed : Reflect.get(original, p, original)),
          },
        );
        drop(book, entry);
        entry = undefined;
      }
    }
    entry ??= makeEntry(book, binding, site, props, proof, parent, chain);
    const release = {};
    entry.release = release;
    onCleanup(() => {
      if (entry === undefined || entry.release !== release) return;
      if (book.attempt !== undefined) entry.held = true;
      else drop(book, entry);
    });
    return () => {
      if (activate !== undefined) {
        const run = activate;
        activate = undefined;
        run();
        entry!.release = release;
      }
      return entry!.rendered();
    };
  };
}
