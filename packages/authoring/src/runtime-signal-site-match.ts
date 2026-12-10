// The signal-only authored-site matcher.
//
// WHY A SECOND MATCHER EXISTS. The certifier in `@karst/atlas` pairs JSX rows inside an edited
// declaration, but only among one parent's children: a wrap leaves `<Editor />` under a new
// parent, where no certifier pool holds both editors. Meanwhile the runtime site ids are positional
// per declaration, so wrapping `<Editor />` turns `s3` into `s3/s4`. Without a pairing rule the
// draft resets on an ordinary edit.
//
// Its component heads compare by declaration continuity (the name contract) alone. The certifier also accepts an `equal` pair
// (`siteContinuousDeclarationCorrespondence`), which adds only renamed or moved declarations with
// unchanged content; their certified `preserve` rows are seeded in step 0 either way, and a signal
// never transfers across a rename.
//
// WHAT THIS IS NOT. It produces nothing that admits or certifies anything. Certificates, the
// application plan, DOM host pairing and the certifier's own behaviour are untouched; its only
// consumer is `RuntimeSignalPlanV1.moves`, which says where a live signal's chain text moved to (or
// that it is retired). A wrong pair here cannot transfer state on its own: the signal plan's origin
// half, the fingerprint, the single-shot chain facts and the runtime's one-live-source-per-key rule
// all still have to agree.
//
// THE RULE. Element rows are in scope when their whole enclosing declaration chain is continuous
// (preserved, or broken by the name contract), and containers pair through that same verified
// declaration correspondence. Then:
//
//   0. seed with the certifier's own preserved element rows; they take precedence and are never
//      re-paired. A certified `break` element pair is not seeded: inside an edited declaration the
//      certifier's shallow fallback pairs heads that differ (a wrap pairs `<Editor />` with the new
//      `<Card>`), and such a pair carries no signal, so it must not hide the real editor from step 1
//      or 2;
//   1. walk top-down. Pools open at a paired container's root and under each paired element pair
//      whose heads are equal. In a pool, lock only singleton buckets at rung (a) equal head, then
//      (b) plus content-free descendant topology, then (c) plus the static-attribute digest, and
//      return to rung (a) after any later-rung lock. No shallow fallback: a pair with different
//      heads cannot recurse and is useless here;
//   2. wrap/unwrap fallback: bucket the rows still unpaired by (nearest paired ancestor PAIR,
//      roleShape-free head), lock singleton buckets, re-run step 1 under them, repeat;
//   3. everything else is unpaired, and an unpaired predecessor placement is RETIRED.
//
// Nothing here pairs by position, ordinal, span, content id or equal count.

import {
  authoredDeclarationRefKey,
  authoredSiteRefKey,
  compareAuthoredSiteRefs,
  continuousDeclarationCorrespondence,
  continuousTransitionEvidence,
  elementClass,
  roleShape,
  type AuthoredSiteRef,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterRow,
  type DeclarationCorrespondence,
  type DirectAuthoredSiteTransitionRow,
} from "@karst/atlas";

export { continuousTransitionEvidence };

type AuthoredElementRow = Extract<AuthoredSiteRosterRow, { readonly kind: "element" }>;
type PairedTransitionRow = Extract<
  DirectAuthoredSiteTransitionRow,
  { readonly kind: "preserve" | "break" }
>;

// Reuse keys owned by frozen roster snapshots and refs; mutable refs still take the codec path.
export const refKey = authoredSiteRefKey;
export const declarationRefKey = authoredDeclarationRefKey;

type Side = "previous" | "next";

interface SideIndex {
  readonly rows: ReadonlyMap<string, AuthoredSiteRosterRow>;
  readonly elements: readonly AuthoredElementRow[];
  readonly children: ReadonlyMap<string, readonly AuthoredElementRow[]>;
  /** Element row key -> its continuous declaration-chain identity, or undefined when broken. */
  readonly chain: ReadonlyMap<string, string>;
  readonly topology: ReadonlyMap<string, string>;
  readonly attributes: ReadonlyMap<string, string>;
}

