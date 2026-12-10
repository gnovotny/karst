// `/__karst/sign-in`: one self-contained page, served by the gateway so it works with the application
// down. It reaches nothing but `/__karst/auth/*`, so its CSP allows only itself.
import {
  ACCOUNT_NAME_MAX_LENGTH,
  ADMISSION_REFUSALS,
  MAIL_UNDELIVERED_MESSAGE,
  STORE_UNAVAILABLE_MESSAGE,
} from "./diagnostics.js";
import type { MailConfiguration, OidcProvider } from "./login-methods.js";

export const SIGN_IN_PATH = "/__karst/sign-in";
/** The page's view as JSON, for a sign-in form in the application's own document. */
export const SIGN_IN_VIEW_PATH = "/__karst/auth/sign-in-view";

export interface SignInMethods {
  readonly emailCode: boolean;
  readonly oidc: readonly string[];
}

export function signInMethods(
  mail: MailConfiguration | undefined,
  oidc: readonly OidcProvider[],
): SignInMethods {
  return { emailCode: mail !== undefined, oidc: oidc.map(({ id }) => id) };
}

/**
 * What can succeed from this origin and state: what the page renders from, and the JSON body of
 * `GET /__karst/auth/sign-in-view`. `karst/catalog`'s `SignInForm` cannot import this package, so it
 * keeps a copy of this type; a shared table test keeps the two equal.
 */
export interface SignInView {
  /** `oidc` is empty where the route would answer KST_OIDC_ORIGIN_INSECURE. */
  readonly methods: SignInMethods;
  readonly signup: "invite" | "open";
  readonly adminExists: boolean;
  /** The request's invite cookie holds an invite that can still be used. */
  readonly inviteHeld: boolean;
  /**
   * No admin and no admin link held: `session.create.before` refuses every sign-in and sign-up, so
   * no form can succeed.
   */
  readonly blocked: boolean;
  /** An invite's holder, or anyone once an admin exists with open sign-up. */
  readonly canCreateAccount: boolean;
}

/** The view from the store's and the request's facts; the two derived fields follow from them. */
export function signInView(
  facts: Pick<SignInView, "methods" | "signup" | "adminExists" | "inviteHeld">,
): SignInView {
  return {
    ...facts,
    blocked: !facts.adminExists && !facts.inviteHeld,
    canCreateAccount: facts.inviteHeld || (facts.signup === "open" && facts.adminExists),
  };
}

