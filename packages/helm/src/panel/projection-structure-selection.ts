/**
 * The Structure view's selection: a tree row, the rendering the person clicked, and the bases both
 * were read at; revealing a canvas click in the tree; and the outline a selection draws. Pure state
 * transitions over the store's reads and the page observation, so they run on fakes; the view
 * holds the state, reads what a reveal needs and draws the outline.
 *
 * Problem: `CustomersPage` renders `<For each={customers()}>{c => <li><button>Open</button></li>}</For>`.
 * The person clicks the third customer's button. The 20 buttons are one row, and a match's
 * `instance` is the component the output renders in: the one page instance, for all 20. So the
 * selection keeps three things apart: the source row (its site and expansion chain), the rendered
 * output (the clicked match's root nodes, which alone tell the 20 apart) and the bases both were
 * read at.
 *
 * - **Reveal** (canvas to tree). `resolve` gives the occurrence and its use path, innermost first.
 *   A passed child keeps its author's occurrence while its path includes the wrapper's use, so the
 *   path is not a tree path. The reveal starts at the innermost root (route or entry instance) on
 *   the clicked element's instance chain whose tree holds it, moving outward root by root; it walks
 *   the uses inside that tree outermost first and expands one only when its definition leads to the
 *   occurrence's container; wrapper, package and dynamic uses are passed over. It then selects the
 *   occurrence's row. Anything it cannot prove stops it with a reason; it never selects a nearby row.
 * - **Invalidation.** After every batch the rendered part is dropped when no current match of the
 *   row has the same roots (an item removed inside a surviving instance fires `registration`, not
 *   `dispose`). A change of the graph or page basis cancels a reveal in flight; a newer selection
 *   replaces it.
 * - **Across saves** (D13). A move of the graph basis, the person's save or an agent's, sends the
 *   selection's whole chain (its site, then each use of its expansion chain) to the rebase route;
 *   the selection follows when every row is `preserve` to one site, and clears with the reason
 *   otherwise (`selection-rebase.ts`). While the reply is out no row is selected. A move of the page
 *   basis alone keeps the row: the served release changes after every save, and what a site names
 *   is the graph's. The rendered part is then re-found by the per-batch rule above.
 * - **After a move** (D19). Site ids are owner-local positions, so a move renumbers the uses in the
 *   containers it leaves and enters: in `<main><footer/><Card/><Card/></main>` moving the footer
 *   into the first Card turns that Card's use from `s1` into `s0`, and `s1` then names the second.
 *   While a move of the selection is out, the automatic rebase waits. A saved reply naming `moved`
 *   sends the chain of the row the move landed in or beside (the planner's `place.row`) to the saved
 *   basis, with `moved` as the row's site; any use not `preserve` clears the selection. The result
 *   replaces the automatic rebase for that revision and is applied once the graph has left the
 *   move's basis; a graph already past the saved basis rebases it from there as any selection.
 *   Without `moved`, or on a refusal, the automatic rebase runs. The serial is kept.
 * - **Outline** (tree to canvas): every placed rendering of the row, the selected one in the
 *   `selected` tone and the others `secondary`; a region row outlines its roots.
 * - **Provisional picks.** A local preview's or agent preview's output resolves `unavailable`
 *   `provisional`: it is not a saved revision, so no durable selection is made of it (design §8).
 *   The pick stops with that reason and the selection the person had stays, so typing into the
 *   inspector and clicking the candidate does not drop the edited element.
 */
import {
  authoredSiteRefKey,
  currentProjectObservationBasisV1,
  type AuthoredElementHead,
  type AuthoredSiteAddress,
  type AuthoredSiteRef,
  type MountedInstanceV1,
  type ObservationBasisV1,
  type ObservationResolutionV1,
  type ObservationUnavailableReasonV1,
  type RenderedInstanceV1,
  type SourceOccurrenceV1,
  type UsePathV1,
} from "@karst/atlas";
import type {
  ApplicationElementSiteV1,
  ApplicationNodeIdV1,
} from "@karst/authoring-surface/application-projection-contract";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import {
  APPLICATION_PROJECTION_REBASE_MAX_ADDRESSES_V1,
  type ApplicationProjectionRebaseReplyV1,
  type ApplicationProjectionRebaseRequestV1,
} from "../projection-protocol";
import type { ApplicationReply } from "./application-channel";
import { projectionBasisKey, type ProjectionIndex } from "./projection-model";
import { projectionAgreedReleaseV1, type ProjectionServedReleaseV1 } from "./projection-page-links";
import {
  projectionContainerKeyV1,
  projectionDeclarationKeyV1,
  projectionMemberDefinitionV1,
  projectionStructureReadsV1,
  projectionStructureRowKeyV1,
  projectionUseTargetV1,
  type ProjectionStructureDefinitionV1,
  type ProjectionStructureReadsV1,
  type ProjectionStructureRowV1,
  type ProjectionStructureUseV1,
} from "./projection-structure";
import {
  projectionRowMatchesV1,
  projectionStructurePageV1,
  type ProjectionRowJoinV1,
  type ProjectionStructureObservationV1,
  type ProjectionStructurePageV1,
} from "./projection-structure-page";
import type { ProjectionDetail } from "./projection-store";
import { decideSelectionRebaseV1, type SelectionRebaseDecisionV1 } from "./selection-rebase";

/**
 * The graph basis (`acceptedRevisionId/acceptedRecordId`) and the page basis: the served release.
 * Equal strings are equal bases. The page's own `bases()` are not part of it: hydration retiring
 * server rows changes them without changing what a site means; the rendered part is rechecked
 * per batch instead.
 */
export interface ProjectionStructureBasesV1 {
  readonly graph: string | null;
  readonly page: string;
}

/** A selected row: what the selection needs of it after the tree is rebuilt. */
export type ProjectionStructureRowRefV1 = Pick<
  ProjectionStructureRowV1,
  "key" | "root" | "chain" | "site"
