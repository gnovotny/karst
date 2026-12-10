import {
  RUNTIME_SIGNAL_PLAN_MAX_MOVES,
  authoredSiteRosterRowsByRefV1,
  runtimeSignalPlanV1,
  validateAuthoredSiteRoster,
  type AuthoredSiteRef,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterRow,
  type CertifiedSourceTargetV1,
  type ChainMoveV1,
  type CurrentClientRuntimePathV1,
  type DeclarationCorrespondence,
  type DirectAuthoredSiteTransitionEvidence,
  type ReleaseImageId,
  type RuntimeSignalPlanV1,
  type SignalOriginV1,
  type SlotId,
  type DirectProjectCorrespondenceV3,
} from "@karst/atlas";
import type { ClientRevisionPublicationOwnerV1 } from "./client-revision-core.js";
import {
  continuousTransitionEvidence,
  declarationRefKey,
  matchRuntimeSignalSitesV1,
  refKey,
} from "./runtime-signal-site-match.js";

/** Compiler half of the plan, read structurally so the seam owns no second copy. */
type EmittedSignalFactsV1 = ClientRevisionPublicationOwnerV1["signalFacts"];
type EmittedSignalOriginV1 = EmittedSignalFactsV1["origins"][number];
type EmittedAuthoredSiteBindings = ClientRevisionPublicationOwnerV1["authoredSiteBindings"];
type EmittedAuthoredSiteAttributes = ClientRevisionPublicationOwnerV1["authoredSiteAttributes"];

/**
 * Inputs for one direct certified transition. The closure mirrors
 * `deriveCurrentClientApplicationPlanV1`: the same roster/head/correspondence
 * facts decide both plans, and neither is derived from a composed transition.
 *
 * `previous` carries the predecessor publication. Its `signalFacts.origins`
 * decide the origin pairs and its `authoredSiteBindings` decide the chain moves
 * (chain moves). A release upgrade retains an application plan but no compiler output,
 * so it passes `previous` with both absent: the predecessor exists, no origin
 * can pair with it, and no chain move is derivable.
 */
export interface RuntimeSignalPlanDerivationInputV1 {
  readonly sourceTarget: CertifiedSourceTargetV1;
  readonly imageId: ReleaseImageId;
  readonly predecessorImageId: ReleaseImageId | null;
  readonly current: Pick<
    ClientRevisionPublicationOwnerV1,
    "signalFacts" | "receiverFacts" | "authoredSiteBindings" | "authoredSiteAttributes"
  >;
  readonly currentRoster: AuthoredSiteRoster;
  readonly previous?: {
    readonly signalFacts?: EmittedSignalFactsV1;
    readonly authoredSiteBindings?: EmittedAuthoredSiteBindings;
    readonly authoredSiteAttributes?: EmittedAuthoredSiteAttributes;
  };
  readonly previousRoster?: AuthoredSiteRoster;
  readonly correspondence?: DirectProjectCorrespondenceV3;
}

type PredecessorNone = Extract<SignalOriginV1["predecessor"], { readonly kind: "none" }>;
type NoneReason = PredecessorNone["reason"];

function sameHead(left: AuthoredSiteRoster["head"], right: AuthoredSiteRoster["head"]): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.walEpoch === right.walEpoch &&
    left.seq === right.seq &&
    left.projectId === right.projectId
  );
}

function rowIndex(roster: AuthoredSiteRoster): ReadonlyMap<string, AuthoredSiteRosterRow> {
  return authoredSiteRosterRowsByRefV1(roster);
}

/**
 * The statement-level row an emitted origin names. An absent row, another row
 * kind, or different content is a compiler/roster wiring contradiction.
 */
function statementLevelRow(
  rows: ReadonlyMap<string, AuthoredSiteRosterRow>,
  origin: EmittedSignalOriginV1,
  side: "current" | "predecessor",
): AuthoredSiteRosterRow {
  const row = rows.get(refKey(origin.declaration.ref));
  if (row === undefined) throw new TypeError(`${side} signal origin names an absent roster row`);
  if (row.contentId !== origin.declaration.contentId) {
    throw new TypeError(`${side} signal origin differs from its roster row`);
  }
  if (row.kind !== "declaration" && row.kind !== "statement") {
    throw new TypeError(`${side} signal origin names a non-statement roster row`);
  }
  return row;
}

