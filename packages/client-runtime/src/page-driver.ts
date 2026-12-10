/**
 * The DOM driver of `app_act`: one user action dispatched in the document as untrusted events, the
 * checks before it, the wait after it, and the watch for the user's own input.
 *
 * Problem. The agent names an element from its latest observation and an action on it. Dispatched
 * blindly, the action can do something other than what it names: a click on a button under a modal
 * overlay reaches a handler no user could reach, a `fill` on a number field with text leaves it
 * empty, a click on an external link takes the tab away. And a result read right after the click
 * shows the app before its server call answered.
 *
 * Solution. `createPageDriver(mount).run(step)` refuses a step that would not do what it names,
 * with a closed token (`PageStepRefusal`), and otherwise dispatches what a user's action
 * dispatches. `settlePage` then waits until the app is at rest and, given the step's reaction watch
 * (`takeReaction`), answers whether the app was seen reacting. `watchPageInterruption` reports a
 * user's own acting press, key or edit in the app. The caller resolves handles to elements, navigates, and owns the
 * request; this module holds no wire shape.
 *
 * The app. The mount and body-level portal content outside it, minus the excluded roots (Helm,
 * chats and what they portal): the region the capture walks (`inPageApp`). A catalog dialog renders
 * in a portal, so focus, mutations and the user's input are judged on this region, not on the
 * mount's subtree alone.
 *
 * Hover. Page script cannot set `:hover`. The driver extends every style rule whose selector uses
 * the `:hover` pseudo-class with the same selector on `[data-karst-hover]`
 * (`.row:hover .cell` becomes `.row:hover .cell, .row[data-karst-hover] .cell`) and sets that
 * attribute on the hovered element and its ancestors, the elements `:hover` matches. The added
 * selector has the original's specificity and, being in the same rule, its place in the cascade.
 * The rule is extended in place, not copied to a new rule: the program style registry addresses the
 * children of `@layer utilities` by position (`program-style-registry.ts`), and an inserted rule
 * would shift them.
 *
 * Limits. Events are untrusted, so what needs a user gesture does not happen: a key types no text
 * and activates no button, Enter submits no form. Open shadow roots are not entered: a target
 * inside one refuses `target-covered` naming its host, and its sheets get no hover selector.
 */
import { ELEMENT_PICKER_RUNNING } from "./helm-document";
import { editable, inPageCaptureExcludedRoot, pageCaptureSkips } from "./page-capture";
import { insidePageTarget, pageTargetBox } from "./page-targets";

export {
  findPageTargetsV1,
  pageTargetName,
  pageTargetNameKept,
  type PageTargetMatchV1,
  type PageTargetWantedV1,
} from "./page-targets";

/** Set on the hovered element and each ancestor while a `hover` step lasts. */
export const PAGE_HOVER_ATTRIBUTE = "data-karst-hover";
const HOVER_SELECTOR = `[${PAGE_HOVER_ATTRIBUTE}]`;
/** The app mount had no mutation for this long. */
export const PAGE_SETTLE_QUIET_MS = 100;
/** The mutation wait ends after this long once calls, route and fence hold: a clock never settles. */
export const PAGE_SETTLE_QUIET_CAP_MS = 500;
/** The whole wait after one step. */
export const PAGE_SETTLE_MAX_MS = 5000;
/** Route attempts and the fence have no event: they are read again after this long. */
const SETTLE_POLL_MS = 50;

/** Why a step did not run. */
export type PageStepRefusal =
  /** The element left the document. */
  | "target-stale"
  /** Not rendered, without a box, or its click point is outside the viewport. */
  | "target-hidden"
  /** Disabled, `aria-disabled`, or inside an `inert` subtree (the fenced mount). */
  | "target-disabled"
  /** Another element is at the click point: `covering`. */
  | "target-covered"
  /** The step does not fit the target: `detail` says how. */
  | "step-invalid"
  /** The click or the submit would leave the origin. */
  | "navigate-refused";

export type PageStepResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: PageStepRefusal;
      /** `step-invalid`: what did not fit, one sentence. */
      readonly detail?: string;
      /** `target-covered`: the element at the click point. */
      readonly covering?: Element;
    };

/** One step with its target resolved. `navigate` is the caller's: it goes through the page port. */
export type PageStep =
  | { readonly kind: "click"; readonly target: Element }
  | { readonly kind: "hover"; readonly target: Element }
  | { readonly kind: "fill"; readonly target: Element; readonly text: string }
  | { readonly kind: "select"; readonly target: Element; readonly option: string }
  | { readonly kind: "check"; readonly target: Element; readonly checked: boolean }
  | { readonly kind: "press"; readonly key: string; readonly target?: Element }
  | { readonly kind: "submit"; readonly target: Element }
  | { readonly kind: "scroll"; readonly target: Element }
  | { readonly kind: "back" }
  | { readonly kind: "forward" };

export interface PageDriver {
  /**
   * The step's checks short of the click point (whether another element covers it): the target
   * usable and the step fitting it. Dispatches nothing and scrolls nothing; null when it may run.
   */
  check(step: PageStep): PageStepResult | null;
  /**
   * Ends the previous step's hover, runs the checks, then the step. Synchronous: what the app does
   * with the events comes later, so `settlePage` follows. Focus that was outside the app before
   * the step (the user typing in a composer) is put back. `reaction` asks for the step's reaction
   * watch (`takeReaction`); without it the driver watches nothing.
   */
  run(step: PageStep, reaction?: PageReactionRequest): PageStepResult;
  /**
   * Puts the user's focus back once more after the last step's effects settled: an app that moves
   * focus later (a dialog the step opened focusing its field) would take it from the user.
   */
  restoreFocus(): void;
  /** Ends a hover: the attribute and the pointer leave. Before a `navigate` and when the request ends. */
  clearHover(): void;
  /**
   * The reaction watch of the step the last `run` dispatched, handed over once, for the settle wait
   * that follows (`PageSettleEnv.reaction`). Undefined when it was not asked for or the app was not
   * at rest, when the step was refused, when the step ended a hover, when its kind gives no
   * meaningful answer ({@link PAGE_REACTING_STEPS}), and once taken.
   */
  takeReaction(): PageReactionWatch | undefined;
  /** Ends a hover and closes a reaction watch no settle wait took: when the request ends. */
  dispose(): void;
}

/** A request for a step's reaction watch (`PageDriver.run`). */
export interface PageReactionRequest {
  /**
   * {@link pageAtRest}'s answer, asked after the previous step's settle wait ended and right before
   * `run`. False opens no watch, and the answer is absent: a call already in flight or a route
   * attempt already open would read as the step's reaction.
   */
  readonly atRest: boolean;
}

