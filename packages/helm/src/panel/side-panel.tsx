// The side panel: a shared Helm part that shows one owner's content beside Helm, over the
// application pane, without reflowing the application. It renders into the shell's
// `[data-helm-side]` host inside the Helm aside, so it stays Helm UI for page capture, the element
// picker and a partial preview's fence. The state machine is `side-panel-model.ts`.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { Button, IconButton } from "@karst/catalog";
import { createEffect, createSignal, onCleanup, Show, untrack, type Accessor } from "solid-js";

import { GripVertical, PanelLeftClose, PanelLeftOpen, X } from "@karst/catalog/icons";
import {
  closedSidePanel,
  nextSidePanel,
  sidePanelContentLeaves,
  SIDE_PANEL_MIN_WIDTH,
  SIDE_PANEL_WIDTH_STEP,
  sidePanelAvailable,
  sidePanelWidth,
  standaloneSidePanelWidth,
  type SidePanelEvent,
  type SidePanelState,
  type SidePanelView,
} from "./side-panel-model";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { HELM_SHELL_CHANGED_EVENT } from "./helm-shell";
import {
  createResizeDrag,
  snapResizeKey,
  snapResizeWidth,
  type ResizeTarget,
} from "./resize-handle";
import { HELM_STORAGE_KEYS, readStored, writeStored } from "./storage";
import { sidePanelBodyPaths, studioStripPaths } from "./dock-outline";
import { SectionSheet } from "./section-sheet";

export { SIDE_PANEL_MIN_WIDTH } from "./side-panel-model";

type SidePanelContent = () => JSX.Element;

/** The strip's width (`w-9`), the handle's compact value. */
const SIDE_PANEL_STRIP_WIDTH = 36;
const SIDE_PANEL_SNAP = { min: SIDE_PANEL_MIN_WIDTH, collapse: 30, expand: 20 } as const;

export interface HelmSidePanel {
  /**
   * Whether the viewport has room: width ≥ Helm's width + SIDE_PANEL_ROOM (560 px), or, for
   * `standalone` content, width ≥ that room.
   */
  readonly available: (standalone?: boolean) => boolean;
  /**
   * Show `content` for `owner`; replaces another owner's content. Unavailable, it stays closed.
   * `content` runs under the side panel's reactive owner, which outlives the caller's mount and
   * sees none of its contexts: the owner calls `close(owner)` in its own cleanup. With
   * `restoreFocus`, focus moves into the panel, and `restoreFocus` runs when this content leaves
   * while the panel holds the focus (`App.tsx:1523-1536`). `standalone` content shows without
   * Studio, from the viewport's left edge: opening it closes Studio, and it shows once Studio has
   * slid out; opening Studio closes it; it does not collapse. `fill` content fills the panel and scrolls inside itself, so it
   * reaches the panel's edge: no scrollbar gutter is reserved. `wide` content opens at the widest and
   * keeps its own width.
   */
  open(
    owner: string,
    title: string,
    content: () => JSX.Element,
    restoreFocus?: () => void,
    layout?: { readonly standalone?: boolean; readonly fill?: boolean; readonly wide?: boolean },
  ): void;
  /** To a strip; one click restores. */
  collapse(): void;
  /** From the strip; with `focus`, focus moves into the panel as on an `open` that asks for it. */
  restore(focus?: boolean): void;
  /** A no-op for an owner whose content isn't shown. */
  close(owner: string): void;
  readonly state: Accessor<SidePanelView>;
  /** The owner whose content is shown; null while closed. */
  readonly owner: Accessor<string | null>;
}

// The Helm chrome creates one panel per document; tab panels mounted by other `karst/helm` exports
// share the shell's one module instance, so they find it here.
const panels = new WeakMap<Document, HelmSidePanel>();
// Bumped as a panel registers or goes, so a lookup in a reactive scope sees a chrome that mounts
// after it (the embedded chat panel can mount first).
const [registrations, setRegistrations] = createSignal(0, { ownedWrite: true });

