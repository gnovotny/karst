// The dock (dock design, tabbed dock design T1-T24): a tab on the bottom edge that shows what the
// agent is doing and grows into a card with the log and a composer, or minimizes to its hills.
// Presentation only: every value
// comes in as a prop. The panel feeds it from its `HelmBinding` and the agent overlay
// (`dock-host.tsx`); `helm-dock.stories.tsx` drives it by hand.
//
// One sheet per tab, the selected one in front, each with a hill that is its tab, and the status
// strip in the status hill (on a phone, its own row under the hills). Under the agent overlay the
// frame colour outlines the dock. The tab and the card are one box that changes size, anchored at
// the bottom edge (§4.3), or floating at the viewport's middle over an empty page (`centred`).
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.
import type { JSX } from "@solidjs/web";
import {
  Button,
  IconButton,
  ShimmerText,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@karst/catalog";
import { ActivityGlyph, liveGlyph, type ActivityGlyphName } from "@karst/chat/activity-list";
import type { ActivityIcon, LiveLead } from "@karst/chat/activity-model";
import type { ChatCardRest, ChatCardRestReport } from "@karst/chat/card-rest";
import { createBottomFollower } from "@karst/chat/follow-bottom";
import { createEdgeFades } from "@karst/chat/scroll-fades";
import { ScrollToLatest } from "@karst/chat/scroll-to-latest";
import { RESIZE_MS, reducedMotion, resizeEase, resizeProgress, slideStart } from "./motion";
import {
  createFloatingComposer,
  FLOATING_COMPOSER_ROW_CLASS,
  observeSize,
} from "./floating-composer";
import { TranscriptScrollContext } from "@karst/chat/transcript-window";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  flush,
  For,
  Match,
  onSettled,
  Show,
  Switch,
  untrack,
} from "solid-js";

import {
  DOCK_FLOAT_CORNER,
  DOCK_SHEETS_SKIRT,
  DOCK_SHEETS_TOP,
  DOCK_STRIP_HEIGHT,
  DOCK_STRIP_HEIGHT_EXPANDED,
  dockLayout,
  dockPathData,
  dockCoveredHeight,
  dockRestHeight,
  dockSheets,
  dockSheetsCardHeight,
  dockSheetsCardWidth,
  dockSheetsColumnsCardWidth,
  dockSheetsComposerWidth,
  dockSheetsMinimizedHeight,
  dockSheetsTabHeight,
  dockSheetsTabWidth,
  dockStatusInHill,
  type DockCardHeight,
  FRAME,
  FRAME_GLOW,
  FRAME_OUTLINE,
} from "./dock-outline";
import { OPEN_HELM_OVERLAY } from "./activity-panel-model";
import {
  DOCK_APP_MOUNT,
  dockCollapsesOnInput,
  dockComposerRest,
  dockExpandFocus,
  dockFrontTab,
  dockRestReported,
  type DockRestReporter,
  dockHomeTab,
  dockToggled,
  type DockState,
} from "./dock-model";
import { HelmIcon, type HelmIconName } from "./helm-icons";
import { createTabIntent } from "./tab-intent";
import { HELM_OVERLAY_MARKS } from "./helm-theme";

// Motion (T10), tuned in Storybook (T12): the playground's Slow motion stretches it. A tab switch
// is instant: the sheets do not move, only their paint order changes.
/** Expand, collapse and minimize (§4.3): the box resizes in place. */

// The open dock's height, the whole box, the same on every tab: each panel scrolls inside it, and
// content never resizes it (HUMAN 2026-11-26).
/** On the desktop: 50% of the viewport's height, at most 480 px. */
const DOCK_CARD_HEIGHT: DockCardHeight = { viewport: 0.5, max: 480 };
/** On a phone (narrow): 65% of the viewport's height. */
const DOCK_PHONE_CARD_HEIGHT: DockCardHeight = { viewport: 0.65, max: Infinity };

/** The Chat tab's id: its panel is the dock's log and composer, and its hill carries the question dot (T11). */
export const DOCK_CHAT_TAB = "chat";
/** The Connect tab's id (R1): the provider setup, while no provider runs turns. */
export const DOCK_CONNECT_TAB = "connect";
/** The Quick settings tab's id (T4). */
export const DOCK_SETTINGS_TAB = "settings";

/** A tab of the tabbed dock: its hill's label and icon, and its panel. */
export interface HelmDockTab {
  readonly id: string;
  /** The hill's accessible name. */
  readonly label: string;
  readonly icon: HelmIconName;
  /** The panel in the card; the Chat tab's is the dock's `log` and `composer`. */
  readonly panel?: () => JSX.Element;
  /** The panel holds its own `DockPanelScroller`, so a header of its own stays above the scroll. */
  readonly ownScroller?: boolean;
  /**
   * Controls at the strip's start, before the line, while the card is open with this tab in front
   * (Quick settings' sub-tabs).
   */
  readonly strip?: () => JSX.Element;
  /**
   * The tab's collapsed form, where the folded composer goes, while the dock is collapsed with this
   * tab as its home (no Chat tab; `dockHomeTab`): Connect's summary (R7).
   */
  readonly collapsed?: () => JSX.Element;
}

/** The tabbed dock's composer fold: one composer, folded to one line while the dock is collapsed. */
export interface DockComposerFold {
  /** The dock is collapsed with Chat in front: the composer shows one line, under the strip. */
  readonly folded: () => boolean;
  /** Asks for the card, which unfolds the composer in place (a second line, say); focus stays. */
  readonly expand: () => void;
  /** Helm is open on Chat (`studioShowsChat`), so a change of the shared draft does not unfold. */
  readonly studioShowsChat?: () => boolean;
  /** The dock floats (`centred`): the composer has its bottom corners, off the screen edge. */
  readonly floating?: () => boolean;
  /**
   * The open card's resting state in the columns layout (`HelmDockProps.chatLayout`), for every
   * occupant of the composer's place: the composer card (`ChatCardComposer`'s `rest`), a replay's
   * bar and the pointer to Connect, each through `createCardRest`.
   */
  readonly rest?: ChatCardRest;
}

/** What the dock hands the collapsed pane's turn card (`HelmDockProps.turnCard`). */
export interface DockCardPane {
  /**
   * Steer or Reply: asks the host for the composer (`onCompose`) and, once the pane is the
   * composer again, focuses its input.
   */
  readonly compose: () => void;
  /**
   * Opens the card, whose log ends at the turn's answer; in the columns layout the focused
   * column, which the host moves to the turn, takes the focus.
   */
  readonly expand: () => void;
}

/** Chat and Quick settings (T4), when the host passes no tabs. */
const DEFAULT_TABS: readonly HelmDockTab[] = [
  { id: DOCK_CHAT_TAB, label: "Chat", icon: "message-square" },
  { id: DOCK_SETTINGS_TAB, label: "Quick settings", icon: "sliders-horizontal" },
];

/**
 * The tab's state mark (§4.1): a turn's `ActivityIcon` (a live turn's step icon, the live dot for
 * the frame's intent), the follow bar's arrow, the loading spinner, Idle's dashed circle, no
 * provider's plug, a replay's play circle before its first turn, or none. Idle and disconnected
 * lines are muted.
 */
type DockMark = ActivityIcon | "follow" | "loading" | "idle" | "disconnected" | "replay" | null;

/**
 * An action a state offers: the frame's or the turn's Stop, the follow bar's Stay here, the
 * overlay panel's Show page, a failed turn's Sign in (a refused login, T5) and Retry.
 */
export type DockAction =
  | "stop"
  | "stay"
  | "show-page"
  | "sign-in"
  | "karst-keys"
  | "retry"
  | "continue";

/** The tab's one line (§4.1, the state table), as `dockLine` (`dock-model.ts`) returns it. */
export interface DockLine {
  readonly mark: DockMark;
  /** A live turn's step, drawn as its icon in place of the live dot. */
  readonly step?: LiveLead;
  /** The line: the intent, the follow text, "Needs your answer", the live step, a title. */
  readonly text: string;
  /** Shown after the text, muted: a question's first line. */
  readonly detail?: string | null;
  /** The text is a live step: `ShimmerText`. */
  readonly live?: boolean;
  /** At most two, in order: Show page and Stay here, or Sign in and Retry. */
  readonly actions?: readonly DockAction[];
  /** Queued messages: "+2 queued". */
  readonly queued?: number;
}

