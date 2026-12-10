import { describe, expect, test } from "vitest";
import {
  parseConfigurationReplyV1,
  type ConfigurationSettingV1,
  type ConfigurationStatusV1,
} from "../src/configuration-protocol";
import {
  editorDirty,
  editorFollowing,
  editorFrom,
  editorStale,
  groupedSettings,
  isStaleRefusal,
  listAddChange,
  listEditChange,
  listEntries,
  listRemoveChange,
  optionsChange,
  optionsRow,
  replyNotice,
  restartPendingCount,
  rowControl,
  selectionChange,
  settingControllable,
  settingSelection,
  settingValueText,
  splitSettings,
} from "../src/panel/configuration-model";
import { settingsNote } from "../src/panel/settings-note";

const boolean = (over: Partial<ConfigurationSettingV1> = {}): ConfigurationSettingV1 => ({
  path: "style.tailwind",
  group: "Style",
  label: "Tailwind",
  help: "h",
  kind: "boolean",
  default: true,
  written: "absent",
  running: true,
  editable: true,
  ...over,
});
const executor = (over: Partial<ConfigurationSettingV1> = {}): ConfigurationSettingV1 => ({
  path: "execution.defaultExecutor",
  group: "Execution",
  label: "Executor",
  help: "h",
  kind: "choice",
  options: [
    { value: { client: "esm", server: "esm" }, label: "ESM" },
    { value: { client: "interpreter", server: "esm" }, label: "Client interpreter" },
  ],
  default: { client: "esm", server: "esm" },
  written: "absent",
  running: { client: "esm", server: "esm" },
  editable: true,
  ...over,
});
const list = (over: Partial<ConfigurationSettingV1> = {}): ConfigurationSettingV1 => ({
  path: "agent.networkAllow",
  group: "Agent",
  label: "Allowed prefixes",
  help: "h",
  kind: "list",
  default: [],
  written: "absent",
  running: [],
  editable: true,
  ...over,
});
const status = (
  text: string,
  digest: string,
  settings: ConfigurationSettingV1[] = [],
): ConfigurationStatusV1 => ({
  revision: 1,
  outcome: "status",
  digest,
  text,
  drift: { state: "current" },
  settings,
});

describe("setting selection", () => {
  test("absent shows the default's value; a boolean maps to on or off", () => {
    expect(settingSelection(boolean())).toBe("on");
    expect(settingSelection(executor())).toBe("option:0");
    expect(settingSelection(boolean({ written: true }))).toBe("on");
    expect(settingSelection(boolean({ written: false }))).toBe("off");
  });
  test("a choice matches by value, regardless of key order, and is null when no option matches", () => {
    expect(settingSelection(executor({ written: { server: "esm", client: "interpreter" } }))).toBe(
      "option:1",
    );
    expect(settingSelection(executor({ written: { client: "x", server: "y" } }))).toBeNull();
  });
});

describe("selection change", () => {
  test("the default's value removes the key; any other value writes", () => {
    expect(selectionChange(boolean(), "on")).toEqual({ path: "style.tailwind", remove: true });
    expect(selectionChange(boolean({ written: false }), "on")).toEqual({
      path: "style.tailwind",
      remove: true,
    });
    expect(selectionChange(boolean(), "off")).toEqual({ path: "style.tailwind", value: false });
    expect(selectionChange(executor(), "option:1")).toEqual({
      path: "execution.defaultExecutor",
      value: { client: "interpreter", server: "esm" },
    });
  });
  test("an unknown selection sends nothing", () => {
    expect(selectionChange(boolean(), "option:0")).toBeNull();
    expect(selectionChange(boolean(), "default")).toBeNull();
    expect(selectionChange(executor(), "option:9")).toBeNull();
    expect(selectionChange(executor(), "on")).toBeNull();
  });
});

