import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type { DependencyChangeResultV2 } from "@karst/authoring-surface/dependency-change-contract";
import type { ConfigurationStatusV1 } from "../configuration-protocol";
import type { SecretsStatusV1 } from "../secrets-protocol";
import { AppearanceSection, StudioSection } from "./appearance-panel";
import type { ConfigurationChannel } from "./configuration-channel";
import { ConfigurationSection } from "./configuration-panel";
import type { DeployChannel, DeployReply } from "./deploy-channel";
import { createDeployActions } from "./deploy-panel";
import { DependenciesSection } from "./dependencies-panel";
import type { DependencyChannel } from "./dependency-channel";
import { settingsNote, type SettingsNote } from "./settings-note";
import type { ProjectChannel, ProjectExportAvailability } from "./project-channel";
import {
  createProjectActions,
  createStarterSwitch,
  PrivacySection,
  ProjectSection,
  RestartBannerCallout,
  StarterSwitchDialog,
} from "./project-panel";
import { NO_RESTART_NEEDS, restartBanner, type RestartNeeds } from "./restart-banner";
import type { SecretsChannel } from "./secrets-channel";
import { SecretsSection } from "./secrets-panel";
import { TAB_BODY_CLASS } from "./settings-layout";
import { createSignal, Show } from "solid-js";

const meta = { title: "Helm/Settings" } satisfies Meta;

export default meta;

const projectChannel = (over: Partial<ProjectChannel> = {}): ProjectChannel => ({
  host: "local",
  restart: () => Promise.resolve({ kind: "confirm-runs", runs: "known" }),
  reset: () => Promise.resolve({ kind: "accepted", action: "reset" }),
  export: () => Promise.resolve(),
  exportAvailability: () =>
    Promise.resolve({
      default: "postgres",
      modes: { sqlite: { available: true }, postgres: { available: true } },
    }),
  onReport: () => () => undefined,
  ...over,
});

const exportBlocked = (reason: SettingsNote): ProjectExportAvailability => ({
  default: "postgres",
  modes: {
    sqlite: { available: false, reason },
    postgres: { available: false, reason },
  },
});

const CONFIGURATION: ConfigurationStatusV1 = {
  revision: 1,
  outcome: "status",
  digest: "0".repeat(64),
  text: "{}\n",
  drift: { state: "current" },
  settings: [
    {
      path: "delivery.hotReplace",
      group: "Delivery",
      label: "Hot replace",
      help: "Swap changed components in open pages without a reload.",
      kind: "boolean",
      default: true,
      written: "absent",
      running: true,
      editable: true,
    },
    {
      path: "style.preflight",
      group: "Style",
      label: "Preflight",
      help: "Reset browser styles before the project's own.",
      kind: "boolean",
      default: true,
      written: "absent",
      running: true,
      editable: true,
    },
  ],
};
const configurationChannel: ConfigurationChannel = {
  status: () => Promise.resolve({ kind: "served", value: CONFIGURATION }),
  set: () => Promise.resolve({ kind: "served", value: CONFIGURATION }),
  replace: () => Promise.resolve({ kind: "served", value: CONFIGURATION }),
};

const SECRETS: SecretsStatusV1 = {
  revision: 1,
  outcome: "status",
  digest: "1".repeat(64),
  names: ["DATABASE_URL", "PUBLIC_MAP_STYLE", "STRIPE_SECRET_KEY"],
  values: [{ name: "PUBLIC_MAP_STYLE", value: "streets-v12" }],
  missing: ["MAIL_API_KEY"],
  malformed: [],
};
const secretsChannel = (status: SecretsStatusV1 = SECRETS): SecretsChannel => ({
  status: () => Promise.resolve({ kind: "served", value: status }),
  set: () => Promise.resolve({ kind: "served", value: status }),
});

const HELD: DependencyChangeResultV2 = {
  revision: 2,
  outcome: "confirmation-required",
  changeId: "c1",
  origin: "add",
  dependencyIdentity: null,
  acceptedRevisionId: null,
  changed: [],
  newPackages: [
    { name: "date-fns", versions: ["4.1.0"], maintainers: ["kossnocorp"] },
    { name: "left-pad", versions: ["1.3.0"], maintainers: [] },
  ],
  warnings: [],
  diagnostics: [],
};
const DIRECT = [
  { name: "@solidjs/router", range: "0.16.0", version: "0.16.0", dev: false, release: true },
  { name: "date-fns", range: "^4.1.0", version: "4.1.0", dev: false, release: false },
  { name: "solid-js", range: "2.0.0-beta.1", version: "2.0.0-beta.1", dev: false, release: true },
  { name: "vitest", range: "^3.2.0", version: "3.2.4", dev: true, release: false },
];
const dependencyChannel = (pending: DependencyChangeResultV2 | null): DependencyChannel => ({
  status: () =>
    Promise.resolve({
      kind: "served",
      value: {
        pending,
        last: null,
        ended: [],
        waiting: pending === null ? [] : [pending.changeId],
        direct: DIRECT,
      },
    }),
  run: () => Promise.resolve({ kind: "served", value: HELD }),
  resolve: () => Promise.resolve({ kind: "served", value: HELD }),
  subscribe: () => () => undefined,
});

const frame = (content: () => unknown) => (
  <div
    class="flex min-h-0 flex-1 flex-col bg-sidebar text-sidebar-foreground font-sans"
    style={{ width: "520px", height: "100vh" }}
  >
    <div class={TAB_BODY_CLASS}>{content() as never}</div>
  </div>
);

