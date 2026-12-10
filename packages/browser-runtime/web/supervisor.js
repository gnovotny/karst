// The service process on the browser runtime. browser-node supplies the builtins and the
// filesystem host; the release's ES modules load natively from the image's lowered `browser/` tree.
//
// The page owns one browser-node filesystem (NodeVfs) per run:
//   /runtime          the image, read-only
//   /workspace        the image's `starter/` tree less `node_modules`, then the starter bundle the
//                     start names (its configuration included), writable in memory except
//                     `karst.config.json`
//   /home/karstbox  writable in memory
//   /home/karstbox/.pi, /workspace/.karst/outcomes, .../state/conversations,
//   .../state/library-extensions, /workspace/node_modules
//                     storage-backed folders (`folders.js`): OPFS, every write
//                     committed before it returns.
//                     `node_modules` serves the image's held packages (`node-modules.js`).
//   /tmp              browser-node's own memory mount
// Image bytes are shared by reference: browser-node's memory provider stores the views it is
// given and copies only on read and on write. `/.browser-runtime` holds boot (`boot.js`) and its
// settings. Every process and thread Worker runs on that one filesystem; `runtime.js` owns
// them, starts the service process and tears everything down.
//
// Synchronous `fs` from the Worker reaches that filesystem over shared memory (browser-node patch
// 0001), so this page must be cross-origin isolated. The browser runtime is karstbox's
// runtime.
import { IMAGE_WORKER_SCOPE } from "./image-files.js";
import { createModuleThread, publishImageToWorkers } from "./image-workers.js";
import {
  BrowserImageError,
  FZSTD_PATH,
  fetchRuntimeImage,
  runtimeImageBase,
  unavailableImageFile,
} from "./runtime-image.js";
import { BrowserRuntimeBootError } from "./runtime-boot-error.js";
import { KARSTBOX_HOME } from "./browser-storage.js";
import {
  BROWSER_HOST_ROOT,
  BROWSER_IMAGE_BASE,
  STARTER_BUNDLE_FILES,
  STARTER_BUNDLE_ROUTE,
  STARTER_NAME,
} from "./browser-layout.js";
import { StorageFolderError } from "./host-folders.js";
import { mountFolders, startFolders } from "./folders.js";
import { INSTALL_RECORD, lockLocations, nodeModulesProvider } from "./node-modules.js";
import { photoSearchAvailable } from "./photos.js";
import { createRuntime } from "./runtime.js";
import { createPreviewIframe, createPreview } from "./preview.js";
import { SIGNAL_NUMBERS, requestOverPort } from "./protocol.js";
import { exportOverLink, inspectOverLink } from "./control-client.js";
import { lastCodedStderrCode } from "./exit-diagnostic.js";
import { isExportName } from "./export-project.js";
import { sandboxNetworkPolicy } from "./sandbox-network.js";

const PORT = 3000;
const ENTRY = "/runtime/karst/dist/bin.js";
const LAYER_ROOT = "/.browser-runtime";
const BOOT = `${LAYER_ROOT}/boot.cjs`;
const PRELOAD = `${LAYER_ROOT}/measurement-preload.cjs`;
const OUTPUT_LIMIT = 64 * 1024;
/** The service process prints this last in its startup block (`karst start`). */
const READY_LINE = /^control: (\/[^\r\n]+)$/u;
/** The service process's coded refusal is its last stderr line, which can arrive just after its exit. */
const STDERR_DRAIN_MS = 1_000;
/** The discovery journeys' agent client (`start({ driver })`), a CommonJS program boot requires. */
const DRIVER = `${LAYER_ROOT}/agent-driver.cjs`;
/** Shutdown grace: the service process's SIGTERM handler may take this long before termination. */
const SHUTDOWN_GRACE_MS = 10_000;
/** The project's installed packages (`node-modules.js`), and the image's copy of the starter's. */
const NODE_MODULES = "/workspace/node_modules";
const STARTER_MODULES = "starter/node_modules/";
/** The service process's control channel (`projectIpcPaths` of /workspace). It is published once history is recovered. */
const CONTROL_ADDRESS = "/workspace/.karst/sockets/control.sock";
/** The replay file, in the workspace volume (project-service `replay-route.ts` `REPLAY_FILE_PATH`). */
const REPLAY_FILE = "/.karst/state/replay.json";
const encoder = new TextEncoder();

/**
 * `workspace` with the project's configuration read-only. The supervisor's own `put` lands the
 * file on `workspace`; a change through the filesystem refuses EROFS, because the next start writes
 * the file again and the change would vanish without a word.
 */
