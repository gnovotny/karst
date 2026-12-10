// Send-time page context and explicit element picks.
// A chat reads the document it runs in: Helm's panel and an
// application's chat alike, on Node and in the karstbox frame. A page without a running project
// application or page observation offers neither (`pageAvailability`).
//
// A pick is resolved once, when it is made, and sent as resolved: a retry or a later Send never
// re-resolves it, so it cannot become whatever is under the old pointer. Its labels name what the
// running record's roster says (`head`), never a guessed component name. While the page lives,
// the picked node is remembered so the chat can show the pick as stale once its source is no
// longer what the page runs.

import {
  inPageCaptureExcludedRoot,
  PAGE_CAPTURE_HOST_STRUCTURE,
  capturePageContextV1,
  describePageLinksV1,
  resolvePagePickV1,
  type PageLinkOwnerV1,
  type PageLinkV1,
} from "@karst/client-runtime/page-capture";
import {
  installedPageObservation,
  type PageObservationRuntime,
} from "@karst/client-runtime/page-observation";
import {
  authoredDeclarationRefKey,
  authoredSiteRefKey,
  observationBasisKeyV1,
  pageObservationDiagnosticV1,
  type AuthoredSiteRef,
  type ChatWriteBasisV1,
  type ObservationResolutionV1,
  type PageContextSnapshotV1,
  type SourceOccurrenceV1,
} from "@karst/atlas";

import type { ChatElementPick, ChatPickLink } from "./chat-pick";
import type { HelmSessionListV1 } from "./protocol";

export const PICK_TEXT_LIMIT = 2000;
export const PROJECT_VERSION_ATTRIBUTE = "data-project-version";

/**
 * A message's page context: `none` when there is no page or nothing to send (a standalone panel,
 * or automatic context off without picks), `page` with the snapshot, or `unavailable` when the
 * page could not be captured (the draft stays; the user retries or turns automatic context off).
 * An observation's capture (`targets`) also has `handles`: each target's handle with its element.
 */
export type ChatPageCapture =
  | { readonly kind: "none" }
  | {
      readonly kind: "page";
      readonly snapshot: PageContextSnapshotV1;
      readonly handles?: ReadonlyMap<number, Element>;
    }
  | { readonly kind: "unavailable"; readonly reason: string };

/** The running application's mount, when this panel may read it and an application runs in it. */
function application(document: Document, applicationAccess: boolean): HTMLElement | null {
  if (!applicationAccess) return null;
  const mount = document.querySelector<HTMLElement>("[data-project-application]");
  return mount?.getAttribute(PROJECT_VERSION_ATTRIBUTE) ? mount : null;
}

/** Why a page offers no picks or page context: no project application or page observation runs in it. */
export const NO_APPLICATION_REASON = "No project application runs on this page.";

/**
 * Whether this document offers picks and page context now: a project application runs with an
 * installed page observation, and `tracking` says whether its image runs with runtime tracking
 * (off: automatic page context carries the route and title only, and a pick carries its route and
 * text with its source unavailable). An exported app has no project
 * application. Read when shown, when the application's running version changes, and again at each
 * pick and Send.
 */
export type ChatPageAvailability =
  | { readonly kind: "available"; readonly tracking: boolean }
  | { readonly kind: "unavailable"; readonly reason: string };

export function pageAvailability(document: Document | undefined): ChatPageAvailability {
  const observation = installedPageObservation();
  if (document === undefined || application(document, true) === null || observation === undefined) {
    return { kind: "unavailable", reason: NO_APPLICATION_REASON };
  }
  return { kind: "available", tracking: observation.tracking };
}

