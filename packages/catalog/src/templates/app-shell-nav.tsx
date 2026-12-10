import type { JSX } from "@solidjs/web";
import { useLocation } from "@solidjs/router";
import { AppNav } from "karst/catalog";
import { hole, type LucideIcon } from "karst/templates";

// Only this child reads the location, so it alone renders again on navigation. `items` stays a
// literal array so later pages can add and remove their own link.
/**
 * The navigation of an AppShell: a title and links to the app's pages, with the current page
 * marked. Links name existing static pages; each may carry a Lucide icon. An optional account slot
 * holds UserMenu at the sidebar's foot. The app's navLayout (app.update), or layout, puts it in a header bar across the top instead, for a public site or a site header.
 */
export function AppShellNav() {
  const location = useLocation();
  return (
    <AppNav
      title={hole<string>("title", {
        required: false,
        doc: "Text shown at the top of the navigation. Defaults to the app's name.",
      })}
      items={hole<readonly { label: string; href: string; icon?: LucideIcon }[]>("items", {
        from: "route-links",
        doc: 'The links in display order: [{ label, href, icon? }, ...]. Each href is the full path of an existing page without parameters, listed once. icon is a Lucide icon name such as "house" or "inbox". Defaults to every such page in route order without icons, each labeled as its menu link: a list page with its heading, any other page from its path.',
      })}
      currentPath={() => location.pathname}
      layout={hole<"sidebar" | "header" | "header-sidebar">("layout", {
        required: false,
        doc: "Where the navigation sits; unset, the app's navLayout (app.update) decides. sidebar (the default): a column of links beside every page, for an app people work in. header: a bar across the top with the title, the links and the account, for a public site such as a menu or a timetable. header-sidebar: that bar with the title and the account, above a sidebar of the links, for an app with many pages that also wants a site header. On narrow screens each is a top bar whose menu button opens the links.",
      })}
      footer={
        <>
          {hole<JSX.Element>("account", {
            required: false,
            doc: "A child template at the foot of the sidebar and the end of the narrow top bar, or with a header layout the end of the bar, such as the signed-in user's UserMenu.",
          })}
        </>
      }
    />
  );
}