function configurationReadOnly(workspace, fsError) {
  const refuse = (ctx, path) => {
    if (
      path
        .split("/")
        .filter((part) => part !== "" && part !== ".")
        .join("/") === "karst.config.json"
    )
      throw fsError("EROFS", ctx);
  };
  return {
    ...workspace,
    async writeFile(ctx, path, data, mode) {
      refuse(ctx, path);
      return workspace.writeFile(ctx, path, data, mode);
    },
    async rm(ctx, path, opts) {
      refuse(ctx, path);
      return workspace.rm(ctx, path, opts);
    },
    async rename(ctx, from, to) {
      refuse(ctx, from);
      refuse(ctx, to);
      return workspace.rename(ctx, from, to);
    },
    async copyFile(ctx, from, to, opts) {
      refuse(ctx, to);
      return workspace.copyFile(ctx, from, to, opts);
    },
    async utimes(ctx, path, atimeMs, mtimeMs) {
      refuse(ctx, path);
      return workspace.utimes(ctx, path, atimeMs, mtimeMs);
    },
    async chmod(ctx, path, mode) {
      refuse(ctx, path);
      return workspace.chmod(ctx, path, mode);
    },
  };
}

/**
 * The bundle of starter `starter` that the server offers for this image (`starter-bundle/<starter>/`),
 * as `/workspace` paths and bytes: the starter's configuration, its manifest and lock when it
 * declares packages, the opening and the admitted history the service process seeds an empty
 * history with. A missing manifest, a bundle of another starter or image, a file set other than its
 * layout, or bytes other than its manifest's refuse the start.
 */
async function fetchStarterBundle(imageVersion, imageBase, starter) {
  const image = runtimeImageBase(imageVersion, imageBase);
  const refuse = (detail, cause) =>
    new BrowserRuntimeBootError(
      "starter-bundle-invalid",
      new Error(`starter bundle ${detail}`, { cause }),
    );
  if (typeof starter !== "string" || !STARTER_NAME.test(starter))
    throw refuse(`name ${JSON.stringify(starter)} is not a starter name`);
  const base = new URL(`${STARTER_BUNDLE_ROUTE}${starter}/`, image);
  const manifest = await fetch(new URL("bundle.json", base), { cache: "no-cache" });
  if (!manifest.ok) throw unavailableImageFile(refuse(`manifest: HTTP ${manifest.status}`));
  let bundle;
  try {
    bundle = await manifest.json();
  } catch (error) {
    throw refuse("manifest is not JSON", error);
  }
  if (bundle?.name !== starter) throw refuse(`${starter} is starter ${bundle?.name}'s`);
  if (bundle.imageVersion !== imageVersion) throw refuse(`is for image ${bundle.imageVersion}`);
  if (!Array.isArray(bundle.files)) throw refuse("manifest has no files");
  const listed = bundle.files.map((file) => file?.path);
  for (const path of BUNDLE_FILES.keys()) {
    if (!PACKAGE_FILES.includes(path) && !listed.includes(path))
      throw refuse(`manifest does not list ${path}`);
  }
  if (PACKAGE_FILES.filter((path) => listed.includes(path)).length === 1)
    throw refuse(`manifest lists one of ${PACKAGE_FILES.join(" and ")}`);
  return Promise.all(
    bundle.files.map(async ({ path, sha256 } = {}) => {
      const target = BUNDLE_FILES.get(path);
      if (target === undefined) throw refuse(`file ${path} is not a bundle file`);
      const response = await fetch(
        new URL(path.split("/").map(encodeURIComponent).join("/"), base),
        { cache: "no-cache" },
      );
      if (!response.ok) throw unavailableImageFile(refuse(`file ${path}: HTTP ${response.status}`));
      const bytes = new Uint8Array(await response.arrayBuffer());
      const digest = Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");
      if (digest !== sha256) throw refuse(`file ${path} differs from its manifest`);
      if (path !== "history.sqlite.zst") return [target, bytes];
      try {
        const { decompress } = await import(new URL(FZSTD_PATH, image).href);
        return [target, decompress(bytes)];
      } catch (error) {
        throw refuse(`file ${path} is not a zstd frame`, error);
      }
    }),
  );
}

/** A starter bundle's files by their `/workspace` paths (`STARTER_BUNDLE_FILES`). */
const PACKAGE_FILES = ["package.json", "package-lock.json"];
const BUNDLE_FILES = new Map(Object.entries(STARTER_BUNDLE_FILES));

/** Host assets stay outside the guest's /runtime mount. */
function runtimeFile(path) {
  return !path.startsWith("host/");
}

