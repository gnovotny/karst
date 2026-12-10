import { KARSTBOX_PI_AGENT_SUBDIRECTORY } from "@karst/os/browser-storage";
// The karstbox page in Chrome, as a top-level document on
// the sandbox origin (the harness's karstbox mode). Each case opens its own origins, so its storage
// starts empty. Cases: one same-origin runtime through frame reloads, guest-worker eviction, a
// two-tab hand-off and forced the service process exits (restart once, then KST_BROWSER_RUNTIME_STOPPED); an edit accepted just before
// the runtime ended, whose stopped backup native Karst reads; a backup with rows and a chat that `karst create
// --from-backup` makes a native project; an npm dependency added by the agent; a history commit cut by termination; the
// support-check refusal without isolation; Reset (stores gone, login and chosen model kept); the
// incompatible-history screen offering Start fresh and Download backup, not Try again; an exact
// reload of a reserved revision; the resource monitor (measured Authoring, guest memory and
// lateness, a restart's new generation, a refused measurement); and, under
// qualification only, two 10-minute idle cases.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";
import type { Frame, Page, Worker as RuntimeWorker } from "playwright";

import { startScriptedPiResponsesServer } from "../../../../tools/replay/scripted-provider.mjs";
import { SETTINGS_CHANGED_EVENT } from "../../../chat/src/settings-events.js";
import {
  BROWSER_DIRECT_MODEL_ORIGINS,
  browserModelRouteOrigins,
} from "../../../project-service/src/browser-helm-launch.js";
import {
  decodeLibraryPartition,
  libraryPartitionClosure,
} from "../../../client-compiler/src/compile/library-partition.js";
import { ensureImage, imageTree } from "../../src/image.js";
import { openHarness, type Harness } from "../src/harness.js";
import type { OriginUrls, SandboxConnectOrigins } from "../../src/headers.js";
import { expected113 } from "./expected-headers.js";
import { inspectionOutput, type RuntimeInspection } from "./runtime-inspection.js";
import {
  observeWork,
  revisionStableRuntimeWorkers,
  runtimeProcessWorker,
  runtimeWorkers,
  workCounts,
} from "./journey-runtimes.js";
import { OPENAI_CHAT_TITLE, observedProjectMutations } from "./scripted-project-source.js";
import { EMPTY_STARTER_PAGE, shownIn } from "./starter-page.js";
import { observedNodes } from "../../../project-service/test/helpers/page-observation-probe.js";
import { bundleAgentDriver } from "../scripts/agent-driver-bundle.mjs";
import { admitEjectFilesV5 } from "../../../cli/src/admit-v5.js";
import { nodeCreateDependencies, runCreate } from "../../../cli/src/create.js";
import { runCreateFromBackupCli } from "../../../cli/src/create-from-backup.js";
import { npmClosurePinOverrides } from "../../../dependencies/src/release.js";
import { RELEASE_PATCHES } from "@karst/catalog/solid-ecosystem";
import { releaseDirectDependencies, upgradeProject } from "../../../cli/src/upgrade.js";
import { sourceRuntimeRelease } from "../../../cli/test/helpers/source-runtime-release.js";
import { createProjectActivityBus } from "../../../project-service/src/activity.js";
import { listDevelopmentConversations } from "../../../project-service/src/conversation-store.js";
import { reserveLoopbackPort } from "../../../project-service/src/local-process-lifecycle.js";
import { nodeProjectRootFileSystem } from "../../../project-service/src/node-adapters.js";
import { startNodeProjectService } from "../../../project-service/src/node-project-service.js";
import { checkAcceptedLockfile } from "../../../project-service/src/project-dependencies.js";
import { validateProjectRoot } from "../../../project-service/src/project-root.js";
import { readmitProjectUnderInstalledRelease } from "../../../project-service/src/project-upgrade.js";
import { openAcceptedProjectHistoryReadOnlyInternal } from "../../../authoring/src/accepted-project-history/read-only-internal.js";
import {
  canonicalDigest,
  encodeAtomicEnvelope,
  slotCodec,
} from "../../../project-service/src/atomic-store.js";

const fflate = createRequire(new URL("../../package.json", import.meta.url))("fflate") as {
  unzipSync(data: Uint8Array): Record<string, Uint8Array>;
};
const BOOT_MS = 300_000;
const qualification = process.env.KARST_BROWSER_QUALIFICATION === "1";
const startedAt = Date.now();
function stage(name: string): void {
  process.stdout.write(`KARSTBOX_STAGE ${name} ${Math.round((Date.now() - startedAt) / 1000)}s\n`);
}

/** The browser image, verified once per file: its inputs do not change during a run. */
let imageBuild: ReturnType<typeof ensureImage> | undefined;
const browserImage = (): ReturnType<typeof ensureImage> => (imageBuild ??= ensureImage());
/** The single-origin preview Service Worker's script: the image's own, beneath its version. */
const previewWorkerScript = async (origin: string): Promise<string> =>
  `${origin}/host/image/${(await browserImage()).boot.version}/host/preview/service-worker.js`;

/** The agent driver program, bundled once per file from its constant sources. */
let agentDriver: Promise<string> | undefined;
const agentDriverBundle = (): Promise<string> => (agentDriver ??= bundleAgentDriver());

/** The karstbox page on the browser image. */
async function openKarstbox(
  options: {
    connect?: SandboxConnectOrigins;
    routes?: Parameters<typeof openHarness>[0]["routes"];
    originMode?: "single" | "separate";
    embedding?: boolean;
  } = {},
): Promise<Harness> {
  const image = await browserImage();
  const digest = image.boot.version;
  const originMode = options.originMode ?? "single";
  return await openHarness({
    originMode,
    ...(options.embedding === undefined ? {} : { embedding: options.embedding }),
    expected: (origins) => expected113(origins, options.connect),
    ...(options.connect === undefined ? {} : { connect: options.connect }),
    imageOverride: image,
    ...(options.routes === undefined ? {} : { routes: options.routes }),
    karstbox: (origins: OriginUrls) => ({
      imageVersion: digest,
      previewOrigin: origins.preview,
      originMode,
      debug: true,
    }),
  });
}

/** Screens the page leaves only on a visitor's action (`lifecycle.js`). */
const ACTION_SCREENS = [
  "phone",
  "failed",
  "stopped",
  "reset-failed",
  "unsupported",
  "unconfigured",
];

/** Waits for screen `name`; fails at once when the page shows a screen it leaves only on an action. */
async function screen(target: Page | Frame, name: string, timeout = BOOT_MS): Promise<void> {
  let shown: unknown;
  try {
    shown = await (
      await target.waitForFunction(
        ([name, stops]) => {
          const shown = document.documentElement.dataset.pageScreen;
          return shown === name || (shown !== undefined && stops.includes(shown)) ? shown : false;
        },
        [name, ACTION_SCREENS.filter((stop) => stop !== name)] as const,
        { timeout },
      )
    ).jsonValue();
  } catch (error) {
    shown = error;
  }
  if (shown !== name) {
    const state = await target
      .evaluate(() => ({
        // oxlint-disable-next-line typescript/no-misused-spread -- copies a DOMStringMap's data attributes
        ...document.documentElement.dataset,
        message: document.getElementById("page-message")?.textContent,
        detail: document.getElementById("page-code")?.textContent,
        cause: document.getElementById("page-detail")?.textContent,
      }))
      .catch(() => undefined);
    throw new Error(`karstbox screen ${name} not reached: ${JSON.stringify(state)}`, {
      cause: shown,
    });
  }
}

async function dataset(page: Page): Promise<Record<string, string | undefined>> {
  // oxlint-disable-next-line typescript/no-misused-spread -- copies a DOMStringMap's data attributes
  return await page.evaluate(() => ({ ...document.documentElement.dataset }));
}

/** The editor in the page's preview frame, once the project shell has booted. */
async function editor(page: Page): Promise<Frame> {
  const handle = await page.waitForSelector("iframe#host-page-preview", {
    timeout: BOOT_MS,
  });
  const frame = await handle.contentFrame();
  if (!frame) throw new Error("preview frame is absent");
  await frame.waitForSelector("html[data-project-client]", { state: "attached", timeout: 180_000 });
  return frame;
}

/** Waits for a starting screen whose panel reports `report` (a restart or reset in progress). */
async function startingWith(page: Page, report: string): Promise<void> {
  await page.waitForFunction(
    (report) => {
      const state = (
        window as unknown as { karstPage: { state(): { screen: string; report?: string } } }
      ).karstPage.state();
      return state.screen === "starting" && state.report === report;
    },
    report,
    { timeout: BOOT_MS },
  );
  // The page paces its screens (`status-display.js`): the panel shows the report after the state has it.
  await expect.poll(() => page.textContent("#page-report"), { timeout: 30_000 }).toBe(report);
}

/** Helm starts closed in a fresh tab: opens it from the dock's Studio button or the launcher. */
async function openStudio(frame: Frame | Page): Promise<void> {
  if (await frame.locator('[data-helm-tab="settings"]').isVisible()) return;
  await frame
    .locator(
      '[data-helm-dock-place]:not([data-helm-standalone]) [data-helm-dock-action="studio"], [data-helm-shell-action="open"]',
    )
    .first()
    .click();
}

async function running(page: Page): Promise<Frame> {
  await screen(page, "running");
  return await editor(page);
}

async function mirroredRoute(page: Page, frame: Frame, path: string): Promise<void> {
  const selected = (url: string) => {
    const value = new URL(url);
    return value.pathname + value.search + value.hash;
  };
  await expect
    .poll(() => [selected(page.url()), selected(frame.url())], { timeout: 30_000 })
    .toEqual([path, path]);
}

