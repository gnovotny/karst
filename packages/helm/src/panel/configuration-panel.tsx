import type { JSX } from "@solidjs/web";
import {
  Badge,
  Button,
  Callout,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  TextField,
  TextFieldInput,
  TextFieldTextArea,
  ToggleGroup,
  ToggleGroupItem,
} from "@karst/catalog";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import { InstructionOptionsControl } from "@karst/chat/instruction-options";

import {
  configurationSettingRestartPending,
  type ConfigurationChangeV1,
  type ConfigurationDiagnosticV1,
  type ConfigurationJsonValueV1,
  type ConfigurationSettingV1,
  type ConfigurationStatusV1,
} from "../configuration-protocol";
import { CenteredFailure, CenteredLoading } from "./centered-state";
import { DiagnosticText, NoteText } from "./diagnostic-text";
import type { SettingsNote } from "./settings-note";
import {
  CARD_FOLD_ROW_CLASS,
  CARD_FOLD_TRIGGER_CLASS,
  FoldChevron,
  RowCard,
  CardRow,
  TitledSection,
} from "./settings-layout";
import type { ConfigurationChannel, ConfigurationReply } from "./configuration-channel";
import {
  configurationValueText,
  editorDirty,
  editorFollowing,
  editorFrom,
  editorStale,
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
  type ConfigurationEditor,
  type ConfigurationSelection,
} from "./configuration-model";

interface SelectOption {
  readonly key: ConfigurationSelection;
  readonly label: string;
  readonly description?: string;
}

const STALE_NOTICE = "The file changed on disk and was reloaded.";

function SettingControl(props: {
  readonly setting: ConfigurationSettingV1;
  readonly disabled: boolean;
  readonly onSelect: (selection: ConfigurationSelection) => void;
}): JSX.Element {
  const selection = createMemo(() => settingSelection(props.setting));
  const options = createMemo((): readonly SelectOption[] =>
    (props.setting.options ?? []).map((option, index) => ({
      key: `option:${String(index)}`,
      label: option.label,
      ...(option.description === undefined ? {} : { description: option.description }),
    })),
  );
  return (
    <Show
      when={props.setting.kind === "boolean"}
      fallback={
        <Select<SelectOption>
          options={[...options()]}
          optionValue="key"
          optionTextValue="label"
          disallowEmptySelection
          value={options().find((option) => option.key === selection()) ?? null}
          placeholder="Set in the file"
          disabled={props.disabled}
          onChange={(option) => {
            if (option) props.onSelect(option.key);
          }}
          itemComponent={(item) => (
            <Show
              when={item.item.rawValue.description}
              fallback={<SelectItem item={item.item}>{item.item.rawValue.label}</SelectItem>}
            >
              {(description) => (
                <SelectItem item={item.item} description={description()}>
                  {item.item.rawValue.label}
                </SelectItem>
              )}
            </Show>
          )}
        >
          <SelectTrigger
            aria-label={props.setting.label}
            class="h-8 w-auto min-w-32 max-w-56 text-xs"
          >
            <SelectValue<SelectOption>>{(state) => state.selectedOption()?.label}</SelectValue>
          </SelectTrigger>
          <SelectContent data-helm-overlay="" class="max-h-60 max-w-80 overflow-y-auto" />
        </Select>
      }
    >
      <ToggleGroup
        aria-label={props.setting.label}
        value={selection() ?? ""}
        class="flex-wrap justify-end"
        size="sm"
        variant="outline"
        disabled={props.disabled}
        onChange={(value) => {
          if (value !== null && value !== "") props.onSelect(value);
        }}
      >
        <ToggleGroupItem value="on">On</ToggleGroupItem>
        <ToggleGroupItem value="off">Off</ToggleGroupItem>
      </ToggleGroup>
    </Show>
  );
}

/**
 * One list entry: edits commit on Enter or blur. The draft is dropped only once the commit is accepted, so a
 * refused value stays in the field next to the refusal.
 */
