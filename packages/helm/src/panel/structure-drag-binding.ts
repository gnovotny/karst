/**
 * The Structure drag (§7.5, `structure-drag.ts`) bound to the page, the tree and the inspector
 * session. The decisions are the pure module's; this reads the DOM for hits and boxes, sends the
 * checks, draws the indicator and hands a drop to `StructureInspectorSession.dropMove`.
 *
 * - **Canvas** (D20). The picker's `drag` option: a press inside a rendering of the selected row
 *   (`structureDragPressedRootV1`) while Pick runs, past the picker's threshold. Any other press
 *   stays a pick. Pointer capture goes to one Helm-owned element,
 *   `data-helm-element-picker="drag"`: a connected 0×0 fixed element with pointer events on. At
 *   0×0 it is under no point, so `elementsFromPoint` never returns it, and with pointer events on,
 *   a captured pointer's events reach it without relying on how a browser treats capture on a
 *   `pointer-events: none` element. The element-to-row lookup is built when the drag starts and
 *   again when the tree's graph moves.
 * - **Tree.** A press on the selected row (`structure-drag-press.ts`): past 4px it captures the
 *   pointer on that row; the row under the pointer and its box give the candidate. Esc cancels at
 *   window capture, before the picker sees it.
 * - **Handle** (`structure-page-handle.tsx`). The canvas drag without Pick: the press is the tree's
 *   (`structure-drag-press.ts`) over the handle's own events, and the drag starts from the selected
 *   rendering's root as a press on it does.
 * - **Indicator.** The hovered candidate is drawn on the hit element through
 *   `createPageHighlight(document, "drag")` (a canvas drag) and on the hovered tree row
 *   (`indicator`), redrawn only when it changes.
 * - **Stale.** A check refused for a moved basis (KST_SOURCE_TARGET_STALE) has the graph read again (`refresh`).
 */
import type { ElementPickerDrag } from "@karst/chat/element-picker";
import { createPageHighlight, type PageHighlight } from "@karst/chat/page-highlight";
import { pickableElement } from "@karst/chat/page-picks";
import { installedPageObservation } from "@karst/client-runtime/page-observation";
import { createEffect, createSignal, onCleanup, untrack, type Accessor } from "solid-js";

import type { ProjectionStructureRowV1 } from "./projection-structure";
import type { ProjectionStructureActions } from "./projection-structure-actions";
import {
  startStructureDragV1,
  structureDragHitV1,
  structureDragNoticeSettledV1,
  structureDragNoticeShownV1,
  structureDragStartRefusedTextV1,
  structureDragNoticeV1,
  structureDragPressedRootV1,
  structureDragRowOfV1,
  structureDropPositionV1,
  type StructureDragCandidateV1,
  type StructureDragEndV1,
  type StructureDragExactV1,
  type StructureDragIndicatorV1,
  type StructureDragNoticeStampV1,
  type StructureDragNoticeV1,
  type StructureDragStepV1,
  type StructureDragV1,
} from "./structure-drag";
import { startStructurePressV1, type StructurePressInputV1 } from "./structure-drag-press";
import type { StructureInspectorSession } from "./structure-inspector-session";
import { swallowKeyup } from "./structure-page-text";

export interface StructureDragBinding {
  /** The picker's drag option. */
  readonly picker: ElementPickerDrag;
  /** A `pointerdown` on a tree row: it drags when the row is selected and the pointer moves past the threshold. */
  treePress(row: ProjectionStructureRowV1, element: HTMLElement, event: PointerEvent): void;
  /**
   * A `pointerdown` on the page handle: past the threshold it is the canvas drag of `root`, the
   * selected rendering's root then. Returns its stop, which cancels a running drag.
   */
  handlePress(
    root: () => Element | null,
    targets: Pick<StructurePressInputV1, "window" | "document" | "element">,
    event: PointerEvent,
  ): () => void;
  /** The hovered candidate's indicator while a drag runs. */
  readonly indicator: Accessor<StructureDragIndicatorV1 | null>;
  /** Why the last drag saved nothing, or why it could not start, until the person does something else. */
  readonly notice: Accessor<string | null>;
  /** Where the pointer is while a tree drag runs, and the dragged row's label: the chip follows it. */
  readonly pointer: Accessor<StructureDragPointerV1 | null>;
}

export interface StructureDragPointerV1 {
  readonly x: number;
  readonly y: number;
  readonly label: string;
}

/** The tree row attribute that names its row key (`projection-structure-view.tsx` writes it). */
const STRUCTURE_DRAG_ROW_KEY_ATTRIBUTE = "data-projection-structure-key";

type RowLookup = (node: Node, resolution: StructureDragExactV1) => string | undefined;

const contains = (outer: Node, inner: Node): boolean => outer !== inner && outer.contains(inner);

/** Whether two indicators draw the same. */
const sameIndicator = (
  left: StructureDragIndicatorV1 | null,
  right: StructureDragIndicatorV1 | null,
): boolean =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.row === right.row &&
    left.position === right.position &&
    left.tone === right.tone &&
    left.status === right.status &&
    left.label === right.label);