/**
 * Whether the app is at rest now: no server call in flight and no route attempt open. Answers
 * within one task, by the settle wait's rule: a zero-delay timer set right after asking `whenIdle`
 * runs first exactly when a call is in flight.
 */
export function pageAtRest(
  env: Pick<PageSettleEnv, "whenIdle" | "routeAttemptOpen">,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (env.routeAttemptOpen()) {
      resolve(false);
      return;
    }
    let done = false;
    let busy: ReturnType<typeof setTimeout> | undefined;
    let cancel: (() => void) | undefined;
    const answer = (atRest: boolean): void => {
      if (done) return;
      done = true;
      clearTimeout(busy);
      cancel?.();
      resolve(atRest);
    };
    cancel = env.whenIdle(() => answer(!env.routeAttemptOpen()));
    // A port that woke during the call that registers it has answered; its wait is cancelled now.
    if (done) cancel();
    else busy = setTimeout(() => answer(false), 0);
  });
}

/**
 * Step kinds whose reaction answer means something: a press, a key, a submit, a fill.
 * A `fill` the browser's edit carries reads as a reaction (its `input` event), so only a fill whose
 * `beforeinput` the app cancelled and then left unanswered (a date segment given letters) reads
 * none. A `hover` mostly changes style (`:hover` rules), which no mutation record shows, so "no
 * reaction" would mislead; a `select` or `check` sets a value itself; a `scroll` is the driver's own
 * move; a `back` or `forward` waits in its settle for its traversal, a wait that counts as a
 * reaction, so it could never answer false. For those the answer is absent, not false. So is it for
 * a `click` whose whole effect may be focus, which the watch cannot see ({@link clickMayOnlyFocus}):
 * on a text field, a select, editable content, or a label of such a field.
 */
export const PAGE_REACTING_STEPS: ReadonlySet<PageStep["kind"]> = new Set([
  "click",
  "press",
  "submit",
  "fill",
]);

/**
 * Events heard as a reaction: a value change (a click on a checkbox, a radio or its label sets no
 * attribute) and a popover opening or closing (a `popovertarget` button's popover writes none).
 */
const HEARD_EVENTS = ["input", "change", "toggle"] as const;

/** Input types a click presses; a click on any other input focuses it for typing or picking. */
const PRESSED_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "image"]);

const focusField = (element: Element | null): boolean =>
  element !== null &&
  (element.localName === "textarea" ||
    element.localName === "select" ||
    (element.localName === "input" && !PRESSED_INPUTS.has((element as HTMLInputElement).type)));

/**
 * Whether a click on `target` may do nothing but move focus: on a field (an input a click does not
 * press, a textarea, a select), inside editable content, or inside a label of such a field.
 */
function clickMayOnlyFocus(target: Element): boolean {
  return (
    focusField(target) ||
    focusField((target.closest("label") as HTMLLabelElement | null)?.control ?? null) ||
    target.closest('[contenteditable]:not([contenteditable="false"])') !== null
  );
}

/** A field's state as a user sees it: a choice's `checked`, a select's chosen options, else its value. */
function fieldState(field: Element): string | boolean {
  if (field.localName === "select")
    return Array.from((field as HTMLSelectElement).options, (option) =>
      option.selected ? "1" : "0",
    ).join("");
  const input = field as HTMLInputElement;
  return field.localName === "input" && (input.type === "checkbox" || input.type === "radio")
    ? input.checked
    : input.value;
}

/**
 * Whether the app reacted to one step. The only answer a caller acts on is "no reaction seen", so
 * the watch answers `false` only where it could see the reaction and is absent where it could not;
 * a wrong `true` is the tolerable direction.
 *
 * Opened by `run` when asked with the app at rest ({@link PageReactionRequest}: no call in flight
 * and no route attempt open), the checks passed and the step ended no hover, just before the
 * step's first event; closed by the settle wait that follows, by the next `run`, or by `dispose`.
 * Opened before the dispatch, it sees what a handler changes during the dispatch and on the flush
 * right after it, which the settle wait's own watch, begun after the step, does not.
 *
 * A reaction is
 * - a mutation of the app (`appMutation`'s rule: Helm, chats and the agent frame never count);
 * - an attribute written on `<html>` or `<body>` (a dark-mode toggle, a scroll lock). Helm writing
 *   one inside the window answers `true` as well;
 * - an `input` or `change` event from app content: a checkbox, radio or select whose value the
 *   step changed; a `toggle` event: a popover a `popovertarget` button opened or closed;
 * - a field of the app (`input`, `textarea`, `select`) whose value, checked state or chosen
 *   options differ at close from when the watch opened (a field that left the document wrote a
 *   child-list record): a property a handler wrote ("Select all", "Clear", a reset button) makes
 *   neither a record nor an event. The
 *   states are read once at open and compared at close only when nothing else was seen; they are
 *   dropped when the watch ends, a secret field's value included, and never leave it;
 * - a server call or route attempt the settle wait saw (`saw`), or a change of the document's
 *   address.
 *
 * Focus and scrolling write no mutation record; what the app does on the focus, blur or scroll
 * events they fire counts. A call that begins and ends between two of the settle wait's looks is
 * not seen: `false` means no reaction was seen, not that nothing happened.
 *
 * Known limits. A "scroll to top" button's effect is not seen: the driver's own scroll into view
 * confounds a comparison of scroll positions. A click on a wrapper that only forwards focus to a
 * field (a search box's frame) answers no reaction: {@link clickMayOnlyFocus} judges the target,
 * not where its handler sends focus. The target finder (`findPageTargetsV1`) does not
 * apply the capture's instance-tree filter, which needs a whole capture: what it can add is a
 * registered control of a tree that does not render in the mount and has lost its `_$host` link.
 */
export interface PageReactionWatch {
  /** A server call or route attempt was seen. */
  saw(): void;
  /** Ends the watch; answers whether a reaction was seen since it opened. */
  close(): boolean;
}

