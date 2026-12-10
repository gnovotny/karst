// Helm's chat panel: a docked, resizable,
// collapsible side panel, full screen below the `sm` breakpoint. Activity and connection problems,
// transcript, notices, and a textarea prompt with Send and Abort. The queue, transcript and composer
// are `@karst/chat` parts over the panel's chat controller (`chat-adapter.ts`).
// The program workspace
// renders in the shell's Programs tab, portalled under this panel's owner; without the
// shell it sits above the transcript. It stays mounted while hidden.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.
// Theme names follow the scaffold theme.

import { Portal, render, type JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";
import { Button, ShimmerText, Spinner } from "@karst/catalog";
import { takeLinkedKarstKey } from "@karst/chat/karst-provider";
import { launchStore } from "@karst/chat/launch-store";
import { requestOpenProviders } from "@karst/chat/settings-events";

import {
  helmPageChannel,
  type ConversationsChannel,
  type HelmCommandFailure,
} from "@karst/chat/binding";
import {
  HELM_SHOW_CONVERSATION_EVENT,
  type HelmShowConversationDetail,
} from "@karst/chat/chat-handoff";
import { panelHighlighter, PanelHighlighterContext } from "@karst/chat/markdown";
import { ProgramLinksContext, type ProgramLinks } from "@karst/chat/program-links";
import { TurnRevisionActionsContext } from "@karst/chat/turn-revision-actions";
import { DependencyChangesContext } from "@karst/chat/dependency-changes";
import { dependencyPageChannel } from "./dependency-channel";
import { createDependencyChanges } from "./dependency-changes";
import { UserMessageActionsContext } from "@karst/chat/user-message-actions";
import {
  HELM_SHELL_CHANGED_EVENT,
  helmFooterStatusHost,
  helmProgramsHost,
  helmShellHost,
  helmTabVisible,
  showHelmTab,
} from "./helm-shell";
import { CenteredFailure, CenteredLoading } from "./centered-state";
import { Composer, requestComposerSend } from "./composer";
import { heldRepairChatExists, heldStartNotice, startHeldRepair } from "../held-start";
import { createHeldStartRows, HeldStartCallout, heldRepairLatch } from "./held-start-notice";
import { chatComposerStore } from "@karst/chat/composer-store";
import { HelmIcon } from "./helm-icons";
import { ExtensionDialogs } from "./extension-dialogs";
import { createBottomFollower } from "@karst/chat/follow-bottom";
import { conversationControls, selectedRow } from "./conversation-controls";
import { createUserMessageActions } from "./conversation-versions-view";
import { createConversationRows } from "./conversation-rows";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { HelmToaster, showHelmToast } from "./helm-toaster";
import { DockHost } from "./dock-host";
import type { DockComposerFold } from "./helm-dock";
import { createResizeDrag, resizeKeyWidth } from "./resize-handle";
import { createConversationPicker } from "./conversation-picker";
import { SessionControls } from "./session-controls";
import { quietPointerFocus } from "./pointer-focus";
import { HELM_STORAGE_KEYS, readStored, writeStored } from "./storage";
import { historyPageChannel } from "./history-channel";
import { createHistoryView, gatedQuestionChannel, returnFirst } from "./history-view";
import { pickStarterIdeas, STARTER_IDEAS_STARTER } from "./starter-ideas";
import type { HelmNextStepV1, HelmQuestion } from "@karst/chat/protocol";
import type { SettingsChannel } from "@karst/chat/settings-channel";
import type { HelmState } from "@karst/chat/state";
import { ActivityPanelContext, codedText } from "@karst/chat/transcript";
import { TranscriptScrollContext } from "@karst/chat/transcript-window";
import { createEdgeFades, SCROLL_FADES_CLASS } from "@karst/chat/scroll-fades";
import { ScrollToLatest } from "@karst/chat/scroll-to-latest";
import { SearchBar } from "@karst/chat/search-bar";
import {
  createTranscriptSearch,
  isSearchShortcut,
  SEARCH_HIGHLIGHT_CLASS,
  TranscriptSearchContext,
} from "@karst/chat/transcript-search";
import { createActivityPanel } from "./activity-panel";
import { helmSidePanel } from "./side-panel";
import { ChatQueue, ChatTranscript, type ChatQueuedKind } from "@karst/chat/chat";
import { ChatProvider } from "@karst/chat/chat-controller";
import { helmChatController } from "./chat-adapter";
import { HELM_DOCK_ATTRIBUTE, HELM_PANEL_WIDTH } from "@karst/client-runtime/helm-document";
import { ConnectComposerPlace, createConnection } from "./connect-provider";
import { addLinkedKarstKey, type LinkedKarstKeyOutcome } from "./karst-key-link";
import { createProviderLogin } from "./provider-login";
import { connectedNotice } from "./providers-model";
import { handoffAction, helmPageSelection, type ConversationSelection } from "./selection";
import { useHelmBinding, type HelmBindingView } from "./use-helm";
import { createLinkLinePacer, linkFailureText, linkLine } from "./link-status";
import {
  applicationShowsQuestions,
  createQuestionRelay,
  pageTranscriptConversation,
  QuestionRelayContext,
  questionPageChannel,
  type HelmQuestions,
} from "@karst/chat/questions";
import { QuestionAskDialogs, QuestionPlacements } from "./question-placements";
import { ReplayNotesContext, ReplayPausedContext } from "@karst/chat/activity-list";
import { ReplayComposer, ReplayNotice } from "./replay-composer";
import { createReplayMode } from "./replay-mode";
import { documentApp, helmKarstboxBridge, replayLoads } from "./replays-screen";
import type { QuestionChannel } from "@karst/chat/program-question";
import { WorkspaceRegion } from "./workspace";
import { projectionPageChannel } from "./projection-channel";
import { renderInHostScope } from "./host-scope";
import { workspacePageChannel, type WorkspaceChannel } from "./workspace-channel";
import { createHelmWorkspace } from "./workspace-model";
import { createFloatingComposer, FLOATING_COMPOSER_ROW_CLASS } from "./floating-composer";
import { createTurnDeploy } from "./turn-deploy";
import {
  confirmOperationCommand,
  OperationConfirmContext,
  operationConfirmOutcome,
  type ConfirmOperation,
} from "@karst/chat/operation-confirmation";

/** A composer's input, Studio's or the dock card's. */
const PROMPT_INPUT = "[data-helm-prompt] [data-conversation-input]";

/** An empty conversation, as the Programs tab shows an empty program list (`workspace.tsx`). */
function EmptyChat(): JSX.Element {
  return (
    <div class="flex flex-col items-center justify-center gap-2 p-6 text-center">
      <HelmIcon name="message-square" class="size-6 text-muted-foreground" />
      <p class="font-medium">No messages yet</p>
      <p class="max-w-64 text-xs text-muted-foreground">Describe what to build or change.</p>
    </div>
  );
}

function clampWidth(value: number): number {
  const viewport = typeof window === "undefined" ? Infinity : window.innerWidth - 48;
  const max = Math.max(HELM_PANEL_WIDTH.min, Math.min(HELM_PANEL_WIDTH.max, viewport));
  if (!Number.isFinite(value)) return Math.min(HELM_PANEL_WIDTH.default, max);
  return Math.round(Math.max(HELM_PANEL_WIDTH.min, Math.min(max, value)));
}

/**
 * A request failure's text (the view's `commandFailure` or `conversationFailure`), unless the
 * service already put it in the transcript as a `command-refused` notice with the same request id
 * and this panel shows the notices (`noticesShown`; the integrated layout shows them only in its
 * History tab).
 */
function failureText(
  failure: HelmCommandFailure | null,
  view: HelmBindingView,
  noticesShown: boolean,
): string | null {
  if (failure === null) return null;
  switch (failure.kind) {
    case "diagnostic": {
      const shown =
        noticesShown &&
        failure.requestId !== null &&
        view.state.notices.some(
          (notice) => notice.kind === "command-refused" && notice.requestId === failure.requestId,
        );
      return shown ? null : `${failure.command} refused. ${codedText(failure.diagnostic)}`;
    }
    case "pi":
      return `${failure.command} failed: ${failure.error}`;
    case "transport":
      return `${failure.command} failed: ${failure.message}`;
  }
}

/**
 * The link's state in one fixed-height line: the shell footer's status slot, else the standalone
 * header. A dot and `linkStatusText`, paced as the browser launcher paces its progress lines
 * (`createLinkLinePacer`); while the link is busy the dot pulses and the text is the catalog's
 * `ShimmerText`, whose trailing dots animate. Not a hover target: a retry's cause is read to
 * assistive technology only. The `role="status"` region stays mounted, so each change is announced.
 */
function LinkStatus(props: { readonly view: HelmBindingView }): JSX.Element {
  const initial = untrack(() => linkLine(props.view));
  const [line, setLine] = createSignal(initial, { ownedWrite: true });
  const pacer = createLinkLinePacer(initial, setLine);
  onCleanup(pacer.dispose);
  createEffect(
    () => linkLine(props.view),
    (next) => pacer.update(next),
  );
  return (
    <div
      role="status"
      data-helm-status=""
      class="flex min-w-0 cursor-default select-none items-center text-xs text-muted-foreground"
    >
      <Show when={line()}>
        {(shown) => (
          <span class="flex min-w-0 items-center gap-1.5">
            {/* Raised a pixel from the line box's centre to the capital letters' centre. */}
            <span
              aria-hidden="true"
              class={
                shown().closed
                  ? "size-1.5 shrink-0 -translate-y-px rounded-full bg-destructive"
                  : "size-1.5 shrink-0 -translate-y-px rounded-full bg-warning-foreground motion-safe:animate-pulse"
              }
            />
            <Show when={!shown().closed} fallback={<span class="truncate">{shown().text}</span>}>
              <ShimmerText class="min-w-0 truncate">{shown().text}</ShimmerText>
            </Show>
            <Show when={shown().failure}>
              {(cause) => <span class="sr-only">{linkFailureText(cause())}</span>}
            </Show>
          </span>
        )}
      </Show>
    </div>
  );
}

/** Helm's marks on the queue (`data-helm-*`); Pi's follow-up queue is `follow_up` as in Pi's commands. */
const QUEUE_MARKS = {
  queues: { "data-helm-controls": "" },
  queue: { "data-helm-queue": "" },
  item: (kind: ChatQueuedKind) => ({
    "data-helm-queued": kind === "follow-up" ? "follow_up" : kind,
  }),
  clear: { "data-helm-action": "clear-queue" },
  error: { "data-helm-controls-error": "" },
} as const;

export interface HelmPanelProps {
  /** Defaults to the page channel, shared by every panel mount on the page. */
  readonly channel?: ConversationsChannel;
  /** The selected conversation. Defaults to the page selection, remembered per tab. */
  readonly selection?: ConversationSelection;
  /** Only the generated application root grants project DOM and route capture. */
  readonly applicationAccess?: boolean;
  /** Settings source for launch defaults and the login check. Defaults to the page settings channel. */
  readonly settings?: SettingsChannel;
  /** The workspace's program routes. Defaults to the page's gateway. */
  readonly workspace?: WorkspaceChannel;
  readonly questions?: QuestionChannel;
}

/** Helm. It renders in a host reactive scope (`host-scope.ts`). */
export function HelmPanel(props: HelmPanelProps): JSX.Element {
  return renderInHostScope(PanelBody, props);
}

function PanelBody(props: HelmPanelProps): JSX.Element {
  const binding = useHelmBinding(
    untrack(() => props.channel) ?? helmPageChannel(),
    untrack(() => props.selection) ?? helmPageSelection(),
  );
  const state = binding.state;
  // What the panel's computations read: one field re-runs them when it changes, a delta does not.
  const fields = binding.stateFields;
  const viewFields = binding.viewFields;
  // With no provider signed in, a turn would fail at the provider: the composer's place points to
  // the dock's Connect tab, which holds the setup (`connect-provider.tsx`), until a sign-in.
  const loginRequired = createProviderLogin(untrack(() => props.settings));

  const integrated = typeof document !== "undefined" && helmShellHost(document) !== null;
  // History's status and view requests for the composers' return to latest and the dock's View revision.
  const historyView = integrated ? createHistoryView(historyPageChannel()) : null;
  // An answer in the open chat passes Send's return to the latest first, as the composer's Send.
  const answerGate = (): Promise<string | null> =>
    returnFirst(historyView, untrack(binding.conversationId));
  // While the project is still the untouched empty starter, the composers offer starter ideas,
  // picked once per page.
  const starterIdeas = pickStarterIdeas();
  const ideas = (): readonly HelmNextStepV1[] | undefined =>
    historyView?.status()?.untouchedStarter === STARTER_IDEAS_STARTER ? starterIdeas : undefined;
  const [open, setOpen] = createSignal(
    integrated || readStored(HELM_STORAGE_KEYS.open) !== "false",
  );
  const [width, setWidth] = createSignal(
    clampWidth(Number(readStored(HELM_STORAGE_KEYS.width) ?? Number.NaN)),
  );

  const toggle = (next: boolean): void => {
    setOpen(next);
    writeStored(HELM_STORAGE_KEYS.open, next ? "true" : "false");
  };
  const resize = (next: number): void => {
    const value = clampWidth(next);
    setWidth(value);
    writeStored(HELM_STORAGE_KEYS.width, String(value));
  };
  // A conversation the application stopped showing (chat handoff): shown here, and selected when
  // the selected one is none or has no messages (`handoffAction`). While the selected one loads,
  // the decision waits for its first snapshot.
  let waitingHandoff: { readonly selected: string; readonly handoff: string } | null = null;
  const handOff = (conversationId: string): void => {
    const view = binding.view();
    const action = handoffAction({
      conversationId: view.conversationId,
      loading: view.loading,
      messageCount: view.state.messages.length,
    });
    waitingHandoff =
      action === "wait" && view.conversationId !== null
        ? { selected: view.conversationId, handoff: conversationId }
        : null;
    if (action === "select") binding.select(conversationId);
  };
  createEffect(
    () => viewFields.loading,
    (loading) => {
      const waiting = waitingHandoff;
      if (loading || waiting === null) return;
      waitingHandoff = null;
      // A selection changed by hand meanwhile drops the handoff's claim.
      if (binding.conversationId() === waiting.selected) handOff(waiting.handoff);
    },
  );
  if (typeof document !== "undefined") {
    // No focus ring after a click that moves focus from script; off again when the panel unmounts.
    onCleanup(quietPointerFocus(document));
    const show = (event: Event): void => {
      const conversationId = (event as CustomEvent<HelmShowConversationDetail | null>).detail
        ?.conversationId;
      if (typeof conversationId !== "string") return;
      if (!integrated) toggle(true);
      handOff(conversationId);
    };
    document.addEventListener(HELM_SHOW_CONVERSATION_EVENT, show);
    onCleanup(() => {
      document.removeEventListener(HELM_SHOW_CONVERSATION_EVENT, show);
    });
  }
  // An application chat appearing on the page becomes the selection when this tab is on a new chat.
  // Only its appearance selects it, so choosing New chat afterwards stays on the new chat.
  let pageTranscript: string | null = null;
  createEffect(pageTranscriptConversation, (conversationId) => {
    const appeared = conversationId !== null && conversationId !== pageTranscript;
    pageTranscript = conversationId;
    if (appeared && binding.conversationId() === null) binding.select(conversationId);
  });
  // The Programs tab shows the program list whenever the tab shows; without it, a toggle does.
  const programsHost = integrated ? helmProgramsHost(document) : null;
  const [liveStatus, setLiveStatus] = createSignal("", { ownedWrite: true });
  const [programListOpen, setProgramListOpen] = createSignal(
    programsHost !== null && helmTabVisible(document, "programs"),
  );
  // The footer's status slot arrives with the chrome, which may mount after this panel.
  const [statusHost, setStatusHost] = createSignal(
    integrated ? helmFooterStatusHost(document) : null,
  );
  // Studio's Chat tab shows: its log shows the chat's question forms.
  const [chatTabShown, setChatTabShown] = createSignal(
    integrated && helmTabVisible(document, "chat"),
    { ownedWrite: true },
  );
  if (integrated) {
    const changed = (): void => {
      setProgramListOpen(programsHost !== null && helmTabVisible(document, "programs"));
      setChatTabShown(helmTabVisible(document, "chat"));
      setStatusHost(helmFooterStatusHost(document));
    };
    document.addEventListener(HELM_SHELL_CHANGED_EVENT, changed);
    onCleanup(() => document.removeEventListener(HELM_SHELL_CHANGED_EVENT, changed));
  }
  const workspace = createHelmWorkspace({
    state,
    conversation: binding.conversationId,
    channel: untrack(() => props.workspace) ?? workspacePageChannel(),
    listOpen: programListOpen,
  });
  // A tool card's saved program opens in this workspace, in Helm's Programs tab.
  const programLinks: ProgramLinks = {
    open: (programId) => {
      workspace.open(programId);
      showHelmTab(document, "programs");
    },
  };
  // A finished turn's card offers Deploy for the latest revision it saved.
  const turnDeploy = integrated ? createTurnDeploy() : null;
  // "Steps" shows a turn in the side panel where there is room.
  let panelElement: HTMLElement | undefined;
  const focusComposer = (): void => panelElement?.querySelector<HTMLElement>(PROMPT_INPUT)?.focus();
  const activityPanel = integrated
    ? createActivityPanel({
        document,
        side: () => helmSidePanel(document),
        basis: () => ({
          conversationId: binding.conversationId(),
          contextToken: fields.contextToken,
        }),
        fallbackFocus: focusComposer,
      })
    : null;
  // Set once replay mode exists, below: it needs this view's question channel.
  let replayAnswers: ((question: HelmQuestion) => boolean) | undefined;
  let replayRecorded: HelmQuestions["recorded"];
  // The replay answers through the route itself; the person's forms pass the gate first.
  const questionRoute = untrack(() => props.questions) ?? questionPageChannel();
  const questions: HelmQuestions = {
    open: () => fields.openQuestions,
    // A question the replay answers from its recording shows read-only.
    locked: (question) => replayAnswers?.(question) ?? false,
    // Held at a question with Autoplay off, its form sends the recorded answers.
    recorded: (question) => replayRecorded?.(question) ?? null,
    applicationAccess: untrack(() => props.applicationAccess) ?? false,
    channel: gatedQuestionChannel(questionRoute, answerGate),
    overlayMarks: HELM_OVERLAY_MARKS,
    // Under Studio's shell the ask dialog shows `dialog` questions, from their calls' cards.
    cardsHoldDialogs: integrated,
    // An application transcript of this conversation on the page shows its chat and dialog forms.
    deferred: () =>
      applicationShowsQuestions(binding.conversationId())
        ? "Shown in the application's chat on this page."
        : null,
  };
  // The chat parts' view of the binding: the transcript, queue and composer below read it.
  // One conversation list serves the picker, the instruction set a chat shows and every control
  // that follows the selected row's policy.
  const rows = createConversationRows(binding, open);
  // One chat picker model for Studio's conversation bar and the dock's horn (`conversation-picker.tsx`).
  const chats = createConversationPicker(binding, rows);
  // Set once replay mode exists, below: the bound replay chat's log hides the stop line.
  let replayShown: ((conversationId: string | null, state: HelmState) => HelmState) | undefined;
  const controller = helmChatController(
    binding,
    questions,
    rows.sessions,
    (conversationId, state) => replayShown?.(conversationId, state) ?? state,
    answerGate,
  );
  // A replay chat plays from its recording (`replay-mode.ts`); its composer takes the pointer's
  // place, and its calls' questions are answered as recorded through the same question route.
  // karstbox's load in place starts it afresh on a new chat (`replay-status` `loaded`).
  const karstboxBridge = helmKarstboxBridge();
  const replay = createReplayMode({
    binding,
    rows,
    loginRequired,
    settings: untrack(() => props.settings),
    questions: questionRoute,
    view: historyView,
    ...(karstboxBridge === null
      ? {}
      : { loads: replayLoads(karstboxBridge, documentApp(document)) }),
  });
  replayAnswers = replay.answersQuestion;
  replayRecorded = replay.recorded;
  replayShown = replay.shown;
  const replaying = (): boolean => replay.phase().kind === "playing";
  // Pause holds the replay's stream: the live turn's timer stops with it.
  const replayPaused = (): boolean => replaying() && replay.paused();
  const controls = () =>
    conversationControls(selectedRow(rows.sessions(), binding.conversationId()));
  const messageActions = createUserMessageActions(binding, controls);
  // The person answers an agent change's misfit rows or a row hold from its tool card.
  const confirmOperation: ConfirmOperation = async (operationId, choices, renames) => {
    const unsent = await answerGate();
    if (unsent !== null) return { kind: "refused", message: unsent };
    return operationConfirmOutcome(
      await binding.command(confirmOperationCommand(operationId, choices, renames)),
      (failure) =>
        failure.kind === "diagnostic"
          ? codedText(failure.diagnostic)
          : failure.kind === "pi"
            ? failure.error
            : failure.message,
    );
  };

  // A failed command shows once as a toast when it appears or changes; the panel's layout stays
  // put. Why the selected conversation is not delivered is a state, so the log shows it instead.
  let toasted: string | null = null;
  createEffect(
    () => failureText(viewFields.commandFailure, viewFields, !integrated),
    (text) => {
      if (text !== null && text !== toasted) showHelmToast({ variant: "error", title: text });
      toasted = text;
    },
  );

  // Resize handle: pointer drag and keys; the width is kept per tab.
  const drag = createResizeDrag({
    move: (clientX) => resize(window.innerWidth - clientX),
    end: () => undefined,
  });
  onCleanup(drag.dispose);
  const onHandleKeyDown = (event: KeyboardEvent): void => {
    const next = resizeKeyWidth(event, width(), HELM_PANEL_WIDTH, "ArrowLeft");
    if (next === null) return;
    resize(next);
    event.preventDefault();
  };

  // Follow the log's growth while the reader is at the bottom (its observer sees every new message
  // and notice); a send follows again, and so does a reader near the bottom when work starts. Live
  // is the activity model's: a run or a classifier turn.
  const bottom = createBottomFollower();
  createEffect(
    () => fields.connection === "running" || fields.classifierTurn != null,
    bottom.working,
  );
  // The log's edge fades, and the turns the scroll-to-latest pill counts: one per prompt.
  const fades = createEdgeFades();
  const floating = createFloatingComposer();
  const turnCount = createMemo(
    () => state().messages.filter((message) => message.role === "user").length,
  );
  // A held start's notice, from the boot hold the shell read; its button sends the repair message.
  const heldStartRows = createHeldStartRows();
  const heldStart = createMemo(() => heldStartNotice(heldStartRows()));
  // Search in the transcript (Ctrl/Cmd+F with the focus in the panel): the model finds what the
  // window has not mounted.
  const search = createTranscriptSearch({ fallbackFocus: focusComposer });

  // Held dependency changes' endings and Review, for the log's and the dock's steps.
  const dependencyChanges = createDependencyChanges(dependencyPageChannel(), document);
  onCleanup(dependencyChanges.dispose);

  // The dock's host: the shell writes it after the aside unless Helm is withheld.
  const dockHost = integrated
    ? document.querySelector<HTMLElement>(`body > [${HELM_DOCK_ATTRIBUTE}]`)
    : null;
  const focusDockComposer = (): void => dockHost?.querySelector<HTMLElement>(PROMPT_INPUT)?.focus();

  // The provider setup (`connect-provider.tsx`): one connection, which this panel owns so a sign-in
  // outlives the setup's mounts. The dock's Connect tab shows it; without a dock it still adds a
  // Karst key link's key. After its sign-in, the composers show what it connected until the first
  // send, a dismiss or a login required again.
  const [connected, setConnected] = createSignal<string | null>(null, { ownedWrite: true });
  const connection = createConnection({
    settings: untrack(() => props.settings),
    loginRequired,
    noticeShown: () => connected() !== null,
    onConnected: setConnected,
    replayReady: replay.ready,
  });
  // A Karst key link's key, added once on the setup's connection (`karst-key-link.ts`).
  const linkedKarstKey = typeof document === "undefined" ? null : takeLinkedKarstKey();
  if (linkedKarstKey !== null) {
    const addLinked = (): void => {
      void addLinkedKarstKey(linkedKarstKey, {
        ready: () => launchStore(untrack(() => props.settings)).read(),
        add: (key) => connection.addKarstKey(key),
        karst: connection.karst,
      }).then((outcome) => showLinkedKarstKeyToast(outcome, addLinked));
    };
    addLinked();
  }
  const notice = createMemo(() => {
    const provider = connected();
    const snapshot = provider === null ? null : connection.signIn.snapshot();
    return provider === null || snapshot === null ? null : connectedNotice(snapshot, provider);
  });
  // A login required again ends the notice. Once the setup's sign-in connected and the login
  // cleared, in either order (a Karst add's announcement can clear the login before the setup's own
  // read ends), the composer takes the focus the setup's unmount left on the page: the dock's,
  // where Chat comes forward (R6), else Studio's.
  createEffect(loginRequired, (required) => {
    if (required) setConnected(null);
  });
  createEffect(
    () => connected() !== null && !loginRequired(),
    (ready) => {
      if (!ready) return;
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active !== null && active !== document.body) return;
        const input =
          dockHost?.querySelector<HTMLElement>(PROMPT_INPUT) ??
          panelElement?.querySelector<HTMLElement>(PROMPT_INPUT);
        input?.focus();
      });
    },
  );
  // R5: Studio's Connect opens the dock's Connect; with no dock showing it, Studio's AI tab.
  let showDockConnect: (() => boolean) | undefined;
  const openConnect = (): void => {
    if (showDockConnect?.() !== true) requestOpenProviders();
  };
  const failed = createMemo(() => viewFields.conversationFailure !== null);
  // What an empty transcript shows: `EmptyChat`, in any chat (a replay's before its first Play, one
  // over Connect's card while a login is required); none while it loads or failed.
  const emptyChat = (): (() => JSX.Element) | undefined =>
    viewFields.loading || failed() ? undefined : EmptyChat;
  /**
   * Helm's composer under the connected notice, or while a login is required and no replay plays
   * the pointer to Connect in its place (`ConnectComposerPlace`); the dock's card passes its fold,
   * Sign in and Connect.
   */
  const composer = (
    onSent?: () => void,
    dock?: {
      readonly fold?: DockComposerFold;
      readonly onSignIn?: () => void;
      readonly onConnect?: () => void;
      readonly corner?: () => JSX.Element;
    },
  ): JSX.Element => {
    const folded = (): boolean => dock?.fold?.folded() === true;
    return (
      <>
        <Show when={replay.notice()}>{(notice) => <ReplayNotice notice={notice()} />}</Show>
        {/* Until the replay's opening settles, neither: one would swap for the other. */}
        <Show when={replay.settled()}>
          <Show
            when={replaying()}
            fallback={
              <ConnectComposerPlace
                connection={connection}
                pointer={loginRequired() && !replaying()}
                notice={folded() ? null : notice()}
                onDismiss={() => setConnected(null)}
                onConnect={dock?.onConnect ?? openConnect}
                folded={folded()}
                bottomEdge={dock?.fold !== undefined && dock.fold.floating?.() !== true}
                rest={dock?.fold?.rest}
              >
                <Composer
                  binding={binding}
                  settings={props.settings}
                  onSent={() => {
                    setConnected(null);
                    onSent?.();
                  }}
                  fold={dock?.fold}
                  onSignIn={dock?.onSignIn}
                  corner={dock?.corner}
                  attachments={controls().attach}
                  ideas={ideas}
                  history={historyView}
                  projection={
                    untrack(() => props.applicationAccess) === true
                      ? projectionPageChannel()
                      : undefined
                  }
                />
              </ConnectComposerPlace>
            }
          >
            <ReplayComposer replay={replay} fold={dock?.fold} onSent={onSent} />
          </Show>
        </Show>
      </>
    );
  };
  // A chat form mounts once, in the panel's log (a workspace form on its tile), and shows in the ask
  // dialog while that shows it (`asksInDialog`), else in the dock's card while the dock says. Under
  // Studio's shell the panel's log stays mounted.
  const [dockForms, setDockForms] = createSignal(false, { ownedWrite: true });
  const always = (): boolean => true;
  const relay = integrated
    ? createQuestionRelay(dockHost === null ? [always] : [always, dockForms])
    : dockHost === null
      ? null
      : createQuestionRelay([dockForms]);
  const askRelay = integrated ? (relay?.guests[0] ?? null) : null;
  const dockRelay = dockHost === null ? null : (relay?.guests.at(-1) ?? null);
  // The dock card's "Steps" shows the turn in the side panel without Studio, closing
  // Studio if it is open.
  const dockActivityPanel =
    dockHost === null
      ? null
      : createActivityPanel({
          document,
          side: () => helmSidePanel(document),
          basis: () => ({
            conversationId: binding.conversationId(),
            contextToken: fields.contextToken,
          }),
          fallbackFocus: focusDockComposer,
          standalone: true,
        });
  // The transcript's contexts, the panel's log's and the dock card's; both offer Rewind and Fork.
  const logContexts = (card: boolean, children: () => JSX.Element): JSX.Element => (
    <ProgramLinksContext value={programLinks}>
      <TurnRevisionActionsContext value={turnDeploy?.actions ?? null}>
        <UserMessageActionsContext value={messageActions.actions}>
          <ActivityPanelContext value={card ? dockActivityPanel : activityPanel}>
            <OperationConfirmContext
              value={() => (controls().confirmOperation ? confirmOperation : null)}
            >
              <QuestionRelayContext value={(card ? dockRelay : relay?.owner) ?? null}>
                <ReplayNotesContext value={replay.notes}>
                  <ReplayPausedContext value={replayPaused}>
                    <DependencyChangesContext value={dependencyChanges}>
                      {children()}
                    </DependencyChangesContext>
                  </ReplayPausedContext>
                </ReplayNotesContext>
              </QuestionRelayContext>
            </OperationConfirmContext>
          </ActivityPanelContext>
        </UserMessageActionsContext>
      </TurnRevisionActionsContext>
    </ProgramLinksContext>
  );

  return (
    <aside
      ref={(element: HTMLElement) => {
        panelElement = element;
      }}
      onKeyDown={(event: KeyboardEvent) => {
        if (!open() || panelElement === undefined || !isSearchShortcut(event, panelElement)) return;
        event.preventDefault();
        search.show();
      }}
      data-helm-panel=""
      data-state={open() ? "open" : "closed"}
      data-link={viewFields.link}
      data-connection={fields.connection}
      data-attachment={fields.attachment}
      aria-label="Studio"
      style={`--host-helm-width: ${String(width())}px`}
      class={
        integrated
          ? "flex min-h-0 flex-1 flex-col overflow-y-auto bg-sidebar text-sidebar-foreground font-sans"
          : open()
            ? "fixed inset-0 z-51 flex flex-col overflow-y-auto bg-sidebar text-sidebar-foreground font-sans sm:inset-y-0 sm:left-auto sm:right-0 sm:w-(--host-helm-width) sm:border-l sm:border-sidebar-border"
            : "fixed bottom-4 right-4 z-51 font-sans"
      }
    >
      {turnDeploy?.Surface()}
      <PanelHighlighterContext value={panelHighlighter}>
        <ChatProvider controller={controller}>
          <Show
            when={open()}
            fallback={
              <Button
                variant="default"
                size="sm"
                aria-expanded="false"
                onClick={() => toggle(true)}
              >
                Studio
              </Button>
            }
          >
            <Show when={!integrated}>
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize Studio"
                aria-valuemin={HELM_PANEL_WIDTH.min}
                aria-valuemax={HELM_PANEL_WIDTH.max}
                aria-valuenow={width()}
                tabindex={0}
                data-helm-resize=""
                class="absolute inset-y-0 left-0 hidden w-1 touch-none cursor-col-resize hover:bg-sidebar-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:block"
                onPointerDown={drag.onPointerDown}
                onPointerMove={drag.onPointerMove}
                onPointerUp={drag.onPointerEnd}
                onPointerCancel={drag.onPointerEnd}
                onLostPointerCapture={drag.onPointerEnd}
                onKeyDown={onHandleKeyDown}
              />
            </Show>
            <Show when={!integrated}>
              <header class="flex items-center justify-between gap-2 border-b border-sidebar-border px-3 py-2">
                <LinkStatus view={viewFields} />
                <Button
                  variant="ghost"
                  size="sm"
                  aria-expanded="true"
                  data-helm-action="hide"
                  onClick={() => toggle(false)}
                >
                  Hide
                </Button>
              </header>
            </Show>
            <Show when={statusHost()}>
              {(host) => (
                <Portal mount={host()}>
                  {/* The standalone panel's copy hides once the embedded panel's arrives, as in `[data-helm]`. */}
                  <div
                    data-helm-standalone={props.applicationAccess === true ? undefined : ""}
                    class="flex min-w-0"
                  >
                    <LinkStatus view={viewFields} />
                  </div>
                </Portal>
              )}
            </Show>
            <ChatQueue
              hostLabel="Application"
              class="space-y-2 border-b border-sidebar-border px-3 py-2 text-xs"
              marks={QUEUE_MARKS}
            />
            <SessionControls binding={binding} rows={rows} picker={chats} />
            <ExtensionDialogs requests={fields.pendingUi} respond={binding.respond} />
          </Show>
          {/* The chrome mounts Helm's toast region; without it this panel does, open or not. */}
          <Show when={!integrated}>
            <HelmToaster />
          </Show>
          <QuestionPlacements
            context={questions}
            hidden={!open()}
            relay={askRelay === null ? null : (relay?.owner ?? null)}
          />
          {askRelay === null ? null : (
            <QuestionAskDialogs
              context={questions}
              relay={askRelay}
              chatShown={chatTabShown}
              dockShown={dockForms}
            />
          )}
          {programsHost === null ? (
            <WorkspaceRegion
              workspace={workspace}
              binding={binding}
              applicationAccess={untrack(() => props.applicationAccess) ?? false}
              hidden={!open()}
              listOpen={programListOpen()}
              onListOpen={setProgramListOpen}
            />
          ) : (
            <Portal mount={programsHost}>
              {/* The standalone panel's copy hides once the embedded panel's arrives, as in `[data-helm]`. */}
              <div
                data-helm-standalone={props.applicationAccess === true ? undefined : ""}
                class="flex min-h-0 flex-1 flex-col"
              >
                <WorkspaceRegion
                  workspace={workspace}
                  binding={binding}
                  applicationAccess={untrack(() => props.applicationAccess) ?? false}
                  hidden={false}
                  listOpen={programListOpen()}
                />
              </div>
            </Portal>
          )}
          <Show when={open()}>
            <Show when={heldStart()}>
              {(notice) => (
                <HeldStartCallout
                  notice={notice()}
                  onRepair={() => {
                    const store = chatComposerStore();
                    const repair = {
                      view: binding.view,
                      select: binding.select,
                      exists: (conversationId: string) =>
                        heldRepairChatExists(conversationId, {
                          selected: binding.conversationId(),
                          loaded: rows.loaded() && !rows.loading(),
                          rowIds: rows.sessions().map((row) => row.id),
                        }),
                      unsent: (conversationId: string) =>
                        store.get(conversationId).pending.length +
                        store.sentIn(conversationId).length,
                      // A turn running: the open chat's state says it, another chat's row.
                      busy: (conversationId: string) =>
                        repair.unsent(conversationId) > 0 ||
                        (binding.conversationId() === conversationId
                          ? binding.state().connection === "running" ||
                            binding.state().classifierTurn !== null
                          : rows
                              .sessions()
                              .some((row) => row.id === conversationId && row.busy === true)),
                    };
                    if (startHeldRepair(repair, requestComposerSend, heldRepairLatch()))
                      bottom.pin();
                  }}
                />
              )}
            </Show>
            {/* The scroll-to-latest pill sits over the log, outside its fade mask. */}
            <div class="relative flex min-h-0 flex-1 flex-col">
              <div
                ref={(element: HTMLDivElement) => {
                  bottom.ref(element);
                  fades.ref(element);
                  floating.log(element);
                }}
                role="log"
                aria-live="polite"
                aria-label="Studio conversation"
                // Focusable from script: the scroll-to-latest arrow hands its focus here when it goes.
                tabindex="-1"
                data-helm-log=""
                data-fade-top={fades.top() ? "" : undefined}
                data-fade-bottom={fades.bottom() ? "" : undefined}
                style={{ "padding-bottom": `${floating.height()}px` }}
                class={`chat-messages-scroll relative flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pt-4 outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset [scrollbar-gutter:stable] ${SCROLL_FADES_CLASS} ${SEARCH_HIGHLIGHT_CLASS}`}
              >
                {/* What the follower watches grow; it fills the log, so the empty chat still centres. */}
                <div
                  ref={(element: HTMLDivElement) => {
                    bottom.content(element);
                    fades.watch(element);
                  }}
                  data-helm-log-content=""
                  class="flex flex-1 flex-col gap-3"
                  // Hidden until the composer's height is the log's padding (`measured`).
                  style={floating.measured() ? undefined : { visibility: "hidden" }}
                >
                  {logContexts(false, () => (
                    <TranscriptScrollContext value={bottom}>
                      <TranscriptSearchContext value={search}>
                        <Show
                          when={failureText(
                            viewFields.conversationFailure,
                            viewFields,
                            !integrated,
                          )}
                          fallback={
                            <Show when={viewFields.loading}>
                              <CenteredLoading label="Loading chat" />
                            </Show>
                          }
                        >
                          {/* A transient failure keeps the spinner: loading continues. */}
                          {(failure) => (
                            <CenteredFailure data-helm-conversation-failure="">
                              <Show when={viewFields.loading}>
                                <Spinner class="size-6" aria-label="Loading chat" />
                              </Show>
                              <p class="text-sm">{failure()}</p>
                            </CenteredFailure>
                          )}
                        </Show>
                        <ChatTranscript
                          container={false}
                          notices={!integrated}
                          empty={emptyChat()}
                          onLiveStatus={setLiveStatus}
                        />
                      </TranscriptSearchContext>
                    </TranscriptScrollContext>
                  ))}
                </div>
              </div>
              {/* The pill's box ends at the composer's top, so the pill sits above it. */}
              <div class="absolute inset-x-0 h-0" style={{ bottom: `${floating.height()}px` }}>
                <ScrollToLatest follower={bottom} below={fades.bottom} turns={turnCount} />
              </div>
              <Show when={search.open()}>
                <SearchBar search={search} />
              </Show>
              {/* The composer floats over the log's bottom edge; the log scrolls under it. */}
              <div
                ref={floating.row}
                style={{ "padding-right": `${floating.gutter()}px` }}
                class={FLOATING_COMPOSER_ROW_CLASS}
              >
                {composer(bottom.pin)}
              </div>
            </div>
            {/* The one live status region (EmDash Build `BuildDetails.tsx:1300-1302`), beside the
              log rather than inside its `aria-live`. */}
            <p role="status" data-helm-live-status="" class="sr-only">
              {liveStatus()}
            </p>
          </Show>
          {dockHost === null ? null : (
            <DockHost
              host={dockHost}
              dependencyChanges={dependencyChanges}
              standalone={props.applicationAccess !== true}
              binding={binding}
              controller={controller}
              rows={rows}
              chats={chats}
              turnCount={turnCount}
              loginRequired={loginRequired}
              connection={connection}
              connected={() => connected() !== null}
              bindConnect={(show) => {
                showDockConnect = show;
              }}
              replay={{
                playing: replaying,
                promptsLeft: () => {
                  const phase = replay.phase();
                  return phase.kind === "playing" && phase.left > 0;
                },
                autoplay: replay.autoplay,
                settled: replay.settled,
                name: replay.name,
                paused: replay.paused,
                setPaused: replay.setPaused,
              }}
              cardContexts={(card) => logContexts(true, card)}
              log={() =>
                logContexts(true, () => (
                  <ChatTranscript container={false} notices={false} empty={emptyChat()} />
                ))
              }
              composer={composer}
              history={historyView}
              onQuestionForms={setDockForms}
              onOpenStudio={() => {
                bottom.pin();
                focusComposer();
              }}
              onCloseSteps={() => dockActivityPanel?.close()}
            />
          )}
        </ChatProvider>
      </PanelHighlighterContext>
      <messageActions.RestoreDialog />
    </aside>
  );
}

