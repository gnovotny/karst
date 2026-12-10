/**
 * The Structure view's inspector session: the selected element's facts, definition mode and its
 * label, the owning instances' reads, the person's drafts, and the gesture machine
 * (`structure-gesture.ts`) bound to the projection routes, the agent-turn lock and session storage.
 * DOM-free, so the gesture rules run on a fake channel; `structure-inspector-view.tsx` draws it.
 *
 * - **Target.** The Structure selection (`ProjectionStructureActions.target`): its serial owns
 *   gestures and drafts; its address is null while it follows a save (D13). A new serial drops the
 *   drafts and a settled gesture of the old one, and ends definition mode outside its definition.
 * - **Facts** are read per address, graph basis and re-read request. A KST_SOURCE_TARGET_STALE refusal (an address
 *   of an older roster) reads the graph again, which rebases the selection and so reads them anew.
 * - **Controls** are open only with facts in hand, no unsettled gesture and no agent turn holding
 *   the writer (`agentEditing`, D15). A write that races the turn shows the route's KST_HELM_EDIT_DURING_AGENT_TURN.
 * - **Saves.** A saved gesture has the store read the graph again, and the selection follows; an
 *   unchanged one re-reads the facts; a stale one reads the graph again and keeps the input; an
 *   unknown one is sent again, same body and `requestId`, after a growing delay.
 * - **Reload.** An unsettled gesture is kept in session storage whenever it changes; a new session
 *   finding one sends it again and shows its outcome as a notice (a confirming one is a notice
 *   that it may have saved, and the graph is read again).
 * - **Palette reads.** `readEpoch` moves when a catalog read made earlier may be of an older basis:
 *   the facts came back under another basis, or a write was refused stale. The palette reads its
 *   item again then, so a submit never carries a basis the service has moved past. `paletteSaves`
 *   counts this selection's saved palette inserts; the palette closes the form that saved.
 * - **Instances.** An owning instance is read, then its template under the recorded fills, so the
 *   slot form lists every slot of the template (`structure-instance-slots.ts`). A template with a
 *   child-list slot also reads the catalog list, which states what each candidate child requires.
 * - **Moves** (§7.4). The four keyboard moves and "Move to…"'s positions are planned over the
 *   Structure tree (`setTree`) by `structure-move-plan.ts`. The facts of rows a plan waits for are
 *   read through `application/element` when they become candidates, and kept while the tree's
 *   graph basis holds. "Move to…" takes the next tree row clicked as the destination, then offers
 *   the positions; Esc cancels, and it ends after one destination. A move's definition mode (D21)
 *   is apart from the element's: it covers one ordered pair of definitions and is kept while the
 *   selection stays in either. A move is one gesture; while it is out the selection is held from
 *   the automatic rebase, and a saved reply naming `moved` has the selection follow the moved
 *   element (`watchMoves`, D19). A move saved through `confirm_operation` (misfits or renames)
 *   has no `moved` in its reply, so the automatic rebase follows it, which clears the selection
 *   for a move to another parent. A graph basis change of the tree ends "Move to…": a chosen
 *   row's key may name another element there.
 * - **Drag** (§7.5, `structure-drag.ts`). `dragContext` is what a drag binds its verdicts to; the
 *   basis is the facts reply's, the one `move` writes at. The hovered candidate (`hoverMove`) is
 *   one more move candidate, so its rows' facts are read on hover. `dropMove` writes a drop only
 *   when the intent plans afresh to the checked entry at the checked basis.
 * - **Local previews** (§9.7, `structure-local-preview.ts`). A literal field's input opens a
 *   candidate on the page's local preview port when the facts offer its slot and the page and the
 *   gesture are eligible, and sends each value; its commit commits the candidate before the write,
 *   and the write's reply is the port's `outcome` (a `saved` one once history status serves the
 *   saved revision). A new selection or an agent turn ends the open candidate.
 *
 * State lives in plain fields with one version signal, as the store does.
 */
import {
  formatAuthoredSiteHandle,
  type AuthoredSiteAddress,
  type AuthoredSiteRef,
} from "@karst/atlas";
import {
  installedLocalPreviewPortV1,
  type LocalPreviewPortV1,
} from "@karst/client-runtime/local-preview-port";
import type { ConfirmOperation } from "@karst/chat/operation-confirmation";
import type {
  HistoryShapeMisfitChoiceV1,
  HistoryShapeRenameAnswerV1,
} from "@karst/authoring-surface/project-history-contract";
import type {
  ApplicationGraphV1,
  ApplicationNodeIdV1,
} from "@karst/authoring-surface/application-projection-contract";
import type {
  SourceTargetBasisV1,
  SourceTargetCatalogAssemblyV1,
  SourceTargetCatalogInstanceReadV1,
  TemplateLiteralJsonV1,
} from "@karst/authoring-surface/source-target-contract";
import type { LocalLiteralValueV1 } from "@karst/nf-core";
import { createSignal, type Accessor } from "solid-js";

