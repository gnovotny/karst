// Provider sign-in, shared by the AI tab (`providers-panel.tsx`), the dock's Quick settings
// (`quick-settings-panel.tsx`) and the dock's Connect tab (`connect-provider.tsx`), so one module
// runs a sign-in. `createSignInController` holds the
// settings snapshot, its saves and the sign-in, since a save and a sign-in start share one busy
// state: a control shows `loading` while its command runs, and the others wait. `ProviderList` is a
// list of providers, each a `ProviderRow` (its name and kind badges over its status, Sign in, Add
// API key or Use subscription, or Sign out), split around the provider whose sign-in runs, which is
// a raised `SignInCard`: its name, the step and its progress (`signInStep`), the step's body
// (`signInPhase`), and a footer band with the status at its start and Cancel and the step's button
// at its end.
//
// A sign-in is Pi's login: `start-login`, then events (`nextLogin`) until `done`. A `notify` event
// carries the sign-in page or a device code; a `prompt` asks for a pasted answer (a key, a code, the
// redirect URL). A subscription sign-in shows a warning first. The attempt's first link opens
// itself while the user's click still counts (`signInPageOpens`), else Open sign-in page does. In the single-origin karstbox the
// OAuth return page answers the prompt itself (`oauth-return.ts`); a sign-in returning to loopback
// asks for the address of the page that did not load. A page reload cancels a running sign-in and
// says so after the load, in the place it began (`interruptedLogin`, `providers-model.ts`).
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import {
  Button,
  Callout,
  Select,
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  Spinner,
  TextField,
  TextFieldDescription,
  TextFieldErrorMessage,
  TextFieldInput,
  TextFieldLabel,
} from "@karst/catalog";
import {
  children,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  onCleanup,
  Show,
  Switch,
} from "solid-js";

import { SettingsRefusedError, type SettingsChannel } from "@karst/chat/settings-channel";
import { SETTINGS_CHANGED_EVENT } from "@karst/chat/settings-events";
import type {
  SettingsClassifierProviderV1,
  SettingsCommandV1,
  SettingsLoginEventV2,
  SettingsLoginOptionV2,
  SettingsRouteV1,
  SettingsSnapshotV1,
} from "@karst/chat/settings-protocol";
import { codedText } from "@karst/chat/transcript";
import { reachableKarstboxPageOrigin } from "@karst/client-runtime/karstbox-bridge";
import { HelmIcon } from "./helm-icons";
import { readKarstboxFlag } from "./karstbox-flag";
import {
  loopbackCallback,
  loopbackReturn,
  OAUTH_RETURN_CHANNEL,
  pastedReturn,
  returnedUrl,
  openRouterSignInUrl,
  type OAuthReturnMessage,
} from "./oauth-return";
import {
  followSettingsReads,
  loginMethodOptions,
  providerLabel,
  signInPageOpens,
  signInPhase,
  signInStep,
  SUBSCRIPTIONS,
  type SignInPhase,
} from "./providers-model";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { CardRow, hasContent, RowCard, RowCardFooter } from "./settings-layout";

type SettingsProvider = SettingsSnapshotV1["providers"][number];

