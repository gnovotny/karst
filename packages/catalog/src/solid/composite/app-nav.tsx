import type { JSX } from "@solidjs/web";
import type { Component } from "solid-js";
import { children, For, Show } from "solid-js";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "../ui/sidebar";
import { appName, appNavLayout, appText } from "../app-config";

type AppNavProps = {
  /** Text shown at the top of the navigation; the recorded app name (`provideApp`) when absent. */
  readonly title?: string;
  /**
   * Links in display order. `icon` is optional: any icon component, such as one from
   * `@lucide/solid`, rendered decorative before the label.
   */
  readonly items: readonly {
    readonly label: string;
    readonly href: string;
    readonly icon?: Component<{ class?: string }>;
  }[];
  /** Current location path; the matching link is marked as the current page. */
  readonly currentPath: () => string;
  /**
   * An element at the foot of the sidebar, and at the end of the narrow-screen top bar (a header
   * layout's bar at every width), such as the account's UserMenu.
   */
  readonly footer?: JSX.Element;
  /**
   * Where the navigation sits; when absent, the recorded app's `navLayout` (`provideApp`), else
   * `sidebar`. `sidebar`: a sidebar on wide screens. `header`: a bar
   * across the top with the title, the links and `footer`. `header-sidebar`: that bar with the title
   * and `footer` above a sidebar of the links. On narrow screens each is a top bar whose menu button
   * opens the links in a sheet. The header layouts render their root as `display: contents` with
   * `data-app-layout`, so their bar, sidebar and footer text are items of the container's grid.
   */
  readonly layout?: "sidebar" | "header" | "header-sidebar";
};

const withoutTrailingSlash = (path: string): string =>
  path.length > 1 ? path.replace(/\/+$/u, "") || "/" : path;

/** `/` matches only itself; any other href also matches its sub-paths at segment boundaries. */
const isCurrent = (href: string, path: string): boolean => {
  const target = withoutTrailingSlash(href);
  const current = withoutTrailingSlash(path);
  return target === "/" ? current === "/" : current === target || current.startsWith(`${target}/`);
};

// The links: a column, or with `row` a row of the bar's own links.
const NavMenu = (props: AppNavProps & { readonly row?: boolean }): JSX.Element => {
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarMenu class={props.row ? "w-auto flex-row" : undefined}>
      <For each={props.items}>
        {(item) => {
          const Icon = item.icon;
          const current = () => isCurrent(item.href, props.currentPath());
          return (
            <SidebarMenuItem>
              <SidebarMenuButton
                as="a"
                href={item.href}
                isActive={current()}
                aria-current={current() ? "page" : undefined}
                onClick={() => setOpenMobile(false)}
                class={props.row ? "w-auto" : undefined}
              >
                {Icon && <Icon aria-hidden="true" />}
                <span>{item.label}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        }}
      </For>
    </SidebarMenu>
  );
};

// A title row, 32 px rows, the column on the sidebar colour with a 1 px end border, and the
// account at the foot. On narrow screens the navigation is a Sheet and the account sits at the
// top bar's end.
const NavLayout = (props: AppNavProps): JSX.Element => {
  const { isMobile } = useSidebar();
  // Resolved once: the element moves between the top bar and the sidebar's foot, never twice.
  const footer = children(() => props.footer);
  const title = () => props.title ?? appName();
  // The recorded app's tagline under the title on wide screens, and its footer at the foot.
  const tagline = () => appText("tagline");
  const note = () => appText("footer");
  return (
    <>
      {/* CSS hides the bar on wide screens, so server-rendered narrow pages show it before hydration. */}
      <header class="flex h-12 w-full items-center gap-2 border-b bg-sidebar px-2 md:hidden">
        <SidebarTrigger />
        <span class="min-w-0 flex-1 truncate text-sm font-semibold">{title()}</span>
        <Show when={isMobile() && footer.toArray().length > 0}>
          <div class="ml-auto min-w-0 max-w-[50%]">{footer()}</div>
        </Show>
      </header>
      <Sidebar>
        <Show when={!isMobile()}>
          {/* A tagline's second line fits the 48 px row without the header's gap. */}
          <SidebarHeader class={`h-12 justify-center${tagline() ? " gap-0 py-1" : ""}`}>
            <span class="truncate px-2 text-sm font-semibold">{title()}</span>
            <Show when={tagline()}>
              <span class="truncate px-2 text-xs text-sidebar-foreground/70">{tagline()}</span>
            </Show>
          </SidebarHeader>
        </Show>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupContent>
              <NavMenu {...props} />
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <Show when={note() || (!isMobile() && footer.toArray().length > 0)}>
          <SidebarFooter>
            <Show when={!isMobile()}>{footer()}</Show>
            <Show when={note()}>
              <p class="px-2 text-xs text-sidebar-foreground/70">{note()}</p>
            </Show>
          </SidebarFooter>
        </Show>
      </Sidebar>
    </>
  );
};

