// Settings' App Appearance and Studio sections. App Appearance holds the app's theme and one Dark
// mode row: its Default pill is kept in the project's app stylesheet and saved through the gate,
// its Active pill is the app's mode in this browser. A saved value shows once the gate saved it,
// and a read or save problem shows under the card's rows. Studio holds Helm's own theme and dark
// mode in one Appearance row, whether the dock shows, and the open dock's chat layout; a choice
// there applies at once. Each control is a pill like the AI tab's model rows, opening its choices
// (a check on the one in effect). Theme lists are searchable and show each theme's swatches. The
// dock's Quick settings (`quick-settings-panel.tsx`) shows the same App Appearance section, Studio's
// Appearance row (`StudioAppearanceRow`) and the chat layout row (`DockChatLayoutRow`);
// `ChoicePill` is exported for Settings' Starter row.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import {
  Callout,
  Popover,
  PopoverContent,
  PopoverTrigger,
  TextField,
  TextFieldInput,
} from "@karst/catalog";
import {
  COLOR_MODE_EVENT,
  colorModeChoice,
  projectColorMode,
  setColorModeChoice,
  type ColorModeChoice,
} from "@karst/catalog/color-mode";
import { HELM_PALETTE_DEFAULT, HELM_PALETTE_FOLLOW, type HelmMode } from "@karst/catalog/helm-look";
import { CATALOG_THEMES, type CatalogThemeV1 } from "@karst/catalog/themes";
import {
  PICKER_SEARCH_CLASS,
  PICKER_TRIGGER_CLASS,
  PickerRow,
  PickerTriggerIcon,
} from "@karst/chat/model-picker";
import { createSignal, For, onCleanup, Show } from "solid-js";

import type { AppStylesheetReplyV1 } from "../app-stylesheet-protocol";
import {
  AppStylesheetFormError,
  appDefaultMode,
  appThemePreset,
  withAppDefaultMode,
  withAppThemePreset,
} from "@karst/authoring-surface/app-stylesheet";
import { readAppStylesheet, saveAppStylesheet } from "./app-stylesheet";

/**
 * The sheet's preset for the theme row: the default when it has none, or when it imports a theme
 * in a form the shared reader refuses (a save then fails with that reason).
 */
function presetOf(text: string): string {
  try {
    return appThemePreset(text) ?? HELM_PALETTE_DEFAULT;
  } catch (error) {
    if (error instanceof AppStylesheetFormError) return HELM_PALETTE_DEFAULT;
    throw error;
  }
}
import {
  carriesDarkMark,
  HELM_APPEARANCE_EVENT,
  helmAppearanceOf,
  readAppTheme,
  readHelmAppearance,
  setHelmAppearance,
} from "./helm-theme";
import { NoteText } from "./diagnostic-text";
import type { SettingsNote } from "./settings-note";
import {
  HELM_DOCK_EVENT,
  readDockEnabled,
  readDockHorizontal,
  type HelmDockEventDetail,
} from "./dock-model";
import { createPickerKeys } from "./menu-search";
import { PropertySwitch } from "./property-row";
import { HELM_STORAGE_KEYS, readBrowserStored, writeBrowserStored } from "./storage";
import { appStylesheetPageChannel, type AppStylesheetChannel } from "./app-stylesheet-channel";
import { RowCard, CardRow, TitledSection } from "./settings-layout";

export interface Choice {
  readonly value: string;
  readonly title: string;
  /** The muted line under the title; a theme's choice shows its swatches instead. */
  readonly detail?: string;
  readonly theme?: CatalogThemeV1;
}

/** Whether `element` shows dark: Helm's own mode on its aside, else the page's. */
function showsDark(element: Element): boolean {
  const forced = element.closest("[data-helm-theme]");
  if (forced !== null) return forced.getAttribute("data-helm-theme") === "dark";
  const document = element.ownerDocument;
  return (
    carriesDarkMark(document.documentElement) ||
    (document.body !== null && carriesDarkMark(document.body))
  );
}