/** Group emitted origins by the statement-level roster row that declares them. */
function originsByRow(
  facts: EmittedSignalFactsV1 | undefined,
  rosterRows: ReadonlyMap<string, AuthoredSiteRosterRow>,
  side: "current" | "predecessor",
): ReadonlyMap<string, readonly EmittedSignalOriginV1[]> {
  const rows = new Map<string, EmittedSignalOriginV1[]>();
  for (const origin of facts?.origins ?? []) {
    statementLevelRow(rosterRows, origin, side);
    const key = refKey(origin.declaration.ref);
    const prior = rows.get(key);
    if (prior === undefined) rows.set(key, [origin]);
    else prior.push(origin);
  }
  return rows;
}

/**
 * Two rows have compatible kinds when the roster row kind agrees and, for
 * declaration rows, the NF declaration kind agrees too. A `const` that became a
 * `function` is a different declaration, whatever the correspondence preserved.
 */
function compatibleRowKinds(previous: AuthoredSiteRosterRow, next: AuthoredSiteRosterRow): boolean {
  if (previous.kind !== next.kind) return false;
  if (previous.kind === "declaration" && next.kind === "declaration") {
    return previous.nfKind === next.nfKind;
  }
  if (previous.kind === "statement" && next.kind === "statement") {
    return previous.nfKind === next.nfKind;
  }
  return true;
}

type CertifiedNextRow =
  | {
      readonly kind: "preserve" | "break";
      readonly previous: AuthoredSiteRef;
      readonly evidence: DirectAuthoredSiteTransitionEvidence;
    }
  | { readonly kind: "add" };

interface TransitionFacts {
  /** `next` roster row key -> the certified row that produced it. */
  readonly byNext: ReadonlyMap<string, CertifiedNextRow>;
  readonly previousRows: ReadonlyMap<string, AuthoredSiteRosterRow>;
  readonly previousOrigins: ReadonlyMap<string, readonly EmittedSignalOriginV1[]>;
  /** Verified declaration correspondence, keyed by its previous endpoint. */
  readonly declarations: ReadonlyMap<string, DeclarationCorrespondence>;
}

/**
 * A declaration row is continuous when the certifier preserved it, or
 * broke it while pairing every one of its bindings by the name contract — the
 * same name in the same scope, with or without edited content. The landed
 * certifier marks every edited declaration `break`, so requiring `preserve`
 * would make an ordinary body edit reset. A rename, a move and `remove`/`add`
 * are not continuous, and neither is an explicit break hint (`explicit-break`).
 * The certifier's site matching uses this same predicate.
 */
function continuousDeclarationRow(
  certified: CertifiedNextRow,
  declarations: ReadonlyMap<string, DeclarationCorrespondence>,
): certified is Extract<CertifiedNextRow, { readonly kind: "preserve" | "break" }> {
  if (certified.kind === "add") return false;
  return continuousTransitionEvidence(certified.kind, certified.evidence, declarations);
}

/**
 * The nearest enclosing declaration row, skipping the block, statement and
 * element rows between. A block is not an identity: the component that holds
 * the declaration is.
 */
function enclosingDeclarationRow(
  row: AuthoredSiteRosterRow,
  rows: ReadonlyMap<string, AuthoredSiteRosterRow>,
): AuthoredSiteRosterRow | null {
  let parentRef = row.sourceParent;
  for (let depth = 0; parentRef !== null; depth += 1) {
    if (depth > rows.size) {
      throw new TypeError("runtime signal plan roster rows do not terminate");
    }
    const parent = rows.get(refKey(parentRef));
    if (parent === undefined) {
      throw new TypeError("runtime signal plan roster row lacks its enclosing row");
    }
    if (parent.kind === "declaration") return parent;
    parentRef = parent.sourceParent;
  }
  return null;
}

const renderRuntimePath = (path: CurrentClientRuntimePathV1): string => JSON.stringify(path);

/** The `show`/`for`/`index` links of a path, in order. `site` links carry no runtime tail. */
const dynamicLinks = (path: CurrentClientRuntimePathV1) =>
  path.filter((link) => link.kind !== "site");

/**
 * Whether a predecessor path may be translated onto a successor path (a chain move).
 *
 * Only plain `site` links may be inserted or removed. A `site` link has no
 * runtime tail, so the client can spell it from the plan alone; a `show`, `for`
 * or `index` link carries a branch, a row key or an ordinal that only the live
 * predecessor chain knows. Requiring the dynamic subsequences to agree in count
 * and, pairwise, in kind and branch means every dynamic link of the successor
 * path takes its tail from exactly one dynamic link of the predecessor chain,
 * and none is invented. A pair that does not agree is RETIRED, not left
 * untranslated: an untranslated chain keeps its predecessor text and can collide
 * with an unrelated successor placement.
 */