/** The document's side panel; null without the Helm chrome. */
export function helmSidePanel(document: Document): HelmSidePanel | null {
  registrations();
  return panels.get(document) ?? null;
}

/** The Helm chrome's geometry: whether Helm shows, and where its edge is. */
export interface HelmSidePanelGeometry {
  readonly helmOpen: Accessor<boolean>;
  /** Whether Studio is on screen: it stays true while Studio slides out. */
  readonly helmShown: Accessor<boolean>;
  /** Helm's shown width in px, which is the panel's left edge. */
  readonly helmWidth: Accessor<number>;
  readonly viewport: Accessor<number>;
}

/**
 * The panel's width: the one requested (stored per kind), held within the room `geometry` leaves.
 * `resize` sets it, `store` saves the width last set and `max` is the widest it can be. `wide`
 * content's starts at the widest until a resize; `standalone` content's is measured from the
 * viewport's left edge (`standaloneSidePanelWidth`).
 */
export function createSidePanelWidth(
  geometry: Pick<HelmSidePanelGeometry, "viewport" | "helmWidth">,
  kind: "shared" | "wide" | "standalone" = "shared",
): {
  readonly width: Accessor<number>;
  readonly max: Accessor<number>;
  resize(value: number): number;
  store(): void;
} {
  const key =
    kind === "wide"
      ? HELM_STORAGE_KEYS.sideWideWidth
      : kind === "standalone"
        ? HELM_STORAGE_KEYS.sideStandaloneWidth
        : HELM_STORAGE_KEYS.sideWidth;
  const initial = kind === "wide" ? Number.POSITIVE_INFINITY : Number.NaN;
  const storedWidth = Number(readStored(key) ?? initial);
  const [requested, setRequested] = createSignal(storedWidth, { ownedWrite: true });
  const held = (value: number): number =>
    kind === "standalone"
      ? standaloneSidePanelWidth(value, geometry.viewport())
      : sidePanelWidth(value, geometry.viewport(), geometry.helmWidth());
  // The last width a resize set. Solid 2 hands back the old value of a signal read right after its
  // write, so a store that read `width()` after a key's resize saved the width before the key.
  let latest: number | undefined;
  return {
    width: () => held(requested()),
    max: () => held(Number.POSITIVE_INFINITY),
    resize(value) {
      const next = held(value);
      setRequested(next);
      latest = next;
      return next;
    },
    store() {
      writeStored(key, String(latest ?? held(requested())));
    },
  };
}

