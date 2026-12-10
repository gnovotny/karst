import { render, type JSX } from "@solidjs/web";
import { Button } from "@karst/catalog";
import { HelmToaster } from "./helm-toaster";
import { createSignal, onCleanup, Show } from "solid-js";

import { helmHistoryStatusSource } from "./history-channel";
import { dependencyPageChannel, type DependencyChannel } from "./dependency-channel";
import { configurationPageChannel, type ConfigurationChannel } from "./configuration-channel";
import { AppearanceSection, StudioSection } from "./appearance-panel";
import { ConfigurationSection } from "./configuration-panel";
import { DependenciesSection } from "./dependencies-panel";
import { secretsPageChannel, type SecretsChannel } from "./secrets-channel";
import { SecretsSection } from "./secrets-panel";
import { closesOnEscape, TAB_BODY_CLASS } from "./settings-layout";
import {
  HELM_HIDE_EVENT,
  HELM_SHELL_CHANGED_EVENT,
  helmShellHost,
  helmTabVisible,
} from "./helm-shell";
// By relative path: `karst/helm/panel`'s declaration flattens these types, and may name no private package.
import {
  announceFirstAcceptedChange,
  KARSTBOX_DELIVERY_VERSION_ATTRIBUTE,
  type AcceptedStatusSource,
  type KarstboxBridge,
  type KarstboxBridgeHostElement,
} from "../../../client-runtime/src/karstbox-bridge";
import { readKarstboxFlag } from "./karstbox-flag";
import {
  createKarstboxProjectChannel,
  projectPageChannel,
  type ProjectChannel,
} from "./project-channel";
import {
  createStarterSwitch,
  PrivacySection,
  ProjectSection,
  RestartBannerCallout,
  StarterSwitchDialog,
} from "./project-panel";
import { useProjectControls } from "./project-controls";
import { restartBanner } from "./restart-banner";
import { deployPageChannel, type DeployChannel } from "./deploy-channel";

export interface SettingsPanelMount {
  dispose(): void;
  prepareReload(): boolean;
}
export interface SettingsPanelOptions {
  /**
   * karstbox's editor bridge. Defaults to the shell's `<html data-karstbox>` mark:
   * absent for a local project, otherwise the bridge the shell handed over on `element`, which it
   * owns and disposes. `false` forces the local panel; `{ bridge: null }` is a karstbox without a
   * usable page origin.
   */
  readonly karstbox?: false | { readonly bridge: KarstboxBridge | null };
  /** Where the first accepted change is observed. Defaults to Helm history stream. */
  readonly history?: AcceptedStatusSource;
  /** The dependency controls' transport. Defaults to the page's own. */
  readonly dependencies?: DependencyChannel;
  /** The configuration controls' transport. Defaults to the page's own. */
  readonly configuration?: ConfigurationChannel;
  /** The Secrets section's transport. Defaults to the page's own. */
  readonly secrets?: SecretsChannel;
  /** The local Project section's transport. Defaults to the page's own; karstbox uses its bridge. */
  readonly project?: ProjectChannel;
  /** Deploy's transport, the service's route in every host. Defaults to the page's own. */
  readonly deploy?: DeployChannel;
}