>;

export interface ProjectionStructureSelectionV1<N> {
  readonly row: ProjectionStructureRowRefV1;
  /** The root nodes of the rendering clicked on the canvas; null when selected in the tree or dropped since. */
  readonly rendered: readonly N[] | null;
  readonly bases: ProjectionStructureBasesV1;
  /**
   * Which selection the person made: new for every tree or canvas selection, kept while it follows
   * a save. A gesture made on one serial is never applied to another.
   */
  readonly serial: number;
}

/** A selection being carried to the graph's new basis: the selection as it was, and the request sent for it. */
interface ProjectionSelectionRebaseV1<N> {
  readonly selection: ProjectionStructureSelectionV1<N>;
  /** `to`: the graph's basis now; `addresses`: the selection's site, then its expansion chain's use sites, outermost first. */
  readonly request: ApplicationProjectionRebaseRequestV1;
}

/** Why a selection cleared when the graph moved: the rebase decision, or a chain the route cannot take. */
export type ProjectionSelectionClearedV1 = Extract<
  SelectionRebaseDecisionV1,
  { readonly kind: "clear" }
>;

/** A canvas click being revealed: the node, its resolution at the click, and the bases then. */
export interface ProjectionRevealV1<N> {
  readonly node: N;
  readonly resolution: ObservationResolutionV1;
  readonly bases: ProjectionStructureBasesV1;
}

/**
 * Why a reveal selected no row:
 * - `unavailable`: the observation cannot resolve the node (`cause`: tracking off, unregistered, …);
 * - `program`: it belongs to a program (`programId` when the page knows it), which the
 *   projection does not hold (D4);
 * - `program-use`: a use on its path is a program's;
 * - `basis-differs`: the graph is not at the served revision, or the node or a use on its path runs
 *   another release;
 * - `module-scope`: JSX outside every component;
 * - `path-incomplete`: its use path ends early (`end`) inside the root's tree;
 * - `outside-tree`: no shown root's tree holds it: no shown use leads to its container;
 * - `recursive`: the path enters one definition twice, so which expansion holds it is not proven;
 * - `ambiguous`: a use (or the occurrence) is written in a container the walk already left: two uses
 *   on the path lead to its container (`<Card><Card /></Card>`), so which one placed it is not proven;
 * - `not-found`: a use or the occurrence names no row of the read that should list it;
 * - `read-failed`: a read the reveal needs failed;
 * - `basis-changed`: the graph or the page moved before the reveal finished.
 */
export type ProjectionRevealStopV1 =
  | { readonly reason: "unavailable"; readonly cause: ObservationUnavailableReasonV1 }
  | { readonly reason: "program" | "program-use"; readonly programId?: string }
  | {
      readonly reason:
        | "basis-differs"
        | "module-scope"
        | "outside-tree"
        | "recursive"
        | "ambiguous"
        | "not-found"
        | "basis-changed";
    }
  | { readonly reason: "path-incomplete"; readonly end: ObservationUnavailableReasonV1 }
  | { readonly reason: "read-failed"; readonly message: string };

export interface ProjectionStructureSelectionStateV1<N> {
  readonly selection: ProjectionStructureSelectionV1<N> | null;
  readonly reveal: ProjectionRevealV1<N> | null;
  /** Why the last reveal selected nothing; cleared by the next selection or reveal. */
  readonly stopped: ProjectionRevealStopV1 | null;
  /** The selection following a move of the graph basis; `selection` is null meanwhile. */
  readonly rebase: ProjectionSelectionRebaseV1<N> | null;
  /** Why the last rebase cleared the selection; cleared by the next selection or reveal. */
  readonly cleared: ProjectionSelectionClearedV1 | null;
  /** A move of the selection being saved or followed (D19); null otherwise. */
  readonly moved: ProjectionSelectionMoveV1<N> | null;
}

/**
 * A move of the selection. `held`: its write is out, and the automatic rebase waits; `selection`
 * is the one moved, also `state.selection` until the graph moves. `following`: it saved; `row` is
 * the moved row with its site at `to` and its chain still at the move's basis (`from`, a basis
 * key), `request` that chain's use sites to `to` (null for an empty chain), `settled` the selection
 * at `to` once they are rebased.
 */
type ProjectionSelectionMoveV1<N> =
  | { readonly phase: "held"; readonly selection: ProjectionStructureSelectionV1<N> }
  | {
      readonly phase: "following";
      readonly serial: number;
      readonly from: string | null;
      readonly to: SourceTargetBasisV1;
      readonly row: ProjectionStructureRowRefV1;
      readonly request: ApplicationProjectionRebaseRequestV1 | null;
      readonly settled: ProjectionStructureSelectionV1<N> | null;
    };

/**
 * What the inspector's move gesture tells the selection. `held`: the move of selection `serial` is
 * out. `saved`: it saved and the reply named `address`, the moved element at `to`; `from` is the
 * graph basis key of the tree the move was planned on (the facts it was written against may be of
 * a later head), `source` the moved row and `place` the row it landed in or beside
 * (the planner's `place.row`), both as they were. `settled`: it ended any other way (refused,
 * saved without `moved`, given up, or left).
 */
export type ProjectionSelectionMoveEventV1 =
  | { readonly kind: "held" | "settled"; readonly serial: number }
  | {
      readonly kind: "saved";
      readonly serial: number;
      readonly from: string | null;
      readonly to: SourceTargetBasisV1;
      readonly address: AuthoredSiteAddress;
      readonly source: ProjectionStructureRowRefV1;
      readonly place: ProjectionStructureRowRefV1;
    };

export const PROJECTION_NO_STRUCTURE_SELECTION_V1: ProjectionStructureSelectionStateV1<never> =
  Object.freeze({
    selection: null,
    reveal: null,
    stopped: null,
    rebase: null,
    cleared: null,
    moved: null,
  });

