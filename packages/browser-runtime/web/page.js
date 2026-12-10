// A top-level document on the
// sandbox origin, loaded by `launch.js` from the page build the launcher document names. On a
// phone it first waits for the visitor's Continue. The support check runs next and imports nothing heavy; only when it passes does the page read its
// configuration (`config.json` of its own build) and load the supervisor and image.
// While no editor is served the page shows its own screens; while one is, the preview frame fills
// the page and the controls live in the editor, which reaches the page through the bridge.
//
// The first screens are static markup (`index.html`), so the first frame needs no module; this
// module draws the Karst mark into it and moves it (`karst-mark.js`, `@karst/catalog/karst-mark`). Once the
// configuration names the image, the page loads its view (`page-view/`, compiled into the image as
// `host/page-view.js` on the release library), which shows every lifecycle screen in place of the
// static one. The page keeps the document's data attributes and the preview frame. A view that
// cannot load or mount, or does not mount within `VIEW_DEADLINE_MS`, leaves the static screen
// showing KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID `page-view-unavailable` with Reload, and the running project still shows.
import { checkSupport, isPhone } from "./support.js";
import { createStatusDisplay, isProgressState } from "./status-display.js";
import { KARSTBOX_TELEMETRY_PREFERENCE_KEY } from "./browser-storage.js";
import { filesRetired, imageReloadDelay, unroutedFrameReload } from "./page-launch.js";
import { animateMark, createMarkClock } from "./karst-mark.js";
import { karstKeyLink, reloadOnPageKarstKeyLink, takePageKarstKey } from "./karst-key-link.js";

/**
 * A module or the configuration of this page's build did not load. During a rollout that is a
 * Worker version without this build answering 404 for a file `page.js` loads after it started.
 * Without `codes.js`, which may be the file missing, the refusal is written out here, as
 * `launch.js` writes it.
 */
class PageFileMissing extends Error {}
const PAGE_UNAVAILABLE = "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID";

/** Imports a module of this page's build (`load`), refusing with `PageFileMissing` when it did not load. */
const pageModule = (name, load) =>
  load().catch((error) => {
    throw new PageFileMissing(`${name} did not load`, { cause: error });
  });

/** The tab's sessionStorage, or undefined where it is refused; `imageReloadDelay` then grants nothing. */
function tabStorage() {
  try {
    return sessionStorage;
  } catch {
    return undefined;
  }
}

/** The screens the static markup shows: before the view, and in place of it. */
const STATIC_SCREENS = Object.freeze({
  checking: { title: "", message: "Checking the environment" },
  // Shown before the support check on a phone (`isPhone`); Continue runs the check anyway.
  phone: {
    title: "Karst needs a computer",
    message:
      "Karst runs your app, its build and the assistant inside this tab, which needs more memory than a phone browser gives one tab. Open this page on a desktop or laptop.",
  },
  unsupported: {
    title: "Can't run Karst",
    message: "A required browser feature is missing or blocked.",
  },
  // The plain message cannot name what went wrong, so the coded message goes under Details.
  unconfigured: { title: "Could not load", message: "Couldn't read the configuration." },
});

/**
 * How long the view may take to load and mount. On a first visit its release modules (about 0.9 MB)
 * share the connection with the runtime packs (about 45 MB), and the browser may queue them behind
 * pack requests: 60 s covers the whole pack download on a link of about 6 Mbit/s, so a slow first
 * visit is not refused, while a view that never mounts still ends in a coded screen instead of
 * `checking`.
 */
const VIEW_DEADLINE_MS = 60_000;

const UNSUPPORTED_MESSAGES = Object.freeze({
  "cross-origin-isolation":
    "This page isn't set up to run Karst. Open it directly in a current version of Chrome or Firefox.",
  "shared-array-buffer":
    "This browser is missing a feature Karst needs. Try a current version of Chrome or Firefox.",
  "service-worker":
    "This browser has a feature Karst needs turned off. Try a regular window in a current version of Chrome or Firefox.",
  "opfs-sync-access-handle":
    "Karst can't store files in this window. Try a regular window with site storage allowed.",
  "storage-quota": "Your browser storage is too full to start Karst. Free some space, then reload.",
});