describe("list rows", () => {
  test("entries are the file's list, the default while absent, and null for a value that is not a list of strings", () => {
    expect(listEntries(list())).toEqual([]);
    expect(listEntries(list({ written: ["https://a.test/"] }))).toEqual(["https://a.test/"]);
    expect(listEntries(list({ written: "https://a.test/" }))).toBeNull();
    expect(listEntries(list({ written: [1] }))).toBeNull();
    expect(listAddChange(list({ written: "x" }), "https://a.test/")).toBeNull();
  });
  test("add appends the trimmed text and ignores blank text", () => {
    const row = list({ written: ["https://a.test/"] });
    expect(listAddChange(row, "  https://b.test/ ")).toEqual({
      path: "agent.networkAllow",
      value: ["https://a.test/", "https://b.test/"],
    });
    expect(listAddChange(list(), "https://a.test/")).toEqual({
      path: "agent.networkAllow",
      value: ["https://a.test/"],
    });
    expect(listAddChange(row, "   ")).toBeNull();
  });
  test("edit replaces one entry and sends nothing when blank, unchanged or out of range", () => {
    const row = list({ written: ["https://a.test/", "https://b.test/"] });
    expect(listEditChange(row, 1, "https://c.test/")).toEqual({
      path: "agent.networkAllow",
      value: ["https://a.test/", "https://c.test/"],
    });
    expect(listEditChange(row, 1, "https://b.test/")).toBeNull();
    expect(listEditChange(row, 1, " ")).toBeNull();
    expect(listEditChange(row, 2, "https://c.test/")).toBeNull();
  });
  test("remove drops one entry; the last one removes the key", () => {
    const row = list({ written: ["https://a.test/", "https://b.test/"] });
    expect(listRemoveChange(row, 0)).toEqual({
      path: "agent.networkAllow",
      value: ["https://b.test/"],
    });
    expect(listRemoveChange(list({ written: ["https://a.test/"] }), 0)).toEqual({
      path: "agent.networkAllow",
      remove: true,
    });
    expect(listRemoveChange(row, 5)).toBeNull();
  });
  test("an edited list waits for a restart until it equals the running one", () => {
    expect(restartPendingCount([list({ written: ["https://a.test/"] })])).toBe(1);
    expect(
      restartPendingCount([list({ written: ["https://a.test/"], running: ["https://a.test/"] })]),
    ).toBe(0);
    expect(restartPendingCount([list({ written: [] })])).toBe(0);
  });
});

describe("options rows", () => {
  const instructions = (over: Partial<ConfigurationSettingV1> = {}): ConfigurationSettingV1 => ({
    path: "agent.instructionSet",
    group: "Agent",
    label: "Instructions",
    help: "h",
    kind: "options",
    options: [
      { value: "assembler", label: "Assembler", description: "a", group: "approach" },
      { value: "coder", label: "Coder", description: "c", group: "approach" },
      { value: "probing", label: "Probing", description: "p" },
    ],
    groups: [{ id: "approach", label: "Approach", none: { label: "Balanced", description: "b" } }],
    default: [],
    written: "absent",
    running: [],
    editable: true,
    ...over,
  });

  test("offer the row's options and groups and the selection in effect, sorted", () => {
    expect(optionsRow(instructions({ written: ["probing", "coder"] }))).toEqual({
      sets: {
        options: [
          { id: "assembler", description: "a", group: "approach" },
          { id: "coder", description: "c", group: "approach" },
          { id: "probing", description: "p" },
        ],
        groups: [
          { id: "approach", title: "Approach", none: { title: "Balanced", description: "b" } },
        ],
      },
      selection: ["coder", "probing"],
    });
    expect(optionsRow(instructions())?.selection).toEqual([]);
    // A value that is not a list of the row's options is edited in the file.
    expect(optionsRow(instructions({ written: "coder" }))).toBeNull();
    expect(optionsRow(instructions({ written: ["terse"] }))).toBeNull();
  });

  test("a value the options cannot show is edited in the file; a locked row has no control", () => {
    expect(rowControl(instructions({ written: ["coder"] }))).toBe("options");
    expect(rowControl(instructions({ written: ["terse"] }))).toBe("file");
    expect(rowControl(instructions({ written: "coder" }))).toBe("file");
    expect(rowControl(instructions({ editable: false }))).toBeNull();
    expect(rowControl(instructions({ kind: "list", options: undefined, groups: undefined }))).toBe(
      "list",
    );
    expect(rowControl(instructions({ kind: "boolean", written: true }))).toBe("select");
  });

  test("write the new selection sorted; an empty one removes the key, an unchanged one sends nothing", () => {
    const row = instructions({ written: ["coder"] });
    expect(optionsChange(row, ["probing", "coder"])).toEqual({
      path: "agent.instructionSet",
      value: ["coder", "probing"],
    });
    expect(optionsChange(row, [])).toEqual({ path: "agent.instructionSet", remove: true });
    expect(optionsChange(row, ["coder"])).toBeNull();
  });

  test("parse with their groups; an option naming an undeclared group refuses", () => {
    const parsed = (setting: ConfigurationSettingV1) => {
      try {
        const reply = parseConfigurationReplyV1({
          revision: 1,
          outcome: "status",
          digest: "0".repeat(64),
          text: "{}",
          drift: { state: "current" },
          settings: [setting],
        });
        return reply.outcome === "status" ? reply.settings[0] : null;
      } catch {
        return null;
      }
    };
    expect(parsed(instructions({ written: ["coder"] }))).toEqual(
      instructions({ written: ["coder"] }),
    );
    expect(
      parsed(
        instructions({
          options: [{ value: "coder", label: "Coder", description: "c", group: "style" }],
        }),
      ),
    ).toBeNull();
    expect(parsed(instructions({ groups: undefined }))).toBeNull();
  });
});

