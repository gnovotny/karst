// The launcher's screens, each from the lifecycle state the page hands the view: real diagnostic
// codes (through `codes.js` where it builds them), so `launcherScreen` picks each title, message and
// action as it does in a tab. Actions do nothing here.
import { createMarkClock } from "@karst/catalog/karst-mark";
import type { JSX } from "@solidjs/web";
import { createSignal, onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  diagnosticOf,
  otherTabRefusal,
  resetFailure,
  starterRefusal,
  stoppedRefusal,
  storeBusy,
} from "../codes.js";
import type { LifecycleState } from "../lifecycle.js";
import { isProgressState } from "../status-display.js";
import { LauncherView } from "./page-view";

const meta = {
  title: "Launcher/Screens",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

const markClock = createMarkClock(performance.now(), true);

/** The view on the page's background, as `index.html` draws it, with Start fresh's confirmation held here. */
function Launcher(props: {
  readonly state: LifecycleState;
  readonly confirmingReset?: boolean;
  readonly recommendedBrowser?: boolean;
}): JSX.Element {
  const [confirming, setConfirming] = createSignal(props.confirmingReset ?? false);
  return (
    <div
      style={{
        "min-height": "100vh",
        background: "var(--background)",
        color: "var(--foreground)",
        "font-family": "var(--font-sans)",
      }}
    >
      <LauncherView
        state={props.state}
        recommendedBrowser={props.recommendedBrowser ?? true}
        isProgress={isProgressState}
        markClock={markClock}
        act={() => undefined}
        confirmingReset={confirming()}
        setConfirmingReset={setConfirming}
      />
    </div>
  );
}

const show = (state: LifecycleState, options: { confirmingReset?: boolean } = {}): Story => ({
  render: () => <Launcher state={state} confirmingReset={options.confirmingReset ?? false} />,
});

// --- Fixtures ---------------------------------------------------------------------------------

const STARTERS = [
  { name: "empty", title: "Default", description: "An empty page to build from scratch." },
  {
    name: "ui-demo",
    title: "UI demo",
    description: "Mail, dashboard, cards, tasks and sign-in pages.",
  },
  {
    name: "melty-karts",
    title: "Melty Karts",
    description: "A very basic 3D kart racing game. First open is slow.",
  },
];

/** The supervisor's `process-exit` refusal of a service process that exited on `code`. */
function exitError(code: string): Error {
  return Object.assign(
    new Error("KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor process-exit"),
    {
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      params: { reason: "process-exit" },
      cause: { exitCode: 1, reason: "exited", code },
    },
  );
}

/** A format-10 history on a format-11 release, as the service's `reportProjectError` prints it. */
const FORMAT_LINE =
  "KST_HISTORY_LOCATION_NOT_EMPTY: project history at /workspace/.karst/history is format 10; this " +
  "release reads format 11. Reset starts a fresh project (export it first with a release that " +
  "reads format 10). [fault=system repair=select-empty-project-history params=" +
  JSON.stringify({
    action: "select-absent-or-empty-location",
    reason: "user-version",
    found: 10,
    expected: 11,
  }) +
  "]";

const DIAGNOSTICS = {
  historyFormat: diagnosticOf(exitError("KST_HISTORY_LOCATION_NOT_EMPTY"), FORMAT_LINE),
  starterRecord: diagnosticOf(
    starterRefusal("starter-record-unreadable", "project.json is not a starter record"),
  ),
  storageFull: diagnosticOf(
    Object.assign(
      new Error(
        "KST_BROWSER_STORAGE_QUOTA_EXCEEDED: durable write refused (browser-sqlite): the browser " +
          "storage quota is exhausted",
      ),
      { code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED", fault: "user" },
    ),
  ),
  busy: diagnosticOf(storeBusy("KST_BROWSER_RUNTIME_DATABASE_LOCKED", "browser-sqlite")),
  launchFailed: diagnosticOf(new TypeError("Failed to fetch")),
  serviceExit: diagnosticOf(exitError("KST_PROJECT_HOST_OPERATION_FAILED")),
  teardown: Object.freeze({
    code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
    message: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor teardown-failed",
  }),
};

const failed = (diagnostic: LifecycleState["diagnostic"], repeated = false): LifecycleState => ({
  screen: "failed",
  diagnostic,
  ...(repeated ? { repeated } : {}),
});

const stopped = (
  reason: Parameters<typeof stoppedRefusal>[0],
  extra: Partial<LifecycleState> = {},
): LifecycleState => ({ screen: "stopped", diagnostic: stoppedRefusal(reason), ...extra });

// --- Start ------------------------------------------------------------------------------------

/** The supervisor's stages in the order a start reports them; `undefined` is before the first. */
const BOOT_STAGES = [undefined, "image-loaded", "image-mounted", "project-opening"] as const;

/**
 * A start stepping through its stages every `stepMs`, then `end` for a while, then again. `end`
 * omitted, the start opens the project: the view hides, so the loop restarts at once.
 */
function Boot(props: { readonly end?: LifecycleState; readonly stepMs?: number }): JSX.Element {
  const states: LifecycleState[] = [
    ...BOOT_STAGES.map((stage): LifecycleState => ({
      screen: "starting",
      ...(stage ? { stage } : {}),
    })),
    ...(props.end ? [props.end, props.end, props.end] : []),
  ];
  const [index, setIndex] = createSignal(0);
  const timer = setInterval(
    () => setIndex((current) => (current + 1) % states.length),
    props.stepMs ?? 1200,
  );
  onCleanup(() => clearInterval(timer));
  return <Launcher state={states[index()]!} />;
}

/** The start's five steps, looping: each stage the supervisor reports moves the current step. */
export const BootSequence: Story = { render: () => <Boot /> };

/** A start that ends on a failure the next start repeats: this release cannot read the history. */
export const BootThenFails: Story = {
  render: () => <Boot end={failed(DIAGNOSTICS.historyFormat)} />,
};

export const StartingFirstStep: Story = show({ screen: "starting" });
export const StartingLastStep: Story = show({ screen: "starting", stage: "project-opening" });
/** Starting after a reset, with the reset's report under the steps. */
export const StartingAfterReset: Story = show({
  screen: "starting",
  stage: "image-mounted",
  report: "The project was reset.",
});
export const ChoosingStarter: Story = show({
  screen: "choosing",
  starters: STARTERS,
  selected: "ui-demo",
});
/** A `?starter=` link names another starter than the stored project's. */
export const SwitchingStarter: Story = show({
  screen: "switching",
  starter: {
    name: "melty-karts",
    title: "Melty Karts",
    description: "A very basic 3D kart racing game. First open is slow.",
  },
});

// --- Tabs and the one-step progress screens ---------------------------------------------------

export const OtherTab: Story = show({ screen: "other-tab", diagnostic: otherTabRefusal() });
export const MovedToAnotherTab: Story = show({ screen: "moved" });
export const WaitingForOtherTab: Story = show({ screen: "waiting" });
export const Resetting: Story = show({ screen: "resetting" });
export const BackingUp: Story = show({ screen: "backing-up" });

// --- Failed starts: each cause, then the same code again after Try again ----------------------

/** Today's trace: a format-10 history on a format-11 release names both formats. */
export const FailedHistoryFormat: Story = show(failed(DIAGNOSTICS.historyFormat));
export const FailedStoredData: Story = show(failed(DIAGNOSTICS.starterRecord));
export const FailedStoredDataAgain: Story = show(failed(DIAGNOSTICS.starterRecord, true));
export const FailedStorageFull: Story = show(failed(DIAGNOSTICS.storageFull));
export const FailedStorageFullAgain: Story = show(failed(DIAGNOSTICS.storageFull, true));
export const FailedBusy: Story = show(failed(DIAGNOSTICS.busy));
export const FailedBusyAgain: Story = show(failed(DIAGNOSTICS.busy, true));
export const FailedUnknown: Story = show(failed(DIAGNOSTICS.launchFailed));
/** Try again ended on the same code: Start fresh moves first. */
export const FailedUnknownAgain: Story = show(failed(DIAGNOSTICS.serviceExit, true));

// --- Stopped runtimes -------------------------------------------------------------------------

export const StoppedSiteUpdated: Story = show(stopped("site-updated"));
/** The old runtime would not close; a backup asked for meanwhile did not run. */
export const StoppedStuck: Story = show(
  stopped("teardown-failed", {
    cause: DIAGNOSTICS.teardown,
    teardownFailed: true,
    report:
      "Backup did not run: the runtime could not be stopped. Reload the page, then download a backup.",
  }),
);
export const StoppedCrashing: Story = show(
  stopped("repeated-exit", { cause: DIAGNOSTICS.serviceExit }),
);
/** The automatic restart failed on a history this release cannot read: classed by that cause. */
export const StoppedRestartFailedStoredData: Story = show(
  stopped("restart-failed", { cause: DIAGNOSTICS.historyFormat }),
);
/** The automatic restart failed on an unclassed cause: the screen speaks about the stop. */
export const StoppedRestartFailedUnknown: Story = show(
  stopped("restart-failed", { cause: DIAGNOSTICS.serviceExit }),
);

// --- Reset and backup -------------------------------------------------------------------------

export const ResetFailed: Story = show({
  screen: "reset-failed",
  diagnostic: diagnosticOf(resetFailure("history", new Error("NoModificationAllowedError"))),
});

// --- Open dialogs and panels ------------------------------------------------------------------

export const StartFreshConfirmation: Story = show(failed(DIAGNOSTICS.serviceExit), {
  confirmingReset: true,
});
export const FinishResetConfirmation: Story = show(
  {
    screen: "reset-failed",
    diagnostic: diagnosticOf(resetFailure("history", new Error("NoModificationAllowedError"))),
  },
  { confirmingReset: true },
);
/** Details opened: the code, its coded line and the cause, with Copy. */
export const DetailsOpen: Story = {
  ...show(stopped("repeated-exit", { cause: DIAGNOSTICS.serviceExit })),
  play: ({ canvasElement }: { readonly canvasElement: HTMLElement }) => {
    canvasElement.querySelector<HTMLElement>("#page-details button")?.click();
  },
};
export const DetailsOpenStoredData: Story = {
  ...show(failed(DIAGNOSTICS.historyFormat)),
  play: ({ canvasElement }: { readonly canvasElement: HTMLElement }) => {
    canvasElement.querySelector<HTMLElement>("#page-details button")?.click();
  },
};

/** Outside Chrome and Firefox every screen carries the browser note. */
export const OtherBrowser: Story = {
  render: () => <Launcher state={failed(DIAGNOSTICS.busy)} recommendedBrowser={false} />,
};
