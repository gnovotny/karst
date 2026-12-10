import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type { ConfigurationSettingV1, ConfigurationStatusV1 } from "../configuration-protocol";
import type { ConfigurationChannel, ConfigurationReply } from "./configuration-channel";
import { ConfigurationSection } from "./configuration-panel";
import { TAB_BODY_CLASS } from "./settings-layout";

const meta = { title: "Helm/Configuration" } satisfies Meta;

export default meta;

const SETTINGS: readonly ConfigurationSettingV1[] = [
  {
    path: "execution.serverModules",
    group: "Execution",
    label: "Server modules",
    help: "Where server code runs.",
    kind: "choice",
    options: [
      { value: "worker", label: "Worker" },
      { value: "inline", label: "In the service" },
    ],
    default: "worker",
    written: "absent",
    running: "worker",
    editable: true,
  },
  {
    path: "delivery.hotReplace",
    group: "Delivery",
    label: "Hot replace",
    help: "Swap changed components without a reload.",
    kind: "boolean",
    default: true,
    written: false,
    running: true,
    editable: true,
    common: true,
  },
  {
    path: "delivery.port",
    group: "Delivery",
    label: "Port",
    help: "Where the service listens.",
    kind: "value",
    default: 4300,
    written: 4310,
    running: 4310,
    editable: false,
  },
  {
    path: "agent.network",
    group: "Agent",
    label: "Agent network",
    help: "What the agent's tools may reach.",
    kind: "choice",
    options: [
      { value: "full", label: "Full", description: "Any URL." },
      {
        value: "allowlist",
        label: "Allowlist",
        description: "GET and HEAD to the prefixes below; no web tools.",
      },
    ],
    default: "full",
    written: "allowlist",
    running: "allowlist",
    editable: true,
    common: true,
  },
  {
    path: "agent.instructionSet",
    group: "Agent",
    label: "Instructions",
    help: "What new chats start with.",
    kind: "options",
    options: [
      {
        value: "assembler",
        label: "Assembler",
        description: "Builds from templates first, then writes code.",
        group: "approach",
      },
      {
        value: "coder",
        label: "Coder",
        description: "Writes code instead of using templates.",
        group: "approach",
      },
      {
        value: "prepared",
        label: "Prepared",
        description: "Starts with key references loaded: fewer lookups, longer prompt.",
      },
      {
        value: "probing",
        label: "Probing",
        description: "Asks more often to clarify intent.",
      },
    ],
    groups: [
      {
        id: "approach",
        label: "Approach",
        none: {
          label: "Balanced",
          description: "Uses templates where they fit, writes code for the rest.",
        },
      },
    ],
    default: [],
    written: ["coder", "prepared"],
    running: [],
    editable: true,
    common: true,
  },
  {
    path: "agent.networkAllow",
    group: "Agent",
    label: "Allowed URL prefixes",
    help: "For Allowlist; empty allows nothing.",
    kind: "list",
    default: [],
    written: ["https://docs.solidjs.com", "https://developer.mozilla.org"],
    running: ["https://docs.solidjs.com"],
    editable: true,
    common: true,
  },
  {
    path: "agent.networkRelay",
    group: "Agent",
    label: "Use the network relay",
    help: "Send the agent's curl through the relay.",
    kind: "boolean",
    default: false,
    written: "absent",
    running: false,
    editable: true,
    unavailable: "Only in the browser.",
  },
];

const STATUS: ConfigurationStatusV1 = {
  revision: 1,
  outcome: "status",
  digest: "0".repeat(64),
  text: `{\n  "delivery": { "hotReplace": false, "port": 4310 },\n  "agent": { "networkAllow": ["https://docs.solidjs.com", "https://developer.mozilla.org"] }\n}\n`,
  drift: { state: "restart-required" },
  settings: SETTINGS,
};

function fixtureChannel(reply: ConfigurationReply): ConfigurationChannel {
  return {
    status: () => Promise.resolve(reply),
    set: () => Promise.resolve(reply),
    replace: () => Promise.resolve(reply),
  };
}

const frame = (content: () => unknown) => (
  <div
    class="flex min-h-0 flex-1 flex-col bg-sidebar text-sidebar-foreground font-sans"
    style={{ width: "520px", height: "100vh" }}
  >
    <div class={TAB_BODY_CLASS}>{content() as never}</div>
  </div>
);

/** Common rows open; the rest under Advanced by group, with Edit file at its end. */
export const Ready: StoryObj<typeof meta> = {
  render: () =>
    frame(() => (
      <ConfigurationSection channel={fixtureChannel({ kind: "served", value: STATUS })} />
    )),
};

/** The file does not validate: the diagnostic shows and Advanced and the editor open. */
export const Invalid: StoryObj<typeof meta> = {
  render: () =>
    frame(() => (
      <ConfigurationSection
        channel={fixtureChannel({
          kind: "served",
          value: {
            ...STATUS,
            drift: {
              state: "invalid",
              diagnostic: {
                code: "KST_CONFIGURATION_INVALID",
                fault: "user",
                message: "delivery.port must be an integer between 1 and 65535.",
              },
            },
          },
        })}
      />
    )),
};

/** The browser runtime: one line and a closed fold of read-only values. */
export const ReadOnly: StoryObj<typeof meta> = {
  render: () =>
    frame(() => (
      <ConfigurationSection
        readOnly
        channel={fixtureChannel({
          kind: "served",
          value: {
            ...STATUS,
            drift: { state: "current" },
            settings: SETTINGS.map(({ unavailable: _unavailable, ...setting }) => setting),
          },
        })}
      />
    )),
};

/** The first read failed: an error with Retry. */
export const ReadFailed: StoryObj<typeof meta> = {
  render: () =>
    frame(() => (
      <ConfigurationSection
        channel={fixtureChannel({ kind: "unknown", message: "The service did not answer." })}
      />
    )),
};

/** Waiting for the first read. */
export const Loading: StoryObj<typeof meta> = {
  render: () =>
    frame(() => (
      <ConfigurationSection
        channel={{
          ...fixtureChannel({ kind: "unavailable" }),
          status: () => new Promise(() => {}),
        }}
      />
    )),
};
