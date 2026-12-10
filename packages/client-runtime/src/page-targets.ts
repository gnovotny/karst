/**
 * The target walk of an observation: every element of the page a user can act on, in document
 * order, each under a handle a step can name.
 *
 * Problem. A send-time snapshot cannot say what to click or type into: it keeps the checkbox cell
 * of 100 task rows as one row, form fields contribute no text, and nothing in it points back at an
 * element.
 *
 * Targets. An element is a target when it is
 * - a native control: `button`, `a[href]`, `input` (not `type=hidden`), `textarea`, `select`,
 *   a `summary` of a `details`;
 * - an element whose `role` is an ARIA widget role (`ARIA_ROLES`);
 * - editable content (the element carrying `contenteditable`);
 * - an element carrying a Solid delegated `onClick`. Solid stores it as the element property
 *   `_$$click` (`addEvent`, `@solidjs/web`; the interpreted executor writes the same property,
 *   `shared-client-adapter.ts`), so the handler is read off the element;
 * - a `label` whose control is not itself a target (a control the page hides and styles its label
 *   in place of). A label beside its control only names it.
 * Targets are not deduplicated.
 *
 * Containers. What holds controls is not one. A handler for `pointerdown` alone does not make a
 * target: a catalog dialog's overlay carries one to keep a press on the backdrop from moving
 * focus, and listed, it was a row named with the whole dialog's text. An element whose role is a
 * container of widgets (`CONTAINER_ROLES`) is no target for its `onClick` either: a dialog body
 * that stops a click from reaching its backdrop.
 *
 * Left out. The walk runs under the capture's exclusions (`pageCaptureSkips`, `portalStarts`):
 * Helm, chat roots and what they portal, hidden subtrees, a closed `details` element's content.
 * An element that is `aria-hidden="true"` or has such an ancestor is no target either: a catalog
 * select renders a native `select` and a helper `input` under `aria-hidden` beside its visible
 * trigger, and a modal dialog sets `aria-hidden` on the page behind it, which a user cannot reach.
 *
 * Visually hidden choices. A catalog checkbox, radio or switch renders its native input as a
 * clipped 1x1 box beside the visible box. The input stays the target (it carries the name and the
 * checked state), its geometry is its parent's box (`pageTargetBox`), and the press handlers the
 * component puts on that parent and on the visible box are the same control, not further targets.
 *
 * By name. `findPageTargetsV1` runs the same walk when a step runs and answers the targets of one
 * name (and role): a step can name an element no observation gave a handle.
 *
 * Layout. The walk writes nothing to the document: one pass over the tree reads computed style
 * (the capture's hidden rule), then one rectangle is read per target.
 */
import {
  PAGE_CONTEXT_TEXT_MAX_CHARS,
  type ObservationResolutionV1,
  type PageTargetCaptureV1,
  type PageTargetRoleV1,
} from "@karst/atlas";

import {
  editable,
  inViewport,
  pageCaptureSkips,
  portalStarts,
  renderedChildren,
} from "./page-capture";

export interface PageTargetsInputV1 {
  /** The project application mount (`div[data-project-application]`). */
  readonly root: Element;
  /**
   * The element's resolution as the capture reads it (`observation.resolve`): a target joins the
   * source site and use path of its element row through it. Called once per target.
   */
  readonly resolve: (element: Element) => ObservationResolutionV1;
}

export interface PageTargetsV1 {
  /** In document order: the mount's targets, then those of body-level portal content. */
  readonly targets: readonly PageTargetCaptureV1[];
  /** Handle (`t`) to element. The document keeps it for its latest observation only. */
  readonly handles: ReadonlyMap<number, Element>;
  /** Names, values and hrefs cut at `PAGE_CONTEXT_TEXT_MAX_CHARS`, for the snapshot's `text-bound` count. */
  readonly textCuts: number;
}

/** Explicit `role` values that make an element a target: what a user operates, not the containers. */
const ARIA_ROLES: ReadonlySet<string> = new Set<PageTargetRoleV1>([
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "textbox",
  "searchbox",
  "combobox",
  "slider",
  "spinbutton",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "treeitem",
]);

/** The role of an `input` by its type; every other type is a `textbox`. */
const INPUT_ROLES: Readonly<Record<string, PageTargetRoleV1>> = {
  checkbox: "checkbox",
  radio: "radio",
  button: "button",
  submit: "button",
  reset: "button",
  image: "button",
  range: "slider",
  number: "spinbutton",
  search: "searchbox",
};

/** Input types whose `value` is not what a user typed or chose. */
const VALUELESS_INPUTS = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "image",
  "file",
]);

