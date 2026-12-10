import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
} from "./sidebar";

const meta = {
  title: "Catalog/Sidebar",
  component: Sidebar,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Sidebar>;

export default meta;

const icon = (path: string) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d={path} />
  </svg>
);

const Example = (props: {
  readonly variant?: "sidebar" | "floating" | "inset";
  readonly collapsible?: "offcanvas" | "icon" | "none";
  readonly defaultOpen?: boolean;
}) => (
  <SidebarProvider defaultOpen={props.defaultOpen ?? true}>
    <Sidebar variant={props.variant ?? "sidebar"} collapsible={props.collapsible ?? "offcanvas"}>
      <SidebarHeader>
        <div class="grid gap-2 group-data-[collapsible=icon]:hidden">
          <span class="px-2 text-sm font-semibold">Acme</span>
          <SidebarInput placeholder="Search" aria-label="Search" />
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Workspace</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton as="a" href="#home" isActive aria-current="page" tooltip="Home">
                  {icon("M3 12l9 -9l9 9M5 10v10h14v-10")}
                  <span>Home</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton as="a" href="#orders" tooltip="Orders">
                  {icon("M4 4h16v16h-16z")}
                  <span>Orders</span>
                </SidebarMenuButton>
                <SidebarMenuBadge>12</SidebarMenuBadge>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton as="a" href="#customers" tooltip="Customers">
                  {icon(
                    "M9 7m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0M3 21v-2a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v2",
                  )}
                  <span>Customers</span>
                </SidebarMenuButton>
                <SidebarMenuSub>
                  <SidebarMenuSubItem>
                    <SidebarMenuSubButton href="#active" isActive>
                      <span>Active</span>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                  <SidebarMenuSubItem>
                    <SidebarMenuSubButton href="#archived">
                      <span>Archived</span>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                </SidebarMenuSub>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton disabled tooltip="Reports">
                  {icon("M12 3v18M3 12h18")}
                  <span>Reports</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarSeparator />
        <SidebarGroup>
          <SidebarGroupLabel>Settings</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton as="a" href="#team" tooltip="Team">
                  {icon("M12 8a4 4 0 1 0 0.01 0M4 20c1 -4 4 -6 8 -6s7 2 8 6")}
                  <span>Team</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton variant="outline" tooltip="Invite">
              {icon("M12 5v14M5 12h14")}
              <span>Invite people</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
    <SidebarInset>
      <header class="flex h-12 items-center gap-2 border-b px-3">
        <SidebarTrigger />
        <span class="text-sm font-medium">Home</span>
      </header>
      <div class="p-6 text-sm text-muted-foreground">Page content.</div>
    </SidebarInset>
  </SidebarProvider>
);

/** The default sidebar: current page, hover, a badge, a submenu, a disabled row and an outline row. */
export const Default: StoryObj<typeof meta> = { render: () => <Example /> };

/** Collapsed to icons; a row's tooltip names it. Toggle with the trigger, the rail or Ctrl/Cmd+B. */
export const CollapsedToIcons: StoryObj<typeof meta> = {
  render: () => <Example collapsible="icon" defaultOpen={false} />,
};

/** The inset variant: the page is a card on the sidebar's canvas. */
export const Inset: StoryObj<typeof meta> = { render: () => <Example variant="inset" /> };

/** The floating variant: the sidebar is a bordered card. */
export const Floating: StoryObj<typeof meta> = { render: () => <Example variant="floating" /> };