let serials = 0;
const nextSerial = (): number => ++serials;

/** What the transitions read: the tab's graph and reads, the tree's roots and the page. */
export interface ProjectionStructureContextV1<N> {
  readonly index: ProjectionIndex;
  readonly read: (node: ApplicationNodeIdV1) => ProjectionDetail | undefined;
  /** The tree's roots (`projectionStructureRootsV1`). */
  readonly roots: readonly ApplicationNodeIdV1[];
  readonly served: ProjectionServedReleaseV1 | null;
  readonly observation: ProjectionStructureObservationV1<N> | undefined;
  /** Whether `inner` is a strict descendant of `outer`. */
  readonly contains: (outer: N, inner: N) => boolean;
}

/** The bases a selection made now is made at. */
export function projectionStructureBasesV1<N>(
  context: Pick<ProjectionStructureContextV1<N>, "index" | "served" | "observation">,
): ProjectionStructureBasesV1 {
  const { served } = context;
  const page =
    served === null
      ? "none"
      : [
          served.selector.acceptedRevisionId,
          served.selector.acceptedRecordId,
          served.versionId,
          served.clientImageId,
          served.promotionCursor.epoch,
          String(served.promotionCursor.seq),
        ].join("\0");
  return { graph: projectionBasisKey(context.index.graph.basis), page };
}

const sameBases = (left: ProjectionStructureBasesV1, right: ProjectionStructureBasesV1): boolean =>
  left.graph === right.graph && left.page === right.page;

/** Select a tree row; any reveal or rebase in flight is cancelled. */
export function selectProjectionStructureRowV1<N>(
  row: ProjectionStructureRowRefV1,
  bases: ProjectionStructureBasesV1,
): ProjectionStructureSelectionStateV1<N> {
  return {
    selection: {
      row: { key: row.key, root: row.root, chain: row.chain, site: row.site },
      rendered: null,
      bases,
      serial: nextSerial(),
    },
    reveal: null,
    stopped: null,
    rebase: null,
    cleared: null,
    moved: null,
  };
}

/** Start revealing a canvas click; it replaces the selection and any reveal or rebase in flight. */
export function beginProjectionRevealV1<N>(
  reveal: ProjectionRevealV1<N>,
): ProjectionStructureSelectionStateV1<N> {
  return { selection: null, reveal, stopped: null, rebase: null, cleared: null, moved: null };
}

/**
 * A canvas pick: its reveal replaces the selection, except on output that is not a saved revision
 * (`provisional`), which stops with that reason and keeps the selection.
 */
export function pickProjectionStructureV1<N>(
  state: ProjectionStructureSelectionStateV1<N>,
  reveal: ProjectionRevealV1<N>,
): ProjectionStructureSelectionStateV1<N> {
  const { resolution } = reveal;
  if (resolution.kind === "unavailable" && resolution.reason === "provisional")
    return { ...state, reveal: null, stopped: { reason: "unavailable", cause: "provisional" } };
  return beginProjectionRevealV1(reveal);
}

const stoppedState = <N>(
  stopped: ProjectionRevealStopV1,
): ProjectionStructureSelectionStateV1<N> => ({
  selection: null,
  reveal: null,
  stopped,
  rebase: null,
  cleared: null,
  moved: null,
});

/** One reveal step's result besides the state: the nodes to read, and the use rows to expand to show the row. */
export interface ProjectionRevealStepV1<N> {
  readonly state: ProjectionStructureSelectionStateV1<N>;
  readonly needs: readonly ApplicationNodeIdV1[];
  readonly expand: readonly string[];
}

/**
 * Carry a reveal in flight as far as the reads allow. Call it again after the store answers the
 * reads in `needs`. When it finds the row, the selection holds it and `expand` names the use rows
 * to expand; when it stops, `stopped` says why.
 */
export function advanceProjectionRevealV1<N>(
  state: ProjectionStructureSelectionStateV1<N>,
  context: ProjectionStructureContextV1<N>,
): ProjectionRevealStepV1<N> {
  const reveal = state.reveal;
  if (reveal === null) return { state, needs: [], expand: [] };
  const bases = projectionStructureBasesV1(context);
  if (!sameBases(reveal.bases, bases))
    return { state: stoppedState({ reason: "basis-changed" }), needs: [], expand: [] };
  const reads = projectionStructureReadsV1(context.index, context.read);
  const page = projectionStructurePageV1({
    graph: context.index.graph,
    served: context.served,
    observation: context.observation,
    contains: context.contains,
  });
  let found: Found;
  try {
    found = revealRow(
      context,
      reads,
      reveal.resolution,
      page.kind === "page" ? page.instances : undefined,
    );
  } catch (error) {
    if (!(error instanceof Halt)) throw error;
    return error.stop === null
      ? { state, needs: [...reads.needs], expand: [] }
      : { state: stoppedState(error.stop), needs: [], expand: [] };
  }
  const rendered = page.kind === "page" ? clickedRendering(page, found.row, reveal.node) : null;
  return {
    state: {
      selection: { row: found.row, rendered, bases, serial: nextSerial() },
      reveal: null,
      stopped: null,
      rebase: null,
      cleared: null,
      moved: null,
    },
    needs: [],
    expand: found.expand,
  };
}

const CHAIN_TOO_LONG: ProjectionSelectionClearedV1 = Object.freeze({
  kind: "clear",
  reason: "unknown",
  message: "The selection cannot be followed to the new revision",
});

