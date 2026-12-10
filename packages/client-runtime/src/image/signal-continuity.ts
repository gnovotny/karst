// The pure runtime half of signal correspondence (client-delivery.md, Runtime signal continuity).
//
// The project service decided the static half: for each successor origin, `predecessor` says whether the
// declaration is continuous and, if so, which predecessor origin it continues. This module decides
// the dynamic half at `_$origin`, before the successor pair is read: does exactly one live
// predecessor value belong to this target, provably, at this point in the live chain?
//
// It is pure. No Solid, no DOM, no module state, no live value is read here. It sees only the
// successor plan, the live chain the caller already resolved, and the sources captured at attempt
// entry, and it returns one decision. Slots, owners, hosts, children and DOM are the installer's
// business; nothing here inspects or mentions them.

import {
  isSingleShotLink,
  showLink,
  siteLink,
  type ChainLinkFactV1,
  type ChainMoveV1,
  type CurrentClientRuntimePathV1,
  type RuntimeSignalPlanV1,
  type SignalOriginV1,
  type SiteId,
} from "@karst/atlas";

import { liveOriginKey, type LiveSignalOrigin, type ResolvedChainLink } from "./signal-origin";
import {
  inMigrationDomain,
  matchSiteLink,
  matchSitePath,
  migrationAnchorsOf,
  type MigrationRowsForTranslation,
} from "./site-migration";

/**
 * The closed reset reasons, including the bounded-store-capture reset and the function-valued
 * signal reset.
 */
type SignalResetReason =
  | "capture-budget-exceeded"
  | "function-value"
  | "explicit-policy-reset"
  | "unmatched-source"
  | "unmatched-target"
  | "untagged-creation"
  | "ambiguous-origin"
  | "non-bijective-origin"
  | "kind-incompatible"
  | "state-incompatible"
  | "dynamic-key-changed"
  | "retained-chain-reset";

/**
 * What the caller does with the pair it is about to return.
 *
 * `contradiction` is a single-shot contradiction, never a reset and never a second transfer: the
 * first claimant keeps the seeded value, this twin initializes normally, and the installer reports
 * `KST_SIGNAL_INSTALLATION_INCONSISTENT` `single-shot-contradicted`. It carries the key so the report can name the group it
 * contradicts.
 */
export type SignalContinuityDecision =
  | { readonly kind: "transfer"; readonly sourceKey: string }
  | { readonly kind: "reset"; readonly reason: SignalResetReason }
  | { readonly kind: "contradiction"; readonly sourceKey: string };

/**
 * One live predecessor origin, captured at attempt entry and already translated forward.
 *
 * `chain` is successor chain text: the predecessor registered under the predecessor image's chain,
 * and `capturedSourceOf` rewrites it through `applicationPlan.renames` so the join can compare it
 * with the successor chain the executing body actually produces.
 */
export interface CapturedSignalSource {
  readonly declarationSlot: LiveSignalOrigin["declarationSlot"];
  readonly originId: string;
  readonly chain: readonly string[];
  /** The predecessor's root instance key (`LiveSignalOrigin.rootKey`); absent reads as unrooted. */
  readonly rootKey?: string;
}

/** The plan fields the matcher reads. A whole `RuntimeSignalPlanV1` satisfies it. */
export type SignalContinuityPlan = Pick<RuntimeSignalPlanV1, "origins" | "links">;

/** The live coordinates of the target being decided: the executing origin and its resolved chain. */
export type SignalContinuityTarget = Pick<
  LiveSignalOrigin,
  "declarationSlot" | "originId" | "chain"
> &
  Partial<Pick<LiveSignalOrigin, "rootKey">>;

export interface SignalContinuityInput {
  /** The SUCCESSOR plan: the image whose body is executing now. */
  readonly plan: SignalContinuityPlan;
  readonly target: SignalContinuityTarget;
  /** Every source captured at attempt entry, in any order. */
  readonly sources: readonly CapturedSignalSource[];
  /** Source keys that already received a transfer in this reveal (the contradiction detector). */
  readonly claimed: ReadonlySet<string>;
}

/**
 * The key a captured source joins under: its root instance key, then the live index's spelling.
 * Chain text is relative to a root, so the root is part of the join (`chain.ts` "Root instances").
 * A root key starts with NUL and a declaration slot never does, so the two cannot alias.
 */
