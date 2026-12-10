// The dock's Quick settings tab: the settings the author changes most, without opening Studio, in
// two sub-tabs with Studio's tab icons (`QuickSettingsTabs`, which the dock shows in its strip).
// Settings: the restart banner, App Appearance (`AppearanceSection`), Studio's Appearance row
// (`StudioAppearanceRow`) and the chat layout row (`DockChatLayoutRow`), and the Project section's
// Download app, Deploy and Restart (`ProjectSection` `quick`), over the project controls Studio's
// Settings tab shares (`project-controls.ts`); it mounts on its first show and re-reads export
// availability and Deploy's status each time it comes into view. AI: the AI tab's sections
// (`AiSettingsSections`), then Providers: where the setup has a Karst tab, the Karst row first
// (`KarstProviderRow`, its keys read each time the panel comes into view), then the signed-in and
// preferred providers (`dockProviders`), each signing in or out through the AI tab's sign-in
// (`provider-sign-in.tsx`), then Add provider for the rest. Open in Studio, floating at the panel's
// bottom-left, opens the Studio tab of the sub-tab in front. Settings reads as the panel mounts,
// again after another panel's read (`SETTINGS_CHANGED_EVENT`) and each time it comes into view, so
// a sign-out in Studio leaves no stale Sign out here; a failed first read shows in the AI sub-tab.
// Only its writes announce a read.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { Button, Callout, Tabs, TabsContent, TabsList, TabsTrigger } from "@karst/catalog";
import { PanelLeftOpen } from "@karst/catalog/icons";
import { createEffect, createMemo, createSignal, createUniqueId, onSettled, Show } from "solid-js";

import { KARST_PROVIDER_ID } from "@karst/chat/karst-provider";
import { settingsPageChannel, type SettingsChannel } from "@karst/chat/settings-channel";
import { AppearanceSection, DockChatLayoutRow, StudioAppearanceRow } from "./appearance-panel";
import { AddProviderPicker } from "./add-provider-picker";
import type { AppStylesheetChannel } from "./app-stylesheet-channel";
import { CenteredFailure, CenteredLoading } from "./centered-state";
import type { DockSettingsSection } from "./dock-model";
import { DockPanelScroller } from "./helm-dock";
import { HelmIcon } from "./helm-icons";
import { showHelmTab } from "./helm-shell";
import { KarstProviderRow } from "./karst-keys-view";
import { createKarstTab } from "./karst-tab";
import {
  pageProjectChannels,
  useProjectControls,
  type ProjectControlChannels,
} from "./project-controls";
import { ProjectSection, RestartBannerCallout } from "./project-panel";
import { createSignInController, ProviderList, resolveKarstbox } from "./provider-sign-in";
import { AiSettingsSections } from "./providers-panel";
import { connectTabs, dockProviders, dockSignInMethod } from "./providers-model";
import { restartBanner } from "./restart-banner";
import { helmPageSelection } from "./selection";
import { RowCard, TitledSection } from "./settings-layout";