const html = document.documentElement;
const staticScreen = document.getElementById("page-screen");
const details = document.getElementById("page-details");
const previewHost = document.getElementById("page-preview");
const reloadButton = document.querySelector('[data-page-action="reload"]');
const continueButton = document.querySelector('[data-page-action="continue"]');
const text = (id, value) => {
  const element = document.getElementById(id);
  element.textContent = value ?? "";
  element.hidden = value === undefined || value === "";
};
/**
 * The progress motion's keyframes: the spinner's, the light's and the dots', each by the view's name
 * (the catalog theme's) and the static screen's (`page.css`).
 */
const PROGRESS_KEYFRAMES = new Set([
  "spin",
  "page-spin",
  "tw-shimmer",
  "page-shimmer",
  "shimmer-dot",
  "page-dot",
]);
/**
 * Runs the spinner, the light and the dots under `root` from the document's time origin, so the
 * view continues the static screen's motion at the swap instead of restarting it.
 */
const alignProgressMotion = (root) => {
  for (const animation of root.getAnimations({ subtree: true }))
    if (animation instanceof CSSAnimation && PROGRESS_KEYFRAMES.has(animation.animationName))
      animation.startTime = 0;
};
let current = { screen: "checking" };
/** The view once it shows; `mounted` holds it from its mount until a lifecycle screen swaps it in. */
let view;
let mounted;
/** KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID `page-view-unavailable`, once the view could not load, mount or show a state. */
let viewFailure;
/** `codes.js`, loaded with the lifecycle. */
let codes;
/** The visitor's actions by name, once the lifecycle exists. */
let actions = {};
/**
 * The mark's motion, which the static screen's mark starts and the view's mark continues, and the
 * static mark's motion while it shows.
 */
const markClock = createMarkClock(performance.now(), true);
let staticMark;
const display = createStatusDisplay(render);

function render(state) {
  current = state;
  // The view shows the lifecycle's screens; until it mounts, the static screen keeps checking.
  const lifecycleScreen = STATIC_SCREENS[state.screen] === undefined;
  const shown =
    view === undefined && mounted === undefined && lifecycleScreen && state.screen !== "running"
      ? viewFailure === undefined
        ? { screen: "checking" }
        : { screen: "unconfigured", diagnostic: viewFailure }
      : state;
  html.dataset.pageScreen = shown.screen;
  if (shown.diagnostic?.code) html.dataset.pageCode = shown.diagnostic.code;
  else delete html.dataset.pageCode;
  if (shown.cause?.code) html.dataset.pageCause = shown.cause.code;
  else delete html.dataset.pageCause;
  previewHost.hidden = shown.screen !== "running";
  const swap = view === undefined && mounted !== undefined && lifecycleScreen;
  if (swap) view = mounted;
  if (view === undefined) return renderStatic(shown);
  try {
    view.update(state);
    if (swap) {
      staticMark?.stop();
      staticMark = undefined;
      staticScreen.replaceWith(view.element);
      alignProgressMotion(view.element);
    }
  } catch (error) {
    failView(error);
  }
}

/** The page's own screens in the static markup, and the preview frame while the project runs. */
function renderStatic(state) {
  staticScreen.hidden = state.screen === "running";
  const spec = STATIC_SCREENS[state.screen] ?? STATIC_SCREENS.checking;
  const progress = isProgressState(state);
  // The loader is an SVG element, which has no `hidden` property.
  document.getElementById("page-loader").toggleAttribute("hidden", !progress);
  // The mark breathes faster while the screen shows progress, and rests behind the project.
  if (state.screen === "running") {
    staticMark?.stop();
    staticMark = undefined;
  } else {
    staticMark ??= animateMark(document.getElementById("page-mark"), markClock, { busy: progress });
    staticMark.setBusy(progress);
  }
  text("page-title", spec.title);
  let message = spec.message;
  if (state.screen === "unsupported")
    message = UNSUPPORTED_MESSAGES[state.diagnostic?.repair?.params?.feature] ?? spec.message;
  const reason = state.diagnostic?.repair?.params?.reason;
  if (reason === "page-view-unavailable" || reason === "page-unavailable")
    message = "Couldn't load the page.";
  // `checking` shows its steps (`index.html`) in place of the message (`page.css`).
  text("page-message", message);
  const coded = state.screen === "unconfigured" ? state.diagnostic?.message : undefined;
  text("page-code", coded);
  details.hidden = !coded;
  reloadButton.hidden = state.screen !== "unconfigured";
  continueButton.hidden = state.screen !== "phone";
  alignProgressMotion(staticScreen);
}

