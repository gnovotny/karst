// Helm's host for a turn's activity: the `ActivityPanelContext` value (`@karst/chat/transcript`)
// over the document's side panel, whose one slot it shares with Projection. Each chat panel body has
// its own owner, since the standalone and the embedded panel coexist. The content the transcript
// hands over carries its own contexts; this module opens, restores and closes it by the rules in
// `activity-panel-model.ts`.

import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, onCleanup, onSettled, untrack, type Accessor } from "solid-js";

import type { ActivityPanel } from "@karst/chat/transcript";
import { createBottomFollower } from "@karst/chat/follow-bottom";
import { HELM_SHELL_CHANGED_EVENT, helmTabVisible } from "./helm-shell";
import type { HelmSidePanel } from "./side-panel";
import { SIDE_PANEL_SCROLLER } from "./side-panel-model";
import {
  ACTIVITY_PANEL_TITLE,
  activityPanelAction,
  activityPanelEscape,
  activityPanelStays,
  OPEN_HELM_OVERLAY,
  type ActivityPanelBasis,
} from "./activity-panel-model";

let owners = 0;

/**
 * The turn's content, followed in the side panel's scroller as the turn grows
 * (`BuildDetails.tsx:1123-1148`): it starts at the bottom of a running turn and at the top of a
 * finished one. The content's root is the transcript's `[data-activity-panel]`.
 */
function followedContent(
  document: Document,
  content: () => JSX.Element,
  live: () => boolean,
): () => JSX.Element {
  return () => {
    const follower = createBottomFollower({ following: untrack(live) });
    createEffect(live, follower.working);
    onSettled(() => {
      const scroller = document.querySelector<HTMLElement>(SIDE_PANEL_SCROLLER);
      const root = scroller?.querySelector<HTMLElement>(":scope > [data-activity-panel]");
      if (scroller == null || root == null) return;
      // The scroller is the side panel's and stays mounted: a finished turn starts at the top,
      // wherever the previous content left it.
      if (!untrack(live)) scroller.scrollTop = 0;
      follower.ref(scroller);
      follower.content(root);
    });
    return content();
  };
}

/**
 * One chat panel body's activity panel, or the dock card's (`standalone`: it shows without Studio,
 * and the Chat tab's visibility does not close it). It closes its content when the body goes, and
 * on `close` (the dock collapsed or minimized).
 */
export function createActivityPanel(options: {
  readonly document: Document;
  /** The document's side panel (`helmSidePanel`); reactive, as the chrome may register it later. */
  readonly side: () => HelmSidePanel | null;
  readonly basis: Accessor<ActivityPanelBasis>;
  /** Where the focus goes when the trigger it should return to is gone: the composer's input. */
  readonly fallbackFocus: () => void;
  readonly standalone?: boolean;
}): ActivityPanel & { readonly close: () => void } {
  const { document, side } = options;
  const standalone = options.standalone === true;
  const owner = `activity:${String((owners += 1))}`;
  const [turn, setTurn] = createSignal<string | null>(null, { ownedWrite: true });
  let opened: ActivityPanelBasis | null = null;
  const shown = (): string | null => {
    const key = turn();
    return key !== null && side()?.owner() === owner ? key : null;
  };
  const close = (): void => {
    side()?.close(owner);
  };

  const [chatVisible, setChatVisible] = createSignal(helmTabVisible(document, "chat"), {
    ownedWrite: true,
  });
  const shellChanged = (): void => {
    setChatVisible(helmTabVisible(document, "chat"));
  };
  document.addEventListener(HELM_SHELL_CHANGED_EVENT, shellChanged);
  onCleanup(() => {
    document.removeEventListener(HELM_SHELL_CHANGED_EVENT, shellChanged);
    close();
  });

  createEffect(
    () =>
      shown() !== null &&
      opened !== null &&
      !activityPanelStays(opened, {
        ...options.basis(),
        chatVisible: standalone || chatVisible(),
      }),
    (leave) => {
      if (leave) close();
    },
  );

  const frame = document.defaultView;
  createEffect(
    () => shown() !== null && side()?.state() === "open",
    (active) => {
      if (!active || frame === null) return;
      const onKeyDown = (event: KeyboardEvent): void => {
        if (activityPanelEscape(event, document.querySelector(OPEN_HELM_OVERLAY) !== null)) close();
      };
      frame.addEventListener("keydown", onKeyDown);
      return () => frame.removeEventListener("keydown", onKeyDown);
    },
  );

  return {
    sidebar: true,
    available: () => side()?.available(standalone) ?? false,
    shown,
    view: (key, content, restoreFocus, live) => {
      const panel = side();
      if (panel === null) return;
      switch (
        activityPanelAction(
          { view: panel.state(), owner: panel.owner() },
          { owner, turn: turn() },
          key,
        )
      ) {
        case "none":
          return;
        case "restore":
          panel.restore(true);
          return;
        case "open":
          opened = options.basis();
          setTurn(key);
          // A turn that left the transcript leaves no trigger to return to.
          panel.open(
            owner,
            ACTIVITY_PANEL_TITLE,
            followedContent(document, content, live),
            () => {
              restoreFocus();
              const active = document.activeElement;
              if (active === null || active === document.body) options.fallbackFocus();
            },
            { standalone },
          );
      }
    },
    release: (key) => {
      if (shown() === key) close();
    },
    close,
  };
}
