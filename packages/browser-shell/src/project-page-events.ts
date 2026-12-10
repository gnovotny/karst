/**
 * The document's page events: what happens in it that no coded diagnostic reports, posted to the
 * host as it happens (`ProjectPageEventsV1`) for the event log of the conversations its chat is
 * subscribed to.
 *
 * Off, the default, it holds nothing but the window's capture listeners that follow which event is
 * being dispatched (from the shell's boot): no other listener, no wrapper, no post. On (the page port's
 * `reportEvents(true)`, while the document's chat is subscribed to a conversation) it reports:
 *
 * - uncaught errors and unhandled rejections the document did not already post as a coded
 *   diagnostic (`ProjectBrowserTransport.reportedCoded`). An error a listener of Helm's throws is
 *   left out: one raised while an event is dispatched at an element of Helm's roots
 *   (`PAGE_CAPTURE_EXCLUDED_ROOTS`), where Solid delegates the handlers of what Helm portals there
 *   and where Helm's own listeners sit. App code listens on none of them. An error of a listener
 *   on the window, the document or the body, or of an app event a Helm listener dispatches, stays:
 *   Helm's and the app's listeners share those, and Solid delegates the handlers of what both
 *   portal to the body there, so an error of a Helm dialog portaled to the body stays. A
 *   rejection arrives outside any dispatch and stays too. App code a Helm listener's microtasks
 *   run while its event is still dispatched (a trusted event runs them between listeners) is
 *   left out with it. The browser's `ResizeObserver` loop
 *   notice (no error object) is left out whoever's observer caused it;
 * - `console.error` and `console.warn` calls. Karst's shell, chat, client runtime and interpreter
 *   print nothing through these two, so every call is the app's, a package's or the Solid kernel's
 *   message about the app, and none is filtered. The wrapper calls the original first with the
 *   same receiver and arguments, so what the console shows, returns or throws is unchanged, and
 *   turning reporting off puts the original back;
 * - route changes, with the whole address (path, query and hash);
 * - once per document, that the document is there, with its address.
 *
 * An error, rejection or console entry recorded while an agent preview step is applying or shown
 * (`ProjectBrowserTransport.previewShown`) carries `preview: true`: it is the unsaved step's.
 *
 * A noisy page is capped: at most {@link PROJECT_PAGE_EVENTS_WINDOW_MAX} events are queued per
 * {@link PROJECT_PAGE_EVENTS_WINDOW_MS}; the rest are only counted, and the count rides the next
 * post. A count no post carried by the window's end goes alone then, at most once a window, so a
 * flood after which the document queues nothing still reports what it left out, and a sustained
 * one costs one post a window for its count. One post is in flight at a time, each of at most 20
 * entries. On `pagehide` what is queued and counted goes in one `keepalive` post, so a reload does
 * not lose the errors that preceded it.
 *
 * A post leaves a task after its event, so an answer the document sends right after an event would
 * reach the host first. `reported()` sends what is queued and counted at once and resolves when the
 * host has it: an observation's result waits for it, so its log holds what led up to the capture.
 */
import { APPLICATION_NAVIGATE_EVENT } from "@karst/atlas";
import { karstKeyFromLink } from "@karst/chat/karst-provider";
import { PAGE_CAPTURE_EXCLUDED_ROOTS } from "@karst/client-runtime/helm-document";

import {
  PROJECT_PAGE_EVENT_ADDRESS_MAX,
  PROJECT_PAGE_EVENT_TEXT_MAX,
  PROJECT_PAGE_EVENTS_ENTRIES_MAX,
  type ProjectPageEventV1,
} from "./project-browser-protocol";
import type { ProjectBrowserTransport } from "./project-browser-transport";

/** The cap's window. */
export const PROJECT_PAGE_EVENTS_WINDOW_MS = 10_000;
/** Events a document queues per window; later ones in the window are counted, not sent. */
export const PROJECT_PAGE_EVENTS_WINDOW_MAX = 60;

/**
 * The events whose dispatch the reporter follows, to tell whose listener threw: every event Solid
 * delegates, those Helm's code listens to on its elements, and the navigation Helm asks of the
 * app's Router (`APPLICATION_NAVIGATE_EVENT`, dispatched on the document), whose Router listener
 * is the app's.
 */