/** Loads and mounts the view while the runtime loads; it shows from the next lifecycle screen. */
async function loadView(config, recommendedBrowser) {
  const loading = import(`${config.imageBase}${config.imageVersion}/host/page-view.js`).then(
    (module) =>
      module.mountPageView({
        state: { screen: "starting" },
        recommendedBrowser,
        act: (name, starter) => void actions[name]?.(starter),
        isProgress: isProgressState,
        markClock,
      }),
  );
  const late = new Error(`the page view did not mount within ${VIEW_DEADLINE_MS} ms`);
  let timer;
  try {
    mounted = await Promise.race([
      loading,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(late), VIEW_DEADLINE_MS);
      }),
    ]);
    if (STATIC_SCREENS[current.screen] === undefined) render(current);
  } catch (error) {
    // A view that mounts after the deadline is taken out again.
    if (error === late) loading.then((view) => view.dispose()).catch(() => undefined);
    failView(error);
  } finally {
    clearTimeout(timer);
  }
}

/** The view failed: from now on the static screen shows the refusal. */
function failView(error) {
  const failed = view ?? mounted;
  view = mounted = undefined;
  viewFailure = codes.pageViewRefusal(error);
  if (failed?.element.isConnected) failed.element.replaceWith(staticScreen);
  try {
    failed?.dispose();
  } catch {
    /* the static screen shows either way */
  }
  render(current);
}

// A Karst key link's key leaves the address first, before the phone's Continue or any module
// loads; only the first preview frame's address carries it on (`preview.mount`).
let linkedKarstKey = takePageKarstKey(location, history);
reloadOnPageKarstKeyLink(window);

// Reload works before the lifecycle exists (a configuration that could not load) and in place of the view.
reloadButton.addEventListener("click", () => location.reload());

display(current);
// A phone waits for Continue before anything else runs; the choice is not kept, so every visit asks.
if (isPhone(navigator)) {
  display({ screen: "phone" });
  await new Promise((resolve) => continueButton.addEventListener("click", resolve, { once: true }));
  display({ screen: "checking" });
}
const support = await checkSupport();
document.getElementById("page-browser-note").hidden = support.recommendedBrowser;
if (!support.ok) {
  display({ screen: "unsupported", diagnostic: support.diagnostic });
} else {
  await boot().catch((error) => {
    if (!(error instanceof PageFileMissing)) throw error;
    // The tab reloads after `imageReloadDelay`; once those are spent the static screen refuses.
    const delay = imageReloadDelay(tabStorage(), Date.now());
    if (delay !== undefined) {
      console.warn(`karst: ${error.message}; reloading in ${delay} ms`);
      setTimeout(() => location.reload(), delay);
      return;
    }
    display({
      screen: "unconfigured",
      diagnostic: {
        code: PAGE_UNAVAILABLE,
        message: `${PAGE_UNAVAILABLE}: browser runtime page-unavailable (${error.message}); reload the page`,
        repair: { params: { component: "karstbox-page", reason: "page-unavailable" } },
      },
    });
  });
}

/**
 * The `?starter=` the page was opened with, read once: it is dropped from the address so a reload
 * does not ask again, before the preview frame copies the address.
 */
function takeRequestedStarter() {
  const url = new URL(location.href);
  const requested = url.searchParams.get("starter") ?? undefined;
  if (requested !== undefined) {
    url.searchParams.delete("starter");
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  }
  return requested;
}

