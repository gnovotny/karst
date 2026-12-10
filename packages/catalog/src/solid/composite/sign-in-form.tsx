import type { JSX } from "@solidjs/web";
import {
  For,
  Match,
  Show,
  Switch,
  createSignal,
  createUniqueId,
  onCleanup,
  onSettled,
  untrack,
} from "solid-js";
import ArrowLeftIcon from "@lucide/solid/icons/arrow-left";
import RefreshCwIcon from "@lucide/solid/icons/refresh-cw";

import { createStepTransition } from "../lib/step-transition";
import { cn } from "../lib/utils";
import { Button } from "../ui/button";
import {
  OTPField,
  OTPFieldGroup,
  OTPFieldInput,
  OTPFieldSeparator,
  OTPFieldSlot,
} from "../ui/otp-field";
import { Spinner } from "../ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { TextField, TextFieldDescription, TextFieldInput, TextFieldLabel } from "../ui/text-field";
import {
  ACCOUNT_NAME_MAX_LENGTH,
  AUTH_BASE_PATH,
  BLANK_NAME_HINT,
  inviteHeldNotice,
  SIGN_IN_MESSAGES,
  SIGN_IN_NO_ADMIN_MESSAGE,
  SIGN_IN_NO_SESSION_MESSAGE,
  SIGN_IN_UNREACHABLE_MESSAGE,
  SIGN_IN_VIEW_PATH,
  type SignInView,
  validReturnPath,
} from "./gateway-auth";
import { signInHref } from "./auth-client";

type SignInFormProps = {
  /**
   * Where the visitor lands after signing in, and the OIDC return address: a path on this origin.
   * Defaults to the current page's path and search. A path the gateway would refuse falls back to `/`.
   */
  readonly returnPath?: string;
  /** Defaults to Sign in. */
  readonly heading?: string;
};

/** What the view read found. */
type Loaded =
  | { readonly kind: "loading" }
  | { readonly kind: "disabled" }
  | { readonly kind: "unavailable"; readonly message: string }
  | { readonly kind: "ready"; readonly view: SignInView };

/** A failure whose message is already the words to show. */
class Failure extends Error {}

/** `returnPath`, or the current page, as the gateway would keep it. */
function destination(returnPath: string | undefined): string {
  const url = new URL(location.href);
  url.searchParams.set("return", returnPath ?? `${location.pathname}${location.search}`);
  return validReturnPath(url) ?? "/";
}

/**
 * Loads `target` as a new document, which the gateway serves for the user now signed in (decision:
 * a document's role is fixed when served). `location.assign` alone loads nothing when `target` is
 * this document's address with a fragment, and scrolling would leave an author without Helm, so a
 * target that differs from this document only by its fragment becomes the address, then reloads.
 */
function loadDocument(target: string): void {
  const next = new URL(target, location.href);
  const here = new URL(location.href);
  next.hash = "";
  here.hash = "";
  if (next.href !== here.href) {
    location.assign(target);
    return;
  }
  history.replaceState(history.state, "", target);
  location.reload();
}

