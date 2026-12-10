// Karst-generated application root. The compiler emits
// `createHelmRoot(entry, fault, clientOnly)` around the project's executable entry; project
// source cannot import this module. The server resolves `karst/helm` to
// `helm-root.server.ts` instead, which renders the same owner shape without the panel.
//
// The application's first render needs only the boundary, so this module does not import the panel.
// `./helm-panel` is an `import()` of the panel: the release build rewrites it to `karst/helm/panel`,
// which the library partition links as a lazy edge of this root, so the application's own partition
// names the panel's modules, and the shell's load of that root reaches the same instances.
import type { JSX } from "@solidjs/web";
import { Portal, render } from "@solidjs/web";
import { createComponent, createSignal, Errored, onCleanup, Show, type Component } from "solid-js";
import { HELM_EMBEDDED_ATTRIBUTE } from "@karst/client-runtime/helm-document";
import { exemptShellElementV1 } from "@karst/client-runtime/partial-preview-interaction";
import { afterNextPaint, whenFirstDeliveryEnds } from "@karst/client-runtime/karstbox-bridge";

import { helmRootShape, type HelmRootClientOnly, type HelmRootFaultPort } from "./helm-root-shape";
import type { ConversationsChannel } from "@karst/chat/binding";

export type { HelmRootClientOnly, HelmRootFaultPort } from "./helm-root-shape";

/** Marks the element the panel is portalled into; it sits outside the project's application mount. */
export const HELM_ELEMENT_ATTRIBUTE = "data-helm";
/** The project shell's application container; the shell sets `inert` on it while a release is held. */
export const PROJECT_APPLICATION_ATTRIBUTE = "data-project-application";
/** Set on that container by the shell while a release runs in it (`PROJECT_VERSION_ATTRIBUTE`, `@karst/chat`). */
const PROJECT_VERSION_ATTRIBUTE = "data-project-version";

/**
 * Runs `run` once the shell marks a release running in the application container: a cold
 * installation commits before the client confirms it, and a panel rendered between the two would
 * first say no application runs. Without a container or `MutationObserver`, at once. Returns the stop.
 */
function whenApplicationRuns(document: Document, run: () => void): () => void {
  const mount = document.querySelector(`[${PROJECT_APPLICATION_ATTRIBUTE}]`);
  const Observer = document.defaultView?.MutationObserver;
  if (mount === null || mount.hasAttribute(PROJECT_VERSION_ATTRIBUTE) || Observer === undefined) {
    run();
    return () => {};
  }
  const observer = new Observer(() => {
    if (!mount.hasAttribute(PROJECT_VERSION_ATTRIBUTE)) return;
    observer.disconnect();
    run();
  });
  observer.observe(mount, { attributes: true, attributeFilter: [PROJECT_VERSION_ATTRIBUTE] });
  return () => observer.disconnect();
}
/**
 * Set on `<html>` by the project shell from the document's bootstrap, before any release installs,
 * when the gateway served this document to a signed-out visitor or a member.
 */
export const HELM_WITHHELD_ATTRIBUTE = "data-helm-withheld";

/**
 * The panel's portal target. Reuses an existing `[data-helm]` element so a
 * remounted root keeps one panel host. Otherwise creates it as the next sibling of the
 * project application container, or at the end of `<body>` when the document has none.
 */
export function helmElement(document: Document): HTMLElement {
  const existing = document.querySelector<HTMLElement>(`[${HELM_ELEMENT_ATTRIBUTE}]`);
  if (existing !== null) return existing;
  const element = document.createElement("div");
  element.setAttribute(HELM_ELEMENT_ATTRIBUTE, "");
  const application = document.querySelector(`[${PROJECT_APPLICATION_ATTRIBUTE}]`);
  if (application?.parentNode != null) application.after(element);
  else document.body.append(element);
  return element;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  try {
    if (error !== null && typeof error === "object") {
      const code = Object.getOwnPropertyDescriptor(error, "code");
      const fault = Object.getOwnPropertyDescriptor(error, "fault");
      const message = Object.getOwnPropertyDescriptor(error, "message");
      if (
        code !== undefined &&
        "value" in code &&
        typeof code.value === "string" &&
        /^KST_[A-Z0-9_]+$/u.test(code.value) &&
        fault !== undefined &&
        "value" in fault &&
        (fault.value === "user" || fault.value === "system") &&
        message !== undefined &&
        "value" in message &&
        typeof message.value === "string" &&
        message.value.length > 0
      ) {
        return message.value === code.value ||
          message.value.startsWith(`${code.value}:`) ||
          message.value.startsWith(`${code.value} `)
          ? message.value
          : `${code.value}: ${message.value}`;
      }
    }
    return String(error);
  } catch {
    return "unprintable error";
  }
}