function ListEntryField(props: {
  readonly label: string;
  readonly entry: string;
  readonly disabled: boolean;
  readonly onCommit: (text: string) => Promise<boolean>;
  readonly onRemove: () => void;
}): JSX.Element {
  const [text, setText] = createSignal<string | null>(null);
  const commit = (): void => {
    const draft = text();
    if (draft !== null)
      void props.onCommit(draft).then((accepted) => {
        if (accepted && text() === draft) setText(null);
      });
  };
  return (
    <div class="flex items-center gap-2">
      <TextField
        class="flex-1"
        value={text() ?? props.entry}
        onChange={setText}
        disabled={props.disabled}
      >
        <TextFieldInput
          aria-label={props.label}
          spellcheck={false}
          class="h-8 font-mono text-xs"
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
          }}
        />
      </TextField>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={props.disabled}
        aria-label={`Remove ${props.entry}`}
        onClick={props.onRemove}
      >
        Remove
      </Button>
    </div>
  );
}

/** A value no control can show: the file's value and "edit in file". */
function EditInFile(props: { readonly setting: ConfigurationSettingV1 }): JSX.Element {
  return (
    <p class="break-words font-mono text-xs">
      {configurationValueText(props.setting.written as ConfigurationJsonValueV1)}
      <span class="font-sans text-muted-foreground">{" · "}edit in file</span>
    </p>
  );
}

function ListControl(props: {
  readonly setting: ConfigurationSettingV1;
  readonly disabled: boolean;
  readonly onChange: (change: ConfigurationChangeV1 | null) => Promise<boolean>;
}): JSX.Element {
  const entries = createMemo(() => listEntries(props.setting));
  const [added, setAdded] = createSignal("");
  const add = (): void => {
    const change = listAddChange(props.setting, added());
    const draft = added();
    if (change)
      void props.onChange(change).then((accepted) => {
        if (accepted && added() === draft) setAdded("");
      });
  };
  return (
    <Show when={entries()} fallback={<EditInFile setting={props.setting} />}>
      {(list) => (
        <div class="space-y-2">
          <For each={list().map((_, index) => index)}>
            {(index) => (
              <ListEntryField
                label={`${props.setting.label} ${String(index + 1)}`}
                entry={list()[index] ?? ""}
                disabled={props.disabled}
                onCommit={(text) => props.onChange(listEditChange(props.setting, index, text))}
                onRemove={() => void props.onChange(listRemoveChange(props.setting, index))}
              />
            )}
          </For>
          <div class="flex items-center gap-2">
            <TextField class="flex-1" value={added()} onChange={setAdded} disabled={props.disabled}>
              <TextFieldInput
                aria-label={`Add to ${props.setting.label}`}
                placeholder="https://example.com/docs"
                spellcheck={false}
                class="h-8 font-mono text-xs"
                onKeyDown={(event) => {
                  if (event.key === "Enter") add();
                }}
              />
            </TextField>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={props.disabled || added().trim() === ""}
              onClick={add}
            >
              Add
            </Button>
          </div>
        </div>
      )}
    </Show>
  );
}

/** A row's label, a lock on a locked row, and the badge while its file value waits for a restart. */
function RowTitle(props: {
  readonly setting: ConfigurationSettingV1;
  readonly locked: boolean;
}): JSX.Element {
  return (
    <span class="inline-flex flex-wrap items-center gap-2">
      {props.setting.label}
      <Show when={props.locked}>
        <span
          role="img"
          aria-label="Locked"
          title="Locked: edit in file"
          class="inline-flex text-muted-foreground"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="size-3.5"
          >
            <rect width="18" height="11" x="3" y="11" rx="2" />
            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
        </span>
      </Show>
      <Show when={configurationSettingRestartPending(props.setting)}>
        <Badge variant="warning" data-configuration-restart="">
          restart to apply
        </Badge>
      </Show>
    </span>
  );
}

