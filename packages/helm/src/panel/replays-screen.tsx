// karstbox's replays (D2, D21): the dock Connect tab's Replays sub-tab, or the Project panel's
// Replays dialog, shows a screen with the page's curated replays (`KarstboxPageState.replays`) as
// cards in a grid, two across and two down where the screen is 576 px wide, filling the panel's height:
// each with its logo or a placeholder picture, its title, description, turns and recorded model's short name,
// and a dashed placeholder in each slot no replay fills. Picking one loads it (`replay-pick.ts`): an edited project asks first
// (Download backup, Cancel, Replace), and a running turn asks before the load ends it. The running
// service loads it in place when it can, and this Helm opens the replay's chat (`replay-mode.ts`);
// otherwise the page restarts the service and the next Helm opens it.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.
import type { JSX } from "@solidjs/web";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  Button,
  Callout,
  Spinner,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@karst/catalog";
import type {
  KarstboxBridge,
  KarstboxBridgeHostElement,
  KarstboxPageState,
} from "@karst/client-runtime/karstbox-bridge";
import { createEffect, createSignal, For, onCleanup, Show, untrack } from "solid-js";

import { NoteText } from "./diagnostic-text";
import { HelmIcon } from "./helm-icons";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { requestProjectionNavigationV1 } from "./projection-page-links";
import {
  createKarstboxProjectChannel,
  projectConfirmText,
  readProjectFresh,
  type ProjectChannel,
} from "./project-channel";
import {
  IDLE_PICK,
  pickAfterFresh,
  pickAfterReport,
  pickAfterResult,
  replayModelName,
  type ReplayPick,
} from "./replay-pick";
import { ConfirmDialog } from "./settings-confirm";

/** The page bridge the shell hands Helm's chrome host; null outside a framed karstbox editor. */
export function helmKarstboxBridge(): KarstboxBridge | null {
  if (typeof document === "undefined") return null;
  return (
    document.querySelector<KarstboxBridgeHostElement>("[data-helm-chrome]")?.karstboxBridge ?? null
  );
}

/** The app's document address, as `replayLoads` moves it. */
export interface ReplayApp {
  /** The path, search and hash. */
  path(): string;
  /** Asks the app's Router to go to `path`; false when no Router took it. */
  navigate(path: string): boolean;
  /** Replaces the document with `path`'s: Helm reloads. */
  replace(path: string): void;
}

/** This document's app. */
export function documentApp(document: Document): ReplayApp {
  const location = document.location;
  return {
    path: () => location.pathname + location.search + location.hash,
    navigate: (path) => requestProjectionNavigationV1(document, path),
    replace: (path) => location.replace(new URL(path, location.origin).href),
  };
}

/**
 * karstbox's loads in place for replay mode (`ReplayModeOptions.loads`): each `replay-status`
 * `loaded`, once the app is at `/`, as a replaced project opens. The app's Router moves it there;
 * without one that takes it the document is replaced at `/`, and the next Helm opens the replay
 * as after a restart (no conversation exists).
 */
export function replayLoads(
  bridge: Pick<KarstboxBridge, "onReport">,
  app: ReplayApp,
): (listener: (load: object) => void) => () => void {
  // A `loaded` answers this editor's own pick, so it is never held; held reports are Settings' to
  // show.
  return (listener) =>
    bridge.onReport(
      (report) => {
        if (report.action !== "replay-status" || report.outcome !== "loaded") return;
        if (app.path() === "/" || app.navigate("/")) listener(report);
        else app.replace("/");
      },
      { held: false },
    );
}

/**
 * One place's replays (the dock's Connect tab, the Project panel's dialog): the page's list,
 * whether the Project panel's dialog is open, and the pick in progress. Call it under the place's
 * owner; without a bridge it lists none. A pick loaded in place stays `opening` until `ready`
 * (the replay's chat is open, `ReplayMode.ready`); without it, it ends at once.
 */
