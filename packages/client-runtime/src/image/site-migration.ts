// Apply the certified current-executor application plan to identities actually live in this
// document. This module knows nothing about ASTs or source spans, performs no correspondence
// matching, and installs no mutation while planning.

import {
  siteLink,
  showLink,
  type CurrentClientApplicationPlanV1,
  type CurrentClientRuntimeLinkV1,
  type CurrentClientRuntimePathV1,
  type SiteId,
  type SiteOccupancyKey,
  type SlotId,
} from "@karst/atlas";
import { isPermanentReactiveHalt } from "solid-js/instrument";

/**
 * The structural rows of a certified plan, plus what identifies the root instances they address.
 *
 * Every row path is anchored at the root the compiler walked from: the entry carrier's body
 * (`emit-revision-core.ts` `walkDeclaration`). Another root instance (a Router-placed route
 * component, an island, a `Dynamic` component) can have the same chain TEXT, because site ids are
 * numbered per declaration, but no row names its sites. Applied there by text, a row for the entry's
 * own `<Show>` at `s2` removed a Router-placed panel's `<Show>` at `s2` with the patch reported
 * `landed`. `anchors` is the set of declarations whose root instances the rows address; a live
 * chain in any other root is outside the migration domain.
 */
export type MigrationRows = Pick<CurrentClientApplicationPlanV1, "renames" | "disposals"> & {
  readonly bindings?: CurrentClientApplicationPlanV1["bindings"];
  /** Overrides the derivation below: a caller that filtered the rows keeps the full plan's anchors. */
  readonly anchors?: ReadonlySet<SlotId>;
};

/**
 * The declarations whose root instances this plan's rows are anchored at: whoever owns a
 * depth-one runtime path. Only the entry carrier's own sites are at depth one, and any deeper row
 * implies a depth-one binding or disposal of its first link, so a complete plan names exactly the
 * carrier. An unrooted (harness) chain is always in the domain.
 */
export function migrationAnchors(plan: MigrationRowsForTranslation): ReadonlySet<SlotId> {
  if (plan.anchors !== undefined) return plan.anchors;
  const anchors = new Set<SlotId>();
  for (const row of plan.bindings ?? [])
    if (row.runtimePath.length === 1) anchors.add(row.declarationSlot);
  for (const row of plan.renames) {
    if (row.from.length === 1 || row.to.length === 1) anchors.add(row.declarationSlot);
  }
  for (const row of plan.disposals ?? [])
    if (row.path.length === 1) anchors.add(row.declarationSlot);
  return anchors;
}

/** What translating a chain needs from a plan: its renames and whatever anchors them. */
export type MigrationRowsForTranslation = Pick<MigrationRows, "renames" | "bindings" | "anchors"> &
  Partial<Pick<MigrationRows, "disposals">>;

const NO_ANCHORS: ReadonlySet<SlotId> = new Set();

/**
 * The anchors of an optional plan. Without a plan, no rooted chain is in the domain: signal-plan
 * moves are anchored exactly like plan rows, and nothing then says at which root.
 */
export function migrationAnchorsOf(
  plan: MigrationRowsForTranslation | undefined,
): ReadonlySet<SlotId> {
  return plan === undefined ? NO_ANCHORS : migrationAnchors(plan);
}

/** Whether a live chain whose root was started by `root` (undefined: unrooted) is in the domain. */
export function inMigrationDomain(root: SlotId | undefined, anchors: ReadonlySet<SlotId>): boolean {
  return root === undefined || anchors.has(root);
}

/**
 * Whether one live chain link is the link this pattern denotes.
 *
 * `site` and `show` have no runtime tail and compare exactly. `for` and `index` do: the tail is
 * the client's row key or ordinal, and it is matched by shape rather than by value because the
 * server does not know it.
 */
export function matchSiteLink(link: string, pattern: CurrentClientRuntimeLinkV1): boolean {
  if (pattern.kind === "site") return link === siteLink(pattern.site as SiteId);
  if (pattern.kind === "show") return link === showLink(pattern.site as SiteId, pattern.branch);
  if (pattern.kind === "for") {
    return (
      link.length > pattern.site.length + 1 &&
      link.startsWith(`${pattern.site}[`) &&
      link.endsWith("]")
    );
  }
  if (!link.startsWith(`${pattern.site}#`)) return false;
  const tail = link.slice(pattern.site.length + 1);
  return /^[0-9]+$/.test(tail);
}

