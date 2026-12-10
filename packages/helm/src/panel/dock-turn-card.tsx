// The collapsed dock's pane as a turn's card: while the last turn runs with a card, or its
// finished card holds (`dockPaneRole`, `dockHold`), the pane shows this in place of the folded
// composer's field, in the card's fill. It is the transcript card's header (`ActivityCardHeader`)
// over one line (`dockCardText`) and a row of buttons that sits where the composer's control row
// does: Stop keeps the composer's place, and the main button (`dockCardPrimary`: Steer, Reply
// once finished, Answer while a question waits, Replay in a replay) covers the composer's send
// buttons, so the swap moves nothing under the pointer. A finished turn's Deploy status takes the
// line's place while it has one.
//
// Example: a turn under a plan, on its second task of five:
//
//   (icon) Build the recipe list                 54s
//          (mark) Adding the form · 2 of 5
//   [Steps]                          (Stop) [Steer]
//
// `DockPaneCard` is the dock host's: the card with "Steps" in Helm's side panel.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.
import type { JSX } from "@solidjs/web";
import { Button, ShimmerText } from "@karst/catalog";
import {
  ActivityCardActions,
  ActivityCardHeader,
  ActivityCardRetryError,
  ActivityGlyph,
} from "@karst/chat/activity-list";
import type { ActivityTurn } from "@karst/chat/activity-model";
import { createPageVisibility, TaskMark } from "@karst/chat/task-list";
import { ActivityPanelContext, useTurnPanelContent } from "@karst/chat/transcript";
import { TurnRevisionActionsContext } from "@karst/chat/turn-revision-actions";
import { createMemo, createUniqueId, Show, useContext } from "solid-js";

import {
  dockCardPrimary,
  dockPaneCardText,
  type DockCardPrimary,
  type DockCardText,
} from "./dock-model";

/** A replay playing the card's turn: its Pause takes Stop's place. */
export interface DockCardReplay {
  readonly paused: boolean;
  readonly onPause: () => void;
}

export interface DockTurnCardProps {
  /** The conversation's last shown turn, or a send's placeholder (`dockSentTurn`). */
  readonly turn: ActivityTurn;
  /** Steer on a running turn, Reply on a finished one: the pane goes back to the composer. */
  readonly onCompose: () => void;
  /** The running turn can be stopped (`ChatController.stoppable`). */
  readonly stoppable: boolean;
  readonly onStop: () => void;
  /** "Steps": the turn's steps, where the host shows them; none without it. */
  readonly onSteps?: (() => void) | undefined;
  /**
   * The title, the answer's line and Answer: the open card, whose log ends at the answer or the
   * question, and whose columns focus this turn.
   */
  readonly onOpen: () => void;
  /** A question waits for the person: the main button is Answer. */
  readonly waiting?: boolean | undefined;
  readonly replay?: DockCardReplay | undefined;
}

const PRIMARY: Readonly<
  Record<DockCardPrimary, { readonly label: string; readonly title: string }>
> = {
  replay: { label: "Replay", title: "Show the replay's controls" },
  answer: { label: "Answer", title: "Open the question" },
  steer: { label: "Steer", title: "Steer the running turn" },
  reply: { label: "Reply", title: "Write a reply" },
};

/** Two card texts that say the same. */
function sameText(a: DockCardText, b: DockCardText): boolean {
  const [x, y] = [a.line, b.line] as (Record<string, unknown> | null)[];
  return (
    a.title === b.title &&
    (x === y ||
      (x != null &&
        y != null &&
        Object.keys(x).length === Object.keys(y).length &&
        Object.keys(x).every((key) => x[key] === y[key])))
  );
}

/**
 * The pane's card: header, one line, and the buttons. It fills the box its host gives it. A
 * streamed delta gives it a new turn, and its host a new `replay`: the card reads them through
 * memos, so a delta that leaves what the card says alone re-applies no button's props.
 */