export function createReplayPicker(
  bridge: KarstboxBridge | null,
  {
    project = bridge === null ? null : createKarstboxProjectChannel({ bridge }),
    fresh = () => readProjectFresh(),
    ready = () => true,
  }: {
    readonly project?: Pick<ProjectChannel, "replay" | "onReport"> | null;
    readonly fresh?: () => Promise<boolean>;
    readonly ready?: (() => boolean) | undefined;
  } = {},
) {
  const [page, setPage] = createSignal<KarstboxPageState | null>(bridge?.state() ?? null, {
    ownedWrite: true,
  });
  if (bridge !== null) onCleanup(bridge.subscribe(setPage));
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  const [pick, setPick] = createSignal<ReplayPick>(IDLE_PICK, { ownedWrite: true });
  const busy = (): boolean =>
    pick().kind === "checking" || pick().kind === "loading" || pick().kind === "opening";
  createEffect(
    () => pick().kind === "opening" && ready(),
    (opened) => {
      if (opened) setPick(IDLE_PICK);
    },
  );
  // A load whose scenario did not arrive changed nothing: back to the list (its toast says why).
  // One loaded in place closes the screen: the replay's chat opens. `edited` asks first. Only this
  // pick's live answers count, so the reports held for Settings' toasts stay held.
  if (project !== null)
    onCleanup(
      project.onReport(
        (report) => {
          const current = untrack(pick);
          const next = pickAfterReport(current, report);
          if (next === current) return;
          setPick(next);
          if (report.action === "replay-status" && report.outcome === "loaded") setOpen(false);
        },
        { held: false },
      ),
    );
  const load = async (
    replay: string,
    backup: boolean,
    confirmed: boolean,
    endRuns: boolean,
  ): Promise<void> => {
    if (project?.replay === undefined) return;
    setPick({ kind: "loading", replay, backup, confirmed });
    setPick(
      pickAfterResult(
        replay,
        backup,
        confirmed,
        await project.replay(replay, backup, confirmed, endRuns),
      ),
    );
  };
  return {
    /** The listed replays; none under a forced starter or before the page reported. */
    offered: () => page()?.replays?.offered ?? [],
    open,
    setOpen,
    pick,
    busy,
    async choose(replay: string): Promise<void> {
      if (busy()) return;
      setPick({ kind: "checking", replay });
      const next = pickAfterFresh(replay, await fresh().catch(() => false));
      if (next.kind === "loading") await load(replay, false, false, false);
      else setPick(next);
    },
    /** The edited project's answer: Replace, with a backup first when `backup`; confirmed. */
    replace(backup: boolean): void {
      const current = pick();
      if (current.kind === "confirm") void load(current.replay, backup, true, false);
    },
    /** The running turn's answer: end it and load. */
    endRuns(): void {
      const current = pick();
      if (current.kind === "runs")
        void load(current.replay, current.backup, current.confirmed, true);
    },
    cancel(): void {
      if (!busy()) setPick(IDLE_PICK);
    },
  };
}
export type ReplayPicker = ReturnType<typeof createReplayPicker>;

/** The grid's slots: two across, two down. */
const REPLAY_SLOTS = 4;

/**
 * A replay card's picture: its logo, else a placeholder, an app window's outline. The logo is an
 * `<img>`, never inline markup, so none of its script runs here. While its replay loads, a
 * spinner covers it; it fades in after 250 ms, so a quick load shows nothing and the card keeps its
 * size either way.
 */
function ReplayPicture(props: {
  readonly logo: string | undefined;
  readonly loading: boolean;
}): JSX.Element {
  return (
    <span class="relative flex w-2/5 shrink-0 items-center justify-center bg-gradient-to-br from-muted to-muted/40 text-muted-foreground/45 transition-colors group-hover:text-muted-foreground/70">
      <Show when={props.logo} fallback={<ReplayPlaceholder />}>
        {(logo) => (
          <img
            src={logo()}
            alt=""
            draggable={false}
            class="absolute inset-0 size-full object-contain p-4"
          />
        )}
      </Show>
      <Show when={props.loading}>
        <span
          role="status"
          class="absolute inset-0 flex items-center justify-center gap-2 bg-background/75 text-xs text-foreground backdrop-blur-[2px] animate-in fade-in-0 duration-200 [animation-delay:250ms] [animation-fill-mode:both]"
        >
          <Spinner class="size-4" />
          Loading…
        </span>
      </Show>
    </span>
  );
}

/** A replay card's picture without a logo: an app window's outline. */
function ReplayPlaceholder(): JSX.Element {
  return (
    <svg viewBox="0 0 120 72" fill="none" aria-hidden="true" class="size-auto w-3/4 max-w-32">
      <rect x="1" y="1" width="118" height="70" rx="6" stroke="currentColor" stroke-width="2" />
      <path d="M1 14h118" stroke="currentColor" stroke-width="2" />
      <circle cx="9" cy="7.5" r="2" fill="currentColor" />
      <circle cx="16" cy="7.5" r="2" fill="currentColor" />
      <circle cx="23" cy="7.5" r="2" fill="currentColor" />
      <rect x="10" y="24" width="40" height="6" rx="3" fill="currentColor" />
      <rect x="10" y="36" width="28" height="4" rx="2" fill="currentColor" opacity="0.6" />
      <rect x="10" y="48" width="44" height="14" rx="4" fill="currentColor" opacity="0.35" />
      <rect x="64" y="24" width="46" height="38" rx="4" fill="currentColor" opacity="0.35" />
    </svg>
  );
}