/** The browser-node build in the image. */
const BROWSER_NODE_ROOT = "host/browser-node/";
/** epoxy in the image (`src/relay-image.ts`), browser-node's `epoxyBase`: never its third-party CDN. */
const EPOXY_ROOT = "host/epoxy";
/** Set in the service process's environment when the runtime has a guest network relay (`src/runtime/network.ts`). */
const GUEST_NETWORK_ENV = "KARST_BROWSER_GUEST_NETWORK";
/** Set to `on` there when the site's photo route answered before the launch (`src/runtime/network.ts`). */
const PHOTO_SEARCH_ENV = "KARST_BROWSER_PHOTO_SEARCH";

/**
 * browser-node's guest network settings, or none without a relay: the HTTP relay's absolute URL as
 * `net.httpUrl`, the WISP relay URL as `net.wispUrl` and, with both, the hosts whose `fetch` takes
 * WISP as `net.wispHosts`. Unsupported configuration is refused with
 * KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `network-unsupported`.
 */
function guestNetwork(network) {
  let policy;
  try {
    policy = sandboxNetworkPolicy(network);
  } catch (error) {
    throw new BrowserRuntimeBootError("network-unsupported", error);
  }
  if (policy.mode === "none") return undefined;
  const { http, wisp } = policy;
  return {
    ...(http === undefined ? {} : { httpUrl: new URL(http, location.href).href }),
    ...(wisp === undefined ? {} : { wispUrl: wisp.url }),
    ...(wisp === undefined || wisp.hosts.length === 0 ? {} : { wispHosts: wisp.hosts }),
  };
}

/** The preview origin for `originMode`: this page's own (single) or another one (separate). */
function previewOriginOf(value, originMode) {
  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.origin !== value ||
      (originMode !== "single" && originMode !== "separate") ||
      (originMode === "single" ? url.origin !== location.origin : url.origin === location.origin) ||
      url.username ||
      url.password
    )
      throw new Error("origin");
    return url.origin;
  } catch {
    throw new BrowserImageError("boot-invalid");
  }
}

/** The image's readiness bound. */
function readinessTimeout(image) {
  const timeoutMs = image.boot.authority?.timeouts?.readinessMs;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 600_000)
    throw new BrowserImageError("boot-invalid");
  return timeoutMs;
}

function refusal(code, message, extra = {}) {
  return Object.freeze({
    ok: false,
    code,
    message: message.startsWith(code) ? message : `${code}: ${message}`,
    ...extra,
  });
}

/**
 * The start failure for a `preview-error`. A preview Service Worker script that did not load is an
 * image file that did not load (a rollout's 404), which a first start reloads for
 * (`imageFileUnavailable`).
 */
export function previewStartFailure(event) {
  const error = new BrowserRuntimeBootError("launch-failed", new Error(event.error));
  return event.workerScriptUnavailable === true ? unavailableImageFile(error) : error;
}

export class RuntimeSupervisor {
  #active;
  #teardownFailed = false;

  /**
   * Starts the service process and resolves once it is served: its `control:` readiness line arrived and the
   * preview route for its serving is registered with the preview origin's Service
   * Worker (`previewOrigin`, this page's own in `single` mode, another one in `separate` mode), as
   * required for preview Fetch ingress. Bounded by the image's readiness
   * timeout (`boot-timeout`); the service process's exit first rejects `process-exit` with its coded refusal.
   * `onPreviewRouted({ previewUrl, createIframe })` is called once, when that route is first
   * registered and while start is still pending, so a frame can load before the service is fully open.
   */
  async start({ onPreviewRouted, ...options }) {
    const state = await this.#launch(options);
    const previewUrl = new URL("/", state.previewOrigin).href;
    const createIframe = (iframeOptions) => createPreviewIframe(previewUrl, iframeOptions);
    let settled = false;
    state.previewReady.then(
      () => {
        if (settled || state.closing !== undefined || onPreviewRouted === undefined) return;
        state.times.previewRouted = performance.now();
        try {
          onPreviewRouted(Object.freeze({ previewUrl, createIframe }));
        } catch {
          /* the caller owns its frame's failures */
        }
      },
      () => {},
    );
    try {
      const controlPath = await this.#served(state);
      // A stop() (or the service process's exit) that began while the service process became served wins: start never reports ready
      // for a runtime that is being torn down.
      if (state.closing !== undefined) {
        throw new BrowserRuntimeBootError(
          "launch-failed",
          new Error("the runtime was stopped while starting"),
        );
      }
      state.times.previewExposed = performance.now();
      const result = Object.freeze({
        processId: state.pid,
        controlPath,
        previewUrl,
        imageVersion: state.imageVersion,
        timings: Object.freeze({ ...state.times }),
        createIframe,
        exited: state.exit,
      });
      state.report({ type: "ready", processId: state.pid, controlPath, previewUrl });
      return result;
    } catch (error) {
      await this.#close(state);
      throw error;
    } finally {
      settled = true;
    }
  }

