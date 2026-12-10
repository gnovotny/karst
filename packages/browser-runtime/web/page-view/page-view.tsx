// The launcher's screens while the runtime starts, stops or waits: a Solid view of `karst/catalog`
// components, styled by the UI stylesheet Helm uses. Image assembly compiles it
// (`src/page-view-build.ts`) with its imports bound to the release library's `/m/r/` URLs, so the
// editor loads the same cached bytes next, and the catalog's Karst mark (`@karst/catalog/karst-mark`), Helm's look
// and `@karst/catalog/internal` (the GitHub link) bundled. `page.js` loads it once the configuration names the
// image, mounts it in place of the static first screen and hands it each lifecycle state; the
// document's data attributes and the preview frame stay `page.js`'s.
//
// The look is Helm's, without cards: the Karst mark, with a GitHub link under it, and the screen's
// content as two columns centered as a pair, stacked below `sm` with the mark on top. The mark breathes faster while a progress
// screen shows. A progress screen is a vertical Steps list; every other screen lays out as Helm's
// confirmation dialog does (tone icon beside title and message, then the actions). The static first
// screen (`index.html`, `page.css`) draws the same layout and mark on the same motion clock.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogIcon,
  AlertDialogTitle,
  Badge,
  Button,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  IconButton,
  RadioGroup,
  RadioGroupItem,
  RadioGroupItemLabel,
  ShimmerText,
  Spinner,
  Steps,
} from "@karst/catalog";
import { watchStoredHelmLook } from "@karst/catalog/helm-look";
import { GithubIcon, KARST_SOURCE_URL } from "@karst/catalog/internal";
import type { MarkClock } from "@karst/catalog/karst-mark";
import { KarstMark } from "@karst/catalog/karst-mark/solid";
import { render, type JSX } from "@solidjs/web";
import { createMemo, createSignal, flush, For, Show } from "solid-js";

import type { LifecycleState, OfferedStarter } from "../lifecycle.js";
import { launcherScreen, startFreshConfirmation, type LauncherAction } from "./launcher-screen.js";

/** The shell manifest's UI stylesheet and shell stylesheet (font faces), bound at image assembly. */
declare const PAGE_VIEW_STYLESHEETS: readonly string[];

export type PageAction = "open-starter" | "confirm-reset" | Exclude<LauncherAction, "reset">;

export interface PageViewOptions {
  /** The state shown first. */
  readonly state: LifecycleState;
  /** False outside Chrome and Firefox: every screen carries the browser note. */
  readonly recommendedBrowser: boolean;
  /** A visitor's action; `open-starter` names the picked starter. */
  act(action: PageAction, starter?: string): void;
  /** Whether `state` is a progress status (`status-display.js` `isProgressState`). */
  isProgress(state: LifecycleState): boolean;
  /** The static screen's mark motion, which the view's mark continues. */
  readonly markClock: MarkClock;
}

export interface PageView {
  /** The view's root, `#page-screen`, to put in place of the static screen. */
  readonly element: HTMLElement;
  /** Shows `state` before returning. */
  update(state: LifecycleState): void;
  dispose(): void;
}

/**
 * The start's steps. `checking` is the static screen's, so the swap to the view keeps the list and
 * moves only its current step. The supervisor reports each stage once it is done; the step after it
 * is the current one.
 */
const START_STEPS: readonly string[] = Object.freeze([
  "Checking the environment",
  "Loading the runtime",
  "Mounting the project files",
  "Starting the project service",
  "Opening the project",
]);
const STAGE_STEP: Readonly<Record<string, number>> = Object.freeze({
  "image-loaded": 2,
  "packages-loaded": 2,
  "image-mounted": 3,
  "process-spawned": 3,
  "project-opening": 4,
});

