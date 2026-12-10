// The dock's binding (dock design §3.2-§3.7, tabbed dock stage 3): `PanelBody` portals it into
// the shell's `[data-helm-dock]` host, so the dock shares the panel's one binding, selection,
// drafts and application access. It places the tabbed `HelmDock` from the chrome's published
// layout (`dockPlacement`), feeds its line from the binding and the agent overlay (`dockLine`),
// keeps its state (expanded, collapsed or minimized) and front tab per browser tab, holds the
// document's dock mark
// while it shows, centres it over an empty page (`watchPageEmpty`), and sets the toaster's inset
// from its height, from the height it covers the application scroller's scroll padding and the
// room its content needs to scroll clear of it (`followDockRoom`), which glides with the dock, and
// from the height it rests at the height full-height layouts end above (`--host-helm-dock-rest`).
//
// The card's log and composer are second instances beside the panel's hidden ones, under their
// own `ChatProvider` over the panel's controller: picks, the pick owner's client and the caret a
// pick lands at are per provider, and the dictation, the `@` picker and the editor request offer
// are per composer. Drafts, editor settlements and the blank-chat startup are page memory, which
// both composers share. The card's one composer is folded to a line on the collapsed Chat tab
// (T24). The card's log mounts no chat form: the panel's log mounts each once and its element
// moves into the card while the card is open (`RelayedForm`), state and all.
//
// Its tabs come and go (`dockTabs`, R1-R10): Connect, the panel's one provider setup
// (`connect-provider.tsx`), while no provider runs turns; Chat unless no provider runs turns and the
// chat is empty; Quick settings always. A replay that starts and a sign-in from Connect bring Chat
// forward; the Chat composer place's Connect brings Connect forward, expanded.
//
// The collapsed Chat pane is the last turn's card while that turn runs with one, and after it
// ends until the person takes the composer or opens the card (`dockPaneRole`, `dockHold`): the
// folded composer stays mounted under it, its field hidden. A replayed turn's card covers the
// replay's bar the same way, with the replay's Pause, and gives the pane back at the turn's end.
//
// With Settings' "Dock chat" on Horizontal, the open card's Chat sheet lays the dock's own turns
// out as columns (`dockChatLayout`, `DockLogColumns`) under the log's contexts, and the card's
// width follows their count (`HelmDock` `chatLayout`). A phone's dock, and one too narrow for the
// columns card, keep the log. A turn's View revision goes through History's view (`history-view.ts`);
// while a replay plays the columns offer none, since the replay's prompts do not return to latest.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.
import { Portal, type JSX } from "@solidjs/web";
import { showHelmToast } from "./helm-toaster";
import { shownTurn, turnActivity, type ActivityTurn } from "@karst/chat/activity-model";
import { ChatProvider, type ChatController } from "@karst/chat/chat-controller";
import type { DependencyChanges } from "@karst/chat/dependency-changes";
import { createChatRetry } from "@karst/chat/chat-retry";
import { useChatDraft, useChatSent } from "@karst/chat/chat-draft";
import { compactionRunning } from "@karst/chat/context-usage";
import { storedProviderLabel } from "@karst/chat/provider-error";
import { createSentImages, SentImagesContext } from "@karst/chat/transcript";
import { refusalText } from "@karst/chat/refusal";
import { requestOpenProviders } from "@karst/chat/settings-events";
import {
  AGENT_OVERLAY_EVENT,
  HELM_DOCK_EMPTY_PAGE_ATTRIBUTE,
  HELM_PANEL_WIDTH,
  helmEffectiveMode,
  holdHelmDockShown,
  holdHelmRaised,
  readAgentOverlay,
} from "@karst/client-runtime/helm-document";
import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";

import {
  ConnectPanel,
  ConnectStripTabs,
  ConnectSummary,
  type Connection,
} from "./connect-provider";
import {
  dockAutoExpand,
  dockChatEmpty,
  dockReplayStarts,
  dockChatLayout,
  DOCK_APP_MOUNT,
  DOCK_PAGE_CONTROL,
  dockClosesSteps,
  dockPageDoubleClickMinimizes,
  selectionUnderPointer,
  dockHold,
  DOCK_LOADING_QUIET_MS,
  dockLastTurn,
  dockLine,
  dockPaneRole,
  dockPlacement,
  dockSentTurn,
  dockSignInProvider,
  dockSizedPlacement,
  dockTabs,
  dockUnheldSend,
  dockWaitingKey,
  HELM_DOCK_EVENT,
  NO_DOCK_HOLD,
  readDockCentring,
  readDockEmptyPage,
  readDockEnabled,
  readDockHorizontal,
  readDockSettingsSection,
  readDockState,
  readDockTab,
  reportQuestionForms,
  studioShowsChat,
  type DockHold,
  type DockPlacement,
  type DockPlacementInput,
  type DockSettingsSection,
  type DockState,
  type DockTab,
  type HelmDockEventDetail,
  watchPageEmpty,
} from "./dock-model";
import type { ConversationPicker } from "./conversation-picker";
import { dockTitle, type ConversationRows } from "./conversation-rows";
import { DockChatsHorn } from "./dock-chats-horn";
import { DockPaneCard } from "./dock-turn-card";
import { DockLogColumns, type DockColumnsReveal } from "./dock-turn-columns";
import type { HistoryView } from "./history-view";
import { dockCoveredSpan, followDockRoom, type DockCover } from "./dock-room";
import { RESIZE_EASE_CSS, RESIZE_MS, reducedMotion } from "./motion";
import {
  DOCK_CHAT_TAB,
  DOCK_CONNECT_TAB,
  DOCK_SETTINGS_TAB,
  HelmDock,
  type DockAction,
  type DockCardPane,
  type DockComposerFold,
  type HelmDockTab,
} from "./helm-dock";
import {
  HELM_SHELL_CHANGED_EVENT,
  HELM_TABS,
  helmShellHost,
  showHelmTab,
  type HelmTab,
} from "./helm-shell";
import { interruptedLogin, markLoginInterrupted } from "./providers-model";
import { QuickSettingsPanel, QuickSettingsTabs, quickSettingsIds } from "./quick-settings-panel";
import {
  HELM_STORAGE_KEYS,
  readBrowserStored,
  readStored,
  writeBrowserStored,
  writeStored,
} from "./storage";
import type { HelmBinding } from "./use-helm";