import { CATALOG_COMPONENT_ROOTS } from "../catalog-component-roots";
import type {
  ApplicationElementFactsV1,
  ApplicationProjectionElementReplyV1,
  ApplicationProjectionWriteOperationV1,
  ApplicationProjectionWriteRequestV1,
} from "../projection-protocol";
import { applicationDiagnosticsText } from "./application-channel";
import type { ProjectionChannel } from "./projection-channel";
import { PROJECTION_STALE_CODE } from "./projection-model";
import type { ProjectionServedReleaseV1 } from "./projection-page-links";
import { projectionStructureLabelV1, type ProjectionStructureRowV1 } from "./projection-structure";
import type { ProjectionStructureTargetV1 } from "./projection-structure-actions";
import type {
  ProjectionSelectionMoveEventV1,
  ProjectionStructureRowRefV1,
} from "./projection-structure-selection";
import { HELM_STORAGE_KEYS, readStored, writeStored } from "./storage";
import { structureChildListAppendV1, type StructureListAppendV1 } from "./structure-instance-slots";
import type {
  ApplicationCatalogListedV1,
  ApplicationCatalogTemplateReadV1,
} from "./structure-palette";
import {
  enterStructureDefinitionModeV1,
  enterStructureMoveDefinitionModeV1,
  planStructureAssemblyEditV1,
  planStructureElementEditV1,
  planStructureInstanceEditV1,
  structureDefinitionLabelV1,
  structureDefinitionModeAfterV1,
  structureDefinitionNodeV1,
  structureDefinitionOfV1,
  structureDefinitionUsesV1,
  structureInstanceTemplateQueryV1,
  structureMoveDefinitionLabelV1,
  structureMoveDefinitionModeAfterV1,
  type StructureDefinitionLabelV1,
  type StructureDefinitionModeV1,
  type StructureDefinitionUsesV1,
  type StructureEditPlanV1,
  type StructureElementIntentV1,
  type StructureMoveDefinitionLabelV1,
  type StructureMoveDefinitionModeV1,
  type StructureMoveEndsV1,
  type StructureSlotIntentV1,
} from "./structure-edit-plan";
import {
  beginStructureGestureV1,
  cancelStructureGestureV1,
  confirmedStructureGestureV1,
  confirmingStructureGestureV1,
  confirmStructureGestureV1,
  discardStructureGestureV1,
  leaveStructureGestureV1,
  parseStructureGestureRecordV1,
  resendStructureGestureV1,
  resumeStructureGestureV1,
  settleStructureGestureV1,
  structureGestureBusyV1,
  structureGestureRecordV1,
  STRUCTURE_GESTURE_IDLE_V1,
  type StructureConfirmOutcomeV1,
  type StructureGestureInputV1,
  type StructureGestureSessionV1,
  type StructureGestureStateV1,
  type StructureGestureStepV1,
} from "./structure-gesture";
import {
  planStructureMoveV1,
  type StructureMoveFactsV1,
  type StructureMoveIntentV1,
  type StructureMovePlanV1,
} from "./structure-move-plan";
import {
  structureDragContextOfV1,
  structureDragSendableV1,
  type StructureDragContextV1,
  type StructureDragEndV1,
  type StructureDragIntentV1,
} from "./structure-drag";
import type { StructurePaletteJsxPositionV1 } from "./structure-palette";
import {
  commitStructurePreviewV1,
  endStructurePreviewV1,
  eventStructurePreviewV1,
  inputStructurePreviewV1,
  refusedStructurePreviewV1,
  replyStructurePreviewV1,
  servedStructurePreviewV1,
  structurePreviewEligibilityV1,
  structurePreviewSlotV1,
  structurePreviewTargetOfV1,
  structurePreviewValueV1,
  STRUCTURE_PREVIEW_CLOSED_V1,
  type StructurePreviewEligibilityV1,
  type StructurePreviewSourceV1,
  type StructurePreviewStepV1,
  type StructurePreviewTargetV1,
  type StructurePreviewV1,
} from "./structure-local-preview";

/** Where the unsettled gesture is kept across a reload. `write` returns whether it is kept. */
export interface StructureGestureMemoryV1 {
  read(): string | null;
  write(text: string | null): boolean;
}

/** This tab's session storage (`HELM_STORAGE_KEYS.structureGesture`); every access is guarded by the tab storage. */
const structureGestureTabMemoryV1: StructureGestureMemoryV1 = Object.freeze({
  read: () => readStored(HELM_STORAGE_KEYS.structureGesture),
  write(text: string | null) {
    writeStored(HELM_STORAGE_KEYS.structureGesture, text);
    return readStored(HELM_STORAGE_KEYS.structureGesture) === text;
  },
});

export type StructureFactsV1 =
  | { readonly phase: "none" }
  | { readonly phase: "loading" }
  /** `stale`: the address is of an older revision; the graph is read again and the selection follows. */
  | { readonly phase: "failed"; readonly message: string; readonly stale: boolean }
  | { readonly phase: "ready"; readonly reply: ApplicationProjectionElementReplyV1 };

export type StructureCatalogReadV1<T> =
  | { readonly phase: "loading" }
  | { readonly phase: "failed"; readonly message: string }
  | { readonly phase: "ready"; readonly value: T; readonly basis: SourceTargetBasisV1 };

type StructureCatalogReplyV1 = Awaited<ReturnType<ProjectionChannel["catalog"]>>;

/** A catalog reply as a read: ready with what `pick` takes from a served result, else failed and why. */
export function structureCatalogReadV1<T>(
  reply: StructureCatalogReplyV1,
  pick: (
    result: Extract<StructureCatalogReplyV1, { kind: "served" }>["value"]["result"],
  ) => T | undefined,
): Exclude<StructureCatalogReadV1<T>, { readonly phase: "loading" }> {
  const value = reply.kind === "served" ? pick(reply.value.result) : undefined;
  if (reply.kind === "served" && value !== undefined)
    return { phase: "ready", value, basis: reply.value.basis };
  return {
    phase: "failed",
    message:
      reply.kind === "served"
        ? `the catalog answered ${reply.value.result.kind}`
        : reply.kind === "refused"
          ? applicationDiagnosticsText(reply.diagnostics)
          : reply.kind === "unknown"
            ? reply.message
            : "The projection service is not available.",
  };
}

/** The definition-mode label: being read (the reference read), or ready. */
export type StructureLabelStateV1 =
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly label: StructureDefinitionLabelV1 };

/** The catalog list's key among the session's catalog reads: one list serves every instance. */
const CATALOG_LIST = "list";

/** Why every editing control is disabled now; the element's own gate (`structureElementGateV1`) is apart. */
export type StructureInspectorBlockV1 =
  | "locked"
  | "pending"
  | "unknown"
  | "confirming"
  | "none"
  | "following"
  | "facts";

export const STRUCTURE_INSPECTOR_BLOCK_TEXT: Readonly<Record<StructureInspectorBlockV1, string>> =
  Object.freeze({
    locked: "An agent is editing the project; editing here waits until its turn ends.",
    pending: "Saving…",
    unknown: "The last change's outcome is not known yet; asking again.",
    confirming: "Confirming the last change…",
    none: "Select an element in the structure.",
    following: "Following the selection to the new revision…",
    facts: "Reading the element…",
  });

interface Edit {
  readonly field: string;
  readonly what: string;
  readonly input: StructureGestureInputV1;
}

/** The gesture field of a move. */
const STRUCTURE_MOVE_FIELD = "move";

/** The tree moves are planned over: the Structure view's rows, the selected one, and the tree's graph basis key. */
export interface StructureMoveTreeV1 {
  readonly rows: ReadonlyMap<string, ProjectionStructureRowV1>;
  /** The selected row; undefined without one. */
  readonly source: ProjectionStructureRowV1 | undefined;
  /** The selected row's output on the page is from another revision (D11). */
  readonly basisDiffers: boolean;
  readonly graph: string | null;
}

/** "Move to…": waiting for the destination row to be clicked, or offering its positions. */
type StructureMoveToV1 =
  | { readonly phase: "choosing" }
  | { readonly phase: "chosen"; readonly destination: ProjectionStructureRowV1 };

/** A move's definition-mode label: its definitions' uses being read, or ready. */
export type StructureMoveLabelStateV1 =
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly label: StructureMoveDefinitionLabelV1 };

const MOVE_KEY_INTENTS: readonly StructureMoveIntentV1[] = Object.freeze([
  { kind: "up" },
  { kind: "down" },
  { kind: "into" },
  { kind: "out" },
]);
const MOVE_POSITIONS: readonly StructurePaletteJsxPositionV1[] = [
  "first",
  "last",
  "before",
  "after",
];