export function capturedSourceKey(source: CapturedSignalSource): string {
  return joinKey(source.rootKey, source.declarationSlot, source.originId, source.chain);
}

function joinKey(
  rootKey: string | undefined,
  declarationSlot: LiveSignalOrigin["declarationSlot"],
  originId: string,
  chain: readonly string[],
): string {
  return `${rootKey ?? ""}${liveOriginKey(declarationSlot, originId, chain)}`;
}

/**
 * Translate one captured predecessor chain into successor chain text.
 *
 * TWO CANDIDATE TABLES, ONE SELECTION. `applicationPlan.renames` pairs runtime paths of equal
 * length for a certified `preserve` row: the placement kept its shape and only its site tokens
 * moved. `plan.moves` says what became of every other predecessor placement — a translation
 * for one the successor still has, `to: null` for one it does not. `<Editor />` becoming
 * `<Card><Editor /></Card>` turns `s3` into `s3/s4`, which no rename can express because a DOM host
 * that gains a link really did move under a new parent and is disposed instead. Both tables say the
 * same kind of thing about a live chain, so they are searched together and exactly ONE row is
 * applied: the longest matching `from` prefix, ties broken by the rendered path, which is
 * `rewriteChain`'s own spelling. A chain no row matches is returned unchanged, allocation-free,
 * which is the ordinary case.
 *
 * RETIREMENT returns `null`: this predecessor chain has no successor spelling at all, so the
 * captured value must not be filed anywhere. Longest-prefix selection decides between a retirement
 * and a translation exactly as it decides between two translations, so a more specific move still
 * wins over a shorter retirement and a more specific retirement still wins over a shorter move.
 *
 * APPLYING A ROW. The chain's prefix of length `from.length` is replaced by `to`: a `site` link is
 * spelled `siteLink(site)`, a `show` link `showLink(site, branch)`, and the k-th `for`/`index` link
 * of `to` takes the runtime tail — the row key or the ordinal text — of the k-th `for`/`index` link
 * of the matched prefix. Links past the prefix are copied verbatim. Because a move's dynamic links
 * agree pairwise with its predecessor's (the codec refuses anything else), no key or ordinal is
 * ever invented here; only plain `site` links may appear or disappear.
 *
 * Slot ids and origin tokens are NOT translated. They are the predecessor's own coordinates, which
 * is exactly what `predecessor` in the successor plan names.
 */
export function translateSourceChain(
  chain: readonly string[],
  renames: readonly {
    readonly from: CurrentClientRuntimePathV1;
    readonly to: CurrentClientRuntimePathV1;
  }[],
  moves: readonly ChainMoveV1[],
): readonly string[] | null {
  let selected: ChainMoveV1 | undefined;
  let selectedKey = "";
  const consider = (row: ChainMoveV1): void => {
    if (!matchSitePath(chain, row.from)) return;
    const key = JSON.stringify(row.from);
    if (
      selected === undefined ||
      row.from.length > selected.from.length ||
      (row.from.length === selected.from.length && key < selectedKey)
    ) {
      selected = row;
      selectedKey = key;
    }
  };
  for (const row of renames) consider(row);
  for (const row of moves) consider(row);
  if (selected === undefined) return chain;
  const { from, to } = selected;
  if (to === null) return null;
  const tails: string[] = [];
  for (let index = 0; index < from.length; index += 1) {
    const link = from[index]!;
    if (link.kind === "for" || link.kind === "index") {
      tails.push(chain[index]!.slice(link.site.length));
    }
  }
  const next: string[] = [];
  let dynamic = 0;
  for (const link of to) {
    if (link.kind === "site") next.push(siteLink(link.site as SiteId));
    else if (link.kind === "show") next.push(showLink(link.site as SiteId, link.branch));
    else next.push(`${link.site}${tails[dynamic++] ?? ""}`);
  }
  for (let index = from.length; index < chain.length; index += 1) next.push(chain[index]!);
  return Object.freeze(next);
}

/**
 * Translate one live predecessor origin into a captured source.
 *
 * The captured value must be findable under the chain the executing successor body will really
 * produce, so the predecessor's chain text is translated forward through the successor's renames
 * and chain moves. See {@link translateSourceChain}.
 *
 * `null` means the plan RETIRED this placement: it has no successor spelling, so the value is not
 * captured at all and no target can join it. The target then resets with its ordinary no-source
 * reason.
 */