const DISPATCHED_EVENT_TYPES = [
  APPLICATION_NAVIGATE_EVENT,
  ...["beforeinput", "click", "dblclick", "contextmenu", "focusin", "focusout", "input"],
  ...["keydown", "keyup", "mousedown", "mousemove", "mouseout", "mouseover", "mouseup"],
  ...["pointerdown", "pointermove", "pointerout", "pointerover", "pointerup"],
  ...["touchend", "touchmove", "touchstart"],
  ...["blur", "cancel", "change", "dragstart", "focus", "lostpointercapture", "pointercancel"],
  ...["pointerenter", "pointerleave", "scroll", "scrollend", "selectstart", "submit", "toggle"],
] as const;

/** How the browser's ResizeObserver loop notice begins (Chrome's and Firefox's wordings). */
const RESIZE_LOOP_NOTICE = "ResizeObserver loop ";

/** Values of one console argument that are visited when it is printed as JSON. */
const CONSOLE_ARGUMENT_VALUES_MAX = 64;

export interface ProjectPageEvents {
  /** Turns the document's reports on or off. Idempotent. */
  report(on: boolean): void;
  /**
   * Sends what is queued now, and resolves once the host answered every post: at once when
   * nothing is queued or in flight, or reporting is off. Never rejects.
   */
  reported(): Promise<void>;
}

type Fault = { readonly code?: string; readonly message?: string; readonly text: string };

function isObject(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

/** What a thrown value says of itself; a value that refuses to be read says nothing. */
function faultOf(value: unknown): Fault {
  try {
    if (!isObject(value)) return { message: String(value), text: String(value) };
    const { name, message, code } = value as {
      readonly name?: unknown;
      readonly message?: unknown;
      readonly code?: unknown;
    };
    if (typeof message !== "string") return { text: printed(value) };
    return {
      ...(typeof code === "string" ? { code } : {}),
      message,
      text: typeof name === "string" && name !== "" ? `${name}: ${message}` : message,
    };
  } catch {
    return { text: "unprintable error" };
  }
}

/** One console argument as text: a string as it is, an error as `Name: message`, else bounded JSON. */
function printed(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    if (!isObject(value)) return String(value);
    if (typeof (value as { message?: unknown }).message === "string") return faultOf(value).text;
    let left = CONSOLE_ARGUMENT_VALUES_MAX;
    const json = JSON.stringify(value, (_key, item: unknown) => {
      if (left-- <= 0) throw new RangeError("too large to print");
      return item;
    });
    return json ?? Object.prototype.toString.call(value);
  } catch {
    try {
      return Object.prototype.toString.call(value);
    } catch {
      return "unprintable value";
    }
  }
}

