import { onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { AUTH_BASE_PATH, SIGN_IN_VIEW_PATH, type SignInView } from "./gateway-auth";
import { SignInForm } from "./sign-in-form";

const meta = { title: "Catalog/Composite/SignInForm" } satisfies Meta;

export default meta;

const PASSWORD_ONLY: SignInView = {
  methods: { emailCode: false, oidc: [] },
  signup: "invite",
  adminExists: true,
  inviteHeld: false,
  blocked: false,
  canCreateAccount: false,
};

type Answer = { readonly status: number; readonly body?: unknown; readonly delay?: number };

/**
 * Answers the gateway's sign-in routes the way `@karst/auth` does (`packages/catalog/test/
 * sign-in-form.test.tsx` drives the real gateway): the view, then each route by its path. A route
 * with no answer here waits forever, so its button stays `loading`.
 */
const stubGateway = (view: Answer, routes: Readonly<Record<string, Answer>> = {}) => {
  const real = globalThis.fetch;
  const reply = async (answer: Answer | undefined): Promise<Response> => {
    if (answer === undefined) return new Promise(() => {});
    if (answer.delay !== undefined)
      await new Promise((resolve) => setTimeout(resolve, answer.delay));
    return answer.body === undefined
      ? new Response("Service Unavailable", { status: answer.status })
      : Response.json(answer.body, { status: answer.status });
  };
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, location.href).pathname;
    if (path === SIGN_IN_VIEW_PATH) return reply(view);
    if (path.startsWith(AUTH_BASE_PATH)) return reply(routes[path.slice(AUTH_BASE_PATH.length)]);
    return real(input, init);
  };
  onCleanup(() => {
    globalThis.fetch = real;
  });
};

