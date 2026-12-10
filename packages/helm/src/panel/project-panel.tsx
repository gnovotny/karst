import type { JSX } from "@solidjs/web";
import {
  Button,
  ButtonGroup,
  ButtonGroupSeparator,
  Callout,
  Dialog,
  DialogContent,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  SwitchControl,
  SwitchLabel,
  SwitchRoot,
  SwitchThumb,
} from "@karst/catalog";
import { showHelmToast } from "./helm-toaster";
import { BROWSER_HOST_ROOT } from "@karst/os/browser-layout";
import { createSignal, For, onCleanup, Show, untrack, type Accessor } from "solid-js";

import type {
  KarstboxBridge,
  KarstboxPageState,
  KarstboxStarter,
} from "@karst/client-runtime/karstbox-bridge";
import {
  projectConfirmText,
  projectLifecycleNotice,
  projectReportToast,
  type ProjectChannel,
  type ProjectConfirm,
  type ProjectExportAvailability,
  type ProjectExportDatabase,
  type ProjectStopAction,
  projectExportMenu,
  startFreshText,
  starterRow,
} from "./project-channel";
import { DiagnosticText, DisabledReason, NoteText } from "./diagnostic-text";
import { settingsNote, type SettingsNote } from "./settings-note";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { HelmIcon } from "./helm-icons";
import { ConfirmDialog, held } from "./settings-confirm";
import { RowCard, CardRow, TitledSection } from "./settings-layout";
import { DeployRow, type DeployActions } from "./deploy-panel";
import { ChoicePill } from "./appearance-panel";
import { createReplayPicker, ReplaysScreen } from "./replays-screen";

/**
 * What runs in the Project section, named by the control that started it: its button shows
 * `loading` and the others wait disabled. `confirm` is the open dialog's action; `stopping` a
 * starter switch.
 */
type ProjectRunning = "restart" | "backup" | "export" | "confirm" | "stopping";

export interface ProjectActions {
  readonly host: ProjectChannel["host"] | null;
  readonly status: Accessor<{ readonly note: SettingsNote; readonly error: boolean } | null>;
  readonly confirm: Accessor<ProjectConfirm | null>;
  readonly running: Accessor<ProjectRunning | null>;
  readonly busy: Accessor<boolean>;
  readonly exportAvailability: Accessor<ProjectExportAvailability | null>;
  /** The recorded starter's title, locally (`ProjectChannel.starter`); null until read or without one. */
  readonly starter: Accessor<string | null>;
  restart(): void;
  /** karstbox's Download backup: the page stops the service for it, then starts it again. */
  backup(): void;
  askReset(): void;
  confirmReset(): void;
  confirmRuns(): void;
  /** Closes the open dialog; ignored while its action runs. */
  cancel(): void;
  /** Download app in mode `database`; absent, the project's default. */
  exportProject(database?: ProjectExportDatabase): void;
  /** Re-reads whether Download app can run (on mount and when Settings is shown again). */
  probe(): void;
  /** The page was asked to stop the service (a starter switch): every action stays disabled. */
  stopping(): void;
}

/**
 * The Project section's state over its channel: Restart, Reset (after its dialog) and Download
 * app. A busy refusal turns the dialog that asked (or a new one) into the running-turn
 * confirmation, which resends with `endRuns`. `channel` is `null` on a karstbox editor without a
 * page to act on: every action stays disabled.
 *
 * Download app needs the running service: this Helm document is served by it, and on karstbox the
 * page takes bridge messages only from the frame it shows while the service runs. From an accepted
 * Restart or Reset, or a starter switch, every action stays disabled until a new document replaces
 * this one, so no export reaches a stopping service.
 */