/**
 * Apply the roster's renames to one live instance chain.
 *
 * `undefined` means no rename applies - the caller keeps the chain it has, which is the ordinary
 * case and must stay allocation-free. Otherwise a NEW frozen array: `chain[i]` keeps its runtime
 * tail for `i < from.length`, and every link past the renamed prefix is copied verbatim. One
 * rename is applied, the longest that matches; see `renameFor` for why nesting makes that the
 * rule rather than a tie-break.
 *
 * This is the whole seam the stable host owners and the hoisted-child owners migrate through.
 * They hold their own key maps and call this once per key; there is no second traversal of the
 * tree and no occupancy-book structure they have to borrow.
 */
export function rewriteChain(
  chain: readonly string[],
  plan: Pick<CurrentClientApplicationPlanV1, "renames">,
): readonly string[] | undefined {
  let selected: CurrentClientApplicationPlanV1["renames"][number] | undefined;
  let selectedKey = "";
  for (const rename of plan.renames) {
    if (!matchSitePath(chain, rename.from)) continue;
    const key = JSON.stringify(rename.from);
    if (
      selected === undefined ||
      rename.from.length > selected.from.length ||
      (rename.from.length === selected.from.length && key < selectedKey)
    ) {
      selected = rename;
      selectedKey = key;
    }
  }
  if (selected === undefined) return undefined;
  const next = [...chain];
  for (let index = 0; index < selected.from.length; index += 1) {
    const from = selected.from[index]!;
    const to = selected.to[index]!;
    const link = chain[index]!;
    if (to.kind === "site") next[index] = siteLink(to.site as SiteId);
    else if (to.kind === "show") next[index] = showLink(to.site as SiteId, to.branch);
    else next[index] = `${to.site}${link.slice(from.site.length)}`;
  }
  return Object.freeze(next);
}

/** Rewrite one declaration/binder occupancy key through the certified plan. */
export function rewriteSiteOccupancyKey(
  key: SiteOccupancyKey,
  plan: Pick<CurrentClientApplicationPlanV1, "renames">,
): SiteOccupancyKey | undefined {
  const at = key.indexOf("@");
  if (at < 0) return undefined;
  const tail = key.slice(at + 1);
  const chain = tail.length === 0 ? [] : tail.split("/");
  const rewritten = rewriteChain(chain, plan);
  return rewritten === undefined
    ? undefined
    : (`${key.slice(0, at)}@${rewritten.join("/")}` as SiteOccupancyKey);
}

/**
 * One patch's host/child occupancy identity operations. Parks (lifted disposals) commit only after
 * settlement; rollback inverts only recorded moves, then restores parked occupants.
 *
 * Apply records after each owner succeeds so a throw in a later owner rolls back what already
 * landed. A throw inside one owner restores that owner itself and leaves this journal untouched
 * for it. Rollback attempts every revert and park restore even if one throws, then surfaces the
 * first failure. Commit attempts every parked commit callback the same way. `closed` is set only
 * after that loop so later ops are not left unrun. A failed rollback is remembered: a later
 * rollback rethrows that same failure instead of succeeding as a no-op, so restoreLastGood can
 * still surface the terminal identity error after an in-drain revert. A later commit stays a
 * no-op so parked disposals cannot commit after a failed rollback. A permanent reactive halt
 * propagates immediately and does not close.
 */
export interface MigrationJournal {
  park(restore: () => void, commit: () => void): void;
  move(revert: () => void): void;
  rollback(): void;
  commit(): void;
}

type JournalOp =
  | { readonly kind: "park"; readonly restore: () => void; readonly commit: () => void }
  | { readonly kind: "move"; readonly revert: () => void };

export function createMigrationJournal(): MigrationJournal {
  const ops: JournalOp[] = [];
  let closed = false;
  let rollbackFailure: unknown;
  return {
    park(restore, commit) {
      if (closed) return;
      ops.push({ kind: "park", restore, commit });
    },
    move(revert) {
      if (closed) return;
      ops.push({ kind: "move", revert });
    },
    rollback() {
      if (closed) {
        if (rollbackFailure !== undefined) throw rollbackFailure;
        return;
      }
      let firstError: unknown;
      for (let i = ops.length - 1; i >= 0; i -= 1) {
        try {
          const op = ops[i]!;
          if (op.kind === "move") op.revert();
          else op.restore();
        } catch (error) {
          if (isPermanentReactiveHalt(error)) throw error;
          if (firstError === undefined) firstError = error;
        }
      }
      closed = true;
      if (firstError !== undefined) {
        rollbackFailure = firstError;
        throw firstError;
      }
    },
    commit() {
      if (closed) return;
      let firstError: unknown;
      for (const op of ops) {
        if (op.kind !== "park") continue;
        try {
          op.commit();
        } catch (error) {
          if (isPermanentReactiveHalt(error)) throw error;
          if (firstError === undefined) firstError = error;
        }
      }
      closed = true;
      if (firstError !== undefined) throw firstError;
    },
  };
}

