// @vitest-environment jsdom
/**
 * The standalone Helm follows whether a project application
 * is mounted, and the shell hands the panels the project client id once the bootstrap is gone.
 */
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  HELM_EMBEDDED_ATTRIBUTE,
  HELM_LAYOUT_STORAGE_KEYS,
  HELM_PANEL_PENDING_ATTRIBUTE,
  HELM_PANEL_WIDTH,
} from "@karst/client-runtime/helm-document";
import { blockPartialPreviewInteraction } from "@karst/client-runtime/partial-preview-interaction";
import { takeLinkedKarstKey } from "@karst/chat/karst-provider";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createStandaloneHelm,
  PROJECT_HELM_STANDALONE_ATTRIBUTE,
  type HelmHighlighterHostElement,
  type StandaloneHelmModule,
} from "../src/project-browser-helm";
import { createProjectHelmChrome } from "../src/project-browser-chrome";
import { createProjectSettings, type SettingsPanelMount } from "../src/project-browser-settings";
import {
  PROJECT_BROWSER_CLIENT_ATTRIBUTE,
  PROJECT_BROWSER_DELIVERY_ATTRIBUTE,
  PROJECT_KARSTBOX_ATTRIBUTE,
  RELEASE_WAIT_DEADLINE_MS,
  startProjectBrowserDocument,
  type ProjectBrowserClient,
  type TransactionalProjectReleaseInstaller,
} from "../src/project-browser-client";
import { ownProjectBrowserBootstrapV1 } from "../src/project-bootstrap-protocol";
import {
  PROJECT_BROWSER_ATTACHMENT_STATUS_PATH,
  PROJECT_BROWSER_DIAGNOSTIC_PATH,
  PROJECT_BROWSER_PATHS_V1,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
  PROJECT_SHELL_IDENTITY_HEADER,
} from "../src/project-browser-protocol";
import { ProjectShellAssets } from "../src/project-shell-assets";
import { PREVIEW_PATH_V1 } from "../src/preview-protocol";
import { PROJECT_UI_DELIVERY_PATHS_V1 } from "../src/project-ui-delivery-protocol";
import {
  isProjectShellJavascriptPath,
  loadProjectHelmPanel,
  loadProjectShellJavascript,
} from "../src/project-shell-module-loader";

const MODULE_PATH = `/__karst/project/shell/javascript/b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const HIGHLIGHTER_PATH = `/__karst/project/shell/javascript/b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const CLIENT_ID = `pbc1_${"6".repeat(32)}`;
const KARSTBOX = PROJECT_KARSTBOX_ATTRIBUTE;
const DELIVERY = PROJECT_BROWSER_DELIVERY_ATTRIBUTE;

/** A fake `mountHelmPanel` that renders a marker and records disposals. */
function panelModule(): { module: StandaloneHelmModule; disposed: number } {
  const state = { disposed: 0 };
  return {
    get disposed() {
      return state.disposed;
    },
    module: {
      mountHelmPanel(element) {
        const panel = document.createElement("aside");
        panel.setAttribute("data-helm-panel", "");
        element.append(panel);
        return () => {
          state.disposed += 1;
          panel.remove();
        };
      },
    },
  };
}

/** Not a karstbox editor: its standalone panel never waits for a first delivery mark. */
function page(bootstrap: boolean): HelmHighlighterHostElement {
  document.documentElement.removeAttribute(PROJECT_BROWSER_CLIENT_ATTRIBUTE);
  // The document shape `ProjectShellAssets.document` writes: the bootstrap in `<head>`, the panel
  // element before the mount.
  document.body.innerHTML =
    `<div data-helm data-helm-module="${MODULE_PATH}"` +
    ` data-helm-highlighter-module="${HIGHLIGHTER_PATH}"></div>` +
    "<div data-project-application inert></div>";
  document.head.innerHTML = bootstrap
    ? `<script type="application/json" data-project-bootstrap>${JSON.stringify({
        revision: 2,
        browserOrigin: "http://127.0.0.1:4411",
        browserClientId: CLIENT_ID,
        paths: PROJECT_BROWSER_PATHS_V1,
        bounds: {
          sseMaxEventBytes: 32_768,
          sseMaxFieldBytes: 32_768,
          immutableCacheEntries: 2,
          immutableCacheBytes: 1_024,
          immutableAssetBytes: 512,
        },
      })}</script>`
    : "";
  return document.querySelector<HelmHighlighterHostElement>("[data-helm]")!;
}

