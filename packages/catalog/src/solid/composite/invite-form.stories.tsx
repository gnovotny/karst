import { onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { ACCOUNTS_COMMANDS_PATH } from "./gateway-auth";
import { InviteForm } from "./invite-form";

const meta = { title: "Catalog/Composite/InviteForm" } satisfies Meta;

export default meta;

/**
 * Answers the accounts command route as the gateway does for an admin
 * (`packages/catalog/test/auth-composites.test.tsx` drives the real one): `status` succeeds,
 * `create-invite` returns a link after `delay`, or `failure` as the role-required refusal (KST_ROLE_REQUIRED).
 */
const stubAccounts = (options: { readonly failure?: string; readonly delay?: number } = {}) => {
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.endsWith(ACCOUNTS_COMMANDS_PATH)) return real(input, init);
    const command = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
      kind?: string;
    };
    if (command.kind === "status") return Response.json({ users: [] });
    await new Promise((resolve) => setTimeout(resolve, options.delay ?? 300));
    if (options.failure !== undefined)
      return Response.json(
        { code: "KST_ROLE_REQUIRED", message: options.failure },
        { status: 403 },
      );
    return Response.json({ createdInvite: { link: "/__karst/invite?token=6f1c0a9e2b7d4c38" } });
  };
  onCleanup(() => {
    globalThis.fetch = real;
  });
};

const submitOnMount = () => {
  setTimeout(() => {
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Create invite")
      ?.click();
  }, 200);
};

/** An admin's form before an invite is made. */
export const Default: StoryObj<typeof meta> = {
  render: () => {
    stubAccounts();
    return (
      <div class="max-w-[480px] p-8">
        <InviteForm userId="u1" />
      </div>
    );
  },
};

/** Creating: the submit button shows `loading`. */
export const Creating: StoryObj<typeof meta> = {
  render: () => {
    stubAccounts({ delay: 60_000 });
    submitOnMount();
    return (
      <div class="max-w-[480px] p-8">
        <InviteForm userId="u1" />
      </div>
    );
  },
};

/** Created: the link, shown once, with Copy and Done. */
export const Created: StoryObj<typeof meta> = {
  render: () => {
    stubAccounts({ delay: 0 });
    submitOnMount();
    return (
      <div class="max-w-[480px] p-8">
        <InviteForm userId="u1" />
      </div>
    );
  },
};

/** A refused invite shows the gateway's message. */
export const Failure: StoryObj<typeof meta> = {
  render: () => {
    stubAccounts({ delay: 0, failure: "Role required: only an admin can create an invite." });
    submitOnMount();
    return (
      <div class="max-w-[480px] p-8">
        <InviteForm userId="u1" />
      </div>
    );
  },
};