/** The rebase request of `selection` to the graph's basis now, or why the route cannot take it. */
function rebaseOf<N>(
  selection: ProjectionStructureSelectionV1<N>,
  context: Pick<ProjectionStructureContextV1<N>, "index">,
):
  | { readonly rebase: ProjectionSelectionRebaseV1<N> }
  | { readonly cleared: ProjectionSelectionClearedV1 } {
  const { row } = selection;
  const rosterId = row.site.address.rosterId;
  const addresses = [row.site.address, ...row.chain.map((use) => ({ rosterId, ref: use.site }))];
  if (
    projectionBasisKey(context.index.graph.basis) === null ||
    addresses.length > APPLICATION_PROJECTION_REBASE_MAX_ADDRESSES_V1
  )
    return { cleared: CHAIN_TOO_LONG };
  return { rebase: { selection, request: { to: context.index.graph.basis, addresses } } };
}

/**
 * After an observation batch (or any change of the graph or served release): cancel a reveal when a
 * basis moved; start following the selection when the graph basis moved (D13), or again when it
 * moved while a rebase was out; keep the row when only the page basis moved; drop the rendered part
 * when no current match of the row has its roots.
 */
export function refreshProjectionStructureSelectionV1<N>(
  state: ProjectionStructureSelectionStateV1<N>,
  context: ProjectionStructureContextV1<N>,
): ProjectionStructureSelectionStateV1<N> {
  if (
    state.selection === null &&
    state.reveal === null &&
    state.rebase === null &&
    state.moved === null
  )
    return state;
  const bases = projectionStructureBasesV1(context);
  const reveal =
    state.reveal !== null && !sameBases(state.reveal.bases, bases) ? null : state.reveal;
  const stopped = reveal === state.reveal ? state.stopped : ({ reason: "basis-changed" } as const);
  let { selection, rebase, cleared, moved } = state;
  if (moved?.phase === "held") {
    // The automatic rebase waits for the move's reply; no row of the new graph is selected meanwhile.
    if (selection !== null && selection.bases.graph !== bases.graph) selection = null;
  } else if (moved?.phase === "following") {
    // Applied once the graph left the move's basis; a graph past the saved basis follows it from there.
    if (moved.settled !== null && bases.graph !== moved.from) {
      selection = {
        ...moved.settled,
        bases: { graph: projectionBasisKey(moved.to), page: bases.page },
      };
      moved = null;
      cleared = null;
    }
  }
  const follow =
    moved !== null
      ? null
      : selection !== null && selection.bases.graph !== bases.graph
        ? selection
        : rebase !== null && projectionBasisKey(rebase.request.to) !== bases.graph
          ? rebase.selection
          : null;
  if (follow !== null) {
    const next = rebaseOf(follow, context);
    selection = null;
    rebase = "rebase" in next ? next.rebase : null;
    cleared = "cleared" in next ? next.cleared : null;
  }
  if (selection !== null && selection.bases.page !== bases.page)
    selection = { ...selection, bases };
  if (selection !== null && selection.rendered !== null)
    selection = recheckRendered(selection, context);
  return selection === state.selection &&
    reveal === state.reveal &&
    rebase === state.rebase &&
    moved === state.moved
    ? state
    : { selection, reveal, stopped, rebase, cleared, moved };
}

/** The serial of the selection made, followed across a save, or being moved; null without one. */
export function projectionSelectionSerialV1<N>(
  state: ProjectionStructureSelectionStateV1<N>,
): number | null {
  if (state.selection !== null) return state.selection.serial;
  if (state.rebase !== null) return state.rebase.selection.serial;
  if (state.moved?.phase === "held") return state.moved.selection.serial;
  return state.moved?.serial ?? null;
}

/**
 * Apply a move gesture's event (D19). One for a serial the state does not hold (the person selected
 * elsewhere) changes nothing. `held` keeps the selection from the automatic rebase; `settled`
 * releases it, and the graph's move, if any, is followed as usual; `saved` follows the moved
 * element: the place row's chain goes to the rebase route (`projectionRebaseToSendV1`), and an
 * automatic rebase out for the same selection is dropped. `expand` names the use rows to expand.
 * `context` is null while the view is not shown: the event is kept in the state, and the next
 * refresh follows the graph from it.
 */
export function projectionSelectionMoveEventV1<N>(
  state: ProjectionStructureSelectionStateV1<N>,
  event: ProjectionSelectionMoveEventV1,
  context: ProjectionStructureContextV1<N> | null,
): ProjectionSelectionRebaseStepV1<N> {
  const unchanged = { state, expand: [] };
  if (projectionSelectionSerialV1(state) !== event.serial) return unchanged;
  const { moved } = state;
  switch (event.kind) {
    case "held":
      return state.selection === null
        ? unchanged
        : { state: { ...state, moved: { phase: "held", selection: state.selection } }, expand: [] };
    case "settled": {
      if (moved?.phase !== "held") return unchanged;
      const released = { ...state, selection: state.selection ?? moved.selection, moved: null };
      return {
        state:
          context === null ? released : refreshProjectionStructureSelectionV1(released, context),
        expand: [],
      };
    }
    case "saved":
      break;
  }
  if (moved?.phase === "following") return unchanged;
  const { place } = event;
  const rosterId = place.site.address.rosterId;
  const addresses = place.chain.map((use): AuthoredSiteAddress => ({ rosterId, ref: use.site }));
  if (addresses.length > APPLICATION_PROJECTION_REBASE_MAX_ADDRESSES_V1)
    return {
      state: { ...state, selection: null, rebase: null, moved: null, cleared: CHAIN_TOO_LONG },
      expand: [],
    };
  const { parent: _parent, ...head } = event.source.site;
  const row: ProjectionStructureRowRefV1 = {
    key: projectionStructureRowKeyV1(
      place.root,
      place.chain,
      authoredSiteRefKey(event.address.ref),
    ),
    root: place.root,
    chain: place.chain,
    site: { ...head, address: event.address },
  };
  const following: ProjectionSelectionMoveV1<N> = {
    phase: "following",
    serial: event.serial,
    from: event.from,
    to: event.to,
    row,
    request: addresses.length === 0 ? null : { to: event.to, addresses },
    settled: null,
  };
  const next: ProjectionStructureSelectionStateV1<N> = {
    ...state,
    selection: null,
    rebase: null,
    cleared: null,
    moved: following,
  };
  return addresses.length === 0
    ? settledMove(next, following, [], context)
    : { state: next, expand: [] };
}

