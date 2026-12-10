// The chat's model and thinking picker. With Pi attached it lists Pi's
// models and sets them at once. Without Pi it lists the settings catalogue's agent models of
// signed-in providers and holds the choice in the conversation's draft (`ChatDraft.model`); the
// composer sets it before the draft's next message (`held-model.ts`). With nothing held the start
// model shows chosen: the model and level the stored conversation records, which Pi restores, else
// the project's launch model and level. Choosing it again drops the held model, so the chat starts
// on it. Open Providers asks the page's Providers panel (Helm) to open; on a page without one the
// popover stays open and says where to sign in. A host that signs in itself (`onSignIn`, Helm's
// dock) gets a Sign in button there instead, which closes the popover and calls it.
//
// Example: on a chat whose Pi has not started, choosing Opus at `high` shows "Applies to this chat
// when it starts."; the next Send runs `start`, `set_model`, `set_thinking_level`, then the message.
// Choosing the start model again (at its level) clears that, and the next Send sets no model. After a
// reload the chat's stored conversation records Opus at `high`, so the pill shows it before Pi.
//
// The pill names the model without the popover: a running chat whose model's name is not cached
// asks Pi for its models once; a chat before Pi reads the settings catalogue once the page is idle,
// once per page and only while the start model's name is not cached. Neither runs on the cold path
// (#1145: the catalogue read loads Pi on the service).
//
// The look: a bordered pill with the model and its thinking level (`Opus · Med`, the level muted
// and short), and a popover of a filled search field, rows marked by a radio (a check when chosen),
// and the thinking levels in a footer under a divider. Every signed-in provider's models share one
// list, each row naming its provider by its label from the settings catalogue (cached like model
// names; an uncached one shows the id until the popover's next catalogue read); thinking stays a
// toggle group under its label, as Pi offers up to 6 levels.
//
// The popover body (`ModelList`) and the pill's label (`ModelPillContent`, `MODEL_PILL_CLASS`) are
// shared with Helm's Providers tab, whose default and classifier model rows open the same list.
//
// The classifier: on a route other than Agent (as the route picker shows it, `chatRouteShown`), and
// while a classifier provider has a credential (the launch reply's `classifier`), a Classifier
// section under the thinking levels lists signed-in providers' classifier models. A pick saves the
// project's classifier model (`save-classifier`), as Helm's AI tab does; every chat uses it. On
// Classifier only the popover holds that section alone and the pill names the classifier model:
// the launch reply names it, so the pill needs no catalogue read.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  TextField,
  TextFieldInput,
  ToggleGroup,
  ToggleGroupItem,
} from "@karst/catalog";
import { createEffect, createSignal, For, onCleanup, Show, untrack } from "solid-js";

import { ChevronDown, ChevronUp } from "@karst/catalog/icons";
import { NO_CONVERSATION_REASON, useChat } from "./chat-controller";
import { useChatDraft } from "./chat-draft";
import { chatComposerStore } from "./composer-store";
import {
  classifierChoice,
  classifierRows,
  classifierSettingsSave,
  signedInAgentModels,
  startingThinkingLevel,
  thinkingLevel,
  type HeldModel,
  type ModelRow,
} from "./held-model";
import type { JsonValue, PiThinkingLevel } from "./protocol";
import { PROVIDER_LABELS_STORAGE_KEY } from "./provider-error";
import { launchStore } from "./launch-store";
import { chatRouteShown, commandFailureText } from "./route-picker";
import { settingsPageChannel, type SettingsChannel } from "./settings-channel";
import { requestOpenProviders, SETTINGS_CHANGED_EVENT } from "./settings-events";
import type {
  SettingsClassifierProviderV1,
  SettingsLaunchV1,
  SettingsSnapshotV1,
} from "./settings-protocol";
import { createTabStorage } from "./tab-storage";

const MODEL_ROW_CLASS =
  "h-auto w-full justify-start gap-2.5 whitespace-normal rounded-lg px-2 py-1.5 text-left font-normal text-foreground";

/** A row's mark: an empty circle, or a filled check on the chosen row. */
function RowMark(props: { readonly chosen: boolean }): JSX.Element {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" class="size-4 shrink-0">
      <Show
        when={props.chosen}
        fallback={<circle cx="8" cy="8" r="7.5" fill="none" class="stroke-muted-foreground" />}
      >
        <circle cx="8" cy="8" r="8" class="fill-foreground" />
        <path
          d="m4.75 8.25 2.1 2.1 4.4-4.6"
          fill="none"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
          class="stroke-background"
        />
      </Show>
    </svg>
  );
}

/**
 * One choice in a picker popover: its mark (empty circle, or a check when chosen), its title and a
 * muted line under it. The model list's rows and Helm's routing and appearance choices use it.
 */
export function PickerRow(props: {
  readonly chosen: boolean;
  readonly title: string;
  /** Text, or a line of its own such as a theme's swatches. */
  readonly detail: JSX.Element;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly onClick: () => void;
  readonly attributes?: Record<string, string>;
}): JSX.Element {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      class={MODEL_ROW_CLASS}
      disabled={props.disabled}
      loading={props.loading}
      {...props.attributes}
      aria-pressed={String(props.chosen) as "true" | "false"}
      onClick={() => props.onClick()}
    >
      <RowMark chosen={props.chosen} />
      <span class="min-w-0 break-words">
        <span class="block">{props.title}</span>
        <span class="block text-xs font-normal text-muted-foreground">{props.detail}</span>
      </span>
    </Button>
  );
}