/** Registers the document's panel and renders it into `host` (the shell's `[data-helm-side]`). */
export function HelmSidePanelHost(
  props: {
    readonly host: HTMLElement;
    /** Closes Studio without moving the focus: standalone content takes it. */
    readonly closeHelm: () => void;
  } & HelmSidePanelGeometry,
): JSX.Element {
  const host = untrack(() => props.host);
  const document = host.ownerDocument;
  const available = (): boolean => sidePanelAvailable(props.viewport(), props.helmWidth());
  const availableAlone = (): boolean => sidePanelAvailable(props.viewport(), 0);
  // The reducer reads `current`, so calls in one tick see each other's result before the signal flushes.
  let current: SidePanelState<SidePanelContent> = closedSidePanel(
    untrack(available),
    untrack(availableAlone),
  );
  const [state, setState] = createSignal(current, { ownedWrite: true });
  let root: HTMLDivElement | undefined;
  let closeButton: HTMLButtonElement | undefined;
  // The shown content's way back for the focus, set by an `open` that asked for it.
  let restoreFocus: (() => void) | undefined;
  // A focus asked for while the host is hidden (standalone content waits for Studio to slide out)
  // moves into the panel when it shows.
  let focusPending = false;
  const focusClose = (): void => {
    focusPending = true;
    queueMicrotask(() => {
      if (!focusPending || host.hidden) return;
      focusPending = false;
      closeButton?.focus();
    });
  };
  const dispatch = (event: SidePanelEvent<SidePanelContent>): void => {
    const next = nextSidePanel(current, event);
    if (next === current) return;
    if (sidePanelContentLeaves(current, next)) {
      focusPending = false;
      const restore = restoreFocus;
      restoreFocus = undefined;
      if (restore !== undefined && root?.contains(document.activeElement) === true)
        queueMicrotask(restore);
    }
    current = next;
    setState(next);
  };
  const panel: HelmSidePanel = {
    available: (standalone) => (standalone === true ? availableAlone() : available()),
    open: (owner, title, content, focus, layout) => {
      dispatch({ kind: "open", owner, title, content, ...layout });
      if (current.content !== content) return;
      if (current.standalone && untrack(props.helmOpen)) props.closeHelm();
      if (focus === undefined) return;
      restoreFocus = focus;
      focusClose();
    },
    collapse: () => dispatch({ kind: "collapse" }),
    restore: (focus) => {
      dispatch({ kind: "restore" });
      if (focus === true && current.view === "open") focusClose();
    },
    close: (owner) => dispatch({ kind: "close", owner }),
    state: () => state().view,
    owner: () => state().owner,
  };
  panels.set(document, panel);
  setRegistrations((count) => count + 1);
  onCleanup(() => {
    if (panels.get(document) !== panel) return;
    panels.delete(document);
    setRegistrations((count) => count + 1);
  });
  createEffect(
    () => ({ available: available(), availableAlone: availableAlone() }),
    (room) => dispatch({ kind: "available", ...room }),
  );
  // Opening Studio closes standalone content.
  createEffect(props.helmOpen, (open) => {
    if (open && current.standalone && current.owner !== null) panel.close(current.owner);
  });

  // Studio's edge, or the viewport's for standalone content.
  const edge = (): number => (state().standalone ? 0 : props.helmWidth());
  const room = { viewport: props.viewport, helmWidth: edge };
  const sharedWidth = createSidePanelWidth(room);
  const wideWidth = createSidePanelWidth(room, "wide");
  const standaloneWidth = createSidePanelWidth(room, "standalone");
  const sized = () =>
    state().standalone ? standaloneWidth : state().wide ? wideWidth : sharedWidth;
  const width = (): number => sized().width();
  // The viewport's height, which the body's outline beside Studio runs down.
  const view = document.defaultView;
  const [height, setHeight] = createSignal(view?.innerHeight ?? 0);
  const onViewportResize = (): void => {
    setHeight(view?.innerHeight ?? 0);
  };
  view?.addEventListener("resize", onViewportResize);
  onCleanup(() => view?.removeEventListener("resize", onViewportResize));
  const bodyPaths = () => sidePanelBodyPaths(width(), height());
  createEffect(
    () => state().view !== "closed" && (state().standalone ? !props.helmShown() : props.helmOpen()),
    (shown) => {
      host.hidden = !shown;
      if (shown && focusPending) focusClose();
    },
  );

  // The handle snaps the panel to its strip:
  // dragged 30 px under the minimum it collapses, dragged back within 20 px it opens at the minimum.
  const collapsed = (): boolean => state().view === "collapsed";
  const snapTo = (target: ResizeTarget): void => {
    // Standalone content has no strip: the handle stops at the minimum.
    if (target.compact && state().standalone) {
      sized().resize(SIDE_PANEL_MIN_WIDTH);
      return;
    }
    if (target.compact) {
      if (!collapsed()) panel.collapse();
      return;
    }
    if (collapsed()) panel.restore();
    sized().resize(target.width);
  };
  const drag = createResizeDrag({
    move: (clientX) => snapTo(snapResizeWidth(clientX - edge(), collapsed(), SIDE_PANEL_SNAP)),
    end: () => {
      if (!collapsed()) sized().store();
    },
  });
  onCleanup(drag.dispose);
  const maxWidth = (): number => sized().max();
  const onKeyDown = (event: KeyboardEvent): void => {
    const target = snapResizeKey(
      event,
      width(),
      collapsed(),
      { min: SIDE_PANEL_MIN_WIDTH, max: maxWidth(), step: SIDE_PANEL_WIDTH_STEP },
      "ArrowRight",
    );
    if (target === null) return;
    event.preventDefault();
    snapTo(target);
    if (!target.compact) sized().store();
  };

  // Standalone and shown, the panel's width (`data-standalone-edge`), where the dock's part starts.
  createEffect(
    () => ({
      shown: state().standalone && state().view !== "closed" && !props.helmShown(),
      collapsed: collapsed(),
      width: width(),
    }),
    (now) => {
      const edge = now.shown ? root?.getBoundingClientRect().width : undefined;
      if (edge === undefined) delete host.dataset.standaloneEdge;
      else host.dataset.standaloneEdge = String(Math.round(edge));
      document.dispatchEvent(new CustomEvent(HELM_SHELL_CHANGED_EVENT));
    },
  );

  // Collapse and restore remove the focused button, so focus moves to its counterpart once rendered.
  let restoreButton: HTMLButtonElement | undefined;
  let collapseButton: HTMLButtonElement | undefined;
  const collapse = (): void => {
    panel.collapse();
    queueMicrotask(() => restoreButton?.focus());
  };
  const restore = (): void => {
    panel.restore();
    queueMicrotask(() => collapseButton?.focus());
  };

  return (
    <>
      <div
        ref={(element: HTMLDivElement) => {
          root = element;
        }}
        data-helm-side-panel=""
        data-state={state().view}
        // Open beside Studio, its header is seamless with Studio's: it casts only its right shadow
        // and is clipped at its left edge; the body's borders and shadow are drawn over it below.
        // Collapsed beside Studio it has both borders; standalone content starts at the viewport's
        // left edge.
        class={
          state().standalone
            ? "fixed inset-y-0 z-50 flex border-r border-border bg-sidebar text-sidebar-foreground font-sans shadow-[1px_0_8px_rgb(0_0_0/0.04)] dark:shadow-[1px_0_12px_rgb(0_0_0/0.25)]"
            : state().view === "open"
              ? "fixed inset-y-0 z-50 flex border-r border-border bg-sidebar text-sidebar-foreground font-sans shadow-[1px_0_8px_rgb(0_0_0/0.04)] [clip-path:inset(0_-24px_0_0)] dark:shadow-[1px_0_12px_rgb(0_0_0/0.25)]"
              : "fixed inset-y-0 z-50 flex border-x border-border bg-sidebar text-sidebar-foreground font-sans shadow-[1px_0_8px_rgb(0_0_0/0.04)] dark:shadow-[1px_0_12px_rgb(0_0_0/0.25)]"
        }
        style={{ left: `${edge()}px` }}
      >
        <Show when={state().view === "collapsed"}>
          <Button
            ref={(element: HTMLButtonElement) => {
              restoreButton = element;
            }}
            type="button"
            variant="unstyled"
            data-helm-side-action="restore"
            aria-label={`Show ${state().title}`}
            class="flex h-full w-9 flex-col items-center justify-start gap-2 rounded-none px-0 py-3"
            onClick={restore}
          >
            <PanelLeftOpen />
            <span class="text-xs [writing-mode:vertical-rl]">{state().title}</span>
          </Button>
        </Show>
        {/* Collapsing hides the content without unmounting it, so restoring keeps the owner's view. */}
        <section
          aria-label={state().title}
          // Clipped: the header's sheet is drawn past its edges, over the panel's border.
          class={state().view === "open" ? "flex min-w-0 flex-col overflow-clip" : "hidden"}
          style={{ width: `${width()}px` }}
        >
          {/* Behind the content, whose shadow falls up onto it, as Studio's header and strips are. */}
          <header class="relative z-10 flex h-15 shrink-0 items-center gap-1 px-3">
            {/* Beside Studio the body's outline and shadow are drawn over the panel (`bodyPaths`). */}
            <Show when={state().standalone}>
              <SectionSheet paths={studioStripPaths} />
            </Show>
            <h2 class="min-w-0 flex-1 truncate text-sm font-semibold">{state().title}</h2>
            <Show when={!state().standalone}>
              <IconButton
                ref={(element: HTMLButtonElement) => {
                  collapseButton = element;
                }}
                variant="ghost"
                label="Collapse panel"
                tooltipMarks={HELM_OVERLAY_MARKS}
                data-helm-side-action="collapse"
                onClick={collapse}
              >
                <PanelLeftClose />
              </IconButton>
            </Show>
            <IconButton
              ref={(element: HTMLButtonElement) => {
                closeButton = element;
              }}
              variant="ghost"
              label="Close panel"
              tooltipMarks={HELM_OVERLAY_MARKS}
              data-helm-side-action="close"
              onClick={() => {
                const owner = current.owner;
                if (owner !== null) panel.close(owner);
              }}
            >
              <X />
            </IconButton>
          </header>
          {/* `SIDE_PANEL_SCROLLER`: the activity panel follows its content's growth here. Beside
            Studio it is clipped to the body's shape, so content stays inside the rounded top. */}
          <div
            data-helm-side-scroll=""
            style={{
              "clip-path": state().standalone ? undefined : `path("${bodyPaths().clip}")`,
            }}
            class={
              state().fill
                ? "chat-messages-scroll relative flex min-h-0 flex-1 flex-col overflow-auto"
                : "chat-messages-scroll relative flex min-h-0 flex-1 flex-col overflow-auto [scrollbar-gutter:stable]"
            }
          >
            <Show when={state().content} keyed>
              {(content: SidePanelContent) => content()}
            </Show>
          </div>
        </section>
        <Show when={state().view !== "closed"}>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize panel"
            tabindex={0}
            aria-valuemin={state().standalone ? SIDE_PANEL_MIN_WIDTH : SIDE_PANEL_STRIP_WIDTH}
            aria-valuemax={maxWidth()}
            aria-valuenow={collapsed() ? SIDE_PANEL_STRIP_WIDTH : width()}
            aria-valuetext={collapsed() ? "Collapsed to a strip" : `${String(width())} px`}
            data-helm-side-resize=""
            // Over the panel's inner edge, taking no width, so the header's edge line reaches the edge;
            // the grip straddles the edge line, as Studio's handle's does.
            class="absolute inset-y-0 right-0 z-20 flex w-[2px] touch-none cursor-col-resize items-center hover:bg-sidebar-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onPointerDown={drag.onPointerDown}
            onPointerMove={drag.onPointerMove}
            onPointerUp={drag.onPointerEnd}
            onPointerCancel={drag.onPointerEnd}
            onLostPointerCapture={drag.onPointerEnd}
            onKeyDown={onKeyDown}
          >
            <div class="absolute right-[-0.5px] flex h-4 w-3 translate-x-1/2 items-center justify-center rounded-sm border bg-border">
              <GripVertical class="size-2.5" />
            </div>
          </div>
        </Show>
      </div>
      {/* Beside Studio, the body's shadow and outline (`sidePanelBodyPaths`), after the panel so
        above it: the shadow is cast by the body's shape and kept off it, so it falls on the header
        and, past the left border, on Studio, fading evenly round the curve. */}
      <Show when={!state().standalone && state().view === "open"}>
        <svg
          aria-hidden="true"
          class="pointer-events-none fixed top-0 z-50 h-full overflow-visible drop-shadow-[0_-1px_4px_rgb(0_0_0/0.04)] dark:drop-shadow-[0_-1px_6px_rgb(0_0_0/0.25)]"
          style={{
            left: `${edge()}px`,
            width: `${width()}px`,
            "clip-path": `path(evenodd, "${bodyPaths().shade}")`,
          }}
        >
          <path d={bodyPaths().body} class="fill-sidebar" />
        </svg>
        <svg
          aria-hidden="true"
          class="pointer-events-none fixed top-0 z-50 h-full overflow-visible"
          style={{ left: `${edge()}px`, width: `${width()}px` }}
        >
          <path d={bodyPaths().edge} fill="none" stroke-width="1" class="stroke-border" />
        </svg>
      </Show>
    </>
  );
}
