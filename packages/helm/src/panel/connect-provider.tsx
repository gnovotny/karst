// The provider setup, shown while no provider can run a turn (`loginRequired`,
// `provider-login.ts`): the person connects one in the dock's Connect tab, before typing.
// `createConnection` is the setup's state: its sign-in controller, sub-tab and added providers. The
// panel owns it, so a sign-in survives the dock folding or hiding and a selection change; a page
// reload cancels it and the setup says so after the load.
//
// The dock's Connect tab shows it: `ConnectStripTabs`
// in the dock's strip, Replays while karstbox offers replays (first, and in front until the person
// picks another), Sign in, API key, and Karst in karstbox or while `KARST_TAB_OUTSIDE_KARSTBOX`
// holds (`connectSubTabs`); `ConnectPanel` under them: the replay list (`replays-screen.tsx`), a
// method's providers (`connectProviders`) in a `ProviderList` then Add provider for the rest, or a
// field for a Karst key and the saved keys, each with its label, balance and Remove
// (`karst-tab.ts`), read each time the sub-tab opens. Switching sub-tabs cancels a running sign-in
// and closes a subscription warning. Collapsed, `ConnectSummary` stands for the tab; the chat's
// composer place shows `ConnectPointer`, which brings Connect forward (`ConnectComposerPlace`); in
// the dock's horizontal chat it rests as the composer does (`ChatCardRest`).
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.
import type { JSX } from "@solidjs/web";
import {
  Button,
  Callout,
  IconButton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@karst/catalog";
import { KarstFaviconIcon } from "@karst/catalog/icons";
import { createCardRest, type ChatCardRest, type ChatCardRestState } from "@karst/chat/card-rest";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js";

import { KARST_PROVIDER_ID } from "@karst/chat/karst-provider";
import { settingsPageChannel, type SettingsChannel } from "@karst/chat/settings-channel";
import { createEdgeFades } from "@karst/chat/scroll-fades";
import { AddProviderPicker } from "./add-provider-picker";
import { CenteredLoading } from "./centered-state";
import { HelmIcon, type HelmIconName } from "./helm-icons";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { createTabIntent } from "./tab-intent";
import { createKarstTab } from "./karst-tab";
import { KarstKeysView } from "./karst-keys-view";
import { createSignInController, ProviderList, resolveKarstbox } from "./provider-sign-in";
import {
  connectProviders,
  connectSubTab,
  connectSubTabs,
  connectTabChoice,
  connectTabs,
  interruptedLogin,
  markLoginInterrupted,
  providerRunsTurns,
  type ConnectMethod,
  type ConnectSubTab,
} from "./providers-model";
import {
  createReplayPicker,
  helmKarstboxBridge,
  ReplaysScreen,
  type ReplayPicker,
} from "./replays-screen";
import { helmPageSelection } from "./selection";

const TAB_LABELS: Readonly<Record<ConnectSubTab, string>> = {
  replays: "Replays",
  oauth: "Sign in",
  "api-key": "API key",
  karst: "Karst",
};
const TAB_LINES: Readonly<Record<ConnectSubTab, string>> = {
  replays: "Watch a recorded run. No model provider needed.",
  oauth: "Sign in with a subscription or a provider account.",
  "api-key": "Paste an API key from a model provider.",
  karst: "Paste a Karst key you were given.",
};

const TAB_ICONS: Readonly<Record<ConnectMethod | "replays", HelmIconName>> = {
  replays: "circle-play",
  oauth: "log-in",
  "api-key": "key-round",
};

export interface ConnectionOptions {
  /** The settings routes; the page's by default. */
  readonly settings?: SettingsChannel | undefined;
  /** karstbox's page origin, as `QuickSettingsPanelProps.karstbox`; the shell's mark by default. */
  readonly karstbox?: false | { readonly pageOrigin: string | null };
  /** karstbox's replays: the page's in karstbox by default, none elsewhere. */
  readonly replays?: ReplayPicker | null;
  /** The replay loaded in place has its chat open (`ReplayMode.ready`): its pick stops loading. */
  readonly replayReady?: () => boolean;
  readonly loginRequired: () => boolean;
  /** This place's connected notice shows: the snapshot follows changes, so it names today's model. */
  readonly noticeShown: () => boolean;
  /** A sign-in here saved `provider`. */
  readonly onConnected: (provider: string) => void;
}

/**
 * The setup's state. Call it in a scope that outlives the setup's mounts (the panel): its
 * sign-in runs until it ends, a tab switch, Cancel, a login no longer required or a page reload.
 * It reads settings while a login is required or its notice shows, and stays idle otherwise.
 */
export function createConnection(options: ConnectionOptions) {
  const karstbox = resolveKarstbox(options.karstbox);
  const channel = options.settings ?? settingsPageChannel(() => helmPageSelection().current());
  const signIn = createSignInController({ channel, karstbox });
  const tabs = connectTabs(karstbox !== undefined);
  const mark = "setup";
  const active = (): boolean => options.loginRequired() || options.noticeShown();
  // karstbox's replays (D2, D21): the dock's Connect tab lists them in its Replays sub-tab.
  const replays =
    options.replays !== undefined
      ? options.replays
      : karstbox === undefined
        ? null
        : createReplayPicker(helmKarstboxBridge(), { ready: options.replayReady });
  // The sub-tabs (`connectSubTabs`): Replays while the page offers replays, which it reports after
  // the load. The person's choice, null until one, picks the front one (`connectSubTab`).
  const subTabs = createMemo(() => connectSubTabs(tabs, (replays?.offered().length ?? 0) > 0));
  const [chosen, setChosen] = createSignal<ConnectSubTab | null>(null, { ownedWrite: true });
  const tab = createMemo(() => connectSubTab(subTabs(), chosen()));
  const karst = createKarstTab(channel, () => active() && tab() === "karst");
  // Providers added from Add provider, in either tab.
  const [added, setAdded] = createSignal<readonly string[]>([], { ownedWrite: true });
  // Each time it becomes active it reads; the first time, a reload's interrupted notice.
  let interruptedRead = false;
  createEffect(active, (on) => {
    if (!on) return;
    if (!interruptedRead) {
      interruptedRead = true;
      if (interruptedLogin(mark)) signIn.noteInterrupted();
    }
    // A read in flight may predate a change made while idle: it reads again once that ends.
    signIn.reread();
  });
  signIn.followChanges(active);
  // A login no longer required ends a sign-in nothing shows any more; one required again opens the
  // setup on its first sub-tab, not on the one it was left on.
  let required = untrack(options.loginRequired);
  createEffect(options.loginRequired, (next) => {
    const was = required;
    required = next;
    if (next && !was) setChosen(null);
    if (next || !was) return;
    signIn.cancelLogin();
    signIn.setConfirming(null);
  });
  // A saved sign-in counts once the snapshot shows it clearing the login: its provider signed in
  // with a model. One without a model leaves the login required, so a later sign-in elsewhere
  // is not credited to it.
  createEffect(
    () => {
      const event = signIn.login();
      const provider = signIn.loginProvider();
      const current = signIn.snapshot();
      return event?.kind === "done" &&
        event.outcome === "saved" &&
        provider !== null &&
        current !== null &&
        providerRunsTurns(current, provider)
        ? provider
        : null;
    },
    (provider) => {
      if (provider !== null) options.onConnected(provider);
    },
  );
  // The Karst tab reads its keys and balances each time it opens.
  createEffect(tab, (shown) => {
    if (shown === "karst") void karst.read();
  });
  // A page reload cancels the running sign-in; the setup says so after the load. Kept in the
  // back/forward cache, the page and its sign-in live on.
  const pageHidden = (event: PageTransitionEvent): void => {
    if (!event.persisted && signIn.cancelLogin()) markLoginInterrupted(mark);
  };
  window.addEventListener("pagehide", pageHidden);
  onCleanup(() => window.removeEventListener("pagehide", pageHidden));
  const base = createUniqueId();
  const ids = {
    trigger: (shown: ConnectSubTab): string => `${base}-${shown}-tab`,
    panel: (shown: ConnectSubTab): string => `${base}-${shown}-panel`,
  };
  return {
    signIn,
    /** The dock Connect tab's sub-tabs (`connectSubTabs`): Replays first while offered. */
    subTabs,
    /** The sub-tab in front (`connectSubTab`). */
    tab,
    /** The element ids that tie the strip's sub-tabs (`ConnectStripTabs`) to `ConnectPanel`. */
    ids,
    added,
    karst,
    /** karstbox's replays screen state; null elsewhere. */
    replays,
    /**
     * Adds a pasted Karst key; true when it was saved. The add told the page
     * (`announceKarstKeysChanged`), so the settings read after it does not; a first key that makes
     * Karst run turns connects it.
     */
    async addKarstKey(key: string): Promise<boolean> {
      if (!(await karst.add(key))) return false;
      const current = await signIn.refresh(false);
      if (current !== null && providerRunsTurns(current, KARST_PROVIDER_ID))
        options.onConnected(KARST_PROVIDER_ID);
      return true;
    },
    async removeKarstKey(keyId: string): Promise<void> {
      if (await karst.remove(keyId)) await signIn.refresh(false);
    },
    /**
     * Shows `next`'s sub-tab: a running sign-in ends, a subscription warning closes and a replay
     * pick's question closes.
     */
    choose(next: string): void {
      const choice = connectTabChoice(subTabs(), tab(), next);
      if (choice === null) return;
      signIn.cancelLogin();
      signIn.setConfirming(null);
      replays?.cancel();
      setChosen(choice);
    },
    /**
     * The person works in the front sub-tab (a press or focus in the panel): it becomes their
     * choice, so replays arriving later do not take its place mid sign-in or mid key.
     */
    hold(): void {
      if (untrack(chosen) === null) setChosen(untrack(tab));
    },
    add(id: string): void {
      setAdded((ids) => [...ids, id]);
    },
    /**
     * After the next frame, focuses the selected sub-tab in the dock's strip. Never the panel: focus
     * in it makes the sub-tab the person's choice (`hold`).
     */
    focus(): void {
      requestAnimationFrame(() => {
        document.getElementById(ids.trigger(tab()))?.focus();
      });
    },
  };
}
export type Connection = ReturnType<typeof createConnection>;

// ---------------------------------------------------------------------------------------------
// The dock's Connect tab.
// ---------------------------------------------------------------------------------------------

/** The strip's sub-tab list, a column per sub-tab, each as wide as the widest. */
const STRIP_LIST_CLASSES = {
  2: "grid w-fit grid-cols-[1fr_1fr] p-[3px] [&>[role=presentation]]:top-[3px] [&>[role=presentation]]:h-6",
  3: "grid w-fit grid-cols-[1fr_1fr_1fr] p-[3px] [&>[role=presentation]]:top-[3px] [&>[role=presentation]]:h-6",
  4: "grid w-fit grid-cols-[1fr_1fr_1fr_1fr] p-[3px] [&>[role=presentation]]:top-[3px] [&>[role=presentation]]:h-6",
} as const;

/** A sub-tab's icon: Karst's mark, else its Helm icon. */
function SubTabIcon(props: { readonly tab: ConnectSubTab; readonly class: string }): JSX.Element {
  return (
    <Show
      when={props.tab === "karst" ? null : props.tab}
      fallback={<KarstFaviconIcon class={props.class} />}
    >
      {(shown) => <HelmIcon name={TAB_ICONS[shown()]} class={props.class} />}
    </Show>
  );
}

/**
 * Connect's sub-tabs for the dock's strip (R9), compact as Quick settings' (`QuickSettingsTabs`):
 * Replays (karstbox, while replays are offered; first and selected by default) | Sign in | API key |
 * Karst (as `connectTabs`). Switching cancels a running sign-in, as `Connection.choose` does. Below
 * 640 px only the icons show; each keeps its label as its name.
 */
export function ConnectStripTabs(props: { readonly connection: Connection }): JSX.Element {
  const connection = untrack(() => props.connection);
  // Only a person's pick chooses: Replays put in front as replays arrive is not one
  // (`tab-intent.ts`).
  const intent = createTabIntent();
  return (
    <Tabs value={connection.tab()} onChange={intent.onChange(connection.choose)}>
      <TabsList
        ref={intent.ref}
        aria-label="How to connect"
        class={
          STRIP_LIST_CLASSES[connection.subTabs().length as 2 | 3 | 4] ?? STRIP_LIST_CLASSES[4]
        }
      >
        <For each={connection.subTabs()}>
          {(shown) => (
            <TabsTrigger
              value={shown}
              id={connection.ids.trigger(shown)}
              aria-controls={connection.ids.panel(shown)}
              aria-label={TAB_LABELS[shown]}
              data-helm-connect-tab={shown}
              class="h-6 gap-1 px-2 text-xs"
            >
              <SubTabIcon tab={shown} class="size-3.5 shrink-0" />
              <span class="max-sm:hidden">{TAB_LABELS[shown]}</span>
            </TabsTrigger>
          )}
        </For>
      </TabsList>
    </Tabs>
  );
}

/** The setup's notice and its settings error with Reload settings. */
function SetupCallouts(props: { readonly connection: Connection }): JSX.Element {
  const { notice, error, busy, loading, refresh } = untrack(() => props.connection.signIn);
  return (
    <>
      <Show when={notice()}>
        {(value) => (
          <Callout role="status" data-settings-notice="" class="text-sm">
            {value()}
          </Callout>
        )}
      </Show>
      <Show when={error()}>
        {(value) => (
          <Callout variant="error" role="alert" class="flex flex-wrap items-center gap-2 text-sm">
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
    </>
  );
}

/** One method's providers, then Add provider for the rest (`connectProviders`). */
function MethodProviders(props: {
  readonly connection: Connection;
  readonly method: ConnectMethod;
}): JSX.Element {
  const connection = untrack(() => props.connection);
  const method = untrack(() => props.method);
  const { signIn } = connection;
  const lists = createMemo(() => {
    const current = signIn.snapshot();
    return current === null
      ? null
      : connectProviders(current, method, signIn.shownProvider(), connection.added());
  });
  return (
    <ProviderList signIn={signIn} providers={lists()?.listed ?? []} status={false} fill>
      {/* Outside the list: a read rebuilds the entries, which would close an open popover. */}
      <Show when={(lists()?.rest.length ?? 0) > 0}>
        <AddProviderPicker providers={lists()?.rest ?? []} onAdd={connection.add} />
      </Show>
    </ProviderList>
  );
}

/**
 * Above a method's sub-tab where karstbox offers replays, as Connect's card: a play tile, "Watch a
 * replay" over its line, and Replays, which brings the Replays sub-tab forward.
 */
function ReplaysBar(props: { readonly onOpen: () => void }): JSX.Element {
  return (
    <div
      data-helm-replays-section=""
      class="flex min-w-0 items-center gap-3 rounded-[20px] border border-border bg-card px-4 py-3 text-card-foreground"
    >
      <span class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground max-sm:hidden">
        <HelmIcon name="circle-play" class="size-5" />
      </span>
      <div class="min-w-0 flex-1">
        <p class="text-base leading-6 font-medium">Watch a replay</p>
        <p class="text-sm leading-5 text-muted-foreground">
          A recorded run, no model provider required.
        </p>
      </div>
      <Button
        type="button"
        variant="secondary"
        data-helm-action="open-replays"
        onClick={() => props.onOpen()}
      >
        <HelmIcon name="circle-play" class="size-4" />
        Replays
      </Button>
    </div>
  );
}

/** A sub-tab's line, a sentence of its own over the sub-tab's body. */
function TabLine(props: { readonly tab: ConnectSubTab }): JSX.Element {
  return <p class="text-center text-base text-foreground/80">{TAB_LINES[props.tab]}</p>;
}

/**
 * Connect's panel (R1, R9): the selected sub-tab's body in its own scroller (the dock tab's
 * `ownScroller`) with the log's edge fades: the replay list, or one method's line and providers
 * (or Karst keys), with the setup's notice and error callouts above. The strip holds the sub-tabs.
 */
export function ConnectPanel(props: { readonly connection: Connection }): JSX.Element {
  const connection = untrack(() => props.connection);
  const { snapshot, error } = connection.signIn;
  const fades = createEdgeFades();
  return (
    <div
      ref={fades.ref}
      data-fade-top={fades.top() ? "" : undefined}
      data-fade-bottom={fades.bottom() ? "" : undefined}
      class="chat-messages-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pt-2 pb-3 [scrollbar-gutter:stable] data-[fade-top]:mask-t-from-[calc(100%-48px)] data-[fade-bottom]:mask-b-from-[calc(100%-18px)]"
    >
      <div
        ref={fades.watch}
        data-helm-login-required=""
        onPointerDown={() => connection.hold()}
        onFocusIn={() => connection.hold()}
        class="flex w-full flex-1 flex-col gap-3 outline-none"
      >
        <SetupCallouts connection={connection} />
        {/* The strip's sub-tabs are another list's (`ConnectStripTabs`): ids tie each to its panel. */}
        <Tabs value={connection.tab()} class="flex flex-1 flex-col">
          <For each={connection.subTabs()}>
            {(shown) => (
              <TabsContent
                value={shown}
                id={connection.ids.panel(shown)}
                aria-labelledby={connection.ids.trigger(shown)}
                class="mt-0 flex flex-1 flex-col gap-3 outline-none"
              >
                <Show when={shown !== "replays" && connection.subTabs().includes("replays")}>
                  <ReplaysBar onOpen={() => connection.choose("replays")} />
                </Show>
                <Switch>
                  <Match when={shown === "replays" ? connection.replays : null}>
                    {(picker) => (
                      <>
                        <TabLine tab="replays" />
                        <ReplaysScreen picker={picker()} />
                      </>
                    )}
                  </Match>
                  <Match when={snapshot() === null}>
                    {/* A failed first read says why in the callout above. */}
                    <Show when={error() === null}>
                      <CenteredLoading label="Loading providers" class="p-3" />
                    </Show>
                  </Match>
                  <Match when={shown === "karst"}>
                    {/* Centred in the panel, as wide as a whole key needs. */}
                    <div class="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-3">
                      <TabLine tab="karst" />
                      <div class="rounded-xl border border-border bg-card p-4 text-card-foreground">
                        <KarstKeysView
                          karst={connection.karst}
                          onAdd={connection.addKarstKey}
                          onRemove={connection.removeKarstKey}
                        />
                      </div>
                    </div>
                  </Match>
                  <Match when={shown === "oauth"}>
                    <TabLine tab="oauth" />
                    <MethodProviders connection={connection} method="oauth" />
                  </Match>
                  <Match when={shown === "api-key"}>
                    <TabLine tab="api-key" />
                    <MethodProviders connection={connection} method="api-key" />
                  </Match>
                </Switch>
              </TabsContent>
            )}
          </For>
        </Tabs>
      </div>
    </div>
  );
}

/**
 * Connect's card, the way forward while no provider runs turns: a plug tile, `title` over "Sign in
 * or add an API key to start." and Connect; where karstbox offers replays, the line ends ", or
 * watch a replay." and Replays (its label not below 640 px) comes before Connect. Replays brings the
 * Replays sub-tab forward, Connect a method's (the person's last, else the first), and either calls
 * `onOpen`, which shows Connect. `bottomEdge`: it stands on the screen's bottom edge; `padded`: it
 * sits in a place of its own height (the open card's or Studio's composer place), not the folded
 * row's.
 */
function ConnectCard(props: {
  readonly connection: Connection;
  readonly title: string;
  readonly titleEnd?: string;
  readonly bottomEdge: boolean;
  readonly padded?: boolean;
  /** The host's resting state (`FoldedCard`'s). */
  readonly rest?: ChatCardRest | undefined;
  readonly onOpen: () => void;
}): JSX.Element {
  const connection = untrack(() => props.connection);
  const replays = (): boolean => connection.subTabs().includes("replays");
  const open = (shown: "replays" | "method"): void => {
    const method = connection.subTabs().find((tab) => tab !== "replays");
    const next = shown === "replays" ? "replays" : connection.tab() === "replays" ? method : null;
    if (next !== null && next !== undefined) connection.choose(next);
    props.onOpen();
  };
  return (
    <FoldedCard
      bottomEdge={props.bottomEdge}
      padded={props.padded === true}
      rest={props.rest}
      icon="plug"
      title={props.title}
      titleEnd={props.titleEnd}
      line={
        replays()
          ? "Sign in or add an API key to start, or watch a replay."
          : "Sign in or add an API key to start."
      }
    >
      <Show when={replays()}>
        <Button
          type="button"
          variant="secondary"
          data-helm-action="open-replays"
          aria-label="Replays"
          onClick={() => open("replays")}
        >
          <HelmIcon name="circle-play" class="size-4" />
          <span class="max-sm:hidden">Replays</span>
        </Button>
      </Show>
      <Button type="button" data-helm-action="connect" onClick={() => open("method")}>
        <HelmIcon name="plug" class="size-4" />
        Connect
      </Button>
    </FoldedCard>
  );
}

/**
 * Connect's collapsed form (R7), in the collapsed dock while Connect is its home tab: Connect's
 * card titled "Connect a model" (`ConnectCard`).
 */
export function ConnectSummary(props: {
  readonly connection: Connection;
  readonly bottomEdge: boolean;
  readonly onOpen: () => void;
}): JSX.Element {
  return (
    <ConnectCard
      connection={props.connection}
      title="Connect a model"
      bottomEdge={props.bottomEdge}
      onOpen={props.onOpen}
    />
  );
}

/**
 * The composer's place while a login is required and no replay plays (R4, R5): Connect's card
 * titled "Connect a model to continue" (`ConnectCard`), in the folded row (`folded`) or a place of
 * its own height; `onConnect` shows Connect. `bottomEdge` and `rest` as `ChatCardComposer`'s.
 */
export function ConnectPointer(props: {
  readonly connection: Connection;
  readonly folded: boolean;
  readonly bottomEdge: boolean;
  readonly rest?: ChatCardRest | undefined;
  readonly onConnect: () => void;
}): JSX.Element {
  return (
    <ConnectCard
      connection={props.connection}
      title="Connect a model"
      titleEnd="to continue"
      bottomEdge={props.bottomEdge}
      padded={!props.folded}
      rest={props.rest}
      onOpen={props.onConnect}
    />
  );
}

/**
 * The composer's place (R4): while `pointer` (a login is required and no replay plays),
 * `ConnectPointer`; otherwise the composer (`children`) under the connected notice while it shows.
 */
export function ConnectComposerPlace(props: {
  readonly connection: Connection;
  readonly pointer: boolean;
  /** The connected notice, while it shows. */
  readonly notice: string | null;
  readonly onDismiss: () => void;
  readonly onConnect: () => void;
  readonly folded: boolean;
  readonly bottomEdge: boolean;
  /** The dock's resting state, for the pointer (`ConnectPointer`). */
  readonly rest?: ChatCardRest | undefined;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <Show
      when={props.pointer}
      fallback={
        <>
          <Show when={props.notice}>
            {(text) => <ConnectedNotice text={text()} onDismiss={props.onDismiss} />}
          </Show>
          {props.children}
        </>
      }
    >
      <ConnectPointer
        connection={props.connection}
        folded={props.folded}
        bottomEdge={props.bottomEdge}
        rest={props.rest}
        onConnect={props.onConnect}
      />
    </Show>
  );
}

/**
 * A card in the collapsed dock with its own fill and border over the folded row's height, inset
 * 8 px on every side (the hills above too): a tile with `icon` (not below 640 px, where the line
 * may wrap), `title` over `line`, then its buttons (`children`). On the screen's bottom edge
 * (`bottomEdge`) the card runs down to it: no bottom inset, corners or border, its bottom padding
 * holding the safe area, as the composer's card does.
 *
 * Padded, it takes the host's rest (`rest`, `createCardRest`) as the composer's card does: while
 * the rest applies it keeps one row at every width (the title and the line one line each, the line
 * as far below the title as the card's top padding), and resting it shows its title without its
 * last words (`titleEnd`) and its primary button (`data-helm-action="connect"`) raised beside it;
 * the tile and the other buttons (Replays) hide until it rises, so the title fits at 380 px.
 * Nothing in it needs the person below that.
 */
function FoldedCard(props: {
  readonly bottomEdge: boolean;
  /** In a place of its own height, not the folded row's: the card pads its own top and bottom. */
  readonly padded?: boolean;
  /** The host's resting state, read at mount; it applies only `padded`. */
  readonly rest?: ChatCardRest | undefined;
  readonly icon: HelmIconName;
  readonly title: string;
  /** The title's last words, which a resting card leaves out to keep its one row. */
  readonly titleEnd?: string | undefined;
  readonly line?: string;
  readonly children: JSX.Element;
}): JSX.Element {
  const rest = untrack(() => props.rest);
  const restState = createMemo((): ChatCardRestState =>
    rest === undefined || props.padded !== true ? "off" : rest.state(),
  );
  const rests = (): boolean => restState() !== "off";
  const [card, setCard] = createSignal<HTMLElement | undefined>(undefined, { ownedWrite: true });
  let title: HTMLElement | undefined;
  let line: HTMLElement | undefined;
  let buttons: HTMLElement | undefined;
  const resting =
    rest === undefined
      ? undefined
      : createCardRest({
          state: restState,
          box: rest.box,
          report: rest.report,
          anchor: card,
          field: (element) => element,
          first: () => title,
          below: () => line,
          action: () => buttons,
          mayRest: () => true,
        });
  return (
    <div
      data-helm-login-required=""
      class={
        props.bottomEdge
          ? "flex min-w-0 flex-1 self-stretch px-2 pt-2"
          : "flex min-w-0 flex-1 self-stretch px-2 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]"
      }
    >
      <div
        ref={(element: HTMLElement) => {
          if (rest !== undefined) setCard(element);
        }}
        class={
          props.bottomEdge
            ? props.padded === true
              ? rests()
                ? "@container relative flex min-w-0 flex-1 flex-nowrap items-center gap-3 rounded-t-[20px] border border-b-0 border-border bg-card px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 text-card-foreground"
                : "@container flex min-w-0 flex-1 flex-wrap items-center gap-3 rounded-t-[20px] border border-b-0 border-border bg-card px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 text-card-foreground"
              : "flex min-w-0 flex-1 items-center gap-3 rounded-t-[20px] border border-b-0 border-border bg-card px-4 pb-[calc(0.5rem+env(safe-area-inset-bottom))] pt-2 text-card-foreground"
            : props.padded === true
              ? rests()
                ? "@container relative flex min-w-0 flex-1 flex-nowrap items-center gap-3 rounded-[20px] border border-border bg-card px-4 py-3 text-card-foreground"
                : "@container flex min-w-0 flex-1 flex-wrap items-center gap-3 rounded-[20px] border border-border bg-card px-4 py-3 text-card-foreground"
              : "flex min-w-0 flex-1 items-center gap-3 rounded-[20px] border border-border bg-card px-4 text-card-foreground"
        }
      >
        <span
          class={
            restState() === "resting"
              ? "hidden"
              : "flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground max-sm:hidden"
          }
        >
          <HelmIcon name={props.icon} class="size-5" />
        </span>
        <div class="min-w-0 flex-1">
          <p
            ref={(element: HTMLElement) => {
              title = element;
            }}
            class={
              props.padded === true && !rests()
                ? "text-base leading-6 font-medium"
                : "truncate text-base leading-6 font-medium"
            }
          >
            {props.title}
            <Show when={props.titleEnd}>
              {(end) => (
                <span class={restState() === "resting" ? "hidden" : undefined}> {end()}</span>
              )}
            </Show>
          </p>
          <Show when={props.line}>
            {(text) => (
              <p
                ref={(element: HTMLElement) => {
                  line = element;
                }}
                class={
                  rests()
                    ? "mt-3 truncate text-sm leading-5 text-muted-foreground"
                    : "line-clamp-2 text-sm leading-5 text-muted-foreground"
                }
              >
                {text()}
              </p>
            )}
          </Show>
        </div>
        {/* Padded and under 512 px wide (Studio's panel), the buttons take a row of their own. */}
        <div
          ref={(element: HTMLElement) => {
            buttons = element;
          }}
          data-chat-card-rest-action=""
          style={resting?.actionStyle()}
          class={
            restState() === "resting"
              ? [
                  "flex shrink-0 items-center gap-2 [&>:not([data-helm-action=connect])]:hidden",
                  resting?.actionClass() ?? "",
                ]
              : rests()
                ? ["flex shrink-0 items-center gap-2", resting?.actionClass() ?? ""]
                : props.padded === true
                  ? "flex shrink-0 items-center gap-2 @max-lg:basis-full @max-lg:[&>*]:flex-1"
                  : "flex shrink-0 items-center gap-2"
          }
        >
          {props.children}
        </div>
      </div>
    </div>
  );
}

/** Above the composer after the setup's sign-in, until the first send, Dismiss or a sign-out. */
function ConnectedNotice(props: {
  readonly text: string;
  readonly onDismiss: () => void;
}): JSX.Element {
  return (
    <div class="bg-sidebar px-3 pt-2">
      <Callout
        variant="success"
        role="status"
        data-helm-connected=""
        class="flex items-center gap-2 text-sm"
      >
        <HelmIcon name="check" class="size-4 shrink-0" />
        <span class="min-w-0 flex-1">{props.text}</span>
        <IconButton
          variant="unstyled"
          label="Dismiss"
          tooltipMarks={HELM_OVERLAY_MARKS}
          class="size-6 shrink-0 rounded-md text-muted-foreground hover:text-foreground"
          onClick={() => props.onDismiss()}
        >
          <HelmIcon name="x" class="size-4" />
        </IconButton>
      </Callout>
    </div>
  );
}
