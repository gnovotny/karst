import { KARSTBOX_PI_AGENT_DIRECTORY } from "@karst/os/browser-storage";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { KARST_REPLAY_PROVIDER_ID } from "@karst/chat/replay";
import { nodeHostNetworkFacts, nodeHttpEndpoints } from "@karst/os/node";
import type { FetchHandler, HttpEndpoints } from "@karst/os";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";

import type { HelmProviderPolicy } from "./helm-configuration.js";
import type { HelmLaunchDependencies } from "./helm-session.js";
import { installBrowserLateImage } from "./browser-late-image.js";
import { browserPiAmbientEnvironment } from "./browser-pi-worker-platform.js";
import { ProviderCommandError, type ProviderCommand } from "./agent-provider-command.js";
import { createClassifierStores, type ClassifierStores } from "./classifier-stores.js";
import type { LocatedProjectRoot } from "./project-root.js";
import { nodeAgentProviderPreferencesStore } from "./agent-provider-preferences.js";
import { nodePiWorkerHold, nodePiWorkerSpawn } from "./pi-worker-host.js";
import { type ProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import {
  browserModelRouteRefused,
  type BrowserModelRouteProvider,
  type BrowserModelRouteRefusalReason,
} from "./diagnostics.js";
import {
  COMMAND_MAX_BYTES,
  REPLAY_RESPONSES_PATH,
  REPLAY_RESULT_PATH,
  REPLAY_ROUTE_PATH,
  type ProjectReplaySlot,
} from "./replay-route.js";

/** Pi's profile directory in karstbox: credentials, settings, models.json and the launch preference. */
const BROWSER_PI_AGENT_DIRECTORY = KARSTBOX_PI_AGENT_DIRECTORY;

/**
 * The model bridge's fixed guest loopback port. Pi's OpenRouter login listens on port 0 for its
 * callback; the browser runtime assigns that an ephemeral port. 47821 is none of Pi's fixed callback ports
 * (Claude 53692, Codex and Sign in with ChatGPT 1455) and not the service process's preview port (3000).
 */
export const BROWSER_MODEL_BRIDGE_PORT = 47821;

/** One provider on the bridge: its API origin and the path of Pi's built-in baseUrl under it. */
export interface BrowserModelRoute {
  readonly origin: string;
  readonly basePath: string;
}

/**
 * The karstbox route table. Pi's baseUrl for each provider becomes `/p/<provider><basePath>` on
 * the bridge (see `browserModelsJson`); the bridge forwards the rest of the path and the query to
 * the origin. Subscription-only providers (ChatGPT/Codex, Copilot, Kimi Code, Meta) and every OAuth
 * token endpoint are not here: Pi reaches them over the guest network (WISP). Neither are OpenAI
 * ({@link BROWSER_DIRECT_MODEL_ORIGINS}) and `karst`, which Pi reaches at OpenRouter itself: pi-ai
 * sends OpenRouter's own headers only to a base URL on openrouter.ai.
 */
export const BROWSER_MODEL_ROUTES = Object.freeze({
  anthropic: Object.freeze({ origin: "https://api.anthropic.com", basePath: "" }),
  google: Object.freeze({
    origin: "https://generativelanguage.googleapis.com",
    basePath: "/v1beta",
  }),
  openrouter: Object.freeze({ origin: "https://openrouter.ai", basePath: "/api/v1" }),
  xai: Object.freeze({ origin: "https://api.x.ai", basePath: "/v1" }),
}) satisfies Readonly<Record<BrowserModelRouteProvider, BrowserModelRoute>>;

type BrowserModelProvider = BrowserModelRouteProvider;

/**
 * Provider APIs Pi calls at their built-in base URL, which the browser runtime's `fetch` sends through
 * the page's (`[HUMAN]` 2026-10-22). Pi recognizes a Sign in with ChatGPT request only at
 * `https://api.openai.com/v1` and otherwise sends fields that sign-in rejects, so OpenAI keeps that
 * URL for both its API key and its sign-in token.
 */
export const BROWSER_DIRECT_MODEL_ORIGINS = Object.freeze({ openai: "https://api.openai.com" });

/** The provider API origins the browser's fetch reaches, bridged or direct; the sandbox CSP admits them. */
export function browserModelRouteOrigins(): readonly string[] {
  return [
    ...Object.values(BROWSER_MODEL_ROUTES).map((route) => route.origin),
    ...Object.values(BROWSER_DIRECT_MODEL_ORIGINS),
  ];
}

/**
 * karstbox's login allow-list, keyed by Pi 1.7.0's exact (provider, method) ids. Excluded on
 * purpose: `github-copilot` API key (`COPILOT_GITHUB_TOKEN`), and every other Pi provider and
 * method. `test/provider-default-model.test.ts` checks that each has a default model.
 */
export const KARSTBOX_LOGINS = Object.freeze([
  ["anthropic", "api_key"],
  ["anthropic", "oauth"],
  ["openai", "api_key"],
  ["openai", "oauth"],
  ["google", "api_key"],
  ["openrouter", "api_key"],
  ["openrouter", "oauth"],
  ["karst", "api_key"],
  ["xai", "api_key"],
  ["xai", "oauth"],
  ["openai-codex", "oauth"],
  ["github-copilot", "oauth"],
  ["kimi-coding", "oauth"],
  ["meta", "oauth"],
] as const);

/**
 * Logins karstbox admits for the classifier only: the classifier providers without a chat route here. Their chat
 * models are not admitted, so they never count as the visitor's model provider. OpenRouter serves
 * both and is in {@link KARSTBOX_LOGINS}.
 */
const KARSTBOX_CLASSIFIER_LOGINS = Object.freeze([
  ["typesafe", "api_key"],
  ["vercel-ai-gateway", "api_key"],
  ["opencode", "api_key"],
  ["cloudflare-workers-ai", "api_key"],
] as const);
/**
 * `karst-replay` has no login: its registration carries a fixed key. Listed so the policy admits
 * its model while a replay is served (`HelmLaunchDependencies.replayServed`); Settings shows it no row.
 */
const KARSTBOX_REPLAY_LOGIN = Object.freeze([KARST_REPLAY_PROVIDER_ID, "api_key"] as const);
export const karstboxProviderPolicy: HelmProviderPolicy = Object.freeze({
  logins: Object.freeze([...KARSTBOX_LOGINS, ...KARSTBOX_CLASSIFIER_LOGINS, KARSTBOX_REPLAY_LOGIN]),
  refusedModels: Object.freeze(
    KARSTBOX_CLASSIFIER_LOGINS.map(([provider]) => Object.freeze({ provider })),
  ),
  // Claude Pro/Max signs in by copy code: Pi's browser login returns to its loopback callback,
  // which no browser tab reaches; copy code returns to a platform.claude.com page showing the code.
  loginChoices: Object.freeze([Object.freeze({ provider: "anthropic", option: "copy_code" })]),
});

/**
 * karstbox's logins that reach their provider only over Node networking (the browser runtime's
 * guest network over WISP): every subscription sign-in, since a subscription credential never goes
 * through the browser's `fetch` (Claude Pro/Max, ChatGPT/Codex, GitHub Copilot, Sign in with
 * ChatGPT, Kimi Code, Meta, SuperGrok/X Premium). OpenRouter's OAuth key exchange and every API key
 * go through the browser's `fetch`.
 */
const BROWSER_GUEST_NETWORK_LOGINS = Object.freeze([
  ["anthropic", "oauth"],
  ["openai-codex", "oauth"],
  ["github-copilot", "oauth"],
  ["openai", "oauth"],
  ["kimi-coding", "oauth"],
  ["meta", "oauth"],
  ["xai", "oauth"],
] as const);

/**
 * The karstbox policy on a runtime without Node networking (the browser runtime without a
 * guest network relay, `[HUMAN]` 2026-10-04): {@link BROWSER_GUEST_NETWORK_LOGINS}, the subscription-only providers' models
 * and OpenRouter's and Karst's Anthropic-format models, which go over the relay (`transportFor`, `relayRouted`),
 * are refused with `guest-network-unavailable`.
 * Anthropic's, OpenAI's and xAI's models stay: their API keys use the browser.
 */
export const karstboxProviderPolicyWithoutNodeEgress: HelmProviderPolicy = Object.freeze({
  ...karstboxProviderPolicy,
  withoutNodeEgress: Object.freeze({
    logins: BROWSER_GUEST_NETWORK_LOGINS,
    providers: Object.freeze(["openai-codex", "github-copilot", "kimi-coding", "meta"]),
    models: Object.freeze([
      Object.freeze({ provider: "openrouter", api: "anthropic-messages" }),
      Object.freeze({ provider: "karst", api: "anthropic-messages" }),
    ]),
  }),
});

/** models.json: a baseUrl-only entry per routed provider keeps Pi's built-in models (provider-composer). */
export function browserModelsJson(bridgeOrigin: string): string {
  const providers = Object.fromEntries(
    Object.entries(BROWSER_MODEL_ROUTES).map(([provider, route]) => [
      provider,
      { baseUrl: `${bridgeOrigin}/p/${provider}${route.basePath}` },
    ]),
  );
  return `${JSON.stringify({ providers })}\n`;
}

/** The page's fetch is distinct from the guest runtime's bare fetch. */
function hostFetch(): typeof fetch {
  const host = globalThis as typeof globalThis & { self?: { fetch?: typeof fetch } };
  const selected = host.self?.fetch;
  if (typeof selected !== "function") throw new Error("browser host fetch is unavailable");
  return selected.bind(host.self);
}

function hostAbortController(): AbortController {
  const host = globalThis as typeof globalThis & {
    self?: { AbortController?: typeof AbortController };
  };
  return new (host.self?.AbortController ?? AbortController)();
}

/** Hop-by-hop and transport headers the bridge never forwards; each transport sets its own. */
const DROPPED_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "keep-alive",
  "upgrade",
  "expect",
  "te",
  "trailer",
  "proxy-connection",
  "accept-encoding",
]);
/** Both fetches hand the bridge a decoded body, so the upstream framing no longer applies. */
const DROPPED_RESPONSE_HEADERS = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
]);

