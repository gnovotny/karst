/**
 * The document's page port (`PAGE_PORT`, `@karst/chat/page-channel`): what an app request's
 * executor needs of this document's delivery, Router and app mount, as one slot of plain functions.
 * The shell holds no chat code for it; the document's transport installs it on its own window, as
 * it installs the page's stream fetch.
 *
 * The frame is the shell's, so a document without Helm has it too. Its layer is a body-level
 * element over the viewport that takes no pointer input except its Stop, and it is one of the
 * capture's excluded roots (`PAGE_CAPTURE_EXCLUDED_ROOTS`): never captured, never a target, its
 * changes no app mutation and its Stop no interruption of a run. The stream indicator draws in the
 * same layer: the agent cursor and a mark, without the frame's box and Stop.
 *
 * The frame publishes its tab's intent and Stop for Helm's dock (`publishAgentOverlay`) when a frame
 * shows or its intent changes, and no frame from its fade's start.
 */
import { routerNavigationPendingV1 } from "@karst/atlas";
import type { PagePort } from "@karst/chat/page-channel";
import { publishAgentOverlay } from "@karst/client-runtime/helm-document";
import { exemptShellElementV1 } from "@karst/client-runtime/partial-preview-interaction";

import type { ProjectBrowserClient } from "./project-browser-client";
import type { ProjectBrowserTransport } from "./project-browser-transport";
import { createProjectPageEvents } from "./project-page-events";
import type { ProjectUiNavigation } from "./project-ui-navigation";

/** The frame's layer: a body-level element, listed in the capture's excluded roots. */
export const PROJECT_AGENT_FRAME_ATTRIBUTE = "data-agent-frame";
/** The frame around the app mount, inside the layer. */
export const PROJECT_AGENT_FRAME_BOX_ATTRIBUTE = "data-agent-frame-box";
/** A step's mark on its target element, or the stream indicator's, inside the layer. */
export const PROJECT_AGENT_HIGHLIGHT_ATTRIBUTE = "data-agent-highlight";
/** The agent cursor, inside the layer: its arrow's tip is at its origin. */
export const PROJECT_AGENT_CURSOR_ATTRIBUTE = "data-agent-cursor";
/** The cursor's tooltip, inside the cursor. */
export const PROJECT_AGENT_CURSOR_LABEL_ATTRIBUTE = "data-agent-cursor-label";
/** Set on the tooltip when it would leave the viewport on the right: it sits left of the tip. */
export const PROJECT_AGENT_CURSOR_FLIP_X_ATTRIBUTE = "data-flip-x";
/** Set on the tooltip when it would leave the viewport at the bottom: it sits above the tip. */
export const PROJECT_AGENT_CURSOR_FLIP_Y_ATTRIBUTE = "data-flip-y";
/** Set on the frame and the cursor while they fade out, before they are removed. */
export const PROJECT_AGENT_FRAME_LEAVING_ATTRIBUTE = "data-leaving";
/** How long the frame fades in and out (the stylesheet's transition and animation). */
export const PROJECT_AGENT_FRAME_FADE_MS = 150;
/** How long a highlight stays on its element. */
export const PROJECT_AGENT_HIGHLIGHT_MS = 300;
/** The tooltip's offset from the cursor's tip, below right (the stylesheet's `left` and `top`). */
const CURSOR_LABEL_OFFSET = { x: 14, y: 22 } as const;
/** The arrow, tip at (1, 1) of a 16 x 20 box. */
const CURSOR_ARROW = "M1 1V16.5L5.2 12.6L8 19L10.8 17.8L8.1 11.6H13.9Z";
const SVG = "http://www.w3.org/2000/svg";

/** Puts `box` (fixed, in viewport coordinates) over `target`. */
function cover(box: HTMLElement, target: Element): void {
  const rect = target.getBoundingClientRect();
  box.style.left = `${String(rect.left)}px`;
  box.style.top = `${String(rect.top)}px`;
  box.style.width = `${String(rect.width)}px`;
  box.style.height = `${String(rect.height)}px`;
}