interface Progress {
  readonly title: string;
  readonly steps: readonly string[];
  readonly current: number;
}
/** The one-step progress screens: the title and its step. */
const ONE_STEP: Readonly<Partial<Record<LifecycleState["screen"], Progress>>> = Object.freeze({
  waiting: {
    title: "Moving to this tab",
    steps: ["Waiting for the other tab to stop"],
    current: 0,
  },
  resetting: { title: "Resetting the project", steps: ["Deleting the project's data"], current: 0 },
  "backing-up": {
    title: "Backing up the project",
    steps: ["Stopping the project and reading its files"],
    current: 0,
  },
});

function progressOf(state: LifecycleState): Progress {
  const one = ONE_STEP[state.screen];
  if (one !== undefined) return one;
  const current =
    (state.screen as string) === "checking"
      ? 0
      : state.stage === undefined
        ? 1
        : (STAGE_STEP[state.stage] ?? 1);
  return { title: "Booting", steps: START_STEPS, current };
}

type Action = PageAction | "reset";

/** The tone icon beside a screen's title: its colors and drawing. */
type Tone = "default" | "warning" | "destructive";
type Icon = "alert" | "stop" | "tab";

const TONES: Readonly<Partial<Record<LifecycleState["screen"], { tone: Tone; icon: Icon }>>> =
  Object.freeze({
    failed: { tone: "destructive", icon: "alert" },
    "reset-failed": { tone: "destructive", icon: "alert" },
    stopped: { tone: "warning", icon: "stop" },
    "other-tab": { tone: "default", icon: "tab" },
    moved: { tone: "default", icon: "tab" },
  });

/** Each launcher action's button label. */
const LABELS: Readonly<Record<LauncherAction, string>> = Object.freeze({
  restart: "Try again",
  backup: "Download full backup",
  reset: "Start fresh",
  reload: "Reload",
  "use-here": "Use here instead",
  switch: "Switch",
  keep: "Keep my project",
});

/**
 * A footer button's variant, as Helm Settings draws its actions (`project-panel.tsx`): Start fresh
 * and Switch, which delete the project, destructive, the primary action default, every other
 * secondary.
 */
const variantOf = (
  action: LauncherAction,
  primary: boolean,
): "default" | "secondary" | "destructive" =>
  action === "reset" || action === "switch" ? "destructive" : primary ? "default" : "secondary";

/** A progress line ends in one "…", which `ShimmerText` draws as animated dots. */
const progressLine = (text: string): string => `${text.replace(/[.…]+$/u, "")}…`;

/**
 * Links the stylesheets and renders the first state into a detached root, after both stylesheets
 * loaded, so the swap shows a styled screen. A stylesheet that fails to load, or a first render that
 * throws, refuses the mount and takes out everything the mount added to the document: the static
 * fallback screen must not sit under the shell stylesheet's body rules.
 */