interface DeclarationPairs {
  /** Declaration correspondence keyed by its previous endpoint, for component heads. */
  readonly byPrevious: ReadonlyMap<string, DeclarationCorrespondence>;
  readonly byNext: ReadonlyMap<string, DeclarationCorrespondence>;
  /** Continuous declaration ROW pairs, keyed by each endpoint. */
  readonly rowNextByPrevious: ReadonlyMap<string, AuthoredSiteRef>;
  readonly rowPreviousByNext: ReadonlyMap<string, AuthoredSiteRef>;
}

function modulePathOf(row: AuthoredSiteRosterRow): string {
  return row.ref.container.kind === "module"
    ? row.ref.container.modulePath
    : row.ref.container.declaration.modulePath;
}

/**
 * The continuous declaration-chain identity of one row: the module path plus every enclosing
 * DECLARATION row's continuous pair, nearest first. Both sides spell a pair the same way, so two
 * rows share a pool only when their whole container chains correspond. `undefined` means some
 * enclosing declaration is not continuous, and the row is out of scope entirely.
 */
function chainIdentityOf(
  row: AuthoredSiteRosterRow,
  side: Side,
  rows: ReadonlyMap<string, AuthoredSiteRosterRow>,
  pairs: DeclarationPairs,
): string | undefined {
  const steps: string[] = [];
  let parentRef = row.sourceParent;
  for (let depth = 0; parentRef !== null; depth += 1) {
    if (depth > rows.size) throw new TypeError("runtime signal site rows do not terminate");
    const parent = rows.get(refKey(parentRef));
    if (parent === undefined) {
      throw new TypeError("runtime signal site row lacks its enclosing row");
    }
    if (parent.kind === "declaration") {
      const key = refKey(parent.ref);
      const counterpart =
        side === "previous" ? pairs.rowNextByPrevious.get(key) : pairs.rowPreviousByNext.get(key);
      if (counterpart === undefined) return undefined;
      steps.push(
        side === "previous" ? `${key}>${refKey(counterpart)}` : `${refKey(counterpart)}>${key}`,
      );
    }
    parentRef = parent.sourceParent;
  }
  return JSON.stringify([modulePathOf(row), steps]);
}

/**
 * The head two rows compare on, with the name-contract component rule.
 *
 * The certifier's `comparisonHead` joins two component bindings only on an `identity: "equal"`
 * declaration pair, which no edited component ever has. Here the pair is joined whenever the
 * declaration correspondence is continuous, so `<Editor />` still compares equal to `<Editor />`
 * after the editor's body was edited. An unpaired or non-continuous binding gets a side-specific
 * value and therefore cannot compare equal to anything.
 */
function comparisonHead(row: AuthoredElementRow, side: Side, pairs: DeclarationPairs): string {
  switch (row.head.kind) {
    case "intrinsic":
      return JSON.stringify(["intrinsic", row.head.tag]);
    case "control-flow":
      return JSON.stringify(["control-flow", row.head.binding]);
    case "fragment":
      return JSON.stringify(["fragment"]);
    case "lexical":
      return JSON.stringify(["lexical", row.head.name, row.head.members ?? []]);
    case "component": {
      const key = declarationRefKey(row.head.binding);
      const pair = side === "previous" ? pairs.byPrevious.get(key) : pairs.byNext.get(key);
      if (pair !== undefined && continuousDeclarationCorrespondence(pair)) {
        return JSON.stringify([
          "component-pair",
          declarationRefKey(pair.previous),
          declarationRefKey(pair.next),
          row.head.members ?? [],
        ]);
      }
      return JSON.stringify([`component-${side}`, key, row.head.members ?? []]);
    }
  }
}

/**
 * Content-free descendant topology, with the name-contract head comparison. Each row's
 * fingerprint is a token interned in `signatures`, which both sides share, so equal tokens mean
 * equal descendant shapes. Embedding the children's serialized fingerprints instead re-escapes
 * their quotes and backslashes at every level, and the string doubles per level of JSX depth.
 */