/** The replays screen: the grid, the pick's state and its confirmations. */
export function ReplaysScreen(props: { readonly picker: ReplayPicker }): JSX.Element {
  const picker = props.picker;
  const picked = (name: string): boolean => {
    const current = picker.pick();
    return current.kind !== "idle" && current.replay === name;
  };
  const runs = () => {
    const current = picker.pick();
    return current.kind === "runs" ? current : null;
  };
  const runsText = () =>
    projectConfirmText(
      { kind: "runs", action: "replay", runs: runs()?.runs ?? "unknown" },
      "karstbox",
    );
  return (
    <div data-helm-replays="" class="@container flex w-full flex-1 flex-col gap-3">
      <ul class="grid flex-1 gap-3 @xl:grid-cols-2 @xl:grid-rows-[repeat(2,minmax(auto,1fr))]">
        <For each={picker.offered()} keyed={(row: { readonly name: string }) => row.name}>
          {(replay) => (
            <li class="flex">
              <Button
                type="button"
                variant="outline"
                data-helm-replay-row={replay().name}
                data-picked={picked(replay().name) ? "" : undefined}
                disabled={picker.busy()}
                onClick={() => void picker.choose(replay().name)}
                class="group h-auto min-h-28 w-full flex-row items-stretch justify-start gap-0 overflow-hidden rounded-2xl p-0 text-left font-normal whitespace-normal transition-[translate,box-shadow,border-color,opacity] duration-200 hover:-translate-y-0.5 hover:border-foreground/20 hover:shadow-md data-[picked]:border-foreground/30 data-[picked]:shadow-md data-[picked]:disabled:opacity-100"
              >
                <ReplayPicture
                  logo={replay().logo}
                  loading={picked(replay().name) && picker.busy()}
                />
                {/* Title and play mark at the top, the description under them, the facts as chips
                    on the card's bottom edge. */}
                <span class="flex min-w-0 flex-1 flex-col p-4">
                  <span class="flex items-start justify-between gap-3">
                    <span class="text-sm leading-5 font-semibold">{replay().title}</span>
                    <HelmIcon
                      name="circle-play"
                      class="size-5 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-foreground"
                    />
                  </span>
                  {/* Clamped to three lines; hovering shows the whole description. */}
                  <Tooltip placement="top">
                    <TooltipTrigger
                      as="span"
                      class="mt-1.5 line-clamp-3 text-[11px] leading-4 text-muted-foreground"
                    >
                      {replay().description}
                    </TooltipTrigger>
                    <TooltipContent {...HELM_OVERLAY_MARKS} class="max-w-80 leading-5 font-normal">
                      {replay().description}
                    </TooltipContent>
                  </Tooltip>
                  <span class="mt-auto flex min-w-0 flex-wrap items-center gap-1.5 border-t border-border/60 pt-3 text-[11px] leading-4 text-muted-foreground">
                    <span class="inline-flex shrink-0 items-center gap-1 rounded-md bg-muted px-1.5 py-0.5">
                      <HelmIcon name="message-square" class="size-3" />
                      {replay().turns === 1 ? "1 turn" : `${String(replay().turns)} turns`}
                    </span>
                    <span class="inline-flex min-w-0 items-center gap-1 rounded-md bg-muted px-1.5 py-0.5">
                      <HelmIcon name="bot" class="size-3" />
                      <span class="truncate">{replayModelName(replay().model)}</span>
                    </span>
                  </span>
                </span>
              </Button>
            </li>
          )}
        </For>
        <For
          each={Array.from(
            { length: Math.max(0, REPLAY_SLOTS - picker.offered().length) },
            (_, slot) => slot,
          )}
        >
          {() => (
            <li
              aria-hidden="true"
              data-helm-replay-slot=""
              class="min-h-32 rounded-2xl border border-dashed border-border bg-muted/20 @max-xl:hidden"
            >
              <span class="flex h-full min-h-32 flex-col items-center justify-center gap-2 text-xs text-muted-foreground/70">
                <HelmIcon name="circle-dashed" class="size-5" />
                More replays soon
              </span>
            </li>
          )}
        </For>
      </ul>
      <Show
        when={(() => {
          const current = picker.pick();
          return current.kind === "failed" ? current.note : null;
        })()}
      >
        {(note) => (
          <Callout variant="error" role="alert" class="text-sm">
            <NoteText note={note()} />
          </Callout>
        )}
      </Show>
      <AlertDialog
        open={picker.pick().kind === "confirm"}
        onOpenChange={(open: boolean) => {
          if (!open) picker.cancel();
        }}
      >
        <AlertDialogContent
          showCloseButton={false}
          data-helm-overlay=""
          data-helm-replay-confirm=""
        >
          <AlertDialogTitle>Replace this project?</AlertDialogTitle>
          <AlertDialogDescription class="text-sm">
            The replay deletes your edits. Download a backup to keep them.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <Button type="button" size="sm" variant="ghost" onClick={() => picker.cancel()}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-helm-action="replay-backup"
              onClick={() => picker.replace(true)}
            >
              Download full backup
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              data-helm-action="replay-replace"
              onClick={() => picker.replace(false)}
            >
              Replace
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <ConfirmDialog
        open={runs() !== null}
        title={runsText().title}
        description={runsText().description}
        action={runsText().action}
        destructive
        onConfirm={() => picker.endRuns()}
        onCancel={() => picker.cancel()}
      />
    </div>
  );
}
