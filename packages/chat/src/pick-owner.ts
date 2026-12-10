// The page's one element picker owner. Every chat that shows picks
// registers here; the last one whose composer took focus owns the page: it alone answers Ctrl held
// alone (hold-to-pick), and its picks alone are highlighted. One picker runs on the page at a time:
// starting one stops any other, and a change of owner stops a picker the previous owner started.
// One document listener and one highlight per page, however many chats; page memory on a
// `Symbol.for` global, as the composer store, since the embedded and standalone Helm bundles can
// share a page. Plain TS without Solid: each client is called back in its own reactive instance.
// The owner also holds the page's one application watch: every chat that shows picks or page
// context reads availability again when the application starts, swaps or stops.
//
// Example: chats A and B register (A first, so A owns). Focusing B's composer makes B the owner
// and redraws B's picks; Ctrl held now starts B's picker, and its click lands in B's draft.

import { startElementPicker, type ElementPickerOptions } from "./element-picker";
import { createPageHighlight, type PageHighlight, type PageHighlightBox } from "./page-highlight";
import { PROJECT_VERSION_ATTRIBUTE } from "./page-picks";

/** One registered chat. */
export interface PickOwnerClient {
  /** Ctrl was pressed alone while this chat owns the page: start a held selection if it can. */
  readonly hold: () => void;
  /** The picker this chat started stopped: picked out, cancelled, Ctrl released, another picker or owner. */
  readonly stopped: () => void;
  /** Another chat's element is picked: close this chat's popover, its comment kept. */
  readonly settle: () => void;
  /** This chat's live picks' boxes, drawn while it owns the page. */
  readonly boxes: () => readonly PageHighlightBox[];
}

export interface PagePickOwner {
  /** Adds `client`; the first one owns the page until another takes focus. Returns the removal. */
  register(client: PickOwnerClient): () => void;
  /** `client`'s composer took focus (or it starts a pick): it owns the page from now. */
  focus(client: PickOwnerClient): void;
  owner(): PickOwnerClient | undefined;
  /** Starts the page's picker for `client`, stopping any other; `held` while Ctrl is held. */
  start(client: PickOwnerClient, held: boolean, options: ElementPickerOptions): void;
  /** Stops `client`'s picker, when it runs one. */
  stop(client: PickOwnerClient): void;
  /** Whether `client`'s picker runs because Ctrl is held. */
  held(client: PickOwnerClient): boolean;
  /** `client` opens the popover of a picked element: one is open per page, so every other chat settles. */
  opens(client: PickOwnerClient): void;
  /** `client`'s boxes changed: drawn when it owns the page. */
  redraw(client: PickOwnerClient): void;
  /**
   * Calls `changed` whenever the project application's mount gains, changes or loses its running
   * version (`data-project-version`, set once the image installed its page observation), or an
   * element gains or loses `data-project-application`. One observer per page while any watch is
   * held. Returns the removal.
   */
  watchApplication(changed: () => void): () => void;
}

const PAGE_OWNER = Symbol.for("karst.chat.pick-owner.v1");

function createPagePickOwner(document: Document): PagePickOwner {
  const window = document.defaultView!;
  // Owner first: a focus moves a client to the front; a removal leaves the next one owning.
  let clients: PickOwnerClient[] = [];
  let active:
    | { readonly client: PickOwnerClient; readonly held: boolean; readonly stop: () => void }
    | undefined;
  let highlight: PageHighlight | undefined;
  const watchers = new Set<() => void>();
  let observer: MutationObserver | undefined;

  const stopActive = (): void => {
    const current = active;
    if (current === undefined) return;
    active = undefined;
    current.stop();
    current.client.stopped();
  };
  const draw = (): void => {
    const boxes = clients[0]?.boxes() ?? [];
    if (boxes.length === 0) {
      highlight?.dispose();
      highlight = undefined;
      return;
    }
    highlight ??= createPageHighlight(document, "selection");
    highlight.show(boxes);
  };
  // Ctrl pressed alone selects while it is held; Ctrl with another key is a shortcut and cancels it.
  const keyDown = (event: KeyboardEvent): void => {
    if (event.key === "Control") {
      if (
        !event.repeat &&
        !event.altKey &&
        !event.shiftKey &&
        !event.metaKey &&
        active === undefined
      )
        clients[0]?.hold();
    } else if (active?.held === true) stopActive();
  };
  const release = (event: Event): void => {
    if (
      active?.held === true &&
      (event.type === "blur" || (event as KeyboardEvent).key === "Control")
    )
      stopActive();
  };
  const listen = (on: boolean): void => {
    if (on) {
      document.addEventListener("keydown", keyDown, true);
      document.addEventListener("keyup", release, true);
      window.addEventListener("blur", release);
    } else {
      document.removeEventListener("keydown", keyDown, true);
      document.removeEventListener("keyup", release, true);
      window.removeEventListener("blur", release);
    }
  };
  const own = (client: PickOwnerClient): void => {
    if (clients[0] === client || !clients.includes(client)) return;
    if (active !== undefined && active.client !== client) stopActive();
    clients = [client, ...clients.filter((held) => held !== client)];
    draw();
  };
  return {
    register(client) {
      if (clients.includes(client)) return () => {};
      clients = [...clients, client];
      if (clients.length === 1) {
        listen(true);
        draw();
      }
      return () => {
        if (!clients.includes(client)) return;
        if (active?.client === client) stopActive();
        const owned = clients[0] === client;
        clients = clients.filter((held) => held !== client);
        if (clients.length === 0) listen(false);
        if (owned) draw();
      };
    },
    focus: own,
    owner: () => clients[0],
    start(client, held, options) {
      if (!clients.includes(client)) return;
      own(client);
      stopActive();
      active = { client, held, stop: startElementPicker(document, options) };
    },
    stop(client) {
      if (active?.client === client) stopActive();
    },
    held: (client) => active?.client === client && active.held,
    opens(client) {
      for (const other of clients) if (other !== client) other.settle();
    },
    redraw(client) {
      if (clients[0] === client) draw();
    },
    watchApplication(changed) {
      const watch = (): void => {
        changed();
      };
      watchers.add(watch);
      if (observer === undefined && typeof window.MutationObserver === "function") {
        observer = new window.MutationObserver(() => {
          for (const notify of [...watchers]) notify();
        });
        observer.observe(document.documentElement, {
          subtree: true,
          attributes: true,
          attributeFilter: [PROJECT_VERSION_ATTRIBUTE, "data-project-application"],
        });
      }
      return () => {
        if (!watchers.delete(watch) || watchers.size > 0) return;
        observer?.disconnect();
        observer = undefined;
      };
    },
  };
}

type PageOwnerHolder = {
  [PAGE_OWNER]?: { readonly document: Document; readonly owner: PagePickOwner };
};

/** The page's picker owner for `document`, created on first use. */
export function pagePickOwner(document: Document): PagePickOwner {
  const holder = globalThis as PageOwnerHolder;
  const current = holder[PAGE_OWNER];
  if (current !== undefined && current.document === document) return current.owner;
  const owner = createPagePickOwner(document);
  holder[PAGE_OWNER] = { document, owner };
  return owner;
}