function forwardedHeaders(headers: Headers): Record<string, string> {
  const forwarded: Record<string, string> = {};
  for (const [name, value] of headers) {
    if (DROPPED_REQUEST_HEADERS.has(name)) continue;
    forwarded[name] = value;
  }
  return forwarded;
}

type Transport = "browser" | "guest";

/**
 * Decision 9: transport follows the credential. `anthropic` and `xai` take both an API key and a
 * subscription token. On `anthropic` an `x-api-key` request goes through the browser's fetch, a
 * Claude Pro/Max `authorization: Bearer` request through the runtime's own fetch over the guest
 * network. On `xai` no credential or an `xai-` API key bearer goes through the browser's fetch, any
 * other bearer (a SuperGrok/X Premium token) over the guest network. On both, any other shape is
 * refused, never sent through the browser. `google` and `openrouter` take an API key only
 * (OpenRouter's OAuth login mints one), so they use the browser's fetch, except an Anthropic-format
 * request (upstream `/api/v1/messages`) on `openrouter`: Pi's Anthropic client sends
 * `anthropic-version` and `anthropic-*` headers OpenRouter's browser preflight does not allow, so
 * it goes over the guest network.
 */
function transportFor(
  provider: BrowserModelProvider,
  headers: Headers,
  path: string,
): Transport | undefined {
  if (provider === "openrouter") return path === "/api/v1/messages" ? "guest" : "browser";
  if (provider === "xai") {
    const authorization = headers.get("authorization");
    if (authorization === null || /^Bearer xai-\S*$/u.test(authorization)) return "browser";
    return /^Bearer \S+$/u.test(authorization) ? "guest" : undefined;
  }
  if (provider !== "anthropic") return "browser";
  const apiKey = headers.get("x-api-key");
  const authorization = headers.get("authorization");
  if (apiKey !== null && apiKey.length > 0 && authorization === null) return "browser";
  if (authorization !== null && /^Bearer \S+$/u.test(authorization) && apiKey === null)
    return "guest";
  return undefined;
}

