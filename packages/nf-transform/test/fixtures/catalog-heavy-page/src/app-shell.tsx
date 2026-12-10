import { useLocation } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { AppNav } from "karst/catalog";

/** @template-instance i:kbb396cc30b r:e32a1bc27bf11138072f341d302905d8 */
export function AppShell(props: { readonly children?: JSX.Element }) {
  return (
    <div class="flex flex-col md:flex-row">
      <a href="#app-content" rel="external" class="fixed top-3 left-3 z-50 -translate-y-20 rounded-md bg-foreground px-4 py-3 font-semibold text-background shadow-lg focus:translate-y-0">
        Skip to content
      </a>
      <AppShellNavigation />
      <div id="app-content" tabindex="-1" class="min-w-0 flex-1 outline-none">
        {props.children}
      </div>
    </div>
  );
}
/** @template-instance-member i:kbb396cc30b c:navigation 0 */
function AppShellNavigation() {
  const location = useLocation();
  return (
    <AppNav title="App" items={[{ label: "Home", href: "/" }, { label: "Clients", href: "/clients" }, { label: "Tasks", href: "/tasks" }]} currentPath={() => location.pathname} />
  );
}
