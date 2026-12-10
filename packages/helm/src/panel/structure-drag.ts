/**
 * The Structure view's drag (§7.5 of the visual editor plan): where a pointer over the page or the
 * tree would drop the selected element, whether the executor accepts that move, and what a release
 * saves. DOM-free: hit testing reads an injected `elementsFromPoint` list and resolver, planning is
 * the move planner bound by the caller, and a check is a request the caller sends and answers with
 * its reply. The caller draws the indicator and sends the drop through the inspector session's
 * `move`, the keyboard's path, so a drop writes exactly the entry the keyboard writes.
 *
 * Problem: the person drags a `footer` over the page. Every `pointermove` lands on some element,
 * and each candidate place needs an executor run (D17) before the release may save. Sent per move,
 * a drag across ten rows sends hundreds of checks, and a reply that arrives after the pointer moved
 * on would mark the new place as checked. So a verdict is bound to the move it checked and the
 * basis it was checked at, one check is out at a time, and a newer candidate waits in its place.
 *
 * - **Position.** The pointer against the hovered box, top to bottom: the outer quarter `before` or
 *   `after`, the middle half inside, `first` above the centre and `last` below it. Vertical only:
 *   the page indicator draws an insertion line across a box's top or bottom edge, block flow and
 *   the tree stack vertically, and a horizontal position the line cannot show would drop somewhere
 *   the person did not see.
 * - **Hit.** The first element of the `elementsFromPoint` list the observation resolves; an
 *   unresolved one (foreign DOM) is passed over for the element under it. An element inside Helm or
 *   chat (`PICK_EXCLUDED_ROOTS`) ends the search with no hit: Helm's panel covers the page there,
 *   so what lies under it is not what the person sees. The resolved element maps to its tree row or
 *   to none: an element of no displayed row is not a destination, and its ancestors are not tried
 *   in its place. Tree drags take the row under the pointer and its box directly.
 * - **Start.** Past a 4px move of the press. Only with the inspector unblocked (no pending, unknown or confirming write, no agent
 *   lock, the source's facts read; `StructureInspectorSession.blocked`), from the selected row.
 * - **Candidates.** Each candidate (destination row and its address, position) is planned as the
 *   `to` intent; the session reads the facts a `checking` plan waits for, and its next change
 *   (`context`) plans the candidate again. A `move` plan is checked.
 * - **Verdicts** are kept per drag by the planned `jsx.move` entry, which names the source, the
 *   destination and position, and the consent (`scope: "all"` under a covering move mode). A change
 *   of basis, tree graph, owner (the selection's serial) or block clears them; a reply sent before
 *   the change is ignored. A new tree graph also drops the hovered candidate: its row is of the old
 *   build. A reply for a candidate the pointer has left is kept for that entry only: returning
 *   there sends nothing again. A stale-basis refusal (KST_SOURCE_TARGET_STALE) or an unanswered check is shown for
 *   the hovered candidate only and not kept: the step asks for the graph to be read again on a
 *   stale one, and the candidate is checked again once the pointer returns or the basis moves.
 * - **Drop.** A release plans the candidate afresh; it sends only when that entry has an `ok`
 *   verdict at the current basis and owner, unblocked. Anything else saves nothing and says why. A
 *   cancel (Esc, `pointercancel`, lost capture, the picker stopped) saves nothing. The session
 *   writes a sent drop only when the intent still plans to the checked entry at the checked basis
 *   (`structureDragSendableV1`); the basis is the facts reply's, which its `move` writes at.
 * - **Notice.** Why a drag saved nothing stays until the person does something else
 *   (`structureDragNoticeShownV1`): another selection, a later revision of the tree's graph, a
 *   gesture, or the next drag.
 */
import {
  authoredSiteRefKey,
  formatAuthoredSiteHandle,
  type ObservationResolutionV1,
} from "@karst/atlas";
import { PICK_EXCLUDED_ROOTS, type ElementPickerDragCancel } from "@karst/chat/element-picker";
import type { PageHighlightTone } from "@karst/chat/page-highlight";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";

