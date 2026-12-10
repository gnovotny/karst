import { PARTIAL_PREVIEW_HEADER } from "@karst/server-operation";
/**
 * Document-wide interaction policy while a partial component is visible. Portals can leave the
 * mount, so every application body subtree is inert; the Helm aside remains usable for Cancel, and
 * the shell elements registered with `exemptShellElementV1` (the agent frame layer) for theirs.
 * This does not restrict setup, programmatic events or ambient effects.
 *
 * The fence is a project setting (`execution.partialPreviewFence`, default off): the shell enables
 * it per document from its bootstrap (`enablePartialPreviewFenceV1`), and until then a lease makes
 * nothing inert, whichever bundle or holder takes it. Every `partial` lease, fence or not, marks the
 * page as showing a partial preview (`partialPreviewShownV1`); a `cover` lease (the overlay panel's)
 * only fences. While a partial one is held, the page sends
 * `PARTIAL_PREVIEW_HEADER` on its server-function and program calls and on its own code's
 * same-origin writes (`markPartialPreviewWritesV1`), and the host and the program owner refuse the
 * writes among them. Other channels go unmarked: `XMLHttpRequest`, `sendBeacon`, form posts, GET
 * and HEAD handlers that write, `no-cors` fetches, module routes, uploads on an earlier grant.
 *
 * An inert element takes no hit test, so a wheel over a fenced scroller (the shell's app mount,
 * a body child or inside Helm's application pane) lands on the body and scrolls nothing: the fence
 * scrolls that element itself by the wheel's delta. Touch drags and scroll keys stay blocked.
 */
/** Pixels one line of a line-mode wheel delta scrolls (`deltaMode` 1), as Chrome's line step. */
const WHEEL_LINE_PX = 40;
const SCROLLS = /^(auto|scroll|overlay)$/;
const holds = (element: Element, x: number, y: number): boolean => {
  const rect = element.getBoundingClientRect();
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
};
/**
 * Scrolls the innermost element of `root` under (`x`, `y`) that scrolls on one axis by `delta`
 * (in `deltaMode` units), found by boxes since an inert subtree takes no hit test: down through
 * the last child whose box holds the point (later siblings paint over earlier ones), then back up.
 * Each element whose overflow on the axis scrolls takes the delta; the first whose offset moved
 * ends it. Offsets, not ends, are compared, so a reversed scroller (`column-reverse`, RTL) and one
 * with no overflow on the axis are told apart by what the scroll did.
 */
function scrollUnder(
  view: Window,
  root: Element,
  x: number,
  y: number,
  horizontal: boolean,
  delta: number,
  deltaMode: number,
): void {
  const path = [root];
  for (let at: Element | null = root; at !== null;) {
    let child: Element | null = at.lastElementChild;
    while (child !== null && !holds(child, x, y)) child = child.previousElementSibling;
    if (child !== null) path.push(child);
    at = child;
  }
  for (const element of path.reverse()) {
    const style = view.getComputedStyle(element);
    if (!SCROLLS.test(horizontal ? style.overflowX : style.overflowY)) continue;
    const page = horizontal ? element.clientWidth : element.clientHeight;
    const by = delta * (deltaMode === 1 ? WHEEL_LINE_PX : deltaMode === 2 ? page : 1);
    const offset = (): number => (horizontal ? element.scrollLeft : element.scrollTop);
    const before = offset();
    element.scrollBy(
      horizontal ? { left: by, behavior: "instant" } : { top: by, behavior: "instant" },
    );
    if (offset() !== before) return;
  }
}
interface Fence {
  readonly leases: Map<object, Element | undefined>;
  readonly sync: () => void;
  readonly stop: () => void;
}
interface ElementInertOwners {
  readonly leases: Set<object>;
  initiallyInert: boolean;
}
interface DocumentFences {
  readonly elements: Map<Element, ElementInertOwners>;
  /** Body-level shell elements over the page, never fenced. */
  readonly shell: Set<Element>;
  /** The project's `execution.partialPreviewFence`; without it no lease fences. */
  enabled?: true;
  /** Leases held now, fence or not: the page shows a partial preview while it is above 0. */
  shown: number;
  partial?: Fence;
}
// The shell and installed client runtime are separate bundles. They share the actual document,
// so its symbol slot owns the leases, observer and listeners rather than either module copy.
const REGISTRY = Symbol.for("karst.interaction-fences/v1");
function documentFences(document: Document): DocumentFences {
  const host = document as Document & { [REGISTRY]?: DocumentFences };
  return (host[REGISTRY] ??= { elements: new Map(), shell: new Set(), shown: 0 });
}
/**
 * Exempts `element`, a body-level shell element such as the agent frame layer, from every partial
 * fence until the returned release. Register it before appending it. `document` is the page it
 * goes into: a node Solid clones from a template belongs to the template's document until then.
 */