export interface HelmDockProps {
  readonly line: DockLine;
  /** The agent overlay is active (a frame or the follow bar): the frame colour outlines the dock (R12, R18). */
  readonly framed: boolean;
  /** Expanded (the card), collapsed (the folded composer) or minimized (the hills and the strip). */
  readonly state: DockState;
  /** Expand, Collapse, Minimize, Escape and a click on the tab ask for a change; the host decides. */
  readonly onStateChange: (state: DockState) => void;
  readonly onOpenStudio: () => void;
  readonly onAction?: (action: DockAction) => void;
  /** The conversation's name, read only (§4.2). */
  readonly title: string;
  /** The card's log content: the transcript and its questions. Mounted on the first expand. */
  readonly log: JSX.Element;
  /**
   * The card's composer, under its log; `onSent` follows the log again. The dock mounts it once:
   * folded to one line on the collapsed Chat tab (`fold`), it unfolds in place when the card opens.
   */
  readonly composer: (onSent: () => void, fold: DockComposerFold) => JSX.Element;
  /**
   * No provider is signed in and no replay plays: the pointer to Connect holds the composer's place,
   * so the collapsed Chat sheet keeps the dock's surface instead of the composer's fill.
   */
  readonly loginRequired?: boolean;
  /**
   * The collapsed Chat pane is the last turn's card (`dockPaneRole`, `DockTurnCard`): it shows in
   * place of the folded composer's field (or a replay's bar, `[data-helm-replay]`), which hides
   * and takes no focus, and Chat's sheet takes the card's fill. The rows above the field (ideas, notices, send records) still show. The host
   * passes it only while the pane's role is the card; a dock that is not collapsed, or whose
   * login is required, shows none.
   */
  readonly turnCard?: ((pane: DockCardPane) => JSX.Element) | undefined;
  /**
   * The person asks for the composer while the card shows: the card's Steer or Reply, or a typed
   * character, which lands in the composer's input. The host makes the pane the composer again.
   */
  readonly onCompose?: () => void;
  /** The folded pane is the composer because the person asked for it (`onCompose`). */
  readonly composing?: boolean;
  /**
   * While `composing`: the person left the folded composer. The focus moved out of it, or a press
   * landed outside it; Helm's own overlays (the composer's menus) count as inside.
   */
  readonly onComposeEnd?: () => void;
  /** The log's turn count: for the scroll-to-latest pill, and under "columns" the card's width. */
  readonly turnCount?: number;
  /**
   * How the open Chat sheet lays out `log`. "log" (the default): one scroller that follows the
   * latest turn, with the pill. "columns" (Settings' "Dock chat: Horizontal"): `log` fills the
   * sheet and scrolls itself (`DockTurnColumns`), the card is as wide as `turnCount` turns want
   * (`dockSheetsColumnsCardWidth`), and the composer at the bottom centre (or a replay's bar, or
   * the pointer to Connect, in its place) rests 380 px wide with only its first row above the
   * sheet's bottom edge, its action button in that row, and rises to the collapsed composer's
   * width (`dockSheetsComposerWidth` of `tabWidth`; 672 px without one) under the pointer or with
   * the focus. While `turnCount` is 0, `log` is the transcript's empty state and the composer does
   * not rest: it stays open at that width.
   */
  readonly chatLayout?: "log" | "columns";
  /** Below 640 px of available width (R27): a full-width tab and a bottom sheet. The host decides. */
  readonly narrow?: boolean;
  /** The dock's tabs, two or three, left to right (T3); Chat and Quick settings by default. */
  readonly tabs?: readonly HelmDockTab[];
  /**
   * The selected tab's id, whose sheet is in front while the card is open (`dockFrontTab`); the
   * home tab (`dockHomeTab`: Chat, else the first) when unset or not among `tabs`. Collapsed or
   * minimized, the home tab is in front, and the dock selects it (`onSelect`).
   */
  readonly selected?: string;
  /** A hill or an arrow key asks for another tab; the host decides. */
  readonly onSelect?: (id: string) => void;
  /** The collapsed body's width; `dockSheetsTabWidth` of the available width by default. */
  readonly tabWidth?: number;
  /**
   * The card's body width; by default `dockSheetsCardWidth` of the available width (R26), or under
   * "columns" `dockSheetsColumnsCardWidth`.
   */
  readonly cardWidth?: number;
  /**
   * The box floats at the viewport's middle, open or collapsed, with two rounded bottom
   * corners: the page is empty. Ignored on a phone (`narrow`) and while minimized, and
   * Minimize hides while it floats.
   */
  readonly centred?: boolean;
  /** A change of `centred` glides; false moves the box at once (the page load's first answer). */
  readonly centredGlides?: boolean;
  /** The height the box is going to, once per change and not per frame of the glide. */
  readonly onHeight?: (height: number) => void;
  /** The height the dock covers at the bottom edge (`dockCoveredHeight`), once per change. */
  readonly onCoveredHeight?: (height: number) => void;
  /** The height the dock rests at on the bottom edge (`dockRestHeight`), once per change. */
  readonly onRestHeight?: (height: number) => void;
  /** Storybook's slow motion (T12): every resize takes this many times as long. */
  readonly motionScale?: number;
}

const ACTION_LABELS: Readonly<Record<DockAction, string>> = {
  stop: "Stop",
  stay: "Stay here",
  "show-page": "Show page",
  "sign-in": "Sign in",
  "karst-keys": "Karst keys",
  retry: "Retry",
  continue: "Continue",
};

interface Size {
  readonly w: number;
  readonly h: number;
  readonly p: number;
  /** 1 floating at the viewport's middle, 0 on the screen edge. */
  readonly c: number;
}
interface Want {
  readonly expanded: boolean;
  readonly minimized: boolean;
  readonly narrow: boolean;
  readonly tabWidth: number | undefined;
  readonly cardWidth: number | undefined;
  /** The open columns layout's turn count, which sets the card's width; else null. */
  readonly columns: number | null;
  readonly tabCount: 2 | 3;
  /** The tabs' ids, left to right: a sheet's index names its tab's layers. */
  readonly ids: readonly string[];
  readonly front: number;
  readonly centred: boolean;
  readonly motionScale: number;
}

/** How far the strip keeps from the status hill's foot and from the wall: the slopes at a button's top. */
const STATUS_INSET_LEFT = 56;
const STATUS_INSET_RIGHT = 18;

/** The strip sits in the status hill (`dockStatusInHill`). */
const inHill = (want: Want): boolean => dockStatusInHill(want.narrow);

/** A floating box's room under the composer: its margin to the sheet's walls. */
const FLOAT_BOTTOM_MARGIN = 10;
/** On the card's body: that room as it glides, which the composer row pads below it. */
const FLOAT_MARGIN_PROPERTY = "--host-helm-dock-float-margin";
/**
 * On the card's body: the width the open columns card settles at, inside its 1 px insets
 * (`DockTurnColumns` lays out at it). Set at the glide's start and kept through a collapse, so the
 * columns do not lay out again at each frame's width while the clip reveals or hides them.
 */
const COLUMNS_WIDTH_PROPERTY = "--host-helm-dock-columns-width";

const lerp = (from: number, to: number, at: number): number => from + (to - from) * at;
/** A number rounded to two places, for a style value. */
const n = (value: number): string => String(Math.round(value * 100) / 100);