/** The launcher adds no inset or decoration around the independently reloadable project. */
async function fullscreenProject(page: Page): Promise<void> {
  const layout = await page.evaluate(() => {
    const rect = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    const undecorated = (element: Element) => {
      const style = getComputedStyle(element);
      return [
        style.marginTop,
        style.marginRight,
        style.marginBottom,
        style.marginLeft,
        style.paddingTop,
        style.paddingRight,
        style.paddingBottom,
        style.paddingLeft,
        style.borderTopWidth,
        style.borderRightWidth,
        style.borderBottomWidth,
        style.borderLeftWidth,
      ].every((value) => value === "0px");
    };
    const frame = document.querySelector("iframe#host-page-preview")!;
    const host = frame.parentElement!;
    return {
      frame: rect(frame),
      host: rect(host),
      viewport: { x: 0, y: 0, width: innerWidth, height: innerHeight },
      undecorated: undecorated(frame) && undecorated(host),
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
  expect(layout.frame).toEqual(layout.viewport);
  expect(layout.host).toEqual(layout.viewport);
  expect(layout.undecorated).toBe(true);
  expect(layout.horizontalOverflow).toBe(false);
}

/** What the page's tests read (`window.karstPage`). */
async function lifecycleState(page: Page): Promise<Record<string, unknown>> {
  return await page.evaluate(() =>
    (window as unknown as { karstPage: { state(): Record<string, unknown> } }).karstPage.state(),
  );
}

/** Join the same document handshake the editor uses; the generation is not a URL or storage key. */
async function bridgeIdentity(
  frame: Frame,
  origin: string,
): Promise<{ generation: string; browserClientId: string }> {
  return await frame.evaluate(
    (origin) =>
      new Promise((resolve, reject) => {
        const browserClientId = document.documentElement.getAttribute("data-karstbox-client");
        const timer = setTimeout(() => {
          window.removeEventListener("message", listener);
          reject(new Error("bridge bind timed out"));
        }, 10_000);
        const listener = (event: MessageEvent) => {
          if (
            event.origin !== origin ||
            event.source !== window.parent ||
            event.data?.type !== "host-karstbox"
          )
            return;
          if (event.data.action === "hello-required") {
            window.parent.postMessage(
              {
                type: "host-karstbox",
                action: "hello",
                browserClientId,
                helloToken: event.data.helloToken,
              },
              origin,
            );
          }
          if (event.data.action === "challenge" && event.data.browserClientId === browserClientId) {
            window.parent.postMessage(
              {
                type: "host-karstbox",
                action: "ready",
                generation: event.data.generation,
                browserClientId,
              },
              origin,
            );
          }
          if (event.data.action === "bound" && event.data.browserClientId === browserClientId) {
            clearTimeout(timer);
            window.removeEventListener("message", listener);
            resolve({
              generation: event.data.generation as string,
              browserClientId: event.data.browserClientId as string,
            });
          }
        };
        window.addEventListener("message", listener);
        window.parent.postMessage(
          { type: "host-karstbox", action: "hello", browserClientId },
          origin,
        );
      }),
    origin,
  );
}

async function control(frame: Frame, origin: string, action: string): Promise<void> {
  const identity = await bridgeIdentity(frame, origin);
  await frame.evaluate(
    ({ origin, action, identity }) => {
      window.parent.postMessage({ type: "host-karstbox", action, ...identity }, origin);
    },
    { origin, action, identity },
  );
}

async function crash(page: Page): Promise<void> {
  await page.evaluate(() =>
    (window as unknown as { karstPage: { crash(): Promise<void> } }).karstPage.crash(),
  );
}

async function settings(
  frame: Frame,
  path: string,
  body?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return await frame.evaluate(
    async ({ path, body }) => {
      const clientId = document.documentElement.getAttribute("data-project-client") ?? "";
      const response = await fetch(path, {
        method: body === undefined ? "GET" : "POST",
        cache: "no-store",
        headers: { "content-type": "application/json", "x-karst-project-client": clientId },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!response.ok) {
        throw new Error(
          `settings ${path} HTTP ${response.status}: ${(await response.text()).slice(0, 2000)} ` +
            `(client ${JSON.stringify(clientId)}, now ${JSON.stringify(document.documentElement.getAttribute("data-project-client"))}, ` +
            `${performance.timeOrigin})`,
        );
      }
      const text = await response.text();
      return text.length === 0 ? {} : (JSON.parse(text) as Record<string, unknown>);
    },
    { path, body },
  );
}

async function command(
  frame: Frame,
  conversationId: string,
  commandValue: Record<string, unknown>,
  contextToken?: string,
): Promise<Record<string, unknown>> {
  return await frame.evaluate(
    async ({ conversationId, commandValue, contextToken }) => {
      const clientId = document.documentElement.getAttribute("data-project-client") ?? "";
      const response = await fetch(
        `/__karst/conversations/${encodeURIComponent(conversationId)}/commands`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-karst-project-client": clientId },
          body: JSON.stringify({
            id: crypto.randomUUID(),
            command: commandValue,
            ...(contextToken === undefined ? {} : { expectedContextToken: contextToken }),
          }),
        },
      );
      return (await response.json()) as Record<string, unknown>;
    },
    { conversationId, commandValue, contextToken },
  );
}

/** New conversation, as the panel's New sends it: the collection creates a Helm conversation and starts its child. */
async function createConversation(frame: Frame): Promise<string> {
  const created = await settings(frame, "/__karst/conversations", {
    id: crypto.randomUUID(),
    kind: "helm",
  });
  expect(created, JSON.stringify(created)).toMatchObject({
    ok: true,
    conversationId: expect.any(String),
  });
  return String(created.conversationId);
}

/** The project's conversation catalogue ids. */
async function conversationIds(frame: Frame): Promise<string[]> {
  return ((await settings(frame, "/__karst/conversations")).sessions as { id: string }[]).map(
    (row) => row.id,
  );
}

/**
 * The conversation's current state through the document's own conversations channel: its first
 * read subscribes the conversation for the rest of the document's life, as a panel selection does.
 * The Helm panel creates the channel when it mounts, so a document that has just loaded (the deep
 * page save's reload) has none for its first few hundred milliseconds: the read waits for it.
 */
async function snapshot(frame: Frame, conversationId: string): Promise<Record<string, unknown>> {
  return await frame.evaluate(async (conversationId) => {
    type View = { state(): Record<string, unknown> | null; failure(): { kind: string } | null };
    const holder = globalThis as unknown as Record<
      symbol,
      { subscribe(id: string): View } | undefined
    > & { karstJourneyViews?: Map<string, View> };
    const deadline = Date.now() + 60_000;
    let channel = holder[Symbol.for("karst.helm.page-channel.v2")];
    while (channel === undefined) {
      if (Date.now() > deadline) throw new Error("the document has no conversations channel");
      await new Promise((resolve) => setTimeout(resolve, 50));
      channel = holder[Symbol.for("karst.helm.page-channel.v2")];
    }
    const views = (holder.karstJourneyViews ??= new Map());
    let view = views.get(conversationId);
    if (view === undefined) {
      view = channel.subscribe(conversationId);
      views.set(conversationId, view);
    }
    while (view.state() === null) {
      const failure = view.failure();
      if (failure?.kind === "diagnostic")
        throw new Error(`conversation ${conversationId} refused: ${JSON.stringify(failure)}`);
      if (Date.now() > deadline)
        throw new Error(`conversation ${conversationId} delivered no snapshot`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return view.state()!;
  }, conversationId);
}

/** Run a discovery step in a sandbox-origin document with no runtime: the karstbox page is left for terms.html. */
async function withoutRuntime<T>(harness: Harness, action: Record<string, unknown>): Promise<T> {
  await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);
  return await harness.run<T>("phase-e-karstbox.js", action);
}

async function downloadedZip(
  page: Page,
  click: () => Promise<unknown>,
  reportTarget: Page | Frame = page,
): Promise<Record<string, Uint8Array>> {
  const refused = reportTarget
    .waitForFunction(
      () => {
        // A launcher backup reports on its screen; an editor's Download app or backup report goes
        // to Helm's toast, without updating the launcher state.
        const report = (
          window as unknown as { karstPage?: { state(): { report?: string } } }
        ).karstPage?.state().report;
        if (report?.startsWith("Backup failed:")) return report;
        const text = document.body.textContent ?? "";
        return /Download (?:app|backup) failed/u.test(text) && /KST_[A-Z0-9_]+/u.test(text)
          ? text
          : false;
      },
      undefined,
      { timeout: BOOT_MS },
    )
    .then(async (handle) => {
      throw new Error(String(await handle.jsonValue()));
    });
  const [download] = await Promise.all([
    Promise.race([page.waitForEvent("download", { timeout: BOOT_MS }), refused]),
    click(),
  ]);
  const path = await download.path();
  if (path === null) throw new Error("the export download has no file");
  return fflate.unzipSync(new Uint8Array(await readFile(path)));
}

async function failure(harness: Harness, label: string, error: unknown): Promise<never> {
  const state = await harness.page
    .evaluate(() => ({
      // oxlint-disable-next-line typescript/no-misused-spread -- copies a DOMStringMap's data attributes
      ...document.documentElement.dataset,
      code: document.getElementById("page-code")?.textContent,
      lifecycle: (window as unknown as { karstPage?: { state(): unknown } }).karstPage?.state(),
    }))
    .catch(() => undefined);
  const output = await harness.page
    .evaluate(() =>
      (
        window as unknown as {
          karstPage?: { output?(): { stdout: string; stderr: string } };
        }
      ).karstPage?.output?.(),
    )
    .catch(() => undefined);
  if (output !== undefined) {
    console.error(
      `${label}_OUTPUT`,
      JSON.stringify({
        stdout: output.stdout.slice(-12_000),
        stderr: output.stderr.slice(-12_000),
      }),
    );
  }
  console.error(
    label,
    JSON.stringify({
      state,
      log: harness.log
        .filter(
          (line) =>
            /KST_[A-Z0-9_]+|pageerror|requestfailed|response \d|karstbox|export|eject/iu.test(
              line,
            ) && !line.includes("wasi:"),
        )
        .slice(-40),
    }),
  );
  console.error(label, error);
  throw error;
}

it("ships a karst/helm root whose closure holds no panel code", async () => {
  await browserImage();
  const partition = decodeLibraryPartition(
    await readFile(join(imageTree(), "karst/frozen/library-partition.bin")),
  );
  const closureText = (specifier: string): string => {
    const root = partition.roots.find((row) => row.specifier === specifier);
    if (root === undefined) throw new Error(`the partition has no ${specifier} root`);
    return [...libraryPartitionClosure(partition, [root.url])]
      .map((url) => new TextDecoder().decode(partition.modules.get(url)!.bytes))
      .join("\n");
  };
  const chromeCode = "data-helm-shell-action";
  expect(closureText("karst/helm/panel")).toContain(chromeCode);
  expect(closureText("karst/helm")).not.toContain(chromeCode);
});

it("keeps one same-origin project frame and its runtime through reload and guest-worker eviction, hands the runtime to another tab, and stops with KST_BROWSER_RUNTIME_STOPPED on the second service process exit", async () => {
  const harness = await openKarstbox();
  const page = harness.page;
  try {
    await page.addInitScript(() => {
      const NativeWorker = Worker;
      const workers = new Set<Worker>();
      Object.defineProperty(window, "sandboxQualification", {
        value: { workers, retained: [] as Worker[], timeOrigin: performance.timeOrigin },
      });
      window.Worker = class extends NativeWorker {
        constructor(...args: ConstructorParameters<typeof Worker>) {
          super(...args);
          workers.add(this);
        }
        override terminate() {
          workers.delete(this);
          super.terminate();
        }
      };
    });
    const documents: Array<{ url: string; main: boolean; headers: Record<string, string> }> = [];
    page.on("response", async (response) => {
      if (response.request().isNavigationRequest()) {
        documents.push({
          url: response.url(),
          main: response.frame() === page.mainFrame(),
          headers: await response.allHeaders(),
        });
      }
    });
    await page.goto(`${harness.origins.sandbox}/`);
    // Booting shows the loader and its status line, with no title.
    expect(await page.locator("#page-loader").isVisible()).toBe(true);
    expect(await page.locator("#page-title").isHidden()).toBe(true);
    expect(await page.locator("#page-message").textContent()).not.toBe("");
    let frame = await running(page);
    expect(harness.origins.preview).toBe(harness.origins.sandbox);
    expect(harness.origins.app).toBe(harness.origins.sandbox);
    expect(page.frames()).toHaveLength(2);
    expect(await page.locator("iframe").count()).toBe(1);
    // The launcher and the project frame share this URL in single mode: the launcher keeps
    // require-corp, the guest document is credentialless (GAPS #973) and stays isolated.
    const launcherDocument = documents.find(
      (document) => document.main && document.url === `${harness.origins.sandbox}/`,
    );
    expect(launcherDocument?.headers["cross-origin-embedder-policy"]).toBe("require-corp");
    const guestDocument = documents.find(
      (document) => !document.main && document.url === `${harness.origins.preview}/`,
    );
    expect(guestDocument?.headers).toMatchObject({
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-embedder-policy": "credentialless",
      "cross-origin-resource-policy": "cross-origin",
    });
    expect(await frame.evaluate(() => crossOriginIsolated)).toBe(true);
    // The preview Service Worker is the page's own image's, beneath its version (BUGS #1588).
    await page.waitForFunction(
      (script) => navigator.serviceWorker.controller?.scriptURL === script,
      `${await previewWorkerScript(harness.origins.sandbox)}?originMode=single`,
    );
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    const oldIdentity = await bridgeIdentity(frame, harness.origins.sandbox);
    const runtime = await page.evaluate(() => {
      const probe = (
        window as unknown as {
          sandboxQualification: { workers: Set<Worker>; retained: Worker[]; timeOrigin: number };
        }
      ).sandboxQualification;
      probe.retained = [...probe.workers];
      return { timeOrigin: probe.timeOrigin, workerCount: probe.retained.length };
    });
    expect(runtime.workerCount).toBeGreaterThan(0);
    const executionWorkers = runtimeWorkers(page.workers());
    expect(executionWorkers.length).toBeGreaterThan(0);
    const retainedRuntime = async () => {
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(runtime.timeOrigin);
      expect(executionWorkers.every((worker) => page.workers().includes(worker))).toBe(true);
    };
    await frame.goto(`${harness.origins.preview}/independent-reload?selected=exact#first`);
    frame = await editor(page);
    await mirroredRoute(page, frame, "/independent-reload?selected=exact#first");
    await retainedRuntime();
    const current = await bridgeIdentity(frame, harness.origins.sandbox);
    expect(current.browserClientId).not.toBe(oldIdentity.browserClientId);
    expect(current.generation).not.toBe(oldIdentity.generation);
    // Delayed controls from the old document cannot Reset the current project.
    await frame.evaluate(
      ({ origin, identity }) => {
        window.parent.postMessage({ type: "host-karstbox", action: "reset", ...identity }, origin);
      },
      { origin: harness.origins.sandbox, identity: oldIdentity },
    );
    expect(await lifecycleState(page)).toMatchObject({ screen: "running" });

    const host = await frame.evaluate(async () => ({
      config: (await fetch("/host/launch.js")).status,
      missing: (await fetch("/host/absent-project-resource.json")).status,
    }));
    expect(host).toEqual({ config: 200, missing: 404 });
    const popup = await page.context().newPage();
    const launcher = await popup.goto(`${harness.origins.sandbox}/project-popup`);
    expect(launcher?.status()).toBe(200);
    await screen(popup, "other-tab");
    expect(await dataset(popup)).toMatchObject({ pageCode: "KST_BROWSER_RUNTIME_IN_OTHER_TAB" });
    expect(new URL(popup.url()).pathname).toBe("/project-popup");
    await popup.close();
    const beforeLink = await page.evaluate(() => history.length);
    await frame.evaluate(() => {
      const link = document.createElement("a");
      link.href = "/independent-next?step=2#second";
      document.body.append(link);
      link.click();
    });
    await mirroredRoute(page, frame, "/independent-next?step=2#second");
    expect(await page.evaluate(() => history.length)).toBe(beforeLink + 1);
    await retainedRuntime();
    await frame.evaluate(() => history.back());
    await mirroredRoute(page, frame, "/independent-reload?selected=exact#first");
    await retainedRuntime();
    await frame.evaluate(() => history.forward());
    await mirroredRoute(page, frame, "/independent-next?step=2#second");
    await retainedRuntime();
    // Tab Back/Forward traverses the iframe's native entries, without a duplicate host push.
    await page.goBack();
    await mirroredRoute(page, frame, "/independent-reload?selected=exact#first");
    await retainedRuntime();
    await page.goForward();
    await mirroredRoute(page, frame, "/independent-next?step=2#second");
    await retainedRuntime();
    await frame.evaluate(() => history.pushState(null, "", "/independent-next?step=3#pushed"));
    await mirroredRoute(page, frame, "/independent-next?step=3#pushed");
    await frame.evaluate(() => history.replaceState(null, "", "/independent-next?step=4#replaced"));
    await mirroredRoute(page, frame, "/independent-next?step=4#replaced");
    await frame.evaluate(() => {
      location.hash = "hash-only";
    });
    await mirroredRoute(page, frame, "/independent-next?step=4#hash-only");
    await retainedRuntime();
    // location.reload() returns before the navigation commits; the old document still carries the
    // client attribute. Wait for the new document to finish loading so eviction below hits an idle
    // worker instead of aborting this document's response stream.
    const reloadedRealm = await frame.evaluate(() => performance.timeOrigin);
    await Promise.all([
      page.waitForEvent("framenavigated", {
        predicate: (navigated) => navigated === frame,
        timeout: BOOT_MS,
      }),
      frame.evaluate(() => location.reload()),
    ]);
    await frame.waitForLoadState("load", { timeout: BOOT_MS });
    frame = await editor(page);
    expect(await frame.evaluate(() => performance.timeOrigin)).not.toBe(reloadedRealm);
    await mirroredRoute(page, frame, "/independent-next?step=4#hash-only");
    await retainedRuntime();
    const cdp = await page.context().newCDPSession(page);
    const versions = new Map<string, { versionId: string; scriptURL: string; status: string }>();
    cdp.on("ServiceWorker.workerVersionUpdated", ({ versions: update }) => {
      for (const version of update) versions.set(version.versionId, version);
    });
    await cdp.send("ServiceWorker.enable");
    const previewScript = await previewWorkerScript(harness.origins.preview);
    await expect
      .poll(
        () =>
          [...versions.values()].some(
            (version) =>
              version.scriptURL.startsWith(previewScript) && version.status === "activated",
          ),
        { timeout: 20_000 },
      )
      .toBe(true);
    const guestWorker = [...versions.values()].find(
      (version) => version.scriptURL.startsWith(previewScript) && version.status === "activated",
    )!;
    await cdp.send("ServiceWorker.stopWorker", { versionId: guestWorker.versionId });
    expect(await settings(frame, "/__karst/settings")).toHaveProperty("providers");
    stage("single: recovered guest worker without replacing the service process");

    const digest = (await browserImage()).boot.version;
    // Start a fresh real image Worker after the root worker claimed its parent. Returning to the
    // network for /host/image-v/ cannot satisfy this probe: the HTTP server has no image fallback.
    const workers = await page.evaluate(
      async ({ digest }) => {
        const base = `${location.origin}/host/image-v/${digest}/`;
        const sqlite = await new Promise<unknown>((resolve, reject) => {
          const worker = new Worker(`${base}providers/sqlite-worker.mjs`, { type: "module" });
          const channel = new MessageChannel();
          let answer: unknown;
          const timer = setTimeout(
            () => finish(new Error("controlled-parent SQLite timed out")),
            90_000,
          );
          function finish(error?: Error) {
            clearTimeout(timer);
            worker.terminate();
            channel.port1.close();
            if (error) reject(error);
            else resolve(answer);
          }
          worker.onerror = (event) =>
            finish(new Error(`controlled-parent SQLite: ${event.message}`));
          channel.port1.onmessage = ({ data }) => {
            if (data.error) {
              finish(new Error(JSON.stringify(data.error)));
              return;
            }
            if (data.kind === "ready")
              channel.port1.postMessage({
                id: 1,
                kind: "query",
                sql: "SELECT 42 AS value",
                params: [],
                rowMode: "object",
                expectation: "rows",
              });
            if (data.id === 1) {
              answer = data;
              channel.port1.postMessage({ id: 2, kind: "close" });
            }
            if (data.id === 2) finish();
          };
          worker.postMessage(
            {
              kind: "start",
              mode: "open",
              storeName: `.karst-sqlite-${"1".repeat(32)}`,
              workerIdentity: "1".repeat(32),
              projectInstanceId: "controlled-parent",
              retained: false,
            },
            [channel.port2],
          );
        });
        return { sqlite };
      },
      { digest },
    );
    expect(workers.sqlite).toMatchObject({ id: 1, value: { rows: [{ value: 42 }] } });
    stage("single: verified SQLite Worker created under root control");
    expect(
      await page.evaluate(() => {
        const probe = (
          window as unknown as {
            sandboxQualification: { workers: Set<Worker>; retained: Worker[]; timeOrigin: number };
          }
        ).sandboxQualification;
        return {
          timeOrigin: performance.timeOrigin,
          sameWorkers: probe.retained.every((worker) => probe.workers.has(worker)),
        };
      }),
    ).toEqual({ timeOrigin: runtime.timeOrigin, sameWorkers: true });
    expect(page.frames()).toHaveLength(2);
    await cdp.detach();

    // The bridge in Chrome: the page answers the preview window, and ignores a message from any
    // other window (here the page itself posting a reset to itself).
    await page.evaluate(() => {
      window.postMessage({ type: "host-karstbox", action: "reset" }, "*");
    });
    const identity = await bridgeIdentity(frame, harness.origins.sandbox);
    const replies = await frame.evaluate(
      async ({ origin, identity }) =>
        await new Promise<unknown[]>((resolve, reject) => {
          const received: { action?: string; enabled?: boolean }[] = [];
          const timer = setTimeout(
            () => reject(new Error(`bridge replies: ${JSON.stringify(received)}`)),
            10_000,
          );
          window.addEventListener("message", (event) => {
            if (event.origin !== origin || event.source !== window.parent) return;
            received.push(event.data);
            // A status the page asked for earlier may answer first: wait for this opt-out's own reply.
            if (
              received.some((reply) => reply.action === "telemetry-status" && !reply.enabled) &&
              received.some((reply) => reply.action === "persist-status")
            ) {
              clearTimeout(timer);
              resolve(received);
            }
          });
          window.parent.postMessage(
            { type: "host-karstbox", action: "telemetry", enabled: false, ...identity },
            origin,
          );
          window.parent.postMessage(
            { type: "host-karstbox", action: "accepted", ...identity },
            origin,
          );
          window.parent.postMessage(
            { type: "host-karstbox", action: "status", ...identity },
            origin,
          );
        }),
      { origin: harness.origins.sandbox, identity },
    );
    expect(replies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "host-karstbox",
          action: "telemetry-status",
          enabled: false,
          ...identity,
        }),
        expect.objectContaining({
          type: "host-karstbox",
          action: "persist-status",
          persisted: expect.any(Boolean),
          ...identity,
        }),
      ]),
    );
    expect(await lifecycleState(page)).toEqual({ screen: "running" });
    // The storage warning and Download app live in Settings, leaving the project edge-to-edge.
    const persisted = (replies as Array<{ action: string; persisted?: boolean }>).find(
      (reply) => reply.action === "persist-status",
    )!.persisted;
    await openStudio(frame);
    await frame.locator('[data-helm-tab="settings"]').click();
    await frame.waitForSelector('[data-settings-panel][data-state="open"]');
    expect(await frame.locator("[data-karstbox-persist-warning]").isVisible()).toBe(
      persisted === false,
    );
    expect(await frame.locator('[data-page-action="export"]').isVisible()).toBe(true);
    await fullscreenProject(page);
    // The page served its drafts; the editor links resolve on the page origin.
    for (const path of ["terms", "privacy"]) {
      const response = await fetch(`${harness.origins.sandbox}/host/${path}.html`);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("<title>");
    }

    // Hand-off: a second tab asks for the runtime and the first stops it completely.
    const second = await page.context().newPage();
    await second.goto(`${harness.origins.sandbox}/`);
    await screen(second, "other-tab", 60_000);
    expect((await dataset(second)).pageCode).toBe("KST_BROWSER_RUNTIME_IN_OTHER_TAB");
    expect(await second.locator("#page-loader").isHidden()).toBe(true);
    expect(await second.locator("#page-title").textContent()).toBe("Open in another tab");
    // The plain message says it all: no coded line and no Details.
    expect(await second.locator("#page-details").isHidden()).toBe(true);
    await second.click('[data-page-action="use-here"]');
    await screen(page, "moved", 120_000);
    expect(await page.$("iframe#host-page-preview")).toBeNull();
    // None of the first tab's execution Workers survives.
    await expect.poll(() => runtimeWorkers(page.workers()).length, { timeout: 10_000 }).toBe(0);
    await running(second);
    stage("tabs: second running");
    expect((await dataset(second)).pageCode).toBeUndefined();
    // The service process exits: restart once, then stop with KST_BROWSER_RUNTIME_STOPPED on the second exit, offering a backup.
    await crash(second);
    // The restart's starting screen says why; the restarted editor then shows it as a Helm toast.
    await startingWith(second, "The runtime stopped unexpectedly and was restarted.");
    const restarted = await running(second);
    await restarted
      .getByText("Restarted after a crash.", { exact: true })
      .waitFor({ timeout: 30_000 });
    stage("crash: restarted");
    // The restarted service process reopened the accepted history the first one wrote.
    expect(await settings(restarted, "/__karst/settings")).toHaveProperty("providers");
    await crash(second);
    await screen(second, "stopped");
    expect(await dataset(second)).toMatchObject({ pageCode: "KST_BROWSER_RUNTIME_STOPPED" });
    // The exit that caused it goes under a closed Details, without the refusal's coded line.
    expect(await second.locator("#page-details").isVisible()).toBe(true);
    expect(await second.locator("#page-details").getAttribute("open")).toBeNull();
    expect(await second.locator("#page-code").textContent()).toBe("");
    expect(await second.locator("#page-detail").textContent()).not.toBe("");
    expect(await lifecycleState(second)).toMatchObject({
      screen: "stopped",
      diagnostic: { code: "KST_BROWSER_RUNTIME_STOPPED" },
    });
    for (const action of ["restart", "backup", "reset"]) {
      expect(await second.isVisible(`[data-page-action="${action}"]`)).toBe(true);
    }
    stage("crash: stopped");
  } catch (error) {
    await failure(harness, "SINGLE_ORIGIN_TRANSPORT_FAILURE", error);
  } finally {
    await harness.close();
  }
}, 900_000);