export interface QuickSettingsPanelProps {
  /** The settings routes; the page's by default. */
  readonly channel?: SettingsChannel;
  /** The app stylesheet's transport; the page's by default. */
  readonly stylesheet?: AppStylesheetChannel;
  /** The Project section's transports; the page's by default, as Studio's Settings tab has them. */
  readonly project?: () => ProjectControlChannels;
  /** karstbox's page origin, as `ProvidersPanelOptions.karstbox`; the shell's mark by default. */
  readonly karstbox?: false | { readonly pageOrigin: string | null };
  /**
   * Whether a page reload cancelled this panel's sign-in (`interruptedLogin`, which clears the
   * mark), read when the panel first shows, so a mount nobody looked at keeps the mark.
   */
  readonly takeInterrupted?: () => boolean;
  /** Takes the cancel of a running sign-in, which says whether one ran (`prepareReload`). */
  readonly prepare?: (cancel: () => boolean) => void;
  /** The panel is in view (its tab in front, the card open): it reads again each time it comes. */
  readonly shown?: boolean;
  /** The sub-tab in front, held by the caller with `onSection`; Settings by default. */
  readonly section?: DockSettingsSection;
  readonly onSection?: (section: DockSettingsSection) => void;
  /**
   * The ids that tie the sub-tabs to their panels (`quickSettingsIds`), where the sub-tabs show
   * apart from the panel (`QuickSettingsTabs`, in the dock's strip); without them the panel shows
   * its own sub-tabs above its scroller.
   */
  readonly ids?: QuickSettingsIds;
  /** Studio is open beside the dock: Open in Studio hides. */
  readonly studioOpen?: boolean;
  /**
   * A sign-in to start (a failed turn's Sign in, T5): the provider, and an id that changes per
   * request. Its row shows, with its one method started (`dockSignInMethod`); `onSignInTaken`
   * runs as the panel takes it, so a remount does not start it again.
   */
  readonly signInRequest?: { readonly provider: string; readonly id: number } | null;
  readonly onSignInTaken?: () => void;
}

// Each sub-tab's sections flow into as many 420 px columns as the panel fits (two in a full-width
// dock, one beside an open Helm), top to bottom, then the next column; a section never splits
// across columns, and a notice (anything but a section) spans them all.

/** The sub-tabs, each with its Studio tab's label and icon, and the Studio tab Open in Studio opens. */
const SECTIONS = [
  { id: "settings", label: "Settings", icon: "wrench", studio: "settings" },
  { id: "ai", label: "AI", icon: "bot", studio: "providers" },
] as const;

/** The element ids of each sub-tab's trigger and panel. */
export interface QuickSettingsIds {
  readonly trigger: (section: DockSettingsSection) => string;
  readonly panel: (section: DockSettingsSection) => string;
}

/** Fresh ids for one Quick settings panel and its sub-tabs. */
export function quickSettingsIds(): QuickSettingsIds {
  const base = createUniqueId();
  return {
    trigger: (section) => `${base}-${section}-tab`,
    panel: (section) => `${base}-${section}-panel`,
  };
}

/**
 * Quick settings' sub-tabs, Settings and AI, with Studio's tab icons, each as wide as the wider
 * label. Apart from the panel (the dock's strip), they are a tab list of their own, tied to the
 * panel's sections by `ids`.
 */