function translatablePaths(
  before: CurrentClientRuntimePathV1,
  after: CurrentClientRuntimePathV1,
): boolean {
  const left = dynamicLinks(before);
  const right = dynamicLinks(after);
  return (
    left.length === right.length &&
    left.every((link, index) => {
      const next = right[index]!;
      return (
        link.kind === next.kind &&
        (link.kind !== "show" || (next.kind === "show" && link.branch === next.branch))
      );
    })
  );
}

/** The pattern a binding path ends in: what makes two bindings of one row distinct. */
function bindingPattern(path: CurrentClientRuntimePathV1): string {
  const link = path[path.length - 1];
  if (link === undefined) return "";
  return link.kind === "show" ? `show:${String(link.branch)}` : link.kind;
}

/** Static-attribute digests keyed by verified current roster row. */
function attributesByRow(
  rows: EmittedAuthoredSiteAttributes | undefined,
  roster: AuthoredSiteRoster,
  side: "current" | "predecessor",
): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  const index = rowIndex(roster);
  for (const row of rows ?? []) {
    const selected = index.get(refKey(row.ref));
    if (
      selected?.kind !== "element" ||
      selected.contentId !== row.contentId ||
      JSON.stringify(selected.head) !== JSON.stringify(row.head)
    ) {
      throw new TypeError(`${side} static attributes differ from their roster row`);
    }
    result.set(refKey(row.ref), row.staticAttributes);
  }
  return result;
}

function verifyEmittedBindings(
  roster: AuthoredSiteRoster,
  bindings: EmittedAuthoredSiteBindings,
  side: "current" | "predecessor",
): void {
  const rows = rowIndex(roster);
  for (const binding of bindings) {
    const row = rows.get(refKey(binding.ref));
    if (
      row?.kind !== "element" ||
      row.contentId !== binding.contentId ||
      JSON.stringify(row.head) !== JSON.stringify(binding.head)
    ) {
      throw new TypeError(`${side} signal binding differs from its roster row`);
    }
  }
}

interface RuntimeSignalChainMoveInputV1 {
  readonly previousRoster: AuthoredSiteRoster;
  readonly currentRoster: AuthoredSiteRoster;
  readonly authoredSites: DirectProjectCorrespondenceV3["authoredSites"];
  readonly declarations: readonly DeclarationCorrespondence[];
  readonly previousBindings: EmittedAuthoredSiteBindings | undefined;
  readonly currentBindings: EmittedAuthoredSiteBindings;
  readonly previousAttributes: EmittedAuthoredSiteAttributes | undefined;
  readonly currentAttributes: EmittedAuthoredSiteAttributes;
}

/**
 * What became of every predecessor placement.
 *
 * THE PROBLEM. `<Editor />` becomes `<Card><Editor /></Card>`. The signal plan
 * preserves the editor's origin, but the live chain moves from `s3` to `s3/s4`
 * and the join key is (predecessor origin, TRANSLATED chain). The application
 * plan cannot carry it: it renames only equal-length compatible paths of a
 * certified `preserve` row, and wrapping a placement edits the declaration that
 * holds it, so the certifier preserves nothing inside it.
 *
 * THE OTHER HALF, and the reason this is not just a bigger rename table. An
 * untranslated predecessor chain keeps its own text, and that text can coincide
 * with a DIFFERENT successor placement. Insert a second bare `<Editor />` above
 * the first: the new editor is `s3` and the old one `s4`, one-versus-two is
 * ambiguous so nothing pairs, and the draft filed under `s3` would silently land
 * in the editor the author just created. Every predecessor placement therefore
 * gets a row: a translation when it really has a successor, `to: null` when it
 * does not.
 *
 * Placements are paired PER PLACEMENT, not by arrival order: each binding names
 * the root-anchored base at which its declaration was entered, and that base is
 * translated before anything inside it is, so a declaration placed twice never
 * pairs one of its placements with the other's.
 */