  /** The service process's readiness line, then the preview route, within the readiness bound. */
  async #served(state) {
    let timer;
    const bound = new Promise((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new BrowserRuntimeBootError("boot-timeout", {
              stdout: state.stdout,
              stderr: state.stderr,
            }),
          ),
        state.readinessMs,
      );
    });
    const ended = state.exit.then((exit) => {
      throw new BrowserRuntimeBootError("process-exit", exit);
    });
    ended.catch(() => {});
    try {
      const controlPath = await Promise.race([state.ready, ended, bound]);
      state.times.controlReady = performance.now();
      await Promise.race([state.previewReady, ended, bound]);
      return controlPath;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The page imports browser-node from the image over HTTP. The service process's Worker starts from the same file
   * under the image Service Worker's scope, so its module loads are answered from the image.
   * Returns the run state once the service process is launched (export needs no more).
   */
  async #launch({
    starter,
    imageVersion,
    previewOrigin,
    originMode = "single",
    imageBase = BROWSER_IMAGE_BASE,
    measurement = false,
    measure = [],
    boundaryMode,
    driver,
    network,
    photoSearch = false,
    workspaceFiles,
    replay,
    onEvent = () => {},
  }) {
    // With a relay, guest Node networking and subscription hosts' `fetch` go over it; everything
    // else uses the page's `fetch` (`[HUMAN]` 2026-10-04, second ruling).
    const net = guestNetwork(network);
    if (this.#active || this.#teardownFailed) {
      throw new BrowserRuntimeBootError(
        "launch-failed",
        new Error("previous runtime has not been closed"),
      );
    }
    // The service process advertises this origin and the preview route registers with it, for start and export alike.
    const origin = previewOriginOf(previewOrigin, originMode);
    if (!globalThis.crossOriginIsolated) throw new BrowserRuntimeBootError("isolation-unavailable");
    if (driver !== undefined && (typeof driver !== "string" || driver.length === 0)) {
      throw new BrowserRuntimeBootError("launch-failed", new Error("agent driver is invalid"));
    }
    const report = (event) => {
      try {
        onEvent(event);
      } catch {
        /* observer only */
      }
    };
    const times = { started: performance.now() };
    const state = {
      stdout: "",
      stderr: "",
      report,
      times,
      driver: driver !== undefined,
      previewOrigin: origin,
    };
    // Settles once the service process published its control channel.
    state.control = new Promise((resolve) => {
      state.controlPublished = resolve;
    });
    // The service process's readiness line, and the preview route's registration (`preview-ready`/`preview-error`).
    state.ready = new Promise((resolve) => {
      state.readyLine = resolve;
    });
    state.previewReady = new Promise((resolve, reject) => {
      state.previewSettled = { resolve, reject };
    });
    state.previewReady.catch(() => {});
    // Teardown waits until start either owns a runtime or gave up before making one, so a stop()
    // during start never resolves while start can still create a Worker or publish the image.
    let prepared;
    state.prepared = new Promise((resolve) => {
      prepared = resolve;
    });
    this.#active = state;
    const unlessStopped = () => {
      if (state.closing !== undefined) {
        throw new BrowserRuntimeBootError(
          "launch-failed",
          new Error("the runtime was stopped while starting"),
        );
      }
    };
    try {
      const moduleBase = `${IMAGE_WORKER_SCOPE}${imageVersion}/`;
      // Asked beside the image load, which a slow route does not hold up; it never rejects.
      const photoCheck = photoSearch ? photoSearchAvailable() : false;
      const [
        { NodeGuest, NodeVfs, createMemoryProvider, fsError, createProcessHost },
        image,
        boot,
        preload,
        starterFiles,
      ] = await Promise.all([
        import(
          new URL(`${BROWSER_NODE_ROOT}index.js`, runtimeImageBase(imageVersion, imageBase)).href
        ).catch((error) => {
          throw unavailableImageFile(new BrowserRuntimeBootError("launch-failed", error));
        }),
        fetchRuntimeImage(imageVersion, imageBase),
        fetchBytes(new URL("./boot.js", import.meta.url)),
        measurement
          ? fetchBytes(`${BROWSER_HOST_ROOT}/installed-measurement-preload.cjs`)
          : undefined,
        fetchStarterBundle(imageVersion, imageBase, starter),
      ]);
      unlessStopped();
      times.imageLoaded = performance.now();
      report({ type: "stage", stage: "image-loaded", at: times.imageLoaded });
      if (!image.files.has("browser/lowered.json") || !image.files.has("karst/dist/bin.js")) {
        throw new BrowserImageError("boot-invalid");
      }
      state.readinessMs = readinessTimeout(image);
      state.imageVersion = image.version;
      const vfs = new NodeVfs();
      // Also serves this filesystem's files to the Workers by URL.
      state.imageDelivery = await publishImageToWorkers(image, imageBase, vfs, () =>
        report({ type: "image-retired", at: performance.now() }),
      );
      unlessStopped();
      // Refused (StorageFolderError) while another runtime of this origin holds a folder.
      state.folders = await startFolders({
        fsError,
        onDiagnostic: (diagnostic) =>
          report({ type: "diagnostic", diagnostic, at: performance.now() }),
      });
      unlessStopped();

      const memory = (root, opts, mounted = (provider) => provider) => {
        let provider;
        vfs.mount(
          root,
          (mount) =>
            mounted(
              (provider = createMemoryProvider({
                name: root,
                prefix: mount.prefix,
                events: mount.events,
              })),
            ),
          opts,
        );
        return provider;
      };
      const runtime = memory("/runtime", { readOnly: true });
      const workspace = memory("/workspace", undefined, (provider) =>
        configurationReadOnly(provider, fsError),
      );
      const home = memory(KARSTBOX_HOME);
      // The image's installed starter packages, served where they are held.
      const imageModules = createMemoryProvider({ name: "image:/workspace/node_modules" });
      const starterLock = image.files.get("starter/package-lock.json");
      if (starterLock === undefined) throw new BrowserImageError("boot-invalid");
      mountFolders(
        vfs,
        state.folders,
        [
          ["/workspace", workspace],
          [KARSTBOX_HOME, home],
        ],
        {
          [NODE_MODULES]: (folder) => (mount) => {
            const own = folder(mount);
            return nodeModulesProvider({
              image: imageModules,
              folder: own,
              packs: own.packs,
              imageLocations: lockLocations(starterLock),
              imageVersion: image.version,
              fsError,
              ...mount,
            });
          },
        },
      );
      const layer = memory(LAYER_ROOT, { readOnly: true });
      // The late packs' starter files land in the image's layer (project-service
      // `browser-late-image.ts` `BROWSER_LATE_STARTER`), never in the project's folder.
      vfs.mount(`${LAYER_ROOT}/late-starter/node_modules`, () => imageModules);
      runtime.put("/boot.json", image.bootBytes);
      for (const [path, bytes] of image.files) {
        if (runtimeFile(path)) runtime.put(`/${path}`, bytes);
        if (path.startsWith(STARTER_MODULES))
          imageModules.put(`/${path.slice(STARTER_MODULES.length)}`, bytes);
        else if (path.startsWith("starter/"))
          workspace.put(`/${path.slice("starter/".length)}`, bytes);
      }
      for (const [path, bytes] of starterFiles) workspace.put(path, bytes);
      // Harness journeys only: project files written over the image's starter before the service process starts,
      // such as a configuration that changes an admission setting. This and the starter bundle are where a
      // karstbox project's configuration comes from.
      for (const [path, text] of Object.entries(workspaceFiles ?? {})) {
        if (!image.files.has(`starter/${path}`) || path.startsWith("node_modules/"))
          throw new BrowserRuntimeBootError(
            "launch-failed",
            new Error(`workspace override ${path} names no starter file`),
          );
        workspace.put(`/${path}`, encoder.encode(text));
      }
      // The project's replay file (`.karst/state/replay.json`): `/workspace` is memory and every start
      // rebuilds it, so a start that replays writes it here, before the service process reads it.
      if (replay !== undefined)
        workspace.put(REPLAY_FILE, encoder.encode(`${JSON.stringify(replay)}\n`));
      layer.put("/boot.cjs", boot);
      layer.put(
        "/boot.json",
        encoder.encode(
          JSON.stringify({
            moduleBase,
            imageVersion: image.version,
            fetchClasses: new URL("./fetch-classes.js", import.meta.url).href,
            runtimeFetch: new URL("./fetch.js", import.meta.url).href,
            runtimeProtocol: new URL("./protocol.js", import.meta.url).href,
            ...(preload === undefined ? {} : { rootPreload: PRELOAD }),
          }),
        ),
      );
      if (preload !== undefined) layer.put("/measurement-preload.cjs", preload);
      if (driver !== undefined) layer.put(DRIVER.slice(LAYER_ROOT.length), encoder.encode(driver));
      times.imageMounted = performance.now();
      report({ type: "stage", stage: "image-mounted", at: times.imageMounted });

      const workerUrl = new URL(`${moduleBase}${BROWSER_NODE_ROOT}node.js`, location.href).href;
      // Loaded by browser-node on the page at the first relay connection, not before.
      const epoxyBase = new URL(EPOXY_ROOT, runtimeImageBase(imageVersion, imageBase)).href;
      const { fsBase } = state.imageDelivery;
      state.runtime = createRuntime({
        createProcessHost,
        // Returned before it is ready, so the runtime can terminate a Worker that never starts. Each
        // is a module thread: the image Service Worker relays its module requests to it.
        createNodeGuest: (cwd, tag) =>
          createModuleThread(
            fsBase,
            (moduleRoute) =>
              new NodeGuest(workerUrl, cwd, {
                urlTag: tag,
                sharedSync: true,
                keepalive: true,
                vfs,
                isTTY: false,
                moduleRoute,
                // Each process's resolver keeps what it learned under `node_modules` for the next.
                loadSet: {
                  root: NODE_MODULES,
                  record: NODE_MODULES + INSTALL_RECORD,
                  image: image.version,
                },
                epoxyBase,
                ...(net === undefined ? {} : { net }),
              }),
          ),
        relay: net !== undefined,
        bootPath: BOOT,
        vfs,
        closeStores: () => state.folders.close(),
        onEvent: (event) => {
          // The preview route follows the service process's serving.
          state.preview?.observe(event);
          if (event.type === "channel-listen" && event.address === CONTROL_ADDRESS)
            state.controlPublished();
          report({ ...event, at: performance.now() });
        },
      });
      const browserRuntime = state.runtime;
      state.preview = createPreview({
        connectHttp: (host, port) => browserRuntime.connectHttp(host, port),
        imageVersion,
        imageBase,
        origin,
        onEvent: (event) => {
          if (event.type === "preview-ready") state.previewSettled.resolve();
          else if (event.type === "preview-error")
            state.previewSettled.reject(previewStartFailure(event));
          report({ ...event, at: performance.now() });
        },
      });
      prepared();
      const photos = await photoCheck;
      unlessStopped();
      state.env = {
        KARST_RUNTIME_PROFILE: "browser-runtime",
        KARST_RUNTIME_BOOT_CONFIG: "/runtime/boot.json",
        KARST_RUNTIME_IMAGE_VERSION: imageVersion,
        KARST_BROWSER_PREVIEW_ORIGIN: origin,
        KARST_BROWSER_PAGE_ORIGIN: location.origin,
        // The service process's `HostNetworkFacts.nodeEgress` (`platform.ts`): true with any relay, HTTP or WISP.
        ...(net === undefined ? {} : { [GUEST_NETWORK_ENV]: "relay" }),
        ...(photos ? { [PHOTO_SEARCH_ENV]: "on" } : {}),
        // Harness journeys only (`boundaryMode`): unset, the service process runs `worker`.
        ...(boundaryMode === undefined ? {} : { KARST_BOUNDARY_MODE: boundaryMode }),
        // Harness journeys only (`measure`): the measurement preload's work sink.
        ...(measurement && measure.length > 0 ? { KARST_WORK_MEASURE: measure.join(",") } : {}),
        HOME: KARSTBOX_HOME,
        TMPDIR: "/tmp",
      };
      const service = await state.runtime.launchRoot({
        argv: ["node", ENTRY, "start", "--port", String(PORT)],
        env: state.env,
        cwd: "/workspace",
      });
      unlessStopped();
      state.pid = service.pid;
      times.processSpawned = performance.now();
      report({ type: "stage", stage: "process-spawned", at: times.processSpawned });
      // The boot packs are loaded by now, so this download competes with none of them.
      state.prefetch = prefetchAgentPack(image, imageVersion, imageBase);

      let line = "";
      const pump = async (stream, key) => {
        const decoder = new TextDecoder();
        for await (const bytes of stream) {
          const text = decoder.decode(bytes, { stream: true });
          state[key] = (state[key] + text).slice(-OUTPUT_LIMIT);
          report({ type: key, text, at: performance.now() });
          if (key !== "stdout") continue;
          line += text;
          for (let end = line.indexOf("\n"); end >= 0; end = line.indexOf("\n")) {
            const match = READY_LINE.exec(line.slice(0, end).replace(/\r$/u, ""));
            line = line.slice(end + 1);
            if (match) state.readyLine(match[1]);
          }
          if (line.length > OUTPUT_LIMIT) line = line.slice(-OUTPUT_LIMIT);
        }
      };
      state.stdoutPump = pump(service.stdout, "stdout").catch(() => {});
      state.stderrPump = pump(service.stderr, "stderr").catch(() => {});
      state.exit = service.exited.then(async (exit) => {
        if (exit.error !== undefined) {
          const error = `${exit.error.code}: ${exit.error.message}`;
          report({ type: "exit", error });
          throw new BrowserRuntimeBootError("launch-failed", new Error(error));
        }
        let drained;
        await Promise.race([
          state.stderrPump,
          new Promise((resolve) => {
            drained = setTimeout(resolve, STDERR_DRAIN_MS);
          }),
        ]);
        clearTimeout(drained);
        const exitCode =
          exit.code ?? (exit.signal === null ? undefined : 128 + SIGNAL_NUMBERS[exit.signal]);
        const code = lastCodedStderrCode(state.stderr);
        const result = {
          exitCode,
          signal: exit.signal,
          reason: exit.signal === null ? "exited" : "signaled",
          ...(code === undefined ? {} : { code }),
        };
        report({ type: "exit", ...result });
        return result;
      });
      // The service process's exit ends the runtime and image delivery.
      const close = () =>
        this.#close(state).catch((error) => {
          report({ type: "teardown-failed", error: String(error?.stack ?? error) });
        });
      state.exit.then(close, close);
      return state;
    } catch (error) {
      prepared();
      await this.#close(state).catch(() => {});
      if (
        error instanceof BrowserImageError ||
        error instanceof BrowserRuntimeBootError ||
        error instanceof StorageFolderError
      )
        throw error;
      throw new BrowserRuntimeBootError("launch-failed", error);
    }
  }

  /**
   * Sends `request` to the service process's serving over a page request pair, as the preview forwarder
   * does: the gateway records the page (`preview`) as its peer. Rejects `ECONNREFUSED` while
   * nothing serves the port.
   */
  async request(request, { signal } = {}) {
    const runtime = this.#active?.runtime;
    if (runtime === undefined)
      throw new BrowserRuntimeBootError("launch-failed", new Error("no runtime is running"));
    return await requestOverPort(runtime.connectHttp("127.0.0.1", PORT), request, { signal });
  }

  /**
   * Teardown through the runtime: SIGTERM, then up to the grace period for the service process's own shutdown
   * (it releases the history lock and closes its servers), then every Worker is terminated, the
   * registries clear, the filesystem is disposed and no `karst/` Web Lock remains. Callers await
   * this before starting a successor.
   */
  async stop() {
    if (this.#active) await this.#close(this.#active);
  }

  /**
   * A failed teardown poisons this supervisor (`teardownFailed`): a Worker or lock
   * of the old runtime may survive, so no successor starts in this document.
   */
  #close(state) {
    state.closing ??= (async () => {
      await state.prepared;
      try {
        await state.runtime?.stop(SHUTDOWN_GRACE_MS);
      } finally {
        // Closed by the runtime's stop; here too when start ended before the runtime existed.
        const folders = state.folders?.close();
        // The route goes with the runtime, even if a serving's withdrawal was missed.
        state.preview?.close();
        state.prefetch?.terminate();
        state.imageDelivery?.release();
        try {
          await folders;
        } finally {
          if (this.#active === state) this.#active = undefined;
        }
      }
    })().catch((error) => {
      this.#teardownFailed = true;
      throw new BrowserRuntimeBootError("teardown-failed", error);
    });
    return state.closing;
  }

  /** True after a failed teardown; `start` and export then refuse (KST_BROWSER_RUNTIME_SUPERVISOR_FAILED). */
  get teardownFailed() {
    return this.#teardownFailed;
  }

  /**
   * Forced termination of the running service process (SIGKILL). Its exit takes the ordinary path: the runtime
   * is torn down and `exit` reported. karstbox's local debug configuration uses it.
   */
  async kill() {
    const state = this.#active;
    if (
      state?.pid === undefined ||
      state.closing !== undefined ||
      !state.runtime.signal(state.pid, "SIGKILL")
    ) {
      throw new BrowserRuntimeBootError(
        "launch-failed",
        new Error("no running service process to kill"),
      );
    }
  }

  /**
   * Launches the `driver` given to `start()` beside the service process, with the service process's environment and `/workspace` as
   * its directory; boot requires it as a CommonJS program. Discovery journeys author through it;
   * the caller owns its stdio protocol. The process ends with the runtime.
   */
  async spawnDriver() {
    const state = this.#active;
    if (state?.pid === undefined || state.closing !== undefined || !state.driver) {
      throw new BrowserRuntimeBootError(
        "launch-failed",
        new Error("no running runtime with an agent driver"),
      );
    }
    return await state.runtime.launch({
      argv: ["node", DRIVER],
      env: state.env,
      cwd: "/workspace",
    });
  }

  /**
   * `inspect` over the service process's control channel, as `karst inspect` asks it: `{ ok: true, service:
   * "running", status }` with the service process's control status, `{ ok: true, service: "starting" }` while the service process's
   * service has not started yet, or a coded `{ ok: false, code, message }`. Waits only for the service process to
   * publish its channel (history recovered) or to exit.
   */
  async inspect() {
    const state = this.#active;
    if (state?.exit === undefined || state.closing !== undefined) {
      throw new BrowserRuntimeBootError("launch-failed", new Error("no runtime is running"));
    }
    const link = await this.#control(state);
    if (!link.ok) return link;
    return inspectOverLink(link.link);
  }

  /**
   * Download app: `karst eject --native` of the project's accepted history, streamed by the running
   * service process over its control channel, as `{ ok: true, files: Map<path, bytes> }` or a coded
   * `{ ok: false, code, message }`, never an incomplete tree. Without a running service process it
   * refuses: the page backs a stopped project up from storage instead (`project-backup.js`).
   */
  async exportProject({ name = "karstbox", database, runtimeUrl }) {
    if (
      !isExportName(name) ||
      (database !== undefined && database !== "sqlite" && database !== "postgres") ||
      (runtimeUrl !== undefined && typeof runtimeUrl !== "string")
    ) {
      throw new BrowserRuntimeBootError("launch-failed", new Error("export request is invalid"));
    }
    const running = this.#active;
    if (this.#teardownFailed || running?.exit === undefined || running.closing !== undefined)
      return refusal(
        "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
        "browser runtime supervisor launch-failed (the project is not running)",
      );
    const link = await this.#control(running);
    return link.ok ? exportOverLink(link.link, { name, database, runtimeUrl }) : link;
  }

  /** A page connection to the service process's control channel once published, or the service process's coded exit before that. */
  async #control(state) {
    const exited = state.exit.then(
      () => false,
      () => false,
    );
    if (!(await Promise.race([state.control.then(() => true), exited]))) {
      // The service process ended before it recovered history: its own coded refusal, when it printed one.
      const code = lastCodedStderrCode(state.stderr);
      return refusal(
        code ?? "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
        code === undefined
          ? "browser runtime supervisor process-exit (the service process ended before it recovered history)"
          : (state.stderr.split("\n").findLast((line) => line.includes(code)) ?? code),
      );
    }
    // Published once, the channel closes while the live service restarts in itself: `no-channel`.
    try {
      return { ok: true, link: state.runtime.connectChannel(CONTROL_ADDRESS) };
    } catch (error) {
      return refusal(
        "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
        `browser runtime supervisor launch-failed (${error?.message ?? error})`,
        { reason: "no-channel" },
      );
    }
  }

  get output() {
    return { stdout: this.#active?.stdout ?? "", stderr: this.#active?.stderr ?? "" };
  }

  /**
   * The running runtime's generation, live guests (`runtime.js` `guests()`), lateness reports and
   * the two calls the page's resource monitor makes on its guests; undefined while no runtime runs
   * or one is closing.
   */
  runningGuests() {
    const state = this.#active;
    const runtime = state?.closing === undefined ? state?.runtime : undefined;
    return runtime === undefined
      ? undefined
      : {
          generation: runtime.generation,
          guests: runtime.guests(),
          lateness: runtime.lateness(),
          setLateness: runtime.setLateness,
          pushMemory: runtime.pushMemory,
        };
  }
}

/**
 * Puts the `agent` pack in the HTTP cache before Helm's first request installs it, from a Worker of
 * its own (`agent-pack-prefetch.js`), so the body's delivery stays off this page's main thread. The
 * URL is the one the image Service Worker's `read` fetches (`image-service-worker.js`), so that
 * read is answered from the cache; a pack already there is not read. Returns the Worker, terminated
 * once its read ended; undefined when there is nothing to prefetch or no Worker started. A failure
 * only loses the saving: the install fetches the pack itself.
 */
function prefetchAgentPack(image, imageVersion, imageBase) {
  const pack = image.boot.packs.find((entry) => entry.late === "agent");
  if (pack === undefined) return undefined;
  try {
    const worker = new Worker(new URL("./agent-pack-prefetch.js", import.meta.url), {
      type: "module",
      name: "karst-agent-pack",
    });
    const end = () => worker.terminate();
    worker.onmessage = end;
    worker.onerror = end;
    worker.postMessage(new URL(pack.path, runtimeImageBase(imageVersion, imageBase)).href);
    return worker;
  } catch {
    return undefined;
  }
}

async function fetchBytes(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${String(url)} HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}