export function createProjectActions(channel: ProjectChannel | null): ProjectActions {
  const [status, setStatus] = createSignal<{
    readonly note: SettingsNote;
    readonly error: boolean;
  } | null>(null);
  const [confirm, setConfirm] = createSignal<ProjectConfirm | null>(null);
  const [running, setRunning] = createSignal<ProjectRunning | null>(null);
  const busy = (): boolean => running() !== null;
  const [availability, setAvailability] = createSignal<ProjectExportAvailability | null>(null);
  const [starter, setStarter] = createSignal<string | null>(null);
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  if (channel)
    onCleanup(
      channel.onReport((report) => {
        if (report.action === "export-status") setStatus(null);
        const shown = projectReportToast(report);
        if (shown === null) return;
        const { diagnostics, description, ...toast } = shown;
        showHelmToast({
          ...toast,
          description:
            diagnostics === undefined ? description : <DiagnosticText diagnostics={diagnostics} />,
        });
      }),
    );

  // The dialog that asked stays open while its request runs; the answer closes it or turns it
  // into the running-turn confirmation.
  const request = async (
    action: ProjectStopAction,
    endRuns: boolean,
    by: ProjectRunning,
  ): Promise<void> => {
    // A replay load has its own screen (`ProjectChannel.replay`); this section never sends one.
    const send = action === "replay" ? undefined : channel?.[action]?.bind(channel);
    if (!channel || !send || busy()) return;
    setRunning(by);
    setStatus(null);
    let keepBusy = false;
    try {
      const result = await send(endRuns);
      if (disposed) return;
      if (result.kind === "confirm-runs") setConfirm({ kind: "runs", action, runs: result.runs });
      else {
        setConfirm(null);
        setStatus(projectLifecycleNotice(action, result));
      }
      // An accepted action stops the service; a new Helm document follows it.
      keepBusy = result.kind === "accepted";
    } finally {
      if (!disposed && !keepBusy) setRunning(null);
    }
  };
  const probe = (): void => {
    if (!channel) return;
    void channel.exportAvailability().then((value) => {
      if (!disposed) setAvailability(value);
    });
    void channel.starter?.().then((value) => {
      if (!disposed) setStarter(value);
    });
  };
  probe();
  return {
    host: channel?.host ?? null,
    status,
    confirm,
    running,
    busy,
    exportAvailability: availability,
    starter,
    probe,
    stopping: () => {
      setRunning("stopping");
      setConfirm(null);
    },
    restart: () => {
      void request("restart", false, "restart");
    },
    backup: () => {
      void request("backup", false, "backup");
    },
    askReset: () => {
      if (!busy()) {
        setConfirm({ kind: "reset" });
        setStatus(null);
      }
    },
    confirmReset: () => {
      void request("reset", false, "confirm");
    },
    confirmRuns: () => {
      const current = confirm();
      if (current?.kind === "runs") void request(current.action, true, "confirm");
    },
    cancel: () => {
      if (!busy()) setConfirm(null);
    },
    exportProject: (database) => {
      if (!channel || busy()) return;
      setRunning("export");
      setConfirm(null);
      setStatus({
        note: settingsNote(
          channel.host === "local" ? "Preparing the download…" : "Download requested.",
        ),
        error: false,
      });
      // Locally the promise settles after the download; on karstbox once the page is asked.
      void channel.export(database).finally(() => {
        if (!disposed) setRunning(null);
      });
    },
  };
}

/** karstbox's starter switch dialog: which starter it asks about, and its answers. */
export interface StarterSwitch {
  readonly target: Accessor<KarstboxStarter | null>;
  /** Opens the dialog for `starter`. */
  choose(starter: KarstboxStarter): void;
  /** Closes the dialog; Switch asks the page to switch, Cancel sends nothing. */
  answer(kind: "switch" | "cancel"): void;
}

/** The switch dialog's state: Settings' Starter row opens it, and Switch asks the page bridge. */
export function createStarterSwitch(bridge: Pick<KarstboxBridge, "switchStarter">): StarterSwitch {
  const [target, setTarget] = createSignal<KarstboxStarter | null>(null);
  return {
    target,
    choose: setTarget,
    answer(kind) {
      const current = target();
      setTarget(null);
      if (kind === "switch" && current !== null) bridge.switchStarter(current.name);
    },
  };
}

