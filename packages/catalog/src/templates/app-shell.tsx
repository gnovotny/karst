import type { JSX } from "@solidjs/web";
import { hole } from "karst/templates";

// The nav is a prop-less child beside the outlet, not a wrapper around it: the route proof follows
// these plain elements to props.children, and the layout itself stays a server level under SSR.
// Pages render their own <main>, so the outlet is a plain container.
// The skip link is rel="external" so the router leaves it alone and the browser moves focus itself.
// It wears the default Button's look in plain classes: a catalog component would make the layout
// a client level. A header layout of the nav marks its root `data-app-layout` and renders it as
// `display: contents`: the container then becomes a grid of the bar, the page (beside the nav's
// sidebar for header-sidebar on wide screens) and the nav's footer text, which orders itself last.
/**
 * The application's root layout route: navigation on every page, by default a sidebar on wide
 * screens and a top bar with a menu on narrow ones; the app's navLayout (app.update), or
 * AppShellNav's layout, moves it into a bar across the top. It wraps the existing routes; pages
 * filled later go under it and add their own link.
 * Fill navigation with AppShellNav.
 * @page layout
 */
export function AppShell(props: { readonly children?: JSX.Element }) {
  return (
    <div class="flex min-h-svh flex-col bg-background md:flex-row has-[[data-app-layout]]:grid has-[[data-app-layout]]:grid-cols-[minmax(0,1fr)] has-[[data-app-layout]]:grid-rows-[auto_1fr_auto] md:has-[[data-app-layout=header-sidebar]]:grid-cols-[auto_minmax(0,1fr)]">
      <a
        href="#app-content"
        rel="external"
        class="fixed top-3 left-3 z-50 inline-flex h-9 -translate-y-20 items-center rounded-md bg-primary px-4 text-base font-medium text-primary-foreground focus:translate-y-0 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        Skip to content
      </a>
      {hole<JSX.Element>("navigation", {
        templates: ["AppShellNav"],
        doc: "The AppShellNav holding the title and links.",
      })}
      <div id="app-content" tabindex="-1" class="min-w-0 flex-1 outline-none">
        {props.children}
      </div>
    </div>
  );
}