function SettingRow(props: {
  readonly setting: ConfigurationSettingV1;
  readonly controllable: boolean;
  readonly busy: boolean;
  readonly onSelect: (setting: ConfigurationSettingV1, selection: ConfigurationSelection) => void;
  readonly onChange: (change: ConfigurationChangeV1 | null) => Promise<boolean>;
}): JSX.Element {
  const control = () => rowControl(props.setting);
  const options = () => (control() === "options" ? optionsRow(props.setting) : null);
  return (
    <CardRow
      data-configuration-row={props.setting.path}
      title={<RowTitle setting={props.setting} locked={!props.setting.editable} />}
      description={
        <>
          {props.setting.help}
          <Show when={props.setting.unavailable}>
            {(reason) => <span class="block text-warning-foreground">{reason()}</span>}
          </Show>
          <Show when={!props.setting.editable}>
            <span class="block break-words font-mono text-foreground">
              {settingValueText(props.setting)}
              <span class="font-sans text-muted-foreground">
                {props.setting.written === "absent" ? " · default" : ""}
              </span>
            </span>
          </Show>
        </>
      }
      below={
        <>
          <Show when={control() === "list"}>
            <ListControl
              setting={props.setting}
              disabled={props.busy || !props.controllable}
              onChange={props.onChange}
            />
          </Show>
          <Show when={options()}>
            {(row) => (
              <InstructionOptionsControl
                sets={row().sets}
                selection={row().selection}
                disabled={props.busy || !props.controllable}
                onChange={(selection) =>
                  void props.onChange(optionsChange(props.setting, selection))
                }
              />
            )}
          </Show>
          <Show when={control() === "file"}>
            <EditInFile setting={props.setting} />
          </Show>
        </>
      }
    >
      <Show when={control() === "select"}>
        <SettingControl
          setting={props.setting}
          disabled={props.busy || !props.controllable}
          onSelect={(selection) => props.onSelect(props.setting, selection)}
        />
      </Show>
    </CardRow>
  );
}

/** A row of the browser runtime's read-only list: its label and the value in effect. */
function ValueRow(props: { readonly setting: ConfigurationSettingV1 }): JSX.Element {
  return (
    <CardRow
      size="compact"
      data-configuration-row={props.setting.path}
      title={<RowTitle setting={props.setting} locked={false} />}
    >
      <span class="min-w-0 break-all font-mono text-xs text-muted-foreground">
        {settingValueText(props.setting)}
      </span>
    </CardRow>
  );
}

/** A fold row's trailing count and chevron. */
function FoldCount(props: { readonly count?: number }): JSX.Element {
  return (
    <span class="flex items-center gap-2 text-xs font-normal tabular-nums text-muted-foreground">
      {props.count}
      <FoldChevron />
    </span>
  );
}

/**
 * View and edit `karst.config.json`: the `common` rows open, every other row by group under a
 * closed Advanced fold with the raw editor (Edit file) at its end. Controls save as they change.
 * A spinner or the read failure stands in until the service answers a status read.
 * `onRestartPending` receives the number of rows waiting for a restart with every status taken.
 * `readOnly`: the browser runtime, whose configuration comes from the image's template: one line
 * and a closed fold of every row's value, with no controls and no raw editor.
 */
