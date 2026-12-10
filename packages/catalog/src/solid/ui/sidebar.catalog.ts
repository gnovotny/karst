import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Sidebar: {
      description: "Responsive sidebar surface that consumes SidebarProvider state.",
      guidance:
        "Place inside SidebarProvider. Desktop collapse mode and mobile Sheet behavior are selected automatically from provider state.",
    },
    SidebarContent: {
      description: "Scrollable main content region of a sidebar.",
      guidance:
        "Place inside Sidebar between optional header and footer regions; populate it with SidebarGroup parts.",
    },
    SidebarFooter: {
      description: "Footer region for persistent sidebar controls.",
      guidance: "Place near the end of Sidebar.",
    },
    SidebarGroup: {
      description: "Structured group within sidebar content.",
      guidance: "Place inside SidebarContent and compose label, action, and group content.",
    },
    SidebarGroupAction: {
      description: "Compact action associated with a sidebar group.",
      guidance: "Place inside SidebarGroup alongside its label and content.",
    },
    SidebarGroupContent: {
      description: "Body region for a sidebar group.",
      guidance: "Place inside SidebarGroup and commonly nest SidebarMenu.",
    },
    SidebarGroupLabel: {
      description: "Heading label for a sidebar group.",
      guidance: "Place inside SidebarGroup before SidebarGroupContent.",
    },
    SidebarHeader: {
      description: "Header region for persistent sidebar controls.",
      guidance: "Place near the start of Sidebar.",
    },
    SidebarInput: {
      description: "Sidebar-styled text input with its TextField context included.",
      guidance:
        "Place in SidebarHeader, SidebarContent, or another sidebar region; it creates its own TextField wrapper.",
    },
    SidebarInset: {
      description: "Main-content surface aligned beside an inset sidebar.",
      guidance: "Place as a sibling of Sidebar within SidebarProvider.",
    },
    SidebarMenu: {
      description: "List container for sidebar menu items.",
      guidance: "Place inside SidebarGroupContent and populate it with SidebarMenuItem children.",
    },
    SidebarMenuAction: {
      description: "Secondary action positioned on a sidebar menu item.",
      guidance:
        "Place inside SidebarMenuItem alongside SidebarMenuButton; it can reveal only on hover and focus.",
    },
    SidebarMenuBadge: {
      description: "Non-interactive badge positioned on a sidebar menu item.",
      guidance: "Place inside SidebarMenuItem alongside SidebarMenuButton.",
    },
    SidebarMenuButton: {
      description: "Primary action or link for a sidebar menu item.",
      guidance:
        'Place inside SidebarMenuItem. Set isActive on the current page\'s row, and aria-current="page" when the row is a link. Put an icon first, then the label in a span. Optional tooltip content is shown only while a desktop icon sidebar is collapsed.',
    },
    SidebarMenuItem: {
      description: "Positioning list item for a sidebar menu button and its accessories.",
      guidance:
        "Place inside SidebarMenu and nest button, action, badge, skeleton, or submenu parts as needed.",
    },
    SidebarMenuSkeleton: {
      description: "Loading placeholder for one sidebar menu item.",
      guidance:
        "Place inside SidebarMenuItem; its text width is randomized once and an icon placeholder is optional.",
    },
    SidebarMenuSub: {
      description: "Nested list within a sidebar menu item.",
      guidance: "Place inside SidebarMenuItem and populate it with SidebarMenuSubItem children.",
    },
    SidebarMenuSubButton: {
      description: "Link-style control for one nested sidebar menu item.",
      guidance:
        'Place inside SidebarMenuSubItem. Set isActive on the current page\'s row, and aria-current="page" when it is a link.',
    },
    SidebarMenuSubItem: {
      description: "List item inside a nested sidebar menu.",
      guidance: "Place inside SidebarMenuSub and nest SidebarMenuSubButton.",
    },
    SidebarProvider: {
      description: "Context and layout root for responsive sidebar state.",
      guidance:
        "Wrap Sidebar, SidebarInset, triggers, and rails with this provider. It handles desktop state, mobile state, the keyboard shortcut, and persistence cookie.",
    },
    SidebarRail: {
      description: "Edge rail that toggles sidebar collapse state.",
      guidance:
        "Place inside Sidebar while remaining under SidebarProvider; it is available on non-mobile layouts.",
    },
    SidebarSeparator: {
      description: "Sidebar-themed separator between regions.",
      guidance: "Place inside Sidebar.",
    },
    SidebarTrigger: {
      description: "Button that toggles the active desktop or mobile sidebar state.",
      guidance: "Place anywhere under SidebarProvider, commonly in adjacent page chrome.",
    },
  },
  family: {
    id: "family/sidebar",
    title: "Sidebar",
    root: "SidebarProvider",
    members: [
      {
        exportName: "SidebarProvider",
      },
      {
        exportName: "Sidebar",
        ancestors: ["SidebarProvider"],
      },
      {
        exportName: "SidebarTrigger",
        ancestors: ["SidebarProvider"],
      },
      {
        exportName: "SidebarInset",
        ancestors: ["SidebarProvider"],
      },
      {
        exportName: "SidebarRail",
        ancestors: ["SidebarProvider", "Sidebar"],
      },
      {
        exportName: "SidebarHeader",
        ancestors: ["SidebarProvider", "Sidebar"],
      },
      {
        exportName: "SidebarInput",
        ancestors: ["SidebarProvider", "Sidebar"],
      },
      {
        exportName: "SidebarSeparator",
        ancestors: ["SidebarProvider", "Sidebar"],
      },
      {
        exportName: "SidebarContent",
        ancestors: ["SidebarProvider", "Sidebar"],
      },
      {
        exportName: "SidebarFooter",
        ancestors: ["SidebarProvider", "Sidebar"],
      },
      {
        exportName: "SidebarGroup",
        ancestors: ["SidebarProvider", "Sidebar", "SidebarContent"],
      },
      {
        exportName: "SidebarGroupLabel",
        ancestors: ["SidebarProvider", "Sidebar", "SidebarContent", "SidebarGroup"],
      },
      {
        exportName: "SidebarGroupAction",
        ancestors: ["SidebarProvider", "Sidebar", "SidebarContent", "SidebarGroup"],
      },
      {
        exportName: "SidebarGroupContent",
        ancestors: ["SidebarProvider", "Sidebar", "SidebarContent", "SidebarGroup"],
      },
      {
        exportName: "SidebarMenu",
        ancestors: [
          "SidebarProvider",
          "Sidebar",
          "SidebarContent",
          "SidebarGroup",
          "SidebarGroupContent",
        ],
      },
      {
        exportName: "SidebarMenuItem",
        ancestors: [
          "SidebarProvider",
          "Sidebar",
          "SidebarContent",
          "SidebarGroup",
          "SidebarGroupContent",
          "SidebarMenu",
        ],
      },
      {
        exportName: "SidebarMenuButton",
        ancestors: [
          "SidebarProvider",
          "Sidebar",
          "SidebarContent",
          "SidebarGroup",
          "SidebarGroupContent",
          "SidebarMenu",
          "SidebarMenuItem",
        ],
      },
      {
        exportName: "SidebarMenuAction",
        ancestors: [
          "SidebarProvider",
          "Sidebar",
          "SidebarContent",
          "SidebarGroup",
          "SidebarGroupContent",
          "SidebarMenu",
          "SidebarMenuItem",
        ],
      },
      {
        exportName: "SidebarMenuBadge",
        ancestors: [
          "SidebarProvider",
          "Sidebar",
          "SidebarContent",
          "SidebarGroup",
          "SidebarGroupContent",
          "SidebarMenu",
          "SidebarMenuItem",
        ],
      },
      {
        exportName: "SidebarMenuSkeleton",
        ancestors: [
          "SidebarProvider",
          "Sidebar",
          "SidebarContent",
          "SidebarGroup",
          "SidebarGroupContent",
          "SidebarMenu",
          "SidebarMenuItem",
        ],
      },
      {
        exportName: "SidebarMenuSub",
        ancestors: [
          "SidebarProvider",
          "Sidebar",
          "SidebarContent",
          "SidebarGroup",
          "SidebarGroupContent",
          "SidebarMenu",
          "SidebarMenuItem",
        ],
      },
      {
        exportName: "SidebarMenuSubItem",
        ancestors: [
          "SidebarProvider",
          "Sidebar",
          "SidebarContent",
          "SidebarGroup",
          "SidebarGroupContent",
          "SidebarMenu",
          "SidebarMenuItem",
          "SidebarMenuSub",
        ],
      },
      {
        exportName: "SidebarMenuSubButton",
        ancestors: [
          "SidebarProvider",
          "Sidebar",
          "SidebarContent",
          "SidebarGroup",
          "SidebarGroupContent",
          "SidebarMenu",
          "SidebarMenuItem",
          "SidebarMenuSub",
          "SidebarMenuSubItem",
        ],
      },
    ],
    description:
      "Responsive application sidebar with provider-owned state, desktop and mobile surfaces, structured regions, menus, and nested menu parts.",
    guidance:
      "SidebarProvider is the context root. Sidebar and SidebarInset are provider children; sidebar regions contain groups and menus, whose items own actions, badges, buttons, and nested lists.",
    section: "Layout and navigation",
    directoryOrder: 10,
  },
  example: `import { SidebarProvider, Sidebar, SidebarContent, SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuItem, SidebarMenuButton, SidebarTrigger } from "karst/catalog";

export function SidebarExample() {
  return (
    <SidebarProvider>
      <Sidebar><SidebarContent><SidebarGroup>
        <SidebarGroupLabel>Navigation</SidebarGroupLabel>
        <SidebarMenu><SidebarMenuItem><SidebarMenuButton as="a" href="/">Home</SidebarMenuButton></SidebarMenuItem></SidebarMenu>
      </SidebarGroup></SidebarContent></Sidebar>
      <main><SidebarTrigger /><p>Page content</p></main>
    </SidebarProvider>
  );
}
`,
  probe: {
    text: "Navigation",
  },
});