/** Explicit `role` values of what holds widgets: never a target by a click handler. */
const CONTAINER_ROLES: ReadonlySet<string> = new Set([
  "dialog",
  "alertdialog",
  "menu",
  "menubar",
  "listbox",
  "tablist",
  "toolbar",
  "radiogroup",
  "tree",
  "grid",
]);

/**
 * The delegated handler of a press. `pointerdown` is not read: overlays carry it for focus and
 * dismissal, and a control built on it has a widget role. `input` is not read: every element a
 * user can type into is a target as a field or as editable content, and an `input` handler
 * anywhere else (a form) only catches what bubbles to it.
 */
const PRESS_HANDLER = "_$$click";

/** `autocomplete` tokens of a secret-like field. */
const SECRET_AUTOCOMPLETE = new Set([
  "current-password",
  "new-password",
  "one-time-code",
  "cc-number",
  "cc-csc",
  "cc-exp",
  "cc-exp-month",
  "cc-exp-year",
]);

/** Elements whose text is a value or an option list: never part of a name. */
const VALUE_TEXT = new Set(["select", "datalist", "textarea"]);

const inputType = (element: Element): string | null =>
  element.localName === "input" ? (element as HTMLInputElement).type : null;

/** What makes `element` a target, or null. */
function roleOf(element: Element): PageTargetRoleV1 | null {
  const type = inputType(element);
  if (type === "hidden") return null;
  const explicit = element.getAttribute("role")?.trim().split(/\s+/u)[0]?.toLowerCase();
  if (explicit !== undefined && ARIA_ROLES.has(explicit)) return explicit as PageTargetRoleV1;
  switch (element.localName) {
    case "button":
      return "button";
    case "a":
      if (element.hasAttribute("href")) return "link";
      break;
    case "input":
      return INPUT_ROLES[type!] ?? "textbox";
    case "textarea":
      return "textbox";
    case "select":
      return (element as HTMLSelectElement).multiple ? "listbox" : "combobox";
    case "summary":
      if (element.parentElement?.localName === "details") return "button";
      break;
    case "label":
      if ((element as HTMLLabelElement).control !== null) return "label";
      break;
  }
  if (editable(element)) return "textbox";
  if (explicit !== undefined && CONTAINER_ROLES.has(explicit)) return null;
  return (element as unknown as Readonly<Record<string, unknown>>)[PRESS_HANDLER]
    ? "clickable"
    : null;
}

/**
 * Whether `element` is a target or inside one, by the target rules alone (no layout, no walk
 * exclusions): what a press on it acts on. An act's interruption judges a person's press by it.
 */
export function insidePageTarget(element: Element): boolean {
  for (let at: Element | null = element; at !== null; at = at.parentElement)
    if (roleOf(at) !== null) return true;
  return false;
}

/** A native checkbox or radio rendered as a clipped box of at most 1x1: its visible box is elsewhere. */
function visuallyHiddenChoice(element: Element): boolean {
  const type = inputType(element);
  if (type !== "checkbox" && type !== "radio") return false;
  const rect = element.getBoundingClientRect();
  return rect.width <= 1 && rect.height <= 1;
}

/**
 * The element whose box stands for `target` wherever geometry is judged (in viewport, hidden,
 * covered, the click point): the parent of a visually hidden native checkbox or radio, else the
 * target itself. Events are dispatched on the target.
 */
export function pageTargetBox(target: Element): Element {
  return visuallyHiddenChoice(target) ? (target.parentElement ?? target) : target;
}

/**
 * The subtree's text with whitespace collapsed, read only as far as the cut needs. What the
 * capture skips below `element` (hidden content, a chat root, code) gives no text.
 */
function textOf(element: Element, view: Window): string {
  let text = "";
  const read = (at: Element): void => {
    for (
      let child = at.firstChild;
      child !== null && text.length <= PAGE_CONTEXT_TEXT_MAX_CHARS;
      child = child.nextSibling
    ) {
      if (child.nodeType === 3) {
        const piece = (child as Text).data.replace(/\s+/gu, " ").trim();
        if (piece !== "") text = text === "" ? piece : `${text} ${piece}`;
      } else if (
        child.nodeType === 1 &&
        !VALUE_TEXT.has((child as Element).localName) &&
        !pageCaptureSkips(child as Element, view)
      ) {
        read(child as Element);
      }
    }
  };
  read(element);
  return text;
}

function secretLike(element: Element): boolean {
  if (inputType(element) === "password") return true;
  const autocomplete = element.getAttribute("autocomplete");
  return (
    autocomplete !== null &&
    autocomplete
      .toLowerCase()
      .split(/\s+/u)
      .some((token) => SECRET_AUTOCOMPLETE.has(token))
  );
}