function watchPageReaction(mount: Element, view: Window): PageReactionWatch {
  const document = mount.ownerDocument;
  const address = view.location.href;
  let seen = false;
  let open = true;
  const counts = (record: MutationRecord): boolean =>
    appMutation(mount, record) ||
    (record.type === "attributes" &&
      (record.target === document.documentElement || record.target === document.body));
  const observer = new MutationObserver((records) => {
    if (records.some(counts)) react();
  });
  const heard = (event: Event): void => {
    const target = event.target as Partial<Node> | null;
    if (target?.nodeType === 1 && inPageApp(mount, target as Element)) react();
  };
  /** Each app field's state at open; dropped when the watch stops. */
  let fields: Map<Element, string | boolean> | undefined = new Map();
  for (const field of Array.from(document.querySelectorAll("input, textarea, select")))
    if (inPageApp(mount, field)) fields.set(field, fieldState(field));
  const fieldsChanged = (): boolean => {
    for (const [field, state] of fields ?? []) if (fieldState(field) !== state) return true;
    return false;
  };
  const stop = (): void => {
    if (!open) return;
    open = false;
    fields = undefined;
    observer.disconnect();
    for (const type of HEARD_EVENTS) view.removeEventListener(type, heard, true);
  };
  // Once a reaction is seen the answer stands: the watch stops.
  const react = (): void => {
    seen = true;
    stop();
  };
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  observer.observe(document.documentElement, { attributes: true });
  for (const type of HEARD_EVENTS) view.addEventListener(type, heard, true);
  return {
    saw: react,
    close() {
      if (open && (observer.takeRecords().some(counts) || fieldsChanged())) seen = true;
      stop();
      return seen || view.location.href !== address;
    },
  };
}

const OK: PageStepResult = Object.freeze({ ok: true });
const refuse = (reason: PageStepRefusal): PageStepResult => Object.freeze({ ok: false, reason });
const invalid = (detail: string): PageStepResult =>
  Object.freeze({ ok: false, reason: "step-invalid", detail });

/**
 * Whether `element` is app content: inside the mount, or inside body-level content that does not
 * hold the mount (a portal), and in no excluded root.
 */
export function inPageApp(mount: Element, element: Element): boolean {
  if (inPageCaptureExcludedRoot(element)) return false;
  if (mount.contains(element)) return true;
  const body = mount.ownerDocument.body;
  let top: Element | null = element;
  while (top !== null && top.parentElement !== body) top = top.parentElement;
  return top !== null && !top.contains(mount);
}

/**
 * Whether `address` (a route, a link's `href`, a form's `action`) resolves to the document's
 * origin. `navigate`, a click on a link and a submit of a form are judged by it. A `mailto:` or
 * `javascript:` address has no origin and is not the document's.
 */
export function sameOriginPageAddress(address: string, document: Document): boolean {
  const origin = document.defaultView?.location.origin;
  try {
    return origin !== undefined && new URL(address, document.baseURI).origin === origin;
  } catch {
    return false;
  }
}

/** A character that continues an identifier: `:hovered` is not `:hover`. */
const IDENT_CHAR = /[-\w\\]|[^\0-\x7f]/u;

/**
 * `selector` with each `:hover` pseudo-class replaced by `[data-karst-hover]`, or null when it uses
 * none. An escape (`.hover\:bg-accent`) and a string (`[title=":hover"]`) name no pseudo-class.
 */
export function hoverTwinSelector(selector: string): string | null {
  let out = "";
  let from = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]!;
    if (ch === "\\") {
      i += 1;
    } else if (ch === '"' || ch === "'") {
      for (i += 1; i < selector.length && selector[i] !== ch; i += 1)
        if (selector[i] === "\\") i += 1;
    } else if (
      ch === ":" &&
      selector[i - 1] !== ":" &&
      selector.slice(i + 1, i + 6).toLowerCase() === "hover" &&
      !IDENT_CHAR.test(selector[i + 6] ?? "")
    ) {
      out += selector.slice(from, i) + HOVER_SELECTOR;
      from = i + 6;
      i += 5;
    }
  }
  return from === 0 ? null : out + selector.slice(from);
}

/** What one hover pass met. */
export interface PageHoverPassV1 {
  /** Rules read, nested ones included. */
  rules: number;
  /** Rules whose selector this pass extended. */
  twinned: number;
  /** Sheets that cannot be read (another origin). */
  unreadable: number;
  /** Rules the browser refused to extend, e.g. `::-webkit-scrollbar-thumb:hover`. */
  failed: number;
}

function twinRules(rules: CSSRuleList, pass: PageHoverPassV1): void {
  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i] as CSSRule &
      Partial<Pick<CSSStyleRule, "selectorText" | "cssRules"> & Pick<CSSImportRule, "styleSheet">>;
    pass.rules += 1;
    const selector = rule.selectorText;
    // A selector that names the attribute was extended by an earlier pass.
    if (typeof selector === "string" && !selector.includes(HOVER_SELECTOR)) {
      const twin = hoverTwinSelector(selector);
      if (twin !== null) {
        rule.selectorText = `${selector}, ${twin}`;
        // The browser ignores a selector list it cannot parse.
        if (rule.selectorText.includes(HOVER_SELECTOR)) pass.twinned += 1;
        else pass.failed += 1;
      }
    }
    if (rule.cssRules !== undefined) twinRules(rule.cssRules, pass);
    else if (rule.styleSheet != null) twinSheet(rule.styleSheet, pass);
  }
}

function twinSheet(sheet: CSSStyleSheet, pass: PageHoverPassV1): void {
  let rules: CSSRuleList;
  try {
    rules = sheet.cssRules;
  } catch {
    pass.unreadable += 1;
    return;
  }
  twinRules(rules, pass);
}

/**
 * The hover pass: every readable rule of the document's sheets (linked, inline, adopted, imported;
 * `@media`, `@supports`, `@layer` and nested rules included) whose selector uses `:hover` also
 * matches on `[data-karst-hover]` afterwards.
 *
 * It runs at every `hover` step and reads each rule's selector again, so no stylesheet change is
 * missed: a new sheet, a `replaceSync`, a rule the style registry inserted inside a layer. It keeps
 * no record of what it did: an extended rule is known by its own selector, so a second pass
 * changes nothing.
 */
export function twinHoverRules(document: Document): PageHoverPassV1 {
  const pass: PageHoverPassV1 = { rules: 0, twinned: 0, unreadable: 0, failed: 0 };
  for (const sheet of Array.from(document.styleSheets)) twinSheet(sheet, pass);
  const adopted = (document as Partial<Pick<Document, "adoptedStyleSheets">>).adoptedStyleSheets;
  for (const sheet of adopted ?? []) twinSheet(sheet, pass);
  return pass;
}

/**
 * Scrolls a target into view as a step on it does and answers the element its box is judged on
 * (a visually hidden checkbox's parent): what a step's highlight marks.
 */
export function revealPageTarget(target: Element): Element {
  const box = pageTargetBox(target);
  box.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  return box;
}