/**
 * How the stream indicator scrolls its target into view: `site`, the element the newest bytes are
 * written in; `element`, the focus file's first element, standing in for one.
 */
export type ProjectStreamIndicatorScroll = "site" | "element";

/** A clipping ancestor the indicator's scroll moved: where it was, and where the scroll left it. */
interface Clipped {
  readonly left: number;
  readonly top: number;
  leftAfter: number;
  topAfter: number;
}
const CLIPS = /^(hidden|clip)$/;

/**
 * Scrolls `target` into view in one step, whatever the page's `scroll-behavior`. A `site` element
 * not in view goes to its nearest edge, or, taller than the viewport, to its end, where a stream's
 * newest bytes are, unless its end is in view. An `element` scrolls to its nearest edge only when
 * no part of it is in view: a component's whole mount fills the screen already. The clipping
 * ancestors up to `mount` (overflow `hidden` or `clip`, which the person cannot scroll back) are
 * recorded in `clipped` before the scroll, the first time only, with where it leaves them.
 */
function bringIntoView(
  view: Window,
  mount: Element,
  target: Element,
  scroll: ProjectStreamIndicatorScroll,
  clipped: Map<Element, Clipped>,
): void {
  const { top, bottom, height } = target.getBoundingClientRect();
  if (scroll === "element" && bottom > 0 && top < view.innerHeight) return;
  const tall = scroll === "site" && height > view.innerHeight;
  if (tall && bottom > 0 && bottom <= view.innerHeight) return;
  const clips: Element[] = [];
  for (let at = target.parentElement; at !== null && at !== mount; at = at.parentElement) {
    const style = view.getComputedStyle(at);
    if (CLIPS.test(style.overflowX) || CLIPS.test(style.overflowY)) clips.push(at);
  }
  for (const clip of clips)
    if (!clipped.has(clip)) {
      const { scrollLeft: left, scrollTop: top } = clip;
      clipped.set(clip, { left, top, leftAfter: left, topAfter: top });
    }
  target.scrollIntoView({
    block: tall ? "end" : "nearest",
    inline: "nearest",
    behavior: "instant",
  });
  for (const clip of clips) {
    const record = clipped.get(clip)!;
    record.leftAfter = clip.scrollLeft;
    record.topAfter = clip.scrollTop;
  }
}

/** Puts back each clipping ancestor the indicator scrolled, unless something scrolled it since. */
function restoreClips(clipped: Map<Element, Clipped>): void {
  for (const [clip, record] of clipped)
    if (clip.scrollLeft === record.leftAfter && clip.scrollTop === record.topAfter) {
      clip.scrollLeft = record.left;
      clip.scrollTop = record.top;
    }
  clipped.clear();
}

/**
 * Where a click on `target` lands: the centre of its first client rect, as the page driver's
 * `pointOf` reads it.
 */