export async function mountPageView(options: PageViewOptions): Promise<PageView> {
  const links = PAGE_VIEW_STYLESHEETS.map((href) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    return link;
  });
  let disposeRender: (() => void) | undefined;
  let stopLook: (() => void) | undefined;
  const teardown = (): void => {
    disposeRender?.();
    stopLook?.();
    for (const link of links) link.remove();
  };

  const element = document.createElement("main");
  element.id = "page-screen";
  element.setAttribute("data-launcher", "");
  // The shell stylesheet makes the body a full-height flex row; the view fills it and scrolls.
  element.className = "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-background";
  const showRoot = (screen: LifecycleState["screen"]): void => {
    // While the project runs, its frame fills the page and the view keeps its state out of sight.
    element.style.display = screen === "running" ? "none" : "";
  };
  const [state, setState] = createSignal<LifecycleState>(options.state);
  const [confirmingReset, setConfirmingReset] = createSignal(false);
  let shown = options.state.screen;
  try {
    // Studio's look, as Helm in the project frame shows it (`@karst/catalog/helm-look`). Before
    // the links: the UI stylesheet's `:root` holds the light values and outranks `page.css`, so
    // without the marks a dark static screen turns light until the render.
    stopLook = watchStoredHelmLook(document);
    await Promise.all(
      links.map(
        (link) =>
          new Promise<void>((resolve, reject) => {
            link.addEventListener("load", () => resolve(), { once: true });
            link.addEventListener(
              "error",
              () => reject(new Error(`stylesheet ${link.href} did not load`)),
              { once: true },
            );
            document.head.append(link);
          }),
      ),
    );
    // The first render waits for DM Sans: the static screen draws a fallback with its metrics, so
    // the swap then changes only the text. A font that fails to load leaves the fallback stack.
    await document.fonts.load('1rem "DM Sans Variable"').catch(() => undefined);
    showRoot(options.state.screen);
    disposeRender = render(
      () => (
        <LauncherView
          state={state()}
          recommendedBrowser={options.recommendedBrowser}
          isProgress={options.isProgress}
          markClock={options.markClock}
          act={options.act}
          confirmingReset={confirmingReset()}
          setConfirmingReset={setConfirmingReset}
        />
      ),
      element,
    );
    flush();
  } catch (error) {
    teardown();
    throw error;
  }
  return {
    element,
    update(next) {
      if (next.screen !== shown) setConfirmingReset(false);
      shown = next.screen;
      showRoot(next.screen);
      setState(() => next);
      flush();
    },
    dispose: teardown,
  };
}

/** `mountPageView`'s options, with Start fresh's confirmation held by the caller. */
export interface LauncherViewProps extends Omit<PageViewOptions, "state"> {
  readonly state: LifecycleState;
  /** Whether Start fresh's confirmation is open; the mount closes it when the screen changes. */
  readonly confirmingReset: boolean;
  setConfirmingReset(open: boolean): void;
}

/**
 * The Karst mark and its GitHub link beside the state's screen, and Start fresh's confirmation. From
 * `sm` the mark's column sits at the row's top on its own (`self-start`), so no screen's height moves it. The row's top padding
 * places a 17.5rem box, the progress screen's content column, slightly above the viewport's center:
 * it follows the viewport's height only.
 */
export function LauncherView(props: LauncherViewProps): JSX.Element {
  return (
    <>
      <div class="flex w-full flex-col items-center gap-6 px-4 pb-10 pt-[8vh] sm:flex-row sm:items-start sm:justify-center sm:gap-14 sm:pt-[max(2.5rem,calc((100dvh-17.5rem)*0.42))]">
        <Show when={props.state.screen !== "running"}>
          <div class="flex shrink-0 flex-col items-center gap-4 sm:self-start">
            <KarstMark
              busy={props.isProgress(props.state)}
              clock={props.markClock}
              class="h-auto w-[150px] shrink-0 sm:w-[260px]"
            />
            <Button
              as="a"
              href={KARST_SOURCE_URL}
              target="_blank"
              rel="noopener noreferrer"
              variant="ghost"
              size="sm"
            >
              <GithubIcon />
              Github
            </Button>
          </div>
        </Show>
        <div class="grid w-full max-w-md min-w-0 gap-6">
          <Screen
            state={props.state}
            isProgress={props.isProgress}
            act={(action, starter) => {
              if (action === "reset") props.setConfirmingReset(true);
              else props.act(action, starter);
            }}
          />
          <Show when={!props.recommendedBrowser}>
            <p id="page-browser-note" class="text-xs text-muted-foreground">
              Works best in Chrome or Firefox.
            </p>
          </Show>
        </div>
      </div>
      <ResetConfirm
        open={props.confirmingReset}
        text={startFreshConfirmation(props.state)}
        confirm={() => {
          props.setConfirmingReset(false);
          props.act("confirm-reset");
        }}
        cancel={() => props.setConfirmingReset(false)}
      />
    </>
  );
}

