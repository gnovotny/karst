// What the browser shell needs of the page's conversation channel, without the channel's code: the
// shell's bundle and each bundle holding `helmPageChannel` meet at this registered symbol.

/** The page's one `ConversationsChannel`, set by `helmPageChannel` once something on the page uses it. */
export const HELM_PAGE_CHANNEL: unique symbol = Symbol.for("karst.helm.page-channel.v2");

/**
 * The page's stream fetch, set by the browser shell to its stream mux: a conversation channel sends
 * each events request through it, so the stream shares the tab's one carrier. A page without it
 * sends events through the channel's own `fetch`.
 */
export const PAGE_STREAM_FETCH: unique symbol = Symbol.for("karst.page-stream-fetch.v1");

export type PageStreamFetch = (input: string, init: RequestInit) => Promise<Response>;

/**
 * The document's page port, set by the browser shell's transport on its own window: what an app
 * request's executor needs of the shell's delivery, router and app mount. A page without it runs
 * no app request.
 */
export const PAGE_PORT: unique symbol = Symbol.for("karst.page-port.v1");

/** A release cursor of the project's feed, as the shell's `ProjectBrowserCursorV1`. */
export interface PagePortCursor {
  readonly epoch: string;
  readonly seq: number;
}

/**
 * Plain functions, so the shell imports no chat code for them. A wait takes a callback and returns
 * its cancel; the callback runs at most once, never during the call that registers it.
 */
export interface PagePort {
  /** Wakes once a task has passed with none of the document's server calls in flight. */
  whenIdle(wake: () => void): () => void;
  /** The cursor of the release the document runs; undefined before its first install. */
  installedCursor(): PagePortCursor | undefined;
  /**
   * Wakes when the document has settled `cursor` or a later one of its epoch: `installed` when it
   * runs that release, `held` when it kept its previous one. A cursor of another epoch than the
   * document's is not ordered and wakes nothing. The caller bounds the wait.
   */
  whenCursor(cursor: PagePortCursor, wake: (state: "installed" | "held") => void): () => void;
  /** Whether the app mount is fenced (`inert` during an install or a hold). */
  fenced(): boolean;
  /** Whether the document holds a release: a newer one ended held and it keeps its previous one. */
  held(): boolean;
  /**
   * Reads every query the app's router holds again, as after a change of its rows the document has
   * not heard of yet. The reads are server calls in flight for `whenIdle`.
   */
  refreshQueries(): void;
  /**
   * Opens `url`, an address on this origin, as a click on a link to it does: `router` when the
   * app's router took it and this document stays (also a hash change of the same address),
   * `document` when a document navigation replaces this document. A `router` navigation is under
   * way, not finished: the address changes when the router commits it, and an authored leave
   * guard can still refuse it.
   */
  navigate(url: string): "router" | "document";
  /**
   * Whether a route attempt or a release install is open: a server-rendered route the shell is
   * still streaming, a client-rendered Router's navigation it has not settled (it still shows the
   * previous route), or a release being committed.
   */
  routeAttemptOpen(): boolean;
  /** The frame around the app mount that says the agent is using this tab. */
  readonly frame: {
    /**
     * Shows the frame, or keeps the one shown: its bar reads `intent`, and `stop` runs when the
     * person presses its Stop.
     */
    show(stop: () => void, intent: string): void;
    hide(): void;
    /**
     * Before a step acts: with a `target`, moves the agent cursor to the point a click on it lands
     * and marks it briefly; without one the cursor stays. The cursor's tooltip reads `label`.
     */
    point(target: Element | undefined, label: string): void;
    /** The run ended: the tooltip hides, the cursor stays while the frame does. */
    rest(): void;
  };
  /** Turns the document's page-event reports to the host on or off. */
  reportEvents(on: boolean): void;
  /**
   * An app request runs on this document (true) or no longer does (false): meanwhile its server
   * calls are the agent's, and the journal records them so (`REQUESTER_HEADER`), and the preview
   * follower opens no page, so the request answers for the page it opened.
   */
  acting(on: boolean): void;
  /**
   * Resolves once the host has every page event the document recorded so far: at once when none
   * waits. Never rejects.
   */
  eventsReported(): Promise<void>;
}

/** Tells a channel stopped by a signed-out refusal that a user holds the cookie. A page with none: nothing. */
export function resumeHelmPageChannel(): void {
  (globalThis as { [HELM_PAGE_CHANNEL]?: { resume(): void } })[HELM_PAGE_CHANNEL]?.resume();
}
