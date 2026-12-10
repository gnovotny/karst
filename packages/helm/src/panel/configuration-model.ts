/** Pure decisions behind the Configuration section: what a row shows, what a control sends, what a refusal means. */
import {
  CONFIGURATION_SETTING_GROUPS,
  configurationSettingRestartPending,
  configurationValuesEqual,
  type ConfigurationChangeV1,
  type ConfigurationDiagnosticV1,
  type ConfigurationJsonValueV1,
  type ConfigurationSettingGroupV1,
  type ConfigurationSettingV1,
  type ConfigurationStatusV1,
} from "../configuration-protocol";
import type { SettingsInstructionSetsV1 } from "@karst/chat/settings-protocol";
import type { ConfigurationReply } from "./configuration-channel";
import { settingsNote, type SettingsNote } from "./settings-note";

/** The service's code for a `basis` that is no longer the file's digest. */
const CONFIGURATION_STALE_CODE = "KST_CONFIGURATION_CHANGED_ON_DISK";

/**
 * A control's selection: `on`/`off` for a boolean row, `option:<index>` for a choice row. Indexes,
 * not values: option values are JSON, not strings. There is no Default choice: the control shows
 * the value in effect, and choosing the default's value removes the key.
 */
export type ConfigurationSelection = string;

const optionSelection = (index: number): ConfigurationSelection => `option:${String(index)}`;

/** The value in effect: the file's, else the default. */
function effectiveValue(setting: ConfigurationSettingV1): ConfigurationJsonValueV1 {
  return setting.written === "absent" ? setting.default : setting.written;
}

/** The selection that shows the value in effect, or `null` when it matches no offered choice (edit in file). */
export function settingSelection(setting: ConfigurationSettingV1): ConfigurationSelection | null {
  const value = effectiveValue(setting);
  if (setting.kind === "boolean") return value === true ? "on" : value === false ? "off" : null;
  const index = (setting.options ?? []).findIndex((option) =>
    configurationValuesEqual(option.value, value),
  );
  return index < 0 ? null : optionSelection(index);
}

/** The change a selection sends: the default's value removes the key, any other value writes it. */
export function selectionChange(
  setting: ConfigurationSettingV1,
  selection: ConfigurationSelection,
): ConfigurationChangeV1 | null {
  let value: ConfigurationJsonValueV1 | undefined;
  if (setting.kind === "boolean")
    value = selection === "on" ? true : selection === "off" ? false : undefined;
  else if (selection.startsWith("option:"))
    value = (setting.options ?? [])[Number(selection.slice("option:".length))]?.value;
  if (value === undefined) return null;
  return configurationValuesEqual(value, setting.default)
    ? { path: setting.path, remove: true }
    : { path: setting.path, value };
}

/**
 * A list row's entries: the file's list, the default while the key is absent, `null` when the file's
 * value is not a list of strings (the row then shows "edit in file" and offers no list control).
 */
export function listEntries(setting: ConfigurationSettingV1): readonly string[] | null {
  const value = setting.written === "absent" ? setting.default : setting.written;
  return Array.isArray(value) && value.every((member) => typeof member === "string")
    ? (value as readonly string[])
    : null;
}

/** Writes `entries`; an emptied list removes the key when the default is empty too (the same value, no key). */
function listChange(
  setting: ConfigurationSettingV1,
  entries: readonly string[],
): ConfigurationChangeV1 {
  const defaultEmpty = Array.isArray(setting.default) && setting.default.length === 0;
  return entries.length === 0 && defaultEmpty
    ? { path: setting.path, remove: true }
    : { path: setting.path, value: entries };
}

/** The change that appends `text` (trimmed); `null` for blank text or a list the row cannot edit. */
export function listAddChange(
  setting: ConfigurationSettingV1,
  text: string,
): ConfigurationChangeV1 | null {
  const entries = listEntries(setting);
  const entry = text.trim();
  return entries === null || entry === "" ? null : listChange(setting, [...entries, entry]);
}

/** The change that replaces entry `index` with `text` (trimmed); `null` when blank, unchanged or out of range. */
export function listEditChange(
  setting: ConfigurationSettingV1,
  index: number,
  text: string,
): ConfigurationChangeV1 | null {
  const entries = listEntries(setting);
  const entry = text.trim();
  if (
    entries === null ||
    entry === "" ||
    index < 0 ||
    index >= entries.length ||
    entries[index] === entry
  )
    return null;
  return listChange(
    setting,
    entries.map((member, at) => (at === index ? entry : member)),
  );
}

/** The change that drops entry `index`; `null` when out of range or the list is not editable. */
export function listRemoveChange(
  setting: ConfigurationSettingV1,
  index: number,
): ConfigurationChangeV1 | null {
  const entries = listEntries(setting);
  if (entries === null || index < 0 || index >= entries.length) return null;
  return listChange(
    setting,
    entries.filter((_, at) => at !== index),
  );
}

/**
 * An `options` row as the instruction option controls take it: its string options with their
 * groups, and the selection in effect, sorted. `null` when the value in effect is not a list of
 * the row's options (the row then shows "edit in file").
 */