const standalone = (host: HTMLElement) =>
  host.querySelectorAll(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}=""] [data-helm-panel]`);

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
/** The wait's end defers Helm's work past the next paint. */
const afterPaint = async (view: Window = window) => {
  await new Promise((resolve) => view.requestAnimationFrame(() => view.setTimeout(resolve)));
  await settle();
  await settle();
};

/** What the generated Helm root does: portals the application's panel into the element. */
function embed(host: HTMLElement): () => void {
  const panel = document.createElement("aside");
  panel.setAttribute("data-helm-panel", "");
  host.append(panel);
  return () => panel.remove();
}

let client: ProjectBrowserClient | undefined;

afterEach(async () => {
  document.documentElement.removeAttribute(HELM_EMBEDDED_ATTRIBUTE);
  document.documentElement.removeAttribute(HELM_PANEL_PENDING_ATTRIBUTE);
  await client?.stop();
  client = undefined;
  vi.unstubAllGlobals();
});

describe("standalone Helm", () => {
  it("loads the partition's Helm root once the document's hydration has ended", async () => {
    const entry = `/m/b3-${"1".repeat(32)}.js`;
    const base = `/m/b3-${"2".repeat(32)}.js`;
    document.body.innerHTML = `<aside data-helm-shell data-helm-base-module="${base}"></aside>`;
    let hydrated!: (ok: boolean) => void;
    const pending = new Promise<boolean>((resolve) => {
      hydrated = resolve;
    });
    const panel = { mountHelmChrome() {} };
    const imported: string[] = [];
    const importModule = async (url: string) => {
      imported.push(url);
      return url === base ? { documentHydrationPending: () => pending } : panel;
    };
    let loaded: unknown;
    const loading = loadProjectHelmPanel(entry, importModule).then((value) => {
      loaded = value;
    });
    await vi.waitFor(() => expect(imported).toEqual([entry, base]));
    await Promise.resolve();
    // A shell panel shares the application's Solid: it waits while hydration claims server nodes.
    expect(loaded).toBeUndefined();
    hydrated(false);
    await loading;
    expect(loaded).toBe(panel);
    await expect(loadProjectHelmPanel("", importModule)).rejects.toThrow(/no Helm panel library/);
    await expect(
      loadProjectHelmPanel("/__karst/project/shell/javascript/b3:1", importModule),
    ).rejects.toThrow(/module path is invalid/);
    document.body.replaceChildren();
  });

  it("loads only content-addressed JavaScript paths from the shell asset route", async () => {
    expect(isProjectShellJavascriptPath(MODULE_PATH)).toBe(true);
    for (const path of [
      "https://example.test/panel.js",
      "/__karst/project/shell/stylesheet/b3:" + "a".repeat(CANONICAL_DIGEST_HEX_LENGTH),
      "/__karst/project/shell/javascript/../panel.js",
      MODULE_PATH + "/other",
    ]) {
      expect(isProjectShellJavascriptPath(path)).toBe(false);
      await expect(loadProjectShellJavascript(path)).rejects.toThrow(
        "the project shell module path is invalid",
      );
    }
  });

  it("mounts once while no application is mounted and disposes when one is", async () => {
    const host = page(false);
    const fake = panelModule();
    const load = vi.fn(async (path: string) => {
      expect(path).toBe(MODULE_PATH);
      return fake.module;
    });
    const helm = createStandaloneHelm(document, load);
    expect(typeof host.karstLoadHighlighter).toBe("function");
    helm.setApplicationMounted(false);
    helm.setApplicationMounted(false);
    await settle();
    expect(standalone(host)).toHaveLength(1);

    const unembed = embed(host);
    helm.setApplicationMounted(true);
    expect(standalone(host)).toHaveLength(0);
    expect(host.querySelector(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}]`)).toBeNull();
    expect(fake.disposed).toBe(1);

    // A later loss of the application (rebuilding, terminal) shows it again from the loaded module.
    unembed();
    helm.setApplicationMounted(false);
    await settle();
    expect(standalone(host)).toHaveLength(1);
    expect(load).toHaveBeenCalledOnce();
  });

  it("keeps the standalone panel while the mounted application carries no embedded panel", async () => {
    // An SSR project's release has no generated Helm root, so nothing is portalled in.
    const host = page(false);
    const fake = panelModule();
    const helm = createStandaloneHelm(document, async () => fake.module);
    helm.setApplicationMounted(false);
    await settle();
    helm.setApplicationMounted(true);
    await settle();
    expect(standalone(host)).toHaveLength(1);
    expect(fake.disposed).toBe(0);

    embed(host);
    helm.setApplicationMounted(true);
    expect(standalone(host)).toHaveLength(0);
    expect(fake.disposed).toBe(1);
  });

  it("keeps a shown standalone panel under the root's mark until the embedded panel appears", async () => {
    const host = page(false);
    const fake = panelModule();
    const helm = createStandaloneHelm(document, async () => fake.module);
    helm.setApplicationMounted(false);
    await settle();
    expect(standalone(host)).toHaveLength(1);

    // A release installs into this document: its root marks at first render, its panel still loads.
    document.documentElement.setAttribute(HELM_EMBEDDED_ATTRIBUTE, "");
    helm.setApplicationMounted(true);
    await settle();
    expect(standalone(host)).toHaveLength(1);
    expect(fake.disposed).toBe(0);

    embed(host);
    await settle();
    expect(standalone(host)).toHaveLength(0);
    expect(fake.disposed).toBe(1);
  });

  it("hands over to an SSR application's panel when it appears after hydration, and back after rollback-failed", async () => {
    const host = page(false);
    const fake = panelModule();
    const load = vi.fn(async () => fake.module);
    const helm = createStandaloneHelm(document, load);
    helm.setApplicationMounted(false);
    await settle();
    // The release goes active while its document still hydrates: no embedded panel yet.
    helm.setApplicationMounted(true);
    await settle();
    expect(standalone(host)).toHaveLength(1);

    // Hydration ended and the generated root portalled its panel: the standalone one leaves
    // without another phase change.
    const unembed = embed(host);
    await settle();
    expect(standalone(host)).toHaveLength(0);
    expect(host.querySelector(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}]`)).toBeNull();
    expect(fake.disposed).toBe(1);

    // `rollback-failed` discards the mount: the shell reports no application and the standalone
    // panel returns from the loaded module.
    unembed();
    helm.setApplicationMounted(false);
    await settle();
    expect(standalone(host)).toHaveLength(1);
    // With no application, a later child of the element is not a handover.
    embed(host);
    await settle();
    expect(standalone(host)).toHaveLength(1);
    expect(load).toHaveBeenCalledOnce();
  });

  it("does not mount when the application arrives while the module is still loading", async () => {
    const host = page(false);
    const fake = panelModule();
    let resolve!: (module: StandaloneHelmModule) => void;
    const helm = createStandaloneHelm(
      document,
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    helm.setApplicationMounted(false);
    embed(host);
    helm.setApplicationMounted(true);
    resolve(fake.module);
    await settle();
    expect(host.querySelector(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}]`)).toBeNull();
  });

  it("waits while a release installs into a document with no application", async () => {
    const host = page(false);
    const fake = panelModule();
    const load = vi.fn(async () => fake.module);
    const helm = createStandaloneHelm(document, load);
    // waiting -> installing -> active: the release's embedded panel is the only one rendered.
    helm.setApplicationMounted(false);
    helm.setApplicationMounted(false, true);
    await settle();
    expect(host.querySelector(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}]`)).toBeNull();
    const unembed = embed(host);
    helm.setApplicationMounted(true);
    await settle();
    expect(host.querySelector(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}]`)).toBeNull();
    expect(fake.disposed).toBe(0);

    // rollback-failed discards the mount: the standalone panel shows, and stays while the fresh
    // release installs.
    unembed();
    helm.setApplicationMounted(false);
    await settle();
    expect(standalone(host)).toHaveLength(1);
    helm.setApplicationMounted(false, true);
    await settle();
    expect(standalone(host)).toHaveLength(1);
    expect(load).toHaveBeenCalledOnce();
  });

  it("mounts once a first install ends without an application", async () => {
    const host = page(false);
    const fake = panelModule();
    const helm = createStandaloneHelm(document, async () => fake.module);
    helm.setApplicationMounted(false, true);
    await settle();
    expect(standalone(host)).toHaveLength(0);
    helm.setApplicationMounted(false); // held
    await settle();
    expect(standalone(host)).toHaveLength(1);
  });

  describe("in a karstbox editor", () => {
    const root = () => document.documentElement;
    const mark = (outcome: "installed" | "refused" | "held") =>
      root().setAttribute(DELIVERY, outcome);
    afterEach(() => {
      root().removeAttribute(KARSTBOX);
      root().removeAttribute(DELIVERY);
      root().removeAttribute(HELM_EMBEDDED_ATTRIBUTE);
    });

    /** A document the shell marked as a karstbox editor, its frame hidden until the first delivery mark. */
    function karstbox() {
      const host = page(false);
      root().setAttribute(KARSTBOX, "https://page.example.test");
      const fake = panelModule();
      const load = vi.fn(async () => fake.module);
      return { host, fake, load, helm: createStandaloneHelm(document, load) };
    }

    it("mounts no standalone panel before the first delivery mark", async () => {
      // jsdom has no IntersectionObserver: here and in the cases below only the mark ends the wait.
      expect(typeof IntersectionObserver).toBe("undefined");
      const { host, load, helm } = karstbox();
      // waiting -> installing: neither renders the panel or loads its module.
      helm.setApplicationMounted(false);
      await settle();
      helm.setApplicationMounted(false, true);
      await settle();
      expect(host.querySelector(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}]`)).toBeNull();
      expect(load).not.toHaveBeenCalled();
    });

    it("renders one panel on a normal boot: the root's mark comes first, its portal after the wait", async () => {
      const { host, fake, load, helm } = karstbox();
      helm.setApplicationMounted(false);
      await settle();
      helm.setApplicationMounted(false, true);
      // The generated root's first render marks; its panel loads only after the first delivery.
      root().setAttribute(HELM_EMBEDDED_ATTRIBUTE, "");
      mark("installed");
      helm.setApplicationMounted(true);
      await afterPaint();
      expect(load).not.toHaveBeenCalled();
      expect(host.querySelector(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}]`)).toBeNull();
      embed(host);
      await settle();
      expect(load).not.toHaveBeenCalled();
      expect(fake.disposed).toBe(0);
    });

    it("mounts one when an installed application has no generated root's mark, and hands over", async () => {
      const { host, fake, load, helm } = karstbox();
      helm.setApplicationMounted(false);
      mark("installed");
      helm.setApplicationMounted(true);
      await afterPaint();
      expect(load).toHaveBeenCalledOnce();
      expect(host.querySelector(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}]`)).not.toBeNull();
      embed(host);
      await settle();
      expect(host.querySelector(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}]`)).toBeNull();
      expect(fake.disposed).toBe(1);
    });

    it.each([
      // A refused phase marks, then requests.
      { outcome: "refused", order: "mark first" },
      // A failure document requests, then marks.
      { outcome: "refused", order: "request first" },
      // A user-fault boot hold marks and requests nothing.
      { outcome: "held", order: "mark only" },
    ] as const)(
      "mounts one from the loaded module after $outcome ($order)",
      async ({ outcome, order }) => {
        const { host, load, helm } = karstbox();
        helm.setApplicationMounted(false);
        await settle();
        expect(standalone(host)).toHaveLength(0);
        if (order === "mark first") {
          mark(outcome);
          helm.setApplicationMounted(false);
        } else if (order === "request first") {
          helm.setApplicationMounted(false);
          mark(outcome);
        } else mark(outcome);
        await afterPaint();
        expect(standalone(host)).toHaveLength(1);
        expect(load).toHaveBeenCalledOnce();
      },
    );

    it("mounts one once the page shows the frame without a mark", async () => {
      // The page's status read (`served`, `none`) shows the frame before or without any mark.
      const observers: {
        callback: IntersectionObserverCallback;
        targets: Element[];
        disconnected: boolean;
      }[] = [];
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          readonly state;
          constructor(callback: IntersectionObserverCallback) {
            this.state = { callback, targets: [] as Element[], disconnected: false };
            observers.push(this.state);
          }
          observe(target: Element) {
            this.state.targets.push(target);
          }
          disconnect() {
            this.state.disconnected = true;
          }
        },
      );
      const { host, load, helm } = karstbox();
      helm.setApplicationMounted(false);
      await settle();
      expect(observers).toHaveLength(1);
      const [shown] = observers;
      expect(shown!.targets).toEqual([root()]);
      const report = (isIntersecting: boolean) =>
        shown!.callback(
          [{ isIntersecting } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      // Hidden (`display: none` host): the initial entry does not intersect.
      report(false);
      await settle();
      expect(standalone(host)).toHaveLength(0);
      report(true);
      await afterPaint();
      expect(standalone(host)).toHaveLength(1);
      expect(shown!.disconnected).toBe(true);
      // The wait is over: a later mark changes nothing.
      mark("installed");
      helm.setApplicationMounted(false);
      await settle();
      expect(standalone(host)).toHaveLength(1);
      expect(load).toHaveBeenCalledOnce();
    });

    it("does not wait without MutationObserver", async () => {
      vi.stubGlobal("MutationObserver", undefined);
      const { host, helm } = karstbox();
      helm.setApplicationMounted(false);
      await settle();
      expect(standalone(host)).toHaveLength(1);
    });
  });

  it("marks the document until a panel is in the element, clearing the mark in the next frame", async () => {
    // An earlier test's controller may still clear the shared mark in a pending frame.
    await afterPaint();
    const host = page(false);
    const fake = panelModule();
    const helm = createStandaloneHelm(document, async () => fake.module);
    const root = document.documentElement;
    expect(root.hasAttribute(HELM_PANEL_PENDING_ATTRIBUTE)).toBe(true);
    // A release installs: no standalone panel, and the embedded one has not arrived.
    helm.setApplicationMounted(false, true);
    await afterPaint();
    expect(root.hasAttribute(HELM_PANEL_PENDING_ATTRIBUTE)).toBe(true);
    const unembed = embed(host);
    await afterPaint();
    expect(root.hasAttribute(HELM_PANEL_PENDING_ATTRIBUTE)).toBe(false);
    unembed();
  });

  it("holds the standalone panel while the client waits for the release its document links", async () => {
    const hex = (fill: string) => fill.repeat(CANONICAL_DIGEST_HEX_LENGTH);
    const asset = (path: string, fill: string, mediaType: string) => ({
      path,
      digest: `b3:${hex(fill)}`,
      bytes: 1,
      mediaType,
    });
    const release = {
      projectId: `npr2_b3:${hex("1")}`,
      versionId: `b3:${hex("2")}`,
      publicationRef: `pp1_b3:${hex("4")}`,
      revision: asset("/assets/client-revision.json", "5", "application/json"),
      stylesheet: asset(`/__karst/stylesheet/input/b3:${hex("6")}`, "6", "text/css"),
    };
    const releaseHeaders = {
      [PROJECT_BROWSER_PROJECT_HEADER]: release.projectId,
      [PROJECT_BROWSER_VERSION_HEADER]: release.versionId,
      [PROJECT_BROWSER_PUBLICATION_HEADER]: release.publicationRef,
      [PROJECT_BROWSER_REVISION_HEADER]: release.revision.digest,
      [PROJECT_BROWSER_STYLESHEET_HEADER]: release.stylesheet.digest,
    };
    const cursor = { epoch: "host1", seq: 1 };
    let answerSnapshot: (() => void) | undefined;
    /** A late service answers its held snapshot request when the test says. */
    const sendRelease = () => answerSnapshot!();
    const start = async (
      linked: boolean,
      feed: "silent" | "unreachable" | "late" = "silent",
    ): Promise<HelmHighlighterHostElement> => {
      const host = page(true);
      if (linked)
        document.head.insertAdjacentHTML(
          "beforeend",
          '<link rel="stylesheet" data-release-stylesheet href="/__karst/stylesheet/a">',
        );
      // A silent service never answers: the client stays `waiting`. A late one answers every
      // request but holds its snapshot answer until the test sends the release.
      vi.stubGlobal(
        "fetch",
        vi.fn((url: URL, init?: RequestInit) => {
          if (url.pathname === PROJECT_UI_DELIVERY_PATHS_V1.retire)
            return Promise.resolve(new Response(null, { status: 204 }));
          if (feed === "unreachable") return Promise.reject(new TypeError("Failed to fetch"));
          if (feed === "late" && url.pathname === PROJECT_BROWSER_PATHS_V1.snapshot)
            return new Promise<Response>((resolve) => {
              answerSnapshot = () =>
                resolve(
                  Response.json(
                    { revision: 1, kind: "snapshot", cursor, release, publicEnvironment: {} },
                    { headers: releaseHeaders },
                  ),
                );
            });
          // The feed opens after the snapshot and sends nothing.
          if (feed === "late" && url.pathname === PROJECT_BROWSER_PATHS_V1.events)
            return Promise.resolve(
              new Response(new ReadableStream<Uint8Array>(), {
                headers: { "content-type": "text/event-stream" },
              }),
            );
          if (feed === "late" && url.pathname === PROJECT_BROWSER_PATHS_V1.clientState) {
            const request = JSON.parse(init?.body as string) as Record<string, unknown>;
            return Promise.resolve(
              Response.json(
                {
                  revision: 1,
                  kind: request.kind === "installed" ? "installed-eligible" : "client-held",
                  cursor: request.cursor,
                  projectId: request.projectId,
                  versionId: request.versionId,
                },
                { headers: releaseHeaders },
              ),
            );
          }
          if (feed === "late") return Promise.resolve(new Response(null, { status: 204 }));
          return new Promise<Response>(() => undefined);
        }),
      );
      const started = await startProjectBrowserDocument(
        document,
        (options) => ({
          // The release's generated root marks the document and portals its embedded panel.
          prepare: async () => {
            options.onLibrary?.({
              installedClientImagePort: {
                current: () => ({ installation: { _$clientStore: {} } }),
              },
              interpretedRecordOf: () => null,
              previewInterpretedSuccessor: () => false,
              revertClientPreview() {},
            });
            return {
              commit() {
                document.documentElement.setAttribute(HELM_EMBEDDED_ATTRIBUTE, "");
                embed(host);
                return { outcome: "committed" as const };
              },
              abort() {},
            };
          },
          prepareFresh: () => new Promise(() => undefined),
          discardPoisoned() {},
        }),
        { loadStandaloneHelm: async () => panelModule().module },
      );
      if ("kind" in started) throw new Error("expected a project browser client");
      client = started;
      await afterPaint();
      return host;
    };
    const stop = async (): Promise<void> => {
      await client?.stop();
      client = undefined;
    };
    const link = () => document.querySelector("link[data-release-stylesheet]");
    expect(standalone(await start(false))).toHaveLength(1);
    await stop();
    // A service that does not answer ends the wait, and the release's styles go.
    expect(standalone(await start(true, "unreachable"))).toHaveLength(1);
    expect(link()).toBeNull();
    await stop();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // A service that answers but never delivers the release: the deadline ends the wait.
      let host = await start(true);
      await vi.advanceTimersByTimeAsync(RELEASE_WAIT_DEADLINE_MS - 1_000);
      await afterPaint();
      expect(standalone(host)).toHaveLength(0);
      expect(link()).not.toBeNull();
      await vi.advanceTimersByTimeAsync(1_000);
      await afterPaint();
      expect(standalone(host)).toHaveLength(1);
      expect(link()).toBeNull();
      await stop();

      // Stopped before the deadline: the stop removes the link and mounts no panel, and the
      // deadline does neither later.
      host = await start(true);
      await stop();
      expect(link()).toBeNull();
      await vi.advanceTimersByTimeAsync(RELEASE_WAIT_DEADLINE_MS);
      await afterPaint();
      expect(host.querySelectorAll("[data-helm-panel]")).toHaveLength(0);

      // A release that arrives after the deadline installs, and its embedded panel replaces the
      // standalone one: one panel in the end.
      host = await start(true, "late");
      await vi.advanceTimersByTimeAsync(RELEASE_WAIT_DEADLINE_MS);
      await afterPaint();
      expect(client?.phase).toBe("waiting");
      expect(standalone(host)).toHaveLength(1);
      sendRelease();
      await vi.waitFor(() => expect(client?.phase).toBe("active"));
      await afterPaint();
      expect(standalone(host)).toHaveLength(0);
      expect(host.querySelectorAll("[data-helm-panel]")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("states a load failure in the panel element and retries on the next request", async () => {
    const host = page(false);
    const fake = panelModule();
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("module fetch failed"))
      .mockResolvedValueOnce({ notTheContract: true })
      .mockResolvedValueOnce(fake.module);
    const helm = createStandaloneHelm(document, load);
    helm.setApplicationMounted(false);
    await settle();
    expect(host.querySelector(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}="failed"]`)?.textContent).toBe(
      "Studio could not load: module fetch failed",
    );

    // The application's own panel replaces the notice.
    const unembed = embed(host);
    helm.setApplicationMounted(true);
    expect(host.querySelector(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}="failed"]`)).toBeNull();
    unembed();
    helm.setApplicationMounted(false);
    await settle();
    expect(
      host.querySelector(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}="failed"]`)?.textContent,
    ).toMatch(/does not export mountHelmPanel/);

    helm.setApplicationMounted(false);
    await settle();
    expect(standalone(host)).toHaveLength(1);
    expect(host.querySelectorAll(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}="failed"]`)).toHaveLength(
      0,
    );
  });
});

