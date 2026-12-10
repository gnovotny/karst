// Helm's AI tab: Agent (model, next-step ideas), Classifier (model, project context, spell check),
// Routing (who answers prompts), then Providers: where the setup has a Karst tab, a Karst row first
// that opens the Karst keys (`karst-keys-view.tsx`) in place, read each time the panel opens, then
// the provider sign-ins. Every control saves on change (`providers-model.ts` builds each save) and
// shows its own progress; the model rows are pills that open the composer's model list
// (`ModelList`, `@karst/chat/model-picker`).
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import { render, type JSX } from "@solidjs/web";
import { Button, Callout, Popover, PopoverContent, PopoverTrigger } from "@karst/catalog";
import { createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js";

import {
  classifierChoice,
  classifierRows,
  classifierSettingsSave,
  signedInAgentModels,
  thinkingLevel,
  type ModelRow,
} from "@karst/chat/held-model";
import {
  MODEL_PILL_CLASS,
  ModelList,
  ModelPillContent,
  PickerRow,
  type ModelListProps,
} from "@karst/chat/model-picker";
import { ROUTE_DESCRIPTIONS, ROUTE_LABELS } from "@karst/chat/route-picker";
import { settingsPageChannel, type SettingsChannel } from "@karst/chat/settings-channel";
import { OPEN_PROVIDERS_EVENT, takeOpenProvidersKarst } from "@karst/chat/settings-events";
import {
  SETTINGS_ROUTES,
  type SettingsClassifierProviderV1,
  type SettingsRouteV1,
  type SettingsSnapshotV1,
} from "@karst/chat/settings-protocol";
import { AddProviderPicker } from "./add-provider-picker";
import { KARST_PROVIDER_ID } from "@karst/chat/karst-provider";
import { createKarstTab } from "./karst-tab";
import { KarstProviderRow } from "./karst-keys-view";
import { PropertySwitch } from "./property-row";
import { CenteredFailure, CenteredLoading } from "./centered-state";
import {
  HELM_SHELL_CHANGED_EVENT,
  HELM_HIDE_EVENT,
  helmShellHost,
  helmTabVisible,
} from "./helm-shell";
import {
  connectTabs,
  defaultModelLevels,
  defaultModelLocked,
  defaultModelSave,
  genericProvider,
  interruptedLogin,
  launchModel,
  markLoginInterrupted,
  modelName,
  PREFERRED_PROVIDERS,
  routeSave,
  sortedProviders,
} from "./providers-model";
import {
  createSignInController,
  ProviderList,
  resolveKarstbox,
  type SignInController,
} from "./provider-sign-in";
import { helmPageSelection } from "./selection";
import { accountsPageChannel, type AccountsChannel } from "./accounts-channel";
import { AccountsSection, AuthStatement } from "./accounts-panel";
import { closesOnEscape, TAB_BODY_CLASS, RowCard, CardRow, TitledSection } from "./settings-layout";
/**
 * A model row's pill: it opens the composer's model list and saves a pick at once. While that save
 * runs the pill shows `loading` and the list names the row being chosen.
 */
function ModelPill(props: {
  readonly kind: "default" | "classifier";
  readonly label: string;
  readonly title: string | undefined;
  readonly name: string;
  readonly level: string | null;
  readonly disabled: boolean;
  /** This pill's save runs. */
  readonly saving: boolean;
  /** Any save runs: the list waits. */
  readonly busy: boolean;
  readonly rows: ModelListProps["rows"];
  readonly chosen: ModelListProps["chosen"];
  readonly choosing: ModelRow | null;
  readonly providerLabel: ModelListProps["providerLabel"];
  readonly searchLabel: string;
  readonly onChoose: (row: ModelRow) => void;
  readonly levels?: ModelListProps["levels"];
  readonly currentLevel?: string | undefined;
  readonly onLevel?: ModelListProps["onLevel"];
}): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [search, setSearch] = createSignal("");
  return (
    <Popover
      placement="bottom-end"
      open={open()}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setSearch("");
      }}
    >
      <PopoverTrigger
        as={Button}
        type="button"
        size="sm"
        variant="ghost"
        class={MODEL_PILL_CLASS}
        data-settings-model={props.kind}
        aria-label={props.label}
        title={props.title}
        disabled={props.disabled}
        loading={props.saving}
      >
        <ModelPillContent
          name={props.name}
          level={props.level}
          placeholder="Choose a model"
          open={open()}
          opens="down"
        />
      </PopoverTrigger>
      <PopoverContent
        data-helm-overlay=""
        data-settings-model-picker={props.kind}
        aria-label={props.label}
        class="w-72 overflow-hidden p-0 text-xs"
      >
        <ModelList
          rows={props.rows}
          chosen={props.chosen}
          providerLabel={props.providerLabel}
          search={search()}
          onSearch={setSearch}
          searchLabel={props.searchLabel}
          status={props.busy ? "Saving…" : null}
          choosing={props.saving ? props.choosing : null}
          onChoose={props.onChoose}
          levels={props.levels}
          level={props.currentLevel}
          onLevel={props.onLevel}
        />
      </PopoverContent>
    </Popover>
  );
}
/**
 * The routing pill: the route in effect, opening the routes as the model pills open models (a
 * check on the one in effect, each with its description). Choosing saves at once.
 */