export function signInViewResponse(view: SignInView): Response {
  return new Response(JSON.stringify(view), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

/**
 * The request a page answers. `url` carries `return` and the `error` an OIDC refusal redirects with;
 * both are the client's text. It has lost `invite`, so the page cannot echo a token.
 */
export interface SignInPageRequest {
  readonly url: URL;
  /** The `?invite=` this request carried is dead. */
  readonly refusal?: "KST_INVITE_LINK_INVALID";
}

/**
 * Keyed by what a callback can redirect with. `?error=` is the client's text, so only these show.
 * `karst/catalog`'s `SignInForm` keeps a copy, which a shared table test keeps equal.
 */
export const SIGN_IN_MESSAGES: Readonly<Record<string, string>> = {
  KST_OIDC_EMAIL_UNVERIFIED: ADMISSION_REFUSALS.KST_OIDC_EMAIL_UNVERIFIED.message,
  KST_ACCOUNT_STORE_UNAVAILABLE: STORE_UNAVAILABLE_MESSAGE,
  KST_SIGN_UP_REFUSED: ADMISSION_REFUSALS.KST_SIGN_UP_REFUSED.message,
  KST_INVITE_LINK_INVALID: ADMISSION_REFUSALS.KST_INVITE_LINK_INVALID.message,
  KST_OIDC_ORIGIN_INSECURE: ADMISSION_REFUSALS.KST_OIDC_ORIGIN_INSECURE.message,
  KST_LOGIN_MAIL_FAILED: MAIL_UNDELIVERED_MESSAGE,
  KST_ACCOUNT_DETAILS_TOO_LONG: ADMISSION_REFUSALS.KST_ACCOUNT_DETAILS_TOO_LONG.message,
  // The library's own redirect when the store fails during a callback.
  internal_server_error: STORE_UNAVAILABLE_MESSAGE,
  account_not_linked:
    "An account with this email already exists and is not linked to that provider. Sign in with your existing method.",
};

const UNKNOWN_ERROR_MESSAGE = "Sign-in did not complete. Try again.";

// The page's words that `karst/catalog`'s `SignInForm` shows too. It keeps copies, which a shared table
// test keeps equal.

/** Shown alone while the view is `blocked`. */
export const SIGN_IN_NO_ADMIN_MESSAGE =
  "This project has no admin yet. Open the admin link printed in the terminal where `karst start` is running to create the admin account.";
/** The Name input's hint, after what precedes it on each form. */
export const BLANK_NAME_HINT = "Leave blank and other members see your email.";
export const SIGN_IN_UNREACHABLE_MESSAGE =
  "Could not reach the server. Check the connection and try again.";
export const SIGN_IN_NO_SESSION_MESSAGE =
  "The server accepted the request but no session was started.";

/** The notice over the forms while an invite or admin link is held. */
export function inviteHeldNotice(view: Pick<SignInView, "adminExists" | "methods">): string {
  const how = view.methods.emailCode
    ? "Enter your email to get a code"
    : "Create an account to use it";
  return view.adminExists
    ? `You have an invite. ${how}.`
    : `Admin link accepted. ${how}: this account will administer this project.`;
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/gu,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

/**
 * The text for JSON inside a script element: `<` and `>` cannot close the element or open a comment,
 * and U+2028/U+2029 cannot end a line in a script that reads it.
 */
function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>&\p{Zl}\p{Zp}]/gu,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * `return` is where the visitor lands after signing in, and the page passes it to the library as
 * `callbackURL`, so anything the library's `isSafeRelativeURL` refuses here would turn every OIDC
 * button into a 403. That rule is not exported, so this repeats it: a single leading `/`, no
 * backslash or control character, no encoded separator in the path. It goes further in two ways. No
 * whitespace, and no path that normalises to `//`, as `/.//evil.example` does: the library accepts
 * that, and the browser would land on a path that reads as another host's.
 */
export function validReturnPath(url: URL): string | undefined {
  const value = url.searchParams.get("return");
  if (
    value === null ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    /[\p{Cc}\s]/u.test(value)
  ) {
    return undefined;
  }
  const pathEnd = value.search(/[?#]/u);
  if (/%2f|%5c/iu.test(pathEnd === -1 ? value : value.slice(0, pathEnd))) return undefined;
  return new URL(value, url.origin).pathname.startsWith("//") ? undefined : value;
}

function refusalText(page: SignInPageRequest): string {
  if (page.refusal !== undefined) return `${SIGN_IN_MESSAGES[page.refusal]} (${page.refusal})`;
  const error = page.url.searchParams.get("error");
  if (error === null || error === "") return "";
  return Object.hasOwn(SIGN_IN_MESSAGES, error)
    ? `${SIGN_IN_MESSAGES[error]} (${error})`
    : UNKNOWN_ERROR_MESSAGE;
}

const STYLE = `
:root { color-scheme: light dark; --line: color-mix(in srgb, CanvasText 30%, transparent); --bad: #b3261e; }
@media (prefers-color-scheme: dark) { :root { --bad: #ff9a92; } }
body { margin: 0; font: 16px/1.5 system-ui, sans-serif; background: Canvas; color: CanvasText; }
main { max-width: 26rem; margin: 0 auto; padding: 1.5rem 16px 3rem; }
h1 { font-size: 1.4rem; margin: 0 0 1rem; }
h2 { font-size: 1rem; margin: 1.5rem 0 0.5rem; }
p { margin: 0 0 1rem; }
label { display: block; margin: 0 0 0.75rem; }
input { display: block; width: 100%; box-sizing: border-box; margin-top: 0.25rem; padding: 0.55rem 0.6rem; font: inherit; color: FieldText; background: Field; border: 1px solid var(--line); border-radius: 4px; }
button { font: inherit; padding: 0.55rem 0.9rem; color: ButtonText; background: ButtonFace; border: 1px solid var(--line); border-radius: 4px; cursor: pointer; }
button:disabled { opacity: 0.6; cursor: default; }
button[aria-pressed="true"] { border-color: CanvasText; font-weight: 600; }
.modes, .actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0 0 1rem; }
.providers { display: grid; gap: 0.5rem; }
.hint { display: block; font-size: 0.875rem; opacity: 0.8; }
.notice { margin: 0 0 1rem; padding: 0.5rem 0.75rem; border-left: 4px solid var(--bad); overflow-wrap: anywhere; }
.info { border-left: 4px solid var(--line); }
[hidden] { display: none !important; }
`;

const SCRIPT = `
"use strict";
(() => {
  const config = JSON.parse(document.getElementById("config").textContent);
  const $ = (id) => document.getElementById(id);
  const notice = $("notice");
  let mode = config.mode;
  let busy = false;

  class Failure extends Error {
    constructor(message, code) {
      super(message);
      this.code = code;
    }
  }

  function say(text) {
    notice.textContent = text;
    notice.hidden = text === "";
  }

  function describe(response, data) {
    const message = data && typeof data.message === "string" ? data.message : "";
    const code = data && typeof data.code === "string" ? data.code : "";
    if (message !== "" && code !== "") return message + " (" + code + ")";
    if (message !== "" || code !== "") return message || code;
    return "The server answered " + response.status + ".";
  }

  async function api(path, method, body) {
    let response;
    try {
      response = await fetch("/__karst/auth" + path, {
        method,
        credentials: "same-origin",
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Failure(${JSON.stringify(SIGN_IN_UNREACHABLE_MESSAGE)});
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) throw new Failure(describe(response, data), data ? data.code : undefined);
    return data;
  }

  async function run(work) {
    if (busy) return;
    busy = true;
    say("");
    for (const button of document.querySelectorAll("button")) button.disabled = true;
    try {
      await work();
    } catch (error) {
      say(error instanceof Failure ? error.message : "Something went wrong: " + error.message);
    } finally {
      busy = false;
      for (const button of document.querySelectorAll("button")) button.disabled = false;
    }
  }

  async function finish() {
    const session = await api("/get-session", "GET");
    if (session && session.user) {
      location.assign(config.next);
      return true;
    }
    return false;
  }

  async function finishOrFail() {
    if (!(await finish())) {
      throw new Failure(${JSON.stringify(SIGN_IN_NO_SESSION_MESSAGE)});
    }
  }

  const choose = $("choose");
  const enter = $("code-enter");
  const addPassword = $("set-password");

  function showCodeForm(email) {
    enter.elements.email.value = email;
    $("code-hint").textContent = "If " + email + " can sign in here, a code is on its way to it.";
    choose.hidden = true;
    enter.hidden = false;
    enter.elements.code.focus();
  }

  function setMode(next) {
    mode = next;
    for (const button of document.querySelectorAll("[data-mode]")) {
      button.setAttribute("aria-pressed", String(button.dataset.mode === next));
    }
    $("password-submit").textContent = next === "sign-up" ? "Create account" : "Sign in";
    const name = $("sign-up-name");
    if (name) name.hidden = next !== "sign-up";
    $("password-form").elements.password.autocomplete =
      next === "sign-up" ? "new-password" : "current-password";
  }

  for (const button of document.querySelectorAll("[data-mode]")) {
    button.addEventListener("click", () => {
      setMode(button.dataset.mode);
      say("");
    });
  }
  setMode(mode);

  $("password-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      const email = event.target.elements.email.value.trim();
      const password = event.target.elements.password.value;
      if (mode === "sign-up") {
        const name = event.target.elements.name.value.trim();
        await api("/sign-up/email", "POST", { email, password, name });
      } else {
        await api("/sign-in/email", "POST", { email, password });
      }
      await finishOrFail();
    });
  });

  const send = $("code-send");
  if (send) {
    send.addEventListener("submit", (event) => {
      event.preventDefault();
      run(async () => {
        const email = send.elements.email.value.trim();
        await api("/email-otp/send-verification-otp", "POST", { email, type: "sign-in" });
        showCodeForm(email);
      });
    });
    enter.addEventListener("submit", (event) => {
      event.preventDefault();
      run(async () => {
        const email = enter.elements.email.value.trim();
        const otp = enter.elements.code.value.trim();
        // The library stores it only when this sign-in creates the account.
        const name = send.elements.name ? send.elements.name.value.trim() : "";
        await api("/sign-in/email-otp", "POST", { email, otp, name });
        // A failed look is no reason to hold up a sign-in that worked: the offer waits for next time.
        const accounts = await api("/list-accounts", "GET").catch(() => null);
        if (Array.isArray(accounts) && !accounts.some((one) => one.providerId === "credential")) {
          enter.hidden = true;
          addPassword.hidden = false;
          addPassword.elements.password.focus();
          return;
        }
        await finishOrFail();
      });
    });
    $("code-resend").addEventListener("click", () => {
      run(async () => {
        const email = enter.elements.email.value.trim();
        await api("/email-otp/send-verification-otp", "POST", { email, type: "sign-in" });
        say("If " + email + " can sign in here, a new code is on its way to it.");
      });
    });
    $("code-back").addEventListener("click", () => {
      say("");
      enter.hidden = true;
      choose.hidden = false;
    });
    addPassword.addEventListener("submit", (event) => {
      event.preventDefault();
      run(async () => {
        await api("/set-password", "POST", { newPassword: addPassword.elements.password.value });
        await finishOrFail();
      });
    });
    $("set-password-skip").addEventListener("click", () => run(finishOrFail));
  }

  for (const button of document.querySelectorAll("[data-provider]")) {
    button.addEventListener("click", () => {
      run(async () => {
        const data = await api("/sign-in/social", "POST", {
          provider: button.dataset.provider,
          callbackURL: config.next,
        });
        if (!data || typeof data.url !== "string" || !/^https?:/i.test(data.url)) {
          throw new Failure("The provider answered without an address to continue to.");
        }
        location.assign(data.url);
      });
    });
  }
})();
`;

const infoHtml = (text: string) => `<p class="notice info">${escapeHtml(text)}</p>`;

/** The one element the page reports into: server-rendered text first, then the script's `textContent`. */
const errorHtml = (text: string) =>
  `<p class="notice" id="notice" role="alert"${text === "" ? " hidden" : ""}>${escapeHtml(text)}</p>`;

/** The Name input of a form that can create an account. `maxlength` counts UTF-16 code units. */
const nameInputHtml = (id: string, hint: string, hidden: boolean) =>
  `<label id="${id}"${hidden ? " hidden" : ""}>Name` +
  `<input name="name" type="text" autocomplete="name" maxlength="${ACCOUNT_NAME_MAX_LENGTH}">` +
  `<span class="hint">${escapeHtml(hint)}</span></label>`;

function chooseHtml(view: SignInView): string {
  const { methods } = view;
  const parts: string[] = [];
  const signUpOffered = !methods.emailCode && view.canCreateAccount;
  // With mail on an account starts from a code, so there is only ever signing in with a password.
  // While no admin exists sign-in is offered with the link as well: a claim that failed part way
  // leaves the account made, whose sign-up now answers 422, and signing in holding the link is how
  // it finishes (`session.create.before` admits it and the claim follows).
  if (signUpOffered) {
    parts.push(
      '<div class="modes" role="group" aria-label="Account">' +
        '<button type="button" data-mode="sign-in" aria-pressed="true">Sign in</button>' +
        '<button type="button" data-mode="sign-up" aria-pressed="false">Create account</button>' +
        "</div>",
    );
  }
  // `method="post"`: with the script off or broken a plain submit must not put the password in the
  // URL. The POST answers 404.
  const passwordForm =
    '<form id="password-form" method="post">' +
    '<label>Email<input name="email" type="email" autocomplete="email" required></label>' +
    (signUpOffered ? nameInputHtml("sign-up-name", `Optional. ${BLANK_NAME_HINT}`, true) : "") +
    '<label>Password<input name="password" type="password" autocomplete="current-password" required></label>' +
    '<button type="submit" id="password-submit">Sign in</button>' +
    "</form>";
  parts.push(passwordForm);
  if (methods.emailCode) {
    const codeForm =
      `<h2>${view.canCreateAccount ? "Email code: sign in or create an account" : "Email code"}</h2>` +
      '<form id="code-send" method="post">' +
      '<label>Email<input name="email" type="email" autocomplete="email" required></label>' +
      (view.canCreateAccount
        ? nameInputHtml(
            "code-name",
            `Optional, used only for a new account. ${BLANK_NAME_HINT}`,
            false,
          )
        : "") +
      '<button type="submit">Send code</button>' +
      "</form>";
    if (view.inviteHeld) parts.unshift(codeForm);
    else parts.push(codeForm);
  }
  if (methods.oidc.length > 0) {
    parts.push(
      '<h2>Single sign-on</h2><div class="providers">' +
        methods.oidc
          .map(
            (id) =>
              `<button type="button" data-provider="${escapeHtml(id)}">Continue with ${escapeHtml(id)}</button>`,
          )
          .join("") +
        "</div>",
    );
  }
  return parts.join("");
}

const CODE_FORMS_HTML =
  '<form id="code-enter" method="post" hidden>' +
  '<p id="code-hint"></p>' +
  '<label>Email<input name="email" type="email" autocomplete="email" required></label>' +
  '<label>Code<input name="code" inputmode="numeric" autocomplete="one-time-code" required></label>' +
  '<div class="actions"><button type="submit" id="code-submit">Sign in</button>' +
  '<button type="button" id="code-resend">Send a new code</button>' +
  '<button type="button" id="code-back">Back</button></div>' +
  "</form>" +
  '<form id="set-password" method="post" hidden>' +
  "<p>You are signed in. Set a password to sign in without a code next time, or keep using codes.</p>" +
  '<label>Password<input name="password" type="password" autocomplete="new-password" required></label>' +
  '<div class="actions"><button type="submit">Set password</button>' +
  '<button type="button" id="set-password-skip">Skip</button></div>' +
  "</form>";

function nonce(): string {
  return Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(16))).toString("base64");
}

export function signInPageResponse(view: SignInView, page: SignInPageRequest): Response {
  const scriptNonce = nonce();
  const next = validReturnPath(page.url) ?? "/";
  const refusal = refusalText(page);
  const body: string[] = ["<h1>Sign in</h1>"];
  body.push(errorHtml(refusal));
  let script = "";
  if (view.blocked) {
    body.push(infoHtml(SIGN_IN_NO_ADMIN_MESSAGE));
  } else {
    if (view.inviteHeld) body.push(infoHtml(inviteHeldNotice(view)));
    body.push(`<div id="choose">${chooseHtml(view)}</div>`);
    if (view.methods.emailCode) body.push(CODE_FORMS_HTML);
    const config = {
      next,
      mode: view.inviteHeld && !view.methods.emailCode ? "sign-up" : "sign-in",
    };
    body.push(`<script type="application/json" id="config">${jsonForScript(config)}</script>`);
    script = `<script nonce="${scriptNonce}">${SCRIPT}</script>`;
  }
  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="referrer" content="no-referrer"><title>Sign in</title>' +
    `<style nonce="${scriptNonce}">${STYLE}</style></head><body><main>${body.join("")}</main>${script}</body></html>`;
  return new Response(html, {
    status: page.refusal === undefined ? 200 : 400,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": [
        "default-src 'none'",
        `style-src 'nonce-${scriptNonce}'`,
        `script-src 'nonce-${scriptNonce}'`,
        "connect-src 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
      ].join("; "),
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}
