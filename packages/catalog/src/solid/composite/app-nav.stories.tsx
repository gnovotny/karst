import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { AppNav } from "./app-nav";

const meta = { title: "Catalog/AppNav", parameters: { layout: "fullscreen" } } satisfies Meta;

export default meta;

const Icon = (props: { class?: string }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    class={props.class}
  >
    <path d="M4 4h16v16h-16z" />
  </svg>
);

const items = [
  { label: "Dashboard", href: "/", icon: Icon },
  { label: "Orders", href: "/orders", icon: Icon },
  { label: "Customers", href: "/customers", icon: Icon },
  { label: "Settings", href: "/settings" },
];

/** The sidebar with the current page marked ("Orders" matches its sub-path); below md, a header bar whose trigger opens it as a sheet. */
export const Wide: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex min-h-svh flex-col md:flex-row">
      <AppNav title="Acme Shop" items={items} currentPath={() => "/orders/1042"} />
      <main class="flex-1 p-6 text-sm text-muted-foreground">Order #1042</main>
    </div>
  ),
};

const Account = () => (
  <div class="flex h-8 items-center gap-2 rounded-md px-2 text-sm font-medium">
    <span class="flex size-7 items-center justify-center rounded-full border bg-popover text-xs font-semibold text-muted-foreground">
      SR
    </span>
    Sam Rivera
  </div>
);

/** The account row at the foot of the sidebar (the footer slot AppShellNav fills with UserMenu). */
export const WithAccount: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex min-h-svh flex-col md:flex-row">
      <AppNav
        title="Acme Shop"
        items={items}
        currentPath={() => "/customers"}
        footer={<Account />}
      />
      <main class="flex-1 p-6 text-sm text-muted-foreground">Customers</main>
    </div>
  ),
};