/** `key` values a `press` takes beside one printable character, each with its `code`. */
const NAMED_KEYS: Readonly<Record<string, string>> = {
  Enter: "Enter",
  Escape: "Escape",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  " ": "Space",
};

/** The `code` of a printable character on a US layout, or "" where the layout decides. */
function codeOf(key: string): string {
  if (/^[a-z]$/iu.test(key)) return `Key${key.toUpperCase()}`;
  return /^\d$/u.test(key) ? `Digit${key}` : "";
}

/** Input types `fill` does not take: no text value. */
const UNFILLABLE_INPUTS = new Set([
  "checkbox",
  "radio",
  "file",
  "button",
  "submit",
  "reset",
  "image",
  "hidden",
]);

const DISABLED = ':disabled, [aria-disabled="true"]';

/** An open popup holding focus, which closes when focus leaves it: the user's focus stays out. */
const POPUP_FOCUS = '[role="listbox"], [role="menu"], [role="combobox"][aria-expanded="true"]';

/**
 * The overlay of the catalog's open Dialog, AlertDialog, Sheet and Drawer, by its mark; a closing
 * one (Kobalte's `data-closed` through its exit animation) covers nothing.
 */
const CATALOG_OVERLAY = "[data-catalog-overlay]:not([data-closed])";
const DIALOG = '[role="dialog"], [role="alertdialog"]';

/**
 * The app's open catalog overlays, each with its surface: the dialog it holds (Dialog,
 * AlertDialog) or the one after it (Sheet, Drawer), else the overlay. Helm's are not the app's.
 */
function* appOverlays(
  document: Document,
): Generator<{ readonly overlay: Element; readonly surface: Element }> {
  for (const overlay of document.querySelectorAll(CATALOG_OVERLAY)) {
    const next = overlay.nextElementSibling;
    const surface = overlay.querySelector(DIALOG) ?? (next?.matches(DIALOG) ? next : overlay);
    if (!inPageCaptureExcludedRoot(overlay) && !inPageCaptureExcludedRoot(surface))
      yield { overlay, surface };
  }
}

/**
 * The surface of an app's open overlay over `box` at (`x`, `y`), or undefined. The overlay decides,
 * not hit testing: during a run it is clear and takes no pointer, and a non-modal one hides
 * nothing. What it holds is not under it, and neither is what comes after it in the document (a
 * list a select in the dialog opens); the page and earlier portals are.
 */
function overlayOver(box: Element, x: number, y: number): Element | undefined {
  for (const { overlay, surface } of appOverlays(box.ownerDocument)) {
    if (overlay.contains(box) || surface.contains(box)) continue;
    if ((box.compareDocumentPosition(overlay) & box.DOCUMENT_POSITION_FOLLOWING) === 0) continue;
    const rect = overlay.getBoundingClientRect();
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return surface;
  }
  return undefined;
}

const submitButton = (element: Element): element is HTMLButtonElement | HTMLInputElement =>
  (element.localName === "button" && (element as HTMLButtonElement).type === "submit") ||
  (element.localName === "input" && /^(submit|image)$/u.test((element as HTMLInputElement).type));