/** Catalog-free: it must render even when the failure came from catalog code. */
function ProjectFailure(props: { readonly error: unknown }): JSX.Element {
  return (
    <section role="alert" data-project-failure="">
      <p>The application stopped rendering.</p>
      <pre>{errorMessage(props.error)}</pre>
    </section>
  );
}

type LoadedPanel =
  | { readonly kind: "waiting" }
  | { readonly kind: "loaded"; readonly HelmPanel: typeof import("./helm-panel").HelmPanel }
  | { readonly kind: "failed"; readonly error: unknown }
  | { readonly kind: "stopped"; readonly error: unknown };

export interface HelmRootProps {
  /** The project's executable entry: its authored component, or the generated Router root. */
  readonly entry: Component;
  /** Omitted outside the runtime (tests): every error is contained and nothing is reported. */
  readonly fault?: HelmRootFaultPort;
  /** The served library's `ClientOnlyAfterHydration`; the runtime always supplies it. */
  readonly clientOnly: HelmRootClientOnly;
  /** Defaults to the page channel, which outlives a remounted root. */
  readonly channel?: ConversationsChannel;
}

/**
 * `<Errored>` contains a project render failure so the panel keeps running; the panel is
 * portalled outside the project container so the shell's `inert` fence does not reach it. The
 * panel and its portal target exist only after document hydration, so an SSR
 * document's server markup holds no panel and hydrates unchanged.
 */
export function HelmRoot(props: HelmRootProps): JSX.Element {
  return helmRootShape({
    entry: props.entry,
    get fault() {
      return props.fault;
    },
    clientOnly: props.clientOnly,
    failure: (error) => <ProjectFailure error={error} />,
    panel: () => <EmbeddedPanel document={document} channel={props.channel} fault={props.fault} />,
  }) as JSX.Element;
}

/**
 * What a failed panel load offers. The browser keeps a failed `import()`'s result for its URL, so
 * another `import()` only repeats the failure, and a changed URL risks a second instance of the panel.
 * Only a new document loads it again.
 */
export function panelLoadFailure(
  error: unknown,
  view: Pick<Window, "location"> | null,
): { readonly message: string; readonly reload: () => void } {
  return {
    message: `Studio could not load: ${errorMessage(error)}. Reloading the page tries again.`,
    reload: () => view?.location.reload(),
  };
}

/**
 * What a panel that threw after it rendered offers. Its instance is gone, and only a new document
 * builds the panel's state again.
 */
export function panelStopped(
  error: unknown,
  view: Pick<Window, "location"> | null,
): { readonly message: string; readonly reload: () => void } {
  return {
    message: `Studio stopped: ${errorMessage(error)}. Reloading the page tries again.`,
    reload: () => view?.location.reload(),
  };
}

/**
 * The application's panel, portalled into the panel element outside the project container. Its
 * module loads and it renders in the task after a paint, so neither delays the application's first
 * render; in a karstbox editor only after the first delivery as well, since a hidden frame cannot
 * show it. A panel that fails to load offers a page reload and leaves the application running. A
 * panel component's error stops at the panel's own `Errored`, never at the project's boundaries: the
 * panel instance is disposed (its portals with it), Studio stopped and a page reload show in its
 * place, and the error is logged once and reported through `fault` as Helm's. Both the
 * generated root and an island's mount come here, so a document that withholds Helm loads no panel
 * code, mounts no panel, creates no panel element and opens no Helm channel.
 */