export function exemptShellElementV1(
  element: Element,
  document: Document = element.ownerDocument,
): () => void {
  const registry = documentFences(document);
  registry.shell.add(element);
  return () => {
    registry.shell.delete(element);
    registry.partial?.sync();
  };
}
/** Turns the partial preview fence on for `document`, from the project's setting. */
export function enablePartialPreviewFenceV1(document: Document): void {
  documentFences(document).enabled = true;
}
/** Whether `document` shows a partial preview now: one field read. */
export function partialPreviewShownV1(document: Document | undefined): boolean {
  return (
    ((document as (Document & { [REGISTRY]?: DocumentFences }) | undefined)?.[REGISTRY]?.shown ??
      0) > 0
  );
}
/**
 * Wraps `view.fetch` so the page's own same-origin request of a method other than GET or HEAD (an
 * HTTP handler's) carries {@link PARTIAL_PREVIEW_HEADER} while the page shows a partial preview.
 * Otherwise a call costs one field read. While one is shown every call is sent as the `Request`
 * fetch would build from its arguments (an `init` that is itself a `Request` keeps its method and
 * body), its address resolved against the document's base URL as fetch resolves it.
 */
export function markPartialPreviewWritesV1(view: Window): void {
  const send = view.fetch;
  view.fetch = (input, init) => {
    if (!partialPreviewShownV1(view.document)) return send.call(view, input, init);
    let request: Request;
    try {
      request =
        input instanceof Request
          ? new Request(input, init)
          : new Request(new URL(String(input), view.document.baseURI), init);
    } catch {
      return send.call(view, input, init);
    }
    if (
      request.method !== "GET" &&
      request.method !== "HEAD" &&
      new URL(request.url).origin === view.location.origin
    )
      request.headers.set(PARTIAL_PREVIEW_HEADER, "1");
    return send.call(view, request);
  };
}
/** Whether a partial preview's fence is up in `document`. */
export function partialPreviewFencedV1(document: Document): boolean {
  return (document as Document & { [REGISTRY]?: DocumentFences })[REGISTRY]?.partial !== undefined;
}
/** Independent holders cannot remove each other's inert attribute. */
export function acquireElementInertV1(element: Element): () => void {
  const registry = documentFences(element.ownerDocument);
  let owners = registry.elements.get(element);
  if (owners === undefined) {
    owners = { leases: new Set(), initiallyInert: element.hasAttribute("inert") };
    registry.elements.set(element, owners);
  }
  const token = {};
  owners.leases.add(token);
  element.setAttribute("inert", "");
  const owned = owners;
  return () => {
    if (!owned.leases.delete(token) || owned.leases.size > 0) return;
    registry.elements.delete(element);
    if (!owned.initiallyInert) element.removeAttribute("inert");
  };
}
/** The browser gate adopts the bootstrap's initial main-mount inert flag exactly once. */
export function releaseBootstrapElementInertV1(element: Element): void {
  const owners = documentFences(element.ownerDocument).elements.get(element);
  if (owners === undefined) element.removeAttribute("inert");
  else {
    owners.initiallyInert = false;
    if (owners.leases.size === 0) element.removeAttribute("inert");
  }
}
const EVENTS = [
  "click",
  "dblclick",
  "auxclick",
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "keydown",
  "keyup",
  "beforeinput",
  "input",
  "change",
  "submit",
  "reset",
  "touchstart",
  "touchend",
  "dragstart",
  "drop",
  "contextmenu",
  "focusin",
];

/**
 * A lease owns only this preview's fence. Other preview owners may remain after it releases. A
 * `partial` lease (a partial component is shown) also marks the page as showing a partial preview,
 * which refuses its writes; a `cover` lease (a panel over the page) only fences. With the fence off
 * for the document a `cover` lease changes nothing.
 */