/** The dock: its tab, and the card it grows into. */
export function HelmDock(props: HelmDockProps): JSX.Element {
  const cardId = createUniqueId();
  const lineId = createUniqueId();
  const narrow = (): boolean => props.narrow === true;
  const expanded = (): boolean => props.state === "expanded";
  const minimized = (): boolean => props.state === "minimized";
  const statusInHill = (): boolean => dockStatusInHill(narrow());
  const tabs = (): readonly HelmDockTab[] => (props.tabs ?? DEFAULT_TABS).slice(0, 3);
  const ids = (): readonly string[] => tabs().map((tab) => tab.id);
  const home = (): string | undefined => dockHomeTab(ids());
  const frontId = (): string | undefined => dockFrontTab(ids(), props.selected, expanded());
  const front = (): number => Math.max(0, ids().indexOf(frontId() ?? ""));
  const selectedTab = (): HelmDockTab | undefined => tabs()[front()];
  const chatInFront = (): boolean => selectedTab()?.id === DOCK_CHAT_TAB;
  /** The collapsed pane's card, while it shows. */
  const turnCard = (): HelmDockProps["turnCard"] =>
    props.state === "collapsed" && props.loginRequired !== true ? props.turnCard : undefined;
  // A change of state is under way: the box settles, and focus moves, once it ends.
  let settling = false;
  // The card's log mounts on its first expand and stays mounted.
  const [mounted, setMounted] = createSignal(untrack(expanded), { ownedWrite: true });
  // Below 360 px of available width the dock hides (R27).
  const [tooNarrow, setTooNarrow] = createSignal(false, { ownedWrite: true });

  let box: HTMLElement | undefined;
  /** The card's body: the selected panel, the open dock's height less the hills and the strip. */
  let body: HTMLElement | undefined;
  let expandButton: HTMLElement | undefined;
  /** The status strip: on the status hill's summit, or on a phone its row under the hills. */
  let strip: HTMLElement | undefined;
  // The layers, by tab id (a tab's index moves as tabs come and go): each sheet's SVG and paths,
  // and its hill's tab and icon.
  const sheetSvgs = new Map<string, SVGSVGElement>();
  const sheetPaths = new Map<string, SVGPathElement>();
  /** Each sheet's outline in the frame colour, under every fill (`FRAME_OUTLINE`). */
  const outlinePaths = new Map<string, SVGPathElement>();
  /** The card's clip: the box below the strip, so the unfolding card grows with the box. */
  let cardClip: HTMLElement | undefined;
  const hills = new Map<string, HTMLElement>();
  const hillIcons = new Map<string, HTMLElement>();
  /** Each tab's paint layer as last written, so a resize frame skips a still sheet's style. */
  const drawnLayers = new Map<string, number>();
  /** A pointer press on a hill: whether its sheet was in front, which makes the click a toggle (T9). */
  let pressedFront: boolean | null = null;
  /** The width the dock's container offers: the phone box spans it, the card takes it less 32 px. */
  let available = 0;
  let viewportHeight = 0;
  let reduced = false;
  let want: Want = untrack(() => wanted());
  let current: Size = { w: 0, h: 0, p: 0, c: 0 };
  // The collapsed composer row's height past its own (`FOLDED_ROW_HEIGHT`): the rows above its
  // input (ideas, notices, send records) grow the collapsed box.
  let foldedGrowth = 0;
  let from: Size = current;
  /** When the resize was asked for, and the time its frames count from (`slideStart`), unset until its first. */
  let asked = 0;
  let started: number | undefined = 0;
  let frame = 0;
  /** The goal height `onHeight` last had. */
  let toldHeight: number | undefined;
  /** The columns' width last written (`COLUMNS_WIDTH_PROPERTY`). */
  let columnsWidth: number | undefined;
  /** The covered height `onCoveredHeight` last had. */
  let toldCovered: number | undefined;
  /** The rest height `onRestHeight` last had. */
  let toldRest: number | undefined;
  // Focus moves after the box settles: to the composer on a person's expand, to Expand on a
  // collapse or minimize, to the focused column on the pane card's open (`expandToTurn`).
  let pendingFocus: "composer" | "tab" | "turn" | null = null;

  function wanted(): Want {
    return {
      expanded: expanded(),
      minimized: minimized(),
      narrow: narrow(),
      tabWidth: props.tabWidth,
      cardWidth: props.cardWidth,
      columns: props.chatLayout === "columns" && expanded() ? (props.turnCount ?? 0) : null,
      tabCount: tabs().length >= 3 ? 3 : 2,
      ids: ids(),
      front: front(),
      centred: props.centred === true && !narrow() && !minimized(),
      motionScale: props.motionScale ?? 1,
    };
  }

  /** The box the current state wants: the body's width (no skirts), height, 1 the tab or 0 the card. */
  const target = (): Size => ({
    w: want.narrow
      ? available
      : want.expanded
        ? (want.cardWidth ??
          (want.columns === null
            ? dockSheetsCardWidth(available)
            : dockSheetsColumnsCardWidth(available, want.columns)))
        : (want.tabWidth ?? dockSheetsTabWidth(available)),
    h: want.expanded
      ? cardHeight()
      : want.minimized
        ? dockSheetsMinimizedHeight(inHill(want))
        : dockSheetsTabHeight(inHill(want)) + foldedGrowth,
    p: want.expanded ? 0 : 1,
    c: want.centred ? 1 : 0,
  });

  /** The strip row's foot: under the hills, or with the strip in the status hill the top edge. */
  const stripFoot = (): number =>
    inHill(want)
      ? DOCK_SHEETS_TOP
      : DOCK_SHEETS_TOP + lerp(DOCK_STRIP_HEIGHT, DOCK_STRIP_HEIGHT_EXPANDED, 1 - current.p);

  const cardHeight = (): number =>
    dockSheetsCardHeight(viewportHeight, want.narrow ? DOCK_PHONE_CARD_HEIGHT : DOCK_CARD_HEIGHT);

  /** A frame: every sheet, its frame outline, and each hill's tab over its hill. */
  const draw = (): void => {
    if (box === undefined) return;
    const sheets = dockSheets({
      width: current.w,
      height: current.h,
      tabs: want.tabCount,
      front: want.front,
      narrow: want.narrow,
      floating: current.c,
    });
    box.style.width = want.narrow ? "100%" : `${sheets.width}px`;
    box.style.height = `${current.h}px`;
    // Floating, the box's middle at the viewport's: half the room above it, lifted from the edge.
    const lift = current.c * Math.max(0, (viewportHeight - current.h) / 2);
    box.style.transform = lift > 0 ? `translateY(${n(-lift)}px)` : "";
    if (cardClip !== undefined) {
      cardClip.style.height = `${String(Math.max(0, current.h - stripFoot()))}px`;
      // The card's bottom corners follow the sheet's floating corners.
      const corner = current.c > 0 ? `${n(current.c * DOCK_FLOAT_CORNER)}px` : "";
      cardClip.style.borderBottomLeftRadius = corner;
      cardClip.style.borderBottomRightRadius = corner;
    }
    // Open, the body fills the open box under the strip; collapsed, it is the folded composer, which
    // a minimized box's clip hides.
    // Floating, the composer keeps its side margin from the closed bottom edge too
    // (`FLOAT_MARGIN_PROPERTY`); every panel still reaches that edge.
    const openStrip = inHill(want) ? 0 : DOCK_STRIP_HEIGHT_EXPANDED;
    if (body !== undefined) {
      body.style.height = want.expanded
        ? `${String(cardHeight() - DOCK_SHEETS_TOP - openStrip)}px`
        : "";
      if (want.expanded && want.columns !== null) {
        const settled = Math.max(0, target().w - 2);
        if (settled !== columnsWidth) {
          columnsWidth = settled;
          body.style.setProperty(COLUMNS_WIDTH_PROPERTY, `${n(settled)}px`);
        }
      }
      const margin = current.c * FLOAT_BOTTOM_MARGIN;
      if (margin > 0) body.style.setProperty(FLOAT_MARGIN_PROPERTY, `${n(margin)}px`);
      else body.style.removeProperty(FLOAT_MARGIN_PROPERTY);
    }
    // In the status hill, the strip sits on its summit, inside its slopes.
    if (strip !== undefined && sheets.status !== null) {
      const hill = sheets.status;
      strip.style.left = `${n(hill.x + STATUS_INSET_LEFT)}px`;
      strip.style.top = `${n(hill.y)}px`;
      strip.style.width = `${n(Math.max(0, hill.width - STATUS_INSET_LEFT - STATUS_INSET_RIGHT))}px`;
      strip.style.height = `${n(hill.height)}px`;
    }
    sheets.sheets.forEach((sheet, layer) => {
      const id = want.ids[sheet.tab];
      if (id === undefined) return;
      const hill = hills.get(id);
      const svg = sheetSvgs.get(id);
      if (svg !== undefined && drawnLayers.get(id) !== layer) {
        drawnLayers.set(id, layer);
        // Above the frame outline's layer, 0.
        svg.style.zIndex = String(layer + 1);
      }
      const path = dockPathData(sheet.commands);
      sheetPaths.get(id)?.setAttribute("d", path);
      outlinePaths.get(id)?.setAttribute("d", path);
      const icon = hillIcons.get(id);
      if (hill === undefined || icon === undefined) return;
      hill.style.left = `${sheet.hill.x}px`;
      hill.style.top = `${sheet.hill.y}px`;
      hill.style.width = `${sheet.hill.width}px`;
      hill.style.height = `${sheet.hill.height}px`;
      icon.style.left = `${sheet.icon[0] - sheet.hill.x - 8}px`;
      icon.style.top = `${sheet.icon[1] - sheet.hill.y - 8}px`;
    });
  };

  const settle = (): void => {
    if (!settling) return;
    settling = false;
    const focus = pendingFocus;
    pendingFocus = null;
    queueMicrotask(() => {
      if (focus === "composer")
        focusAtEnd(body?.querySelector<HTMLElement>("[data-conversation-input]"));
      else if (focus === "tab") expandButton?.focus();
      else if (focus === "turn")
        body
          ?.querySelector<HTMLElement>(`[data-helm-dock-column][data-size="full"] [data-focus]`)
          ?.focus({ preventScroll: true });
    });
  };

  // One frame loop for the size change; it stops when the box is still.
  const tick = (now: number): void => {
    frame = 0;
    started ??= slideStart(asked, now);
    const at = reduced ? 1 : resizeProgress(started, now, RESIZE_MS * want.motionScale);
    const eased = resizeEase(at);
    const goal = target();
    if (goal.h !== toldHeight) {
      toldHeight = goal.h;
      props.onHeight?.(goal.h);
    }
    const edge = {
      statusInHill: inHill(want),
      minimized: want.minimized,
      centred: want.centred,
      foldedGrowth,
      card: want.expanded ? goal.h : null,
    };
    const covered = dockCoveredHeight(edge);
    if (covered !== toldCovered) {
      toldCovered = covered;
      props.onCoveredHeight?.(covered);
    }
    const rest = dockRestHeight(edge);
    if (rest !== toldRest) {
      toldRest = rest;
      props.onRestHeight?.(rest);
    }
    current = {
      w: lerp(from.w, goal.w, eased),
      h: lerp(from.h, goal.h, eased),
      p: lerp(from.p, goal.p, eased),
      c: lerp(from.c, goal.c, eased),
    };
    draw();
    if (at >= 1) settle();
    else frame = requestAnimationFrame(tick);
  };

  /** Glides from the box as it is to its goal. */
  const glide = (): void => {
    from = current;
    asked = performance.now();
    started = undefined;
  };

  const wake = (): void => {
    if (frame !== 0 || box === undefined || typeof requestAnimationFrame !== "function") return;
    frame = requestAnimationFrame(tick);
  };

  onSettled(() => {
    reduced = reducedMotion();
    // A container that resizes the phone box or the card: follow it at once.
    const host = box?.parentElement ?? undefined;
    const view = box?.ownerDocument.defaultView ?? undefined;
    const measure = (element: HTMLElement): void => {
      available = element.clientWidth;
      viewportHeight = view?.innerHeight ?? 0;
      setTooNarrow(dockLayout(available) === "hidden");
    };
    // A resize while still jumps to the new size.
    const follow = (): void => {
      if (frame === 0) {
        from = current;
        started = 0;
        wake();
      }
    };
    const stop =
      host === undefined
        ? undefined
        : observeSize(host, (element) => {
            measure(element);
            follow();
          });
    // The open box takes a share of the viewport's height.
    const viewportResized = (): void => {
      viewportHeight = view?.innerHeight ?? 0;
      follow();
    };
    view?.addEventListener("resize", viewportResized);
    if (host !== undefined) measure(host);
    current = target();
    from = current;
    draw();
    wake();
    return () => {
      stop?.();
      view?.removeEventListener("resize", viewportResized);
      if (frame !== 0) cancelAnimationFrame(frame);
      frame = 0;
    };
  });

  createEffect(
    () => wanted(),
    (next) => {
      const was = want;
      want = next;
      if (box === undefined) return;
      if (next.expanded && !untrack(mounted)) setMounted(true);
      // Out of the status hill: the strip's row places it again.
      if (inHill(was) && !inHill(next) && strip !== undefined)
        Object.assign(strip.style, { top: "", width: "", height: "", ...rowInset() });
      const changed = next.expanded !== was.expanded || next.minimized !== was.minimized;
      const resized =
        changed ||
        next.narrow !== was.narrow ||
        next.tabWidth !== was.tabWidth ||
        next.cardWidth !== was.cardWidth ||
        next.columns !== was.columns ||
        next.centred !== was.centred;
      // A centring that does not glide lands at once; the box's other changes still glide.
      if (next.centred !== was.centred && props.centredGlides === false)
        current = { ...current, c: next.centred ? 1 : 0 };
      if (resized) {
        glide();
        if (changed) settling = true;
      }
      // A switch only repaints: the new front sheet goes on top at once.
      wake();
    },
  );

  // The collapsed row's own height; the box glides to fit a taller one. A row's mount reports
  // `atOnce`: the box's first height already holds the rows it mounts with (the starter ideas).
  const FOLDED_ROW_HEIGHT = 111;
  const foldedHeight = (height: number, atOnce = false): void => {
    const growth = Math.max(0, height - FOLDED_ROW_HEIGHT);
    if (growth === foldedGrowth) return;
    foldedGrowth = growth;
    if (box === undefined || want.expanded || want.minimized) return;
    if (atOnce) {
      const h = target().h;
      current = { ...current, h };
      from = { ...from, h };
    } else glide();
    wake();
  };

  const expand = (focus: boolean): void => {
    pendingFocus = focus
      ? dockExpandFocus(props.chatLayout === "columns", props.turnCount ?? 0)
      : null;
    props.onStateChange("expanded");
  };
  /**
   * The pane card's open (`DockCardPane.expand`): the columns' focused column, which the host
   * moved to the card's turn, takes the focus once the box settles; the log keeps it where it is.
   */
  const expandToTurn = (): void => {
    pendingFocus = props.chatLayout === "columns" ? "turn" : null;
    props.onStateChange("expanded");
  };
  /** Collapses or minimizes the dock; the home tab comes in front (below). */
  const close = (state: "collapsed" | "minimized" = "collapsed"): void => {
    props.onStateChange(state);
  };
  // Collapsed or minimized, the home tab is in front and selected: the collapsed dock holds the
  // composer, or without Chat the home tab's collapsed form. A collapse selects it, and so does a
  // change of home meanwhile (Chat appearing or going), so the next expand opens on it.
  createEffect(
    () => (expanded() ? undefined : home()),
    (id) => {
      if (id !== undefined && id !== untrack(() => props.selected)) props.onSelect?.(id);
    },
  );
  const collapse = (): void => {
    pendingFocus = "tab";
    close();
  };
  const minimize = (): void => {
    pendingFocus = "tab";
    close("minimized");
  };
  /** The front hill's or the strip's click (`dockToggled`): an expand focuses as `dockExpandFocus`. */
  const toggle = (): void => {
    const next = dockToggled(props.state);
    if (next === "expanded") expand(true);
    else if (expanded()) collapse();
    else props.onStateChange(next);
  };

  // While the card is open, a person's press or key in the application collapses it; the agent's
  // driven input does not (`dockCollapsesOnInput`).
  createEffect(expanded, (open) => {
    const doc = box?.ownerDocument;
    if (!open || doc === undefined) return;
    const target: EventTarget = doc.defaultView ?? doc;
    const listen = (event: Event): void => {
      if (dockCollapsesOnInput(expanded(), doc.querySelector(DOCK_APP_MOUNT), event)) close();
    };
    target.addEventListener("pointerdown", listen, true);
    target.addEventListener("keydown", listen, true);
    return () => {
      target.removeEventListener("pointerdown", listen, true);
      target.removeEventListener("keydown", listen, true);
    };
  });

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing) return;
    // An open Helm overlay (a menu, a popover) takes Escape first.
    if (
      event.key === "Escape" &&
      expanded() &&
      box?.ownerDocument.querySelector(OPEN_HELM_OVERLAY) == null
    ) {
      event.preventDefault();
      collapse();
    }
  };

  const actionButton = (): JSX.Element => (
    <For each={props.line.actions ?? []}>
      {(action) => (
        <Button
          variant="unstyled"
          size="xs"
          data-helm-dock-action={action}
          class="h-7 shrink-0 rounded-md border border-current/35 px-2.5 text-xs font-medium hover:bg-current/10"
          onClick={() => props.onAction?.(action)}
        >
          {ACTION_LABELS[action]}
        </Button>
      )}
    </For>
  );

  /** The line; `titled` adds the conversation's name. */
  const lineText = (titled: () => boolean): JSX.Element => (
    <span id={lineId} class="flex min-w-0 flex-1 items-baseline gap-1.5 text-sm">
      <Show
        when={props.line.live === true}
        fallback={
          <span
            class={[
              "min-w-0 shrink truncate font-medium",
              quietMark(props.line.mark) ? "text-muted-foreground/70" : "",
            ]}
          >
            {props.line.text}
          </span>
        }
      >
        <ShimmerText class="min-w-0 shrink truncate font-medium">{props.line.text}</ShimmerText>
      </Show>
      <Show when={props.line.detail}>
        {(detail) => <span class="min-w-0 flex-1 truncate opacity-70">{detail()}</span>}
      </Show>
      <Show when={(props.line.queued ?? 0) > 0}>
        <span class="shrink-0 text-xs tabular-nums opacity-70">{`+${String(props.line.queued)} queued`}</span>
      </Show>
      <Show when={titled() && props.title !== ""}>
        <span class="min-w-0 flex-1 truncate opacity-60">{`· ${props.title}`}</span>
      </Show>
    </span>
  );

  /**
   * A click on a hill: the front hill toggles the card or restores a minimized dock, a hill behind
   * (just selected) expands it (T9).
   */
  const pickHill = (index: number): void => {
    const wasFront = pressedFront ?? index === front();
    pressedFront = null;
    if (wasFront) {
      if (expanded()) close();
      else props.onStateChange(dockToggled(props.state));
    } else if (!expanded()) props.onStateChange("expanded");
  };
  const skirt = (): number => (narrow() ? 0 : DOCK_SHEETS_SKIRT);
  /** The strip's inset from the box's sides: the skirt's width and a few px. */
  const rowInset = (): { readonly left: string; readonly right: string } => {
    const inset = `${String(skirt() + (narrow() ? 4 : 6))}px`;
    return { left: inset, right: inset };
  };
  const panelId = (tab: string): string => `${cardId}-${tab}`;
  // Only a person's pick selects: a tab put in front as it appears is not one (`tab-intent.ts`).
  const intent = createTabIntent();
  // Expanding from the composer keeps focus where it is, in the composer.
  const fold: DockComposerFold = {
    folded: () => !expanded(),
    floating: () => props.centred === true && !narrow(),
    // A minimized dock hides the composer, so nothing in it asks for the card.
    expand: () => {
      if (props.state === "collapsed") props.onStateChange("expanded");
    },
  };

  /**
   * The dock's content: the frame outline behind everything, a sheet per tab, the hills as the tab
   * list, the status strip, and the card with each tab's panel, which on the collapsed Chat tab
   * shows only the folded composer.
   */
  const content = (): JSX.Element => (
    <Tabs
      value={selectedTab()?.id}
      onChange={intent.onChange((id: string) => props.onSelect?.(id))}
      class="contents"
    >
      {/*
        The frame colour around the dock. Each sheet's outline is stroked twice the frame's width
        under every fill, so only its outer half shows, around the sheets' union: the front panel
        and every hill. The sheets' open bottoms leave the screen edge to the frame.
      */}
      <svg
        aria-hidden="true"
        data-helm-dock-frame=""
        class="pointer-events-none absolute inset-0 z-0 size-full overflow-visible transition-opacity duration-150 motion-reduce:transition-none"
        style={{ opacity: props.framed ? "1" : "0", filter: FRAME_GLOW }}
      >
        <For each={tabs()}>
          {(tab) => (
            <path
              ref={(element: SVGPathElement) => {
                outlinePaths.set(tab.id, element);
              }}
              fill="none"
              stroke-width={String(2 * FRAME_OUTLINE)}
              stroke-linejoin="round"
              style={{ stroke: FRAME }}
            />
          )}
        </For>
      </svg>

      {/* Each sheet, drawn by the frame loop; the selected one is painted last. */}
      <For each={tabs()}>
        {(tab) => (
          <svg
            ref={(element: SVGSVGElement) => {
              sheetSvgs.set(tab.id, element);
              drawnLayers.clear();
            }}
            aria-hidden="true"
            data-helm-dock-sheet={tab.id}
            class="pointer-events-none absolute inset-0 size-full overflow-visible drop-shadow-[0_-1px_4px_rgb(0_0_0/0.04)] dark:drop-shadow-[0_-1px_6px_rgb(0_0_0/0.25)]"
          >
            {/* Collapsed, Chat's sheet takes the composer's fill (`--chat-message-fill`), or the
              card's while the pane is a turn's card, unless the pointer to Connect holds the composer's place;
              minimized, it has no composer. */}
            <path
              ref={(element: SVGPathElement) => {
                sheetPaths.set(tab.id, element);
              }}
              stroke-width="1"
              class={
                tab.id === DOCK_CHAT_TAB &&
                props.state === "collapsed" &&
                props.loginRequired !== true
                  ? turnCard() !== undefined
                    ? "pointer-events-auto fill-card stroke-border transition-[fill] duration-150 motion-reduce:transition-none"
                    : "pointer-events-auto fill-[var(--chat-message-fill,var(--color-background))] stroke-border transition-[fill] duration-150 motion-reduce:transition-none"
                  : "pointer-events-auto fill-sidebar stroke-border transition-[fill] duration-150 motion-reduce:transition-none"
              }
            />
          </svg>
        )}
      </For>

      <TabsList
        ref={intent.ref}
        aria-label="Dock sections"
        class="pointer-events-none absolute inset-0 z-10 block w-auto rounded-none bg-transparent p-0 text-inherit shadow-none dark:bg-transparent [&>[role=presentation]]:hidden"
      >
        <For each={tabs()}>
          {(tab, index) => (
            <TabsTrigger
              ref={(element: HTMLButtonElement) => {
                hills.set(tab.id, element);
              }}
              value={tab.id}
              aria-label={tab.label}
              aria-controls={panelId(tab.id)}
              data-helm-dock-hill={tab.id}
              class="pointer-events-auto absolute block h-auto rounded-t-3xl! p-0 text-muted-foreground hover:text-sidebar-foreground data-[selected]:text-inherit data-[selected]:hover:text-inherit"
              onPointerDown={() => {
                pressedFront = index() === front();
              }}
              onClick={() => pickHill(index())}
            >
              <span
                ref={(element: HTMLElement) => {
                  hillIcons.set(tab.id, element);
                }}
                class="absolute flex size-4"
              >
                <HelmIcon name={tab.icon} class="size-4" />
                <Show
                  when={
                    tab.id === DOCK_CHAT_TAB &&
                    index() !== front() &&
                    props.line.mark === "question"
                  }
                >
                  <span
                    aria-hidden="true"
                    data-helm-dock-question=""
                    class="absolute -top-[3px] left-[13px] size-[7px] rounded-full bg-warning-foreground ring-2 ring-sidebar"
                  />
                </Show>
              </span>
            </TabsTrigger>
          )}
        </For>
      </TabsList>

      {/* The one status region, outside the card, which goes inert while collapsed. */}
      <span role="status" data-helm-dock-status="" class="sr-only">
        {statusText(props.line)}
      </span>

      {/*
        The strip (T6): the front tab's controls while open (`HelmDockTab.strip`), mark, line,
        actions, Open Studio (narrow only), Minimize (not minimized, nor
        floating) and Expand or Collapse, in every state. Open Studio looks like the tab icons: muted,
        full colour on hover; the window buttons are round ghost buttons, Collapse untinted while open.
      */}
      <div
        ref={(element: HTMLElement) => {
          strip = element;
        }}
        data-helm-dock-strip=""
        onClick={(event: MouseEvent) => {
          if ((event.target as Element).closest("button") !== null) return;
          toggle();
        }}
        class={[
          statusInHill()
            ? "absolute z-10 flex items-center gap-2"
            : "absolute top-[48px] z-10 flex items-center gap-2.5 pr-1.5 pl-3",
          statusInHill() ? "" : expanded() ? "h-12" : "h-11",
          "pointer-events-auto cursor-pointer",
        ]}
        style={statusInHill() ? undefined : rowInset()}
      >
        {/* A press between its controls does not toggle the card. */}
        <Show when={expanded() ? selectedTab()?.strip : undefined}>
          {(controls) => (
            <div
              data-helm-dock-strip-controls=""
              class="flex shrink-0 cursor-default items-center"
              onClick={(event: MouseEvent) => event.stopPropagation()}
            >
              {controls()()}
            </div>
          )}
        </Show>
        <DockMarkView mark={props.line.mark} step={props.line.step} />
        {lineText(() => expanded() && chatInFront())}
        {actionButton()}
        {/* Wide, the chrome's launcher in the bottom-left corner opens Studio instead. */}
        <Show when={props.narrow === true}>
          <span aria-hidden="true" class="h-5 w-px shrink-0 bg-current/20" />
          <IconButton
            variant="unstyled"
            label="Open Studio"
            tooltipMarks={HELM_OVERLAY_MARKS}
            data-helm-dock-action="studio"
            class="size-8 shrink-0 rounded-md text-muted-foreground transition-colors hover:text-sidebar-foreground"
            onClick={() => props.onOpenStudio()}
          >
            <HelmIcon name="panel-left" />
          </IconButton>
        </Show>
        <Show when={!minimized() && !(props.centred === true && !narrow())}>
          <IconButton
            variant="ghost"
            label="Minimize"
            tooltipMarks={HELM_OVERLAY_MARKS}
            aria-describedby={lineId}
            data-helm-dock-action="minimize"
            class="shrink-0 rounded-full"
            onClick={minimize}
          >
            <HelmIcon name="dock-minimize" />
          </IconButton>
        </Show>
        <IconButton
          ref={(element: HTMLElement) => {
            expandButton = element;
          }}
          variant="ghost"
          label={expanded() ? "Collapse" : "Expand"}
          tooltipMarks={HELM_OVERLAY_MARKS}
          aria-expanded={expanded() ? "true" : "false"}
          aria-controls={cardId}
          aria-describedby={lineId}
          data-helm-dock-action={expanded() ? "collapse" : "expand"}
          class="shrink-0 rounded-full aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-accent aria-expanded:hover:text-foreground"
          onClick={() => (expanded() ? collapse() : expand(true))}
        >
          <HelmIcon name={expanded() ? "dock-collapse" : "dock-expand"} />
        </IconButton>
      </div>

      {/*
        The card, mounted from the first show: the selected tab's panel under the strip. Collapsed
        with Chat in front it shows only the folded composer; the clip grows with the box, so the
        composer unfolds in place and the log appears above it. Collapsed without Chat, the home
        tab's collapsed form (`HelmDockTab.collapsed`) holds that place. Minimized, the clip has no
        height and the card is inert, so its composer takes no focus.
      */}
      <div
        ref={(element: HTMLElement) => {
          cardClip = element;
        }}
        id={cardId}
        data-helm-dock-card=""
        inert={minimized()}
        class="pointer-events-auto absolute bottom-0 z-10 overflow-hidden text-sidebar-foreground"
        style={{ left: `${String(skirt() + 1)}px`, right: `${String(skirt() + 1)}px` }}
      >
        <div
          ref={(element: HTMLElement) => {
            body = element;
          }}
          class={
            statusInHill()
              ? "absolute inset-x-0 bottom-0 flex flex-col"
              : "absolute inset-x-0 bottom-0 flex flex-col border-t border-border"
          }
        >
          <For each={tabs()}>
            {(tab) => (
              <TabsContent
                value={tab.id}
                id={panelId(tab.id)}
                forceMount
                class="mt-0 hidden min-h-0 flex-1 animate-none! flex-col data-[selected]:flex"
              >
                <Show
                  when={tab.id === DOCK_CHAT_TAB}
                  fallback={
                    <>
                      {/* Another tab's panel shows only in the open card. */}
                      <div class={expanded() ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                        {tab.ownScroller === true ? (
                          tab.panel?.()
                        ) : (
                          <DockPanelScroller>{tab.panel?.()}</DockPanelScroller>
                        )}
                      </div>
                      <Show when={!expanded() && frontId() === tab.id ? tab.collapsed : undefined}>
                        {(form) => (
                          <DockCollapsedRow onHeight={foldedHeight}>{form()()}</DockCollapsedRow>
                        )}
                      </Show>
                    </>
                  }
                >
                  <DockLog
                    turns={props.turnCount ?? 0}
                    composer={props.composer}
                    fold={fold}
                    onFoldedHeight={foldedHeight}
                    card={turnCard()}
                    onCompose={() => props.onCompose?.()}
                    composing={props.composing === true}
                    onComposeEnd={() => props.onComposeEnd?.()}
                    onExpand={expandToTurn}
                    columns={props.chatLayout === "columns"}
                    composerWidth={
                      props.tabWidth === undefined
                        ? undefined
                        : dockSheetsComposerWidth(props.tabWidth)
                    }
                  >
                    {/* The log mounts on the first expand. */}
                    <Show when={mounted()}>{props.log}</Show>
                  </DockLog>
                </Show>
              </TabsContent>
            )}
          </For>
        </div>
      </div>
    </Tabs>
  );

  return (
    <section
      ref={(element: HTMLElement) => {
        box = element;
      }}
      aria-label="Dock"
      hidden={tooNarrow()}
      data-helm-dock-view=""
      data-state={props.state}
      onKeyDown={onKeyDown}
      // The box is wider than the dock by the skirt's width on each side: the page takes the pointer
      // there, and the drawn sheets, the hills, the strip and the card take it in the dock.
      class="pointer-events-none relative box-border font-sans text-sidebar-foreground"
    >
      {content()}
    </section>
  );
}

