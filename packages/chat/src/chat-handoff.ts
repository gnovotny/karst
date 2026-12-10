// Chat handoff: when an accepted source change removes an application chat the reader could see,
// the chat flies into Helm, so it reads as moved, not gone. Plain TS without JSX.
//
// An unmount alone says nothing: a patch can remount a transcript, a route or the application's own
// state can hide it. So only a removal inside an application change counts, and the decision waits
// until that change settled: a transcript of the same conversation mounted again (the starter
// re-opens its chat in `onSettled`) keeps the chat where it is.
//
// - `begin`: the shell is about to change the application's DOM. Each visible transcript is
//   measured and cloned now, while it still shows what the reader saw.
// - A transcript disposed between `begin` and the decision leaves its clone at its old box (a
//   ghost) in the same task, so no frame shows the chat missing.
// - `end`: once no change is open, wait until the application settled (a frame, then any
//   `conversations.open` still pending, then a frame), then decide per ghost: a transcript of its
//   conversation is mounted again (drop it), the change failed (fade it), else Helm shows the
//   conversation and the ghost scales down and fades out on its way to the conversation selector.

/**
 * Shows a conversation the application stopped showing: Helm opens on its Chat tab and selects the
 * conversation when its selected one is none or has no messages. Without Helm nothing listens.
 */
export const HELM_SHOW_CONVERSATION_EVENT = "host:helm-show-conversation";
export interface HelmShowConversationDetail {
  readonly conversationId: string;
}

/**
 * Document event the browser shell dispatches around each change of the application's DOM by an
 * installed release or source preview. Every `begin` is followed by one `end`. The name is the
 * contract (the shell restates it).
 */
export const APPLICATION_CHANGE_EVENT = "host:application-change";

export type ApplicationChangeDetail =
  | { readonly phase: "begin" }
  | { readonly phase: "end"; readonly committed: boolean };

/** The longest the decision waits for pending opens after a change ended. */
const SETTLE_MAX_MS = 2000;
const FLIGHT_MS = 1000;
const FADE_MS = 160;
const HELD_OPACITY = "0.92";

interface Snapshot {
  readonly conversationId: string;
  /** The transcript's box, clipped to the viewport. */
  readonly box: DOMRect;
  /** The clone's offset inside the box: a transcript taller than the viewport keeps its position. */
  readonly offset: { readonly x: number; readonly y: number; readonly width: number };
  readonly clone: HTMLElement;
  /** Each chat log's `scrollTop`, in document order: a clone starts scrolled to the top. */
  readonly scrolls: readonly number[];
  readonly style: { readonly font: string; readonly color: string };
}

interface Ghost {
  readonly conversationId: string;
  readonly element: HTMLElement;
  readonly box: DOMRect;
}

export interface ChatHandoff {
  /** Follows a mounted transcript's root. Returns the call its disposal makes. */
  track(element: HTMLElement, conversationId: () => string | undefined): () => void;
  /** Counts a `conversations.open` until it settles. */
  opening(pending: Promise<unknown>): void;
}

/** The chat logs a transcript scrolls in (`chat.tsx`). */
const LOG = "[data-chat-log]";

const frame = (view: Window): Promise<void> =>
  new Promise((resolve) => {
    view.requestAnimationFrame(() => resolve());
  });

function delay(view: Window, ms: number): Promise<void> {
  return new Promise((resolve) => {
    view.setTimeout(resolve, Math.max(0, ms));
  });
}