/**
 * Apply the rebase route's `reply` to the moved row's chain `sent`. Only the request the state
 * still waits for is applied. Every use `preserve` settles the moved selection, applied now when
 * the graph left the move's basis; any other outcome clears the selection with it.
 */
export function settleProjectionMovedSelectionV1<N>(
  state: ProjectionStructureSelectionStateV1<N>,
  context: ProjectionStructureContextV1<N>,
  sent: ApplicationProjectionRebaseRequestV1,
  reply: ApplicationReply<ApplicationProjectionRebaseReplyV1>,
): ProjectionSelectionRebaseStepV1<N> {
  const moved = state.moved;
  if (moved?.phase !== "following" || moved.request !== sent || moved.settled !== null)
    return { state, expand: [] };
  // The chain is answered at the saved basis, wherever the graph is now.
  const decision = decideSelectionRebaseV1({
    current: sent.to,
    chain: sent.addresses,
    sent,
    reply,
  });
  if (decision.kind === "dropped") return { state, expand: [] };
  if (decision.kind === "clear")
    return {
      state: { ...state, selection: null, rebase: null, moved: null, cleared: decision },
      expand: [],
    };
  return settledMove(state, moved, decision.chain, context);
}

function settledMove<N>(
  state: ProjectionStructureSelectionStateV1<N>,
  moved: Extract<ProjectionSelectionMoveV1<N>, { phase: "following" }>,
  uses: readonly AuthoredSiteAddress[],
  context: ProjectionStructureContextV1<N> | null,
): ProjectionSelectionRebaseStepV1<N> {
  const { row } = moved;
  const chain = row.chain.map((use, at): ProjectionStructureUseV1 => ({
    ...use,
    site: uses[at]!.ref,
    siteKey: authoredSiteRefKey(uses[at]!.ref),
  }));
  const settled: ProjectionStructureSelectionV1<N> = {
    row: {
      ...row,
      key: projectionStructureRowKeyV1(row.root, chain, authoredSiteRefKey(row.site.address.ref)),
      chain,
    },
    rendered: null,
    // The page basis is the refresh's that applies it.
    bases: { graph: projectionBasisKey(moved.to), page: "" },
    serial: moved.serial,
  };
  const next = { ...state, moved: { ...moved, settled } };
  return {
    state: context === null ? next : refreshProjectionStructureSelectionV1(next, context),
    expand: chain.map((use, at) =>
      projectionStructureRowKeyV1(row.root, chain.slice(0, at), use.siteKey),
    ),
  };
}

/** The selection with its rendered part dropped when no current match of the row has its roots. */
function recheckRendered<N>(
  selection: ProjectionStructureSelectionV1<N>,
  context: ProjectionStructureContextV1<N>,
): ProjectionStructureSelectionV1<N> {
  const page = projectionStructurePageV1({
    graph: context.index.graph,
    served: context.served,
    observation: context.observation,
    contains: context.contains,
  });
  const matches = page.kind === "page" ? projectionRowMatchesV1(page, selection.row) : undefined;
  const roots = selection.rendered!;
  const kept =
    matches !== undefined &&
    [...matches.placed, ...matches.unplaced].some((match) => sameRoots(match.roots, roots));
  return kept ? selection : { ...selection, rendered: null };
}

/** The settled rebase: the new state, and the use rows to expand so the followed row shows. */
export interface ProjectionSelectionRebaseStepV1<N> {
  readonly state: ProjectionStructureSelectionStateV1<N>;
  readonly expand: readonly string[];
}

/**
 * The rebase request to send now: the one the state waits for (the selection's, or a moved row's
 * chain), unless it is `sent` already. A graph move while it is out restarts the rebase under a
 * new request, which is sent; a refresh that leaves the state waiting for the same request sends
 * nothing.
 */
export function projectionRebaseToSendV1<N>(
  state: ProjectionStructureSelectionStateV1<N>,
  sent: ApplicationProjectionRebaseRequestV1 | null,
): ApplicationProjectionRebaseRequestV1 | null {
  const moved = state.moved?.phase === "following" ? state.moved : undefined;
  const request =
    state.rebase?.request ?? (moved !== undefined && moved.settled === null ? moved.request : null);
  return request === null || request === sent ? null : request;
}

/**
 * Apply the rebase route's `reply` to `sent`. Only the request the state still waits for is
 * applied: a reply after the person selected something else, or after the graph moved again (a new
 * request is out), changes nothing. A rebased chain names the same row at the new basis: its site
 * and each use's site move, its root, heads and definitions stay (a changed head is `break`, which
 * clears). The site's `parent` is not rebased and is left out. The serial and the rendered part
 * stay; the next refresh rechecks the rendered part.
 */
