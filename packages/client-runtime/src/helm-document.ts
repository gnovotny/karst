// What the shell and Helm share about the page, importable without loading the panel.

/**
 * Set on `<html>` by the generated root's first render, while the panel it will portal is still
 * loading. It tells the shell one is coming, so the shell mounts no standalone panel.
 */
export const HELM_EMBEDDED_ATTRIBUTE = "data-helm-embedded";

/**
 * Helm, its dock's host (`[data-helm-dock]`), what Helm portals to the body (each overlay,
 * `[data-helm-overlay]`, and its toast list, `[data-helm-toasts]`), the element picker's overlay,
 * other runtime roots and every `karst/chat` root: each chat (`[data-chat]`), the question host an
 * opened conversation appends to the body (`[data-conversation-questions]`) and a handoff ghost
 * (`[data-chat-handoff]`). Also the document shell's agent frame (`[data-agent-frame]`,
 * browser-shell `project-page-port.ts`): its label, Stop and step highlights are not the app. And
 * the page's notice (`[data-project-diagnostic]`, browser-shell `project-notice.ts`): Karst's
 * card over the app's top right, which the person dismisses.
 * A capture never walks them (`page-capture.ts`): a chat is not the page it sends. An error a
 * listener on one of them throws is not the app's (browser-shell `project-page-events.ts`).
 */
export const PAGE_CAPTURE_EXCLUDED_ROOTS =
  "[data-helm-shell], [data-helm-pane], [data-helm], [data-helm-dock], [data-helm-overlay], " +
  "[data-helm-toasts], [data-helm-element-picker], [data-chat], [data-conversation-questions], " +
  "[data-chat-handoff], [data-agent-frame], [data-project-diagnostic]";

/**
 * The running element picker's hover overlay (`data-helm-element-picker="hover"`, `karst/chat`
 * `element-picker.ts`): present from the picker's start to its stop, one per running picker. The
 * picker blocks the page's presses while it runs, so an act's run does not count them; keys
 * reach the app and do.
 */
export const ELEMENT_PICKER_HOVER_ROLE = "hover";
export const ELEMENT_PICKER_RUNNING = `[data-helm-element-picker="${ELEMENT_PICKER_HOVER_ROLE}"]`;

/** The dock's host, a body child the shell writes after the Helm aside unless Helm is withheld. */
export const HELM_DOCK_ATTRIBUTE = "data-helm-dock";
/**
 * Set on the dock's host when the served release is an untouched empty starter: the dock starts
 * centred over the empty page before the release runs and its own check answers.
 */
export const HELM_DOCK_EMPTY_PAGE_ATTRIBUTE = "data-helm-dock-empty-page";
/**
 * Set on Helm's aside when the service sees no model credential source: Helm shows its login step
 * before the launch reply, which decides, lands.
 */
export const HELM_LOGIN_REQUIRED_ATTRIBUTE = "data-helm-login-required";
/**
 * Set on `<html>` while a dock shows. The shell stylesheet then hides the agent frame's tab, the
 * follow bar and the overlay panel's bar: the dock carries their words and buttons.
 */
export const HELM_DOCK_SHOWN_ATTRIBUTE = "data-helm-dock-shown";
/**
 * Set on `<html>` by the shell from its start until the first Helm panel (standalone or embedded)
 * or its failure notice is in the panel element. The chrome shows no launcher meanwhile: the
 * panel's dock usually takes its place.
 */
export const HELM_PANEL_PENDING_ATTRIBUTE = "data-helm-panel-pending";

/**
 * Set on `<html>` while a dock or the closed Studio's hills (the launcher, karstbox's GitHub link)
 * stand above the agent frame's layer, the agent overlay showing: Helm's popovers and side panel
 * rise above them (`gen-ui-style.mts`) and the closed Studio pane above the frame (the shell
 * stylesheet), so the frame's edge goes under each hill, whose own outline joins it.
 */
export const HELM_RAISED_ATTRIBUTE = "data-helm-raised";

// Both Helm bundles (embedded and standalone) may hold a mark: the document's slot counts them.
type MarkHolder = Document & Partial<Record<symbol, number>>;

/** Holds `attribute` on `<html>` until the returned release runs (idempotent), counted in `slot`. */
function holdMark(document: Document, attribute: string, slot: symbol): () => void {
  const holder = document as MarkHolder;
  holder[slot] = (holder[slot] ?? 0) + 1;
  document.documentElement.setAttribute(attribute, "");
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const left = (holder[slot] ?? 1) - 1;
    holder[slot] = left;
    if (left === 0) document.documentElement.removeAttribute(attribute);
  };
}

const DOCK_SHOWN_HOLDS = Symbol.for("karst.helm.dock-shown/v1");
const RAISED_HOLDS = Symbol.for("karst.helm.raised/v1");

/**
 * Holds `HELM_DOCK_SHOWN_ATTRIBUTE` on `<html>` until the returned release runs (idempotent). The
 * mark stays while any holder holds, so one dock unmounting never clears another's.
 */
export function holdHelmDockShown(document: Document): () => void {
  return holdMark(document, HELM_DOCK_SHOWN_ATTRIBUTE, DOCK_SHOWN_HOLDS);
}

/** Holds `HELM_RAISED_ATTRIBUTE` on `<html>` as `holdHelmDockShown` holds its mark. */
export function holdHelmRaised(document: Document): () => void {
  return holdMark(document, HELM_RAISED_ATTRIBUTE, RAISED_HOLDS);
}