/** A field's current value, or null when the element is not a field. */
function valueOf(element: Element, view: Window): string | null {
  switch (element.localName) {
    case "input":
      return VALUELESS_INPUTS.has((element as HTMLInputElement).type)
        ? null
        : (element as HTMLInputElement).value;
    case "textarea":
      return (element as HTMLTextAreaElement).value;
    case "select":
      return Array.from((element as HTMLSelectElement).selectedOptions, (option) =>
        option.label.replace(/\s+/gu, " ").trim(),
      ).join(", ");
    default:
      return editable(element) ? textOf(element, view) : null;
  }
}

/** `text` cut at `PAGE_CONTEXT_TEXT_MAX_CHARS`, never inside a surrogate pair. */
function cutText(text: string): string {
  if (text.length <= PAGE_CONTEXT_TEXT_MAX_CHARS) return text;
  const last = text.charCodeAt(PAGE_CONTEXT_TEXT_MAX_CHARS - 1);
  return text.slice(
    0,
    last >= 0xd800 && last <= 0xdbff
      ? PAGE_CONTEXT_TEXT_MAX_CHARS - 1
      : PAGE_CONTEXT_TEXT_MAX_CHARS,
  );
}

/**
 * One piece of a name read through `aria-labelledby`; `inside`: its element is inside the target
 * (not the target itself).
 */
interface LabelledPiece {
  readonly text: string;
  readonly inside: boolean;
}

interface LabelledName {
  /** In order. */
  readonly pieces: readonly LabelledPiece[];
  /**
   * A reference outside the target read as nothing: its id names no element, or its text is empty.
   * (One that repeats an earlier piece is read: that piece holds its text.)
   */
  readonly gaps: boolean;
}

/**
 * The pieces of `element`'s `aria-labelledby` name. Each referenced element gives its
 * `aria-label`, else its text. One inside an element whose text was already read adds nothing, nor
 * does one that repeats an earlier piece: a catalog select trigger is named by its field's label,
 * by itself (its `aria-label`, often the same word) and by the value it holds.
 */
function labelledName(element: Element, view: Window): LabelledName {
  const ids = element.getAttribute("aria-labelledby");
  const read: Element[] = [];
  const pieces: LabelledPiece[] = [];
  let gaps = false;
  for (const id of ids === null ? [] : ids.split(/\s+/u)) {
    if (id === "") continue;
    const named = element.ownerDocument.getElementById(id);
    if (named === null) {
      gaps = true;
      continue;
    }
    if (read.some((prior) => prior.contains(named))) continue;
    const inside = named !== element && element.contains(named);
    let text = named.getAttribute("aria-label")?.trim() ?? "";
    if (text === "") {
      text = textOf(named, view);
      read.push(named);
    }
    if (text === "") gaps ||= !inside;
    else if (!pieces.some((piece) => piece.text === text)) pieces.push({ text, inside });
  }
  return { pieces, gaps };
}

/**
 * A target's name in the order assistive technology reads it: `aria-labelledby`, `aria-label`, a
 * label (`labels`: the text of the labels the walk read for it), then the element's own text (a
 * field's placeholder, a button input's value), then `title`.
 */
function nameOf(
  element: Element,
  field: boolean,
  labels: string | undefined,
  view: Window,
): string {
  const { pieces } = labelledName(element, view);
  if (pieces.length > 0) return pieces.map((piece) => piece.text).join(" ");
  const label = element.getAttribute("aria-label")?.trim();
  if (label !== undefined && label !== "") return label;
  if (labels !== undefined && labels !== "") return labels;
  const type = inputType(element);
  const own = field
    ? element.getAttribute("placeholder")?.trim()
    : type === null
      ? textOf(element, view)
      : INPUT_ROLES[type] === "button"
        ? (element as HTMLInputElement).value.trim()
        : "";
  if (own !== undefined && own !== "") return own;
  return element.getAttribute("title")?.trim() ?? "";
}

/**
 * The name the walk gives `element`, read again for it alone (the snapshot's `name`, cut alike):
 * its labels are those the capture renders. A step compares it with its observation's name.
 */
export function pageTargetName(element: Element): string {
  const view = element.ownerDocument.defaultView;
  if (view === null) return "";
  let labels: string | undefined;
  for (const label of (element as Partial<HTMLInputElement>).labels ?? []) {
    let shown = true;
    for (let at: Element | null = label; at !== null && shown; at = at.parentElement)
      shown = !pageCaptureSkips(at, view) && at.getAttribute("aria-hidden") !== "true";
    if (!shown) continue;
    const text = textOf(label, view);
    labels = labels === undefined ? text : `${labels} ${text}`.trim();
  }
  return cutText(nameOf(element, valueOf(element, view) !== null, labels, view));
}