export function DockTurnCard(props: DockTurnCardProps): JSX.Element {
  const titleId = createUniqueId();
  const text = createMemo((): DockCardText => dockPaneCardText(props.turn), { equals: sameText });
  const live = createMemo(() => props.turn.live);
  const replaying = createMemo(() => props.replay !== undefined);
  const paused = createMemo(() => props.replay?.paused === true);
  const line = (): DockCardText["line"] => text().line;
  const task = () => {
    const shown = line();
    return shown?.kind === "task" ? shown : undefined;
  };
  const progress = () => {
    const shown = line();
    return shown?.kind === "progress" ? shown : undefined;
  };
  const answer = () => {
    const shown = line();
    return shown?.kind === "answer" ? shown : undefined;
  };
  // The task's mark turns only on a shown page (`TaskMark` reads `data-moving` on its group).
  const visible = createPageVisibility();
  const primary = createMemo((): DockCardPrimary =>
    dockCardPrimary({ live: live(), waiting: props.waiting === true, replaying: replaying() }),
  );
  // Deploy's line for the revision a finished turn saved (`ActivityCard` shows it under its footer).
  const revisionActions = useContext(TurnRevisionActionsContext);
  const savedRevision = (): string | null =>
    revisionActions === null || live() ? null : props.turn.savedRevision;
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      data-helm-dock-turn-card={props.turn.key}
      data-activity-state={props.turn.icon}
      class="flex h-full min-w-0 flex-col px-[17px] pt-3 pb-3 text-foreground"
    >
      {/* A status under the header hides the line it stands in for. */}
      <div class="flex min-h-0 flex-1 flex-col justify-center px-2 text-[15px] font-medium [&:has([data-helm-dock-card-status]_p)_[data-helm-dock-card-yields]]:hidden">
        <ActivityCardHeader
          turn={props.turn}
          title={text().title}
          titleId={titleId}
          shimmer={props.turn.live && props.turn.plan === null}
          oneLine
          onTitle={() => props.onOpen()}
        />
        <Show when={task()}>
          {(shown) => (
            <p
              data-helm-dock-card-line="task"
              data-moving={visible() ? "" : undefined}
              aria-live="off"
              class="group/tasks mt-0.5 flex min-w-0 items-center gap-2 pl-[25px] text-sm font-normal text-muted-foreground"
            >
              <TaskMark state="active" />
              <span class="min-w-0 truncate">
                <ShimmerText>{shown().label}</ShimmerText>
              </span>
              <span class="shrink-0 tabular-nums">{`· ${shown().position}`}</span>
            </p>
          )}
        </Show>
        <Show when={progress()}>
          {(shown) => (
            <p
              data-helm-dock-card-line="progress"
              data-helm-dock-card-yields=""
              class="mt-0.5 truncate pl-6 text-sm font-normal tabular-nums text-muted-foreground"
            >
              {shown().text}
            </p>
          )}
        </Show>
        <Show when={answer()}>
          {(shown) => (
            <Button
              variant="unstyled"
              data-helm-dock-card-action="open"
              data-helm-dock-card-yields=""
              title="Open chat"
              onClick={() => props.onOpen()}
              class="mt-0.5 h-auto w-full min-w-0 justify-start rounded-sm px-0 pl-6 text-sm font-normal text-muted-foreground transition-colors duration-150 hover:text-foreground"
            >
              <span class="min-w-0 truncate">{shown().text}</span>
            </Button>
          )}
        </Show>
        <div
          data-helm-dock-card-status=""
          class="min-w-0 pl-6 [&_p]:mt-0.5 [&_p]:truncate [&_p]:text-start [&_p]:text-sm"
        >
          <Show when={savedRevision()}>{(revision) => revisionActions?.status(revision)}</Show>
          <ActivityCardRetryError turn={props.turn} />
        </div>
      </div>
      <div class="flex min-h-8 shrink-0 items-center gap-1.5">
        <Show when={props.onSteps}>
          {(onSteps) => (
            <Button
              variant="unstyled"
              size="sm"
              data-helm-dock-card-action="steps"
              aria-describedby={titleId}
              onClick={() => onSteps()()}
              class="shrink-0 gap-1 rounded-full border border-border px-3 text-foreground transition-[background-color,color,scale] duration-150 hover:bg-muted active:scale-[0.96]"
            >
              <ActivityGlyph name="panel" size={14} class="shrink-0" />
              Steps
            </Button>
          )}
        </Show>
        <div class="ms-auto flex min-w-0 items-center gap-1.5">
          <ActivityCardActions turn={props.turn} />
          <Show when={replaying()}>
            <Button
              variant="unstyled"
              size="icon-sm"
              data-helm-dock-card-action="pause"
              aria-label={paused() ? "Resume replay" : "Pause replay"}
              title={paused() ? "Resume replay" : "Pause replay"}
              onClick={() => props.replay?.onPause()}
              class="shrink-0 rounded-full text-foreground hover:bg-muted"
            >
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" class="size-3.5">
                <Show
                  when={paused()}
                  fallback={
                    <>
                      <rect x="5" y="4" width="5" height="16" rx="1.5" />
                      <rect x="14" y="4" width="5" height="16" rx="1.5" />
                    </>
                  }
                >
                  <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5Z" />
                </Show>
              </svg>
            </Button>
          </Show>
          <Show when={!replaying() && live() && props.stoppable}>
            {/* The composer's Stop, in its place. */}
            <Button
              variant="unstyled"
              size="icon-sm"
              data-helm-dock-card-action="stop"
              data-helm-action="abort"
              aria-label="Stop response"
              title="Stop response"
              onClick={() => props.onStop()}
              class="shrink-0 rounded-full text-destructive hover:bg-destructive/10"
            >
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" class="size-3">
                <rect x="3" y="3" width="18" height="18" rx="3" />
              </svg>
            </Button>
          </Show>
          {/* As wide as the composer's two send buttons and their gap, which it covers. */}
          <Button
            variant="unstyled"
            size="sm"
            data-helm-dock-card-action="compose"
            data-helm-dock-card-primary=""
            title={PRIMARY[primary()].title}
            onClick={() => (primary() === "answer" ? props.onOpen() : props.onCompose())}
            class="w-[70px] shrink-0 rounded-full border border-border px-0 text-foreground transition-[background-color,color,scale] duration-150 hover:bg-muted active:scale-[0.96]"
          >
            {PRIMARY[primary()].label}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * The pane's card under the log's contexts: "Steps" shows the turn in Helm's side panel
 * (`ActivityPanelContext`, the dock's own) as a transcript card's does, while the panel has room.
 * The panel keeps the turn it opened on: `current` reads that turn by key after the pane moved to
 * a later one.
 */
export function DockPaneCard(
  props: Omit<DockTurnCardProps, "onSteps"> & {
    /** The conversation's turn of this key now; undefined once it left. */
    readonly current: (key: string) => ActivityTurn | undefined;
  },
): JSX.Element {
  const panel = useContext(ActivityPanelContext);
  const content = useTurnPanelContent(null);
  let root: HTMLDivElement | undefined;
  const steps = (): void => {
    if (panel === null) return;
    const key = props.turn.key;
    const current = props.current;
    let last = props.turn;
    const turn = (): ActivityTurn => (last = current(key) ?? last);
    panel.view(
      key,
      content(turn),
      // Back to this turn's Steps while the pane still shows it; else the panel's own fallback.
      () =>
        root
          ?.querySelector<HTMLElement>(
            `[data-helm-dock-turn-card="${CSS.escape(key)}"] [data-helm-dock-card-action="steps"]`,
          )
          ?.focus(),
      () => turn().live,
    );
  };
  return (
    <div
      ref={(element: HTMLDivElement) => {
        root = element;
      }}
      class="contents"
    >
      <DockTurnCard
        turn={props.turn}
        onCompose={props.onCompose}
        stoppable={props.stoppable}
        onStop={props.onStop}
        onOpen={props.onOpen}
        waiting={props.waiting}
        replay={props.replay}
        onSteps={panel !== null && panel.available() ? steps : undefined}
      />
    </div>
  );
}