/** How long an open without rows waits for them before it shows "Fetching models…". */
const OPEN_WAIT_MS = 200;

/** Model display names by `provider/id`, learned from the model lists the picker loaded. Shared by an opener's tabs. */
export const MODEL_NAMES_STORAGE_KEY = "karst.chat.model-names.v1";
const storage = createTabStorage([]);

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function modelsOf(data: JsonValue | undefined): ModelRow[] {
  if (!object(data) || !Array.isArray(data.models)) return [];
  return data.models.flatMap((row) =>
    object(row) && typeof row.provider === "string" && typeof row.id === "string"
      ? [
          {
            provider: row.provider,
            id: row.id,
            name: typeof row.name === "string" ? row.name : undefined,
          },
        ]
      : [],
  );
}
function levelsOf(data: JsonValue | undefined): PiThinkingLevel[] {
  if (!object(data) || !Array.isArray(data.levels)) return [];
  return data.levels.filter(thinkingLevel);
}

// Names come only from model lists, which need Pi's catalogue: they are kept from the last list
// loaded, so mounting the label never reads the catalogue (#1145). An unknown name shows the id.
function storedNames(key: string): Record<string, string> {
  try {
    const value: unknown = JSON.parse(storage.read(key) ?? "{}");
    return object(value)
      ? Object.fromEntries(
          Object.entries(value).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : {};
  } catch {
    return {};
  }
}

const THINKING_LABELS: Readonly<Record<PiThinkingLevel, string>> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};
const THINKING_SHORT: Readonly<Record<PiThinkingLevel, string>> = {
  off: "Off",
  minimal: "Min",
  low: "Low",
  medium: "Med",
  high: "High",
  xhigh: "X-High",
  max: "Max",
};

/** A thinking level as the popover names it, or (`short`) as the pill does; an unknown one as is. */
export function thinkingLabel(level: string, short = false): string {
  return thinkingLevel(level) ? (short ? THINKING_SHORT : THINKING_LABELS)[level] : level;
}

/**
 * The trigger's label: the model's name and its thinking level, shown as `Opus · Med`. The level is
 * null while the model is loading or unavailable, and at `off`, the one level of a model without
 * thinking (Pi offers such a model only `off`). The name is empty while loading.
 */
export function modelPillLabel(
  model:
    | { readonly provider: string; readonly id: string; readonly thinking: string }
    | "unavailable"
    | null,
  names: Readonly<Record<string, string>>,
): { readonly name: string; readonly level: string | null } {
  if (model === null) return { name: "", level: null };
  if (model === "unavailable") return { name: "Default model unavailable", level: null };
  return {
    name: names[`${model.provider}/${model.id}`] ?? model.id,
    level: model.thinking === "off" ? null : model.thinking,
  };
}

/**
 * A picker popover's search field: filled, borderless, and borderless while focused too (the
 * caret shows focus), so a picker that focuses its search on open looks the same as one that does not.
 */
export const PICKER_SEARCH_CLASS =
  "h-8 rounded-lg border-transparent bg-foreground/6 shadow-none focus-visible:border-transparent";

/**
 * A select-style popover trigger: `SelectTrigger`'s look (border, accent while hovered or open, an
 * up-down chevron from `PickerTriggerIcon`) on a plain trigger, never a Button, so it does not
 * shrink when pressed. The caller sets its width.
 */
export const PICKER_TRIGGER_CLASS =
  "flex h-8 min-w-0 cursor-pointer items-center justify-between gap-[5px] rounded-md border border-input bg-transparent pr-2 pl-[11px] text-left text-xs dark:shadow-xs enabled:hover:bg-accent data-[expanded]:bg-accent focus-visible:border-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-42";

/** The up-down chevron at the end of a `PICKER_TRIGGER_CLASS` trigger. */
export function PickerTriggerIcon(): JSX.Element {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="size-4 shrink-0 text-muted-foreground"
    >
      <path d="M8 9l4 -4l4 4" />
      <path d="M16 15l-4 4l-4 -4" />
    </svg>
  );
}

/**
 * The pill trigger's look: a bordered rounded button of small text, transparent over its surface.
 * Not `bg-background`: in dark that is the darkest token, a hole in the composer card. The dark
 * border is a foreground overlay, not the solid `input`: on the card (lighter than the page) the
 * solid one nearly vanished, while 9 % keeps the Select trigger's step over the page.
 */
export const MODEL_PILL_CLASS =
  "min-w-0 max-w-48 rounded-full border border-border bg-transparent px-3 text-xs hover:bg-accent dark:border-foreground/9 dark:shadow-xs";

/**
 * The pill's label: the model's name (truncating; `placeholder` while empty), its short thinking
 * level muted (`Opus · Med`), and a chevron pointing where the popover `opens`, turned while open.
 */
export function ModelPillContent(props: {
  readonly name: string;
  readonly level: string | null;
  readonly placeholder: string;
  readonly open: boolean;
  readonly opens: "up" | "down";
}): JSX.Element {
  return (
    <>
      <span data-conversation-selected-model="" class="min-w-0 truncate">
        {props.name || props.placeholder}
      </span>
      <Show when={props.level}>
        {(level) => (
          <span class="shrink-0 text-muted-foreground">· {thinkingLabel(level(), true)}</span>
        )}
      </Show>
      <Show
        when={props.open === (props.opens === "up")}
        fallback={<ChevronUp class="size-4 shrink-0 text-muted-foreground" />}
      >
        <ChevronDown class="size-4 shrink-0 text-muted-foreground" />
      </Show>
    </>
  );
}

