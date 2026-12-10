import { bytesToHex, canonicalBytewiseCompare, isCanonicalId } from "@karst/crypto";
import { reuseAssertEnabled, workCount } from "@karst/crypto/work";

import type { NfRecordId } from "./nf-record-id";

import {
  authoredSiteRefKey,
  authoredSiteRosterModulePartIdV1,
  authoredSiteRosterModuleRowsV1,
  authoredSiteRowAtOccurrenceV1,
  compareAuthoredSiteAddresses,
  compareAuthoredSiteRefs,
  isCanonicalAuthoredSiteRosterV1,
  resolveAuthoredSiteAddress,
  validateAuthoredSiteRoster,
  type SourceAuthoredSiteRosterV1,
  type AuthoredElementHead,
  type AuthoredNfPathStep,
  type AuthoredSiteAddress,
  type AuthoredSiteRef,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterId,
  type AuthoredSiteRosterRow,
  type AuthoredSourceSpan,
} from "./authored-site-roster";
import type { AuthoredSiteLineageWitnessId } from "./authored-site-lineage";
import {
  compareAuthoredDeclarationRefs,
  continuousDeclarationCorrespondence,
  siteContinuousDeclarationCorrespondence,
  encodeAuthoredDeclarationRef,
  type AuthoredDeclarationRef,
  type DeclarationCorrespondence,
} from "./project-correspondence";

/**
 * The rows the matcher reads and the id their addresses name. A validated source roster is one; so
 * are the site rows a host holds in its received execution units under the issuer's roster id,
 * which carry no project head or program basis.
 */
export interface AuthoredSiteRowSetV1 {
  readonly rosterId: AuthoredSiteRosterId;
  readonly rows: readonly AuthoredSiteRosterRow[];
}

export const AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1 = Object.freeze({
  rosterRows: 65_536,
  declarationRows: 65_536,
  declarationCandidates: 65_536,
  evidenceEdges: 65_536,
  ambiguityGroups: 256,
  ambiguityEndpoints: 1_024,
  ambiguityEdges: 2_048,
} as const);

export type AuthoredSiteStructuralRung =
  | "equal-head"
  | "tie-refinement"
  | "literal-attributes"
  | "child-overlap"
  | "shallow-fallback";

export type DirectAuthoredSiteTransitionEvidence =
  | { readonly kind: "lineage"; readonly witnessId: AuthoredSiteLineageWitnessId }
  | {
      readonly kind: "declaration";
      readonly pairs: readonly [
        AuthoredDeclarationIdentityPair,
        ...AuthoredDeclarationIdentityPair[],
      ];
    }
  | { readonly kind: "structural"; readonly rung: AuthoredSiteStructuralRung }
  /**
   * Both rows sit at one occurrence path of a module the transition carried: the module's path holds
   * equal file bytes in both source trees (`carriedModulePaths`).
   */
  | { readonly kind: "carried" }
  /**
   * The batch's NF operations kept the node (`AuthoredSiteOperationPairV1`), or the row is unchanged
   * at the place the batch's kept nodes put it (`lockKeptPositions`, accepted matching only).
   */
  | { readonly kind: "operation" };

/**
 * A row the issuer's NF operations kept, at its row on each side: the executor followed the node
 * through the batch's edits, and the issuer checked both rows' occurrence and content id against
 * its rosters. Exact, but not a proof: a pair the matcher cannot use is dropped, and its rows match
 * as without it.
 */
export interface AuthoredSiteOperationPairV1 {
  readonly previous: AuthoredSiteRef;
  readonly next: AuthoredSiteRef;
}

/** One node an NF operation batch kept (`@karst/nf-transform` `NfKeptNodeV1`). */
export interface AuthoredSiteKeptNodeV1 {
  readonly observed: readonly number[];
  readonly observedId: string;
  readonly occurrence: readonly number[];
  readonly id: string;
  /**
   * The batch edited the node's child list: each observed child it left is kept too, or
   * `replaced`, so an observed child with no row is one it removed.
   */
  readonly holder?: true;
  /**
   * The batch replaced the node in place: `id` is its replacement's. A place, not a kept node: no
   * operation pair, and no removal below it.
   */
  readonly replaced?: true;
}

/**
 * The nodes an NF operation batch kept in one module it rewrote, observed in the module of the
 * previous roster and final in the module of the next (the preparer checks both NF root ids).
 */
export interface AuthoredSiteKeptModuleV1 {
  readonly path: string;
  readonly kept: readonly AuthoredSiteKeptNodeV1[];
}

/**
 * The operation pairs of an NF operation batch's kept nodes: each node's observed row in
 * `previousRoster` and final row in `nextRoster`, both found by module and occurrence path, both
 * holding the node's content id and of the same kind. A `replaced` node or any other node gives no
 * pair, and so does every node of a roster this package did not canonicalize. One lookup per side
 * per node, in the occurrence index each module part built when validated.
 */
export function authoredSiteOperationPairsV1(input: {
  readonly previousRoster: AuthoredSiteRowSetV1;
  readonly nextRoster: AuthoredSiteRowSetV1;
  readonly modules: readonly {
    readonly path: string;
    readonly kept: readonly AuthoredSiteKeptNodeV1[];
  }[];
}): readonly AuthoredSiteOperationPairV1[] {
  const pairs: AuthoredSiteOperationPairV1[] = [];
  for (const module of input.modules) {
    for (const node of module.kept) {
      if (node.replaced === true) continue;
      const previous = authoredSiteRowAtOccurrenceV1(
        input.previousRoster,
        module.path,
        node.observed,
      );
      const next = authoredSiteRowAtOccurrenceV1(input.nextRoster, module.path, node.occurrence);
      if (
        previous === undefined ||
        next === undefined ||
        previous.contentId !== node.observedId ||
        next.contentId !== node.id ||
        previous.kind !== next.kind
      )
        continue;
      // More pairs than the matcher takes give none: its rows match as without them.
      if (pairs.length === AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.evidenceEdges)
        return Object.freeze([]);
      pairs.push(Object.freeze({ previous: previous.ref, next: next.ref }));
    }
  }
  return Object.freeze(pairs);
}

export interface AuthoredDeclarationIdentityPair {
  readonly previous: AuthoredDeclarationRef;
  readonly next: AuthoredDeclarationRef;
}

export type DirectAuthoredSiteTransitionRow =
  | {
      readonly kind: "preserve" | "break";
      readonly previous: AuthoredSiteRef;
      readonly next: AuthoredSiteRef;
      readonly evidence: DirectAuthoredSiteTransitionEvidence;
    }
  /**
   * `evidence` `operation`: the NF operation batch removed (made) the row (`lockKeptPositions`), so
   * no matcher of the transition pairs it.
   */
  | {
      readonly kind: "remove";
      readonly previous: AuthoredSiteRef;
      readonly evidence?: AuthoredSiteByBatchEvidenceV1;
    }
  | {
      readonly kind: "add";
      readonly next: AuthoredSiteRef;
      readonly evidence?: AuthoredSiteByBatchEvidenceV1;
    };

export type AuthoredSiteByBatchEvidenceV1 = { readonly kind: "operation" };

/**
 * The rows an NF operation batch removed (`removed`, previous refs) and made (`made`, next refs):
 * its accepted correspondence's `remove` and `add` rows with `operation` evidence. No rule of the
 * record matcher pairs them, as none of the accepted matcher does.
 */
export interface AuthoredSiteBatchRowsV1 {
  readonly removed: readonly AuthoredSiteRef[];
  readonly made: readonly AuthoredSiteRef[];
}

/** The batch rows of an accepted correspondence; undefined when it holds none. */
export function authoredSiteBatchRowsV1(
  rows: readonly DirectAuthoredSiteTransitionRow[],
): AuthoredSiteBatchRowsV1 | undefined {
  const removed: AuthoredSiteRef[] = [];
  const made: AuthoredSiteRef[] = [];
  for (const row of rows) {
    if (row.kind === "remove" && row.evidence !== undefined) removed.push(row.previous);
    else if (row.kind === "add" && row.evidence !== undefined) made.push(row.next);
  }
  return removed.length === 0 && made.length === 0
    ? undefined
    : Object.freeze({ removed: Object.freeze(removed), made: Object.freeze(made) });
}

export interface VerifiedAuthoredSiteEvidenceEdge {
  readonly kind: "lineage";
  readonly previous: AuthoredSiteAddress;
  readonly next: AuthoredSiteAddress;
  readonly witnessId: AuthoredSiteLineageWitnessId;
}

/** Origin-neutral candidate graph emitted by the declaration preparer; it is never proof. */
export interface AuthoredDeclarationCandidateEdge {
  readonly previous: AuthoredDeclarationRef;
  readonly next: AuthoredDeclarationRef;
}

export interface AuthoredSiteCorrespondenceInput {
  readonly previousRoster: AuthoredSiteRoster;
  readonly nextRoster: AuthoredSiteRoster;
  /** Already-verified declaration authority for this exact transition. */
  readonly declarations: readonly DeclarationCorrespondence[];
  /** Complete unresolved declaration candidate edges, without ingress or ordering identity. */
  readonly declarationCandidates: readonly AuthoredDeclarationCandidateEdge[];
  /** Already-verified retained witness endpoints and their exact ids. */
  readonly evidence: readonly VerifiedAuthoredSiteEvidenceEdge[];
  /**
   * Module paths whose file bytes are equal in both source trees, sorted by UTF-8 bytes
   * (`carriedProjectSourcePathsV1`). A path a change rewrote to identical bytes is carried.
   */
  readonly carriedModulePaths: readonly string[];
  /**
   * The kept nodes of the NF operation batch that made the change, per module it rewrote; absent
   * for any other change. A carried module's are dropped.
   */
  readonly keptNodes?: readonly AuthoredSiteKeptModuleV1[];
}

export interface AuthoredSiteAmbiguityEndpoint {
  readonly address: AuthoredSiteAddress;
  readonly span: AuthoredSourceSpan;
}

export interface AuthoredSiteAmbiguityCandidate {
  readonly previous: AuthoredSiteAddress;
  readonly next: AuthoredSiteAddress;
}

export interface AuthoredSiteAmbiguityGroup {
  readonly rowKind: "declaration" | "element";
  readonly previousCount: number;
  readonly nextCount: number;
  readonly candidateCount: number;
  readonly previous: readonly AuthoredSiteAmbiguityEndpoint[];
  readonly next: readonly AuthoredSiteAmbiguityEndpoint[];
  readonly candidates: readonly AuthoredSiteAmbiguityCandidate[];
  readonly truncated: boolean;
}

export interface AuthoredSiteAmbiguityReport {
  readonly groupCount: number;
  readonly candidateCount: number;
  readonly groups: readonly AuthoredSiteAmbiguityGroup[];
  readonly truncated: boolean;
}

export interface AuthoredSiteCorrespondenceResult {
  readonly rows: readonly DirectAuthoredSiteTransitionRow[];
  readonly ambiguity: AuthoredSiteAmbiguityReport;
}

export type AuthoredSiteCorrespondenceErrorReason =
  | "invalid-heads"
  | "bounds-exceeded"
  | "invalid-declaration-correspondence"
  | "invalid-evidence";

export class AuthoredSiteCorrespondenceError extends Error {
  constructor(
    readonly reason: AuthoredSiteCorrespondenceErrorReason,
    message: string,
  ) {
    super(`authored site correspondence: ${message}`);
    this.name = "AuthoredSiteCorrespondenceError";
  }
}

type ElementRow = Extract<AuthoredSiteRosterRow, { readonly kind: "element" }>;
type DeclarationRow = Extract<AuthoredSiteRosterRow, { readonly kind: "declaration" }>;

interface LockedPair {
  readonly previous: AuthoredSiteRosterRow;
  readonly next: AuthoredSiteRosterRow;
  readonly row: Extract<DirectAuthoredSiteTransitionRow, { readonly kind: "preserve" | "break" }>;
}

interface DeclarationIndex {
  readonly previous: RosterIndex;
  readonly next: RosterIndex;
  readonly correspondencesByPrevious: Map<string, DeclarationCorrespondence>;
  readonly correspondencesByNext: Map<string, DeclarationCorrespondence>;
  readonly candidates: readonly AuthoredDeclarationCandidateEdge[];
}

/** Lookups into one roster; each reads only the index of the module its argument names. */
interface RosterIndex {
  /** The row at `ref`. */
  row(ref: AuthoredSiteRef): AuthoredSiteRosterRow | undefined;
  /** The declaration row that binds `binding`. */
  declarationRow(binding: AuthoredDeclarationRef): DeclarationRow | undefined;
  /** The roster's own ref of `binding`. */
  binding(binding: AuthoredDeclarationRef): AuthoredDeclarationRef | undefined;
  /** The declaration rows enclosing `row`, a row of this roster, outermost first. */
  chain(row: AuthoredSiteRosterRow): readonly DeclarationRow[];
}

/** One module's rows indexed (or a whole roster's, when its modules are not known). */
interface ModuleIndex {
  readonly byRef: ReadonlyMap<string, AuthoredSiteRosterRow>;
  readonly declarationsByBinding: ReadonlyMap<string, DeclarationRow>;
  readonly bindings: ReadonlyMap<string, AuthoredDeclarationRef>;
  readonly declarationChains: ReadonlyMap<string, readonly DeclarationRow[]>;
}

interface DerivationState {
  readonly carriedModulePaths: ReadonlySet<string>;
  readonly previousRoster: AuthoredSiteRowSetV1;
  readonly nextRoster: AuthoredSiteRowSetV1;
  /** The rows matching reads: every roster row outside `carried`, in roster order. */
  readonly previousRows: readonly AuthoredSiteRosterRow[];
  readonly nextRows: readonly AuthoredSiteRosterRow[];
  /** Each module written directly (`carriedModulePlan`), by path. */
  readonly carried: ReadonlyMap<string, DirectModuleV1>;
  readonly declarations: DeclarationIndex;
  readonly lockedByPrevious: Map<string, LockedPair>;
  readonly lockedByNext: Map<string, LockedPair>;
  /**
   * Rows the batch removed (previous side) or made (next side), by ref key: below a holder, at a
   * child the batch's kept nodes do not reach (`lockKeptPositions`). No later rule pairs them.
   */
  readonly removedByBatch: Set<string>;
  readonly madeByBatch: Set<string>;
}

function fail(reason: AuthoredSiteCorrespondenceErrorReason, message: string): never {
  throw new AuthoredSiteCorrespondenceError(reason, message);
}

/** Witness addresses resolve only in a source roster; unit row sets carry none. */
function sourceRosterOf(roster: AuthoredSiteRowSetV1): SourceAuthoredSiteRosterV1 {
  if (!("revision" in roster)) fail("invalid-evidence", "address evidence needs a source roster");
  return roster as SourceAuthoredSiteRosterV1;
}