/** A move as kept with its gesture, for notices and a refusal's kept input. */
const moveInputOf = (intent: StructureMoveIntentV1): StructureGestureInputV1 =>
  intent.kind === "to"
    ? {
        move: "to",
        position: intent.position,
        destination: formatAuthoredSiteHandle(intent.destination.site.address),
      }
    : { move: intent.kind };

const rowRefOf = (row: ProjectionStructureRowV1): ProjectionStructureRowRefV1 => ({
  key: row.key,
  root: row.root,
  chain: row.chain,
  site: row.site,
});

export interface StructureInspectorSession {
  /** The projection routes it reads and writes through; the palette reads the catalog on it. */
  readonly channel: ProjectionChannel;
  readonly target: Accessor<ProjectionStructureTargetV1 | null>;
  readonly facts: Accessor<StructureFactsV1>;
  readonly gesture: Accessor<StructureGestureStateV1>;
  /** The last write known to have saved, also for a selection the person left. */
  readonly savedWrite: Accessor<ApplicationProjectionWriteRequestV1 | null>;
  readonly notice: Accessor<string | null>;
  readonly locked: Accessor<boolean>;
  /** Why every editing control is disabled, or null. */
  readonly blocked: Accessor<StructureInspectorBlockV1 | null>;
  readonly mode: Accessor<StructureDefinitionModeV1 | undefined>;
  /**
   * The label "Edit definition" shows; null while neither its edits nor an insertion need the mode
   * (an intrinsic element that renders once) or it has no facts.
   */
  readonly label: Accessor<StructureLabelStateV1 | null>;
  /** Moves when an earlier catalog read may be of an older basis; the palette reads its item again. */
  readonly readEpoch: Accessor<number>;
  /** Moves when a palette insert of this selection saves; the form that sent it closes. */
  readonly paletteSaves: Accessor<number>;
  /** The selected element's move for `intent`; null without a selected row whose facts are in hand. */
  movePlan(intent: StructureMoveIntentV1): StructureMovePlanV1 | null;
  /** Plan `intent` and send a `move` plan as one gesture; null while blocked. Any other plan sends nothing. */
  move(intent: StructureMoveIntentV1): StructureMovePlanV1 | null;
  /** The definition-mode label a `needs-mode` plan's `ends` show. */
  moveLabel(ends: StructureMoveEndsV1): StructureMoveLabelStateV1;
  readonly moveMode: Accessor<StructureMoveDefinitionModeV1 | undefined>;
  enterMoveMode(ends: StructureMoveEndsV1): void;
  leaveMoveMode(): void;
  readonly moveTo: Accessor<StructureMoveToV1 | null>;
  /** Start "Move to…": the next tree row clicked is the destination. */
  startMoveTo(): void;
  /** A tree row clicked while "Move to…" chooses: the destination; false when not choosing (the click selects). */
  chooseDestination(row: ProjectionStructureRowV1): boolean;
  /** End "Move to…"; false when it was not on. */
  cancelMoveTo(): boolean;
  setTree(tree: StructureMoveTreeV1 | null): void;
  /** The move gesture's events for the selection (`ProjectionStructureActions.moveEvent`). */
  watchMoves(listener: (event: ProjectionSelectionMoveEventV1) => void): () => void;
  /** What a drag's verdicts are bound to: the block, the selection's serial, the move's write basis and the tree's graph. */
  readonly dragContext: Accessor<StructureDragContextV1>;
  /** The candidate a drag hovers, or null: its plan's facts are read as any move candidate's. */
  hoverMove(intent: StructureDragIntentV1 | null): void;
  /**
   * Write a drag's drop as the keyboard writes a move (`move`): `sent`; `changed` when the intent no
   * longer plans to the checked entry at the checked basis, `blocked` while blocked. Only `sent` saves.
   */
  dropMove(
    drop: Extract<StructureDragEndV1, { readonly kind: "send" }>,
  ): "sent" | "changed" | "blocked";
  instance(id: string): StructureCatalogReadV1<SourceTargetCatalogInstanceReadV1> | undefined;
  /** The instance's template read under its recorded fills: the slots its form lists. */
  template(id: string): StructureCatalogReadV1<ApplicationCatalogTemplateReadV1> | undefined;
  /** What the child-list slot `slot` of instance `id` offers to append (`structureChildListAppendV1`). */
  listAppend(input: {
    readonly id: string;
    readonly slot: string;
    readonly override?: boolean;
  }): StructureListAppendV1;
  assembly(id: string): StructureCatalogReadV1<SourceTargetCatalogAssemblyV1> | undefined;
  /** The person's input at `field`: typed and not saved, or kept through a refusal. */
  draft(field: string): StructureGestureInputV1 | undefined;
  setDraft(field: string, value: StructureGestureInputV1 | undefined): void;
  enterMode(): void;
  leaveMode(): void;
  /**
   * Plan element intents and send a write plan; null while blocked. An `ask` or `disabled` plan
   * sends nothing. `preview`: the value the write saves, as a candidate shows it; the field's open
   * candidate is committed with it, and with `open` (a toggle's click) one opens first.
   */
  editElement(
    edit: Edit & {
      readonly intents: readonly StructureElementIntentV1[];
      readonly spreadConfirmed?: boolean;
      readonly preview?: {
        readonly value: LocalLiteralValueV1 | null;
        readonly open?: StructurePreviewTargetV1;
      };
    },
  ): StructureEditPlanV1 | null;
  /** The local previews: the open candidate, whether one shows, and a problem to show. */
  readonly preview: Accessor<StructurePreviewV1>;
  /** One input of a literal field: opens its candidate when eligible, then sends the value. */
  previewInput(field: string, source: StructurePreviewSourceV1, text: string): void;
  /** End `field`'s open candidate: Esc, or a blur without a change. */
  previewEnd(field: string): void;
  /** The shown candidate's elements of `site`; empty without one. Untracked: follow `preview().installs`. */
  previewNodes(site: AuthoredSiteRef): readonly Node[];
  /** History status's served release: a candidate's basis check, and a saved write's release. */
  setServed(served: ProjectionServedReleaseV1 | null): void;
  /** Whether the selected row's output on the page is at the served release (`structurePreviewObservedV1`). */
  setObserved(current: boolean): void;
  editInstance(
    edit: Edit & {
      readonly id: string;
      readonly intents: readonly StructureSlotIntentV1[];
      readonly override?: boolean;
    },
  ): StructureEditPlanV1 | null;
  editAssembly(
    edit: Edit & {
      readonly id: string;
      readonly params: Readonly<Record<string, TemplateLiteralJsonV1>>;
    },
  ): StructureEditPlanV1 | null;
  /** Send lowered entries (the palette's) against `basis`; false while blocked. */
  submit(
    edit: Edit & {
      readonly basis: SourceTargetBasisV1;
      readonly operations: readonly ApplicationProjectionWriteOperationV1[];
    },
  ): boolean;
  /** Answer a reasons-only confirmation: the write again with `confirmation` and a fresh `requestId`. */
  confirmReasons(): void;
  /** `confirm_operation` for misfits and renames, settling the gesture; null where the page has no conversation to send it on. */
  readonly confirmOperation: Accessor<ConfirmOperation | null>;
  /** Ask for an unknown outcome now. */
  retryNow(): void;
  /** Stop asking for an unknown outcome. */
  discard(): void;
  /** Drop a refused, confirmation-required or done gesture and its kept input. */
  cancel(): void;
  dismissNotice(): void;
  /** Read the facts again. */
  retryFacts(): void;
  setTarget(target: ProjectionStructureTargetV1 | null): void;
  setLocked(locked: boolean): void;
  /** Keep the unsettled gesture for a reload; false when storage refused it. */
  prepareReload(): boolean;
  dispose(): void;
}