export function settleProjectionSelectionRebaseV1<N>(
  state: ProjectionStructureSelectionStateV1<N>,
  context: ProjectionStructureContextV1<N>,
  sent: ApplicationProjectionRebaseRequestV1,
  reply: ApplicationReply<ApplicationProjectionRebaseReplyV1>,
): ProjectionSelectionRebaseStepV1<N> {
  const rebase = state.rebase;
  if (rebase === null || rebase.request !== sent) return { state, expand: [] };
  const decision = decideSelectionRebaseV1({
    current: context.index.graph.basis,
    chain: sent.addresses,
    sent,
    reply,
  });
  if (decision.kind === "dropped") return { state, expand: [] };
  if (decision.kind === "clear")
    return { state: { ...state, selection: null, rebase: null, cleared: decision }, expand: [] };
  const { row, rendered, serial } = rebase.selection;
  const [site, ...uses] = decision.chain as [AuthoredSiteAddress, ...AuthoredSiteAddress[]];
  const chain = row.chain.map((use, at): ProjectionStructureUseV1 => ({
    ...use,
    site: uses[at]!.ref,
    siteKey: authoredSiteRefKey(uses[at]!.ref),
  }));
  const { parent: _parent, ...head } = row.site;
  const moved: ProjectionStructureRowRefV1 = {
    key: projectionStructureRowKeyV1(row.root, chain, authoredSiteRefKey(site.ref)),
    root: row.root,
    chain,
    site: { ...head, address: site },
  };
  return {
    state: {
      ...state,
      selection: { row: moved, rendered, bases: projectionStructureBasesV1(context), serial },
      rebase: null,
      cleared: null,
    },
    expand: chain.map((use, at) =>
      projectionStructureRowKeyV1(row.root, chain.slice(0, at), use.siteKey),
    ),
  };
}

/** What the view says when following the selection cleared it. */
export function projectionSelectionClearedTextV1(cleared: ProjectionSelectionClearedV1): string {
  switch (cleared.reason) {
    case "break":
      return "The selection cleared: the selected element, or a use on its way, changed what it is in the new revision.";
    case "remove":
      return "The selection cleared: the new revision removed the selected element, or a use on its way.";
    case "missing":
      return "The selection cleared: the new revision holds no element that corresponds to it.";
    case "ambiguous":
      return "The selection cleared: more than one element of the new revision corresponds to it.";
    case "disconnected":
      return "The selection cleared: the revision history between the selection and the new revision cannot be walked.";
    case "unavailable":
      return "The selection cleared: the revision history could not be read now.";
    case "refused":
      return `The selection cleared: ${cleared.diagnostics?.map((item) => `${item.code}: ${item.message}`).join("; ") ?? "the rebase was refused"}`;
    case "unknown":
      return `The selection cleared: ${cleared.message ?? "following it to the new revision failed"}`;
  }
}

/** One outlined rendering: its root nodes, one box each, and its tone. */
export interface ProjectionStructureBoxV1<N> {
  readonly roots: readonly N[];
  readonly tone: "selected" | "secondary";
}

/**
 * The selected row's outline from its join: each placed rendering, the clicked one `selected` and
 * the others `secondary` (all `selected` when no rendering was clicked); a region's roots.
 */
export function projectionStructureOutlineV1<N>(
  selection: ProjectionStructureSelectionV1<N> | null,
  join: ProjectionRowJoinV1<N> | undefined,
): readonly ProjectionStructureBoxV1<N>[] {
  if (selection === null || join === undefined || join.kind === "source-only") return [];
  if (join.kind === "region")
    return join.roots.length === 0 ? [] : [{ roots: join.roots, tone: "selected" }];
  const rendered = selection.rendered;
  if (rendered === null)
    return join.renderings.map((match) => ({ roots: match.roots, tone: "selected" }));
  const boxes: ProjectionStructureBoxV1<N>[] = join.renderings.map((match) => ({
    roots: match.roots,
    tone: sameRoots(match.roots, rendered) ? "selected" : "secondary",
  }));
  // A clicked rendering that cannot be placed per use is still the one clicked.
  if (
    !boxes.some((box) => box.tone === "selected") &&
    join.unplaced.some((match) => sameRoots(match.roots, rendered))
  )
    boxes.push({ roots: rendered, tone: "selected" });
  return boxes;
}

const sameRoots = <N>(left: readonly N[], right: readonly N[]): boolean =>
  left.length === right.length && left.every((node, index) => node === right[index]);

/** The clicked rendering among the row's current matches: the one holding the clicked node. */
function clickedRendering<N>(
  page: Extract<ProjectionStructurePageV1<N>, { kind: "page" }>,
  row: ProjectionStructureRowRefV1,
  node: N,
): readonly N[] | null {
  const matches = projectionRowMatchesV1(page, row);
  const match =
    matches === undefined
      ? undefined
      : [...matches.placed, ...matches.unplaced].find((candidate) =>
          candidate.roots.some((root) => root === node || page.contains(root, node)),
        );
  return match?.roots ?? null;
}

// ---------------------------------------------------------------------------------------------
// Reveal
// ---------------------------------------------------------------------------------------------

/** Ends a reveal step: `stop` null while a read is pending (`reads.needs` names it). */
class Halt {
  constructor(readonly stop: ProjectionRevealStopV1 | null) {}
}

interface Found {
  readonly row: ProjectionStructureRowRefV1;
  readonly expand: readonly string[];
}

const programOf = (
  observation: ProjectionStructureObservationV1<unknown> | undefined,
  basis: ObservationBasisV1,
): { readonly programId?: string } => {
  const programId = observation?.programMount?.(basis)?.programId;
  return programId === undefined ? {} : { programId };
};

/** The element site `ref` in `node`'s read; halts while it is unread. */
function siteIn(
  reads: ProjectionStructureReadsV1,
  node: ApplicationNodeIdV1,
  ref: AuthoredSiteRef,
): ApplicationElementSiteV1 | undefined {
  const read = reads.node(node);
  if (read.phase === "failed") throw new Halt({ reason: "read-failed", message: read.message });
  const held = reads.sites(node);
  if (held === undefined) throw new Halt(null);
  const site = held.bySite.get(authoredSiteRefKey(ref));
  return site !== undefined &&
    projectionContainerKeyV1(site.address.ref.container) === projectionContainerKeyV1(ref.container)
    ? site
    : undefined;
}

/** The definition a use's head expands into, or undefined for a use the reveal passes over (package, dynamic). */
function definitionOf(
  reads: ProjectionStructureReadsV1,
  holder: ApplicationNodeIdV1,
  head: AuthoredElementHead,
): ProjectionStructureDefinitionV1 | undefined {
  const target = projectionUseTargetV1(reads, holder, head);
  if (target === undefined || target.kind === "stopped") return undefined;
  if (target.kind === "definition") return target;
  const member = projectionMemberDefinitionV1(reads, target);
  if (member.kind === "loading") throw new Halt(null);
  if (member.kind === "failed") throw new Halt({ reason: "read-failed", message: member.message });
  return member.kind === "definition" ? member : undefined;
}