// A browser boot starts with an empty publication store while the database keeps its committed
// activation. When the runtime ends after accepting revision 1 but before activating it, the
// next boot must re-derive revision 0's publication from accepted history and serve revision 1,
// not hold at KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN/KST_SERVER_ACTIVATION_HANDOFF_REFUSED.
it("registers the preview route at once under a stopped worker, with a silent tab or an earlier request", async () => {
  const harness = await openKarstbox();
  const page = harness.page;
  try {
    await page.goto(`${harness.origins.sandbox}/`);
    await running(page);
    // Stamps the registration and its ready answer, the wait a silent client used to extend to 5 s.
    await page.addInitScript(() => {
      if (window !== window.top) return;
      const stamps: { registered?: number; ready?: number } = {};
      Object.defineProperty(window, "previewRouteStamps", { value: stamps });
      const post = ServiceWorker.prototype.postMessage as (...args: unknown[]) => void;
      ServiceWorker.prototype.postMessage = function (this: ServiceWorker, ...args: unknown[]) {
        if ((args[0] as { type?: string })?.type === "karst-preview:http-register")
          stamps.registered = performance.now();
        post.apply(this, args);
      } as typeof ServiceWorker.prototype.postMessage;
      const listen = MessagePort.prototype.addEventListener as (...args: unknown[]) => void;
      MessagePort.prototype.addEventListener = function (
        this: MessagePort,
        type: string,
        listener: (event: MessageEvent) => void,
      ) {
        listen.call(this, type, (event: MessageEvent) => {
          if (event.data?.type === "karst-preview:http-ready") stamps.ready ??= performance.now();
          listener.call(this, event);
        });
      } as typeof MessagePort.prototype.addEventListener;
    });
    const cdp = await page.context().newCDPSession(page);
    const versions = new Map<string, { versionId: string; scriptURL: string; status: string }>();
    cdp.on("ServiceWorker.workerVersionUpdated", ({ versions: update }) => {
      for (const version of update) versions.set(version.versionId, version);
    });
    await cdp.send("ServiceWorker.enable");
    const previewScript = await previewWorkerScript(harness.origins.sandbox);
    const previewWorker = () =>
      [...versions.values()].find(
        (version) => version.scriptURL.startsWith(previewScript) && version.status === "activated",
      );
    await expect.poll(() => previewWorker() !== undefined, { timeout: 20_000 }).toBe(true);
    const reloadStopped = async (label: string) => {
      await cdp.send("ServiceWorker.stopWorker", { versionId: previewWorker()!.versionId });
      await page.reload();
      await running(page);
      const { registered, ready } = await page.evaluate(
        () =>
          (window as unknown as { previewRouteStamps: Record<string, number> }).previewRouteStamps,
      );
      stage(`${label}: route ready ${Math.round(ready! - registered!)} ms after registering`);
      expect(ready! - registered!).toBeLessThan(1_000);
    };

    // A tab on the lock screen has no preview host, so it never answers a route recovery. The reload
    // starts one: the outgoing page's /__karst/ui/retire reaches the stopped worker.
    const second = await page.context().newPage();
    await second.goto(`${harness.origins.sandbox}/`);
    await screen(second, "other-tab", 60_000);
    await reloadStopped("silent tab");
    await second.close();

    // A request the launcher did not make, such as a browser's /favicon.ico, before it can answer.
    await page.addInitScript(() => {
      if (window === window.top) void fetch("/favicon.ico");
    });
    await reloadStopped("earlier request");
  } catch (error) {
    await failure(harness, "PREVIEW_ROUTE_STOPPED_WORKER_FAILURE", error);
  } finally {
    await harness.close();
  }
}, 600_000);

it("starts again once when the service process cannot fetch a module, and shows KST_PROJECT_HOST_OPERATION_FAILED when that start fails too", async () => {
  const harness = await openKarstbox();
  const page = harness.page;
  const COMMANDS = /(?:^|\/)karst\/dist\/commands-[^/]*\.js$/u;
  // The page's image file provider answers the first reads of the commands chunk with no bytes, so
  // the image Service Worker answers 404 and the service process's `import()` of it fails at the
  // bin boundary. sessionStorage `fetch-failures` sets how many reads fail in a document (1).
  await page.addInitScript((pattern: string) => {
    if (window !== window.top) return;
    const commands = new RegExp(pattern, "u");
    let left = Number(sessionStorage.getItem("fetch-failures") ?? "1");
    const failed: string[] = [];
    Object.defineProperty(window, "failedReads", { value: failed });
    const property = Object.getOwnPropertyDescriptor(MessagePort.prototype, "onmessage")!;
    Object.defineProperty(MessagePort.prototype, "onmessage", {
      ...property,
      set(this: MessagePort, handler: ((event: MessageEvent) => void) | null) {
        property.set!.call(
          this,
          typeof handler !== "function"
            ? handler
            : function (this: MessagePort, event: MessageEvent) {
                const { id, path } = (event.data ?? {}) as { id?: unknown; path?: unknown };
                if (left > 0 && typeof id === "number" && typeof path === "string") {
                  if (commands.test(path)) {
                    left -= 1;
                    failed.push(path);
                    (event.currentTarget as MessagePort).postMessage({ id, bytes: undefined });
                    return;
                  }
                }
                handler.call(this, event);
              },
        );
      },
    });
  }, COMMANDS.source);
  const failedReads = () =>
    page.evaluate(() => (window as unknown as { failedReads: string[] }).failedReads.length);
  const startsAgain = () =>
    harness.log.filter((line) => line.includes("karst: start again after a failed module fetch"))
      .length;
  try {
    await page.goto(`${harness.origins.sandbox}/`);
    await running(page);
    expect(await failedReads()).toBe(1);
    expect(startsAgain()).toBe(1);

    // Both starts of the next document fail. The chunk is taken out of the script cache, so the
    // image Service Worker asks the page for it again.
    await page.evaluate(async (pattern) => {
      sessionStorage.setItem("fetch-failures", "2");
      for (const name of await caches.keys()) {
        if (!name.startsWith("karst-image-scripts-")) continue;
        const cache = await caches.open(name);
        for (const request of await cache.keys())
          if (new RegExp(pattern, "u").test(new URL(request.url).pathname))
            await cache.delete(request);
      }
    }, COMMANDS.source);
    await page.reload();
    await screen(page, "failed");
    expect(await dataset(page)).toMatchObject({ pageCode: "KST_PROJECT_HOST_OPERATION_FAILED" });
    // Details shows the code once, as its badge, and the coded message without it.
    const details = page.locator("#page-details");
    await details.getByText("KST_PROJECT_HOST_OPERATION_FAILED", { exact: true }).waitFor();
    expect(await page.textContent("#page-code")).toMatch(
      /^project foundation failed at the bin boundary: Failed to fetch dynamically imported module: /u,
    );
    expect(await failedReads()).toBe(2);
    expect(startsAgain()).toBe(2);
  } catch (error) {
    await failure(harness, "MODULE_FETCH_START_AGAIN_FAILURE", error);
  } finally {
    await harness.close();
  }
}, 600_000);

/**
 * The accepted head and home page that native Karst reads from a browser backup's history files,
 * copied into a native project's `.karst/state/accepted-history/` as a restore would: the read-only
 * open that `karst eject` and stopped `karst inspect` run. `withWal` reads the database and its
 * WAL; `databaseOnly` reads the database file alone, what a checkpoint would have copied.
 */
async function nativeBackupHistory(zip: Record<string, Uint8Array>) {
  const suffix = "/workspace/.karst/state/accepted-history/history.sqlite";
  const [database, ...others] = Object.keys(zip).filter(
    (path) => path.startsWith("history/") && path.endsWith(suffix),
  );
  expect(others).toEqual([]);
  expect(zip[`${database}-journal`]).toBeUndefined();
  const wal = zip[`${database}-wal`];
  expect(wal?.byteLength).toBeGreaterThan(0);
  return {
    withWal: await nativeHistoryHead({
      "history.sqlite": zip[database!]!,
      "history.sqlite-wal": wal!,
    }),
    databaseOnly: await nativeHistoryHead({ "history.sqlite": zip[database!]! }),
  };
}

/** The head native Karst reads from accepted-history `files` (name to bytes), and its home page. */
async function nativeHistoryHead(files: Record<string, Uint8Array>) {
  const project = mkdtempSync(join(tmpdir(), "karst-native-restore-"));
  try {
    const root = join(project, ".karst", "state", "accepted-history");
    mkdirSync(root, { recursive: true });
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(root, name), bytes);
    const reader = await openAcceptedProjectHistoryReadOnlyInternal(root);
    try {
      const selector = reader.currentSelector();
      if (selector === null) throw new Error("the restored history holds no accepted revision");
      const { material } = await reader.loadAcceptedRevisionMaterial(selector);
      const home = material.source.files.find((file) => file.path === "src/routes/index.tsx");
      return {
        head: selector.head,
        home: home === undefined ? undefined : new TextDecoder().decode(home.bytes),
      };
    } finally {
      await reader.close();
    }
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}