/**
 * The route's upstream path. OpenRouter has two built-in base URLs (`/api/v1` for chat
 * completions, `/api` for its Anthropic-format models) and models.json gives both one baseUrl, so
 * an Anthropic-format request arrives as `/api/v1/v1/messages`; it maps back to `/api/v1/messages`.
 */
function upstreamPath(provider: BrowserModelProvider, suffix: string): string {
  return provider === "openrouter" && suffix.startsWith("/api/v1/v1/")
    ? `/api/v1/${suffix.slice("/api/v1/v1/".length)}`
    : suffix;
}

/** The service process's log: its stderr, which the supervisor reports line by line to the page. */
function logToStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}

/**
 * The refusal Pi receives in place of the provider's answer: the provider-compatible JSON error
 * shape (`{type:"error", error:{type, message}}`, which Anthropic, OpenAI and Google clients all read
 * `error.message` from) carrying the KST_MODEL_ROUTE_NOT_FOUND, KST_MODEL_ROUTE_CREDENTIAL_REFUSED or KST_MODEL_PROVIDER_UNREACHABLE refusal, its reason and
 * repair. The message starts with the code, so Pi's error text shows it. The same diagnostic goes to the service process's log; that line starts with
 * `model-bridge:`, not the code, so a later exit is never attributed to it (exit-diagnostic.js).
 */
