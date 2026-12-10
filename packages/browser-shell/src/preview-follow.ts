/**
 * The page following a streamed call (follow the stream, S2). After the preview controller installs
 * a candidate, its `focus` may name a page this one is not on: a `route` focus's address, or a
 * `component` focus's first importing page when this page does not mount the component. The page
 * opens it through the page port's `navigate`, the link click a person's click takes, and a bar in
 * the frame layer says so and offers Stay here.
 *
 * Following stops for the rest of the call when the person navigates (an address change the
 * follower did not start), edits a form control outside Helm (a trusted `input` event) or presses
 * Stay here, for the page's life (a later paint of that call starts stopped); a page whose control
 * the person edited is never left. A call's save's release names the call and, when it has one,
 * where its change shows (`PreviewReleaseFollowV1`). It ends that call's state here; a release
 * naming another call, or none, leaves the call's state (its stop included) for its next paint,
 * since the release may be another conversation's. A page that holds no follow state of that call,
 * or holds it but its paints followed nowhere (they named no component yet), with no other call
 * live (one painted and not ended by its own save's release) and the person not having stopped that
 * call, follows the focus as a paint of it would. A release keeps the page where it followed to. Any other end, unless following stopped, goes back to the entry the follow
 * started from while the follower's latest entry is current: the Navigation API's `traverseTo`,
 * else `history.go` back over the follower's own entries.
 *
 * While an app request runs on the page (`appRequestRuns`, the page port's `acting`), the follower
 * opens no page: its bar and overlay go when the request starts, a paint and a release's follow
 * open nothing and show no bar or overlay, nothing held open shows a bar, and an end's step back
 * waits for the request's end, then runs if the follower's latest entry is still current. The
 * request has the page, so an observe answers for the page it opened, not one a save it waited for
 * named. A paint after the request ends follows as before.
 *
 * While the page follows, the stream indicator scrolls its target into view (`scrolls`) until the
 * person scrolls the page themselves during the call: a trusted wheel turn (not a zoom), touch
 * drag while no partial preview's fence blocks it, scroll key outside a form control, or press on
 * a scrollbar, outside Helm, its dock and the frame layer. Only such events count, so the page's
 * own scrolling (a Router's scroll to the top, the indicator's) never does.
 *
 * The overlay. A `component` focus with nowhere to follow to (`routes` empty) whose `props` the
 * host could fill, on a page that renders nothing of its module, is shown in a panel in the frame
 * layer over the app mount: the installed library runs the component in an interpreter instance
 * of its own, with those empty props, and renders it into the panel's body, which is inert (the
 * page's own instances, the candidate's included, are what `mounted` counts; the overlay's are
 * not among them). The panel's bar names the component and offers Show page, which closes it for
 * that component for the rest of the call, and Stay here; Escape outside the dock and a press
 * outside the panel, Helm, the dock and the frame layer close it as Show page does. The panel takes
 * its own pointer input, so none reaches the page under it. While it is open, under the project's
 * partial preview fence, the page takes no input (a `cover` lease, which refuses no write), the
 * follower's own bar is down (one bar at a time: the panel's), and nothing of the page is held
 * open or scrolled for that focus (`overlaid`). The library ends
 * the mount with every preview, so each paint mounts it again into the same panel; the panel goes
 * when the focus moves, the page comes to render the module, following stops or the call ends. A
 * page whose control the person edited is never covered.
 *
 * A component that does not render with empty props closes the panel and leaves nothing: no note,
 * no report. After a throw the next paint mounts it again (the text below it may not have
 * streamed yet); after an abort (its budget ran out) the call does not mount it again until its
 * props change. The component cannot navigate the page (the library gives it a Router that goes
 * nowhere); if the address moved during a mount all the same, following stops for the call.
 *
 * The dock. Whichever bar is up, the follower's or the panel's, is published for Helm's dock
 * (`publishAgentOverlay`) whenever it goes up, changes or goes, once at the end of each change:
 * its text and title, Stay here, and the panel's Show page. A held Stay here or Show page does
 * nothing once its call or panel is gone.
 */
import {
  type AgentOverlayDetail,
  HELM_DOCK_ATTRIBUTE,
  publishAgentOverlay,
} from "@karst/client-runtime/helm-document";
import {
  blockPartialPreviewInteraction,
  partialPreviewFencedV1,
} from "@karst/client-runtime/partial-preview-interaction";