/**
 * Download app as a split button: the main part exports the project's default mode, the chevron opens a
 * menu of both modes with the default marked; a mode that cannot export is disabled and says why.
 * When no mode can export, the chevron is disabled too and hovering either part shows why
 * (`DisabledReason`).
 * `action` is the main part's `data-page-action`; `waits`
 * disables both parts while another action runs, and `loading` marks the main part while an
 * export it or the menu started runs.
 */
function ExportSplitButton(props: {
  readonly availability: ProjectExportAvailability | null;
  readonly action: string;
  readonly waits: boolean;
  readonly loading: boolean;
  readonly onExport: (database?: ProjectExportDatabase) => void;
}): JSX.Element {
  const menu = () => projectExportMenu(props.availability);
  return (
    <ButtonGroup aria-label="Download Solid app">
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={props.waits || !menu().main}
        data-page-action={props.action}
        loading={props.loading}
        onClick={() => props.onExport()}
      >
        Download
      </Button>
      <ButtonGroupSeparator />
      <DropdownMenu placement="bottom-end">
        <DropdownMenuTrigger
          as={Button}
          type="button"
          size="sm"
          variant="secondary"
          class="px-2"
          aria-label="Download options"
          data-page-action="export-options"
          disabled={props.waits || props.loading || !menu().items.some((item) => item.enabled)}
        >
          <HelmIcon name="chevron-down" />
        </DropdownMenuTrigger>
        <DropdownMenuContent {...HELM_OVERLAY_MARKS}>
          <For each={menu().items}>
            {(item) => (
              <DropdownMenuItem
                data-page-action={`export-${item.database}`}
                disabled={!item.enabled}
                class={
                  item.reason === null ? undefined : "h-auto flex-col items-start gap-0.5 py-[5px]"
                }
                onSelect={() => props.onExport(item.database)}
              >
                <span>{item.label}</span>
                <Show when={item.reason}>
                  {(reason) => (
                    <span class="max-w-72 whitespace-normal text-xs text-muted-foreground">
                      <NoteText note={reason()} />
                    </span>
                  )}
                </Show>
              </DropdownMenuItem>
            )}
          </For>
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
}

/** Cancel and Switch, which deletes the project first. */
export function StarterSwitchDialog(props: {
  readonly switch: StarterSwitch;
  readonly actions: ProjectActions;
}): JSX.Element {
  const title = held(() => props.switch.target()?.title ?? null);
  return (
    <ConfirmDialog
      open={props.switch.target() !== null}
      title={`Switch to ${title() ?? "another starter"}?`}
      description={startFreshText(title() ?? undefined)}
      action="Switch"
      destructive
      actionMark="confirm-switch"
      disabled={props.actions.host === null || props.actions.busy()}
      onConfirm={() => {
        props.switch.answer("switch");
        props.actions.stopping();
      }}
      onCancel={() => props.switch.answer("cancel")}
    />
  );
}

/** The tab's one Restart banner (R4): what waits, and Restart while the tab has project actions. */
export function RestartBannerCallout(props: {
  readonly text: string;
  readonly actions: ProjectActions;
}): JSX.Element {
  return (
    <Callout role="status" data-settings-restart-banner="">
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span class="min-w-0 flex-[1_1_12rem] text-sm">{props.text}</span>
        <Show when={props.actions.host !== null}>
          <Button
            type="button"
            size="sm"
            disabled={props.actions.busy()}
            data-page-action="restart-banner"
            onClick={() => props.actions.restart()}
          >
            Restart
          </Button>
        </Show>
      </div>
    </Callout>
  );
}

/**
 * The Project section (`docs/specs/helm.md#history-ai-settings-structure-programs`): Copies
 * (Download app, Deploy, Download full backup in the browser) and Lifecycle (Restart, Starter in
 * the browser, Reset). `karstbox` is `undefined` locally; on karstbox it carries the page bridge
 * (`null` when unframed) for the browser-only rows. `quick` (the dock's Quick settings) keeps only
 * Download app, Deploy and Restart.
 */
export function ProjectSection(props: {
  readonly actions: ProjectActions;
  readonly karstbox?: KarstboxBridge | null;
  /** karstbox's starter switch; the Starter row shows with it once the page reports starters. */
  readonly starterSwitch?: StarterSwitch;
  /** Deploy; its row shows with it once the route answers. */
  readonly deploy?: DeployActions;
  /** Download app, Deploy and Restart only. */
  readonly quick?: boolean;
  /** Whether this section shows the actions' confirmations (`ProjectControls.dialogs`); true by default. */
  readonly dialogs?: boolean;
}): JSX.Element {
  const actions = props.actions;
  const full = (): boolean => props.quick !== true;
  const dialogs = (): boolean => props.dialogs !== false;
  const [page, setPage] = createSignal<KarstboxPageState | undefined>(props.karstbox?.state());
  if (props.karstbox) onCleanup(props.karstbox.subscribe(setPage));
  // The page's curated replays (none in Quick settings, which has no Replays row); the picker
  // closes its `open` itself once a pick has loaded.
  const picker = createReplayPicker(untrack(full) ? (props.karstbox ?? null) : null);
  const disabled = (): boolean => actions.host === null || actions.busy();
  const sending = (by: ProjectRunning): boolean => actions.running() === by;
  const waits = (by: ProjectRunning): boolean => disabled() && !sending(by);
  const resetText = (): string => {
    const starters = page()?.starters;
    const title = starters ? starterRow(starters).current.title : actions.starter();
    return title === null
      ? "Fresh start from the current starter."
      : `Fresh start from the current starter: ${title}.`;
  };
  const exportBlocked = (): SettingsNote | null =>
    projectExportMenu(actions.exportAvailability()).blocked;
  const confirmText = held(() => {
    const confirm = actions.confirm();
    if (confirm === null) return null;
    const starters = page()?.starters;
    return projectConfirmText(
      confirm,
      actions.host ?? "karstbox",
      starters ? starterRow(starters).current.title : undefined,
    );
  });

  return (
    <TitledSection
      data-project-section=""
      data-karstbox-section={props.karstbox === undefined ? undefined : ""}
      title="Project"
      description={
        props.karstbox === undefined ? undefined : (
          <span data-karstbox-note="">Stored only in this browser.</span>
        )
      }
    >
      <ConfirmDialog
        open={dialogs() && actions.confirm() !== null}
        title={confirmText()?.title}
        description={confirmText()?.description}
        action={confirmText()?.action}
        destructive={confirmText()?.destructive === true}
        actionMark={confirmText()?.mark}
        loading={sending("confirm")}
        disabled={waits("confirm")}
        onConfirm={() =>
          actions.confirm()?.kind === "reset" ? actions.confirmReset() : actions.confirmRuns()
        }
        onCancel={() => actions.cancel()}
      />
      <Show when={full() && props.karstbox !== undefined && page()?.persisted === false}>
        <Callout variant="warning" role="alert" data-karstbox-persist-warning="">
          This browser may delete this project when space runs low, so download a backup.
        </Callout>
      </Show>
      <RowCard data-project-copies="">
        <CardRow title="Download Solid app" description="Source only, as a runnable project.">
          <DisabledReason note={exportBlocked()} mark="export-blocked">
            <ExportSplitButton
              availability={actions.exportAvailability()}
              action="export"
              waits={waits("export")}
              loading={sending("export")}
              onExport={(database) => actions.exportProject(database)}
            />
          </DisabledReason>
        </CardRow>
        <Show when={props.deploy?.view().shown === true ? props.deploy : undefined}>
          {(deploy) => <DeployRow actions={deploy()} waits={disabled()} dialogs={dialogs()} />}
        </Show>
        <Show when={full() && props.karstbox !== undefined}>
          <CardRow
            title="Download full backup"
            description="All data, secrets included; restarts the project."
          >
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={waits("backup")}
              data-page-action="backup"
              loading={sending("backup")}
              onClick={() => actions.backup()}
            >
              Download
            </Button>
          </CardRow>
        </Show>
      </RowCard>
      <RowCard data-project-lifecycle="">
        <CardRow title="Restart" description="Restart the project service.">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={waits("restart")}
            data-page-action="restart"
            loading={sending("restart")}
            onClick={() => actions.restart()}
          >
            Restart
          </Button>
        </CardRow>
        <Show when={full() && props.starterSwitch ? page()?.starters : null}>
          {(starters) => (
            <CardRow title="Starter" description="Switching deletes this project and starts fresh.">
              <ChoicePill
                label="Starter"
                row="starter"
                choices={starters().offered.map((starter) => ({
                  value: starter.name,
                  title: starter.title,
                  detail: starter.description,
                }))}
                value={starters().starter}
                disabled={disabled()}
                onChoose={(name) => {
                  const chosen = starterRow(starters()).others.find((row) => row.name === name);
                  if (chosen !== undefined) props.starterSwitch?.choose(chosen);
                }}
              />
            </CardRow>
          )}
        </Show>
        <Show when={full() && picker.offered().length > 0}>
          <CardRow title="Replays" description="Play a recorded run.">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={disabled()}
              data-helm-action="open-replays"
              onClick={() => picker.setOpen(true)}
            >
              Replays
            </Button>
          </CardRow>
          <Dialog open={picker.open()} onOpenChange={(open: boolean) => picker.setOpen(open)}>
            <DialogContent data-helm-overlay="" data-helm-replays-dialog="" class="sm:max-w-3xl">
              <DialogTitle>Replays</DialogTitle>
              <ReplaysScreen picker={picker} />
            </DialogContent>
          </Dialog>
        </Show>
        <Show when={full()}>
          <CardRow title="Reset" description={resetText()}>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={disabled() || actions.confirm() !== null}
              data-page-action="reset"
              onClick={() => actions.askReset()}
            >
              Reset
            </Button>
          </CardRow>
        </Show>
      </RowCard>
      <Show when={actions.status()}>
        {(status) => (
          <Callout
            variant={status().error ? "error" : "default"}
            role={status().error ? "alert" : "status"}
            data-karstbox-notice=""
          >
            <NoteText note={status().note} />
          </Callout>
        )}
      </Show>
    </TitledSection>
  );
}

/**
 * The browser runtime's Privacy section: the anonymous telemetry switch with the page's Terms
 * and Privacy links. `karstbox` is `null` on an editor without a page origin: the switch stays
 * disabled.
 */
export function PrivacySection(props: { readonly karstbox: KarstboxBridge | null }): JSX.Element {
  const [page, setPage] = createSignal<KarstboxPageState | undefined>(props.karstbox?.state());
  if (props.karstbox) onCleanup(props.karstbox.subscribe(setPage));
  return (
    <TitledSection title="Privacy" data-settings-privacy="" defaultOpen={false}>
      <RowCard>
        <CardRow
          title="Anonymous telemetry"
          description={
            <Show when={props.karstbox}>
              {(bridge) => (
                <>
                  <a
                    href={`${bridge().pageOrigin}${BROWSER_HOST_ROOT}/terms.html`}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="underline"
                    data-karstbox-link="terms"
                  >
                    Terms
                  </a>
                  {" · "}
                  <a
                    href={`${bridge().pageOrigin}${BROWSER_HOST_ROOT}/privacy.html`}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="underline"
                    data-karstbox-link="privacy"
                  >
                    Privacy
                  </a>
                </>
              )}
            </Show>
          }
        >
          <SwitchRoot
            data-karstbox-telemetry=""
            checked={page()?.telemetry === true}
            disabled={!props.karstbox || page()?.telemetry == null}
            onChange={(checked: boolean) => props.karstbox?.setTelemetry(checked)}
          >
            <SwitchLabel class="sr-only">Anonymous telemetry</SwitchLabel>
            <SwitchControl>
              <SwitchThumb />
            </SwitchControl>
          </SwitchRoot>
        </CardRow>
      </RowCard>
    </TitledSection>
  );
}