const bytesKey = bytesToHex;

const refKey = authoredSiteRefKey;

/** Keys of frozen declaration refs whose fields are data; such a ref cannot change. */
const FROZEN_DECLARATION_KEYS = new WeakMap<AuthoredDeclarationRef, string>();

/** Map key for one declaration ref: the lowercase hex of its encoding, cached for a frozen ref. */
export function authoredDeclarationRefKey(ref: AuthoredDeclarationRef): string {
  const known = FROZEN_DECLARATION_KEYS.get(ref);
  if (known !== undefined) return known;
  const key = bytesKey(encodeAuthoredDeclarationRef(ref));
  if (
    Object.isFrozen(ref) &&
    Object.values(Object.getOwnPropertyDescriptors(ref)).every(
      (field) => "value" in field && typeof field.value === "string",
    )
  )
    FROZEN_DECLARATION_KEYS.set(ref, key);
  return key;
}

const UTF8_KEYS = new Map<string, string>();
const UTF8 = new TextEncoder();

function utf8Key(value: string): string {
  let key = UTF8_KEYS.get(value);
  if (key !== undefined) return key;
  key = bytesKey(UTF8.encode(value));
  if (UTF8_KEYS.size >= 16_384) UTF8_KEYS.clear();
  UTF8_KEYS.set(value, key);
  return key;
}
function boundedArray<T>(value: readonly T[], bound: number, name: string): readonly T[] {
  if (!Array.isArray(value) || value.length > bound) {
    return fail("bounds-exceeded", `${name} exceeds its ${bound}-item bound`);
  }
  return value;
}

/**
 * Indexes of module rows arrays. A canonical roster's arrays are its parts' rows, which a successor
 * roster keeps as the same arrays for each module it did not rebuild; an index is a function of the
 * rows alone, so each edit indexes only the modules it rebuilt.
 */
const MODULE_INDEXES = new WeakMap<readonly AuthoredSiteRosterRow[], ModuleIndex>();

/** A declaration row's chain never leaves its module: a row's source parent is in its own module. */
function moduleIndex(rows: readonly AuthoredSiteRosterRow[], canonical: boolean): ModuleIndex {
  const known = canonical ? MODULE_INDEXES.get(rows) : undefined;
  if (known !== undefined) return known;
  const byRef = new Map(rows.map((row) => [refKey(row.ref), row]));
  const declarationsByBinding = new Map<string, DeclarationRow>();
  const bindings = new Map<string, AuthoredDeclarationRef>();
  for (const row of rows) {
    if (row.kind !== "declaration") continue;
    for (const declaration of row.declarations) {
      const key = authoredDeclarationRefKey(declaration);
      declarationsByBinding.set(key, row);
      bindings.set(key, declaration);
    }
  }
  const declarationChains = new Map<string, readonly DeclarationRow[]>();
  const visit = (row: AuthoredSiteRosterRow): readonly DeclarationRow[] => {
    const key = refKey(row.ref);
    const found = declarationChains.get(key);
    if (found !== undefined) return found;
    if (row.sourceParent === null) {
      const empty = Object.freeze([]) as readonly DeclarationRow[];
      declarationChains.set(key, empty);
      return empty;
    }
    const parent = byRef.get(refKey(row.sourceParent))!;
    const parentChain = visit(parent);
    const chain =
      parent.kind === "declaration" ? Object.freeze([...parentChain, parent]) : parentChain;
    declarationChains.set(key, chain);
    return chain;
  };
  for (const row of rows) visit(row);
  const index = Object.freeze({ byRef, declarationsByBinding, bindings, declarationChains });
  if (canonical) MODULE_INDEXES.set(rows, index);
  return index;
}

const ROSTER_INDEXES = new WeakMap<readonly AuthoredSiteRosterRow[], RosterIndex>();

/**
 * A canonical roster is indexed per module part (`moduleIndex`), each module on its first lookup;
 * any other roster is indexed whole.
 */
function rosterIndex(roster: AuthoredSiteRowSetV1): RosterIndex {
  const modules = isCanonicalAuthoredSiteRosterV1(roster)
    ? authoredSiteRosterModuleRowsV1(roster)
    : undefined;
  const known = modules === undefined ? undefined : ROSTER_INDEXES.get(roster.rows);
  if (known !== undefined) return known;
  const whole = modules === undefined ? moduleIndex(roster.rows, false) : undefined;
  const at = (modulePath: string): ModuleIndex | undefined => {
    if (whole !== undefined) return whole;
    const rows = modules!.get(modulePath);
    return rows === undefined ? undefined : moduleIndex(rows, true);
  };
  const index: RosterIndex = Object.freeze({
    row: (ref: AuthoredSiteRef) => at(modulePathOfRef(ref))?.byRef.get(refKey(ref)),
    declarationRow: (binding: AuthoredDeclarationRef) =>
      at(binding.modulePath)?.declarationsByBinding.get(authoredDeclarationRefKey(binding)),
    binding: (binding: AuthoredDeclarationRef) =>
      at(binding.modulePath)?.bindings.get(authoredDeclarationRefKey(binding)),
    chain: (row: AuthoredSiteRosterRow) =>
      at(modulePathOf(row))!.declarationChains.get(refKey(row.ref))!,
  });
  if (modules !== undefined) ROSTER_INDEXES.set(roster.rows, index);
  return index;
}

function validateDeclarationInput(
  value: readonly DeclarationCorrespondence[],
  candidateValue: readonly AuthoredDeclarationCandidateEdge[],
  previous: RosterIndex,
  next: RosterIndex,
): DeclarationIndex {
  const rows = boundedArray(
    value,
    AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.declarationRows,
    "declaration correspondence",
  );
  const correspondencesByPrevious = new Map<string, DeclarationCorrespondence>();
  const correspondencesByNext = new Map<string, DeclarationCorrespondence>();
  for (const row of rows) {
    if (row.identity !== "equal" && row.identity !== "break") {
      fail("invalid-declaration-correspondence", "declaration identity is not closed");
    }
    if (row.evidence === "explicit-break" && row.identity !== "break") {
      fail("invalid-declaration-correspondence", "an explicit break hint must break identity");
    }
    const previousKey = authoredDeclarationRefKey(row.previous);
    const nextKey = authoredDeclarationRefKey(row.next);
    if (
      previous.declarationRow(row.previous) === undefined ||
      next.declarationRow(row.next) === undefined
    ) {
      fail(
        "invalid-declaration-correspondence",
        "a declaration endpoint is not in its exact roster",
      );
    }
    if (correspondencesByPrevious.has(previousKey) || correspondencesByNext.has(nextKey)) {
      fail("invalid-declaration-correspondence", "declaration correspondence is not bijective");
    }
    correspondencesByPrevious.set(previousKey, row);
    correspondencesByNext.set(nextKey, row);
  }
  const candidateKeys = new Set<string>();
  const candidates: AuthoredDeclarationCandidateEdge[] = [];
  for (const candidate of boundedArray(
    candidateValue,
    AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.declarationCandidates,
    "declaration candidates",
  )) {
    const previousKey = authoredDeclarationRefKey(candidate.previous);
    const nextKey = authoredDeclarationRefKey(candidate.next);
    const canonicalPrevious = previous.binding(candidate.previous);
    const canonicalNext = next.binding(candidate.next);
    if (canonicalPrevious === undefined || canonicalNext === undefined) {
      fail(
        "invalid-declaration-correspondence",
        "a declaration candidate is not in its exact roster",
      );
    }
    const key = `${previousKey}:${nextKey}`;
    if (candidateKeys.has(key)) continue;
    candidateKeys.add(key);
    candidates.push(Object.freeze({ previous: canonicalPrevious, next: canonicalNext }));
  }
  candidates.sort((left, right) => {
    const previousOrder = compareAuthoredDeclarationRefs(left.previous, right.previous);
    return previousOrder !== 0
      ? previousOrder
      : compareAuthoredDeclarationRefs(left.next, right.next);
  });
  return {
    previous,
    next,
    correspondencesByPrevious,
    correspondencesByNext,
    candidates: Object.freeze(candidates),
  };
}

function modulePathOf(row: AuthoredSiteRosterRow): string {
  return modulePathOfRef(row.ref);
}

function modulePathOfRef(ref: AuthoredSiteRef): string {
  return ref.container.kind === "module"
    ? ref.container.modulePath
    : ref.container.declaration.modulePath;
}

/**
 * Continuity of one certified row, the single predicate shared by site matching inside
 * an edited declaration and runtime signal transfer. `preserve` is continuous. A `break`
 * is continuous when every declaration pair of the row is continuous by the name contract
 * ({@link continuousDeclarationCorrespondence}) and maps to the successor binding the row names.
 * `declarations` is keyed by the hex of {@link encodeAuthoredDeclarationRef} of each previous ref.
 */
export function continuousTransitionEvidence(
  kind: "preserve" | "break",
  evidence: DirectAuthoredSiteTransitionEvidence,
  declarations: ReadonlyMap<string, DeclarationCorrespondence>,
): boolean {
  if (kind === "preserve") return true;
  if (evidence.kind !== "declaration") return false;
  return evidence.pairs.every((pair) => {
    const row = declarations.get(authoredDeclarationRefKey(pair.previous));
    return (
      row !== undefined &&
      compareAuthoredDeclarationRefs(row.next, pair.next) === 0 &&
      continuousDeclarationCorrespondence(row)
    );
  });
}

/** A locked enclosing declaration pair that admits its sites to matching. */
function continuousDeclarationPair(
  locked: LockedPair | undefined,
  state: DerivationState,
): boolean {
  return (
    locked !== undefined &&
    continuousTransitionEvidence(
      locked.row.kind,
      locked.row.evidence,
      state.declarations.correspondencesByPrevious,
    )
  );
}

function sourceChainsPair(
  previous: AuthoredSiteRosterRow,
  next: AuthoredSiteRosterRow,
  state: DerivationState,
): boolean {
  if (modulePathOf(previous) !== modulePathOf(next)) return false;
  const previousChain = state.declarations.previous.chain(previous);
  const nextChain = state.declarations.next.chain(next);
  if (previousChain.length !== nextChain.length) return false;
  return previousChain.every((row, index) => {
    const locked = state.lockedByPrevious.get(refKey(row.ref));
    return (
      continuousDeclarationPair(locked, state) &&
      refKey(locked!.next.ref) === refKey(nextChain[index]!.ref)
    );
  });
}

function declarationPairEvidence(
  previous: DeclarationRow,
  next: DeclarationRow,
  state: DerivationState,
): Extract<DirectAuthoredSiteTransitionEvidence, { readonly kind: "declaration" }> | undefined {
  if (previous.declarations.length === 0 || next.declarations.length === 0) return undefined;
  if (previous.declarations.length !== next.declarations.length) return undefined;
  const pairs: AuthoredDeclarationIdentityPair[] = [];
  const target = new Set(next.declarations.map(authoredDeclarationRefKey));
  for (const declaration of previous.declarations) {
    const pair = state.declarations.correspondencesByPrevious.get(
      authoredDeclarationRefKey(declaration),
    );
    if (pair === undefined || !target.delete(authoredDeclarationRefKey(pair.next)))
      return undefined;
    const canonicalNext = state.declarations.next.binding(pair.next)!;
    pairs.push(Object.freeze({ previous: declaration, next: canonicalNext }));
  }
  if (target.size !== 0) return undefined;
  pairs.sort((left, right) => {
    const previousOrder = compareAuthoredDeclarationRefs(left.previous, right.previous);
    return previousOrder !== 0
      ? previousOrder
      : compareAuthoredDeclarationRefs(left.next, right.next);
  });
  return Object.freeze({
    kind: "declaration",
    pairs: Object.freeze(pairs) as [
      AuthoredDeclarationIdentityPair,
      ...AuthoredDeclarationIdentityPair[],
    ],
  });
}

function lock(
  state: DerivationState,
  previous: AuthoredSiteRosterRow,
  next: AuthoredSiteRosterRow,
  evidence: DirectAuthoredSiteTransitionEvidence,
  identity: "preserve" | "break",
): void {
  const previousKey = refKey(previous.ref);
  const nextKey = refKey(next.ref);
  if (state.lockedByPrevious.has(previousKey) || state.lockedByNext.has(nextKey)) {
    fail("invalid-evidence", "two asserted pairs share an endpoint");
  }
  const row = Object.freeze({
    kind: identity,
    previous: previous.ref,
    next: next.ref,
    evidence,
  });
  const pair = Object.freeze({ previous, next, row });
  state.lockedByPrevious.set(previousKey, pair);
  state.lockedByNext.set(nextKey, pair);
}

interface ResolvedEvidenceEdge {
  readonly edge: VerifiedAuthoredSiteEvidenceEdge;
  readonly previous: AuthoredSiteRosterRow;
  readonly next: AuthoredSiteRosterRow;
}

interface DeclarationPlan {
  readonly previous: DeclarationRow;
  readonly next: DeclarationRow;
  readonly evidence: DirectAuthoredSiteTransitionEvidence;
  readonly asserted: boolean;
  readonly declarationIdentity: "equal" | "break";
}

export const IMPORT_ROW_KINDS: ReadonlySet<DeclarationRow["nfKind"]> = new Set([
  "ImportDecl",
  "NamespaceImportDecl",
]);

/**
 * An import statement is one row whose bindings are independent atoms: adding or removing a
 * binding is an ordinary edit, not a partial pairing. The row pairs with the one successor import
 * row its paired bindings land in, when no other import row has a paired binding there. Bindings
 * that split into or merge from other import statements leave those rows unpaired (remove and
 * add); each binding keeps its own declaration pair either way, and an import row owns no sites.
 */
function importDeclarationPlan(
  previous: DeclarationRow,
  present: readonly DeclarationCorrespondence[],
  state: DerivationState,
): DeclarationPlan | undefined {
  const rowOf = (row: DeclarationCorrespondence) =>
    state.declarations.next.declarationRow(row.next)!;
  // A binding that became a local declaration leaves this statement; it claims no import row.
  const imported = present.filter((row) => IMPORT_ROW_KINDS.has(rowOf(row).nfKind));
  if (imported.length === 0) return undefined;
  const next = rowOf(imported[0]!);
  const own = new Set(previous.declarations.map(authoredDeclarationRefKey));
  const pairs: AuthoredDeclarationIdentityPair[] = [];
  for (const row of imported) {
    if (rowOf(row) !== next) return undefined;
    pairs.push(
      Object.freeze({
        previous: state.declarations.previous.binding(row.previous)!,
        next: state.declarations.next.binding(row.next)!,
      }),
    );
  }
  // Only another import row can claim `next`; a local that became an import binding claims nothing.
  for (const binding of next.declarations) {
    const row = state.declarations.correspondencesByNext.get(authoredDeclarationRefKey(binding));
    if (row === undefined || own.has(authoredDeclarationRefKey(row.previous))) continue;
    const origin = state.declarations.previous.declarationRow(row.previous)!;
    if (IMPORT_ROW_KINDS.has(origin.nfKind)) return undefined;
  }
  pairs.sort((left, right) => compareAuthoredDeclarationRefs(left.previous, right.previous));
  const evidence = Object.freeze({
    kind: "declaration" as const,
    pairs: Object.freeze(pairs) as [
      AuthoredDeclarationIdentityPair,
      ...AuthoredDeclarationIdentityPair[],
    ],
  });
  const declarationIdentity = imported.every((row) => row.identity === "equal") ? "equal" : "break";
  return { previous, next, evidence, asserted: false, declarationIdentity };
}