function refuse(
  status: number,
  diagnostic: ProjectDiagnosticError,
  log: (line: string) => void,
): Response {
  const params = diagnostic.repair.params as Readonly<{
    reason: BrowserModelRouteRefusalReason;
    provider?: BrowserModelProvider;
  }>;
  log(
    `model-bridge: ${diagnostic.message} [fault=${diagnostic.fault} repair=${diagnostic.repair.id} ` +
      `params=${JSON.stringify(params)}]`,
  );
  return new Response(
    JSON.stringify({
      type: "error",
      error: {
        type: "karst_model_route_refused",
        code: diagnostic.code,
        reason: params.reason,
        ...(params.provider === undefined ? {} : { provider: params.provider }),
        message: diagnostic.message,
        repair: diagnostic.repair,
      },
    }),
    { status, headers: { "content-type": "application/json", "cache-control": "no-store" } },
  );
}

function relayHeaders(upstream: Headers): Headers {
  const relayed = new Headers();
  upstream.forEach((value, name) => {
    if (!DROPPED_RESPONSE_HEADERS.has(name)) relayed.append(name, value);
  });
  if (!relayed.has("cache-control")) relayed.set("cache-control", "no-store");
  return relayed;
}

const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304]);

/**
 * Either fetch's answer, relayed. The browser's body comes from another realm, so each body is
 * pulled chunk by chunk into this realm's stream: the reader's pace sets the upstream's, and a
 * reader that goes away aborts the exchange and cancels the upstream read.
 */
function relayResponse(upstream: Response, abort: AbortController): Response {
  const reader = upstream.body?.getReader();
  const body =
    reader === undefined || NULL_BODY_STATUS.has(upstream.status)
      ? null
      : new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              const part = await reader.read();
              if (part.done) controller.close();
              else controller.enqueue(new Uint8Array(part.value));
            },
            cancel() {
              abort.abort();
              void reader.cancel().catch(() => undefined);
            },
          },
          { highWaterMark: 0 },
        );
  return new Response(body, { status: upstream.status, headers: relayHeaders(upstream.headers) });
}

export interface BrowserModelBridgeOptions {
  /** Defaults to BROWSER_MODEL_BRIDGE_PORT. */
  readonly port?: number;
  /** The browser's fetch; defaults to `self.fetch`, resolved per request. */
  readonly browserFetch?: typeof fetch;
  /** Replaces route origins, for an isolated fixture only. */
  readonly routes?: Partial<Readonly<Record<BrowserModelProvider, BrowserModelRoute>>>;
  /** The service process's log for a refusal; defaults to its stderr. */
  readonly log?: (line: string) => void;
  /** Where the bridge is served; defaults to node:http. */
  readonly endpoints?: HttpEndpoints;
  /** Whether the runtime's own fetch reaches providers (the guest transport); defaults to the platform's fact. */
  readonly nodeEgress?: boolean;
  /** The project's replay slot, read per request; absent, no replay is ever served. */
  readonly replay?: ProjectReplaySlot;
}

/**
 * Pi's model endpoints for the routed providers, as a fetch handler. `/p/<provider>/<path>?<query>`
 * is forwarded with any method, Pi's request headers and body to the provider's origin, and the
 * answer's status, headers and streamed body come back. The bridge adds no credential: Pi's own
 * request carries it.
 */