/** The line as one sentence for the status region: text, detail and the queue count. */
function statusText(line: DockLine): string {
  const queued = (line.queued ?? 0) > 0 ? `+${String(line.queued)} queued` : "";
  return [line.text, line.detail ?? "", queued].filter((part) => part !== "").join(". ");
}

// The log's edge fades. The top one is 48 px, longer than Helm's 18 px: the hills above share the
// card's fill, so only the fade marks where the log scrolls under them. The bottom one always fades
// the floating composer's band (`--host-helm-dock-composer-height`) to the card's bottom edge, the
// scrollbar beside it too; with more log below the view it starts 48 px higher, so the log fades as
// it passes behind the composer. At the end only the band fades: the latest turn ends above it.
const DOCK_LOG_FADES_CLASS =
  "mask-b-from-[calc(100%-var(--host-helm-dock-composer-height))] data-[fade-top]:mask-t-from-[calc(100%-48px)] data-[fade-bottom]:mask-b-from-[calc(100%-var(--host-helm-dock-composer-height)-48px)]";

/** How long the columns layout's composer stays open after the pointer and the focus left it, ms. */
const COMPOSER_REST_DELAY_MS = 250;
/**
 * How long the pointer stays over the resting composer before it rises, ms: the pointer passing
 * over it on the way to the columns or to Send leaves it resting.
 */