export interface StructureInspectorSessionOptions {
  readonly channel: ProjectionChannel;
  /** Read the graph again (`ProjectionStore.refresh`). */
  readonly refresh: () => void;
  /** The graph shown: its module stems name a definition's node. */
  readonly graph: () => Pick<ApplicationGraphV1, "modules"> | null;
  readonly requestId?: () => string;
  readonly memory?: StructureGestureMemoryV1;
  /** The page's `confirm_operation`, when it has a conversation to send it on. */
  readonly confirm?: () => StructureConfirmV1 | null;
  /** Delay before an unknown outcome is asked again, by attempt (1, 2, …). */
  readonly retryDelay?: (attempt: number) => number;
  readonly setTimer?: (run: () => void, ms: number) => () => void;
  /** The page's local preview port; `installedLocalPreviewPortV1` by default. */
  readonly port?: () => LocalPreviewPortV1 | undefined;
}

/** `confirm_operation` as the inspector sends it: an unknown outcome is its own kind (`structureConfirmOutcomeV1`). */
export type StructureConfirmV1 = (
  operationId: string,
  choices: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>,
  renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>,
) => Promise<StructureConfirmOutcomeV1>;

const randomRequestId = (): string =>
  globalThis.crypto?.randomUUID?.() ??
  `structure-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const defaultDelay = (attempt: number): number => Math.min(30_000, 1_000 * 2 ** (attempt - 1));
const defaultTimer = (run: () => void, ms: number): (() => void) => {
  const id = setTimeout(run, ms);
  return () => clearTimeout(id);
};

export function createStructureInspectorSession(
  options: StructureInspectorSessionOptions,
): StructureInspectorSession {
  const { channel } = options;
  const requestId = options.requestId ?? randomRequestId;
  const memory = options.memory ?? structureGestureTabMemoryV1;
  const delay = options.retryDelay ?? defaultDelay;
  const setTimer = options.setTimer ?? defaultTimer;
  const portOf = options.port ?? installedLocalPreviewPortV1;
  const [version, setVersion] = createSignal(0);
  const changed = (): void => {
    readMoveCandidates();
    setVersion((value) => value + 1);
  };
  const tracked =
    <T>(read: () => T): Accessor<T> =>
    () => {
      version();
      return read();
    };

  let disposed = false;
  let target: ProjectionStructureTargetV1 | null = null;
  let facts: StructureFactsV1 = { phase: "none" };
  let factsKey: string | null = null;
  let factsEpoch = 0;
  let label: StructureLabelStateV1 | null = null;
  let instances = new Map<string, StructureCatalogReadV1<SourceTargetCatalogInstanceReadV1>>();
  let templates = new Map<string, StructureCatalogReadV1<ApplicationCatalogTemplateReadV1>>();
  /** The catalog list under `CATALOG_LIST`, read for the required slots of a list's candidates. */
  let catalogLists = new Map<string, StructureCatalogReadV1<ApplicationCatalogListedV1>>();
  let assemblies = new Map<string, StructureCatalogReadV1<SourceTargetCatalogAssemblyV1>>();
  let mode: StructureDefinitionModeV1 | undefined;
  const drafts = new Map<string, StructureGestureInputV1>();
  let gesture: StructureGestureSessionV1 = STRUCTURE_GESTURE_IDLE_V1;
  let savedWrite: ApplicationProjectionWriteRequestV1 | null = null;
  let locked = false;
  let attempts = 0;
  let cancelTimer: (() => void) | undefined;
  /** The record text storage holds; undefined when a write failed and it is not known. */
  let kept: string | null | undefined = null;
  let readEpoch = 0;
  let paletteSaves = 0;
  let factsBasis: string | null = null;
  let tree: StructureMoveTreeV1 | null = null;
  /** Move candidates' facts by address handle, and their definitions' uses by node, at `moveGraph`. */
  let moveFacts = new Map<string, StructureMoveFactsV1>();
  let moveUses = new Map<ApplicationNodeIdV1, StructureDefinitionUsesV1 | null | "loading">();
  let moveGraph: string | null = null;
  /** Keys of `moveFacts` whose read failed without a refusal: dropped at the next tree or selection. */
  const moveFactsRetry = new Set<string>();
  const retryMoveFacts = (): void => {
    for (const key of moveFactsRetry) moveFacts.delete(key);
    moveFactsRetry.clear();
  };
  let moveMode: StructureMoveDefinitionModeV1 | undefined;
  let moveTo: StructureMoveToV1 | null = null;
  /** The candidate a drag hovers. */
  let dragCandidate: StructureDragIntentV1 | null = null;
  /** The last move sent: what following its saved reply needs. */
  let moveSent: {
    readonly serial: number;
    readonly from: string | null;
    readonly source: ProjectionStructureRowRefV1;
    /** Undefined when the plan's place row is not in the tree: the automatic rebase follows instead. */
    readonly place: ProjectionStructureRowRefV1 | undefined;
  } | null = null;
  /** The `moved` address a saved reply to `requestId` named. */
  let movedReply: {
    readonly requestId: string;
    readonly basis: SourceTargetBasisV1;
    readonly address: AuthoredSiteAddress;
  } | null = null;
  const moveListeners = new Set<(event: ProjectionSelectionMoveEventV1) => void>();
  let served: ProjectionServedReleaseV1 | null = null;
  let observed = false;
  let preview: StructurePreviewV1 = STRUCTURE_PREVIEW_CLOSED_V1;
  /** The port whose events reach `preview`, and the unsubscribe. */
  let watched: { readonly port: LocalPreviewPortV1; readonly stop: () => void } | undefined;

  const owner = (): number | null => target?.serial ?? null;

  const blocked = (): StructureInspectorBlockV1 | null => {
    if (locked) return "locked";
    const state = gesture.state;
    if (state.phase === "pending") return "pending";
    if (state.phase === "unknown") return "unknown";
    if (state.phase === "confirm" && state.confirming) return "confirming";
    if (target === null) return "none";
    if (target.address === null) return "following";
    return facts.phase === "ready" ? null : "facts";
  };

  const persist = (): void => {
    const record = structureGestureRecordV1(gesture.state);
    const text = record === null ? null : JSON.stringify(record);
    if (text === kept) return;
    if (write(text)) kept = text;
  };
  const write = (text: string | null): boolean => {
    try {
      return memory.write(text);
    } catch {
      return false;
    }
  };

  const apply = (step: StructureGestureStepV1): void => {
    if (disposed) return;
    const before = gesture.state;
    gesture = step.session;
    const state = gesture.state;
    noteMove(before, state);
    if (state.phase === "pending" && before.phase !== "pending") attempts = 0;
    if (state.phase === "refused" && state.stale && before !== state) readEpoch += 1;
    // A gesture of this selection settled: a saved or unchanged one no longer needs its draft, and
    // an unchanged one's facts are read again (no revision moves them).
    if (state.phase === "done" && before !== state && state.gesture.owner === owner()) {
      drafts.delete(state.gesture.field);
      if (state.outcome === "saved" && state.gesture.field === "palette") paletteSaves += 1;
      if (state.outcome === "unchanged") {
        factsEpoch += 1;
        readFacts();
      }
    }
    persist();
    if (step.refresh === true) options.refresh();
    if (step.send !== undefined) send(step.send);
    if (step.retry === true) {
      attempts += 1;
      cancelTimer?.();
      cancelTimer = setTimer(() => {
        cancelTimer = undefined;
        apply(resendStructureGestureV1(gesture));
      }, delay(attempts));
    }
    changed();
  };

  const send = (request: ApplicationProjectionWriteRequestV1): void => {
    void channel.write(request).then((reply) => {
      if (reply.kind === "served" && reply.value.outcome === "saved") {
        savedWrite = request;
        const moved = reply.value.application.entries.find(
          (entry) => entry.moved !== undefined,
        )?.moved;
        if (moved !== undefined)
          movedReply = {
            requestId: request.requestId,
            basis: reply.value.basis,
            address: moved.address,
          };
      }
      if (!disposed)
        stepPreview(replyStructurePreviewV1(preview, request.requestId, reply, served));
      apply(settleStructureGestureV1(gesture, request.requestId, reply, owner()));
    });
  };

  // ---------------------------------------------------------------------------------------------
  // Moves

  /** Whether `state` is the last move sent, unsettled. */
  const moving = (state: StructureGestureStateV1): boolean =>
    moveSent !== null &&
    state.phase !== "idle" &&
    structureGestureBusyV1(state) &&
    state.gesture.field === STRUCTURE_MOVE_FIELD &&
    state.gesture.owner === moveSent.serial;
  /** Tell the selection when the move goes out and when it ends: saved with `moved`, or otherwise. */
  const noteMove = (before: StructureGestureStateV1, state: StructureGestureStateV1): void => {
    const sent = moveSent;
    if (sent === null || moving(before) === moving(state)) return;
    let event: ProjectionSelectionMoveEventV1;
    if (moving(state)) event = { kind: "held", serial: sent.serial };
    else {
      const saved =
        state.phase === "done" &&
        state.outcome === "saved" &&
        movedReply?.requestId === state.gesture.request.requestId
          ? movedReply
          : null;
      event =
        saved === null || sent.place === undefined
          ? { kind: "settled", serial: sent.serial }
          : {
              kind: "saved",
              serial: sent.serial,
              from: sent.from,
              to: saved.basis,
              address: saved.address,
              source: sent.source,
              place: sent.place,
            };
    }
    for (const listener of [...moveListeners]) listener(event);
  };

  const handleOf = (address: AuthoredSiteAddress): string => formatAuthoredSiteHandle(address);
  /** The selected row, when the tree shows the element whose facts are read. */
  const moveSource = (): ProjectionStructureRowV1 | undefined => {
    const source = tree?.source;
    const address = target?.address ?? null;
    return source !== undefined &&
      address !== null &&
      handleOf(source.site.address) === handleOf(address)
      ? source
      : undefined;
  };
  const moveFactsOf = (row: ProjectionStructureRowV1): StructureMoveFactsV1 => {
    const address = target?.address ?? null;
    if (address !== null && handleOf(row.site.address) === handleOf(address)) {
      if (facts.phase === "ready") return { state: "read", facts: facts.reply.element };
      if (facts.phase === "failed") return { state: "failed", message: facts.message };
      return { state: "unread" };
    }
    return moveFacts.get(handleOf(row.site.address)) ?? { state: "unread" };
  };
  const planMove = (intent: StructureMoveIntentV1): StructureMovePlanV1 | null => {
    const source = moveSource();
    if (source === undefined || tree === null) return null;
    return planStructureMoveV1({
      source,
      intent,
      rows: tree.rows,
      facts: moveFactsOf,
      catalogRoots: CATALOG_COMPONENT_ROOTS,
      basisDiffers: tree.basisDiffers,
      ...(moveMode === undefined ? {} : { mode: moveMode }),
    });
  };
  const moveCandidates = (): readonly StructureMoveIntentV1[] => {
    const dragged = dragCandidate === null ? [] : [dragCandidate];
    if (moveTo?.phase !== "chosen") return [...MOVE_KEY_INTENTS, ...dragged];
    const { destination } = moveTo;
    return [
      ...MOVE_KEY_INTENTS,
      ...dragged,
      ...MOVE_POSITIONS.map((position): StructureMoveIntentV1 => ({
        kind: "to",
        destination,
        position,
      })),
    ];
  };

  /** The node whose reference read lists `facts`' definition's uses; undefined when the label needs none. */
  const usesNodeOf = (element: ApplicationElementFactsV1): ApplicationNodeIdV1 | undefined =>
    element.renderScope.scope === "once"
      ? undefined
      : structureDefinitionNodeV1(
          options.graph() ?? { modules: {} },
          structureDefinitionOfV1(element.address),
        );

  /** Read what the candidates' plans wait for: their rows' facts, and a mode label's uses. */
  const readMoveCandidates = (): void => {
    if (disposed || moveSource() === undefined) return;
    for (const intent of moveCandidates()) {
      const plan = planMove(intent);
      if (plan?.kind === "checking")
        for (const key of plan.rows) {
          const row = tree!.rows.get(key);
          if (row !== undefined) readMoveFacts(row);
        }
      if (plan?.kind === "needs-mode")
        for (const end of [plan.ends.source, plan.ends.destination]) {
          const node = usesNodeOf(end);
          if (node !== undefined) readMoveUses(node);
        }
    }
  };
  const readMoveFacts = (row: ProjectionStructureRowV1): void => {
    const key = handleOf(row.site.address);
    if (moveFacts.has(key)) return;
    // Kept as unread while the read is out, so it is asked once.
    moveFacts.set(key, { state: "unread" });
    const graph = moveGraph;
    void channel.element(row.site.address).then((reply) => {
      if (disposed || moveGraph !== graph) return;
      moveFacts.set(
        key,
        reply.kind === "served"
          ? { state: "read", facts: reply.value.element }
          : {
              state: "failed",
              message:
                reply.kind === "refused"
                  ? applicationDiagnosticsText(reply.diagnostics)
                  : reply.kind === "unknown"
                    ? reply.message
                    : "The projection service is not available.",
            },
      );
      // A refusal holds for the basis; any other failure is read again at the next tree or selection.
      if (reply.kind !== "served" && reply.kind !== "refused") moveFactsRetry.add(key);
      changed();
    });
  };
  const readMoveUses = (node: ApplicationNodeIdV1): void => {
    if (moveUses.has(node)) return;
    moveUses.set(node, "loading");
    const graph = moveGraph;
    void channel.read({ node, references: true }).then((read) => {
      if (disposed || moveGraph !== graph) return;
      const result = read.kind === "served" ? read.value.result : undefined;
      moveUses.set(
        node,
        result?.outcome === "references" ? structureDefinitionUsesV1(result) : null,
      );
      changed();
    });
  };
  const moveLabel = (ends: StructureMoveEndsV1): StructureMoveLabelStateV1 => {
    const uses: { source?: StructureDefinitionUsesV1; destination?: StructureDefinitionUsesV1 } =
      {};
    for (const end of ["source", "destination"] as const) {
      const node = usesNodeOf(ends[end]);
      if (node === undefined) continue;
      const held = moveUses.get(node);
      if (held === undefined || held === "loading") return { phase: "loading" };
      if (held !== null) uses[end] = held;
    }
    return { phase: "ready", label: structureMoveDefinitionLabelV1(ends, uses) };
  };

  const readCatalog = <T>(
    into: Map<string, StructureCatalogReadV1<T>>,
    id: string,
    key: string,
    query: Parameters<ProjectionChannel["catalog"]>[0],
    pick: (result: unknown) => T | undefined,
    then?: (value: T) => void,
  ): void => {
    if (into.has(id)) return;
    into.set(id, { phase: "loading" });
    void channel.catalog(query).then((reply) => {
      if (disposed || factsKey !== key) return;
      const read = structureCatalogReadV1(reply, pick);
      into.set(id, read);
      if (read.phase === "ready") then?.(read.value);
      changed();
    });
  };

  /** Everything read after the facts: the definition's uses for the label, and the owning instances. */
  const readAround = (reply: ApplicationProjectionElementReplyV1, key: string): void => {
    const element = reply.element;
    // Once: only an insertion inside a non-intrinsic tag needs the mode, and the label says why.
    if (element.renderScope.scope === "once") {
      if (element.tag.kind !== "intrinsic")
        label = { phase: "ready", label: structureDefinitionLabelV1(element) };
    } else {
      const node = structureDefinitionNodeV1(
        options.graph() ?? { modules: {} },
        structureDefinitionOfV1(element.address),
      );
      if (node === undefined)
        label = { phase: "ready", label: structureDefinitionLabelV1(element) };
      else {
        label = { phase: "loading" };
        void channel.read({ node, references: true }).then((read) => {
          if (disposed || factsKey !== key) return;
          const result = read.kind === "served" ? read.value.result : undefined;
          label = {
            phase: "ready",
            label: structureDefinitionLabelV1(
              element,
              result?.outcome === "references" ? structureDefinitionUsesV1(result) : undefined,
            ),
          };
          changed();
        });
      }
    }
    for (const id of new Set(
      [element.mount, element.instance].filter((value): value is string => value !== undefined),
    )) {
      readCatalog(
        instances,
        id,
        key,
        { kind: "instance", id },
        (result) =>
          (result as { kind: string }).kind === "instance"
            ? (result as { instance: SourceTargetCatalogInstanceReadV1 }).instance
            : undefined,
        (instance) => {
          const query = structureInstanceTemplateQueryV1(instance.record);
          if (query !== undefined)
            readCatalog(
              templates,
              id,
              key,
              query,
              (result) =>
                (result as { kind: string }).kind === "read"
                  ? (result as ApplicationCatalogTemplateReadV1)
                  : undefined,
              (read) => {
                if (read.slots.some((slot) => slot.kind === "child-list"))
                  readCatalog(catalogLists, CATALOG_LIST, key, { kind: "list" }, (result) =>
                    (result as { kind: string }).kind === "listed"
                      ? (result as ApplicationCatalogListedV1)
                      : undefined,
                  );
              },
            );
          const assembly = instance.assembly?.id;
          if (assembly !== undefined)
            readCatalog(assemblies, assembly, key, { kind: "assembly", id: assembly }, (result) =>
              (result as { kind: string }).kind === "assembly"
                ? (result as { assembly: SourceTargetCatalogAssemblyV1 }).assembly
                : undefined,
            );
        },
      );
    }
  };

  const readFacts = (): void => {
    const address = target?.address ?? null;
    if (address === null) {
      if (factsKey !== null || facts.phase !== "none") {
        factsKey = null;
        facts = { phase: "none" };
        label = null;
        instances = new Map();
        templates = new Map();
        catalogLists = new Map();
        assemblies = new Map();
      }
      return;
    }
    const key = `${formatAuthoredSiteHandle(address)}\0${target!.graph ?? ""}\0${String(factsEpoch)}`;
    if (key === factsKey) return;
    factsKey = key;
    facts = { phase: "loading" };
    label = null;
    instances = new Map();
    templates = new Map();
    catalogLists = new Map();
    assemblies = new Map();
    void channel.element(address).then((reply) => {
      if (disposed || factsKey !== key) return;
      if (reply.kind === "served") {
        facts = { phase: "ready", reply: reply.value };
        const basis = JSON.stringify(reply.value.basis);
        if (basis !== factsBasis) {
          factsBasis = basis;
          readEpoch += 1;
        }
        readAround(reply.value, key);
      } else if (reply.kind === "refused") {
        const stale = reply.diagnostics.some((item) => item.code === PROJECTION_STALE_CODE);
        facts = { phase: "failed", message: applicationDiagnosticsText(reply.diagnostics), stale };
        if (stale) options.refresh();
      } else
        facts = {
          phase: "failed",
          message:
            reply.kind === "unknown" ? reply.message : "The projection service is not available.",
          stale: false,
        };
      changed();
    });
  };

  // ---------------------------------------------------------------------------------------------
  // Local previews

  /** Take a preview step and make its port calls in order; a refused open stops them (previews are off). */
  const stepPreview = (step: StructurePreviewStepV1): void => {
    const before = preview;
    preview = step.preview;
    const port = step.calls.length === 0 ? undefined : portOf();
    if (port !== undefined) {
      watch(port);
      for (const call of step.calls) {
        if (call.kind === "open") {
          const answer = port.open(call.slot, call.modulePath);
          if (!answer.opened) {
            preview = refusedStructurePreviewV1(preview, answer.diagnostic.message);
            break;
          }
        } else if (call.kind === "value") port.value(call.value);
        else if (call.kind === "commit") port.commit(call.value);
        else if (call.kind === "outcome") port.outcome(call.outcome);
        else port.end();
      }
    }
    if (preview !== before) changed();
  };
  /** Follow `port`'s events; the port is the page's, so one replacing it (a new program) is followed instead. */
  const watch = (port: LocalPreviewPortV1): void => {
    if (watched?.port === port) return;
    watched?.stop();
    watched = {
      port,
      stop: port.subscribe((event) => {
        if (disposed) return;
        const next = eventStructurePreviewV1(preview, event);
        if (next === preview) return;
        preview = next;
        changed();
      }),
    };
  };
  const previewEligibility = (target: StructurePreviewTargetV1): StructurePreviewEligibilityV1 =>
    structurePreviewEligibilityV1({
      port: portOf() !== undefined,
      reply: facts.phase === "ready" ? facts.reply : null,
      target,
      blocked: blocked(),
      current: observed,
      served,
      mode,
    });

  const ready = (): ApplicationProjectionElementReplyV1 | null =>
    blocked() === null && facts.phase === "ready" ? facts.reply : null;

  const begin = (
    edit: Edit,
    basis: SourceTargetBasisV1,
    operations: readonly ApplicationProjectionWriteOperationV1[],
    id: string = requestId(),
  ): void => {
    apply(
      beginStructureGestureV1(gesture, {
        request: { requestId: id, basis, operations },
        field: edit.field,
        input: edit.input,
        owner: owner(),
        what: edit.what,
      }),
    );
  };
  const planned = (edit: Edit, plan: StructureEditPlanV1): StructureEditPlanV1 => {
    if (plan.kind === "write") begin(edit, plan.basis, plan.operations);
    return plan;
  };

  const confirmOperation = (): ConfirmOperation | null => {
    const inner = options.confirm?.() ?? null;
    if (inner === null) return null;
    return async (operationId, choices, renames) => {
      apply({ session: confirmingStructureGestureV1(gesture, operationId) });
      const { state } = gesture;
      const outcome = await inner(operationId, choices, renames);
      if (outcome.kind === "saved" && state.phase === "confirm") savedWrite = state.gesture.request;
      apply(confirmedStructureGestureV1(gesture, operationId, outcome, owner()));
      // The form leaves with the confirmation; an unknown outcome is the notice's.
      return outcome.kind === "unknown" ? { kind: "refused", message: outcome.message } : outcome;
    };
  };

  const sendMove = (intent: StructureMoveIntentV1): StructureMovePlanV1 | null => {
    const reply = ready();
    const source = moveSource();
    if (reply === null || source === undefined || tree === null) return null;
    const plan = planMove(intent);
    if (plan === null || plan.kind !== "move") return plan;
    const place = tree.rows.get(plan.place.row);
    moveSent = {
      serial: target!.serial,
      // The tree's graph basis, which the moved row's chain is read at; the facts may be of a later head.
      from: target!.graph,
      source: rowRefOf(source),
      place: place === undefined ? undefined : rowRefOf(place),
    };
    movedReply = null;
    // "Move to…" ends with the move it chose.
    if (intent.kind === "to") moveTo = null;
    begin(
      {
        field: STRUCTURE_MOVE_FIELD,
        what: `Move <${projectionStructureLabelV1(source.site.head).text}>`,
        input: moveInputOf(intent),
      },
      reply.basis,
      [plan.operation],
    );
    return plan;
  };

  // A gesture kept by an earlier page is asked for again.
  const stored = memory.read();
  if (stored !== null) {
    const record = parseStructureGestureRecordV1(stored);
    if (record === null) write(null);
    else {
      kept = stored;
      apply(resumeStructureGestureV1(record));
    }
  }

  return {
    channel,
    target: tracked(() => target),
    facts: tracked(() => facts),
    gesture: tracked(() => gesture.state),
    savedWrite: tracked(() => savedWrite),
    notice: tracked(() => gesture.notice),
    locked: tracked(() => locked),
    blocked: tracked(blocked),
    mode: tracked(() => mode),
    label: tracked(() => label),
    readEpoch: tracked(() => readEpoch),
    paletteSaves: tracked(() => paletteSaves),
    instance: (id) => {
      version();
      return instances.get(id);
    },
    template: (id) => {
      version();
      return templates.get(id);
    },
    listAppend: ({ id, slot, override }) => {
      version();
      const instance = instances.get(id);
      if (facts.phase !== "ready" || instance?.phase !== "ready")
        return { offered: false, why: { reason: "blocked" } };
      const read = templates.get(id);
      const list = catalogLists.get(CATALOG_LIST);
      return structureChildListAppendV1({
        blocked: blocked() !== null,
        basisDiffers: moveSource() !== undefined && tree?.basisDiffers === true,
        facts: facts.reply.element,
        mode,
        instance: instance.value,
        id: slot,
        ...(override === undefined ? {} : { override }),
        slot: read?.phase === "ready" ? read.value.slots.find((row) => row.id === slot) : undefined,
        listed: list?.phase === "ready" ? list.value : undefined,
      });
    },
    assembly: (id) => {
      version();
      return assemblies.get(id);
    },
    draft: (field) => {
      version();
      return drafts.has(field) ? drafts.get(field) : undefined;
    },
    setDraft(field, value) {
      if (value === undefined) drafts.delete(field);
      else drafts.set(field, value);
      changed();
    },
    enterMode() {
      if (facts.phase !== "ready") return;
      mode = enterStructureDefinitionModeV1(
        facts.reply.element,
        label?.phase === "ready" ? label.label : undefined,
      );
      changed();
    },
    leaveMode() {
      mode = undefined;
      changed();
    },
    movePlan: (intent) => {
      version();
      return planMove(intent);
    },
    move: (intent) => sendMove(intent),
    moveLabel: (ends) => {
      version();
      return moveLabel(ends);
    },
    moveMode: tracked(() => moveMode),
    enterMoveMode(ends) {
      const label = moveLabel(ends);
      moveMode = enterStructureMoveDefinitionModeV1(
        ends,
        label.phase === "ready" ? label.label : undefined,
      );
      changed();
    },
    leaveMoveMode() {
      moveMode = undefined;
      changed();
    },
    moveTo: tracked(() => moveTo),
    startMoveTo() {
      if (blocked() !== null || moveSource() === undefined) return;
      moveTo = { phase: "choosing" };
      changed();
    },
    chooseDestination(row) {
      if (moveTo?.phase !== "choosing") return false;
      // The click neither selects nor ends a definition mode: it names the destination, once.
      moveTo = { phase: "chosen", destination: row };
      changed();
      return true;
    },
    cancelMoveTo() {
      if (moveTo === null) return false;
      moveTo = null;
      changed();
      return true;
    },
    setTree(next) {
      tree = next;
      const graph = next?.graph ?? null;
      if (graph !== moveGraph) {
        moveGraph = graph;
        moveFacts = new Map();
        moveFactsRetry.clear();
        moveUses = new Map();
        // A chosen or hovered row's key may name another element at the new basis.
        moveTo = null;
        dragCandidate = null;
      } else retryMoveFacts();
      changed();
    },
    watchMoves(listener) {
      moveListeners.add(listener);
      return () => {
        moveListeners.delete(listener);
      };
    },
    dragContext: tracked(() =>
      structureDragContextOfV1({
        blocked: blocked(),
        owner: owner(),
        facts,
        graph: tree?.graph ?? null,
      }),
    ),
    hoverMove(intent) {
      const same =
        intent === dragCandidate ||
        (intent !== null &&
          dragCandidate !== null &&
          intent.destination.key === dragCandidate.destination.key &&
          handleOf(intent.destination.site.address) ===
            handleOf(dragCandidate.destination.site.address) &&
          intent.position === dragCandidate.position);
      if (same) return;
      dragCandidate = intent;
      // Nothing shown changes until a read lands, which signals.
      readMoveCandidates();
    },
    dropMove(drop) {
      const reply = ready();
      if (reply === null) return "blocked";
      if (!structureDragSendableV1(drop, { plan: planMove(drop.intent), basis: reply.basis }))
        return "changed";
      return sendMove(drop.intent)?.kind === "move" ? "sent" : "changed";
    },
    editElement(edit) {
      const reply = ready();
      if (reply === null) return null;
      const plan = planStructureElementEditV1({
        basis: reply.basis,
        facts: reply.element,
        intents: edit.intents,
        ...(mode === undefined ? {} : { mode }),
        ...(edit.spreadConfirmed === undefined ? {} : { spreadConfirmed: edit.spreadConfirmed }),
      });
      if (edit.preview === undefined) return planned(edit, plan);
      // Nothing is sent: an unsaved value does not stay on the page.
      if (plan.kind !== "write") {
        stepPreview(endStructurePreviewV1(preview, edit.field));
        return plan;
      }
      const id = requestId();
      const { value, open } = edit.preview;
      stepPreview(
        commitStructurePreviewV1(preview, {
          field: edit.field,
          requestId: id,
          value,
          ...(open === undefined ? {} : { eligibility: previewEligibility(open) }),
        }),
      );
      begin(edit, plan.basis, plan.operations, id);
      return plan;
    },
    preview: tracked(() => preview),
    previewInput(field, source, text) {
      const target = structurePreviewTargetOfV1(source);
      stepPreview(
        inputStructurePreviewV1(preview, {
          field,
          eligibility: previewEligibility(target),
          slot: facts.phase === "ready" ? structurePreviewSlotV1(facts.reply, target) : undefined,
          value: structurePreviewValueV1(source, text),
        }),
      );
    },
    previewEnd(field) {
      stepPreview(endStructurePreviewV1(preview, field));
    },
    previewNodes(site) {
      return preview.live ? (portOf()?.nodes(site) ?? []) : [];
    },
    setServed(next) {
      served = next;
      stepPreview(servedStructurePreviewV1(preview, next));
    },
    setObserved(current) {
      observed = current;
    },
    editInstance(edit) {
      const read = instances.get(edit.id);
      const reply = ready();
      if (reply === null || read?.phase !== "ready") return null;
      return planned(
        edit,
        planStructureInstanceEditV1({
          basis: read.basis,
          facts: reply.element,
          instance: read.value,
          intents: edit.intents,
          ...(mode === undefined ? {} : { mode }),
          ...(edit.override === undefined ? {} : { override: edit.override }),
        }),
      );
    },
    editAssembly(edit) {
      const read = assemblies.get(edit.id);
      const reply = ready();
      if (reply === null || read?.phase !== "ready") return null;
      return planned(
        edit,
        planStructureAssemblyEditV1({
          basis: read.basis,
          facts: reply.element,
          assembly: read.value,
          params: edit.params,
          ...(mode === undefined ? {} : { mode }),
        }),
      );
    },
    submit(edit) {
      if (ready() === null || edit.operations.length === 0) return false;
      begin(edit, edit.basis, edit.operations);
      return true;
    },
    confirmReasons() {
      apply(confirmStructureGestureV1(gesture, requestId()));
    },
    confirmOperation: tracked(confirmOperation),
    retryNow() {
      cancelTimer?.();
      cancelTimer = undefined;
      apply(resendStructureGestureV1(gesture));
    },
    discard() {
      cancelTimer?.();
      cancelTimer = undefined;
      apply(discardStructureGestureV1(gesture));
    },
    cancel() {
      const state = gesture.state;
      if (state.phase === "refused" || state.phase === "confirm" || state.phase === "done")
        drafts.delete(state.gesture.field);
      gesture = cancelStructureGestureV1(gesture);
      changed();
    },
    dismissNotice() {
      gesture = { ...gesture, notice: null };
      changed();
    },
    retryFacts() {
      factsEpoch += 1;
      readFacts();
      changed();
    },
    setTarget(next) {
      const before = owner();
      target = next;
      if (owner() !== before) {
        stepPreview(endStructurePreviewV1(preview));
        drafts.clear();
        gesture = leaveStructureGestureV1(gesture, owner());
        moveTo = null;
        dragCandidate = null;
      }
      if (next === null) {
        mode = undefined;
        moveMode = undefined;
      } else if (next.address !== null) {
        mode = structureDefinitionModeAfterV1(mode, next.address);
        moveMode = structureMoveDefinitionModeAfterV1(moveMode, next.address);
      }
      retryMoveFacts();
      readFacts();
      changed();
    },
    setLocked(next) {
      if (next === locked) return;
      locked = next;
      // The agent's turn takes the writer: a candidate typed before it does not stay open.
      if (locked) stepPreview(endStructurePreviewV1(preview));
      changed();
    },
    prepareReload() {
      const record = structureGestureRecordV1(gesture.state);
      const text = record === null ? null : JSON.stringify(record);
      const ok = write(text);
      kept = ok ? text : undefined;
      return ok;
    },
    dispose() {
      if (preview.open !== null) portOf()?.end();
      disposed = true;
      cancelTimer?.();
      watched?.stop();
    },
  };
}
