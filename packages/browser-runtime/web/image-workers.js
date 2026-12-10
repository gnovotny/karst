import { BUILTIN_SHIMS, FS_ROUTE, IMAGE_RETIRED, IMAGE_WORKER_SCOPE } from "./image-files.js";
import { BrowserRuntimeBootError } from "./runtime-boot-error.js";
import { runtimeImageBase } from "./runtime-image.js";

/** A read of an absent path, or of a directory: 404, as a URL that names no file. */
const MISSING = new Set(["ENOENT", "ENOTDIR", "EISDIR"]);

/**
 * This page's guest Workers that serve their
 * own modules, by thread key (`THREAD_KEY` in image-files.js). The image Service Worker relays a
 * request for `<fsBase><thread>/<kind><path>` here as `module-read`.
 */
const moduleThreads = new Map();

/** The image each published `fsBase` serves, by `fsBase`: its Workers import that image's builtin shims. */
const routeImages = new Map();

/**
 * Creates a NodeGuest with a new thread key: `create(moduleRoute)` passes `moduleRoute` (`{ thread,
 * moduleBase, builtinBase }`, `moduleBase` the absolute `fsBase`, `builtinBase` the absolute URL of
 * the shim directory of the image `fsBase` was published for) to the NodeGuest constructor. The key
 * names the Worker until it ends (`NodeGuest.ended`).
 */
