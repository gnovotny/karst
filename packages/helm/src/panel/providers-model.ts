// The Providers tab's settings saves as data (`providers-panel.tsx` renders them); every control
// saves on change. The provider lists are data too: the AI tab's order (`sortedProviders`), Quick
// settings' Providers (`dockProviders`), the setup's methods (`connectTabs`), the dock Connect
// tab's sub-tabs (`connectSubTabs`, `connectSubTab`) and their lists (`connectProviders`,
// `connect-provider.tsx`), and so are the sign-in a failed turn starts (`dockSignInMethod`) and the
// interrupted sign-in's mark (`interruptedLogin`). The agent model
// row lists `signedInAgentModels` (`@karst/chat/held-model`): choosing a model saves it at its
// starting level (`startingThinkingLevel`), choosing a level saves
// the current default model at that level, and a project Pi setting that overrides the default locks
// both. A classifier pick or a checkbox sends `save-classifier` with only that change
// from the saved settings; the routing choice sends `save-route` (`agent` clears it).
//
// Example: the default is `openai-codex/gpt-5.1-codex` at `medium`. Picking GPT-5.1 Codex Mini,
// which offers `low` and `medium`, saves it at `medium`; picking Kimi K2, which offers only `off`,
// saves it at `off`.

import { KARST_PROVIDER_ID } from "@karst/chat/karst-provider";
import { startingThinkingLevel, type ModelRow } from "@karst/chat/held-model";
import type {
  SettingsLoginEventV2,
  SettingsLoginOptionV2,
  SettingsRouteV1,
  SettingsSnapshotV1,
} from "@karst/chat/settings-protocol";

type SettingsProvider = SettingsSnapshotV1["providers"][number];

/** The providers the AI tab always lists, first and in this order; Quick settings lists them too. */
export const PREFERRED_PROVIDERS: readonly string[] = [
  "anthropic",
  "openai-codex",
  "openai",
  "openrouter",
  "vercel-ai-gateway",
  "typesafe",
];

export function providerLabel(provider: { id: string; label: string }): string {
  return (
    (
      {
        anthropic: "Anthropic",
        openai: "OpenAI",
        "openai-codex": "OpenAI Codex",
        openrouter: "OpenRouter",
        "vercel-ai-gateway": "Vercel AI",
        typesafe: "TypeSafe",
      } as Record<string, string>
    )[provider.id] ?? provider.label
  );
}

/** The preferred providers in their order, then the rest by label. */
export function sortedProviders(providers: readonly SettingsProvider[]): SettingsProvider[] {
  const rank = (id: string) => {
    const index = PREFERRED_PROVIDERS.indexOf(id);
    return index < 0 ? PREFERRED_PROVIDERS.length : index;
  };
  return [...providers].sort(
    (a, b) => rank(a.id) - rank(b.id) || providerLabel(a).localeCompare(providerLabel(b)),
  );
}

/**
 * Whether a generic provider list (the AI tab's and Quick settings' Providers, the setup's Sign in
 * and API key tabs, Add provider) shows `provider`: every one but `karst`. A Karst key is added
 * only in the Karst keys block (`add-karst-key`), which checks its workspace and keeps the list;
 * Pi's generic key login would skip both, and the service refuses it (`karst-key-login`).
 */
export function genericProvider(provider: { readonly id: string }): boolean {
  return provider.id !== KARST_PROVIDER_ID;
}

/** A provider the agent can use: signed in, or set up by an environment variable. */
export function providerSignedIn(provider: SettingsProvider): boolean {
  return provider.credential === "saved" || provider.credential === "ambient";
}

/** One entry of Quick settings' Providers. */
export type DockProviderEntry =
  | { readonly kind: "provider"; readonly provider: SettingsProvider }
  | { readonly kind: "add"; readonly providers: readonly SettingsProvider[] };

/**
 * Quick settings' Providers (T23): the signed-in providers, then the preferred ones not signed in,
 * those added from Add provider (`added`), each in the AI tab's order, then Add provider with the
 * rest while any is left. `signingIn`, the provider whose sign-in shows its steps, is listed with
 * the preferred ones, so its row is where they show.
 */