export interface ModelListProps {
  readonly rows: readonly ModelRow[];
  readonly chosen: (row: ModelRow) => boolean;
  readonly providerLabel: (provider: string) => string;
  readonly search: string;
  readonly onSearch: (value: string) => void;
  readonly searchLabel: string;
  /** Work in progress, as the status line names it; rows and levels wait while it is set. */
  readonly status: string | null;
  /** The row whose choice `status` runs for: it shows loading and stays enabled. */
  readonly choosing?: ModelRow | null;
  readonly onChoose: (row: ModelRow) => void;
  /** The chosen model's thinking levels; none leaves the Thinking footer out. */
  readonly levels?: readonly PiThinkingLevel[];
  readonly level?: string | undefined;
  readonly onLevel?: (level: PiThinkingLevel) => void;
  /** Under "No models available" while nothing is searched. */
  readonly emptyAction?: JSX.Element;
  /** At the end of the rows. */
  readonly listEnd?: JSX.Element;
  /** Under the Thinking footer: notes and errors. */
  readonly children?: JSX.Element;
}

/**
 * The model popover's body: a filled search field over rows of models (each marked chosen or not
 * and naming its provider), then the chosen model's thinking levels in a footer. Searching matches
 * a model's name, its provider's label and `provider/id`.
 */
export function ModelList(props: ModelListProps): JSX.Element {
  const filtered = () =>
    props.rows.filter((row) =>
      `${row.name ?? ""} ${props.providerLabel(row.provider)} ${row.provider}/${row.id}`
        .toLowerCase()
        .includes(props.search.trim().toLowerCase()),
    );
  const choosing = (row: ModelRow): boolean =>
    props.choosing?.provider === row.provider && props.choosing.id === row.id;
  // The list opens with the chosen row centred, once: the rows may land after it opened, and a
  // later scroll, search or choice is the person's.
  let list: HTMLDivElement | undefined;
  let centred = false;
  createEffect(
    () => filtered().some((row) => props.chosen(row)),
    (shown) => {
      if (centred || !shown || list === undefined) return;
      const row = list.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (row === null) return;
      centred = true;
      list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
    },
  );
  return (
    <>
      <TextField value={props.search} onChange={props.onSearch} class="p-1.5 pb-1">
        <TextFieldInput
          aria-label={props.searchLabel}
          placeholder="Search models…"
          type="search"
          class={PICKER_SEARCH_CLASS}
        />
      </TextField>
      <Show when={props.status}>
        {(status) => (
          <p role="status" class="px-3 py-1 text-muted-foreground">
            {status()}
          </p>
        )}
      </Show>
      <div
        data-conversation-models=""
        ref={(element) => (list = element)}
        class="relative max-h-60 space-y-0.5 overflow-y-auto px-1.5 pb-1.5"
      >
        <For each={filtered()}>
          {(row) => (
            <PickerRow
              chosen={props.chosen(row)}
              title={row.name ?? row.id}
              detail={props.providerLabel(row.provider)}
              disabled={props.status !== null && !choosing(row)}
              loading={choosing(row)}
              attributes={{ "data-conversation-model": `${row.provider}/${row.id}` }}
              onClick={() => props.onChoose(row)}
            />
          )}
        </For>
        <Show when={props.status === null && filtered().length === 0}>
          <p class="px-1.5 py-2 text-muted-foreground">
            {props.search.trim() ? "No matching models" : "No models available"}
          </p>
          <Show when={!props.search.trim()}>{props.emptyAction}</Show>
        </Show>
        {props.listEnd}
      </div>
      <Show when={(props.levels?.length ?? 0) > 0}>
        <div class="grid gap-1.5 border-t border-border px-3 py-2">
          <p class="text-xs text-muted-foreground">Thinking</p>
          <ToggleGroup
            aria-label="Thinking level"
            value={props.level ?? ""}
            class="flex-wrap justify-start"
            size="sm"
            variant="outline"
            onChange={(value) => {
              if (value !== null && thinkingLevel(value)) props.onLevel?.(value);
            }}
          >
            <For each={props.levels ?? []}>
              {(level) => (
                <ToggleGroupItem
                  value={level}
                  disabled={props.status !== null}
                  data-conversation-thinking={level}
                >
                  {thinkingLabel(level)}
                </ToggleGroupItem>
              )}
            </For>
          </ToggleGroup>
        </div>
      </Show>
      {props.children}
    </>
  );
}

/**
 * The model picker's Classifier section: the signed-in providers' classifier models, the chosen
 * one marked. `alone` (Classifier only) drops the divider above it.
 */
