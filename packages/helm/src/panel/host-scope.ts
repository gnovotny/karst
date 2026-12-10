// The embedded panel is host UI on the application's Solid (the served library). Its reactive
// nodes are not authored code, so it marks the owner it mounts under as a host scope and the page's
// reactive journal leaves them out. The served library installs the marker
// (`@karst/client-compiler` `HOST_REACTIVE_SCOPE`) when `execution.reactiveJournal` is on;
// without it (journal off, tests, server render) the panel renders unmarked. The standalone panel
// bundles its own Solid copy with no journal, so a mark it makes has no effect.

import { createComponent, createRoot, getOwner, type Component } from "solid-js";

const HOST_REACTIVE_SCOPE = Symbol.for("karst.reactive-host-scope.v1");

/** Renders `component` under a fresh owner marked as a host reactive scope. */
export function renderInHostScope<P extends object>(
  component: Component<P>,
  props: P,
): ReturnType<Component<P>> {
  const mark = (globalThis as { [HOST_REACTIVE_SCOPE]?: unknown })[HOST_REACTIVE_SCOPE];
  if (typeof mark !== "function") return createComponent(component, props);
  return createRoot(
    () => {
      (mark as (owner: object) => void)(getOwner()!);
      return createComponent(component, props);
    },
    { transparent: true },
  );
}