/** A driver for the document of `mount`, the project application mount. One per request. */
export function createPageDriver(mount: Element): PageDriver {
  const document = mount.ownerDocument;
  const view = document.defaultView;
  if (view === null) throw new TypeError("the page driver needs a document with a window");

  /** The hovered element, then its ancestors, and where the pointer is. */
  let hovered: readonly Element[] = [];
  let pointer = { x: 0, y: 0 };
  /** Where the app's focus was when the user's focus was last put back: a targetless `press` goes there. */
  let appFocus: Element | null = null;

  const mouseInit = (x: number, y: number): MouseEventInit => ({
    bubbles: true,
    cancelable: true,
    composed: true,
    view,
    clientX: x,
    clientY: y,
    button: 0,
  });
  const pointerInit = (x: number, y: number): PointerEventInit => ({
    ...mouseInit(x, y),
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
  });

  /**
   * The pointer crossing into or out of `chain` (the element, then its ancestors): `over` or `out`
   * on the element, then `enter` on each from the outermost in, or `leave` from the innermost out.
   * Enter and leave do not bubble, so each element gets its own.
   */
  const cross = (type: "enter" | "leave", chain: readonly Element[]): void => {
    const bubbling = pointerInit(pointer.x, pointer.y);
    const direct = { ...bubbling, bubbles: false, cancelable: false };
    const order = type === "enter" ? [...chain].reverse() : chain;
    for (const kind of ["pointer", "mouse"] as const) {
      const Crossing = kind === "pointer" ? view.PointerEvent : view.MouseEvent;
      chain[0]!.dispatchEvent(
        new Crossing(`${kind}${type === "enter" ? "over" : "out"}`, bubbling),
      );
      for (const element of order) element.dispatchEvent(new Crossing(`${kind}${type}`, direct));
    }
  };

  const clearHover = (): void => {
    if (hovered.length === 0) return;
    for (const element of hovered) element.removeAttribute(PAGE_HOVER_ATTRIBUTE);
    // The pointer leaves, so what a script opened on enter (a tooltip) closes as for a user.
    const chain = hovered.filter((element) => element.isConnected);
    hovered = [];
    if (chain.length > 0) cross("leave", chain);
  };

  /** `target-stale`, `target-hidden` or, with `enabled`, `target-disabled`; else null. */
  const unusable = (target: Element, enabled: boolean): PageStepResult | null => {
    if (!target.isConnected || target.ownerDocument !== document) return refuse("target-stale");
    // The capture's rule on the element and each ancestor: a target under `display: none` is not rendered.
    for (let at: Element | null = target; at !== null; at = at.parentElement)
      if (pageCaptureSkips(at, view)) return refuse("target-hidden");
    if (enabled && (target.matches(DISABLED) || target.closest("[inert]") !== null))
      return refuse("target-disabled");
    return null;
  };

  /**
   * Scrolls the target into view and answers its click point, or the refusal when a user's pointer
   * could not reach it there. A visually hidden checkbox or radio is judged on its parent's box.
   */
  const pointOf = (
    target: Element,
  ): { readonly x: number; readonly y: number } | PageStepResult => {
    const box = pageTargetBox(target);
    // `instant`: under `scroll-behavior: smooth` the rectangle below would be read mid-scroll.
    box.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    // The first line box of a link that wraps: the centre of its bounding box can lie outside it.
    const rect = box.getClientRects()[0] ?? box.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return refuse("target-hidden");
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    // An app's open catalog overlay covers the page under it, named by its dialog, also while a
    // run leaves it clear and without pointer.
    const surface = overlayOver(box, x, y);
    if (surface !== undefined)
      return Object.freeze({ ok: false, reason: "target-covered", covering: surface });
    // What is not the app covers nothing: the agent frame is gone once the run ends, and Helm (its
    // dock, Studio, side panel and what they portal) is the person's to move out of the way, not
    // the agent's. The topmost element outside every excluded root is the one judged, by the rule
    // the capture walks under, so no Helm element needs naming here.
    let hit = document.elementFromPoint(x, y);
    if (hit !== null && inPageCaptureExcludedRoot(hit))
      hit = document.elementsFromPoint(x, y).find((at) => !inPageCaptureExcludedRoot(at)) ?? null;
    if (hit === null) return refuse("target-hidden");
    if (hit !== box && !box.contains(hit))
      return Object.freeze({ ok: false, reason: "target-covered", covering: hit });
    return { x, y };
  };

  /** Whether submitting `form` (through `submitter`) would load another origin. */
  const formLeaves = (form: Element, submitter: Element | null): boolean => {
    const action = submitter?.getAttribute("formaction") ?? form.getAttribute("action");
    return action !== null && action !== "" && !sameOriginPageAddress(action, document);
  };

  /** `navigate-refused` when pressing `target` would load another origin: a link, a submit button. */
  const leaves = (target: Element): PageStepResult | null => {
    const link = target.closest("a[href], area[href]");
    if (link !== null && !sameOriginPageAddress(link.getAttribute("href")!, document))
      return refuse("navigate-refused");
    const button = target.closest("button, input");
    if (button !== null && submitButton(button) && button.form !== null) {
      if (formLeaves(button.form, button)) return refuse("navigate-refused");
    }
    return null;
  };

  const isField = (target: Element): boolean =>
    target.localName === "textarea" ||
    (target.localName === "input" && !UNFILLABLE_INPUTS.has((target as HTMLInputElement).type));

  /** The select's enabled option named by value, else by visible label. */
  const optionOf = (target: Element, wanted: string): HTMLOptionElement | undefined => {
    const options = Array.from((target as HTMLSelectElement).options).filter(
      (option) => !option.matches(":disabled"),
    );
    return (
      options.find((candidate) => candidate.value === wanted) ??
      options.find((candidate) => candidate.label.trim() === wanted.trim())
    );
  };

  const isChecked = (target: Element): boolean =>
    target.localName === "input" &&
    ["checkbox", "radio"].includes((target as HTMLInputElement).type)
      ? (target as HTMLInputElement).checked
      : target.getAttribute("aria-checked") === "true";

  const formOf = (target: Element): HTMLFormElement | null =>
    target.localName === "form"
      ? (target as HTMLFormElement)
      : ((target as Partial<HTMLInputElement>).form ?? target.closest("form"));

  /**
   * A step's checks short of the click point: the target usable and the step fitting it. Nothing
   * is dispatched and nothing scrolls. Null when the step may run.
   */
  const fits = (step: PageStep): PageStepResult | null => {
    switch (step.kind) {
      case "back":
      case "forward":
        return null;
      // A user can point at a disabled control: its tooltip often says why it is disabled.
      case "hover":
      case "scroll":
        return unusable(step.target, false);
      case "press": {
        const refused = step.target === undefined ? null : unusable(step.target, true);
        if (refused !== null) return refused;
        const key = step.key === "Space" ? " " : step.key;
        return Array.from(key).length === 1 || NAMED_KEYS[key] !== undefined
          ? null
          : invalid("press does not know this key");
      }
      case "click":
        return unusable(step.target, true) ?? leaves(step.target);
      case "check": {
        const { target } = step;
        const refused = unusable(target, true);
        if (refused !== null) return refused;
        const type = target.localName === "input" ? (target as HTMLInputElement).type : null;
        if (type !== "checkbox" && type !== "radio" && !target.hasAttribute("aria-checked"))
          return invalid("check needs a checkbox, a radio or a switch");
        if (isChecked(target) === step.checked) return null;
        if (!step.checked && (type === "radio" || target.getAttribute("role") === "radio"))
          return invalid("a radio is unchecked by choosing another");
        return leaves(target);
      }
      case "fill": {
        const { target } = step;
        const refused = unusable(target, true);
        if (refused !== null) return refused;
        const field = isField(target);
        if (!field && !editable(target))
          return invalid("fill needs a text field or editable content");
        if (field && (target as HTMLInputElement).readOnly)
          return invalid("the field is read-only");
        return null;
      }
      case "select": {
        const refused = unusable(step.target, true);
        if (refused !== null) return refused;
        if (step.target.localName !== "select")
          return invalid("select needs a native select element");
        return optionOf(step.target, step.option) === undefined
          ? invalid("the select has no such enabled option")
          : null;
      }
      case "submit": {
        const refused = unusable(step.target, true);
        if (refused !== null) return refused;
        const form = formOf(step.target);
        if (form === null) return invalid("the target is in no form");
        const submitter =
          submitButton(step.target) && step.target.form === form ? step.target : null;
        return formLeaves(form, submitter) ? refuse("navigate-refused") : null;
      }
    }
  };

  /** Presses `target` at its click point; {@link fits} passed. */
  const click = (target: Element): PageStepResult => {
    const point = pointOf(target);
    if ("ok" in point) return point;
    const mouse = mouseInit(point.x, point.y);
    const pointerEvent = pointerInit(point.x, point.y);
    const down = target.dispatchEvent(
      new view.PointerEvent("pointerdown", { ...pointerEvent, buttons: 1 }),
    );
    const mouseDown = target.dispatchEvent(
      new view.MouseEvent("mousedown", { ...mouse, buttons: 1, detail: 1 }),
    );
    // Focus is the default action of the press: a handler that prevents it keeps focus where it
    // was (a select trigger, a toolbar button beside an editor).
    if (down && mouseDown && target.isConnected)
      (target as HTMLElement).focus({ preventScroll: true });
    target.dispatchEvent(new view.PointerEvent("pointerup", { ...pointerEvent, buttons: 0 }));
    target.dispatchEvent(new view.MouseEvent("mouseup", { ...mouse, buttons: 0, detail: 1 }));
    target.dispatchEvent(new view.MouseEvent("click", { ...mouse, buttons: 0, detail: 1 }));
    return OK;
  };

  const hover = (target: Element): PageStepResult => {
    const point = pointOf(target);
    if ("ok" in point) return point;
    twinHoverRules(document);
    const chain: Element[] = [];
    for (let at: Element | null = target; at !== null; at = at.parentElement) {
      at.setAttribute(PAGE_HOVER_ATTRIBUTE, "");
      chain.push(at);
    }
    hovered = chain;
    pointer = point;
    cross("enter", chain);
    target.dispatchEvent(new view.PointerEvent("pointermove", pointerInit(point.x, point.y)));
    return OK;
  };

  /**
   * A user's replacing of the target's text: focus, its content selected, `beforeinput`, then the
   * browser's edit and `input` (and `change` on a field) unless the app cancelled `beforeinput`. An
   * app that cancels it makes the edit itself (a date field's segment parses the digits, an input
   * mask formats them), so the driver then writes nothing: its own write would show text the app
   * never took. Empty text is a delete of the selection, as a browser sends for a cleared field.
   */
  const fill = (target: Element, text: string): PageStepResult => {
    const field = isField(target);
    // The element's own prototype setter: the one the browser runs for typed text.
    const value = field
      ? Object.getOwnPropertyDescriptor(
          (target.localName === "textarea" ? view.HTMLTextAreaElement : view.HTMLInputElement)
            .prototype,
          "value",
        )!
      : undefined;
    if (value !== undefined) {
      const before: unknown = value.get!.call(target);
      value.set!.call(target, text);
      const held = value.get!.call(target) === text;
      value.set!.call(target, before);
      // A number, date or colour field drops a value it cannot hold; a text field drops line breaks.
      if (!held) return invalid("the field does not hold this value");
    }
    // A spin button (a date field's segment) holds a number in its range. Given one outside it whole,
    // a segment parses all of it and rolls the date over (month 13 is next January), where typing
    // it key by key would start a new entry. A 12-hour hour segment states 24-hour bounds (PM is
    // 12 to 23), so an hour segment is not checked.
    if (
      target.getAttribute("role") === "spinbutton" &&
      target.getAttribute("data-type") !== "hour" &&
      /^\d+$/u.test(text)
    ) {
      const number = Number(text);
      // An absent bound bounds nothing.
      const bound = (name: string): number | undefined => {
        const raw = target.getAttribute(name)?.trim();
        return raw === undefined || raw === "" || !Number.isFinite(Number(raw))
          ? undefined
          : Number(raw);
      };
      const min = bound("aria-valuemin");
      const max = bound("aria-valuemax");
      const below = min !== undefined && number < min;
      const above = max !== undefined && number > max;
      if (below || above)
        return invalid(
          min !== undefined && max !== undefined
            ? `${text} is outside this field's range, ${min} to ${max}`
            : below
              ? `${text} is below this field's minimum, ${min}`
              : `${text} is above this field's maximum, ${max}`,
        );
    }
    // Focused anew: an app that starts an entry on focus (a date segment forgets typed digits)
    // sees each fill as a new one, as a user's click into the target would make it.
    if (document.activeElement === target) (target as HTMLElement).blur();
    (target as HTMLElement).focus({ preventScroll: true });
    // A field type without a selection (number, email) ignores `select()`.
    if (value !== undefined) (target as HTMLInputElement | HTMLTextAreaElement).select();
    else view.getSelection()?.selectAllChildren(target);
    const init: InputEventInit = {
      bubbles: true,
      composed: true,
      data: text === "" ? null : text,
      inputType: text === "" ? "deleteContentBackward" : "insertText",
    };
    if (!target.dispatchEvent(new view.InputEvent("beforeinput", { ...init, cancelable: true })))
      return OK;
    if (value !== undefined) value.set!.call(target, text);
    else target.textContent = text;
    target.dispatchEvent(new view.InputEvent("input", init));
    if (field) target.dispatchEvent(new view.Event("change", { bubbles: true }));
    return OK;
  };

  const select = (target: Element, wanted: string): PageStepResult => {
    const option = optionOf(target, wanted)!;
    if (option.selected) return OK;
    option.selected = true;
    target.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
    target.dispatchEvent(new view.Event("change", { bubbles: true }));
    return OK;
  };

  const press = (name: string, given: Element | undefined): PageStepResult => {
    const key = name === "Space" ? " " : name;
    // One code point: a character a key produces.
    const printable = Array.from(key).length === 1;
    let target: Element;
    if (given !== undefined) {
      target = given;
      (target as HTMLElement).focus({ preventScroll: true });
    } else {
      // The user's focus is theirs: a key never goes to a composer they are typing in.
      const active = document.activeElement;
      target =
        active !== null && inPageApp(mount, active)
          ? active
          : appFocus?.isConnected === true
            ? appFocus
            : document.body;
    }
    const init: KeyboardEventInit = {
      key,
      code: NAMED_KEYS[key] ?? codeOf(key),
      bubbles: true,
      cancelable: true,
      composed: true,
      view,
    };
    const down = target.dispatchEvent(new view.KeyboardEvent("keydown", init));
    // As a browser: `keypress` for a key that produces a character, unless `keydown` was prevented.
    if (down && (printable || key === "Enter"))
      target.dispatchEvent(new view.KeyboardEvent("keypress", init));
    target.dispatchEvent(new view.KeyboardEvent("keyup", init));
    return OK;
  };

  const submit = (target: Element): PageStepResult => {
    const form = formOf(target)!;
    const submitter = submitButton(target) && target.form === form ? target : null;
    if (submitter === null) form.requestSubmit();
    else form.requestSubmit(submitter);
    return OK;
  };

  /** Runs a step whose {@link fits} passed. */
  const perform = (step: PageStep): PageStepResult => {
    switch (step.kind) {
      case "back":
        view.history.back();
        return OK;
      case "forward":
        view.history.forward();
        return OK;
      case "press":
        return press(step.key, step.target);
      case "click":
        return click(step.target);
      case "check":
        return isChecked(step.target) === step.checked ? OK : click(step.target);
      case "fill":
        return fill(step.target, step.text);
      case "select":
        return select(step.target, step.option);
      case "submit":
        return submit(step.target);
      case "hover":
        return hover(step.target);
      case "scroll":
        revealPageTarget(step.target);
        return OK;
    }
  };

  /** The user's focus outside the app that the last step's run found and put back. */
  let userFocus: Element | null = null;
  /**
   * Puts the user's focus back where the app took it; the app's focus is kept for a targetless
   * press. Not out of an open popup the app focused: a listbox or a menu closes when focus leaves
   * it, which would undo the step that opened it.
   */
  const keepUserFocus = (): void => {
    const user = userFocus;
    if (user === null || !user.isConnected) return;
    const moved = document.activeElement;
    if (moved === user) return;
    if (moved !== null && inPageApp(mount, moved)) {
      appFocus = moved;
      if (moved.closest(POPUP_FOCUS) !== null) return;
    }
    (user as HTMLElement).focus({ preventScroll: true });
  };

  /** The reaction watch of the last step run, until taken. */
  let reaction: PageReactionWatch | undefined;

  return {
    check: fits,
    run(step, request) {
      const hovering = hovered.length > 0;
      clearHover();
      // A watch no settle wait took.
      reaction?.close();
      reaction = undefined;
      const active = document.activeElement;
      userFocus =
        active !== null && active !== document.body && !inPageApp(mount, active) ? active : null;
      let result = fits(step);
      if (result === null) {
        // A step that ended a hover opens none: what the app does as the pointer leaves (a tooltip
        // closing on the next flush) would land in it.
        if (
          request?.atRest === true &&
          !hovering &&
          PAGE_REACTING_STEPS.has(step.kind) &&
          !(step.kind === "click" && clickMayOnlyFocus(step.target))
        )
          reaction = watchPageReaction(mount, view);
        result = perform(step);
        if (!result.ok) {
          reaction?.close();
          reaction = undefined;
        }
      }
      keepUserFocus();
      return result;
    },
    restoreFocus: keepUserFocus,
    clearHover,
    takeReaction() {
      const taken = reaction;
      reaction = undefined;
      return taken;
    },
    dispose() {
      clearHover();
      reaction?.close();
      reaction = undefined;
    },
  };
}