it("serves an edit accepted just before the runtime ended, after reopening", async () => {
  const image = await browserImage();
  const harness = await openHarness({
    expected: expected113,
    originMode: "separate",
    imageOverride: image,
    webRoots: [fileURLToPath(new URL("../runtime", import.meta.url))],
    karstbox: (origins) => ({
      imageVersion: image.boot.version,
      previewOrigin: origins.preview,
      originMode: "separate",
      debug: true,
    }),
  });
  const boot = async (text: string | null, driver?: string): Promise<void> => {
    const started = harness.run("phase-c-c4-edit.js", {
      action: "start",
      imageVersion: image.boot.version,
      previewOrigin: harness.origins.preview,
      ...(driver === undefined ? {} : { driver }),
    });
    const visible = shownIn(harness.page.frameLocator("#karst-c4-preview"), text).waitFor({
      state: "visible",
      timeout: 180_000,
    });
    await Promise.all([started, visible]);
  };
  try {
    await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);
    await boot(null, await agentDriverBundle());
    await harness.run("phase-c-c4-edit.js", { action: "lines" });
    // A home page, which the write replaces.
    const source = "export default function Home() { return <main>Accepted before exit</main>; }\n";
    // The write resolves only after its checker marker; observe acceptance and end the document first.
    const writing = harness
      .run("phase-c-c4-edit.js", { action: "write", source, timeoutMs: 90_000 })
      .catch(() => undefined);
    const deadline = Date.now() + 90_000;
    let seen: string[] = [];
    while (!seen.some((line) => /revision 1 accepted/u.test(line))) {
      if (Date.now() > deadline) throw new Error(`revision 1 was not accepted: ${seen.join("\n")}`);
      const { lines } = await harness.run<{ lines: { line: string }[] }>("phase-c-c4-edit.js", {
        action: "lines",
      });
      seen = [...seen, ...lines.map(({ line }) => line)];
    }
    expect(
      seen.some((line) => /revision 1 serving/u.test(line)),
      seen.join("\n"),
    ).toBe(false);
    await harness.page.reload();
    await writing;
    // The reload terminated the runtime's Workers before any checkpoint. The page's backup of the
    // stopped project carries the acknowledged commit in `history.sqlite-wal`, and native Karst
    // reads that revision from the copied files. String expressions: Vitest rewrites a function's
    // `import()`.
    expect(
      await harness.page
        .mainFrame()
        .evaluate(
          `import("/host/stores.js").then((stores) => stores.waitForStoreLocks({ locks: navigator.locks }))`,
        ),
    ).toEqual([]);
    const backup = (await harness.page
      .mainFrame()
      .evaluate(
        `import("/host/backup-page.js").then((page) => page.buildBackup(${JSON.stringify({ imageVersion: image.boot.version })}))`,
      )) as { zip: string; locks: string[] };
    expect(backup.locks).toEqual([]);
    const native = await nativeBackupHistory(
      fflate.unzipSync(new Uint8Array(Buffer.from(backup.zip, "base64"))),
    );
    expect(native.withWal.head.seq).toBe(1);
    expect(native.withWal.home).toBe(source);
    // No checkpoint ran: the database file alone still holds the starter's revision.
    expect(native.databaseOnly.head.seq).toBe(0);
    await boot("Accepted before exit");
    const inspection = inspectionOutput(
      await harness.run<RuntimeInspection>("phase-c-c4-edit.js", { action: "inspect" }),
    );
    expect(inspection.ok, JSON.stringify(inspection)).toBe(true);
    const status = (inspection.answer as Extract<RuntimeInspection, { service: "running" }>).status;
    expect(status.delivery, inspection.stdout).toMatchObject({
      kind: "served",
      acceptedHead: { seq: 1 },
    });
    // The browser reopens at the revision native Karst read.
    expect(status.session, inspection.stdout).toMatchObject({
      kind: "accepted",
      head: native.withWal.head,
    });
    expect(status.application, inspection.stdout).toMatchObject({ kind: "active" });
    expect(status.diagnostics, inspection.stdout).toEqual([]);
    expect(await harness.run("phase-c-c4-edit.js", { action: "stop" })).toEqual({ stopped: true });
  } finally {
    await harness.close();
  }
}, 600_000);

// `karst create --from-backup`: a backup of a karstbox project with app rows, a chat and secrets, made into a native
// project by the checkout's CLI over the source runtime as its release. The restore records one
// revision (the native dependency files), and a native start serves it with the rows and lists the
// chat. The archive's refusals are `packages/project-service/test/browser-backup.test.ts`.
it("restores a karstbox backup natively, whose start serves its rows and lists its chat", async () => {
  const image = await browserImage();
  const parent = mkdtempSync(join(tmpdir(), "karst-restore-journey-"));
  // The release archive builds while Chrome makes the backup.
  const releasing = sourceRuntimeRelease(parent);
  releasing.catch(() => undefined);
  const harness = await openHarness({
    expected: expected113,
    originMode: "separate",
    imageOverride: image,
    webRoots: [fileURLToPath(new URL("../runtime", import.meta.url))],
    karstbox: (origins) => ({
      imageVersion: image.boot.version,
      previewOrigin: origins.preview,
      originMode: "separate",
      debug: true,
    }),
  });
  const title = "kept across the restore";
  const chat = "restored-chat";
  let zip: Record<string, Uint8Array>;
  let archive: string;
  try {
    await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);
    const rows = async (method: "GET" | "POST", body?: unknown) =>
      await harness.run<{ status: number; body: string }>("phase-c-c4-edit.js", {
        action: "request",
        previewOrigin: harness.origins.preview,
        path: "/api/rows",
        method,
        headers: {
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    await Promise.all([
      harness.run("phase-c-c4-edit.js", {
        action: "start",
        imageVersion: image.boot.version,
        previewOrigin: harness.origins.preview,
        driver: await agentDriverBundle(),
      }),
      shownIn(harness.page.frameLocator("#karst-c4-preview"), null).waitFor({
        state: "visible",
        timeout: 180_000,
      }),
    ]);
    const written = await harness.run<{ outcome: string }>("phase-c-c4-edit.js", {
      action: "write",
      files: RESTORED_SOURCES,
      timeoutMs: 180_000,
    });
    expect(written.outcome, JSON.stringify(written)).toBe("accepted");
    await expect
      .poll(async () => (await rows("GET")).status, { timeout: 180_000, interval: 250 })
      .toBe(200);
    expect(await rows("POST", { title })).toMatchObject({ status: 200 });
    expect(JSON.parse((await rows("GET")).body)).toMatchObject([{ title }]);
    expect(await harness.run("phase-c-c4-edit.js", { action: "stop" })).toEqual({ stopped: true });
    // A Helm chat as the browser stores it: its Pi session at `/workspace` and its index row.
    await withoutRuntime(harness, {
      action: "write-folder",
      folder: "conversations",
      files: {
        "index.json": JSON.stringify({
          schema: "karst.project/conversations/5",
          rows: [
            { id: chat, owner: "helm", instructionSet: [], createdAt: "2026-12-07T09:00:00.000Z" },
          ],
        }),
        [`2026-12-07T09-00-00-000Z_${chat}.jsonl`]: `${[
          {
            type: "session",
            version: 3,
            id: chat,
            timestamp: "2026-12-07T09:00:00.000Z",
            cwd: "/workspace",
          },
          {
            type: "message",
            id: "m0",
            parentId: null,
            timestamp: "2026-12-07T09:00:01.000Z",
            message: {
              role: "user",
              content: [{ type: "text", text: "Add a todo list" }],
              timestamp: 1_796_202_001_000,
            },
          },
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n")}\n`,
      },
    });
    await withoutRuntime(harness, {
      action: "write-folder",
      folder: "secrets",
      files: {
        ".env": "PUBLIC_RESTORED=yes\n",
        "deploys.json": JSON.stringify({ format: "karst.project/deploys/2", deploys: [] }),
      },
    });
    await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);
    const backup = (await harness.page
      .mainFrame()
      .evaluate(
        `import("/host/backup-page.js").then((page) => page.buildBackup(${JSON.stringify({ imageVersion: image.boot.version })}))`,
      )) as { name: string; zip: string; locks: string[] };
    expect(backup.locks).toEqual([]);
    const bytes = new Uint8Array(Buffer.from(backup.zip, "base64"));
    zip = fflate.unzipSync(bytes);
    archive = join(parent, backup.name);
    writeFileSync(archive, bytes);
  } finally {
    await harness.close();
  }
  // The backup's history, and its WAL when the stop left one, read natively.
  const history = Object.keys(zip).find(
    (path) => path.startsWith("history/") && path.endsWith("/accepted-history/history.sqlite"),
  )!;
  const { head } = await nativeHistoryHead({
    "history.sqlite": zip[history]!,
    ...(zip[`${history}-wal`] === undefined
      ? {}
      : { "history.sqlite-wal": zip[`${history}-wal`]! }),
  });
  expect(Object.keys(zip).filter((path) => path.startsWith("sqlite/"))).not.toEqual([]);

  const release = await releasing;
  const output: string[] = [];
  const io = {
    out: (line: string) => output.push(line),
    error: (line: string) => output.push(line),
  };
  const create = {
    ...nodeCreateDependencies({
      releaseVersion: release.version,
      lifecycleScripts: release.lifecycleScripts,
      closurePins: release.pins,
    }),
    cwd: parent,
    interactive: false,
    registryUrl: "",
    localRelease: release,
    warmReleaseCompileCache: async () => undefined,
    prompts: {
      projectName: async () => "restored",
      intro: () => undefined,
      resolvedConfiguration: () => undefined,
      withProgress: <T>(task: () => Promise<T>) => task(),
      nextSteps: () => undefined,
      cancelled: (message: string) => output.push(message),
    },
    io,
  };
  const upgrade = {
    cwd: parent,
    releaseVersion: release.version,
    closurePins: release.pins,
    resolutionCutoff: undefined,
    directReleasePackages: releaseDirectDependencies(),
    releasePatches: RELEASE_PATCHES,
    localRelease: release,
    processRunner: create.processRunner,
    warmReleaseCompileCache: async () => undefined,
    readmit: readmitProjectUnderInstalledRelease,
    io,
  };
  const startNative = async (root: string) => {
    const runtime = realpathSync(join(root, "node_modules/karst"));
    return await startNodeProjectService(
      await validateProjectRoot(root, nodeProjectRootFileSystem),
      { browserPort: await reserveLoopbackPort(), activity: createProjectActivityBus() },
      {
        // As `karst start` runs it: the start installs the accepted dependency files.
        observeDependencyChanges: true,
        installedAuthorityRoot: root,
        serverHostChildEntryPath: join(runtime, "dist/project-service-host-child.js"),
        pgliteWorkerEntryPath: join(runtime, "dist/pglite-worker.js"),
        localProcessReadinessTimeoutMs: 90_000,
      },
    );
  };

  // #6549 by hand: the backup's history in a created project. Its lockfile names the browser
  // build, which npm would install from its cache by that integrity, so the start refuses before
  // installing, and `karst upgrade` makes the start serve.
  const { starter } = JSON.parse(new TextDecoder().decode(zip["karst-backup.json"])) as {
    starter: string;
  };
  expect(
    await runCreate(["by-hand", "--example", starter, "--no-native-filesystem", "--use-npm"], {
      ...create,
      prompts: { ...create.prompts, projectName: async () => "by-hand" },
    }),
    output.join("\n"),
  ).toBe(0);
  const byHand = join(parent, "by-hand");
  const historyDirectory = join(byHand, ".karst/state/accepted-history");
  mkdirSync(historyDirectory, { recursive: true });
  writeFileSync(join(historyDirectory, "history.sqlite"), zip[history]!);
  if (zip[`${history}-wal`] !== undefined)
    writeFileSync(join(historyDirectory, "history.sqlite-wal"), zip[`${history}-wal`]!);
  const installed = () =>
    [
      "node_modules/karst/package.json",
      "node_modules/.karst-installed.json",
      "package-lock.json",
      "package.json",
    ].map((path) => readFileSync(join(byHand, path), "utf8"));
  const before = installed();
  await expect(startNative(byHand)).rejects.toMatchObject({
    code: "KST_RELEASE_ARCHIVE_MISMATCH",
    repair: {
      params: { file: "package-lock.json", reason: "integrity", archive: release.integrity },
    },
  });
  expect(installed()).toEqual(before);
  await upgradeProject(upgrade, byHand);
  const repaired = await startNative(byHand);
  try {
    // The upgrade's revision, over the backup's head.
    await expect
      .poll(async () => (await repaired.status()).delivery, { timeout: 240_000, interval: 500 })
      .toMatchObject({ kind: "served", acceptedHead: { seq: head.seq + 1 } });
  } finally {
    await repaired.close();
  }

  const code = await runCreateFromBackupCli(["restored", "--from-backup", archive], {
    cwd: parent,
    io,
    create,
    upgrade,
  });
  const root = join(parent, "restored");
  expect(code, output.join("\n")).toBe(0);
  // The restore's one revision: the native dependency files over the browser build's.
  expect(output).toContain(`Restored ${root}, which serves revision ${String(head.seq + 1)}.`);
  expect(output).toContain("Run karst start from the project directory.");
  expect(existsSync(join(root, ".karst/opening.json"))).toBe(false);
  // Secrets are owner-only, as Helm's Secrets and the deploy list write them.
  const mode = (path: string) => statSync(join(root, path)).mode & 0o777;
  expect(readFileSync(join(root, ".env"), "utf8")).toBe("PUBLIC_RESTORED=yes\n");
  expect([".env", ".karst/state/secrets", ".karst/state/secrets/deploys.json"].map(mode)).toEqual([
    0o600, 0o700, 0o600,
  ]);
  // Upgrade replaced the browser build's lockfile entry: the release check of an installed release holds.
  const checked = checkAcceptedLockfile(
    { "package-lock.json": await readFile(join(root, "package-lock.json")) },
    release.checked,
  );
  expect(checked.ok, JSON.stringify(checked)).toBe(true);
  // The browser release's closure pins gave way to this release's.
  const { overrides = {} } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    overrides?: Record<string, unknown>;
  };
  expect(
    Object.fromEntries(Object.entries(overrides).filter(([key]) => key.includes("@^"))),
  ).toEqual(npmClosurePinOverrides(release.pins));

  const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
  const service = await startNative(root);
  try {
    await expect
      .poll(
        async () => {
          const response = await fetch(new URL("/api/rows", service.browserUrl), {
            headers: { accept: "application/json" },
          });
          return response.ok ? ((await response.json()) as unknown) : response.status;
        },
        { timeout: 240_000, interval: 500 },
      )
      .toMatchObject([{ title }]);
    // The start serves the restore's revision and records none of its own.
    expect((await service.status()).delivery).toMatchObject({
      kind: "served",
      acceptedHead: { seq: head.seq + 1 },
    });
    expect(
      (await listDevelopmentConversations(root, project.karstDirectory)).map((entry) => ({
        id: entry.id,
        preview: entry.preview,
      })),
    ).toEqual([{ id: chat, preview: "Add a todo list" }]);
  } finally {
    await service.close();
    rmSync(parent, { recursive: true, force: true });
  }
}, 1_500_000);

/** A todo collection, and a route that lists and adds rows. */
const RESTORED_SOURCES = [
  {
    path: "src/schema.ts",
    source: `import { collection } from "karst/db";
export const Todo = collection("todo", { title: { type: "text", required: true } });
`,
  },
  {
    path: "src/routes/api/rows.ts",
    source: `import { create, find } from "karst/db";
export async function GET() {
  return await find({ collection: "todo", select: { title: true }, limit: null });
}
export async function POST(event: { request: Request }) {
  const data = (await event.request.json()) as { title: string };
  return create({ collection: "todo", data, select: { title: true } });
}
`,
  },
];