export function capturedSourceOf(
  origin: SignalContinuityTarget & Pick<LiveSignalOrigin, "rootDeclaration">,
  applicationPlan: MigrationRowsForTranslation | undefined,
  moves: readonly ChainMoveV1[] | undefined,
): CapturedSignalSource | null {
  const text = origin.chain.map((link) => link.text);
  // Renames and moves are anchored at the entry's root. Another root's equal chain text is not the
  // placement they name, so its origin is captured under its own, unchanged text.
  const chain = inMigrationDomain(origin.rootDeclaration, migrationAnchorsOf(applicationPlan))
    ? translateSourceChain(text, applicationPlan?.renames ?? [], moves ?? [])
    : text;
  if (chain === null) return null;
  return Object.freeze({
    declarationSlot: origin.declarationSlot,
    originId: origin.originId,
    chain: Object.freeze(chain),
    ...(origin.rootKey ? { rootKey: origin.rootKey } : {}),
  });
}

/**
 * Decide one target, once, before its first read: there is no second pass.
 *
 * The order: the origin must be in the plan, its declaration must be continuous, the
 * origin must be transferable, every chain link must be single-shot, and exactly one unclaimed
 * captured source must join.
 */
export function decideSignalContinuity(input: SignalContinuityInput): SignalContinuityDecision {
  const { plan, target, sources, claimed } = input;

  // A token the roster could not address is absent from `origins` (emission is decided by
  // import provenance alone): an untagged creation, not a defect.
  const origin = findOrigin(plan.origins, target.declarationSlot, target.originId);
  if (origin === undefined) return reset("untagged-creation");

  // The project service already decided the static half; its reason is returned unchanged.
  if (origin.predecessor.kind === "none") return reset(origin.predecessor.reason);
  const predecessor = origin.predecessor;

  // `transferable` is false for a function-argument (writable computed) signal: the value the
  // target holds is not a plain signal state. The KST_SIGNAL_STATE_REINITIALIZED reason list has no "not-transferable",
  // and derived handlers, computeds, templates, resources and effects are not transfer subjects
  // (docs/specs/client-delivery.md, Runtime signal continuity) - a target of the wrong kind. `kind-incompatible`
  // is that reason; `state-incompatible` is for an unequal fingerprint or a store seed refused for shape, and
  // `unmatched-target` for a target with no counterpart at all, neither of which is the case here.
  if (!origin.transferable) return reset("kind-incompatible");

  const chainText = target.chain.map((link) => link.text);
  // Uniqueness before first read is one bit per link. A single unproved link resets the whole
  // group, including its first target, and the live chain is never a fallback for it (two reads of
  // one `props.children` produce the identical chain).
  if (!target.chain.every((link) => isLinkSingleShot(plan.links, link))) {
    return reset("ambiguous-origin");
  }

  // The join key is (predecessor origin, translated chain). A `for` link needs a distinct live key
  // and gets it by construction: the row key is inside the chain text, so two rows of one site are
  // two different keys, and two rows that collide on one key are two sources under one key, caught
  // below as `non-bijective-origin`.
  // The predecessor sat in the target's own root instance: a re-created bare mount is a new root.
  const key = joinKey(target.rootKey, predecessor.declarationSlot, predecessor.originId, chainText);
  let matched = 0;
  for (const source of sources) if (capturedSourceKey(source) === key) matched += 1;

  if (matched === 0) {
    return reset(
      movedDynamicKey(sources, predecessor, target.rootKey, chainText, claimed)
        ? "dynamic-key-changed"
        : "unmatched-source",
    );
  }
  // The count was already wrong before execution, so no seed may happen at all.
  if (matched > 1) return reset("non-bijective-origin");
  // A second claimant of a transferred group is a false single-shot fact, reported as
  // `KST_SIGNAL_INSTALLATION_INCONSISTENT` `single-shot-contradicted`. It is never a reset and never a second transfer.
  if (claimed.has(key)) return { kind: "contradiction", sourceKey: key };
  return { kind: "transfer", sourceKey: key };
}

const reset = (reason: SignalResetReason): SignalContinuityDecision => ({ kind: "reset", reason });