const NO_TURNS: readonly ActivityTurn[] = [];

/** The toaster's raised inset below 640 px (`helm-toaster.tsx`): the shown dock's height. */
const DOCK_HEIGHT_PROPERTY = "--host-helm-dock-height";
/**
 * The application scroller's bottom scroll padding (the shell stylesheet): the height the shown
 * dock covers (`dockCoveredHeight`), so what scrolls into view stops above the dock.
 */
const DOCK_INSET_PROPERTY = "--host-helm-dock-inset";
/**
 * The height the shown dock rests at on the bottom edge (`dockRestHeight`), which the catalog
 * theme's full-height utilities take off the viewport's height.
 */
const DOCK_REST_PROPERTY = "--host-helm-dock-rest";
/** The spacer after the application's root (the shell stylesheet): `followDockRoom`'s room. */
const DOCK_ROOM_PROPERTY = "--host-helm-dock-room";
/** The spacer's height transition (the shell stylesheet) while the room glides with the dock. */
const DOCK_ROOM_GLIDE_PROPERTY = "--host-helm-dock-room-glide";
/** The spacer's colour (the shell stylesheet): the page's at its bottom edge (`dockRoomFill`). */
const DOCK_ROOM_FILL_PROPERTY = "--host-helm-dock-room-fill";
/** Past the resize before the glide's transition is taken off, so the last frame lands. */
const DOCK_ROOM_GLIDE_SLACK_MS = 50;
/**
 * Above the agent frame's layer while the agent overlay shows: the frame's edge goes under the
 * dock, whose own outline joins it, and the overlay panel does not cover the dock's Show page.
 */
const ABOVE_FRAME_LAYER = "2147483646";
// Both Helm bundles may run a dock (the standalone's hidden): each property takes the tallest.
const DOCK_HEIGHTS = Symbol.for("karst.helm.dock-heights/v2");
type DockHeightHolder = Document & { [DOCK_HEIGHTS]?: Map<string, Map<object, number>> };
function setDockHeight(document: Document, property: string, token: object, height: number): void {
  const holder = document as DockHeightHolder;
  const byProperty = (holder[DOCK_HEIGHTS] ??= new Map());
  let heights = byProperty.get(property);
  if (heights === undefined) byProperty.set(property, (heights = new Map()));
  if (height > 0) heights.set(token, height);
  else heights.delete(token);
  const tallest = Math.max(0, ...heights.values());
  const style = document.documentElement.style;
  if (tallest === 0) style.removeProperty(property);
  else style.setProperty(property, `${String(Math.round(tallest))}px`);
}

// As the heights: the fill stays while either bundle's dock has a room to paint.
const DOCK_FILLS = Symbol.for("karst.helm.dock-fills/v1");
function setDockFill(document: Document, token: object, fill: string | null): void {
  const holder = document as Document & { [DOCK_FILLS]?: Map<object, string> };
  const fills = (holder[DOCK_FILLS] ??= new Map());
  if (fill === null) fills.delete(token);
  else fills.set(token, fill);
  const [shown] = fills.values();
  const style = document.documentElement.style;
  if (shown === undefined) style.removeProperty(DOCK_ROOM_FILL_PROPERTY);
  else style.setProperty(DOCK_ROOM_FILL_PROPERTY, shown);
}

/** The chrome's layout as the aside publishes it (`helm-chrome.tsx`); open on Chat before the chrome. */
/** Helm's layout for placement, and its tab: a waiting question in Chat is the panel's to show. */
function readLayout(
  document: Document,
): Omit<DockPlacementInput, "enabled"> & { readonly tab: HelmTab } {
  const shell = helmShellHost(document);
  const viewport = document.defaultView?.innerWidth ?? 0;
  const width = Number.parseFloat(shell?.style.getPropertyValue("--host-helm-width") ?? "");
  const tab = HELM_TABS.find((value) => value === shell?.dataset.tab) ?? "chat";
  const mode = shell?.dataset.mode;
  const aside = Number.parseFloat(
    shell?.querySelector<HTMLElement>(":scope > [data-helm-side]")?.dataset.standaloneEdge ?? "",
  );
  return {
    open: shell?.dataset.state !== "closed",
    tab: tab satisfies HelmTab,
    mode: mode === "pinned" || mode === "overlay" ? mode : helmEffectiveMode("pinned", viewport),
    width: Number.isFinite(width) ? width : HELM_PANEL_WIDTH.default,
    viewport,
    aside: Number.isFinite(aside) ? aside : 0,
  };
}

const samePlacement = (a: DockPlacement | null, b: DockPlacement | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.left === b.left &&
    a.width === b.width &&
    a.narrow === b.narrow &&
    a.tabWidth === b.tabWidth &&
    a.cardWidth === b.cardWidth);

