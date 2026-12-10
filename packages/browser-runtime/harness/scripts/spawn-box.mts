// Public local karstbox, with a persistent launcher and one replaceable project document.
// pnpm spawn:box [--separate-origins] [--example <starter>] [--relay <wss://…>]
//   [--admit-any-host] [--http-relay] [--replays <dir> [--replays-held]]
// It serves every starter's bundle; a first visit picks one. --example forces that starter: a
// project of another starter is reset without asking and the flag's starter opens.
// Without --relay it starts a loopback WISP relay; with it, the page uses that hosted relay (the
// staging relay, deploy/karstbox/wisp/). The loopback relay admits GUEST_RELAY_HOSTS unless
// --admit-any-host opens it to every host, for the agent's `curl` under agent.networkRelay.
// --http-relay runs karstbox's network: the HTTP relay (deploy/karstbox/worker/relay.js) at
// /relay on the page's origin for every `fetch`, and WISP for chatgpt.com, sockets and WebSockets.
// --replays lists each `<dir>/<name>.json` scenario as a curated replay, served with its logo
// (`<dir>/<name>.svg`, optional) beneath /host/replays/local/ as the karstbox build names them,
// after the build's static checks only (no release replay; deploy/karstbox/worker/replays.mjs).
// --replays-held also admits a scenario with a call that waits for the person.
import { parseArgs } from "node:util";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { probeWispRelay, startWispRelay, WispRelayProbeError } from "../src/wisp-relay.js";
import { HTTP_RELAY_PATH, httpRelayRoute } from "../src/http-relay.js";
import {
  OAUTH_LOOPBACK_PORT,
  startOAuthLoopback,
  type OAuthLoopback,
} from "../src/oauth-loopback.js";
import { relayAdmits } from "../../web/guest-relay-hosts.js";
import { browserModelRouteOrigins } from "../../../project-service/src/browser-helm-launch.js";

import { OAUTH_RETURN_PAGE_PATH } from "../../src/headers.js";
import { startOrigins, type Origins } from "../../src/origins.js";
import { ensureImage } from "../../src/image.js";
import { DEFAULT_STARTER, readStarter, startersDirectory } from "@karst/catalog/starters";
import { BROWSER_HOST_ROOT } from "@karst/os/browser-layout";
import { readReplays, servedReplays } from "../../../../deploy/karstbox/worker/replays.mjs";
import { ensureStarterBundles } from "../../src/starter-bundles.js";
import { expected113 } from "../test/expected-headers.js";

const { values } = parseArgs({
  options: {
    "separate-origins": { type: "boolean", default: false },
    example: { type: "string" },
    relay: { type: "string" },
    "admit-any-host": { type: "boolean", default: false },
    "http-relay": { type: "boolean", default: false },
    replays: { type: "string" },
    "replays-held": { type: "boolean", default: false },
  },
});
if (values["replays-held"] && values.replays === undefined)
  throw new TypeError("--replays-held goes with --replays");
const admitAnyHost = values["admit-any-host"];
if (admitAnyHost && values.relay !== undefined) {
  throw new TypeError(
    "--admit-any-host opens the loopback relay; a hosted --relay keeps its own host list",
  );
}
const originMode = values["separate-origins"] ? "separate" : "single";
// Browser storage belongs to an origin: keep the ports stable across restarts.
const SANDBOX_PORT = 4173;
const hosted = values.relay === undefined ? undefined : hostedRelay(values.relay);
// A hosted relay that refuses the page fails here, not later as Pi's bare "fetch failed".
if (hosted !== undefined) await checkRelay(hosted.url, `http://127.0.0.1:${SANDBOX_PORT}`);
console.log("preparing the browser runtime image (first run builds or downloads it)...");
// spawn:box runs the browser runtime, karstbox's runtime.
const image = await ensureImage();
const imageVersion = image.boot.version;
// Every offered starter's bundle; an unchanged starter reuses its own.
const bundles = await ensureStarterBundles(image);
for (const { bundle, built } of bundles) {
  if (built) console.log(`built the ${bundle.name} starter bundle`);
}
// Served by name, and offered in name order with what the picker shows.
const offered = [...bundles].sort((left, right) => (left.bundle.name < right.bundle.name ? -1 : 1));
const starterBundles = new Map(offered.map(({ dir, bundle }) => [bundle.name, dir]));
if (values.example !== undefined && !starterBundles.has(values.example)) {
  throw new TypeError(
    `--example ${values.example} is not a starter (${[...starterBundles.keys()].join(", ")})`,
  );
}
// The replays as a web root of their own: `/host/<path>` is served from `webRoots`.
const replays =
  values.replays === undefined
    ? undefined
    : servedReplays(
        // From where pnpm ran: `pnpm --filter` runs this script in its package's folder.
        await readReplays(resolve(process.env.INIT_CWD ?? process.cwd(), values.replays), {
          offered: new Set(starterBundles.keys()),
          starterFiles: (name: string) =>
            Object.fromEntries(
              readStarter(name, startersDirectory()).files.map((file) => [file.path, file.content]),
            ),
          held: !values["replays-held"],
        }),
        "local",
      );
const replayRoot =
  replays === undefined ? undefined : await mkdtemp(join(tmpdir(), "karstbox-replays-"));