describe("a karstbox editor's Helm waits for the first delivery", () => {
  const PAGE = "https://page.example.test";
  const shellHtml = (path: string) =>
    `<aside data-helm-shell data-tab="chat" data-helm-base-module="">` +
    `<div data-helm-chrome data-helm-chrome-module="${path}"></div>` +
    `<div data-helm data-helm-module="${path}"></div>` +
    `<div data-settings data-settings-module="${path}" hidden></div>` +
    `<div data-resources data-resources-module="${path}" hidden></div></aside>` +
    "<div data-project-application></div>";

  let settings: SettingsPanelMount | undefined;
  let frame: HTMLIFrameElement | undefined;
  afterEach(() => {
    settings?.dispose();
    settings = undefined;
    frame?.remove();
    frame = undefined;
    document.documentElement.removeAttribute(KARSTBOX);
    document.documentElement.removeAttribute(DELIVERY);
    document.documentElement.removeAttribute("data-karstbox-client");
    document.body.replaceChildren();
  });

  /** The shell's three eager presenters over `target`; records which load and mount. */
  function presenters(target: Document, load: (path: string) => Promise<unknown>) {
    const helm = createStandaloneHelm(target, load);
    createProjectHelmChrome(target, load);
    settings = createProjectSettings(target, load);
    helm.setApplicationMounted(false);
    return helm;
  }
  function modules() {
    const mounted: string[] = [];
    const record = (name: string) => () => {
      mounted.push(name);
      return { dispose() {}, prepareReload: () => true };
    };
    return {
      mounted,
      load: vi.fn(async () => ({
        mountHelmChrome: () => (mounted.push("chrome"), () => {}),
        mountHelmPanel: () => (mounted.push("panel"), () => {}),
        mountSettingsPanel: record("settings"),
      })),
    };
  }
  const allMounted = ["chrome", "panel", "settings"];

  describe("stored layout before the chrome", () => {
    const { min, max } = HELM_PANEL_WIDTH;
    const layout = (stored: Record<string, string>, karstboxDocument = true) => {
      document.body.innerHTML = shellHtml(MODULE_PATH);
      if (karstboxDocument) document.documentElement.setAttribute(KARSTBOX, PAGE);
      sessionStorage.clear();
      for (const [key, value] of Object.entries(stored)) sessionStorage.setItem(key, value);
      createProjectHelmChrome(
        document,
        vi.fn(async () => ({ mountHelmChrome: () => () => {} })),
      );
      const aside = document.querySelector<HTMLElement>("[data-helm-shell]")!;
      return {
        state: aside.dataset.state,
        mode: aside.dataset.mode,
        width: aside.style.getPropertyValue("--host-helm-width"),
      };
    };
    const { open, width, mode } = HELM_LAYOUT_STORAGE_KEYS;
    const viewport = window.innerWidth;
    afterEach(() => {
      sessionStorage.clear();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: viewport });
    });

    it.each([
      ["nothing stored", {}, { state: "closed", mode: "pinned", width: "520px" }],
      [
        "a stored width",
        { [open]: "true", [width]: "700" },
        { state: "open", mode: "pinned", width: "700px" },
      ],
      [
        "a width under the limit",
        { [open]: "true", [width]: "1" },
        { state: "open", mode: "pinned", width: `${min}px` },
      ],
      ["stored closed", { [open]: "false" }, { state: "closed", mode: "pinned", width: "520px" }],
      [
        "stored overlay",
        { [open]: "true", [mode]: "overlay" },
        { state: "open", mode: "overlay", width: "520px" },
      ],
    ])("%s", (_name, stored, expected) => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
      expect(layout(stored)).toEqual(expected);
    });

    it("leaves the application its minimum beside a pinned width", () => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
      expect(layout({ [width]: String(max) }).width).toBe("704px");
    });

    it("overlays under the desktop breakpoint, whatever the stored mode", () => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 600 });
      expect(layout({ [open]: "true", [width]: "700", [mode]: "pinned" })).toEqual({
        state: "open",
        mode: "overlay",
        width: "600px",
      });
    });

    it("waits for a hidden frame's first layout, and stops when the chrome mounts", async () => {
      const report: (() => void)[] = [];
      const disconnect = vi.fn();
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            report.push(callback);
          }
          observe() {}
          disconnect = disconnect;
        },
      );
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 0 });
      expect(layout({ [width]: "700", [open]: "false" })).toEqual({
        state: "closed",
        mode: undefined,
        width: "",
      });
      const aside = document.querySelector<HTMLElement>("[data-helm-shell]")!;
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
      report[0]!();
      expect(aside.dataset.mode).toBe("pinned");
      expect(aside.style.getPropertyValue("--host-helm-width")).toBe("700px");
      expect(disconnect).not.toHaveBeenCalled();
      document.documentElement.setAttribute(DELIVERY, "installed");
      await afterPaint();
      await settle();
      expect(disconnect).toHaveBeenCalledOnce();
      vi.unstubAllGlobals();
    });

    it("sets it on a document outside karstbox too", () => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
      expect(layout({ [width]: "700", [open]: "false" }, false)).toEqual({
        state: "closed",
        mode: "pinned",
        width: "700px",
      });
    });
  });

  it("mounts no chrome, panel or Settings before the mark, and all of them after it", async () => {
    document.body.innerHTML = shellHtml(MODULE_PATH);
    document.documentElement.setAttribute(KARSTBOX, PAGE);
    const { load, mounted } = modules();
    presenters(document, load);
    await afterPaint();
    expect(load).not.toHaveBeenCalled();
    expect(mounted).toEqual([]);
    document.documentElement.setAttribute(DELIVERY, "installed");
    // The mark is set inside the release's commit: nothing starts in its task.
    await settle();
    expect(load).not.toHaveBeenCalled();
    await afterPaint();
    expect(mounted.sort()).toEqual(allMounted);
  });

  it("mounts them when the frame intersects the viewport with no mark", async () => {
    const reports: IntersectionObserverCallback[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: IntersectionObserverCallback) {
          reports.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    document.body.innerHTML = shellHtml(MODULE_PATH);
    document.documentElement.setAttribute(KARSTBOX, PAGE);
    const { load, mounted } = modules();
    presenters(document, load);
    await afterPaint();
    expect(load).not.toHaveBeenCalled();
    for (const report of reports)
      report([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    await afterPaint();
    expect(mounted.sort()).toEqual(allMounted);
  });

  it("mounts at once on a non-karstbox document", async () => {
    document.body.innerHTML = shellHtml(MODULE_PATH);
    const { load, mounted } = modules();
    createProjectHelmChrome(document, load);
    // The chrome loads in this task, with no wait.
    expect(load).toHaveBeenCalledOnce();
    await settle();
    await settle();
    expect(mounted).toEqual(["chrome"]);
  });

  it("starts the chrome after the bootstrap marks the document, so a started document waits", async () => {
    page(true);
    const script = document.querySelector("script[data-project-bootstrap]")!;
    script.textContent = JSON.stringify({
      ...(JSON.parse(script.textContent) as object),
      karstbox: { pageOrigin: PAGE, browserClientId: CLIENT_ID },
    });
    document.body.insertAdjacentHTML(
      "afterbegin",
      `<div data-helm-chrome data-helm-chrome-module="${MODULE_PATH}"></div>`,
    );
    vi.stubGlobal(
      "fetch",
      vi.fn((url: URL) =>
        url.pathname === PROJECT_UI_DELIVERY_PATHS_V1.retire
          ? Promise.resolve(new Response(null, { status: 204 }))
          : new Promise<Response>(() => undefined),
      ),
    );
    const { load } = modules();
    const started = await startProjectBrowserDocument(
      document,
      () => ({
        prepare: () => new Promise(() => undefined),
        prepareFresh: () => new Promise(() => undefined),
        discardPoisoned() {},
      }),
      { loadStandaloneHelm: load },
    );
    if ("kind" in started) throw new Error("expected a project browser client");
    client = started;
    await afterPaint();
    expect(load).not.toHaveBeenCalled();
    document.documentElement.setAttribute(DELIVERY, "refused");
    await afterPaint();
    expect(load).toHaveBeenCalled();
  });

  /** A framed editor document; its parent window stands in for the page. */
  function framed(): { target: Document; view: Window; delivered: () => unknown[] } {
    frame = document.body.appendChild(document.createElement("iframe"));
    const view = frame.contentWindow!;
    const target = frame.contentDocument!;
    target.body.innerHTML = shellHtml(MODULE_PATH);
    target.documentElement.setAttribute(KARSTBOX, PAGE);
    target.documentElement.setAttribute("data-karstbox-client", CLIENT_ID);
    // jsdom's own top window, which the test environment's `window` only copies.
    const parent = view.parent;
    const posted = vi.spyOn(parent, "postMessage").mockImplementation(() => undefined);
    const fromPage = (data: object) =>
      view.dispatchEvent(
        new (view as unknown as typeof globalThis).MessageEvent("message", {
          data,
          origin: PAGE,
          source: parent,
        }),
      );
    return {
      target,
      view,
      delivered: () => {
        // The page's side of the handshake: challenge, then bound.
        const type = "host-karstbox";
        const binding = { generation: "g1", browserClientId: CLIENT_ID };
        fromPage({ type, action: "challenge", ...binding });
        fromPage({ type, action: "bound", ...binding });
        return posted.mock.calls
          .map(([message]) => message as { action?: string; outcome?: string })
          .filter((message) => message.action === "delivered")
          .map((message) => message.outcome);
      },
    };
  }

  it("shows the frame at the mark with no Helm module loaded, and hands the bridge to Settings, the footer and Resources", async () => {
    const { target, view, delivered } = framed();
    const { load } = modules();
    presenters(target, load);
    const [host, ...others] = ["[data-settings]", "[data-helm-chrome]", "[data-resources]"].map(
      (selector) => target.querySelector<HTMLElement & { karstboxBridge?: unknown }>(selector)!,
    );
    expect(host!.karstboxBridge).toBeDefined();
    for (const other of others) expect(other.karstboxBridge).toBe(host!.karstboxBridge);
    target.documentElement.setAttribute(DELIVERY, "installed");
    await settle();
    expect(delivered()).toEqual(["installed"]);
    expect(load).not.toHaveBeenCalled();
    settings!.dispose();
    settings = undefined;
    for (const each of [host!, ...others]) expect(each.karstboxBridge).toBeUndefined();
    await afterPaint(view);
  });

  it("offers Retry Studio after a failed load, and the frame still shows", async () => {
    const { target, view, delivered } = framed();
    const load = vi.fn(() => Promise.reject(new Error("library offline")));
    const helm = presenters(target, load);
    target.documentElement.setAttribute(DELIVERY, "refused");
    await settle();
    expect(delivered()).toEqual(["refused"]);
    helm.setApplicationMounted(false);
    await afterPaint(view);
    const chrome = target.querySelector("[data-helm-chrome]")!;
    expect(chrome.textContent).toContain("Studio could not load: library offline");
    expect(chrome.querySelector("button")?.textContent).toBe("Retry Studio");
    const calls = load.mock.calls.length;
    chrome.querySelector("button")!.click();
    expect(load.mock.calls.length).toBeGreaterThan(calls);
  });
});

describe("project document start", () => {
  const idleInstaller = (): TransactionalProjectReleaseInstaller => ({
    prepare: () => new Promise(() => undefined),
    prepareFresh: () => new Promise(() => undefined),
    discardPoisoned() {
      /* no application */
    },
  });

  it("hands the panels the client id and shows the standalone panel while waiting", async () => {
    const host = page(true);
    // The release feed never answers: the document stays `waiting` with no application. Stopping
    // retires the document's UI mount, which the host acknowledges.
    const fetch = vi.fn((url: URL) =>
      url.pathname === PROJECT_UI_DELIVERY_PATHS_V1.retire
        ? Promise.resolve(new Response(null, { status: 204 }))
        : new Promise<Response>(() => undefined),
    );
    vi.stubGlobal("fetch", fetch);
    const fake = panelModule();
    const started = await startProjectBrowserDocument(document, idleInstaller, {
      loadStandaloneHelm: async () => fake.module,
    });
    if ("kind" in started) throw new Error("expected a project browser client");
    client = started;
    expect(document.querySelector("script[data-project-bootstrap]")).toBeNull();
    expect(document.documentElement.getAttribute(PROJECT_BROWSER_CLIENT_ATTRIBUTE)).toBe(CLIENT_ID);
    await settle();
    expect(client.phase).toBe("waiting");
    expect(standalone(host)).toHaveLength(1);
    await client.stop();
    expect(client.phase).toBe("stopped");
    expect(
      fetch.mock.calls.filter(([url]) => url.pathname === PROJECT_UI_DELIVERY_PATHS_V1.retire),
    ).toHaveLength(1);
  });

  it("shows the standalone panel when the document cannot start", async () => {
    const host = page(false);
    const fake = panelModule();
    await expect(
      startProjectBrowserDocument(document, idleInstaller, {
        loadStandaloneHelm: async () => fake.module,
      }),
    ).rejects.toThrow(/bootstrap is missing/);
    await settle();
    expect(standalone(host)).toHaveLength(1);
  });
});

/**
 * A served document through the real start path, its requests and module loads recorded. The
 * installer stands in for the runtime adapter and binds a library the preview controller reads.
 */
async function servedDocument(input: {
  readonly helmWithheld: boolean;
  readonly failure?: boolean;
  /** Parse the same markup with no bootstrap at all. */
  readonly withoutBootstrap?: boolean;
  readonly karstbox?: boolean;
  /** The document's own head: the service passes a named release's library preloads here. */
  readonly headHtml?: string;
  /** `execution.partialPreviewFence`. */
  readonly partialPreviewFence?: boolean;
  /** The page's address. */
  readonly href?: string;
}) {
  const hex = (fill: string) => fill.repeat(CANONICAL_DIGEST_HEX_LENGTH);
  const bytes = (text: string) => new TextEncoder().encode(text);
  const moduleUrl = (fill: string) => `/m/b3-${fill.repeat(32)}.js`;
  const assets = new ProjectShellAssets(
    {
      javascript: bytes("export{}"),
      stylesheet: bytes("main{}"),
      uiStylesheet: bytes("[data-helm]{display:block}"),
      graphJavascript: bytes("export class Graph {}"),
      highlighterJavascript: bytes("export const highlighter = 1;"),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: bytes("export const programRuntime = 1;"),
    },
    {
      entry: moduleUrl("1"),
      base: moduleUrl("2"),
      preloads: [moduleUrl("2"), moduleUrl("3")],
      modules: new Map(),
    },
  );
  const asset = (path: string, fill: string, mediaType: string) => ({
    path,
    digest: `b3:${hex(fill)}`,
    bytes: 1,
    mediaType,
  });
  const release = {
    projectId: `npr2_b3:${hex("1")}`,
    versionId: `b3:${hex("2")}`,
    publicationRef: `pp1_b3:${hex("4")}`,
    revision: asset("/assets/client-revision.json", "5", "application/json"),
    stylesheet: asset(`/__karst/stylesheet/input/b3:${hex("6")}`, "6", "text/css"),
  };
  const releaseHeaders = {
    [PROJECT_BROWSER_PROJECT_HEADER]: release.projectId,
    [PROJECT_BROWSER_VERSION_HEADER]: release.versionId,
    [PROJECT_BROWSER_PUBLICATION_HEADER]: release.publicationRef,
    [PROJECT_BROWSER_REVISION_HEADER]: release.revision.digest,
    [PROJECT_BROWSER_STYLESHEET_HEADER]: release.stylesheet.digest,
  };
  const cursor = { epoch: "host1", seq: 1 };
  const bootstrap = ownProjectBrowserBootstrapV1({
    revision: 2,
    browserOrigin: "http://127.0.0.1:4411",
    browserClientId: CLIENT_ID,
    paths: PROJECT_BROWSER_PATHS_V1,
    bounds: {
      sseMaxEventBytes: 32_768,
      sseMaxFieldBytes: 32_768,
      immutableCacheEntries: 2,
      immutableCacheBytes: 1_024,
      immutableAssetBytes: 512,
    },
    publicEnvironment: {},
    ...(input.helmWithheld ? { helmWithheld: true } : {}),
    ...(input.partialPreviewFence === true ? { partialPreviewFence: true } : {}),
    ...(input.karstbox === true
      ? { karstbox: { pageOrigin: "https://page.example.test", browserClientId: CLIENT_ID } }
      : {}),
    ...(input.failure === true
      ? {
          selection: {
            kind: "failure",
            failure: {
              revision: 1,
              kind: "bootstrap-failure",
              attemptId: `pba1_${"a".repeat(32)}`,
              cursor,
              release,
              diagnostic: {
                code: "KST_SSR_RENDER_TIMEOUT",
                fault: "user",
                repairId: "shorten-ssr-render",
                params: {},
              },
            },
          },
        }
      : {}),
  });
  const html = new TextDecoder()
    .decode(
      assets.document({
        bootstrap,
        inert: input.failure !== true,
        ...(input.headHtml === undefined ? {} : { headHtml: input.headHtml }),
      }),
    )
    .replace(
      input.withoutBootstrap === true ? /<script type="application\/json".*?<\/script>/u : "",
      "",
    );
  const { JSDOM } = (await import("jsdom" as string)) as {
    JSDOM: new (html: string) => { window: { document: Document } };
  };
  const dom = new JSDOM(html);
  const requested: string[] = [];
  const loaded: string[] = [];
  const reloads: string[] = [];
  const replaced: string[] = [];
  const encoder = new TextEncoder();
  let feed!: ReadableStreamDefaultController<Uint8Array>;
  const view = {
    fetch: async (target: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(target as string | URL), bootstrap.browserOrigin).pathname;
      requested.push(path);
      if (path === PROJECT_BROWSER_PATHS_V1.clientState) {
        const request = JSON.parse(init?.body as string) as {
          kind: string;
          cursor: unknown;
          projectId: unknown;
          versionId: unknown;
        };
        return Response.json(
          {
            revision: 1,
            kind: request.kind === "installed" ? "installed-eligible" : "client-held",
            cursor: request.cursor,
            projectId: request.projectId,
            versionId: request.versionId,
          },
          { headers: releaseHeaders },
        );
      }
      if (path === PROJECT_BROWSER_PATHS_V1.snapshot) {
        return Response.json(
          { revision: 1, kind: "snapshot", cursor, release, publicEnvironment: {} },
          { headers: releaseHeaders },
        );
      }
      if (path === PROJECT_BROWSER_PATHS_V1.events) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              feed = controller;
              controller.enqueue(
                encoder.encode(
                  `id: pbe1.host1.1\nevent: release\ndata: ${JSON.stringify({
                    revision: 1,
                    kind: "release",
                    cursor,
                    release,
                    publicEnvironment: {},
                  })}\n\n`,
                ),
              );
            },
          }),
          {
            headers: {
              "content-type": "text/event-stream",
              [PROJECT_SHELL_IDENTITY_HEADER]: assets.identity,
            },
          },
        );
      }
      return new Response(null, { status: path === PREVIEW_PATH_V1 ? 403 : 204 });
    },
    location: {
      pathname: "/",
      search: "",
      href: input.href ?? "http://127.0.0.1:4411/",
      reload: () => {
        reloads.push("reload");
      },
    },
    history: {
      state: null,
      replaceState: (_state: unknown, _unused: string, url?: string | URL | null) => {
        replaced.push(String(url));
      },
    },
    addEventListener() {},
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  };
  const document = new Proxy(dom.window.document, {
    get(target, key) {
      if (key === "defaultView") return view;
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  }) as Document;
  Object.assign(view, { document });
  const commits: string[] = [];
  const start = () =>
    startProjectBrowserDocument(
      document,
      (options) => ({
        async prepare(value) {
          options.onLibrary?.({
            installedClientImagePort: {
              current: () => ({ installation: { _$clientStore: {} } }),
            },
            interpretedRecordOf: () => null,
            previewInterpretedSuccessor: () => false,
            revertClientPreview() {},
          });
          return {
            commit() {
              commits.push(value.versionId);
              return { outcome: "committed" as const };
            },
            abort() {},
          };
        },
        discardPoisoned() {},
        async prepareFresh() {
          throw new Error("unexpected fresh install");
        },
      }),
      {
        loadStandaloneHelm: async (path) => {
          loaded.push(path);
          return { mountHelmPanel: () => () => undefined };
        },
        streamFetch: view.fetch,
      },
    );
  return {
    assets,
    release,
    dom,
    html,
    requested,
    loaded,
    reloads,
    replaced,
    commits,
    start,
    send: (event: string, data: object) =>
      feed.enqueue(
        encoder.encode(`id: pbe1.host1.1\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
      ),
  };
}

describe("the dock's host", () => {
  it("is registered with the fence at start, so a lease leaves it usable while it fences a body portal", async () => {
    const page = await servedDocument({ helmWithheld: false, partialPreviewFence: true });
    const started = await page.start();
    if ("kind" in started) throw new Error("expected a project browser client");
    client = started;
    await vi.waitFor(() => expect(client!.phase).toBe("active"));
    const document = page.dom.window.document;
    const host = document.querySelector("body > [data-helm-dock]")!;
    expect(host.previousElementSibling?.matches("[data-helm-shell]")).toBe(true);
    const portal = document.body.appendChild(document.createElement("div"));
    const release = blockPartialPreviewInteraction(document);
    try {
      expect(portal.hasAttribute("inert")).toBe(true);
      expect(host.hasAttribute("inert")).toBe(false);
    } finally {
      release();
    }
    expect(portal.hasAttribute("inert")).toBe(false);
  });
});

describe("a Karst key link", () => {
  it("leaves the address before the document start's first await, its key kept for Helm", async () => {
    const page = await servedDocument({
      helmWithheld: false,
      href: "http://127.0.0.1:4411/#top&karst-key=sk-or-v1-linked",
    });
    const started = page.start();
    // Synchronously: nothing the start awaits (and no application module) ran yet.
    expect(page.replaced).toEqual(["http://127.0.0.1:4411/#top"]);
    expect(takeLinkedKarstKey()).toBe("sk-or-v1-linked");
    const result = await started;
    if (!("kind" in result)) client = result;
  });
});

describe("a document that withholds Helm", () => {
  /**
   * Every route the document itself requests: "page delivery" needs no role, "attachment status" a
   * signed-in user. An application's `karst/chat` on this page is the application's own code: it opens
   * the conversation routes, which a member's page may, on the client id the document marks below.
   */
  const PAGE_DELIVERY = new Set<string>([
    ...Object.values(PROJECT_BROWSER_PATHS_V1),
    PROJECT_BROWSER_DIAGNOSTIC_PATH,
    PROJECT_BROWSER_ATTACHMENT_STATUS_PATH,
    ...Object.values(PROJECT_UI_DELIVERY_PATHS_V1),
  ]);

  it("writes no Helm host or panel preload, and keeps the shell identity", async () => {
    const { html, assets } = await servedDocument({ helmWithheld: true });
    expect(html).toContain(`<meta name="host-project-shell" content="${assets.identity}">`);
    expect(html).toContain(`<link rel="stylesheet" href="${assets.manifest.stylesheet.path}">`);
    expect(html).toContain("<body><div data-project-application inert>");
    for (const absent of [
      "data-helm",
      "data-history",
      "data-settings",
      "data-logs",
      "modulepreload",
    ])
      expect(html).not.toContain(absent);
    const offered = await servedDocument({ helmWithheld: false });
    expect(offered.html).toContain("<aside data-helm-shell");
    expect(offered.html).toContain('rel="modulepreload"');
    expect(offered.html).not.toContain("helmWithheld");
    // A karstbox editor naming a release still names the module on its hosts, and fetches it after
    // its first delivery.
    const release = `<link rel="modulepreload" href="/m/b3-${"7".repeat(32)}.js">`;
    const editor = await servedDocument({
      helmWithheld: false,
      karstbox: true,
      headHtml: release,
    });
    expect(editor.html).toContain("<aside data-helm-shell");
    expect(editor.html.match(/rel="modulepreload"/g)).toHaveLength(1);
    expect(editor.html).toContain(release);
    expect(editor.html).toContain(`data-helm-module="/m/b3-${"1".repeat(32)}.js"`);
    // With no release yet it keeps the panel's hints: the application it installs shares those modules.
    const first = await servedDocument({ helmWithheld: false, karstbox: true });
    expect(first.html).toContain(`<link rel="modulepreload" href="/m/b3-${"3".repeat(32)}.js">`);
  });

  it("loads the application, marks the page, loads no Helm module and fetches no preview", async () => {
    const page = await servedDocument({ helmWithheld: true });
    const started = await page.start();
    if ("kind" in started) throw new Error("expected a project browser client");
    client = started;
    await vi.waitFor(() => expect(client!.phase).toBe("active"));
    expect(page.commits).toEqual([page.release.versionId]);
    const root = page.dom.window.document.documentElement;
    expect(root.getAttribute("data-helm-withheld")).toBe("");
    expect(root.getAttribute(PROJECT_BROWSER_CLIENT_ATTRIBUTE)).toMatch(/^pbc1_/);
    page.send("preview", { revision: 1, kind: "preview-changed" });
    await settle();
    await settle();
    expect(page.requested).not.toContain(PREVIEW_PATH_V1);
    expect(page.loaded).toEqual([]);
    // Nothing else either: a page's requests stay on routes that need no role.
    expect(page.requested.filter((path) => !PAGE_DELIVERY.has(path))).toEqual([]);
  });

  it("is what stops them: the same document offering Helm loads its modules and fetches the preview", async () => {
    const page = await servedDocument({ helmWithheld: false });
    const started = await page.start();
    if ("kind" in started) throw new Error("expected a project browser client");
    client = started;
    await vi.waitFor(() => expect(client!.phase).toBe("active"));
    expect(page.dom.window.document.documentElement.hasAttribute("data-helm-withheld")).toBe(false);
    page.send("preview", { revision: 1, kind: "preview-changed" });
    await vi.waitFor(() => expect(page.requested).toContain(PREVIEW_PATH_V1));
    expect(page.loaded.length).toBeGreaterThan(0);
  });

  it("still reloads when the gateway swaps the shell", async () => {
    const page = await servedDocument({ helmWithheld: true });
    const started = await page.start();
    if ("kind" in started) throw new Error("expected a project browser client");
    client = started;
    await vi.waitFor(() => expect(client!.phase).toBe("active"));
    expect(page.reloads).toEqual([]);
    page.send("shell", { revision: 1, kind: "shell", identity: page.assets.identity });
    await settle();
    expect(page.reloads).toEqual([]);
    page.send("shell", {
      revision: 1,
      kind: "shell",
      identity: `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    });
    await vi.waitFor(() => expect(page.reloads).toEqual(["reload"]));
    expect(page.loaded).toEqual([]);
  });

  it("starts no Helm on its failure document", async () => {
    const page = await servedDocument({ helmWithheld: true, failure: true });
    const started = await page.start();
    if (!("kind" in started)) throw new Error("expected the failure follower");
    await settle();
    expect(page.dom.window.document.documentElement.hasAttribute("data-helm-withheld")).toBe(true);
    expect(page.loaded).toEqual([]);
    expect(page.commits).toEqual([]);
    started.stop();
  });

  it("fails closed when its bootstrap cannot be read: no release installs and no panel starts", async () => {
    const page = await servedDocument({ helmWithheld: true, withoutBootstrap: true });
    await expect(page.start()).rejects.toThrow(/bootstrap is missing/u);
    await settle();
    expect(page.loaded).toEqual([]);
    expect(page.commits).toEqual([]);
    expect(page.requested).toEqual([]);
  });
});