import type {
  ApplicationProjectionCheckReplyV1,
  ApplicationProjectionCheckRequestV1,
  ApplicationProjectionDiagnosticV1,
} from "../projection-protocol";
import { applicationDiagnosticsText, type ApplicationReply } from "./application-channel";
import { PROJECTION_STALE_CODE } from "./projection-model";
import type { ProjectionStructureRowV1 } from "./projection-structure";
import type { ProjectionRowJoinV1 } from "./projection-structure-page";
import {
  STRUCTURE_INSPECTOR_BLOCK_TEXT,
  type StructureFactsV1,
  type StructureInspectorBlockV1,
} from "./structure-inspector-session";
import {
  structureMoveRefusalTextV1,
  type StructureMoveIntentV1,
  type StructureMoveOperationV1,
  type StructureMovePlanV1,
} from "./structure-move-plan";
import type { StructurePaletteJsxPositionV1 } from "./structure-palette";

// ---------------------------------------------------------------------------------------------
// Position and hit

/** The vertical extent of a hovered box (a `DOMRect` or a tree row's). */
export interface StructureDragBoxV1 {
  readonly top: number;
  readonly height: number;
}

/**
 * Where `y` drops against `box`: `before` in the top quarter, `after` in the bottom quarter, else
 * inside, `first` above the centre and `last` from it down. A point above or below the box is
 * `before` or `after`; an empty box has no inside.
 */
export function structureDropPositionV1(
  y: number,
  box: StructureDragBoxV1,
): StructurePaletteJsxPositionV1 {
  const at = y - box.top;
  if (box.height <= 0) return at < 0 ? "before" : "after";
  const quarter = box.height / 4;
  if (at < quarter) return "before";
  if (at >= box.height - quarter) return "after";
  return at < box.height / 2 ? "first" : "last";
}

/** How far a tree press moves before it is a drag, in CSS pixels (the picker's own threshold too). */
const STRUCTURE_DRAG_THRESHOLD_PX = 4;

/** Whether a press moved by (`dx`, `dy`) is past the threshold. */
export const structureDragPastThresholdV1 = (dx: number, dy: number): boolean =>
  dx * dx + dy * dy > STRUCTURE_DRAG_THRESHOLD_PX * STRUCTURE_DRAG_THRESHOLD_PX;

/** What hit testing reads of a page element: a DOM `Element` is one. */
export interface StructureDragElementV1 {
  closest(selectors: string): unknown;
}

export type StructureDragExactV1 = Extract<ObservationResolutionV1, { readonly kind: "exact" }>;

/**
 * The hit under the pointer: the row of the first resolved element and that element (the box the
 * position is taken against). `none`: no element resolves (`unresolved`), the one that does maps
 * to no row of the tree (`no-row`), or Helm or chat covers the point (`excluded`).
 */
export type StructureDragHitV1<E> =
  | { readonly kind: "row"; readonly row: string; readonly element: E }
  | { readonly kind: "none"; readonly reason: "unresolved" | "no-row" | "excluded" };

export interface StructureDragHitInputV1<E> {
  /** `document.elementsFromPoint(x, y)`: topmost first. */
  readonly elements: readonly E[];
  /** `observation.resolve`. */
  readonly resolve: (element: E) => ObservationResolutionV1;
  /** Whether a resolved element may be a destination (`pickableElement`, given the resolution). Default: any. */
  readonly admit?: (element: E, resolution: StructureDragExactV1) => boolean;
  /** The tree row a resolved element renders (`structureDragRowOfV1`), or undefined. */
  readonly rowOf: (element: E, resolution: StructureDragExactV1) => string | undefined;
}

/** The row under the pointer; see the module comment. */
export function structureDragHitV1<E extends StructureDragElementV1>(
  input: StructureDragHitInputV1<E>,
): StructureDragHitV1<E> {
  for (const element of input.elements) {
    if (element.closest(PICK_EXCLUDED_ROOTS) !== null) return { kind: "none", reason: "excluded" };
    const resolution = input.resolve(element);
    if (resolution.kind !== "exact") continue;
    if (input.admit !== undefined && !input.admit(element, resolution)) continue;
    const row = input.rowOf(element, resolution);
    return row === undefined ? { kind: "none", reason: "no-row" } : { kind: "row", row, element };
  }
  return { kind: "none", reason: "unresolved" };
}

/**
 * Rows by the nodes they render, from one batch's join (`joinProjectionStructureV1`): a node that
 * roots a current rendering on a row's chain maps to that row. A node rooting several rows' renderings
 * (a component use and the root it returns, shown in its expansion) maps to the row of the node's
 * own site, else to the first. Renderings that cannot be placed on a chain map to no row. Build it
 * once per join; each hit is then one lookup.
 */
