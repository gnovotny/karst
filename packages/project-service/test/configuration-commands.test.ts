import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAuthoringGateway } from "./helpers/author-gateway.js";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Hex } from "@karst/crypto";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import {
  instructionSetTitle,
  SETTINGS_INSTRUCTION_SET_DESCRIPTION_MAX,
  SETTINGS_INSTRUCTION_OPTIONS_MAX,
} from "@karst/chat/settings-protocol";
import {
  CONFIGURATION_COMMANDS_PATH,
  CONFIGURATION_OPTION_DESCRIPTION_MAX,
  CONFIGURATION_OPTIONS_MAX,
  configurationSettingRestartPending,
  parseConfigurationReplyV1,
  type ConfigurationCommandV1,
  type ConfigurationSettingV1,
  type ConfigurationStatusV1,
} from "@karst/helm/configuration-protocol";

import {
  PRODUCTION_INSTRUCTION_SET_REGISTRY,
  PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER,
  resolveProjectAgentConfiguration,
} from "../src/agent-composition.js";
import {
  createProjectConfigurationCommands,
  type ProjectConfigurationCommandsV1,
  type ProjectConfigurationFileSystem,
} from "../src/configuration-commands.js";
import type { ProjectConfigurationDrift } from "../src/configuration-drift.js";
import type { KarstConfigurationRegistries } from "../src/configuration-resolution.js";
import { helmInstructionSets, karstConfigurationSettings } from "../src/configuration-settings.js";
import { parseKarstConfiguration, type KarstAdmissionRuntime } from "../src/definition.js";
import { nodeProjectConfigurationFileSystem } from "../src/node-adapters.js";

import { createAuthoringEvents } from "../src/authoring-events.js";
import { acceptKarstConfiguration } from "../src/project-root.js";
import {
  FIXTURE_INSTRUCTION_SET,
  FIXTURE_OPTION,
  TWO_INSTRUCTION_SETS,
} from "./fixtures/instruction-sets.js";
import {
  INSTRUCTION_OPTIONS_MAX,
  INSTRUCTION_SET_DESCRIPTION_MAX,
  // @ts-expect-error — the generator is a plain .mjs script; its registry bounds are imported here.
} from "../../../scripts/gen-prompt-fragments.mjs";

/** The minimal valid file: every other key takes its default. */
const DEFAULT_FILE = `{"data":{"database":{"kind":"pglite"}},"agent":{"protocols":["patch","source-edit"]}}\n`;
/** `karst create`'s file (`packages/cli/src/create-templates.ts`). */
const starterFile = (nativeFilesystem: boolean) =>
  `{\n  "data": {\n    "database": {\n      "kind": "pglite"\n    }\n  },\n  "agent": {\n    "protocols": ["patch", "source-edit"]\n  },\n  "authoring": {\n    "nativeFilesystem": ${String(nativeFilesystem)}\n  }\n}\n`;

function rows(
  text: string,
  running = text,
  runtime: KarstAdmissionRuntime = "native",
  instructionSets = PRODUCTION_INSTRUCTION_SET_REGISTRY,
) {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    raw = undefined;
  }
  return karstConfigurationSettings({
    raw,
    running: parseKarstConfiguration(running),
    runtime,
    instructionSets,
  });
}
const row = (settings: readonly ConfigurationSettingV1[], path: string) =>
  settings.find((setting) => setting.path === path)!;
const pending = (settings: readonly ConfigurationSettingV1[]) =>
  settings.filter(configurationSettingRestartPending).map((setting) => setting.path);