const codeOf = (data: unknown): string => {
  const code = (data as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "";
};

/** A known code shows its fixed words; anything else the server's message and code, as the page does. */
function describe(status: number, data: unknown): string {
  const code = codeOf(data);
  if (Object.hasOwn(SIGN_IN_MESSAGES, code)) return `${SIGN_IN_MESSAGES[code]} (${code})`;
  const raw = (data as { message?: unknown } | null)?.message;
  const message = typeof raw === "string" ? raw : "";
  if (message !== "" && code !== "") return `${message} (${code})`;
  if (message !== "" || code !== "") return message || code;
  return `The server answered ${status}.`;
}

async function api(path: string, method: "GET" | "POST", body?: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${AUTH_BASE_PATH}${path}`, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Failure(SIGN_IN_UNREACHABLE_MESSAGE);
  }
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) throw new Failure(describe(response.status, data));
  return data;
}

const isView = (data: unknown): data is SignInView => {
  const view = data as Partial<SignInView> | null;
  return (
    typeof view === "object" &&
    view !== null &&
    typeof view.methods === "object" &&
    view.methods !== null &&
    typeof view.methods.emailCode === "boolean" &&
    Array.isArray(view.methods.oidc) &&
    typeof view.inviteHeld === "boolean" &&
    typeof view.adminExists === "boolean" &&
    typeof view.blocked === "boolean" &&
    typeof view.canCreateAccount === "boolean"
  );
};

/**
 * 404 is auth disabled. A coded failure, such as the store's KST_ACCOUNT_STORE_UNAVAILABLE, shows its words; any other
 * answer, such as the plain-text 503 of a service with no application, says only that sign-in is
 * unavailable, since it names no cause.
 */
async function readView(): Promise<Loaded> {
  let response: Response;
  try {
    response = await fetch(SIGN_IN_VIEW_PATH, { credentials: "same-origin", cache: "no-store" });
  } catch {
    return { kind: "unavailable", message: SIGN_IN_UNREACHABLE_MESSAGE };
  }
  if (response.status === 404) return { kind: "disabled" };
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (response.ok && isView(data)) return { kind: "ready", view: data };
  return {
    kind: "unavailable",
    message:
      !response.ok && codeOf(data) !== ""
        ? describe(response.status, data)
        : `Sign-in is unavailable right now. The server answered ${
            response.ok ? "with no sign-in options" : response.status
          }.`,
  };
}

/** The stages, in the order a sign-in moves through them. */
const STAGES = ["choose", "code", "set-password"] as const;
/** The digits of a mailed code. */
const CODE_LENGTH = 6;
/** How long Resend waits after a code is sent. */
const RESEND_WAIT_SECONDS = 30;

/** An error interrupts; anything else is a polite status. */
const Notice = (props: { readonly text: string; readonly error: boolean }): JSX.Element => (
  <p
    role={props.error ? "alert" : "status"}
    class={props.error ? "text-xs text-destructive" : "text-sm text-muted-foreground"}
    style={{ "overflow-wrap": "anywhere" }}
  >
    {props.text}
  </p>
);

const Field = (props: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly type?: "email" | "password" | "text";
  readonly autocomplete: string;
  readonly required?: boolean;
  readonly hint?: string;
  readonly maxLength?: number;
  readonly inputMode?: "numeric";
}): JSX.Element => (
  <TextField
    value={props.value}
    onChange={props.onChange}
    required={props.required ?? false}
    class="grid gap-1.5"
  >
    <TextFieldLabel>{props.label}</TextFieldLabel>
    <TextFieldInput
      type={props.type ?? "text"}
      autocomplete={props.autocomplete}
      maxlength={props.maxLength}
      inputmode={props.inputMode}
    />
    <Show when={props.hint}>{(hint) => <TextFieldDescription>{hint()}</TextFieldDescription>}</Show>
  </TextField>
);

/** The forms for a view that is not blocked. Mirrors the gateway page's script. */
const SignInMethodsForm = (props: {
  readonly view: SignInView;
  readonly next: () => string;
}): JSX.Element => {
  // A view is read once per mount: a later one would be another mount.
  const view = untrack(() => props.view);
  const signUpOffered = !view.methods.emailCode && view.canCreateAccount;
  const [mode, setMode] = createSignal<"sign-in" | "sign-up">(
    view.inviteHeld && !view.methods.emailCode ? "sign-up" : "sign-in",
  );
  let root: HTMLDivElement | undefined;
  const transition = createStepTransition(() => root);
  const stage = () => STAGES[transition.step()]!;
  const setStage = (next: (typeof STAGES)[number]) => transition.go(STAGES.indexOf(next));
  // The action whose work runs: its button shows `loading`, every other one waits disabled.
  const [running, setRunning] = createSignal<string | null>(null);
  // Signal writes commit on the next flush; this flag closes the double-submit window now.
  let active = false;
  const busy = (): boolean => running() !== null;
  const waits = (action: string): boolean => busy() && running() !== action;
  const [notice, setNotice] = createSignal<{ text: string; error: boolean } | undefined>();

  const [email, setEmail] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [name, setName] = createSignal("");
  const [codeEmail, setCodeEmail] = createSignal("");
  const [codeName, setCodeName] = createSignal("");
  const [enterEmail, setEnterEmail] = createSignal("");
  const [code, setCode] = createSignal("");
  const [codeHint, setCodeHint] = createSignal("");
  const [newPassword, setNewPassword] = createSignal("");
  const [codeFailed, setCodeFailed] = createSignal(false);
  const codeId = createUniqueId();
  // Resend waits RESEND_WAIT_SECONDS after each sent code; the clock runs only while it counts.
  const [resendIn, setResendIn] = createSignal(0);
  let clock: ReturnType<typeof setInterval> | undefined;
  onCleanup(() => clearInterval(clock));
  const holdResend = (): void => {
    clearInterval(clock);
    const until = Date.now() + RESEND_WAIT_SECONDS * 1000;
    const tick = () => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setResendIn(left);
      if (left === 0) clearInterval(clock);
    };
    tick();
    clock = setInterval(tick, 1000);
  };

  async function run(action: string, work: () => Promise<void>): Promise<void> {
    if (active) return;
    active = true;
    setRunning(action);
    setNotice(undefined);
    try {
      await work();
    } catch (error) {
      setNotice({
        text:
          error instanceof Failure
            ? error.message
            : `Something went wrong: ${error instanceof Error ? error.message : String(error)}`,
        error: true,
      });
    } finally {
      active = false;
      setRunning(null);
    }
  }

  /** A sign-in finishes by loading a document, served for the new user (`loadDocument`). */
  async function finishOrFail(): Promise<void> {
    const session = (await api("/get-session", "GET")) as { user?: unknown } | null;
    if (session === null || typeof session !== "object" || !session.user) {
      throw new Failure(SIGN_IN_NO_SESSION_MESSAGE);
    }
    loadDocument(props.next());
  }

  const submit =
    (action: string, work: () => Promise<void>) =>
    (event: SubmitEvent): void => {
      event.preventDefault();
      void run(action, work);
    };

  const sendCode = async (address: string): Promise<void> => {
    await api("/email-otp/send-verification-otp", "POST", { email: address, type: "sign-in" });
    holdResend();
  };

  const passwordForm = (): JSX.Element => (
    <form
      class="grid gap-3"
      method="post"
      onSubmit={submit("password", async () => {
        const address = email().trim();
        if (mode() === "sign-up") {
          await api("/sign-up/email", "POST", {
            email: address,
            password: password(),
            name: name().trim(),
          });
        } else {
          await api("/sign-in/email", "POST", { email: address, password: password() });
        }
        await finishOrFail();
      })}
    >
      <Field
        label="Email"
        type="email"
        autocomplete="email"
        required
        value={email()}
        onChange={setEmail}
      />
      <Show when={signUpOffered && mode() === "sign-up"}>
        <Field
          label="Name"
          autocomplete="name"
          maxLength={ACCOUNT_NAME_MAX_LENGTH}
          hint={`Optional. ${BLANK_NAME_HINT}`}
          value={name()}
          onChange={setName}
        />
      </Show>
      <Field
        label="Password"
        type="password"
        autocomplete={mode() === "sign-up" ? "new-password" : "current-password"}
        required
        value={password()}
        onChange={setPassword}
      />
      <Button
        type="submit"
        class="w-full"
        disabled={waits("password")}
        loading={running() === "password"}
      >
        {mode() === "sign-up" ? "Create account" : "Sign in"}
      </Button>
    </form>
  );

  const codeForm = (): JSX.Element => (
    <section class="grid gap-3">
      <h3 class="text-sm font-medium">
        {view.canCreateAccount ? "Email code: sign in or create an account" : "Email code"}
      </h3>
      <form
        class="grid gap-3"
        method="post"
        onSubmit={submit("send-code", async () => {
          const address = codeEmail().trim();
          await sendCode(address);
          setEnterEmail(address);
          setCode("");
          setCodeFailed(false);
          setCodeHint(`If ${address} can sign in here, a code is on its way to it.`);
          setStage("code");
        })}
      >
        <Field
          label="Email"
          type="email"
          autocomplete="email"
          required
          value={codeEmail()}
          onChange={setCodeEmail}
        />
        <Show when={view.canCreateAccount}>
          <Field
            label="Name"
            autocomplete="name"
            maxLength={ACCOUNT_NAME_MAX_LENGTH}
            hint={`Optional, used only for a new account. ${BLANK_NAME_HINT}`}
            value={codeName()}
            onChange={setCodeName}
          />
        </Show>
        <Button
          type="submit"
          class="w-full"
          disabled={waits("send-code")}
          loading={running() === "send-code"}
        >
          Send code
        </Button>
      </form>
    </section>
  );

  const providers = (): JSX.Element => (
    <section class="grid gap-2">
      <h3 class="text-sm font-medium">Single sign-on</h3>
      <For each={view.methods.oidc}>
        {(provider) => (
          <Button
            type="button"
            variant="secondary"
            disabled={waits(`sso:${provider}`)}
            loading={running() === `sso:${provider}`}
            onClick={() =>
              void run(`sso:${provider}`, async () => {
                const data = (await api("/sign-in/social", "POST", {
                  provider,
                  callbackURL: props.next(),
                })) as { url?: unknown } | null;
                const url = data?.url;
                if (typeof url !== "string" || !/^https?:/iu.test(url)) {
                  throw new Failure("The provider answered without an address to continue to.");
                }
                location.assign(url);
              })
            }
          >
            Continue with {provider}
          </Button>
        )}
      </For>
    </section>
  );

  const MODES = ["sign-in", "sign-up"] as const;
  const modeLabel = (option: (typeof MODES)[number]) =>
    option === "sign-up" ? "Create account" : "Sign in";
  let codeEntry: HTMLFormElement | undefined;
  // Code cell states: dim digits while the code is checked, the danger edge and fill on a refused
  // code until the next keystroke.
  const codeSlot = (index: number): JSX.Element => (
    <OTPFieldSlot
      index={index}
      class={cn(
        running() === "code" && "text-muted-foreground",
        codeFailed() && "border-destructive bg-destructive/10",
      )}
    />
  );
  // Stages enter through the shared step transition: a stage's lead line is its heading, its form
  // the body.
  return (
    <div ref={root} class="grid gap-4">
      <Show when={view.inviteHeld}>
        <Notice error={false} text={inviteHeldNotice(view)} />
      </Show>
      <Show when={notice()}>{(shown) => <Notice text={shown().text} error={shown().error} />}</Show>
      <Switch>
        <Match when={stage() === "choose"}>
          <Tabs
            value={mode()}
            onChange={(option: string) => {
              setMode(option as (typeof MODES)[number]);
              setNotice(undefined);
            }}
            class={cn("grid gap-6", transition.body())}
          >
            <Show when={signUpOffered}>
              <TabsList aria-label="Account" class="w-full">
                <For each={MODES}>
                  {(option) => (
                    <TabsTrigger value={option} disabled={busy()} class="flex-1">
                      {modeLabel(option)}
                    </TabsTrigger>
                  )}
                </For>
              </TabsList>
            </Show>
            <Show when={view.methods.emailCode && view.inviteHeld}>{codeForm()}</Show>
            <Show when={signUpOffered} fallback={passwordForm()}>
              <For each={MODES}>
                {(option) => (
                  <TabsContent value={option} class="mt-0">
                    {passwordForm()}
                  </TabsContent>
                )}
              </For>
            </Show>
            <Show when={view.methods.emailCode && !view.inviteHeld}>{codeForm()}</Show>
            <Show when={view.methods.oidc.length > 0}>{providers()}</Show>
          </Tabs>
        </Match>
        <Match when={stage() === "code"}>
          <p class={["text-sm", transition.heading()]}>{codeHint()}</p>
          <form
            ref={codeEntry}
            class={["grid gap-3", transition.body()]}
            method="post"
            onSubmit={submit("code", async () => {
              const address = enterEmail().trim();
              await api("/sign-in/email-otp", "POST", {
                email: address,
                otp: code().trim(),
                // The library stores it only when this sign-in creates the account.
                name: view.canCreateAccount ? codeName().trim() : "",
              }).catch((error: unknown) => {
                setCodeFailed(true);
                throw error;
              });
              // A failed look is no reason to hold up a sign-in that worked: the offer waits.
              const accounts = await api("/list-accounts", "GET").catch(() => null);
              if (
                Array.isArray(accounts) &&
                !accounts.some(
                  (account) => (account as { providerId?: unknown }).providerId === "credential",
                )
              ) {
                setNewPassword("");
                setStage("set-password");
                return;
              }
              await finishOrFail();
            })}
          >
            <div class="grid gap-1.5">
              <label for={codeId} class="text-xs font-medium">
                Code
              </label>
              <OTPField
                maxLength={CODE_LENGTH}
                value={code()}
                onChange={(value: string) => {
                  setCode(value);
                  setCodeFailed(false);
                }}
                // A complete code is sent at once; the form's own guard drops a repeat.
                onComplete={() => queueMicrotask(() => codeEntry?.requestSubmit())}
              >
                <OTPFieldInput id={codeId} required />
                <OTPFieldGroup>{[0, 1, 2].map(codeSlot)}</OTPFieldGroup>
                <OTPFieldSeparator aria-hidden="true" class="text-muted-foreground" />
                <OTPFieldGroup>{[3, 4, 5].map(codeSlot)}</OTPFieldGroup>
              </OTPField>
            </div>
            <Field
              label="Email"
              type="email"
              autocomplete="email"
              required
              value={enterEmail()}
              onChange={setEnterEmail}
            />
            <Button
              type="submit"
              class="w-full"
              disabled={waits("code")}
              loading={running() === "code"}
            >
              Sign in
            </Button>
            <div class="flex flex-wrap items-center justify-between gap-4">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy()}
                onClick={() => {
                  setNotice(undefined);
                  setStage("choose");
                }}
              >
                <ArrowLeftIcon class="size-4" />
                Back
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={waits("resend") || resendIn() > 0}
                loading={running() === "resend"}
                onClick={() =>
                  void run("resend", async () => {
                    const address = enterEmail().trim();
                    await sendCode(address);
                    setNotice({
                      text: `If ${address} can sign in here, a new code is on its way to it.`,
                      error: false,
                    });
                  })
                }
              >
                <RefreshCwIcon class="size-4" />
                {/* A countdown as m:ss. */}
                {resendIn() > 0
                  ? `Send a new code in ${Math.floor(resendIn() / 60)}:${String(resendIn() % 60).padStart(2, "0")}`
                  : "Send a new code"}
              </Button>
            </div>
          </form>
        </Match>
        <Match when={stage() === "set-password"}>
          <p class={["text-sm", transition.heading()]}>
            You are signed in. Set a password to sign in without a code next time, or keep using
            codes.
          </p>
          <form
            class={["grid gap-3", transition.body()]}
            method="post"
            onSubmit={submit("set-password", async () => {
              await api("/set-password", "POST", { newPassword: newPassword() });
              await finishOrFail();
            })}
          >
            <Field
              label="Password"
              type="password"
              autocomplete="new-password"
              required
              value={newPassword()}
              onChange={setNewPassword}
            />
            <Button
              type="submit"
              class="w-full"
              disabled={waits("set-password")}
              loading={running() === "set-password"}
            >
              Set password
            </Button>
            <div class="flex justify-end">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={waits("skip")}
                loading={running() === "skip"}
                onClick={() => void run("skip", finishOrFail)}
              >
                Skip
              </Button>
            </div>
          </form>
        </Match>
      </Switch>
    </div>
  );
};

/**
 * Sign-in inside the application's own page, offering what the gateway's `/__karst/sign-in` offers,
 * from the same view, and calling the same routes. A sign-in finishes by loading `returnPath` as a
 * new document.
 */
const SignInForm = (props: SignInFormProps): JSX.Element => {
  const [loaded, setLoaded] = createSignal<Loaded>({ kind: "loading" });
  const next = (): string => destination(props.returnPath);
  onSettled(() => {
    let live = true;
    void readView().then((value) => {
      if (live) setLoaded(value);
    });
    return () => {
      live = false;
    };
  });
  const ready = (): SignInView | undefined => {
    const state = loaded();
    return state.kind === "ready" ? state.view : undefined;
  };
  const unavailable = (): string | undefined => {
    const state = loaded();
    return state.kind === "unavailable" ? state.message : undefined;
  };
  return (
    <section class="grid w-full max-w-sm gap-4">
      <h2 class="text-xl font-semibold tracking-tight">{props.heading ?? "Sign in"}</h2>
      <Switch>
        <Match when={loaded().kind === "loading"}>
          <p class="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner aria-hidden="true" class="size-3.5" />
            Loading sign-in options...
          </p>
        </Match>
        <Match when={loaded().kind === "disabled"}>
          <Notice
            error={false}
            text="Accounts are not enabled for this project. They need auth.enabled in karst.config.json and a restart."
          />
        </Match>
        <Match when={unavailable()}>
          {(message) => (
            <div class="grid gap-2">
              <Notice error text={message()} />
              <p class="text-sm">
                <a class="underline" href={signInHref(next())}>
                  Open the sign-in page
                </a>
              </p>
            </div>
          )}
        </Match>
        <Match when={ready()?.blocked === true}>
          <Notice error={false} text={SIGN_IN_NO_ADMIN_MESSAGE} />
        </Match>
        <Match when={ready()}>{(view) => <SignInMethodsForm view={view()} next={next} />}</Match>
      </Switch>
    </section>
  );
};

export { SignInForm };
export type { SignInFormProps };