import {
  previewPropsOfV1,
  type PreviewFocusV1,
  type PreviewReleaseFollowV1,
} from "./preview-focus";

/** The bar a followed navigation shows, inside the frame layer. */
export const PROJECT_AGENT_FOLLOW_ATTRIBUTE = "data-agent-follow";
/** The overlay's panel, inside the frame layer; its bar and its inert body. */
export const PROJECT_AGENT_OVERLAY_ATTRIBUTE = "data-agent-overlay";
export const PROJECT_AGENT_OVERLAY_BAR_ATTRIBUTE = "data-agent-overlay-bar";
export const PROJECT_AGENT_OVERLAY_BODY_ATTRIBUTE = "data-agent-overlay-body";

/**
 * The installed library's overlay mount for the candidate that painted (`mountPreviewOverlay`,
 * `@karst/client-runtime`): runs the component of `slot` with `props` in an instance of its own,
 * renders it into `into` and answers its dispose, or undefined when it mounts nothing. `closed` is
 * called, never inside the mount call, when the mount ended without that dispose: `failed`, its
 * code threw; `aborted`, it ran out of its budget; `ended`, its preview ended.
 */
export type PreviewOverlayMountV1 = (request: {
  readonly slot: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly into: Element;
  readonly closed: (reason: "failed" | "aborted" | "ended") => void;
}) => (() => void) | undefined;

/** What the preview controller tells the follower. */
export interface PreviewFollowV1 {
  /**
   * Call `callId`'s candidate is installed; `focus` absent: what it wrote has no component.
   * `mount`: the installing library's overlay mount, absent when it has none.
   */
  painted(callId: string, focus: PreviewFocusV1 | undefined, mount?: PreviewOverlayMountV1): void;
  /** Whether the stream indicator may scroll its target into view for the call last painted. */
  scrolls?(): boolean;
  /** Whether the overlay shows the focus last painted: nothing of the page is held for it. */
  overlaid?(): boolean;
  /**
   * The displayed preview ended: `saved` by a release, maybe another conversation's; else reverted.
   * `follow`: the release's saving call, which the release ends, and its focus, followed first when
   * this page holds no follow state of that call.
   */
  ended(saved: boolean, follow?: PreviewReleaseFollowV1): void;
}

type ComponentFocus = Extract<PreviewFocusV1, { readonly kind: "component" }>;
interface Overlay {
  readonly slot: string;
  readonly panel: HTMLElement;
  readonly body: HTMLElement;
  /** Its bar's text, which is also the bar's title. */
  readonly text: string;
  /** Show page. */
  readonly showPage: () => void;
  /** Stops the panel tracking the app mount, and releases the page under it. */
  readonly untrack: () => void;
  /** The library's dispose while its mount is live. */
  dispose: (() => void) | undefined;
}

interface NavigationEntry {
  readonly key: string;
}
interface NavigationLike extends EventTarget {
  readonly currentEntry: NavigationEntry | null;
  traverseTo?(key: string): { committed: Promise<unknown>; finished: Promise<unknown> };
}

interface FollowedCall {
  readonly id: string;
  stopped: boolean;
  /** Stay here: following stops for the call. */
  readonly stay: () => void;
  /** The address the follower opened, until the history entry it pushes is seen. */
  opening: string | undefined;
  /** The address the follower last opened, and its history entry when the Navigation API saw it. */
  followed: { readonly address: string; entry: NavigationEntry | undefined } | undefined;
  /** The entry the first hop left, and how many entries the follower pushed since. */
  origin: { readonly entry: NavigationEntry | undefined; hops: number } | undefined;
  /** Its own save's release ended the preview; a later paint of the call resumes it. */
  released: boolean;
  bar: HTMLElement | undefined;
  /** The bar is up only because an element is held open (`revealing`), not for a navigation. */
  revealing?: boolean;
  /** The person scrolled the page during the call: the indicator no longer scrolls it. */
  scrolled: boolean;
  /** The focus the overlay shows; a paint whose file has no component keeps it. */
  overlaid: ComponentFocus | undefined;
  overlay: Overlay | undefined;
  /** The component whose budget ran out, with the props it had (as JSON): not mounted again. */
  spent: { readonly slot: string; readonly props: string } | undefined;
  /** Slots whose overlay the person closed with Show page. */
  readonly dismissed: Set<string>;
}