// Checkpoint D: the agent's
// `dependency_add` installs `p-limit` and its dependency `yocto-queue` from the npm registry with
// the Karst installer; client and server code use it; after a restart the stored `node_modules`
// and extension serve it with no registry request. A refused change's write-back is covered without
// Chrome (`project-service/test/dependency-browser-runtime.test.ts`).
it("adds p-limit through the agent, uses it on client and server and restarts offline", async () => {
  const image = await browserImage();
  const harness = await openHarness({
    expected: expected113,
    originMode: "separate",
    imageOverride: image,
    karstbox: (origins) => ({
      imageVersion: image.boot.version,
      previewOrigin: origins.preview,
      originMode: "separate",
      debug: true,
    }),
  });
  const registry: string[] = [];
  harness.page.context().on("request", (request) => {
    if (request.url().startsWith("https://registry.npmjs.org/")) registry.push(request.url());
  });
  const step = <T>(args: Record<string, unknown>) => harness.run<T>("phase-c-c4-edit.js", args);
  const shows = (text: string | null) =>
    shownIn(harness.page.frameLocator("#karst-c4-preview"), text).waitFor({
      state: "visible",
      timeout: 180_000,
    });
  // The starter's routing names the route directory, so `src/routes/api/limit.ts` is an HTTP handler.
  const boot = async (text: string | null, driver: string): Promise<void> => {
    await Promise.all([
      step({
        action: "start",
        imageVersion: image.boot.version,
        previewOrigin: harness.origins.preview,
        driver,
      }),
      shows(text),
    ]);
  };
  const route = () =>
    step<{ status: number; body: string }>({
      action: "request",
      path: "/api/limit",
      previewOrigin: harness.origins.preview,
      headers: { accept: "application/json" },
    });
  const change = (tool: string, toolArguments: Record<string, unknown>) =>
    step<{ outcome: string; diagnostics: { code: string }[] }>({
      action: "tool",
      tool,
      toolArguments,
    });
  const INSTALLED = [
    "node_modules/.karst-install.json",
    "node_modules/p-limit/package.json",
    "node_modules/yocto-queue/package.json",
    ".karst/state/library-extensions/index.json",
  ];
  /** The starter's home page showing `body`. */
  const app = (body: string) =>
    `import { limitFunction } from "p-limit";\n\n` +
    `export default function Home() { return <main>${body}</main>; }\n`;
  try {
    await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);
    const driver = await agentDriverBundle();
    await boot(null, driver);
    stage("dependency-add");
    const added = await change("dependency_add", { name: "p-limit", range: "7.3.3" });
    expect(added, JSON.stringify(added)).toMatchObject({
      outcome: "accepted",
      origin: "add",
      diagnostics: [],
    });
    expect(
      registry.some((url) => url.endsWith("/p-limit")),
      registry.join("\n"),
    ).toBe(true);
    const written = await step<{ outcome: string }>({
      action: "write",
      files: [
        { path: "src/routes/index.tsx", source: app("p-limit {typeof limitFunction}") },
        // Browser ESM server modules keep no request context across a package's code (KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED); the
        // relaxed interpreter runs the handler in karstbox.
        {
          path: "src/routes/api/limit.ts",
          source:
            `"use interpreter";\nimport { limitFunction } from "p-limit";\n` +
            `export function GET() {\n  return { limited: typeof limitFunction(async () => 1, { concurrency: 2 }) };\n}\n`,
        },
      ],
    });
    expect(written, JSON.stringify(written)).toMatchObject({ outcome: "accepted" });
    await shows("p-limit function");
    const served = await route();
    expect(served, JSON.stringify(served)).toMatchObject({ status: 200 });
    expect(JSON.parse(served.body)).toEqual({ limited: "function" });

    const kept = await step<Record<string, { mtimeMs: number; size: number } | null>>({
      action: "stat",
      paths: INSTALLED,
    });
    expect(
      Object.values(kept).every((row) => row !== null),
      JSON.stringify(kept),
    ).toBe(true);

    stage("dependency-restart");
    expect(await step({ action: "stop" })).toEqual({ stopped: true });
    registry.length = 0;
    await boot("p-limit function", driver);
    expect(await route()).toMatchObject({ status: 200 });
    // No registry request, no install write and no extension build: the stored copies serve.
    expect(registry, registry.join("\n")).toEqual([]);
    // A relaunch reads modification times from storage, a few milliseconds off the session's own
    // record of the write; a rewrite at this launch would be the restart's tens of seconds later.
    const relaunched = await step<typeof kept>({ action: "stat", paths: INSTALLED });
    for (const path of INSTALLED) {
      expect(relaunched[path]?.size, path).toBe(kept[path]!.size);
      expect(Math.abs(relaunched[path]!.mtimeMs - kept[path]!.mtimeMs), path).toBeLessThan(1_000);
    }
    expect(await step({ action: "stop" })).toEqual({ stopped: true });
  } catch (error) {
    const output = await step<{ lines: { line: string }[] }>({ action: "lines" }).catch(() => ({
      lines: [],
    }));
    console.error(
      "DEPENDENCY_JOURNEY",
      output.lines
        .slice(-120)
        .map(({ line }) => line)
        .join("\n"),
      harness.log.slice(-40),
    );
    throw error;
  } finally {
    await harness.close();
  }
}, 900_000);

// #1036: cut an actual SQLite WAL frame write before its commit is complete.
// The hook lives only in this Chrome test, in the running thin runtime's native OPFS realm.
it("recovers the exact accepted head after terminating a runtime inside its history commit", async () => {
  const image = await browserImage();
  const harness = await openHarness({
    expected: expected113,
    originMode: "separate",
    imageOverride: image,
    karstbox: (origins) => ({
      imageVersion: image.boot.version,
      previewOrigin: origins.preview,
      originMode: "separate",
      debug: true,
    }),
  });
  const page = harness.page;
  const marker = "history-interruption-unaccepted-source-1036";
  const channelName = "karst-history-commit-cut-1036";
  const boot = async (driver?: string) => {
    await harness.run("phase-c-c4-edit.js", {
      action: "start",
      imageVersion: image.boot.version,
      previewOrigin: harness.origins.preview,
      ...(driver === undefined ? {} : { driver }),
    });
    await page
      .frameLocator("#karst-c4-preview")
      .locator(EMPTY_STARTER_PAGE)
      .waitFor({ state: "visible", timeout: 180_000 });
  };
  const inspect = async () => {
    const value = await harness.run<RuntimeInspection>("phase-c-c4-edit.js", { action: "inspect" });
    if (!value.ok || value.service !== "running") throw new Error(JSON.stringify(value));
    return value.status;
  };
  try {
    await page.goto(`${harness.origins.sandbox}/host/terms.html`);
    await boot(await agentDriverBundle());
    const before = await inspect();
    expect(before.session).toMatchObject({ kind: "accepted", head: { seq: 0 } });
    await page.evaluate((channelName) => {
      const cut = new BroadcastChannel(channelName);
      cut.onmessage = ({ data }) => {
        document.documentElement.dataset.historyCommitCut = JSON.stringify(data);
      };
    }, channelName);
    const workers = runtimeWorkers(page.workers());
    expect(workers.length).toBeGreaterThan(0);
    for (const worker of workers)
      await worker.evaluate(
        ({ marker, channelName }) => {
          type SyncHandle = {
            read(bytes: Uint8Array, options: { at: number }): number;
            write(bytes: ArrayBufferView | ArrayBuffer, options?: { at?: number }): number;
          };
          const prototype = (
            globalThis as unknown as { FileSystemSyncAccessHandle: { prototype: SyncHandle } }
          ).FileSystemSyncAccessHandle.prototype;
          const write = prototype.write;
          const read = prototype.read;
          prototype.write = function (bytes, options) {
            // The pinned SQLite SAH pool stores its logical path in the physical file's prefix.
            // Require the exact WAL path, excluding the database file and other OPFS stores.
            const prefix = new Uint8Array(512);
            read.call(this, prefix, { at: 0 });
            const path = new TextDecoder().decode(prefix).split("\0")[0];
            const data = ArrayBuffer.isView(bytes)
              ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
              : new Uint8Array(bytes);
            if (
              path !== "/workspace/.karst/state/accepted-history/history.sqlite-wal" ||
              !new TextDecoder().decode(data).includes(marker)
            )
              return write.call(this, bytes, options);
            new BroadcastChannel(channelName).postMessage({
              path,
              at: options?.at,
              bytes: data.byteLength,
              marker,
            });
            // The frame's header is written and its page is not, so its checksum fails and no
            // later frame of the commit is written: the next open's WAL recovery drops the
            // commit. Reload below terminates the blocked Worker; no exception or graceful
            // rollback runs.
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
            throw new Error("history cut resumed unexpectedly");
          };
        },
        { marker, channelName },
      );
    const source = `export default function Home() { return <main>${marker}</main>; }\n`;
    const writing = harness
      .run("phase-c-c4-edit.js", { action: "write", source, timeoutMs: 90_000 })
      .then(
        (value) => ({ kind: "returned", value }),
        (error) => ({ kind: "interrupted", error: String(error) }),
      );
    await page.waitForFunction(
      () => document.documentElement.dataset.historyCommitCut !== undefined,
      undefined,
      { timeout: 120_000 },
    );
    const cut = await page.evaluate(() =>
      JSON.parse(document.documentElement.dataset.historyCommitCut!),
    );
    expect(cut).toMatchObject({
      path: "/workspace/.karst/state/accepted-history/history.sqlite-wal",
      marker,
    });
    expect(cut.bytes).toBeGreaterThan(0);
    await page.reload();
    expect((await writing).kind).toBe("interrupted");
    // The page's own start makes this wait; the harness's start does not. The frozen Worker holds the
    // history lock and the mutation lease about 2 s past the reload. A string expression: a function
    // would be compiled by Vitest, which rewrites `import()`.
    expect(
      await page
        .mainFrame()
        .evaluate(
          `import("/host/stores.js").then((stores) => stores.waitForStoreLocks({ locks: navigator.locks }))`,
        ),
    ).toEqual([]);
    await boot();
    const reopened = await inspect();
    // projectId is the accepted normalized source hash; also retain its session, epoch and sequence.
    expect(reopened.session).toEqual(before.session);
    expect(reopened.delivery).toMatchObject({ kind: "served" });
    expect(reopened.diagnostics).toEqual([]);
    expect(await harness.run("phase-c-c4-edit.js", { action: "stop" })).toEqual({ stopped: true });
  } finally {
    await harness.close();
  }
}, 600_000);

it("refuses a browser context without cross-origin isolation with KST_BROWSER_FEATURE_MISSING, before any download", async () => {
  const harness = await openKarstbox({
    originMode: "separate",
    embedding: true,
    routes: {
      app: (request, response, origins) => {
        if (request.url !== "/no-isolation") return false;
        response.setHeader("content-type", "text/html; charset=utf-8");
        // No `allow="cross-origin-isolated"`: the embedded karstbox page is not isolated.
        response.end(`<!doctype html><iframe id="karstbox" src="${origins.sandbox}/"></iframe>`);
        return true;
      },
    },
  });
  try {
    await harness.page.goto(`${harness.origins.app}/no-isolation`);
    const frame = await (await harness.page.waitForSelector("iframe#karstbox")).contentFrame();
    if (!frame) throw new Error("karstbox frame is absent");
    await screen(frame, "unsupported", 60_000);
    const state = await frame.evaluate(() => ({
      // oxlint-disable-next-line typescript/no-misused-spread -- copies a DOMStringMap's data attributes
      ...document.documentElement.dataset,
      message: document.getElementById("page-message")?.textContent,
      detailsHidden: document.getElementById("page-details")?.hidden,
    }));
    expect(state).toMatchObject({ pageCode: "KST_BROWSER_FEATURE_MISSING", detailsHidden: true });
    expect(state.message).toContain("isn't set up to run Karst");
    const sandboxPaths = harness.origins.requests
      .filter((row) => row.role === "sandbox")
      .map((row) => row.path);
    expect(
      sandboxPaths.filter((path) =>
        /^\/(?:sdk|image|image-v)\/|^\/karstbox\.json$|supervisor\.js$/u.test(path),
      ),
    ).toEqual([]);
    // Page builds are served at versioned paths (`/host/b/<build>/`).
    expect(sandboxPaths.some((path) => /^\/host\/b\/[^/]+\/page\.js$/u.test(path))).toBe(true);
  } finally {
    await harness.close();
  }
}, 300_000);

it("asks a phone to continue before any download, and boots once the visitor continues", async () => {
  const harness = await openKarstbox();
  const page = harness.page;
  const downloads = (): string[] =>
    harness.origins.requests
      .filter((row) => row.role === "sandbox")
      .map((row) => row.path)
      .filter((path) =>
        /^\/(?:sdk|image|image-v)\/|^\/karstbox\.json$|supervisor\.js$|config\.json$/u.test(path),
      );
  try {
    // Chromium's client hints, as a phone's Chrome sends them.
    await page.addInitScript(() => {
      const hints = (navigator as Navigator & { userAgentData?: { brands?: unknown[] } })
        .userAgentData;
      Object.defineProperty(Navigator.prototype, "userAgentData", {
        get: () => ({ brands: hints?.brands ?? [], mobile: true, platform: "Android" }),
      });
    });
    await page.goto(`${harness.origins.sandbox}/`);
    await screen(page, "phone", 60_000);
    expect(await page.locator("#page-title").textContent()).toBe("Karst needs a computer");
    expect(await page.locator("#page-loader").isHidden()).toBe(true);
    const continueButton = page.locator('[data-page-action="continue"]');
    expect(await continueButton.isVisible()).toBe(true);
    expect(downloads()).toEqual([]);
    const booting = page.waitForRequest((request) => request.url().endsWith("/supervisor.js"));
    await continueButton.click();
    await booting;
    expect(await continueButton.isHidden()).toBe(true);
    expect(await page.evaluate(() => document.documentElement.dataset.pageScreen)).not.toBe(
      "phone",
    );
  } finally {
    await harness.close();
  }
}, 300_000);

const MODEL = "gpt-4.1";
const TOOLS = [
  "accept_draft",
  "app_act",
  "app_observe",
  "application_read",
  "application_write",
  "apply_patch",
  "ask_questions",
  "assembly_list",
  "assembly_read",
  "attachment_save",
  "await_program",
  "bash",
  "cleanup_database",
  "data_aggregate",
  "data_count",
  "data_create",
  "data_distinct",
  "data_find",
  "data_remove",
  "data_schema",
  "data_update",
  "dependency_add",
  "dependency_remove",
  "dependency_update",
  "discard_draft",
  "explain_diagnostic",
  "get_guidance",
  "read_history",
  "read_page_context",
  "read_programs",
  "read_server_failures",
  "recover_write",
  "reprint",
  "restore_program",
  "restore_revision",
  "save_program",
  "set_program_profile",
  "source_edit",
  "source_list",
  "source_read",
  "source_search",
  "template_instance_list",
  "template_instance_read",
  "template_read",
  "template_search",
  "update_history",
  "update_plan",
  "view_revision",
] as const;
const PROMPT = "Create src/Draft.tsx with the attached Karst tool.";
const ANSWER = "The draft is saved; it has a type error to fix.";
const TOKEN = "sk-phase-e-karstbox-model-token";

type Folders = Record<string, string[]>;
type Stores = {
  history: { name: string; files: number }[];
  sqlite: string[];
  pglite: string[];
  databases: string[];
};