async function boot() {
  const requestedStarter = takeRequestedStarter();
  let lifecycleModule;
  [lifecycleModule, codes] = await Promise.all([
    pageModule("lifecycle.js", () => import("./lifecycle.js")),
    pageModule("codes.js", () => import("./codes.js")),
  ]);
  let config;
  try {
    // Of this page's build, so it names the image these modules were built with.
    const response = await fetch(new URL("config.json", import.meta.url));
    if (response.status === 404) throw new PageFileMissing("config.json answered 404");
    if (!response.ok) throw new Error(`page configuration HTTP ${response.status}`);
    config = lifecycleModule.parseKarstboxConfig(await response.json(), location.origin);
  } catch (error) {
    if (error instanceof PageFileMissing) throw error;
    // No lifecycle exists without a configuration, so the only action is to load the page again.
    display({ screen: "unconfigured", diagnostic: codes.diagnosticOf(error) });
    return;
  }
  void loadView(config, support.recommendedBrowser);
  const [
    supervisor,
    stores,
    folders,
    exporting,
    backups,
    { createPageBridge, createPageRouteSync },
    { forgetGuestCookies },
    { createResourceMonitor },
  ] = await Promise.all([
    pageModule("supervisor.js", () => import("./supervisor.js")).then(
      (module) => new module.RuntimeSupervisor(),
    ),
    pageModule("stores.js", () => import("./stores.js")),
    pageModule("host-folders.js", () => import("./host-folders.js")),
    pageModule("export-project.js", () => import("./export-project.js")),
    pageModule("project-backup.js", () => import("./project-backup.js")),
    pageModule("bridge.js", () => import("./bridge.js")),
    pageModule("preview.js", () => import("./preview.js")),
    pageModule("resources.js", () => import("./resources.js")),
  ]);

  let iframe;
  let loaded;
  const preview = {
    mount(route) {
      iframe = route.createIframe({ title: "Editor" });
      iframe.id = "host-page-preview";
      const src = routes.previewUrl(config.previewOrigin);
      iframe.src = linkedKarstKey === undefined ? src : karstKeyLink(src, linkedKarstKey);
      linkedKarstKey = undefined;
      const frame = iframe;
      let documentLoaded;
      loaded = new Promise((resolve) => {
        documentLoaded = resolve;
      });
      iframe.addEventListener("load", () => {
        if (unroutedFrameReload(frame.contentDocument, tabStorage(), Date.now())) location.reload();
        else {
          documentLoaded();
          bridge.documentLoaded();
        }
      });
      previewHost.replaceChildren(iframe);
    },
    loaded: () => loaded,
    home: () => routes.home(),
    unmount() {
      bridge.invalidate();
      iframe?.remove();
      iframe = undefined;
    },
  };
  let lifecycle;
  // Helm's footer and Resources tab: memory per guest and machine pressure while the project runs.
  const resources = createResourceMonitor({
    runtime: () => supervisor.runningGuests(),
    post: (sample) => bridge.post({ action: "resources", sample }),
  });
  const bridge = createPageBridge({
    window,
    previewOrigin: config.previewOrigin,
    frame: () => iframe?.contentWindow ?? undefined,
    onAction: (message, reply, client) => {
      if (message.action === "resources") resources.subscribe(message.subscribe);
      else if (!routes.onRoute(message))
        lifecycle.onEditorMessage(message, reply, client).catch(() => undefined);
    },
    // An editor's subscription ends with its binding (a reload, the frame's removal).
    onUnbound: () => resources.subscribe("off"),
    // A browser shows only this document's icon, so it shows the frame's; the last one stays.
    onFavicon: (href) => document.querySelector('link[rel="icon"]')?.setAttribute("href", href),
  });
  const routes = createPageRouteSync({ window, bridge });

  // Telemetry has no backend yet: the page keeps the visitor's opt-out and sends nothing.
  const TELEMETRY_KEY = KARSTBOX_TELEMETRY_PREFERENCE_KEY;
  let telemetryChoice;
  const telemetry = {
    enabled() {
      try {
        const stored = localStorage.getItem(TELEMETRY_KEY);
        if (stored === "on" || stored === "off") return stored === "on";
      } catch {
        /* storage refused: the in-memory choice stands */
      }
      return telemetryChoice ?? true;
    },
    set(enabled) {
      telemetryChoice = enabled;
      try {
        localStorage.setItem(TELEMETRY_KEY, enabled ? "on" : "off");
      } catch {
        /* kept in memory */
      }
    },
  };

  let zip;
  // A failed load is not kept: the next export or backup loads fflate again.
  const loadZip = () =>
    (zip ??= exporting.loadZip(config.imageVersion, config.imageBase).catch((error) => {
      zip = undefined;
      throw error;
    }));
  const exporter = {
    async archive(files) {
      return exporting.zipExport(files, (await loadZip()).zipSync);
    },
    offer(bytes) {
      exporting.offerDownload(bytes, exporting.exportArchiveName(config.projectName));
    },
  };

  lifecycle = new lifecycleModule.KarstboxLifecycle({
    config,
    supervisor,
    lock: lifecycleModule.createRuntimeLock(navigator.locks),
    channel: new BroadcastChannel(lifecycleModule.HANDOFF_CHANNEL),
    stores: {
      waitForRelease: () => stores.waitForStoreLocks({ locks: navigator.locks }),
      resetPending: () => stores.resetPending({ storage: navigator.storage }),
      reset: () =>
        stores
          .resetStores({
            storage: navigator.storage,
            indexedDB,
            locks: navigator.locks,
            caches,
            resetFolders: () => folders.resetHostFolders({ keep: folders.KARSTBOX_RESET_KEEP }),
          })
          // Reset deletes the jar's database, so the next route reads an empty jar.
          .finally(forgetGuestCookies),
      readProject: () => stores.readProjectRecord({ storage: navigator.storage }),
      writeProject: (record) => stores.writeProjectRecord({ storage: navigator.storage }, record),
    },
    replays: {
      // A scenario file is named by its bytes (`<name>-<hex>.json`), so the HTTP cache may answer it.
      async scenario(file) {
        const response = await fetch(new URL(file, location.origin));
        if (!response.ok) throw new Error(`${file} answered HTTP ${response.status}`);
        return response.json();
      },
    },
    requestedStarter,
    storage: navigator.storage,
    exporter,
    backup: {
      build: async ({ starter }) =>
        backups.buildProjectBackup({
          holdStores: () =>
            stores.holdProjectStores(
              { storage: navigator.storage, locks: navigator.locks },
              codes.backupFailure,
            ),
          indexedDB,
          backupFolders: () => folders.backupHostFolders(),
          zipSync: (await loadZip()).zipSync,
          context: {
            imageVersion: config.imageVersion,
            sourceCommit: config.sourceCommit,
            starter,
            now: () => new Date(),
          },
        }),
      offer: (name, bytes) => exporting.offerDownload(bytes, name),
    },
    preview,
    editor: { post: (message) => bridge.post(message) },
    telemetry,
    render: (state) => {
      resources.running(state.screen === "running");
      display(state);
    },
    reload: () => location.reload(),
    imageReload: () => {
      const delay = imageReloadDelay(tabStorage(), Date.now());
      if (delay === undefined) return false;
      console.warn(`karst: a file of the image did not answer; reloading in ${delay} ms`);
      setTimeout(() => location.reload(), delay);
      return true;
    },
    // A redeploy removed this page's build or its image: either one's file answers 404 past the cache.
    siteRetired: () =>
      filesRetired([
        new URL("config.json", import.meta.url),
        new URL(`${config.imageBase}${config.imageVersion}/boot.json`, location.href),
      ]),
    now: () => Date.now(),
  });

  actions = {
    "open-starter": (starter) => lifecycle.choose(starter),
    "use-here": () => lifecycle.useHere(),
    switch: () => lifecycle.answerSwitch("switch"),
    keep: () => lifecycle.answerSwitch("keep"),
    restart: () => lifecycle.restart(),
    backup: () => lifecycle.downloadBackup(),
    reload: () => location.reload(),
    "confirm-reset": () => lifecycle.reset(),
  };
  // Tests read the lifecycle state; only the local debug configuration can force an exit.
  window.karstPage = Object.freeze({
    state: () => lifecycle.state,
    ...(config.debug
      ? { crash: () => lifecycle.crashForTest(), output: () => lifecycle.outputForTest() }
      : {}),
  });
  await lifecycle.open();
}