function findOrigin(
  origins: readonly SignalOriginV1[],
  declarationSlot: string,
  originId: string,
): SignalOriginV1 | undefined {
  return origins.find(
    (row) => row.declarationSlot === declarationSlot && row.originId === originId,
  );
}

/**
 * Whether one live chain link is denoted by one emitted fact.
 *
 * `ChainLinkFactV1` carries no `show` branch, so a `show` fact matches either branch. Everything
 * else compares by the shared `matchSiteLink` spelling, which also checks the kind: a `for` fact
 * does not match a bare site link, and an `index` fact does not match a `for` link.
 */
function factDenotes(fact: ChainLinkFactV1, text: string): boolean {
  if (fact.kind === "show") {
    return (
      matchSiteLink(text, { kind: "show", site: fact.site, branch: true }) ||
      matchSiteLink(text, { kind: "show", site: fact.site, branch: false })
    );
  }
  return matchSiteLink(text, { kind: fact.kind, site: fact.site });
}

/**
 * The facts that decide one live link.
 *
 * With a side-table record the link resolves to exactly the `(declarationSlot, site)` row that
 * built it - the reason the record exists at all, since site ids repeat across the declarations of
 * one module. Without one, every row that could have spelled this link
 * is one group, and the group is single-shot only when all of them are. Both arms fail closed: an
 * empty result is not single-shot.
 */
function factsForLink(
  links: readonly ChainLinkFactV1[],
  link: ResolvedChainLink,
): readonly ChainLinkFactV1[] {
  const record = link.record;
  if (record !== null) {
    const row = links.find(
      (fact) => fact.declarationSlot === record.declarationSlot && fact.site === record.site,
    );
    return row !== undefined && factDenotes(row, link.text) ? [row] : [];
  }
  return links.filter((fact) => factDenotes(fact, link.text));
}

export function isLinkSingleShot(
  links: readonly ChainLinkFactV1[],
  link: ResolvedChainLink,
): boolean {
  const facts = factsForLink(links, link);
  return facts.length > 0 && facts.every(isSingleShotLink);
}

/** The site of a `for` link (`s3[key]`), or `undefined` when the text is not one. */
function forSiteOf(text: string): string | undefined {
  const open = text.indexOf("[");
  if (open <= 0) return undefined;
  const site = text.slice(0, open);
  return matchSiteLink(text, { kind: "for", site }) ? site : undefined;
}

/**
 * Whether this target is one row whose key changed rather than a row that was added.
 *
 * A candidate is a live source of the same predecessor origin sitting at the same place in the
 * tree under another key: every link equal, except one or more `for` links at the same site whose
 * key text differs, and at least one such difference.
 *
 * Exactly one unclaimed candidate is required, because nothing else distinguishes the two
 * situations. With rows `a`, `b`, `c` live and a target at `d`, every one of them is a candidate
 * and `d` is an addition. With one row live at `a` and a target at `b`, `a` is the only candidate
 * and its key changed - unless `a` was already claimed by its own target this reveal, which makes
 * the target an addition again. Both outcomes are resets and neither seeds anything; the reason is
 * only what the continuity report shows the author. It is therefore stable on the decision and not
 * on the label: a target executing before the sibling that claims its key reads as a key change.
 */
function movedDynamicKey(
  sources: readonly CapturedSignalSource[],
  predecessor: { readonly declarationSlot: string; readonly originId: string },
  rootKey: string | undefined,
  chainText: readonly string[],
  claimed: ReadonlySet<string>,
): boolean {
  const candidates = sources.filter(
    (source) =>
      (source.rootKey ?? "") === (rootKey ?? "") &&
      source.declarationSlot === predecessor.declarationSlot &&
      source.originId === predecessor.originId &&
      differsOnlyByForKey(chainText, source.chain),
  );
  return candidates.length === 1 && !claimed.has(capturedSourceKey(candidates[0]!));
}

function differsOnlyByForKey(target: readonly string[], source: readonly string[]): boolean {
  if (target.length !== source.length) return false;
  let changed = false;
  for (let index = 0; index < target.length; index += 1) {
    const here = target[index]!;
    const there = source[index]!;
    if (here === there) continue;
    const site = forSiteOf(here);
    if (site === undefined || site !== forSiteOf(there)) return false;
    changed = true;
  }
  return changed;
}