/**
 * The standalone panel: mounts the panel alone into `element` when no project
 * application runs. Returns the dispose. The page channel is shared with the embedded panel.
 */
export function mountHelmPanel(
  element: HTMLElement,
  options: { readonly channel?: ConversationsChannel } = {},
): () => void {
  return render(() => <HelmPanel channel={options.channel} />, element);
}

/** A Karst key link's outcome: "Karst key added" with the keys' summary, else why not and Try again. */
function showLinkedKarstKeyToast(outcome: LinkedKarstKeyOutcome, retry: () => void): void {
  if (outcome.kind === "added") {
    showHelmToast({ title: "Karst key added", description: outcome.summary ?? undefined });
    return;
  }
  showHelmToast({
    variant: "error",
    title: "Karst key not added",
    // Long enough to reach Try again.
    duration: outcome.retry ? 60_000 : undefined,
    description: (
      <span class="grid justify-items-start gap-2">
        <span>{outcome.text}</span>
        {outcome.retry && <LinkedKarstKeyRetry retry={retry} />}
      </span>
    ),
  });
}

/** Try again, once: the next try shows its own toast. */
function LinkedKarstKeyRetry(props: { readonly retry: () => void }): JSX.Element {
  const [tried, setTried] = createSignal(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      disabled={tried()}
      onClick={() => {
        setTried(true);
        props.retry();
      }}
    >
      Try again
    </Button>
  );
}