/** Types `value` into the input labelled `label`, then clicks the button named `button`. */
const fillAndSubmit = (fields: Readonly<Record<string, string>>, button: string) => {
  setTimeout(() => {
    for (const [label, value] of Object.entries(fields)) {
      const labelElement = [...document.querySelectorAll("label")].find(
        (element) => element.textContent?.trim() === label,
      );
      const input = labelElement?.htmlFor
        ? document.getElementById(labelElement.htmlFor)
        : undefined;
      if (!(input instanceof HTMLInputElement)) continue;
      input.value = value;
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
    setTimeout(() => {
      [...document.querySelectorAll<HTMLButtonElement>("button")]
        .find((element) => element.textContent?.trim() === button)
        ?.click();
    }, 50);
  }, 300);
};

const Frame = (props: { readonly children: unknown }) => (
  <div class="p-8">{props.children as never}</div>
);

/** Email and password, the default project. */
export const Password: StoryObj<typeof meta> = {
  render: () => {
    stubGateway({ status: 200, body: PASSWORD_ONLY });
    return (
      <Frame>
        <SignInForm />
      </Frame>
    );
  },
};

/** Open sign-up: the Sign in / Create account switch over the password form. */
export const SignUpOffered: StoryObj<typeof meta> = {
  render: () => {
    stubGateway({
      status: 200,
      body: { ...PASSWORD_ONLY, signup: "open", canCreateAccount: true },
    });
    return (
      <Frame>
        <SignInForm />
      </Frame>
    );
  },
};

/** Email codes and single sign-on, with an invite held. */
export const CodeAndSso: StoryObj<typeof meta> = {
  render: () => {
    stubGateway({
      status: 200,
      body: {
        ...PASSWORD_ONLY,
        methods: { emailCode: true, oidc: ["github", "google"] },
        inviteHeld: true,
        canCreateAccount: true,
      },
    });
    return (
      <Frame>
        <SignInForm />
      </Frame>
    );
  },
};

/** A password sign-in in progress: its button shows `loading`. */
export const SigningIn: StoryObj<typeof meta> = {
  render: () => {
    stubGateway({ status: 200, body: PASSWORD_ONLY });
    fillAndSubmit({ Email: "sam@example.com", Password: "correct horse" }, "Sign in");
    return (
      <Frame>
        <SignInForm />
      </Frame>
    );
  },
};

/** A refused sign-in: the error notice over the form. */
export const Refused: StoryObj<typeof meta> = {
  render: () => {
    stubGateway(
      { status: 200, body: PASSWORD_ONLY },
      {
        "/sign-in/email": {
          status: 401,
          body: { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" },
          delay: 100,
        },
      },
    );
    fillAndSubmit({ Email: "sam@example.com", Password: "wrong" }, "Sign in");
    return (
      <Frame>
        <SignInForm />
      </Frame>
    );
  },
};

/** The code stage after a code was sent. */
export const CodeSent: StoryObj<typeof meta> = {
  render: () => {
    stubGateway(
      { status: 200, body: { ...PASSWORD_ONLY, methods: { emailCode: true, oidc: [] } } },
      { "/email-otp/send-verification-otp": { status: 200, body: { success: true }, delay: 0 } },
    );
    setTimeout(() => {
      const label = [...document.querySelectorAll("label")].filter(
        (element) => element.textContent?.trim() === "Email",
      )[1];
      const input = label?.htmlFor ? document.getElementById(label.htmlFor) : null;
      if (input instanceof HTMLInputElement) {
        input.value = "sam@example.com";
        input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      }
      setTimeout(() => {
        [...document.querySelectorAll<HTMLButtonElement>("button")]
          .find((element) => element.textContent?.trim() === "Send code")
          ?.click();
      }, 50);
    }, 300);
    return (
      <Frame>
        <SignInForm />
      </Frame>
    );
  },
};

/** Sends a code to sam@example.com, then types `code` into the code field, which sends it. */
const sendThenType = (code: string) => {
  setTimeout(() => {
    const label = [...document.querySelectorAll("label")].filter(
      (element) => element.textContent?.trim() === "Email",
    )[1];
    const input = label?.htmlFor ? document.getElementById(label.htmlFor) : null;
    if (input instanceof HTMLInputElement) {
      input.value = "sam@example.com";
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
    setTimeout(() => {
      [...document.querySelectorAll<HTMLButtonElement>("button")]
        .find((element) => element.textContent?.trim() === "Send code")
        ?.click();
    }, 50);
  }, 300);
  setTimeout(() => {
    const label = [...document.querySelectorAll("label")].find(
      (element) => element.textContent?.trim() === "Code",
    );
    const input = label?.htmlFor ? document.getElementById(label.htmlFor) : null;
    if (!(input instanceof HTMLInputElement)) return;
    input.value = code;
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  }, 900);
};

const CODE_VIEW: Answer = {
  status: 200,
  body: { ...PASSWORD_ONLY, methods: { emailCode: true, oidc: [] } },
};
const SENT: Answer = { status: 200, body: { success: true }, delay: 0 };

/** A complete code being checked: dimmed digits, Sign in loading. */
export const CodeVerifying: StoryObj<typeof meta> = {
  render: () => {
    stubGateway(CODE_VIEW, { "/email-otp/send-verification-otp": SENT });
    sendThenType("482913");
    return (
      <Frame>
        <SignInForm />
      </Frame>
    );
  },
};

/** A refused code: the slots turn to the danger edge and the notice says why. */
export const CodeRefused: StoryObj<typeof meta> = {
  render: () => {
    stubGateway(CODE_VIEW, {
      "/email-otp/send-verification-otp": SENT,
      "/sign-in/email-otp": {
        status: 400,
        body: { code: "INVALID_OTP", message: "Invalid OTP" },
        delay: 200,
      },
    });
    sendThenType("000000");
    return (
      <Frame>
        <SignInForm />
      </Frame>
    );
  },
};

/** Reading the view. */
export const Loading: StoryObj<typeof meta> = {
  render: () => {
    stubGateway({ status: 200, body: PASSWORD_ONLY, delay: 3_600_000 });
    return (
      <Frame>
        <SignInForm />
      </Frame>
    );
  },
};

/** The view could not be read: the error and a link to the gateway's page. */
export const Unavailable: StoryObj<typeof meta> = {
  render: () => {
    stubGateway({ status: 503 });
    return (
      <Frame>
        <SignInForm />
      </Frame>
    );
  },
};

/** No admin yet: no form can succeed. */
export const Blocked: StoryObj<typeof meta> = {
  render: () => {
    stubGateway({
      status: 200,
      body: { ...PASSWORD_ONLY, adminExists: false, blocked: true },
    });
    return (
      <Frame>
        <SignInForm />
      </Frame>
    );
  },
};