function snapshot(
  view: Window,
  element: HTMLElement,
  conversationId: string,
): Snapshot | undefined {
  const rect = element.getBoundingClientRect();
  const left = Math.max(rect.left, 0);
  const top = Math.max(rect.top, 0);
  const right = Math.min(rect.right, view.innerWidth);
  const bottom = Math.min(rect.bottom, view.innerHeight);
  // Not visible: nothing to carry.
  if (right - left < 1 || bottom - top < 1) return undefined;
  const clone = element.cloneNode(true) as HTMLElement;
  for (const node of [
    clone,
    ...clone.querySelectorAll("[id], [data-conversation-transcript], [role], [aria-live]"),
  ]) {
    node.removeAttribute("id");
    node.removeAttribute("data-conversation-transcript");
    node.removeAttribute("role");
    node.removeAttribute("aria-live");
  }
  const computed = view.getComputedStyle(element);
  return {
    conversationId,
    box: new DOMRect(left, top, right - left, bottom - top),
    offset: { x: rect.left - left, y: rect.top - top, width: rect.width },
    clone,
    scrolls: [...element.querySelectorAll(LOG)].map((log) => log.scrollTop),
    style: { font: computed.font, color: computed.color },
  };
}

function place(document: Document, held: Snapshot): HTMLElement {
  const ghost = document.createElement("div");
  ghost.setAttribute("data-chat-handoff", held.conversationId);
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  const { box, offset, style } = held;
  ghost.style.cssText = [
    "position:fixed",
    "margin:0",
    "padding:0",
    "overflow:hidden",
    "pointer-events:none",
    "z-index:50",
    "box-sizing:border-box",
    "transform-origin:0 0",
    `opacity:${HELD_OPACITY}`,
    `left:${String(box.left)}px`,
    `top:${String(box.top)}px`,
    `width:${String(box.width)}px`,
    `height:${String(box.height)}px`,
  ].join(";");
  ghost.style.font = style.font;
  ghost.style.color = style.color;
  const clone = held.clone;
  clone.style.position = "absolute";
  clone.style.margin = "0";
  clone.style.left = `${String(offset.x)}px`;
  clone.style.top = `${String(offset.y)}px`;
  clone.style.width = `${String(offset.width)}px`;
  ghost.append(clone);
  document.body.append(ghost);
  // A windowed transcript's top is padding for the rows above the view: unscrolled, the ghost
  // would show that blank. The scroll position holds only once the clone is laid out, so here.
  clone.querySelectorAll(LOG).forEach((log, at) => {
    log.scrollTop = held.scrolls[at] ?? 0;
  });
  return ghost;
}

/** The conversation selector while it is laid out, else the dock's Studio button, the launcher or the panel. */
function target(document: Document): DOMRect | undefined {
  for (const selector of [
    "[data-helm-active-conversation]",
    '[data-helm-dock-action="studio"]',
    '[data-helm-shell-action="open"]',
    "[data-helm-shell]",
    "[data-helm-panel]",
  ]) {
    for (const element of document.querySelectorAll(selector)) {
      const rect = element.getBoundingClientRect();
      if (rect.width >= 1 && rect.height >= 1) return rect;
    }
  }
  return undefined;
}