function SettingsPanel(props: {
  readonly dependencies: DependencyChannel;
  readonly configuration: ConfigurationChannel;
  readonly secrets: SecretsChannel;
  readonly project: ProjectChannel | null;
  readonly deploy: DeployChannel;
  /** `undefined`: local project. `null`: karstbox without a page origin. */
  readonly karstbox?: KarstboxBridge | null;
}): JSX.Element {
  const integrated = helmShellHost(document) !== null;
  // Integrated, the sections mount on the Settings tab's first show and stay mounted: each reads
  // its status as it mounts, and a karstbox editor mounts this panel at page load.
  const [open, setOpen] = createSignal(integrated && helmTabVisible(document, "settings"));
  // Shared with the dock's Quick settings (`project-controls.ts`); its confirmations show here
  // after the person last pressed or focused this tab.
  const controls = useProjectControls(document, () => ({
    project: props.project,
    deploy: props.deploy,
  }));
  const { project, deploy, setRestartNeeds } = controls;
  const starterSwitch = props.karstbox ? createStarterSwitch(props.karstbox) : undefined;
  const banner = () => restartBanner(controls.restartNeeds());
  const restart = props.project === null ? {} : { onRestart: () => project.restart() };
  // Controls the dock created read before this tab showed: shown at mount, it reads them now.
  if (!controls.created && integrated && helmTabVisible(document, "settings")) {
    project.probe();
    deploy.refresh();
  }
  // Export availability can change while Settings is hidden (a new accepted revision, a fresh
  // install): re-read it whenever the Settings tab is shown again.
  if (integrated) {
    let shown = helmTabVisible(document, "settings");
    const changed = (): void => {
      const now = helmTabVisible(document, "settings");
      if (now && !shown) {
        setOpen(true);
        project.probe();
        deploy.refresh();
      }
      shown = now;
    };
    document.addEventListener(HELM_SHELL_CHANGED_EVENT, changed);
    onCleanup(() => document.removeEventListener(HELM_SHELL_CHANGED_EVENT, changed));
  }
  let launcher!: HTMLButtonElement;
  let drawer!: HTMLDivElement;
  const close = (): void => {
    if (integrated) document.dispatchEvent(new CustomEvent(HELM_HIDE_EVENT));
    else {
      setOpen(false);
      queueMicrotask(() => launcher?.focus());
    }
  };
  const show = (): void => {
    setOpen(true);
    project.probe();
    deploy.refresh();
    queueMicrotask(() => drawer?.focus());
  };

  return (
    <aside
      data-settings-panel=""
      data-state={open() ? "open" : "closed"}
      aria-label={integrated ? "Settings" : "Studio settings"}
      class={
        integrated
          ? "flex min-h-0 flex-1 flex-col bg-sidebar text-sidebar-foreground font-sans"
          : open()
            ? "fixed inset-0 z-50 flex flex-col bg-sidebar text-sidebar-foreground font-sans sm:inset-y-0 sm:left-0 sm:right-auto sm:w-[min(34rem,100vw)] sm:border-r sm:border-border sm:shadow-[1px_0_8px_rgb(0_0_0/0.04)] sm:dark:shadow-[1px_0_12px_rgb(0_0_0/0.25)]"
            : "fixed bottom-4 left-28 z-30 font-sans"
      }
    >
      <HelmToaster />
      {starterSwitch === undefined ? null : (
        <StarterSwitchDialog switch={starterSwitch} actions={project} />
      )}
      <Show
        when={open()}
        fallback={
          integrated ? null : (
            <Button ref={launcher} type="button" size="sm" aria-expanded="false" onClick={show}>
              Settings
            </Button>
          )
        }
      >
        <Show when={!integrated}>
          <header class="relative z-10 flex items-center gap-2 border-b border-border px-3 py-2 shadow-[0_1px_8px_rgb(0_0_0/0.04)] dark:shadow-[0_1px_12px_rgb(0_0_0/0.25)]">
            <h2 class="text-sm font-semibold">Settings</h2>
            <Button type="button" size="sm" variant="ghost" class="ml-auto" onClick={close}>
              Close
            </Button>
          </header>
        </Show>
        <div
          ref={drawer}
          tabindex={-1}
          data-settings-drawer=""
          class={TAB_BODY_CLASS}
          onPointerDown={() => controls.claim()}
          onFocusIn={() => controls.claim()}
          onKeyDown={(event) => {
            if (closesOnEscape(event, drawer)) {
              event.preventDefault();
              close();
            }
          }}
        >
          <Show when={banner()}>
            {(text) => <RestartBannerCallout text={text()} actions={project} />}
          </Show>
          <ProjectSection
            actions={project}
            karstbox={props.karstbox}
            {...(starterSwitch === undefined ? {} : { starterSwitch })}
            deploy={deploy}
            dialogs={controls.ownsDialogs()}
          />
          <AppearanceSection />
          <StudioSection />
          <SecretsSection
            channel={props.secrets}
            {...restart}
            onRestartNeed={(secrets) => setRestartNeeds((needs) => ({ ...needs, secrets }))}
          />
          <DependenciesSection channel={props.dependencies} />
          <ConfigurationSection
            channel={props.configuration}
            readOnly={props.karstbox !== undefined}
            onRestartPending={(configuration) =>
              setRestartNeeds((needs) => ({ ...needs, configuration }))
            }
          />
          <Show when={props.karstbox !== undefined}>
            <PrivacySection karstbox={props.karstbox ?? null} />
          </Show>
        </div>
      </Show>
    </aside>
  );
}

/** A shell mount; it keeps no input across a reload. */
export function mountSettingsPanel(
  element: HTMLElement,
  options: SettingsPanelOptions = {},
): SettingsPanelMount {
  let karstbox: KarstboxBridge | null | undefined;
  if (options.karstbox === false) karstbox = undefined;
  else if (options.karstbox !== undefined) karstbox = options.karstbox.bridge;
  // An unframed editor has no page to act on: the shell made no bridge, so its controls stay disabled.
  else if (readKarstboxFlag(document))
    karstbox = (element as KarstboxBridgeHostElement).karstboxBridge ?? null;
  const stopAnnounce = karstbox
    ? announceFirstAcceptedChange(
        options.history ?? helmHistoryStatusSource(),
        karstbox,
        document.documentElement.getAttribute(KARSTBOX_DELIVERY_VERSION_ATTRIBUTE) ?? undefined,
      )
    : () => {};
  const project =
    karstbox === undefined
      ? (options.project ?? projectPageChannel())
      : karstbox === null
        ? null
        : createKarstboxProjectChannel({ bridge: karstbox });
  const dispose = render(
    () => (
      <SettingsPanel
        karstbox={karstbox}
        project={project}
        deploy={options.deploy ?? deployPageChannel()}
        dependencies={options.dependencies ?? dependencyPageChannel()}
        configuration={options.configuration ?? configurationPageChannel()}
        secrets={options.secrets ?? secretsPageChannel()}
      />
    ),
    element,
  );
  return {
    dispose() {
      dispose();
      stopAnnounce();
    },
    prepareReload: () => true,
  };
}