export function dockProviders(
  snapshot: SettingsSnapshotV1,
  signingIn: string | null = null,
  added: readonly string[] = [],
): DockProviderEntry[] {
  const sorted = sortedProviders(snapshot.providers.filter(genericProvider));
  const shown = (provider: SettingsProvider): boolean =>
    PREFERRED_PROVIDERS.includes(provider.id) ||
    provider.id === signingIn ||
    added.includes(provider.id);
  const rest = sorted.filter((provider) => !providerSignedIn(provider) && !shown(provider));
  const entries = [
    ...sorted.filter(providerSignedIn),
    ...sorted.filter((provider) => !providerSignedIn(provider) && shown(provider)),
  ].map((provider): DockProviderEntry => ({ kind: "provider", provider }));
  return rest.length === 0 ? entries : [...entries, { kind: "add", providers: rest }];
}

/** How the setup connects a provider: its Sign in sub-tab (OAuth) or its API key sub-tab. */
export type ConnectMethod = "oauth" | "api-key";
/** A setup tab: a method's, or Karst's, which is Helm's own and no login method of the service. */
export type ConnectTab = ConnectMethod | "karst";

/**
 * The setup's Karst tab shows outside karstbox too. It becomes karstbox-only later: then this
 * goes, and the tab shows only where the setup runs in karstbox.
 */
export const KARST_TAB_OUTSIDE_KARSTBOX = true;

/** The setup's tabs in order: Sign in, API key, then Karst in karstbox or while `outside` holds. */
export function connectTabs(
  karstbox: boolean,
  outside: boolean = KARST_TAB_OUTSIDE_KARSTBOX,
): readonly ConnectTab[] {
  return karstbox || outside ? ["oauth", "api-key", "karst"] : ["oauth", "api-key"];
}

/** The tab a choice of `next` shows: one of `tabs` other than `current`; else null, no change. */
export function connectTabChoice<Tab extends string>(
  tabs: readonly Tab[],
  current: Tab,
  next: string,
): Tab | null {
  const tab = tabs.find((candidate) => candidate === next);
  return tab === undefined || tab === current ? null : tab;
}

/** A sub-tab of the dock's Connect tab: karstbox's replays, or a setup tab. */
export type ConnectSubTab = "replays" | ConnectTab;

/** Connect's sub-tabs in order: Replays while `replays` (karstbox offers some), then `tabs`. */
export function connectSubTabs(
  tabs: readonly ConnectTab[],
  replays: boolean,
): readonly ConnectSubTab[] {
  return replays ? ["replays", ...tabs] : tabs;
}

/**
 * The sub-tab in front: the person's `chosen` one while listed; else the first, Replays while
 * offered. Before a choice, replays offered after the load therefore bring Replays forward; a chosen
 * Replays whose replays are gone falls back to Sign in.
 */
export function connectSubTab(
  tabs: readonly ConnectSubTab[],
  chosen: ConnectSubTab | null,
): ConnectSubTab {
  return chosen !== null && tabs.includes(chosen) ? chosen : (tabs[0] ?? "oauth");
}

/**
 * The providers each setup tab lists first, in this order, whatever they serve: TypeSafe's key
 * serves only the classifier, so saving it leaves the login required. The split is by method, not
 * payment: OpenRouter's OAuth fetches a key but signs in, so it heads Sign in.
 */
export const CONNECT_PROVIDERS: Readonly<Record<ConnectMethod, readonly string[]>> = {
  oauth: ["openrouter", "anthropic", "openai-codex", "github-copilot", "xai"],
  "api-key": ["anthropic", "openai", "openrouter", "vercel-ai-gateway", "typesafe"],
};

/**
 * One setup tab's providers: those that offer `method`, each narrowed to that method, so its row
 * shows only that button; beyond the tab's preferred ones, only those serving the agent.
 * `listed` holds the tab's preferred ones in order, then
 * those added from Add provider (`added`, in the order added), then `signingIn` (the provider whose
 * sign-in or warning shows); `rest` holds the others, in the AI tab's order, for Add provider.
 */
