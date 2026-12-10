// browser-node for the harness pages that host NodeGuests outside the browser runtime supervisor
// (conformance, relay, peer-gone, fetch classes, folders), served at `/host/browser-node-host.js`.
// Their Workers start as the supervisor's do, as module threads: from
// the image's `node.js` under the image Service Worker's scope, each one of this page's module
// threads with its `moduleRoute`, while the page serves its filesystem route (`publishFsRoute`).

/**
 * browser-node from image `imageVersion`: its `index.js` exports, `workerURL`, and `host(vfs)`, which
 * serves `vfs` on this page's filesystem route and returns `start(cwd, options, url = workerURL)`, a
 * NodeGuest started as a module thread, and `release()`, which ends the route once its Workers are done.
 */
export async function browserNode(imageVersion) {
  const [module, { createModuleThread, publishFsRoute }] = await Promise.all([
    import(new URL(`/host/image/${imageVersion}/host/browser-node/index.js`, location.href).href),
    import("/host/image-workers.js"),
  ]);
  const { NodeGuest } = module;
  const workerURL = new URL(
    `/host/image-v/${imageVersion}/host/browser-node/node.js`,
    location.href,
  ).href;
  const host = async (vfs) => {
    const { fsBase, release } = await publishFsRoute(imageVersion, "/host/image/", vfs);
    const start = (cwd, options, url = workerURL) =>
      createModuleThread(
        fsBase,
        (moduleRoute) => new NodeGuest(url, cwd, { ...options, moduleRoute }),
      );
    return { start, release };
  };
  return { ...module, workerURL, host };
}

/** A started Worker once it is ready. */
export async function whenReady(worker) {
  await worker.ready;
  return worker;
}