function browserModelBridgeHandler(options: BrowserModelBridgeOptions = {}): FetchHandler {
  const routes: Readonly<Record<BrowserModelProvider, BrowserModelRoute>> = {
    ...BROWSER_MODEL_ROUTES,
    ...options.routes,
  };
  const log = options.log ?? logToStderr;
  const replay = replayRouteHandler(options.replay, log);
  return async (request) => {
    const url = new URL(request.url);
    const method = request.method;
    // The replay route answers locally and forwards nothing.
    if (url.pathname === REPLAY_ROUTE_PATH || url.pathname.startsWith(`${REPLAY_ROUTE_PATH}/`))
      return replay(request);
    const match = /^\/p\/([a-z]+)(\/.*)$/u.exec(url.pathname);
    const provider =
      match !== null && Object.hasOwn(routes, match[1]!)
        ? (match[1] as BrowserModelProvider)
        : undefined;
    if (provider === undefined) {
      return refuse(
        404,
        browserModelRouteRefused(
          { reason: "unknown-route" },
          `the model bridge has no route for ${method} ${url.pathname}; choose a model from a provider the browser runtime lists`,
        ),
        log,
      );
    }
    const route = routes[provider];
    const path = upstreamPath(provider, match![2]!);
    const target = new URL(`${route.origin}${path}${url.search}`);
    const transport = transportFor(provider, request.headers, path);
    if (transport === undefined) {
      return refuse(
        401,
        browserModelRouteRefused(
          { reason: "credential-shape", provider },
          `${method} ${target.origin}${target.pathname} was not sent: ` +
            (provider === "xai"
              ? "an xAI request's credential is an authorization: Bearer token; sign in to xAI again"
              : "an Anthropic request needs exactly one credential, an x-api-key header or an " +
                "authorization: Bearer token; sign in to Anthropic again"),
        ),
        log,
      );
    }
    if (transport === "guest" && !(options.nodeEgress ?? nodeHostNetworkFacts.nodeEgress)) {
      return refuse(
        502,
        provider === "openrouter"
          ? browserModelRouteRefused(
              { reason: "model-needs-guest-network", provider },
              `${method} ${target.origin}${target.pathname} was not sent: an Anthropic-format request ` +
                "goes over the guest network, which this runtime does not have; choose a model that " +
                "is not Anthropic-format",
            )
          : browserModelRouteRefused(
              { reason: "guest-network-unavailable", provider },
              `${method} ${target.origin}${target.pathname} was not sent: a subscription token goes ` +
                "over the guest network, which this runtime does not have; sign in with an API key",
            ),
        log,
      );
    }
    const abort = transport === "browser" ? hostAbortController() : new AbortController();
    if (request.signal.aborted) abort.abort();
    else request.signal.addEventListener("abort", () => abort.abort(), { once: true });
    try {
      const read = Buffer.from(await request.arrayBuffer());
      const body = method === "GET" || method === "HEAD" ? undefined : read;
      const headers = forwardedHeaders(request.headers);
      // The runtime's own fetch: in the browser runtime it sends a Bearer to a subscription host over the
      // guest network relay (epoxy over WISP, browser-runtime web/fetch.js); on Node it is undici.
      // The page's fetch hides a redirect it does not follow (an opaque status 0), so it fails one;
      // the runtime's returns the 3xx as sent.
      const [send, redirect]: [typeof fetch, RequestRedirect] =
        transport === "browser"
          ? [options.browserFetch ?? hostFetch(), "error"]
          : [globalThis.fetch, "manual"];
      return relayResponse(
        await send(target, {
          method,
          headers,
          redirect,
          signal: abort.signal,
          ...(body === undefined ? {} : { body }),
        }),
        abort,
      );
    } catch {
      // The caller is gone: nobody reads an answer, so the exchange is cut.
      if (abort.signal.aborted) return Response.error();
      // A browser fetch reports a CORS refusal and a network failure alike, as an opaque TypeError.
      return refuse(
        502,
        browserModelRouteRefused(
          { reason: "provider-unreachable", provider },
          transport === "browser"
            ? `the browser could not complete ${method} ${target.origin}${target.pathname}: the provider's CORS ` +
                "policy refused this request from the page, or the network failed"
            : `${method} ${target.origin}${target.pathname} over the guest network failed: the relay refused the host, ` +
                "or the network failed",
        ),
        log,
      );
    }
  };
}