function visible(element: Element): boolean {
  if (element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true")
    return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return (
    style?.display !== "none" && style?.visibility !== "hidden" && style?.visibility !== "collapse"
  );
}

function visibleText(element: Element, limit = PICK_TEXT_LIMIT): string {
  // Read rendered text nodes only. Form values, markup, hidden descendants and executable elements
  // are not part of an element description; this also avoids textContent leaking hidden DOM.
  if (
    !visible(element) ||
    /^(INPUT|TEXTAREA|SELECT|SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(element.tagName)
  )
    return "";
  let result = "";
  for (const child of element.childNodes) {
    if (child.nodeType === 3) result += child.textContent ?? "";
    else if (child.nodeType === 1) result += ` ${visibleText(child as Element, limit)} `;
    result = result.replace(/\s+/g, " ");
    if (result.trimStart().length > limit) break;
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Labels

function containerName(site: AuthoredSiteRef): string {
  const container = site.container;
  if (container.kind === "module") return `module ${container.modulePath}`;
  const declaration = container.declaration;
  return declaration.scope === "module"
    ? declaration.localName
    : `${declaration.componentName} › ${declaration.localName}`;
}

/** `karst/catalog` and its subpaths are the catalog; any other package is named by its specifier. */
const packageName = (specifier: string): string =>
  specifier === "karst/catalog" || specifier.startsWith("karst/catalog/")
    ? "catalog"
    : `package ${specifier}`;

/**
 * `<h3> in InfoCard`, `InfoCard use in App`, `Button (catalog) use in Toolbar`; a site the running
 * record no longer holds by its id.
 */
function linkText(link: PageLinkV1): string {
  const site = link.occurrence.site;
  const where = containerName(site);
  const head = link.head;
  if (link.occurrence.kind === "intrinsic")
    return head?.kind === "intrinsic"
      ? `<${head.tag}> in ${where}`
      : `element ${site.siteId} in ${where}`;
  if (head === undefined || head.kind === "intrinsic") return `use ${site.siteId} in ${where}`;
  const name = [head.name, ...head.members].join(".");
  return head.kind === "package"
    ? `${name} (${packageName(head.specifier)}) use in ${where}`
    : `${name} use in ${where}`;
}

const ownerText = (owner: PageLinkOwnerV1): string =>
  owner.kind === "project"
    ? "project"
    : owner.programId === null
      ? "a program"
      : `program ${owner.programId}`;

const occurrenceKey = (occurrence: SourceOccurrenceV1): string =>
  `${occurrence.kind}\0${observationBasisKeyV1(occurrence.basis)}\0${authoredSiteRefKey(occurrence.site)}`;

/** What an element is in plain words, by its tag or an explicit role of the same meaning. */
const ELEMENT_WORDS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    heading: "h1 h2 h3 h4 h5 h6 heading",
    text: "p span strong em b i small blockquote pre code time label",
    link: "a link",
    button: "button summary",
    image: "img picture svg figure",
    list: "ul ol dl list",
    "list item": "li listitem",
    table: "table",
    "table row": "tr row",
    "table cell": "td cell gridcell",
    "column header": "th columnheader",
    field: "input textarea textbox searchbox spinbutton",
    select: "select combobox listbox",
    checkbox: "checkbox",
    radio: "radio",
    switch: "switch",
    slider: "slider",
    tab: "tab",
    form: "form",
    dialog: "dialog alertdialog",
    navigation: "nav navigation",
    header: "header banner",
    footer: "footer contentinfo",
    main: "main",
    sidebar: "aside complementary",
    section: "section region",
    article: "article",
    divider: "hr separator",
    video: "video",
  }).flatMap(([word, names]) => names.split(" ").map((name) => [name, word] as const)),
);

/** `<input>` types that are not a text field, by the role whose word they take. */
const INPUT_WORDS: Readonly<Record<string, string>> = {
  checkbox: "checkbox",
  radio: "radio",
  range: "slider",
  button: "button",
  submit: "button",
  reset: "button",
  image: "button",
};

function elementWord(element: Element): string {
  const role = element.getAttribute("role")?.trim().split(/\s+/u)[0]?.toLowerCase();
  const tag = element.localName;
  return (
    (role === undefined ? undefined : ELEMENT_WORDS.get(role)) ??
    (tag === "input" ? INPUT_WORDS[(element as HTMLInputElement).type] : undefined) ??
    ELEMENT_WORDS.get(tag) ??
    "element"
  );
}

/**
 * Whether `element` is the one root its component's use renders. Its innermost use must name the
 * component that declares it: an element passed into a wrapper (`<Card><h1/></Card>`), or a route's
 * under `<Router>`, has the wrapper's use there. Nothing else that use rendered may hold it or stand
 * beside it: a fragment's other roots, another component's output or a passed child among them, or
 * a wrapper around an element created in the component's body.
 */
function isComponentRoot(
  observation: PageObservationRuntime,
  element: Element,
  resolution: Extract<ObservationResolutionV1, { readonly kind: "exact" }>,
): boolean {
  const { instance, uses } = resolution;
  const container = resolution.occurrence.site.container;
  const use = uses.links[0];
  if (instance === null || use === undefined || container.kind !== "declaration") return false;
  const head = observation.head(use);
  const declared = authoredDeclarationRefKey(container.declaration);
  if (
    head?.kind !== "component" ||
    head.members.length > 0 ||
    authoredDeclarationRefKey(head.definition) !== declared
  )
    return false;
  const placed = uses.links.map(occurrenceKey);
  const sameUse = (near: Element): boolean => {
    const other = observation.resolve(near);
    if (other.kind === "unavailable") return false;
    if (other.instance === instance) return true;
    const extra = other.uses.links.length - placed.length;
    if (extra < 0 || placed.some((key, at) => occurrenceKey(other.uses.links[at + extra]!) !== key))
      return false;
    // The same path and declaration in another instance is another row of one use in a list.
    const at = other.occurrence.site.container;
    return !(
      extra === 0 &&
      at.kind === "declaration" &&
      authoredDeclarationRefKey(at.declaration) === declared
    );
  };
  const parent = element.parentElement;
  return (
    parent === null ||
    (!sameUse(parent) && ![...parent.children].some((near) => near !== element && sameUse(near)))
  );
}

/** Whether `element` is inside its package component's rendering, not its root: its parent resolves to the same use. */
function isPackagePart(
  observation: PageObservationRuntime,
  element: Element,
  resolution: ObservationResolutionV1,
): boolean {
  const parent = element.parentElement;
  return (
    parent !== null && resolutionKey(observation.resolve(parent)) === resolutionKey(resolution)
  );
}

/**
 * What a picked element is called: the component whose root it is (`Button`, `InfoCard`), else a
 * lowercase word for the element itself (`heading`, `table cell`, `element`). A component that only
 * holds or wraps it never names it.
 */
function pickName(
  observation: PageObservationRuntime,
  element: Element,
  resolution: ObservationResolutionV1,
): string {
  if (resolution.kind === "unavailable") return elementWord(element);
  const own =
    resolution.occurrence.kind === "component-use"
      ? isPackagePart(observation, element, resolution)
        ? undefined
        : resolution.occurrence
      : isComponentRoot(observation, element, resolution)
        ? resolution.uses.links[0]!
        : undefined;
  const head = own === undefined ? undefined : observation.head(own);
  return head === undefined || head.kind === "intrinsic"
    ? elementWord(element)
    : [head.name, ...head.members].join(".");
}

/** Each link's label; owners are named once any link is in a program. */
function labelLinks(links: readonly PageLinkV1[]): readonly ChatPickLink[] {
  const program = links.some((link) => link.owner.kind === "program");
  return Object.freeze(
    links.map((link) =>
      Object.freeze({
        role: link.role,
        owner: link.owner,
        label: program ? `${linkText(link)} [${ownerText(link.owner)}]` : linkText(link),
      }),
    ),
  );
}

/** Characters of an element's text the hover label shows. */
const HOVER_TEXT_LIMIT = 40;

/**
 * The pickers' hover label: the name its chip would have and the start of its visible text
 * (`heading "Your recipes"`). Its source is on the chip's hover card.
 */
export function pickLabel(element: Element): string {
  const observation = installedPageObservation();
  const name =
    observation === undefined
      ? elementWord(element)
      : pickName(observation, element, observation.resolve(element));
  // One character more than the cut needs: the text read may end in a space, which trim drops.
  const text = visibleText(element, HOVER_TEXT_LIMIT + 1).trim();
  if (text === "") return name;
  return `${name} "${text.length > HOVER_TEXT_LIMIT ? `${text.slice(0, HOVER_TEXT_LIMIT).trimEnd()}…` : text}"`;
}

// ---------------------------------------------------------------------------------------------
// Picks

/**
 * Whether `element` can be picked: inside the running application, or registered portal content
 * outside it whose source the application renders (the project, or a program mounted in
 * the application). Helm, its tools, chat roots (`[data-chat]`), other runtime roots and what any of
 * these portals to the body never, nor host structure no program rendered (the document host's mount, a Frames boundary), as page capture rules.
 */
export function pickableElement(
  document: Document,
  applicationAccess: boolean,
  element: Element,
  resolved?: ObservationResolutionV1,
): boolean {
  const mount = application(document, applicationAccess);
  const observation = installedPageObservation();
  if (mount === null || observation === undefined || inPageCaptureExcludedRoot(element))
    return false;
  const resolve = (): ObservationResolutionV1 => (resolved ??= observation.resolve(element));
  if (element.matches(PAGE_CAPTURE_HOST_STRUCTURE)) {
    const host = resolve();
    if (host.kind === "unavailable" && host.reason === "unregistered-node") return false;
  }
  if (mount.contains(element)) return true;
  const resolution = resolve();
  if (resolution.kind === "unavailable") return false;
  const { basis } = resolution.occurrence;
  if (basis.kind === "project") return true;
  const container = observation.programMount(basis)?.container;
  return container !== undefined && mount.contains(container);
}

/** The share of the application's visible width and height an element must cover to be its frame. */
const FRAME_COVER = 0.9;

/**
 * Whether the element pickers may take `element`: a pickable element that is not the
 * application's frame. A frame (`<main>`, an app shell, a page wrapper, whatever its tag) covers
 * at least 90 % of the application's visible width and height; picking it names the whole page,
 * which the chat's page context already carries, and its highlight boxes the page. Drop targets
 * keep `pickableElement` alone: a drop into `<main>` is a real move.
 */
export function pickerSelectable(document: Document, element: Element): boolean {
  if (!pickableElement(document, true, element)) return false;
  const mount = application(document, true);
  const view = document.defaultView;
  if (mount === null || view === null) return true;
  // The application's visible area: its box within the window.
  const app = mount.getBoundingClientRect();
  const left = Math.max(app.left, 0);
  const top = Math.max(app.top, 0);
  const width = Math.min(app.right, view.innerWidth) - left;
  const height = Math.min(app.bottom, view.innerHeight) - top;
  if (!(width > 0 && height > 0)) return true;
  const box = element.getBoundingClientRect();
  const covered = (from: number, to: number, start: number, size: number): number =>
    Math.min(to, start + size) - Math.max(from, start);
  return !(
    covered(box.left, box.right, left, width) >= FRAME_COVER * width &&
    covered(box.top, box.bottom, top, height) >= FRAME_COVER * height
  );
}

/** Picked nodes of this page lifetime, by attachment (page-global: the embedded and standalone bundles share a page). */
const LIVE_PICKS = Symbol.for("karst.chat.live-picks.v1");
interface LivePick {
  readonly node: Element;
  readonly key: string;
  readonly bases: readonly string[];
}
function livePicks(): WeakMap<ChatElementPick, LivePick> {
  const holder = globalThis as { [LIVE_PICKS]?: WeakMap<ChatElementPick, LivePick> };
  return (holder[LIVE_PICKS] ??= new WeakMap());
}

/** Every basis a resolution names. */
function resolutionBases(resolution: ObservationResolutionV1): readonly string[] {
  if (resolution.kind === "unavailable") return [];
  return [resolution.occurrence, ...resolution.uses.links].map((occurrence) =>
    observationBasisKeyV1(occurrence.basis),
  );
}

/** A resolution's source identity: occurrence(s), basis and use path; the runtime instance is not part of it. */
function resolutionKey(resolution: ObservationResolutionV1): string {
  if (resolution.kind === "unavailable") return `u\0${resolution.reason}`;
  const path = `${resolution.uses.links.map(occurrenceKey).join("\u0001")}\0${resolution.uses.end ?? ""}`;
  return `e\0${occurrenceKey(resolution.occurrence)}\0${path}`;
}

/**
 * Whether two picks say the same to the agent: the same release, source, tag, visible text and
 * part. It stands in for the node where a pick has none on the page (read back from storage, or its
 * popover closed); two shown elements are told apart by their nodes.
 */
export const sameElementPick = (left: ChatElementPick, right: ChatElementPick): boolean =>
  left.versionId === right.versionId &&
  left.description === right.description &&
  left.selection.text === right.selection.text &&
  left.selection.part === right.selection.part &&
  resolutionKey(left.selection.resolution) === resolutionKey(right.selection.resolution);

/** Resolve a picked element now; null when it cannot be picked or is not visible. */
export function captureElementContext(
  document: Document,
  url: URL,
  applicationAccess: boolean,
  element: Element,
): ChatElementPick | null {
  const mount = application(document, applicationAccess);
  const observation = installedPageObservation();
  if (mount === null || observation === undefined) return null;
  // Resolved once: the evidence, the labels and the stale check all read this resolution.
  const resolution = observation.resolve(element);
  if (!pickableElement(document, applicationAccess, element, resolution)) return null;
  for (let current: Element | null = element; current !== null; current = current.parentElement) {
    if (!visible(current)) return null;
  }
  const description = [
    element.tagName.toLowerCase(),
    visibleText(element).replace(/\s+/g, " ").trim(),
  ]
    .filter(Boolean)
    .join(": ");
  const links = describePageLinksV1(observation, resolution);
  const attachment: ChatElementPick = Object.freeze({
    kind: "element",
    route: `${url.pathname}${url.search}${url.hash}`,
    versionId: mount.getAttribute(PROJECT_VERSION_ATTRIBUTE)!,
    description: description.slice(0, PICK_TEXT_LIMIT),
    truncated: description.length > PICK_TEXT_LIMIT,
    label: pickName(observation, element, resolution),
    selection: resolvePagePickV1(observation, element, resolution),
    links: labelLinks(links),
  });
  livePicks().set(attachment, {
    node: element,
    key: resolutionKey(resolution),
    bases: resolutionBases(resolution),
  });
  return attachment;
}

/** The chat's write basis from the conversation catalogue: a program's chat writes that program. */
export function chatWriteBasis(
  list: HelmSessionListV1,
  conversationId: string | null,
): ChatWriteBasisV1 {
  const owner =
    conversationId === null
      ? undefined
      : list.sessions.find((row) => row.id === conversationId)?.owner;
  return owner?.kind === "program"
    ? { kind: "program", programId: owner.programId }
    : { kind: "project" };
}

/** Whether a link is in the chat's write basis; undefined when the page does not know its program. */
function inBasis(owner: PageLinkOwnerV1, write: ChatWriteBasisV1): boolean | undefined {
  if (write.kind === "project") return owner.kind === "project";
  if (owner.kind === "project") return false;
  return owner.programId === null ? undefined : owner.programId === write.programId;
}

/**
 * The pick's owner notice when no link of it is in the chat's write basis: the host refuses such a
 * message with KST_PAGE_SELECTION_OUTSIDE_CHAT, and this is that message, shown before Send. Null otherwise, or when the
 * page cannot tell.
 */
export function pickOwnerNotice(
  attachment: ChatElementPick,
  write: ChatWriteBasisV1 | undefined,
): string | null {
  if (write === undefined || attachment.links.length === 0) return null;
  const links = attachment.links;
  if (links.some((link) => inBasis(link.owner, write) !== false)) return null;
  const owner = links[0]!.owner;
  if (owner.kind === "program" && owner.programId === null) {
    return "The selected element belongs to a program, not the project; edit it from that program's chat.";
  }
  return pageObservationDiagnosticV1({
    code: "KST_PAGE_SELECTION_OUTSIDE_CHAT",
    params:
      owner.kind === "project"
        ? { owner: "project" }
        : { owner: "program", programId: owner.programId! },
  }).message;
}

/**
 * A pick's state on this page now. `live`: its node is rendered and resolves to the source it was
 * picked with (highlighted). `not-rendered`: its node is gone (a closed popover or branch) while
 * every basis it names still runs; its source is still current and it is sent as is. `stale`: the
 * node now resolves to other source, or a basis it names no longer runs (a successor, a closed
 * program); it is selected again, never moved to a lookalike. `detached`: picked in an earlier page
 * lifetime; the host validates its source at Send.
 */
export type ChatPickState =
  | { readonly kind: "live"; readonly node: Element }
  | { readonly kind: "not-rendered" }
  | { readonly kind: "stale" }
  | { readonly kind: "detached" }
  /** A node, file or catalog pick: it names no page element, so it has no page state. */
  | { readonly kind: "node" };

export function pickState(
  observation: PageObservationRuntime | undefined,
  attachment: ChatElementPick,
): ChatPickState {
  const live = livePicks().get(attachment);
  if (live === undefined || observation === undefined) return { kind: "detached" };
  if (live.node.isConnected) {
    // A pick without source names no source that could change; it is shown while rendered.
    if (attachment.links.length === 0 || resolutionKey(observation.resolve(live.node)) === live.key)
      return { kind: "live", node: live.node };
    return { kind: "stale" };
  }
  const running = new Set(observation.bases().map(observationBasisKeyV1));
  return live.bases.every((basis) => running.has(basis))
    ? { kind: "not-rendered" }
    : { kind: "stale" };
}

/** The KST_PAGE_SELECTION_STALE message for stale picks at their (zero-based) positions. */
export function stalePicksNotice(positions: readonly number[]): string {
  return pageObservationDiagnosticV1({
    code: "KST_PAGE_SELECTION_STALE",
    params: { selections: positions },
  }).message;
}

/** `capturePageContext`'s `unavailable` reason for a document that shows no running application. */
export const NO_RUNNING_APPLICATION_REASON = "no project application is running";

/**
 * Capture this document's page for one submitted message: automatic context when `automatic`,
 * and every explicit pick as captured. Called once per send, retries included. `targets` is an
 * app request's observation: the snapshot also lists the page's targets, and `handles` maps each
 * to its element. A send leaves it out.
 */
export function capturePageContext(
  document: Document,
  applicationAccess: boolean,
  picks: readonly ChatElementPick[],
  automatic: boolean,
  targets = false,
): ChatPageCapture {
  if (!applicationAccess || (!automatic && picks.length === 0)) return { kind: "none" };
  const root = application(document, applicationAccess);
  const observation = installedPageObservation();
  if (root === null || observation === undefined)
    return { kind: "unavailable", reason: NO_RUNNING_APPLICATION_REASON };
  try {
    const { snapshot, handles } = capturePageContextV1({
      observation,
      root,
      automatic,
      selections: picks.map((pick) => pick.selection),
      targets,
    });
    return handles === undefined ? { kind: "page", snapshot } : { kind: "page", snapshot, handles };
  } catch (error) {
    return { kind: "unavailable", reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * What the composer shows of a pick: its badge reads `tag` and `text`; its hover card adds where its
 * source is (its element link) and the route it was picked on.
 */
export interface ChatPickSummary {
  readonly tag: string;
  readonly text: string;
  readonly location: string;
  readonly route: string;
}

export function pickSummary(attachment: ChatElementPick): ChatPickSummary {
  // `description` is the tag, then `: ` and the visible text when there is any.
  const split = attachment.description.indexOf(": ");
  const resolution = attachment.selection.resolution;
  return {
    tag: split < 0 ? attachment.description : attachment.description.slice(0, split),
    text:
      split < 0
        ? ""
        : `${attachment.description.slice(split + 2)}${attachment.truncated ? "…" : ""}`,
    location:
      attachment.links[0]?.label ??
      (resolution.kind === "unavailable"
        ? `Source unavailable (${resolution.reason})`
        : "Source unavailable"),
    route: attachment.route,
  };
}