/** How long a command runs before the other controls show they wait. */
const WAIT_SHOWN_MS = 300;
function id(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `settings-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  );
}
/** The answer field's hint: what to paste. */
function answerPlaceholder(type: string, callback: URL | null): string | undefined {
  if (callback !== null) return `${callback.origin}${callback.pathname}?code=…`;
  if (type === "manual-code") return "Paste the code";
  return undefined;
}
const KIND_LABELS = { agent: "Agent", classifier: "Classifier" } as const;
function credentialText(credential: SettingsProvider["credential"]): string {
  return credential === "saved"
    ? "Signed in"
    : credential === "ambient"
      ? "Uses environment variable"
      : credential === "unknown"
        ? "Sign-in status unknown"
        : "Not set up";
}
/**
 * What a provider serves, as small secondary badges ("Agent", "Classifier") after its name: no
 * taller than the name's line, so a row keeps its compact height.
 */
export function ProviderKindBadges(props: { readonly provider: SettingsProvider }): JSX.Element {
  return (
    <For each={props.provider.kinds}>
      {(kind) => (
        // A span, not the catalog Badge's div: it sits in a button (Add provider) and a span.
        <span class="inline-flex h-[18px] shrink-0 items-center whitespace-nowrap rounded-md bg-secondary px-1.5 text-[11px] font-medium text-secondary-foreground">
          {KIND_LABELS[kind]}
        </span>
      )}
    </For>
  );
}
/**
 * Providers whose API key and requests the browser runtime sends over the network relay (their
 * hosts admit no browser origin: `GUEST_RELAY_HOSTS`, `@karst/browser-runtime`). Their key field
 * says so there.
 */
const RELAYED_KEYS: ReadonlySet<string> = new Set([
  "typesafe",
  "vercel-ai-gateway",
  "opencode",
  "cloudflare-workers-ai",
]);
/** A provider row's status words, e.g. "Signed in", or "Not set up. Set it up in Pi." */
function providerStatus(provider: SettingsProvider): string {
  const status = credentialText(provider.credential);
  return provider.methods.length === 0 && provider.credential !== "saved"
    ? `${status}. Set it up in Pi.`
    : status;
}

/** Copies `text`; a refused clipboard write leaves the code on screen to copy by hand. */
function copyText(text: string): void {
  void navigator.clipboard?.writeText(text).catch(() => undefined);
}

function safeUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** `undefined`: local project. `pageOrigin: null`: karstbox without a usable page origin. */
export type SignInKarstbox = { readonly pageOrigin: string | null } | undefined;

/**
 * karstbox's page origin from a mount's option. The default is the shell's `<html data-karstbox>`
 * mark: absent for a local project, the origin the mark carries otherwise. `false` forces the local
 * panel; `{ pageOrigin: null }` is a karstbox without a usable page origin.
 */
export function resolveKarstbox(
  option: false | { readonly pageOrigin: string | null } | undefined,
): SignInKarstbox {
  if (option === false) return undefined;
  if (option !== undefined) return option;
  if (readKarstboxFlag(document)) return { pageOrigin: reachableKarstboxPageOrigin(document) };
  return undefined;
}

export type SettingsCommandInput =
  | { readonly op: "apply"; readonly conversationId: string }
  | {
      readonly op: "save-defaults";
      readonly provider: string;
      readonly modelId: string;
      readonly thinkingLevel?: string;
    }
  | { readonly op: "logout"; readonly provider: string }
  | { readonly op: "save-route"; readonly route: SettingsRouteV1 | null }
  | {
      readonly op: "save-classifier";
      readonly provider: SettingsClassifierProviderV1;
      readonly model: string;
      readonly helpers: boolean;
      readonly spellCheck: boolean;
      readonly nextSteps: boolean;
      readonly chatTitles: boolean;
    };

export interface SignInControllerOptions {
  readonly channel: SettingsChannel;
  readonly karstbox?: SignInKarstbox;
  /** A page reload cancelled a sign-in (`interruptedLogin`): the notice says so. */
  readonly interrupted?: boolean;
}

const INTERRUPTED_NOTICE =
  "A page reload cancelled the sign-in. Sign in again if it did not finish.";

/**
 * The settings snapshot, its saves and the provider sign-in of one mount. Call it in a component
 * body: its timers, return channel and running sign-in end with that owner.
 */
export function createSignInController(options: SignInControllerOptions) {
  const channel = options.channel;
  const karstbox = options.karstbox;
  const [snapshot, setSnapshot] = createSignal<SettingsSnapshotV1 | null>(null);
  // The conversation whose live child the snapshot's `running` describes; Apply names it.
  const [described, setDescribed] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  // `busy` once it has lasted WAIT_SHOWN_MS. A save usually settles sooner, and greying every control
  // for a few dozen milliseconds reads as a flicker; until then the controls look unchanged and a
  // second command is refused by `busy` alone (`command`, `startLogin`).
  const [waitShown, setWaitShown] = createSignal(false);
  let waitTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(busy, (running) => {
    clearTimeout(waitTimer);
    if (running) waitTimer = setTimeout(() => setWaitShown(true), WAIT_SHOWN_MS);
    else setWaitShown(false);
  });
  onCleanup(() => clearTimeout(waitTimer));
  // The button whose command `busy` runs: it shows `loading`, the others wait disabled.
  const [sentBy, setSentBy] = createSignal<string | null>(null);
  const sending = (action: string): boolean => waitShown() && sentBy() === action;
  const waits = (action: string): boolean => waitShown() && sentBy() !== action;
  const sendAs = (action: string, handler: () => void) => (): void => {
    setSentBy(action);
    handler();
  };
  // A settled action names no sender, so a later run that no button started shows no button loading.
  createEffect(busy, (running) => {
    if (!running) setSentBy(null);
  });
  // The command whose save runs: its control shows the value it sends until the read that follows.
  const [inFlight, setInFlight] = createSignal<SettingsCommandInput | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(
    options.interrupted === true ? INTERRUPTED_NOTICE : null,
  );
  const [login, setLogin] = createSignal<SettingsLoginEventV2 | null>(null);
  // Pi's paste logins (Claude Pro/Max, Codex browser, OpenRouter) send the sign-in link and at once
  // prompt for the pasted redirect URL. `login` holds only the latest event, so the attempt's last
  // link or device code is kept here and shown above that prompt.
  const [signIn, setSignIn] = createSignal<Extract<
    SettingsLoginEventV2,
    { kind: "notify" }
  > | null>(null);
  const [activeAttempt, setActiveAttempt] = createSignal<string | null>(null);
  // A paste the panel did not send to Pi, which would have failed the login.
  const [pasteError, setPasteError] = createSignal<string | null>(null);
  // The provider whose card shows the login steps, and whose row then shows its outcome.
  const [loginProvider, setLoginProvider] = createSignal<string | null>(null);
  // The running login's method: an API key and a browser sign-in take their own steps.
  const [loginType, setLoginType] = createSignal<"oauth" | "api-key">("oauth");
  // The subscription provider whose card shows the warning; its sign-in starts on Continue.
  const [confirming, setConfirming] = createSignal<string | null>(null);
  // `unknown`: the failure may have come after the sign-in finished or the key was saved.
  const [loginError, setLoginError] = createSignal<{
    readonly provider: string;
    readonly message: string;
    readonly unknown?: true;
  } | null>(null);
  // The attempt's progress as its card reads it (`signInPhase`, `signInStep`): its start in flight,
  // an answer sent since its last sign-in page or code, that page opened, a method select asked.
  const [starting, setStarting] = createSignal(false);
  const [answered, setAnswered] = createSignal(false);
  const [opened, setOpened] = createSignal(false);
  const [askedMethod, setAskedMethod] = createSignal(false);
  // A refused API key's next try: the key its fresh attempt's prompt is answered with.
  let retryKey: string | null = null;
  // The running prompt's field: a paste's input, or a select's trigger, which takes the focus.
  let secretInput: HTMLInputElement | HTMLButtonElement | undefined;
  // Without scrolling: the card scrolls itself into view, clear of the scroller's top fade.
  const focusAnswer = (): void => secretInput?.focus({ preventScroll: true });
  let loginAttempt: string | null = null;
  let loginAbort: AbortController | null = null;
  let loginStartAbort: AbortController | null = null;
  let disposed = false;
  // The single-origin karstbox serves the OAuth return page on this document's origin.
  const returnOrigin = karstbox?.pageOrigin === location.origin ? location.origin : null;
  // The attempt whose sign-in link names the return page; only its prompt takes a returned URL.
  let returningAttempt: string | null = null;
  // In karstbox a sign-in returning to loopback ends on a page that cannot load: the paste
  // step explains that and checks the paste is that page's address.
  const unreachableCallback = createMemo(() => {
    const url = karstbox === undefined ? undefined : signIn()?.url;
    return url === undefined ? null : loopbackCallback(url);
  });

  // While this mount announces its own read, so its follower (`followChanges`) does not read again.
  let announcing = false;
  const follower = followSettingsReads(() => {
    if (!disposed) void refresh(false);
  });
  /**
   * Reads the snapshot, which it returns (null when the read failed); `announce` (the default)
   * tells the page's pickers and panels after it.
   */
  const refresh = async (announce = true): Promise<SettingsSnapshotV1 | null> => {
    const end = follower.start(true);
    setLoading(true);
    setError(null);
    try {
      const conversationId = channel.conversation();
      const fresh = await channel.read(conversationId);
      if (disposed) return null;
      setSnapshot(fresh);
      setDescribed(conversationId);
      if (announce) {
        announcing = true;
        try {
          document.dispatchEvent(new CustomEvent(SETTINGS_CHANGED_EVENT));
        } finally {
          announcing = false;
        }
      }
      return fresh;
    } catch (cause) {
      if (!disposed)
        setError(
          cause instanceof SettingsRefusedError
            ? codedText(cause.diagnostic)
            : "Settings could not be loaded.",
        );
      return null;
    } finally {
      if (!disposed) setLoading(false);
      end();
    }
  };
  // The attempt whose sign-in page opened itself: at most once per attempt.
  let openedAttempt: string | null = null;
  // `quiet`: at disposal, which may not write the panel's state and has no reader of it left.
  const endLogin = (quiet: boolean): boolean => {
    const attemptId = loginAttempt;
    const starting = loginStartAbort !== null;
    loginStartAbort?.abort();
    loginStartAbort = null;
    loginAttempt = null;
    if (!quiet) setActiveAttempt(null);
    loginAbort?.abort();
    loginAbort = null;
    if (secretInput) secretInput.value = "";
    retryKey = null;
    if (!quiet) {
      setLogin(null);
      setSignIn(null);
      setPasteError(null);
      setLoginProvider(null);
      setLoginError(null);
      setStarting(false);
      setAnswered(false);
      setOpened(false);
      setAskedMethod(false);
    }
    if (attemptId !== null)
      void channel.command({ revision: 1, id: id(), op: "cancel-login", attemptId });
    return attemptId !== null || starting;
  };
  const cancelLogin = (): boolean => endLogin(false);
  onCleanup(() => {
    disposed = true;
    endLogin(true);
  });

  const command = async (input: SettingsCommandInput): Promise<SettingsCommandV1 | null> => {
    const current = snapshot();
    if (current === null || busy()) return null;
    const end = follower.start(false);
    setBusy(true);
    setInFlight(input);
    setError(null);
    setNotice(null);
    const request = {
      ...input,
      revision: 1,
      id: id(),
      expectedGeneration: current.generation,
    } as SettingsCommandV1;
    try {
      const result = await channel.command(request);
      if (disposed) return null;
      if (!result.ok) {
        await refresh();
        setError(
          result.status === "unknown"
            ? `The change may not have saved. Check the settings below before trying again. ${result.error?.message ?? ""}`
            : result.error
              ? codedText(result.error)
              : "The change was refused.",
        );
        return null;
      }
      // A save shows in its control (and a conversation to apply it to in the pending callout), so
      // only Apply, whose callout goes away, says what happened.
      if (input.op === "apply") setNotice("Applied.");
      await refresh();
      return request;
    } catch {
      if (!disposed) setError("The change may not have saved. Reload settings to check.");
      return null;
    } finally {
      if (!disposed) {
        setInFlight(null);
        setBusy(false);
      }
      end();
    }
  };

  const listen = async (attemptId: string): Promise<void> => {
    while (!disposed && loginAttempt === attemptId) {
      const abort = new AbortController();
      loginAbort = abort;
      try {
        let event = await channel.nextLogin(attemptId, abort.signal);
        if (disposed || loginAttempt !== attemptId) return;
        if (event.kind === "waiting") continue;
        if (event.kind === "notify" && event.url !== undefined) {
          const url = openRouterSignInUrl(event.url, returnOrigin);
          if (url !== null) {
            event = { ...event, url };
            if (returnOrigin !== null) returningAttempt = attemptId;
          }
        }
        let opens = false;
        if (
          signInPageOpens(
            event,
            loginType(),
            openedAttempt === attemptId,
            navigator.userActivation?.isActive === true,
          )
        ) {
          openedAttempt = attemptId;
          const url = safeUrl(event.kind === "notify" ? (event.url ?? "") : "");
          if (url !== null) {
            window.open(url, "_blank", "noopener,noreferrer");
            opens = true;
          }
        }
        if (event.kind === "notify" && (event.url !== undefined || event.code !== undefined)) {
          setSignIn(event);
          setAnswered(false);
          setOpened(opens);
        }
        // A refused key's next try answers its fresh prompt with the key at once.
        if (event.kind === "prompt" && event.promptType === "secret" && retryKey !== null) {
          const key = retryKey;
          retryKey = null;
          void submit(event, key);
          return;
        }
        if (event.kind === "prompt" && event.promptType === "select") setAskedMethod(true);
        setLogin(event);
        if (event.kind === "done") {
          loginAttempt = null;
          retryKey = null;
          setActiveAttempt(null);
          loginAbort = null;
          // A refused key's field shows again, under its error.
          if (event.outcome === "failed" && loginType() === "api-key") queueMicrotask(focusAnswer);
          await refresh();
          return;
        }
        if (event.kind === "prompt") {
          queueMicrotask(focusAnswer);
          return;
        }
      } catch {
        if (disposed || loginAttempt !== attemptId || abort.signal.aborted) return;
        const provider = loginProvider();
        cancelLogin();
        if (provider !== null)
          setLoginError({
            provider,
            message: "Sign-in status unknown. If this provider is not signed in, sign in again.",
            unknown: true,
          });
        await refresh();
        return;
      }
    }
  };
  // A start replaces this panel's pending login; the service also cancels one from another client.
  // `key`, a refused key's next try, answers the attempt's prompt itself.
  const beginLogin = async (
    provider: string,
    loginType: "oauth" | "api-key",
    key?: string,
  ): Promise<void> => {
    const current = snapshot();
    if (current === null || busy()) return;
    if (loginAttempt !== null) cancelLogin();
    const startAbort = new AbortController();
    loginStartAbort = startAbort;
    retryKey = key ?? null;
    setStarting(true);
    setAnswered(key !== undefined);
    setOpened(false);
    setAskedMethod(false);
    setBusy(true);
    setError(null);
    setNotice(null);
    setSignIn(null);
    setPasteError(null);
    setLogin(null);
    setLoginError(null);
    setConfirming(null);
    setLoginType(loginType);
    setLoginProvider(provider);
    try {
      const result = await channel.command(
        {
          revision: 1,
          id: id(),
          expectedGeneration: current.generation,
          op: "start-login",
          provider,
          loginType,
        },
        startAbort.signal,
      );
      if (disposed || loginStartAbort !== startAbort || startAbort.signal.aborted) {
        if (result.attemptId)
          void channel.command({
            revision: 1,
            id: id(),
            op: "cancel-login",
            attemptId: result.attemptId,
          });
        return;
      }
      if (!result.ok || !result.attemptId) {
        retryKey = null;
        setLoginError({
          provider,
          message: result.error ? codedText(result.error) : "Sign-in could not start.",
        });
        return;
      }
      loginAttempt = result.attemptId;
      setActiveAttempt(result.attemptId);
      void listen(result.attemptId);
    } catch {
      if (!disposed && !startAbort.signal.aborted) {
        retryKey = null;
        setLoginError({ provider, message: "Sign-in may not have started. Try again." });
      }
    } finally {
      if (loginStartAbort === startAbort) {
        loginStartAbort = null;
        if (!disposed) setStarting(false);
      }
      if (!disposed) setBusy(false);
    }
  };
  const submit = async (
    event: Extract<SettingsLoginEventV2, { kind: "prompt" }>,
    value: string,
  ): Promise<boolean> => {
    setLogin(null);
    setAnswered(true);
    try {
      await channel.answer({
        revision: 1,
        attemptId: event.attemptId,
        promptId: event.promptId,
        value,
      });
      if (loginAttempt === event.attemptId) void listen(event.attemptId);
      return true;
    } catch {
      const provider = loginProvider();
      cancelLogin();
      if (provider !== null)
        setLoginError({
          provider,
          message: "Your answer was not confirmed. Sign in again.",
          unknown: true,
        });
      return false;
    }
  };
  /** Sends the prompt's answer: `chosen`, a select's option id, else the field's paste. */
  const answer = async (
    event: Extract<SettingsLoginEventV2, { kind: "prompt" }>,
    chosen?: string,
  ): Promise<void> => {
    if (loginAttempt !== event.attemptId) return;
    if (event.promptType === "select") {
      // A select sends a listed id, never the field's value.
      if (chosen !== undefined) await submit(event, chosen);
      return;
    }
    const input = secretInput;
    if (!input) return;
    const callback = unreachableCallback();
    if (callback !== null && !pastedReturn(input.value, callback)) {
      setPasteError(
        `That is not the address of the page that did not load. It starts with ${callback.origin}${callback.pathname}?code=`,
      );
      focusAnswer();
      return;
    }
    setPasteError(null);
    const value = input.value;
    input.value = "";
    await submit(event, value);
  };
  // The return page's URL answers the pending prompt of the attempt that sent the visitor there,
  // and a local launcher's loopback callback answers a prompt whose sign-in returns to it.
  // `received` tells the page it was submitted; without it the page keeps the paste instructions.
  if (returnOrigin !== null && typeof BroadcastChannel === "function") {
    const returns = new BroadcastChannel(OAUTH_RETURN_CHANNEL);
    returns.onmessage = (message: MessageEvent) => {
      const event = login();
      if (event?.kind !== "prompt" || event.attemptId !== loginAttempt) return;
      const returned =
        event.attemptId === returningAttempt
          ? returnedUrl(message.data, returnOrigin)
          : loopbackReturn(message.data, unreachableCallback());
      if (returned === null) return;
      if (secretInput) secretInput.value = "";
      void submit(event, returned.url).then((sent) => {
        if (sent)
          returns.postMessage({ type: "received", id: returned.id } satisfies OAuthReturnMessage);
      });
    };
    onCleanup(() => returns.close());
  }
  /** Sends a save at once, as `action`: that control shows its progress, the others wait. */
  const save = (action: string, input: SettingsCommandInput): void =>
    sendAs(action, () => void command(input))();
  /** A model row's provider, by its label. */
  const labelOf = (id: string): string => {
    const provider = snapshot()?.providers.find((candidate) => candidate.id === id);
    return provider === undefined ? id : providerLabel(provider);
  };
  /** Shows `provider`'s subscription warning in its row, replacing a running sign-in. */
  const confirm = (provider: string): void => {
    if (loginAttempt !== null) cancelLogin();
    setLoginError(null);
    setConfirming(provider);
  };
  /** A Sign in (or Add API key) press: a subscription's warning first, else the sign-in at once. */
  const startSignIn = (provider: string, method: "oauth" | "api-key"): void => {
    if (method === "oauth" && SUBSCRIPTIONS[provider] !== undefined) {
      confirm(provider);
      return;
    }
    sendAs(`login:${provider}/${method}`, () => void beginLogin(provider, method))();
  };
  /** The subscription warning's Continue: the sign-in starts. */
  const continueSignIn = (provider: string): void => {
    setConfirming(null);
    sendAs(`login:${provider}/oauth`, () => void beginLogin(provider, "oauth"))();
  };
  /** Open sign-in page, or Copy code and open with the attempt's device code. */
  const openSignInPage = (url: string, code?: string): void => {
    if (code !== undefined) copyText(code);
    window.open(url, "_blank", "noopener,noreferrer");
    setOpened(true);
  };
  /**
   * A refused key's Save: a fresh attempt, whose prompt takes the field's key (`retryKey`). An
   * empty field, or a command still running, starts nothing and keeps what was typed.
   */
  const saveKeyAgain = (provider: string): void => {
    const input = secretInput;
    if (!input || busy() || input.value === "") return;
    const key = input.value;
    input.value = "";
    sendAs(`login:${provider}/api-key`, () => void beginLogin(provider, "api-key", key))();
  };
  /** The provider a card or a sign-in's outcome belongs to: its warning, failure or sign-in. */
  const shownProvider = (): string | null =>
    confirming() ?? loginError()?.provider ?? loginProvider();
  /** The shown provider's card phase; null when no card shows. */
  const phase = createMemo((): SignInPhase | null => {
    const provider = shownProvider();
    if (provider === null) return null;
    const own = loginProvider() === provider;
    return signInPhase({
      confirming: confirming() === provider,
      failed: loginError()?.provider === provider,
      method: confirming() === provider ? "oauth" : loginType(),
      event: own ? login() : null,
      link: own ? signIn() : null,
      running: own && (starting() || activeAttempt() !== null),
      answered: answered(),
      opened: opened(),
      loopback: unreachableCallback() !== null,
    });
  });
  /** The provider whose sign-in card shows, in place of its row. */
  const card = createMemo((): string | null => (phase() === null ? null : shownProvider()));
  /**
   * Reads again, without announcing, after another mount's read (`SETTINGS_CHANGED_EVENT`), so a
   * sign-out elsewhere does not leave a stale Sign out here: at once, or once this mount's running
   * read or command ends (`followSettingsReads`). Its own announcement is not a change, nor is one
   * while `when` is false.
   */
  const followChanges = (when: () => boolean = () => true): void => {
    const changed = (): void => {
      if (!announcing && when()) follower.changed();
    };
    document.addEventListener(SETTINGS_CHANGED_EVENT, changed);
    onCleanup(() => document.removeEventListener(SETTINGS_CHANGED_EVENT, changed));
  };
  /**
   * Escape: cancels the running sign-in, else closes the warning or a failed or refused card;
   * false when no card shows.
   */
  const dismiss = (): boolean => {
    if (loginAttempt) cancelLogin();
    else if (confirming() !== null) setConfirming(null);
    else if (card() !== null) cancelLogin();
    else return false;
    return true;
  };

  return {
    karstbox,
    snapshot,
    described,
    loading,
    busy,
    waitShown,
    error,
    notice,
    sending,
    waits,
    sendAs,
    inFlight,
    refresh,
    command,
    save,
    labelOf,
    login,
    /** The attempt's last sign-in link or device code. */
    step: signIn,
    activeAttempt,
    pasteError,
    loginProvider,
    loginType,
    confirming,
    setConfirming,
    loginError,
    unreachableCallback,
    cancelLogin,
    beginLogin,
    startSignIn,
    continueSignIn,
    openSignInPage,
    saveKeyAgain,
    shownProvider,
    phase,
    card,
    askedMethod,
    followChanges,
    /** Reads again at once, or once the running read or command ends (`followSettingsReads`). */
    reread: (): void => follower.changed(),
    /** Shows the notice that a page reload cancelled a sign-in (`interruptedLogin`). */
    noteInterrupted: (): void => {
      setNotice(INTERRUPTED_NOTICE);
    },
    answer,
    confirm,
    dismiss,
    /** The running prompt's field: `answer` reads it, a cancel clears it. */
    bindAnswer: (element: HTMLInputElement | HTMLButtonElement): void => {
      secretInput = element;
    },
  };
}
export type SignInController = ReturnType<typeof createSignInController>;

/** The visible height of `element`'s nearest scrolling ancestor, else of the viewport. */
function scrollerHeight(element: HTMLElement): number {
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent.clientHeight;
  }
  return document.documentElement.clientHeight;
}

/** A provider's name and its kind badges. */
function ProviderName(props: { readonly provider: SettingsProvider }): JSX.Element {
  return (
    <span class="flex min-w-0 flex-wrap items-center gap-1.5">
      <span>{providerLabel(props.provider)}</span>
      <ProviderKindBadges provider={props.provider} />
    </span>
  );
}

/**
 * One provider's row: its name and kind badges over its status words, then its sign-in buttons or
 * Sign out. A sign-in that ended here says so in place of the status: Signed in or API key saved,
 * or Sign-in cancelled. `onSignOut` runs as Sign out is pressed, before the command.
 * `status={false}` leaves the status words out (the Connect tab, where nothing is set up yet).
 */
function ProviderRow(props: {
  readonly signIn: SignInController;
  readonly provider: SettingsProvider;
  readonly onSignOut?: ((provider: string) => void) | undefined;
  readonly status?: boolean | undefined;
}): JSX.Element {
  const { sending, waits, sendAs, command, login, loginProvider, loginType } = props.signIn;
  const provider = (): SettingsProvider => props.provider;
  /** How this row's last sign-in ended, while the row says so. */
  const outcome = (): "saved" | "cancelled" | null => {
    const event = login();
    return loginProvider() === provider().id &&
      event?.kind === "done" &&
      (event.outcome === "saved" || event.outcome === "cancelled")
      ? event.outcome
      : null;
  };
  return (
    // The title is a name and a short status: it takes its own width, so the sign-in buttons stay
    // on its line wherever they fit (a fill title's 12rem would push them under it).
    <CardRow
      size="compact"
      titleWidth="fit"
      data-settings-provider={provider().id}
      title={<ProviderName provider={provider()} />}
      description={
        <Switch fallback={props.status === false ? undefined : providerStatus(provider())}>
          <Match when={outcome() === "saved"}>
            <span
              role="status"
              data-settings-login-saved=""
              class="inline-flex items-center gap-1 text-success-foreground"
            >
              <HelmIcon name="check" class="size-3.5" />
              {loginType() === "api-key" ? "API key saved" : "Signed in"}
            </span>
          </Match>
          <Match when={outcome() === "cancelled"}>
            <span role="status">Sign-in cancelled.</span>
          </Match>
        </Switch>
      }
    >
      <Show when={provider().credential !== "saved"}>
        <For each={provider().methods}>
          {(method) => (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={waits(`login:${provider().id}/${method}`)}
              loading={sending(`login:${provider().id}/${method}`)}
              data-settings-login={`${provider().id}/${method}`}
              onClick={() => props.signIn.startSignIn(provider().id, method)}
            >
              {method === "api-key"
                ? "Add API key"
                : SUBSCRIPTIONS[provider().id] !== undefined
                  ? "Use subscription"
                  : "Sign in"}
            </Button>
          )}
        </For>
      </Show>
      <Show when={provider().credential === "saved"}>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={waits(`logout:${provider().id}`)}
          loading={sending(`logout:${provider().id}`)}
          data-settings-logout={provider().id}
          onClick={sendAs(`logout:${provider().id}`, () => {
            props.onSignOut?.(provider().id);
            void command({ op: "logout", provider: provider().id });
          })}
        >
          Sign out
        </Button>
      </Show>
    </CardRow>
  );
}

/** The steps' progress: a short bar per step, those done and the current one filled. */
function StepProgress(props: { readonly index: number; readonly count: number }): JSX.Element {
  return (
    <span class="flex items-center gap-[3px]" aria-hidden="true">
      <For each={Array.from({ length: props.count }, (_, index) => index)}>
        {(index) => (
          <span
            class={
              index <= props.index
                ? "h-1 w-[18px] rounded-[2px] bg-primary"
                : "h-1 w-[18px] rounded-[2px] bg-border"
            }
          />
        )}
      </For>
    </span>
  );
}

/** A status line in the card's footer, with a spinner: the sign-in waits on the person. */
function WaitingNote(props: { readonly text: string }): JSX.Element {
  return (
    <span role="status" class="flex min-w-0 items-center gap-2">
      <Spinner class="size-3.5" aria-hidden="true" />
      <span class="min-w-0">{props.text}</span>
    </span>
  );
}

/**
 * The provider whose sign-in runs, raised out of its list: its name and badges with the step's
 * progress ("2 of 3", `signInStep`), the step's title and line, its body (`signInPhase`: the
 * subscription warning, the "Sign-in method" select, the sign-in page and the paste field, a device
 * code, the API key, a failure), and a footer band with the status at its start and Cancel and the
 * step's button at its end. The card is a form: Enter in a field sends it.
 */
function SignInCard(props: {
  readonly signIn: SignInController;
  readonly provider: SettingsProvider;
}): JSX.Element {
  const s = props.signIn;
  const { karstbox, login, step: link, pasteError, loginType, loginError, unreachableCallback } = s;
  // Unique per mount.
  const answerId = `providers-login-answer-${createUniqueId()}`;
  const provider = (): SettingsProvider => props.provider;
  const phase = (): SignInPhase => s.phase() ?? "starting";
  const method = (): "oauth" | "api-key" => (phase() === "warning" ? "oauth" : loginType());
  type Prompt = Extract<SettingsLoginEventV2, { kind: "prompt" }>;
  type Done = Extract<SettingsLoginEventV2, { kind: "done" }>;
  const prompt = (): Prompt | null => {
    const event = login();
    return event?.kind === "prompt" ? event : null;
  };
  const done = (): Done | null => {
    const event = login();
    return event?.kind === "done" ? event : null;
  };
  // A failure that may have come after the sign-in finished or the key was saved.
  const unknown = (): boolean =>
    loginError()?.provider === provider().id
      ? loginError()?.unknown === true
      : done()?.outcome === "unknown";
  const step = createMemo(() =>
    signInStep({
      provider: provider(),
      method: method(),
      phase: phase(),
      unknown: unknown(),
      karstbox: karstbox !== undefined,
      askedMethod: s.askedMethod(),
    }),
  );
  /** The latest notice without a page or code ("Waiting for the browser"), else null. */
  const message = (): string | null => {
    const event = login();
    return event?.kind === "notify" && event.url === undefined && event.code === undefined
      ? event.message
      : null;
  };
  const url = (): string | null => safeUrl(link()?.url ?? "");
  // A select's choice: Helm's names and order (`loginMethodOptions`), the first chosen.
  const methods = createMemo(() => loginMethodOptions(prompt()?.options ?? []));
  // The choice belongs to its prompt: another attempt's or provider's select starts on its first.
  const [chosen, setChosen] = createSignal<{ prompt: string; id: string } | null>(null, {
    ownedWrite: true,
  });
  const promptKey = (): string => `${prompt()?.attemptId}/${prompt()?.promptId}`;
  const chosenMethod = (): SettingsLoginOptionV2 | undefined =>
    methods().find((option) => chosen()?.prompt === promptKey() && option.id === chosen()?.id) ??
    methods()[0];
  const pasted = (): Prompt | null =>
    phase() === "paste" || phase() === "address" || phase() === "prompt" ? prompt() : null;
  const keyed = (): boolean =>
    phase() === "key" ||
    phase() === "saving" ||
    phase() === "refused" ||
    (phase() === "starting" && method() === "api-key");
  const hasBody = (): boolean =>
    phase() !== "link" && phase() !== "waiting" && !(phase() === "starting" && !keyed());
  const relayed = (): boolean =>
    karstbox !== undefined && loginType() === "api-key" && RELAYED_KEYS.has(provider().id);
  const refusal = (): string | null =>
    phase() === "refused" ? (done()?.message ?? "Sign-in failed. Try again.") : null;
  const note = (): string | null => {
    switch (phase()) {
      case "device":
        return "Waiting for you to enter the code…";
      case "waiting":
        return message() ?? "Waiting for the sign-in to finish…";
      case "starting":
        return method() === "oauth" ? (message() ?? "Starting sign-in…") : null;
      default:
        return null;
    }
  };
  const cancel = (): void => {
    if (phase() === "warning") s.setConfirming(null);
    else s.cancelLogin();
  };
  const send = (event: SubmitEvent): void => {
    event.preventDefault();
    if (phase() === "refused") {
      s.saveKeyAgain(provider().id);
      return;
    }
    const asked = prompt();
    if (asked !== null)
      void s.answer(asked, asked.promptType === "select" ? chosenMethod()?.id : undefined);
  };
  /**
   * The API key field, a plain text field so a pasted key shows whole: `answer` reads the bound one (`bindAnswer`); the other, disabled,
   * stands in while a key saves or the attempt starts.
   */
  const keyField = (bound: boolean): JSX.Element => (
    <TextField
      validationState={refusal() === null ? "valid" : "invalid"}
      disabled={!bound}
      class="gap-1.5"
    >
      <TextFieldLabel for={`${answerId}-key`}>API key</TextFieldLabel>
      <TextFieldInput
        id={`${answerId}-key`}
        ref={(element: HTMLInputElement) => {
          if (bound) s.bindAnswer(element);
        }}
        type="text"
        autocomplete="off"
        autocapitalize="off"
        spellcheck={false}
        placeholder="Paste the key"
        class="font-mono text-xs placeholder:font-sans placeholder:text-sm"
      />
      <Show when={relayed()}>
        <TextFieldDescription data-settings-key-relay="">
          This key and its requests go through a network relay, encrypted end to end.
        </TextFieldDescription>
      </Show>
      <TextFieldErrorMessage role="alert" data-settings-login-failure="">
        {refusal()}
      </TextFieldErrorMessage>
    </TextField>
  );
  // Each step scrolls the card into view: its fields take the focus without scrolling
  // (`focusAnswer`), and `scroll-mt-12` keeps its header clear of the dock log's 48 px top fade.
  // A card taller than its scroller shows its top (`nearest` leaves one past both edges in place),
  // unless that hides its focused field, which then scrolls into view: typing must show.
  let form: HTMLFormElement | undefined;
  createEffect(phase, () => {
    requestAnimationFrame(() => {
      if (!form) return;
      const margin = parseFloat(getComputedStyle(form).scrollMarginTop) || 0;
      const tall = form.offsetHeight + margin > scrollerHeight(form);
      form.scrollIntoView({ block: tall ? "start" : "nearest" });
      const field = document.activeElement;
      if (tall && field instanceof HTMLElement && field !== form && form.contains(field))
        field.scrollIntoView({ block: "nearest" });
    });
  });
  /** The subscription warning, in the card before a subscription sign-in starts. */
  const warning = (): JSX.Element => {
    const subscription = SUBSCRIPTIONS[provider().id];
    return (
      <Callout variant="warning" data-settings-subscription-warning="" class="space-y-2 text-sm">
        <p class="font-medium">Before you use your {subscription?.plan} subscription here</p>
        <ul class="list-disc space-y-1 pl-4">
          <Show when={karstbox !== undefined}>
            <li>
              Requests go through a network relay. They are encrypted end to end, so the relay sees
              which service you reach and how much data moves, but not your prompts or tokens.
              Someone who controls both the relay and this page could still intercept them.
            </li>
          </Show>
          <li>
            Using your subscription outside {subscription?.company}'s own apps
            {karstbox === undefined ? "" : " and using a shared hosted relay"} may break{" "}
            {subscription?.company}'s terms of service, which can get your account restricted.
          </li>
        </ul>
      </Callout>
    );
  };
  return (
    <form
      ref={(element: HTMLFormElement) => {
        form = element;
      }}
      data-settings-provider={provider().id}
      data-settings-sign-in={phase()}
      onSubmit={send}
      class="@container grid min-w-0 scroll-mt-12 overflow-hidden rounded-[calc(var(--radius)+5px)] border border-foreground/20 bg-card text-left text-card-foreground shadow-md"
    >
      <div class="grid min-w-0 gap-4 p-4">
        <div class="flex min-w-0 items-center gap-3">
          <span class="min-w-0 flex-1 text-sm font-medium text-foreground">
            <ProviderName provider={provider()} />
          </span>
          <Show when={step().count > 1}>
            <span class="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
              <StepProgress index={step().index} count={step().count} />
              {step().index + 1} of {step().count}
            </span>
          </Show>
        </div>
        <div class="grid gap-0.5">
          <div class="text-sm font-medium text-foreground">{step().title}</div>
          <Show when={step().line}>
            {(line) => <p class="text-xs text-muted-foreground">{line()}</p>}
          </Show>
        </div>
        <Show when={hasBody()}>
          <div class="grid min-w-0 gap-3">
            <Switch>
              <Match when={phase() === "warning"}>{warning()}</Match>
              <Match when={phase() === "method"}>
                <Select<SettingsLoginOptionV2>
                  options={methods()}
                  optionValue="id"
                  optionTextValue="label"
                  value={chosenMethod()}
                  onChange={(option) => {
                    if (option !== null) setChosen({ prompt: promptKey(), id: option.id });
                  }}
                  disallowEmptySelection
                  itemComponent={(item) => (
                    <SelectItem item={item.item}>{item.item.rawValue.label}</SelectItem>
                  )}
                  class="flex flex-col gap-1.5"
                >
                  <SelectLabel>Sign-in method</SelectLabel>
                  <SelectTrigger ref={s.bindAnswer} class="bg-card">
                    <SelectValue<SettingsLoginOptionV2>>
                      {(state) => state.selectedOption()?.label}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent {...HELM_OVERLAY_MARKS} />
                </Select>
              </Match>
              <Match when={pasted()}>
                {(asked) => (
                  <>
                    <Show when={link()?.code}>{(code) => <CodeTile code={code()} />}</Show>
                    <Show when={phase() === "prompt" ? null : url()}>
                      {(href) => (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          class="@md:justify-self-start"
                          onClick={() => s.openSignInPage(href())}
                        >
                          <HelmIcon name="external-link" class="size-3.5" />
                          Open sign-in page
                        </Button>
                      )}
                    </Show>
                    <TextField
                      validationState={pasteError() === null ? "valid" : "invalid"}
                      class="gap-1.5"
                    >
                      <TextFieldLabel for={`${answerId}-${asked().promptId}`}>
                        {unreachableCallback() === null
                          ? asked().message
                          : "Address of the page that did not load"}
                      </TextFieldLabel>
                      <Show when={unreachableCallback()}>
                        {(callback) => (
                          <TextFieldDescription data-settings-paste-steps="">
                            Sign in on the page that opened. It ends on a page at{" "}
                            <code class="font-mono">{callback().host}</code> that does not load;
                            that is expected. Copy its address from the address bar.
                          </TextFieldDescription>
                        )}
                      </Show>
                      <TextFieldInput
                        id={`${answerId}-${asked().promptId}`}
                        ref={s.bindAnswer}
                        type="text"
                        autocomplete="off"
                        autocapitalize="off"
                        spellcheck={false}
                        placeholder={answerPlaceholder(asked().promptType, unreachableCallback())}
                        class="font-mono text-xs placeholder:font-sans placeholder:text-sm"
                      />
                      <TextFieldErrorMessage role="alert" data-settings-paste-error="">
                        {pasteError()}
                      </TextFieldErrorMessage>
                    </TextField>
                  </>
                )}
              </Match>
              {/* Two fields: a sent key leaves with its field (the field keeps its own value), so
                  a refused key's field asks again empty. */}
              <Match when={phase() === "key" || phase() === "refused"}>{keyField(true)}</Match>
              <Match when={keyed()}>{keyField(false)}</Match>
              <Match when={phase() === "device" ? link()?.code : undefined}>
                {(code) => <CodeTile code={code()} />}
              </Match>
              <Match when={phase() === "failed"}>
                <Callout
                  variant={unknown() ? "warning" : "error"}
                  role="alert"
                  data-settings-login-failure=""
                  class="break-words text-sm"
                >
                  {loginError()?.provider === provider().id
                    ? loginError()?.message
                    : done()?.outcome === "unknown"
                      ? method() === "api-key"
                        ? "Check this provider's status before adding the key again."
                        : "Sign-in may have finished. Check this provider's status before trying again."
                      : "Sign-in failed. Try again."}
                  <Show when={done()?.message}>
                    {(text) => <span class="mt-1 block text-xs">{text()}</span>}
                  </Show>
                </Callout>
              </Match>
            </Switch>
          </div>
        </Show>
      </div>
      <RowCardFooter
        class="bg-muted/55"
        note={<Show when={note()}>{(text) => <WaitingNote text={text()} />}</Show>}
      >
        <div class="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={cancel}>
            {phase() === "failed" ? "Close" : "Cancel"}
          </Button>
          <Switch>
            <Match when={phase() === "warning"}>
              <Button
                type="button"
                size="sm"
                data-settings-subscription-continue={provider().id}
                onClick={() => s.continueSignIn(provider().id)}
              >
                Continue
              </Button>
            </Match>
            <Match when={phase() === "method" || pasted() !== null}>
              <Button type="submit" size="sm">
                Continue
              </Button>
            </Match>
            <Match when={keyed()}>
              <Button
                type={phase() === "key" || phase() === "refused" ? "submit" : "button"}
                size="sm"
                disabled={phase() === "starting"}
                loading={phase() === "saving"}
              >
                Save
              </Button>
            </Match>
            <Match when={phase() === "device" ? url() : null}>
              {(href) => (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => s.openSignInPage(href(), link()?.code)}
                >
                  <HelmIcon name="external-link" class="size-3.5" />
                  Copy code and open
                </Button>
              )}
            </Match>
            <Match when={phase() === "link" ? url() : null}>
              {(href) => (
                <Button type="button" size="sm" onClick={() => s.openSignInPage(href())}>
                  <HelmIcon name="external-link" class="size-3.5" />
                  Open sign-in page
                </Button>
              )}
            </Match>
            <Match when={phase() === "waiting" ? url() : null}>
              {(href) => (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => s.openSignInPage(href())}
                >
                  <HelmIcon name="external-link" class="size-3.5" />
                  Open sign-in page
                </Button>
              )}
            </Match>
            <Match when={phase() === "failed"}>
              <Button
                type="button"
                size="sm"
                onClick={() => s.startSignIn(provider().id, loginType())}
              >
                {method() === "api-key" ? "Try again" : "Sign in again"}
              </Button>
            </Match>
          </Switch>
        </div>
      </RowCardFooter>
    </form>
  );
}

/** A device code, large, with Copy at its end. */
function CodeTile(props: { readonly code: string }): JSX.Element {
  return (
    <div class="flex items-center justify-center gap-3 rounded-lg border border-border bg-card py-2.5 pr-2.5 pl-4">
      <code class="font-mono text-xl font-semibold tracking-widest text-foreground">
        {props.code}
      </code>
      <Button type="button" size="sm" variant="ghost" onClick={() => copyText(props.code)}>
        <HelmIcon name="copy" class="size-3.5" />
        Copy
      </Button>
    </div>
  );
}

/**
 * A provider list (the AI tab's, Quick settings', a Connect sub-tab's): a card of `ProviderRow`s
 * and the list's last row (`children`, Add provider). While a provider's sign-in card shows
 * (`SignInController.card`), the list splits around it: the rows before it in one card, the sign-in
 * card, then the rows after it with the last row. Rows are keyed by provider id, so a read keeps
 * them; the last row stays mounted while the split moves. `lead` (the Karst row, in the AI tab and
 * Quick settings) renders first in the first card, built again when the split moves.
 */
export function ProviderList(props: {
  readonly signIn: SignInController;
  readonly providers: readonly SettingsProvider[];
  readonly onSignOut?: (provider: string) => void;
  /** False leaves the rows' status words out (`ProviderRow`). */
  readonly status?: boolean;
  /** A row before the providers, in the first card. */
  readonly lead?: () => JSX.Element;
  /**
   * The list fills its parent's height (a flex column), its rows compact (44 px at least) and
   * growing alike (Connect's Sign in and API key). While a sign-in card is open the rows keep their
   * own height: two cards sharing the height would give their rows different ones.
   */
  readonly fill?: boolean;
  readonly children?: JSX.Element;
}): JSX.Element {
  const last = children(() => props.children);
  const at = createMemo(() => {
    const id = props.signIn.card();
    return id === null ? -1 : props.providers.findIndex((provider) => provider.id === id);
  });
  const cardClass = (): string =>
    props.fill === true && at() < 0
      ? "flex flex-1 flex-col overflow-hidden text-left [&>*]:flex-1 [&>[data-size]]:min-h-0! [&>[data-size]]:py-1.5!"
      : "overflow-hidden text-left";
  const before = (): readonly SettingsProvider[] =>
    at() < 0 ? [] : props.providers.slice(0, at());
  const after = (): readonly SettingsProvider[] =>
    at() < 0 ? props.providers : props.providers.slice(at() + 1);
  const rows = (shown: () => readonly SettingsProvider[]): JSX.Element => (
    <For each={shown()} keyed={(provider) => provider.id}>
      {(provider) => (
        <ProviderRow
          signIn={props.signIn}
          provider={provider()}
          onSignOut={props.onSignOut}
          status={props.status}
        />
      )}
    </For>
  );
  return (
    <div
      class={props.fill === true ? "flex min-w-0 flex-1 flex-col gap-2.5" : "grid min-w-0 gap-2.5"}
    >
      <Show when={at() >= 0 && (before().length > 0 || props.lead !== undefined)}>
        <RowCard class={cardClass()}>
          {props.lead?.()}
          {rows(before)}
        </RowCard>
      </Show>
      <Show when={at() < 0 ? null : props.providers[at()]}>
        {(provider) => <SignInCard signIn={props.signIn} provider={provider()} />}
      </Show>
      <Show
        when={
          after().length > 0 || hasContent(last.toArray()) || (at() < 0 && props.lead !== undefined)
        }
      >
        <RowCard class={cardClass()}>
          <Show when={at() < 0}>{props.lead?.()}</Show>
          {rows(after)}
          {last()}
        </RowCard>
      </Show>
    </div>
  );
}