function clickPoint(target: Element): { readonly x: number; readonly y: number } {
  const rect = target.getClientRects()[0] ?? target.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/**
 * What the stream shows of itself on the page: the agent cursor and its tooltip on the element it
 * writes, and a mark on that element, both in the frame's layer, with no box and no Stop. An app
 * request's frame owns the layer: while one is shown the indicator draws nothing, and showing one
 * removes what it drew.
 */
export interface ProjectStreamIndicator {
  /**
   * Moves the cursor to the point a click on `target` lands, with `label` in its tooltip, and
   * marks `target` until the next `point` or `rest`; both follow `target` as the page scrolls or
   * resizes. With `scroll`, first scrolls `target` into view when it is not (`bringIntoView`).
   * Nothing while an app request's frame is shown.
   */
  point(target: Element, label: string, scroll?: ProjectStreamIndicatorScroll): void;
  /**
   * The stream stopped writing: the mark goes, the cursor fades out, and the clipping ancestors
   * its scrolls moved go back.
   */
  rest(): void;
}

/** The document's page port, the stream indicator that shares its frame's layer, and that layer. */
export type ProjectPagePort = PagePort & {
  readonly indicator: ProjectStreamIndicator;
  /** The frame's layer, for the shell's own bars (the preview follower's). */
  readonly layer: () => HTMLElement;
};

interface AgentFrame {
  /** The layer, created at first use and again if something removed it. */
  layer(): HTMLElement;
  readonly frame: PagePort["frame"];
  readonly indicator: ProjectStreamIndicator;
}

/** The agent cursor and its tooltip, from a shown frame's first targeted step on. */
interface AgentCursor {
  readonly element: HTMLElement;
  readonly label: HTMLElement;
  /** The point it moves to; while it glides, its painted position is short of this. */
  at: { readonly x: number; readonly y: number };
}

/** Moves `cursor` to where a click on `target` lands: inserted after this, it fades in there; later it glides. */
function aim(cursor: AgentCursor, target: Element): void {
  const at = clickPoint(target);
  cursor.at = at;
  cursor.element.style.transform = `translate(${String(at.x)}px, ${String(at.y)}px)`;
}

/** Shows `label` in the tooltip, below right of the tip unless that leaves the viewport. */
function tell(view: Window, cursor: AgentCursor, label: string): void {
  cursor.label.textContent = label;
  cursor.label.hidden = false;
  const { width, height } = cursor.label.getBoundingClientRect();
  cursor.label.toggleAttribute(
    PROJECT_AGENT_CURSOR_FLIP_X_ATTRIBUTE,
    cursor.at.x + CURSOR_LABEL_OFFSET.x + width > view.innerWidth,
  );
  cursor.label.toggleAttribute(
    PROJECT_AGENT_CURSOR_FLIP_Y_ATTRIBUTE,
    cursor.at.y + CURSOR_LABEL_OFFSET.y + height > view.innerHeight,
  );
}

function createCursor(document: Document): AgentCursor {
  const element = document.createElement("div");
  element.setAttribute(PROJECT_AGENT_CURSOR_ATTRIBUTE, "");
  // The bar announces the run's purpose; the steps are not announced (D10).
  element.setAttribute("aria-hidden", "true");
  const arrow = document.createElementNS(SVG, "svg");
  arrow.setAttribute("viewBox", "0 0 16 20");
  arrow.setAttribute("width", "16");
  arrow.setAttribute("height", "20");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", CURSOR_ARROW);
  arrow.append(path);
  const label = document.createElement("span");
  label.setAttribute(PROJECT_AGENT_CURSOR_LABEL_ATTRIBUTE, "");
  element.append(arrow, label);
  return { element, label, at: { x: 0, y: 0 } };
}

/** An app request's frame while it is shown or fading. */
interface ShownFrame {
  readonly box: HTMLElement;
  readonly status: HTMLElement;
  stop: () => void;
  /** The tab's Stop: the newest run's `stop` while this frame is shown and not fading. */
  readonly halt: () => void;
  readonly untrack: () => void;
  cursor: AgentCursor | undefined;
  /** Set while the frame fades out; a show before it fires keeps the frame. */
  leaving: ReturnType<Window["setTimeout"]> | undefined;
}

function createAgentFrame(view: Window, document: Document, mount: HTMLElement): AgentFrame {
  let layerElement: HTMLElement | undefined;
  let shown: ShownFrame | undefined;
  let indicated:
    | {
        readonly cursor: AgentCursor;
        readonly mark: HTMLElement;
        target: Element;
        readonly untrack: () => void;
        /** Set while the cursor fades out; a point before it fires keeps the cursor. */
        leaving: ReturnType<Window["setTimeout"]> | undefined;
      }
    | undefined;
  /** The clipping ancestors the indicator's scrolls moved, until it rests. */
  const clipped = new Map<Element, Clipped>();
  /** What the dock was last told: the frame's intent and Stop, undefined from the fade's start. */
  let published: { readonly intent: string; readonly stop: () => void } | undefined;
  const publish = (frame: ShownFrame | undefined, intent: string): void => {
    const next = frame === undefined ? undefined : { intent, stop: frame.halt };
    if (next?.stop === published?.stop && next?.intent === published?.intent) return;
    published = next;
    publishAgentOverlay(document, { frame: next ?? null });
  };
  const unindicate = (): void => {
    restoreClips(clipped);
    if (indicated === undefined) return;
    view.clearTimeout(indicated.leaving);
    indicated.untrack();
    indicated.mark.remove();
    indicated.cursor.element.remove();
    indicated = undefined;
  };
  const layer = (): HTMLElement => {
    if (layerElement?.isConnected !== true) {
      layerElement = document.createElement("div");
      layerElement.setAttribute(PROJECT_AGENT_FRAME_ATTRIBUTE, "");
      // Its Stop and Stay here stay usable under a partial preview's fence.
      exemptShellElementV1(layerElement);
      document.body.append(layerElement);
    }
    return layerElement;
  };
  /** The bar's text, model-written: cut by the stylesheet when long, whole in the title. */
  const say = (status: HTMLElement, intent: string): void => {
    status.textContent = intent;
    status.title = intent;
  };
  return {
    layer,
    frame: Object.freeze({
      show(stop: () => void, intent: string): void {
        if (shown !== undefined) {
          shown.stop = stop;
          say(shown.status, intent);
          view.clearTimeout(shown.leaving);
          shown.leaving = undefined;
          shown.box.removeAttribute(PROJECT_AGENT_FRAME_LEAVING_ATTRIBUTE);
          shown.cursor?.element.removeAttribute(PROJECT_AGENT_FRAME_LEAVING_ATTRIBUTE);
          publish(shown, intent);
          return;
        }
        // The request's frame owns the layer: the stream indicator's cursor and mark go at once.
        unindicate();
        const box = document.createElement("div");
        box.setAttribute(PROJECT_AGENT_FRAME_BOX_ATTRIBUTE, "");
        const bar = document.createElement("div");
        const status = document.createElement("span");
        status.setAttribute("role", "status");
        say(status, intent);
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Stop";
        button.addEventListener("click", (event) => {
          // The app's document listeners (a menu's outside-click close) do not see this click.
          event.stopPropagation();
          frame.halt();
        });
        bar.append(status, button);
        box.append(bar);
        // The mount's box changes with the window and with Helm's pane; both resize the mount.
        const track = (): void => cover(box, mount);
        const Observer = (view as unknown as { ResizeObserver?: typeof ResizeObserver })
          .ResizeObserver;
        const observer = Observer === undefined ? undefined : new Observer(track);
        observer?.observe(mount);
        view.addEventListener("resize", track);
        const frame: ShownFrame = {
          box,
          status,
          stop,
          // A Stop held from this frame does nothing once it fades or another frame shows.
          halt: () => {
            if (shown === frame && frame.leaving === undefined) frame.stop();
          },
          untrack: () => {
            observer?.disconnect();
            view.removeEventListener("resize", track);
          },
          cursor: undefined,
          leaving: undefined,
        };
        shown = frame;
        track();
        layer().append(box);
        publish(frame, intent);
      },
      hide(): void {
        if (shown === undefined || shown.leaving !== undefined) return;
        const leaving = shown;
        leaving.box.setAttribute(PROJECT_AGENT_FRAME_LEAVING_ATTRIBUTE, "");
        leaving.cursor?.element.setAttribute(PROJECT_AGENT_FRAME_LEAVING_ATTRIBUTE, "");
        publish(undefined, "");
        leaving.leaving = view.setTimeout(() => {
          leaving.untrack();
          leaving.box.remove();
          leaving.cursor?.element.remove();
          shown = undefined;
        }, PROJECT_AGENT_FRAME_FADE_MS);
      },
      point(target: Element | undefined, label: string): void {
        if (target !== undefined) {
          const mark = document.createElement("div");
          mark.setAttribute(PROJECT_AGENT_HIGHLIGHT_ATTRIBUTE, "");
          cover(mark, target);
          layer().append(mark);
          view.setTimeout(() => mark.remove(), PROJECT_AGENT_HIGHLIGHT_MS);
        }
        if (shown === undefined) return;
        let cursor = shown.cursor;
        if (target !== undefined) {
          const first = cursor === undefined;
          cursor ??= shown.cursor = createCursor(document);
          aim(cursor, target);
          if (first) layer().append(cursor.element);
        }
        // An observation, or a targetless step before any targeted one, shows no cursor.
        if (cursor !== undefined) tell(view, cursor, label);
      },
      rest(): void {
        if (shown?.cursor !== undefined) shown.cursor.label.hidden = true;
      },
    }),
    indicator: Object.freeze({
      point(target: Element, label: string, scroll?: ProjectStreamIndicatorScroll): void {
        if (shown !== undefined) return;
        // Before anything is measured, so the mark and cursor land where the target now is.
        if (scroll !== undefined) bringIntoView(view, mount, target, scroll, clipped);
        if (indicated === undefined) {
          const track = (): void => {
            if (indicated === undefined) return;
            cover(indicated.mark, indicated.target);
            aim(indicated.cursor, indicated.target);
          };
          view.addEventListener("scroll", track, { capture: true, passive: true });
          view.addEventListener("resize", track);
          const mark = document.createElement("div");
          mark.setAttribute(PROJECT_AGENT_HIGHLIGHT_ATTRIBUTE, "");
          indicated = {
            cursor: createCursor(document),
            mark,
            target,
            untrack: () => {
              view.removeEventListener("scroll", track, { capture: true });
              view.removeEventListener("resize", track);
            },
            leaving: undefined,
          };
          aim(indicated.cursor, target);
          layer().append(indicated.cursor.element);
        } else {
          view.clearTimeout(indicated.leaving);
          indicated.leaving = undefined;
          indicated.cursor.element.removeAttribute(PROJECT_AGENT_FRAME_LEAVING_ATTRIBUTE);
          indicated.target = target;
          aim(indicated.cursor, target);
        }
        cover(indicated.mark, target);
        if (!indicated.mark.isConnected) layer().append(indicated.mark);
        tell(view, indicated.cursor, label);
      },
      rest(): void {
        restoreClips(clipped);
        if (indicated === undefined || indicated.leaving !== undefined) return;
        indicated.mark.remove();
        indicated.cursor.element.setAttribute(PROJECT_AGENT_FRAME_LEAVING_ATTRIBUTE, "");
        indicated.leaving = view.setTimeout(unindicate, PROJECT_AGENT_FRAME_FADE_MS);
      },
    }),
  };
}

export function createProjectPagePort(input: {
  readonly view: Window;
  readonly document: Document;
  /** The project application mount. */
  readonly mount: HTMLElement;
  readonly transport: Pick<
    ProjectBrowserTransport,
    "whenIdle" | "postPageEvents" | "reportedCoded" | "acting" | "previewShown"
  >;
  readonly client: Pick<ProjectBrowserClient, "activeCursor" | "phase" | "whenCursor">;
  readonly navigation: Pick<ProjectUiNavigation, "attemptOpen" | "observeIntent">;
  /** Reads every Router query of the document's libraries again (`PagePort.refreshQueries`). */
  readonly refreshQueries: () => void;
  /**
   * An app request shows its frame (true), before it observes or acts, or hides it (false). The
   * preview reveal holds nothing meanwhile (`preview-reveal.ts`).
   */
  readonly framed?: (shown: boolean) => void;
  /** An app request runs on the page (true) or no longer does (false), after the transport is told. */
  readonly acting?: (on: boolean) => void;
}): ProjectPagePort {
  const { view, document, mount, transport, client, navigation } = input;
  const agentFrame = createAgentFrame(view, document, mount);
  // The document's page events (errors, console, route changes), off until the chat subscribes.
  const pageEvents = createProjectPageEvents({ view, transport });
  const port: ProjectPagePort = {
    /** The frame's layer, for the shell's own bars (the preview follower's). */
    layer: agentFrame.layer,
    whenIdle(wake: () => void): () => void {
      if (transport.whenIdle !== undefined) return transport.whenIdle(wake);
      const timer = view.setTimeout(wake, 0);
      return () => view.clearTimeout(timer);
    },
    installedCursor: () => client.activeCursor,
    whenCursor: (cursor, wake) => client.whenCursor(cursor, wake),
    fenced: () => mount.hasAttribute("inert"),
    held: () => client.phase === "held",
    refreshQueries: input.refreshQueries,
    /**
     * Router's own `navigate` is not reachable from the shell, so the port clicks a link: Router's
     * document-level link handler takes a same-origin link click whether or not the browser
     * dispatched it, and every Router navigation then passes the same guards a person's click
     * does (the document guard, authored leave guards, the per-level Router's intent). The link
     * carries no `replace`, so the navigation pushes a history entry and Back returns.
     *
     * Who took the click decides the answer:
     * - a per-level Router asked its intent: `stream` is in place, `document` replaces;
     * - the shell's document guard took it (its capture listener ran first): it assigns the
     *   location;
     * - a plain Router took it: in place;
     * - nobody did: the browser follows the link, which keeps this document only for a hash
     *   change of the same address.
     */
    navigate(url: string): "router" | "document" {
      const target = new URL(url, view.location.href);
      if (target.origin !== view.location.origin)
        throw new TypeError("the page port opens addresses on this origin only");
      const inPlaceByBrowser =
        target.hash !== "" &&
        target.pathname === view.location.pathname &&
        target.search === view.location.search;
      const anchor = document.createElement("a");
      anchor.href = target.href;
      const click = new (view as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      let guardTook = false;
      // Registered after the document guard's capture listener, so it runs after it.
      const afterGuard = (event: Event): void => {
        if (event === click) guardTook = event.defaultPrevented;
      };
      // In the frame's layer, an excluded root: the link's own insertion is no app mutation.
      agentFrame.layer().append(anchor);
      view.addEventListener("click", afterGuard, { capture: true });
      let taken = false;
      let intent: "stream" | "document" | undefined;
      try {
        intent = navigation.observeIntent(() => {
          taken = !anchor.dispatchEvent(click);
        });
      } finally {
        view.removeEventListener("click", afterGuard, { capture: true });
        anchor.remove();
      }
      if (intent !== undefined) return intent === "stream" ? "router" : "document";
      if (guardTook) return "document";
      return taken || inPlaceByBrowser ? "router" : "document";
    },
    routeAttemptOpen: () =>
      navigation.attemptOpen || client.phase === "installing" || routerNavigationPendingV1(view),
    frame:
      input.framed === undefined
        ? agentFrame.frame
        : Object.freeze({
            ...agentFrame.frame,
            show(stop: () => void, intent: string): void {
              input.framed!(true);
              agentFrame.frame.show(stop, intent);
            },
            hide(): void {
              agentFrame.frame.hide();
              input.framed!(false);
            },
          }),
    indicator: agentFrame.indicator,
    reportEvents: (on: boolean): void => pageEvents.report(on),
    acting(on: boolean): void {
      transport.acting?.(on);
      input.acting?.(on);
    },
    eventsReported: (): Promise<void> => pageEvents.reported(),
  };
  return Object.freeze(port);
}
