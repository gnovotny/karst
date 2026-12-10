// The generated Helm root's owner shape, shared by the
// browser root (`helm-root.tsx`) and the server root (`helm-root.server.ts`). An SSR
// project renders the same tree on both sides, so server markup hydrates with the same owner ids:
//
//   [Errored → entry, ClientOnly(fallback none) → panel]
//
// JSX-free and Solid-only on purpose: the release builds `karst/helm` with DOM JSX output,
// which the server cannot load, and the server variant must not import the panel.
import { createComponent, Errored, type Component, type Element as SolidElement } from "solid-js";

/**
 * The runtime's fault port for the generated root (`GENERATED_ROOT_FAULT_PORT` in
 * `@karst/client-compiler`). Called with a project render error the boundary collected.
 * `false`: the browser revision root is still mounting, so the boundary rethrows and the
 * runtime's mount failure path reports the error. `true`: the error is decided and the boundary
 * shows its fallback. In the browser the runtime published a coded diagnostic and the panel keeps
 * running; in a server render the renderer failed the render through its own state, as it would
 * had the error escaped an unwrapped entry. With `"panel"`, the browser panel's own boundary
 * stopped the panel after an error of Helm's: the runtime reports it as a system fault no project
 * slot owns and answers `true`.
 */
export type HelmRootFaultPort = (error: unknown, origin?: "panel") => boolean;

/**
 * The served library's `ClientOnlyAfterHydration` (`GENERATED_ROOT_CLIENT_ONLY` in
 * `@karst/client-compiler`). Its hydration state is module state of the served library, so the
 * root receives the library's instance instead of importing a second copy. It renders `fallback`
 * on the server and while the document hydrates, and `children` once hydration ended cleanly.
 */
export type HelmRootClientOnly = (props: {
  readonly fallback?: SolidElement;
  readonly children?: SolidElement;
}) => SolidElement;

export interface HelmRootShapeProps {
  /** The project's executable entry: its authored component, or the generated Router root. */
  readonly entry: Component;
  /** Omitted outside the runtime (tests): every error is contained and nothing is reported. */
  readonly fault?: HelmRootFaultPort;
  readonly clientOnly: HelmRootClientOnly;
  /** The boundary's fallback once the fault port contained the error. */
  readonly failure: (error: unknown) => SolidElement;
  /** The boundary component; `Errored` when omitted. */
  readonly errored?: typeof Errored;
  /** Client-only content: the portalled panel. Absent on the server. */
  readonly panel?: () => SolidElement;
}

/**
 * `<Errored>` contains a project render failure so the panel keeps running. Each error reaches
 * the fault port once. Called directly (not through `createComponent`) by both roots, so each
 * side adds exactly one component owner around it.
 */
export function helmRootShape(props: HelmRootShapeProps): SolidElement {
  const Entry = props.entry;
  const contained = new WeakSet<object>();
  let lastPrimitive: { readonly error: unknown } | undefined;
  const contain = (error: unknown): void => {
    const port = props.fault;
    if (port === undefined) return;
    const isObject = error !== null && (typeof error === "object" || typeof error === "function");
    if (
      isObject
        ? contained.has(error)
        : lastPrimitive !== undefined && Object.is(lastPrimitive.error, error)
    )
      return;
    if (!port(error)) throw error;
    if (isObject) contained.add(error);
    else lastPrimitive = { error };
  };
  const panel = props.panel;
  return [
    createComponent(props.errored ?? Errored, {
      fallback: (error: () => unknown) => {
        contain(error());
        return props.failure(error());
      },
      get children() {
        return createComponent(Entry, {});
      },
    } as never),
    createComponent(props.clientOnly, {
      get children() {
        return panel?.();
      },
    }),
  ] as unknown as SolidElement;
}