export interface SiteMigrationPlan {
  readonly moves: readonly { readonly from: SiteOccupancyKey; readonly to: SiteOccupancyKey }[];
  readonly disposed: readonly SiteOccupancyKey[];
  /** Closed: the certified plan has no ambiguity arm. */
  readonly refusals: readonly [];
  /**
   * Two live occupancy identities renamed onto one key, or a rename onto a key that is live and
   * is neither renamed away nor disposed by this same plan. A dispose-plus-rename onto the vacated
   * key is ordinary (remove a declaration, later ordinals move up) and is not a collision.
   * Non-empty => the caller installs NOTHING, exactly as `applyHostMigration` already does with
   * `HostMigrationPlan.collisions` (`stable-host.ts`).
   *
   * WITHOUT THIS THE PLAN LOSES OCCUPANCY IN SILENCE. Apply is `Map.set`, so a second write to one
   * destination keeps the second occupant and drops the first, while `moves` still reports both
   * migrations as having succeeded and `refusals` stays empty. Which occupant survives depends on
   * snapshot iteration order. Canonical plan validation prevents it, while this live check protects
   * the lifecycle boundary from a malformed in-process caller.
   */
  readonly collisions: readonly {
    readonly from: SiteOccupancyKey;
    readonly to: SiteOccupancyKey;
  }[];
}

/**
 * Decide what happens to every live occupancy key under the certified application plan. Every
 * path is a prefix pattern, so a disposal covers its whole live subtree. A row that matches
 * nothing live is not an error; liveness belongs to this document.
 */
export function planSiteMigration(
  plan: Pick<CurrentClientApplicationPlanV1, "renames" | "disposals">,
  occupancy: Iterable<SiteOccupancyKey>,
): SiteMigrationPlan {
  const keys = [...occupancy];
  const moves: { from: SiteOccupancyKey; to: SiteOccupancyKey }[] = [];
  const disposed: SiteOccupancyKey[] = [];
  const targets = new Map<SiteOccupancyKey, SiteOccupancyKey[]>();
  const split = (key: SiteOccupancyKey) => {
    const at = key.indexOf("@");
    if (at < 0) return undefined;
    const tail = key.slice(at + 1);
    return { head: key.slice(0, at), chain: tail.length === 0 ? [] : tail.split("/") };
  };
  for (const key of new Set(keys)) {
    const parts = split(key);
    if (parts === undefined) continue;
    if (plan.disposals.some((row) => matchSitePath(parts.chain, row.path))) {
      disposed.push(key);
      continue;
    }
    const chain = rewriteChain(parts.chain, plan);
    if (chain === undefined) continue;
    const to = `${parts.head}@${chain.join("/")}` as SiteOccupancyKey;
    moves.push({ from: key, to });
    targets.set(to, [...(targets.get(to) ?? []), key]);
  }
  const goingAway = new Set<SiteOccupancyKey>([...moves.map((row) => row.from), ...disposed]);
  const occupied = new Set(keys);
  const collisions: { from: SiteOccupancyKey; to: SiteOccupancyKey }[] = [];
  for (const [to, sources] of targets) {
    if (sources.length === 1 && (!occupied.has(to) || goingAway.has(to))) continue;
    for (const from of sources) collisions.push({ from, to });
  }
  moves.sort((left, right) => (left.from < right.from ? -1 : left.from > right.from ? 1 : 0));
  disposed.sort();
  collisions.sort((left, right) => (left.from < right.from ? -1 : left.from > right.from ? 1 : 0));
  return {
    moves: Object.freeze(moves.map((row) => Object.freeze(row))),
    disposed: Object.freeze(disposed),
    refusals: Object.freeze([]),
    collisions: Object.freeze(collisions.map((row) => Object.freeze(row))),
  };
}

/** Whether `path` is a prefix pattern of this live chain. Shared with the signal-continuity join. */
export function matchSitePath(chain: readonly string[], path: CurrentClientRuntimePathV1): boolean {
  return (
    path.length > 0 &&
    path.length <= chain.length &&
    path.every((pattern, index) => matchSiteLink(chain[index]!, pattern))
  );
}