function namedDeclarationPlan(
  previous: DeclarationRow,
  state: DerivationState,
): DeclarationPlan | undefined {
  if (previous.declarations.length === 0) return undefined;
  const mapped = previous.declarations.map((declaration) =>
    state.declarations.correspondencesByPrevious.get(authoredDeclarationRefKey(declaration)),
  );
  const present = mapped.filter((row): row is DeclarationCorrespondence => row !== undefined);
  if (present.length === 0) return undefined;
  if (IMPORT_ROW_KINDS.has(previous.nfKind)) return importDeclarationPlan(previous, present, state);
  if (present.length !== previous.declarations.length) {
    fail(
      "invalid-declaration-correspondence",
      "a multi-binding source row is only partially paired",
    );
  }
  // A local binding that became an import binding leaves its row a remove plus an add.
  if (
    present.some((row) =>
      IMPORT_ROW_KINDS.has(state.declarations.next.declarationRow(row.next)!.nfKind),
    )
  )
    return undefined;
  const next = state.declarations.next.declarationRow(present[0]!.next)!;
  const evidence = declarationPairEvidence(previous, next, state);
  if (evidence === undefined) {
    fail(
      "invalid-declaration-correspondence",
      "declaration bindings disagree on their source-row pair",
    );
  }
  const identity = present[0]!.identity;
  if (present.some((row) => row.identity !== identity)) {
    fail(
      "invalid-declaration-correspondence",
      "declaration bindings disagree on source-row identity",
    );
  }
  return { previous, next, evidence, asserted: false, declarationIdentity: identity };
}

function validateAndResolveEvidence(
  state: DerivationState,
  evidenceValue: readonly VerifiedAuthoredSiteEvidenceEdge[],
): readonly ResolvedEvidenceEdge[] {
  const evidence = [
    ...boundedArray(
      evidenceValue,
      AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.evidenceEdges,
      "verified evidence",
    ),
  ]
    .map((edge) => {
      validateEvidenceId(edge);
      return Object.freeze({
        edge,
        previous: resolveAuthoredSiteAddress(sourceRosterOf(state.previousRoster), edge.previous),
        next: resolveAuthoredSiteAddress(sourceRosterOf(state.nextRoster), edge.next),
      });
    })
    .sort((left, right) => {
      const previous = compareAuthoredSiteAddresses(left.edge.previous, right.edge.previous);
      return previous !== 0
        ? previous
        : compareAuthoredSiteAddresses(left.edge.next, right.edge.next);
    });
  const previousEndpoints = new Set<string>();
  const nextEndpoints = new Set<string>();
  const singlePairIds = new Set<string>();
  for (const resolved of evidence) {
    const { edge, previous, next } = resolved;
    const previousKey = refKey(previous.ref);
    const nextKey = refKey(next.ref);
    if (previousEndpoints.has(previousKey) || nextEndpoints.has(nextKey)) {
      fail("invalid-evidence", "two asserted pairs share an endpoint");
    }
    previousEndpoints.add(previousKey);
    nextEndpoints.add(nextKey);
    if (singlePairIds.has(edge.witnessId)) fail("invalid-evidence", "an evidence id is reused");
    singlePairIds.add(edge.witnessId);
    if (previous.kind !== next.kind) fail("invalid-evidence", "evidence endpoint kinds disagree");
    if (
      (previous.kind === "declaration" && previous.declarations.length !== 0) ||
      (next.kind === "declaration" && next.declarations.length !== 0)
    )
      fail("invalid-evidence", "named declaration rows cannot acquire independent evidence");
    if (
      previous.kind === "element" &&
      next.kind === "element" &&
      elementClass(previous.head) !== elementClass(next.head)
    )
      fail("invalid-evidence", "JSX evidence endpoints have different element classes");
  }
  return Object.freeze(evidence);
}

function lockDeclarations(
  state: DerivationState,
  evidence: readonly ResolvedEvidenceEdge[],
): Set<ResolvedEvidenceEdge> {
  const plans: DeclarationPlan[] = [];
  for (const previous of state.previousRows) {
    if (previous.kind !== "declaration") continue;
    const plan = namedDeclarationPlan(previous, state);
    if (plan !== undefined) plans.push(plan);
  }
  const declarationEvidence = new Set<ResolvedEvidenceEdge>();
  for (const resolved of evidence) {
    if (resolved.previous.kind !== "declaration" || resolved.next.kind !== "declaration") continue;
    declarationEvidence.add(resolved);
    plans.push({
      previous: resolved.previous,
      next: resolved.next,
      evidence: evidenceFor(resolved.edge),
      asserted: true,
      declarationIdentity: "equal",
    });
  }
  plans.sort((left, right) => {
    const leftDepth = state.declarations.previous.chain(left.previous).length;
    const rightDepth = state.declarations.previous.chain(right.previous).length;
    return leftDepth - rightDepth || compareAuthoredSiteRefs(left.previous.ref, right.previous.ref);
  });
  for (const plan of plans) {
    const chainContinuous = sourceChainsPair(plan.previous, plan.next, state);
    if (plan.asserted && !chainContinuous) {
      fail("invalid-evidence", "evidence cannot override an unproved declaration-site chain");
    }
    // The row keeps its own identity: an edited body is `break`, yet stays continuous for its sites.
    const identity = chainContinuous && plan.declarationIdentity === "equal" ? "preserve" : "break";
    lock(state, plan.previous, plan.next, plan.evidence, identity);
  }
  return declarationEvidence;
}

/**
 * The element's head class. Exported so a second matcher (the project service's
 * signal-only site matcher) shares this spelling rather than
 * keeping a second copy that can drift from the certifier's.
 */
export function elementClass(head: AuthoredElementHead): AuthoredElementHead["kind"] {
  return head.kind;
}

function headsEqual(previous: ElementRow, next: ElementRow, state: DerivationState): boolean {
  if (previous.head.kind !== next.head.kind) return false;
  switch (previous.head.kind) {
    case "intrinsic":
      return next.head.kind === "intrinsic" && previous.head.tag === next.head.tag;
    case "control-flow":
      return next.head.kind === "control-flow" && previous.head.binding === next.head.binding;
    case "fragment":
      return next.head.kind === "fragment";
    // A lexical binding has no declaration correspondence: the same spelling is the same head.
    case "lexical":
      return (
        next.head.kind === "lexical" &&
        previous.head.name === next.head.name &&
        JSON.stringify(previous.head.members ?? []) === JSON.stringify(next.head.members ?? [])
      );
    case "component": {
      if (
        next.head.kind !== "component" ||
        JSON.stringify(previous.head.members ?? []) !== JSON.stringify(next.head.members ?? [])
      )
        return false;
      const pair = state.declarations.correspondencesByPrevious.get(
        authoredDeclarationRefKey(previous.head.binding),
      );
      return (
        pair !== undefined &&
        siteContinuousDeclarationCorrespondence(pair) &&
        compareAuthoredDeclarationRefs(pair.next, next.head.binding) === 0
      );
    }
  }
}

function evidenceFor(edge: VerifiedAuthoredSiteEvidenceEdge): DirectAuthoredSiteTransitionEvidence {
  return Object.freeze({ kind: "lineage", witnessId: edge.witnessId });
}

function validateEvidenceId(edge: VerifiedAuthoredSiteEvidenceEdge): void {
  if (edge.kind !== "lineage" || !isCanonicalId("aslw1_b3:", edge.witnessId)) {
    fail("invalid-evidence", "lineage witness id is malformed");
  }
}

function lockRemainingEvidence(
  state: DerivationState,
  evidence: readonly ResolvedEvidenceEdge[],
  declarationEvidence: ReadonlySet<ResolvedEvidenceEdge>,
): void {
  for (const resolved of evidence) {
    if (declarationEvidence.has(resolved)) continue;
    if (!sourceChainsPair(resolved.previous, resolved.next, state)) {
      fail("invalid-evidence", "evidence cannot override an unproved declaration-site chain");
    }
    const preserves =
      resolved.previous.kind !== "element" ||
      (resolved.next.kind === "element" && headsEqual(resolved.previous, resolved.next, state));
    lock(
      state,
      resolved.previous,
      resolved.next,
      evidenceFor(resolved.edge),
      preserves ? "preserve" : "break",
    );
  }
}

/** Position keys of deeply frozen snapshot rows, which a canonical roster's rows are. */
const CARRIED_POSITION_KEYS = new WeakMap<AuthoredSiteRosterRow, string>();

/** Key of a row's position in its module: module path, row kind and occurrence path. */
function carriedPositionKey(row: AuthoredSiteRosterRow, snapshot: boolean): string {
  let key = snapshot ? CARRIED_POSITION_KEYS.get(row) : undefined;
  if (key !== undefined) return key;
  key = JSON.stringify([
    modulePathOf(row),
    row.kind,
    row.occurrencePath.map((step) => [step.parentKind, step.role, step.index]),
  ]);
  if (snapshot) CARRIED_POSITION_KEYS.set(row, key);
  return key;
}

/**
 * Whether a row's source parent, and an element's syntactic parent, are locked to the other row's.
 * A non-declaration parent must preserve; declaration parents are judged by `sourceChainsPair`.
 */
function parentsPaired(
  previous: AuthoredSiteRosterRow,
  next: AuthoredSiteRosterRow,
  state: DerivationState,
): boolean {
  const paired = (left: AuthoredSiteRef | null, right: AuthoredSiteRef | null): boolean => {
    if (left === null || right === null) return left === right;
    const locked = state.lockedByPrevious.get(refKey(left));
    return (
      locked !== undefined &&
      refKey(locked.next.ref) === refKey(right) &&
      (locked.row.kind === "preserve" || locked.previous.kind === "declaration")
    );
  };
  return (
    paired(previous.sourceParent, next.sourceParent) &&
    (previous.kind !== "element" ||
      next.kind !== "element" ||
      paired(previous.syntacticParent, next.syntacticParent))
  );
}

/**
 * Carried-module evidence. A carried module has equal bytes at its path in both source trees, so its
 * rows sit at the same occurrence paths. Every unlocked row of it except a named declaration row
 * (the declaration lane pairs those) pairs with the unlocked row of the same kind at the same
 * occurrence path, when their declaration chains pair continuously and their parents are paired
 * with each other. Rows under a relocated parent take no part.
 * An element whose component head does not continue is a `break`, as for any evidence pair.
 */
function lockCarriedRows(state: DerivationState): void {
  if (state.carriedModulePaths.size === 0) return;
  const eligible = (row: AuthoredSiteRosterRow, side: "previous" | "next"): boolean => {
    const key = refKey(row.ref);
    const locked = side === "previous" ? state.lockedByPrevious : state.lockedByNext;
    return (
      state.carriedModulePaths.has(modulePathOf(row)) &&
      !locked.has(key) &&
      !(row.kind === "declaration" && row.declarations.length !== 0)
    );
  };
  // Canonical rosters hold deeply frozen snapshot rows in canonical ref order.
  const nextCanonical = isCanonicalAuthoredSiteRosterV1(state.nextRoster);
  const previousCanonical = isCanonicalAuthoredSiteRosterV1(state.previousRoster);
  const nextByPosition = new Map<string, AuthoredSiteRosterRow>();
  for (const next of state.nextRows) {
    if (eligible(next, "next")) nextByPosition.set(carriedPositionKey(next, nextCanonical), next);
  }
  if (nextByPosition.size === 0) return;
  // Ancestors before descendants, so a row's chain is decided before the rows it contains; equal
  // depths in ref order, which a canonical roster's rows already have (the sort is stable).
  const previousRows = state.previousRows
    .filter((row) => eligible(row, "previous"))
    .sort(
      previousCanonical
        ? (left, right) => left.occurrencePath.length - right.occurrencePath.length
        : (left, right) =>
            left.occurrencePath.length - right.occurrencePath.length ||
            compareAuthoredSiteRefs(left.ref, right.ref),
    );
  for (const previous of previousRows) {
    const next = nextByPosition.get(carriedPositionKey(previous, previousCanonical));
    if (
      next === undefined ||
      !parentsPaired(previous, next, state) ||
      !sourceChainsPair(previous, next, state)
    ) {
      continue;
    }
    const preserves =
      previous.kind !== "element" || (next.kind === "element" && headsEqual(previous, next, state));
    lock(
      state,
      previous,
      next,
      Object.freeze({ kind: "carried" }),
      preserves ? "preserve" : "break",
    );
  }
}

/**
 * The ordered `(parentKind, role)` steps from the nearest syntactic authored-site
 * parent, with every numeric index erased. Exported for the
 * same reason as {@link elementClass}.
 */
export function roleShape(path: readonly AuthoredNfPathStep[]): string {
  return JSON.stringify(path.map((step) => [step.parentKind, step.role]));
}

function shallowKey(row: ElementRow): string {
  return JSON.stringify([roleShape(row.childPath), elementClass(row.head)]);
}

function comparisonHead(
  row: ElementRow,
  side: "previous" | "next",
  state: DerivationState,
): string {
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
      const key = authoredDeclarationRefKey(row.head.binding);
      const pair =
        side === "previous"
          ? state.declarations.correspondencesByPrevious.get(key)
          : state.declarations.correspondencesByNext.get(key);
      if (pair !== undefined && siteContinuousDeclarationCorrespondence(pair)) {
        return JSON.stringify([
          "component-pair",
          bytesKey(encodeAuthoredDeclarationRef(pair.previous)),
          bytesKey(encodeAuthoredDeclarationRef(pair.next)),
          row.head.members ?? [],
        ]);
      }
      return JSON.stringify([`component-${side}`, key, row.head.members ?? []]);
    }
  }
}

function childrenByParent(rows: readonly AuthoredSiteRosterRow[]): Map<string, ElementRow[]> {
  const result = new Map<string, ElementRow[]>();
  for (const row of rows) {
    if (row.kind !== "element" || row.syntacticParent === null) continue;
    const key = refKey(row.syntacticParent);
    const children = result.get(key) ?? [];
    children.push(row);
    result.set(key, children);
  }
  return result;
}