function EmbeddedPanel(props: {
  readonly document: Document;
  readonly channel?: ConversationsChannel;
  readonly fault?: HelmRootFaultPort;
}): JSX.Element {
  // Presentation only: application code could clear the mark, and the route gate still refuses.
  if (props.document.documentElement.hasAttribute(HELM_WITHHELD_ATTRIBUTE)) return undefined;
  const root = props.document.documentElement;
  root.setAttribute(HELM_EMBEDDED_ATTRIBUTE, "");
  const [panel, setPanel] = createSignal<LoadedPanel>({ kind: "waiting" });
  let disposed = false;
  let stopRuns = (): void => {};
  const load = (): void => {
    void import("./helm-panel").then(
      (module) => {
        if (disposed) return;
        stopRuns = whenApplicationRuns(props.document, () => {
          if (!disposed) setPanel({ kind: "loaded", HelmPanel: module.HelmPanel });
        });
      },
      (error: unknown) => {
        if (!disposed) setPanel({ kind: "failed", error });
      },
    );
  };
  const view = props.document.defaultView;
  let stopped = false;
  // The fallback runs inside the boundary's pass, so the swap that disposes the panel is written
  // after it.
  const stop = (error: unknown): void => {
    if (stopped) return;
    stopped = true;
    queueMicrotask(() => {
      // The stopped state shows even when the log or the report throws.
      if (!disposed) setPanel({ kind: "stopped", error });
      try {
        console.error("Studio stopped:", error);
      } finally {
        props.fault?.(error, "panel");
      }
    });
  };
  let stopPaint = (): void => {};
  const stopWait = whenFirstDeliveryEnds(props.document, () => {
    if (view === null) load();
    else stopPaint = afterNextPaint(view, load);
  });
  onCleanup(() => {
    disposed = true;
    root.removeAttribute(HELM_EMBEDDED_ATTRIBUTE);
    stopWait();
    stopPaint();
    stopRuns();
  });
  const content = (): JSX.Element => {
    const current = panel();
    if (current.kind === "loaded") {
      const HelmPanel = current.HelmPanel;
      return (
        <Errored
          fallback={(error) => {
            stop(error());
            return undefined;
          }}
        >
          {createComponent(HelmPanel, { channel: props.channel, applicationAccess: true })}
        </Errored>
      );
    }
    if (current.kind === "waiting") return undefined;
    const failure =
      current.kind === "failed"
        ? panelLoadFailure(current.error, view)
        : panelStopped(current.error, view);
    return (
      <>
        <p role="alert">{failure.message}</p>
        <button type="button" onClick={failure.reload}>
          Reload page
        </button>
      </>
    );
  };
  // Solid's Portal points the panel's top node back into the application mount (`_$host`), so a
  // partial preview's fence would take the panel for an application portal. The wrapper registers
  // as a shell element, which the fence never makes inert; `display: contents` keeps the layout.
  let release = (): void => {};
  onCleanup(() => release());
  const exempt = (element: HTMLElement): void => {
    release();
    release = exemptShellElementV1(element, props.document);
  };
  return (
    <Show when={panel().kind !== "waiting"}>
      <Portal mount={helmElement(props.document)}>
        <div ref={exempt} data-helm-root="" style="display: contents">
          {content()}
        </div>
      </Portal>
    </Show>
  );
}

/**
 * The embedded panel of an island document. Such a document never boots the
 * generated root, so the island runtime mounts the application's panel as its own Solid root once
 * the island hydrated, and disposes it with the island. It shares the page channel and the
 * served library's Solid with the application. Returns the dispose.
 */
export function mountEmbeddedHelmPanel(
  document: Document,
  options: { readonly channel?: ConversationsChannel } = {},
): () => void {
  // The portal's owner root renders into a detached element; only the panel reaches the page.
  return render(
    () => <EmbeddedPanel document={document} channel={options.channel} />,
    document.createElement("div"),
  );
}

/**
 * The generated root's only entry point: wraps one executable entry component. The server
 * variant (`helm-root.server.ts`) has the same signature and owner shape.
 */
export function createHelmRoot(
  entry: Component,
  fault: HelmRootFaultPort | undefined,
  clientOnly: HelmRootClientOnly,
): Component {
  if (typeof clientOnly !== "function")
    throw new TypeError("the generated Helm root has no client-only primitive");
  return () => createComponent(HelmRoot, { entry, fault, clientOnly });
}