/**
 * Dispatched on the document with the latest `AgentOverlayDetail` whenever a part of it changes.
 * Dispatch is synchronous, so a publish made inside a listener runs before later listeners see the
 * earlier event: a listener reads `readAgentOverlay(document)`, not `event.detail`.
 */
export const AGENT_OVERLAY_EVENT = "karst:agent-overlay";

/** What the agent frame's tab, the follow bar or the overlay panel's bar shows, and their buttons. */
export interface AgentOverlayDetail {
  /** The frame's intent and its Stop; null while no frame shows or from its fade's start. */
  readonly frame: { readonly intent: string; readonly stop: () => void } | null;
  /**
   * The follower's bar (its text and title, and Stay here), or the overlay panel's bar while the
   * panel is open, which alone carries Show page; null while neither shows.
   */
  readonly follow: {
    readonly text: string;
    readonly title: string;
    readonly stay: () => void;
    readonly showPage?: () => void;
  } | null;
}

// The shell and Helm are separate bundles: the document's symbol slot, not a module copy, holds it.
const AGENT_OVERLAY = Symbol.for("karst.agent-overlay/v1");
const NO_AGENT_OVERLAY: AgentOverlayDetail = Object.freeze({ frame: null, follow: null });
type OverlayHolder = Document & { [AGENT_OVERLAY]?: AgentOverlayDetail };

/** The latest detail, so a dock that mounts later reads it at once. */
export function readAgentOverlay(document: Document): AgentOverlayDetail {
  return (document as OverlayHolder)[AGENT_OVERLAY] ?? NO_AGENT_OVERLAY;
}

/** Replaces one part of the latest detail (the frame's or the follower's), keeps it and dispatches it. */
export function publishAgentOverlay(
  document: Document,
  part: { frame: AgentOverlayDetail["frame"] } | { follow: AgentOverlayDetail["follow"] },
): void {
  const detail = Object.freeze({ ...readAgentOverlay(document), ...part });
  (document as OverlayHolder)[AGENT_OVERLAY] = detail;
  document.dispatchEvent(new CustomEvent(AGENT_OVERLAY_EVENT, { detail }));
}

/**
 * Dispatched on the document whenever the start hold the shell read changes; a listener reads
 * `readHeldStart(document)`.
 */
export const HELD_START_EVENT = "karst:held-start";

/** One row of the page's boot hold: its diagnostic, then the rows beneath it. */
export interface HeldStartRowDetail {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
}

const HELD_START = Symbol.for("karst.held-start/v1");
type HeldStartHolder = Document & { [HELD_START]?: readonly HeldStartRowDetail[] | null };

/** The rows of the boot hold the page shows now, null while it shows none. */
export function readHeldStart(document: Document): readonly HeldStartRowDetail[] | null {
  return (document as HeldStartHolder)[HELD_START] ?? null;
}

/**
 * The shell's boot hold changed (`null`: none); kept for a Helm that mounts later and dispatched
 * as an event of the document's own window.
 */
export function publishHeldStart(
  document: Document,
  rows: readonly HeldStartRowDetail[] | null,
): void {
  (document as HeldStartHolder)[HELD_START] = rows === null ? null : Object.freeze([...rows]);
  const view = document.defaultView as { readonly CustomEvent?: typeof CustomEvent } | null;
  document.dispatchEvent(new (view?.CustomEvent ?? CustomEvent)(HELD_START_EVENT));
}

export const HELM_LAYOUT_STORAGE_KEYS = Object.freeze({
  open: "karst.helm.open",
  width: "karst.helm.width",
  mode: "karst.helm.mode",
} as const);

export const HELM_PANEL_WIDTH = Object.freeze({ min: 280, default: 520, max: 960, step: 16 });
/** The application pane's minimum beside pinned Helm. */
export const HELM_APPLICATION_MIN_WIDTH = 320;
const HELM_PINNED_MIN_VIEWPORT = 1024;

export type HelmMode = "pinned" | "overlay";

export interface StoredHelmLayout {
  readonly open: boolean;
  readonly mode: HelmMode;
  /** Clamped to the panel's limits; the viewport limits only what shows. */
  readonly width: number;
}

/** The layout tab storage holds; anything missing or malformed reads as the default: closed. */
export function readStoredHelmLayout(read: (key: string) => string | null): StoredHelmLayout {
  const width = Number(read(HELM_LAYOUT_STORAGE_KEYS.width) ?? Number.NaN);
  return {
    open: read(HELM_LAYOUT_STORAGE_KEYS.open) === "true",
    mode: read(HELM_LAYOUT_STORAGE_KEYS.mode) === "overlay" ? "overlay" : "pinned",
    width: Number.isFinite(width)
      ? Math.max(HELM_PANEL_WIDTH.min, Math.min(width, HELM_PANEL_WIDTH.max))
      : HELM_PANEL_WIDTH.default,
  };
}

export function helmPinsAt(viewport: number): boolean {
  return viewport >= HELM_PINNED_MIN_VIEWPORT;
}

export function helmEffectiveMode(mode: HelmMode, viewport: number): HelmMode {
  return helmPinsAt(viewport) ? mode : "overlay";
}

export function helmPinnedWidth(width: number, viewport: number): number {
  return Math.min(width, Math.max(HELM_PANEL_WIDTH.min, viewport - HELM_APPLICATION_MIN_WIDTH));
}

/** Helm's width on screen in an effective mode. */
export function helmShownWidth(width: number, effectiveMode: HelmMode, viewport: number): number {
  return effectiveMode === "pinned" ? helmPinnedWidth(width, viewport) : Math.min(width, viewport);
}