function RoutePill(props: {
  readonly route: SettingsRouteV1;
  readonly disabled: boolean;
  readonly saving: boolean;
  readonly busy: boolean;
  readonly onChoose: (route: SettingsRouteV1) => void;
}): JSX.Element {
  const [open, setOpen] = createSignal(false);
  return (
    <Popover placement="bottom-end" open={open()} onOpenChange={setOpen}>
      <PopoverTrigger
        as={Button}
        type="button"
        size="sm"
        variant="ghost"
        class={MODEL_PILL_CLASS}
        data-settings-route-pill=""
        aria-label="Default routing"
        disabled={props.disabled}
        loading={props.saving}
      >
        <ModelPillContent
          name={ROUTE_LABELS[props.route]}
          level={null}
          placeholder="Choose a route"
          open={open()}
          opens="down"
        />
      </PopoverTrigger>
      <PopoverContent
        data-helm-overlay=""
        data-settings-route-picker=""
        aria-label="Default routing"
        class="w-72 overflow-hidden p-0 text-xs"
      >
        <Show when={props.busy}>
          <p role="status" class="px-3 pt-2 pb-1 text-muted-foreground">
            Saving…
          </p>
        </Show>
        <div class="space-y-0.5 p-1.5">
          <For each={SETTINGS_ROUTES}>
            {(route) => (
              <PickerRow
                chosen={props.route === route}
                title={ROUTE_LABELS[route]}
                detail={ROUTE_DESCRIPTIONS[route]}
                disabled={props.busy}
                attributes={{ "data-settings-route-option": route }}
                onClick={() => props.onChoose(route)}
              />
            )}
          </For>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export interface ProvidersPanelMount {
  dispose(): void;
  prepareReload(): boolean;
}
export interface ProvidersPanelOptions {
  readonly channel?: SettingsChannel;
  /** The Accounts section's transport. Defaults to the page's own. */
  readonly accounts?: AccountsChannel;
  /**
   * karstbox's page origin. Defaults to the shell's `<html data-karstbox>` mark:
   * absent for a local project, the origin the mark carries otherwise. `false` forces the local
   * panel; `{ pageOrigin: null }` is a karstbox without a usable page origin.
   */
  readonly karstbox?: false | { readonly pageOrigin: string | null };
}

function ProvidersPanel(props: {
  readonly channel: SettingsChannel;
  readonly accounts: AccountsChannel;
  readonly interrupted: boolean;
  readonly prepare: (handler: () => boolean) => void;
  /** `undefined`: local project. `pageOrigin: null`: karstbox without a usable page origin. */
  readonly karstbox?: { readonly pageOrigin: string | null };
}): JSX.Element {
  const integrated = helmShellHost(document) !== null;
  const [open, setOpen] = createSignal(integrated);
  const signIn = createSignInController({
    channel: props.channel,
    karstbox: props.karstbox,
    interrupted: props.interrupted,
  });
  const { snapshot, loading, busy, error, notice, refresh, cancelLogin } = signIn;
  // The providers added from Add provider to the list this mount.
  const [added, setAdded] = createSignal<readonly string[]>([]);
  // The Karst keys, where the setup has a Karst tab; read each time the panel opens.
  const karstShown = connectTabs(props.karstbox !== undefined).includes("karst");
  const karst = createKarstTab(
    props.channel,
    () => karstShown && (integrated ? helmTabVisible(document, "providers") : open()),
  );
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
  // Whether the Karst row shows its keys. The dock's Karst keys action opens it, whether this panel
  // was mounted when it asked or mounts now, on the AI tab's first show.
  const [karstOpen, setKarstOpen] = createSignal(takeOpenProvidersKarst() && karstShown);
  // Auth-enabled snapshots carry the statement; only then does the page read accounts.
  const authEnabled = createMemo(() => snapshot()?.auth !== undefined);
  let launcher!: HTMLButtonElement;
  let drawer!: HTMLDivElement;
  props.prepare(cancelLogin);
  const close = (): void => {
    cancelLogin();
    if (integrated) document.dispatchEvent(new CustomEvent(HELM_HIDE_EVENT));
    else {
      setOpen(false);
      queueMicrotask(() => launcher?.focus());
    }
  };
  /** The mounted Accounts section's read, run whenever this panel comes back into view. */
  let rereadAccounts: (() => void) | undefined;
  const show = (): void => {
    setOpen(true);
    queueMicrotask(() => drawer?.focus());
    void refresh();
    readKarst();
    rereadAccounts?.();
  };
  const onOpen = (event: Event): void => {
    if (takeOpenProvidersKarst() && karstShown) setKarstOpen(true);
    if (!integrated) {
      event.preventDefault();
      show();
    }
  };
  let wasVisible = false;
  const onControls = (): void => {
    const visible = helmTabVisible(document, "providers");
    if (visible && !wasVisible) {
      void refresh();
      readKarst();
      rereadAccounts?.();
    }
    wasVisible = visible;
  };
  if (integrated) {
    document.addEventListener(HELM_SHELL_CHANGED_EVENT, onControls);
    // After mount: a read started in the component body would write its loading state there.
    onSettled(onControls);
    onCleanup(() => document.removeEventListener(HELM_SHELL_CHANGED_EVENT, onControls));
  }
  document.addEventListener(OPEN_PROVIDERS_EVENT, onOpen);
  onCleanup(() => document.removeEventListener(OPEN_PROVIDERS_EVENT, onOpen));

  const providers = createMemo(() => sortedProviders(snapshot()?.providers ?? []));
  /**
   * The list: the preferred providers, every signed-in or environment provider, the one whose
   * sign-in runs, and those added from the popover. The rest wait in Add provider.
   */
  const listed = (provider: SettingsSnapshotV1["providers"][number]): boolean =>
    PREFERRED_PROVIDERS.includes(provider.id) ||
    provider.credential === "saved" ||
    provider.credential === "ambient" ||
    signIn.shownProvider() === provider.id ||
    added().includes(provider.id);
  const listedProviders = () => providers().filter((p) => genericProvider(p) && listed(p));
  const unlistedProviders = () => providers().filter((p) => genericProvider(p) && !listed(p));
  /** Lists `id` and moves focus to its row's first action, or the row when it has none. */
  const addProvider = (id: string): void => {
    setAdded((ids) => [...ids, id]);
    queueMicrotask(() =>
      drawer
        ?.querySelector<HTMLElement>(`[data-settings-provider="${CSS.escape(id)}"] button`)
        ?.focus(),
    );
  };
  return (
    <aside
      data-providers-panel=""
      data-state={open() ? "open" : "closed"}
      aria-label={integrated ? "AI" : "Studio AI"}
      class={
        integrated
          ? "flex min-h-0 flex-1 flex-col bg-sidebar text-sidebar-foreground font-sans"
          : open()
            ? "fixed inset-0 z-50 flex flex-col bg-sidebar text-sidebar-foreground font-sans sm:inset-y-0 sm:left-0 sm:right-auto sm:w-[min(34rem,100vw)] sm:border-r sm:border-sidebar-border shadow-xl"
            : "fixed bottom-4 left-28 z-30 font-sans"
      }
    >
      <Show
        when={open()}
        fallback={
          <Button ref={launcher} type="button" size="sm" aria-expanded="false" onClick={show}>
            AI
          </Button>
        }
      >
        <Show when={!integrated}>
          <header class="flex items-center gap-2 border-b border-sidebar-border px-3 py-2">
            <h2 class="text-sm font-semibold">AI</h2>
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
          onKeyDown={(event) => {
            if (closesOnEscape(event, drawer)) {
              event.preventDefault();
              if (!signIn.dismiss()) close();
            }
          }}
        >
          <Show when={notice()}>
            {(value) => (
              <Callout role="status" data-settings-notice="">
                {value()}
              </Callout>
            )}
          </Show>
          <Show when={snapshot() === null}>
            <Show
              when={!loading() ? error() : null}
              fallback={<CenteredLoading label="Loading settings" />}
            >
              {(value) => (
                <CenteredFailure data-settings-error="">
                  <p>{value()}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy()}
                    onClick={() => void refresh()}
                  >
                    Reload settings
                  </Button>
                </CenteredFailure>
              )}
            </Show>
          </Show>
          <Show when={snapshot() === null ? null : error()}>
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
                  onClick={() => void refresh()}
                >
                  Reload settings
                </Button>
              </Callout>
            )}
          </Show>
          <Show when={snapshot()}>
            {(current) => (
              <>
                <Show when={current().auth}>{(auth) => <AuthStatement auth={auth()} />}</Show>
                <Show when={authEnabled()}>
                  <AccountsSection
                    channel={props.accounts}
                    onReread={(read) => {
                      rereadAccounts = read;
                    }}
                  />
                </Show>
                <AiSettingsSections
                  signIn={signIn}
                  snapshot={current()}
                  karstbox={props.karstbox !== undefined}
                />
                <TitledSection title="Providers">
                  <ProviderList
                    signIn={signIn}
                    providers={listedProviders()}
                    onSignOut={(id) => setAdded((ids) => (ids.includes(id) ? ids : [...ids, id]))}
                    lead={
                      karstShown
                        ? () => (
                            <KarstProviderRow
                              karst={karst}
                              provider={providers().find(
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
                    <Show when={unlistedProviders().length > 0}>
                      <AddProviderPicker providers={unlistedProviders()} onAdd={addProvider} />
                    </Show>
                  </ProviderList>
                </TitledSection>
              </>
            )}
          </Show>
        </div>
      </Show>
    </aside>
  );
}

/**
 * The AI settings both the AI tab and the dock's Quick settings show, over one sign-in controller's
 * snapshot: the old-settings notice with Apply, Agent (model, next-step ideas, chat names),
 * Classifier (model, project context, spell check) and Routing (who answers prompts). Every control
 * saves on change and shows its own progress. `karstbox` leaves out next-step ideas.
 */
export function AiSettingsSections(props: {
  readonly signIn: SignInController;
  readonly snapshot: SettingsSnapshotV1;
  readonly karstbox: boolean;
}): JSX.Element {
  const signIn = props.signIn;
  const { described, waitShown, sending, waits, sendAs, inFlight, command, save, labelOf } = signIn;
  const current = (): SettingsSnapshotV1 => props.snapshot;
  /** The route in effect: the one a save in flight sends, else the saved one, else `agent`. */
  const routeShown = (saved: SettingsSnapshotV1["route"]): SettingsRouteV1 => {
    const sent = inFlight();
    return (sent?.op === "save-route" ? sent.route : saved.requested) ?? "agent";
  };
  /** The classifier settings shown: the ones a save in flight sends, else the saved ones. */
  const classifierShown = (saved: SettingsSnapshotV1["classifier"]) => {
    const sent = inFlight();
    return sent?.op === "save-classifier" ? sent : saved;
  };
  /** Saves the classifier settings with only `patch` changed from the saved ones. */
  const saveClassifier = (
    action: string,
    patch: Parameters<typeof classifierSettingsSave>[1],
  ): void => {
    save(action, classifierSettingsSave(current().classifier, patch));
  };
  /** A signed-in or environment provider serves `kind`. */
  const configured = (kind: "agent" | "classifier"): boolean =>
    current().providers.some(
      (provider) =>
        (provider.credential === "saved" || provider.credential === "ambient") &&
        provider.kinds.includes(kind),
    );
  /** The classifier rows show while a signed-in provider serves the classifier or its file is unreadable. */
  const classifierRowShown = (): boolean =>
    configured("classifier") || current().classifier.settings === "unreadable";
  // The classifier model whose save runs.
  const [savingModel, setSavingModel] = createSignal<ModelRow | null>(null);
  // The classifier row: signed-in providers' classifier models; a pick saves at once.
  const classifierModelRows = createMemo(() => classifierRows(current()));
  const classifierPick = createMemo(() => classifierChoice(current()));
  const chooseClassifier = (row: ModelRow): void => {
    setSavingModel(row);
    saveClassifier("save-classifier-model", {
      provider: row.provider as SettingsClassifierProviderV1,
      model: row.id,
    });
  };
  return (
    <>
      <Show
        when={
          current().running.status === "pending-apply" ||
          current().running.status === "repair-required"
            ? described()
            : null
        }
      >
        {(conversationId) => (
          <Callout data-settings-pending="" class="flex flex-wrap items-center gap-2">
            <p class="min-w-0 flex-1">
              This conversation still uses the old settings. Applying keeps its history and draft.
            </p>
            <Button
              type="button"
              size="sm"
              disabled={waits("apply")}
              loading={sending("apply")}
              onClick={sendAs(
                "apply",
                () => void command({ op: "apply", conversationId: conversationId() }),
              )}
            >
              Apply
            </Button>
          </Callout>
        )}
      </Show>
      <TitledSection data-settings-agent="" title="Agent">
        <RowCard>
          <Show
            when={configured("agent")}
            fallback={<CardRow title="Model" description="Sign in below to choose one." />}
          >
            <DefaultModelRow signIn={signIn} snapshot={current()} />
          </Show>
          <Show when={!props.karstbox}>
            <CardRow
              data-settings-next-steps=""
              title="Suggest next steps"
              description="Up to three ideas after each saved change."
            >
              <PropertySwitch
                label="Suggest next steps"
                checked={classifierShown(current().classifier).nextSteps}
                disabled={waitShown() || current().classifier.settings === "unreadable"}
                onChange={(nextSteps) => saveClassifier("save-next-steps", { nextSteps })}
              />
            </CardRow>
          </Show>
          <CardRow
            data-settings-chat-titles=""
            title="Name chats"
            description="A short title for each new chat."
          >
            <PropertySwitch
              label="Name chats"
              checked={classifierShown(current().classifier).chatTitles}
              disabled={waitShown() || current().classifier.settings === "unreadable"}
              onChange={(chatTitles) => saveClassifier("save-chat-titles", { chatTitles })}
            />
          </CardRow>
        </RowCard>
      </TitledSection>
      <Show when={classifierRowShown()}>
        <TitledSection data-settings-classifier-section="" title="Classifier">
          <RowCard>
            <CardRow
              data-settings-classifier=""
              title="Model"
              description={
                <>
                  Handles simple changes without the agent.
                  <Show
                    when={
                      current().classifier.settings === "ok" &&
                      current().classifier.credential !== "configured"
                    }
                  >
                    <span
                      role="status"
                      class="block"
                      data-settings-classifier-credential={current().classifier.credential}
                    >
                      {current().classifier.credential === "unknown"
                        ? "Its provider's sign-in cannot be read."
                        : "Off: choose a model from a signed-in provider."}
                    </span>
                  </Show>
                </>
              }
              below={
                <Show when={current().classifier.code}>
                  {(code) => (
                    <Callout variant="error" role="alert" data-settings-classifier-unreadable="">
                      {code()}: classifier.json cannot be read. Fix or delete it to change these
                      settings.
                    </Callout>
                  )}
                </Show>
              }
            >
              <ModelPill
                kind="classifier"
                label="Classifier model"
                title={
                  classifierPick() === null
                    ? undefined
                    : `${classifierPick()!.provider}/${classifierPick()!.id}`
                }
                name={classifierPick()?.name ?? classifierPick()?.id ?? ""}
                level={null}
                disabled={
                  waits("save-classifier-model") || current().classifier.settings === "unreadable"
                }
                saving={sending("save-classifier-model")}
                busy={waitShown()}
                rows={classifierModelRows()}
                chosen={(row) =>
                  classifierPick()?.provider === row.provider && classifierPick()?.id === row.id
                }
                choosing={savingModel()}
                providerLabel={labelOf}
                searchLabel="Search classifier models"
                onChoose={chooseClassifier}
              />
            </CardRow>
            <CardRow
              title="Add project context"
              description="Gives the agent the relevant parts of the project with each prompt."
            >
              <PropertySwitch
                label="Add project context"
                checked={classifierShown(current().classifier).helpers}
                disabled={waitShown() || current().classifier.settings === "unreadable"}
                onChange={(helpers) => saveClassifier("save-helpers", { helpers })}
              />
            </CardRow>
            <CardRow
              title="Spell check"
              description="Corrects misspelled project names in requests."
            >
              <PropertySwitch
                label="Spell check"
                checked={classifierShown(current().classifier).spellCheck}
                disabled={waitShown() || current().classifier.settings === "unreadable"}
                onChange={(spellCheck) => saveClassifier("save-spell-check", { spellCheck })}
              />
            </CardRow>
          </RowCard>
        </TitledSection>
      </Show>
      <TitledSection data-settings-routing="" title="Routing">
        <RowCard>
          <CardRow
            data-settings-route=""
            title="Who answers prompts"
            description="A conversation can choose its own."
            below={
              <Show when={current().route.code}>
                {(code) => (
                  <Callout variant="error" role="alert" data-settings-route-unreadable="">
                    {code()}: route.json cannot be read. Fix or delete it to change routing.
                  </Callout>
                )}
              </Show>
            }
          >
            <RoutePill
              route={routeShown(current().route)}
              disabled={waits("save-route") || current().route.settings === "unreadable"}
              saving={sending("save-route")}
              busy={waitShown()}
              onChoose={(choice) => {
                const input = routeSave(current().route, choice);
                if (input !== null) save("save-route", input);
              }}
            />
          </CardRow>
        </RowCard>
      </TitledSection>
    </>
  );
}

/**
 * The Agent model row: the default model for new conversations, not a chat's own choice. Its pill
 * lists the signed-in providers' agent models; a pick saves at once (`defaultModelSave`), and a
 * project Pi setting that overrides the default locks it. The AI tab and Quick settings show it.
 */
export function DefaultModelRow(props: {
  readonly signIn: SignInController;
  readonly snapshot: SettingsSnapshotV1;
}): JSX.Element {
  const { sending, waits, waitShown, save, labelOf } = props.signIn;
  // The model whose save runs.
  const [savingModel, setSavingModel] = createSignal<ModelRow | null>(null);
  const defaultRows = createMemo(() => signedInAgentModels(props.snapshot));
  const defaultModel = createMemo(() => launchModel(props.snapshot));
  /** The default model's catalogue name, else its id; the raw selection when it names no provider. */
  const defaultName = (): string => {
    const model = defaultModel();
    return model === null ? props.snapshot.launchSelection.model : modelName(props.snapshot, model);
  };
  const isDefault = (row: ModelRow): boolean =>
    defaultModel()?.provider === row.provider && defaultModel()?.id === row.id;
  /** Saves a picked model, or level, as the default at once; the trigger shows it loading. */
  const saveDefault = (pick: { readonly model: ModelRow } | { readonly level: string }): void => {
    const input = defaultModelSave(props.snapshot, pick);
    if (input === null) return;
    setSavingModel("model" in pick ? pick.model : null);
    save("save-model", input);
  };
  return (
    <CardRow
      title="Model"
      description={
        defaultModelLocked(props.snapshot) ? (
          <span role="status">
            Set by this project's Pi settings: {props.snapshot.effectiveDefaults.provider}/
            {props.snapshot.effectiveDefaults.modelId} ·{" "}
            {props.snapshot.effectiveDefaults.thinkingLevel ?? "Pi default"}.
          </span>
        ) : (
          "Used by new conversations."
        )
      }
    >
      <ModelPill
        kind="default"
        label="Agent model and thinking"
        title={props.snapshot.launchSelection.model}
        name={defaultName()}
        level={defaultModel()?.thinking === "off" ? null : (defaultModel()?.thinking ?? null)}
        disabled={waits("save-model") || defaultModelLocked(props.snapshot)}
        saving={sending("save-model")}
        busy={waitShown()}
        rows={defaultRows()}
        chosen={isDefault}
        choosing={savingModel()}
        providerLabel={labelOf}
        searchLabel="Search models"
        onChoose={(model) => saveDefault({ model })}
        levels={defaultModelLevels(props.snapshot).filter(thinkingLevel)}
        currentLevel={defaultModel()?.thinking}
        onLevel={(level) => saveDefault({ level })}
      />
    </CardRow>
  );
}

/** A shell mount; a reload cancels a pending login and says so after it. */
export function mountProvidersPanel(
  element: HTMLElement,
  options: ProvidersPanelOptions = {},
): ProvidersPanelMount {
  const channel = options.channel ?? settingsPageChannel(() => helmPageSelection().current());
  const karstbox = resolveKarstbox(options.karstbox);
  let prepareLogin = (): boolean => false;
  const dispose = render(
    () => (
      <ProvidersPanel
        channel={channel}
        accounts={options.accounts ?? accountsPageChannel()}
        interrupted={interruptedLogin("studio")}
        prepare={(handler) => {
          prepareLogin = handler;
        }}
        karstbox={karstbox}
      />
    ),
    element,
  );
  return {
    dispose() {
      prepareLogin();
      dispose();
    },
    prepareReload() {
      if (prepareLogin()) markLoginInterrupted("studio");
      return true;
    },
  };
}