function topologyFingerprints(
  elements: readonly AuthoredElementRow[],
  children: ReadonlyMap<string, readonly AuthoredElementRow[]>,
  side: Side,
  pairs: DeclarationPairs,
  signatures: Map<string, string>,
): ReadonlyMap<string, string> {
  const memo = new Map<string, string>();
  const visit = (row: AuthoredElementRow): string => {
    const key = refKey(row.ref);
    const existing = memo.get(key);
    if (existing !== undefined) return existing;
    const entries = (children.get(key) ?? [])
      .map((child) =>
        JSON.stringify([
          roleShape(child.childPath),
          elementClass(child.head),
          comparisonHead(child, side, pairs),
          visit(child),
        ]),
      )
      .sort();
    const signature = JSON.stringify(entries);
    let fingerprint = signatures.get(signature);
    if (fingerprint === undefined) {
      fingerprint = String(signatures.size);
      signatures.set(signature, fingerprint);
    }
    memo.set(key, fingerprint);
    return fingerprint;
  };
  for (const row of elements) visit(row);
  return memo;
}

function indexSide(
  roster: AuthoredSiteRoster,
  side: Side,
  pairs: DeclarationPairs,
  attributes: ReadonlyMap<string, string>,
  signatures: Map<string, string>,
): SideIndex {
  const rows = new Map<string, AuthoredSiteRosterRow>();
  for (const row of roster.rows) rows.set(refKey(row.ref), row);
  const elements = roster.rows.filter((row): row is AuthoredElementRow => row.kind === "element");
  const children = new Map<string, AuthoredElementRow[]>();
  for (const row of elements) {
    if (row.syntacticParent === null) continue;
    const key = refKey(row.syntacticParent);
    const at = children.get(key) ?? [];
    at.push(row);
    children.set(key, at);
  }
  const chain = new Map<string, string>();
  for (const row of elements) {
    const identity = chainIdentityOf(row, side, rows, pairs);
    if (identity !== undefined) chain.set(refKey(row.ref), identity);
  }
  return {
    rows,
    elements,
    children,
    chain,
    topology: topologyFingerprints(elements, children, side, pairs, signatures),
    attributes,
  };
}

function declarationPairs(
  authoredSites: readonly DirectAuthoredSiteTransitionRow[],
  declarationRows: readonly DeclarationCorrespondence[],
  previousRows: ReadonlyMap<string, AuthoredSiteRosterRow>,
  nextRows: ReadonlyMap<string, AuthoredSiteRosterRow>,
): DeclarationPairs {
  const byPrevious = new Map<string, DeclarationCorrespondence>();
  const byNext = new Map<string, DeclarationCorrespondence>();
  for (const row of declarationRows) {
    byPrevious.set(declarationRefKey(row.previous), row);
    byNext.set(declarationRefKey(row.next), row);
  }
  const rowNextByPrevious = new Map<string, AuthoredSiteRef>();
  const rowPreviousByNext = new Map<string, AuthoredSiteRef>();
  for (const row of authoredSites) {
    if (row.kind !== "preserve" && row.kind !== "break") continue;
    const previous = previousRows.get(refKey(row.previous));
    const next = nextRows.get(refKey(row.next));
    if (previous?.kind !== "declaration" || next?.kind !== "declaration") continue;
    // A block-scoped declaration (one naming no declaration) links a chain only by position: inside
    // a carried module, or where an NF operation batch's kept nodes put it (`operation`). The
    // accepted matcher's content-keyed pair of one is no link: two swapped blocks that each bind
    // `const view = <Editor />` would hand each editor's state to the other block.
    if (
      previous.declarations.length === 0 &&
      row.evidence.kind !== "carried" &&
      row.evidence.kind !== "operation"
    )
      continue;
    if (!continuousTransitionEvidence(row.kind, row.evidence, byPrevious)) continue;
    rowNextByPrevious.set(refKey(row.previous), row.next);
    rowPreviousByNext.set(refKey(row.next), row.previous);
  }
  return { byPrevious, byNext, rowNextByPrevious, rowPreviousByNext };
}