describe("configuration setting rows", () => {
  it("wait for no restart when the file is the running configuration", () => {
    const equivalent = JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: {
        protocols: ["patch", "source-edit"],
      },
      // A scalar executor validates to the pair; the object form of confirmations is enabled.
      execution: {
        defaultExecutor: "esm",
        previews: false,
        runtimeTracking: true,
        nodeBuiltinImports: false,
      },
      admission: { confirmations: { enabled: true, removals: false }, typeChecker: "tsrs" },
      style: { catalogCss: "prebuilt", nfCandidateDiscovery: false },
      // Auto-reprint implies auto-repair, but the row compares the key as written.
      authoring: { autoReprint: true },
      packages: { approval: "none" },
      routing: { pages: "files", directory: "src/routes" },
      entry: "src/app.tsx",
    });
    for (const text of [DEFAULT_FILE, starterFile(true), starterFile(false), equivalent]) {
      expect(pending(rows(text))).toEqual([]);
    }
    const settings = rows(equivalent);
    expect(row(settings, "execution.defaultExecutor")).toMatchObject({
      written: { client: "esm", server: "esm" },
      running: { client: "esm", server: "esm" },
    });
    expect(row(settings, "admission.confirmations")).toMatchObject({
      written: true,
      running: true,
    });
    expect(row(settings, "admission.confirmations.blastRadius")).toMatchObject({
      written: "absent",
      running: false,
    });
    expect(row(settings, "authoring.autoRepair")).toMatchObject({
      written: "absent",
      default: false,
      running: false,
    });
    expect(row(settings, "execution.partialComponentPreviews")).toMatchObject({
      written: "absent",
      running: true,
    });
    expect(row(settings, "execution.partialPreviewFence")).toMatchObject({
      kind: "boolean",
      written: "absent",
      default: false,
      running: false,
    });
  });

  it("report written, running and default per key, and mark only the changed keys", () => {
    const changed = JSON.stringify({
      ...(JSON.parse(DEFAULT_FILE) as object),
      delivery: { ssr: true },
      agent: {
        protocols: ["patch", "source-edit"],
        programChatProjectSource: false,
      },
    });
    const settings = rows(changed, DEFAULT_FILE);
    expect(pending(settings)).toEqual(["delivery.ssr", "agent.programChatProjectSource"]);
    expect(row(settings, "delivery.ssr")).toMatchObject({
      kind: "boolean",
      default: false,
      written: true,
      running: false,
      editable: true,
    });
    expect(row(settings, "agent.programChatProjectSource")).toMatchObject({
      default: true,
      written: false,
      running: true,
    });
    expect(row(settings, "execution.defaultExecutor")).toMatchObject({
      kind: "choice",
      written: "absent",
      default: { client: "interpreter", server: "interpreter" },
      running: { client: "interpreter", server: "interpreter" },
    });
    // The default and the split (interpreted client, ES module server) are distinct choices.
    expect(row(settings, "execution.defaultExecutor").options).toEqual([
      { value: { client: "interpreter", server: "interpreter" }, label: "Interpreter" },
      {
        value: { client: "interpreter", server: "esm" },
        label: "Interpreted client, ES module server",
      },
      { value: { client: "esm", server: "esm" }, label: "ES modules" },
    ]);
    expect(row(settings, "data.database.kind")).toMatchObject({
      kind: "value",
      group: "Data and source",
      editable: false,
      running: "pglite",
    });
    expect(row(settings, "data.database.removedData")).toMatchObject({
      kind: "choice",
      group: "Data and source",
      editable: true,
      default: "retain",
      written: "absent",
      running: "retain",
    });
    expect(
      row(settings, "data.database.removedData").options!.map((option) => option.value),
    ).toEqual(["retain", "delete"]);
    expect(row(settings, "data.database.commit")).toMatchObject({
      kind: "choice",
      group: "Data and source",
      editable: true,
      default: "transaction",
      written: "absent",
      running: "transaction",
    });
    expect(row(settings, "data.database.commit").options!.map((option) => option.value)).toEqual([
      "transaction",
      "autocommit",
    ]);
    expect(row(settings, "routing")).toMatchObject({
      editable: false,
      default: null,
      written: "absent",
      running: null,
    });
    expect(new Set(settings.map((setting) => setting.group))).toEqual(
      new Set([
        "Execution",
        "Delivery",
        "Admission",
        "Style",
        "Packages",
        "Authoring",
        "Agent",
        "Data and source",
      ]),
    );
  });

  it("name profile denials and use the profile's type checker default", () => {
    // Confirmations on, so only profile denials remain unavailable.
    const enabled = JSON.stringify({
      ...(JSON.parse(DEFAULT_FILE) as object),
      admission: { confirmations: true },
    });
    const native = rows(enabled, DEFAULT_FILE);
    // The network relay exists only in karstbox.
    expect(
      native.filter((setting) => setting.unavailable !== undefined).map((setting) => setting.path),
    ).toEqual(["agent.networkRelay"]);
    expect(row(native, "agent.networkRelay").unavailable).toBe("Only in the browser.");
    expect(row(native, "admission.typeChecker")).toMatchObject({
      default: "tsrs",
      running: "tsrs",
    });
    // On karstbox the whole file is read only, so no row carries its own reason.
    const karstbox = rows(enabled, DEFAULT_FILE, "browser-runtime");
    expect(karstbox.filter((setting) => setting.unavailable !== undefined)).toEqual([]);
    expect(row(karstbox, "admission.typeChecker")).toMatchObject({
      default: "strada",
      running: "strada",
    });
    expect(pending(karstbox)).toEqual(["admission.confirmations"]);
  });

  it("offer the agent network rows: a choice, an editable list and a karstbox-only boolean", () => {
    const settings = rows(DEFAULT_FILE);
    expect(row(settings, "agent.network")).toMatchObject({
      kind: "choice",
      group: "Agent",
      editable: true,
      default: "full",
      written: "absent",
      running: "full",
    });
    expect(row(settings, "agent.network").options!.map((option) => option.value)).toEqual([
      "full",
      "allowlist",
    ]);
    expect(row(settings, "agent.networkAllow")).toMatchObject({
      kind: "list",
      group: "Agent",
      editable: true,
      default: [],
      written: "absent",
      running: [],
    });
    expect(row(settings, "agent.networkAllow").options).toBeUndefined();
    expect(row(settings, "agent.networkRelay")).toMatchObject({
      kind: "boolean",
      group: "Agent",
      editable: true,
      default: false,
      written: "absent",
      running: false,
    });
    // The closed wire shape: a list row carries arrays of strings and no options.
    const status = {
      revision: 1,
      outcome: "status",
      digest: "a".repeat(64),
      text: DEFAULT_FILE,
      drift: { state: "current" },
      settings,
    };
    expect(parseConfigurationReplyV1(JSON.parse(JSON.stringify(status)))).toEqual(status);
    const listRow = settings.findIndex((setting) => setting.path === "agent.networkAllow");
    const malformed = (patch: Record<string, unknown>) =>
      JSON.parse(
        JSON.stringify({
          ...status,
          settings: settings.map((setting, index) =>
            index === listRow ? { ...setting, ...patch } : setting,
          ),
        }),
      );
    for (const patch of [
      { default: "none" },
      { running: [1] },
      { options: [{ value: "x", label: "X" }] },
    ]) {
      expect(() => parseConfigurationReplyV1(malformed(patch)), JSON.stringify(patch)).toThrow(
        TypeError,
      );
    }
    // `written` is the file's value as is, so a hand-edited non-list still serves.
    expect(() =>
      parseConfigurationReplyV1(malformed({ written: "https://a.test/" })),
    ).not.toThrow();
  });

  it("offer the production probing set with its picker description", () => {
    expect(row(rows(DEFAULT_FILE), "agent.instructionSet").options).toContainEqual({
      value: "probing",
      label: "Probing",
      description: "Asks more often to clarify intent.",
    });
  });

  it("offer the instruction options with their descriptions and groups", () => {
    const settings = rows(DEFAULT_FILE, DEFAULT_FILE, "native", TWO_INSTRUCTION_SETS);
    expect(row(settings, "agent.instructionSet")).toMatchObject({
      kind: "options",
      group: "Agent",
      editable: true,
      // An absent key selects no option.
      default: [],
      written: "absent",
      running: [],
      groups: [],
    });
    expect(row(settings, "agent.instructionSet").options).toEqual(
      TWO_INSTRUCTION_SETS.options.map(({ id, description }) => ({
        value: id,
        label: instructionSetTitle(id),
        description,
      })),
    );
    // The production options carry their group, and the row its title and empty choice.
    const production = row(rows(DEFAULT_FILE), "agent.instructionSet");
    expect(production.groups).toEqual([
      {
        id: "approach",
        label: "Approach",
        none: {
          label: "Balanced",
          description: "Uses templates where they fit, writes code for the rest.",
        },
      },
    ]);
    expect(production.options?.map((option) => [option.value, option.group])).toEqual([
      ["assembler", "approach"],
      ["coder", "approach"],
      ["prepared", undefined],
      ["probing", undefined],
    ]);
    expect(
      parseConfigurationReplyV1(
        JSON.parse(
          JSON.stringify({
            revision: 1,
            outcome: "status",
            digest: "a".repeat(64),
            text: DEFAULT_FILE,
            drift: { state: "current" },
            settings,
          }),
        ),
      ),
    ).toMatchObject({ settings });
  });

  it("bound the instruction options as the registry and the launch reply do", () => {
    // The generator refuses a registry past these bounds, so every registered option fits both readers.
    expect([
      INSTRUCTION_OPTIONS_MAX,
      SETTINGS_INSTRUCTION_OPTIONS_MAX,
      CONFIGURATION_OPTIONS_MAX,
    ]).toEqual([32, 32, 32]);
    expect([
      INSTRUCTION_SET_DESCRIPTION_MAX,
      SETTINGS_INSTRUCTION_SET_DESCRIPTION_MAX,
      CONFIGURATION_OPTION_DESCRIPTION_MAX,
    ]).toEqual([1024, 1024, 1024]);
    const settings = rows(DEFAULT_FILE, DEFAULT_FILE, "native", TWO_INSTRUCTION_SETS);
    const at = settings.findIndex((setting) => setting.path === "agent.instructionSet");
    const reply = (description: string) => ({
      revision: 1,
      outcome: "status",
      digest: "a".repeat(64),
      text: DEFAULT_FILE,
      drift: { state: "current" },
      settings: settings.map((setting, index) =>
        index === at
          ? { ...setting, options: [{ value: "terse", label: "Terse", description }] }
          : setting,
      ),
    });
    expect(() =>
      parseConfigurationReplyV1(reply("d".repeat(CONFIGURATION_OPTION_DESCRIPTION_MAX))),
    ).not.toThrow();
    expect(() =>
      parseConfigurationReplyV1(reply("d".repeat(CONFIGURATION_OPTION_DESCRIPTION_MAX + 1))),
    ).toThrow(TypeError);
  });

  it("mark the common rows Helm shows open, on the wire only when true", () => {
    const settings = rows(DEFAULT_FILE);
    expect(
      settings.filter((setting) => setting.common === true).map((setting) => setting.path),
    ).toEqual([
      "execution.previews",
      "delivery.ssr",
      "admission.confirmations",
      "admission.confirmations.removals",
      "admission.confirmations.blastRadius",
      "packages.approval",
      "agent.instructionSet",
      "agent.network",
      "agent.networkAllow",
      "data.database.removedData",
      "data.database.commit",
    ]);
    expect(settings.every((setting) => setting.common === true || !("common" in setting))).toBe(
      true,
    );
    const status = {
      revision: 1,
      outcome: "status",
      digest: "a".repeat(64),
      text: DEFAULT_FILE,
      drift: { state: "current" },
      settings,
    };
    expect(parseConfigurationReplyV1(JSON.parse(JSON.stringify(status)))).toEqual(status);
    for (const common of [false, "true", 1, null]) {
      expect(
        () =>
          parseConfigurationReplyV1({
            ...status,
            settings: settings.map((setting, index) =>
              index === 0 ? { ...setting, common } : setting,
            ),
          }),
        JSON.stringify(common),
      ).toThrow(TypeError);
    }
  });

  it("read every key as absent when the file is not JSON", () => {
    expect(rows("{ not json", DEFAULT_FILE).every((setting) => setting.written === "absent")).toBe(
      true,
    );
  });
});