/**
 * Whether `observed`, the name an observation gave `element`, still names it although its name
 * ({@link pageTargetName}) is now another. Only a value trigger qualifies (`aria-haspopup="listbox"`
 * or role `combobox`: a select's button shows the value it holds; a menu's button, such as a row's
 * actions, names its row and refuses like any other element), named through
 * `aria-labelledby` with at least one piece from outside it, every outside reference read; and only
 * its pieces inside it may differ, each possibly empty then. Those show the value; the pieces
 * outside (its field's label) and its own text or `aria-label` when it names itself say which
 * control it is. Any other change, on any other element, names other content: a row button of a
 * list kept by position shows another row's item under the same heading.
 */
export function pageTargetNameKept(element: Element, observed: string): boolean {
  const view = element.ownerDocument.defaultView;
  if (view === null) return false;
  if (
    element.getAttribute("aria-haspopup") !== "listbox" &&
    element.getAttribute("role") !== "combobox"
  )
    return false;
  const { pieces, gaps } = labelledName(element, view);
  if (gaps || pieces.every((piece) => piece.inside)) return false;
  const pattern = pieces
    .map((piece) =>
      piece.inside
        ? "(?:(?:^| ).+?)?"
        : `(?:^| )${piece.text.replace(/[\\^$.*+?()[\]{}|/]/gu, "\\$&")}`,
    )
    .join("");
  return new RegExp(`^${pattern}$`, "u").test(observed);
}

interface Candidate {
  readonly element: Element;
  readonly role: PageTargetRoleV1;
  /** 0 in the mount; 1, 2, ... for each body-level portal subtree, in document order. */
  readonly layer: number;
}

/** What one target walk found, before any row is written. */
interface PageTargetWalk {
  readonly view: Window;
  /** The targets in document order. */
  readonly kept: readonly Candidate[];
  /** Each walked label's control with the label's text, in document order: a field's name. */
  readonly labelled: ReadonlyMap<Element, string>;
  /** A visually hidden choice to the parent whose box stands for it. */
  readonly boxes: ReadonlyMap<Element, Element>;
  /** The topmost layer that holds a target. */
  readonly top: number;
}

/** The walk under the target rules: what an observation lists and what a name finds. */
function walkPageTargets(root: Element): PageTargetWalk {
  const document = root.ownerDocument;
  const view = document.defaultView;
  if (view === null) throw new TypeError("the target walk needs a document with a window");

  const candidates: Candidate[] = [];
  const labelled = new Map<Element, string>();
  let layer = 0;
  const visit = (element: Element): void => {
    if (pageCaptureSkips(element, view) || element.getAttribute("aria-hidden") === "true") return;
    const role = roleOf(element);
    if (role !== null) candidates.push({ element, role, layer });
    if (role === "label") {
      const control = (element as HTMLLabelElement).control!;
      const text = textOf(element, view);
      const prior = labelled.get(control);
      labelled.set(control, prior === undefined ? text : `${prior} ${text}`.trim());
    }
    for (const child of renderedChildren(element)) visit(child);
  };
  // The mount element is the host's: its children start the walk, and `aria-hidden` on it or
  // above it (a modal overlay of Helm or of the app is open) leaves the mount without targets.
  if (root.closest('[aria-hidden="true"]') === null)
    for (const child of renderedChildren(root)) visit(child);
  for (const start of portalStarts(root)) {
    layer += 1;
    visit(start);
  }

  // A visually hidden choice is judged on its parent's box, and that parent's own press handlers
  // (on it and on its children, the visible box) belong to the choice.
  const boxes = new Map<Element, Element>();
  const proxies = new Set<Element>();
  for (const { element } of candidates) {
    const box = pageTargetBox(element);
    if (box === element) continue;
    boxes.set(element, box);
    proxies.add(box);
  }
  const walked = new Set(candidates.map(({ element }) => element));
  const kept = candidates.filter(({ element, role }) =>
    role === "label"
      ? // A label beside its control names it; alone, it is what a user presses.
        !walked.has((element as HTMLLabelElement).control!)
      : role !== "clickable" ||
        !(
          proxies.has(element) ||
          (element.parentElement !== null && proxies.has(element.parentElement))
        ),
  );
  // Portal subtrees follow the mount in document order, so the last target's layer is the topmost.
  const top = kept.length === 0 ? 0 : kept[kept.length - 1]!.layer;
  return { view, kept, labelled, boxes, top };
}