/**
 * The replay route (`/p/replay/`): `POST /p/replay/responses` answers from the replay the slot
 * serves at that request (`replay-route.ts`), and `POST /p/replay/result` a photo or row call's
 * recorded result; with no replay file, or one that cannot be served, it refuses with
 * KST_MODEL_ROUTE_NOT_FOUND `no-replay`, and a result request the replay cannot answer (a body over
 * `COMMAND_MAX_BYTES`, or no recorded result of a call it served in its conversation) with
 * `no-replay-result`. Any other path or method is
 * KST_MODEL_ROUTE_NOT_FOUND `unknown-route` (404).
 */
function replayRouteHandler(
  slot: ProjectReplaySlot | undefined,
  log: (line: string) => void,
): FetchHandler {
  return async (request) => {
    const opened = slot?.opened();
    const { pathname } = new URL(request.url);
    if (
      request.method !== "POST" ||
      (pathname !== REPLAY_RESPONSES_PATH && pathname !== REPLAY_RESULT_PATH)
    )
      return refuse(
        404,
        browserModelRouteRefused(
          { reason: "unknown-route" },
          `the replay route has no ${request.method} ${pathname}; Pi posts to ${REPLAY_RESPONSES_PATH}`,
        ),
        log,
      );
    if (opened === undefined || "fault" in opened)
      return refuse(
        404,
        browserModelRouteRefused(
          { reason: "no-replay" },
          opened === undefined
            ? "this project holds no replay file; choose another model"
            : `${opened.fault}; choose another model`,
        ),
        log,
      );
    if (pathname === REPLAY_RESPONSES_PATH) return opened.replay.respond(request);
    const bytes = new Uint8Array(await request.arrayBuffer());
    const answer =
      bytes.byteLength > COMMAND_MAX_BYTES
        ? { fault: `the request body is over ${String(COMMAND_MAX_BYTES)} bytes` }
        : opened.replay.result(parsedJson(bytes));
    return "result" in answer
      ? Response.json(answer.result, { headers: { "cache-control": "no-store" } })
      : refuse(404, browserModelRouteRefused({ reason: "no-replay-result" }, answer.fault), log);
  };
}

/** `bytes` as JSON, or undefined when they are not. */
function parsedJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

/**
 * The native service's replay route (D18): {@link replayRouteHandler} on a loopback listener of its
 * own at an assigned port, so it needs no exemption from the browser port's auth and works whatever
 * address `--host` binds. `baseUrl` is `karst-replay`'s.
 */
export async function startReplayListener(
  slot: ProjectReplaySlot,
  options: Pick<BrowserModelBridgeOptions, "endpoints" | "log"> = {},
): Promise<{ readonly baseUrl: string; close(): Promise<void> }> {
  const serving = await (options.endpoints ?? nodeHttpEndpoints).serve(
    { host: "127.0.0.1", port: 0 },
    replayRouteHandler(slot, options.log ?? logToStderr),
  );
  return Object.freeze({
    baseUrl: `http://127.0.0.1:${String(serving.port)}${REPLAY_ROUTE_PATH}`,
    close: () => serving.close(),
  });
}

/** Serve {@link browserModelBridgeHandler} on the guest loopback. */
export async function startBrowserModelBridge(
  options: BrowserModelBridgeOptions = {},
): Promise<{ readonly origin: string; close(): Promise<void> }> {
  const serving = await (options.endpoints ?? nodeHttpEndpoints).serve(
    { host: "127.0.0.1", port: options.port ?? BROWSER_MODEL_BRIDGE_PORT },
    browserModelBridgeHandler(options),
  );
  if (serving.port === 0) {
    await serving.close();
    throw new Error("browser model bridge did not bind a TCP port");
  }
  return Object.freeze({
    origin: `http://127.0.0.1:${String(serving.port)}`,
    close: () => serving.close(),
  });
}