describe("configuration commands", () => {
  let root: string;
  let path: string;
  const runtimeOf = (
    runtime: KarstAdmissionRuntime,
    running = DEFAULT_FILE,
    fileSystem: ProjectConfigurationFileSystem = nodeProjectConfigurationFileSystem,
    registries: KarstConfigurationRegistries = PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER.registries,
  ) =>
    createProjectConfigurationCommands({
      project: { root, configurationPath: path },
      running: parseKarstConfiguration(running),
      runtime,
      registries,
      fileSystem,
      // Drift reads the file through the file system it is given, as `inspectProjectConfigurationDrift` does.
      inspectDrift: async (fileSystem): Promise<ProjectConfigurationDrift> => {
        try {
          await acceptKarstConfiguration(
            {
              root,
              configurationPath: path,
              karstDirectory: "",
              socketsDirectory: "",
              controlSocketPath: "",
            },
            fileSystem,
          );
          return { status: { state: "current", activeDigest: "b3:0" } };
        } catch (error) {
          const coded = error as { code: string; fault: "user"; message: string };
          return {
            status: { state: "invalid", activeDigest: "b3:0" },
            error,
            diagnostic: { code: coded.code, fault: coded.fault, message: coded.message },
          };
        }
      },
    });
  let commands: ProjectConfigurationCommandsV1;
  const read = () => readFile(path, "utf8");
  const refusal = async (command: ConfigurationCommandV1) => {
    const error = await commands.run(command).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeDefined();
    return error as { code: string; repair: { params: Record<string, unknown> } };
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "karst-configuration-"));
    path = join(root, "karst.config.json");
    await writeFile(path, starterFile(false));
    commands = runtimeOf("native");
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("reads the file, its digest and its drift", async () => {
    const status = await commands.run({ kind: "status" });
    expect(status).toMatchObject({
      revision: 1,
      outcome: "status",
      text: starterFile(false),
      digest: sha256Hex(starterFile(false)),
      drift: { state: "current" },
    });
    expect(parseConfigurationReplyV1(JSON.parse(JSON.stringify(status)))).toEqual(status);
    await writeFile(path, "{ broken");
    const broken = await commands.run({ kind: "status" });
    expect(broken.drift).toMatchObject({
      state: "invalid",
      diagnostic: { code: "KST_CONFIGURATION_INVALID" },
    });
    expect(broken.text).toBe("{ broken");
    expect(broken.settings.every((setting) => setting.written === "absent")).toBe(true);
  });

  it("refuses a stale basis and leaves a hand edit untouched", async () => {
    const { digest } = await commands.run({ kind: "status" });
    const edited = `${starterFile(false)}\n`;
    await writeFile(path, edited);
    const set = await refusal({
      kind: "set",
      basis: digest,
      changes: [{ path: "delivery.ssr", value: true }],
    });
    expect(set).toMatchObject({
      code: "KST_CONFIGURATION_CHANGED_ON_DISK",
      repair: { id: "reload-karst-configuration", params: { path } },
    });
    expect(await refusal({ kind: "replace", basis: digest, text: DEFAULT_FILE })).toMatchObject({
      code: "KST_CONFIGURATION_CHANGED_ON_DISK",
    });
    expect(await read()).toBe(edited);
  });

  it("writes removed-data deletion beside the database kind", async () => {
    const { digest } = await commands.run({ kind: "status" });
    const set = await commands.run({
      kind: "set",
      basis: digest,
      changes: [{ path: "data.database.removedData", value: "delete" }],
    });
    expect(JSON.parse(await read())).toMatchObject({
      data: { database: { kind: "pglite", removedData: "delete" } },
    });
    expect(row(set.settings, "data.database.removedData")).toMatchObject({ written: "delete" });
  });

  it("lets only one of two saves on the same basis land", async () => {
    const { digest } = await commands.run({ kind: "status" });
    const results = await Promise.allSettled([
      commands.run({
        kind: "set",
        basis: digest,
        changes: [{ path: "delivery.ssr", value: true }],
      }),
      commands.run({
        kind: "set",
        basis: digest,
        changes: [{ path: "execution.previews", value: false }],
      }),
    ]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect((results[1] as PromiseRejectedResult).reason).toMatchObject({
      code: "KST_CONFIGURATION_CHANGED_ON_DISK",
    });
    expect(JSON.parse(await read())).toMatchObject({ delivery: { ssr: true } });
  });

  it("writes nothing for an invalid change", async () => {
    const { digest } = await commands.run({ kind: "status" });
    for (const changes of [
      [
        { path: "authoring.autoRepair", value: false },
        { path: "authoring.autoReprint", value: true },
      ],
      [{ path: "execution.defaultExecutor", value: { client: "esm", server: "interpreter" } }],
      [{ path: "authoring.warmUp", value: "eager" }],
      [{ path: "data.database.removedData", value: "drop" }],
    ]) {
      expect(await refusal({ kind: "set", basis: digest, changes })).toMatchObject({
        code: "KST_CONFIGURATION_INVALID",
      });
    }
    expect(await refusal({ kind: "replace", basis: digest, text: "{}" })).toMatchObject({
      code: "KST_CONFIGURATION_INVALID",
    });
    // A locked key changes only through `replace`.
    expect(
      await refusal({
        kind: "set",
        basis: digest,
        changes: [{ path: "data.database.kind", value: "postgres-managed" }],
      }),
    ).toMatchObject({ code: "KST_HISTORY_REQUEST_INVALID" });
    expect(await read()).toBe(starterFile(false));
    expect(await readdir(root)).toEqual(["karst.config.json"]);
  });

  it("refuses every edit on karstbox and leaves the file byte-identical", async () => {
    commands = runtimeOf("browser-runtime");
    const { digest } = await commands.run({ kind: "status" });
    for (const command of [
      { kind: "set", basis: digest, changes: [{ path: "delivery.ssr", value: true }] },
      { kind: "replace", basis: digest, text: starterFile(true) },
      // Refused for being on karstbox, before the basis or the result is looked at.
      { kind: "set", basis: "stale", changes: [{ path: "admission.typeChecker", value: "tsrs" }] },
    ] satisfies ConfigurationCommandV1[]) {
      expect(await refusal(command)).toMatchObject({
        code: "KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY",
        repair: { id: "use-browser-runtime-template", params: { path } },
      });
    }
    expect(await read()).toBe(starterFile(false));
    expect(await readdir(root)).toEqual(["karst.config.json"]);
    expect(await commands.run({ kind: "status" })).toMatchObject({
      digest,
      text: starterFile(false),
      drift: { state: "current" },
    });
  });

  it("sets keys under new parents, removes keys and prunes emptied parents, keeping key order", async () => {
    let status: ConfigurationStatusV1 = await commands.run({ kind: "status" });
    status = await commands.run({
      kind: "set",
      basis: status.digest,
      changes: [
        { path: "packages.approval", value: "explicit" },
        { path: "execution.defaultExecutor", value: { client: "esm", server: "esm" } },
        { path: "admission.confirmations", value: true },
        { path: "admission.confirmations.removals", value: true },
      ],
    });
    expect(JSON.parse(status.text)).toEqual({
      ...(JSON.parse(starterFile(false)) as object),
      packages: { approval: "explicit" },
      execution: { defaultExecutor: { client: "esm", server: "esm" } },
      admission: { confirmations: { enabled: true, removals: true } },
    });
    expect(row(status.settings, "admission.confirmations")).toMatchObject({
      written: true,
      running: false,
    });
    expect(pending(status.settings)).toEqual([
      "execution.defaultExecutor",
      "admission.confirmations",
      "admission.confirmations.removals",
      "packages.approval",
    ]);
    status = await commands.run({
      kind: "set",
      basis: status.digest,
      changes: [
        { path: "packages.approval", remove: true },
        { path: "admission.confirmations", remove: true },
        { path: "authoring.autoRepair", remove: true },
      ],
    });
    const expected = JSON.parse(starterFile(false)) as object;
    expect(status.text).toBe(
      `${JSON.stringify({ ...expected, execution: { defaultExecutor: { client: "esm", server: "esm" } } }, null, 2)}\n`,
    );
    expect(Object.keys(JSON.parse(status.text) as object)).toEqual([
      "data",
      "agent",
      "authoring",
      "execution",
    ]);
    expect(status.digest).toBe(sha256Hex(await read()));
  });

  it("changes a confirmations sub-toggle only while confirmations are on", async () => {
    let status = await commands.run({ kind: "status" });
    expect(row(status.settings, "admission.confirmations.removals").unavailable).toBe(
      "Turn on confirmations first.",
    );
    expect(
      await refusal({
        kind: "set",
        basis: status.digest,
        changes: [{ path: "admission.confirmations.blastRadius", value: false }],
      }),
    ).toMatchObject({ code: "KST_HISTORY_REQUEST_INVALID" });
    expect(await read()).toBe(starterFile(false));
    status = await commands.run({
      kind: "set",
      basis: status.digest,
      changes: [{ path: "admission.confirmations", value: true }],
    });
    expect(row(status.settings, "admission.confirmations.removals").unavailable).toBeUndefined();
    status = await commands.run({
      kind: "set",
      basis: status.digest,
      changes: [{ path: "admission.confirmations.removals", value: false }],
    });
    expect(JSON.parse(status.text)).toMatchObject({
      admission: { confirmations: { enabled: true, removals: false } },
    });
  });

  it("sets admission.effectsAnalysis under a new parent, restart-bound", async () => {
    let status = await commands.run({ kind: "status" });
    expect(row(status.settings, "admission.effectsAnalysis")).toMatchObject({
      written: "absent",
      default: true,
      running: true,
    });
    status = await commands.run({
      kind: "set",
      basis: status.digest,
      changes: [{ path: "admission.effectsAnalysis", value: false }],
    });
    expect(JSON.parse(status.text)).toMatchObject({ admission: { effectsAnalysis: false } });
    expect(pending(status.settings)).toEqual(["admission.effectsAnalysis"]);
  });

  it("removes the temporary file when a write fails after creating it", async () => {
    commands = runtimeOf(
      "native",
      DEFAULT_FILE,
      Object.freeze({
        ...nodeProjectConfigurationFileSystem,
        writeFile: async (
          target: string,
          data: string,
          options: { readonly flag: "wx"; readonly mode: number },
        ) => {
          await nodeProjectConfigurationFileSystem.writeFile(target, data, options);
          throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
        },
      }),
    );
    const { digest } = await commands.run({ kind: "status" });
    await expect(
      commands.run({
        kind: "set",
        basis: digest,
        changes: [{ path: "delivery.ssr", value: true }],
      }),
    ).rejects.toThrow("no space left");
    expect(await readdir(root)).toEqual(["karst.config.json"]);
    expect(await read()).toBe(starterFile(false));
  });

  it("sets an allowlist, validating the whole list, and reports the rows as waiting for a restart", async () => {
    let status = await commands.run({ kind: "status" });
    const prefixes = ["https://example.com/docs", "http://localhost:8080/api"];
    status = await commands.run({
      kind: "set",
      basis: status.digest,
      changes: [
        { path: "agent.network", value: "allowlist" },
        { path: "agent.networkAllow", value: prefixes },
      ],
    });
    expect(JSON.parse(status.text).agent).toMatchObject({
      network: "allowlist",
      networkAllow: prefixes,
    });
    expect(row(status.settings, "agent.networkAllow")).toMatchObject({
      written: prefixes,
      running: [],
    });
    expect(pending(status.settings)).toEqual(["agent.network", "agent.networkAllow"]);
    expect(parseConfigurationReplyV1(JSON.parse(JSON.stringify(status)))).toEqual(status);

    // Editing one entry rewrites the whole list; emptying it removes the key, which equals the running list.
    status = await commands.run({
      kind: "set",
      basis: status.digest,
      changes: [{ path: "agent.networkAllow", value: ["https://example.com/docs/v2"] }],
    });
    expect(JSON.parse(status.text).agent.networkAllow).toEqual(["https://example.com/docs/v2"]);
    status = await commands.run({
      kind: "set",
      basis: status.digest,
      changes: [
        { path: "agent.networkAllow", remove: true },
        { path: "agent.network", remove: true },
      ],
    });
    expect(JSON.parse(status.text).agent).not.toHaveProperty("networkAllow");
    expect(pending(status.settings)).toEqual([]);
  });

  it("refuses an invalid prefix with its KST_CONFIGURATION_INVALID reason and leaves the file unchanged", async () => {
    const { digest } = await commands.run({ kind: "status" });
    for (const [value, reason] of [
      [["https://ok.test/", "example.com"], "malformed-network-prefix"],
      [["https://a.test/x?q=1"], "malformed-network-prefix"],
      [["https://user:pw@a.test/"], "malformed-network-prefix"],
      [["ftp://a.test/"], "malformed-network-prefix"],
      [[""], "malformed-network-prefix"],
      ["https://a.test/", "malformed-network-allow"],
    ] as const) {
      expect(
        await refusal({
          kind: "set",
          basis: digest,
          changes: [{ path: "agent.networkAllow", value }],
        }),
        JSON.stringify(value),
      ).toMatchObject({ code: "KST_CONFIGURATION_INVALID", repair: { params: { reason } } });
    }
    expect(
      await refusal({
        kind: "set",
        basis: digest,
        changes: [{ path: "agent.network", value: "open" }],
      }),
    ).toMatchObject({
      code: "KST_CONFIGURATION_INVALID",
      repair: { params: { reason: "unsupported-agent-network" } },
    });
    expect(await read()).toBe(starterFile(false));
    expect(await readdir(root)).toEqual(["karst.config.json"]);
  });

  it("refuses a list written on a stale digest with KST_CONFIGURATION_CHANGED_ON_DISK", async () => {
    const { digest } = await commands.run({ kind: "status" });
    const edited = `${starterFile(false)}\n`;
    await writeFile(path, edited);
    expect(
      await refusal({
        kind: "set",
        basis: digest,
        changes: [{ path: "agent.networkAllow", value: ["https://a.test/"] }],
      }),
    ).toMatchObject({ code: "KST_CONFIGURATION_CHANGED_ON_DISK" });
    expect(await read()).toBe(edited);
  });

  it("sets the project's instruction options for the next start, and refuses an unregistered or grouped pair", async () => {
    const registries = {
      ...PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER.registries,
      instructionSets: TWO_INSTRUCTION_SETS,
    };
    commands = runtimeOf(
      "native",
      starterFile(false),
      nodeProjectConfigurationFileSystem,
      registries,
    );
    let status = await commands.run({ kind: "status" });
    expect(
      await refusal({
        kind: "set",
        basis: status.digest,
        changes: [{ path: "agent.instructionSet", value: ["withdrawn"] }],
      }),
    ).toMatchObject({ code: "KST_UNKNOWN_AGENT_CONFIGURATION" });
    expect(
      await refusal({
        kind: "set",
        basis: status.digest,
        changes: [{ path: "agent.instructionSet", value: "fixture-terse" }],
      }),
    ).toMatchObject({ code: "KST_CONFIGURATION_INVALID" });
    expect(await read()).toBe(starterFile(false));
    expect(await readdir(root)).toEqual(["karst.config.json"]);

    status = await commands.run({
      kind: "set",
      basis: status.digest,
      changes: [{ path: "agent.instructionSet", value: FIXTURE_INSTRUCTION_SET.selection }],
    });
    expect(JSON.parse(await read()).agent).toEqual({
      protocols: ["patch", "source-edit"],
      instructionSet: FIXTURE_INSTRUCTION_SET.selection,
    });
    // The running service keeps its options until a restart.
    expect(row(status.settings, "agent.instructionSet")).toMatchObject({
      written: FIXTURE_INSTRUCTION_SET.selection,
      running: [],
    });
    expect(pending(status.settings)).toEqual(["agent.instructionSet"]);

    // The next start reads the file: its composition's set is the project's in the launch reply.
    const restarted = resolveProjectAgentConfiguration(
      (
        await acceptKarstConfiguration(
          {
            root,
            configurationPath: path,
            karstDirectory: "",
            socketsDirectory: "",
            controlSocketPath: "",
          },
          nodeProjectConfigurationFileSystem,
        )
      ).configuration,
      path,
      registries,
      "native",
    );
    expect(restarted.instructionSet.selection).toEqual(FIXTURE_INSTRUCTION_SET.selection);
    expect(helmInstructionSets(restarted.instructionSet.selection, TWO_INSTRUCTION_SETS)).toEqual({
      projectDefault: FIXTURE_INSTRUCTION_SET.selection,
      options: [FIXTURE_OPTION],
      groups: [],
    });

    // Emptying the selection removes the key: an absent key selects no option.
    status = await commands.run({
      kind: "set",
      basis: status.digest,
      changes: [{ path: "agent.instructionSet", remove: true }],
    });
    expect(JSON.parse(await read()).agent).toEqual({ protocols: ["patch", "source-edit"] });
    expect(pending(status.settings)).toEqual([]);
  });

  it("replaces the file byte for byte", async () => {
    const { digest } = await commands.run({ kind: "status" });
    const text = `{ "data": { "database": { "kind": "pglite" } },\n\t"agent": { "protocols": [ "patch" ] } }`;
    const status = await commands.run({ kind: "replace", basis: digest, text });
    expect(await read()).toBe(text);
    expect(status).toMatchObject({ text, digest: sha256Hex(text) });
    expect(row(status.settings, "agent.protocols")).toMatchObject({
      written: ["patch"],
      running: ["patch", "source-edit"],
    });
    expect(await readdir(root)).toEqual(["karst.config.json"]);
  });

  describe("a replace with the auth block locked", () => {
    const withAuth = (auth: unknown) =>
      JSON.stringify({ ...(JSON.parse(DEFAULT_FILE) as object), auth });

    it("needs the block unchanged, key order aside, and is free when unlocked", async () => {
      await writeFile(path, withAuth({ enabled: true, signup: "invite" }));
      const replace = async (text: string, authLocked: boolean) => {
        const { digest } = await commands.run({ kind: "status" });
        return commands.run({ kind: "replace", basis: digest, text }, authLocked);
      };
      await expect(replace(DEFAULT_FILE, true)).rejects.toMatchObject({
        code: "KST_ROLE_REQUIRED",
      });
      await expect(replace(withAuth({ enabled: false }), true)).rejects.toMatchObject({
        code: "KST_ROLE_REQUIRED",
      });
      const reordered = `${withAuth({ signup: "invite", enabled: true })}\n`;
      await replace(reordered, true);
      expect(await read()).toBe(reordered);
      await replace(DEFAULT_FILE, false);
      expect(await read()).toBe(DEFAULT_FILE);
    });

    it("treats a block added to a file with none as a change", async () => {
      const before = await read();
      const { digest } = await commands.run({ kind: "status" });
      await expect(
        commands.run({ kind: "replace", basis: digest, text: withAuth({ enabled: true }) }, true),
      ).rejects.toMatchObject({ code: "KST_ROLE_REQUIRED" });
      expect(await read()).toBe(before);
    });

    it("refuses over a file that cannot be compared, which an admin can still repair", async () => {
      await writeFile(path, "{ not json");
      const { digest } = await commands.run({ kind: "status" });
      await expect(
        commands.run({ kind: "replace", basis: digest, text: DEFAULT_FILE }, true),
      ).rejects.toMatchObject({ code: "KST_ROLE_REQUIRED" });
      expect(await read()).toBe("{ not json");
      await commands.run({ kind: "replace", basis: digest, text: DEFAULT_FILE }, false);
      expect(await read()).toBe(DEFAULT_FILE);
    });

    it("refuses a stale basis and an invalid file before it looks at the block", async () => {
      const { digest } = await commands.run({ kind: "status" });
      await expect(
        commands.run({ kind: "replace", basis: "stale", text: DEFAULT_FILE }, true),
      ).rejects.toMatchObject({ code: "KST_CONFIGURATION_CHANGED_ON_DISK" });
      await expect(
        commands.run({ kind: "replace", basis: digest, text: "{ not json" }, true),
      ).rejects.toMatchObject({ code: "KST_CONFIGURATION_INVALID" });
    });
  });
});