export function createModuleThread(fsBase, create) {
  const imageVersion = routeImages.get(fsBase);
  if (imageVersion === undefined)
    throw new BrowserRuntimeBootError(
      "launch-failed",
      new Error(`${fsBase} is not a published filesystem route`),
    );
  const thread = `~${Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  const worker = create({
    thread,
    moduleBase: new URL(fsBase, location.href).href,
    builtinBase: new URL(`${IMAGE_WORKER_SCOPE}${imageVersion}/${BUILTIN_SHIMS}`, location.href)
      .href,
  });
  moduleThreads.set(thread, worker);
  void worker.ended.then(() => {
    if (moduleThreads.get(thread) === worker) moduleThreads.delete(thread);
  });
  return worker;
}

/** The answer to the Service Worker's `module-read`: the thread's module, 404 for no such thread, else its coded error. */
async function readModule({ thread, kind, path, query }) {
  const worker = moduleThreads.get(thread);
  if (worker === undefined) return { answer: { missing: true } };
  try {
    const { status, contentType, body } = await worker.lowerModule({ thread, kind, path, query });
    return { answer: { status, contentType, bytes: body }, transfer: [body.buffer] };
  } catch (error) {
    return {
      answer: { error: `${error?.code ?? "error"}: ${error?.message ?? error}`, code: error?.code },
    };
  }
}

/**
 * The image Service Worker, registered at `IMAGE_WORKER_SCOPE` and active. Workers whose script is
 * under that scope are controlled by it.
 */
async function activeImageService(imageVersion, imageBase) {
  const container = globalThis.navigator?.serviceWorker;
  if (container === undefined) throw new BrowserRuntimeBootError("image-service-unavailable");
  const script = new URL("host/image-service-worker.js", runtimeImageBase(imageVersion, imageBase));
  script.searchParams.set("base", new URL(imageBase, location.href).pathname);
  const registration = await container.register(script.href, {
    scope: IMAGE_WORKER_SCOPE,
    type: "module",
  });
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (worker === null) throw new BrowserRuntimeBootError("image-service-unavailable");
  if (worker.state !== "activated")
    await new Promise((resolve, reject) => {
      worker.addEventListener("statechange", () => {
        if (worker.state === "activated") resolve();
        else if (worker.state === "redundant")
          reject(new BrowserRuntimeBootError("image-service-unavailable"));
      });
    });
  return { container, worker };
}

/**
 * Answers the Service Worker's `fs-read` from `files` and its `module-read` from this page's module
 * threads until the returned function stops it. Asked per request by the Service Worker, which keeps
 * nothing of this page between requests: the browser may stop it while idle.
 */
function serveFsRoute(container, files) {
  const readFile = async ({ data, ports: [reply] }) => {
    if (reply === undefined) return;
    if (data?.type === "module-read") {
      const { answer, transfer } = await readModule(data);
      reply.postMessage(answer, transfer ?? []);
      reply.close();
      return;
    }
    if (data?.type !== "fs-read") return;
    try {
      // `NodeVfs.readFile` answers a copy this page owns, so the reply may transfer it.
      const bytes = await files.readFile(data.path);
      reply.postMessage({ bytes }, [bytes.buffer]);
    } catch (error) {
      reply.postMessage(
        MISSING.has(error?.code)
          ? { missing: true }
          : { error: `${error?.code ?? "error"}: ${error?.message ?? error}` },
      );
    }
    reply.close();
  };
  container.addEventListener("message", readFile);
  container.startMessages();
  return () => {
    container.removeEventListener("message", readFile);
    files = undefined;
  };
}

const fsBaseOf = (clientId) => `${FS_ROUTE}${encodeURIComponent(clientId)}/`;

/**
 * Workers the guest creates load image files from the image Service Worker. It serves
 * ready boot bytes through a page-owned MessagePort while cache writes finish. It must be
 * active before the service process starts.
 *
 * It also serves `files` (the run's `NodeVfs`) at
 * `fsBase` (`FS_ROUTE<this page>/`) followed by the absolute path, reading the current bytes
 * through the filesystem for each request. It answers module requests of this page's module threads
 * (`createModuleThread`) the same way, asking the thread's Worker. `onRetired()` runs when the
 * Service Worker reports that the site no longer serves this image (`IMAGE_RETIRED`). `release()`
 * ends all four.
 */
export async function publishImageToWorkers(image, imageBase, files, onRetired = () => undefined) {
  const { container, worker } = await activeImageService(image.version, imageBase);
  const version = image.version;
  const retired = ({ data }) => {
    if (data?.type === IMAGE_RETIRED && data.version === version) onRetired();
  };
  container.addEventListener("message", retired);
  const channel = new MessageChannel();
  const ready = new Promise((resolve) => {
    channel.port1.onmessage = ({ data }) => {
      if (data.type === "ready") {
        resolve(data.clientId);
        return;
      }
      const view = image.files.get(data.path);
      // The only structured-clone boundary sends this file's owned bytes, never its backing pack.
      const bytes = view === undefined ? undefined : new Uint8Array(view);
      channel.port1.postMessage({ id: data.id, bytes }, bytes === undefined ? [] : [bytes.buffer]);
    };
  });
  worker.postMessage({ type: "image-ready", version: image.version }, [channel.port2]);
  const clientId = await ready;
  const stopRoute = serveFsRoute(container, files);
  const fsBase = fsBaseOf(clientId);
  routeImages.set(fsBase, image.version);
  return {
    fsBase,
    release: () => {
      stopRoute();
      container.removeEventListener("message", retired);
      routeImages.delete(fsBase);
      channel.port1.postMessage({ type: "release" });
      channel.port1.onmessage = null;
      channel.port1.close();
      image = undefined;
    },
  };
}

/**
 * The filesystem route alone, for a page that runs NodeGuests but holds no image files (the
 * conformance and harness hosts): the image Service Worker serves `files` at `fsBase` and relays this
 * page's module threads' requests, as for `publishImageToWorkers`, and reads image files from the
 * image's packs itself. One route per page at a time: a second one would answer the same requests.
 * `release()` ends it.
 */
export async function publishFsRoute(imageVersion, imageBase, files) {
  const { container, worker } = await activeImageService(imageVersion, imageBase);
  const { port1, port2 } = new MessageChannel();
  const clientId = await new Promise((resolve) => {
    port1.onmessage = ({ data }) => resolve(data.clientId);
    worker.postMessage({ type: "fs-client" }, [port2]);
  });
  port1.close();
  const fsBase = fsBaseOf(clientId);
  const stopRoute = serveFsRoute(container, files);
  routeImages.set(fsBase, imageVersion);
  return {
    fsBase,
    release: () => {
      stopRoute();
      routeImages.delete(fsBase);
    },
  };
}