export function ConfigurationSection(props: {
  readonly channel: ConfigurationChannel;
  readonly onRestartPending?: (count: number) => void;
  readonly readOnly?: boolean;
}): JSX.Element {
  // Folded until opened; the loading and loaded forms share it.
  const [unfolded, setUnfolded] = createSignal(false);
  const [status, setStatus] = createSignal<ConfigurationStatusV1 | null>(null);
  const [editor, setEditor] = createSignal<ConfigurationEditor | null>(null);
  const [busy, setBusy] = createSignal(false);
  // The editor save runs: Save shows `loading`, a settings change does not.
  const [saving, setSaving] = createSignal(false);
  const [notice, setNotice] = createSignal<SettingsNote | null>(null);
  const [editorNotice, setEditorNotice] = createSignal<SettingsNote | null>(null);
  const [advancedOpenByUser, setAdvancedOpenByUser] = createSignal(false);
  const [editOpenByUser, setEditOpenByUser] = createSignal(false);
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  const take = (value: ConfigurationStatusV1): void => {
    setStatus(value);
    setEditor((current) => (current ? editorFollowing(current, value) : editorFrom(value)));
    props.onRestartPending?.(restartPendingCount(value.settings));
  };
  // The first read's outcome while no status is held: a service that does not offer configuration hides the section.
  const [unavailable, setUnavailable] = createSignal(false);
  const [readFailure, setReadFailure] = createSignal<SettingsNote | null>(null);
  const refresh = async (): Promise<void> => {
    const reply = await props.channel.status();
    if (disposed) return;
    if (reply.kind === "served") take(reply.value);
    else if (status() === null) {
      if (reply.kind === "unavailable") setUnavailable(true);
      else setReadFailure(replyNotice(reply, ""));
    }
  };
  const retry = (): void => {
    setReadFailure(null);
    void refresh();
  };
  void refresh();

  const invalidDiagnostic = (): ConfigurationDiagnosticV1 | null => {
    const drift = status()?.drift;
    return drift?.state === "invalid" ? drift.diagnostic : null;
  };
  const invalid = (): boolean => invalidDiagnostic() !== null;
  const advancedOpen = (): boolean => invalid() || advancedOpenByUser();
  const editOpen = (): boolean => invalid() || editOpenByUser();
  /** One request at a time; a served status replaces ours, a stale refusal reloads it. */
  const run = async (
    start: () => Promise<ConfigurationReply>,
    report: (notice: SettingsNote | null) => void,
    stale: string,
  ): Promise<boolean> => {
    setBusy(true);
    report(null);
    try {
      const reply = await start();
      if (disposed) return false;
      if (reply.kind === "served") {
        take(reply.value);
        return true;
      }
      report(replyNotice(reply, stale));
      if (reply.kind === "refused" && isStaleRefusal(reply.diagnostics)) await refresh();
      return false;
    } finally {
      if (!disposed) setBusy(false);
    }
  };
  /** Whether the change is settled: nothing to send, or the service accepted it. A busy or refused change is not. */
  const send = (change: ConfigurationChangeV1 | null): Promise<boolean> => {
    const current = status();
    if (!change) return Promise.resolve(true);
    if (!current || busy()) return Promise.resolve(false);
    return run(() => props.channel.set(current.digest, [change]), setNotice, STALE_NOTICE);
  };
  const choose = (setting: ConfigurationSettingV1, selection: ConfigurationSelection): void => {
    if (selection !== settingSelection(setting)) void send(selectionChange(setting, selection));
  };
  const save = (): void => {
    const draft = editor();
    if (!draft || busy() || !editorDirty(draft)) return;
    setSaving(true);
    void run(
      () => props.channel.replace(draft.basis, draft.text),
      setEditorNotice,
      "Not saved: the file changed on disk.",
    )
      .then((saved) => {
        if (saved) setEditOpenByUser(true);
      })
      .finally(() => setSaving(false));
  };
  const revert = (): void => {
    const current = status();
    if (current) {
      setEditor(editorFrom(current));
      setEditorNotice(null);
    }
  };
  const layout = createMemo(() => splitSettings(status()?.settings ?? []));
  const advancedCount = createMemo(() =>
    layout().advanced.reduce((count, entry) => count + entry.rows.length, 0),
  );
  const groupNames = createMemo(() => layout().advanced.map((entry) => entry.group));
  const rowsOf = (group: string): readonly ConfigurationSettingV1[] =>
    layout().advanced.find((entry) => entry.group === group)?.rows ?? [];

  const description = (): string =>
    props.readOnly === true
      ? "From the image's template; read only."
      : "Changes require a service restart.";

  return (
    <Show
      when={status()}
      fallback={
        <Show when={!unavailable()}>
          <TitledSection
            open={unfolded()}
            onOpenChange={setUnfolded}
            title="Configuration"
            description={description()}
          >
            <RowCard>
              <Show
                when={readFailure()}
                fallback={<CenteredLoading label="Loading configuration" class="p-4" />}
              >
                {(failure) => (
                  <CenteredFailure class="p-4" data-configuration-read-error="">
                    <p>
                      <NoteText note={failure()} />
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      data-configuration-action="retry-read"
                      onClick={retry}
                    >
                      Retry
                    </Button>
                  </CenteredFailure>
                )}
              </Show>
            </RowCard>
          </TitledSection>
        </Show>
      }
    >
      {(current) => (
        <TitledSection
          data-configuration=""
          title="Configuration"
          open={unfolded()}
          onOpenChange={setUnfolded}
          description={description()}
          class="gap-2"
        >
          <Show when={invalidDiagnostic()}>
            {(diagnostic) => (
              <Callout variant="error" role="alert" data-configuration-invalid="">
                <DiagnosticText diagnostics={[diagnostic()]} />
              </Callout>
            )}
          </Show>
          <Show
            when={props.readOnly !== true}
            fallback={
              <RowCard class="overflow-hidden">
                <Collapsible class={CARD_FOLD_ROW_CLASS} data-configuration-group="values">
                  <CollapsibleTrigger class={CARD_FOLD_TRIGGER_CLASS}>
                    Values
                    <FoldCount count={current().settings.length} />
                  </CollapsibleTrigger>
                  <CollapsibleContent class="border-t border-border">
                    <For each={current().settings} keyed={(row) => row.path}>
                      {(row) => <ValueRow setting={row()} />}
                    </For>
                  </CollapsibleContent>
                </Collapsible>
              </RowCard>
            }
          >
            <Show when={notice()}>
              {(shown) => (
                <Callout variant="warning" role="alert" data-configuration-notice="">
                  <NoteText note={shown()} />
                </Callout>
              )}
            </Show>
            <Show when={layout().common.length > 0}>
              <RowCard data-configuration-common="">
                <For each={layout().common} keyed={(row) => row.path}>
                  {(row) => (
                    <SettingRow
                      setting={row()}
                      controllable={settingControllable(row(), current())}
                      busy={busy()}
                      onSelect={choose}
                      onChange={send}
                    />
                  )}
                </For>
              </RowCard>
            </Show>
            <RowCard class="overflow-hidden">
              <Collapsible
                class={CARD_FOLD_ROW_CLASS}
                open={advancedOpen()}
                onOpenChange={setAdvancedOpenByUser}
                data-configuration-group="advanced"
              >
                <CollapsibleTrigger class={CARD_FOLD_TRIGGER_CLASS}>
                  Advanced
                  <FoldCount count={advancedCount()} />
                </CollapsibleTrigger>
                <CollapsibleContent class="border-t border-border">
                  <For each={groupNames()}>
                    {(group) => (
                      <Collapsible class={CARD_FOLD_ROW_CLASS} data-configuration-group={group}>
                        <CollapsibleTrigger class={CARD_FOLD_TRIGGER_CLASS}>
                          {group}
                          <FoldCount count={rowsOf(group).length} />
                        </CollapsibleTrigger>
                        <CollapsibleContent class="border-t border-border">
                          <For each={rowsOf(group)} keyed={(row) => row.path}>
                            {(row) => (
                              <SettingRow
                                setting={row()}
                                controllable={settingControllable(row(), current())}
                                busy={busy()}
                                onSelect={choose}
                                onChange={send}
                              />
                            )}
                          </For>
                        </CollapsibleContent>
                      </Collapsible>
                    )}
                  </For>
                  <Collapsible
                    class={CARD_FOLD_ROW_CLASS}
                    open={editOpen()}
                    onOpenChange={setEditOpenByUser}
                    data-configuration-group="edit-file"
                  >
                    <CollapsibleTrigger class={CARD_FOLD_TRIGGER_CLASS}>
                      Edit file
                      <FoldCount />
                    </CollapsibleTrigger>
                    <CollapsibleContent class="border-t border-border">
                      <Show when={editor()}>
                        {(draft) => (
                          <div class="space-y-2 p-4">
                            <TextField
                              value={draft().text}
                              onChange={(text) =>
                                setEditor((prior) => (prior ? { ...prior, text } : prior))
                              }
                            >
                              <TextFieldTextArea
                                aria-label="karst.config.json"
                                spellcheck={false}
                                disabled={busy()}
                                class="min-h-48 font-mono text-xs"
                              />
                            </TextField>
                            <Show when={editorStale(draft(), current())}>
                              <Callout variant="warning" data-configuration-editor-stale="">
                                The file changed since you started; Revert loads it.
                              </Callout>
                            </Show>
                            <Show when={editorNotice()}>
                              {(shown) => (
                                <Callout
                                  variant="error"
                                  role="alert"
                                  data-configuration-editor-notice=""
                                >
                                  <NoteText note={shown()} />
                                </Callout>
                              )}
                            </Show>
                            <div class="flex justify-end gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                data-configuration-action="revert"
                                disabled={
                                  busy() ||
                                  (!editorDirty(draft()) && !editorStale(draft(), current()))
                                }
                                onClick={revert}
                              >
                                Revert
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                data-configuration-action="save"
                                disabled={(busy() && !saving()) || !editorDirty(draft())}
                                loading={saving()}
                                onClick={save}
                              >
                                Save
                              </Button>
                            </div>
                          </div>
                        )}
                      </Show>
                    </CollapsibleContent>
                  </Collapsible>
                </CollapsibleContent>
              </Collapsible>
            </RowCard>
          </Show>
        </TitledSection>
      )}
    </Show>
  );
}