// A 48 px bar across the top at every width: the title, then on wide screens the links (header), and
// the footer element at its end. On narrow screens the links are a Sheet the bar's menu button opens;
// header-sidebar keeps them in a sidebar under the bar on wide screens. The root is `display: contents`,
// so the bar, the sidebar and the recorded footer text are items of AppShell's grid; the footer text
// is the page's last row, beside header-sidebar's sidebar on wide screens.
const HeaderLayout = (
  props: AppNavProps & { readonly layout: "header" | "header-sidebar" },
): JSX.Element => {
  const { isMobile } = useSidebar();
  const footer = children(() => props.footer);
  const title = () => props.title ?? appName();
  const tagline = () => appText("tagline");
  const note = () => appText("footer");
  const links = () => (
    <SidebarContent>
      <SidebarGroup>
        <SidebarGroupContent>
          <nav aria-label="Main">
            <NavMenu {...props} />
          </nav>
        </SidebarGroupContent>
      </SidebarGroup>
    </SidebarContent>
  );
  return (
    <>
      {/* Its scroll-padding goes on every ancestor, so the page's scroll container (the document,
          or the element Karst mounts the application in) lands jump targets below the bar. */}
      <header class="sticky top-0 z-20 col-span-full flex h-12 items-center gap-2 border-b bg-sidebar px-2 md:gap-4 md:px-4 [*:has(&)]:scroll-pt-12">
        <SidebarTrigger class="md:hidden" aria-label="Menu" />
        <div class="grid min-w-0 md:shrink-0">
          <span class="truncate text-sm font-semibold">{title()}</span>
          <Show when={tagline()}>
            <span class="hidden truncate text-xs text-sidebar-foreground/70 md:block">
              {tagline()}
            </span>
          </Show>
        </div>
        {/* CSS hides it on narrow screens until hydration answers isMobile, as the sidebar's. */}
        <Show when={props.layout === "header" && !isMobile()}>
          <nav aria-label="Main" class="hidden min-w-0 overflow-x-auto p-1 md:block">
            <NavMenu {...props} row />
          </nav>
        </Show>
        <Show when={footer.toArray().length > 0}>
          <div class="ms-auto min-w-0 max-w-[50%]">{footer()}</div>
        </Show>
      </header>
      <Show
        when={isMobile()}
        fallback={
          <Show when={props.layout === "header-sidebar"}>
            {/* It spans the page's row and the footer text's, which sits beside it: one screen
                tall under the bar, a short page fills the screen exactly instead of scrolling by
                the footer's height, and on a long one it stays under the bar to the page's end.
                Its background runs under Helm's resting dock; the padding lifts its links above. */}
            <Sidebar
              collapsible="none"
              class="sticky top-12 hidden h-[calc(100svh-3rem)] border-e pb-[var(--host-helm-dock-rest,0px)] md:row-span-2 md:flex"
            >
              {links()}
            </Sidebar>
          </Show>
        }
      >
        <Sidebar>{links()}</Sidebar>
      </Show>
      <Show when={note()}>
        <footer
          class={`order-last col-span-full border-t px-4 py-3 text-xs text-muted-foreground${props.layout === "header-sidebar" ? " md:col-start-2" : ""}`}
        >
          {note()}
        </footer>
      </Show>
    </>
  );
};

/**
 * Application navigation: by default a persistent sidebar on wide screens and a top bar with a menu
 * sheet on narrow ones; `layout`, or the recorded app's `navLayout`, moves it into a bar across the top.
 */
const AppNav = (props: AppNavProps): JSX.Element => {
  // The header layout, or undefined for the sidebar.
  const header = () => {
    const layout = props.layout ?? appNavLayout() ?? "sidebar";
    return layout === "sidebar" ? undefined : layout;
  };
  return (
    // Held open: the wide-screen sidebar has no trigger, so its collapse shortcut must not hide it.
    <SidebarProvider
      open={true}
      onOpenChange={() => {}}
      class={header() === undefined ? "min-h-0 w-full md:min-h-svh md:w-auto" : "contents"}
      data-app-layout={header()}
    >
      <Show when={header()} fallback={<NavLayout {...props} />}>
        {(at) => <HeaderLayout {...props} layout={at()} />}
      </Show>
    </SidebarProvider>
  );
};

export { AppNav };
export type { AppNavProps };
