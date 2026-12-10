import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { UserMenuView } from "./user-menu-view";

const meta = { title: "Catalog/UserMenuView" } satisfies Meta;

export default meta;

// The view asks the gateway whether auth is on and posts sign-out; Storybook has no gateway, so the
// story answers those two requests.
const original = globalThis.fetch;
const gateway = (signOutStatus: number) => {
  globalThis.fetch = (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes("/__karst/")) return original(input, init);
    if (init?.method === "POST")
      return Promise.resolve(new Response("Sign-out is unavailable.", { status: signOutStatus }));
    return Promise.resolve(new Response("", { status: 200 }));
  };
};

/** Signed in: the avatar and name open a menu with the email and Sign out; Sign out fails here. */
export const SignedIn: StoryObj<typeof meta> = {
  render: () => {
    gateway(503);
    return (
      <div class="p-8">
        <UserMenuView user={{ id: "u1", name: "Sam Rivera", email: "sam@example.com" }} />
      </div>
    );
  },
};

/** Signed out with auth on: a Sign in link. */
export const SignedOut: StoryObj<typeof meta> = {
  render: () => {
    gateway(200);
    return (
      <div class="p-8">
        <UserMenuView user={null} signInPath="#sign-in" />
      </div>
    );
  },
};

/** The menu open, as the account row shows it at the foot of AppNav. */
export const MenuOpen: StoryObj<typeof meta> = {
  render: () => {
    gateway(503);
    return (
      <div class="w-64 p-8">
        <UserMenuView user={{ id: "u1", name: "Sam Rivera", email: "sam@example.com" }} />
      </div>
    );
  },
  play: async ({ canvasElement }) => {
    const trigger = canvasElement.querySelector<HTMLElement>('[data-user-menu="signed-in"] button');
    trigger?.focus();
    trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  },
};
