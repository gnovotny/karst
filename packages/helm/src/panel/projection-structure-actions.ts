/**
 * The Projection tab's Structure view bound to the page: the tree under its roots, its join with
 * the page observation, the selection, select mode and the outline. The decisions are pure
 * (`projection-structure.ts`, `projection-structure-page.ts`, `projection-structure-selection.ts`,
 * `projection-structure-keys.ts`); this binds them to the page and the tab's store.
 *
 * - **Shown** below a selected `decl:` node, and while select mode is on. Hidden or with the tab
 *   hidden, nothing is read, joined or drawn, and select mode stops.
 * - **Reads.** Every node the tree or a reveal needs is read to completion through the store
 *   (`readFully`); the tree is rebuilt from what the store holds.
 * - **Batches** (D9). Each observation batch recomputes the roots, every built row's join and the
 *   selection's refresh; so do a graph read and a change of the served release.
 * - **Across saves** (D13). When the refresh starts following the selection to a new graph basis,
 *   the rebase request goes to the store's channel; its reply is settled against the state then,
 *   and the uses on the followed row's chain are expanded. The inspector's move gesture reports
 *   through `moveEvent` (D19): it holds the selection while the move is out, and a saved move's
 *   chain goes through the same channel.
 * - **Select mode** runs the element picker until it is toggled off, Esc, the tab hides, or the
 *   page stops offering it (no application, or tracking off: `projectionSelectModeV1`). Each
 *   pick selects its declaration's node, as the outline's pick did, and reveals its row; a reveal
 *   that cannot finish says why. It admits portal content the observation resolves
 *   (`pickerSelectable`: no frame of the application). With a `drag` option the picker also drags the selected element
 *   (`structure-drag-binding.ts`, D20).
 * - **Outline**: the selected row's renderings, the clicked one `selected` and the others
 *   `secondary`, one box per root.
 * - **Local previews** (`preview` option, §9.7). While the inspector's candidate shows, the tree
 *   keeps the join it had before (candidate output is `provisional`, so a batch would drop the
 *   counts) and recomputes when it ends; the outline follows the candidate's elements of the
 *   selected site. A pick on candidate output resolves `provisional`: the selection stays and the
 *   view says why nothing was selected.
 *
 * State lives in plain fields with a version signal each, as the store does, so a decision reads
 * the current value before Solid flushes a write. Call under the tab's reactive owner.
 */
import { startElementPicker, type ElementPickerDrag } from "@karst/chat/element-picker";
import {
  createPageHighlight,
  type PageHighlight,
  type PageHighlightBox,
} from "@karst/chat/page-highlight";
import { pickerSelectable, pickLabel } from "@karst/chat/page-picks";
import { pagePickOwner } from "@karst/chat/pick-owner";
import {
  installedPageObservation,
  type PageObservationRuntime,
} from "@karst/client-runtime/page-observation";
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";

import type { AuthoredSiteAddress, AuthoredSiteRef } from "@karst/atlas";

import type { ApplicationProjectionRebaseRequestV1 } from "../projection-protocol";
import type { ProjectionPageEnvironment } from "./projection-page-actions";
import { projectionHasStructure } from "./projection-model";
import {
  projectionPickNodeV1,
  projectionSelectModeV1,
  PROJECTION_SELECT_MODE_REASON_TEXT,
} from "./projection-page-links";
import type { ProjectionStore } from "./projection-store";
import {
  buildProjectionStructureV1,
  projectionStructureLabelV1,
  projectionStructureRootsV1,
  type ProjectionStructureRootsV1,
  type ProjectionStructureRowV1,
  type ProjectionStructureV1,
} from "./projection-structure";
import {
  isProjectionStructureKeyV1,
  projectionStructureKeyActionV1,
  projectionStructureVisibleRowsV1,
} from "./projection-structure-keys";
import {
  joinProjectionStructureV1,
  projectionStructurePageV1,
  type ProjectionRowJoinV1,
} from "./projection-structure-page";
import {
  advanceProjectionRevealV1,
  pickProjectionStructureV1,
  projectionStructureBasesV1,
  projectionStructureOutlineV1,
  projectionRebaseToSendV1,
  projectionSelectionMoveEventV1,
  projectionSelectionSerialV1,
  refreshProjectionStructureSelectionV1,
  selectProjectionStructureRowV1,
  settleProjectionMovedSelectionV1,
  settleProjectionSelectionRebaseV1,
  PROJECTION_NO_STRUCTURE_SELECTION_V1,
  type ProjectionSelectionMoveEventV1,
  type ProjectionStructureContextV1,
  type ProjectionStructureSelectionStateV1,
} from "./projection-structure-selection";
import { structurePreviewJoinV1, structurePreviewOutlineV1 } from "./structure-local-preview";

