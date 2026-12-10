// Server variant of the generated Helm root. An SSR project's server UI module
// imports `karst/helm` like its browser module; the release's `node` export condition
// resolves it here. It renders the browser root's owner shape with the panel's place left to the
// client-only fallback, and imports no panel code, so the panel never enters the server render.
import {
  createComponent,
  createErrorBoundary,
  type Component,
  type Errored,
  type Element as SolidElement,
} from "solid-js";

import { helmRootShape, type HelmRootClientOnly, type HelmRootFaultPort } from "./helm-root-shape";

// This module runs only in a server render, where `solid-js` is the kernel's server half, whose
// `createErrorBoundary` takes the Karst fork option `passEscalations`
// (`solid-kernel/solid/src/server/signals.ts`). The package typechecks `solid-js` as the client
// half, which has no such option.
const createRootErrorBoundary = createErrorBoundary as unknown as (
  fn: () => SolidElement,
  fallback: (error: () => unknown, reset: () => void) => SolidElement,
  options: { readonly passEscalations?: boolean },
) => () => SolidElement;

/**
 * The root's server `Errored`: it meets only errors of its own pull (`passEscalations`). A
 * `<Loading>` failing before the shell escalates to the nearest enclosing server boundary
 * (Solid #4287); the root's would contain it and fail the whole render, where without the root
 * the section fails alone and renders fresh in the browser. Passed up, it ends as without the root.
 */
const RootErrored: typeof Errored = (props) =>
  createRootErrorBoundary(
    () => props.children,
    (error, reset) => {
      const fallback = props.fallback;
      return typeof fallback === "function" ? fallback(error, reset) : fallback;
    },
    { passEscalations: true },
  ) as unknown as SolidElement;

interface ServerHelmRootProps {
  readonly entry: Component;
  readonly fault?: HelmRootFaultPort;
  readonly clientOnly: HelmRootClientOnly;
}

function ServerHelmRoot(props: ServerHelmRootProps): SolidElement {
  return helmRootShape({
    entry: props.entry,
    get fault() {
      return props.fault;
    },
    clientOnly: props.clientOnly,
    errored: RootErrored,
    // The SSR renderer's fault port fails the render through the renderer's own state and
    // answers true, so the boundary keeps the error; its fallback renders nothing.
    failure: () => undefined,
  });
}

/** Browser-only: an island document's runtime mounts the panel after hydration, never a server. */
export function mountEmbeddedHelmPanel(): () => void {
  throw new TypeError("Helm mounts only in the browser");
}

/**
 * The property of the server root naming the entry it wraps. The SSR renderer routes the render
 * with that entry's Router (`match`, `routes`, `config`), which the root does not carry;
 * `HELM_ROOT_ROUTED_ENTRY` in `@karst/client-compiler` is the same registered symbol.
 */
const ROUTED_ENTRY = Symbol.for("karst.helm-root.routed-entry");

/** Same signature and owner shape as the browser `createHelmRoot`. */
export function createHelmRoot(
  entry: Component,
  fault: HelmRootFaultPort | undefined,
  clientOnly: HelmRootClientOnly,
): Component {
  if (typeof clientOnly !== "function")
    throw new TypeError("the generated Helm root has no client-only primitive");
  const root: Component = () => createComponent(ServerHelmRoot, { entry, fault, clientOnly });
  return Object.defineProperty(root, ROUTED_ENTRY, { value: entry });
}