export function connectProviders(
  snapshot: SettingsSnapshotV1,
  method: ConnectMethod,
  signingIn: string | null = null,
  added: readonly string[] = [],
): { readonly listed: SettingsProvider[]; readonly rest: SettingsProvider[] } {
  const preferred = CONNECT_PROVIDERS[method];
  const joined = [...preferred, ...added, ...(signingIn === null ? [] : [signingIn])];
  const offered = sortedProviders(snapshot.providers.filter(genericProvider))
    .filter(
      (provider) =>
        provider.methods.includes(method) &&
        (preferred.includes(provider.id) || provider.kinds.includes("agent")),
    )
    .map((provider): SettingsProvider => ({ ...provider, methods: [method] }));
  const rank = (provider: SettingsProvider): number => joined.indexOf(provider.id);
  return {
    listed: offered.filter((provider) => rank(provider) >= 0).sort((a, b) => rank(a) - rank(b)),
    rest: offered.filter((provider) => rank(provider) < 0),
  };
}

/**
 * The line above the composer after the setup's sign-in saved `provider`: "Connected to
 * OpenRouter. New chats use Kimi K2." Null until the snapshot shows `provider` signed in, so a
 * snapshot read before the sign-in ended names no stale model. It names the launch model only
 * while that model's provider is signed in, since no other runs a turn.
 */
export function connectedNotice(snapshot: SettingsSnapshotV1, provider: string): string | null {
  const signedIn = (id: string) =>
    snapshot.providers.find((candidate) => candidate.id === id && providerSignedIn(candidate));
  const connected = signedIn(provider);
  if (connected === undefined) return null;
  const text = `Connected to ${providerLabel(connected)}.`;
  const model = launchModel(snapshot);
  return model === null || signedIn(model.provider) === undefined
    ? text
    : `${text} New chats use ${modelName(snapshot, model)}.`;
}

/** Helm's names for Pi's sign-in methods; another id keeps Pi's label. */
const LOGIN_METHOD_LABELS: Readonly<Record<string, string>> = {
  device_code: "Enter a code on another device",
  copy_code: "Paste a code",
  browser: "Sign in in this browser",
};
/** Where a method sorts: a code method first, then any other, then the browser. */
const loginMethodRank = (id: string): number =>
  id === "device_code" || id === "copy_code" ? 0 : id === "browser" ? 2 : 1;

/**
 * A "Sign-in method" select's choices, as Helm names and orders them: `device_code` and
 * `copy_code` first (the first is chosen at the start), `browser` last, others between in Pi's
 * order. Each keeps Pi's id, which answers the prompt.
 */
export function loginMethodOptions(
  options: readonly SettingsLoginOptionV2[],
): SettingsLoginOptionV2[] {
  return options
    .map((option, index) => ({ option, index }))
    .sort(
      (a, b) => loginMethodRank(a.option.id) - loginMethodRank(b.option.id) || a.index - b.index,
    )
    .map(({ option }) => ({
      id: option.id,
      label: LOGIN_METHOD_LABELS[option.id] ?? option.label,
    }));
}

/**
 * Whether a login event opens its sign-in page by itself: the attempt's first link without a device
 * code, in an OAuth sign-in, while the page holds the user's activation (a click or key press moments
 * ago; a popup blocker refuses `window.open` without one). Otherwise Open sign-in page is the way.
 */
export function signInPageOpens(
  event: SettingsLoginEventV2,
  loginType: "oauth" | "api-key",
  opened: boolean,
  activation: boolean,
): boolean {
  return (
    event.kind === "notify" &&
    event.url !== undefined &&
    event.code === undefined &&
    loginType === "oauth" &&
    !opened &&
    activation
  );
}

/**
 * Subscription sign-ins (a provider's OAuth that signs in a paid plan, not one that fetches an API
 * key, as OpenRouter's does): the plan and the company whose terms govern it. Their sign-in asks
 * first (the subscription warning) and their button reads Use subscription.
 */