export function blockPartialPreviewInteraction(
  document: Document,
  mount?: Element,
  kind: "partial" | "cover" = "partial",
): () => void {
  const registry = documentFences(document);
  const counts = kind === "partial";
  if (counts) registry.shown += 1;
  let held = true;
  const shownRelease = (): boolean => {
    if (!held) return false;
    held = false;
    if (counts) registry.shown -= 1;
    return true;
  };
  if (registry.enabled !== true) return () => void shownRelease();
  let fence = registry.partial;
  if (fence === undefined) {
    const leases = new Map<object, Element | undefined>();
    const elements = new Map<Element, () => void>();
    const helm = document.querySelector("[data-helm-shell]");
    // Solid Portal keeps logical ancestry on _$host. Physical containment in the Helm aside does not
    // make an application's portaled child a shell control.
    const shellOwned = (target: Node): boolean => {
      const seen = new Set<Node>();
      for (let node: Node | null = target; node !== null && !seen.has(node);) {
        seen.add(node);
        if ([...leases.values()].some((root) => root === node)) return false;
        if (node === helm || registry.shell.has(node as Element)) return true;
        node =
          (node as Node & { _$host?: Node; host?: Node })._$host ??
          node.parentNode ??
          (node as Node & { host?: Node }).host ??
          null;
      }
      return false;
    };
    const sync = (): void => {
      const roots = new Set<Element>();
      // Catalog panels wrap both shell and app. Fence siblings along the path to the Helm aside,
      // never their shared ancestor, so Cancel remains reachable in either layout mode. A body
      // portal of a shell control (a Helm popover) is the shell's.
      const collect = (parent: Element): void => {
        for (const element of parent.children) {
          if (element === helm || shellOwned(element)) continue;
          if (helm !== null && element.contains(helm)) collect(element);
          else roots.add(element);
        }
      };
      collect(document.body);
      for (const root of leases.values()) if (root !== undefined) roots.add(root);
      for (const element of helm?.querySelectorAll("*") ?? []) {
        if ((element as Element & { _$host?: Node })._$host !== undefined && !shellOwned(element))
          roots.add(element);
      }
      for (const [element, release] of elements)
        if (!roots.has(element)) {
          release();
          elements.delete(element);
        }
      for (const element of roots) {
        if (!elements.has(element)) elements.set(element, acquireElementInertV1(element));
        if (!element.hasAttribute("inert")) element.setAttribute("inert", "");
      }
    };
    // Capture also covers a newly created portal before the MutationObserver callback. Synthetic
    // events are intentionally unaffected: this is user interaction policy, not an effect sandbox.
    const block = (event: Event): void => {
      if (!event.isTrusted) return;
      const path = event.composedPath();
      const target = path[0];
      if (target instanceof document.defaultView!.Node && shellOwned(target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === "focusin") (document.activeElement as HTMLElement | null)?.blur?.();
    };
    const view = document.defaultView;
    /**
     * The person's wheel scrolls the fenced subtree under its point (`scrollUnder`) on the wheel's
     * dominant axis. Only the fenced root fenced last whose box holds the point is searched: a
     * root under it (the mount under a dialog) is not in the wheel's scroll chain. Where the
     * document scrolls instead, the browser scrolls it as ever.
     */
    const wheel = (event: WheelEvent): void => {
      if (!event.isTrusted || event.ctrlKey) return;
      const target = event.composedPath()[0];
      if (target instanceof view!.Node && shellOwned(target)) return;
      // Shift turns a vertical wheel horizontal where the platform has not already.
      const sideways = event.shiftKey && event.deltaX === 0;
      const dx = sideways ? event.deltaY : event.deltaX;
      const dy = sideways ? 0 : event.deltaY;
      const horizontal = Math.abs(dx) > Math.abs(dy);
      const delta = horizontal ? dx : dy;
      if (delta === 0) return;
      const { clientX: x, clientY: y } = event;
      let root: Element | undefined;
      for (const element of elements.keys()) if (holds(element, x, y)) root = element;
      if (root !== undefined) scrollUnder(view!, root, x, y, horizontal, delta, event.deltaMode);
    };
    for (const type of EVENTS)
      view?.addEventListener(type, block, { capture: true, passive: false });
    view?.addEventListener("wheel", wheel, { capture: true, passive: true });
    const observer = view === null ? undefined : new view.MutationObserver(sync);
    observer?.observe(document.body, { childList: true, subtree: true });
    fence = {
      leases,
      sync,
      stop: () => {
        observer?.disconnect();
        for (const type of EVENTS) view?.removeEventListener(type, block, true);
        view?.removeEventListener("wheel", wheel, true);
        for (const release of elements.values()) release();
        elements.clear();
      },
    };
    registry.partial = fence;
  }
  const token = {};
  fence.leases.set(token, mount);
  fence.sync();
  const owned = fence;
  return () => {
    if (!shownRelease() || !owned.leases.delete(token)) return;
    if (owned.leases.size === 0) {
      owned.stop();
      delete registry.partial;
    } else owned.sync();
  };
}