/** What the app was still doing when a settle wait ran out. */
export type PageSettlePending =
  /** A server call in flight. */
  | "calls"
  /** A route or delivery attempt open. */
  | "route"
  /** The mount fenced (`inert`) by an install or a hold. */
  | "fenced"
  /** The app's DOM still changing. */
  | "mutations";

export type PageSettleResult = (
  | { readonly settled: true }
  | { readonly settled: false; readonly pending: readonly PageSettlePending[] }
) & {
  /**
   * With `reaction` given: whether the app was seen reacting to the step between just before its
   * dispatch and the end of this wait (`PageReactionWatch`). Absent without one.
   */
  readonly reacted?: boolean;
};

export interface PageSettleEnv {
  /** The project application mount. */
  readonly mount: Element;
  /**
   * The shell's idle wait (`ProjectBrowserTransport.whenIdle`): calls `wake` once a task has
   * passed with no server call in flight; answers its cancel.
   */
  whenIdle(wake: () => void): () => void;
  /** Whether a route or delivery attempt is open. */
  routeAttemptOpen(): boolean;
  /** Whether the mount is fenced. */
  fenced(): boolean;
  /**
   * After a router navigation: whether the router committed the new address. Until then the
   * navigation is pending as `route`.
   */
  arrived?(): boolean;
  /**
   * The step's reaction watch (`PageDriver.takeReaction`): the wait tells it the calls and route
   * attempts it sees, closes it when it ends and answers `reacted`. It changes neither when the wait
   * ends nor `settled` and `pending`.
   */
  readonly reaction?: PageReactionWatch;
}