const COMPOSER_RAISE_DELAY_MS = 250;
/**
 * What the pointer rests over without raising the resting composer, as each takes its own click
 * in place: the occupant's raised action (`data-chat-card-rest-action`), the ideas row and the
 * chats horn (the composer's corner).
 */
const REST_HOVER_KEEPS =
  "[data-chat-card-rest-action], [data-conversation-next-steps], [data-chat-composer-corner]";
/**
 * Keys that only modify another: holding one (Ctrl to pick) neither raises the resting place nor
 * counts as the person's key.
 */
const MODIFIER_KEYS: ReadonlySet<string> = new Set(["Control", "Shift", "Alt", "Meta"]);
/**
 * The columns layout's composer place in its row (`ChatCardRest.box`, the box the occupant
 * measures from): resting, it sits lower by the occupant's report (`ChatCardRestReport.shift`, from
 * the cut under its first row to this box's bottom; `--host-helm-dock-composer-rest-shift`) and by
 * a floating box's bottom margin, so the sheet's edge cuts it there; open, it is in place. One
 * element moves, so the change has no cross-fade. The occupant keeps its own height and raises
 * its action button in step (`ChatCardRest`), with the same duration and curve. It moves only once
 * the first report since the occupant mounted has painted (`data-helm-dock-composer-moves`): a
 * composer that mounts where it rests takes its place without a slide.
 */