/** Keys that scroll the page when focus is not in a form control (`" "` is Space). */
const SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

/** The pointer events the overlay's panel keeps from the page's document listeners. */
const PANEL_POINTER_EVENTS = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "dblclick",
  "auxclick",
  "contextmenu",
  "touchstart",
  "touchend",
];

/** Whether `event` passed an element carrying one of `attributes`. */
const within = (event: Event, attributes: readonly string[]): boolean =>
  event.composedPath().some((node) => {
    const element = node as Partial<Element>;
    return element.nodeType === 1 && attributes.some((name) => element.hasAttribute!(name));
  });
const SHELL = ["data-helm-shell", HELM_DOCK_ATTRIBUTE, "data-agent-frame"];
const DOCK = [HELM_DOCK_ATTRIBUTE];
/** Helm's panel, its dock and the frame layer are outside the page. */
const inShell = (event: Event): boolean => within(event, SHELL);

export function createPreviewFollower(input: {
  readonly view: Window;
  readonly document: Document;
  /** The page port's `navigate`. */
  readonly navigate: (url: string) => unknown;
  /** The page port's frame layer. */
  readonly layer: () => HTMLElement;
  /** Whether the page mounts a component of module `path`; undefined when it cannot tell. */
  readonly mounted?: (path: string) => boolean | undefined;
  /** Following stopped for the call: the person navigated, edited a control or pressed Stay here. */
  readonly stopped?: () => void;
  /** The app mount the overlay covers; absent: no overlay. */
  readonly cover?: () => Element;
}): PreviewFollowV1 & {
  /**
   * Whether the page follows the call last painted: false once following stopped for it, and on a
   * page whose form control the person edited.
   */
  following(): boolean;
  /** As `following`, and the person has not scrolled the page during the call. */
  scrolls(): boolean;
  /** Whether the overlay's panel is open for the call last painted. */
  overlaid(): boolean;
  /**
   * Whether the preview holds an element of this page open (`preview-reveal.ts`). While it does
   * and no bar is up, the bar shows with Stay here, which stops following and so releases the
   * element; a bar shown only for that goes when nothing is held.
   */
  revealing(held: boolean): void;
  /** An app request runs on the page (true) or no longer does (false): meanwhile nothing opens. */
  appRequestRuns(on: boolean): void;
  dispose(): void;
} {
  const { view, document } = input;
  const navigation = (view as unknown as { navigation?: NavigationLike }).navigation;
  const here = (): string => view.location.pathname;
  const address = (): string => `${view.location.pathname}${view.location.search}`;
  let call: FollowedCall | undefined;
  /** Calls whose following stopped, for the page's life: none follows again, its release included. */
  const stoppedIds = new Set<string>();
  /** The address whose form control the person edited: never left. */
  let edited: string | undefined;
  let known = address();
  /** An app request runs on the page: the follower opens nothing. */
  let requestRuns = false;
  /** An ended call's step back, held while a request runs. */
  let stepBack: (() => void) | undefined;
  /** The bar the dock was last told of. */
  let published: AgentOverlayDetail["follow"] = null;
  /** While above 0, a change is under way: its end publishes, for the call it touched last. */
  let changing = 0;
  let touched: FollowedCall | undefined;
  /** Runs one change and publishes once at its end, so a bar replacing a bar shows no gap. */
  const settled = <T>(run: () => T): T => {
    changing += 1;
    try {
      return run();
    } finally {
      changing -= 1;
      if (changing === 0 && touched !== undefined) {
        const last = touched;
        touched = undefined;
        publish(last);
      }
    }
  };
  /** Tells the dock which bar `followed` shows now (the panel's while it is open), once per change. */
  const publish = (followed: FollowedCall): void => {
    if (changing > 0) {
      touched = followed;
      return;
    }
    const status = followed.bar?.firstElementChild as HTMLElement | null | undefined;
    const open = followed.overlay;
    const next: AgentOverlayDetail["follow"] =
      open !== undefined
        ? { text: open.text, title: open.text, stay: followed.stay, showPage: open.showPage }
        : status != null
          ? { text: status.textContent ?? "", title: status.title, stay: followed.stay }
          : null;
    if (
      next?.text === published?.text &&
      next?.title === published?.title &&
      next?.stay === published?.stay &&
      next?.showPage === published?.showPage
    )
      return;
    published = next;
    publishAgentOverlay(document, { follow: next });
  };

  /** Takes down the follower's own bar. */
  const unbar = (followed: FollowedCall): void => {
    followed.bar?.remove();
    followed.bar = undefined;
    followed.revealing = false;
    publish(followed);
  };
  /** Removes the overlay's panel, ending the library's mount. */
  const uncover = (followed: FollowedCall): void => {
    const overlay = followed.overlay;
    followed.overlay = undefined;
    if (overlay === undefined) return;
    overlay.untrack();
    try {
      overlay.dispose?.();
    } finally {
      overlay.dispose = undefined;
      overlay.panel.remove();
      publish(followed);
    }
  };
  /**
   * Removes the overlay's panel and gives the page back its bar, that of the navigation that led
   * to it, as the panel's own bar replaced it.
   */
  const unpanel = (followed: FollowedCall): void => {
    if (followed.overlay === undefined) return;
    uncover(followed);
    if (followed.followed?.address === here()) show(followed, here());
  };
  const hide = (followed: FollowedCall): void => {
    unbar(followed);
    uncover(followed);
  };
  const stop = (followed: FollowedCall): void => {
    followed.stopped = true;
    stoppedIds.add(followed.id);
    hide(followed);
    input.stopped?.();
  };
  const show = (followed: FollowedCall, target: string, revealing = false): void => {
    if (followed.bar?.isConnected !== true) {
      const bar = document.createElement("div");
      bar.setAttribute(PROJECT_AGENT_FOLLOW_ATTRIBUTE, "");
      const status = document.createElement("span");
      status.setAttribute("role", "status");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Stay here";
      button.addEventListener("click", (event) => {
        // The app's document listeners do not see this click.
        event.stopPropagation();
        followed.stay();
      });
      bar.append(status, button);
      input.layer().append(bar);
      followed.bar = bar;
    }
    const status = followed.bar!.firstElementChild as HTMLElement;
    followed.revealing = revealing;
    status.textContent = revealing
      ? "Showing what the agent is writing"
      : `Following the agent to ${target}`;
    status.title = revealing ? "" : target;
    publish(followed);
  };
  const button = (label: string, press: () => void): HTMLButtonElement => {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    element.addEventListener("click", (event) => {
      // The app's document listeners do not see this click.
      event.stopPropagation();
      press();
    });
    return element;
  };
  /** The panel over the app mount: its bar, and the inert body the library renders into. */
  const panelFor = (followed: FollowedCall, focus: ComponentFocus): Overlay => {
    const panel = document.createElement("div");
    panel.setAttribute(PROJECT_AGENT_OVERLAY_ATTRIBUTE, "");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", `${focus.name!}, not on a page yet`);
    const bar = document.createElement("div");
    bar.setAttribute(PROJECT_AGENT_OVERLAY_BAR_ATTRIBUTE, "");
    const status = document.createElement("span");
    status.setAttribute("role", "status");
    const code = (text: string): HTMLElement => {
      const element = document.createElement("code");
      element.textContent = text;
      return element;
    };
    status.replaceChildren(
      code(focus.name!),
      " · ",
      code(focus.path),
      " · not on a page yet · sample props",
    );
    status.title = status.textContent ?? "";
    /** Show page: closed for this slot for the rest of the call, while this panel is open. */
    const dismiss = (): void => {
      if (followed.overlay !== record) return;
      followed.dismissed.add(focus.slot!);
      followed.overlaid = undefined;
      // The page shows again, with the bar of the navigation that led to it.
      settled(() => unpanel(followed));
    };
    bar.append(status, button("Show page", dismiss), button("Stay here", followed.stay));
    const body = document.createElement("div");
    body.setAttribute(PROJECT_AGENT_OVERLAY_BODY_ATTRIBUTE, "");
    body.setAttribute("inert", "");
    panel.append(bar, body);
    // The layer is fixed over the viewport: the panel takes the part of the app mount in view.
    const place = (): void => {
      const rect = input.cover!().getBoundingClientRect();
      const left = Math.max(rect.left, 0);
      const top = Math.max(rect.top, 0);
      panel.style.left = `${String(left)}px`;
      panel.style.top = `${String(top)}px`;
      panel.style.width = `${String(Math.max(Math.min(rect.right, view.innerWidth) - left, 0))}px`;
      panel.style.height = `${String(Math.max(Math.min(rect.bottom, view.innerHeight) - top, 0))}px`;
    };
    const Observer = (view as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    const observer = Observer === undefined ? undefined : new Observer(place);
    observer?.observe(input.cover!());
    view.addEventListener("resize", place);
    view.addEventListener("scroll", place, { capture: true, passive: true });
    place();
    // The body is inert, so a press on it hits the panel: it ends there, and no app listener of
    // the document sees it.
    const contain = (event: Event): void => event.stopPropagation();
    for (const type of PANEL_POINTER_EVENTS) panel.addEventListener(type, contain);
    // The dock's Escape collapses its card.
    const escape = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !within(event, DOCK)) dismiss();
    };
    const outside = (event: Event): void => {
      if (!inShell(event)) dismiss();
    };
    document.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", outside, true);
    input.layer().append(panel);
    // Under the project's fence the page under the panel takes no input, the keyboard's included;
    // the frame layer, which holds the panel, is exempt. A cover lease refuses no write.
    const release = blockPartialPreviewInteraction(document, undefined, "cover");
    const record: Overlay = {
      slot: focus.slot!,
      panel,
      body,
      text: status.title,
      showPage: dismiss,
      untrack: () => {
        release();
        document.removeEventListener("keydown", escape, true);
        document.removeEventListener("pointerdown", outside, true);
        observer?.disconnect();
        view.removeEventListener("resize", place);
        view.removeEventListener("scroll", place, { capture: true });
      },
      dispose: undefined,
    };
    return record;
  };
  /** The focus an overlay shows on this page, or undefined when it shows none. */
  const overlaidOf = (followed: FollowedCall, focus: ComponentFocus): ComponentFocus | undefined =>
    focus.routes.length === 0 &&
    focus.slot !== undefined &&
    focus.props !== undefined &&
    !followed.dismissed.has(focus.slot) &&
    input.mounted?.(focus.path) === false
      ? focus
      : undefined;
  /**
   * Mounts the focus's component into its panel, the one the previous paint left when it is the
   * same slot's: the library ended that mount with its preview.
   */
  const overlay = (
    followed: FollowedCall,
    focus: ComponentFocus,
    mount: PreviewOverlayMountV1 | undefined,
  ): void => {
    const props = JSON.stringify(focus.props);
    if (
      mount === undefined ||
      input.cover === undefined ||
      // Its budget ran out with these props: not again.
      (followed.spent !== undefined &&
        followed.spent.slot === focus.slot &&
        followed.spent.props === props)
    ) {
      uncover(followed);
      return;
    }
    if (edited === address()) {
      stop(followed);
      return;
    }
    if (followed.overlay?.slot !== focus.slot) uncover(followed);
    const open = (followed.overlay ??= panelFor(followed, focus));
    // One bar at a time: the panel's, which this tells the dock of.
    unbar(followed);
    // A mount no preview end closed is replaced: its props may have changed.
    open.dispose?.();
    open.dispose = undefined;
    const before = address();
    const dispose = mount({
      slot: focus.slot!,
      props: previewPropsOfV1(focus.props!),
      into: open.body,
      closed: (reason) => {
        if (followed.overlay !== open) return;
        open.dispose = undefined;
        if (reason !== "ended") {
          // It did not render with empty props: the panel goes, nothing says so, and the page
          // has its bar back.
          if (reason === "aborted") followed.spent = { slot: focus.slot!, props };
          settled(() => unpanel(followed));
          return;
        }
        // The preview ended. The next paint, in this task when a candidate replaced it, mounts
        // again into this panel; with none the panel goes.
        queueMicrotask(() => {
          if (followed.overlay === open && open.dispose === undefined) uncover(followed);
        });
      },
    });
    // The panel went while the component mounted (following stopped).
    if (followed.overlay !== open) {
      dispose?.();
      return;
    }
    if (dispose === undefined) {
      unpanel(followed);
      return;
    }
    open.dispose = dispose;
    // The component has no way to navigate; an address that moved all the same ends following.
    if (address() !== before) stop(followed);
  };
  /** The page `focus` asks for, or undefined when this page shows it already. */
  const targetOf = (focus: PreviewFocusV1): string | undefined => {
    if (focus.kind === "route") return focus.address === here() ? undefined : focus.address;
    if (focus.routes.length === 0 || focus.routes.includes(here())) return undefined;
    return input.mounted?.(focus.path) === true ? undefined : focus.routes[0];
  };

  // The Navigation API sees every address change, a history write included; without it only a
  // traversal is seen.
  const moved = (): void => {
    const now = address();
    if (now === known) return;
    known = now;
    if (call === undefined) return;
    if (call.opening !== undefined && here() === call.opening) {
      call.followed = { address: call.opening, entry: navigation?.currentEntry ?? undefined };
      call.opening = undefined;
      return;
    }
    const stopping = call;
    settled(() => stop(stopping));
  };
  const typed = (event: Event): void => {
    if (!event.isTrusted || inShell(event)) return;
    edited = address();
    const stopping = call;
    if (stopping !== undefined) settled(() => stop(stopping));
  };
  /** The person scrolls the page: the indicator scrolls it no more this call. */
  const scrolled = (event: Event): void => {
    if (!event.isTrusted || call === undefined || call.scrolled || inShell(event)) return;
    const target = event.composedPath()[0] as Partial<HTMLElement> | undefined;
    if (event.type === "wheel" && (event as WheelEvent).ctrlKey) return; // a zoom
    // The fence's inert page takes no touch scroll: a drag there moves nothing.
    if (event.type === "touchmove" && partialPreviewFencedV1(document)) return;
    if (event.type === "keydown") {
      if (!SCROLL_KEYS.has((event as KeyboardEvent).key)) return;
      if (target?.isContentEditable === true || target?.closest?.("input, textarea, select"))
        return;
    }
    if (event.type === "pointerdown") {
      // On a scrollbar: outside the client box of an element that scrolls that way, on either
      // side (an RTL scrollbar is on the left). The root's client box is the viewport's.
      if (target?.nodeType !== 1) return;
      const element = target as HTMLElement;
      const { clientX, clientY } = event as PointerEvent;
      const rect =
        element === document.documentElement
          ? { left: 0, top: 0 }
          : element.getBoundingClientRect();
      const x = clientX - rect.left - element.clientLeft;
      const y = clientY - rect.top - element.clientTop;
      const vertical =
        element.scrollHeight > element.clientHeight && (x < 0 || x >= element.clientWidth);
      const horizontal =
        element.scrollWidth > element.clientWidth && (y < 0 || y >= element.clientHeight);
      if (!vertical && !horizontal) return;
    }
    call.scrolled = true;
  };
  const following = (): boolean => call !== undefined && !call.stopped && edited !== address();
  const SCROLL_EVENTS = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
  if (navigation !== undefined) navigation.addEventListener("currententrychange", moved);
  else view.addEventListener("popstate", moved);
  document.addEventListener("input", typed, { capture: true });
  for (const type of SCROLL_EVENTS)
    document.addEventListener(type, scrolled, { capture: true, passive: true });

  const paint = (
    callId: string,
    focus: PreviewFocusV1 | undefined,
    mount?: PreviewOverlayMountV1,
  ): void => {
    if (requestRuns) return;
    if (call?.id !== callId) {
      if (call !== undefined) hide(call);
      const next: FollowedCall = {
        id: callId,
        stopped: stoppedIds.has(callId),
        // A Stay here held from this call does nothing once another call or a stop replaced it.
        stay: () => {
          if (call === next && !next.stopped) settled(() => stop(next));
        },
        opening: undefined,
        followed: undefined,
        origin: undefined,
        released: false,
        bar: undefined,
        scrolled: false,
        overlaid: undefined,
        overlay: undefined,
        spent: undefined,
        dismissed: new Set(),
      };
      call = next;
    }
    call.released = false;
    // Without the Navigation API, a person's link click is seen as the address leaving the
    // follower's page.
    if (
      navigation === undefined &&
      call.opening === undefined &&
      call.followed !== undefined &&
      here() !== call.followed.address
    )
      stop(call);
    if (call.stopped) return;
    // A file with no component keeps the previous focus, its overlay included.
    if (focus !== undefined)
      call.overlaid = focus.kind === "component" ? overlaidOf(call, focus) : undefined;
    const overlaid = call.overlaid;
    if (overlaid === undefined) uncover(call);
    if (focus === undefined) {
      if (overlaid !== undefined) overlay(call, overlaid, mount);
      return;
    }
    const target = targetOf(focus);
    if (target === undefined || target === call.opening) {
      // An overlay shows only where there is nowhere to follow to, with its own bar.
      if (overlaid !== undefined) overlay(call, overlaid, mount);
      // After a release the page is still where it followed to.
      else if (target === undefined && call.followed?.address === here()) show(call, here());
      return;
    }
    if (edited === address()) {
      stop(call);
      return;
    }
    call.opening = target;
    call.origin ??= { entry: navigation?.currentEntry ?? undefined, hops: 0 };
    call.origin.hops += 1;
    input.navigate(target);
    // A navigation the Router took in this task needs no history event to be followed.
    if (navigation === undefined || here() === target) {
      call.followed = { address: target, entry: navigation?.currentEntry ?? undefined };
      call.opening = undefined;
      known = address();
    }
    show(call, target);
  };
  const painted = (
    callId: string,
    focus: PreviewFocusV1 | undefined,
    mount?: PreviewOverlayMountV1,
  ): void => settled(() => paint(callId, focus, mount));

  /** A preview ended (`PreviewFollowV1.ended`). */
  const end = (saved: boolean, follow?: PreviewReleaseFollowV1): void => {
    // A save goes where its paint would have unless this page already followed it: one it holds no
    // state of, or one whose paints here followed nowhere (they named no component yet). A live
    // call's state is not another call's to replace.
    if (
      saved &&
      follow?.focus !== undefined &&
      !stoppedIds.has(follow.callId) &&
      (call?.id === follow.callId
        ? call.followed === undefined && call.opening === undefined
        : call === undefined || call.released)
    )
      painted(follow.callId, follow.focus);
    const ending = call;
    if (ending === undefined) return;
    hide(ending);
    if (saved) {
      // Only its own save's release ends the call; another's keeps its state as it is.
      if (follow?.callId === ending.id) ending.released = true;
      return;
    }
    call = undefined;
    const { followed, origin } = ending;
    if (ending.released || ending.stopped || followed === undefined || origin === undefined) return;
    const back = (): void => {
      const current =
        followed.entry === undefined
          ? here() === followed.address
          : navigation?.currentEntry?.key === followed.entry.key;
      if (!current) return;
      if (origin.entry !== undefined && navigation?.traverseTo !== undefined) {
        const traversal = navigation.traverseTo(origin.entry.key);
        traversal.committed.catch(() => undefined);
        traversal.finished.catch(() => undefined);
      } else view.history.go(-origin.hops);
    };
    if (requestRuns) stepBack = back;
    else back();
  };

  return Object.freeze({
    painted,
    ended: (saved: boolean, follow?: PreviewReleaseFollowV1): void =>
      settled(() => end(saved, follow)),
    following,
    scrolls(): boolean {
      return following() && !call!.scrolled;
    },
    overlaid(): boolean {
      return call?.overlay !== undefined;
    },
    revealing(held: boolean): void {
      if (call === undefined || call.stopped || requestRuns) return;
      if (held) {
        if (call.overlay === undefined && call.bar?.isConnected !== true) show(call, here(), true);
      } else if (call.revealing === true) unbar(call);
    },
    appRequestRuns(on: boolean): void {
      requestRuns = on;
      if (on) {
        const shown = call;
        if (shown !== undefined) settled(() => hide(shown));
        return;
      }
      const back = stepBack;
      stepBack = undefined;
      back?.();
    },
    dispose(): void {
      if (navigation !== undefined) navigation.removeEventListener("currententrychange", moved);
      else view.removeEventListener("popstate", moved);
      document.removeEventListener("input", typed, { capture: true });
      for (const type of SCROLL_EVENTS)
        document.removeEventListener(type, scrolled, { capture: true });
      if (call !== undefined) hide(call);
      call = undefined;
      stepBack = undefined;
    },
  });
}