/**
 * The classifier stores of a project: the launch's factory when it has one, else karstbox's
 * Pi profile under `browserProfile`, else the native locations. Only serving builds them: its one
 * client answers the controller and authoring's `resolve_target` (`ServingPortsV1.classifier`), so
 * every write is ordered by serving's one queue per path (`serializeByPath`, `@karst/classifier/files`).
 */
export function projectClassifierStores(
  project: LocatedProjectRoot,
  launch: Partial<Pick<HelmLaunchDependencies, "classifierStores" | "ambientEnv">> | undefined,
  browserProfile: BrowserRuntimeProfile | undefined,
): ClassifierStores {
  if (launch?.classifierStores !== undefined) return launch.classifierStores(project);
  return browserProfile === undefined
    ? createClassifierStores(project, launch?.ambientEnv ?? process.env)
    : browserClassifierStores(project, BROWSER_PI_AGENT_DIRECTORY);
}

function browserClassifierStores(
  project: LocatedProjectRoot,
  agentDirectory: string,
): ClassifierStores {
  return createClassifierStores(
    project,
    browserPiAmbientEnvironment(agentDirectory),
    agentDirectory,
  );
}

export interface BrowserHelmLaunchOptions extends BrowserModelBridgeOptions {
  /** Defaults to BROWSER_PI_AGENT_DIRECTORY. */
  readonly agentDirectory?: string;
}

/**
 * Browser-only lazy Pi binding: the model bridge, Pi's models.json overrides, the launch preference
 * under the Pi profile and the login allow-list. Conversations run in the shared Pi Worker, a
 * guest thread of the service process (`pi-worker-host.ts`, `browser-pi-worker-platform.ts`). It
 * needs no supervisor input. The launch always carries the bridge's replay route, so every
 * conversation's Pi registers `karst-replay` there; `replayServed` reads `options.replay`, so
 * Settings and the session's model list offer its model only while the slot serves a replay.
 */
export async function createBrowserHelmLaunch(
  profile: BrowserRuntimeProfile,
  options: BrowserHelmLaunchOptions = {},
): Promise<{ readonly launch: Partial<HelmLaunchDependencies>; close(): Promise<void> }> {
  const agentDirectory = options.agentDirectory ?? BROWSER_PI_AGENT_DIRECTORY;
  const bridge = await startBrowserModelBridge(options);
  try {
    await mkdir(agentDirectory, { recursive: true, mode: 0o700 });
    await writeFile(join(agentDirectory, "models.json"), browserModelsJson(bridge.origin), {
      mode: 0o600,
    });
  } catch (error) {
    await bridge.close();
    throw error;
  }
  let piInstalled = false;
  const ambientEnv = browserPiAmbientEnvironment(agentDirectory);
  return Object.freeze({
    launch: Object.freeze({
      ambientEnv,
      replayBaseUrl: `${bridge.origin}${REPLAY_ROUTE_PATH}`,
      replayServed: () => options.replay?.current() !== undefined,
      // Under the Pi profile, so a chosen model survives visits and a reset.
      preferences: nodeAgentProviderPreferencesStore(() => ({
        directory: agentDirectory,
        path: join(agentDirectory, "agent-provider.json"),
        browserDirectory: true,
      })),
      classifierStores: (project: LocatedProjectRoot) =>
        browserClassifierStores(project, agentDirectory),
      providerPolicy:
        (options.nodeEgress ?? nodeHostNetworkFacts.nodeEgress)
          ? karstboxProviderPolicy
          : karstboxProviderPolicyWithoutNodeEgress,
      // Session start awaits this before it attaches and spawns (helm-session.ts startOnce).
      installPi: async () => {
        await installBrowserLateImage(profile, "agent");
        piInstalled = true;
      },
      // The Pi Worker loads Pi from the installed group, so a launch before it refuses.
      spawn: (command: ProviderCommand, env: Readonly<Record<string, string>>) => {
        if (!piInstalled)
          throw new ProviderCommandError("client-missing", "browser Pi is not installed yet");
        return nodePiWorkerSpawn(command, env);
      },
      // Helm open warms the same Worker: its start installs the group first, as a Pi call's does.
      holdPi: nodePiWorkerHold,
    }),
    close: () => bridge.close(),
  });
}