const COMPOSER_REST_CLASS =
  "transition-[translate] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none not-data-[helm-dock-composer-moves]:transition-none data-[helm-dock-composer-rest]:translate-y-[calc(var(--host-helm-dock-composer-rest-shift,0px)+var(--host-helm-dock-float-margin,0px))]";

/**
 * The columns layout's composer row: the floating row at the bottom centre, as wide as the
 * collapsed composer (`--host-helm-dock-composer-width`, 672 px without it), so opening the dock
 * keeps the composer's width, and while its composer rests 380 px, or the width its occupant asks
 * for up to that (`ChatCardRestReport.width`, `--host-helm-dock-composer-rest-width`: the ideas row
 * on one line); it widens as the composer rises, and, as the place moves (`COMPOSER_REST_CLASS`),
 * only once a first report has painted.
 * The composer's fill (`--chat-message-fill`, read here and mixed in the child, as a property
 * cannot read itself) is 80% opaque, so the columns show through faintly. It stacks over the
 * columns' rail markers (`z-index: 1`).
 */
const FLOATING_COLUMNS_COMPOSER_ROW_CLASS =
  "pointer-events-none absolute inset-x-0 bottom-0 z-2 mx-auto w-full max-w-[var(--host-helm-dock-composer-width,672px)] [--host-helm-dock-composer-fill:var(--chat-message-fill,var(--color-background))] *:[--chat-message-fill:color-mix(in_oklab,var(--host-helm-dock-composer-fill)_80%,transparent)] transition-[max-width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none not-has-[>[data-helm-dock-composer-moves]]:transition-none has-[>[data-helm-dock-composer-rest]]:max-w-[min(var(--host-helm-dock-composer-width,672px),max(380px,var(--host-helm-dock-composer-rest-width,0px)))] *:pointer-events-auto";

/** Another tab's panel fades its top edge as the log does: 48 px while content is above the view. */
const DOCK_PANEL_FADES_CLASS = "data-[fade-top]:mask-t-from-[calc(100%-48px)]";

/**
 * The one scroller of a tab's panel other than Chat's, inside the open card under its top fade, with
 * Helm's thin hover scrollbar and a reserved gutter (`TAB_BODY_CLASS`'s); the panel does not scroll.
 */
export function DockPanelScroller(props: { readonly children: JSX.Element }): JSX.Element {
  const fades = createEdgeFades();
  return (
    <div
      ref={fades.ref}
      data-fade-top={fades.top() ? "" : undefined}
      class={[
        "chat-messages-scroll flex min-h-0 flex-1 flex-col overflow-y-auto [scrollbar-gutter:stable]",
        DOCK_PANEL_FADES_CLASS,
      ]}
    >
      <div ref={fades.watch} class="flex flex-1 flex-col">
        {props.children}
      </div>
    </div>
  );
}

/**
 * The collapsed dock's row for a home tab other than Chat (`HelmDockTab.collapsed`): the folded
 * composer row's own height (`FOLDED_ROW_HEIGHT`) at least, a taller one growing the box as the
 * composer's does.
 */
function DockCollapsedRow(props: {
  readonly onHeight: (height: number, atOnce?: boolean) => void;
  readonly children: JSX.Element;
}): JSX.Element {
  let row: HTMLElement | undefined;
  onSettled(() => {
    if (row === undefined) return;
    props.onHeight(row.offsetHeight, true);
    return observeSize(row, (element) => props.onHeight(element.offsetHeight));
  });
  return (
    <div
      ref={(element: HTMLElement) => {
        row = element;
      }}
      data-helm-dock-pane="collapsed"
      class="relative flex min-h-[111px] shrink-0 items-end"
    >
      {props.children}
    </div>
  );
}