describe("configuration route", () => {
  const origin = "http://127.0.0.1:3000";
  const clientId = `pbc1_${"a".repeat(32)}` as const;
  const bytes = (value: string) => new TextEncoder().encode(value);
  const shell = new ProjectShellAssets({
    javascript: bytes("shell js"),
    stylesheet: bytes("shell css"),
    uiStylesheet: bytes("panel css"),
    graphJavascript: bytes("export class Graph {}"),
    highlighterJavascript: bytes("highlight js"),
    sansFontLatin: new Uint8Array([1]),
    sansFontLatinExt: new Uint8Array([2]),
    programRuntimeJavascript: bytes("program runtime js"),
  });
  function fixture(port: ProjectConfigurationCommandsV1 | undefined) {
    const gateway = createAuthoringGateway({
      events: createAuthoringEvents(() => undefined),
      browserOrigin: `${origin}/`,
      shell,
      mintClientId: () => clientId,
      configuration: () => port,
    });
    const ready = gateway.handle(
      new Request(`${origin}/`, {
        headers: { host: "127.0.0.1:3000", [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
      }),
    );
    return async (value: unknown, headers: Record<string, string> = {}, withOrigin = true) => {
      await ready;
      return gateway.handle(
        new Request(`${origin}${CONFIGURATION_COMMANDS_PATH}`, {
          method: "POST",
          body: JSON.stringify(value),
          headers: {
            host: "127.0.0.1:3000",
            ...(withOrigin ? { origin } : {}),
            [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
            "content-type": "application/json",
            ...headers,
          },
        }),
      );
    };
  }

  it("with auth disabled, runs a command with the auth block unlocked", async () => {
    const locks: (boolean | undefined)[] = [];
    const post = fixture({
      run: async (_command, authLocked) => {
        locks.push(authLocked);
        throw new Error("the lock is what this case reads");
      },
    });
    await post({ kind: "status" });
    expect(locks).toEqual([false]);
  });

  it("answers 404 without a port and guards origin, client and shape before the port", async () => {
    expect((await fixture(undefined)({ kind: "status" })).status).toBe(404);
    const commands: ConfigurationCommandV1[] = [];
    const post = fixture({
      run: async (command) => {
        commands.push(command);
        throw new Error("unreached");
      },
    });
    expect((await post({ kind: "status" }, { origin: "http://evil.test" })).status).toBe(403);
    // The route's own guard: a POST must name the served origin.
    expect((await post({ kind: "status" }, {}, false)).status).toBe(403);
    expect(
      (
        await post(
          { kind: "status" },
          { [PROJECT_BROWSER_CLIENT_HEADER]: `pbc1_${"b".repeat(32)}` },
        )
      ).status,
    ).toBe(403);
    for (const body of [
      { kind: "status", extra: 1 },
      { kind: "set", basis: "x", changes: [] },
      { kind: "set", basis: "a".repeat(64), changes: [{ path: "delivery.ssr" }] },
      { kind: "replace", basis: "a".repeat(64) },
    ]) {
      const response = await post(body);
      expect(response.status).toBe(400);
      expect(parseConfigurationReplyV1(await response.json())).toMatchObject({
        outcome: "refused",
      });
    }
    expect(commands).toEqual([]);
  });

  it("returns the status and a coded refusal as 409", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-configuration-route-"));
    try {
      const path = join(root, "karst.config.json");
      await writeFile(path, DEFAULT_FILE);
      const post = fixture(
        createProjectConfigurationCommands({
          project: { root, configurationPath: path },
          running: parseKarstConfiguration(DEFAULT_FILE),
          runtime: "native",
          registries: PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER.registries,
          fileSystem: nodeProjectConfigurationFileSystem,
          inspectDrift: async () => ({ status: { state: "current", activeDigest: "b3:0" } }),
        }),
      );
      const status = await post({ kind: "status" });
      expect(status.status).toBe(200);
      expect(parseConfigurationReplyV1(await status.json())).toMatchObject({
        outcome: "status",
        digest: sha256Hex(DEFAULT_FILE),
      });
      const stale = await post({
        kind: "set",
        basis: "0".repeat(64),
        changes: [{ path: "delivery.ssr", value: true }],
      });
      expect(stale.status).toBe(409);
      expect(parseConfigurationReplyV1(await stale.json())).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_CONFIGURATION_CHANGED_ON_DISK" }],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