const LIVE_ANNOUNCER = "[data-live-announcer]";

/**
 * Whether `element` is a live region a component library keeps for screen readers: a child of the
 * body with `data-live-announcer` that no portal placed there (Kobalte creates its own and prepends
 * it; Solid's `Portal` tags each node it inserts with `_$host`). One the app renders, in the mount
 * or through a portal, is the app's content.
 */
const liveAnnouncer = (element: Element | null | undefined, body: Element): boolean =>
  element?.parentElement === body && !("_$host" in element);

/**
 * Whether `record` is a change of the app: in it, or a portal of it entering or leaving the body.
 * A live announcer is not: it repeats what the app shows, and clears its words seconds later.
 */
function appMutation(mount: Element, record: MutationRecord): boolean {
  const target =
    record.target.nodeType === 1 ? (record.target as Element) : record.target.parentElement;
  if (target === null) return false;
  const body = mount.ownerDocument.body;
  if (liveAnnouncer(target.closest(LIVE_ANNOUNCER), body)) return false;
  if (inPageApp(mount, target)) return true;
  if (record.type !== "childList" || target !== body) return false;
  for (const nodes of [record.addedNodes, record.removedNodes])
    for (const node of Array.from(nodes))
      if (
        node.nodeType === 1 &&
        !inPageCaptureExcludedRoot(node as Element) &&
        !((node as Element).matches(LIVE_ANNOUNCER) && !("_$host" in node))
      )
        return true;
  return false;
}

/**
 * Wait after a step until the app is at rest: no server call in flight, no route attempt open (and
 * a navigation `arrived`), the mount not fenced, and no mutation in the app for
 * `PAGE_SETTLE_QUIET_MS`. The step counts as a mutation, so the wait is never shorter than that.
 * A route attempt that closes also counts as one: a Router commits its new view after its
 * navigation settles, so the quiet time restarts when the route stops being pending. Once the
 * first three hold, the mutation wait ends after `PAGE_SETTLE_QUIET_CAP_MS` at most. After `PAGE_SETTLE_MAX_MS` in all the answer is
 * `settled: false` with what was pending.
 *
 * The port says when it is idle, not that it is busy. An idle port wakes within one task, so a
 * zero-delay timer set right after asking runs first exactly when a call is in flight: that is how
 * a call is told from a port at rest, also in a hidden tab whose timers are throttled alike. A
 * call that begins and ends between two looks is not seen.
 */