export interface ProjectionStructureActions {
  /** Whether the view shows: a `decl:` node is selected, or select mode is on. */
  readonly shown: Accessor<boolean>;
  /** The tree's roots; null while the view is not shown or no graph is read. */
  readonly roots: Accessor<ProjectionStructureRootsV1 | null>;
  readonly structure: Accessor<ProjectionStructureV1 | null>;
  /** The rows the tree shows, in order. */
  readonly visible: Accessor<readonly ProjectionStructureRowV1[]>;
  /** This batch's join of every built row, by row key. */
  readonly join: Accessor<ReadonlyMap<string, ProjectionRowJoinV1<Node>> | null>;
  readonly selection: Accessor<ProjectionStructureSelectionStateV1<Node>>;
  isExpanded(key: string): boolean;
  /** Expand a collapsed use row, or collapse an expanded one. */
  toggle(key: string): void;
  select(row: ProjectionStructureRowV1): void;
  /** The selected row's tree parent; undefined at a group's top or without a selection. */
  readonly parent: Accessor<ProjectionStructureRowV1 | undefined>;
  selectParent(): void;
  /**
   * Apply a tree key; returns whether it was one. With `cursor` (while "Move to…" chooses), a key
   * that would select moves the cursor from `cursor.at` (else the selection) instead.
   */
  key(
    key: string,
    cursor?: { readonly at: string | null; to(row: ProjectionStructureRowV1): void },
  ): boolean;
  readonly selecting: Accessor<boolean>;
  /** Why select mode cannot start (Pick is disabled with it); null while it can. */
  readonly selectUnavailable: Accessor<string | null>;
  toggleSelect(): void;
  /** Select `element`'s row as a pick does; false when nothing could start (`notice` says why). */
  reveal(element: Element): boolean;
  /** Why select mode did not start. */
  readonly notice: Accessor<string | null>;
  /** What the inspector edits: the selection's serial and element; `address` null while it follows a save. */
  readonly target: Accessor<ProjectionStructureTargetV1 | null>;
  /** The inspector's move gesture: held, saved (follow the moved element) or settled. */
  moveEvent(event: ProjectionSelectionMoveEventV1): void;
}

export interface ProjectionStructureTargetV1 {
  readonly serial: number;
  readonly address: AuthoredSiteAddress | null;
  /** The graph basis key `address` was read at. */
  readonly graph: string | null;
}

const sameTarget = (
  left: ProjectionStructureTargetV1 | null,
  right: ProjectionStructureTargetV1 | null,
): boolean =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.serial === right.serial &&
    left.address === right.address &&
    left.graph === right.graph);

const contains = (outer: Node, inner: Node): boolean => outer !== inner && outer.contains(inner);

const sameRoots = (
  left: ProjectionStructureRootsV1 | null,
  right: ProjectionStructureRootsV1 | null,
): boolean => {
  if (left === right) return true;
  if (left === null || right === null || left.source !== right.source) return false;
  if (left.source === "outline" && right.source === "outline" && left.reason !== right.reason)
    return false;
  return (
    left.nodes.length === right.nodes.length &&
    left.nodes.every((node, at) => node === right.nodes[at])
  );
};