function ClassifierSection(props: {
  readonly alone: boolean;
  readonly rows: readonly ModelRow[];
  readonly chosen: (row: ModelRow) => boolean;
  readonly providerLabel: (provider: string) => string;
  readonly loading: boolean;
  /** The row whose save runs: it shows loading, the others wait disabled. */
  readonly saving: ModelRow | null;
  readonly onChoose: (row: ModelRow) => void;
  readonly error: string | null;
  readonly emptyAction: JSX.Element;
}): JSX.Element {
  const saving = (row: ModelRow): boolean =>
    props.saving?.provider === row.provider && props.saving.id === row.id;
  return (
    <div
      data-conversation-classifier-models=""
      class={
        props.alone
          ? "grid gap-0.5 px-1.5 py-1.5"
          : "grid gap-0.5 border-t border-border px-1.5 py-1.5"
      }
    >
      <p class="px-1.5 pb-0.5 text-xs text-muted-foreground">Classifier</p>
      <For each={props.rows}>
        {(row) => (
          <PickerRow
            chosen={props.chosen(row)}
            title={row.name ?? row.id}
            detail={props.providerLabel(row.provider)}
            disabled={props.saving !== null && !saving(row)}
            loading={saving(row)}
            attributes={{ "data-conversation-classifier-model": `${row.provider}/${row.id}` }}
            onClick={() => props.onChoose(row)}
          />
        )}
      </For>
      <Show when={props.rows.length === 0}>
        <Show
          when={!props.loading}
          fallback={<p class="px-1.5 py-1 text-muted-foreground">Fetching models…</p>}
        >
          <p class="px-1.5 py-1 text-muted-foreground">No classifier models</p>
          {props.emptyAction}
        </Show>
      </Show>
      <Show when={props.error}>
        {(error) => (
          <p role="alert" data-conversation-error="classifier" class="px-1.5 py-1 text-destructive">
            {error()}
          </p>
        )}
      </Show>
    </div>
  );
}

/** The page asked the settings catalogue for names once already (`ChatModelPicker`'s idle read). */
let catalogueNamesRead = false;

/**
 * Every mounted picker's name learner. Helm mounts a composer in its panel and its dock; a name one
 * picker learns (the page's single catalogue read, a model list) shows in every pill.
 */
const nameLearners = new Set<
  (models: Record<string, string>, providers: Record<string, string>) => void
>();