// Single origin, the karstbox default: the guest shares the launcher's origin, so Reset must
// delete only Karst stores and keep the guest's own. The separate-origin storage boundary is checked
// in its own case.
it("single mode resets the project and keeps the login and the chosen model", async () => {
  const originMode = "single";
  const { ownProjectBrowserSnapshotV1 } =
    await import("../../../browser-shell/src/project-browser-protocol.js");
  let applicationFrame: Frame;
  let retained:
    | {
        timeOrigin: number;
        clientId: string | null;
        launcherRealm: number;
        cursor: { epoch: string; seq: number };
        workers: ReturnType<Page["workers"]>;
      }
    | undefined;
  // These modules select ESM; the export after Reset covers the interpreted starter.
  const collections = `"use esm";
import { collection } from "karst/db";

export const Notes = collection("notes", {
  title: { type: "text", required: true },
  done: { type: "boolean", default: false },
});
`;
  // The deep route's file page. Its module scope declares a class, so the save that adds it reloads
  // the document (Reload continuity), and its `rendered` is answered by the replacement document.
  const statefulPage = `"use esm";
import { createSignal } from "solid-js";

class Tally {
  start = 0;
}

export default function Deep() {
  const [count, setCount] = createSignal(new Tally().start);
  const [draft, setDraft] = createSignal("");
  return <main>
    <button id="qualification-count" onClick={() => setCount(count() + 1)}>{count()}</button>
    <input id="qualification-focus" value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} />
    <output id="qualification-draft">{draft()}</output>
  </main>;
}
`;
  // The deep page save's `rendered`, and the application document's client-state posts.
  let deepRendered: unknown;
  const clientStates: { kind: unknown; outcome: string }[] = [];
  const provider = await startScriptedPiResponsesServer(
    {
      model: MODEL,
      userPrompt: PROMPT,
      expectedToolNames: TOOLS,
      finalAssistantText: ANSWER,
      turns: observedProjectMutations([
        {
          call: {
            id: "fc_stateful",
            callId: "call_stateful",
            name: "source_edit",
            arguments: {
              files: [
                { kind: "write", path: "src/routes/qualification/deep.tsx", source: statefulPage },
              ],
            },
          },
          expectResult: (result) => {
            expect(result).toMatchObject({ status: "saved" });
            deepRendered = result.rendered;
          },
          afterResult: async () => {
            // The first promotion serves the deep route's page. Capture only after this admitted
            // app mounts, then let the ordinary marker edit and refused draft exercise retention.
            await applicationFrame.waitForSelector("#qualification-count", { timeout: 60_000 });
            // Real pointer actions reach the admitted application.
            await applicationFrame.locator("#qualification-count").click();
            await applicationFrame.locator("#qualification-count").click();
            await applicationFrame.locator("#qualification-focus").fill("retained");
            const installed = ownProjectBrowserSnapshotV1(
              await settings(applicationFrame, "/__karst/project/snapshot"),
            );
            await applicationFrame.waitForFunction(
              (version) =>
                document
                  .querySelector("div[data-project-application]")
                  ?.getAttribute("data-project-version") === version,
              installed.release.versionId,
              { timeout: 60_000 },
            );
            retained = {
              ...(await applicationFrame.evaluate(() => ({
                timeOrigin: performance.timeOrigin,
                clientId: document.documentElement.getAttribute("data-project-client"),
              }))),
              launcherRealm: await page.evaluate(() => performance.timeOrigin),
              cursor: installed.cursor,
              workers: await revisionStableRuntimeWorkers(page.workers()),
            };
            expect(retained.workers.length).toBeGreaterThan(0);
            expect(await applicationFrame.locator("#qualification-count").textContent()).toBe("2");
            expect(await applicationFrame.locator("#qualification-draft").textContent()).toBe(
              "retained",
            );
            stage(`reset: ${originMode} admitted deep-route app mounted and retained`);
          },
        },
        {
          // An accepted revision: export carries it, and Reset must remove it from accepted history.
          call: {
            id: "fc_accept",
            callId: "call_accept",
            name: "source_edit",
            arguments: {
              files: [
                {
                  kind: "write",
                  path: "src/ResetMarker.ts",
                  source: '"use esm";\nexport const resetMarker = 1;\n',
                },
                { kind: "write", path: "src/collections.ts", source: collections },
              ],
            },
          },
          expectResult: (result) => expect(result).toMatchObject({ status: "saved" }),
        },
        {
          call: {
            id: "fc_draft",
            callId: "call_draft",
            name: "source_edit",
            arguments: {
              files: [
                {
                  kind: "write",
                  path: "src/Draft.tsx",
                  source: 'export const draft: number = "reset me";\n',
                },
              ],
            },
          },
          expectResult: (result) => expect(result).toMatchObject({ status: "drafted" }),
        },
      ]),
    },
    { corsOrigin: "*", bearerToken: TOKEN, chatTitle: OPENAI_CHAT_TITLE },
  );
  const connect = { providers: browserModelRouteOrigins() };
  const harness = await openKarstbox({ connect, originMode });
  const page = harness.page;
  await page.context().route(`${BROWSER_DIRECT_MODEL_ORIGINS.openai}/**`, async (route) => {
    const target = new URL(route.request().url());
    await route.fulfill({
      response: await route.fetch({
        url: `${new URL(provider.baseUrl).origin}${target.pathname}${target.search}`,
        timeout: BOOT_MS,
      }),
    });
  });
  try {
    const deepPath = "/qualification/deep?state=retained#application";
    await page.goto(`${harness.origins.sandbox}${deepPath}`);
    let frame = await running(page);
    applicationFrame = frame;
    const starterSnapshot = ownProjectBrowserSnapshotV1(
      await settings(frame, "/__karst/project/snapshot"),
    );
    await mirroredRoute(page, frame, deepPath);
    await fullscreenProject(page);
    stage(`reset: ${originMode} running`);
    expect(harness.origins.preview).toBe(harness.origins.sandbox);
    expect(await page.locator('iframe[src*="/host/preview/host.html"]').count()).toBe(0);
    await frame.evaluate(async () => {
      localStorage.setItem("guest-owned-reset-probe", "kept");
      const root = await navigator.storage.getDirectory();
      const directory = await root.getDirectoryHandle("guest-owned-reset-probe", { create: true });
      const file = await directory.getFileHandle("state.txt", { create: true });
      const writer = await file.createWritable();
      await writer.write("kept");
      await writer.close();
    });
    // Log in with an API key and choose a non-default model.
    await frame.waitForSelector("[data-helm-login-required]", {
      state: "attached",
      timeout: 60_000,
    });
    const started = await settings(frame, "/__karst/settings/commands", {
      revision: 1,
      id: "karstbox-login",
      op: "start-login",
      provider: "openai",
      loginType: "api-key",
    });
    const attemptId = String(started.attemptId);
    for (let reads = 0; ; reads += 1) {
      if (reads > 20) throw new Error("API-key login did not finish");
      const event = await settings(
        frame,
        `/__karst/settings/login?attemptId=${encodeURIComponent(attemptId)}`,
      );
      if (event.kind === "prompt") {
        await settings(frame, "/__karst/settings/login/answer", {
          revision: 1,
          attemptId,
          promptId: event.promptId,
          value: TOKEN,
        });
      } else if (event.kind === "done") {
        expect(event).toMatchObject({ outcome: "saved" });
        break;
      }
    }
    await frame.evaluate((name) => {
      document.dispatchEvent(new CustomEvent(name));
    }, SETTINGS_CHANGED_EVENT);
    // A login saves no model: the launch takes the newest Terra the catalogue lists, at medium.
    await expect
      .poll(
        async () => {
          const read = await settings(frame, "/__karst/settings");
          return { projectSelection: read.projectSelection, launchSelection: read.launchSelection };
        },
        { timeout: 30_000 },
      )
      .toEqual({
        projectSelection: null,
        launchSelection: {
          model: expect.stringMatching(/^openai\/gpt-[\d.]+-terra$/u),
          reasoning: "medium",
        },
      });
    expect(
      await settings(frame, "/__karst/settings/commands", {
        revision: 1,
        id: "karstbox-default",
        op: "save-defaults",
        provider: "openai",
        modelId: MODEL,
      }),
    ).toMatchObject({ ok: true });
    // A `reloading` client-state post is sent with `keepalive` as the document navigates away,
    // through the runtime's Service Worker; each post's fate, as the page saw it.
    const clientState = (request: { url(): string }) =>
      new URL(request.url()).pathname === "/__karst/project/client-state";
    const kindOf = (request: { postDataJSON(): unknown }) => {
      try {
        return (request.postDataJSON() as { kind?: unknown } | null)?.kind;
      } catch {
        return undefined;
      }
    };
    page.on("requestfinished", (request) => {
      if (clientState(request))
        void request.response().then((response) =>
          clientStates.push({
            kind: kindOf(request),
            outcome: `${String(response?.status())}${response?.fromServiceWorker() ? " sw" : ""}`,
          }),
        );
    });
    page.on("requestfailed", (request) => {
      if (clientState(request))
        clientStates.push({
          kind: kindOf(request),
          outcome: `failed ${request.failure()?.errorText ?? ""}`,
        });
    });
    // A conversation with a draft: Pi's session file and the draft store are what Reset deletes.
    const conversationId = await createConversation(frame);
    const opening = await snapshot(frame, conversationId);
    expect(
      await command(
        frame,
        conversationId,
        { type: "prompt", message: PROMPT },
        typeof opening.contextToken === "string" ? opening.contextToken : undefined,
      ),
    ).toMatchObject({ ok: true });
    for (const deadline = Date.now() + 240_000; ;) {
      if (provider.failure) throw provider.failure;
      // The deep page's save reloads this document: a read it interrupts is read again.
      const state = await snapshot(frame, conversationId).catch((error: unknown) => {
        if (/Execution context was destroyed/u.test(String(error))) return undefined;
        throw error;
      });
      if (state !== undefined && JSON.stringify(state).includes(ANSWER)) break;
      if (Date.now() > deadline) throw new Error("the scripted turn did not finish");
      await page.waitForTimeout(250);
    }
    provider.assertComplete();
    process.stdout.write(
      `KARSTBOX_RENDERED ${JSON.stringify({ rendered: deepRendered, clientStates })}\n`,
    );
    // The page subscribed to the conversation reloaded for the class scope; the replacement
    // document answered for it, so the `reloading` post reached the gateway through the worker.
    expect(deepRendered, JSON.stringify({ deepRendered, clientStates })).toEqual({
      outcome: "shown",
      pages: [
        {
          route: "/qualification/deep",
          update: "reloaded",
          shows: ["src/routes/qualification/deep.tsx"],
          failures: [],
        },
      ],
    });
    if (retained === undefined) throw new Error("the admitted stateful app never mounted");
    const retainedCursor = retained.cursor;
    await expect
      .poll(
        async () => {
          const current = ownProjectBrowserSnapshotV1(
            await settings(frame, "/__karst/project/snapshot"),
          );
          expect(current.cursor.epoch).toBe(retainedCursor.epoch);
          return current.cursor.seq;
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThan(retainedCursor.seq);
    const promoted = ownProjectBrowserSnapshotV1(
      await settings(frame, "/__karst/project/snapshot"),
    );
    await frame.waitForFunction(
      (version) =>
        document
          .querySelector("div[data-project-application]")
          ?.getAttribute("data-project-version") === version,
      promoted.release.versionId,
      { timeout: 60_000 },
    );
    expect(promoted.cursor.epoch).toBe(retained.cursor.epoch);
    expect(promoted.cursor.seq).toBeGreaterThan(retained.cursor.seq);
    expect(
      await frame.evaluate(() => ({
        timeOrigin: performance.timeOrigin,
        clientId: document.documentElement.getAttribute("data-project-client"),
        focus: document.activeElement?.id,
        value: (document.getElementById("qualification-focus") as HTMLInputElement)?.value,
      })),
    ).toEqual({
      timeOrigin: retained.timeOrigin,
      clientId: retained.clientId,
      focus: "qualification-focus",
      value: "retained",
    });
    expect(await frame.locator("#qualification-count").textContent()).toBe("2");
    expect(await frame.locator("#qualification-draft").textContent()).toBe("retained");
    await frame.locator("#qualification-count").click();
    expect(await frame.locator("#qualification-count").textContent()).toBe("3");
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(retained.launcherRealm);
    expect(retained.workers.every((worker) => page.workers().includes(worker))).toBe(true);
    stage("reset: conversed");
    // Runtime tracking in single-origin karstbox: the browser-compiled app
    // registers its nodes under the running release (the panel's composer is not shown here, so
    // the pick itself is covered by the Node journeys).
    const tracked = await frame.evaluate(observedNodes, { selectors: ["#qualification-count"] });
    expect(tracked).toMatchObject({
      tracking: true,
      bases: [promoted.release.versionId],
      attributes: 0,
    });
    // The page renders through the entry's `<Router>` use.
    expect(tracked.nodes["#qualification-count"]).toMatchObject({
      kind: "exact",
      at: expect.stringMatching(/^intrinsic Deep\/s\d+$/u),
      basis: promoted.release.versionId,
      uses: [expect.stringMatching(/^App\/s\d+$/u)],
    });

    // The database opens lazily (the starter makes no database call), so there may be no store yet;
    // whatever exists now must be gone after the reset. The unit cases cover a present database.
    const sqlite = await page.evaluate(async () => {
      const names: string[] = [];
      const root = await navigator.storage.getDirectory();
      for await (const [name] of root as unknown as AsyncIterable<[string, FileSystemHandle]>) {
        if (name.startsWith(".karst-sqlite-")) names.push(name);
      }
      return names.sort();
    });
    process.stdout.write(`KARSTBOX_RESET_SQLITE_BEFORE ${JSON.stringify(sqlite)}\n`);
    const exportThrough = async (target: Frame) => {
      return await downloadedZip(
        page,
        () => control(target, harness.origins.sandbox, "export"),
        target,
      );
    };
    const exported = await exportThrough(frame);
    const admitted = await admitEjectFilesV5(new Map(Object.entries(exported)));
    if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
    expect(admitted.manifest.native).toBeDefined();
    expect(admitted.source.files.map((file) => file.path)).toContain("src/app.tsx");
    // Helm asked, so the result reaches Helm's toast region rather than the page.
    await frame.getByText("App downloaded", { exact: true }).waitFor({ timeout: 30_000 });
    const migration = "drizzle/20000101000000_initial/migration.sql";
    const snapshotPath = "drizzle/20000101000000_initial/snapshot.json";
    expect(Object.keys(exported)).toEqual(
      expect.arrayContaining([
        "src/ResetMarker.ts",
        "src/collections.ts",
        "db/schema.ts",
        "karst-env.d.ts",
        "karst/collections.ts",
        "karst/db-schema.ts",
        "karst/db.server.ts",
        "drizzle.config.ts",
        migration,
        snapshotPath,
      ]),
    );
    const text = (path: string) => new TextDecoder().decode(exported[path]);
    expect(text("src/collections.ts")).toBe(collections);
    // The starter is a SQLite project, so its default export binds SQLite: the schema and migration
    // are `sqliteTablesOf`'s tables, with no column defaults (the collection runtime applies them).
    expect(text("db/schema.ts")).toContain('sqliteTable("notes"');
    expect(text(migration)).toContain(
      "CREATE TABLE `notes` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`title` text NOT NULL,\n\t`done` integer\n);",
    );
    expect(JSON.parse(text(snapshotPath))).toMatchObject({ dialect: "sqlite" });
    expect(JSON.stringify(JSON.parse(text(snapshotPath)))).toContain('"name":"notes"');
    expect(text("karst-env.d.ts")).toContain("interface KarstCollectionRegistry");
    expect(text("karst-env.d.ts")).toContain('"notes"');
    expect(text("karst/db.server.ts")).toContain('from "karst/db/sqlite"');
    expect(text("karst/db.server.ts")).toContain(
      "connect(schema, { file: process.env.DATABASE_FILE",
    );
    expect(text("vite.config.ts")).toContain(
      'serverSetup: cloudflare ? "./karst/db.cloudflare.ts" : "./karst/db.server.ts"',
    );
    expect(text("vite.config.ts")).toContain("./db/schema.ts");
    expect(JSON.parse(text("tsconfig.json")).compilerOptions.paths["karst/db/schema"]).toEqual([
      "./db/schema.ts",
    ]);
    expect(runtimeWorkers(page.workers()).length).toBeGreaterThan(0);
    const exportedPackage = JSON.parse(new TextDecoder().decode(exported["package.json"]));
    expect(exportedPackage.scripts).toMatchObject({
      "db:schema": "node karst/db-schema.ts",
      "db:generate": "node karst/db-schema.ts && drizzle-kit generate",
      "db:migrate": "drizzle-kit migrate",
    });
    stage("export: thin node-worker generated the standalone collection SQL and snapshot");
    // The zip embeds the image release's runtime archive, and its lockfile names that archive.
    const runtimeArchive = ".karst-release/karst-runtime.tgz";
    expect(exportedPackage.dependencies.karst).toBe(`file:${runtimeArchive}`);
    const { runtimePackage } = JSON.parse(
      await readFile(join((await browserImage()).dir, "karst/release-metadata.json"), "utf8"),
    ) as { runtimePackage: { integrity: string } };
    expect(
      `sha512-${createHash("sha512").update(exported[runtimeArchive]!).digest("base64")}`,
    ).toBe(runtimePackage.integrity);
    expect(JSON.parse(text("package-lock.json")).packages["node_modules/karst"]).toMatchObject({
      resolved: `file:${runtimeArchive}`,
      integrity: runtimePackage.integrity,
    });
    expect(exported[".karst-release/karst.tgz"]).toBeUndefined();

    // A top-page refresh intentionally replaces the service process. It must reopen this deep link and durable
    // accepted source, login/model and conversation; in-memory application signals are outside
    // that refresh contract.
    await page.reload();
    frame = await running(page);
    await mirroredRoute(page, frame, deepPath);
    await frame.waitForSelector("#qualification-count", { timeout: 60_000 });
    expect(await frame.locator("#qualification-count").textContent()).toBe("0");
    expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(retained.launcherRealm);
    await fullscreenProject(page);
    const reopenedSettings = await settings(frame, "/__karst/settings");
    expect(reopenedSettings).toMatchObject({ projectSelection: { model: `openai/${MODEL}` } });
    expect(
      (reopenedSettings.providers as { id: string; credential: string }[]).find(
        (row) => row.id === "openai",
      ),
    ).toMatchObject({ credential: "saved" });
    expect(await conversationIds(frame)).toContain(conversationId);
    // Selection is client-side; the reopened conversation's snapshot comes from its session file.
    expect(JSON.stringify(await snapshot(frame, conversationId))).toContain(ANSWER);
    stage(`reset: ${originMode} reopened deep route with accepted source and conversation`);

    // Reset through the bridge, as the editor's Settings sends it (the page acts without confirming).
    await control(frame, harness.origins.sandbox, "reset");
    await startingWith(page, "The project was reset.");
    frame = await running(page);
    await frame.getByText("The project was reset.", { exact: true }).waitFor({ timeout: 30_000 });
    stage("reset: running again");
    expect(
      await frame.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const directory = await root.getDirectoryHandle("guest-owned-reset-probe");
        const file = await directory.getFileHandle("state.txt");
        return {
          browser: localStorage.getItem("guest-owned-reset-probe"),
          file: await (await file.getFile()).text(),
        };
      }),
    ).toEqual({ browser: "kept", file: "kept" });
    const current = await settings(frame, "/__karst/settings");
    expect(current).toMatchObject({ projectSelection: { model: `openai/${MODEL}` } });
    expect(
      (current.providers as { id: string; credential: string }[]).find(
        (row) => row.id === "openai",
      ),
    ).toMatchObject({ credential: "saved" });
    expect(await conversationIds(frame)).not.toContain(conversationId);
    // Reset restores the exact starter release, whose default client is interpreted again. Its
    // version derives from the accepted normalized source, so ResetMarker and collections are gone.
    const fresh = ownProjectBrowserSnapshotV1(await settings(frame, "/__karst/project/snapshot"));
    expect(fresh.release.versionId).toBe(starterSnapshot.release.versionId);
    // The interpreted starter exports natively as its ES module source.
    const freshExport = await exportThrough(frame);
    const freshAdmitted = await admitEjectFilesV5(new Map(Object.entries(freshExport)));
    if (!freshAdmitted.ok) throw new Error(JSON.stringify(freshAdmitted.diagnostics));
    expect(freshAdmitted.manifest.native).toBeDefined();
    expect(freshAdmitted.manifest.executionContract.modules).toContainEqual(
      expect.objectContaining({
        modulePath: "src/app.tsx",
        client: "interpreter",
      }),
    );
    expect(Object.keys(freshExport)).toContain("src/app.tsx");
    expect(Object.keys(freshExport)).not.toContain("src/ResetMarker.ts");
    expect(Object.keys(freshExport)).not.toContain("src/collections.ts");

    const after = await withoutRuntime<Stores>(harness, { action: "stores" });
    process.stdout.write(`KARSTBOX_RESET_STORES_AFTER ${JSON.stringify(after)}\n`);
    expect(after.sqlite.filter((name) => sqlite.includes(name))).toEqual([]);
    // The starter's template selects SQLite: no boot of this journey made a PGlite store.
    expect(after.pglite).toEqual([]);
    // The fresh start wrote a new history.
    expect(after.history).toHaveLength(1);
    const folders = await harness.run<Folders>("phase-e-karstbox.js", { action: "folders" });
    expect(folders.pi).toEqual(
      expect.arrayContaining([
        `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`,
        `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`,
        `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/agent-provider.json`,
      ]),
    );
    expect(folders.conversations!.some((path) => path.endsWith(".jsonl"))).toBe(false);
    expect(
      folders.outcomes!.some((path) => path.startsWith("drafts/") && /\.[a-z]+$/u.test(path)),
    ).toBe(false);
  } catch (error) {
    await failure(harness, "KARSTBOX_RESET_FAILURE", error);
  } finally {
    await harness.close();
    await provider.close();
  }
}, 1_500_000);