/**
 * A row's descendant topology: `exact` counts repeated children, `distinct` holds each child type
 * once at every level, so two rows with equal `distinct` differ at most by duplicate counts.
 */
interface TopologyFingerprint {
  readonly exact: number;
  readonly distinct: number;
}

function topologyFingerprints(
  rows: readonly AuthoredSiteRosterRow[],
  children: ReadonlyMap<string, readonly ElementRow[]>,
  side: "previous" | "next",
  state: DerivationState,
  signatures: Map<string, number>,
): Map<string, TopologyFingerprint> {
  const memo = new Map<string, TopologyFingerprint>();
  // Intern complete signatures across both rosters. Embedding serialized descendants instead
  // re-escapes their quotes/backslashes at every level and grows exponentially with JSX depth.
  // Tokens express exact signature equality only; they are not persisted occurrence identities.
  const intern = (signature: string): number => {
    let fingerprint = signatures.get(signature);
    if (fingerprint === undefined) {
      fingerprint = signatures.size;
      signatures.set(signature, fingerprint);
    }
    return fingerprint;
  };
  const visit = (row: ElementRow): TopologyFingerprint => {
    const key = refKey(row.ref);
    const existing = memo.get(key);
    if (existing !== undefined) return existing;
    const exact: string[] = [];
    const distinct = new Set<string>();
    for (const child of children.get(key) ?? []) {
      const shape = roleShape(child.childPath);
      const kind = elementClass(child.head);
      const head = comparisonHead(child, side, state);
      const fingerprint = visit(child);
      exact.push(JSON.stringify([shape, kind, head, fingerprint.exact]));
      distinct.add(JSON.stringify([shape, kind, head, fingerprint.distinct]));
    }
    const fingerprint = Object.freeze({
      exact: intern(JSON.stringify(exact.sort())),
      distinct: intern(JSON.stringify([...distinct].sort())),
    });
    memo.set(key, fingerprint);
    return fingerprint;
  };
  for (const row of rows) if (row.kind === "element") visit(row);
  return memo;
}

/** The key the `equal-head` rung compares: role shape, element class and comparison head. */
function headKey(row: ElementRow, side: "previous" | "next", state: DerivationState): string {
  return JSON.stringify([shallowKey(row), comparisonHead(row, side, state)]);
}

function bucket<T>(values: readonly T[], keyOf: (value: T) => string): Map<string, T[]> {
  const result = new Map<string, T[]>();
  for (const value of values) {
    const key = keyOf(value);
    const valuesAtKey = result.get(key) ?? [];
    valuesAtKey.push(value);
    result.set(key, valuesAtKey);
  }
  return result;
}

function lockPairs(
  state: DerivationState,
  selected: [ElementRow, ElementRow][],
  rung: AuthoredSiteStructuralRung,
): readonly LockedPair[] {
  selected.sort((left, right) => compareAuthoredSiteRefs(left[0].ref, right[0].ref));
  const locked: LockedPair[] = [];
  for (const [previousRow, nextRow] of selected) {
    const identity = headsEqual(previousRow, nextRow, state) ? "preserve" : "break";
    lock(state, previousRow, nextRow, Object.freeze({ kind: "structural", rung }), identity);
    locked.push(state.lockedByPrevious.get(refKey(previousRow.ref))!);
  }
  return locked;
}

function lockSingletonBuckets(
  state: DerivationState,
  previous: readonly ElementRow[],
  next: readonly ElementRow[],
  previousKey: (row: ElementRow) => string,
  nextKey: (row: ElementRow) => string,
  rung: AuthoredSiteStructuralRung,
  accepts: (previous: ElementRow, next: ElementRow) => boolean = () => true,
): readonly LockedPair[] {
  // Each rung predicate is an equality key, so its complete bipartite components are buckets.
  // Removing every 1x1 bucket simultaneously is already that rung's fixed point: no removal can
  // change the degree of another bucket.
  const previousBuckets = bucket(previous, previousKey);
  const nextBuckets = bucket(next, nextKey);
  const selected: [ElementRow, ElementRow][] = [];
  for (const [key, previousRows] of previousBuckets) {
    const nextRows = nextBuckets.get(key);
    if (previousRows.length === 1 && nextRows?.length === 1) {
      if (accepts(previousRows[0]!, nextRows[0]!)) {
        selected.push([previousRows[0]!, nextRows[0]!]);
      }
    }
  }
  return lockPairs(state, selected, rung);
}

function compareOccurrences(left: ElementRow, right: ElementRow): number {
  const length = Math.min(left.occurrencePath.length, right.occurrencePath.length);
  for (let index = 0; index < length; index += 1) {
    const order = left.occurrencePath[index]!.index - right.occurrencePath[index]!.index;
    if (order !== 0) return order;
  }
  return left.occurrencePath.length - right.occurrencePath.length;
}

/**
 * Each row's position in source order among the rows sharing its key, and whether it shares it.
 */
function ordinalsByKey(
  rows: readonly ElementRow[],
  keyOf: (row: ElementRow) => string,
): ReadonlyMap<ElementRow, { readonly ordinal: number; readonly shared: boolean }> {
  const ordinals = new Map<ElementRow, { ordinal: number; shared: boolean }>();
  for (const members of bucket(rows, keyOf).values()) {
    [...members]
      .sort(compareOccurrences)
      .forEach((row, ordinal) => ordinals.set(row, { ordinal, shared: members.length > 1 }));
  }
  return ordinals;
}

/**
 * Pair rows of equal head whose complete literal attributes are equal, nonempty and held by one row
 * on each side. A row with a non-literal attribute never pairs here, and it still claims its literal
 * attributes: `<div class="a">` beside `<div class="a" onClick={f}>` ties.
 */
function lockLiteralAttributes(
  state: DerivationState,
  previous: readonly ElementRow[],
  next: readonly ElementRow[],
): readonly LockedPair[] {
  const keyOf = (row: ElementRow, side: "previous" | "next"): string =>
    JSON.stringify([headKey(row, side, state), row.attributes.literal]);
  const claimed = new Set<string>();
  const collect = (rows: readonly ElementRow[], side: "previous" | "next") => {
    const keyed: { readonly row: ElementRow; readonly key: string }[] = [];
    for (const row of rows) {
      if (row.attributes.literal.length === 0) continue;
      const key = keyOf(row, side);
      if (row.attributes.nonLiteral) claimed.add(key);
      else keyed.push({ row, key });
    }
    return keyed;
  };
  const previousKeyed = collect(previous, "previous");
  const nextKeyed = collect(next, "next");
  const keys = new Map<ElementRow, string>();
  for (const { row, key } of [...previousKeyed, ...nextKeyed]) keys.set(row, key);
  const open = (keyed: typeof previousKeyed) =>
    keyed.filter(({ key }) => !claimed.has(key)).map(({ row }) => row);
  const keyAt = (row: ElementRow) => keys.get(row)!;
  return lockSingletonBuckets(
    state,
    open(previousKeyed),
    open(nextKeyed),
    keyAt,
    keyAt,
    "literal-attributes",
  );
}

interface OverlapClass {
  readonly rows: ElementRow[];
  readonly keys: readonly string[];
}

/** The rows of one head, grouped by their distinct child keys. */
function overlapClasses(
  rows: readonly ElementRow[],
  children: ReadonlyMap<string, readonly ElementRow[]>,
  side: "previous" | "next",
  state: DerivationState,
): readonly OverlapClass[] {
  const classes = new Map<string, OverlapClass>();
  for (const row of rows) {
    const keys = [
      ...new Set((children.get(refKey(row.ref)) ?? []).map((child) => headKey(child, side, state))),
    ].sort();
    const signature = JSON.stringify(keys);
    const known = classes.get(signature);
    if (known === undefined) classes.set(signature, { rows: [row], keys });
    else known.rows.push(row);
  }
  return [...classes.values()];
}

/**
 * For each class, the one row of the other side with the most child keys in common, when that row
 * is unique and the overlap is above zero. Rows of one class have equal overlap with everything, so
 * a class of two or more rows is never a unique best.
 */
function uniqueOverlapBests(
  from: readonly OverlapClass[],
  to: readonly OverlapClass[],
): Map<OverlapClass, OverlapClass> {
  const holders = new Map<string, OverlapClass[]>();
  for (const candidate of to) {
    for (const key of candidate.keys) {
      const held = holders.get(key);
      if (held === undefined) holders.set(key, [candidate]);
      else held.push(candidate);
    }
  }
  const bests = new Map<OverlapClass, OverlapClass>();
  for (const origin of from) {
    const overlap = new Map<OverlapClass, number>();
    for (const key of origin.keys) {
      for (const candidate of holders.get(key) ?? []) {
        overlap.set(candidate, (overlap.get(candidate) ?? 0) + 1);
      }
    }
    let most = 0;
    let best: OverlapClass | undefined;
    let tied = false;
    for (const [candidate, count] of overlap) {
      if (count > most) {
        most = count;
        best = candidate;
        tied = candidate.rows.length > 1;
      } else if (count === most) tied = true;
    }
    if (best !== undefined && !tied) bests.set(origin, best);
  }
  return bests;
}

/**
 * Pair rows of equal head by the overlap of their distinct child keys, in one pass: each row of a
 * pair is the other's unique best, so a repeated child type adds nothing and any tie stays unpaired.
 */
function lockChildOverlap(
  state: DerivationState,
  previous: readonly ElementRow[],
  next: readonly ElementRow[],
  previousChildren: ReadonlyMap<string, readonly ElementRow[]>,
  nextChildren: ReadonlyMap<string, readonly ElementRow[]>,
): readonly LockedPair[] {
  const nextByHead = bucket(next, (row) => headKey(row, "next", state));
  const selected: [ElementRow, ElementRow][] = [];
  for (const [head, previousRows] of bucket(previous, (row) => headKey(row, "previous", state))) {
    const nextRows = nextByHead.get(head);
    if (nextRows === undefined) continue;
    const previousClasses = overlapClasses(previousRows, previousChildren, "previous", state);
    const nextClasses = overlapClasses(nextRows, nextChildren, "next", state);
    const previousBests = uniqueOverlapBests(previousClasses, nextClasses);
    const nextBests = uniqueOverlapBests(nextClasses, previousClasses);
    for (const [origin, best] of previousBests) {
      if (origin.rows.length === 1 && nextBests.get(best) === origin) {
        selected.push([origin.rows[0]!, best.rows[0]!]);
      }
    }
  }
  return lockPairs(state, selected, "child-overlap");
}

function normalizedDeclarationChainIdentity(
  row: AuthoredSiteRosterRow,
  side: "previous" | "next",
  state: DerivationState,
): string | undefined {
  const index = side === "previous" ? state.declarations.previous : state.declarations.next;
  const chain = index.chain(row);
  const pairs: string[] = [];
  for (const declaration of chain) {
    const locked =
      side === "previous"
        ? state.lockedByPrevious.get(refKey(declaration.ref))
        : state.lockedByNext.get(refKey(declaration.ref));
    if (locked === undefined || !continuousDeclarationPair(locked, state)) return undefined;
    pairs.push(`${refKey(locked.previous.ref)}>${refKey(locked.next.ref)}`);
  }
  return JSON.stringify([utf8Key(modulePathOf(row)), pairs]);
}

/** Whether the batch removed (`previous`) or made (`next`) the row: no rule pairs it. */
function byBatch(row: AuthoredSiteRosterRow, side: "previous" | "next", state: DerivationState) {
  const rows = side === "previous" ? state.removedByBatch : state.madeByBatch;
  return rows.size !== 0 && rows.has(refKey(row.ref));
}

function elementPoolKey(chainIdentity: string, parent: AuthoredSiteRef | null): string {
  return JSON.stringify([chainIdentity, parent === null ? null : refKey(parent)]);
}

function elementPools(
  rows: readonly AuthoredSiteRosterRow[],
  side: "previous" | "next",
  state: DerivationState,
): {
  readonly pools: Map<string, ElementRow[]>;
  readonly chainIdentitiesByParent: Map<string, ReadonlySet<string>>;
} {
  const result = new Map<string, ElementRow[]>();
  const chainIdentitiesByParent = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.kind !== "element" || byBatch(row, side, state)) continue;
    const chainIdentity = normalizedDeclarationChainIdentity(row, side, state);
    if (chainIdentity === undefined) continue;
    const parentKey = row.syntacticParent === null ? "root" : refKey(row.syntacticParent);
    const parentChains = chainIdentitiesByParent.get(parentKey) ?? new Set<string>();
    parentChains.add(chainIdentity);
    chainIdentitiesByParent.set(parentKey, parentChains);
    const key = elementPoolKey(chainIdentity, row.syntacticParent);
    const rows = result.get(key) ?? [];
    rows.push(row);
    result.set(key, rows);
  }
  return { pools: result, chainIdentitiesByParent };
}