export function structureDragRowOfV1<N>(
  join: ReadonlyMap<string, ProjectionRowJoinV1<N>>,
  rows: ReadonlyMap<string, ProjectionStructureRowV1>,
): (node: N, resolution: StructureDragExactV1) => string | undefined {
  const byNode = new Map<N, string[]>();
  for (const [key, row] of join) {
    if (row.kind !== "occurrence") continue;
    for (const match of row.renderings)
      for (const node of match.roots) {
        const held = byNode.get(node);
        if (held === undefined) byNode.set(node, [key]);
        else if (!held.includes(key)) held.push(key);
      }
  }
  return (node, resolution) => {
    const held = byNode.get(node);
    if (held === undefined) return undefined;
    const site = authoredSiteRefKey(resolution.occurrence.site);
    return held.find((key) => rows.get(key)?.siteKey === site) ?? held[0];
  };
}

/**
 * The root node of the selected row's rendering a press on `pressed` drags (D20), or undefined: a
 * press on a root or anything inside one, as the person sees the element. The selected rendering
 * (`rendered`, the one clicked on the canvas) when there is one; otherwise any rendering of the row
 * placed on its chain. `contains(outer, inner)`: `inner` is a strict descendant of `outer`.
 */
export function structureDragPressedRootV1<N>(input: {
  readonly pressed: N;
  readonly rendered: readonly N[] | null;
  readonly join: ProjectionRowJoinV1<N> | undefined;
  readonly contains: (outer: N, inner: N) => boolean;
}): N | undefined {
  const { pressed, contains } = input;
  const holds = (root: N): boolean => root === pressed || contains(root, pressed);
  if (input.rendered !== null) return input.rendered.find(holds);
  if (input.join?.kind !== "occurrence") return undefined;
  for (const match of input.join.renderings) {
    const root = match.roots.find(holds);
    if (root !== undefined) return root;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Session

/** What the inspector session says now; the drag reads it at start and on every change. */
export interface StructureDragContextV1 {
  /** `StructureInspectorSession.blocked()`. */
  readonly blocked: StructureInspectorBlockV1 | null;
  /** The selection's serial (`target().serial`); null without a selection. */
  readonly owner: number | null;
  /** The basis a move would be written at (the selected element's facts reply); null while unread. */
  readonly basis: SourceTargetBasisV1 | null;
  /**
   * The tree's graph basis key (`StructureMoveTreeV1.graph`), which its rows' addresses are of. A
   * tree older than `basis` plans addresses of another roster, which the check and the write refuse
   * KST_SOURCE_TARGET_STALE (the service resolves an address only in its own roster), so nothing is saved.
   */
  readonly graph: string | null;
}

/** A place under the pointer: the `to` intent's destination and position. */
export interface StructureDragCandidateV1 {
  readonly destination: ProjectionStructureRowV1;
  readonly position: StructurePaletteJsxPositionV1;
}

export type StructureDragIntentV1 = Extract<StructureMoveIntentV1, { readonly kind: "to" }>;

/** The selected element's plan for a `to` intent (`StructureInspectorSession.movePlan`); null while it has none. */
type StructureDragPlannerV1 = (intent: StructureDragIntentV1) => StructureMovePlanV1 | null;

/** What a check said about one entry at one basis. `failed`: the route did not answer it. */
type StructureDragVerdictV1 =
  | { readonly kind: "ok" }
  | { readonly kind: "refused"; readonly diagnostics: readonly ApplicationProjectionDiagnosticV1[] }
  | { readonly kind: "failed"; readonly message: string };

/**
 * The hovered candidate's state. `blocked`: the inspector is blocked, or has no plan; `left`: the
 * selection the drag started from is gone; `needs-mode`: offered only under a move mode the person
 * confirms through "Move to…"; `checking`: facts or the check are out.
 */
type StructureDragStatusV1 =
  | "ok"
  | "checking"
  | "refused"
  | "failed"
  | "not-offered"
  | "needs-mode"
  | "blocked"
  | "left";

/**
 * What to draw for the hovered candidate: on `row`'s box (its hit element on the page), an
 * insertion line `before` or `after` it, or a box for inside, in the `target` tone when a release
 * saves and `candidate` otherwise, with `label` saying where or why not.
 */
export interface StructureDragIndicatorV1 {
  readonly row: string;
  readonly position: StructurePaletteJsxPositionV1;
  readonly line?: "before" | "after";
  readonly tone: Extract<PageHighlightTone, "target" | "candidate">;
  readonly status: StructureDragStatusV1;
  readonly label: string;
}

/** What one call asks the caller to do: send `check` and pass its reply back with it; read the graph again when `stale`. */
export interface StructureDragStepV1 {
  readonly check: ApplicationProjectionCheckRequestV1 | null;
  /** A check was refused for a basis the service has moved past (KST_SOURCE_TARGET_STALE). */
  readonly stale: boolean;
}

/** Why a release saved nothing: the hovered candidate's status, `nothing` under the pointer, or the drag already ended. */
type StructureDragWhyV1 = Exclude<StructureDragStatusV1, "ok"> | "nothing" | "ended";

/** How the drag ended. `send`: hand `intent` to `StructureInspectorSession.move`, which writes `operation`. */
export type StructureDragEndV1 =
  | {
      readonly kind: "send";
      readonly intent: StructureDragIntentV1;
      readonly operation: StructureMoveOperationV1;
      /** The basis the entry was checked at: the write must go out at it. */
      readonly basis: SourceTargetBasisV1;
    }
  | { readonly kind: "nothing-saved"; readonly why: StructureDragWhyV1; readonly text: string }
  | { readonly kind: "cancelled"; readonly reason: ElementPickerDragCancel };

/**
 * Per-drag counters for the measurement receipt: `candidates`, distinct candidates planned as a
 * move; `checks`, check requests sent. Facts reads are the session's (element requests).
 */
interface StructureDragCountsV1 {
  readonly candidates: number;
  readonly checks: number;
}

export interface StructureDragV1 {
  /** The dragged row's key. */
  readonly source: string;
  /** The candidate under the pointer, or null; the same candidate again does nothing. */
  hover(candidate: StructureDragCandidateV1 | null): StructureDragStepV1;
  /**
   * The session changed (a facts read, the tree, a move mode, the basis, owner or block): the
   * hovered candidate is planned again. A new basis, graph, owner or block clears the verdicts; a
   * new graph drops the candidate.
   */
  context(next: StructureDragContextV1): StructureDragStepV1;
  /** The reply to a `check` this drag asked for, passed with that same request object. */
  reply(
    request: ApplicationProjectionCheckRequestV1,
    reply: ApplicationReply<ApplicationProjectionCheckReplyV1>,
  ): StructureDragStepV1;
  indicator(): StructureDragIndicatorV1 | null;
  /** The pointer was released; ends the drag. */
  drop(): StructureDragEndV1;
  /** The drag was cancelled; ends it and saves nothing. */
  cancel(reason: ElementPickerDragCancel): StructureDragEndV1;
  counts(): StructureDragCountsV1;
}

export type StructureDragStartV1 =
  | { readonly kind: "started"; readonly drag: StructureDragV1 }
  | { readonly kind: "refused"; readonly reason: StructureInspectorBlockV1 | "not-selected" };

export interface StructureDragStartInputV1 {
  /** The pressed row: the selected row, or the selected element's row on the page. */
  readonly source: ProjectionStructureRowV1;
  /** The selected row's key now. */
  readonly selected: string | null;
  readonly context: StructureDragContextV1;
  readonly plan: StructureDragPlannerV1;
}

/** Where a release over `destination` puts the element: `Before <div>`, `Inside <div>, first`. */
const placeText = (
  destination: ProjectionStructureRowV1,
  position: StructurePaletteJsxPositionV1,
) =>
  position === "before" || position === "after"
    ? `${position === "before" ? "Before" : "After"} <${destination.label.text}>`
    : `Inside <${destination.label.text}>, ${position}`;

const STRUCTURE_DRAG_TEXT = Object.freeze({
  checking: "Checking this place…",
  "needs-mode":
    "It would render more than once there; confirm both definitions through Move to… first.",
  blocked: "Editing waits until the last change settles or the agent's turn ends.",
  left: "The selection changed.",
  nothing: "Not over an element of the structure.",
  ended: "The drag has ended.",
  cancelled: "The drag was cancelled.",
  changed: "The move changed after it was checked; drag it again.",
});

/**
 * The drag's context from the inspector session's state: the move's write basis is the selected
 * element's facts reply's (`StructureInspectorSession.move` writes at it), so a check at this
 * basis checks what the drop writes.
 */
export function structureDragContextOfV1(input: {
  readonly blocked: StructureInspectorBlockV1 | null;
  readonly owner: number | null;
  readonly facts: StructureFactsV1;
  readonly graph: string | null;
}): StructureDragContextV1 {
  return {
    blocked: input.blocked,
    owner: input.owner,
    basis: input.facts.phase === "ready" ? input.facts.reply.basis : null,
    graph: input.graph,
  };
}

/**
 * Whether a drop's checked entry may be written now: the session plans the same intent afresh to
 * the same entry, and would write it at the basis it was checked at.
 */
export function structureDragSendableV1(
  checked: Pick<Extract<StructureDragEndV1, { kind: "send" }>, "operation" | "basis">,
  fresh: { readonly plan: StructureMovePlanV1 | null; readonly basis: SourceTargetBasisV1 },
): boolean {
  return (
    fresh.plan?.kind === "move" &&
    entryKeyOf(fresh.plan.operation) === entryKeyOf(checked.operation) &&
    basisKeyOf(fresh.basis) === basisKeyOf(checked.basis)
  );
}

/** What the person is told after a drag: why nothing was saved, or null when the move went out (its gesture speaks). */
export function structureDragNoticeV1(
  end: StructureDragEndV1,
  sent?: "sent" | "changed" | "blocked",
): string | null {
  if (end.kind === "nothing-saved") return end.text;
  if (end.kind === "cancelled") return `Nothing was saved. ${STRUCTURE_DRAG_TEXT.cancelled}`;
  if (sent === "sent") return null;
  return `Nothing was saved. ${sent === "blocked" ? STRUCTURE_DRAG_TEXT.blocked : STRUCTURE_DRAG_TEXT.changed}`;
}

/**
 * What a drag notice stays bound to: the selection's serial and the tree's graph
 * (`StructureDragContextV1`), and the inspector's current gesture by `requestId` (null when idle).
 */
export interface StructureDragNoticeStampV1 {
  readonly owner: number | null;
  readonly graph: string | null;
  readonly gesture: string | null;
}

/** A drag notice and the stamp it was set at. */
export interface StructureDragNoticeV1 {
  readonly text: string;
  readonly at: StructureDragNoticeStampV1;
  /** Why a drag could not start, not how one ended. */
  readonly start?: true;
  /** Such a notice bound to the graph its blocking save left (`structureDragNoticeSettledV1`). */
  readonly settled?: true;
}

/** Why a drag could not start; what blocks it for a moment is over when the person reads it. */
export function structureDragStartRefusedTextV1(reason: StructureInspectorBlockV1): string {
  if (reason === "pending" || reason === "following")
    return "Not dragged: the last change was still being saved. Drag again.";
  if (reason === "facts") return "Not dragged: the element was still being read. Drag again.";
  return STRUCTURE_INSPECTOR_BLOCK_TEXT[reason];
}

/**
 * The drag notice while the person has done nothing else: it goes when the selection changes, the
 * tree's graph moves (a later save, an Undo, an agent's edit) or a gesture starts. A refused start's
 * stays while the write that blocked it ends, moves the graph or clears the selection, until
 * `structureDragNoticeSettledV1` binds it to the graph that write left.
 */
export function structureDragNoticeShownV1(
  notice: StructureDragNoticeV1 | null,
  now: StructureDragNoticeStampV1,
): string | null {
  if (notice === null) return null;
  const { at, start, settled } = notice;
  // A refused start's blocking save ends its gesture and may clear the selection, which ends a
  // `done` gesture idle.
  const same = <T>(then: T, value: T, settles: boolean): boolean =>
    then === value || (settles && value === null);
  return same(at.owner, now.owner, start === true || settled === true) &&
    (start === true || at.graph === now.graph) &&
    same(at.gesture, now.gesture, start === true || settled === true)
    ? notice.text
    : null;
}

/**
 * A refused start's notice once the inspector is free again on a graph its blocking save moved:
 * an ordinary notice bound to that graph, which the person's next change clears. Else unchanged.
 */
export function structureDragNoticeSettledV1(
  notice: StructureDragNoticeV1 | null,
  now: StructureDragNoticeStampV1,
  blocked: StructureInspectorBlockV1 | null,
): StructureDragNoticeV1 | null {
  if (notice?.start !== true || now.graph === notice.at.graph) return notice;
  if (blocked !== null && blocked !== "none") return notice;
  return { text: notice.text, at: now, settled: true };
}

const NO_STEP: StructureDragStepV1 = Object.freeze({ check: null, stale: false });

/** Start a drag of `source`: refused unless it is the selected row and the inspector is unblocked. */
export function startStructureDragV1(input: StructureDragStartInputV1): StructureDragStartV1 {
  const { source, context } = input;
  if (context.blocked !== null) return { kind: "refused", reason: context.blocked };
  if (input.selected !== source.key || context.owner === null || context.basis === null)
    return { kind: "refused", reason: "not-selected" };
  return { kind: "started", drag: createDrag(source.key, context, input.plan) };
}

/** A check's reply as a verdict; an `ok` for another basis than the request's is no verdict on it. */
function verdictOf(
  request: ApplicationProjectionCheckRequestV1,
  reply: ApplicationReply<ApplicationProjectionCheckReplyV1>,
): StructureDragVerdictV1 {
  switch (reply.kind) {
    case "served":
      return basisKeyOf(reply.value.basis) === basisKeyOf(request.basis)
        ? { kind: "ok" }
        : { kind: "failed", message: "The check answered for another revision." };
    case "refused":
      return { kind: "refused", diagnostics: reply.diagnostics };
    case "unknown":
      return { kind: "failed", message: reply.message };
    case "unavailable":
      return { kind: "failed", message: "The projection service is not available." };
  }
}

const basisKeyOf = (basis: SourceTargetBasisV1 | null): string | null =>
  basis === null ? null : JSON.stringify(basis);
/** A candidate by its row key and address (roster included: a key can name another element after a renumber). */
const candidateKeyOf = (candidate: StructureDragCandidateV1): string =>
  JSON.stringify([
    candidate.destination.key,
    formatAuthoredSiteHandle(candidate.destination.site.address),
    candidate.position,
  ]);
const entryKeyOf = (operation: StructureMoveOperationV1): string => JSON.stringify(operation);

function createDrag(
  source: string,
  start: StructureDragContextV1,
  planner: StructureDragPlannerV1,
): StructureDragV1 {
  const owner = start.owner!;
  let context = start;
  let basisKey = basisKeyOf(start.basis);
  /** Unkept verdicts (a stale refusal, an unanswered check), shown while the candidate stays hovered. */
  let transient = new Map<string, StructureDragVerdictV1>();
  /** Moves when verdicts are cleared; a check sent under another epoch is answered for nothing. */
  let epoch = 0;
  let ended = false;
  let candidate: StructureDragCandidateV1 | null = null;
  let candidateKey: string | null = null;
  let plan: StructureMovePlanV1 | null = null;
  let verdicts = new Map<string, StructureDragVerdictV1>();
  let inflight: {
    readonly request: ApplicationProjectionCheckRequestV1;
    readonly key: string;
    readonly epoch: number;
  } | null = null;
  let queued: {
    readonly request: ApplicationProjectionCheckRequestV1;
    readonly key: string;
  } | null = null;
  const offered = new Set<string>();
  let checks = 0;

  /** Why the drag plans nothing now, or null. */
  const held = (): "blocked" | "left" | null =>
    context.owner !== owner
      ? "left"
      : context.blocked !== null || context.basis === null
        ? "blocked"
        : null;

  const send = (request: ApplicationProjectionCheckRequestV1, key: string): StructureDragStepV1 => {
    inflight = { request, key, epoch };
    queued = null;
    checks += 1;
    return { check: request, stale: false };
  };

  /** Plan the hovered candidate, and ask for what its plan waits for. */
  const replan = (): StructureDragStepV1 => {
    plan = null;
    queued = null;
    if (ended || candidate === null || held() !== null) return NO_STEP;
    plan = planner({
      kind: "to",
      destination: candidate.destination,
      position: candidate.position,
    });
    if (plan === null || plan.kind !== "move") return NO_STEP;
    offered.add(candidateKey!);
    const key = entryKeyOf(plan.operation);
    if (
      verdicts.has(key) ||
      transient.has(key) ||
      (inflight?.key === key && inflight.epoch === epoch)
    )
      return NO_STEP;
    const request: ApplicationProjectionCheckRequestV1 = {
      basis: context.basis!,
      operation: plan.operation,
    };
    if (inflight !== null) {
      queued = { request, key };
      return NO_STEP;
    }
    return send(request, key);
  };

  const status = (): { readonly status: StructureDragStatusV1; readonly label: string } => {
    const why = held();
    if (why !== null) return { status: why, label: STRUCTURE_DRAG_TEXT[why] };
    if (plan === null) return { status: "blocked", label: STRUCTURE_DRAG_TEXT.blocked };
    switch (plan.kind) {
      case "checking":
        return { status: "checking", label: STRUCTURE_DRAG_TEXT.checking };
      case "needs-mode":
        return { status: "needs-mode", label: STRUCTURE_DRAG_TEXT["needs-mode"] };
      case "not-offered":
        return { status: "not-offered", label: structureMoveRefusalTextV1(plan) };
      case "move": {
        const key = entryKeyOf(plan.operation);
        const verdict = verdicts.get(key) ?? transient.get(key);
        if (verdict === undefined)
          return { status: "checking", label: STRUCTURE_DRAG_TEXT.checking };
        if (verdict.kind === "refused")
          return {
            status: "refused",
            label: `Not here: ${applicationDiagnosticsText(verdict.diagnostics)}`,
          };
        if (verdict.kind === "failed")
          return { status: "failed", label: `Could not check this place: ${verdict.message}` };
        return { status: "ok", label: placeText(candidate!.destination, candidate!.position) };
      }
    }
  };

  const end = (why: StructureDragWhyV1, text: string): StructureDragEndV1 => {
    ended = true;
    return { kind: "nothing-saved", why, text: `Nothing was saved. ${text}` };
  };

  return {
    source,
    hover(next) {
      if (ended) return NO_STEP;
      const key = next === null ? null : candidateKeyOf(next);
      if (key === candidateKey) return NO_STEP;
      candidate = next;
      candidateKey = key;
      transient = new Map();
      return replan();
    },
    context(next) {
      if (ended) return NO_STEP;
      const nextKey = basisKeyOf(next.basis);
      const rebuilt = next.graph !== context.graph;
      const changed =
        rebuilt ||
        nextKey !== basisKey ||
        next.owner !== context.owner ||
        next.blocked !== context.blocked;
      context = next;
      basisKey = nextKey;
      if (changed) {
        epoch += 1;
        verdicts = new Map();
        transient = new Map();
      }
      // The hovered row is of the old build: the next pointer move names one of the new tree.
      if (rebuilt) {
        candidate = null;
        candidateKey = null;
      }
      return replan();
    },
    reply(request, reply) {
      if (ended || inflight === null || inflight.request !== request) return NO_STEP;
      const answered = inflight;
      inflight = null;
      const verdict = verdictOf(request, reply);
      const stale =
        verdict.kind === "refused" &&
        verdict.diagnostics.some((item) => item.code === PROJECTION_STALE_CODE);
      // A reply sent before the basis, graph, owner or block changed answers nothing now.
      if (answered.epoch === epoch)
        (stale || verdict.kind === "failed" ? transient : verdicts).set(answered.key, verdict);
      // The candidate hovered since waits as `queued`, whichever epoch the reply was for.
      const waiting = queued;
      queued = null;
      const next =
        waiting !== null && !verdicts.has(waiting.key) && !transient.has(waiting.key)
          ? send(waiting.request, waiting.key)
          : NO_STEP;
      return stale ? { ...next, stale: true } : next;
    },
    indicator() {
      if (ended || candidate === null) return null;
      const { position } = candidate;
      const shown = status();
      return {
        row: candidate.destination.key,
        position,
        ...(position === "before" || position === "after" ? { line: position } : {}),
        tone: shown.status === "ok" ? "target" : "candidate",
        ...shown,
      };
    },
    drop() {
      if (ended) return { kind: "nothing-saved", why: "ended", text: STRUCTURE_DRAG_TEXT.ended };
      if (candidate === null) return end("nothing", STRUCTURE_DRAG_TEXT.nothing);
      // The entry is planned afresh and must be the one checked.
      if (held() === null)
        plan = planner({
          kind: "to",
          destination: candidate.destination,
          position: candidate.position,
        });
      const shown = status();
      if (shown.status !== "ok" || plan?.kind !== "move")
        return end(shown.status === "ok" ? "blocked" : shown.status, shown.label);
      ended = true;
      return {
        kind: "send",
        intent: { kind: "to", destination: candidate.destination, position: candidate.position },
        operation: plan.operation,
        basis: context.basis!,
      };
    },
    cancel(reason) {
      ended = true;
      return { kind: "cancelled", reason };
    },
    counts: () => ({ candidates: offered.size, checks }),
  };
}