// Separate origins: the guest runs on the preview origin behind the runtime host frame, and its
// storage is not the launcher's.
it("separate origins keep the guest's storage apart from the launcher's", async () => {
  const harness = await openKarstbox({ originMode: "separate" });
  const page = harness.page;
  try {
    await page.goto(`${harness.origins.sandbox}/`);
    const frame = await running(page);
    stage("separate: runtime running");
    expect(harness.origins.preview).not.toBe(harness.origins.sandbox);
    expect(await page.locator('iframe[src*="/host/preview/host.html"]').count()).toBe(1);
    await frame.evaluate(() => localStorage.setItem("guest-boundary-probe", "guest"));
    expect(await page.evaluate(() => localStorage.getItem("guest-boundary-probe"))).toBeNull();
  } catch (error) {
    await failure(harness, "KARSTBOX_SEPARATE_ORIGIN_FAILURE", error);
  } finally {
    await harness.close();
  }
}, 900_000);

// Working state the service cannot read (HUMAN rulings 2026-11-24): a previous schema's chat index
// in the storage-backed conversations folder and a format-7 authoring state record in the stored
// outcomes folder. Each move aside stays inside its folder, since the rest of
// `/workspace/.karst/state` is memory, and outlives a reload; so does the notice (in the
// conversations folder). Helm run markers and provider session claims are memory here, so a reload
// drops them and only Node keeps them across a restart.
it("starts over unreadable chats and authoring state, their files kept aside in the stored folders", async () => {
  const harness = await openKarstbox();
  const page = harness.page;
  const session = `${JSON.stringify({
    type: "session",
    version: 3,
    id: "dev-1",
    cwd: "/workspace",
    timestamp: "2026-10-09T00:00:00.000Z",
  })}\n`;
  // The project target's state slot as the previous build wrote it (format 7).
  const key = canonicalDigest({ kind: "project" });
  const slot = new TextDecoder().decode(
    encodeAtomicEnvelope(
      { sequence: 1, value: { target: { kind: "project" }, drafts: {}, invocations: {} } },
      slotCodec({
        format: 7,
        kind: "source-target-authoring-v2",
        maxBytes: 1024 * 1024,
        own: (value: unknown) => value,
      }),
    ),
  );
  try {
    // The first start opens the starter; the folders are written once that project exists.
    await page.goto(`${harness.origins.sandbox}/`);
    await running(page);
    await withoutRuntime(harness, {
      action: "write-folder",
      folder: "conversations",
      files: {
        "index.json": JSON.stringify({
          schema: "karst.project/conversations/3",
          rows: [{ id: "dev-1", owner: "helm", createdAt: "2026-10-09T00:00:00.000Z" }],
        }),
        "dev-1.jsonl": session,
      },
    });
    await withoutRuntime(harness, {
      action: "write-folder",
      folder: "outcomes",
      files: { [`source-targets/${key}/state.0.json`]: slot },
    });
    await page.goto(`${harness.origins.sandbox}/`);
    let frame = await running(page);
    stage("unreadable working state: running");
    const listed = await settings(frame, "/__karst/conversations");
    expect(listed).toEqual({
      sessions: [],
      setAside: expect.arrayContaining([
        {
          label: "Saved chats",
          folder: expect.stringMatching(/^\.karst\/state\/conversations\/unreadable-[^/]+$/u),
          reason: expect.stringMatching(/schema "karst\.project\/conversations\/3"/u),
        },
        {
          label: "Unfinished edit drafts",
          folder: expect.stringMatching(
            new RegExp(`^\\.karst/outcomes/source-targets/${key}/unreadable-[^/]+$`, "u"),
          ),
          reason: expect.stringMatching(/format 7 is unsupported/u),
        },
      ]),
    });
    const asides = listed.setAside as { folder: string }[];
    expect(asides).toHaveLength(2);
    const [chats, drafts] = [".karst/state/conversations/", ".karst/outcomes/"].map((prefix) =>
      asides.find((row) => row.folder.startsWith(prefix))!.folder.slice(prefix.length),
    );

    // A reload starts a new service process over the stored folders: the moved files are still
    // there, nothing is set aside again, and the notice is still listed.
    await page.reload();
    frame = await running(page);
    expect(await settings(frame, "/__karst/conversations")).toEqual(listed);
    const folders = await withoutRuntime<Folders>(harness, { action: "folders" });
    expect(folders.conversations).toEqual(
      expect.arrayContaining([chats, `${chats}/index.json`, `${chats}/dev-1.jsonl`]),
    );
    expect(folders.conversations).not.toContain("index.json");
    expect(folders.conversations).not.toContain("dev-1.jsonl");
    expect(folders.outcomes).toEqual(expect.arrayContaining([`${drafts}/state.0.json`]));
    // A new Helm chat ends the notice once a list after this start carried it (Helm lists first).
    await page.goto(`${harness.origins.sandbox}/`);
    frame = await running(page);
    expect(await settings(frame, "/__karst/conversations")).toEqual(listed);
    expect(
      await settings(frame, "/__karst/conversations", { id: "create-1", kind: "helm" }),
    ).toMatchObject({ ok: true });
    expect(await settings(frame, "/__karst/conversations")).not.toHaveProperty("setAside");
  } catch (error) {
    await failure(harness, "KARSTBOX_UNREADABLE_STATE_FAILURE", error);
  } finally {
    await harness.close();
  }
}, 900_000);

(qualification ? it : it.skip)(
  "keeps running after the tab was frozen for 10 minutes",
  async () => {
    const harness = await openKarstbox();
    const page = harness.page;
    try {
      await page.goto(`${harness.origins.sandbox}/`);
      await running(page);
      stage("frozen: running");
      // Chrome's strongest background state: a frozen page runs no tasks at all, past intensive
      // throttling of hidden tabs. Timers set before it fire late, never early.
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Page.setWebLifecycleState", { state: "frozen" });
      await new Promise((resolve) => setTimeout(resolve, 10 * 60_000));
      await cdp.send("Page.setWebLifecycleState", { state: "active" });
      stage("frozen: resumed");
      await page.waitForTimeout(5_000);
      // No false timeout: the same runtime still runs and the service process answers.
      expect(await lifecycleState(page)).toEqual({ screen: "running" });
      const frame = await editor(page);
      expect(await settings(frame, "/__karst/settings")).toHaveProperty("providers");
    } catch (error) {
      await failure(harness, "KARSTBOX_FROZEN_FAILURE", error);
    } finally {
      await harness.close();
    }
  },
  1_500_000,
);

// Backlog #1009: Chrome 149 Incognito loses live OPFS files after ten idle minutes. The harness
// uses a disposable regular profile; keep the full idle interval without polling storage.
(qualification ? it : it.skip)(
  "exports beside a service process idle for 10 minutes (backlog #1009)",
  async () => {
    const harness = await openKarstbox();
    const page = harness.page;
    try {
      await page.goto(`${harness.origins.sandbox}/`);
      await running(page);
      await new Promise((resolve) => setTimeout(resolve, 10 * 60_000));
      const frame = await editor(page);
      const files = await downloadedZip(page, () =>
        control(frame, harness.origins.sandbox, "export"),
      );
      expect(Object.keys(files)).toContain("eject.json");
      expect(await lifecycleState(page)).toMatchObject({ screen: "running" });
    } catch (error) {
      await failure(harness, "KARSTBOX_IDLE_EXPORT_FAILURE", error);
    } finally {
      await harness.close();
    }
  },
  1_500_000,
);

// This client is issued by the real gateway but never installs a release: its initial floor
// stays below A, so snapshot A is an eligible exact successor under the production protocol.
async function issuedReloadClient(frame: Frame) {
  const { ownProjectBrowserBootstrapV1 } =
    await import("../../../browser-shell/src/project-bootstrap-protocol.js");
  const html = await frame.evaluate(async () => {
    const response = await fetch("/", { cache: "no-store" });
    if (!response.ok) throw new Error(`reload client document HTTP ${response.status}`);
    return await response.text();
  });
  const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
  if (payload === undefined) throw new Error("issued reload client bootstrap is absent");
  return ownProjectBrowserBootstrapV1(JSON.parse(payload));
}