export function QuickSettingsTabs(props: {
  readonly section: DockSettingsSection;
  readonly onSection: (section: DockSettingsSection) => void;
  readonly ids?: QuickSettingsIds;
  /** Shorter, in smaller type: to fit the dock's strip. */
  readonly compact?: boolean;
}): JSX.Element {
  return (
    <Tabs
      value={props.section}
      onChange={(value: string) => props.onSection(value === "ai" ? "ai" : "settings")}
    >
      {/* A grid as wide as its content: each sub-tab takes the wider label's width. Compact, the
          sliding pill (`role=presentation`) takes the shorter triggers' place. */}
      <TabsList
        aria-label="Quick settings"
        class={
          props.compact === true
            ? "grid w-fit grid-cols-[1fr_1fr] p-[3px] [&>[role=presentation]]:top-[3px] [&>[role=presentation]]:h-6"
            : "grid w-fit grid-cols-[1fr_1fr]"
        }
      >
        {SECTIONS.map((entry) => (
          <TabsTrigger
            value={entry.id}
            id={props.ids?.trigger(entry.id)}
            aria-controls={props.ids?.panel(entry.id)}
            class={props.compact === true ? "h-6 gap-1 px-2 text-xs" : "gap-[5px]"}
            data-quick-settings-section={entry.id}
          >
            <HelmIcon
              name={entry.icon}
              class={props.compact === true ? "size-3.5 shrink-0" : "size-4 shrink-0"}
            />
            {entry.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

/**
 * The Settings sub-tab: the restart banner, App Appearance, Studio's Appearance and Dock chat
 * rows, and Download app, Deploy and Restart. Its confirmations show here after the person last
 * used it.
 */
function DockSettings(props: {
  readonly stylesheet: AppStylesheetChannel | undefined;
  readonly project: () => ProjectControlChannels;
  readonly shown: boolean;
}): JSX.Element {
  const controls = useProjectControls(document, props.project);
  // Controls this mount creates read as they are created; held ones read at this first show.
  let wasShown = controls.created;
  createEffect(
    () => props.shown,
    (shown) => {
      if (shown && !wasShown) {
        controls.project.probe();
        controls.deploy.refresh();
      }
      wasShown = shown;
    },
  );
  return (
    <div
      class="columns-[420px] gap-x-[22px] [&>*]:mb-[22px] [&>*]:break-inside-avoid [&>:not(section)]:[column-span:all] [&>:last-child]:mb-0"
      onPointerDown={() => controls.claim()}
      onFocusIn={() => controls.claim()}
    >
      <Show when={restartBanner(controls.restartNeeds())}>
        {(text) => <RestartBannerCallout text={text()} actions={controls.project} />}
      </Show>
      <AppearanceSection channel={props.stylesheet} />
      <TitledSection data-quick-settings-studio="" title="Studio">
        <RowCard>
          <StudioAppearanceRow />
          <DockChatLayoutRow />
        </RowCard>
      </TitledSection>
      <ProjectSection
        actions={controls.project}
        deploy={controls.deploy}
        quick
        dialogs={controls.ownsDialogs()}
      />
    </div>
  );
}

/** Quick settings: the Settings and AI sub-tabs, then Open in Studio. */
export function QuickSettingsPanel(props: QuickSettingsPanelProps): JSX.Element {
  const channel = props.channel ?? settingsPageChannel(() => helmPageSelection().current());
  const karstbox = resolveKarstbox(props.karstbox);
  const signIn = createSignInController({ channel, karstbox });
  props.prepare?.(signIn.cancelLogin);
  const { snapshot, loading, busy, error, notice, refresh } = signIn;
  const [ownSection, setOwnSection] = createSignal<DockSettingsSection>("settings", {
    ownedWrite: true,
  });
  const section = (): DockSettingsSection => props.section ?? ownSection();
  // The sub-tabs are a tab list of their own, here or in the host's place: ids tie them to the panels.
  const ids = props.ids ?? quickSettingsIds();
  const choose = (next: DockSettingsSection): void => {
    setOwnSection(next);
    props.onSection?.(next);
  };
  // The Settings sub-tab mounts on its first show and stays mounted.
  const [settingsSeen, setSettingsSeen] = createSignal(false, { ownedWrite: true });
  createEffect(
    () => props.shown === true && section() === "settings",
    (seen) => {
      if (seen) setSettingsSeen(true);
    },
  );
  // The Karst keys, where the setup has a Karst tab, as in the AI tab. They cost OpenRouter balance
  // reads, so only the AI sub-tab in view reads them (the panel mounts hidden).
  const aiShown = (): boolean => props.shown === true && section() === "ai";
  const karstShown = connectTabs(karstbox !== undefined).includes("karst");
  const karst = createKarstTab(channel, () => karstShown && aiShown());
  const [karstOpen, setKarstOpen] = createSignal(false, { ownedWrite: true });
  const readKarst = (): void => {
    if (karstShown) void karst.read();
  };
  // The add or remove told the page (`announceKarstKeysChanged`): the read after it does not.
  const addKarstKey = async (key: string): Promise<boolean> => {
    if (!(await karst.add(key))) return false;
    await refresh(false);
    return true;
  };
  const removeKarstKey = async (keyId: string): Promise<void> => {
    if (await karst.remove(keyId)) await refresh(false);
  };
  // After mount: a read started in the component body would write its loading state there. Reads
  // that change nothing do not announce (`refresh(false)`); a write's read does.
  onSettled(() => {
    void refresh(false);
  });
  signIn.followChanges();
  // Each time it comes into view after the mount's read; the first time, the interrupted notice.
  let wasShown = props.shown === true;
  let interruptedRead = false;
  createEffect(
    () => props.shown === true,
    (shown) => {
      // A settings read in flight gives a fresh snapshot.
      if (shown && !wasShown && !loading()) void refresh(false);
      wasShown = shown;
      if (!shown || interruptedRead) return;
      interruptedRead = true;
      if (props.takeInterrupted?.() === true) signIn.noteInterrupted();
    },
  );
  // The Karst keys each time the AI sub-tab comes into view, the first time included.
  createEffect(aiShown, (shown) => {
    if (shown) readKarst();
  });
  // The provider a failed turn's Sign in asked for: its row stays listed for this mount.
  const [asked, setAsked] = createSignal<string | null>(null, { ownedWrite: true });
  // Providers added from Add provider this mount, and those signed out here, stay listed.
  const [added, setAdded] = createSignal<readonly string[]>([], { ownedWrite: true });
  const entries = createMemo(() => {
    const current = snapshot();
    return current === null
      ? []
      : dockProviders(current, signIn.shownProvider() ?? asked(), added());
  });
  const rows = createMemo(() =>
    entries().flatMap((entry) => (entry.kind === "provider" ? [entry.provider] : [])),
  );
  const rest = createMemo(() =>
    entries().flatMap((entry) => (entry.kind === "add" ? entry.providers : [])),
  );
  /** Lists `id` and moves focus to its row's first action, or the row when it has none. */
  const addProvider = (id: string): void => {
    setAdded((listed) => [...listed, id]);
    queueMicrotask(() =>
      root
        ?.querySelector<HTMLElement>(`[data-settings-provider="${CSS.escape(id)}"] button`)
        ?.focus(),
    );
  };
  let root: HTMLDivElement | undefined;
  // A failed turn's Sign in, taken once: the AI sub-tab in front, read first (the turn may be older
  // than the snapshot), then show the provider's row and start its one method.
  let requested: number | null = null;
  createEffect(
    () => props.signInRequest ?? null,
    (request) => {
      if (request === null || request.id === requested) return;
      requested = request.id;
      props.onSignInTaken?.();
      choose("ai");
      setAsked(request.provider);
      void refresh(false).then((fresh) => {
        const provider = fresh?.providers.find((entry) => entry.id === request.provider);
        if (provider === undefined || requested !== request.id) return;
        const method = dockSignInMethod(provider);
        if (method !== null) signIn.startSignIn(provider.id, method);
        requestAnimationFrame(() =>
          root
            ?.querySelector(`[data-settings-provider="${CSS.escape(provider.id)}"]`)
            ?.scrollIntoView({ block: "nearest" }),
        );
      });
    },
  );
  /** A section's place before the first snapshot: the read's failure (the callout says why), else loading. */
  const unread = (label: string): JSX.Element => (
    <Show
      when={error() !== null && !loading()}
      fallback={<CenteredLoading label={label} class="p-3" />}
    >
      <CenteredFailure class="p-3 text-sm">Could not load.</CenteredFailure>
    </Show>
  );
  return (
    <div
      ref={(element: HTMLDivElement) => {
        root = element;
      }}
      data-quick-settings=""
      class="relative flex min-h-0 flex-1 flex-col text-sm"
    >
      <Tabs
        value={section()}
        onChange={(value: string) => choose(value === "ai" ? "ai" : "settings")}
        class="flex min-h-0 flex-1 flex-col"
      >
        {/* Above the scroller, so the sub-tabs stay in place; the scroller's gutter, so they line up.
            Where the host shows them elsewhere (`ids`), the panel has none of its own. */}
        <Show when={props.ids === undefined}>
          <div class="shrink-0 overflow-hidden px-4 pt-[18px] pb-1.5 [scrollbar-gutter:stable]">
            <QuickSettingsTabs section={section()} onSection={choose} ids={ids} />
          </div>
        </Show>
        {/* The body's padding and gaps (`TAB_BODY_CLASS`) in the dock's scroller, which fades its top
            edge; a sign-in card measures that scroller. Its bottom padding clears the floating Open
            in Studio. */}
        <DockPanelScroller>
          <div class="space-y-[22px] px-4 pb-12 pt-4">
            <TabsContent
              value="settings"
              forceMount
              id={ids.panel("settings")}
              aria-labelledby={ids.trigger("settings")}
              class="mt-0"
            >
              <Show when={settingsSeen()}>
                <DockSettings
                  stylesheet={props.stylesheet}
                  project={props.project ?? pageProjectChannels}
                  shown={props.shown === true && section() === "settings"}
                />
              </Show>
            </TabsContent>
            <TabsContent
              value="ai"
              forceMount
              id={ids.panel("ai")}
              aria-labelledby={ids.trigger("ai")}
              class="mt-0 columns-[420px] gap-x-[22px] [&>*]:mb-[22px] [&>*]:break-inside-avoid [&>:not(section)]:[column-span:all] [&>:last-child]:mb-0"
            >
              <Show when={notice()}>
                {(value) => (
                  <Callout role="status" data-settings-notice="">
                    {value()}
                  </Callout>
                )}
              </Show>
              <Show when={error()}>
                {(value) => (
                  <Callout
                    variant="error"
                    role="alert"
                    data-settings-error=""
                    class="flex flex-wrap items-center gap-2"
                  >
                    <p class="min-w-0 flex-1 break-words">{value()}</p>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={busy()}
                      loading={loading()}
                      onClick={() => void refresh(false)}
                    >
                      Reload settings
                    </Button>
                  </Callout>
                )}
              </Show>
              <Show
                when={snapshot()}
                fallback={<RowCard class="overflow-hidden">{unread("Loading settings")}</RowCard>}
              >
                {(current) => (
                  <AiSettingsSections
                    signIn={signIn}
                    snapshot={current()}
                    karstbox={karstbox !== undefined}
                  />
                )}
              </Show>
              <TitledSection data-quick-settings-providers="" title="Providers">
                <Show
                  when={snapshot() !== null}
                  fallback={
                    <RowCard class="overflow-hidden">{unread("Loading providers")}</RowCard>
                  }
                >
                  <ProviderList
                    signIn={signIn}
                    providers={rows()}
                    onSignOut={(id) =>
                      setAdded((listed) => (listed.includes(id) ? listed : [...listed, id]))
                    }
                    lead={
                      karstShown
                        ? () => (
                            <KarstProviderRow
                              karst={karst}
                              provider={snapshot()?.providers.find(
                                (provider) => provider.id === KARST_PROVIDER_ID,
                              )}
                              open={karstOpen()}
                              onOpenChange={setKarstOpen}
                              onAdd={addKarstKey}
                              onRemove={removeKarstKey}
                            />
                          )
                        : undefined
                    }
                  >
                    {/* Outside the list: a read rebuilds the entries, which would close an open popover. */}
                    <Show when={rest().length > 0}>
                      <AddProviderPicker providers={rest()} onAdd={addProvider} />
                    </Show>
                  </ProviderList>
                </Show>
              </TitledSection>
            </TabsContent>
          </div>
        </DockPanelScroller>
      </Tabs>
      <Show when={props.studioOpen !== true}>
        {/* Floats 12 px from the panel's bottom and left edges over the scrolling sections, which
            end clear of it: a frosted chip with the Studio launcher's icon, set apart by its blur
            and shadow rather than a loud fill. Hidden while Studio is open. */}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          data-quick-settings-all=""
          class="absolute bottom-3 left-3 z-10 gap-1 rounded-full text-[11px] border-foreground/15 bg-background/75 pr-2.5 pl-2 shadow-sm backdrop-blur-md hover:bg-background/90 dark:bg-secondary/75 dark:hover:bg-secondary/90"
          onClick={() =>
            showHelmTab(
              document,
              SECTIONS.find((entry) => entry.id === section())?.studio ?? "settings",
            )
          }
        >
          <PanelLeftOpen class="size-3 shrink-0" />
          Open in Studio
        </Button>
      </Show>
    </div>
  );
}