export interface DockHostProps {
  /** The shell's `[data-helm-dock]` host. */
  readonly host: HTMLElement;
  /** The standalone panel's dock: hidden while the embedded panel's shows (`data-helm-standalone`). */
  readonly standalone: boolean;
  /** Held dependency changes' endings, which the dock's turns read. */
  readonly dependencyChanges: DependencyChanges | null;
  readonly binding: HelmBinding;
  readonly controller: ChatController;
  readonly rows: ConversationRows;
  /** The panel's chat picker model, which Studio's conversation bar shares. */
  readonly chats: ConversationPicker;
  readonly turnCount: () => number;
  /**
   * No provider can run a turn (`provider-login.ts`), whether or not a replay plays: Connect shows
   * (`dockTabs`). Outside a replay the line says so and Chat's composer place points to Connect.
   */
  readonly loginRequired: () => boolean;
  /** The panel's provider setup, Connect's content. */
  readonly connection: Connection;
  /** A sign-in from the setup connected a provider (the connected notice shows): R6. */
  readonly connected: () => boolean;
  /**
   * Hands the panel the dock's "show Connect": Connect in front, the card open. It returns false
   * when the dock or its Connect tab does not show (R5's fallback).
   */
  readonly bindConnect?: (show: () => boolean) => void;
  /** The replay, whose bar holds the composer's place while it plays (`replay-mode.ts`). */
  readonly replay: {
    readonly playing: () => boolean;
    /** A recorded prompt is not sent yet: the bar returns with it at a turn's end. */
    readonly promptsLeft: () => boolean;
    /** Autoplay is on: a replay's question does not expand the card (it answers itself). */
    readonly autoplay: () => boolean;
    /**
     * The page's opening of the replay settled (`replaySettled`). The dock shows only then: shown
     * before, Connect's replay list would show until the replay's chat opened, and its composer
     * would swap for the replay's as the dock measured the swap.
     */
    readonly settled: () => boolean;
    /** The replay's name, for the line before its first turn. */
    readonly name: () => string | null;
    readonly paused: () => boolean;
    readonly setPaused: (next: boolean) => void;
  };
  /** The log's contexts, for the collapsed pane's turn card (`DockPaneCard`). */
  readonly cardContexts: (card: () => JSX.Element) => JSX.Element;
  /** The card's log: the transcript under the panel's contexts. Rendered under the dock's provider. */
  readonly log: () => JSX.Element;
  /**
   * The card's composer: Helm's `Composer`, as the panel mounts it, with the dock's fold and Sign
   * in, or while a login is required its place's Connect (`onConnect`, R4).
   */
  readonly composer: (
    onSent: () => void,
    dock: {
      readonly fold?: DockComposerFold;
      readonly onSignIn: () => void;
      readonly onConnect: () => void;
      readonly corner?: () => JSX.Element;
    },
  ) => JSX.Element;
  /** History's status and view requests: the columns' View revision (`DockLogColumns`). */
  readonly history: HistoryView | null;
  /** Whether the card shows the conversation's chat forms (`dockShowsQuestionForms`). */
  readonly onQuestionForms: (shown: boolean) => void;
  /** Open in Studio: after the Chat tab shows, the panel's log at its latest turn and its composer focused. */
  readonly onOpenStudio: () => void;
  /** The dock collapsed or minimized (`dockClosesSteps`): the Steps side panel it opened closes. */
  readonly onCloseSteps: () => void;
}