it("reloads reserved A after B promotes and the guest worker is evicted, retaining the service process", async () => {
  const { ownProjectBrowserBootstrapV1, ownProjectReloadTargetGrantV1 } =
    await import("../../../browser-shell/src/project-bootstrap-protocol.js");
  const { ownProjectBrowserSnapshotV1 } =
    await import("../../../browser-shell/src/project-browser-protocol.js");
  let allowB!: () => void;
  const nextPromotion = new Promise<void>((resolve) => {
    allowB = resolve;
  });
  const prompt = "Create an exact reload marker, then change its value.";
  const answer = "Both exact reload revisions were accepted.";
  const provider = await startScriptedPiResponsesServer(
    {
      model: MODEL,
      userPrompt: prompt,
      expectedToolNames: TOOLS,
      finalAssistantText: answer,
      turns: observedProjectMutations([
        {
          call: {
            id: "fc_exact_a",
            callId: "call_exact_a",
            name: "source_edit",
            arguments: {
              files: [
                {
                  kind: "write",
                  path: "src/ExactReloadMarker.ts",
                  source: "export const exactReloadMarker = 1;\n",
                },
              ],
            },
          },
          expectResult: (result) => expect(result).toMatchObject({ status: "saved" }),
          afterResult: () => nextPromotion,
        },
        {
          call: {
            id: "fc_exact_b",
            callId: "call_exact_b",
            name: "source_edit",
            arguments: {
              files: [
                {
                  kind: "replace",
                  path: "src/ExactReloadMarker.ts",
                  replacements: [{ oldText: "= 1;", newText: "= 2;" }],
                },
              ],
            },
          },
          expectResult: (result) => expect(result).toMatchObject({ status: "saved" }),
        },
      ]),
    },
    { corsOrigin: "*", bearerToken: TOKEN, chatTitle: OPENAI_CHAT_TITLE },
  );
  const harness = await openKarstbox({ connect: { providers: browserModelRouteOrigins() } });
  const page = harness.page;
  await page.context().route(`${BROWSER_DIRECT_MODEL_ORIGINS.openai}/**`, async (route) => {
    const target = new URL(route.request().url());
    await route.fulfill({
      response: await route.fetch({
        url: `${new URL(provider.baseUrl).origin}${target.pathname}${target.search}`,
        timeout: BOOT_MS,
      }),
    });
  });
  try {
    await page.goto(`${harness.origins.sandbox}/`);
    const frame = await running(page);
    const initialRealm = await frame.evaluate(() => performance.timeOrigin);
    const launcherRealm = await page.evaluate(() => performance.timeOrigin);
    const issued = await issuedReloadClient(frame);
    const releaseSnapshot = async () => {
      const answer = await frame.evaluate(
        async ({ clientId, path }) => {
          const response = await fetch(path, {
            headers: { "x-karst-project-client": clientId },
            cache: "no-store",
          });
          if (!response.ok)
            throw new Error(
              `issued release snapshot HTTP ${response.status}: ${await response.text()}`,
            );
          return {
            body: await response.json(),
            version: response.headers.get("x-karst-project-version"),
            publication: response.headers.get("x-karst-project-publication"),
          };
        },
        { clientId: issued.browserClientId, path: issued.paths.snapshot },
      );
      const selected = ownProjectBrowserSnapshotV1(answer.body);
      expect(answer.version).toBe(selected.release.versionId);
      expect(answer.publication).toBe(selected.release.publicationRef);
      return selected;
    };
    const initial = await releaseSnapshot();
    await frame.waitForSelector("[data-helm-login-required]", {
      state: "attached",
      timeout: 60_000,
    });
    const login = await settings(frame, "/__karst/settings/commands", {
      revision: 1,
      id: "exact-reload-login",
      op: "start-login",
      provider: "openai",
      loginType: "api-key",
    });
    const attemptId = String(login.attemptId);
    for (let reads = 0; ; reads += 1) {
      if (reads > 20) throw new Error("exact-reload API-key login did not finish");
      const event = await settings(
        frame,
        `/__karst/settings/login?attemptId=${encodeURIComponent(attemptId)}`,
      );
      if (event.kind === "prompt") {
        expect(
          await settings(frame, "/__karst/settings/login/answer", {
            revision: 1,
            attemptId,
            promptId: event.promptId,
            value: TOKEN,
          }),
        ).toMatchObject({ ok: true });
      } else if (event.kind === "done") {
        expect(event).toMatchObject({ outcome: "saved" });
        break;
      }
    }
    await frame.evaluate((name) => {
      document.dispatchEvent(new CustomEvent(name));
    }, SETTINGS_CHANGED_EVENT);
    await expect
      .poll(async () => (await settings(frame, "/__karst/settings")).launchSelection, {
        timeout: 30_000,
      })
      .toMatchObject({ model: expect.stringMatching(/^openai\/gpt-[\d.]+-terra$/u) });
    expect(
      await settings(frame, "/__karst/settings/commands", {
        revision: 1,
        id: "exact-reload-model",
        op: "save-defaults",
        provider: "openai",
        modelId: MODEL,
      }),
    ).toMatchObject({ ok: true });
    const conversationId = await createConversation(frame);
    const opening = await snapshot(frame, conversationId);
    const executionWorkers = runtimeWorkers(page.workers());
    expect(executionWorkers.length).toBeGreaterThan(0);
    expect(
      await command(
        frame,
        conversationId,
        { type: "prompt", message: prompt },
        typeof opening.contextToken === "string" ? opening.contextToken : undefined,
      ),
    ).toMatchObject({ ok: true });
    await expect
      .poll(
        () => {
          if (provider.failure) throw provider.failure;
          return provider.calls.length;
        },
        { timeout: 180_000 },
      )
      .toBe(2);
    await expect
      .poll(async () => (await releaseSnapshot()).cursor.seq, { timeout: 30_000 })
      .toBeGreaterThan(initial.cursor.seq);
    const a = await releaseSnapshot();
    expect(a.cursor.seq).toBeGreaterThan(initial.cursor.seq);
    const reserved = ownProjectReloadTargetGrantV1(
      await frame.evaluate(
        async ({ clientId, cursor, versionId }) => {
          const response = await fetch("/__karst/project/reload-target", {
            method: "POST",
            headers: { "content-type": "application/json", "x-karst-project-client": clientId },
            body: JSON.stringify({ revision: 1, kind: "reload-target", cursor, versionId }),
          });
          if (!response.ok)
            throw new Error(`reserve A HTTP ${response.status}: ${await response.text()}`);
          return await response.json();
        },
        { clientId: issued.browserClientId, cursor: a.cursor, versionId: a.release.versionId },
      ),
    );
    expect(reserved.cursor).toEqual(a.cursor);
    expect(reserved.release).toEqual(a.release);
    stage("exact-reload: reserved real service process A");
    allowB();
    await expect
      .poll(
        () => {
          if (provider.failure) throw provider.failure;
          return provider.calls.length;
        },
        { timeout: 180_000 },
      )
      .toBe(3);
    await expect
      .poll(async () => (await releaseSnapshot()).cursor.seq, { timeout: 30_000 })
      .toBeGreaterThan(a.cursor.seq);
    const b = await releaseSnapshot();
    expect(b.cursor.seq).toBeGreaterThan(a.cursor.seq);
    await expect
      .poll(async () => JSON.stringify(await snapshot(frame, conversationId)), { timeout: 30_000 })
      .toContain(answer);
    provider.assertComplete();
    const cdp = await page.context().newCDPSession(page);
    const versions = new Map<string, { versionId: string; scriptURL: string; status: string }>();
    cdp.on("ServiceWorker.workerVersionUpdated", ({ versions: update }) => {
      for (const version of update) versions.set(version.versionId, version);
    });
    await cdp.send("ServiceWorker.enable");
    const previewScript = await previewWorkerScript(harness.origins.preview);
    await expect
      .poll(
        () =>
          [...versions.values()].some(
            (version) =>
              version.scriptURL.startsWith(previewScript) && version.status === "activated",
          ),
        { timeout: 20_000 },
      )
      .toBe(true);
    const worker = [...versions.values()].find(
      (version) => version.scriptURL.startsWith(previewScript) && version.status === "activated",
    )!;
    await cdp.send("ServiceWorker.stopWorker", { versionId: worker.versionId });
    const [documentResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().isNavigationRequest() &&
          response.frame() === frame &&
          response.url() === `${harness.origins.preview}/`,
        { timeout: BOOT_MS },
      ),
      frame.evaluate(() => location.reload()),
    ]);
    expect(documentResponse.status()).toBe(200);
    const headers = await documentResponse.allHeaders();
    expect(headers).toMatchObject({
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-embedder-policy": "credentialless",
      "cross-origin-resource-policy": "cross-origin",
    });
    const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(
      await documentResponse.text(),
    )?.[1];
    if (payload === undefined) throw new Error("reserved A document bootstrap is absent");
    const selected = ownProjectBrowserBootstrapV1(JSON.parse(payload));
    const exact = selected.selection;
    if (exact?.kind !== "csr-exact" && exact?.kind !== "ssr")
      throw new Error("reload did not receive an exact bootstrap");
    expect(exact.kind === "csr-exact" ? exact.attemptId : exact.grant.attemptId).toBe(
      reserved.reloadTargetId,
    );
    expect(exact.kind === "csr-exact" ? exact.release : exact.grant.release).toEqual(a.release);
    expect(exact.kind === "csr-exact" ? exact.cursor : exact.grant.cursor).toEqual(a.cursor);
    expect(selected.browserClientId).not.toBe(issued.browserClientId);
    const reopened = await editor(page);
    expect(await reopened.evaluate(() => performance.timeOrigin)).not.toBe(initialRealm);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(launcherRealm);
    expect(executionWorkers.every((retained) => page.workers().includes(retained))).toBe(true);
    expect(await releaseSnapshot()).toMatchObject({ cursor: b.cursor, release: b.release });
    expect(page.frames()).toHaveLength(2);
    stage("exact-reload: gateway served A while B remained current after guest-worker eviction");
    await cdp.detach();
  } catch (error) {
    await failure(harness, "EXACT_RELOAD_A_B_FAILURE", error);
  } finally {
    allowB();
    await harness.close();
    await provider.close();
  }
}, 900_000);

interface WatchedSample {
  readonly at: number;
  readonly processes: readonly {
    readonly key: string;
    readonly label: string;
    readonly memoryBytes: {
      readonly missing?: string;
      readonly detail?: string;
      readonly value?: number;
      readonly at?: number;
    };
    readonly late?: {
      readonly missing?: string;
      readonly value?: { readonly ms: number; readonly atLeast: boolean };
    };
  }[];
}

/**
 * Subscribes the editor in `frame` to `tab` samples on the page bridge the shell left on Settings;
 * `window.resourceStop()` in the frame ends that subscription, as the tab's closing does.
 */
async function watchResources(frame: Frame): Promise<() => Promise<WatchedSample | undefined>> {
  await frame.waitForFunction(
    () =>
      (document.querySelector("[data-settings]") as { karstboxBridge?: unknown } | null)
        ?.karstboxBridge !== undefined,
    undefined,
    { timeout: 60_000 },
  );
  await frame.evaluate(() => {
    const samples: unknown[] = [];
    Object.defineProperty(window, "resourceSamples", { value: samples });
    const stop = (
      document.querySelector("[data-settings]") as unknown as {
        karstboxBridge: {
          watchResources(mode: string, listener: (sample: unknown) => void): () => void;
        };
      }
    ).karstboxBridge.watchResources("tab", (sample) => samples.push(sample));
    Object.defineProperty(window, "resourceStop", { value: stop });
  });
  return async () =>
    (await frame.evaluate(() =>
      (window as unknown as { resourceSamples: unknown[] }).resourceSamples.at(-1),
    )) as WatchedSample | undefined;
}

/**
 * `read` from a runtime Worker, or undefined when the Worker ended or does not answer in 5 s (one
 * blocked in `Atomics.wait`).
 */
async function answering<T>(read: () => Promise<T>): Promise<T | undefined> {
  let cancel = () => {};
  try {
    return await Promise.race([
      read().catch(() => undefined),
      new Promise<undefined>((resolve) => {
        const timer = setTimeout(() => resolve(undefined), 5_000);
        cancel = () => clearTimeout(timer);
      }),
    ]);
  } finally {
    cancel();
  }
}

// The resource monitor: a `tab` subscription receives the authoring thread's measured memory, the
// service reads its process's measured sum, every guest runs its lateness probe while the tab is
// watched and none 5 s after, a blocked guest's lateness shows; a restart leaves no row of the old
// runtime generation, and a refused measurement is not retried.
it("samples resources for the editor: Authoring measured, guest memory and lateness, no old generation after a restart, one refused call", async () => {
  const harness = await openKarstbox();
  const page = harness.page;
  try {
    await page.goto(`${harness.origins.sandbox}/`);
    let latest = await watchResources(await running(page));
    const rowsOf = async () => (await latest())?.processes ?? [];
    const authoringMeasured = async () =>
      (await rowsOf()).find(
        (row) => row.label === "Authoring" && row.memoryBytes.value !== undefined,
      )?.key;
    // A measurement resolves after 60 s; one started before the thread did misses it.
    await expect
      .poll(authoringMeasured, { timeout: 130_000, interval: 1_000 })
      .toMatch(/^g1:p1\.t\d+$/u);
    stage("resources: authoring measured");

    // Guest memory: the service process's `rss` is its pid's last measured sum, its Workers' rows.
    const service = await runtimeProcessWorker(page.workers(), "service");
    const serviceRss = () =>
      service.evaluate(
        () =>
          (
            globalThis as unknown as { process: { memoryUsage(): { rss: number } } }
          ).process.memoryUsage().rss,
      );
    await expect
      .poll(
        async () => {
          const rows = (await rowsOf()).filter((row) => /^g1:p1(?:\.t\d+)?$/u.test(row.key));
          const measured = rows.filter((row) => row.memoryBytes.value !== undefined);
          // One measurement's rows: a sum over two measurements names no pushed figure.
          if (new Set(measured.map((row) => row.memoryBytes.at)).size !== 1) return "unmeasured";
          const sum = measured.reduce((total, row) => total + row.memoryBytes.value!, 0);
          return (await serviceRss()) === sum
            ? "equal"
            : `rss ${String(await serviceRss())}, sum ${String(sum)}`;
        },
        { timeout: 130_000, interval: 1_000 },
      )
      .toBe("equal");
    stage("resources: guest rss is the measured sum");

    const editorFrame = await running(page);
    // Lateness runs while `tab` is watched: every answering guest ticks its probe, and the service,
    // blocked 3.1 s (a 50 ms timer sees at least 3,050 ms), reports at least 3,000 ms.
    const answeringWorkers: RuntimeWorker[] = [];
    for (const worker of runtimeWorkers(page.workers()))
      if ((await answering(() => observeWork(worker).then(() => true))) === true)
        answeringWorkers.push(worker);
    const ticks = async () =>
      await Promise.all(
        answeringWorkers.map((worker) =>
          answering(
            async () =>
              (await workCounts(worker, "browser-node.lateness.tick"))[
                "browser-node.lateness.tick"
              ] ?? 0,
          ),
        ),
      );
    expect(answeringWorkers.length).toBeGreaterThanOrEqual(3);
    await expect
      .poll(async () => (await ticks()).every((count) => count !== undefined && count > 0), {
        timeout: 10_000,
      })
      .toBe(true);
    // Any sample after the block's start: the next report replaces this one 2 s later.
    const blocked = (await latest())!.at;
    await service.evaluate(() => {
      const start = performance.now();
      while (performance.now() - start < 3_100);
    });
    await expect
      .poll(
        async () =>
          (
            (await editorFrame.evaluate(
              () => (window as unknown as { resourceSamples: unknown[] }).resourceSamples,
            )) as WatchedSample[]
          ).some((sample) => {
            const late = sample.processes.find((row) => row.key === "g1:p1")?.late?.value;
            return sample.at > blocked && late !== undefined && !late.atLeast && late.ms >= 3_000;
          }),
        { timeout: 15_000 },
      )
      .toBe(true);
    expect((await rowsOf()).find((row) => row.key === "page")?.late).toEqual({
      missing: "not-reported",
    });
    stage("resources: lateness reported");

    // The tab closes: 5 s later no guest's probe ticks.
    await editorFrame.evaluate(() =>
      (window as unknown as { resourceStop(): void }).resourceStop(),
    );
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const after = await ticks();
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await ticks()).toEqual(after);
    expect(after.every((count) => count !== undefined)).toBe(true);
    stage("resources: no lateness timer after the tab closed");

    // An unexpected exit restarts the runtime: generation 2, and no row of generation 1.
    await crash(page);
    await startingWith(page, "The runtime stopped unexpectedly and was restarted.");
    latest = await watchResources(await running(page));
    await expect
      .poll(async () => (await rowsOf()).find((row) => row.label === "Service")?.key, {
        timeout: 60_000,
      })
      .toBe("g2:p1");
    // The measurement in flight at the restart is generation 1's and is dropped: up to two waits.
    await expect
      .poll(authoringMeasured, { timeout: 190_000, interval: 1_000 })
      .toMatch(/^g2:p1\.t\d+$/u);
    expect((await rowsOf()).filter((row) => row.key.startsWith("g1:"))).toEqual([]);
    stage("resources: restarted, generation 1 gone");

    // A browser that refuses the measurement: every row says why, and the page never asks again.
    await page.addInitScript(() => {
      if (window !== window.top) return;
      let calls = 0;
      Object.defineProperty(window, "measureCalls", { get: () => calls });
      Object.defineProperty(Performance.prototype, "measureUserAgentSpecificMemory", {
        configurable: true,
        value: () => {
          calls += 1;
          return Promise.reject(new DOMException("refused for the test", "SecurityError"));
        },
      });
    });
    await page.reload();
    latest = await watchResources(await running(page));
    await expect
      .poll(async () => (await rowsOf()).find((row) => row.label === "Service")?.memoryBytes, {
        timeout: 60_000,
      })
      .toEqual({ missing: "unavailable", detail: "SecurityError" });
    const refused = (await latest())!.at;
    // Two more tab samples (2 s apart) without a second call.
    await expect
      .poll(async () => (await latest())!.at, { timeout: 30_000 })
      .toBeGreaterThan(refused + 3_000);
    expect((await rowsOf()).every((row) => row.memoryBytes.missing === "unavailable")).toBe(true);
    expect(
      await page.evaluate(() => (window as unknown as { measureCalls: number }).measureCalls),
    ).toBe(1);
    stage("resources: refused once");
  } catch (error) {
    await failure(harness, "RESOURCE_MONITOR_FAILURE", error);
  } finally {
    await harness.close();
  }
}, 900_000);