export function createProjectPageEvents(input: {
  readonly view: Window;
  readonly transport: Pick<
    ProjectBrowserTransport,
    "postPageEvents" | "reportedCoded" | "previewShown"
  >;
}): ProjectPageEvents {
  const { view, transport } = input;
  let stop: (() => void) | undefined;
  /** The document said it is there. */
  let announced = false;
  let queue: ProjectPageEventV1[] = [];
  /** Events the cap or a failed post left out since the last post that carried the count. */
  let dropped = 0;
  /** Set while the window holds a count: posts it alone at the window's end. */
  let countTimer: number | undefined;
  /** The window ended with a count no post carried: the next free moment posts it. */
  let countDue = false;
  let windowStart = 0;
  let windowCount = 0;
  let timer: number | undefined;
  let posting = false;
  /** Settles with the post in flight. */
  let inFlight: Promise<void> = Promise.resolve();
  /** Errors a reported console call printed: one of them thrown afterwards is the same event. */
  let logged = new WeakSet<object>();

  const flush = (keepalive: boolean): void => {
    if (timer !== undefined) view.clearTimeout(timer);
    timer = undefined;
    const post = transport.postPageEvents;
    if (post === undefined || (queue.length === 0 && dropped === 0) || (posting && !keepalive))
      return;
    if (keepalive && queue.length > PROJECT_PAGE_EVENTS_ENTRIES_MAX) {
      // One post outlives the document: it carries the newest entries.
      dropped += queue.length - PROJECT_PAGE_EVENTS_ENTRIES_MAX;
      queue = queue.slice(-PROJECT_PAGE_EVENTS_ENTRIES_MAX);
    }
    const batch = queue.splice(0, PROJECT_PAGE_EVENTS_ENTRIES_MAX);
    const left = dropped;
    dropped = 0;
    countDue = false;
    posting = true;
    let sent: Promise<void>;
    try {
      sent = post.call(transport, batch, left, keepalive);
    } catch (error) {
      sent = Promise.reject(error instanceof Error ? error : new Error("page events not posted"));
    }
    inFlight = sent
      .then(
        () => true,
        () => false,
      )
      .then((ok) => {
        posting = false;
        // A post that failed is not sent again: the host learns how many it missed.
        if (!ok) dropped += batch.length + left;
        if (stop !== undefined && (queue.length > 0 || (countDue && dropped > 0))) schedule();
      });
  };

  const schedule = (): void => {
    timer ??= view.setTimeout(() => {
      timer = undefined;
      flush(false);
    }, 0);
  };

  /**
   * Whether the window has room for one more event. One it has no room for is counted and costs
   * nothing more: a logger in a loop is not printed to text.
   */
  const room = (): boolean => {
    const now = Date.now();
    if (now - windowStart >= PROJECT_PAGE_EVENTS_WINDOW_MS) {
      windowStart = now;
      windowCount = 0;
    }
    if (windowCount < PROJECT_PAGE_EVENTS_WINDOW_MAX) {
      windowCount += 1;
      return true;
    }
    dropped += 1;
    countTimer ??= view.setTimeout(
      () => {
        countTimer = undefined;
        if (dropped === 0) return;
        countDue = true;
        schedule();
      },
      windowStart + PROJECT_PAGE_EVENTS_WINDOW_MS - now,
    );
    return false;
  };

  const record = (entry: ProjectPageEventV1): void => {
    queue.push(entry);
    schedule();
  };

  /** Whether a diagnostic this document posted already reports `fault`. */
  const coded = (fault: Fault): boolean =>
    transport.reportedCoded?.({
      ...(fault.code === undefined ? {} : { code: fault.code }),
      ...(fault.message === undefined ? {} : { message: fault.message }),
    }) === true;

  /** An error, rejection or console call recorded while an agent preview step shows is the step's. */
  const previewMark = (): { preview?: true } =>
    transport.previewShown?.() === true ? { preview: true } : {};

  const errorLike = (value: unknown): value is object =>
    isObject(value) && typeof (value as { message?: unknown }).message === "string";

  const uncaught = (kind: "error" | "rejection", value: unknown, fallback?: string): void => {
    const fault = faultOf(value);
    if ((isObject(value) && logged.has(value)) || coded(fault) || !room()) return;
    const text = (value === undefined || value === null ? fallback : undefined) ?? fault.text;
    record({ kind, text: text.slice(0, PROJECT_PAGE_EVENT_TEXT_MAX), ...previewMark() });
  };

  const consoleCalled = (level: "error" | "warn", args: readonly unknown[]): void => {
    const errors = args.filter(errorLike);
    // The kernel prints a fault it halted on beside the diagnostic that reports it.
    if (errors.some((error) => coded(faultOf(error))) || !room()) return;
    // The same error printed again is another entry; thrown after this, it is this one.
    for (const error of errors) logged.add(error);
    const text = args.map(printed).join(" ");
    record({
      kind: "console",
      level,
      text: text.slice(0, PROJECT_PAGE_EVENT_TEXT_MAX),
      ...previewMark(),
    });
  };

  // A Karst key link's key never enters the log: the Navigation API reports a same-document link
  // before `followKarstKeyLinks` reloads the page.
  const address = (): string => {
    const { pathname, search, hash } = view.location;
    const whole = `${pathname}${search}${hash}`;
    return (karstKeyFromLink(whole)?.href ?? whole).slice(0, PROJECT_PAGE_EVENT_ADDRESS_MAX);
  };

  /**
   * The events being dispatched, outermost first, as the window's capture phase sees them begin.
   * One whose dispatch ended (`eventPhase` 0) is dropped when a later one begins or an error looks:
   * dispatches nest, so the last one still dispatched is the innermost. Followed from the shell's
   * boot, before any app code runs, so an app's own capture listener on the window runs after
   * the tracker's and an error it throws is seen in its event; reporting turns on much later.
   */
  const dispatching: Event[] = [];
  const innermost = (): Event | undefined => {
    while (dispatching.length > 0 && dispatching.at(-1)!.eventPhase === 0) dispatching.pop();
    return dispatching.at(-1);
  };
  if (transport.postPageEvents !== undefined) {
    const track = (event: Event): void => {
      innermost();
      dispatching.push(event);
    };
    for (const type of DISPATCHED_EVENT_TYPES) view.addEventListener(type, track, true);
  }

  const start = (): (() => void) => {
    let live = true;
    const undo: (() => void)[] = [];
    const listen = (target: EventTarget, type: string, listener: (event: Event) => void): void => {
      target.addEventListener(type, listener);
      undo.push(() => target.removeEventListener(type, listener));
    };
    listen(view, "error", (event) => {
      // An error a listener throws is reported while its event is dispatched at the listener's
      // own target: a delegated handler's view of the event is gone by then.
      const at = innermost()?.currentTarget as Node | null | undefined;
      if (at?.nodeType === 1 && (at as Element).closest(PAGE_CAPTURE_EXCLUDED_ROOTS) !== null)
        return;
      const { error, message } = event as ErrorEvent;
      // The browser's ResizeObserver loop notice: no error, no script, and its notifications arrive
      // in the next frame. Helm's observers and the app's raise the same one: none is reported.
      if (error == null && typeof message === "string" && message.startsWith(RESIZE_LOOP_NOTICE))
        return;
      uncaught("error", error, typeof message === "string" ? message : undefined);
    });
    listen(view, "unhandledrejection", (event) => {
      uncaught("rejection", (event as PromiseRejectionEvent).reason, "undefined");
    });
    listen(view, "pagehide", () => flush(true));

    const shown = (view as unknown as { console: Console }).console;
    for (const level of ["error", "warn"] as const) {
      const original = shown[level];
      const wrapped = function (this: unknown, ...args: unknown[]): void {
        try {
          Reflect.apply(original, this, args);
        } finally {
          // A wrapper another script kept after reporting went off passes through.
          if (live) {
            try {
              consoleCalled(level, args);
            } catch {
              // Reporting never changes what the console call does.
            }
          }
        }
      };
      shown[level] = wrapped;
      undo.push(() => {
        if (shown[level] === wrapped) shown[level] = original;
      });
    }

    let last = address();
    const moved = (): void => {
      const now = address();
      if (now === last) return;
      last = now;
      if (room()) record({ kind: "route", address: now });
    };
    // The Navigation API reports every change of the address, a history write included; without
    // it a traversal and a hash change are seen, a `pushState` is not.
    const navigation = (view as unknown as { navigation?: EventTarget }).navigation;
    if (navigation !== undefined) listen(navigation, "currententrychange", moved);
    else {
      listen(view, "popstate", moved);
      listen(view, "hashchange", moved);
    }
    if (!announced && last !== "") {
      announced = true;
      if (room()) record({ kind: "document", address: last });
    }
    return () => {
      live = false;
      for (const revert of undo) revert();
    };
  };

  return Object.freeze({
    async reported(): Promise<void> {
      // A count no post carries yet: one post after the queue's carries it.
      const owed = dropped > 0;
      while (stop !== undefined && (posting || queue.length > 0)) {
        if (!posting) flush(false);
        // Nothing left the document: no transport to post with.
        if (!posting) return;
        await inFlight;
      }
      // What is counted after the call, or again by a failed post, waits for a later post.
      if (owed && stop !== undefined && dropped > 0) {
        flush(false);
        await inFlight;
      }
    },
    report(on: boolean): void {
      if (on === (stop !== undefined)) return;
      if (on) {
        if (transport.postPageEvents === undefined) return;
        stop = start();
        return;
      }
      stop?.();
      stop = undefined;
      // The host keeps events only for a subscribed document: what is queued has no reader.
      if (timer !== undefined) view.clearTimeout(timer);
      timer = undefined;
      if (countTimer !== undefined) view.clearTimeout(countTimer);
      countTimer = undefined;
      countDue = false;
      queue = [];
      dropped = 0;
      logged = new WeakSet();
    },
  });
}