/** Focuses a composer input with the caret after its text. */
function focusAtEnd(input: HTMLElement | null | undefined): void {
  if (input == null) return;
  input.focus({ preventScroll: true });
  const selection = input.ownerDocument.getSelection();
  if (selection === null) return;
  const range = input.ownerDocument.createRange();
  range.selectNodeContents(input);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * The card's log as Helm builds its own: follows the latest turn, fades its edges, offers the pill.
 * Open, the log fills the panel and the composer floats over its bottom; the log's end padding is
 * the composer's height, so the latest turn scrolls clear of it. A send follows the log again.
 */
function DockLog(props: {
  readonly turns: number;
  readonly composer: (onSent: () => void, fold: DockComposerFold) => JSX.Element;
  /** Folded, the log hides and the composer is one row. */
  readonly fold: DockComposerFold;
  /** The folded composer row's measured height, on each change while folded; `atOnce` at its mount. */
  readonly onFoldedHeight: (height: number, atOnce?: boolean) => void;
  /** The turn card over the folded composer's field (`HelmDockProps.turnCard`), while it shows. */
  readonly card: HelmDockProps["turnCard"];
  readonly onCompose: () => void;
  readonly composing: boolean;
  readonly onComposeEnd: () => void;
  readonly onExpand: () => void;
  /** The columns layout (`HelmDockProps.chatLayout`): the log scrolls itself, and no pill shows. */
  readonly columns: boolean;
  /** The open columns composer's width: the collapsed composer's (`dockSheetsComposerWidth`). */
  readonly composerWidth: number | undefined;
  readonly children: JSX.Element;
}): JSX.Element {
  const bottom = createBottomFollower();
  const fades = createEdgeFades();
  const floating = createFloatingComposer();
  let row: HTMLElement | undefined;
  // The host's change lands before the focus: the field is hidden until the pane is the composer.
  // A replay's bar has no input: its first control takes the focus.
  const compose = (): void => {
    props.onCompose();
    flush();
    const input = row?.querySelector<HTMLElement>("[data-conversation-input]");
    if (input != null) focusAtEnd(input);
    else
      row
        ?.querySelector<HTMLElement>("[data-helm-replay] button:not(:disabled)")
        ?.focus({ preventScroll: true });
  };
  const pane: DockCardPane = { compose, expand: () => props.onExpand() };
  // A character typed on the card starts a message: the key is not handled here, so it lands in
  // the input the composer's return focused. Space presses the focused button instead.
  const typed = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.length !== 1 || event.key === " ") return;
    compose();
  };
  // The card covers a field that held the focus (a send's, say): it moves to Steer or Reply,
  // never to Stop.
  createEffect(
    () => props.card !== undefined,
    (covered) => {
      if (!covered || row === undefined) return;
      const active = row.ownerDocument.activeElement;
      if (active === null || !row.contains(active)) return;
      if (active.closest("[data-chat-composer-field-row],[data-helm-replay]") === null) return;
      row
        .querySelector<HTMLElement>("[data-helm-dock-card-primary]")
        ?.focus({ preventScroll: true });
    },
  );
  // The person leaves the composer they asked for: the focus goes elsewhere, or a press lands
  // outside the row. A press on a control that takes no focus leaves `relatedTarget` null, so a
  // lost focus alone says nothing.
  createEffect(
    () => props.composing && props.fold.folded(),
    (watch) => {
      const element = row;
      if (!watch || element === undefined) return undefined;
      const outside = (target: EventTarget | null): boolean =>
        target instanceof Element &&
        !element.contains(target) &&
        target.closest("[data-helm-overlay]") === null;
      const left = (event: FocusEvent): void => {
        if (outside(event.relatedTarget)) props.onComposeEnd();
      };
      const pressed = (event: PointerEvent): void => {
        if (outside(event.target)) props.onComposeEnd();
      };
      const page = element.ownerDocument;
      element.addEventListener("focusout", left);
      page.addEventListener("pointerdown", pressed, true);
      return () => {
        element.removeEventListener("focusout", left);
        page.removeEventListener("pointerdown", pressed, true);
      };
    },
  );
  // The columns layout's composer place rests low, cut by the sheet's bottom edge, and rises under
  // the pointer or with the focus; when both left it, and at a press elsewhere, it goes back, text
  // or not, unless its occupant says it may not (its report's `mayRest`: an error line, a send not
  // confirmed, something under way in it). Every occupant reports (`createCardRest`): the composer
  // card, a replay's bar, the pointer to Connect. Helm's overlays (its menus) count as inside.
  // `composerOpen` is the person at it; it rests only once they left and it may. Before the chat's
  // first turn it is open and does not rest: the sheet shows the empty transcript.
  const [composerOpen, setComposerOpen] = createSignal(false, { ownedWrite: true });
  // The occupant's last report (`dockRestReported`); null before its first and once it unmounted.
  const [report, setReport] = createSignal<ChatCardRestReport | null>(null, { ownedWrite: true });
  let held: DockRestReporter | null = null;
  // The box the occupant measures and this place lowers (`ChatCardRest.box`).
  const [restBox, setRestBox] = createSignal<HTMLElement | undefined>(undefined, {
    ownedWrite: true,
  });
  const place = createMemo(() =>
    dockComposerRest({
      columns: props.columns,
      folded: props.fold.folded(),
      turns: props.turns,
      open: composerOpen(),
      report: report(),
      rowHeight: floating.height(),
    }),
  );
  const rests = (): boolean => place().rests;
  const resting = (): boolean => place().state === "resting";
  // The room the columns leave under them (`dockComposerRest`).
  const composerRoom = (): number => place().room;
  // The place moves once a watch's first report has painted, two frames on: a new watch (an
  // occupant mounted, the dock unfolded) takes its first place without a slide. The place's
  // report cleared (the occupant unmounted, or no rest applies) stops it until the next.
  const [moves, setMoves] = createSignal(false, { ownedWrite: true });
  let settle = 0;
  const rest: ChatCardRest = {
    state: () => place().state,
    box: restBox,
    report: (next, watch) => {
      const after = dockRestReported(held, next, watch);
      if (after === held) return;
      const fresh = after !== null && after.watch !== held?.watch;
      held = after;
      setReport(after?.report ?? null);
      if (after !== null && !fresh) return;
      cancelAnimationFrame(settle);
      settle = 0;
      setMoves(false);
      // A new occupant: the one that held the focus may have unmounted with it, which fires no
      // focusout (a replay's bar when its replay ends), so the place checks again.
      if (fresh && composerOpen()) closeSoon();
      if (fresh)
        settle = requestAnimationFrame(() => {
          settle = requestAnimationFrame(() => setMoves(true));
        });
    },
  };
  let closing: ReturnType<typeof setTimeout> | undefined;
  let raising: ReturnType<typeof setTimeout> | undefined;
  const inside = (target: EventTarget | null): boolean =>
    target instanceof Element &&
    ((row?.contains(target) ?? false) || target.closest("[data-helm-overlay]") !== null);
  // The pointer leaving onto an overlay keeps the place open (a menu it opened), except onto a
  // tooltip: one over an idea or a control would hold it open with the pointer gone.
  const leftFor = (target: EventTarget | null): boolean =>
    !inside(target) || (target instanceof Element && target.closest('[role="tooltip"]') !== null);
  const cancelRaise = (): void => {
    clearTimeout(raising);
    raising = undefined;
  };
  const openComposer = (): void => {
    clearTimeout(closing);
    cancelRaise();
    setComposerOpen(true);
  };
  // Resting, the pointer raises the place once it stayed over it `COMPOSER_RAISE_DELAY_MS`, not
  // over what keeps it resting (`REST_HOVER_KEEPS`), which stops the wait; not resting, at once.
  const hovered = (target: EventTarget | null): void => {
    if (!resting()) {
      openComposer();
      return;
    }
    if (target instanceof Element && target.closest(REST_HOVER_KEEPS) !== null) {
      cancelRaise();
      return;
    }
    if (raising === undefined)
      raising = setTimeout(() => {
        raising = undefined;
        openComposer();
      }, COMPOSER_RAISE_DELAY_MS);
  };
  // Resting, the occupant's raised action (`ChatCardRest`'s `data-chat-card-rest-action`: Send and
  // Stop, Play, Connect) stays where it is to take its click: the pointer moving over it does not
  // raise the place. The focus a press on it brings (the button's, then Stop's return to the input)
  // is not the person's: it neither raises the place nor holds it open, until the next press
  // elsewhere or a key other than a modifier. The rest of the occupant (a move, a press), a
  // keyboard focus and a key in it raise it.
  const onRaisedAction = (target: EventTarget | null): boolean =>
    resting() &&
    target instanceof Element &&
    target.closest("[data-chat-card-rest-action]") !== null;
  let pressedAction = false;
  // For the place's life, not per rest: a cleanup in between would lose the press.
  onSettled(() => {
    const page = row?.ownerDocument;
    if (page === undefined) return undefined;
    const pressed = (event: PointerEvent): void => {
      pressedAction = onRaisedAction(event.target);
    };
    const keyed = (event: KeyboardEvent): void => {
      if (!MODIFIER_KEYS.has(event.key)) pressedAction = false;
    };
    page.addEventListener("pointerdown", pressed, true);
    page.addEventListener("keydown", keyed, true);
    return () => {
      page.removeEventListener("pointerdown", pressed, true);
      page.removeEventListener("keydown", keyed, true);
    };
  });
  // Only the place's own content opens it: delegated events also arrive from content portalled
  // out of it (a pick's popover at the page, the menus), which counts as inside only to keep it
  // open (`inside`).
  const own = (event: Event): boolean =>
    event.target instanceof Node && (event.currentTarget as Element).contains(event.target);
  // With the focus in a field (the input) or a keyboard's focus it stays; a press elsewhere takes
  // the focus, and rests it, whenever it may rest. A control a pointer pressed (Play, Pause, the
  // chats horn) keeps its focus without holding it. Under the pointer it stays too, except at a
  // press.
  const focusHolds = (active: HTMLElement): boolean =>
    active.isContentEditable ||
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    active instanceof HTMLSelectElement ||
    active.matches(":focus-visible");
  const closeComposer = (blur: boolean): void => {
    clearTimeout(closing);
    if (!blur && restBox()?.matches(":hover") === true) return;
    const active = row?.ownerDocument.activeElement;
    if (
      active instanceof HTMLElement &&
      row?.contains(active) === true &&
      !pressedAction &&
      focusHolds(active)
    ) {
      if (!blur || report()?.mayRest !== true) return;
      active.blur();
    }
    setComposerOpen(false);
  };
  const closeSoon = (): void => {
    clearTimeout(closing);
    closing = setTimeout(() => closeComposer(false), COMPOSER_REST_DELAY_MS);
  };
  onSettled(() => () => {
    clearTimeout(closing);
    cancelRaise();
    cancelAnimationFrame(settle);
  });
  createEffect(
    () => rests() && composerOpen(),
    (watch) => {
      const page = row?.ownerDocument;
      if (!watch || page === undefined) return undefined;
      const pressed = (event: PointerEvent): void => {
        if (!inside(event.target)) closeComposer(true);
      };
      page.addEventListener("pointerdown", pressed, true);
      return () => page.removeEventListener("pointerdown", pressed, true);
    },
  );
  // A send ends the person's turn at a place that rests: the focus leaves it and it rests at once
  // (once it may), whether the pointer is over it or not.
  const sent = (): void => {
    bottom.pin();
    if (untrack(place).state === "off") return;
    clearTimeout(closing);
    cancelRaise();
    const active = row?.ownerDocument.activeElement;
    if (active instanceof HTMLElement && row?.contains(active) === true) active.blur();
    setComposerOpen(false);
  };
  const composer = props.composer(sent, { ...props.fold, rest });
  // The observer's first report comes a frame after the first paint: read the mounted row now, so
  // the box does not grow into the rows it mounts with.
  onSettled(() => {
    if (row !== undefined && untrack(() => props.fold.folded()))
      props.onFoldedHeight(row.offsetHeight, true);
  });
  let wasFolded = untrack(() => props.fold.folded());
  createEffect(
    () => ({
      folded: props.fold.folded(),
      height: floating.measured() ? floating.height() : null,
    }),
    ({ folded, height }) => {
      const justFolded = folded && !wasFolded;
      wasFolded = folded;
      if (!folded || height === null) return;
      // The observer reports a frame later: until then `height` is the open composer's, which would
      // start the collapse toward a wrong height and restart it.
      props.onFoldedHeight(justFolded && row !== undefined ? row.offsetHeight : height);
    },
  );
  return (
    // `overflow-clip` cuts the resting composer at the sheet's edge without making a scroller, which
    // a focus inside the hidden part would scroll.
    <div class={["relative flex min-h-0 flex-1 flex-col", rests() ? "overflow-clip" : ""]}>
      <div class={["absolute inset-0 flex-col", props.fold.folded() ? "hidden" : "flex"]}>
        <Show when={props.columns}>
          {/* The columns scroll themselves; each ends clear of the composer (`composerRoom`).
              Before the first turn the transcript's empty state centres above it. */}
          <div
            role="log"
            aria-label="Dock conversation"
            style={{
              "--host-helm-dock-composer-height": `${String(composerRoom())}px`,
              "padding-bottom": props.turns > 0 ? undefined : `${String(composerRoom())}px`,
            }}
            class="relative min-h-0 flex-1"
          >
            {props.children}
          </div>
        </Show>
        <div
          ref={(element: HTMLDivElement) => {
            bottom.ref(element);
            fades.ref(element);
            floating.log(element);
          }}
          hidden={props.columns}
          role="log"
          aria-live="polite"
          aria-label="Dock conversation"
          tabindex="-1"
          data-fade-top={fades.top() ? "" : undefined}
          data-fade-bottom={fades.bottom() ? "" : undefined}
          style={{
            "padding-bottom": `${floating.height()}px`,
            "--host-helm-dock-composer-height": `${floating.height()}px`,
          }}
          class={[
            "chat-messages-scroll relative flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pt-4 outline-none [scrollbar-gutter:stable]",
            DOCK_LOG_FADES_CLASS,
          ]}
        >
          <div
            ref={(element: HTMLDivElement) => {
              bottom.content(element);
              fades.watch(element);
            }}
            class="flex flex-1 flex-col gap-3"
          >
            <Show when={!props.columns}>
              <TranscriptScrollContext value={bottom}>{props.children}</TranscriptScrollContext>
            </Show>
          </div>
        </div>
        {/* The pill's box ends at the composer's top, so the pill sits above it. */}
        <Show when={!props.columns}>
          <div class="absolute inset-x-0 h-0" style={{ bottom: `${floating.height()}px` }}>
            <ScrollToLatest follower={bottom} below={fades.bottom} turns={() => props.turns} />
          </div>
        </Show>
      </div>
      <div
        ref={(element: HTMLDivElement) => {
          row = element;
          floating.row(element);
        }}
        style={{
          "padding-right": props.fold.folded() ? undefined : `${floating.gutter()}px`,
          // The open card's boxed composer keeps off a floating box's bottom edge; the folded
          // composer has no box.
          "padding-bottom": props.fold.folded() ? undefined : `var(${FLOAT_MARGIN_PROPERTY}, 0px)`,
          "--host-helm-dock-composer-width":
            props.composerWidth === undefined ? undefined : `${String(props.composerWidth)}px`,
          "--host-helm-dock-composer-rest-width": props.columns
            ? `${String(report()?.width ?? 0)}px`
            : undefined,
        }}
        class={
          props.fold.folded()
            ? props.card !== undefined
              ? "relative flex min-h-[111px] shrink-0 items-end [&_[data-chat-composer-field-row]]:invisible [&_[data-helm-replay]]:hidden"
              : "relative flex min-h-[111px] shrink-0 items-end"
            : props.columns
              ? FLOATING_COLUMNS_COMPOSER_ROW_CLASS
              : FLOATING_COMPOSER_ROW_CLASS
        }
      >
        {props.columns ? (
          <div
            ref={(element: HTMLDivElement) => setRestBox(element)}
            style={{ "--host-helm-dock-composer-rest-shift": `${String(report()?.shift ?? 0)}px` }}
            data-helm-dock-composer-rest={resting() ? "" : undefined}
            data-helm-dock-composer-moves={moves() ? "" : undefined}
            // The person at it counts also while it cannot rest (folded, no turn yet), so a focus
            // kept from then holds it open once it can.
            // A move, not an over: Stop leaving from under a still pointer puts it over the rest.
            onPointerMove={(event) => {
              if (!composerOpen() && own(event)) hovered(event.target);
            }}
            onPointerLeave={(event) => {
              cancelRaise();
              if (leftFor(event.relatedTarget)) closeSoon();
            }}
            onPointerDown={(event) => {
              if (own(event) && !onRaisedAction(event.target)) openComposer();
            }}
            onFocusIn={(event) => {
              if (own(event) && !pressedAction) openComposer();
            }}
            onKeyDown={(event) => {
              if (own(event) && !MODIFIER_KEYS.has(event.key)) openComposer();
            }}
            onFocusOut={(event) => {
              if (!inside(event.relatedTarget)) closeSoon();
            }}
            class={props.fold.folded() ? "contents" : COMPOSER_REST_CLASS}
          >
            {composer}
          </div>
        ) : (
          composer
        )}
        <Show when={props.card}>
          {(card) => <DockCardBox onKeyDown={typed}>{card()(pane)}</DockCardBox>}
        </Show>
      </div>
    </div>
  );
}