/** A theme's colors in one mode: background, primary, accent, secondary. */
function Swatches(props: { readonly theme: CatalogThemeV1; readonly dark: boolean }): JSX.Element {
  const colors = (): readonly string[] => {
    const swatches = props.dark ? props.theme.swatches.dark : props.theme.swatches.light;
    return [swatches.background, swatches.primary, swatches.accent, swatches.secondary];
  };
  return (
    <span aria-hidden="true" class="mt-1 flex gap-1">
      <For each={colors()}>
        {(color) => (
          <span
            class="size-3 rounded-full border border-border"
            style={{ "background-color": color }}
          />
        )}
      </For>
    </span>
  );
}

/**
 * A pill naming the choice in effect, opening every choice; `search` adds a search field over
 * them. Swatches show the mode the pill shows, read as it opens.
 */
export function ChoicePill(props: {
  readonly label: string;
  readonly row: string;
  readonly choices: readonly Choice[];
  readonly value: string;
  readonly search?: string;
  readonly disabled?: boolean;
  readonly onOpen?: () => void;
  readonly onChoose: (value: string) => void;
}): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [search, setSearch] = createSignal("");
  const [dark, setDark] = createSignal(false);
  const menu = createPickerKeys({
    row: "[data-settings-appearance-option]:not(:disabled)",
    enter: () => search().trim() !== "",
  });
  let trigger: HTMLElement | undefined;
  const shown = (): readonly Choice[] => {
    const query = search().trim().toLowerCase();
    return query === ""
      ? props.choices
      : props.choices.filter((choice) =>
          `${choice.title} ${choice.theme?.id ?? ""}`.toLowerCase().includes(query),
        );
  };
  return (
    <Popover
      placement="bottom-end"
      open={open()}
      onOpenChange={(next) => {
        setOpen(next);
        setSearch("");
        if (!next) return;
        if (trigger !== undefined) setDark(showsDark(trigger));
        props.onOpen?.();
      }}
    >
      {/* The Configuration selects' size, so the tab's pickers line up. */}
      <PopoverTrigger
        ref={(element: HTMLElement) => {
          trigger = element;
        }}
        type="button"
        class={`${PICKER_TRIGGER_CLASS} w-auto min-w-32 max-w-56`}
        disabled={props.disabled}
        data-settings-appearance={props.row}
        aria-label={props.label}
      >
        <span class="min-w-0 truncate">
          {props.choices.find((choice) => choice.value === props.value)?.title || "Choose"}
        </span>
        <PickerTriggerIcon />
      </PopoverTrigger>
      <PopoverContent
        data-helm-overlay=""
        data-settings-appearance-picker={props.row}
        aria-label={props.label}
        class="w-72 overflow-hidden p-0 text-xs"
        onOpenAutoFocus={menu.onOpenAutoFocus}
        onFocusIn={menu.onFocusIn}
      >
        <Show when={props.search}>
          {(placeholder) => (
            <TextField value={search()} onChange={setSearch} class="p-1.5 pb-1">
              <TextFieldInput
                ref={menu.fieldRef}
                aria-label={`Search ${props.label}`}
                placeholder={placeholder()}
                type="search"
                class={PICKER_SEARCH_CLASS}
                onKeyDown={menu.onFieldKeyDown}
              />
            </TextField>
          )}
        </Show>
        <div ref={menu.listRef} class="max-h-72 space-y-0.5 overflow-y-auto p-1.5">
          <For each={shown()}>
            {(choice) => (
              <PickerRow
                chosen={choice.value === props.value}
                title={choice.title}
                detail={
                  choice.theme === undefined ? (
                    choice.detail
                  ) : (
                    <Swatches theme={choice.theme} dark={dark()} />
                  )
                }
                attributes={{ "data-settings-appearance-option": choice.value }}
                onClick={() => {
                  setOpen(false);
                  props.onChoose(choice.value);
                }}
              />
            )}
          </For>
          <Show when={shown().length === 0}>
            <p class="px-1.5 py-2 text-muted-foreground">No matching themes</p>
          </Show>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * A row of labelled pills: the title sits at the top, level with the labels (baselines aligned),
 * and the pills sit under the labels.
 */
const LABELED_ROW_CLASS = "items-baseline";

/** A pill with its short label above it, for a row that holds two pills. */
function LabeledPill(props: {
  readonly label: string;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <div class="grid gap-1">
      <span aria-hidden="true" class="text-xs text-muted-foreground">
        {props.label}
      </span>
      {props.children}
    </div>
  );
}

const MODE_TITLES: Readonly<Record<ColorModeChoice, string>> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};
const MODE_CHOICES: readonly Choice[] = [
  { value: "system", title: "System", detail: "Follows the system" },
  { value: "light", title: "Light", detail: "Always light" },
  { value: "dark", title: "Dark", detail: "Always dark" },
];
/** The app mode row's reset: back to the project default. */
const PROJECT_DEFAULT = "project";
const THEME_CHOICES: readonly Choice[] = CATALOG_THEMES.map((theme) => ({
  value: theme.id,
  title: theme.label,
  theme,
}));
const APP_THEMES: readonly Choice[] = [
  { value: HELM_PALETTE_DEFAULT, title: "Default", detail: "The starter theme" },
  ...THEME_CHOICES,
];
const HELM_PALETTES: readonly Choice[] = [
  { value: HELM_PALETTE_FOLLOW, title: "Follow app" },
  ...APP_THEMES,
];
const HELM_MODES: readonly Choice[] = [
  { value: "application", title: "Follow app" },
  ...MODE_CHOICES,
];
const titleOf = (choices: readonly Choice[], value: string): string =>
  choices.find((choice) => choice.value === value)?.title ?? value;