function structuralMatch(state: DerivationState): void {
  const signatures = new Map<string, number>();
  const previousChildren = childrenByParent(state.previousRows);
  const nextChildren = childrenByParent(state.nextRows);
  const previousTopology = topologyFingerprints(
    state.previousRows,
    previousChildren,
    "previous",
    state,
    signatures,
  );
  const nextTopology = topologyFingerprints(
    state.nextRows,
    nextChildren,
    "next",
    state,
    signatures,
  );
  const previous = elementPools(state.previousRows, "previous", state);
  const next = elementPools(state.nextRows, "next", state);
  const queue: [string, AuthoredSiteRef | null, AuthoredSiteRef | null][] = [];
  const enqueueCommonPools = (
    previousParent: AuthoredSiteRef | null,
    nextParent: AuthoredSiteRef | null,
  ): void => {
    const previousKey = previousParent === null ? "root" : refKey(previousParent);
    const nextKey = nextParent === null ? "root" : refKey(nextParent);
    const previousChains = previous.chainIdentitiesByParent.get(previousKey) ?? new Set<string>();
    const nextChains = next.chainIdentitiesByParent.get(nextKey) ?? new Set<string>();
    for (const identity of [...previousChains].filter((value) => nextChains.has(value)).sort()) {
      queue.push([identity, previousParent, nextParent]);
    }
  };
  enqueueCommonPools(null, null);
  for (const pair of state.lockedByPrevious.values()) {
    if (
      pair.row.kind === "preserve" &&
      pair.previous.kind === "element" &&
      pair.next.kind === "element"
    ) {
      enqueueCommonPools(pair.previous.ref, pair.next.ref);
    }
  }
  const visited = new Set<string>();
  for (let queueIndex = 0; queueIndex < queue.length; queueIndex += 1) {
    const [chainIdentity, previousParent, nextParent] = queue[queueIndex]!;
    const poolKey = JSON.stringify([
      chainIdentity,
      previousParent === null ? null : refKey(previousParent),
      nextParent === null ? null : refKey(nextParent),
    ]);
    if (visited.has(poolKey)) continue;
    visited.add(poolKey);
    const previousRows = (
      previous.pools.get(elementPoolKey(chainIdentity, previousParent)) ?? []
    ).filter((row) => !state.lockedByPrevious.has(refKey(row.ref)));
    const nextRows = (next.pools.get(elementPoolKey(chainIdentity, nextParent)) ?? []).filter(
      (row) => !state.lockedByNext.has(refKey(row.ref)),
    );

    const equalHeadLocked = lockSingletonBuckets(
      state,
      previousRows,
      nextRows,
      (row) => headKey(row, "previous", state),
      (row) => headKey(row, "next", state),
      "equal-head",
    );
    const remainingPrevious = previousRows.filter(
      (row) => !state.lockedByPrevious.has(refKey(row.ref)),
    );
    const remainingNext = nextRows.filter((row) => !state.lockedByNext.has(refKey(row.ref)));
    const shallowPrevious = bucket(remainingPrevious, shallowKey);
    const shallowNext = bucket(remainingNext, shallowKey);
    const competing = new Set<string>();
    for (const [key, rows] of shallowPrevious) {
      const other = shallowNext.get(key);
      if (other !== undefined && (rows.length > 1 || other.length > 1)) competing.add(key);
    }
    const competingPrevious = remainingPrevious.filter((row) => competing.has(shallowKey(row)));
    const competingNext = remainingNext.filter((row) => competing.has(shallowKey(row)));
    const distinctPrevious = ordinalsByKey(competingPrevious, (row) =>
      JSON.stringify([
        headKey(row, "previous", state),
        previousTopology.get(refKey(row.ref))!.distinct,
      ]),
    );
    const distinctNext = ordinalsByKey(competingNext, (row) =>
      JSON.stringify([headKey(row, "next", state), nextTopology.get(refKey(row.ref))!.distinct]),
    );
    const tieLocked = lockSingletonBuckets(
      state,
      competingPrevious,
      competingNext,
      (row) =>
        JSON.stringify([
          shallowKey(row),
          comparisonHead(row, "previous", state),
          previousTopology.get(refKey(row.ref))!.exact,
        ]),
      (row) =>
        JSON.stringify([
          shallowKey(row),
          comparisonHead(row, "next", state),
          nextTopology.get(refKey(row.ref))!.exact,
        ]),
      "tie-refinement",
      // Rows sharing distinct child types differ only by duplicate counts, and moving a child
      // changes those counts: `<div><C/><C/></div><div><C/></div>` to `<div><C/></div><div><C/><C/></div>`
      // reads as two swapped columns. Such a pair stands only at its source position.
      (previousRow, nextRow) => {
        const before = distinctPrevious.get(previousRow)!;
        const after = distinctNext.get(nextRow)!;
        return (!before.shared && !after.shared) || before.ordinal === after.ordinal;
      },
    );
    const openPrevious = () =>
      remainingPrevious.filter((row) => !state.lockedByPrevious.has(refKey(row.ref)));
    const openNext = () => remainingNext.filter((row) => !state.lockedByNext.has(refKey(row.ref)));
    const attributesLocked = lockLiteralAttributes(state, openPrevious(), openNext());
    const overlapLocked = lockChildOverlap(
      state,
      openPrevious(),
      openNext(),
      previousChildren,
      nextChildren,
    );
    const fallbackLocked = lockSingletonBuckets(
      state,
      openPrevious(),
      openNext(),
      shallowKey,
      shallowKey,
      "shallow-fallback",
    );
    for (const pair of [
      ...equalHeadLocked,
      ...tieLocked,
      ...attributesLocked,
      ...overlapLocked,
      ...fallbackLocked,
    ]) {
      if (pair.row.kind === "preserve") {
        enqueueCommonPools(pair.previous.ref, pair.next.ref);
      }
    }
  }
}

function address(roster: AuthoredSiteRowSetV1, row: AuthoredSiteRosterRow): AuthoredSiteAddress {
  return Object.freeze({ rosterId: roster.rosterId, ref: row.ref });
}

interface CandidateGroup {
  readonly rowKind: "declaration" | "element";
  readonly previous: readonly AuthoredSiteRosterRow[];
  readonly next: readonly AuthoredSiteRosterRow[];
  readonly explicitEdges?: readonly (readonly [AuthoredSiteRosterRow, AuthoredSiteRosterRow])[];
}

function declarationCandidateGroups(state: DerivationState): readonly CandidateGroup[] {
  const parent = new Map<string, string>();
  const edges = new Map<string, readonly [DeclarationRow, DeclarationRow]>();
  const find = (key: string): string => {
    const current = parent.get(key) ?? key;
    if (current === key) {
      parent.set(key, key);
      return key;
    }
    const root = find(current);
    parent.set(key, root);
    return root;
  };
  const union = (left: string, right: string): void => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) {
      const root = leftRoot < rightRoot ? leftRoot : rightRoot;
      parent.set(leftRoot < rightRoot ? rightRoot : leftRoot, root);
    }
  };
  for (const candidate of state.declarations.candidates) {
    const previous = state.declarations.previous.declarationRow(candidate.previous)!;
    const next = state.declarations.next.declarationRow(candidate.next)!;
    if (
      state.lockedByPrevious.has(refKey(previous.ref)) ||
      state.lockedByNext.has(refKey(next.ref)) ||
      !sourceChainsPair(previous, next, state)
    )
      continue;
    const previousNode = `p:${refKey(previous.ref)}`;
    const nextNode = `n:${refKey(next.ref)}`;
    const edgeKey = `${previousNode}:${nextNode}`;
    edges.set(edgeKey, [previous, next]);
    union(previousNode, nextNode);
  }
  interface DeclarationComponent {
    previous: Map<string, DeclarationRow>;
    next: Map<string, DeclarationRow>;
    edges: (readonly [DeclarationRow, DeclarationRow])[];
  }
  const components = new Map<string, DeclarationComponent>();
  for (const edge of edges.values()) {
    const previousNode = `p:${refKey(edge[0].ref)}`;
    const root = find(previousNode);
    const component: DeclarationComponent = components.get(root) ?? {
      previous: new Map(),
      next: new Map(),
      edges: [],
    };
    component.previous.set(refKey(edge[0].ref), edge[0]);
    component.next.set(refKey(edge[1].ref), edge[1]);
    component.edges.push(edge);
    components.set(root, component);
  }
  return Object.freeze(
    [...components.values()].map((component) => ({
      rowKind: "declaration" as const,
      previous: Object.freeze(
        [...component.previous.values()].sort((left, right) =>
          compareAuthoredSiteRefs(left.ref, right.ref),
        ),
      ),
      next: Object.freeze(
        [...component.next.values()].sort((left, right) =>
          compareAuthoredSiteRefs(left.ref, right.ref),
        ),
      ),
      explicitEdges: Object.freeze(
        component.edges.sort((left, right) => {
          const previous = compareAuthoredSiteRefs(left[0].ref, right[0].ref);
          return previous !== 0 ? previous : compareAuthoredSiteRefs(left[1].ref, right[1].ref);
        }),
      ),
    })),
  );
}

function elementCandidateGroups(state: DerivationState): readonly CandidateGroup[] {
  const previous = new Map<string, ElementRow[]>();
  const next = new Map<string, ElementRow[]>();
  const collect = (
    rows: readonly AuthoredSiteRosterRow[],
    side: "previous" | "next",
    locked: Map<string, LockedPair>,
    into: Map<string, ElementRow[]>,
  ): void => {
    for (const row of rows) {
      if (row.kind !== "element" || locked.has(refKey(row.ref)) || byBatch(row, side, state))
        continue;
      const chain = normalizedDeclarationChainIdentity(row, side, state);
      if (chain === undefined) continue;
      const key = JSON.stringify([chain, row.head.kind]);
      const atKey = into.get(key) ?? [];
      atKey.push(row);
      into.set(key, atKey);
    }
  };
  collect(state.previousRows, "previous", state.lockedByPrevious, previous);
  collect(state.nextRows, "next", state.lockedByNext, next);
  const groups: CandidateGroup[] = [];
  for (const key of [...previous.keys()].sort()) {
    const previousRows = previous.get(key)!;
    const nextRows = next.get(key);
    if (nextRows === undefined) continue;
    groups.push({
      rowKind: "element",
      previous: Object.freeze(
        previousRows.sort((left, right) => compareAuthoredSiteRefs(left.ref, right.ref)),
      ),
      next: Object.freeze(
        nextRows.sort((left, right) => compareAuthoredSiteRefs(left.ref, right.ref)),
      ),
    });
  }
  return Object.freeze(groups);
}

/**
 * The ambiguity report over the declaration and element groups of the matched rows. Groups hold
 * disjoint rows, so their order is total.
 */
function ambiguityReport(state: DerivationState): AuthoredSiteAmbiguityReport {
  const groups: AuthoredSiteAmbiguityGroup[] = [];
  const candidateGroups = [
    ...declarationCandidateGroups(state),
    ...elementCandidateGroups(state),
  ].sort((left, right) => {
    if (left.rowKind !== right.rowKind) return left.rowKind === "declaration" ? -1 : 1;
    return compareAuthoredSiteRefs(left.previous[0]!.ref, right.previous[0]!.ref);
  });
  let groupCount = 0;
  let candidateCount = 0;
  let endpointBudget = AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.ambiguityEndpoints;
  let edgeBudget = AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.ambiguityEdges;
  for (const group of candidateGroups) {
    groupCount += 1;
    const groupCandidateCount =
      group.explicitEdges?.length ?? group.previous.length * group.next.length;
    candidateCount += groupCandidateCount;
    if (groups.length >= AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.ambiguityGroups) continue;
    const previousDetail = group.previous.slice(0, endpointBudget).map((row) =>
      Object.freeze({
        address: address(state.previousRoster, row),
        span: row.span,
      }),
    );
    endpointBudget -= previousDetail.length;
    const nextDetail = group.next.slice(0, endpointBudget).map((row) =>
      Object.freeze({
        address: address(state.nextRoster, row),
        span: row.span,
      }),
    );
    endpointBudget -= nextDetail.length;
    const candidates: AuthoredSiteAmbiguityCandidate[] = [];
    if (group.explicitEdges !== undefined) {
      for (const [previousRow, nextRow] of group.explicitEdges) {
        if (candidates.length >= edgeBudget) break;
        candidates.push(
          Object.freeze({
            previous: address(state.previousRoster, previousRow),
            next: address(state.nextRoster, nextRow),
          }),
        );
      }
    } else {
      for (const previousRow of group.previous) {
        for (const nextRow of group.next) {
          if (candidates.length >= edgeBudget) break;
          candidates.push(
            Object.freeze({
              previous: address(state.previousRoster, previousRow),
              next: address(state.nextRoster, nextRow),
            }),
          );
        }
        if (candidates.length >= edgeBudget) break;
      }
    }
    edgeBudget -= candidates.length;
    groups.push(
      Object.freeze({
        rowKind: group.rowKind,
        previousCount: group.previous.length,
        nextCount: group.next.length,
        candidateCount: groupCandidateCount,
        previous: Object.freeze(previousDetail),
        next: Object.freeze(nextDetail),
        candidates: Object.freeze(candidates),
        truncated:
          previousDetail.length !== group.previous.length ||
          nextDetail.length !== group.next.length ||
          candidates.length !== groupCandidateCount,
      }),
    );
  }
  return Object.freeze({
    groupCount,
    candidateCount,
    groups: Object.freeze(groups),
    truncated: groups.length !== groupCount || groups.some((group) => group.truncated),
  });
}

/** One row per endpoint, in roster order. */
/** One module's transition rows on one side: its previous rows' rows, or the rows adding its next rows. */
export interface AuthoredSiteTransitionModuleV1 {
  readonly side: "previous" | "next";
  readonly path: string;
  /** In roster order. A module written directly keeps its arrays while its roster parts stay. */
  readonly rows: readonly DirectAuthoredSiteTransitionRow[];
}

/** The modules of each rows array `canonicalRows` issued, keyed `side\0path`. */
const TRANSITION_MODULES = new WeakMap<
  readonly DirectAuthoredSiteTransitionRow[],
  ReadonlyMap<string, AuthoredSiteTransitionModuleV1>
>();

/**
 * The rows of `rows` grouped by side and module (a `remove`, `preserve` or `break` row under its
 * previous ref's module, an `add` row under its next ref's), when the matcher issued `rows`.
 */
export function authoredSiteTransitionModulesV1(
  rows: readonly DirectAuthoredSiteTransitionRow[],
): ReadonlyMap<string, AuthoredSiteTransitionModuleV1> | undefined {
  return TRANSITION_MODULES.get(rows);
}

function canonicalRows(state: DerivationState): readonly DirectAuthoredSiteTransitionRow[] {
  const rows: DirectAuthoredSiteTransitionRow[] = [];
  const modules = new Map<string, AuthoredSiteTransitionModuleV1>();
  const grouped = new Map<string, DirectAuthoredSiteTransitionRow[]>();
  const group = (side: "previous" | "next", path: string, row: DirectAuthoredSiteTransitionRow) => {
    const key = `${side}\0${path}`;
    let list = grouped.get(key);
    if (list === undefined) {
      list = [];
      grouped.set(key, list);
      modules.set(key, { side, path, rows: list });
    }
    list.push(row);
  };
  for (const previous of state.previousRoster.rows) {
    const path = modulePathOf(previous);
    const direct = state.carried.get(path);
    if (direct !== undefined) {
      rows.push(direct.previous.rows[direct.previousAt.get(previous)!]!);
      continue;
    }
    const key = refKey(previous.ref);
    const row =
      state.lockedByPrevious.get(key)?.row ??
      Object.freeze(
        state.removedByBatch.has(key)
          ? { kind: "remove" as const, previous: previous.ref, evidence: BY_BATCH_EVIDENCE }
          : { kind: "remove" as const, previous: previous.ref },
      );
    rows.push(row);
    group("previous", path, row);
  }
  for (const next of state.nextRoster.rows) {
    const path = modulePathOf(next);
    const direct = state.carried.get(path);
    if (direct !== undefined) {
      const at = direct.addAt.get(next);
      if (at !== undefined) rows.push(direct.next!.rows[at]!);
    } else if (!state.lockedByNext.has(refKey(next.ref))) {
      const row = Object.freeze(
        state.madeByBatch.has(refKey(next.ref))
          ? { kind: "add" as const, next: next.ref, evidence: BY_BATCH_EVIDENCE }
          : { kind: "add" as const, next: next.ref },
      );
      rows.push(row);
      group("next", path, row);
    }
  }
  for (const direct of state.carried.values()) {
    modules.set(`previous\0${direct.previous.path}`, direct.previous);
    if (direct.next !== undefined) modules.set(`next\0${direct.next.path}`, direct.next);
  }
  for (const [key, list] of grouped) {
    const module = modules.get(key)!;
    modules.set(key, Object.freeze({ ...module, rows: Object.freeze(list) }));
  }
  const result = Object.freeze(rows);
  TRANSITION_MODULES.set(result, modules);
  return result;
}