/** Whether path `inner` continues path `outer`: it ends with `outer`'s links, at `outer`'s end. */
const continues = (inner: UsePathV1, outer: UsePathV1): boolean => {
  const from = inner.links.length - outer.links.length;
  return (
    inner.end === outer.end &&
    from >= 0 &&
    outer.links.every(
      (link, at) =>
        authoredSiteRefKey(link.site) === authoredSiteRefKey(inner.links[from + at]!.site),
    )
  );
};

/** A root on the clicked element's instance chain and the instances passed before it, innermost first. */
interface ChainRoot {
  readonly root: MountedInstanceV1;
  readonly inside: readonly MountedInstanceV1[];
}

/**
 * The roots on the clicked element's instance chain, innermost first: each route or entry instance
 * from `instance` outward through the `listed` instances' parents. Empty when the page names no
 * instance or does not list it.
 */
function chainRoots(
  listed: ReadonlyMap<RenderedInstanceV1, MountedInstanceV1> | undefined,
  instance: RenderedInstanceV1 | null,
): readonly ChainRoot[] {
  if (instance === null || listed === undefined) return [];
  const roots: ChainRoot[] = [];
  const passed: MountedInstanceV1[] = [];
  for (
    let at = listed.get(instance);
    at !== undefined;
    at = at.parent === null ? undefined : listed.get(at.parent)
  ) {
    if (at.mount === "route" || at.mount === "entry") roots.push({ root: at, inside: [...passed] });
    passed.push(at);
  }
  return roots;
}

/**
 * Whether the clicked element's early `end` is `root`'s own, outside its tree
 * (`docs/specs/projection.md#projection-structure-view`): the root's path ends the same way, and
 * the element's path continues each instance's passed on the way, each of which continues the next
 * one's with a use of its own (its own use, or the use whose output mounted it). An instance whose
 * path has none ended inside the root's tree, as an unproven own use does.
 *
 * A root whose own path is `[]` (a compiled route level) leaves a cut at a use with no instance
 * (a package use, or a component declared inside the root) on no instance path: `<Row s12>` cut
 * leaves Row's `<tr>` the path `[]`, as if Page wrote it. So the outermost use left on the path
 * (else the element) must be written in the root's own body; anything else stops.
 */
function endsOutside(
  uses: UsePathV1,
  occurrence: SourceOccurrenceV1,
  { root, inside }: ChainRoot,
): boolean {
  if (root.uses.end === null) return false;
  if (
    root.uses.links.length === 0 &&
    projectionContainerKeyV1((uses.links.at(-1) ?? occurrence).site.container) !==
      projectionDeclarationKeyV1(root.component.declaration)
  )
    return false;
  let path = uses;
  for (const [at, instance] of [...inside, root].entries()) {
    if (!continues(path, instance.uses)) return false;
    if (at > 0 && path.links.length === instance.uses.links.length) return false;
    path = instance.uses;
  }
  return true;
}

/**
 * The row of `occurrence` in `root`'s tree, walking `outer` (the uses inside that tree, outermost
 * first); undefined when no shown use leads to the occurrence's container.
 */
function walkFrom(
  reads: ProjectionStructureReadsV1,
  root: ApplicationNodeIdV1,
  outer: readonly SourceOccurrenceV1[],
  occurrence: SourceOccurrenceV1,
): Found | undefined {
  const read = reads.node(root);
  if (read.phase === "failed") throw new Halt({ reason: "read-failed", message: read.message });
  const rootRead = reads.sites(root);
  if (rootRead === undefined) throw new Halt(null);
  const target = projectionContainerKeyV1(occurrence.site.container);

  /** Whether entering `definition` is on the way to the occurrence: it is its container, or a later use in it leads there. */
  const leads = (
    definition: ProjectionStructureDefinitionV1,
    rest: readonly SourceOccurrenceV1[],
  ): boolean => {
    const key = projectionDeclarationKeyV1(definition.declaration);
    if (key === target) return true;
    return rest.some((link, at) => {
      if (projectionContainerKeyV1(link.site.container) !== key) return false;
      const site = siteIn(reads, definition.node, link.site);
      const inner =
        site === undefined ? undefined : definitionOf(reads, definition.node, site.head);
      return inner !== undefined && leads(inner, rest.slice(at + 1));
    });
  };

  // Every container the root's read lists is shown under it; an expansion shows only its definition.
  const own = reads.ownOf(root);
  let reach = new Map<string, ApplicationNodeIdV1>(
    [...rootRead.groups.keys()].map((key) => [key, root]),
  );
  if (own !== undefined) reach.set(projectionDeclarationKeyV1(own), root);
  const onChain = new Set(own === undefined ? [] : [projectionDeclarationKeyV1(own)]);
  /** Containers of the levels the walk entered and then left. */
  const left = new Set<string>();
  const chain: ProjectionStructureUseV1[] = [];
  for (const [at, link] of outer.entries()) {
    const container = projectionContainerKeyV1(link.site.container);
    const holder = reach.get(container);
    // Written at a level already left: an earlier use was entered for a later one's sake.
    if (holder === undefined && left.has(container)) throw new Halt({ reason: "ambiguous" });
    // A use written outside what is shown here belongs to a wrapper the path passed through.
    if (holder === undefined) continue;
    const site = siteIn(reads, holder, link.site);
    if (site === undefined) throw new Halt({ reason: "not-found" });
    const definition = definitionOf(reads, holder, site.head);
    if (definition === undefined || !leads(definition, outer.slice(at + 1))) continue;
    const key = projectionDeclarationKeyV1(definition.declaration);
    if (onChain.has(key) || key === container) throw new Halt({ reason: "recursive" });
    onChain.add(key);
    chain.push({
      site: link.site,
      siteKey: authoredSiteRefKey(link.site),
      node: definition.node,
      declaration: definition.declaration,
    });
    for (const shown of reach.keys()) left.add(shown);
    reach = new Map([[key, definition.node]]);
  }
  const holder = reach.get(target);
  if (holder === undefined) {
    if (left.has(target)) throw new Halt({ reason: "ambiguous" });
    return undefined;
  }
  const site = siteIn(reads, holder, occurrence.site);
  if (site === undefined) throw new Halt({ reason: "not-found" });
  const siteKey = authoredSiteRefKey(site.address.ref);
  return {
    row: { key: projectionStructureRowKeyV1(root, chain, siteKey), root, chain, site },
    expand: chain.map((use, at) =>
      projectionStructureRowKeyV1(root, chain.slice(0, at), use.siteKey),
    ),
  };
}