const randomRequestId = (): string =>
  globalThis.crypto?.randomUUID?.() ??
  `stylesheet-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** The page's computed theme and default mode, which reflect the installed app stylesheet. */
const installedSheetKey = (): string =>
  `${readAppTheme(document)}\u0000${projectColorMode(document) ?? ""}`;

/**
 * The project's app stylesheet, as the theme and default mode rows show it: read as it is created,
 * as a row opens and when the page applies its color mode with another theme or default mode than
 * at the last read; `save` writes one revision through `channel`.
 */
function createAppStylesheet(channel: AppStylesheetChannel) {
  const [sheet, setSheet] = createSignal<AppStylesheetReplyV1 | undefined>();
  const [sheetProblem, setSheetProblem] = createSignal<SettingsNote | undefined>();
  const [saving, setSaving] = createSignal(false);
  const [saveProblem, setSaveProblem] = createSignal<SettingsNote | undefined>();
  let reads = 0;
  let readKey = "";
  const readSheet = async (): Promise<void> => {
    const read = ++reads;
    readKey = installedSheetKey();
    const result = await readAppStylesheet(channel);
    if (read !== reads) return;
    if ("problem" in result) {
      setSheet(undefined);
      setSheetProblem(result.problem);
    } else {
      setSheet(result);
      setSheetProblem(undefined);
    }
  };
  void readSheet();
  const saveProject = async (edit: (text: string) => string, title: string): Promise<void> => {
    setSaving(true);
    setSaveProblem(undefined);
    try {
      const saved = await saveAppStylesheet(channel, edit, title, randomRequestId);
      // A later read must not answer for the head this save read.
      reads += 1;
      if (saved.kind === "failed") {
        setSaveProblem(saved.problem);
        void readSheet();
      } else setSheet(saved.sheet);
    } finally {
      setSaving(false);
    }
  };
  const applied = (): void => {
    // A mode change alone leaves the stylesheet as read.
    if (installedSheetKey() !== readKey) void readSheet();
  };
  document.addEventListener(COLOR_MODE_EVENT, applied);
  onCleanup(() => document.removeEventListener(COLOR_MODE_EVENT, applied));
  return {
    sheet,
    /** A read or save problem, shown under the rows. */
    problem: () => saveProblem() ?? sheetProblem(),
    /** The rows wait: nothing read yet, or a save runs. */
    waits: (): boolean => sheet() === undefined || saving(),
    read: readSheet,
    save: saveProject,
  };
}
type AppStylesheet = ReturnType<typeof createAppStylesheet>;

/** The app theme row: a choice saves it to the project's app stylesheet. */
function AppThemeRow(props: { readonly stylesheet: AppStylesheet }): JSX.Element {
  return (
    <CardRow title="Theme">
      <ChoicePill
        label="App theme"
        row="app-theme"
        choices={APP_THEMES}
        value={presetOf(props.stylesheet.sheet()?.text ?? "")}
        search="Search themes…"
        disabled={props.stylesheet.waits()}
        onOpen={() => void props.stylesheet.read()}
        onChoose={(id) =>
          void props.stylesheet.save(
            (text) => withAppThemePreset(text, id === HELM_PALETTE_DEFAULT ? null : id),
            `App theme: ${titleOf(APP_THEMES, id)}`,
          )
        }
      />
    </CardRow>
  );
}

/** The app stylesheet's read or save problem, under its rows. */
function AppStylesheetProblem(props: { readonly stylesheet: AppStylesheet }): JSX.Element {
  return (
    <Show when={props.stylesheet.problem()}>
      {(problem) => (
        <div class="px-4 pb-3">
          <Callout variant="error" role="alert" data-settings-appearance-problem="">
            <NoteText note={problem()} />
          </Callout>
        </div>
      )}
    </Show>
  );
}

/**
 * The active dark mode pill: the app's mode in this browser, applied at once; "Project default"
 * resets it.
 */
function AppModePill(): JSX.Element {
  const [choice, setChoice] = createSignal(colorModeChoice(document));
  const [projectDefault, setProjectDefault] = createSignal(projectColorMode(document) ?? "system");
  const applied = (): void => {
    setChoice(colorModeChoice(document));
    setProjectDefault(projectColorMode(document) ?? "system");
  };
  document.addEventListener(COLOR_MODE_EVENT, applied);
  onCleanup(() => document.removeEventListener(COLOR_MODE_EVENT, applied));
  const appModeChoices = (): readonly Choice[] =>
    choice() === undefined
      ? MODE_CHOICES
      : [
          ...MODE_CHOICES,
          {
            value: PROJECT_DEFAULT,
            title: "Project default",
            detail: MODE_TITLES[projectDefault()],
          },
        ];
  return (
    <ChoicePill
      label="Active dark mode"
      row="app-mode"
      choices={appModeChoices()}
      value={choice() ?? projectDefault()}
      onChoose={(value) => {
        setColorModeChoice(
          document,
          value === PROJECT_DEFAULT ? undefined : (value as ColorModeChoice),
        );
      }}
    />
  );
}

/**
 * App theme, then one Dark mode row with the project's default and this browser's active mode, in
 * Settings and the dock's Quick settings. The theme and default read the app stylesheet as the
 * section mounts (`createAppStylesheet`); a choice there saves one revision through `channel`.
 */
export function AppearanceSection(props: { readonly channel?: AppStylesheetChannel }): JSX.Element {
  const stylesheet = createAppStylesheet(props.channel ?? appStylesheetPageChannel());

  return (
    <TitledSection data-settings-appearance-section="" title="App Appearance">
      <RowCard>
        <AppThemeRow stylesheet={stylesheet} />
        <CardRow title="Dark mode" class={LABELED_ROW_CLASS} titleWidth="fit">
          <LabeledPill label="Default">
            <ChoicePill
              label="Default dark mode"
              row="app-default-mode"
              choices={MODE_CHOICES}
              value={appDefaultMode(stylesheet.sheet()?.text ?? "")}
              disabled={stylesheet.waits()}
              onOpen={() => void stylesheet.read()}
              onChoose={(mode) =>
                void stylesheet.save(
                  (text) => withAppDefaultMode(text, mode as ColorModeChoice),
                  `Default app mode: ${MODE_TITLES[mode as ColorModeChoice]}`,
                )
              }
            />
          </LabeledPill>
          <LabeledPill label="Active">
            <AppModePill />
          </LabeledPill>
        </CardRow>
        <AppStylesheetProblem stylesheet={stylesheet} />
      </RowCard>
    </TitledSection>
  );
}

/** Studio's theme and dark mode in one row, saved in this browser and applied at once. */
export function StudioAppearanceRow(): JSX.Element {
  const [helm, setHelm] = createSignal(readHelmAppearance());
  const helmChanged = (event: Event): void => {
    setHelm(helmAppearanceOf(event));
  };
  document.addEventListener(HELM_APPEARANCE_EVENT, helmChanged);
  onCleanup(() => document.removeEventListener(HELM_APPEARANCE_EVENT, helmChanged));
  return (
    <CardRow title="Appearance" class={LABELED_ROW_CLASS} titleWidth="fit">
      <LabeledPill label="Theme">
        <ChoicePill
          label="Studio theme"
          row="helm-theme"
          choices={HELM_PALETTES}
          value={helm().palette}
          search="Search themes…"
          onChoose={(palette) => setHelmAppearance(document, { ...helm(), palette })}
        />
      </LabeledPill>
      <LabeledPill label="Dark mode">
        <ChoicePill
          label="Studio dark mode"
          row="helm-mode"
          choices={HELM_MODES}
          value={helm().mode}
          onChoose={(mode) => setHelmAppearance(document, { ...helm(), mode: mode as HelmMode })}
        />
      </LabeledPill>
    </CardRow>
  );
}

const CHAT_LAYOUTS: readonly Choice[] = [
  { value: "vertical", title: "Standard", detail: "One scrolling log" },
  { value: "horizontal", title: "Horizontal", detail: "A column per turn" },
];

/**
 * The open dock's chat layout, saved in this browser and applied at once in this document; Settings
 * and Quick settings both show it, so each follows the other's change.
 */
export function DockChatLayoutRow(): JSX.Element {
  const [horizontal, setHorizontal] = createSignal(
    readDockHorizontal(readBrowserStored(HELM_STORAGE_KEYS.dockChatLayout)),
  );
  const changed = (event: Event): void => {
    const detail = (event as CustomEvent<HelmDockEventDetail | null>).detail;
    if (typeof detail?.horizontal === "boolean") setHorizontal(detail.horizontal);
  };
  document.addEventListener(HELM_DOCK_EVENT, changed);
  onCleanup(() => document.removeEventListener(HELM_DOCK_EVENT, changed));
  const choose = (value: string): void => {
    const next = value === "horizontal";
    writeBrowserStored(HELM_STORAGE_KEYS.dockChatLayout, next ? "horizontal" : "vertical");
    document.dispatchEvent(
      new CustomEvent<HelmDockEventDetail>(HELM_DOCK_EVENT, { detail: { horizontal: next } }),
    );
  };
  return (
    <CardRow title="Dock chat">
      <ChoicePill
        label="Dock chat"
        row="dock-chat-layout"
        choices={CHAT_LAYOUTS}
        value={horizontal() ? "horizontal" : "vertical"}
        onChoose={choose}
      />
    </CardRow>
  );
}

/**
 * Studio's own settings, all in this browser: its theme and dark mode, the dock's switch and its
 * chat layout.
 */
export function StudioSection(): JSX.Element {
  // The dock's switch applies at once in this document; another tab reads it at its next load.
  const [dock, setDock] = createSignal(readDockEnabled(readBrowserStored(HELM_STORAGE_KEYS.dock)));
  const showDock = (enabled: boolean): void => {
    setDock(enabled);
    writeBrowserStored(HELM_STORAGE_KEYS.dock, enabled ? "true" : "false");
    document.dispatchEvent(
      new CustomEvent<HelmDockEventDetail>(HELM_DOCK_EVENT, { detail: { enabled } }),
    );
  };

  return (
    <TitledSection data-settings-studio-section="" title="Studio">
      <RowCard>
        <StudioAppearanceRow />
        <CardRow title="Dock">
          <PropertySwitch
            label="Dock"
            checked={dock()}
            marks={{ "data-settings-appearance": "dock" }}
            onChange={showDock}
          />
        </CardRow>
        <DockChatLayoutRow />
      </RowCard>
    </TitledSection>
  );
}