const CARRIED_EVIDENCE: DirectAuthoredSiteTransitionEvidence = Object.freeze({ kind: "carried" });

/**
 * Each previous row's transition row (`remove` for one left unpaired, its next row then added), index
 * for index, of a carried module no evidence or candidate names whose rows read the same on both
 * sides; `undefined` when it must be matched. Its two row arrays are one array or one part (equal
 * part ids, so equal rows in one order). Each named declaration row's bindings all pair `equal` with
 * themselves (a paired row) or all have no pair either way (an unpaired row, such as a plain `const`
 * outside the authored declaration kinds), and each component head's binding pairs with itself
 * site-continuously.
 *
 * No other module's row then pairs into it, and matching gives each row what is emitted here:
 * - A paired row locks with itself on the declaration lane, its self-pairs as evidence. It
 *   preserves when every declaration enclosing it is a paired row; a binderless one (locked only
 *   later, on the carried lane) or an unpaired one leaves its chain unproved and it breaks. Its pairs
 *   must then be continuous, or the rows under it would not pair.
 * - An unpaired row, and every other row an unpaired row encloses, pairs on no lane.
 * - Every other row locks with itself on the carried lane, ancestors first, so its parents and
 *   chain are locked to their own rows; it preserves, its head (if any) continuing.
 * No row it holds enters an ambiguity group.
 *
 * It reads its two rows arrays (a row's chain from the previous array's own index) and the
 * declaration pairs through `reads` only, so a plan memoized on the arrays and the reads `reads`
 * recorded (`carriedModule`) has every input in its key.
 */
function carriedSelfPairs(
  previousRows: readonly AuthoredSiteRosterRow[],
  nextRows: readonly AuthoredSiteRosterRow[],
  reads: CarriedPairReadsV1,
): readonly DirectAuthoredSiteTransitionRow[] | undefined {
  if (previousRows !== nextRows) {
    const partId = authoredSiteRosterModulePartIdV1(previousRows);
    if (partId === undefined || partId !== authoredSiteRosterModulePartIdV1(nextRows))
      return undefined;
  }
  const chains = moduleIndex(previousRows, true).declarationChains;
  const selfPair = (key: string): DeclarationCorrespondence | undefined => {
    const pair = reads.byPrevious(key);
    return pair !== undefined && authoredDeclarationRefKey(pair.next) === key ? pair : undefined;
  };
  const unpaired = new Set<AuthoredSiteRosterRow>();
  for (const row of previousRows) {
    if (row.kind === "element" && row.head.kind === "component") {
      const pair = selfPair(authoredDeclarationRefKey(row.head.binding));
      if (pair === undefined || !siteContinuousDeclarationCorrespondence(pair)) return undefined;
    } else if (row.kind === "declaration" && row.declarations.length !== 0) {
      const keys = row.declarations.map(authoredDeclarationRefKey);
      if (
        keys.every((key) => reads.byPrevious(key) === undefined && reads.byNext(key) === undefined)
      )
        unpaired.add(row);
      else if (keys.some((key) => selfPair(key)?.identity !== "equal")) return undefined;
    }
  }
  const rows: DirectAuthoredSiteTransitionRow[] = [];
  for (let index = 0; index < previousRows.length; index += 1) {
    const previous = previousRows[index]!;
    const next = nextRows[index]!;
    const chain = chains.get(refKey(previous.ref))!;
    const named = previous.kind === "declaration" && previous.declarations.length !== 0;
    if (
      unpaired.has(previous) ||
      (!named && unpaired.size !== 0 && chain.some((owner) => unpaired.has(owner)))
    ) {
      rows.push(Object.freeze({ kind: "remove" as const, previous: previous.ref }));
    } else if (!named) {
      rows.push(
        Object.freeze({
          kind: "preserve" as const,
          previous: previous.ref,
          next: next.ref,
          evidence: CARRIED_EVIDENCE,
        }),
      );
    } else {
      const preserves = chain.every(
        (owner) => owner.declarations.length !== 0 && !unpaired.has(owner),
      );
      if (
        !preserves &&
        !previous.declarations.every((binding) =>
          continuousDeclarationCorrespondence(selfPair(authoredDeclarationRefKey(binding))!),
        )
      )
        return undefined;
      const nextBindings = (next as DeclarationRow).declarations;
      const pairs = previous.declarations
        .map((binding, at) => Object.freeze({ previous: binding, next: nextBindings[at]! }))
        .sort((left, right) => compareAuthoredDeclarationRefs(left.previous, right.previous));
      rows.push(
        Object.freeze({
          kind: preserves ? ("preserve" as const) : ("break" as const),
          previous: previous.ref,
          next: next.ref,
          evidence: Object.freeze({
            kind: "declaration" as const,
            pairs: Object.freeze(pairs) as [
              AuthoredDeclarationIdentityPair,
              ...AuthoredDeclarationIdentityPair[],
            ],
          }),
        }),
      );
    }
  }
  return rows;
}

/**
 * A module written directly: its previous rows' transition rows (`previous`), and the `add` rows of
 * the next rows it pairs with none (`next`, absent when it pairs them all). Both are fixed by the
 * module's roster part arrays and the declaration pairs `carriedSelfPairs` reads.
 */
interface DirectModuleV1 {
  readonly previous: AuthoredSiteTransitionModuleV1;
  readonly next: AuthoredSiteTransitionModuleV1 | undefined;
  /** Each previous row's index in `previous.rows`. */
  readonly previousAt: ReadonlyMap<AuthoredSiteRosterRow, number>;
  /** Each next row that is added, to its index in `next.rows`. */
  readonly addAt: ReadonlyMap<AuthoredSiteRosterRow, number>;
}

const EMPTY_CARRIED: ReadonlyMap<string, DirectModuleV1> = new Map();

function directModule(
  path: string,
  previousRows: readonly AuthoredSiteRosterRow[],
  nextRows: readonly AuthoredSiteRosterRow[],
  rows: readonly DirectAuthoredSiteTransitionRow[],
): DirectModuleV1 {
  const previousAt = new Map<AuthoredSiteRosterRow, number>();
  for (let index = 0; index < previousRows.length; index += 1)
    previousAt.set(previousRows[index]!, index);
  const paired = new Set<AuthoredSiteRosterRow>();
  for (let index = 0; index < rows.length; index += 1)
    if (rows[index]!.kind !== "remove") paired.add(nextRows[index]!);
  const adds: DirectAuthoredSiteTransitionRow[] = [];
  const addAt = new Map<AuthoredSiteRosterRow, number>();
  for (const row of nextRows) {
    if (paired.has(row)) continue;
    addAt.set(row, adds.length);
    adds.push(Object.freeze({ kind: "add" as const, next: row.ref }));
  }
  return Object.freeze({
    previous: Object.freeze({ side: "previous" as const, path, rows: Object.freeze([...rows]) }),
    next:
      adds.length === 0
        ? undefined
        : Object.freeze({ side: "next" as const, path, rows: Object.freeze(adds) }),
    previousAt,
    addAt,
  });
}

/**
 * The declaration pairs `carriedSelfPairs` reads, by binding key on either side. `recordPairReads`
 * records each read, so a plan's key holds exactly what its derivation read.
 */
interface CarriedPairReadsV1 {
  byPrevious(key: string): DeclarationCorrespondence | undefined;
  byNext(key: string): DeclarationCorrespondence | undefined;
}

/**
 * The outcome of `carriedSelfPairs` for one pair of module rows arrays (canonical roster parts,
 * which a successor roster keeps as the same arrays), with each declaration pair it read: the
 * read's side (`sides`, 0 by previous key, 1 by next key), its key and the pair it got. It stands
 * while every recorded read gets an equal pair (`samePair`); any other input is one of the arrays.
 * Memoized across entries on the exact immutable arrays (HUMAN ruling 2026-11-24).
 */
interface CarriedPlanV1 {
  readonly sides: readonly number[];
  readonly keys: readonly string[];
  readonly pairs: readonly (DeclarationCorrespondence | undefined)[];
  readonly module: DirectModuleV1 | undefined;
}
const CARRIED_PLANS = new WeakMap<
  readonly AuthoredSiteRosterRow[],
  WeakMap<readonly AuthoredSiteRosterRow[], CarriedPlanV1>
>();

function samePair(
  left: DeclarationCorrespondence | undefined,
  right: DeclarationCorrespondence | undefined,
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.identity === right.identity &&
      left.evidence === right.evidence &&
      authoredDeclarationRefKey(left.previous) === authoredDeclarationRefKey(right.previous) &&
      authoredDeclarationRefKey(left.next) === authoredDeclarationRefKey(right.next))
  );
}

/** `declarations`' pairs as `CarriedPairReadsV1`, each distinct read recorded in `plan`'s fields. */
function recordPairReads(
  declarations: DeclarationIndex,
  plan: { sides: number[]; keys: string[]; pairs: (DeclarationCorrespondence | undefined)[] },
): CarriedPairReadsV1 {
  const seen = [new Set<string>(), new Set<string>()] as const;
  const read = (side: 0 | 1, key: string) => {
    const pair = (
      side === 0 ? declarations.correspondencesByPrevious : declarations.correspondencesByNext
    ).get(key);
    if (!seen[side].has(key)) {
      seen[side].add(key);
      plan.sides.push(side);
      plan.keys.push(key);
      plan.pairs.push(pair);
    }
    return pair;
  };
  return { byPrevious: (key) => read(0, key), byNext: (key) => read(1, key) };
}

/** A carried module's direct rows, read from `CARRIED_PLANS` when its reads stand; `hit` says which. */
function carriedModule(
  path: string,
  previousRows: readonly AuthoredSiteRosterRow[],
  nextRows: readonly AuthoredSiteRosterRow[],
  declarations: DeclarationIndex,
): { readonly module: DirectModuleV1 | undefined; readonly hit: boolean } {
  const { correspondencesByPrevious, correspondencesByNext } = declarations;
  const known = CARRIED_PLANS.get(previousRows)?.get(nextRows);
  if (known !== undefined) {
    let stands = true;
    for (let index = 0; stands && index < known.keys.length; index += 1) {
      const key = known.keys[index]!;
      stands = samePair(
        (known.sides[index] === 0 ? correspondencesByPrevious : correspondencesByNext).get(key),
        known.pairs[index],
      );
    }
    if (stands) return { module: known.module, hit: true };
  }
  const plan = {
    sides: [] as number[],
    keys: [] as string[],
    pairs: [] as (DeclarationCorrespondence | undefined)[],
  };
  const rows = carriedSelfPairs(previousRows, nextRows, recordPairReads(declarations, plan));
  const module = rows === undefined ? undefined : directModule(path, previousRows, nextRows, rows);
  let byNext = CARRIED_PLANS.get(previousRows);
  if (byNext === undefined) {
    byNext = new WeakMap();
    CARRIED_PLANS.set(previousRows, byNext);
  }
  byNext.set(nextRows, Object.freeze({ ...plan, module }));
  return { module, hit: false };
}

/**
 * Whether a module on one side only pairs no row: no declaration row pairs one of its bindings.
 * No other lane joins rows of two modules, so its previous rows are removed and its next rows added.
 */
function unpairedModule(
  rows: readonly AuthoredSiteRosterRow[],
  correspondences: ReadonlyMap<string, DeclarationCorrespondence>,
): boolean {
  return rows.every(
    (row) =>
      row.kind !== "declaration" ||
      row.declarations.every((binding) => !correspondences.has(authoredDeclarationRefKey(binding))),
  );
}

/**
 * Which modules are written without matching, and the rows left to match: every row of every other
 * module, in roster order. A module no evidence or candidate names is written directly when it is
 * carried and emits its self-pairs (`carriedSelfPairs`), or when it is on one side only and pairs
 * no row (`unpairedModule`). With `selfPairs` false every module is matched.
 */
function carriedModulePlan(
  state: DerivationState,
  evidence: readonly ResolvedEvidenceEdge[],
  selfPairs: boolean,
): Pick<DerivationState, "previousRows" | "nextRows" | "carried"> {
  const all = {
    previousRows: state.previousRoster.rows,
    nextRows: state.nextRoster.rows,
    carried: EMPTY_CARRIED,
  };
  if (!selfPairs) return all;
  const before = authoredSiteRosterModuleRowsV1(state.previousRoster);
  const after = authoredSiteRosterModuleRowsV1(state.nextRoster);
  if (before === undefined || after === undefined) {
    workCount("atlas.authored-site-correspondence.by-change.fallbacks", 1);
    return all;
  }
  const touched = new Set<string>();
  for (const edge of evidence) {
    touched.add(modulePathOf(edge.previous));
    touched.add(modulePathOf(edge.next));
  }
  for (const candidate of state.declarations.candidates) {
    touched.add(candidate.previous.modulePath);
    touched.add(candidate.next.modulePath);
  }
  const emitted = new Set<string>();
  const carried = new Map<string, DirectModuleV1>();
  let reused = 0;
  const { correspondencesByPrevious, correspondencesByNext } = state.declarations;
  for (const [path, previousRows] of before) {
    if (after.has(path) || touched.has(path)) continue;
    if (!unpairedModule(previousRows, correspondencesByPrevious)) continue;
    emitted.add(path);
    const removes = previousRows.map((row) =>
      Object.freeze({ kind: "remove" as const, previous: row.ref }),
    );
    carried.set(path, directModule(path, previousRows, [], removes));
  }
  for (const [path, nextRows] of after) {
    if (before.has(path) || touched.has(path)) continue;
    if (unpairedModule(nextRows, correspondencesByNext)) emitted.add(path);
  }
  for (const path of state.carriedModulePaths) {
    const previousRows = before.get(path);
    const nextRows = after.get(path);
    if (previousRows === undefined || nextRows === undefined || touched.has(path)) continue;
    const { module, hit } = carriedModule(path, previousRows, nextRows, state.declarations);
    if (module === undefined) continue;
    emitted.add(path);
    carried.set(path, module);
    if (hit) reused += 1;
  }
  let modules = before.size;
  for (const path of after.keys()) if (!before.has(path)) modules += 1;
  workCount("atlas.authored-site-correspondence.modules-matched", modules - emitted.size);
  // Written directly from rows derived now; `modules-carried` counts those read back.
  workCount("atlas.authored-site-correspondence.modules-emitted", emitted.size - reused);
  workCount("atlas.authored-site-correspondence.modules-carried", reused);
  if (emitted.size === 0) return all;
  const matched = (byPath: ReadonlyMap<string, readonly AuthoredSiteRosterRow[]>) => {
    const parts = [...byPath].flatMap(([path, rows]) => (emitted.has(path) ? [] : [rows]));
    return parts.length === 1
      ? parts[0]!
      : Object.freeze(
          parts.flat().sort((left, right) => compareAuthoredSiteRefs(left.ref, right.ref)),
        );
  };
  return { previousRows: matched(before), nextRows: matched(after), carried };
}