/** The dock, portalled into the shell's host: an empty wrapper while it hides. */
export function DockHost(props: DockHostProps): JSX.Element {
  const document = props.host.ownerDocument;
  const view = document.defaultView!;
  const binding = props.binding;
  // What the dock's computations read: one field re-runs them when it changes, a delta does not.
  const fields = binding.stateFields;

  const [layout, setLayout] = createSignal(readLayout(document), { ownedWrite: true });
  const relayout = (): void => {
    setLayout(readLayout(document));
  };
  // The shell's change event does not fire on a viewport resize.
  document.addEventListener(HELM_SHELL_CHANGED_EVENT, relayout);
  view.addEventListener("resize", relayout);
  const [enabled, setEnabled] = createSignal(
    readDockEnabled(readBrowserStored(HELM_STORAGE_KEYS.dock)),
    { ownedWrite: true },
  );
  const [centring, setCentring] = createSignal(
    readDockCentring(readBrowserStored(HELM_STORAGE_KEYS.dockCentring)),
    { ownedWrite: true },
  );
  const [horizontal, setHorizontal] = createSignal(
    readDockHorizontal(readBrowserStored(HELM_STORAGE_KEYS.dockChatLayout)),
    { ownedWrite: true },
  );
  const switched = (event: Event): void => {
    const detail = (event as CustomEvent<HelmDockEventDetail | null>).detail;
    if (typeof detail?.enabled === "boolean") setEnabled(detail.enabled);
    if (typeof detail?.centring === "boolean") setCentring(detail.centring);
    if (typeof detail?.horizontal === "boolean") setHorizontal(detail.horizontal);
  };
  document.addEventListener(HELM_DOCK_EVENT, switched);
  const [overlay, setOverlay] = createSignal(readAgentOverlay(document), { ownedWrite: true });
  // The latest detail, not the event's: a publish inside another listener runs first.
  const overlaid = (): void => {
    setOverlay(readAgentOverlay(document));
  };
  document.addEventListener(AGENT_OVERLAY_EVENT, overlaid);
  onCleanup(() => {
    document.removeEventListener(HELM_SHELL_CHANGED_EVENT, relayout);
    view.removeEventListener("resize", relayout);
    document.removeEventListener(HELM_DOCK_EVENT, switched);
    document.removeEventListener(AGENT_OVERLAY_EVENT, overlaid);
  });

  const placement = createMemo(() => dockPlacement({ enabled: enabled(), ...layout() }), {
    equals: samePlacement,
  });
  const shown = (): boolean => placement() !== null;

  // The dock's own turns (the panel computes none): kept across changes, so a streamed delta
  // finishes only the turn it lands in, and none while the dock hides.
  let turns: readonly ActivityTurn[] = [];
  const dockTurns = createMemo((): readonly ActivityTurn[] => {
    if (!shown()) return NO_TURNS;
    turns = turnActivity(
      {
        messages: fields.messages,
        openQuestions: fields.openQuestions,
        classifierWaiting: fields.classifierWaiting,
        classifierTurn: fields.classifierTurn,
        running: fields.connection === "running",
        compacting: compactionRunning(fields),
        dependencyEndings: props.dependencyChanges?.endings(),
      },
      turns,
    );
    return turns;
  });
  const lastTurn = createMemo(() => dockLastTurn(dockTurns()));
  // The open Chat sheet's layout (`dockChatLayout`), and the turns its columns show.
  const chatLayout = (): "log" | "columns" => {
    const place = placement();
    return place === null ? "log" : dockChatLayout(horizontal(), place);
  };
  const columnTurns = createMemo((): readonly ActivityTurn[] =>
    chatLayout() === "columns" ? dockTurns().filter(shownTurn) : NO_TURNS,
  );
  // The widths the dock shows: under the columns layout the card follows the turns and the
  // collapsed body is never wider (`dockSizedPlacement`).
  const sized = createMemo(
    (): DockPlacement | null => {
      const place = placement();
      if (place === null) return null;
      return dockSizedPlacement(place, chatLayout() === "columns" ? columnTurns().length : null);
    },
    { equals: samePlacement },
  );
  // The waiting question's key, one scan per change for the line and R6. While the dock hides only
  // an open question's key is read, the cheap one: the person sees it in Helm's Chat tab.
  const waiting = createMemo(() =>
    shown() ? dockWaitingKey(fields) : (fields.openQuestions[0]?.toolCallId ?? null),
  );
  // A load's first moments keep the line blank (`DOCK_LOADING_QUIET_MS`).
  const [quiet, setQuiet] = createSignal(true, { ownedWrite: true });
  createEffect(
    () => binding.viewFields.loading,
    (loading) => {
      setQuiet(true);
      if (!loading) return undefined;
      const timer = view.setTimeout(() => setQuiet(false), DOCK_LOADING_QUIET_MS);
      return () => view.clearTimeout(timer);
    },
  );
  const framed = (): boolean => overlay().frame !== null || overlay().follow !== null;
  // The composer's place points to Connect: a login is required and no replay plays.
  const pointer = (): boolean => props.loginRequired() && !props.replay.playing();

  const [dockState, setDockStateSignal] = createSignal<DockState>(
    readDockState(readStored(HELM_STORAGE_KEYS.dockState)),
    { ownedWrite: true },
  );
  const setDockState = (next: DockState): void => {
    const before = untrack(dockState);
    setDockStateSignal(next);
    writeStored(HELM_STORAGE_KEYS.dockState, next);
    if (dockClosesSteps(before, next)) props.onCloseSteps();
  };
  const expanded = (): boolean => dockState() === "expanded";
  // The front tab, per browser tab like the state.
  const [tab, setTabSignal] = createSignal<DockTab>(
    readDockTab(readStored(HELM_STORAGE_KEYS.dockTab)),
    { ownedWrite: true },
  );

  // The collapsed pane's role. The person has the composer while its draft holds anything or they
  // asked for it (`composing`: Steer, Reply or a typed key, until the send or until they leave it).
  const draft = useChatDraft(props.controller.draftKey);
  const drafting = (): boolean => draft().text !== "" || (draft().attachments?.length ?? 0) > 0;
  const [composing, setComposing] = createSignal(false, { ownedWrite: true });
  // A send's placeholder turn until the log holds its message (`dockSentTurn`): the card takes the
  // pane at the send, not one round trip later. A refused send leaves the sent list, and with it
  // the placeholder. A replay's turns are its own.
  const sent = useChatSent(props.controller.draftKey);
  const unheldSend = createMemo(
    () => (props.replay.playing() ? undefined : dockUnheldSend(sent(), fields)),
    { equals: (a, b) => a?.id === b?.id },
  );
  const sentTurn = createMemo(() => {
    const message = unheldSend();
    return message === undefined ? undefined : dockSentTurn(message, Date.now());
  });
  // The send ends the person's request for the composer at once, not at the submit's answer.
  createEffect(unheldSend, (message) => {
    if (message !== undefined) setComposing(false);
  });
  /** The pane's turn: a send's placeholder, else the conversation's last turn. */
  const paneTurn = (): ActivityTurn | undefined => sentTurn() ?? lastTurn();
  // Which finished turn's card holds, within one chat: message keys repeat across chats.
  const hold = createMemo(
    (previous?: { readonly chat: string | null; readonly hold: DockHold }) => {
      const chat = binding.conversationId();
      const same = previous !== undefined && previous.chat === chat;
      const next = dockHold(same ? previous.hold : NO_DOCK_HOLD, {
        turn: lastTurn(),
        expanded: expanded(),
        engaged: drafting() || composing(),
      });
      return same && previous.hold === next ? previous : { chat, hold: next };
    },
  );
  // The replay holds the pane while it plays and a prompt is left or its turn runs. After the last
  // turn ends the pane is a finished chat's, though the replay still reads as playing until the
  // connection and the paint settle (`PAINT_SETTLE_MS`): its card holds instead of the bar
  // showing for that moment.
  const replayPane = (): boolean =>
    props.replay.playing() && (props.replay.promptsLeft() || paneTurn()?.live === true);
  // A replay's bar shows no draft, and it returns at the turn's end with the next prompt and Send.
  const paneRole = createMemo(() => {
    const replaying = replayPane();
    return dockPaneRole({
      turn: paneTurn(),
      held: replaying ? null : hold().hold.held,
      drafting: !replaying && drafting(),
      composing: composing(),
      loginRequired: pointer(),
    });
  });
  // One Retry for the strip and the cards under the dock's `ChatProvider`.
  const retry = createChatRetry(props.controller);
  const line = createMemo(() =>
    dockLine(paneTurn(), fields, overlay(), {
      loading: binding.viewFields.loading,
      quiet: quiet(),
      waiting: waiting(),
      loginRequired: pointer(),
      providerLabel: storedProviderLabel,
      retryable: retry.reply() !== null,
      replay: props.replay.playing() ? { name: props.replay.name() } : null,
      // A replayed turn's card has Pause, not Stop: the line keeps the turn's Stop.
      cardPane: paneRole() === "card" && dockState() === "collapsed" && !replayPane(),
    }),
  );
  const selectTab = (next: DockTab): void => {
    setTabSignal(next);
    writeStored(HELM_STORAGE_KEYS.dockTab, next);
  };
  /** Connect in front, the card open, the setup's selected sub-tab focused (R4, R5, R7). */
  const showConnect = (): void => {
    selectTab("connect");
    setDockState("expanded");
    props.connection.focus();
  };
  // R10: a replay that starts brings Chat forward with the replay composer; an open card
  // collapses (`dockReplayStarts`). A reload during a replay keeps the dock as it was.
  let playing = untrack(props.replay.playing);
  createEffect(props.replay.playing, (next) => {
    const starts = dockReplayStarts({
      playing: next,
      wasPlaying: playing,
      messages: untrack(binding.state).messages.length,
    });
    playing = next;
    if (!starts) return;
    selectTab("chat");
    if (untrack(expanded)) setDockState("collapsed");
  });
  // R6: a sign-in from Connect brings Chat forward, where the connected notice shows; Quick
  // settings' own sign-in does not connect through the setup, so it stays in front.
  let connected = untrack(props.connected);
  createEffect(props.connected, (next) => {
    if (next && !connected) selectTab("chat");
    connected = next;
  });
  // R6 and T11: once per waiting question, kept beside the state: a reload does not expand the
  // card or bring Chat forward again for a question the person collapsed, minimized or left.
  let seen = readStored(HELM_STORAGE_KEYS.dockSeen);
  // Helm open on Chat shows the question in the panel, so the card does not expand for it; nor for
  // a playing replay's under Autoplay, answered before the card could show it. With Autoplay off
  // the replay holds at the question and the card expands for it.
  createEffect(
    () => ({
      on:
        shown() &&
        !studioShowsChat(layout()) &&
        !(props.replay.playing() && props.replay.autoplay()),
      key: waiting(),
    }),
    ({ on, key }) => {
      const minimized = untrack(dockState) === "minimized";
      const next = dockAutoExpand({ waiting: key, shown: on, seen, minimized });
      if (next.seen !== seen) writeStored(HELM_STORAGE_KEYS.dockSeen, next.seen);
      seen = next.seen;
      if (next.tab !== null && untrack(tab) !== next.tab) selectTab(next.tab);
      if (next.expand && !untrack(expanded)) setDockState("expanded");
    },
  );
  // Quick settings' sub-tab, per browser tab like the front tab.
  const [section, setSectionSignal] = createSignal<DockSettingsSection>(
    readDockSettingsSection(readStored(HELM_STORAGE_KEYS.dockSettingsSection)),
    { ownedWrite: true },
  );
  const selectSection = (next: DockSettingsSection): void => {
    setSectionSignal(next);
    writeStored(HELM_STORAGE_KEYS.dockSettingsSection, next);
  };
  /**
   * Quick settings in front on its AI sub-tab, the card open: a Sign in from the strip or the model
   * picker (T5), or Karst keys.
   */
  const showSettings = (): void => {
    selectTab("settings");
    selectSection("ai");
    setDockState("expanded");
  };
  // A failed turn's Sign in, for Quick settings to start (`signInRequest`).
  const [signInRequest, setSignInRequest] = createSignal<{
    readonly provider: string;
    readonly id: number;
  } | null>(null, { ownedWrite: true });
  let signInRequests = 0;
  // A page reload cancels Quick settings' running sign-in and says so there after the load (T3.6).
  let cancelSignIn: (() => boolean) | undefined;
  const pageHidden = (event: PageTransitionEvent): void => {
    // Kept in the back/forward cache, the page and its sign-in live on.
    if (event.persisted) return;
    if (cancelSignIn?.() === true) markLoginInterrupted("dock");
  };
  view.addEventListener("pagehide", pageHidden);
  onCleanup(() => view.removeEventListener("pagehide", pageHidden));

  // The chat forms the panel's log mounts show in the card while it is open (one place at a time).
  reportQuestionForms(() => ({ shown: shown(), expanded: expanded() }), props.onQuestionForms);

  // Over an empty page (the empty starter) the wide dock floats at the viewport's middle, open or
  // collapsed; it moves to the screen edge once the page shows anything. Settings' "Dock centered
  // when empty" turns it off. Until a release runs the page's emptiness is not known: the dock
  // starts centred when the document marks an untouched empty starter, else where the last load's
  // check left it, and the load's first answer moves it at once; only later changes glide.
  const [empty, setEmpty] = createSignal(
    untrack(centring) &&
      readDockEmptyPage(
        readBrowserStored(HELM_STORAGE_KEYS.dockEmptyPage),
        props.host.hasAttribute(HELM_DOCK_EMPTY_PAGE_ATTRIBUTE),
      ),
    { ownedWrite: true },
  );
  const [answered, setAnswered] = createSignal(false, { ownedWrite: true });
  const focusLoadedComposer = (): void => {
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    wrapper
      ?.querySelector<HTMLElement>("[data-helm-dock-card] [data-conversation-input]")
      ?.focus({ preventScroll: true });
  };
  createEffect(
    () => centring() && shown() && !(placement()?.narrow ?? true),
    (watch) => {
      if (!watch) {
        setEmpty(false);
        return undefined;
      }
      let frame = 0;
      const stop = watchPageEmpty(document, (next) => {
        if (next === null) return;
        setEmpty(next);
        writeBrowserStored(HELM_STORAGE_KEYS.dockEmptyPage, next ? "true" : "false");
        // The dock takes this answer without motion; glides start after it lands. Floating at
        // the load, its composer takes the focus nothing else holds.
        if (frame === 0 && !untrack(answered))
          frame = view.requestAnimationFrame(() => {
            setAnswered(true);
            if (next) focusLoadedComposer();
          });
      });
      return () => {
        stop();
        view.cancelAnimationFrame(frame);
      };
    },
  );

  // The document's mark, while this dock shows: the shell hides the frame's tab and both bars.
  createEffect(shown, (on) => (on ? holdHelmDockShown(document) : undefined));
  // Raised above the frame's layer while the overlay panel is open (design §3.5).
  const raised = (): boolean => shown() && framed();
  createEffect(raised, (on) => (on ? holdHelmRaised(document) : undefined));

  // The wrapper glides to a new place (Studio opened or closed) as the dock resizes, so its centre
  // moves with its width. Not in the first frame it shows: it would grow in from the left edge.
  // Under reduced motion the dock resizes at once, and so does its place.
  const [glide, setGlide] = createSignal(false, { ownedWrite: true });
  createEffect(shown, (on) => {
    if (!on || reducedMotion()) {
      setGlide(false);
      return undefined;
    }
    const frame = view.requestAnimationFrame(() => setGlide(true));
    return () => view.cancelAnimationFrame(frame);
  });

  let wrapper: HTMLDivElement | undefined;
  // The shown dock's height raises Helm's toasts below 640 px, where the dock is always narrow. Only
  // a narrow dock writes it, once per change: each write on `<html>` restyles the whole page.
  const [dockHeight, setHeight] = createSignal(0, { ownedWrite: true });
  const token = {};
  createEffect(
    () => (placement()?.narrow === true ? dockHeight() : 0),
    (height) => {
      if (height === 0) return undefined;
      setDockHeight(document, DOCK_HEIGHT_PROPERTY, token, height);
      return () => setDockHeight(document, DOCK_HEIGHT_PROPERTY, token, 0);
    },
  );
  // The height the shown dock covers, at every width: the application's scroll padding, and the
  // room its content needs to scroll clear of the dock (`followDockRoom`), each written once per
  // change. The watch lives while the dock covers the edge; a change of cover rescans it.
  const [coveredHeight, setCoveredHeight] = createSignal(0, { ownedWrite: true });
  createEffect(
    () => (shown() ? coveredHeight() : 0),
    (height) => {
      if (height === 0) return undefined;
      setDockHeight(document, DOCK_INSET_PROPERTY, token, height);
      return () => setDockHeight(document, DOCK_INSET_PROPERTY, token, 0);
    },
  );
  // The height the shown dock rests at, which full-height layouts end above, once per change: the
  // open card counts as the collapsed dock it closes to, so it resizes no page beyond that.
  const [restHeight, setRestHeight] = createSignal(0, { ownedWrite: true });
  createEffect(
    () => (shown() ? restHeight() : 0),
    (height) => {
      if (height === 0) return undefined;
      setDockHeight(document, DOCK_REST_PROPERTY, token, height);
      return () => setDockHeight(document, DOCK_REST_PROPERTY, token, 0);
    },
  );
  const cover = createMemo((): DockCover | null => {
    const place = sized();
    const height = coveredHeight();
    return place === null || height === 0
      ? null
      : { span: dockCoveredSpan(place, expanded()), height };
  });
  // A room that glides holds the spacer's transition for one resize, so the page's end follows the
  // dock's edge; a room that follows the page's content changes at once.
  let glideTimer: number | undefined;
  const endGlide = (): void => {
    view.clearTimeout(glideTimer);
    glideTimer = undefined;
    document.documentElement.style.removeProperty(DOCK_ROOM_GLIDE_PROPERTY);
  };
  onCleanup(endGlide);
  followDockRoom(document, cover, (room, glide, fill) => {
    if (glide) {
      document.documentElement.style.setProperty(
        DOCK_ROOM_GLIDE_PROPERTY,
        `${String(RESIZE_MS)}ms ${RESIZE_EASE_CSS}`,
      );
      view.clearTimeout(glideTimer);
      glideTimer = view.setTimeout(endGlide, RESIZE_MS + DOCK_ROOM_GLIDE_SLACK_MS);
    }
    setDockHeight(document, DOCK_ROOM_PROPERTY, token, room);
    setDockFill(document, token, fill);
  });

  const stopTurn = (): void => {
    void props.controller.stop().then((result) => {
      if (!result.ok) showHelmToast({ variant: "error", title: refusalText(result) });
    });
  };
  const act = (action: DockAction): void => {
    // The document's latest detail at the click, not the signal a flush may not have reached yet.
    const current = readAgentOverlay(document);
    switch (action) {
      case "stop":
        if (current.frame !== null) current.frame.stop();
        else stopTurn();
        return;
      case "stay":
        current.follow?.stay();
        return;
      case "show-page":
        current.follow?.showPage?.();
        return;
      case "sign-in": {
        const provider = dockSignInProvider(untrack(lastTurn));
        showSettings();
        if (provider !== null) setSignInRequest({ provider, id: (signInRequests += 1) });
        return;
      }
      case "karst-keys":
        // The Providers panel's Karst row holds the keys; a page without it opens Quick settings.
        if (!requestOpenProviders({ karst: true })) showSettings();
        return;
      case "retry":
      case "continue":
        // The cards' own Retry (Continue after a Stop): its refusal shows on the card, and here as
        // a toast.
        void retry.retry().then(() => {
          const refused = untrack(retry.error);
          if (refused !== null) showHelmToast({ variant: "error", title: refused });
        });
        return;
    }
  };
  // The expanded card's composer has the chats horn: the panel's chat picker with New, so a pick
  // here moves Studio's chat too and a rename in either blocks both.
  // Studio open on Chat shows the shared draft's changes, so they do not unfold the card's composer.
  // A send ends the person's request for the composer: a running turn's card takes the pane back.
  const composer = (onSent: () => void, fold: DockComposerFold): JSX.Element =>
    props.composer(
      () => {
        setComposing(false);
        onSent();
      },
      {
        fold: { ...fold, studioShowsChat: () => studioShowsChat(layout()) },
        onSignIn: showSettings,
        onConnect: showConnect,
        corner: () => (
          <DockChatsHorn
            picker={props.chats}
            input={() =>
              wrapper?.querySelector<HTMLElement>("[data-helm-dock-card] [data-conversation-input]")
            }
          />
        ),
      },
    );
  // The pane's card, under the log's contexts. Its Stop is the turn's; the frame's stays in the
  // strip. The Steps panel reads a turn by key from the dock's own turns.
  const turnOf = (key: string): ActivityTurn | undefined => {
    lastTurn();
    return turns.find((turn) => turn.key === key);
  };
  // The controller's log, notifying only when it is another log: `log()` notifies on every change
  // of the chat's state with the same log, and each new reader below would remount the pane card
  // (its title's shimmer restarting every few milliseconds while a turn streams).
  const controllerLog = createMemo(() => props.controller.log());
  // The images its Steps panel shows, read as a transcript's log view reads them: one reader per
  // log for as long as the dock lives, so a panel left open outlives the card.
  const paneImages = createMemo(() => {
    const log = controllerLog();
    const read = props.controller.attachment;
    return log == null || read === undefined ? null : createSentImages(log, read);
  });
  // The columns' log: before the chat's first turn the columns frame shows the transcript with its
  // empty state, over a composer that does not rest (`HelmDock` `chatLayout`).
  const columnsLog = createMemo(() => {
    const log = props.controller.log();
    return chatLayout() === "columns" && columnTurns().length > 0 && log != null ? log : undefined;
  });
  // The pane card's open: the columns focus its turn (`DockTurnColumnsProps.reveal`).
  const [reveal, setReveal] = createSignal<DockColumnsReveal | null>(null, { ownedWrite: true });
  const chatLog = (): JSX.Element => (
    <Show when={columnsLog()} keyed fallback={props.log()}>
      {(log) =>
        props.cardContexts(() => (
          <SentImagesContext value={paneImages()}>
            <DockLogColumns
              log={log}
              controller={props.controller}
              turns={columnTurns()}
              history={props.history}
              showApp={!props.replay.playing()}
              reveal={reveal()}
            />
          </SentImagesContext>
        ))
      }
    </Show>
  );
  const paneCard = (pane: DockCardPane): JSX.Element => {
    const card = (): JSX.Element => (
      <Show when={paneTurn()}>
        {(turn) => (
          <DockPaneCard
            turn={turn()}
            current={turnOf}
            onCompose={pane.compose}
            stoppable={props.controller.stoppable()}
            onStop={stopTurn}
            onOpen={() => {
              setReveal({ key: turn().key });
              pane.expand();
            }}
            waiting={waiting() !== null}
            replay={
              replayPane()
                ? {
                    paused: props.replay.paused(),
                    onPause: () => props.replay.setPaused(!props.replay.paused()),
                  }
                : undefined
            }
          />
        )}
      </Show>
    );
    return props.cardContexts(() => (
      <Show when={paneImages()} keyed fallback={card()}>
        {(images) => <SentImagesContext value={images}>{card()}</SentImagesContext>}
      </Show>
    ));
  };
  // Quick settings' sub-tabs show in the strip, apart from their panels; so do Connect's.
  const settingsIds = quickSettingsIds();
  const chatTab: HelmDockTab = { id: DOCK_CHAT_TAB, label: "Chat", icon: "message-square" };
  const connectTab: HelmDockTab = {
    id: DOCK_CONNECT_TAB,
    label: "Connect",
    icon: "plug",
    ownScroller: true,
    strip: () => <ConnectStripTabs connection={props.connection} />,
    panel: () => <ConnectPanel connection={props.connection} />,
    // Floating over an empty page, the dock is off the screen's bottom edge.
    collapsed: () => (
      <ConnectSummary connection={props.connection} bottomEdge={!empty()} onOpen={showConnect} />
    ),
  };
  const settingsTab: HelmDockTab = {
    id: DOCK_SETTINGS_TAB,
    label: "Quick settings",
    icon: "sliders-horizontal",
    ownScroller: true,
    strip: () => (
      <QuickSettingsTabs section={section()} onSection={selectSection} ids={settingsIds} compact />
    ),
    panel: () => (
      <QuickSettingsPanel
        takeInterrupted={() => interruptedLogin("dock")}
        prepare={(cancel) => {
          cancelSignIn = cancel;
        }}
        shown={tab() === "settings" && expanded()}
        section={section()}
        onSection={selectSection}
        ids={settingsIds}
        studioOpen={layout().open}
        signInRequest={signInRequest()}
        onSignInTaken={() => setSignInRequest(null)}
      />
    ),
  };
  const byId: Readonly<Record<DockTab, HelmDockTab>> = {
    chat: chatTab,
    connect: connectTab,
    settings: settingsTab,
  };
  // Recomputed only when the login or the chat's emptiness changes, not per streamed change.
  const chatEmpty = createMemo(() =>
    dockChatEmpty({ messages: fields.messages.length, replaying: props.replay.playing() }),
  );
  const tabs = createMemo(() =>
    dockTabs({ loginRequired: props.loginRequired(), chatEmpty: chatEmpty() }).map(
      (id) => byId[id],
    ),
  );
  // R5: Studio's Connect opens the dock's, while the dock and its Connect show.
  props.bindConnect?.(() => {
    if (!shown() || !props.replay.settled() || !tabs().includes(connectTab)) return false;
    showConnect();
    return true;
  });
  // A double click on an empty spot of the application's page minimizes the dock
  // (`dockPageDoubleClickMinimizes`); its first click has already collapsed an open card. The word
  // the browser selected beside the blank spot is not the person's: it clears.
  const pageDoubleClicked = (event: MouseEvent): void => {
    const target = event.target instanceof Element ? event.target : null;
    const place = untrack(placement);
    const selection = view.getSelection();
    if (
      target === null ||
      place === null ||
      !dockPageDoubleClickMinimizes({
        state: untrack(dockState),
        floating: untrack(empty) && !place.narrow,
        onApplication: target.closest(DOCK_APP_MOUNT) !== null,
        onControl: target.closest(DOCK_PAGE_CONTROL) !== null,
        selectedHere: selectionUnderPointer(selection, event.clientX, event.clientY),
      })
    )
      return;
    selection?.removeAllRanges();
    setDockState("minimized");
  };
  document.addEventListener("dblclick", pageDoubleClicked);
  onCleanup(() => document.removeEventListener("dblclick", pageDoubleClicked));

  // Studio shows the chat beside the dock, so the card collapses to the composer; a minimized dock
  // stays minimized.
  const openStudio = (): void => {
    if (untrack(expanded)) setDockState("collapsed");
    showHelmTab(document, "chat");
    view.requestAnimationFrame(() => props.onOpenStudio());
  };
  const title = (): string =>
    dockTitle(
      binding.conversationId(),
      props.rows.sessions(),
      fields.session?.name,
      binding.viewFields.loading,
    );

  return (
    <Portal mount={props.host}>
      <div
        ref={(element: HTMLDivElement) => {
          wrapper = element;
        }}
        data-helm-standalone={props.standalone ? "" : undefined}
        data-helm-dock-place=""
        class="pointer-events-none fixed bottom-0 z-51 flex justify-center"
        style={{
          left: `${String(placement()?.left ?? 0)}px`,
          width: `${String(placement()?.width ?? 0)}px`,
          ...(glide()
            ? {
                "transition-property": "left, width",
                "transition-duration": `${String(RESIZE_MS)}ms`,
                "transition-timing-function": RESIZE_EASE_CSS,
              }
            : {}),
          ...(raised() ? { "z-index": ABOVE_FRAME_LAYER } : {}),
        }}
      >
        <Show when={props.replay.settled() ? placement() : null}>
          {(place) => (
            <ChatProvider controller={props.controller} retry={retry}>
              <HelmDock
                onHeight={setHeight}
                onCoveredHeight={setCoveredHeight}
                onRestHeight={setRestHeight}
                line={line()}
                framed={framed()}
                tabs={tabs()}
                selected={tab()}
                onSelect={(id: string) => selectTab(readDockTab(id))}
                state={dockState()}
                onStateChange={setDockState}
                onOpenStudio={openStudio}
                onAction={act}
                title={title()}
                log={chatLog()}
                composer={composer}
                loginRequired={pointer()}
                turnCard={paneRole() === "card" ? paneCard : undefined}
                onCompose={() => setComposing(true)}
                composing={composing()}
                onComposeEnd={() => setComposing(false)}
                chatLayout={chatLayout()}
                turnCount={chatLayout() === "columns" ? columnTurns().length : props.turnCount()}
                narrow={place().narrow}
                tabWidth={sized()?.tabWidth ?? place().tabWidth}
                cardWidth={chatLayout() === "columns" ? undefined : place().cardWidth}
                centred={empty()}
                centredGlides={answered()}
              />
            </ChatProvider>
          )}
        </Show>
      </div>
    </Portal>
  );
}