interface LockedPair {
  readonly previous: AuthoredElementRow;
  readonly next: AuthoredElementRow;
  readonly fallback: boolean;
}

function bucket<T>(values: readonly T[], keyOf: (value: T) => string): Map<string, T[]> {
  const result = new Map<string, T[]>();
  for (const value of values) {
    const key = keyOf(value);
    const at = result.get(key) ?? [];
    at.push(value);
    result.set(key, at);
  }
  return result;
}

export interface RuntimeSignalSiteMatchInputV1 {
  readonly previousRoster: AuthoredSiteRoster;
  readonly currentRoster: AuthoredSiteRoster;
  readonly authoredSites: readonly DirectAuthoredSiteTransitionRow[];
  readonly declarations: readonly DeclarationCorrespondence[];
  /** Static-attribute digest by previous element row key; a row with none is absent. */
  readonly previousAttributes: ReadonlyMap<string, string>;
  readonly currentAttributes: ReadonlyMap<string, string>;
}

/** Paired successor element rows, keyed by `refKey` of the predecessor element row. */
export function matchRuntimeSignalSitesV1(
  input: RuntimeSignalSiteMatchInputV1,
): ReadonlyMap<string, AuthoredSiteRef> {
  const previousRows = new Map<string, AuthoredSiteRosterRow>(
    input.previousRoster.rows.map((row) => [refKey(row.ref), row]),
  );
  const nextRows = new Map<string, AuthoredSiteRosterRow>(
    input.currentRoster.rows.map((row) => [refKey(row.ref), row]),
  );
  const pairs = declarationPairs(input.authoredSites, input.declarations, previousRows, nextRows);
  // One interning table for both sides: the topology rung compares tokens across them.
  const signatures = new Map<string, string>();
  const previous = indexSide(
    input.previousRoster,
    "previous",
    pairs,
    input.previousAttributes,
    signatures,
  );
  const next = indexSide(input.currentRoster, "next", pairs, input.currentAttributes, signatures);

  const lockedByPrevious = new Map<string, LockedPair>();
  const lockedByNext = new Map<string, LockedPair>();
  const lock = (
    previousRow: AuthoredElementRow,
    nextRow: AuthoredElementRow,
    fallback: boolean,
  ): LockedPair | undefined => {
    const previousKey = refKey(previousRow.ref);
    const nextKey = refKey(nextRow.ref);
    if (lockedByPrevious.has(previousKey) || lockedByNext.has(nextKey)) return undefined;
    const pair: LockedPair = { previous: previousRow, next: nextRow, fallback };
    lockedByPrevious.set(previousKey, pair);
    lockedByNext.set(nextKey, pair);
    return pair;
  };

  // ---- 0. The certifier's own preserved element pairs, which are never re-decided. ----
  const certifiedPairs = input.authoredSites.filter(
    (row): row is PairedTransitionRow => row.kind === "preserve",
  );
  for (const row of certifiedPairs) {
    const previousRow = previousRows.get(refKey(row.previous));
    const nextRow = nextRows.get(refKey(row.next));
    if (previousRow?.kind !== "element" || nextRow?.kind !== "element") continue;
    lock(previousRow, nextRow, false);
  }

  // Rows the batch removed or made (`remove`/`add` with `operation` evidence) pair with nothing:
  // an editor removed and another inserted by one batch are two editors, not one that moved.
  const byBatchPrevious = new Set<string>();
  const byBatchNext = new Set<string>();
  for (const row of input.authoredSites) {
    if (row.kind === "remove" && row.evidence !== undefined)
      byBatchPrevious.add(refKey(row.previous));
    else if (row.kind === "add" && row.evidence !== undefined) byBatchNext.add(refKey(row.next));
  }

  const headsEqual = (left: AuthoredElementRow, right: AuthoredElementRow): boolean =>
    comparisonHead(left, "previous", pairs) === comparisonHead(right, "next", pairs);

  // ---- 1. Structural walk. ----
  const queue: (readonly [string, AuthoredSiteRef | null, AuthoredSiteRef | null])[] = [];
  const visited = new Set<string>();
  const poolRows = (
    side: SideIndex,
    parent: AuthoredSiteRef | null,
    chainIdentity: string,
    locked: ReadonlyMap<string, LockedPair>,
    byBatch: ReadonlySet<string>,
  ): AuthoredElementRow[] => {
    const parentKey = parent === null ? null : refKey(parent);
    const rows =
      parentKey === null
        ? side.elements.filter((row) => row.syntacticParent === null)
        : [...(side.children.get(parentKey) ?? [])];
    return rows
      .filter((row) => {
        const key = refKey(row.ref);
        return side.chain.get(key) === chainIdentity && !locked.has(key) && !byBatch.has(key);
      })
      .sort((left, right) => compareAuthoredSiteRefs(left.ref, right.ref));
  };
  const enqueue = (
    previousParent: AuthoredSiteRef | null,
    nextParent: AuthoredSiteRef | null,
  ): void => {
    const identities = new Set<string>();
    const previousKey = previousParent === null ? null : refKey(previousParent);
    const nextKey = nextParent === null ? null : refKey(nextParent);
    const previousCandidates =
      previousKey === null
        ? previous.elements.filter((row) => row.syntacticParent === null)
        : (previous.children.get(previousKey) ?? []);
    const nextCandidates =
      nextKey === null
        ? next.elements.filter((row) => row.syntacticParent === null)
        : (next.children.get(nextKey) ?? []);
    const nextIdentities = new Set<string>();
    for (const row of nextCandidates) {
      const identity = next.chain.get(refKey(row.ref));
      if (identity !== undefined) nextIdentities.add(identity);
    }
    for (const row of previousCandidates) {
      const identity = previous.chain.get(refKey(row.ref));
      if (identity !== undefined && nextIdentities.has(identity)) identities.add(identity);
    }
    for (const identity of [...identities].sort()) {
      queue.push([identity, previousParent, nextParent]);
    }
  };

  const rungKeys = (side: SideIndex, which: Side) => ({
    head: (row: AuthoredElementRow): string =>
      JSON.stringify([roleShape(row.childPath), comparisonHead(row, which, pairs)]),
    topology: (row: AuthoredElementRow): string =>
      JSON.stringify([
        roleShape(row.childPath),
        comparisonHead(row, which, pairs),
        side.topology.get(refKey(row.ref)),
      ]),
    attributes: (row: AuthoredElementRow): string =>
      JSON.stringify([
        roleShape(row.childPath),
        comparisonHead(row, which, pairs),
        side.attributes.get(refKey(row.ref)),
      ]),
    hasAttributes: (row: AuthoredElementRow): boolean => side.attributes.has(refKey(row.ref)),
  });
  const previousKeys = rungKeys(previous, "previous");
  const nextKeys = rungKeys(next, "next");

  const lockSingletons = (
    previousRows_: readonly AuthoredElementRow[],
    nextRows_: readonly AuthoredElementRow[],
    previousKey: (row: AuthoredElementRow) => string,
    nextKey: (row: AuthoredElementRow) => string,
  ): LockedPair[] => {
    const previousBuckets = bucket(previousRows_, previousKey);
    const nextBuckets = bucket(nextRows_, nextKey);
    const selected: [AuthoredElementRow, AuthoredElementRow][] = [];
    for (const [key, rows] of previousBuckets) {
      const others = nextBuckets.get(key);
      if (rows.length === 1 && others?.length === 1) selected.push([rows[0]!, others[0]!]);
    }
    selected.sort((left, right) => compareAuthoredSiteRefs(left[0].ref, right[0].ref));
    const locked: LockedPair[] = [];
    for (const [previousRow, nextRow] of selected) {
      const pair = lock(previousRow, nextRow, false);
      if (pair !== undefined) locked.push(pair);
    }
    return locked;
  };

  /** The rows still competing at the equal-head rung: a key both sides carry, with a duplicate. */
  const competing = (
    previousRows_: readonly AuthoredElementRow[],
    nextRows_: readonly AuthoredElementRow[],
  ): Set<string> => {
    const previousBuckets = bucket(previousRows_, previousKeys.head);
    const nextBuckets = bucket(nextRows_, nextKeys.head);
    const keys = new Set<string>();
    for (const [key, rows] of previousBuckets) {
      const others = nextBuckets.get(key);
      if (others !== undefined && (rows.length > 1 || others.length > 1)) keys.add(key);
    }
    return keys;
  };

  const drainQueue = (): void => {
    for (let index = 0; index < queue.length; index += 1) {
      const [chainIdentity, previousParent, nextParent] = queue[index]!;
      const poolKey = JSON.stringify([
        chainIdentity,
        previousParent === null ? null : refKey(previousParent),
        nextParent === null ? null : refKey(nextParent),
      ]);
      if (visited.has(poolKey)) continue;
      visited.add(poolKey);
      const opened: LockedPair[] = [];
      for (;;) {
        const previousPool = poolRows(
          previous,
          previousParent,
          chainIdentity,
          lockedByPrevious,
          byBatchPrevious,
        );
        const nextPool = poolRows(next, nextParent, chainIdentity, lockedByNext, byBatchNext);
        if (previousPool.length === 0 || nextPool.length === 0) break;
        const byHead = lockSingletons(previousPool, nextPool, previousKeys.head, nextKeys.head);
        if (byHead.length > 0) {
          opened.push(...byHead);
          continue;
        }
        const keys = competing(previousPool, nextPool);
        const byTopology = lockSingletons(
          previousPool.filter((row) => keys.has(previousKeys.head(row))),
          nextPool.filter((row) => keys.has(nextKeys.head(row))),
          previousKeys.topology,
          nextKeys.topology,
        );
        if (byTopology.length > 0) {
          opened.push(...byTopology);
          continue;
        }
        // (c) Static attributes are a TIE REFINER ONLY. A row that was already unique at (a) or
        // (b) is locked before this rung runs, so editing the label of the only `<Editor />` can
        // never veto its pair. A row with no digest is not eligible here at all.
        const byAttributes = lockSingletons(
          previousPool.filter(
            (row) => keys.has(previousKeys.head(row)) && previousKeys.hasAttributes(row),
          ),
          nextPool.filter((row) => keys.has(nextKeys.head(row)) && nextKeys.hasAttributes(row)),
          previousKeys.attributes,
          nextKeys.attributes,
        );
        if (byAttributes.length > 0) {
          opened.push(...byAttributes);
          continue;
        }
        break;
      }
      for (const pair of opened) {
        if (headsEqual(pair.previous, pair.next)) enqueue(pair.previous.ref, pair.next.ref);
      }
    }
  };

  enqueue(null, null);
  for (const pair of [...lockedByPrevious.values()]) {
    if (headsEqual(pair.previous, pair.next)) enqueue(pair.previous.ref, pair.next.ref);
  }
  drainQueue();

  // ---- 2. Wrap/unwrap fallback. ----
  //
  // `<Editor />` becoming `<Card><Editor /></Card>` leaves the editor under a parent that has no
  // counterpart at all, so no pool ever holds both editors. Anchoring on the NEAREST PAIRED ancestor
  // instead skips the wrapper on one side and the nothing on the other, and the two editors land in
  // one bucket. The anchor is the ancestor PAIR, which is why an editor deleted from a paired
  // `<aside>` and an editor added to a paired `<header>` do not pair: their anchors differ.
  const nearestAnchor = (
    row: AuthoredElementRow,
    side: SideIndex,
    which: Side,
  ): string | undefined => {
    let parentRef = row.syntacticParent;
    for (let depth = 0; parentRef !== null; depth += 1) {
      if (depth > side.rows.size) throw new TypeError("runtime signal site rows do not terminate");
      const key = refKey(parentRef);
      const locked = which === "previous" ? lockedByPrevious.get(key) : lockedByNext.get(key);
      if (locked !== undefined) {
        return `pair:${refKey(locked.previous.ref)}>${refKey(locked.next.ref)}`;
      }
      const parent = side.rows.get(key);
      if (parent === undefined || parent.kind !== "element") break;
      parentRef = parent.syntacticParent;
    }
    const chain = side.chain.get(refKey(row.ref));
    return chain === undefined ? undefined : `root:${chain}`;
  };
  const isAncestor = (
    ancestor: AuthoredElementRow,
    row: AuthoredElementRow,
    side: SideIndex,
  ): boolean => {
    const target = refKey(ancestor.ref);
    let parentRef = row.syntacticParent;
    for (let depth = 0; parentRef !== null; depth += 1) {
      if (depth > side.rows.size) throw new TypeError("runtime signal site rows do not terminate");
      if (refKey(parentRef) === target) return true;
      const parent = side.rows.get(refKey(parentRef));
      if (parent === undefined || parent.kind !== "element") return false;
      parentRef = parent.syntacticParent;
    }
    return false;
  };
  const contradicts = (left: LockedPair, right: LockedPair): boolean =>
    isAncestor(left.previous, right.previous, previous) !== isAncestor(left.next, right.next, next);

  for (;;) {
    const unpaired = (
      side: SideIndex,
      locked: ReadonlyMap<string, LockedPair>,
      byBatch: ReadonlySet<string>,
    ) =>
      side.elements.filter((row) => {
        const key = refKey(row.ref);
        return side.chain.has(key) && !locked.has(key) && !byBatch.has(key);
      });
    const unpairedPrevious = unpaired(previous, lockedByPrevious, byBatchPrevious);
    const unpairedNext = unpaired(next, lockedByNext, byBatchNext);
    if (unpairedPrevious.length === 0 || unpairedNext.length === 0) break;
    const key =
      (side: SideIndex, which: Side) =>
      (row: AuthoredElementRow): string =>
        JSON.stringify([nearestAnchor(row, side, which), comparisonHead(row, which, pairs)]);
    const previousBuckets = bucket(unpairedPrevious, key(previous, "previous"));
    const nextBuckets = bucket(unpairedNext, key(next, "next"));
    let candidates: LockedPair[] = [];
    for (const [bucketKey, rows] of previousBuckets) {
      const others = nextBuckets.get(bucketKey);
      if (rows.length === 1 && others?.length === 1) {
        candidates.push({ previous: rows[0]!, next: others[0]!, fallback: true });
      }
    }
    candidates.sort((left, right) =>
      compareAuthoredSiteRefs(left.previous.ref, right.previous.ref),
    );
    // A fallback pair may cross syntactic parents, so two of them can disagree about which row
    // contains which. `<Card><Editor /></Card>` becoming two siblings would pair both the card and
    // the editor while inverting their nesting; neither pair is then trustworthy, so both go.
    // Against a pair settled in an earlier round only the candidate goes: unlocking the settled
    // pair would unwind everything the walk locked beneath it. The test runs both ways, because
    // the candidate may be the one that contains the settled pair on one side only.
    const settled = [...lockedByPrevious.values()];
    candidates = candidates.filter(
      (candidate) =>
        !settled.some((pair) => contradicts(pair, candidate) || contradicts(candidate, pair)),
    );
    const dropped = new Set<LockedPair>();
    for (const left of candidates) {
      for (const right of candidates) {
        if (left === right) continue;
        if (contradicts(left, right)) {
          dropped.add(left);
          dropped.add(right);
        }
      }
    }
    const locked = candidates
      .filter((candidate) => !dropped.has(candidate))
      .map((candidate) => lock(candidate.previous, candidate.next, true))
      .filter((pair): pair is LockedPair => pair !== undefined);
    if (locked.length === 0) break;
    for (const pair of locked) {
      if (headsEqual(pair.previous, pair.next)) enqueue(pair.previous.ref, pair.next.ref);
    }
    drainQueue();
  }

  const result = new Map<string, AuthoredSiteRef>();
  for (const [key, pair] of lockedByPrevious) result.set(key, pair.next.ref);
  return result;
}