/**
 * Derive the complete origin-neutral authored-site candidate rows. Evidence inputs are facts whose
 * own codecs and retained-source verifiers have already succeeded; this function grants no such
 * authority from an id alone.
 */
function deriveState(input: AuthoredSiteCorrespondenceInput, selfPairs: boolean): DerivationState {
  const previousRoster = validateAuthoredSiteRoster(input.previousRoster);
  const nextRoster = validateAuthoredSiteRoster(input.nextRoster);
  if (
    previousRoster.head.sessionId !== nextRoster.head.sessionId ||
    previousRoster.head.walEpoch !== nextRoster.head.walEpoch ||
    nextRoster.head.seq !== previousRoster.head.seq + 1
  )
    fail("invalid-heads", "rosters must bind one exact contiguous accepted successor");
  const kept = keptModules(input);
  const operationPairs =
    kept.length === 0
      ? []
      : authoredSiteOperationPairsV1({ previousRoster, nextRoster, modules: kept });
  return deriveRosterState(input, previousRoster, nextRoster, operationPairs, selfPairs, kept);
}

/**
 * The batch's kept modules the matcher takes: none past the evidence bound, as for operation
 * pairs. A carried module has none: its bytes, so its NF, are as observed, and the executor
 * reports no module whose NF it left as observed.
 */
function keptModules(input: AuthoredSiteCorrespondenceInput): readonly AuthoredSiteKeptModuleV1[] {
  const modules = input.keptNodes;
  if (modules === undefined || modules.length === 0) return [];
  let nodes = 0;
  for (const module of modules) nodes += module.kept.length;
  return nodes > AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.evidenceEdges ? [] : modules;
}

function carriedModulePathSet(value: readonly string[]): ReadonlySet<string> {
  const paths = boundedArray(
    value,
    AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.rosterRows,
    "carried module paths",
  );
  for (let index = 0; index < paths.length; index += 1) {
    if (
      typeof paths[index] !== "string" ||
      (index > 0 && canonicalBytewiseCompare(paths[index - 1]!, paths[index]!) >= 0)
    ) {
      fail("invalid-evidence", "carried module paths must be sorted, unique text");
    }
  }
  return new Set(paths);
}

function deriveRosterState(
  input: Omit<AuthoredSiteCorrespondenceInput, "previousRoster" | "nextRoster">,
  previousRoster: AuthoredSiteRowSetV1,
  nextRoster: AuthoredSiteRowSetV1,
  operationPairs: readonly AuthoredSiteOperationPairV1[] = [],
  selfPairs = false,
  kept: readonly AuthoredSiteKeptModuleV1[] = [],
  batchRows?: AuthoredSiteBatchRowsV1,
): DerivationState {
  if (
    previousRoster.rows.length > AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.rosterRows ||
    nextRoster.rows.length > AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.rosterRows
  )
    fail("bounds-exceeded", "a roster exceeds the matcher row bound");
  const previousIndex = rosterIndex(previousRoster);
  const nextIndex = rosterIndex(nextRoster);
  const declarations = validateDeclarationInput(
    input.declarations,
    input.declarationCandidates,
    previousIndex,
    nextIndex,
  );
  const unplanned: DerivationState = {
    carriedModulePaths: carriedModulePathSet(input.carriedModulePaths),
    previousRoster,
    nextRoster,
    previousRows: previousRoster.rows,
    nextRows: nextRoster.rows,
    carried: EMPTY_CARRIED,
    declarations,
    lockedByPrevious: new Map(),
    lockedByNext: new Map(),
    removedByBatch: new Set(),
    madeByBatch: new Set(),
  };
  const evidence = validateAndResolveEvidence(unplanned, input.evidence);
  // Record matching writes no module directly. A module with kept nodes is not carried, so the
  // modules written directly hold none of them.
  const state: DerivationState = {
    ...unplanned,
    ...carriedModulePlan(unplanned, evidence, selfPairs),
  };
  const declarationEvidence = lockDeclarations(state, evidence);
  lockRemainingEvidence(state, evidence, declarationEvidence);
  if (batchRows !== undefined) markBatchRows(state, batchRows);
  lockOperationPairs(state, operationPairs);
  lockCarriedRows(state);
  lockKeptPositions(state, kept);
  structuralMatch(state);
  return state;
}

/** A declaration row that names a declaration: the declaration lane alone pairs it. */
function namedDeclaration(row: AuthoredSiteRosterRow): boolean {
  return row.kind === "declaration" && row.declarations.length !== 0;
}

/** Two rows a kept node joins: the same kind, NF kind of a declaration and element class. */
function sameRowShape(previous: AuthoredSiteRosterRow, next: AuthoredSiteRosterRow): boolean {
  if (previous.kind !== next.kind) return false;
  if (previous.kind === "declaration")
    return next.kind === "declaration" && previous.nfKind === next.nfKind;
  if (previous.kind === "element")
    return next.kind === "element" && elementClass(previous.head) === elementClass(next.head);
  return true;
}

/**
 * Lock each usable operation pair (`AuthoredSiteOperationPairV1`) after the verified evidence:
 * both rows exist, have one shape (`sameRowShape`) and are not named declaration rows, neither is
 * locked yet, and their declaration chains pair. Any other pair is dropped. A pair preserves when
 * its heads are equal (a statement, block or block-scoped declaration always, its content may have
 * changed) and its parents are paired; otherwise it breaks. A node moved to another parent
 * therefore breaks, and since matching never pairs below a break, its whole subtree starts fresh.
 * Ancestors lock before descendants, and each chain is judged when its pair is reached, so a
 * block-scoped declaration the batch kept admits the rows inside it. One indexed lookup per side.
 */
function lockOperationPairs(
  state: DerivationState,
  pairs: readonly AuthoredSiteOperationPairV1[],
): void {
  boundedArray(pairs, AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.evidenceEdges, "operation pairs");
  const usable: { previous: AuthoredSiteRosterRow; next: AuthoredSiteRosterRow }[] = [];
  for (const pair of pairs) {
    const previous = state.declarations.previous.row(pair.previous);
    const next = state.declarations.next.row(pair.next);
    if (
      previous === undefined ||
      next === undefined ||
      namedDeclaration(previous) ||
      namedDeclaration(next) ||
      !sameRowShape(previous, next)
    )
      continue;
    usable.push({ previous, next });
  }
  usable.sort((left, right) => left.next.occurrencePath.length - right.next.occurrencePath.length);
  for (const { previous, next } of usable) {
    if (
      state.lockedByPrevious.has(refKey(previous.ref)) ||
      state.lockedByNext.has(refKey(next.ref)) ||
      !sourceChainsPair(previous, next, state)
    )
      continue;
    lockKept(state, previous, next);
  }
}

/** Mark the rows an issuer's batch removed or made; a ref no roster row has is dropped. */
function markBatchRows(state: DerivationState, rows: AuthoredSiteBatchRowsV1): void {
  const bound = AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.rosterRows;
  for (const ref of boundedArray(rows.removed, bound, "removed batch rows"))
    if (state.declarations.previous.row(ref) !== undefined) state.removedByBatch.add(refKey(ref));
  for (const ref of boundedArray(rows.made, bound, "made batch rows"))
    if (state.declarations.next.row(ref) !== undefined) state.madeByBatch.add(refKey(ref));
}

/** Lock a pair the batch's kept nodes give: `preserve` with equal heads and paired parents. */
function lockKept(
  state: DerivationState,
  previous: AuthoredSiteRosterRow,
  next: AuthoredSiteRosterRow,
): void {
  const preserves =
    (previous.kind !== "element" ||
      (next.kind === "element" && headsEqual(previous, next, state))) &&
    parentsPaired(previous, next, state);
  lock(state, previous, next, OPERATION_EVIDENCE, preserves ? "preserve" : "break");
}

/** Values by NF occurrence path within one module, as a trie over child indexes. */
interface PathTrieV1<T> {
  value: T | undefined;
  readonly steps: Map<number, PathTrieV1<T>>;
}

function pathTrieNode<T>(at: PathTrieV1<T>, index: number): PathTrieV1<T> {
  let child = at.steps.get(index);
  if (child === undefined) {
    child = { value: undefined, steps: new Map() };
    at.steps.set(index, child);
  }
  return child;
}

function keptTrie(
  kept: readonly AuthoredSiteKeptNodeV1[],
  side: "observed" | "occurrence",
): PathTrieV1<AuthoredSiteKeptNodeV1> {
  const root: PathTrieV1<AuthoredSiteKeptNodeV1> = { value: undefined, steps: new Map() };
  for (const node of kept) {
    let at = root;
    for (const index of node[side]) at = pathTrieNode(at, index);
    at.value = node;
  }
  return root;
}

/** The deepest kept node whose path on its side is a prefix of `path` (or `path` itself). */
function deepestKept(
  trie: PathTrieV1<AuthoredSiteKeptNodeV1>,
  path: readonly AuthoredNfPathStep[],
): AuthoredSiteKeptNodeV1 | undefined {
  let at: PathTrieV1<AuthoredSiteKeptNodeV1> | undefined = trie;
  let deepest = trie.value;
  for (const step of path) {
    at = at.steps.get(step.index);
    if (at === undefined) break;
    if (at.value !== undefined) deepest = at.value;
  }
  return deepest;
}

/**
 * Whether the batch removed (observed side) or made (final side) the node at `path`: its deepest
 * kept node is a holder above it. A holder's every child the batch left is kept or `replaced`, so
 * an unkept child below a holder, and every node below that child, is not the batch's to place.
 */
function byBatchAt(kept: AuthoredSiteKeptNodeV1, side: "observed" | "occurrence", depth: number) {
  return kept.holder === true && kept[side].length < depth;
}

/**
 * The rows of a module the batch rewrote that its kept nodes place without naming them: each
 * unlocked row, ancestors first, follows its deepest kept node to that node's final path plus the
 * rest of its own path, and pairs with the row there when that row is unlocked and of the same
 * shape, and their parents and declaration chains pair. Every node on a path the batch edited is a
 * kept node (a holder, its ancestors and children, a moved or a replaced node), so below a kept
 * node that is neither a holder nor replaced every node is unchanged at its final place (the
 * executor's premise, tested in nf-transform): the pair is one unchanged subtree at the position
 * the executor reports. Unchanged siblings of an edited element, and the uses inside a declaration
 * the batch did not touch, pair as a carried module's rows do. A kept node's own row is the node
 * its operation pair names; it reaches here only when that pair was refused, and the same checks
 * refuse it again. Named declaration rows are left to the declaration lane. Evidence `operation`.
 *
 * The walk stops at a `replaced` node: the replacement is new code at an old place, so neither it
 * nor any row inside it pairs by position (twins inside a replaced array would cross). The
 * structural rungs match them, as for a hand edit; nothing below a replaced node is removed or made.
 *
 * A row the batch removed or made (`byBatchAt`) goes to `removedByBatch` or `madeByBatch`, and no
 * later rule pairs it, so an element removed and an equal one inserted in its place stay two.
 */
function lockKeptPositions(
  state: DerivationState,
  modules: readonly AuthoredSiteKeptModuleV1[],
): void {
  if (modules.length === 0) return;
  const before = authoredSiteRosterModuleRowsV1(state.previousRoster);
  const after = authoredSiteRosterModuleRowsV1(state.nextRoster);
  if (before === undefined || after === undefined) return;
  for (const module of modules) {
    const rows = before.get(module.path);
    if (rows === undefined) continue;
    const observed = keptTrie(module.kept, "observed");
    const occurrence = keptTrie(module.kept, "occurrence");
    // The module's final rows by occurrence path; occurrence paths are unique in a module. The
    // walk that indexes a row reads its deepest kept node.
    const finalRows: PathTrieV1<AuthoredSiteRosterRow> = { value: undefined, steps: new Map() };
    for (const next of after.get(module.path) ?? []) {
      let at = finalRows;
      let keptAt: PathTrieV1<AuthoredSiteKeptNodeV1> | undefined = occurrence;
      let kept = occurrence.value;
      for (const step of next.occurrencePath) {
        at = pathTrieNode(at, step.index);
        keptAt = keptAt?.steps.get(step.index);
        if (keptAt?.value !== undefined) kept = keptAt.value;
      }
      at.value = next;
      if (kept !== undefined && byBatchAt(kept, "occurrence", next.occurrencePath.length)) {
        const key = refKey(next.ref);
        if (!state.lockedByNext.has(key)) state.madeByBatch.add(key);
      }
    }
    // The final-rows trie node at each kept node's final path.
    const finalAt = new Map<
      AuthoredSiteKeptNodeV1,
      PathTrieV1<AuthoredSiteRosterRow> | undefined
    >();
    const open: { readonly row: AuthoredSiteRosterRow; readonly key: string }[] = [];
    for (const row of rows) {
      if (namedDeclaration(row)) continue;
      const key = refKey(row.ref);
      if (!state.lockedByPrevious.has(key)) open.push({ row, key });
    }
    open.sort((left, right) => left.row.occurrencePath.length - right.row.occurrencePath.length);
    for (const { row: previous, key: previousKey } of open) {
      if (state.lockedByPrevious.has(previousKey)) continue;
      const path = previous.occurrencePath;
      const kept = deepestKept(observed, path);
      // A replaced node and the rows inside it are new code at an old place: no position holds.
      if (kept === undefined || kept.replaced === true) continue;
      if (byBatchAt(kept, "observed", path.length)) {
        state.removedByBatch.add(previousKey);
        continue;
      }
      let at = finalAt.get(kept);
      if (!finalAt.has(kept)) {
        at = finalRows;
        for (const index of kept.occurrence) at = at?.steps.get(index);
        finalAt.set(kept, at);
      }
      for (let depth = kept.observed.length; depth < path.length; depth += 1)
        at = at?.steps.get(path[depth]!.index);
      const next = at?.value;
      if (
        next === undefined ||
        namedDeclaration(next) ||
        !sameRowShape(previous, next) ||
        state.lockedByNext.has(refKey(next.ref)) ||
        !parentsPaired(previous, next, state) ||
        !sourceChainsPair(previous, next, state)
      )
        continue;
      lockKept(state, previous, next);
    }
  }
}