function reducedMotion(view: Window): boolean {
  return view.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

function fade(ghost: HTMLElement): void {
  const animation = ghost.animate([{ opacity: HELD_OPACITY }, { opacity: "0" }], {
    duration: FADE_MS,
    easing: "cubic-bezier(0, 0, 0.2, 1)",
    fill: "forwards",
  });
  void animation.finished.then(
    () => ghost.remove(),
    () => ghost.remove(),
  );
}

/** Scales the ghost down onto `to`'s centre while it fades out. */
function fly(view: Window, ghost: Ghost, to: DOMRect): void {
  if (reducedMotion(view)) {
    fade(ghost.element);
    return;
  }
  const { box } = ghost;
  const scale = Math.max(0.02, Math.min(1, to.width / box.width, to.height / box.height));
  const x = to.left + to.width / 2 - (box.width * scale) / 2 - box.left;
  const y = to.top + to.height / 2 - (box.height * scale) / 2 - box.top;
  const animation = ghost.element.animate(
    [
      { translate: "0 0", scale: "1", opacity: HELD_OPACITY },
      { opacity: "0.75", offset: 0.4 },
      { translate: `${String(x)}px ${String(y)}px`, scale: String(scale), opacity: "0" },
    ],
    { duration: FLIGHT_MS, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "forwards" },
  );
  void animation.finished.then(
    () => ghost.element.remove(),
    () => ghost.element.remove(),
  );
}

export function createChatHandoff(document: Document): ChatHandoff {
  const view = document.defaultView!;
  const live = new Map<HTMLElement, () => string | undefined>();
  const pendingOpens = new Set<Promise<unknown>>();
  // Measured at `begin`, used by a transcript disposed before the decision.
  const snapshots = new Map<HTMLElement, Snapshot>();
  let ghosts: Ghost[] = [];
  let open = 0;
  // From the last `end` until its decision: a removal the change's flush makes late still counts.
  let settling = false;
  let generation = 0;
  let failed = false;

  const mounted = (conversationId: string): boolean => {
    for (const [element, id] of live)
      if (element.isConnected && id() === conversationId) return true;
    return false;
  };
  const drop = (conversationId: string): void => {
    ghosts = ghosts.filter((ghost) => {
      if (ghost.conversationId !== conversationId) return true;
      ghost.element.remove();
      return false;
    });
  };
  const decide = async (): Promise<void> => {
    const shown = new Set<string>();
    const flying: Ghost[] = [];
    for (const ghost of ghosts) {
      if (mounted(ghost.conversationId)) ghost.element.remove();
      else if (failed) fade(ghost.element);
      else {
        flying.push(ghost);
        if (shown.has(ghost.conversationId)) continue;
        shown.add(ghost.conversationId);
        const detail: HelmShowConversationDetail = { conversationId: ghost.conversationId };
        document.dispatchEvent(new view.CustomEvent(HELM_SHOW_CONVERSATION_EVENT, { detail }));
      }
    }
    ghosts = [];
    failed = false;
    if (flying.length === 0) return;
    // Helm lays out the opened panel and its Chat tab first.
    await frame(view);
    await frame(view);
    const to = target(document);
    for (const ghost of flying) {
      if (to === undefined) fade(ghost.element);
      else fly(view, ghost, to);
    }
  };
  const settle = async (current: number): Promise<void> => {
    const deadline = view.performance.now() + SETTLE_MAX_MS;
    await frame(view);
    while (pendingOpens.size > 0 && view.performance.now() < deadline) {
      await Promise.race([
        Promise.allSettled([...pendingOpens]),
        delay(view, deadline - view.performance.now()),
      ]);
      await frame(view);
    }
    if (current !== generation || open > 0) return;
    settling = false;
    snapshots.clear();
    await decide();
  };
  const onChange = (event: Event): void => {
    const detail = (event as CustomEvent<ApplicationChangeDetail | null>).detail;
    if (detail?.phase === "begin") {
      open += 1;
      for (const [element, id] of live) {
        const conversationId = id();
        if (conversationId === undefined || !element.isConnected) continue;
        const held = snapshot(view, element, conversationId);
        if (held !== undefined) snapshots.set(element, held);
      }
    } else if (detail?.phase === "end" && open > 0) {
      open -= 1;
      if (!detail.committed) failed = true;
      if (open === 0) {
        settling = true;
        void settle((generation += 1));
      }
    }
  };
  document.addEventListener(APPLICATION_CHANGE_EVENT, onChange);

  return {
    track(element, conversationId) {
      live.set(element, conversationId);
      // Mounted again while its ghost waits: the chat stayed.
      const id = conversationId();
      if (id !== undefined) drop(id);
      return () => {
        live.delete(element);
        const held = snapshots.get(element);
        snapshots.delete(element);
        if (held === undefined || (open === 0 && !settling)) return;
        ghosts.push({
          conversationId: held.conversationId,
          element: place(document, held),
          box: held.box,
        });
      };
    },
    opening(pending) {
      pendingOpens.add(pending);
      const settled = (): void => {
        pendingOpens.delete(pending);
      };
      pending.then(settled, settled);
    },
  };
}

let pageHandoff: ChatHandoff | undefined;

/** One per page, created at the first transcript or open. */
export function chatHandoff(): ChatHandoff | undefined {
  if (typeof document === "undefined" || document.defaultView === null) return undefined;
  return (pageHandoff ??= createChatHandoff(document));
}