export function useProjectionStructure(
  store: ProjectionStore,
  env: ProjectionPageEnvironment,
  options: {
    /** The picker's drag, read when select mode starts (`StructureDragBinding.picker`). */
    readonly drag?: () => ElementPickerDrag | undefined;
    /** The inspector's local preview: whether a candidate shows, and its elements of a site. */
    readonly preview?: {
      readonly live: Accessor<boolean>;
      nodes(site: AuthoredSiteRef): readonly Node[];
    };
  } = {},
): ProjectionStructureActions {
  const { document } = env;
  const signal = () => {
    const [read, write] = createSignal(0, { ownedWrite: true });
    return [
      read,
      () => {
        write((value) => value + 1);
      },
    ] as const;
  };
  const [expandedVersion, expandedChanged] = signal();
  const [selectionVersion, selectionChanged] = signal();
  const [batch, batched] = signal();
  const [application, applicationChanged] = signal();
  const [selecting, setSelecting] = createSignal(false, { ownedWrite: true });
  const [notice, setNotice] = createSignal<string | null>(null, { ownedWrite: true });
  onCleanup(pagePickOwner(document).watchApplication(applicationChanged));

  const expanded = new Set<string>();
  let state: ProjectionStructureSelectionStateV1<Node> = PROJECTION_NO_STRUCTURE_SELECTION_V1;
  const setState = (next: ProjectionStructureSelectionStateV1<Node>): void => {
    if (next === state) return;
    state = next;
    selectionChanged();
  };

  // A new view object only on a graph read; detail and repair changes keep it.
  const view = createMemo(() => store.view());
  const observation = createMemo((): PageObservationRuntime | undefined => {
    application();
    return installedPageObservation();
  });
  // What a component renders: shown for a selected component, screen or shell, and while picking.
  const shown = createMemo(() => {
    if (selecting()) return true;
    const id = store.selected();
    return id !== null && projectionHasStructure(store.view()?.index.rows.get(id));
  });
  const active = (): boolean => shown() && env.visible();

  createEffect(
    () => (active() ? observation() : undefined),
    (current) => {
      if (current === undefined) return;
      // Batches missed while inactive: read the page again.
      batched();
      return current.subscribe(batched);
    },
  );

  const roots = createMemo(
    (): ProjectionStructureRootsV1 | null => {
      const current = view();
      if (current === null || !active()) return null;
      batch();
      return projectionStructureRootsV1({
        index: current.index,
        observation: observation(),
        served: env.served(),
        selected: store.selected(),
      });
    },
    { equals: sameRoots },
  );

  const structure = createMemo((): ProjectionStructureV1 | null => {
    const current = view();
    const at = roots();
    if (current === null || at === null) return null;
    expandedVersion();
    return buildProjectionStructureV1({
      index: current.index,
      roots: at.nodes,
      read: store.detail,
      expanded,
    });
  });
  createEffect(
    () => structure()?.needs ?? [],
    (needs) => {
      for (const node of needs) store.readFully(node);
    },
  );

  const visible = createMemo(() => {
    const current = structure();
    return current === null ? [] : projectionStructureVisibleRowsV1(current);
  });

  let lastJoin: ReadonlyMap<string, ProjectionRowJoinV1<Node>> | null = null;
  const join = createMemo((): ReadonlyMap<string, ProjectionRowJoinV1<Node>> | null => {
    lastJoin = structurePreviewJoinV1({
      held: options.preview?.live() ?? false,
      last: lastJoin,
      compute: () => {
        const current = view();
        const built = structure();
        if (current === null || built === null) return null;
        batch();
        const page = projectionStructurePageV1({
          graph: current.reply.graph,
          served: env.served(),
          observation: observation(),
          contains,
        });
        return joinProjectionStructureV1(page, built);
      },
    });
    return lastJoin;
  });

  const context = (): ProjectionStructureContextV1<Node> | null => {
    const current = view();
    const at = roots();
    return current === null || at === null
      ? null
      : {
          index: current.index,
          read: store.detail,
          roots: at.nodes,
          served: env.served(),
          observation: observation(),
          contains,
        };
  };

  /** The rebase request sent last; a state still waiting for another one sends it. */
  let rebaseSent: ApplicationProjectionRebaseRequestV1 | null = null;
  const follow = (): void => {
    const request = projectionRebaseToSendV1(state, rebaseSent);
    if (request === null) return;
    rebaseSent = request;
    void store.channel.rebase(request).then((reply) => {
      const now = untrack(context);
      // Not shown now: the next refresh sends it again.
      if (now === null) {
        if (rebaseSent === request) rebaseSent = null;
        return;
      }
      const step =
        state.moved?.phase === "following" && state.moved.request === request
          ? settleProjectionMovedSelectionV1(state, now, request, reply)
          : settleProjectionSelectionRebaseV1(state, now, request, reply);
      expand(step.expand);
      setState(step.state);
    });
  };
  const expand = (keys: readonly string[]): void => {
    if (!keys.some((key) => !expanded.has(key))) return;
    for (const key of keys) expanded.add(key);
    expandedChanged();
  };

  // Refresh the selection on every batch, graph read and served change, and carry a reveal as far as the reads go.
  createEffect(
    () => {
      selectionVersion();
      batch();
      const now = context();
      return now === null
        ? null
        : {
            from: state,
            ...advanceProjectionRevealV1(refreshProjectionStructureSelectionV1(state, now), now),
          };
    },
    (step) => {
      // Another effect of this flush chose an element: the step is of the selection before it.
      if (step === null || step.from !== state) return;
      for (const node of step.needs) store.readFully(node);
      expand(step.expand);
      setState(step.state);
      follow();
    },
  );

  let drawn: PageHighlight | undefined;
  const clear = (): void => {
    drawn?.dispose();
    drawn = undefined;
  };
  createEffect(
    (): readonly PageHighlightBox[] => {
      selectionVersion();
      const selection = state.selection;
      const rows = active() ? join() : null;
      if (selection === null || rows === null) return [];
      const label = projectionStructureLabelV1(selection.row.site.head).text;
      const preview = options.preview;
      const candidate =
        preview === undefined
          ? null
          : structurePreviewOutlineV1(preview.live(), selection.row.site.address.ref, (site) =>
              preview.nodes(site),
            );
      return (
        candidate ?? projectionStructureOutlineV1(selection, rows.get(selection.row.key))
      ).map((box) => ({
        nodes: box.roots,
        label: box.tone === "selected" ? label : "",
        tone: box.tone,
      }));
    },
    (boxes) => {
      if (boxes.length === 0) {
        clear();
        return;
      }
      drawn ??= createPageHighlight(document, "structure");
      drawn.show(boxes);
    },
  );
  onCleanup(clear);

  const basesNow = () => {
    const current = untrack(view);
    return current === null
      ? undefined
      : projectionStructureBasesV1({
          index: current.index,
          served: untrack(env.served),
          observation: untrack(observation),
        });
  };
  const select = (row: ProjectionStructureRowV1): void => {
    const bases = basesNow();
    if (bases !== undefined) setState(selectProjectionStructureRowV1(row, bases));
  };
  const toggle = (key: string): void => {
    if (!expanded.delete(key)) expanded.add(key);
    expandedChanged();
  };

  // A pick: select its declaration's node, then reveal its row under the tree's roots.
  const choose = (element: Element): boolean => {
    const current = untrack(view);
    const page = untrack(observation);
    if (current === null || page === undefined) {
      setNotice(PROJECTION_SELECT_MODE_REASON_TEXT["no-application"]);
      return false;
    }
    const resolution = page.resolve(element);
    const served = untrack(env.served);
    const pick = projectionPickNodeV1({ graph: current.reply.graph, served, resolution });
    if (pick.kind === "node") store.select(pick.node);
    setState(
      pickProjectionStructureV1(state, {
        node: element,
        resolution,
        bases: projectionStructureBasesV1({ index: current.index, served, observation: page }),
      }),
    );
    return true;
  };

  let stopPicker: (() => void) | undefined;
  const stopSelecting = (): void => {
    const stop = stopPicker;
    stopPicker = undefined;
    stop?.();
    setSelecting(false);
  };
  onCleanup(stopSelecting);
  // Hiding the tab ends select mode.
  createEffect(env.visible, (shownNow) => {
    if (!shownNow) stopSelecting();
  });
  const selectMode = createMemo(() => projectionSelectModeV1(observation()));
  const selectUnavailable = createMemo(() => {
    const mode = selectMode();
    return mode.kind === "available" ? null : PROJECTION_SELECT_MODE_REASON_TEXT[mode.reason];
  });
  // A page that stops offering select mode ends it: no click it takes could resolve.
  createEffect(selectMode, (mode) => {
    if (mode.kind === "unavailable") stopSelecting();
  });

  const parent = (): ProjectionStructureRowV1 | undefined => {
    selectionVersion();
    const key = state.selection?.row.key;
    const rows = structure()?.rows;
    const at = key === undefined ? undefined : rows?.get(key)?.parent;
    return at === null || at === undefined ? undefined : rows?.get(at);
  };

  const target = createMemo(
    (): ProjectionStructureTargetV1 | null => {
      selectionVersion();
      if (state.selection !== null)
        return {
          serial: state.selection.serial,
          address: state.selection.row.site.address,
          graph: state.selection.bases.graph,
        };
      const serial = projectionSelectionSerialV1(state);
      return serial === null ? null : { serial, address: null, graph: null };
    },
    { equals: sameTarget },
  );

  return {
    shown,
    roots,
    structure,
    visible,
    join,
    target,
    selection: () => {
      selectionVersion();
      return state;
    },
    isExpanded: (key) => {
      expandedVersion();
      return expanded.has(key);
    },
    toggle,
    select,
    parent,
    selectParent() {
      const row = untrack(parent);
      if (row !== undefined) select(row);
    },
    key(name, cursor) {
      if (!isProjectionStructureKeyV1(name)) return false;
      const action = projectionStructureKeyActionV1({
        visible: untrack(visible),
        selected: cursor?.at ?? state.selection?.row.key ?? null,
        expanded,
        key: name,
      });
      if (action?.kind === "select") (cursor === undefined ? select : cursor.to)(action.row);
      else if (action !== null) toggle(action.key);
      return true;
    },
    selecting,
    selectUnavailable,
    toggleSelect() {
      if (stopPicker !== undefined) {
        stopSelecting();
        return;
      }
      const mode = projectionSelectModeV1(installedPageObservation());
      if (mode.kind === "unavailable") {
        setNotice(PROJECTION_SELECT_MODE_REASON_TEXT[mode.reason]);
        return;
      }
      setNotice(null);
      // The picker keeps running after a pick: only toggling off, Esc or hiding the tab stops it.
      const drag = options.drag?.();
      stopPicker = startElementPicker(document, {
        label: pickLabel,
        cancel: stopSelecting,
        select: (element) => {
          choose(element);
        },
        selectable: (element) => pickerSelectable(document, element),
        ...(drag === undefined ? {} : { drag }),
      });
      setSelecting(true);
    },
    reveal(element) {
      setNotice(null);
      return choose(element);
    },
    notice,
    moveEvent(event) {
      // Applied while the view is hidden too: the next refresh follows the graph from it.
      const step = projectionSelectionMoveEventV1(state, event, untrack(context));
      expand(step.expand);
      setState(step.state);
      follow();
    },
  };
}