const OPERATION_EVIDENCE: DirectAuthoredSiteTransitionEvidence = Object.freeze({
  kind: "operation",
});
const BY_BATCH_EVIDENCE: AuthoredSiteByBatchEvidenceV1 = Object.freeze({ kind: "operation" });

/**
 * Derive the accepted correspondence. Under `KARST_REUSE_ASSERT=assert` (every Vitest lane) a
 * derivation that wrote any module directly (`carriedModulePlan`) also matches every module, and
 * a difference throws.
 */
export function deriveAuthoredSiteCorrespondence(
  input: AuthoredSiteCorrespondenceInput,
): AuthoredSiteCorrespondenceResult {
  const derive = (selfPairs: boolean) => {
    const state = deriveState(input, selfPairs);
    lockUnchangedRows(state, UNCHANGED_UNNAMED_DECLARATIONS);
    const derived = Object.freeze({
      rows: canonicalRows(state),
      ambiguity: ambiguityReport(state),
    });
    // A module written directly leaves the rows to match a narrower array than its roster's.
    const direct =
      state.previousRows !== state.previousRoster.rows || state.nextRows !== state.nextRoster.rows;
    return { derived, direct };
  };
  const { derived: result, direct } = derive(true);
  if (
    direct &&
    reuseAssertEnabled() &&
    JSON.stringify(derive(false).derived) !== JSON.stringify(result)
  )
    throw new Error(
      "authored-site correspondence with modules written directly differs from the full match (KARST_REUSE_ASSERT)",
    );
  ISSUED_RESULTS.set(result, Object.freeze({ ...input }));
  return result;
}

/** Each result `deriveAuthoredSiteCorrespondence` issued, with the input it derived it from. */
const ISSUED_RESULTS = new WeakMap<
  AuthoredSiteCorrespondenceResult,
  AuthoredSiteCorrespondenceInput
>();

function sameAddress(left: AuthoredSiteAddress, right: AuthoredSiteAddress): boolean {
  return left.rosterId === right.rosterId && refKey(left.ref) === refKey(right.ref);
}

/**
 * `deriveAuthoredSiteCorrespondence(input)`, read from `prior` when the matcher issued it for the
 * same rosters, declaration rows, candidates, carried paths and kept nodes (the same objects) and evidence of
 * the same kinds and endpoints in the same order: an evidence id reaches only the evidence of the
 * row its edge locks, so those rows take the new ids and every other row stands. Any other input,
 * or a new id that is malformed or reused, derives anew (and so refuses as derivation does).
 */
export function rebindAuthoredSiteCorrespondenceEvidence(
  prior: AuthoredSiteCorrespondenceResult,
  input: AuthoredSiteCorrespondenceInput,
): AuthoredSiteCorrespondenceResult {
  const basis = ISSUED_RESULTS.get(prior);
  if (
    basis === undefined ||
    basis.previousRoster !== input.previousRoster ||
    basis.nextRoster !== input.nextRoster ||
    basis.declarations !== input.declarations ||
    basis.declarationCandidates !== input.declarationCandidates ||
    basis.carriedModulePaths !== input.carriedModulePaths ||
    basis.keptNodes !== input.keptNodes ||
    !Array.isArray(input.evidence) ||
    basis.evidence.length !== input.evidence.length
  )
    return deriveAuthoredSiteCorrespondence(input);
  const evidenceId = (edge: VerifiedAuthoredSiteEvidenceEdge): string => edge.witnessId;
  const rebound = new Map<string, DirectAuthoredSiteTransitionEvidence>();
  for (let index = 0; index < input.evidence.length; index += 1) {
    const before = basis.evidence[index]!;
    const after = input.evidence[index]!;
    if (
      before.kind !== after.kind ||
      !sameAddress(before.previous, after.previous) ||
      !sameAddress(before.next, after.next) ||
      !isCanonicalId("aslw1_b3:", evidenceId(after)) ||
      rebound.has(evidenceId(before))
    )
      return deriveAuthoredSiteCorrespondence(input);
    rebound.set(evidenceId(before), evidenceFor(after));
  }
  if (new Set(input.evidence.map(evidenceId)).size !== input.evidence.length) {
    return deriveAuthoredSiteCorrespondence(input);
  }
  const replaced = new Map<DirectAuthoredSiteTransitionRow, DirectAuthoredSiteTransitionRow>();
  const mapped = prior.rows.map((row) => {
    if (row.kind !== "preserve" && row.kind !== "break") return row;
    const { evidence } = row;
    if (evidence.kind !== "lineage") return row;
    const id = evidence.witnessId;
    const next = Object.freeze({ ...row, evidence: rebound.get(id)! });
    replaced.set(row, next);
    return next;
  });
  // No row took a new id: the rows array, and with it its modules, stands.
  const rows = replaced.size === 0 ? prior.rows : Object.freeze(mapped);
  const modules = TRANSITION_MODULES.get(prior.rows);
  if (replaced.size !== 0 && modules !== undefined) {
    const rebuilt = new Map(modules);
    for (const row of replaced.keys()) {
      if (row.kind !== "preserve" && row.kind !== "break") continue;
      const key = `previous\0${modulePathOfRef(row.previous)}`;
      const module = rebuilt.get(key)!;
      if (module !== modules.get(key)) continue;
      rebuilt.set(
        key,
        Object.freeze({
          ...module,
          rows: Object.freeze(module.rows.map((each) => replaced.get(each) ?? each)),
        }),
      );
    }
    TRANSITION_MODULES.set(rows, rebuilt);
  }
  const result = Object.freeze({ rows, ambiguity: prior.ambiguity });
  ISSUED_RESULTS.set(result, Object.freeze({ ...input }));
  return result;
}

export interface SourceAuthoredSiteCorrespondenceFactsV1 extends AuthoredSiteCorrespondenceResult {
  readonly previousRosterId: `b3:${string}`;
  readonly nextRosterId: `b3:${string}`;
  /** The NF record ids the evidence names. */
  readonly previousSourceId: string;
  readonly nextSourceId: string;
  /** Whether `next` is an accepted successor or a candidate preview. */
  readonly step: "accepted" | "candidate";
}

declare const verifiedSourceCorrespondence: unique symbol;
export type VerifiedSourceAuthoredSiteCorrespondenceV1 = SourceAuthoredSiteCorrespondenceFactsV1 & {
  readonly [verifiedSourceCorrespondence]: true;
};
const SOURCE_CORRESPONDENCE_FACTS = new WeakMap<
  VerifiedSourceAuthoredSiteCorrespondenceV1,
  SourceAuthoredSiteCorrespondenceFactsV1
>();

/** Read a proof issued by this matcher; copies and serialized lookalikes have no authority. */
export function readVerifiedSourceAuthoredSiteCorrespondenceV1(
  value: VerifiedSourceAuthoredSiteCorrespondenceV1,
): SourceAuthoredSiteCorrespondenceFactsV1 {
  const facts = SOURCE_CORRESPONDENCE_FACTS.get(value);
  if (facts === undefined)
    fail("invalid-evidence", "source correspondence is not a retained matcher proof");
  return facts;
}

/**
 * Where a row sits, independent of its top-level owner's index among module statements (import
 * statements are module body nodes, so inserting one shifts every later top-level index). Inside a
 * declaration the path is relative to the innermost declaration of its chain, whose locked pair the
 * chain identity already names. A row with no declaration above it drops only the top-level index;
 * two such rows that then share a key fall into one group and stay unlocked.
 */
function ownerRelativePath(row: AuthoredSiteRosterRow, chain: readonly DeclarationRow[]): unknown {
  const owner = chain.at(-1);
  if (owner !== undefined) {
    return row.occurrencePath
      .slice(owner.occurrencePath.length)
      .map((step) => [step.parentKind, step.role, step.index]);
  }
  const [top, ...rest] = row.occurrencePath;
  return [
    [top!.parentKind, top!.role],
    ...rest.map((step) => [step.parentKind, step.role, step.index]),
  ];
}

/** Which rows a content-keyed rule pairs, and whether a row's position is part of its key. */
interface UnchangedRowRuleV1 {
  readonly eligible: (row: AuthoredSiteRosterRow) => boolean;
  /** The fewest enclosing declarations an eligible row has. */
  readonly minDepth: number;
  /** Key by the occurrence path relative to the innermost enclosing declaration too. */
  readonly positional: boolean;
}

/**
 * Preserve unchanged rows that `rule` selects, only within proved declaration chains: a row pairs
 * when exactly one row on each side holds its key (chain pairs, row kind, content id, and with
 * `positional` the owner-relative path); a key held by more than one row on either side pairs
 * nothing. Rows lock in order of chain depth, so an eligible declaration row locked at one depth
 * admits the rows its chain names at the next.
 */
function lockUnchangedRows(state: DerivationState, rule: UnchangedRowRuleV1): void {
  const key = (row: AuthoredSiteRosterRow, side: "previous" | "next"): string | undefined => {
    const chainIdentity = normalizedDeclarationChainIdentity(row, side, state);
    if (chainIdentity === undefined) return undefined;
    if (!rule.positional) return JSON.stringify([chainIdentity, row.kind, row.contentId]);
    const index = side === "previous" ? state.declarations.previous : state.declarations.next;
    const chain = index.chain(row);
    return JSON.stringify([chainIdentity, row.kind, row.contentId, ownerRelativePath(row, chain)]);
  };
  const byDepth = (rows: readonly AuthoredSiteRosterRow[], side: "previous" | "next") => {
    const index = side === "previous" ? state.declarations.previous : state.declarations.next;
    const depths = new Map<number, AuthoredSiteRosterRow[]>();
    for (const row of rows) {
      if (!rule.eligible(row)) continue;
      const depth = index.chain(row).length;
      if (depth < rule.minDepth) continue;
      const list = depths.get(depth) ?? [];
      list.push(row);
      depths.set(depth, list);
    }
    return depths;
  };
  const collect = (rows: readonly AuthoredSiteRosterRow[], side: "previous" | "next") => {
    const groups = new Map<string, AuthoredSiteRosterRow[]>();
    const locked = side === "previous" ? state.lockedByPrevious : state.lockedByNext;
    for (const row of rows) {
      if (locked.has(refKey(row.ref)) || byBatch(row, side, state)) continue;
      const identity = key(row, side);
      if (identity === undefined) continue;
      const group = groups.get(identity) ?? [];
      group.push(row);
      groups.set(identity, group);
    }
    return groups;
  };
  const previousDepths = byDepth(state.previousRows, "previous");
  const nextDepths = byDepth(state.nextRows, "next");
  for (const depth of [...previousDepths.keys()].sort((left, right) => left - right)) {
    const previous = collect(previousDepths.get(depth)!, "previous");
    const next = collect(nextDepths.get(depth) ?? [], "next");
    for (const [identity, rows] of previous) {
      const after = next.get(identity);
      if (rows.length === 1 && after?.length === 1) {
        lock(
          state,
          rows[0]!,
          after[0]!,
          Object.freeze({ kind: "structural", rung: "equal-head" }),
          "preserve",
        );
      }
    }
  }
}

/** The record matcher's content-keyed rule: unchanged statement and block rows, by position. */
const UNCHANGED_SOURCE_ROWS: UnchangedRowRuleV1 = Object.freeze({
  eligible: (row: AuthoredSiteRosterRow) => row.kind === "statement" || row.kind === "block",
  minDepth: 0,
  positional: true,
});

/**
 * The accepted matcher's content-keyed rule: unchanged declaration rows inside a declaration that
 * name no declaration (a block-scoped binding's statement), which no declaration correspondence
 * pairs. Binderless module-level rows (a merged interface's second half) stay out. Position is not
 * part of the key, so a statement inserted before the block keeps the pair, and a content repeated
 * within one enclosing declaration pairs nothing.
 */
const UNCHANGED_UNNAMED_DECLARATIONS: UnchangedRowRuleV1 = Object.freeze({
  eligible: (row: AuthoredSiteRosterRow) =>
    row.kind === "declaration" && row.declarations.length === 0,
  minDepth: 1,
  positional: false,
});

/** One transition between two NF records; the step is stated, not inferred from heads. */
export interface AuthoredSiteRecordTransitionV1 {
  readonly previous: NfRecordId;
  readonly next: NfRecordId;
  readonly step: "accepted" | "candidate";
}

/** Unit row sets carry no witness evidence, so the input has none. */
export interface RecordAuthoredSiteCorrespondenceInputV1 extends Omit<
  AuthoredSiteCorrespondenceInput,
  "previousRoster" | "nextRoster" | "evidence" | "carriedModulePaths"
> {
  readonly previousRoster: AuthoredSiteRowSetV1;
  readonly nextRoster: AuthoredSiteRowSetV1;
  readonly transition: AuthoredSiteRecordTransitionV1;
  /** Rows the issuer's NF operations kept; locked after the verified evidence. */
  readonly operationPairs?: readonly AuthoredSiteOperationPairV1[];
  /** Rows the issuer's NF operations removed or made: no rule pairs them. */
  readonly batchRows?: AuthoredSiteBatchRowsV1;
}

/**
 * The source matcher over the site rows of two NF records: the issuer states the step and names
 * both records, and the host checks the records against the ones it runs and receives. The rows
 * are the issuer's and are not re-validated or re-hashed here.
 */
export function deriveRecordAuthoredSiteCorrespondenceV1(
  input: RecordAuthoredSiteCorrespondenceInputV1,
): VerifiedSourceAuthoredSiteCorrespondenceV1 {
  const { transition, previousRoster, nextRoster } = input;
  if (
    !isCanonicalId("b3:", transition.previous) ||
    !isCanonicalId("b3:", transition.next) ||
    (transition.step !== "accepted" && transition.step !== "candidate")
  ) {
    fail("invalid-heads", "record transition names noncanonical records or an unknown step");
  }
  if (
    !isCanonicalId("b3:", previousRoster.rosterId) ||
    !isCanonicalId("b3:", nextRoster.rosterId)
  ) {
    fail("invalid-evidence", "record site rows name a noncanonical roster id");
  }
  const state = deriveRosterState(
    { ...input, evidence: [], carriedModulePaths: [] },
    previousRoster,
    nextRoster,
    input.operationPairs,
    false,
    [],
    input.batchRows,
  );
  lockUnchangedRows(state, UNCHANGED_SOURCE_ROWS);
  const facts: SourceAuthoredSiteCorrespondenceFactsV1 = Object.freeze({
    previousRosterId: previousRoster.rosterId,
    nextRosterId: nextRoster.rosterId,
    previousSourceId: transition.previous,
    nextSourceId: transition.next,
    step: transition.step,
    rows: canonicalRows(state),
    ambiguity: ambiguityReport(state),
  });
  const handle = facts as VerifiedSourceAuthoredSiteCorrespondenceV1;
  SOURCE_CORRESPONDENCE_FACTS.set(handle, facts);
  return handle;
}