function Screen(props: {
  readonly state: LifecycleState;
  act(action: Action, starter?: string): void;
  isProgress(state: LifecycleState): boolean;
}): JSX.Element {
  return (
    <section aria-live="polite" class="grid min-w-0 gap-5">
      <Show
        when={props.isProgress(props.state)}
        fallback={<MessageScreen state={props.state} act={props.act} />}
      >
        <ProgressScreen state={props.state} />
      </Show>
    </section>
  );
}

/**
 * A progress screen: its title and the spinner, then its steps, the current one's line shimmering
 * (`#page-message`), and what the start follows (`#page-report`).
 */
function ProgressScreen(props: { readonly state: LifecycleState }): JSX.Element {
  const progress = createMemo(() => progressOf(props.state));
  // The step lists are constants, so the list keeps its items while the current step moves; each
  // title reads the current step. Every step keeps one `ShimmerText` for its life, muted while
  // upcoming (the catalog's titles take no step state), so its colour fades as it becomes current
  // and its light finishes the pass it is in when it completes.
  const labels = createMemo(() => progress().steps);
  const steps = createMemo(() =>
    labels().map((label, index) => ({
      title: (() => (
        <span id={index === progress().current ? "page-message" : undefined}>
          <ShimmerText
            active={index === progress().current}
            class={
              index > progress().current
                ? "text-muted-foreground transition-colors duration-300 ease-out motion-reduce:transition-none"
                : "transition-colors duration-300 ease-out motion-reduce:transition-none"
            }
          >
            {index === progress().current ? progressLine(label) : label}
          </ShimmerText>
        </span>
      )) as JSX.Element,
    })),
  );
  return (
    <>
      <div class="flex items-center gap-3">
        <h1 class="text-base leading-6 font-semibold tracking-tight">{progress().title}</h1>
        <Spinner id="page-loader" class="text-foreground" />
      </div>
      {/* One step is no sequence: its line shows without the numbered circle. */}
      <Show
        when={labels().length > 1}
        fallback={
          <p id="page-message" class="text-sm font-medium text-foreground">
            <ShimmerText>{progressLine(labels()[0] ?? "")}</ShimmerText>
          </p>
        }
      >
        <Steps orientation="vertical" steps={steps()} current={progress().current} />
      </Show>
      <Show when={props.state.report}>
        <p id="page-report" role="status" class="text-sm text-foreground">
          {props.state.report}
        </p>
      </Show>
    </>
  );
}