export function optionsRow(setting: ConfigurationSettingV1): {
  readonly sets: Pick<SettingsInstructionSetsV1, "options" | "groups">;
  readonly selection: readonly string[];
} | null {
  const options = (setting.options ?? []).flatMap((option) =>
    typeof option.value === "string"
      ? [
          {
            id: option.value,
            description: option.description ?? "",
            ...(option.group === undefined ? {} : { group: option.group }),
          },
        ]
      : [],
  );
  const value = effectiveValue(setting);
  if (!Array.isArray(value) || !value.every((id) => options.some((option) => option.id === id)))
    return null;
  return {
    sets: {
      options,
      groups: (setting.groups ?? []).map((group) => ({
        id: group.id,
        title: group.label,
        none: { title: group.none.label, description: group.none.description },
      })),
    },
    selection: [...(value as string[])].sort(),
  };
}

/**
 * The control an editable row offers: the list editor, the instruction option controls, the
 * select or switch, or "file" for an `options` row whose value they cannot show (the row then
 * shows that value and "edit in file"). `null` for a locked row.
 */
export function rowControl(
  setting: ConfigurationSettingV1,
): "list" | "options" | "select" | "file" | null {
  if (!setting.editable) return null;
  if (setting.kind === "list") return "list";
  if (setting.kind === "options") return optionsRow(setting) === null ? "file" : "options";
  return "select";
}

/** The change an `options` row's new selection sends: an empty selection removes the key. */
export function optionsChange(
  setting: ConfigurationSettingV1,
  selection: readonly string[],
): ConfigurationChangeV1 | null {
  const current = optionsRow(setting)?.selection;
  const next = [...selection].sort();
  if (current !== undefined && configurationValuesEqual(current, next)) return null;
  return next.length === 0
    ? { path: setting.path, remove: true }
    : { path: setting.path, value: next };
}

/** A value as the row shows it: text as is, anything else as JSON. */
export function configurationValueText(value: ConfigurationJsonValueV1): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** The value in effect as the row shows it. */
export const settingValueText = (setting: ConfigurationSettingV1): string =>
  configurationValueText(effectiveValue(setting));

/** A row's controls can change it: editable, offered by the running profile, and the file is readable. */
export function settingControllable(
  setting: ConfigurationSettingV1,
  status: ConfigurationStatusV1,
): boolean {
  return setting.editable && setting.unavailable === undefined && status.drift.state !== "invalid";
}

export function restartPendingCount(settings: readonly ConfigurationSettingV1[]): number {
  return settings.filter(configurationSettingRestartPending).length;
}

export interface SettingsGroup {
  readonly group: ConfigurationSettingGroupV1;
  readonly rows: readonly ConfigurationSettingV1[];
}

/** Rows by group in the protocol's order; a group without rows is omitted. */
export function groupedSettings(
  settings: readonly ConfigurationSettingV1[],
): readonly SettingsGroup[] {
  return CONFIGURATION_SETTING_GROUPS.map((group) => ({
    group,
    rows: settings.filter((row) => row.group === group),
  })).filter((entry) => entry.rows.length > 0);
}

/** The section's two parts: the `common` rows in service order, and the rest by group (Advanced). */
export function splitSettings(settings: readonly ConfigurationSettingV1[]): {
  readonly common: readonly ConfigurationSettingV1[];
  readonly advanced: readonly SettingsGroup[];
} {
  return {
    common: settings.filter((row) => row.common === true),
    advanced: groupedSettings(settings.filter((row) => row.common !== true)),
  };
}

export const isStaleRefusal = (diagnostics: readonly ConfigurationDiagnosticV1[]): boolean =>
  diagnostics.some((item) => item.code === CONFIGURATION_STALE_CODE);

/**
 * What a failed request shows: none when served; a plain sentence, or the service's diagnostics;
 * `stale` replaces a stale refusal's diagnostics.
 */
export function replyNotice(reply: ConfigurationReply, stale: string): SettingsNote | null {
  if (reply.kind === "served") return null;
  if (reply.kind === "unavailable") return settingsNote("Configuration is not available.");
  if (reply.kind === "unknown") return settingsNote(reply.message);
  return isStaleRefusal(reply.diagnostics)
    ? settingsNote(stale)
    : settingsNote("", reply.diagnostics);
}

/**
 * The raw editor's draft. `base` is the status text the draft started from and `basis` that file's
 * digest: Save sends `basis`, so a draft over a moved file is refused instead of overwriting it.
 */
export interface ConfigurationEditor {
  readonly text: string;
  readonly base: string;
  readonly basis: string;
}

export const editorFrom = (status: ConfigurationStatusV1): ConfigurationEditor => ({
  text: status.text,
  base: status.text,
  basis: status.digest,
});

export const editorDirty = (editor: ConfigurationEditor): boolean => editor.text !== editor.base;

/**
 * A new status moves a clean editor to the new file; an edited one keeps its text and old basis, so the
 * user's edits are neither discarded nor written over the new file. Revert (`editorFrom`) is what moves it.
 */
export const editorFollowing = (
  editor: ConfigurationEditor,
  status: ConfigurationStatusV1,
): ConfigurationEditor => (editorDirty(editor) ? editor : editorFrom(status));

/** The editor started from a file that has since changed: Save would be refused, Revert loads the new file. */
export const editorStale = (editor: ConfigurationEditor, status: ConfigurationStatusV1): boolean =>
  editor.basis !== status.digest;