export const SUBSCRIPTIONS: Readonly<Record<string, { plan: string; company: string }>> = {
  anthropic: { plan: "Claude Pro/Max", company: "Anthropic" },
  openai: { plan: "ChatGPT", company: "OpenAI" },
  "openai-codex": { plan: "ChatGPT Plus/Pro", company: "OpenAI" },
  "github-copilot": { plan: "GitHub Copilot", company: "GitHub" },
  "kimi-coding": { plan: "Kimi Code", company: "Moonshot AI" },
  meta: { plan: "Muse", company: "Meta" },
  xai: { plan: "SuperGrok or X Premium", company: "xAI" },
};

/**
 * The OAuth sign-ins whose Pi login asks for a method first (a select prompt): Claude Pro/Max and
 * OpenAI Codex. In karstbox the service answers Anthropic's itself (`loginChoices` of
 * `karstboxProviderPolicy`, `@karst/project-service`), so it asks there only for Codex.
 */
const METHOD_SELECTS: ReadonlySet<string> = new Set(["anthropic", "openai-codex"]);

/**
 * What a provider's sign-in card shows (`signInPhase`): the subscription warning; a start before
 * the attempt's first event; a prompt: the method select, a code pasted after the sign-in page
 * (`paste`), in karstbox a loopback page's address (`address`), a prompt with no page (`prompt`,
 * Copilot's Enterprise domain) or an API key (`key`); a device code; a sign-in page that finishes
 * by itself (`link`); the wait once the page opened or the answer went (`waiting`); a key being
 * saved; a refused key; a failed sign-in.
 */
export type SignInPhase =
  | "warning"
  | "starting"
  | "method"
  | "paste"
  | "address"
  | "prompt"
  | "key"
  | "device"
  | "link"
  | "waiting"
  | "saving"
  | "refused"
  | "failed";

/** One provider's sign-in state, as `signInPhase` reads it. */
export interface SignInPhaseInput {
  /** Its subscription warning shows. */
  readonly confirming: boolean;
  /** A sign-in failure the controller holds for it (`loginError`): it did not start or broke off. */
  readonly failed: boolean;
  readonly method: "oauth" | "api-key";
  /** The attempt's latest event. */
  readonly event: SettingsLoginEventV2 | null;
  /** The attempt's last sign-in page or device code. */
  readonly link: { readonly url?: string; readonly code?: string } | null;
  /** Its attempt is starting or running. */
  readonly running: boolean;
  /** An answer went since the last sign-in page or code. */
  readonly answered: boolean;
  /** The last sign-in page opened, by itself or by Open sign-in page. */
  readonly opened: boolean;
  /** In karstbox, the sign-in ends on a loopback page that does not load (`loopbackCallback`). */
  readonly loopback: boolean;
}

/**
 * The phase of a provider's sign-in card; null when no card shows (no sign-in, or one that ended
 * saved or cancelled, which its row says). A failed API key is `refused`: its field shows again.
 */
export function signInPhase(input: SignInPhaseInput): SignInPhase | null {
  if (input.confirming) return "warning";
  if (input.failed) return "failed";
  const event = input.event;
  if (event?.kind === "done") {
    if (event.outcome === "failed") return input.method === "api-key" ? "refused" : "failed";
    return event.outcome === "unknown" ? "failed" : null;
  }
  if (event?.kind === "prompt") {
    if (event.promptType === "select") return "method";
    if (event.promptType === "secret") return "key";
    if (input.link?.url === undefined) return "prompt";
    return input.loopback ? "address" : "paste";
  }
  if (!input.running) return null;
  if (input.method === "api-key") return input.answered ? "saving" : "starting";
  if (input.link?.code !== undefined) return "device";
  if (input.link?.url !== undefined) return input.opened || input.answered ? "waiting" : "link";
  return "starting";
}

/** A sign-in card's step: its place in the flow and what it says. */
export interface SignInStep {
  /** From 0. */
  readonly index: number;
  /** One step shows no progress. */
  readonly count: number;
  readonly title: string;
  readonly line?: string;
}

/**
 * The step a sign-in card shows. An API key is one step. An OAuth sign-in counts the subscription
 * warning, then the method select where Pi asks one (`METHOD_SELECTS`, or `askedMethod`, a select
 * this attempt asked), then the sign-in: Claude Pro/Max is 3 steps, xAI 2, OpenRouter 1. A start
 * waits on the method step while one is still to come. A failure says the sign-in did not finish
 * (the key was not saved), or with `unknown` that it may have.
 */
