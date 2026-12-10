/**
 * Browser history transport. The gateway owns admission; every response is decoded to a closed value.
 * Commands use their own route. Status arrives as `event: history` frames on the page's
 * conversations stream (`/__karst/conversations/events`), so history opens no stream of its own: a
 * tab holds one long-lived request, its stream mux carrier.
 */
import {
  projectBrowserHistoryResultV1,
  type BrowserHistoryRequestV1,
  type BrowserHistoryResultV1,
  type BrowserHistoryStatusV1,
} from "@karst/authoring-surface/project-history-browser";

import { helmPageChannel, readHelmClientId, HELM_CLIENT_HEADER } from "@karst/chat/binding";
import { errorText, requestFailureText } from "./request-failure";

const HISTORY_COMMANDS_PATH = "/__karst/history/commands";

export type HistoryCommandResult =
  | {
      readonly kind: "served";
      readonly value: Extract<BrowserHistoryResultV1, { outcome: "served" }>["value"];
    }
  | {
      readonly kind: "refused";
      readonly diagnostics: Extract<BrowserHistoryResultV1, { outcome: "refused" }>["diagnostics"];
    }
  | { readonly kind: "unknown"; readonly message: string };

export interface HistoryChannel {
  send(request: BrowserHistoryRequestV1): Promise<HistoryCommandResult>;
  /** A notification invalidates status and currently visible pages. */
  subscribe(listener: (status: BrowserHistoryStatusV1) => void): () => void;
  close(): void;
}

/** Where streamed status comes from: the conversations page channel by default. */
export interface HistoryStatusSource {
  /** Starts delivery and returns the unsubscribe. */
  subscribe(listener: (status: BrowserHistoryStatusV1) => void): () => void;
}

export interface HistoryChannelOptions {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
  readonly status?: HistoryStatusSource;
}

/** Status from the conversations page channel's stream; subscribing connects it. */
export function helmHistoryStatusSource(): HistoryStatusSource {
  return {
    subscribe(listener) {
      const channel = helmPageChannel();
      const unsubscribe = channel.subscribeHistory(listener);
      channel.connect();
      return unsubscribe;
    },
  };
}

/**
 * How long a page waits on a reload a view started: the shell's own bound on a started reload
 * (`PROJECT_RELOAD_SETTLE_MS`). A view request older than this no longer counts as in flight.
 */
export const RELOAD_WAIT_MS = 15_000;

// The page's `view_revision` requests in flight, from any panel or bundle: a view reloads the page.
// Each is marked expired once `RELOAD_WAIT_MS` passed. Listeners hear each start, answer and expiry.
const PAGE_VIEWS = Symbol.for("karst.helm.history-views.v3");
interface PageViews {
  readonly started: Set<{ expired: boolean }>;
  readonly listeners: Set<() => void>;
}
type PageViewsHolder = { [PAGE_VIEWS]?: PageViews };
const pageViews = (): PageViews =>
  ((globalThis as PageViewsHolder)[PAGE_VIEWS] ??= { started: new Set(), listeners: new Set() });

/**
 * How many `view_revision` requests of this page's history channels await their answer, not
 * counting one that has waited `RELOAD_WAIT_MS`: its promise may still settle.
 */
export function historyViewsInFlight(): number {
  let count = 0;
  for (const view of pageViews().started) if (!view.expired) count += 1;
  return count;
}

/** Calls `listener` whenever `historyViewsInFlight` may have changed; returns the unsubscribe. */
export function watchHistoryViews(listener: () => void): () => void {
  const { listeners } = pageViews();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Counts `run`, a `view_revision` request, in `historyViewsInFlight` until it settles. */
export async function countHistoryView<T>(run: () => Promise<T>): Promise<T> {
  const views = pageViews();
  const view = { expired: false };
  const changed = (): void => {
    for (const listener of [...views.listeners]) listener();
  };
  views.started.add(view);
  const expiry = setTimeout(() => {
    view.expired = true;
    changed();
  }, RELOAD_WAIT_MS);
  changed();
  try {
    return await run();
  } finally {
    clearTimeout(expiry);
    views.started.delete(view);
    changed();
  }
}

export function createHistoryChannel(options: HistoryChannelOptions): HistoryChannel {
  const unsubscribes = new Set<() => void>();
  let closed = false;
  const post = async (request: BrowserHistoryRequestV1): Promise<HistoryCommandResult> => {
    const clientId = options.clientId();
    if (clientId === null)
      return { kind: "unknown", message: "This page has no project client identity." };
    const effect = request.kind === "read_history" ? "read" : "write";
    let answered = false;
    try {
      const response = await options.fetch(HISTORY_COMMANDS_PATH, {
        method: "POST",
        headers: { "content-type": "application/json", [HELM_CLIENT_HEADER]: clientId },
        body: JSON.stringify(request),
        cache: "no-store",
      });
      answered = true;
      if (response.status >= 500)
        throw new Error(`history service failed: HTTP ${String(response.status)}`);
      const body = await response.text();
      if (body.length > 4 * 1024 * 1024) throw new TypeError("History response is too large.");
      const result = projectBrowserHistoryResultV1(request, JSON.parse(body) as unknown);
      return result.outcome === "served"
        ? { kind: "served", value: result.value }
        : { kind: "refused", diagnostics: result.diagnostics };
    } catch (error) {
      return { kind: "unknown", message: requestFailureText(effect, answered, errorText(error)) };
    }
  };

  return {
    send(request) {
      return request.kind === "view_revision"
        ? countHistoryView(() => post(request))
        : post(request);
    },
    subscribe(listener) {
      if (closed || options.status === undefined) return () => {};
      const unsubscribe = options.status.subscribe(listener);
      unsubscribes.add(unsubscribe);
      return () => {
        if (!unsubscribes.delete(unsubscribe)) return;
        unsubscribe();
      };
    },
    close() {
      closed = true;
      for (const unsubscribe of [...unsubscribes]) unsubscribe();
      unsubscribes.clear();
    },
  };
}

/** The current shell mounts one panel. Status rides the conversations page channel; commands are independent of Pi. */
export function historyPageChannel(): HistoryChannel {
  return createHistoryChannel({
    fetch: (url, init) => globalThis.fetch(url, init),
    clientId: () => (typeof document === "undefined" ? null : readHelmClientId(document)),
    status: helmHistoryStatusSource(),
  });
}

/** An accepted revision or record id as Helm shows it: its first 20 characters. */
export function shortId(id: string): string {
  return id.length > 24 ? `${id.slice(0, 20)}…` : id;
}