/** Runs `run` once the page is idle; returns its cancel. */
function whenIdle(run: () => void): () => void {
  const view = globalThis as {
    requestIdleCallback?: (callback: () => void, options: { timeout: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  if (typeof view.requestIdleCallback === "function") {
    const handle = view.requestIdleCallback(run, { timeout: 5_000 });
    return () => view.cancelIdleCallback?.(handle);
  }
  const timer = setTimeout(run, 2_000);
  return () => clearTimeout(timer);
}

type ShownModel = { readonly provider: string; readonly id: string; readonly thinking: string };

function launchModelOf({ launchSelection }: SettingsLaunchV1): ShownModel {
  const slash = launchSelection.model.indexOf("/");
  return {
    provider: launchSelection.model.slice(0, slash),
    id: launchSelection.model.slice(slash + 1),
    thinking: launchSelection.reasoning,
  };
}

export interface ChatModelPickerProps {
  /** The settings routes the launch model and the catalogue are read from; the page's by default. Read once. */
  readonly settings?: SettingsChannel | undefined;
  /** Sign in from the empty list: a Sign in button calls it in place of Open AI settings. */
  readonly onSignIn?: (() => void) | undefined;
}

/**
 * The model the chat runs on, or would start with, and its thinking level. A chat without a
 * conversation that no send creates (a program chat before its program) has nothing to choose for
 * yet, and the picker says so.
 */
export function ChatModelPicker(props: ChatModelPickerProps = {}): JSX.Element {
  const { controller, fields } = useChat("ChatModelPicker");
  const settings = untrack(() => props.settings) ?? settingsPageChannel();
  const launch = launchStore(untrack(() => props.settings));
  const store = chatComposerStore();
  const draft = useChatDraft(controller.draftKey);
  const held = (): HeldModel | undefined => draft().model;
  const hold = (model: HeldModel | undefined): void => {
    store.update(untrack(controller.draftKey), (current) => {
      if (model !== undefined) return { ...current, model };
      const { model: _, ...rest } = current;
      return rest;
    });
  };
  const unavailable = (): string | null =>
    controller.conversationId() === null && controller.newConversation === undefined
      ? NO_CONVERSATION_REASON
      : null;
  // The last launch answer shows until this page's read lands.
  const kept = launch.last();
  const [launchModel, setLaunchModel] = createSignal<ShownModel | "unavailable" | null>(
    kept === null ? null : launchModelOf(kept),
    { ownedWrite: true },
  );
  // The saved classifier model; undefined until a launch reply is known, null without one.
  const [launchClassifier, setLaunchClassifier] = createSignal<
    SettingsLaunchV1["classifier"] | undefined
  >(kept === null ? undefined : kept.classifier, { ownedWrite: true });
  const route = chatRouteShown(controller);
  const classifierOnly = (): boolean => route() === "classifier-only";
  // The Classifier section shows off the Agent route while a classifier provider is configured,
  // and always on Classifier only, where it is the whole popover.
  const classifierListed = (): boolean =>
    classifierOnly() ||
    (route() === "classifier-then-agent" &&
      launchClassifier() !== undefined &&
      launchClassifier() !== null);
  const classifierModel = (): ShownModel | null | undefined => {
    const saved = launchClassifier();
    return saved == null ? saved : { provider: saved.provider, id: saved.model, thinking: "off" };
  };
  const [names, setNames] = createSignal(storedNames(MODEL_NAMES_STORAGE_KEY), {
    ownedWrite: true,
  });
  const [providerLabels, setProviderLabels] = createSignal(
    storedNames(PROVIDER_LABELS_STORAGE_KEY),
    { ownedWrite: true },
  );
  const providerLabel = (id: string): string => providerLabels()[id] ?? id;
  const take = (models: Record<string, string>, providers: Record<string, string>): void => {
    // Updaters: a read of the signal returns its committed value until the batch flushes, so a
    // second learn in one batch would drop the first.
    setNames((known) => ({ ...known, ...models }));
    setProviderLabels((known) => ({ ...known, ...providers }));
  };
  nameLearners.add(take);
  onCleanup(() => nameLearners.delete(take));
  const tell = (models: Record<string, string>, providers: Record<string, string>): void => {
    for (const learner of nameLearners) learner(models, providers);
    const stored = (key: string, learned: Record<string, string>): void => {
      if (Object.keys(learned).length > 0)
        storage.write(key, JSON.stringify({ ...storedNames(key), ...learned }));
    };
    stored(MODEL_NAMES_STORAGE_KEY, models);
    stored(PROVIDER_LABELS_STORAGE_KEY, providers);
  };
  const learnProviders = (providers: SettingsSnapshotV1["providers"]): void =>
    tell({}, Object.fromEntries(providers.map((provider) => [provider.id, provider.label])));
  /** Model names and provider labels from one settings snapshot. */
  const learnSnapshot = (snapshot: SettingsSnapshotV1): void => {
    learn([...snapshot.models, ...snapshot.classifier.models]);
    learnProviders(snapshot.providers);
  };
  const learn = (
    rows: readonly { readonly provider: string; readonly id: string; readonly name?: string }[],
  ): void => {
    const next: Record<string, string> = {};
    for (const row of rows)
      if (row.name !== undefined) next[`${row.provider}/${row.id}`] = row.name;
    tell(next, {});
  };
  const named = (model: ShownModel): boolean =>
    names()[`${model.provider}/${model.id}`] !== undefined;
  // The model list is read when an open finds it stale, and again at once while open: it is stale
  // until read, and again after a settings change, a reconnect, another conversation or
  // attachment, another shown model, a refused choice or a failed read. Assigned below.
  let listChanged = (): void => undefined;
  let revision = 0;
  const refresh = async (): Promise<void> => {
    const request = ++revision;
    try {
      const reply = await launch.read();
      if (request === revision) {
        setLaunchModel(launchModelOf(reply));
        setLaunchClassifier(reply.classifier);
      }
    } catch {
      if (request === revision) setLaunchModel("unavailable");
    }
  };
  // The project settings route becomes available with the conversation service.
  let connected = false;
  createEffect(
    () => controller.connected(),
    (link) => {
      if (link && !connected) {
        void refresh();
        listChanged();
      }
      connected = link;
    },
  );
  const settingsChanged = (): void => {
    void refresh();
    listChanged();
  };
  document.addEventListener(SETTINGS_CHANGED_EVENT, settingsChanged);
  onCleanup(() => {
    revision++;
    document.removeEventListener(SETTINGS_CHANGED_EVENT, settingsChanged);
  });
  const active = (): boolean => fields.attachment === "browser";
  const launched = (): ShownModel | null => {
    const model = launchModel();
    return model === "unavailable" ? null : model;
  };
  // Before Pi, what the chat starts with when nothing is held: the model and level its stored
  // conversation records (Pi restores them), else the launch model.
  const start = (): ShownModel | null => (active() ? null : fields.model) ?? launched();
  // Pi's model, else the held one, else (before Pi) the model the chat would start with.
  const current = (): ShownModel | null => {
    if (active()) return fields.model;
    const model = held();
    return model === undefined
      ? start()
      : { provider: model.provider, id: model.modelId, thinking: model.thinkingLevel };
  };
  // Null until known: the conversation's snapshot, then the launch model, has not arrived.
  const shown = () => (controller.loading?.() === true ? null : (current() ?? launchModel()));
  // A running chat whose model's name is not cached asks Pi for its models, once per model.
  const asked = new Set<string>();
  createEffect(
    () => (active() && controller.connected() ? fields.model : null),
    (model) => {
      if (model === null || named(model)) return;
      const key = `${model.provider}/${model.id}`;
      if (asked.has(key)) return;
      asked.add(key);
      void controller
        .command({ type: "get_available_models" })
        .then((result) => {
          if (result.ok) learn(modelsOf(result.response.data));
        })
        .catch(() => undefined);
    },
  );
  // Before Pi, the start model's name comes from the settings catalogue, read once the page is
  // idle, once per page, while it is not cached.
  let cancelIdle: (() => void) | undefined;
  createEffect(
    () => (classifierOnly() ? (classifierModel() ?? null) : active() ? null : start()),
    (model) => {
      if (model === null || named(model) || catalogueNamesRead || cancelIdle !== undefined) return;
      cancelIdle = whenIdle(() => {
        if (catalogueNamesRead) return;
        catalogueNamesRead = true;
        void settings
          .read()
          .then(learnSnapshot)
          .catch(() => undefined);
      });
    },
  );
  onCleanup(() => cancelIdle?.());
  const modelText = (model: ReturnType<typeof shown>): string =>
    model === null
      ? ""
      : model === "unavailable"
        ? "Default model unavailable"
        : `${names()[`${model.provider}/${model.id}`] ?? model.id} · ${thinkingLabel(model.thinking)}`;
  const selectedModel = (): string => modelText(shown());
  // On Classifier only the pill names the classifier model, which has no thinking level.
  const pill = (): ReturnType<typeof modelPillLabel> => {
    if (!classifierOnly()) return modelPillLabel(shown(), names());
    const model = classifierModel();
    if (model === null) return { name: "No classifier model", level: null };
    return modelPillLabel(model ?? null, names());
  };
  const pillText = (): string => {
    const { name, level } = pill();
    return level === null ? name : `${name} · ${thinkingLabel(level)}`;
  };
  const selectedTitle = (): string => {
    if (classifierOnly()) {
      const model = classifierModel();
      return model == null ? pillText() : `${model.provider}/${model.id}`;
    }
    const model = shown();
    return model === null || model === "unavailable"
      ? selectedModel()
      : `${model.provider}/${model.id} · ${thinkingLabel(model.thinking)}`;
  };
  const chosen = (row: ModelRow): boolean =>
    current()?.provider === row.provider && current()?.id === row.id;
  const isStart = (row: { readonly provider: string; readonly id: string }): boolean =>
    start()?.provider === row.provider && start()?.id === row.id;
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  const [busy, setBusy] = createSignal<string | null>(null, { ownedWrite: true });
  // The row whose `set_model` runs while `busy` is "model": it shows `loading`.
  const [choosing, setChoosing] = createSignal<ModelRow | null>(null, { ownedWrite: true });
  const [error, setError] = createSignal<string | null>(null, { ownedWrite: true });
  const [models, setModels] = createSignal<readonly ModelRow[]>([], { ownedWrite: true });
  const [levels, setLevels] = createSignal<readonly PiThinkingLevel[]>([], { ownedWrite: true });
  const [search, setSearch] = createSignal("", { ownedWrite: true });
  // Open Providers found no Providers panel on the page (no Helm): the popover stays and says so.
  const [providersMissing, setProvidersMissing] = createSignal(false, { ownedWrite: true });
  // The settings snapshot the Classifier section lists and saves from.
  const [snapshot, setSnapshot] = createSignal<SettingsSnapshotV1 | null>(null, {
    ownedWrite: true,
  });
  // The classifier model whose save runs, and the one it saved until the next snapshot shows it.
  const [savingClassifier, setSavingClassifier] = createSignal<ModelRow | null>(null, {
    ownedWrite: true,
  });
  const [savedClassifier, setSavedClassifier] = createSignal<ModelRow | null>(null, {
    ownedWrite: true,
  });
  const [classifierError, setClassifierError] = createSignal<string | null>(null, {
    ownedWrite: true,
  });
  const takeSnapshot = (next: SettingsSnapshotV1): void => {
    setSnapshot(next);
    setSavedClassifier(null);
  };
  const classifierModelRows = (): ModelRow[] => {
    const current = snapshot();
    return current === null ? [] : classifierRows(current);
  };
  const classifierChosen = (row: ModelRow): boolean => {
    const current = snapshot();
    const pick = savedClassifier() ?? (current === null ? null : classifierChoice(current));
    return pick?.provider === row.provider && pick.id === row.id;
  };
  let previousConversation: string | null | undefined;
  createEffect(
    () => controller.conversationId(),
    (id) => {
      if (id === previousConversation) return;
      previousConversation = id;
      setOpen(false);
      setSearch("");
      setBusy(null);
      setError(null);
      setProvidersMissing(false);
      listChanged();
    },
  );
  // The list's source changes with the attachment: Pi's models, or the settings catalogue. An
  // effect runs on every state change, so only a changed attachment closes the list.
  createEffect(active, (attached, previous) => {
    if (previous !== undefined && previous !== attached) {
      setOpen(false);
      listChanged();
    }
  });
  // The route and the classifier decide which sections the popover reads.
  createEffect(
    () => `${route() ?? ""}:${String(classifierListed())}`,
    (key, previous) => {
      if (previous !== undefined && previous !== key) listChanged();
    },
  );
  // The thinking levels are the shown model's.
  createEffect(
    () => {
      const model = current();
      return model === null ? "" : `${model.provider}/${model.id}`;
    },
    (key, previous) => {
      if (previous !== undefined && previous !== key) listChanged();
    },
  );
  // The rows of the last list, kept while the next open reads them again so the popover opens at
  // its size: a popover that grows after it opened covers its trigger for a frame, and the row
  // that frame puts under the pointer keeps its hover. A list for another chat or source clears.
  let listedFor: string | null = null;
  const keepOrClear = (conversationId: string | null): void => {
    const key = `${String(active())}:${conversationId ?? ""}`;
    if (key === listedFor) return;
    listedFor = key;
    setModels([]);
    setLevels([]);
  };
  const discover = async (): Promise<void> => {
    const conversationId = controller.conversationId();
    keepOrClear(conversationId);
    setBusy("discovery");
    setError(null);
    const [modelResult, levelResult] = await Promise.all([
      controller.command({ type: "get_available_models" }),
      controller.command({ type: "get_available_thinking_levels" }),
    ]);
    if (conversationId !== controller.conversationId()) return;
    // A choice made from the kept rows meanwhile keeps its own busy state.
    if (busy() === "discovery") setBusy(null);
    if (!modelResult.ok) {
      stale = true;
      setError(commandFailureText(modelResult));
      return;
    }
    if (!levelResult.ok) {
      stale = true;
      setError(commandFailureText(levelResult));
      return;
    }
    setModels(modelsOf(modelResult.response.data));
    learn(models());
    setLevels(levelsOf(levelResult.response.data));
    // Pi's list names providers by id: their labels come from the settings catalogue.
    if (models().some((row) => providerLabels()[row.provider] === undefined))
      void settings
        .read()
        .then((snapshot) => learnProviders(snapshot.providers))
        .catch(() => undefined);
  };
  const discoverCatalogue = async (): Promise<void> => {
    const conversationId = controller.conversationId();
    keepOrClear(conversationId);
    setBusy("discovery");
    setError(null);
    try {
      const read = await settings.read();
      const listed = signedInAgentModels(read);
      // The launch and start models are listed with any other model, so the chat can return to
      // either.
      for (const first of [launched(), start()]) {
        if (first === null || listed.length === 0) continue;
        const same = (row: { readonly provider: string; readonly id: string }): boolean =>
          row.provider === first.provider && row.id === first.id;
        if (listed.some(same)) continue;
        const known = read.models.find(same);
        listed.unshift({
          provider: first.provider,
          id: first.id,
          name: known?.name,
          thinkingLevels:
            known?.thinkingLevels.filter(thinkingLevel) ??
            (thinkingLevel(first.thinking) ? [first.thinking] : []),
        });
      }
      if (conversationId !== controller.conversationId()) return;
      setModels(listed);
      takeSnapshot(read);
      learnSnapshot(read);
      const model = current();
      setLevels(
        listed.find((row) => row.provider === model?.provider && row.id === model.id)
          ?.thinkingLevels ?? [],
      );
    } catch (failure) {
      stale = true;
      if (conversationId === controller.conversationId())
        setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (conversationId === controller.conversationId() && busy() === "discovery") setBusy(null);
    }
  };
  // The Classifier section's snapshot, read alone: on Classifier only, and beside Pi's list.
  const discoverClassifier = async (): Promise<void> => {
    const alone = untrack(classifierOnly);
    if (alone) setBusy("discovery");
    setClassifierError(null);
    try {
      const read = await settings.read();
      takeSnapshot(read);
      learnSnapshot(read);
    } catch (failure) {
      stale = true;
      setClassifierError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (alone && busy() === "discovery") setBusy(null);
    }
  };
  let stale = true;
  const read = (): Promise<void> => {
    stale = false;
    return untrack(() => {
      if (classifierOnly()) return discoverClassifier();
      if (!active()) return discoverCatalogue();
      return classifierListed()
        ? Promise.all([discover(), discoverClassifier()]).then(() => undefined)
        : discover();
    });
  };
  // Effect callbacks call this; whether the list is open is a check, not a dependency.
  listChanged = () => {
    stale = true;
    untrack(() => {
      if (open() && unavailable() === null) void read();
    });
  };
  // An open without rows waits for them, up to OPEN_WAIT_MS, for the same reason.
  let opening = 0;
  const changeOpen = (next: boolean): void => {
    setProvidersMissing(false);
    const ticket = ++opening;
    if (!next || unavailable() !== null) {
      setOpen(next);
      return;
    }
    setSearch("");
    const loading = stale ? read() : Promise.resolve();
    if ((classifierOnly() ? classifierModelRows() : models()).length > 0) {
      setOpen(true);
      return;
    }
    const show = (): void => {
      if (ticket === opening) setOpen(true);
    };
    void loading.finally(show);
    setTimeout(show, OPEN_WAIT_MS);
  };
  const holdRow = (row: ModelRow): void => {
    const offered = row.thinkingLevels ?? [];
    setLevels(offered);
    setError(null);
    // The start model is the default: choosing it drops the held model.
    if (isStart(row)) {
      hold(undefined);
      return;
    }
    hold({
      provider: row.provider,
      modelId: row.id,
      thinkingLevel: startingThinkingLevel(offered, held()?.thinkingLevel),
    });
  };
  const openProviders = (): void => {
    if (requestOpenProviders()) setOpen(false);
    else setProvidersMissing(true);
  };
  const chooseModel = async (row: ModelRow): Promise<void> => {
    if (!active()) {
      holdRow(row);
      return;
    }
    setBusy("model");
    setChoosing(row);
    setError(null);
    const result = await controller.command({
      type: "set_model",
      provider: row.provider,
      modelId: row.id,
    });
    if (!result.ok) {
      setBusy(null);
      setError(commandFailureText(result));
      // The model may have left the list: the next open reads it again.
      stale = true;
      return;
    }
    const levelsResult = await controller.command({ type: "get_available_thinking_levels" });
    setBusy(null);
    if (levelsResult.ok) setLevels(levelsOf(levelsResult.response.data));
    setError(levelsResult.ok ? null : commandFailureText(levelsResult));
  };
  const chooseClassifier = async (row: ModelRow): Promise<void> => {
    const current = snapshot();
    if (current === null || savingClassifier() !== null || classifierChosen(row)) return;
    setSavingClassifier(row);
    setClassifierError(null);
    try {
      const result = await settings.command({
        revision: 1,
        id:
          globalThis.crypto?.randomUUID?.() ??
          `settings-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
        expectedGeneration: current.generation,
        ...classifierSettingsSave(current.classifier, {
          provider: row.provider as SettingsClassifierProviderV1,
          model: row.id,
        }),
      });
      if (!result.ok) {
        stale = true;
        const refusal = result.error;
        setClassifierError(
          refusal === undefined
            ? "The change was refused."
            : refusal.message.startsWith(`${refusal.code}:`)
              ? refusal.message
              : `${refusal.code}: ${refusal.message}`,
        );
        return;
      }
      setSavedClassifier(row);
      // The page's pickers and panels read the settings again, this one included.
      document.dispatchEvent(new CustomEvent(SETTINGS_CHANGED_EVENT));
    } catch (failure) {
      stale = true;
      setClassifierError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSavingClassifier(null);
    }
  };
  const chooseLevel = async (level: PiThinkingLevel): Promise<void> => {
    if (!active()) {
      const model = current();
      if (model === null) return;
      // The start model at its own level is the default: nothing is held.
      if (isStart(model) && level === start()?.thinking) hold(undefined);
      else hold({ provider: model.provider, modelId: model.id, thinkingLevel: level });
      return;
    }
    setBusy("thinking");
    setError(null);
    const result = await controller.command({ type: "set_thinking_level", level });
    setBusy(null);
    setError(result.ok ? null : commandFailureText(result));
  };
  // Sign in from an empty list: the host's own sign-in, else Open AI settings.
  const emptyAction = (): JSX.Element => (
    <Show
      when={props.onSignIn}
      fallback={
        <Button
          type="button"
          variant="secondary"
          size="xs"
          class="mx-1.5"
          data-conversation-action="open-providers"
          onClick={openProviders}
        >
          Open AI settings
        </Button>
      }
    >
      {(signIn) => (
        <Button
          type="button"
          variant="secondary"
          size="xs"
          class="mx-1.5"
          data-conversation-action="sign-in"
          onClick={() => {
            setOpen(false);
            signIn()();
          }}
        >
          Sign in
        </Button>
      )}
    </Show>
  );
  const classifierSection = (): JSX.Element => (
    <ClassifierSection
      alone={classifierOnly()}
      rows={classifierModelRows()}
      chosen={classifierChosen}
      providerLabel={providerLabel}
      loading={snapshot() === null && classifierError() === null}
      saving={savingClassifier()}
      onChoose={(row) => void chooseClassifier(row)}
      error={classifierError()}
      emptyAction={emptyAction()}
    />
  );
  const providersNote = (): JSX.Element => (
    <Show when={providersMissing()}>
      <p data-conversation-model-reason="no-providers" class="px-1.5 py-1 text-muted-foreground">
        Sign in to a provider in Studio's AI tab.
      </p>
    </Show>
  );
  return (
    <Popover placement="top-start" open={open()} onOpenChange={changeOpen}>
      <PopoverTrigger
        as={Button}
        type="button"
        size="sm"
        variant="ghost"
        class={MODEL_PILL_CLASS}
        data-conversation-action="model"
        aria-label={
          classifierOnly()
            ? `${pillText() || "Classifier model"}, change classifier model`
            : `${pillText() || "Model"}, change model and thinking`
        }
        title={selectedTitle()}
      >
        <ModelPillContent
          name={pill().name}
          level={pill().level}
          placeholder="Loading model…"
          open={open()}
          opens="up"
        />
      </PopoverTrigger>
      <PopoverContent
        {...controller.overlayMarks}
        data-conversation-model-picker=""
        aria-label={classifierOnly() ? "Classifier model" : "Model and thinking"}
        class="w-72 overflow-hidden p-0 text-xs"
      >
        <Show
          when={unavailable()}
          fallback={
            <Show
              when={!classifierOnly()}
              fallback={
                <>
                  {classifierSection()}
                  {providersNote()}
                </>
              }
            >
              <ModelList
                rows={models()}
                chosen={chosen}
                providerLabel={providerLabel}
                search={search()}
                onSearch={setSearch}
                searchLabel="Search conversation models"
                status={
                  busy() === null
                    ? null
                    : busy() !== "discovery"
                      ? "Updating…"
                      : models().length === 0
                        ? "Fetching models…"
                        : null
                }
                choosing={busy() === "model" ? choosing() : null}
                onChoose={(row) => void chooseModel(row)}
                levels={levels()}
                level={current()?.thinking}
                onLevel={(level) => void chooseLevel(level)}
                emptyAction={emptyAction()}
                listEnd={providersNote()}
              >
                <Show when={!active() && held() !== undefined}>
                  <p data-conversation-model-held="" class="px-3 pb-2 text-muted-foreground">
                    Applies to this chat when it starts.
                  </p>
                </Show>
                <Show when={error()}>
                  {(value) => (
                    <p
                      role="alert"
                      data-conversation-error="model"
                      class="px-3 pb-2 text-destructive"
                    >
                      {value()}
                    </p>
                  )}
                </Show>
              </ModelList>
              <Show when={classifierListed()}>{classifierSection()}</Show>
            </Show>
          }
        >
          {(reason) => (
            <p data-conversation-model-reason="no-conversation" class="p-3 text-muted-foreground">
              {reason()}
            </p>
          )}
        </Show>
      </PopoverContent>
    </Popover>
  );
}