export function signInStep(input: {
  readonly provider: { readonly id: string; readonly label: string };
  readonly method: "oauth" | "api-key";
  readonly phase: SignInPhase;
  /** A `failed` phase's outcome is unknown: the service's `unknown`, or lost events or answer. */
  readonly unknown?: boolean;
  readonly karstbox: boolean;
  readonly askedMethod: boolean;
}): SignInStep {
  const label = providerLabel(input.provider);
  const company = SUBSCRIPTIONS[input.provider.id]?.company ?? label;
  const text = signInText(input.phase, input.method, input.unknown === true, label, company);
  if (input.method === "api-key") return { index: 0, count: 1, ...text };
  const terms = SUBSCRIPTIONS[input.provider.id] === undefined ? 0 : 1;
  const expected =
    METHOD_SELECTS.has(input.provider.id) && !(input.karstbox && input.provider.id === "anthropic");
  const method = input.askedMethod || expected ? 1 : 0;
  const index =
    input.phase === "warning"
      ? 0
      : input.phase === "method" ||
          (input.phase === "starting" && method === 1 && !input.askedMethod)
        ? terms
        : terms + method;
  return { index, count: terms + method + 1, ...text };
}

function signInText(
  phase: SignInPhase,
  method: "oauth" | "api-key",
  unknown: boolean,
  label: string,
  company: string,
): { title: string; line?: string } {
  switch (phase) {
    case "warning":
      return { title: "Before you continue" };
    case "method":
      return { title: "Choose how to sign in" };
    case "paste":
      return {
        title: `Sign in to ${label}`,
        line: "Open the sign-in page, sign in, then paste the code it shows.",
      };
    case "address":
      return {
        title: `Sign in to ${label}`,
        line: "Open the sign-in page and sign in, then paste the address of the page it ends on.",
      };
    case "link":
      return {
        title: `Sign in to ${label}`,
        line: `Sign in on ${label}'s page. This finishes by itself once you have.`,
      };
    case "device":
      return {
        title: "Enter the code",
        line: `Open ${company}'s page on any device and enter this code.`,
      };
    case "waiting":
      return {
        title: "Finishing sign-in",
        line: `Finish on ${company}'s page. This updates by itself.`,
      };
    case "failed":
      if (method === "api-key")
        return { title: unknown ? "The key may have been saved" : "The key was not saved" };
      return { title: unknown ? "Sign-in may have finished" : "Sign-in did not finish" };
    case "key":
    case "saving":
    case "refused":
      return { title: "Add an API key", line: `Paste a key from ${label}.` };
    case "starting":
    case "prompt":
      return method === "api-key"
        ? { title: "Add an API key", line: `Paste a key from ${label}.` }
        : { title: `Sign in to ${label}` };
  }
}

/**
 * Whether `provider` runs turns now: signed in with a model, the service's rule for a login no
 * longer required (`providerLoginRequired`).
 */
export function providerRunsTurns(snapshot: SettingsSnapshotV1, provider: string): boolean {
  return (
    snapshot.providers.some((entry) => entry.id === provider && providerSignedIn(entry)) &&
    snapshot.models.some((model) => model.provider === provider)
  );
}

/**
 * The method a failed turn's Sign in starts for `provider` (T5): its one method; null when it
 * offers two (an API key and a subscription), so the person picks in its row, or none.
 */
export function dockSignInMethod(provider: SettingsProvider): "oauth" | "api-key" | null {
  return provider.methods.length === 1 ? provider.methods[0]! : null;
}

/**
 * Follows other mounts' settings reads (`SETTINGS_CHANGED_EVENT`): `changed` re-reads at once while
 * this mount runs nothing, else marks the snapshot stale. `start` (a read, or a command, which ends
 * in a read of its own) returns its end; a read that starts covers the changes before it, and the
 * last end re-reads once when a change came since.
 */