/**
 * The turn card's box over the folded composer's field: the row's own height
 * (`FOLDED_ROW_HEIGHT`) at its bottom, under the rows above the field. It fades in (not under
 * reduced motion) as the sheet's fill changes.
 */
function DockCardBox(props: {
  readonly onKeyDown: (event: KeyboardEvent) => void;
  readonly children: JSX.Element;
}): JSX.Element {
  let box: HTMLElement | undefined;
  onSettled(() => {
    if (box === undefined || reducedMotion() || typeof box.animate !== "function") return;
    const fade = box.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: 150,
      easing: "ease-out",
    });
    return () => fade.cancel();
  });
  return (
    <div
      ref={(element: HTMLElement) => {
        box = element;
      }}
      data-helm-dock-pane="card"
      onKeyDown={(event: KeyboardEvent) => props.onKeyDown(event)}
      class="absolute inset-x-0 bottom-0 h-[111px]"
    >
      {props.children}
    </div>
  );
}

/** The state mark (§4.1); decorative, as the line says the state. */
function DockMarkView(props: {
  readonly mark: DockMark;
  readonly step: LiveLead | undefined;
}): JSX.Element {
  const glyph = (): ActivityGlyphName | undefined =>
    props.mark === "live" && props.step !== undefined ? liveGlyph(props.step) : undefined;
  return (
    <Switch>
      <Match when={glyph()}>
        {(name) => <ActivityGlyph name={name()} size={16} class="shrink-0" />}
      </Match>
      <Match when={props.mark === "live"}>
        <LiveDot />
      </Match>
      <Match when={props.mark === "idle"}>
        <HelmIcon name="circle-dashed" class={QUIET_ICON_CLASS} />
      </Match>
      <Match when={props.mark === "disconnected"}>
        <HelmIcon name="plug" class={QUIET_ICON_CLASS} />
      </Match>
      <Match when={props.mark === "replay"}>
        <HelmIcon name="circle-play" class="size-4 shrink-0" />
      </Match>
      <Match when={props.mark === "follow"}>
        <ActivityGlyph name="arrow" size={16} class="shrink-0" />
      </Match>
      <Match when={props.mark === "question"}>
        <QuestionMark />
      </Match>
      <Match when={props.mark === "warning"}>
        <ActivityGlyph name="warning" size={16} class="shrink-0 text-destructive" />
      </Match>
      <Match when={props.mark === "stopped"}>
        <ActivityGlyph name="stopped" size={16} class="shrink-0 opacity-70" />
      </Match>
      <Match when={props.mark === "done"}>
        <ActivityGlyph name="done" size={16} class="shrink-0" />
      </Match>
      <Match when={props.mark === "loading"}>
        <Spinner aria-hidden="true" role="presentation" />
      </Match>
    </Switch>
  );
}

/**
 * The live dot, for a live line with no step (the frame's intent): blue, its halo pulsing (still
 * under reduced motion). Decorative: the line says the state.
 */
function LiveDot(): JSX.Element {
  return (
    <span
      aria-hidden="true"
      data-helm-dock-mark="live"
      class="relative mx-1 inline-flex size-2 shrink-0"
    >
      <span class="absolute inset-0 rounded-full bg-info-foreground/60 motion-safe:animate-ping" />
      <span class="relative size-2 rounded-full bg-info-foreground" />
    </span>
  );
}

/** Idle's and no provider's marks: muted, as their text is. */
const QUIET_ICON_CLASS = "size-4 shrink-0 text-muted-foreground/70";

function quietMark(mark: DockMark): boolean {
  return mark === "idle" || mark === "disconnected";
}

/** The question mark in the warning colour, with one pulse when it appears (none under reduced motion). */
function QuestionMark(): JSX.Element {
  let mark: HTMLElement | undefined;
  onSettled(() => {
    if (mark === undefined || reducedMotion() || typeof mark.animate !== "function") return;
    const pulse = mark.animate(
      [{ transform: "scale(1)" }, { transform: "scale(1.35)" }, { transform: "scale(1)" }],
      { duration: 450, easing: "ease-out" },
    );
    return () => pulse.cancel();
  });
  return (
    <span
      ref={(element: HTMLElement) => {
        mark = element;
      }}
      class="inline-flex shrink-0 text-warning-foreground"
    >
      <ActivityGlyph name="question" size={16} class="shrink-0" />
    </span>
  );
}
