import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type { AccountsStatusV1 } from "../accounts-protocol";
import type { AccountsChannel, AccountsReply } from "./accounts-channel";
import { AccountsSection, AuthStatement } from "./accounts-panel";
import { TAB_BODY_CLASS } from "./settings-layout";

const meta = { title: "Helm/Accounts" } satisfies Meta;

export default meta;

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();

const STATUS: AccountsStatusV1 = {
  revision: 1,
  outcome: "status",
  callerId: "u1",
  accounts: [
    {
      id: "u1",
      email: "ada@example.com",
      name: "Ada",
      role: "admin",
      roles: ["editor"],
      createdAt: NOW - 30 * DAY,
      hasLiveSessions: true,
    },
    {
      id: "u2",
      email: "grace@example.com",
      name: "",
      role: "author",
      roles: [],
      createdAt: NOW - 10 * DAY,
      hasLiveSessions: true,
    },
    {
      id: "u3",
      email: "linus.with.a.long.address@example.com",
      name: "Linus",
      role: null,
      roles: ["viewer"],
      createdAt: NOW - 2 * DAY,
      hasLiveSessions: false,
    },
  ],
  invites: [
    {
      id: "i1",
      email: "new.person@example.com",
      role: "author",
      createdAt: NOW - DAY,
      expiresAt: NOW + 6 * DAY,
      usedAt: null,
    },
    {
      id: "i2",
      email: null,
      role: null,
      createdAt: NOW - 9 * DAY,
      expiresAt: NOW - 2 * DAY,
      usedAt: null,
    },
  ],
  appRoles: ["editor", "viewer"],
};

/** A channel that answers every command with `reply`, after `delay` ms. */
function fixtureChannel(reply: AccountsReply, delay = 0): AccountsChannel {
  const answer = (): Promise<AccountsReply> =>
    new Promise((resolve) => setTimeout(() => resolve(reply), delay));
  return {
    status: answer,
    setRole: answer,
    setAppRoles: answer,
    createInvite: answer,
    revokeInvite: answer,
    revokeSessions: answer,
  };
}

const frame = (content: () => unknown) => (
  <div
    class="flex min-h-0 flex-1 flex-col bg-sidebar text-sidebar-foreground font-sans"
    style={{ width: "520px", height: "100vh" }}
  >
    <div class={TAB_BODY_CLASS}>{content() as never}</div>
  </div>
);

/** An admin's view: three accounts with app roles, two invites and the new-invite row. */
export const Ready: StoryObj<typeof meta> = {
  render: () =>
    frame(() => (
      <>
        <AuthStatement
          auth={{
            lines: [
              "Signing in is required to use the application.",
              "Access rules bind every read and write of a collection that declares them.",
            ],
            collections: { open: ["notes", "drafts"], ruled: 3 },
          }}
        />
        <AccountsSection channel={fixtureChannel({ kind: "served", value: STATUS })} />
      </>
    )),
};

/** A just-created invite shows its link once, with Copy and Done. */
export const CreatedInvite: StoryObj<typeof meta> = {
  render: () =>
    frame(() => (
      <AccountsSection
        channel={fixtureChannel({
          kind: "served",
          value: { ...STATUS, createdInvite: { id: "i3", link: "/__karst/auth/invite?t=abc123" } },
        })}
      />
    )),
};

/** The first read failed: an error with Retry, never an empty list. */
export const ReadFailed: StoryObj<typeof meta> = {
  render: () =>
    frame(() => (
      <AccountsSection
        channel={fixtureChannel({
          kind: "unknown",
          message: "The accounts service did not answer.",
        })}
      />
    )),
};

/** The caller lost standing during use: one line says why. */
export const Closed: StoryObj<typeof meta> = {
  render: () => {
    let first = true;
    const channel = fixtureChannel({ kind: "served", value: STATUS });
    channel.status = () => {
      const reply: AccountsReply = first
        ? { kind: "served", value: STATUS }
        : {
            kind: "refused",
            diagnostics: [
              { code: "KST_SIGN_IN_REQUIRED", fault: "user", message: "Sign in to continue." },
            ],
          };
      first = false;
      return Promise.resolve(reply);
    };
    return frame(() => (
      <AccountsSection
        channel={channel}
        onReread={(read) => {
          setTimeout(read, 50);
        }}
      />
    ));
  },
};