function deriveRuntimeSignalChainMovesV1(
  input: RuntimeSignalChainMoveInputV1,
): readonly ChainMoveV1[] {
  const previousBindings = input.previousBindings ?? [];
  verifyEmittedBindings(input.previousRoster, previousBindings, "predecessor");
  verifyEmittedBindings(input.currentRoster, input.currentBindings, "current");
  if (previousBindings.length === 0) return Object.freeze([]);
  const paired = matchRuntimeSignalSitesV1({
    previousRoster: input.previousRoster,
    currentRoster: input.currentRoster,
    authoredSites: input.authoredSites,
    declarations: input.declarations,
    previousAttributes: attributesByRow(
      input.previousAttributes,
      input.previousRoster,
      "predecessor",
    ),
    currentAttributes: attributesByRow(input.currentAttributes, input.currentRoster, "current"),
  });

  // (successor row, successor declaration base, pattern) -> the one binding that spells it.
  const successorPlacements = new Map<string, EmittedAuthoredSiteBindings[number]>();
  for (const row of input.currentBindings) {
    successorPlacements.set(
      JSON.stringify([
        refKey(row.ref),
        renderRuntimePath(row.declarationBase),
        bindingPattern(row.runtimePath),
      ]),
      row,
    );
  }

  const moves = new Map<string, ChainMoveV1>();
  const record = (
    from: CurrentClientRuntimePathV1,
    to: CurrentClientRuntimePathV1 | null,
  ): void => {
    const key = renderRuntimePath(from);
    const prior = moves.get(key);
    // One predecessor path translates ONE way. Two answers retire it rather than
    // letting row order decide which chain a live value keeps.
    if (prior !== undefined) {
      const before = prior.to === null ? null : renderRuntimePath(prior.to);
      const after = to === null ? null : renderRuntimePath(to);
      if (before !== after) moves.set(key, Object.freeze({ from, to: null }));
      return;
    }
    moves.set(key, Object.freeze({ from, to }));
  };

  // Top-down: a placement's base is an ancestor binding path, which is always
  // one link shorter than the paths inside it, so every base is already
  // translated when the rows it holds are reached.
  const empty = renderRuntimePath(Object.freeze([]));
  const translation = new Map<string, string>([[empty, empty]]);
  const ordered = [...previousBindings].sort((left, right) => {
    if (left.declarationBase.length !== right.declarationBase.length) {
      return left.declarationBase.length - right.declarationBase.length;
    }
    const base = renderRuntimePath(left.declarationBase);
    const otherBase = renderRuntimePath(right.declarationBase);
    if (base !== otherBase) return base < otherBase ? -1 : 1;
    const path = renderRuntimePath(left.runtimePath);
    const otherPath = renderRuntimePath(right.runtimePath);
    return path < otherPath ? -1 : path > otherPath ? 1 : 0;
  });

  for (const binding of ordered) {
    const from = binding.runtimePath;
    const fromKey = renderRuntimePath(from);
    const nextRef = paired.get(refKey(binding.ref));
    const base = translation.get(renderRuntimePath(binding.declarationBase));
    if (nextRef === undefined || base === undefined) {
      record(from, null);
      continue;
    }
    const target = successorPlacements.get(
      JSON.stringify([refKey(nextRef), base, bindingPattern(from)]),
    );
    if (target === undefined) {
      record(from, null);
      continue;
    }
    const to = target.runtimePath;
    const toKey = renderRuntimePath(to);
    if (toKey === fromKey) {
      translation.set(fromKey, toKey);
      // Native list reuse needs positive placement correspondence.
      // Absence of a move also means missing compiler observations, so an
      // unchanged For placement must carry an explicit identity translation.
      if (from.at(-1)?.kind === "for") record(from, to);
      continue;
    }
    if (!translatablePaths(from, to)) {
      record(from, null);
      continue;
    }
    translation.set(fromKey, toKey);
    record(from, to);
  }

  if (moves.size > RUNTIME_SIGNAL_PLAN_MAX_MOVES) {
    throw new TypeError("runtime signal plan chain moves exceed their bound");
  }
  return Object.freeze([...moves.values()]);
}

/**
 * Derive the static half of the signal match.
 *
 * Every doubt is `predecessor: none`. A `preserved` verdict carries live UI
 * state into the successor's signal, so it is claimed only when the certified
 * direct transition keeps the signal's own declaration row and every enclosing
 * declaration row continuous, those rows nest the same way on both
 * sides, the declaration kinds agree at every level, exactly one tagged origin
 * sits on each side of the pair, and both local-shape fingerprints are present
 * and equal. Signals are never paired by binder name or creation order.
 */
