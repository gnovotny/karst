// The preview HTTP host role. The launcher and the separate-origin hidden host retain owner
// ports; only replaceable bridges enter service-worker instances.
export function createPreviewHost(scope, originMode, previewRoot) {
  const WORKER_PATH = `${previewRoot}service-worker.js`;
  const WORKER_URL = `${WORKER_PATH}?originMode=${originMode}`;
  let workerResolution;
  const routes = new Set();
  // This document outlives idle service-worker instances. Keep the sandbox port
  // here; transfer only replaceable bridge ports into the service worker.
  scope.navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type !== "karst-preview:http-recover") return;
    const response = event.ports[0];
    if (!response) return;
    const route = acceptedRoute();
    if (route?.worker === event.data.worker) {
      // This instance holds the route: its ask crossed its own ready message. Replacing the bridge
      // would cut the route it already serves.
      response.postMessage({ serverId: route.id });
    } else if (route) {
      response.postMessage({ serverId: route.id }, [attachBridge(route)]);
    } else {
      response.postMessage({ serverId: null });
    }
    response.close();
  });
  function acceptedRoute() {
    return [...routes].find((candidate) => candidate.accepted);
  }
  function attachBridge(route) {
    cancelPending(route);
    route.bridge?.close();
    const channel = new scope.MessageChannel();
    route.bridge = channel.port1;
    channel.port1.addEventListener("message", (event) => {
      if (route.bridge !== channel.port1) return;
      if (event.data?.type === "karst-preview:http-request")
        route.pending.add(event.data.requestId);
      if (event.data?.type === "karst-preview:http-cancel")
        route.pending.delete(event.data.requestId);
      if (event.data?.type === "karst-preview:http-ready") {
        route.accepted = true;
        route.worker = event.data.worker;
      }
      if (
        event.data?.type === "karst-preview:http-error" &&
        typeof event.data.requestId !== "string"
      ) {
        routes.delete(route);
        cancelPending(route);
        channel.port1.close();
        route.owner.postMessage(event.data);
        route.owner.close();
        return;
      }
      route.owner.postMessage(event.data);
    });
    channel.port1.start();
    return channel.port2;
  }
  async function forwardToWorker(event) {
    let route;
    try {
      const worker = await ensureActiveWorker(false);
      const message = event.data;
      const owner = event.ports[0];
      if (
        message?.type !== "karst-preview:http-register" ||
        typeof message.serverId !== "string" ||
        !owner
      ) {
        worker.postMessage(event.data, [...event.ports]);
        return;
      }
      if (acceptedRoute()) {
        // The worker may have restarted and forgotten this page's route, so this page refuses.
        owner.postMessage({
          type: "karst-preview:http-error",
          serverId: message.serverId,
          error: "this service worker already exposes another guest server",
        });
        owner.close();
        return;
      }
      route = { id: message.serverId, owner, accepted: false, pending: new Set() };
      routes.add(route);
      owner.addEventListener("message", (response) => {
        if (["karst-preview:http-end", "karst-preview:http-error"].includes(response.data?.type))
          route.pending.delete(response.data.requestId);
        route.bridge?.postMessage(response.data);
        if (response.data?.type === "karst-preview:http-close") {
          routes.delete(route);
          cancelPending(route);
          route.bridge?.close();
          owner.close();
        }
      });
      owner.start();
      worker.postMessage(event.data, [attachBridge(route)]);
    } catch (error) {
      if (route) {
        routes.delete(route);
        cancelPending(route);
        route.bridge?.close();
      }
      // Route registration messages carry a response port. Returning the error on
      // it lets ports.expose() fail immediately instead of waiting for a timeout.
      const response = event.ports[0];
      if (!response) return;
      const message = event.data;
      response.postMessage({
        type: "karst-preview:http-error",
        serverId: typeof message?.serverId === "string" ? message.serverId : "",
        error: describeError(error),
      });
      response.close();
    }
  }
  function ensureActiveWorker(checkForUpdates) {
    if (!workerResolution) {
      workerResolution = resolveActiveWorker(checkForUpdates).finally(() => {
        workerResolution = undefined;
      });
    }
    return workerResolution;
  }
  async function resolveActiveWorker(checkForUpdates) {
    if (!checkForUpdates) {
      const registration = await scope.navigator.serviceWorker.getRegistration("/");
      const active = registration?.active;
      if (active?.state === "activated" && ownWorker(active)) return active;
    }
    const registration = await register(WORKER_URL);
    try {
      return await activatedWorker(registration);
    } catch {
      // Chrome can retain a registration record after discarding all of its
      // workers. Remove that unusable record and install a fresh worker once.
      await registration.unregister();
      return activatedWorker(await register(`${WORKER_URL}&recovery=${Date.now()}`));
    }
  }
  /**
   * `register` rejects when the worker's script did not load or evaluate, as when the request
   * reached a site that does not serve this image (404); such an error is marked
   * `workerScriptUnavailable`.
   */
  async function register(url) {
    try {
      return await scope.navigator.serviceWorker.register(url, {
        scope: "/",
        type: "module",
        updateViaCache: "none",
      });
    } catch (error) {
      if (error !== null && typeof error === "object") error.workerScriptUnavailable = true;
      throw error;
    }
  }
  /**
   * A worker of this host's script and layout. The registration's scope is the whole origin, so it
   * may hold another image's worker (another tab's, or one from before a redeploy); this host
   * registers its own in its place.
   */
  function ownWorker(worker) {
    if (!worker) return false;
    const url = new URL(worker.scriptURL);
    return url.pathname === WORKER_PATH && url.searchParams.get("originMode") === originMode;
  }
  async function activatedWorker(registration) {
    const worker = [registration.active, registration.waiting, registration.installing].find(
      ownWorker,
    );
    if (!worker || worker.state === "redundant") {
      throw new Error("KST_PREVIEW_HOST_UNAVAILABLE: the preview service worker is unavailable");
    }
    if (worker.state !== "activated") await waitForActivation(worker);
    const active = ownWorker(registration.active) ? registration.active : worker;
    if (active.state !== "activated") {
      throw new Error("the preview service worker did not activate");
    }
    return active;
  }
  function describeError(error) {
    return error instanceof Error ? error.message : String(error);
  }
  function waitForActivation(worker) {
    return new Promise((resolve, reject) => {
      const finish = (error) => {
        clearTimeout(timeout);
        worker.removeEventListener("statechange", onStateChange);
        if (error) reject(error);
        else resolve();
      };
      const onStateChange = () => {
        if (worker.state === "activated") {
          finish();
        } else if (worker.state === "redundant") {
          finish(new Error("the preview service worker became redundant"));
        }
      };
      const timeout = setTimeout(
        () => finish(new Error("the preview service worker did not activate")),
        15_000,
      );
      worker.addEventListener("statechange", onStateChange);
      onStateChange();
    });
  }

  function cancelPending(route) {
    for (const requestId of route.pending) {
      route.owner.postMessage({ type: "karst-preview:http-cancel", serverId: route.id, requestId });
    }
    route.pending.clear();
  }
  return {
    ready: () => ensureActiveWorker(true),
    postMessage(message, ports = []) {
      void forwardToWorker({ data: message, ports });
    },
  };
}

let localHost;
export async function connectLocalPreviewHost(origin, previewRoot) {
  if (
    globalThis.top !== globalThis ||
    globalThis.document?.documentElement?.hasAttribute("data-page-screen") !== true
  ) {
    throw new Error(
      "KST_PREVIEW_HOST_UNAVAILABLE: the local HTTP route must belong to the top-level launcher",
    );
  }
  localHost ??= createPreviewHost(globalThis, "single", previewRoot);
  await localHost.ready();
  return { origin, worker: localHost };
}