/** Call under the tab's reactive owner. */
export function useStructureDrag(input: {
  readonly document: Document;
  readonly actions: ProjectionStructureActions;
  readonly inspector: StructureInspectorSession;
  /** Read the graph again (`ProjectionStore.refresh`). */
  readonly refresh: () => void;
}): StructureDragBinding {
  const { document, actions, inspector } = input;
  const [indicator, setIndicator] = createSignal<StructureDragIndicatorV1 | null>(null, {
    ownedWrite: true,
    equals: sameIndicator,
  });
  const [kept, setKept] = createSignal<StructureDragNoticeV1 | null>(null, { ownedWrite: true });
  const stamp = (): StructureDragNoticeStampV1 => {
    const context = inspector.dragContext();
    const gesture = inspector.gesture();
    return {
      owner: context.owner,
      graph: context.graph,
      gesture: gesture.phase === "idle" ? null : gesture.gesture.request.requestId,
    };
  };
  const setNotice = (text: string | null): void => {
    setKept(text === null ? null : { text, at: untrack(stamp) });
  };
  const notice = (): string | null => structureDragNoticeShownV1(kept(), stamp());
  // A refused start's notice is bound to the graph its blocking save left, once that is read.
  createEffect(
    () => structureDragNoticeSettledV1(kept(), stamp(), inspector.dragContext().blocked),
    (settled) => {
      if (settled !== untrack(kept)) setKept(settled);
    },
  );
  const [pointer, setPointer] = createSignal<StructureDragPointerV1 | null>(null, {
    ownedWrite: true,
  });

  let current: {
    readonly drag: StructureDragV1;
    hit: Element | null;
    graph: string | null;
    rowOf: RowLookup | undefined;
  } | null = null;
  let drawn: { readonly shown: StructureDragIndicatorV1 | null; readonly hit: Element | null } = {
    shown: null,
    hit: null,
  };
  let highlight: PageHighlight | undefined;
  let capture: HTMLElement | undefined;
  let stopPress: (() => void) | undefined;

  const lookup = (): RowLookup | undefined => {
    const join = untrack(actions.join);
    const built = untrack(actions.structure);
    return join === null || built === null ? undefined : structureDragRowOfV1(join, built.rows);
  };

  const draw = (): void => {
    const shown = current?.drag.indicator() ?? null;
    const hit = shown === null ? null : (current?.hit ?? null);
    if (sameIndicator(shown, drawn.shown) && hit === drawn.hit) return;
    drawn = { shown, hit };
    setIndicator(shown);
    if (shown === null || hit === null) {
      highlight?.show([]);
      return;
    }
    highlight ??= createPageHighlight(document, "drag");
    highlight.show([
      {
        nodes: [hit],
        label: shown.label,
        tone: shown.tone,
        ...(shown.line === undefined ? {} : { line: shown.line }),
      },
    ]);
  };

  /** Send a step's check; its reply goes back to the drag that asked. */
  const run = (drag: StructureDragV1, step: StructureDragStepV1): void => {
    if (step.stale) input.refresh();
    const request = step.check;
    if (request === null) return;
    void inspector.channel.check(request).then((reply) => {
      run(drag, drag.reply(request, reply));
      if (current?.drag === drag) draw();
    });
  };

  const begin = (source: ProjectionStructureRowV1, page: boolean): StructureDragV1 | null => {
    if (current !== null) return null;
    const context = untrack(inspector.dragContext);
    const start = startStructureDragV1({
      source,
      selected: untrack(actions.selection).selection?.row.key ?? null,
      context,
      plan: (intent) => untrack(() => inspector.movePlan(intent)),
    });
    if (start.kind === "refused") {
      if (start.reason !== "not-selected")
        setKept({
          text: structureDragStartRefusedTextV1(start.reason),
          at: untrack(stamp),
          start: true,
        });
      return null;
    }
    setNotice(null);
    current = {
      drag: start.drag,
      hit: null,
      graph: context.graph,
      rowOf: page ? lookup() : undefined,
    };
    return start.drag;
  };

  const hover = (candidate: StructureDragCandidateV1 | null, hit: Element | null): void => {
    const now = current;
    if (now === null) return;
    now.hit = hit;
    // The session reads the facts the candidate's plan waits for, and its change plans it again.
    inspector.hoverMove(candidate === null ? null : { kind: "to", ...candidate });
    run(now.drag, now.drag.hover(candidate));
    draw();
  };

  const finish = (end: StructureDragEndV1): void => {
    current = null;
    setPointer(null);
    inspector.hoverMove(null);
    draw();
    setNotice(
      structureDragNoticeV1(end, end.kind === "send" ? inspector.dropMove(end) : undefined),
    );
  };

  // A new basis, graph, owner, block, tree, move mode or facts read: the verdicts and the plan follow.
  createEffect(
    () => inspector.dragContext(),
    (context) => {
      const now = current;
      if (now === null) return;
      if (context.graph !== now.graph) {
        // The hit element's row is of the old build; the lookup is rebuilt for the new one.
        now.graph = context.graph;
        now.hit = null;
        if (now.rowOf !== undefined) now.rowOf = lookup();
      }
      run(now.drag, now.drag.context(context));
      draw();
    },
  );

  const captureElement = (): HTMLElement => {
    if (capture?.isConnected !== true) {
      capture = document.createElement("div");
      capture.setAttribute("data-helm-element-picker", "drag");
      capture.setAttribute("aria-hidden", "true");
      capture.style.cssText =
        "position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;cursor:grabbing";
      document.body.append(capture);
    }
    return capture;
  };
  onCleanup(() => {
    stopPress?.();
    if (current !== null) {
      current.drag.cancel("stopped");
      current = null;
      inspector.hoverMove(null);
    }
    capture?.remove();
    highlight?.dispose();
  });

  const pageMove = (event: PointerEvent): void => {
    const observation = installedPageObservation();
    const rowOf = current?.rowOf;
    const rows = untrack(actions.structure)?.rows;
    if (observation === undefined || rowOf === undefined || rows === undefined) {
      hover(null, null);
      return;
    }
    const hit = structureDragHitV1({
      elements: document.elementsFromPoint(event.clientX, event.clientY),
      resolve: (element) => observation.resolve(element),
      admit: (element, resolution) => pickableElement(document, true, element, resolution),
      rowOf,
    });
    const destination = hit.kind === "row" ? rows.get(hit.row) : undefined;
    if (hit.kind !== "row" || destination === undefined) {
      hover(null, null);
      return;
    }
    hover(
      {
        destination,
        position: structureDropPositionV1(event.clientY, hit.element.getBoundingClientRect()),
      },
      hit.element,
    );
  };

  const picker: ElementPickerDrag = {
    start(element) {
      const selection = untrack(actions.selection).selection;
      if (selection === null) return null;
      // A press inside a rendering of the selected row drags it (D20); any other press is a pick.
      const root = structureDragPressedRootV1({
        pressed: element,
        rendered: selection.rendered,
        join: untrack(actions.join)?.get(selection.row.key),
        contains,
      });
      const source = untrack(actions.structure)?.rows.get(selection.row.key);
      if (root === undefined || source === undefined || begin(source, true) === null) return null;
      return captureElement();
    },
    move: pageMove,
    drop() {
      if (current !== null) finish(current.drag.drop());
    },
    cancel(reason) {
      if (current !== null) finish(current.drag.cancel(reason));
    },
  };

  const treeMove = (root: Document | ShadowRoot, at: PointerEvent, label: string): void => {
    setPointer({ x: at.clientX, y: at.clientY, label });
    const hovered = root
      .elementFromPoint(at.clientX, at.clientY)
      ?.closest(`[${STRUCTURE_DRAG_ROW_KEY_ATTRIBUTE}]`);
    const key = hovered?.getAttribute(STRUCTURE_DRAG_ROW_KEY_ATTRIBUTE);
    const destination =
      key === null || key === undefined ? undefined : untrack(actions.structure)?.rows.get(key);
    hover(
      hovered === null || hovered === undefined || destination === undefined
        ? null
        : {
            destination,
            position: structureDropPositionV1(at.clientY, hovered.getBoundingClientRect()),
          },
      null,
    );
  };

  const treePress = (
    row: ProjectionStructureRowV1,
    element: HTMLElement,
    event: PointerEvent,
  ): void => {
    if (event.button !== 0 || !event.isPrimary || current !== null || stopPress !== undefined)
      return;
    if (untrack(actions.selection).selection?.row.key !== row.key) return;
    // No text selection or native drag from the row; the tree's click still focuses it.
    event.preventDefault();
    const owner = element.ownerDocument;
    const root = element.getRootNode() as Document | ShadowRoot;
    let drag: StructureDragV1 | null = null;
    stopPress = startStructurePressV1({
      window: owner.defaultView!,
      document: owner,
      element,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      begin: () => {
        drag = begin(untrack(actions.structure)?.rows.get(row.key) ?? row, false);
        return drag !== null;
      },
      move: (at) => treeMove(root, at, row.label.text),
      end: (how) => {
        const ending = drag;
        if (ending !== null) finish(how === "drop" ? ending.drop() : ending.cancel(how));
      },
      done: () => {
        stopPress = undefined;
      },
    });
  };

  const handlePress: StructureDragBinding["handlePress"] = (root, targets, event) => {
    if (event.button !== 0 || !event.isPrimary || current !== null || stopPress !== undefined)
      return () => undefined;
    let pressed = true;
    const stop = startStructurePressV1({
      ...targets,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      begin: () => {
        const element = root();
        return element !== null && picker.start(element, event) !== null;
      },
      move: pageMove,
      end: (how) => {
        if (how === "drop") picker.drop(event);
        else picker.cancel(how);
        if (how === "escape") swallowKeyup(document.defaultView!, "Escape");
      },
      done: () => {
        pressed = false;
        stopPress = undefined;
      },
    });
    stopPress = stop;
    return () => {
      if (!pressed) return;
      stop();
      picker.cancel("stopped");
    };
  };

  return { picker, treePress, handlePress, indicator, notice, pointer };
}