/** A walked target's name before the cut; `value`: its `valueOf`, null when it is no field. */
const walkedName = (walk: PageTargetWalk, element: Element, value: string | null): string =>
  nameOf(element, value !== null, walk.labelled.get(element), walk.view);

/**
 * Walk the page for its targets. `targets[i].t` is `i + 1`, and `handles` maps each `t` to its
 * element. Runs only for an observation of a page with tracking on.
 */
export function collectPageTargetsV1(input: PageTargetsInputV1): PageTargetsV1 {
  const walk = walkPageTargets(input.root);
  const { view, kept, boxes, top } = walk;
  let textCuts = 0;
  const cut = (text: string): string => {
    if (text.length <= PAGE_CONTEXT_TEXT_MAX_CHARS) return text;
    textCuts += 1;
    return cutText(text);
  };
  const targets: PageTargetCaptureV1[] = [];
  const handles = new Map<number, Element>();
  for (const { element, role, layer: at } of kept) {
    const t = targets.length + 1;
    const type = inputType(element);
    const value = valueOf(element, view);
    const name = cut(walkedName(walk, element, value));
    const href = element.localName === "a" ? element.getAttribute("href") : null;
    const choice = type === "checkbox" || type === "radio";
    const checked = choice
      ? (element as HTMLInputElement).indeterminate
        ? "mixed"
        : (element as HTMLInputElement).checked
      : element.getAttribute("aria-checked");
    const expanded =
      element.localName === "summary"
        ? String((element.parentElement as HTMLDetailsElement).open)
        : element.getAttribute("aria-expanded");
    const secret = value !== null && secretLike(element);
    targets.push({
      t,
      role,
      ...(name === "" ? {} : { name }),
      ...(type === null || type === "text" || choice ? {} : { type }),
      ...(href === null ? {} : { href: cut(href) }),
      ...(value === null || value === "" ? {} : secret ? { filled: true } : { value: cut(value) }),
      ...(element.matches(':disabled, [aria-disabled="true"]') ? { disabled: true } : {}),
      ...(checked === true || checked === "true"
        ? { checked: true }
        : checked === "mixed"
          ? { checked: "mixed" }
          : {}),
      ...(expanded === "true"
        ? { expanded: true }
        : expanded === "false"
          ? { expanded: false }
          : {}),
      ...(element.getAttribute("aria-selected") === "true" ? { selected: true } : {}),
      ...(inViewport(boxes.get(element) ?? element, view) ? { inViewport: true } : {}),
      ...(at === top && top > 0 ? { top: true } : {}),
      resolution: input.resolve(element),
    });
    handles.set(t, element);
  }
  return { targets, handles, textCuts };
}

/** What a step names its target by when it has no handle. */
export interface PageTargetWantedV1 {
  /**
   * The name exactly as an observation renders it: no case folding, trimming or substring. An
   * empty name finds nothing: an unnamed target cannot be told from another by name.
   */
  readonly name: string;
  /** When given, the role must equal it too. */
  readonly role?: string;
}

/** One target a name found: the element and the row facts that describe it. */
export interface PageTargetMatchV1 {
  readonly element: Element;
  readonly role: PageTargetRoleV1;
  readonly name: string;
  /** In the topmost layer: the observation row's `top`. */
  readonly top: boolean;
}

/**
 * The targets a fresh walk lists now whose name (cut as an observation's) is `wanted.name` and,
 * when given, whose role is `wanted.role`, in page order. A step that names its target by role and
 * name resolves it against the page as it is when the step runs: a field of a dialog the previous
 * step opened has no handle. Every match is answered; the caller tells none, one and several
 * (ambiguous) apart and never picks one of several. The walk is the observation's, so what it
 * leaves out (hidden, excluded, behind a modal) matches nothing. The capture's further rule on
 * instance trees that do not render in the mount (`capturePageContextV1`) needs the whole capture
 * and is not applied here.
 */
export function findPageTargetsV1(
  root: Element,
  wanted: PageTargetWantedV1,
): readonly PageTargetMatchV1[] {
  if (wanted.name === "") return [];
  const walk = walkPageTargets(root);
  const { view, kept, top } = walk;
  const matches: PageTargetMatchV1[] = [];
  for (const { element, role, layer } of kept) {
    if (wanted.role !== undefined && role !== wanted.role) continue;
    const name = cutText(walkedName(walk, element, valueOf(element, view)));
    if (name === wanted.name) matches.push({ element, role, name, top: layer === top && top > 0 });
  }
  return matches;
}