export function deriveRuntimeSignalPlanV1(
  input: RuntimeSignalPlanDerivationInputV1,
): RuntimeSignalPlanV1 {
  const currentRoster = validateAuthoredSiteRoster(input.currentRoster);
  const previousRoster =
    input.previousRoster === undefined
      ? undefined
      : validateAuthoredSiteRoster(input.previousRoster);
  if (
    currentRoster.rosterId !== input.sourceTarget.rosterId ||
    !sameHead(currentRoster.head, input.sourceTarget.head)
  ) {
    throw new TypeError("runtime signal plan roster differs from source target");
  }
  if (
    (input.previous === undefined) !== (previousRoster === undefined) ||
    (input.previous === undefined) !== (input.predecessorImageId === null)
  ) {
    throw new TypeError("runtime signal plan predecessor closure is incomplete");
  }
  verifyEmittedBindings(currentRoster, input.current.authoredSiteBindings, "current");
  attributesByRow(input.current.authoredSiteAttributes, currentRoster, "current");
  if (previousRoster !== undefined) {
    verifyEmittedBindings(
      previousRoster,
      input.previous?.authoredSiteBindings ?? [],
      "predecessor",
    );
    attributesByRow(input.previous?.authoredSiteAttributes, previousRoster, "predecessor");
  }

  let transition: TransitionFacts | undefined;
  let moves: readonly ChainMoveV1[] = Object.freeze([]);
  if (input.correspondence !== undefined) {
    const correspondence = input.correspondence;
    if (
      previousRoster === undefined ||
      correspondence.correspondenceId !== input.sourceTarget.correspondenceId ||
      correspondence.previousRosterId !== previousRoster.rosterId ||
      correspondence.nextRosterId !== currentRoster.rosterId ||
      !sameHead(correspondence.fromHead, previousRoster.head) ||
      !sameHead(correspondence.toHead, currentRoster.head)
    ) {
      throw new TypeError("runtime signal plan correspondence differs from source target");
    }
    const byNext = new Map<string, CertifiedNextRow>();
    for (const row of correspondence.authoredSites) {
      if (row.kind === "remove") continue;
      byNext.set(
        refKey(row.next),
        row.kind === "add"
          ? { kind: "add" as const }
          : { kind: row.kind, previous: row.previous, evidence: row.evidence },
      );
    }
    const previousRows = rowIndex(previousRoster);
    transition = {
      byNext,
      previousRows,
      previousOrigins: originsByRow(input.previous?.signalFacts, previousRows, "predecessor"),
      declarations: new Map(
        correspondence.declarations.map((row) => [declarationRefKey(row.previous), row]),
      ),
    };
    moves = deriveRuntimeSignalChainMovesV1({
      previousRoster,
      currentRoster,
      authoredSites: correspondence.authoredSites,
      declarations: correspondence.declarations,
      previousBindings: input.previous?.authoredSiteBindings,
      currentBindings: input.current.authoredSiteBindings,
      previousAttributes: input.previous?.authoredSiteAttributes,
      currentAttributes: input.current.authoredSiteAttributes,
    });
  } else if (input.previous !== undefined) {
    throw new TypeError("successor runtime signal plan omitted verified correspondence");
  } else if (input.sourceTarget.correspondenceId !== undefined) {
    throw new TypeError("opening runtime signal plan names a correspondence");
  }

  const currentRows = rowIndex(currentRoster);
  const currentOrigins = originsByRow(input.current.signalFacts, currentRows, "current");

  const predecessorOf = (origin: EmittedSignalOriginV1): SignalOriginV1["predecessor"] => {
    const none = (reason: NoneReason): SignalOriginV1["predecessor"] =>
      Object.freeze({ kind: "none" as const, reason });
    // A cold plan, a predecessor without compiler signal facts (the release
    // upgrade), or a predecessor that retained none: nothing to pair with.
    if (transition === undefined || input.previous?.signalFacts === undefined) {
      return none("unmatched-target");
    }
    const declarationRow = statementLevelRow(currentRows, origin, "current");
    // A signal on a statement row with no declaration binding names nothing
    // the declaration correspondence can pair.
    if (declarationRow.kind !== "declaration" || declarationRow.declarations.length === 0) {
      return none("unmatched-target");
    }

    // Walk the declaration and every enclosing DECLARATION row. A preserved
    // signal needs its whole declaration chain continuous: a component that
    // was removed and re-added cannot keep its children's state.
    let chain: AuthoredSiteRosterRow = declarationRow;
    let previousRef: AuthoredSiteRef | undefined;
    // The predecessor row each step must pair with: undefined before the first
    // step, then the enclosing declaration of the previous step's own
    // predecessor. A declaration preserved under a different enclosing
    // declaration moved, and a moved signal is not the same instance's state.
    let expectedPrevious: AuthoredSiteRef | null | undefined;
    for (let depth = 0; depth <= currentRoster.rows.length; depth += 1) {
      const certified = transition.byNext.get(refKey(chain.ref));
      // A non-continuous break on the signal's own row (a rename or move the
      // certifier still paired) takes the policy-reset reason;
      // anything else — an add, a break above it — is an unmatched target.
      const reason: NoneReason =
        chain === declarationRow && certified?.kind === "break"
          ? "explicit-policy-reset"
          : "unmatched-target";
      if (
        certified === undefined ||
        !continuousDeclarationRow(certified, transition.declarations)
      ) {
        return none(reason);
      }
      const pairedRow = transition.previousRows.get(refKey(certified.previous));
      if (pairedRow === undefined) {
        throw new TypeError("runtime signal plan preserve row names an absent predecessor row");
      }
      if (
        expectedPrevious !== undefined &&
        (expectedPrevious === null || refKey(expectedPrevious) !== refKey(certified.previous))
      ) {
        return none("unmatched-target");
      }
      // Kinds must agree at every level: an `Editor` that stopped being a
      // component is not the same instance, whatever its statements preserved.
      if (!compatibleRowKinds(pairedRow, chain)) return none("kind-incompatible");
      if (chain === declarationRow) previousRef = certified.previous;
      const pairedParent = enclosingDeclarationRow(pairedRow, transition.previousRows);
      expectedPrevious = pairedParent === null ? null : pairedParent.ref;
      const parent = enclosingDeclarationRow(chain, currentRows);
      if (parent === null) {
        if (expectedPrevious !== null) return none("unmatched-target");
        break;
      }
      chain = parent;
      if (depth === currentRoster.rows.length) {
        throw new TypeError("runtime signal plan roster rows do not terminate");
      }
    }
    // Unreachable: the first iteration either returns or records the pair.
    if (previousRef === undefined) return none("unmatched-target");

    // Two `createSignal` calls in one statement cannot be told apart without
    // guessing by order or binder name, which the native pair tag exists to prevent. Refuse the pair.
    const before = transition.previousOrigins.get(refKey(previousRef)) ?? [];
    const after = currentOrigins.get(refKey(declarationRow.ref)) ?? [];
    if (before.length !== 1 || after.length !== 1) return none("unmatched-target");
    const source = before[0]!;
    if (
      source.fingerprint === null ||
      origin.fingerprint === null ||
      source.fingerprint !== origin.fingerprint
    ) {
      return none("state-incompatible");
    }
    return Object.freeze({
      kind: "preserved" as const,
      originId: source.originId,
      declarationSlot: source.declarationSlot,
    });
  };

  const origins = input.current.signalFacts.origins.map((origin) =>
    Object.freeze({
      originId: origin.originId,
      declarationSlot: origin.declarationSlot,
      declaration: Object.freeze({ rosterId: currentRoster.rosterId, ref: origin.declaration.ref }),
      fingerprint: origin.fingerprint,
      transferable: origin.transferable,
      predecessor: predecessorOf(origin),
    }),
  );

  const receiverFacts = input.current.receiverFacts;
  const singleShot = (receivers: readonly SlotId[]): boolean =>
    receivers.length > 0 &&
    receivers.every((slot) => receiverFacts.get(slot)?.childrenReadOnce === true);
  const links = input.current.signalFacts.links.map((link) =>
    Object.freeze({
      declarationSlot: link.declarationSlot,
      site: link.site,
      kind: link.kind,
      placement:
        link.placement.kind === "passed-children"
          ? Object.freeze({
              kind: "passed-children" as const,
              receiversSingleShot: singleShot(link.placement.receivers),
            })
          : link.placement,
    }),
  );

  return runtimeSignalPlanV1({
    revision: 1,
    sourceTarget: input.sourceTarget,
    imageId: input.imageId,
    predecessorImageId: input.predecessorImageId,
    origins,
    links,
    untagged: input.current.signalFacts.untagged.map((row) => {
      if (row.site !== null) {
        const selected = currentRows.get(refKey(row.site.ref));
        if (
          selected === undefined ||
          selected.contentId !== row.site.contentId ||
          (selected.kind !== "declaration" && selected.kind !== "statement")
        ) {
          throw new TypeError("current untagged creation differs from its roster row");
        }
      }
      return Object.freeze({
        declarationSlot: row.declarationSlot,
        site:
          row.site === null
            ? null
            : Object.freeze({ rosterId: currentRoster.rosterId, ref: row.site.ref }),
      });
    }),
    moves,
  });
}