describe("row facts", () => {
  test("restart count follows the written-or-default value against the running one", () => {
    const rows = [
      boolean({ written: false }),
      boolean({ path: "b", written: true }),
      boolean({ path: "c", default: false, written: "absent", running: true }),
      executor(),
    ];
    expect(restartPendingCount(rows)).toBe(2);
  });
  test("controls are off for locked rows, unavailable rows and an invalid file", () => {
    const ok = status("{}", "d");
    expect(settingControllable(boolean(), ok)).toBe(true);
    expect(settingControllable(boolean({ editable: false }), ok)).toBe(false);
    expect(settingControllable(boolean({ unavailable: "not on karstbox" }), ok)).toBe(false);
    expect(
      settingControllable(boolean(), {
        ...ok,
        drift: {
          state: "invalid",
          diagnostic: { code: "KST_CONFIGURATION_INVALID", fault: "user", message: "m" },
        },
      }),
    ).toBe(false);
  });
  test("groups follow the protocol order and omit empty ones", () => {
    const rows = [
      boolean({ path: "z", group: "Agent" }),
      boolean({ path: "y", group: "Execution" }),
      boolean({ path: "x", group: "Execution" }),
    ];
    expect(
      groupedSettings(rows).map((entry) => [entry.group, entry.rows.map((row) => row.path)]),
    ).toEqual([
      ["Execution", ["y", "x"]],
      ["Agent", ["z"]],
    ]);
  });
  test("common rows keep service order; Advanced groups the rest and omits groups left empty", () => {
    const rows = [
      boolean({ path: "a", group: "Agent", common: true }),
      boolean({ path: "b", group: "Packages", common: true }),
      boolean({ path: "c", group: "Execution", common: true }),
      boolean({ path: "d", group: "Agent" }),
      boolean({ path: "e", group: "Execution" }),
    ];
    const { common, advanced } = splitSettings(rows);
    expect(common.map((row) => row.path)).toEqual(["a", "b", "c"]);
    expect(advanced.map((entry) => [entry.group, entry.rows.map((row) => row.path)])).toEqual([
      ["Execution", ["e"]],
      ["Agent", ["d"]],
    ]);
  });
  test("a value shows as the file's, else the default's; text as is, anything else as JSON", () => {
    expect(settingValueText(boolean())).toBe("true");
    expect(settingValueText(executor({ written: { client: "interpreter", server: "esm" } }))).toBe(
      '{"client":"interpreter","server":"esm"}',
    );
    expect(settingValueText(list({ written: "https://a.test/" }))).toBe("https://a.test/");
  });
});

describe("refusals", () => {
  const stale = {
    code: "KST_CONFIGURATION_CHANGED_ON_DISK",
    fault: "user",
    message: "moved",
  } as const;
  const invalid = { code: "KST_CONFIGURATION_INVALID", fault: "user", message: "bad" } as const;
  test("stale is classified by code", () => {
    expect(isStaleRefusal([invalid, stale])).toBe(true);
    expect(isStaleRefusal([invalid])).toBe(false);
  });
  test("a refusal keeps its diagnostics structured; a stale one reads the given sentence", () => {
    expect(replyNotice({ kind: "refused", diagnostics: [invalid] }, "s")).toEqual(
      settingsNote("", [invalid]),
    );
    expect(replyNotice({ kind: "refused", diagnostics: [invalid, stale] }, "s")).toEqual(
      settingsNote("s"),
    );
    expect(replyNotice({ kind: "unknown", message: "lost" }, "s")).toEqual(settingsNote("lost"));
    expect(replyNotice({ kind: "unavailable" }, "s")).toEqual(
      settingsNote("Configuration is not available."),
    );
    expect(replyNotice({ kind: "served", value: status("{}", "d") }, "s")).toBeNull();
  });
});

describe("raw editor", () => {
  test("a clean editor follows a new status; an edited one keeps its text and old basis", () => {
    const first = status("{}\n", "d1");
    const next = status('{"a":1}\n', "d2");
    expect(editorFollowing(editorFrom(first), next)).toEqual(editorFrom(next));
    const edited = { ...editorFrom(first), text: '{"mine":true}' };
    expect(editorDirty(edited)).toBe(true);
    expect(editorFollowing(edited, next)).toBe(edited);
    expect(editorStale(edited, next)).toBe(true);
    expect(editorStale(editorFrom(next), next)).toBe(false);
  });
});