/** Deploy's route answering `reply` to every command. */
const deployChannel = (reply: DeployReply): DeployChannel => ({
  status: () => Promise.resolve(reply),
  deploy: () => Promise.resolve(reply),
  update: () => Promise.resolve(reply),
  remove: () => Promise.resolve(reply),
  forget: () => Promise.resolve(reply),
});

const DEPLOY_READY: DeployReply = {
  kind: "status",
  status: {
    revision: 3,
    outcome: "deploy-status",
    availability: { available: true },
    deploy: { kind: "idle" },
    deploys: [],
  },
};

/**
 * The Settings tab as `settings-panel.tsx` composes it, natively: the Restart banner (one
 * configuration setting waits), Project without a Deploy row (a service without an exporter), Appearance, Secrets, Packages and Configuration.
 */
export const Tab: StoryObj<typeof meta> = {
  render: () =>
    frame(() => {
      const project = createProjectActions(projectChannel());
      const deploy = createDeployActions(deployChannel({ kind: "unavailable" }));
      const [needs, setNeeds] = createSignal<RestartNeeds>({
        ...NO_RESTART_NEEDS,
        configuration: 1,
      });
      return (
        <>
          <Show when={restartBanner(needs())}>
            {(text) => <RestartBannerCallout text={text()} actions={project} />}
          </Show>
          <ProjectSection actions={project} deploy={deploy} />
          <AppearanceSection />
          <StudioSection />
          <SecretsSection
            channel={secretsChannel()}
            onRestart={() => project.restart()}
            onRestartNeed={(secrets) => setNeeds((now) => ({ ...now, secrets }))}
          />
          <DependenciesSection channel={dependencyChannel(null)} />
          <ConfigurationSection channel={configurationChannel} />
        </>
      );
    }),
};

/** Export unavailable, and a Reset asking for confirmation (press Reset). */
export const ProjectStates: StoryObj<typeof meta> = {
  render: () =>
    frame(() => (
      <ProjectSection
        actions={createProjectActions(
          projectChannel({
            exportAvailability: () =>
              Promise.resolve(
                exportBlocked(
                  settingsNote("", [
                    {
                      code: "KST_INSTALLED_PACKAGE_MISSING",
                      message: "A source checkout has no release exporter.",
                    },
                  ]),
                ),
              ),
          }),
        )}
      />
    )),
};

/**
 * Export's split button (open the chevron): a SQLite project whose code uses raw Drizzle. SQLite is
 * the default but disabled with the refusal its export would answer; Postgres still exports.
 */
export const ProjectExportModes: StoryObj<typeof meta> = {
  render: () =>
    frame(() => (
      <ProjectSection
        actions={createProjectActions(
          projectChannel({
            exportAvailability: () =>
              Promise.resolve({
                default: "sqlite",
                modes: {
                  sqlite: {
                    available: false,
                    reason: settingsNote("", [
                      {
                        code: "KST_EJECT_PROJECT_NOT_EXPORTABLE",
                        message: "src/db.ts imports drizzle-orm; export it as Postgres.",
                      },
                    ]),
                  },
                  postgres: { available: true },
                },
              }),
          }),
        )}
      />
    )),
};

/**
 * The browser runtime: its note, the storage warning, Deploy, Download full backup, the Starter pill, a
 * secrets change the running app could not apply in the banner, and Privacy.
 */
export const ProjectKarstbox: StoryObj<typeof meta> = {
  render: () =>
    frame(() => {
      const bridge = {
        pageOrigin: "https://page.example.test",
        state: () => ({
          persisted: false,
          telemetry: true,
          starters: {
            offered: [
              { name: "chat", title: "Chat", description: "A chat application." },
              { name: "empty", title: "Empty", description: "A blank project." },
            ],
            starter: "chat",
          },
        }),
        subscribe: () => () => undefined,
        setTelemetry: () => undefined,
        switchStarter: () => undefined,
      };
      const actions = createProjectActions(
        projectChannel({
          host: "karstbox",
          backup: () => Promise.resolve({ kind: "confirm-runs", runs: "unknown" }),
        }),
      );
      const starterSwitch = createStarterSwitch(bridge as never);
      const banner = restartBanner({ ...NO_RESTART_NEEDS, secrets: "failed" });
      return (
        <>
          {banner === null ? null : <RestartBannerCallout text={banner} actions={actions} />}
          <ProjectSection
            actions={actions}
            karstbox={bridge as never}
            starterSwitch={starterSwitch}
            deploy={createDeployActions(deployChannel(DEPLOY_READY))}
          />
          <PrivacySection karstbox={bridge as never} />
          <StarterSwitchDialog switch={starterSwitch} actions={actions} />
        </>
      );
    }),
};

/** A malformed `.env` line blocks saving; one name is referenced but not set. */
export const SecretsMalformed: StoryObj<typeof meta> = {
  render: () =>
    frame(() => (
      <SecretsSection
        channel={secretsChannel({
          ...SECRETS,
          malformed: [{ line: 4, reason: "no-equals" }],
        })}
      />
    )),
};

/** A held dependency change: with no Helm shell the dialog does not open by itself; Review opens it. */
export const DependencyHeld: StoryObj<typeof meta> = {
  render: () => frame(() => <DependenciesSection channel={dependencyChannel(HELD)} />),
};
