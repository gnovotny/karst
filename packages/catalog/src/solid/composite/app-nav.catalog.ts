import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    AppNav: {
      description:
        "Application navigation: a sidebar, a bar across the top, or both on wide screens, and a top bar with a menu sheet on narrow ones.",
      guidance:
        'Pass items and currentPath. title defaults to the name the entry records with provideApp; pass it only for another text, and with neither the bar shows no title. Each item is { label, href } with an optional icon: any @lucide/solid icon component, for example import { Inbox } from "@lucide/solid" and { label: "Inbox", href: "/inbox", icon: Inbox }. No icon renders when it is absent. Links are plain anchors, so a Router handles navigation; choosing one closes the narrow-screen sheet. currentPath is an accessor of the current pathname, such as () => location.pathname. The link whose href equals it gets aria-current="page"; / matches only exactly, and any other href also matches its sub-paths at segment boundaries (/task is current on /task/abc, not on /tasks). Set footer to an element shown once, at the foot of the sidebar on wide screens and at the end of the narrow top bar (with a header layout, the bar\'s end at every width), such as the UserMenu template. Place it beside the page outlet, not around it. With the default sidebar layout, use a container that stacks on narrow screens: <div class="flex flex-col md:flex-row"><AppNav ... /><main class="flex-1">...</main></div>. Without layout, the navLayout the entry records with provideApp decides, else sidebar. Set layout to "header" for a bar across the top holding the title, the links in a row and footer, or "header-sidebar" for that bar holding the title and footer above a sidebar of the links; on narrow screens both are the top bar with its menu sheet. A header layout renders no box of its own: its bar, its sidebar and provideApp\'s footer text become items of the container, so make the container a grid as the AppShell template does: <div class="grid min-h-svh grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] md:grid-cols-[auto_minmax(0,1fr)]"> for header-sidebar, without the md: class for header.',
      relatedExports: ["Sidebar", "SidebarMenuButton", "UserMenuView"],
      section: "Layout and navigation",
    },
  },
});
