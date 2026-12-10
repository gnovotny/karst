import { BROWSER_IMAGE_WORKER_SCOPE } from "./browser-layout.js";
import { parseBootConfig, parseImagePack } from "./runtime-image.js";

export const IMAGE_WORKER_SCOPE = BROWSER_IMAGE_WORKER_SCOPE;
/** The image directory of the builtin shims, `<id>.js` (`src/lowering.ts`), under `IMAGE_WORKER_SCOPE<version>/`. */
export const BUILTIN_SHIMS = "browser/layer/builtin/";

export function imagePackKey(origin, imageBase, version, packPath) {
  return new URL(`${version}/${packPath}`, new URL(imageBase, origin)).href;
}

export function imageRequestPath(pathname) {
  if (!pathname.startsWith(IMAGE_WORKER_SCOPE)) return undefined;
  const match = /^([0-9a-f]{64})\/(.+)$/.exec(pathname.slice(IMAGE_WORKER_SCOPE.length));
  if (match === null) return undefined;
  let path;
  try {
    path = match[2].split("/").map(decodeURIComponent).join("/");
  } catch {
    return undefined;
  }
  return { imageVersion: match[1], path };
}

/**
 * `FS_ROUTE<page>/<absolute path>` is the current
 * content of that path in the browser-node filesystem of page `<page>` (its Service Worker client
 * id, URI-encoded). A relative import between two such URLs resolves as it would between the paths.
 */
export const FS_ROUTE = `${IMAGE_WORKER_SCOPE}fs/`;

/** A module thread's key (`createModuleThread` in image-workers.js): `~` and 32 lowercase hex digits. */
export const THREAD_KEY = /^~[0-9a-f]{32}$/;
const MODULE_KINDS = new Set(["esm", "cjs", "json", "error"]);

/**
 * The route has two forms, told apart exactly by the first path segment after `<page>`, decoded:
 * - one starting with `~` is the module form,
 *   `FS_ROUTE<page>/<thread>/<esm|cjs|json>/<absolute path>`: that segment must be a thread key
 *   (`THREAD_KEY`) and the next a kind, or the URL names nothing (undefined, so 404). The result
 *   carries `thread` and `kind`; the request's search is the module's query. Kind `error` names
 *   an error module of the thread by its decimal id, `<thread>/error/<id>`, and nothing else.
 * - any other is the raw form, `FS_ROUTE<page>/<absolute path>`.
 * So the raw form cannot name a path whose first component starts with `~`; no browser-node root does.
 */
export function fsRequestPath(pathname) {
  if (!pathname.startsWith(FS_ROUTE)) return undefined;
  const match = /^([^/]+)(\/.*)$/.exec(pathname.slice(FS_ROUTE.length));
  if (match === null) return undefined;
  let clientId;
  let segments;
  try {
    clientId = decodeURIComponent(match[1]);
    segments = match[2].split("/").map(decodeURIComponent);
  } catch {
    return undefined;
  }
  if (!segments[1].startsWith("~")) return { clientId, path: segments.join("/") };
  if (!THREAD_KEY.test(segments[1]) || !MODULE_KINDS.has(segments[2]) || segments.length < 4)
    return undefined;
  if (
    segments[2] === "error" &&
    (segments.length !== 4 || !/^(?:0|[1-9][0-9]*)$/.test(segments[3]))
  )
    return undefined;
  return {
    clientId,
    thread: segments[1],
    kind: segments[2],
    path: `/${segments.slice(3).join("/")}`,
  };
}

export function contentType(path) {
  if (/\.(?:m?js|cjs)$/.test(path)) return "text/javascript; charset=utf-8";
  if (path.endsWith(".json")) return "application/json";
  if (path.endsWith(".wasm")) return "application/wasm";
  return "application/octet-stream";
}

/**
 * The image Service Worker's message to every page of its origin for an image version the site no
 * longer serves: `{ type: IMAGE_RETIRED, version }`.
 */
export const IMAGE_RETIRED = "karst-image-retired";
/**
 * How long a version's `boot.json` must stay unserved before it counts as retired. During a rollout
 * a request can reach a Worker version that does not have a new image yet; this outlasts the page's
 * reloads for such a rollout (`IMAGE_RELOAD_DELAYS_MS`, `page-launch.js`: 17 s together).
 */
export const IMAGE_RETIRED_CONFIRM_MS = 20_000;

/**
 * Returns `report(version)`, which the image Service Worker calls when a file of `version` answered
 * 404. A redeploy serves only the new image, so a tab still running the old one gets 404 for each
 * file it fetches late; the version is gone when its own `boot.json` is not served either (`bootUrl`,
 * fetched past the HTTP cache), and still not after `wait(IMAGE_RETIRED_CONFIRM_MS)`. Then
 * `notify(version)`, once per version. Any other answer, or none, notifies nothing, and a later
 * call checks again. Calls while a version's check runs share it.
 */
export function retiredImageReporter({ bootUrl, fetch, wait, notify }) {
  const checks = new Map();
  const unserved = async (version) => {
    const response = await fetch(bootUrl(version), { cache: "no-store" }).catch(() => undefined);
    await response?.body?.cancel();
    return response?.status === 404;
  };
  const check = async (version) => {
    if (!(await unserved(version))) return false;
    await wait(IMAGE_RETIRED_CONFIRM_MS);
    if (!(await unserved(version))) return false;
    notify(version);
    return true;
  };
  return (version) => {
    let checking = checks.get(version);
    if (checking === undefined) {
      checking = check(version).catch(() => false);
      checks.set(version, checking);
      // A retired version keeps its settled check, so it notifies once.
      void checking.then((retired) => {
        if (!retired) checks.delete(version);
      });
    }
    return checking.then(() => undefined);
  };
}

/** The live supervisor serves ready boot files, from packs held in memory for this visit. */
export function imageFileServer({
  origin,
  imageBase,
  readBoot,
  readPack,
  readyFile = async () => undefined,
}) {
  const images = new Map();
  const packs = new Map();
  function image(version) {
    let pending = images.get(version);
    if (pending === undefined) {
      pending = readBoot(version).then((bytes) => parseBootConfig(bytes, version));
      images.set(version, pending);
      pending.catch(() => images.delete(version));
    }
    return pending;
  }
  function packContent(version, pack) {
    const key = imagePackKey(origin, imageBase, version, pack.path);
    let pending = packs.get(key);
    if (pending === undefined) {
      pending = (async () => {
        const raw = await readPack(pack, version);
        const files = parseImagePack(pack, raw);
        return { raw, files };
      })();
      packs.set(key, pending);
      pending.catch(() => packs.delete(key));
    }
    return pending;
  }
  async function file(version, path) {
    const ready = await readyFile(version, path);
    if (ready instanceof Uint8Array) return ready;
    const boot = await image(version);
    // The builder's late group for this path (`lateGroup` in src/image.ts); no other late pack holds it.
    const selected =
      /(?:^|\/)node_modules\/@electric-sql\/pglite\/dist\/[^/]+\.(?:wasm|data|tar\.gz)$/.test(path)
        ? "pglite"
        : "agent";
    for (const pack of boot.packs) {
      if (pack.late === undefined ? ready === null : pack.late !== selected) continue;
      const bytes = (await packContent(version, pack)).files.get(path);
      if (bytes !== undefined) return bytes;
    }
    return undefined;
  }
  async function rawPack(version, path) {
    const pack = (await image(version)).packs.find((pack) => pack.path === path);
    return pack === undefined ? undefined : (await packContent(version, pack)).raw;
  }
  return { file, rawPack };
}