/**
 * The reveal (`docs/specs/projection.md#projection-structure-view`): from the innermost root on the
 * clicked element's instance chain whose tree holds the element, outward root by root. The uses
 * before a root's own path are inside its tree; an early end there stops `path-incomplete`, one on
 * the root's own path does not; any other stop on a root ends the pick. With no shown root on the
 * chain, from the shown root whose read lists the outermost use's container, over the whole path.
 */
function revealRow<N>(
  context: ProjectionStructureContextV1<N>,
  reads: ProjectionStructureReadsV1,
  resolution: ObservationResolutionV1,
  listed: ReadonlyMap<RenderedInstanceV1, MountedInstanceV1> | undefined,
): Found {
  if (resolution.kind === "unavailable")
    throw new Halt({ reason: "unavailable", cause: resolution.reason });
  const { occurrence, uses } = resolution;
  if (occurrence.basis.kind !== "project")
    throw new Halt({ reason: "program", ...programOf(context.observation, occurrence.basis) });
  const release = projectionAgreedReleaseV1(context.index.graph, context.served);
  if (!currentProjectObservationBasisV1(occurrence.basis, release))
    throw new Halt({ reason: "basis-differs" });
  if (occurrence.site.container.kind === "module") throw new Halt({ reason: "module-scope" });
  for (const link of uses.links) {
    if (link.basis.kind !== "project")
      throw new Halt({ reason: "program-use", ...programOf(context.observation, link.basis) });
    if (!currentProjectObservationBasisV1(link.basis, release))
      throw new Halt({ reason: "basis-differs" });
  }
  const { end } = uses;

  let walked = false;
  for (const chained of chainRoots(listed, resolution.instance)) {
    const { root } = chained;
    if (end !== null && !endsOutside(uses, occurrence, chained))
      throw new Halt({ reason: "path-incomplete", end });
    if (!continues(uses, root.uses)) continue;
    const node = reads.nodeOf(root.component.declaration);
    if (node === undefined || !context.roots.includes(node)) continue;
    const inside = uses.links.slice(0, uses.links.length - root.uses.links.length);
    const found = walkFrom(reads, node, inside.reverse(), occurrence);
    if (found !== undefined) return found;
    walked = true;
  }
  if (walked) throw new Halt({ reason: "outside-tree" });

  if (end !== null) throw new Halt({ reason: "path-incomplete", end });
  const outer = [...uses.links].reverse();
  const first = projectionContainerKeyV1((outer[0] ?? occurrence).site.container);
  let failed: string | undefined;
  for (const node of context.roots) {
    const read = reads.node(node);
    if (read.phase === "failed") {
      failed ??= read.message;
      continue;
    }
    const held = reads.sites(node);
    if (held === undefined) throw new Halt(null);
    const own = reads.ownOf(node);
    if (
      held.groups.has(first) ||
      (own !== undefined && projectionDeclarationKeyV1(own) === first)
    ) {
      const found = walkFrom(reads, node, outer, occurrence);
      if (found === undefined) throw new Halt({ reason: "outside-tree" });
      return found;
    }
  }
  throw new Halt(
    failed === undefined ? { reason: "outside-tree" } : { reason: "read-failed", message: failed },
  );
}

/** What the view says when a reveal selected nothing. */
export function projectionRevealStopTextV1(stop: ProjectionRevealStopV1): string {
  switch (stop.reason) {
    case "unavailable":
      return stop.cause === "provisional"
        ? "The clicked element is an unsaved preview, so it is not selected; the selection stays."
        : `The clicked element's source is not known (${stop.cause}).`;
    case "program":
      return stop.programId === undefined
        ? "The clicked element belongs to a program, which the structure does not show."
        : `The clicked element belongs to program ${stop.programId}, which the structure does not show.`;
    case "program-use":
      return stop.programId === undefined
        ? "The clicked element is placed by a program's component, which the structure does not show."
        : `The clicked element is placed by a component of program ${stop.programId}, which the structure does not show.`;
    case "basis-differs":
      return "The page runs another revision than the one shown here, so the clicked element cannot be matched to its row.";
    case "module-scope":
      return "The clicked element is written outside any declaration, so no row holds it.";
    case "path-incomplete":
      return `Which use placed the clicked element is not known (${stop.end}).`;
    case "outside-tree":
      return "The clicked element renders outside the components the structure shows.";
    case "recursive":
      return "The clicked element is inside a recursive component, so which expansion holds it is not known.";
    case "ambiguous":
      return "Two uses of one component on the clicked element's path could have placed it, so which one did is not known.";
    case "not-found":
      return "The clicked element's row is not in the structure read from source.";
    case "read-failed":
      return `A read the structure needs failed: ${stop.message}`;
    case "basis-changed":
      return "The page or the graph changed before the clicked element was found; click it again.";
  }
}