/** Every screen but progress: Helm's confirmation layout. */
function MessageScreen(props: {
  readonly state: LifecycleState;
  act(action: Action, starter?: string): void;
}): JSX.Element {
  const spec = createMemo(() => launcherScreen(props.state));
  const look = createMemo(() => TONES[props.state.screen]);
  const coded = createMemo(() => (spec().details ? props.state.diagnostic?.message : undefined));
  // launcherScreen lists the primary action first; the actions row puts it last, as the confirm
  // action stands in Helm's dialogs.
  const actions = createMemo((): readonly LauncherAction[] =>
    [...(spec().primary === undefined ? [] : [spec().primary!]), ...spec().secondary].reverse(),
  );
  return (
    <>
      {/* The tone icon hangs outside the column from `sm`, so the title and message keep the column's
          left edge; on a phone it stands above the title. */}
      <div class="relative grid items-start gap-[7px]">
        <Show when={look()}>
          {(tone) => (
            <AlertDialogIcon
              variant={tone().tone === "destructive" ? "destructive" : "default"}
              class={
                tone().tone === "warning"
                  ? "bg-warning text-warning-foreground sm:absolute sm:-top-[7px] sm:right-full sm:mr-[14px]"
                  : "sm:absolute sm:-top-[7px] sm:right-full sm:mr-[14px]"
              }
            >
              <ToneIcon name={tone().icon} />
            </AlertDialogIcon>
          )}
        </Show>
        <div class="flex min-w-0 flex-col gap-[7px]">
          <h1
            id="page-title"
            class="text-base leading-6 font-semibold tracking-tight wrap-anywhere"
          >
            {spec().title}
          </h1>
          <p
            id="page-message"
            hidden={spec().message === ""}
            class="text-sm break-words text-muted-foreground"
          >
            {spec().message}
          </p>
          <Show when={spec().note}>
            <p id="page-note" class="text-sm break-words text-muted-foreground">
              {spec().note}
            </p>
          </Show>
          <Show when={props.state.report}>
            <p id="page-report" role="status" class="text-sm text-foreground">
              {props.state.report}
            </p>
          </Show>
          <Show when={coded() !== undefined || props.state.cause?.message !== undefined}>
            <Details
              code={props.state.cause?.code ?? props.state.diagnostic?.code}
              coded={coded()}
              cause={props.state.cause?.message}
            />
          </Show>
        </div>
      </div>
      <Show when={props.state.screen === "choosing"}>
        <Picker
          starters={props.state.starters ?? []}
          selected={props.state.selected}
          open={(starter) => props.act("open-starter", starter)}
        />
      </Show>
      <Show when={actions().length > 0}>
        <div class="flex flex-wrap items-center gap-2">
          <For each={actions()}>
            {(action) => (
              <Button
                size="sm"
                variant={variantOf(action, action === spec().primary)}
                data-page-action={action}
                onClick={() => props.act(action)}
              >
                {spec().labels?.[action] ?? LABELS[action]}
              </Button>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}

/** Lucide drawings (ISC) for the tone icon, the chevron and Copy. */
function ToneIcon(props: { readonly name: Icon }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="size-5"
    >
      <Show when={props.name === "alert"}>
        <circle cx="12" cy="12" r="10" />
        <path d="M12 8v4M12 16h.01" />
      </Show>
      <Show when={props.name === "stop"}>
        <circle cx="12" cy="12" r="10" />
        <rect x="9" y="9" width="6" height="6" rx="1" />
      </Show>
      <Show when={props.name === "tab"}>
        <rect x="2" y="4" width="20" height="16" rx="2" />
        <path d="M10 4v4M2 8h20M6 4v4" />
      </Show>
    </svg>
  );
}

/**
 * A code (the cause's when there is one, else the screen's), the coded message and the cause,
 * closed until the visitor opens them, with Copy for a bug report. The trigger is Helm's section
 * trigger.
 */
/**
 * A coded line's machine-readable tail, ` [fault=… repair=… params={…}]`: `codes.js`'s
 * `REPAIR_SUFFIX`, repeated because the view bundles nothing from outside `web/page-view/`.
 */
const REPAIR_TAIL = / \[fault=(?:user|system) repair=[^\s\]]+ params=\{.*\}\]$/u;

function Details(props: {
  readonly code?: string | undefined;
  readonly coded?: string | undefined;
  readonly cause?: string | undefined;
}): JSX.Element {
  const [copied, setCopied] = createSignal(false);
  // The badge names the code, so a line that starts with that same code shows without it; Copy
  // details keeps the whole lines.
  // The trailing `[fault=… repair=… params=…]` is for tools, so the screen leaves it out too.
  const bare = (line: string | undefined): string => {
    const prefix = `${props.code}: `;
    const text = line?.startsWith(prefix) === true ? line.slice(prefix.length) : (line ?? "");
    return text.replace(REPAIR_TAIL, "");
  };
  const copy = (): void => {
    const text = [props.coded, props.cause].filter((line) => line !== undefined).join("\n");
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };
  return (
    <Collapsible id="page-details" forceMount class="mt-1">
      <CollapsibleTrigger class="group/trigger -ml-[3px] inline-flex w-fit cursor-pointer items-center gap-1 rounded-sm text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
          class="size-3 shrink-0 transition-transform duration-160 group-data-[expanded]/trigger:rotate-90 motion-reduce:transition-none"
        >
          <path d="m9 18 6-6-6-6" />
        </svg>
        Details
      </CollapsibleTrigger>
      <CollapsiblePanel class="overflow-hidden">
        <div class="mt-2 grid gap-2 rounded-md border border-border bg-muted/40 p-3">
          <div class="flex min-w-0 items-center justify-between gap-2">
            {/* Details opens only on a failure, so its code reads as an error. */}
            <Badge variant="error" class="font-mono">
              {props.code ?? ""}
            </Badge>
            <IconButton
              size="icon-xs"
              variant="ghost"
              label={copied() ? "Copied" : "Copy details"}
              tooltip={false}
              onClick={copy}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <Show
                  when={copied()}
                  fallback={
                    <>
                      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
                      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
                    </>
                  }
                >
                  <path d="M20 6 9 17l-5-5" />
                </Show>
              </svg>
            </IconButton>
          </div>
          <p
            id="page-code"
            hidden={props.coded === undefined}
            class="font-mono text-xs break-words text-muted-foreground"
          >
            {bare(props.coded)}
          </p>
          <p
            id="page-detail"
            hidden={props.cause === undefined}
            class="font-mono text-xs break-words text-muted-foreground"
          >
            {bare(props.cause)}
          </p>
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/** One choice per offered starter, the preselected one checked, and Open below. */
function Picker(props: {
  readonly starters: readonly OfferedStarter[];
  readonly selected: string | undefined;
  open(starter: string): void;
}): JSX.Element {
  // The choice stays the visitor's until the screen closes; a state update does not reset it.
  const [chosen, setChosen] = createSignal(props.selected);
  return (
    <>
      <RadioGroup
        id="page-starters"
        aria-label="Starter"
        name="starter"
        defaultValue={props.selected}
        onChange={(value: string) => setChosen(value)}
        class="grid gap-2"
      >
        <For each={props.starters}>
          {(starter) => (
            <RadioGroupItem
              value={starter.name}
              class="flex cursor-pointer items-start gap-3 rounded-[calc(var(--radius)+5px)] border border-border bg-card px-4 py-[11px] transition-colors space-x-0 hover:bg-secondary data-[checked]:border-primary [&>div]:mt-0.5"
            >
              <RadioGroupItemLabel class="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5">
                <span class="text-sm font-medium text-foreground">{starter.title}</span>
                <span class="text-xs font-normal text-muted-foreground">{starter.description}</span>
              </RadioGroupItemLabel>
            </RadioGroupItem>
          )}
        </For>
      </RadioGroup>
      <div class="flex">
        <Button
          size="sm"
          data-page-action="open-starter"
          onClick={() => {
            const starter = chosen();
            if (starter !== undefined) props.open(starter);
          }}
        >
          Open
        </Button>
      </div>
    </>
  );
}

/**
 * Start fresh's confirmation: the catalog AlertDialog as Helm's restore confirmation lays it out
 * (tone icon, title, description, a ghost Cancel and the confirm action on the footer). Its text is
 * `startFreshConfirmation`'s: the project is deleted, and Download backup keeps a copy first.
 */
function ResetConfirm(props: {
  readonly open: boolean;
  readonly text: { readonly title: string; readonly message: string; readonly confirm: string };
  confirm(): void;
  cancel(): void;
}): JSX.Element {
  return (
    <AlertDialog
      open={props.open}
      onOpenChange={(open: boolean) => {
        if (!open) props.cancel();
      }}
    >
      <AlertDialogContent showCloseButton={false} data-helm-overlay="">
        {/* Start fresh deletes what no copy keeps: destructive, as Helm's Reset confirmation. */}
        <AlertDialogIcon variant="destructive">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
            class="size-5"
          >
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
          </svg>
        </AlertDialogIcon>
        <AlertDialogTitle>{props.text.title}</AlertDialogTitle>
        <AlertDialogDescription class="text-sm break-words">
          {props.text.message}
        </AlertDialogDescription>
        <AlertDialogFooter>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-page-action="cancel-reset"
            onClick={() => props.cancel()}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            data-page-action="confirm-reset"
            onClick={() => props.confirm()}
          >
            {props.text.confirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
