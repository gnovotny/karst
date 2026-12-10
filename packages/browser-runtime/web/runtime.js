// Sandbox admission, launch rings, registries, fetch routing and durable teardown.
// browser-node owns every process, endpoint, native thread and control request.
import { closeChildEnds, closeParentEnds } from "./shared-byte-channel.js";
import { BrowserRuntimeBootError } from "./runtime-boot-error.js";
import { createLinkCounts, serveOverPort } from "./protocol.js";
import { isLoopbackHost, pageFetch } from "./fetch.js";
import { photoRequest } from "./photos.js";

const LOCK_QUIESCENCE_MS = 5_000;
const LOCK_POLL_MS = 25;
const LOCK_PREFIX = "karst/";
const EPHEMERAL_FIRST = 49_152;
const EPHEMERAL_LAST = 65_535;
const EMPTY_CHANNELS = Object.freeze({ layout: Object.freeze([]), channels: Object.freeze({}) });
/** Runtimes this page created; each one's count is its generation, `g` in its Workers' tags. */
let runtimes = 0;
/** A guest's label by its entry file (`argv[1]` or the thread's entry); the file name otherwise. */
const GUEST_LABELS = new Map([
  ["bin.js", "Service"],
  ["authoring-worker.js", "Authoring"],
  ["pi-worker.js", "Pi"],
  ["project-service-host-child.js", "App server"],
  ["strada-lsp-server.js", "Type checker"],
  // The app server's server Worker and its spare (`app-host` module executor).
  ["worker-bootstrap.mjs", "Server Worker"],
  ["spare-entry.mjs", "Server Worker"],
]);
function guestLabel(entry) {
  const name = String(entry).split(/[?#]/u, 1)[0].split("/").at(-1);
  return GUEST_LABELS.get(name) ?? name;
}
function failure(code, message) {
  return Object.assign(new Error(message), { code });
}
function isChannelSet(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray(value.layout) &&
    typeof value.channels === "object" &&
    value.channels !== null
  );
}
function delay(ms) {
  let timer;
  const promise = new Promise((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return { promise, cancel: () => clearTimeout(timer) };
}
/**
 * A serving's key: every name of the one loopback interface (`isLoopbackHost`, as runtime `fetch`
 * routes), and no host (all interfaces), share `127.0.0.1`. The host is normalized as a URL's
 * hostname is (a bare IPv6 address bracketed, `127.1` and `::ffff:127.0.0.1` spelled canonically).
 */
function httpKey(host, port) {
  const name = String(host).toLowerCase();
  if (name === "") return `127.0.0.1:${port}`;
  let hostname = name.includes(":") && !name.startsWith("[") ? `[${name}]` : name;
  try {
    hostname = new URL(`http://${hostname}/`).hostname;
  } catch {
    /* not a URL host: kept as named */
  }
  return `${isLoopbackHost(hostname) ? "127.0.0.1" : hostname}:${port}`;
}

export function createRuntime({
  createProcessHost,
  createNodeGuest,
  bootPath,
  vfs,
  closeStores,
  onEvent = () => {},
  locks = globalThis.navigator?.locks,
  lockQuiescenceMs = LOCK_QUIESCENCE_MS,
  hostFetch = (request, redirect) =>
    pageFetch(request, redirect, { pageOrigin: globalThis.location?.origin }),
  relay = false,
}) {
  const report = (event) => {
    try {
      onEvent(event);
    } catch {
      /* observer only */
    }
  };
  const channels = new Map();
  const listeners = new Map();
  const http = new Map();
  const servers = new Map();
  let nextListenerId = 1;
  let nextServerId = 1;
  let nextConnectionId = 1;
  let nextEphemeral = EPHEMERAL_FIRST;
  let stopping;
  const generation = ++runtimes;
  /** Live guests by key (`g<generation>:p<pid>`, `...:p<pid>.t<thread>`), from the host's events. */
  const guests = new Map();
  const guestKey = (pid, threadId) =>
    `g${generation}:p${pid}${threadId === undefined ? "" : `.t${threadId}`}`;
  function trackGuest(event) {
    if (event.type === "process-launch") {
      const key = guestKey(event.pid);
      const label = guestLabel(event.argv[1] ?? event.argv[0] ?? "");
      guests.set(key, Object.freeze({ key, kind: "process", pid: event.pid, label }));
    } else if (event.type === "worker-spawn") {
      const key = guestKey(event.pid, event.workerId);
      guests.set(
        key,
        Object.freeze({ key, kind: "thread", pid: event.pid, label: guestLabel(event.entry) }),
      );
    } else if (event.type === "worker-exit") {
      guests.delete(guestKey(event.pid, event.workerId));
    } else if (event.type === "process-exit") {
      for (const [key, row] of guests) if (row.pid === event.pid) guests.delete(key);
    }
  }
  /** Booted guests by key, with the endpoint the page posts their events to. */
  const ready = new Map();
  /** The key of each booted endpoint, by its id. */
  const readyKeys = new Map();
  /**
   * While lateness runs: each started guest's `{ since, worstMs?, at? }`, `since` when its start
   * was posted, `worstMs` and `at` from its last report. Undefined while off.
   */
  let lateness;
  function startLateness(key, endpoint) {
    if (post(endpoint, { t: "lateness", on: true })) lateness.set(key, { since: Date.now() });
  }
  const host = createProcessHost({
    // The tag names the Worker in the page's memory measurement, with this runtime's generation.
    createNodeGuest: (cwd, tag) => createNodeGuest(cwd, `${tag}&g=${generation}`),
    prepareRun(request, parent) {
      const inherited = parent?.process.data;
      // A launch's rings: the page closes their ends when either side ends (`processEnding`,
      // `endpointEnding`).
      const channels = request.kind === "launch" ? request.data?.channels : undefined;
      if (channels !== undefined && !isChannelSet(channels))
        throw failure("EINVAL", "launch channels are malformed");
      const data =
        request.kind === "thread"
          ? inherited
          : Object.freeze({
              channels: channels ?? EMPTY_CHANNELS,
              relay: inherited?.relay ?? relay,
            });
      return {
        target: request.target,
        module: request.kind === "launch" ? "esm" : request.module,
        initializer: { target: bootPath, module: "cjs" },
        data,
      };
    },
    processEnding(proc, liveChildren) {
      closeChildEnds(proc.data.channels);
      for (const child of liveChildren) closeParentEnds(child.data.channels);
    },
    endpointReady(endpoint, threadId) {
      const key = guestKey(endpoint.pid, threadId);
      ready.set(key, endpoint);
      readyKeys.set(endpoint.id, key);
      if (lateness !== undefined) startLateness(key, endpoint);
    },
    endpointEnding(endpoint, launched) {
      const key = readyKeys.get(endpoint.id);
      if (key !== undefined) {
        readyKeys.delete(endpoint.id);
        ready.delete(key);
        lateness?.delete(key);
      }
      dropRows(
        endpoint.kind === "process"
          ? (row) => row.pid === endpoint.pid
          : (row) => row.id === endpoint.id,
      );
      // A child's lifeline is its launcher's: the children an ended thread launched lose theirs,
      // as a native Worker's pipes close with it.
      for (const child of launched) closeParentEnds(child.data.channels);
    },
    onEvent(event) {
      trackGuest(event);
      report(event);
    },
  });
  const post = (endpoint, event, transfer = []) => host.post(endpoint, event, transfer);
  const watchEndpoint = (id, onGone) => host.watchEndpoint(id, onGone);

  function dropRows(owns) {
    for (const [address, row] of channels) {
      if (!owns(row.endpoint)) continue;
      channels.delete(address);
      listeners.delete(row.listenerId);
    }
    for (const [key, row] of http) {
      if (!owns(row.endpoint)) continue;
      http.delete(key);
      servers.delete(row.serverId);
      if (row.published)
        report({
          type: "http-unserve",
          pid: row.endpoint.pid,
          serverId: row.serverId,
          host: row.host,
          port: row.port,
        });
    }
  }
  const OPS = {
    "channel.listen"(endpoint, { address }) {
      if (typeof address !== "string" || address === "")
        throw failure("EINVAL", "channel address must be a string");
      if (channels.has(address))
        throw failure("EADDRINUSE", `channel address ${address} is in use`);
      const listenerId = nextListenerId++;
      const row = { endpoint, listenerId, published: false };
      channels.set(address, row);
      listeners.set(listenerId, address);
      // An observer may connect immediately: its accept must follow this listener's wire reply.
      return {
        value: { listenerId },
        afterReply(posted) {
          if (channels.get(address) !== row) return;
          if (!posted) {
            channels.delete(address);
            listeners.delete(listenerId);
            return;
          }
          row.published = true;
          report({ type: "channel-listen", pid: endpoint.pid, address });
        },
      };
    },

    "channel.unlisten"(endpoint, { listenerId }) {
      const address = listeners.get(listenerId);
      if (address === undefined || channels.get(address)?.endpoint.pid !== endpoint.pid) {
        throw failure("ENOENT", `listener ${String(listenerId)} is not registered`);
      }
      channels.delete(address);
      listeners.delete(listenerId);
      return { value: undefined };
    },

    "channel.connect"(endpoint, { address }) {
      const value = connectChannelAs(endpoint.pid, endpoint.id, address);
      return { value, transfer: [value.port] };
    },

    "http.serve"(endpoint, { host, port }) {
      if (
        typeof host !== "string" ||
        !Number.isInteger(port) ||
        port < 0 ||
        port > EPHEMERAL_LAST
      ) {
        throw failure("EINVAL", "http.serve needs a host and a port in 0-65535");
      }
      let bound = port;
      if (bound === 0) {
        for (let tries = EPHEMERAL_LAST - EPHEMERAL_FIRST + 1; tries > 0; tries -= 1) {
          const candidate = nextEphemeral;
          nextEphemeral = candidate === EPHEMERAL_LAST ? EPHEMERAL_FIRST : candidate + 1;
          if (!http.has(httpKey(host, candidate))) {
            bound = candidate;
            break;
          }
        }
        if (bound === 0) throw failure("EADDRINUSE", "no ephemeral port is free");
      }
      const key = httpKey(host, bound);
      if (http.has(key)) throw failure("EADDRINUSE", `${host}:${bound} is in use`);
      const serverId = nextServerId++;
      const row = { endpoint, serverId, host, port: bound, published: false };
      http.set(key, row);
      servers.set(serverId, key);
      return {
        value: { serverId, port: bound },
        afterReply(posted) {
          if (http.get(key) !== row) return;
          if (!posted) {
            http.delete(key);
            servers.delete(serverId);
            return;
          }
          row.published = true;
          report({ type: "http-serve", pid: endpoint.pid, serverId, host, port: bound });
        },
      };
    },

    "http.unserve"(endpoint, { serverId }) {
      const key = servers.get(serverId);
      const row = key === undefined ? undefined : http.get(key);
      if (row === undefined || row.endpoint.pid !== endpoint.pid) {
        throw failure("ENOENT", `server ${String(serverId)} is not registered`);
      }
      http.delete(key);
      servers.delete(serverId);
      report({ type: "http-unserve", pid: endpoint.pid, serverId, host: row.host, port: row.port });
      return { value: undefined };
    },

    "http.connect"(endpoint, { host, port }) {
      const value = connectHttpAs(endpoint.pid, endpoint.id, host, port);
      return { value, transfer: [value.port] };
    },

    /** One request through the page's network; the page serves the pair (`fetch.js`). */
    fetch(endpoint, { redirect }) {
      if (stopping !== undefined)
        throw failure("KST_BROWSER_RUNTIME_SUPERVISOR_FAILED", "the runtime is stopping");
      if (!["follow", "error", "manual"].includes(redirect))
        throw failure("EINVAL", "fetch redirect is malformed");
      const pair = new MessageChannel();
      const counts = createLinkCounts();
      // The page's refusals (scheme, origin, a hidden manual redirect) reach the caller with their code.
      void serveOverPort(
        { port: pair.port2, counts, watch: (onGone) => watchEndpoint(endpoint.id, onGone) },
        (request) => hostFetch(request, redirect),
        { codedFailures: true, forwardLocation: true },
      );
      return { value: { peerPid: 0, peer: 0, port: pair.port1, counts }, transfer: [pair.port1] };
    },

    /** One request to the site's photo route, for the service process only (`photos.js`). */
    async photos(endpoint, { operation, body }) {
      if (endpoint.pid !== 1) throw failure("EACCES", "only the service process searches photos");
      if ((operation !== "search" && operation !== "download") || typeof body !== "string")
        throw failure("EINVAL", "the photo request is malformed");
      return { value: await photoRequest(operation, body) };
    },
  };
  for (const [name, handler] of Object.entries(OPS)) host.bindRequest("karst:" + name, handler);
  // A guest's lateness report (`guest/resources.ts`): `{ worstMs }`, whole ms. One from a guest
  // this runtime did not start, or after a stop, is dropped.
  host.bindRequest("browser-node:lateness", (endpoint, report) => {
    const entry = lateness?.get(readyKeys.get(endpoint.id));
    if (
      entry !== undefined &&
      typeof report === "object" &&
      report !== null &&
      Object.keys(report).length === 1 &&
      Number.isSafeInteger(report.worstMs) &&
      report.worstMs >= 0
    ) {
      entry.worstMs = report.worstMs;
      entry.at = Date.now();
    }
    return { value: null };
  });

  /**
   * Lateness in every booted guest: on posts each a start and keeps posting one to each guest
   * booted while on; off posts a stop to each started guest and forgets their reports.
   */
  function setLateness(on) {
    if (on === (lateness !== undefined)) return;
    if (on) {
      lateness = new Map();
      for (const [key, endpoint] of ready) startLateness(key, endpoint);
      return;
    }
    for (const key of lateness.keys()) post(ready.get(key), { t: "lateness", on: false });
    lateness = undefined;
  }

  /**
   * Sends each booted guest its process's measured figure: `rss` the bytes of every Worker of its
   * pid in `bytes` (a measurement by key), `heapUsed` its own, and the page's `heapLimit`. A guest
   * the measurement did not name keeps its previous figure.
   */
  function pushMemory(bytes, heapLimit) {
    const rss = new Map();
    for (const [key, value] of bytes) {
      const pid = /^g\d+:p(\d+)(?:\.t\d+)?$/u.exec(key)?.[1];
      if (pid !== undefined && key.startsWith(`g${generation}:`))
        rss.set(pid, (rss.get(pid) ?? 0) + value);
    }
    for (const [key, endpoint] of ready) {
      const heapUsed = bytes.get(key);
      if (heapUsed === undefined) continue;
      const memory = { rss: rss.get(String(endpoint.pid)), heapUsed };
      if (typeof heapLimit === "number" && heapLimit > 0) memory.heapLimit = heapLimit;
      post(endpoint, { t: "memory", memory });
    }
  }

  /**
   * Mints one connection pair to the listener at `address`; its end goes in an `accept` event.
   * `caller` is the connecting endpoint's id, 0 for the page.
   */
  function connectChannelAs(pid, caller, address) {
    const row = channels.get(address);
    if (row === undefined || !row.published || !row.endpoint.live)
      throw failure("ENOENT", `no channel listens at ${String(address)}`);
    const pair = new MessageChannel();
    const counts = createLinkCounts();
    const connectionId = nextConnectionId++;
    post(
      row.endpoint,
      {
        t: "accept",
        listenerId: row.listenerId,
        connectionId,
        peerPid: pid,
        peer: caller,
        port: pair.port2,
        counts,
      },
      [pair.port2],
    );
    report({ type: "channel-connect", pid, address, peerPid: row.endpoint.pid });
    return {
      connectionId,
      peerPid: row.endpoint.pid,
      peer: row.endpoint.id,
      port: pair.port1,
      counts,
    };
  }

  /**
   * Mints one request pair to the server at host:port; the server's end goes in an `http` event.
   * `caller` is the calling endpoint's id, 0 for the page.
   */
  function connectHttpAs(pid, caller, host, port) {
    const row = http.get(httpKey(host, port));
    if (row === undefined || !row.published || !row.endpoint.live)
      throw failure("ECONNREFUSED", `nothing serves ${String(host)}:${String(port)}`);
    const pair = new MessageChannel();
    const counts = createLinkCounts();
    post(
      row.endpoint,
      { t: "http", serverId: row.serverId, peerPid: pid, peer: caller, port: pair.port2, counts },
      [pair.port2],
    );
    report({
      type: "http-connect",
      pid,
      serverPid: row.endpoint.pid,
      host: row.host,
      port: row.port,
    });
    return { peerPid: row.endpoint.pid, peer: row.endpoint.id, port: pair.port1, counts };
  }

  async function launchRoot(options) {
    return launchPage(() => host.launchRoot({ ...options, data: { channels: EMPTY_CHANNELS } }));
  }
  async function launch(options) {
    return launchPage(() => host.launch({ ...options, data: { channels: EMPTY_CHANNELS } }));
  }
  async function launchPage(run) {
    try {
      return await run();
    } catch (error) {
      throw new BrowserRuntimeBootError("launch-failed", error);
    }
  }
  async function quiesceLocks() {
    if (typeof locks?.query !== "function") return;
    const deadline = Date.now() + lockQuiescenceMs;
    for (;;) {
      const { held = [] } = await locks.query();
      const names = held
        .map((lock) => lock.name)
        .filter((name) => typeof name === "string" && name.startsWith(LOCK_PREFIX));
      if (names.length === 0) return;
      if (Date.now() >= deadline) {
        throw new BrowserRuntimeBootError(
          "launch-failed",
          new Error(
            `Web Locks still held ${lockQuiescenceMs} ms after teardown: ${names.join(", ")}`,
          ),
        );
      }
      await delay(LOCK_POLL_MS).promise;
    }
  }

  function stop(graceMs = 10_000) {
    stopping ??= (async () => {
      let disposal;
      try {
        await host.stopWorkers(graceMs);
      } catch (error) {
        disposal = error;
      }
      dropRows(() => true);
      channels.clear();
      listeners.clear();
      http.clear();
      servers.clear();
      try {
        await vfs?.dispose();
      } catch (error) {
        disposal = error;
      }
      try {
        await closeStores?.();
      } finally {
        await quiesceLocks();
      }
      if (disposal !== undefined) throw disposal;
    })();
    return stopping;
  }
  /** The page's own request pair: a `Link` for `requestOverPort`, watching the server's endpoint. */
  function connectHttp(host, port) {
    const { peerPid, peer, port: requestPort, counts } = connectHttpAs(0, 0, host, port);
    return Object.freeze({
      peerPid,
      port: requestPort,
      counts,
      watch: (onGone) => watchEndpoint(peer, onGone),
    });
  }

  /**
   * The page's own connection to the listener at `address`: a `Link` carrying
   * `ConnectionMessage`s (side 0), watching the listener's endpoint. Throws `ENOENT`.
   */
  function connectChannel(address) {
    const { peerPid, peer, port, counts } = connectChannelAs(0, 0, address);
    return Object.freeze({ peerPid, port, counts, watch: (onGone) => watchEndpoint(peer, onGone) });
  }

  return Object.freeze({
    launchRoot,
    launch,
    signal: (pid, signal) => host.signal(pid, signal),
    stop,
    connectHttp,
    connectChannel,
    processes: () => host.processes(),
    generation,
    guests: () => [...guests.values()],
    setLateness,
    lateness: () => lateness,
    pushMemory,
    registries: () =>
      Object.freeze({ ...host.registries(), channels: channels.size, http: http.size }),
  });
}
