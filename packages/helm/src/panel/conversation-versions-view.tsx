// A conversation's versions and the actions under its user messages. Rewind moves the conversation
// back to before a message and returns its text to the composer; the later messages stay as a
// version. Versions lists each tip of the conversation tree; picking one moves the conversation
// there. Fork does what Rewind does in a new chat. Ported from openclaw (MIT, Copyright (c) 2026
// OpenClaw Foundation, openclaw/openclaw at 3dc7eb96a, under `ui/src/pages/chat/components/`): the
// version rows of `chat-header-session-menu-content.tsx` (`versionItems`) and
// `chat-session-versions-mobile.tsx`, the rewind confirmation of `chat-message-confirmation-view.tsx`,
// and their English strings. The catalog's dropdown menu and popover replace openclaw's menu, portal,
// placement and modal registry. On a project chat, Rewind and Fork can restore the project to the
// revision that was latest when the message was sent (`rewindRevision`), first.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import {
  Button,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@karst/catalog";
import { showHelmToast } from "./helm-toaster";
import { createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js";

import type { HelmUserMessage } from "@karst/chat/state";
import type { UserMessageActions, UserMessageFold } from "@karst/chat/user-message-actions";
import { type ConversationControls, transitionBlock } from "./conversation-controls";
import {
  conversationVersions,
  droppedAttachments,
  restoreNotice,
  openConfirmation,
  restoreOffer,
  restoreThenMove,
  restoreThenMoveToasts,
  rewindRevision,
  userMessageEntries,
  type ConversationVersion,
  type MoveResult,
  type RestoreOffer,
} from "./conversation-versions";
import { HelmIcon } from "./helm-icons";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import {
  historyPageChannel,
  type HistoryChannel,
  type HistoryCommandResult,
} from "./history-channel";
import { RestoreConfirmDialog } from "./history-restore-confirm";
import {
  createRestoreQuestion,
  readRevisionsTo,
  restoreRequest,
  runRestore,
} from "./history-restore";
import { revisionPages } from "./history-undo";
import { readBrowserStored, writeBrowserStored } from "./storage";
import type { HelmBinding } from "./use-helm";

/** A per-browser choice, as openclaw's `openclaw:skip-rewind-confirm`. */
const SKIP_REWIND_CONFIRM = "karst.helm.skip-rewind-confirm";

export type VersionsBinding = Pick<HelmBinding, "state" | "stateFields" | "command" | "fork">;

/**
 * Runs a version change (`move` names a rewind or fork), after the project `restore` when one is
 * given; a refusal shows as a toast, as History's outcomes do. `failed` titles a refused change.
 */
async function run(
  failed: string,
  request: () => Promise<MoveResult>,
  restored?: HelmUserMessage,
  restore: (() => Promise<HistoryCommandResult | null>) | null = null,
  move: "rewind" | "fork" = "rewind",
): Promise<void> {
  const result = await restoreThenMove(restore, request);
  for (const toast of restoreThenMoveToasts(result, failed, move)) showHelmToast(toast);
  if (result.move?.ok !== true) return;
  // The text returns to the composer; the message's attachments stay on its branch.
  const notice = restored === undefined ? null : restoreNotice(droppedAttachments(restored));
  if (notice !== null) showHelmToast({ variant: "warning", title: notice });
}

const UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ["year", 31_536_000_000],
  ["month", 2_592_000_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

function relativeTime(at: string): string {
  const diff = Date.parse(at) - Date.now();
  if (Number.isNaN(diff)) return "";
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of UNITS)
    if (Math.abs(diff) >= size) return format.format(Math.round(diff / size), unit);
  return "just now";
}

function versionMeta(version: ConversationVersion): string {
  const count = `${String(version.messageCount)} ${version.messageCount === 1 ? "message" : "messages"}`;
  const time = version.active ? "" : relativeTime(version.updatedAt);
  return [version.active ? "Current version" : "", count, time].filter(Boolean).join(" · ");
}

/**
 * The header's Versions menu. It shows only when the conversation has more than one version and
 * its policy allows moving between them.
 */
export function VersionsMenu(props: {
  readonly binding: VersionsBinding;
  readonly controls: () => ConversationControls;
}): JSX.Element {
  const versions = createMemo(() => conversationVersions(props.binding.stateFields.tree));
  const blocked = (): string => transitionBlock(props.binding.stateFields);
  const pick = (leafEntryId: string): void => {
    const version = versions().find((item) => item.leafEntryId === leafEntryId);
    if (version === undefined || version.active || blocked() !== "") return;
    void run("Couldn't switch versions", () =>
      props.binding.command({ type: "navigate_tree", entryId: leafEntryId }),
    );
  };
  return (
    <Show when={props.controls().navigateTree && versions().length > 1}>
      <DropdownMenu placement="bottom-end">
        <Tooltip placement="bottom">
          <TooltipTrigger
            as={(trigger: Record<string, unknown>) => (
              <DropdownMenuTrigger as={Button} variant="ghost" size="icon-sm" {...trigger} />
            )}
            aria-label={`Versions, ${String(versions().length)}`}
            data-helm-action="versions"
          >
            <HelmIcon name="git-branch" class="size-4" />
          </TooltipTrigger>
          <TooltipContent {...HELM_OVERLAY_MARKS}>
            Versions ({String(versions().length)})
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent {...HELM_OVERLAY_MARKS} data-helm-versions="" class="w-72">
          <DropdownMenuLabel>
            Earlier copies of this chat, saved when you rewind. You can return to one here.
          </DropdownMenuLabel>
          <Show when={blocked()}>
            {(reason) => <DropdownMenuLabel role="status">{reason()}</DropdownMenuLabel>}
          </Show>
          <div class="max-h-80 overflow-y-auto">
            <DropdownMenuRadioGroup
              value={versions().find((version) => version.active)?.leafEntryId ?? ""}
              onChange={pick}
            >
              <For each={versions()} keyed={(version: ConversationVersion) => version.leafEntryId}>
                {(version) => (
                  <DropdownMenuRadioItem
                    value={version().leafEntryId}
                    disabled={!version().active && blocked() !== ""}
                    data-helm-version={version().leafEntryId}
                    class="h-auto py-1.5"
                  >
                    <span class="min-w-0 flex-1">
                      <span class="block truncate">{version().headline || "Untitled version"}</span>
                      <span class="block text-xs text-muted-foreground">
                        {versionMeta(version())}
                      </span>
                    </span>
                  </DropdownMenuRadioItem>
                )}
              </For>
            </DropdownMenuRadioGroup>
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    </Show>
  );
}

/** An icon button that opens a popover and names itself in a tooltip (as `route-picker.tsx`). */
function PopoverIconTrigger(props: {
  readonly label: string;
  readonly tip: string;
  readonly blocked: boolean;
  readonly action: string;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <Tooltip placement="bottom">
      <TooltipTrigger
        as={(trigger: Record<string, unknown>) => (
          <PopoverTrigger as={Button} variant="ghost" size="icon-xs" {...trigger} />
        )}
        aria-label={props.label}
        aria-disabled={props.blocked ? "true" : undefined}
        data-helm-action={props.action}
        class="rounded-full text-muted-foreground aria-disabled:opacity-60"
      >
        {props.children}
      </TooltipTrigger>
      <TooltipContent {...HELM_OVERLAY_MARKS}>{props.tip}</TooltipContent>
    </Tooltip>
  );
}

/** Shows all of a long message or its first lines: the first control in the message's tab. */
function FoldButton(props: { readonly fold: UserMessageFold }): JSX.Element {
  const label = (): string => (props.fold.open ? "Show less" : "Show more");
  return (
    <Tooltip placement="bottom">
      <TooltipTrigger
        as={Button}
        variant="ghost"
        size="icon-xs"
        aria-label={label()}
        aria-expanded={props.fold.open ? "true" : "false"}
        data-helm-action="fold-message"
        onClick={() => props.fold.toggle()}
        class="rounded-full text-muted-foreground"
      >
        <HelmIcon name={props.fold.open ? "chevron-up" : "chevron-down"} class="size-3.5" />
      </TooltipTrigger>
      <TooltipContent {...HELM_OVERLAY_MARKS}>{label()}</TooltipContent>
    </Tooltip>
  );
}

/** What a message action's confirmation says and does. */
interface ConfirmCopy {
  readonly label: string;
  readonly action: string;
  readonly icon: "rotate-ccw" | "git-fork";
  readonly question: string;
  readonly detail: string;
  readonly confirm: string;
  /** The restore checkbox's line, given how many revisions it reverts. */
  readonly reverts: (count: number) => string;
}

const reverts = (count: number): string =>
  `Reverts ${String(count)} ${count === 1 ? "revision" : "revisions"}`;

const REWIND: ConfirmCopy = {
  label: "Rewind to here",
  action: "rewind",
  icon: "rotate-ccw",
  question: "Rewind to before this message?",
  detail: "Its text returns to the composer. The later messages stay in Versions.",
  confirm: "Rewind",
  reverts: (count) => `${reverts(count)}.`,
};

const FORK: ConfirmCopy = {
  label: "Fork from here",
  action: "fork-entry",
  icon: "git-fork",
  question: "Fork from before this message?",
  detail: "A new chat starts from before this message.",
  confirm: "Fork",
  reverts: (count) => `${reverts(count)} in every chat.`,
};

/**
 * Rewind or Fork with openclaw's confirmation. Rewind's "Don't ask again" skips it later; Fork asks
 * only to offer the project restore (`openConfirmation`). While a revision is offered, the
 * checkbox shows, unchecked and disabled until `plan` answers.
 */
function ConfirmAction(props: {
  readonly copy: ConfirmCopy;
  readonly tip: string;
  readonly blocked: string;
  readonly skippable: boolean;
  readonly opening: (skip: boolean) => { readonly confirm: boolean; readonly offer: string | null };
  readonly plan: (revisionId: string) => Promise<RestoreOffer | null>;
  readonly onConfirm: (restore: RestoreOffer | null) => void;
}): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [remember, setRemember] = createSignal(false);
  // undefined while `plan` reads; null when it offers no restore.
  const [offer, setOffer] = createSignal<RestoreOffer | null | undefined>(null);
  const [restore, setRestore] = createSignal(false);
  let opened = 0;
  return (
    <Popover
      placement="bottom-end"
      open={open()}
      onOpenChange={(next: boolean) => {
        if (!next) return setOpen(false);
        if (props.blocked !== "") return;
        const opening = props.opening(
          !props.skippable || readBrowserStored(SKIP_REWIND_CONFIRM) === "1",
        );
        if (!opening.confirm) return props.onConfirm(null);
        const current = ++opened;
        setRemember(false);
        setRestore(false);
        setOffer(opening.offer === null ? null : undefined);
        setOpen(true);
        if (opening.offer !== null)
          void props.plan(opening.offer).then((planned) => {
            if (current === opened) setOffer(planned);
          });
      }}
    >
      <PopoverIconTrigger
        label={props.copy.label}
        tip={props.tip}
        blocked={props.blocked !== ""}
        action={props.copy.action}
      >
        <HelmIcon name={props.copy.icon} class="size-3.5" />
      </PopoverIconTrigger>
      <PopoverContent
        data-helm-overlay=""
        aria-label={props.copy.question}
        class="w-64 space-y-3 p-3 text-sm"
      >
        <div class="space-y-1">
          <p class="font-medium">{props.copy.question}</p>
          <p class="text-xs text-muted-foreground">{props.copy.detail}</p>
        </div>
        <Show when={offer() !== null}>
          <div class="space-y-1">
            <Checkbox
              checked={restore()}
              onChange={setRestore}
              disabled={offer() === undefined}
              class="text-xs"
              data-helm-action="restore-project"
            >
              Also restore the project to before this message
            </Checkbox>
            <Show when={offer()}>
              {(planned) => (
                <p class="pl-6 text-xs text-muted-foreground">
                  {props.copy.reverts(planned().reverted)}
                </p>
              )}
            </Show>
          </div>
        </Show>
        <Show when={props.skippable}>
          <Checkbox checked={remember()} onChange={setRemember} class="text-xs">
            Don't ask again
          </Checkbox>
        </Show>
        <div class="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            data-helm-action={`${props.copy.action}-confirm`}
            onClick={() => {
              setOpen(false);
              // The chat may have become busy while the confirmation was open.
              if (props.blocked !== "") return;
              if (remember()) writeBrowserStored(SKIP_REWIND_CONFIRM, "1");
              const planned = offer();
              props.onConfirm(restore() && planned ? planned : null);
            }}
          >
            {props.copy.confirm}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The message actions for the transcript, and the one project-restore dialog the panel mounts. */
export interface MessageActions {
  readonly actions: UserMessageActions;
  readonly RestoreDialog: () => JSX.Element;
}

/**
 * Rewind and Fork under each user message on the conversation's current path. A message the tree
 * does not list yet (it is still being sent) has none. `history` serves the project restore; the
 * page's history channel by default. While a project restore and its move run, every message's
 * Rewind and Fork wait.
 */
export function createUserMessageActions(
  binding: VersionsBinding,
  controls: () => ConversationControls,
  history?: HistoryChannel,
): MessageActions {
  const entries = createMemo(() => userMessageEntries(binding.stateFields.tree));
  const [running, setRunning] = createSignal(false);
  const blocked = (): string =>
    running() ? "The project is being restored." : transitionBlock(binding.stateFields);
  const channel = history ?? historyPageChannel();
  if (history === undefined) onCleanup(() => channel.close());
  // The latest accepted revision; undefined until history status arrives.
  const [latest, setLatest] = createSignal<string | null | undefined>(undefined);
  // After mount: the page channel replays a cached status at subscribe.
  onSettled(() =>
    channel.subscribe((status) => setLatest(status.latest?.acceptedRevisionId ?? null)),
  );
  const opening = (entryId: string, skip: boolean) =>
    openConfirmation({
      restoreProject: controls().restoreProject,
      record: rewindRevision(binding.state().tree, entryId),
      latest: latest(),
      skip,
    });
  const read = revisionPages(channel.send);
  const plan = async (revisionId: string): Promise<RestoreOffer | null> => {
    const listed = await readRevisionsTo(read, revisionId);
    return listed === null ? null : restoreOffer(listed, revisionId);
  };
  // The project restore's confirmation, when the server asks one.
  const question = createRestoreQuestion();
  const [sending, setSending] = createSignal(false);
  const restoreTo = (offer: RestoreOffer) => async (): Promise<HistoryCommandResult | null> => {
    const outcome = await runRestore(
      restoreRequest({ kind: "revision", selector: offer.target }, offer.latest),
      {
        send: async (request) => {
          setSending(true);
          const result = await channel.send(request);
          setSending(false);
          return result;
        },
        ask: question.ask,
      },
    );
    question.close();
    return outcome;
  };
  /** Rewinds or forks at `entryId`, after restoring `offer`; every action waits meanwhile. */
  const move = async (
    kind: "rewind" | "fork",
    entryId: string,
    message: HelmUserMessage,
    offer: RestoreOffer | null,
  ): Promise<void> => {
    if (offer !== null) setRunning(true);
    try {
      await run(
        kind === "rewind" ? "Couldn't rewind" : "Couldn't fork this chat",
        () =>
          kind === "rewind"
            ? binding.command({ type: "navigate_tree", entryId })
            : binding.fork(entryId),
        message,
        offer === null ? null : restoreTo(offer),
        kind,
      );
    } finally {
      if (offer !== null) setRunning(false);
    }
  };
  const actions: UserMessageActions = (message, fold) => {
    const entryId = (): string | undefined => entries().get(message().timestamp);
    const moves = (): boolean =>
      entryId() !== undefined && (controls().navigateTree || controls().fork);
    const folds = (): UserMessageFold | null => fold?.() ?? null;
    // The actions sit in a tab hanging from the bubble's bottom-right corner, in its fill and border;
    // its top row covers the bubble's bottom border under it. It takes no height on a fine pointer, so
    // the bubble keeps its usual spacing and the tab covers what follows while shown; a coarse
    // pointer shows it always, so there it takes room. Hidden, it is transparent and lets the
    // pointer through, but Tab still reaches its buttons, and focus in it shows it. It fades in and
    // takes the pointer at once while the message is hovered (the tab is inside it). After the
    // pointer left it stays, taking the pointer, for 250 ms (`pointer-events` changes after the
    // delay in no time, opacity fades after it), so the pointer can still reach it. Reduced motion
    // keeps the 250 ms without the fades. A
    // host's fold of a long message comes first in it, and shows it also where nothing else applies.
    return (
      <Show when={moves() || folds() !== null}>
        <div
          data-helm-message-actions=""
          class="pointer-events-none relative z-[1] h-0 opacity-0 [transition-property:opacity,pointer-events] [transition-duration:150ms,0s] transition-discrete delay-250 group-hover/user:pointer-events-auto group-hover/user:opacity-100 group-hover/user:delay-0 focus-within:pointer-events-auto focus-within:opacity-100 focus-within:delay-0 has-[[data-expanded]]:pointer-events-auto has-[[data-expanded]]:opacity-100 has-[[data-expanded]]:delay-0 motion-reduce:[transition-duration:0s] pointer-coarse:pointer-events-auto pointer-coarse:h-[29px] pointer-coarse:opacity-100"
        >
          <div class="absolute -top-px right-0 flex items-center gap-0.5 rounded-b-[14px] border-x border-b border-border bg-[var(--chat-message-fill,var(--color-background))] px-[2px] pt-[3px] pb-[2px]">
            <Show when={folds()}>{(shown) => <FoldButton fold={shown()} />}</Show>
            <Show when={moves() && controls().navigateTree}>
              <ConfirmAction
                copy={REWIND}
                tip={blocked() || REWIND.label}
                blocked={blocked()}
                skippable
                opening={(skip) => opening(entryId()!, skip)}
                plan={plan}
                onConfirm={(offer) => void move("rewind", entryId()!, message(), offer)}
              />
            </Show>
            <Show when={moves() && controls().fork}>
              <ConfirmAction
                copy={FORK}
                tip={blocked() || "Fork from here: a new chat from before this message"}
                blocked={blocked()}
                skippable={false}
                opening={(skip) => opening(entryId()!, skip)}
                plan={plan}
                onConfirm={(offer) => void move("fork", entryId()!, message(), offer)}
              />
            </Show>
          </div>
        </div>
      </Show>
    );
  };
  return {
    actions,
    RestoreDialog: () => (
      <RestoreConfirmDialog
        open={question.question() !== null}
        title="Project restore needs confirmation"
        description="Answer what the restore asks before it goes on."
        assessment={question.assessment()}
        confirmLabel="Continue"
        holdLabel="Continue"
        busy={sending()}
        loading={sending()}
        actionAttribute="data-helm-action"
        confirmAction="confirm-project-restore"
        cancelAction="cancel-project-restore"
        onConfirm={(answer) => {
          if (answer !== null) question.answer(answer);
        }}
        onCancel={() => question.answer(null)}
      />
    ),
  };
}