for (const [path, text] of replays?.files ?? []) {
  const target = join(replayRoot!, path.slice(`${BROWSER_HOST_ROOT}/`.length));
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, text);
}
const relay =
  hosted ??
  (await startWispRelay({
    admit: admitAnyHost ? () => true : relayAdmits,
    forward: (host, port) => ({ host, port }),
  }));
if (admitAnyHost) {
  console.log(
    `--admit-any-host: the loopback relay at ${relay.url} forwards to any host, for page code as well as the agent`,
  );
}
// Every provider API the page's fetch reaches (the model bridge's routes and Pi's direct OpenAI calls).
const connect = { wisp: relay.origin, providers: browserModelRouteOrigins() };
// karstbox keeps chatgpt.com on WISP: it answers a Worker's requests 403 (plan karstbox-prototype-deploy §2).
const network = values["http-relay"]
  ? { http: HTTP_RELAY_PATH, wisp: { url: relay.url, hosts: ["chatgpt.com"] } }
  : { wisp: { url: relay.url } };
let origins: Origins;
try {
  origins = await startOrigins({
    expected: (origins) => expected113(origins, connect),
    connect,
    imageDir: image.dir,
    imageVersion,
    starterBundles,
    ports: { sandbox: SANDBOX_PORT, preview: SANDBOX_PORT + 1 },
    originMode,
    embedding: false,
    ...(values["http-relay"] ? { routes: { sandbox: httpRelayRoute() } } : {}),
    ...(replayRoot === undefined ? {} : { webRoots: [replayRoot] }),
    karstbox: (origins) => ({
      imageVersion,
      originMode,
      previewOrigin: origins.preview,
      network,
      starters: offered.map(({ bundle: { name, title, description } }) => ({
        name,
        title,
        description,
      })),
      defaultStarter: DEFAULT_STARTER,
      ...(replays === undefined ? {} : { replays: replays.rows }),
      ...(values.example === undefined ? {} : { forceStarter: values.example }),
    }),
  });
} catch (error) {
  await relay.close();
  throw error;
}
// Sign in with ChatGPT and Codex return to this machine's 127.0.0.1:1455; catching it there
// replaces the paste step (oauth-loopback.ts). The return page is Helm's `OAUTH_RETURN_PATH`.
let loopback: OAuthLoopback | undefined;
try {
  loopback = await startOAuthLoopback({
    returnPage: (callback) =>
      `${origins.sandbox}${OAUTH_RETURN_PAGE_PATH}?${new URLSearchParams({ callback })}`,
  });
} catch (error) {
  console.log(
    `port ${OAUTH_LOOPBACK_PORT} is in use (${(error as Error).message}); ChatGPT and Codex sign-ins keep the paste step`,
  );
}
let stopping = false;
async function stop(code: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  try {
    try {
      await origins.close();
    } finally {
      try {
        await loopback?.close();
      } finally {
        try {
          await relay.close();
        } finally {
          if (replayRoot !== undefined) await rm(replayRoot, { recursive: true, force: true });
        }
      }
    }
  } catch (error) {
    console.error("Browser runtime cleanup failed:", error);
    code = 1;
  }
  process.exit(code);
}
process.on("SIGINT", () => void stop(0));
process.on("SIGTERM", () => void stop(0));
const url = `${origins.sandbox}/`;
console.log(
  `Karst: ${url} (${originMode} origins, browser runtime, relay ${relay.url}` +
    `${values["http-relay"] ? `, HTTP relay ${origins.sandbox}${HTTP_RELAY_PATH}` : ""})`,
);
console.log("opening your default browser; press Ctrl-C to stop the servers");
const command =
  process.platform === "darwin"
    ? "open"
    : process.platform === "win32"
      ? "explorer.exe"
      : "xdg-open";
const opener = spawn(command, [url], { detached: true, stdio: "ignore" });
opener.on("error", (error) =>
  console.error(`Could not open the browser: ${error.message}. Open ${url} manually.`),
);
opener.on("exit", (code) => {
  if (code !== null && code !== 0)
    console.error(`Browser opener exited with code ${code}. Open ${url} manually.`);
});
opener.unref();

/** A relay the launcher does not run: its URL and CSP origin, and nothing to close. */
function hostedRelay(value: string): {
  readonly url: string;
  readonly origin: string;
  close(): Promise<void>;
} {
  const url = new URL(value);
  if (url.protocol !== "wss:" && url.protocol !== "ws:")
    throw new TypeError(`--relay ${value} is not a ws:// or wss:// URL`);
  return { url: url.href, origin: url.origin, close: async () => {} };
}

/**
 * Refuses a `--relay` that does not accept the page's WebSocket, with what it answered and what that
 * usually means for the staging relay (deploy/karstbox/wisp/README.md).
 */
async function checkRelay(url: string, origin: string): Promise<void> {
  const hints: Readonly<Record<number, string>> = {
    403: "the relay's Cloudflare Origin rule refused this page's origin",
    429: "the relay's Cloudflare rate limit; wait 10 seconds",
    530: "nothing is running behind the tunnel: start the Fly machine (fly machine start -a karstbox-wisp)",
  };
  try {
    await probeWispRelay(url, origin);
  } catch (error) {
    if (!(error instanceof WispRelayProbeError)) throw error;
    const hint =
      error.status === undefined
        ? ""
        : (hints[error.status] ??
          "not a WISP endpoint; check the path (the staging relay is at /wisp/)");
    throw new TypeError(`--relay ${url} ${error.message}${hint === "" ? "" : `: ${hint}`}`, {
      cause: error,
    });
  }
}