export function followSettingsReads(reread: () => void): {
  readonly changed: () => void;
  readonly start: (read: boolean) => () => void;
} {
  let running = 0;
  let stale = false;
  return {
    changed() {
      if (running > 0) stale = true;
      else reread();
    },
    start(read) {
      running += 1;
      if (read) stale = false;
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        running -= 1;
        if (running > 0 || !stale) return;
        stale = false;
        reread();
      };
    },
  };
}

/** Where a sign-in began: Studio's AI tab, the dock's Quick settings, or the dock's Connect tab. */
export type SignInPlace = "studio" | "dock" | "setup";
const INTERRUPTED_KEY = "karst.helm.settings.login-interrupted.v3";
type MarkStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const tabStorage = (): MarkStorage => sessionStorage;

/**
 * Whether a page reload cancelled a sign-in that began in `place` (`markLoginInterrupted`). Only
 * that place reads the mark, and reading clears it; the other place leaves it.
 */
export function interruptedLogin(place: SignInPlace, storage = tabStorage): boolean {
  try {
    const store = storage();
    if (store.getItem(INTERRUPTED_KEY) !== place) return false;
    store.removeItem(INTERRUPTED_KEY);
    return true;
  } catch {
    return false;
  }
}

/** Marks, for the next load, that this reload cancelled a sign-in that began in `place`. */
export function markLoginInterrupted(place: SignInPlace, storage = tabStorage): void {
  try {
    storage().setItem(INTERRUPTED_KEY, place);
  } catch {
    /* the status read remains available */
  }
}

/** A model at a thinking level. */
export interface ModelChoice {
  readonly provider: string;
  readonly id: string;
  readonly thinking: string;
}

/** The launch selection (`provider/id` at its reasoning); null when it names no provider. */
export function launchModel(snapshot: SettingsSnapshotV1): ModelChoice | null {
  const { model, reasoning } = snapshot.launchSelection;
  const slash = model.indexOf("/");
  return slash <= 0
    ? null
    : { provider: model.slice(0, slash), id: model.slice(slash + 1), thinking: reasoning };
}

/** The catalogue's name for a model, else its id. */
export function modelName(
  snapshot: SettingsSnapshotV1,
  model: { readonly provider: string; readonly id: string },
): string {
  return (
    snapshot.models.find((row) => row.provider === model.provider && row.id === model.id)?.name ??
    model.id
  );
}

/** Whether a project Pi setting overrides the shared default model or its thinking level. */
export function defaultModelLocked(snapshot: SettingsSnapshotV1): boolean {
  return snapshot.overrides.defaultModel || snapshot.overrides.thinking;
}

/** The thinking levels the current default model offers. */
export function defaultModelLevels(snapshot: SettingsSnapshotV1): readonly string[] {
  const current = launchModel(snapshot);
  return current === null
    ? []
    : (snapshot.models.find(
        (model) => model.provider === current.provider && model.id === current.id,
      )?.thinkingLevels ?? []);
}

/**
 * The `save-defaults` body a pick sends: a chosen model at its starting level, or the current
 * default model at a chosen level. Null while a project Pi setting overrides the default, and for
 * a level with no current default model.
 */
export function defaultModelSave(
  snapshot: SettingsSnapshotV1,
  pick: { readonly model: ModelRow } | { readonly level: string },
) {
  const current = launchModel(snapshot);
  if (defaultModelLocked(snapshot)) return null;
  if ("model" in pick)
    return {
      op: "save-defaults",
      provider: pick.model.provider,
      modelId: pick.model.id,
      thinkingLevel: startingThinkingLevel(pick.model.thinkingLevels ?? [], current?.thinking),
    } as const;
  if (current === null) return null;
  return {
    op: "save-defaults",
    provider: current.provider,
    modelId: current.id,
    thinkingLevel: pick.level,
  } as const;
}

/**
 * The `save-route` body for a routing choice: `agent`, the default, clears the project route;
 * another route is saved. Null when the choice is already the route in effect.
 */
export function routeSave(route: SettingsSnapshotV1["route"], choice: SettingsRouteV1) {
  if (choice === (route.requested ?? "agent")) return null;
  return { op: "save-route", route: choice === "agent" ? null : choice } as const;
}