export function settlePage(env: PageSettleEnv): Promise<PageSettleResult> {
  const { mount } = env;
  return new Promise((resolve) => {
    let lastMutation = Date.now();
    /** Since when calls, route and fence have held at every look. */
    let held: number | undefined;
    let expired = false;
    /** The port was asked and has not woken; `inFlight` once a task passed without its wake. */
    let cancelIdle: (() => void) | undefined;
    let inFlight = false;
    let busy: ReturnType<typeof setTimeout> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const note = (records: readonly MutationRecord[]): void => {
      if (records.some((record) => appMutation(mount, record))) lastMutation = Date.now();
    };
    const observer = new MutationObserver(note);
    observer.observe(mount.ownerDocument.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    const finish = (pending: readonly PageSettlePending[]): void => {
      observer.disconnect();
      cancelIdle?.();
      clearTimeout(busy);
      clearTimeout(timer);
      clearTimeout(deadline);
      const reacted = env.reaction?.close();
      resolve({
        ...(pending.length === 0
          ? { settled: true as const }
          : { settled: false as const, pending }),
        ...(reacted === undefined ? {} : { reacted }),
      });
    };
    const blocked = (): PageSettlePending[] => {
      const route = env.routeAttemptOpen() || env.arrived?.() === false;
      if (route) env.reaction?.saw();
      return [
        ...(route ? (["route"] as const) : []),
        ...(env.fenced() ? (["fenced"] as const) : []),
      ];
    };
    /** Runs when the port woke: no server call is in flight. */
    const look = (): void => {
      cancelIdle = undefined;
      inFlight = false;
      clearTimeout(busy);
      note(observer.takeRecords());
      const pending = blocked();
      if (pending.length > 0) {
        held = undefined;
        // A Router commits its new view after its navigation settles: the quiet time starts when
        // the route stops being pending, not at the last change before it.
        if (pending.includes("route")) lastMutation = Date.now();
        if (expired) finish(pending);
        else timer = setTimeout(wait, SETTLE_POLL_MS);
        return;
      }
      const now = Date.now();
      held ??= now;
      const left =
        Math.min(lastMutation + PAGE_SETTLE_QUIET_MS, held + PAGE_SETTLE_QUIET_CAP_MS) - now;
      if (left <= 0) finish([]);
      else if (expired) finish(["mutations"]);
      else timer = setTimeout(wait, left);
    };
    const wait = (): void => {
      cancelIdle = env.whenIdle(look);
      busy = setTimeout(() => {
        // A call is in flight: the app is working again, so the capped wait starts over.
        inFlight = true;
        held = undefined;
        env.reaction?.saw();
        if (expired) finish(["calls", ...blocked()]);
      }, 0);
    };
    deadline = setTimeout(() => {
      expired = true;
      clearTimeout(timer);
      // Between looks: ask once more, and the wake or the busy timer answers within a task.
      if (cancelIdle === undefined) wait();
      else if (inFlight) finish(["calls", ...blocked()]);
    }, PAGE_SETTLE_MAX_MS);
    wait();
  });
}

/**
 * Whether `event` is the user's own input in the app: trusted, and aimed at app content or at the
 * page behind an app's open overlay (`behindOverlay`). The
 * driver's events are untrusted, and input in an excluded root (a chat mounted in the app, Helm)
 * is the user talking to the agent.
 */
export function isPageInterruption(
  mount: Element,
  event: Pick<Event, "isTrusted" | "target">,
): boolean {
  const target = event.target as Partial<Node> | null;
  return (
    event.isTrusted &&
    target?.nodeType === 1 &&
    (inPageApp(mount, target as Element) || behindOverlay(target as Element))
  );
}

/**
 * A press that reached only the document's root while an app's overlay is open: the page behind
 * it, whose pointer the modal blocks, under an overlay a run leaves without pointer.
 */
const behindOverlay = (target: Element): boolean =>
  target === target.ownerDocument.documentElement && !appOverlays(target.ownerDocument).next().done;

/** The event fields an act's interruption reads. */
export type PageInputEvent = Pick<Event, "isTrusted" | "target" | "type"> &
  Partial<Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey">>;

/** A running element picker takes the person's presses (it blocks them); it lets keys but Escape through. */
const pickerTakes = (mount: Element, event: PageInputEvent): boolean =>
  event.type === "pointerdown" &&
  mount.ownerDocument.querySelector(ELEMENT_PICKER_RUNNING) !== null;

/** `isPageActInterruption` for an event `isPageInterruption` admitted and no picker takes. */
function acting(event: PageInputEvent): boolean {
  const target = event.target as Element;
  switch (event.type) {
    case "pointerdown":
      return insidePageTarget(target) || behindOverlay(target);
    // The browser's edit of a field: typing, IME, AltGr, paste, cut, undo, word delete, drop.
    case "beforeinput":
      return true;
    case "keydown":
      return (event.key === "Enter" || event.key === " ") && insidePageTarget(target);
    default:
      return false;
  }
}

/**
 * Whether `event` is the person's own input that competes with an act: `isPageInterruption`, and
 * acting. A `pointerdown` acts on a target or inside one (`insidePageTarget`): a button, a link, a
 * field, a pressable row, not empty space or text; while an element picker runs it takes the press,
 * and the press does not act. A `beforeinput` (the browser about to edit a field or editable
 * content) acts; the driver's edits dispatch an untrusted one. A `keydown` acts when it is Enter or
 * Space on a target, with or without a modifier: it activates the target or submits its form
 * (Ctrl or Meta with Enter is the usual submit shortcut). Modifier
 * keys, Tab, Escape, arrows and other navigation keys do not act, so a value an arrow changes
 * (a radio group, a range, a closed select) does not interrupt.
 *
 * Example: during an act the person clicks a blank part of a card, then presses Tab, then picks
 * the card's title with Select element: none ends the run. A click on the card's Save button does,
 * as does typing in its title field.
 */
export function isPageActInterruption(mount: Element, event: PageInputEvent): boolean {
  return isPageInterruption(mount, event) && !pickerTakes(mount, event) && acting(event);
}

/** The events the watch hears. Pointer movement and scrolling dispatch none of them. */
const WATCHED = ["pointerdown", "keydown", "beforeinput"] as const;

export interface PageInterruptionWatch {
  /** Whether the user's acting input in the app (`isPageActInterruption`) came since the watch was armed. */
  interrupted(): boolean;
  /**
   * Whether any of the user's own input in the app (`isPageInterruption`, but a press an element
   * picker takes) came since the previous call, or since the watch was armed: a Tab or a click on
   * empty space interrupts nothing but may move focus, which is then theirs. The call resets it.
   */
  takeTouched(): boolean;
  dispose(): void;
}

/** Arm the watch: capture-phase listeners on the window for `WATCHED`. */
export function watchPageInterruption(mount: Element): PageInterruptionWatch {
  const target: EventTarget = mount.ownerDocument.defaultView ?? mount.ownerDocument;
  let interrupted = false;
  let touched = false;
  const listen = (event: Event): void => {
    if (!isPageInterruption(mount, event) || pickerTakes(mount, event)) return;
    touched = true;
    if (acting(event as KeyboardEvent)) interrupted = true;
  };
  for (const type of WATCHED) target.addEventListener(type, listen, true);
  return {
    interrupted: () => interrupted,
    takeTouched() {
      const was = touched;
      touched = false;
      return was;
    },
    dispose() {
      for (const type of WATCHED) target.removeEventListener(type, listen, true);
    },
  };
}
