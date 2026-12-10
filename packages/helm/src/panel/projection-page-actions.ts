/**
 * The Projection tab's page actions: "Ask about this" into the composer, navigating to a route and
 * highlighting the selected node on the page. The decisions are pure (`projection-page-links.ts`,
 * `projection-model.ts`); this binds them to the page and the tab's store. Picking elements is the
 * Structure view's select mode (`projection-structure-actions.ts`).
 *
 * - **Ask** adds chips to the draft of the conversation Helm shows: the page's one conversation
 *   selection (`helmPageSelection`), which the Helm panel binds to.
 * - **Highlight** is a toggle. While on and the tab shows, the selected node's renderings are drawn,
 *   recomputed when the selection, the graph, the served release or the running application
 *   changes; off, hidden or disposed, they are cleared.
 * - **Navigate** and turning the highlight on collapse an open side panel. The selection stays.
 *
 * Call under the tab's reactive owner.
 */
import { NODE_PICKS_MAX } from "@karst/chat/chat-pick";
import { createPageHighlight, type PageHighlight } from "@karst/chat/page-highlight";
import { pagePickOwner } from "@karst/chat/pick-owner";
import { installedPageObservation } from "@karst/client-runtime/page-observation";
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";

import { askAboutNodes } from "./composer";
import { projectionAskDroppedText, type ProjectionChipNode } from "./projection-model";
import {
  projectionNavigationFailedText,
  projectionPageHighlightV1,
  PROJECTION_HIGHLIGHT_REASON_TEXT,
  requestProjectionNavigationV1,
  type ProjectionPageHighlightReasonV1,
  type ProjectionServedReleaseV1,
} from "./projection-page-links";
import type { ProjectionStore } from "./projection-store";
import { helmPageSelection } from "./selection";
import { helmSidePanel } from "./side-panel";

export interface ProjectionPageEnvironment {
  readonly document: Document;
  /** Whether the tab shows. */
  readonly visible: Accessor<boolean>;
  /** The served release (history status `served`); null while none is, or before the first status. */
  readonly served: Accessor<ProjectionServedReleaseV1 | null>;
  /** History status `agentEditing`: a service conversation's turn holds the writer, so editing waits (D15). */
  readonly agentEditing: Accessor<boolean>;
}

/** The selected node's highlight: drawable, or the disabled button's tooltip. */
type ProjectionPageHighlight =
  | { readonly kind: "roots"; readonly renderings: readonly (readonly Node[])[] }
  | {
      readonly kind: "unavailable";
      readonly reason: ProjectionPageHighlightReasonV1;
      readonly text: string;
    };

export interface ProjectionPageActions {
  /** The last action's failure or caveat; the next action replaces it. */
  readonly notice: Accessor<string | null>;
  /** Add `nodes` as chips and show the Chat tab. */
  ask(nodes: readonly ProjectionChipNode[]): void;
  navigate(path: string): void;
  /** The selected node's highlight on the current page; null without a selection. */
  readonly highlight: Accessor<ProjectionPageHighlight | null>;
  readonly highlighting: Accessor<boolean>;
  toggleHighlight(): void;
  /** Read the page again: it can change under the tab without an event (an in-app navigation). */
  refreshPage(): void;
}

export function useProjectionPage(
  store: ProjectionStore,
  env: ProjectionPageEnvironment,
): ProjectionPageActions {
  const { document } = env;
  const [notice, setNotice] = createSignal<string | null>(null, { ownedWrite: true });
  const [highlighting, setHighlighting] = createSignal(false, { ownedWrite: true });
  const [pageTick, setPageTick] = createSignal(0, { ownedWrite: true });
  const refreshPage = (): void => {
    setPageTick((tick) => tick + 1);
  };
  onCleanup(pagePickOwner(document).watchApplication(refreshPage));

  const collapseSidePanel = (): void => {
    const side = helmSidePanel(document);
    if (side?.state() === "open") side.collapse();
  };

  // A new view object only on a graph read; detail and repair changes keep it.
  const view = createMemo(() => store.view());
  const compute = (): ProjectionPageHighlight | null => {
    const current = view();
    const node = store.selected();
    if (current === null || node === null || !current.index.rows.has(node)) return null;
    const value = projectionPageHighlightV1({
      graph: current.reply.graph,
      node,
      observation: installedPageObservation(),
      served: env.served(),
    });
    return value.kind === "roots"
      ? value
      : {
          kind: "unavailable",
          reason: value.reason,
          text: PROJECTION_HIGHLIGHT_REASON_TEXT[value.reason],
        };
  };
  const highlight = createMemo(() => {
    pageTick();
    return compute();
  });

  let drawn: PageHighlight | undefined;
  const clear = (): void => {
    drawn?.dispose();
    drawn = undefined;
  };
  createEffect(
    () => {
      if (!highlighting() || !env.visible()) return null;
      const value = highlight();
      const node = store.selected();
      return value?.kind === "roots" && node !== null
        ? { renderings: value.renderings, label: view()?.index.rows.get(node)?.name ?? node }
        : null;
    },
    (drawing) => {
      if (drawing === null) {
        clear();
        return;
      }
      drawn ??= createPageHighlight(document, "projection");
      drawn.show(
        drawing.renderings.map((nodes) => ({
          nodes,
          label: drawing.label,
          tone: "selected" as const,
        })),
      );
    },
  );
  onCleanup(clear);

  // Hiding the tab ends the highlight.
  createEffect(env.visible, (shown) => {
    if (!shown) setHighlighting(false);
  });

  return {
    notice,
    ask(nodes) {
      if (nodes.length === 0) return;
      const dropped = askAboutNodes({ conversationId: () => helmPageSelection().current() }, nodes);
      setNotice(projectionAskDroppedText(dropped, NODE_PICKS_MAX));
    },
    navigate(path) {
      if (!requestProjectionNavigationV1(document, path)) {
        setNotice(projectionNavigationFailedText(path));
        return;
      }
      setNotice(null);
      collapseSidePanel();
    },
    highlight,
    highlighting,
    toggleHighlight() {
      if (untrack(highlighting)) {
        setHighlighting(false);
        return;
      }
      // Decide on the page as it is now, not as the last read saw it.
      const now = untrack(compute);
      refreshPage();
      if (now === null) return;
      if (now.kind === "unavailable") {
        setNotice(now.text);
        return;
      }
      setNotice(null);
      setHighlighting(true);
      collapseSidePanel();
    },
    refreshPage,
  };
}
