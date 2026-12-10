// The gateway half of conversations: the `/__karst/conversations*` and
// `/__karst/settings*` routes on the project browser gateway. The gateway owns HTTP (guards,
// framing, heartbeats); an injected fake port stands in for the session set.

import {
  CONVERSATION_CURSORS_HEADER,
  CONVERSATION_PATHS_V1,
  conversationCommandsPathV1,
  conversationFilePathV1,
  conversationImagePathV1,
  formatHelmEventIdV1,
  type HelmCommandRequestV1,
  type HelmCommandResponseV1,
  type HelmConversationRecordV1,
  type HelmCursorV1,
  type HelmSseRecordV1,
  type ConversationCreateRequestV1,
  type ConversationSubscriptionsRequestV1,
} from "@karst/chat/protocol";
import {
  SETTINGS_COMMANDS_PATH,
  SETTINGS_LAUNCH_PATH,
  SETTINGS_LOGIN_ANSWER_PATH,
  SETTINGS_LOGIN_PATH,
  SETTINGS_PATH,
  SETTINGS_REPLY_MAX_BYTES,
  type SettingsCommandResultV1,
  type SettingsCommandV1,
  type SettingsLoginAnswerV1,
  type SettingsLoginEventV2,
  type SettingsSnapshotV1,
} from "@karst/chat/settings-protocol";
import { initialHelmState } from "@karst/chat/state";
import { type ProjectBrowserBootstrapV1 } from "@karst/browser-shell/project-bootstrap-protocol";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProjectHelmManagementPort, ProjectHelmPort } from "../src/helm-port.js";
import type { ConversationAttachmentQuery } from "../src/helm-attachment-read.js";
import { helmAttachmentUnreadable } from "../src/diagnostics.js";
import { H3, ORDERS_USE, exact, pageSnapshot } from "./helpers/page-context.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import { projectAuthStatement, type AcceptedCollectionListing } from "../src/project-auth-start.js";
import { classifyRoute, routeRefusal } from "../src/project-route-gate.js";
import {
  createProjectBrowserGateway,
  startProjectBrowserService,
  type ProjectBrowserApplicationAuthority,
  type ProjectGatewayAuth,
} from "../src/project-browser-service.js";
import { createServedRelease } from "../src/served-release.js";
import { createAuthoringEvents } from "../src/authoring-events.js";

const enc = new TextEncoder();
const ORIGIN = "http://127.0.0.1:3000";
const CONVERSATION = "conversation-1";
const COMMANDS = conversationCommandsPathV1(CONVERSATION);

function noopApplication(): ProjectBrowserApplicationAuthority {
  return {
    async forward() {
      return new Response("application-unavailable", { status: 503 });
    },
  };
}

function shellFixture(): ProjectShellAssets {
  return new ProjectShellAssets({
    javascript: enc.encode("globalThis.__projectShell=true;"),
    stylesheet: enc.encode("[inert]{cursor:progress}"),
    uiStylesheet: enc.encode("[data-helm]{display:block}"),
    graphJavascript: enc.encode("export class Graph {}"),
    highlighterJavascript: enc.encode(
      "export async function highlightCode(){return '<pre>test</pre>'}",
    ),
    sansFontLatin: new Uint8Array([1]),
    sansFontLatinExt: new Uint8Array([2]),
    programRuntimeJavascript: enc.encode(
      "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
    ),
  });
}

function buildGateway(
  helm?: ProjectHelmPort | (() => ProjectHelmPort | undefined),
  origin = ORIGIN,
  mintClientId: () => ProjectBrowserBootstrapV1["browserClientId"] = () => `pbc1_${"1".repeat(32)}`,
  auth?: ProjectGatewayAuth,
  events = createAuthoringEvents(() => undefined),
) {
  return createProjectBrowserGateway({
    events,
    browserOrigin: origin,
    application: noopApplication(),
    shell: shellFixture(),
    mintClientId,
    ...(helm === undefined ? {} : { helm }),
    ...(auth === undefined ? {} : { auth }),
  });
}

/** A listing of `open` collections with no access rule and `ruled` with one. */
const listing = (open: readonly string[], ruled = 0) => ({ open, ruled });

/** Auth enabled with an author signed in, whose collections statement `collections` returns on each call. */
function authorAuth(
  collections: AcceptedCollectionListing | null | (() => AcceptedCollectionListing | null),
): ProjectGatewayAuth {
  return {
    handle: async () => new Response(),
    readSession: async () => ({
      kind: "session",
      userId: "u1",
      name: "User",
      email: "user@example.test",
      sessionId: "s1",
      expiresAt: Date.now() + 3_600_000,
      platformRole: "author",
      roles: [],
    }),
    mintUserAssertion: () => "assertion",
    routeGate: { classifyRoute, routeRefusal },
    statement: async () =>
      projectAuthStatement(typeof collections === "function" ? collections() : collections),
  } as unknown as ProjectGatewayAuth;
}

function browserRequest(path: string, init: RequestInit = {}, origin = ORIGIN): Request {
  const headers = new Headers(init.headers);
  headers.set("host", new URL(origin).host);
  return new Request(`${origin}${path}`, { ...init, headers });
}

function clientRequest(
  path: string,
  clientId: string,
  init: RequestInit = {},
  origin = ORIGIN,
): Request {
  const headers = new Headers(init.headers);
  headers.set("host", new URL(origin).host);
  headers.set(PROJECT_BROWSER_CLIENT_HEADER, clientId);
  return new Request(`${origin}${path}`, { ...init, headers });
}

function eventsRequest(clientId: string, headers: Record<string, string> = {}): Request {
  return clientRequest(CONVERSATION_PATHS_V1.events, clientId, {
    headers: { accept: "text/event-stream", ...headers },
  });
}

function postRequest(
  path: string,
  clientId: string,
  body: unknown,
  headers: Record<string, string> = {},
): Request {
  return clientRequest(path, clientId, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function bootstrap(
  gateway: ReturnType<typeof buildGateway>,
  origin = ORIGIN,
): Promise<ProjectBrowserBootstrapV1> {
  const response = await gateway.handle(browserRequest("/", {}, origin));
  const html = await response.text();
  const payload = /data-project-bootstrap>([^<]+)<\/script>/.exec(html)?.[1];
  if (payload === undefined) throw new Error("bootstrap fixture missing");
  return JSON.parse(payload) as ProjectBrowserBootstrapV1;
}

interface FakePort {
  readonly port: ProjectHelmPort;
  readonly openCalls: Array<{
    clientId: string;
    cursors: ReadonlyMap<string, HelmCursorV1 | null>;
  }>;
  readonly closeCalls: number[];
  readonly subscriptionCalls: Array<{
    clientId: string;
    request: ConversationSubscriptionsRequestV1;
  }>;
  readonly createCalls: Array<{ clientId: string; request: ConversationCreateRequestV1 }>;
  readonly commandCalls: Array<{
    clientId: string;
    conversationId: string;
    request: HelmCommandRequestV1;
  }>;
  readonly released: string[];
  readonly listCalls: Array<"app" | undefined>;
  push(record: HelmConversationRecordV1): void;
  throwFromSink(): void;
  /** Ends every open stream as a later stream of the same client would. */
  endStreams(): void;
}

function fakePort(
  options: {
    readonly initial?: readonly HelmConversationRecordV1[];
    readonly command?: (request: HelmCommandRequestV1) => Promise<HelmCommandResponseV1>;
    readonly open?: () => Promise<void>;
  } = {},
): FakePort {
  const openCalls: FakePort["openCalls"] = [];
  const closeCalls: number[] = [];
  const subscriptionCalls: FakePort["subscriptionCalls"] = [];
  const createCalls: FakePort["createCalls"] = [];
  const commandCalls: FakePort["commandCalls"] = [];
  const released: string[] = [];
  const listCalls: Array<"app" | undefined> = [];
  let streams: Array<{ sink: (record: HelmConversationRecordV1) => void; ended: () => void }> = [];
  const command =
    options.command ??
    (async (request) =>
      ({
        id: request.id,
        ok: true,
        command: request.command.type,
      }) satisfies HelmCommandResponseV1);
  return {
    openCalls,
    closeCalls,
    subscriptionCalls,
    createCalls,
    commandCalls,
    released,
    listCalls,
    push(record) {
      for (const stream of streams) stream.sink(record);
    },
    throwFromSink() {
      for (const stream of streams)
        stream.sink({ type: "not-a-record" } as unknown as HelmConversationRecordV1);
    },
    endStreams() {
      const ended = streams;
      streams = [];
      for (const stream of ended) stream.ended();
    },
    port: {
      async openStream(clientId, cursors, sink, ended) {
        openCalls.push({ clientId, cursors });
        await options.open?.();
        const stream = { sink, ended };
        streams = [...streams, stream];
        for (const record of options.initial ?? []) sink(record);
        let closed = 0;
        return {
          close() {
            closed += 1;
            closeCalls.push(closed);
            streams = streams.filter((entry) => entry !== stream);
          },
        };
      },
      async subscriptions(clientId, request) {
        subscriptionCalls.push({ clientId, request });
        return {
          ok: true,
          subscriptions: (request.subscribe ?? []).map((entry) => entry.conversationId),
        };
      },
      async list(kind) {
        listCalls.push(kind);
        return {
          sessions: [
            {
              id: CONVERSATION,
              preview: "hello",
              created: null,
              modified: null,
              active: false,
              persisted: true,
              busy: false,
              inUse: false,
              interrupted: false,
              policy: { refusedCommands: [] },
            },
          ],
        };
      },
      async create(clientId, request) {
        createCalls.push({ clientId, request });
        return { ok: true, conversationId: "conversation-new" };
      },
      async command(clientId, conversationId, request) {
        commandCalls.push({ clientId, conversationId, request });
        return command(request);
      },
      releaseClient(clientId) {
        released.push(clientId);
      },
    },
  };
}

interface FakeManagementPort {
  readonly port: ProjectHelmPort;
  readonly snapshotCalls: Array<{ clientId: string; conversationId: string | undefined }>;
  readonly launchCalls: string[];
  readonly commandCalls: Array<{ clientId: string; command: SettingsCommandV1 }>;
  readonly loginEventCalls: Array<{ clientId: string; attemptId: string }>;
  readonly loginAnswerCalls: Array<{ clientId: string; answer: SettingsLoginAnswerV1 }>;
}

function fakeManagementPort(): FakeManagementPort {
  const snapshotCalls: FakeManagementPort["snapshotCalls"] = [];
  const launchCalls: string[] = [];
  const commandCalls: Array<{ clientId: string; command: SettingsCommandV1 }> = [];
  const loginEventCalls: Array<{ clientId: string; attemptId: string }> = [];
  const loginAnswerCalls: Array<{ clientId: string; answer: SettingsLoginAnswerV1 }> = [];
  const port: ProjectHelmPort & ProjectHelmManagementPort = {
    ...fakePort().port,
    async settingsSnapshot(clientId, conversationId): Promise<SettingsSnapshotV1> {
      snapshotCalls.push({ clientId, conversationId });
      return {
        revision: 1,
        generation: "generation-1",
        providers: [],
        models: [],
        defaults: {},
        effectiveDefaults: {},
        route: { settings: "ok", requested: null },
        classifier: {
          settings: "ok",
          provider: "typesafe",
          model: "jev-latest",
          models: [],
          helpers: false,
          spellCheck: true,
          nextSteps: false,
          chatTitles: false,
          credential: "none",
        },
        projectSelection: null,
        launchSelection: { model: "openai-codex/gpt-6-luna", reasoning: "low" },
        running:
          conversationId === undefined
            ? { status: "stopped" }
            : { status: "running", sessionId: conversationId },
        overrides: { defaultModel: false, thinking: false },
      };
    },
    async settingsLaunch(clientId) {
      launchCalls.push(clientId);
      return {
        revision: 1,
        launchSelection: { model: "openai-codex/gpt-6-luna", reasoning: "low" },
        route: "agent",
        classifier: null,
        instructionSets: { projectDefault: [], options: [], groups: [] },
      };
    },
    async settingsCommand(clientId, command): Promise<SettingsCommandResultV1> {
      commandCalls.push({ clientId, command });
      return { revision: 1, id: command.id, ok: true, status: "saved" };
    },
    async settingsLoginEvent(clientId, attemptId): Promise<SettingsLoginEventV2> {
      loginEventCalls.push({ clientId, attemptId });
      return { revision: 2, attemptId, kind: "waiting" };
    },
    async settingsLoginAnswer(clientId, answer) {
      loginAnswerCalls.push({ clientId, answer });
      return { revision: 1, ok: true };
    },
  };
  return { port, snapshotCalls, launchCalls, commandCalls, loginEventCalls, loginAnswerCalls };
}

function snapshotRecord(
  seq = 0,
  incarnation = "inc-1",
  conversationId = CONVERSATION,
): HelmConversationRecordV1 {
  return Object.freeze({
    kind: "snapshot",
    incarnation,
    seq,
    state: initialHelmState,
    conversationId,
  });
}

function noticeRecord(
  seq: number,
  incarnation = "inc-1",
  conversationId = CONVERSATION,
): HelmConversationRecordV1 {
  const record: HelmSseRecordV1 = { kind: "action", incarnation, seq, action: { type: "started" } };
  return Object.freeze({ ...record, conversationId });
}

/** Parses `id:`/`event:`/`data:` SSE frames out of a raw chunk. Ignores comment (heartbeat) lines. */
function parseSseFrames(text: string): Array<{ id: string; event: string; data: unknown }> {
  return text
    .split("\n\n")
    .filter((chunk) => chunk.trim().length > 0 && !chunk.startsWith(":"))
    .map((chunk) => {
      const id = /^id: (.*)$/m.exec(chunk)?.[1] ?? "";
      const event = /^event: (.*)$/m.exec(chunk)?.[1] ?? "";
      const data = /^data: (.*)$/m.exec(chunk)?.[1] ?? "null";
      return { id, event, data: JSON.parse(data) as unknown };
    });
}

describe("project browser gateway conversation routes", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("without a port", () => {
    it("returns 404 for every conversation route, with or without a client id", async () => {
      const gateway = buildGateway();
      const events = await gateway.handle(
        browserRequest(CONVERSATION_PATHS_V1.events, {
          headers: { accept: "text/event-stream" },
        }),
      );
      expect(events.status).toBe(404);
      const commands = await gateway.handle(
        browserRequest(COMMANDS, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify({ id: "r1", command: { type: "abort" } }),
        }),
      );
      expect(commands.status).toBe(404);
      const collection = await gateway.handle(browserRequest(CONVERSATION_PATHS_V1.collection));
      expect(collection.status).toBe(404);
      const withClient = await gateway.handle(eventsRequest("pbc1_unknown"));
      expect(withClient.status).toBe(404);
    });
  });

  describe("client-id and phase", () => {
    it("requires a registered x-karst-project-client id once a port is present", async () => {
      const { port, openCalls } = fakePort();
      const gateway = buildGateway(port);
      const response = await gateway.handle(
        browserRequest(CONVERSATION_PATHS_V1.events, {
          headers: { accept: "text/event-stream" },
        }),
      );
      expect(response.status).toBe(403);
      await bootstrap(gateway);
      for (const request of [
        eventsRequest("pbc1_never-registered"),
        clientRequest(CONVERSATION_PATHS_V1.collection, "pbc1_never-registered"),
        postRequest(CONVERSATION_PATHS_V1.subscriptions, "pbc1_never-registered", {
          subscribe: [{ conversationId: CONVERSATION }],
        }),
        postRequest(COMMANDS, "pbc1_never-registered", { id: "r1", command: { type: "abort" } }),
      ]) {
        expect((await gateway.handle(request)).status).toBe(403);
      }
      expect(openCalls).toEqual([]);
    });

    it("refuses a route whose client ended while it waited for the Helm port", async () => {
      const fake = fakePort();
      let wired = false;
      let wire!: () => void;
      const portsWired = new Promise<void>((resolve) => {
        wire = resolve;
      });
      // A clock the case moves: the client grace of 1 s ends the document's client.
      let endClients: (() => void) | undefined;
      const gateway = createProjectBrowserGateway({
        events: createAuthoringEvents(() => undefined),
        browserOrigin: ORIGIN,
        application: noopApplication(),
        shell: shellFixture(),
        mintClientId: () => `pbc1_${"1".repeat(32)}`,
        helm: () => (wired ? fake.port : undefined),
        portsWired,
        clientGraceMs: 1_000,
        clock: {
          now: () => 0,
          schedule(_delayMs, run) {
            endClients = run;
            return () => {
              endClients = undefined;
            };
          },
        },
      });
      const browser = await bootstrap(gateway);
      const requests = [
        eventsRequest(browser.browserClientId),
        postRequest(CONVERSATION_PATHS_V1.subscriptions, browser.browserClientId, {
          subscribe: [{ conversationId: CONVERSATION }],
        }),
      ].map((request) => gateway.handle(request));
      // Both wait for the open to bind Helm; the client's grace ends it meanwhile.
      await Promise.resolve();
      endClients!();
      wired = true;
      wire();
      const responses = await Promise.all(requests);
      expect([fake.openCalls, fake.subscriptionCalls]).toEqual([[], []]);
      for (const response of responses)
        expect([response.status, await response.text()]).toEqual([403, "project-client-refused"]);
    });

    it("works while the gateway phase is not active (waiting)", async () => {
      const { port } = fakePort();
      const gateway = buildGateway(port);
      expect(gateway.phase).toBe("waiting");
      const browser = await bootstrap(gateway);
      const response = await gateway.handle(eventsRequest(browser.browserClientId));
      expect(response.status).toBe(200);
      await response.body?.cancel();
    });

    it("releases every issued client from the port on a served release reset", async () => {
      const { port, released } = fakePort();
      const events = createAuthoringEvents(() => undefined);
      const served = createServedRelease({ events });
      const gateway = buildGateway(port, undefined, undefined, undefined, events);
      const browser = await bootstrap(gateway);
      served.reset();
      expect(released).toEqual([browser.browserClientId]);
    });
  });

  describe("late-bound port resolution", () => {
    it("re-resolves a function port on every request", async () => {
      let current: ProjectHelmPort | undefined;
      const gateway = buildGateway(() => current);
      const browser = await bootstrap(gateway);
      const before = await gateway.handle(eventsRequest(browser.browserClientId));
      expect(before.status).toBe(404);
      current = fakePort().port;
      const after = await gateway.handle(eventsRequest(browser.browserClientId));
      expect(after.status).toBe(200);
      await after.body?.cancel();
    });
  });

  describe("GET events (SSE)", () => {
    it("requires text/event-stream in Accept", async () => {
      const { port } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const response = await gateway.handle(
        clientRequest(CONVERSATION_PATHS_V1.events, browser.browserClientId),
      );
      expect(response.status).toBe(406);
    });

    it("streams each conversation's records tagged with its id, framed with cursors", async () => {
      const snapshot = snapshotRecord(0);
      const { port, openCalls, push } = fakePort({ initial: [snapshot] });
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const response = await gateway.handle(eventsRequest(browser.browserClientId));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/event-stream");
      expect(response.headers.get("cache-control")).toBe("no-store");
      // Without the cursors header the client's set is empty.
      expect(openCalls).toEqual([{ clientId: browser.browserClientId, cursors: new Map() }]);

      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      const first = await reader.read();
      expect(parseSseFrames(decoder.decode(first.value))).toEqual([
        {
          id: formatHelmEventIdV1({ incarnation: "inc-1", seq: 0 }),
          event: "snapshot",
          data: JSON.parse(JSON.stringify(snapshot)),
        },
      ]);

      const other = snapshotRecord(0, "inc-2", "conversation-2");
      push(other);
      const pushed = noticeRecord(1);
      push(pushed);
      let text = "";
      while (parseSseFrames(text).length < 2) text += decoder.decode((await reader.read()).value);
      expect(parseSseFrames(text)).toEqual([
        { id: "inc-2.0", event: "snapshot", data: JSON.parse(JSON.stringify(other)) },
        { id: "inc-1.1", event: "action", data: JSON.parse(JSON.stringify(pushed)) },
      ]);
      await reader.cancel();
    });

    it("passes the cursors header to the port as the complete set; an empty cursor asks for a snapshot", async () => {
      const { port, openCalls } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const response = await gateway.handle(
        eventsRequest(browser.browserClientId, {
          [CONVERSATION_CURSORS_HEADER]: `${CONVERSATION}=inc-1.7,a%2Cb=`,
        }),
      );
      expect(response.status).toBe(200);
      expect(openCalls).toEqual([
        {
          clientId: browser.browserClientId,
          cursors: new Map([
            [CONVERSATION, { incarnation: "inc-1", seq: 7 }],
            ["a,b", null],
          ]),
        },
      ]);
      await response.body?.cancel();
    });

    it("refuses a malformed cursors header with 400 and KST_HELM_COMMAND_REFUSED before opening a stream", async () => {
      const { port, openCalls } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      for (const header of ["", "a=x", "a=inc.1,a=", "=inc.1"]) {
        const response = await gateway.handle(
          eventsRequest(browser.browserClientId, { [CONVERSATION_CURSORS_HEADER]: header }),
        );
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          ok: false,
          failure: {
            kind: "diagnostic",
            diagnostic: {
              code: "KST_HELM_COMMAND_REFUSED",
              repair: { params: { reason: "malformed" } },
            },
          },
        });
      }
      expect(openCalls).toEqual([]);
    });

    it("sends a comment heartbeat every 15s and clears it on cancel", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const { port } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const response = await gateway.handle(eventsRequest(browser.browserClientId));
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
      vi.advanceTimersByTime(15_000);
      const chunk = await reader.read();
      expect(decoder.decode(chunk.value)).toBe(": \n\n");
      await reader.cancel();
      // Cancel must clear the interval; advancing further must not enqueue into a closed stream.
      vi.advanceTimersByTime(60_000);
      vi.useRealTimers();
    });

    it("closes the port stream exactly once on cancel, even while the open is pending", async () => {
      const { port, closeCalls } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const response = await gateway.handle(eventsRequest(browser.browserClientId));
      const reader = response.body!.getReader();
      await reader.cancel();
      await vi.waitFor(() => expect(closeCalls).toEqual([1]));

      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const slow = fakePort({ open: () => held });
      const slowGateway = buildGateway(slow.port);
      const slowBrowser = await bootstrap(slowGateway);
      const pending = await slowGateway.handle(eventsRequest(slowBrowser.browserClientId));
      const cancelled = pending.body!.cancel();
      release();
      await cancelled;
      await vi.waitFor(() => expect(slow.closeCalls).toEqual([1]));
    });

    it("ends the response when the port ends the stream (a later stream of the client replaced it)", async () => {
      const { port, endStreams, closeCalls } = fakePort({ initial: [snapshotRecord(0)] });
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const response = await gateway.handle(eventsRequest(browser.browserClientId));
      const reader = response.body!.getReader();
      await reader.read();
      endStreams();
      expect(await reader.read()).toMatchObject({ done: true });
      expect(closeCalls).toEqual([1]);
    });

    it("fails the open as a stream error when the port rejects it", async () => {
      const { port } = fakePort({
        open: async () => {
          throw new Error("service closing");
        },
      });
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const response = await gateway.handle(eventsRequest(browser.browserClientId));
      await expect(response.body!.getReader().read()).rejects.toThrow("service closing");
    });

    it("ends the stream with an error when a record fails to encode, without throwing into the port", async () => {
      const { port, throwFromSink, closeCalls } = fakePort({ initial: [snapshotRecord(0)] });
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const response = await gateway.handle(eventsRequest(browser.browserClientId));
      const reader = response.body!.getReader();
      await reader.read();
      expect(() => throwFromSink()).not.toThrow();
      // The browser sees the stream fail and reconnects, instead of silently missing an input.
      await expect(reader.read()).rejects.toThrow();
      expect(closeCalls).toEqual([1]);
    });

    it("ends the stream with an error when the initial snapshot fails to encode", async () => {
      const bad = {
        ...snapshotRecord(0),
        state: { ...initialHelmState, notices: [{ kind: "bogus" }] },
      };
      const { port, closeCalls } = fakePort({
        initial: [bad as unknown as HelmConversationRecordV1],
      });
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const response = await gateway.handle(eventsRequest(browser.browserClientId));
      await expect(response.body!.getReader().read()).rejects.toThrow();
      await vi.waitFor(() => expect(closeCalls).toEqual([1]));
    });

    it("does not throw into the port when the sink fires after the stream is cancelled", async () => {
      const { port, push } = fakePort({ initial: [snapshotRecord(0)] });
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const response = await gateway.handle(eventsRequest(browser.browserClientId));
      const reader = response.body!.getReader();
      await reader.read();
      await reader.cancel();
      expect(() => push(noticeRecord(9))).not.toThrow();
    });
  });

  describe("subscriptions and the collection", () => {
    it("forwards a decoded subscription change for the requesting client and returns the port's reply", async () => {
      const { port, subscriptionCalls } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const request = {
        subscribe: [{ conversationId: CONVERSATION, lastEventId: "inc-1.3" }],
        unsubscribe: ["other"],
      };
      const response = await gateway.handle(
        postRequest(CONVERSATION_PATHS_V1.subscriptions, browser.browserClientId, request),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ ok: true, subscriptions: [CONVERSATION] });
      expect(subscriptionCalls).toEqual([{ clientId: browser.browserClientId, request }]);
    });

    it("refuses malformed subscription requests with 400 before the port, and a missing Origin with 403", async () => {
      const { port, subscriptionCalls } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      for (const body of [
        "{not json",
        { subscribe: [{ conversationId: "a" }], unsubscribe: ["a"] },
        { subscribe: [{ conversationId: ".." }] },
        { unsubscribe: Array.from({ length: 257 }, (_, n) => `c${String(n)}`) },
        { subscribe: [{ conversationId: "a" }, { conversationId: "a" }] },
      ]) {
        const response = await gateway.handle(
          postRequest(CONVERSATION_PATHS_V1.subscriptions, browser.browserClientId, body),
        );
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          ok: false,
          error: { code: "KST_HELM_COMMAND_REFUSED", repair: { params: { reason: "malformed" } } },
        });
      }
      const noOrigin = postRequest(CONVERSATION_PATHS_V1.subscriptions, browser.browserClientId, {
        unsubscribe: ["a"],
      });
      noOrigin.headers.delete("origin");
      expect((await gateway.handle(noOrigin)).status).toBe(403);
      expect(subscriptionCalls).toEqual([]);
    });

    it("lists the catalogue on GET and creates on POST, replying the new id", async () => {
      const { port, createCalls } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const listed = await gateway.handle(
        clientRequest(CONVERSATION_PATHS_V1.collection, browser.browserClientId),
      );
      expect(listed.status).toBe(200);
      expect(await listed.json()).toMatchObject({
        sessions: [{ id: CONVERSATION, preview: "hello" }],
      });
      const created = await gateway.handle(
        postRequest(CONVERSATION_PATHS_V1.collection, browser.browserClientId, {
          id: "c1",
          kind: "helm",
        }),
      );
      expect(created.status).toBe(200);
      expect(await created.json()).toEqual({ ok: true, conversationId: "conversation-new" });
      expect(createCalls).toEqual([
        { clientId: browser.browserClientId, request: { id: "c1", kind: "helm" } },
      ]);
      const bad = await gateway.handle(
        postRequest(CONVERSATION_PATHS_V1.collection, browser.browserClientId, {
          id: "c2",
          kind: "program",
        }),
      );
      expect(bad.status).toBe(400);
      expect(createCalls).toHaveLength(1);
    });

    it("lists application chats only for ?kind=app and refuses any other query before the port", async () => {
      const { port, listCalls, createCalls } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const listed = await gateway.handle(
        clientRequest(`${CONVERSATION_PATHS_V1.collection}?kind=app`, browser.browserClientId),
      );
      expect(listed.status).toBe(200);
      for (const query of ["?kind=dev", "?kind=app&kind=app", "?other=1", "?kind="]) {
        const refused = await gateway.handle(
          clientRequest(`${CONVERSATION_PATHS_V1.collection}${query}`, browser.browserClientId),
        );
        expect(refused.status).toBe(400);
        expect(await refused.json()).toMatchObject({
          ok: false,
          error: { code: "KST_HELM_COMMAND_REFUSED", repair: { params: { reason: "malformed" } } },
        });
      }
      expect(
        await (
          await gateway.handle(
            clientRequest(CONVERSATION_PATHS_V1.collection, browser.browserClientId),
          )
        ).json(),
      ).toMatchObject({ sessions: [{ id: CONVERSATION }] });
      expect(listCalls).toEqual(["app", undefined]);
      // An application chat opens through the same collection POST.
      const opened = await gateway.handle(
        postRequest(CONVERSATION_PATHS_V1.collection, browser.browserClientId, {
          id: "c3",
          kind: "app",
          name: "support",
          route: "agent",
          instructions: "Be brief.",
        }),
      );
      expect(opened.status).toBe(200);
      expect(createCalls).toEqual([
        {
          clientId: browser.browserClientId,
          request: {
            id: "c3",
            kind: "app",
            name: "support",
            route: "agent",
            instructions: "Be brief.",
          },
        },
      ]);
    });
  });

  describe("POST commands", () => {
    function commandRequest(
      clientId: string,
      body: unknown,
      headers: Record<string, string> = {},
      path = COMMANDS,
    ): Request {
      return postRequest(path, clientId, body, headers);
    }

    it("refuses a POST with a missing or mismatched Origin", async () => {
      const { port, commandCalls } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const request = commandRequest(browser.browserClientId, {
        id: "r1",
        command: { type: "abort" },
      });
      request.headers.delete("origin");
      expect((await gateway.handle(request)).status).toBe(403);
      const response = await gateway.handle(
        commandRequest(
          browser.browserClientId,
          { id: "r1", command: { type: "abort" } },
          { origin: "http://evil.example:3000" },
        ),
      );
      expect(response.status).toBe(403);
      expect(commandCalls).toHaveLength(0);
    });

    it("routes only canonical commands paths: a non-canonical encoding is not a conversation route", async () => {
      const { port, commandCalls } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      for (const path of [
        "/__karst/conversations/a%2fb/commands",
        "/__karst/conversations/%2E%2E/commands",
        "/__karst/conversations//commands",
        "/__karst/conversations/a/b/commands",
      ]) {
        const response = await gateway.handle(
          commandRequest(
            browser.browserClientId,
            { id: "r1", command: { type: "abort" } },
            {},
            path,
          ),
        );
        expect(response.status).not.toBe(200);
      }
      expect(commandCalls).toEqual([]);
      const encoded = conversationCommandsPathV1("a/b");
      expect(
        (
          await gateway.handle(
            commandRequest(
              browser.browserClientId,
              { id: "r1", command: { type: "abort" } },
              {},
              encoded,
            ),
          )
        ).status,
      ).toBe(200);
      expect(commandCalls.map((call) => call.conversationId)).toEqual(["a/b"]);
    });

    it("refuses a not-allowlisted command (bash) with KST_HELM_COMMAND_REFUSED", async () => {
      const { port, commandCalls } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const response = await gateway.handle(
        commandRequest(browser.browserClientId, {
          id: "r1",
          command: { type: "bash", cmd: "rm -rf /" },
        }),
      );
      expect(response.status).toBe(400);
      const body = (await response.json()) as HelmCommandResponseV1;
      expect(body).toMatchObject({
        id: "r1",
        ok: false,
        failure: {
          kind: "diagnostic",
          diagnostic: {
            code: "KST_HELM_COMMAND_REFUSED",
            fault: "user",
            repair: {
              id: "send-allowlisted-helm-command",
              params: { reason: "not-allowlisted", command: "bash" },
            },
          },
        },
      });
      expect(commandCalls).toHaveLength(0);
    });

    it("refuses an oversize request with 413 and KST_HELM_COMMAND_REFUSED", async () => {
      const { port, commandCalls } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const huge = "x".repeat(64 * 1024);
      const response = await gateway.handle(
        commandRequest(browser.browserClientId, {
          id: "r1",
          command: { type: "prompt", message: huge },
        }),
      );
      expect(response.status).toBe(413);
      const body = (await response.json()) as HelmCommandResponseV1;
      expect(body).toMatchObject({
        ok: false,
        failure: {
          kind: "diagnostic",
          diagnostic: {
            code: "KST_HELM_COMMAND_REFUSED",
            repair: { params: { reason: "oversize" } },
          },
        },
      });
      expect(commandCalls).toHaveLength(0);
    });

    it("forwards a prompt whose page context is larger than a command, as a typed object", async () => {
      const { port, commandCalls } = fakePort({
        command: async (request) => ({ id: request.id, ok: true, command: "prompt" }),
      });
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const pageContext = pageSnapshot({
        elements: Array.from({ length: 400 }, (_, at) => ({
          resolution: exact(H3, ORDERS_USE),
          text: `row ${String(at)} ${"x".repeat(150)}`,
        })),
      });
      expect(JSON.stringify(pageContext).length).toBeGreaterThan(64 * 1024);
      const response = await gateway.handle(
        commandRequest(browser.browserClientId, {
          id: "r1",
          command: { type: "prompt", message: "rename", pageContext },
        }),
      );
      expect(response.status).toBe(200);
      expect(commandCalls).toEqual([
        {
          clientId: browser.browserClientId,
          conversationId: CONVERSATION,
          request: { id: "r1", command: { type: "prompt", message: "rename", pageContext } },
        },
      ]);
    });

    it("refuses malformed JSON with 400 and KST_HELM_COMMAND_REFUSED", async () => {
      const { port, commandCalls } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const response = await gateway.handle(commandRequest(browser.browserClientId, "{not json"));
      expect(response.status).toBe(400);
      const body = (await response.json()) as HelmCommandResponseV1;
      expect(body).toMatchObject({
        ok: false,
        failure: {
          kind: "diagnostic",
          diagnostic: {
            code: "KST_HELM_COMMAND_REFUSED",
            repair: { params: { reason: "malformed" } },
          },
        },
      });
      expect(commandCalls).toHaveLength(0);
    });

    it.each([
      [
        "answers with a record the wire codec refuses",
        async (request: HelmCommandRequestV1) =>
          ({
            id: request.id,
            ok: false,
            failure: { kind: "pi", command: "abort", error: "e".repeat(5000) },
          }) as HelmCommandResponseV1,
      ],
      [
        "throws",
        async (): Promise<HelmCommandResponseV1> => {
          throw new Error("port broke its contract");
        },
      ],
    ])(
      "answers a coded KST_RUNTIME_OPERATION_FAILED when the port %s, never an uncoded 500",
      async (_, command) => {
        const { port } = fakePort({ command });
        const gateway = buildGateway(port);
        const browser = await bootstrap(gateway);
        const response = await gateway.handle(
          commandRequest(browser.browserClientId, { id: "r1", command: { type: "abort" } }),
        );
        expect(response.status).toBe(500);
        expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
        expect(await response.json()).toMatchObject({
          id: "r1",
          ok: false,
          failure: {
            kind: "diagnostic",
            diagnostic: {
              code: "KST_RUNTIME_OPERATION_FAILED",
              repair: { params: { component: "helm-session" } },
            },
          },
        });
      },
    );

    it("forwards an allowlisted command with its conversation and client to the port and returns its response", async () => {
      const returned: HelmCommandResponseV1 = { id: "r1", ok: true, command: "abort" };
      const { port, commandCalls } = fakePort({ command: async () => returned });
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      const response = await gateway.handle(
        commandRequest(browser.browserClientId, {
          id: "r1",
          command: { type: "abort" },
        }),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual(returned);
      expect(commandCalls).toEqual([
        {
          clientId: browser.browserClientId,
          conversationId: CONVERSATION,
          request: { id: "r1", command: { type: "abort" } },
        },
      ]);
    });

    it("forwards only the closed source-list and editor-dismiss command shapes", async () => {
      const { port, commandCalls } = fakePort();
      const gateway = buildGateway(port);
      const browser = await bootstrap(gateway);
      for (const command of [
        { type: "source_list", request: { pathPrefix: "src/", limit: 20 } },
        { type: "dismiss_editor_request", id: "editor-1" },
      ]) {
        const response = await gateway.handle(
          commandRequest(browser.browserClientId, { id: "r1", command }),
        );
        expect(response.status).toBe(200);
      }
      expect(commandCalls.map((call) => call.request.command)).toStrictEqual([
        { type: "source_list", request: { pathPrefix: "src/", limit: 20 } },
        { type: "dismiss_editor_request", id: "editor-1" },
      ]);
      const extra = await gateway.handle(
        commandRequest(browser.browserClientId, {
          id: "r2",
          command: { type: "source_list", request: { pathPrefix: "src/", tool: "bash" } },
        }),
      );
      expect(extra.status).toBe(400);
      expect(commandCalls).toHaveLength(2);
    });
  });

  describe("settings management routes", () => {
    function settingsPostRequest(
      clientId: string,
      path: string,
      body: unknown,
      headers: Record<string, string> = {},
    ): Request {
      return clientRequest(path, clientId, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
    }

    it("reads settings for an optional conversation and forwards apply with the conversation it names", async () => {
      const management = fakeManagementPort();
      const gateway = buildGateway(management.port);
      const browser = await bootstrap(gateway);
      const named = await gateway.handle(
        clientRequest(
          `${SETTINGS_PATH}?conversationId=${encodeURIComponent("a b")}`,
          browser.browserClientId,
        ),
      );
      expect(named.status).toBe(200);
      expect(await named.json()).toMatchObject({
        running: { status: "running", sessionId: "a b" },
      });
      const project = await gateway.handle(clientRequest(SETTINGS_PATH, browser.browserClientId));
      expect(await project.json()).toMatchObject({ running: { status: "stopped" } });
      for (const query of [
        "?conversationId=a&conversationId=b",
        "?conversationId=..",
        "?conversationId=",
        "?other=1",
      ]) {
        const refused = await gateway.handle(
          clientRequest(`${SETTINGS_PATH}${query}`, browser.browserClientId),
        );
        expect(refused.status).toBe(400);
      }
      expect(management.snapshotCalls).toEqual([
        { clientId: browser.browserClientId, conversationId: "a b" },
        { clientId: browser.browserClientId, conversationId: undefined },
      ]);
      const launch = await gateway.handle(
        clientRequest(SETTINGS_LAUNCH_PATH, browser.browserClientId),
      );
      expect(launch.status).toBe(200);
      expect(await launch.json()).toEqual({
        revision: 1,
        launchSelection: { model: "openai-codex/gpt-6-luna", reasoning: "low" },
        route: "agent",
        classifier: null,
        instructionSets: { projectDefault: [], options: [], groups: [] },
      });
      expect(
        (
          await gateway.handle(
            clientRequest(`${SETTINGS_LAUNCH_PATH}?conversationId=a`, browser.browserClientId),
          )
        ).status,
      ).toBe(400);
      expect(
        (
          await gateway.handle(
            settingsPostRequest(browser.browserClientId, SETTINGS_LAUNCH_PATH, {}),
          )
        ).status,
      ).toBe(405);
      expect(management.launchCalls).toEqual([browser.browserClientId]);
      expect(management.snapshotCalls).toHaveLength(2);
      const applied = await gateway.handle(
        settingsPostRequest(browser.browserClientId, SETTINGS_COMMANDS_PATH, {
          revision: 1,
          id: "apply-1",
          op: "apply",
          conversationId: CONVERSATION,
          expectedGeneration: "generation-1",
        }),
      );
      expect(applied.status).toBe(200);
      const unnamed = await gateway.handle(
        settingsPostRequest(browser.browserClientId, SETTINGS_COMMANDS_PATH, {
          revision: 1,
          id: "apply-2",
          op: "apply",
        }),
      );
      expect(unnamed.status).toBe(400);
      expect(management.commandCalls).toEqual([
        {
          clientId: browser.browserClientId,
          command: {
            revision: 1,
            id: "apply-1",
            op: "apply",
            conversationId: CONVERSATION,
            expectedGeneration: "generation-1",
          },
        },
      ]);
    });

    it("adds the auth statement and collection names to settings only with auth enabled", async () => {
      const off = buildGateway(fakeManagementPort().port);
      const offBody = await (
        await off.handle(clientRequest(SETTINGS_PATH, (await bootstrap(off)).browserClientId))
      ).text();
      expect(offBody).not.toContain('"auth":');

      const on = buildGateway(
        fakeManagementPort().port,
        ORIGIN,
        undefined,
        authorAuth(listing(["orders", "users"], 1)),
      );
      const response = await on.handle(
        clientRequest(SETTINGS_PATH, (await bootstrap(on)).browserClientId),
      );
      expect(response.status).toBe(200);
      const onBody = (await response.json()) as SettingsSnapshotV1;
      expect(onBody.auth?.collections).toEqual({ open: ["orders", "users"], ruled: 1 });
      expect(onBody.auth?.lines).toEqual(projectAuthStatement(listing([])).lines);
      // The rest of the payload is the auth-disabled payload.
      const { auth: _auth, ...rest } = onBody;
      expect(JSON.stringify(rest)).toBe(offBody);

      const unread = buildGateway(fakeManagementPort().port, ORIGIN, undefined, authorAuth(null));
      const unreadBody = (await (
        await unread.handle(clientRequest(SETTINGS_PATH, (await bootstrap(unread)).browserClientId))
      ).json()) as SettingsSnapshotV1;
      expect(unreadBody.auth?.collections).toBeNull();
      expect(unreadBody.auth?.lines).toEqual(onBody.auth?.lines);

      // A project with 600 collections still reads: the names are capped and the rest counted.
      const names = Array.from({ length: 600 }, (_, index) => `collection-${String(index)}`);
      const many = buildGateway(
        fakeManagementPort().port,
        ORIGIN,
        undefined,
        authorAuth(listing(names, 2)),
      );
      const manyResponse = await many.handle(
        clientRequest(SETTINGS_PATH, (await bootstrap(many)).browserClientId),
      );
      expect(manyResponse.status).toBe(200);
      const manyBody = (await manyResponse.json()) as SettingsSnapshotV1;
      expect(manyBody.auth?.collections).toEqual({ open: names.slice(0, 200), ruled: 2 });
      expect(manyBody.auth?.omitted).toBe(400);
      expect(manyBody.providers).toEqual([]);
    });

    it("reads the accepted collections on each settings request, for no rule, some rules and all rules", async () => {
      let current: AcceptedCollectionListing = listing(["orders", "users"]);
      const gateway = buildGateway(
        fakeManagementPort().port,
        ORIGIN,
        undefined,
        authorAuth(() => current),
      );
      const { browserClientId } = await bootstrap(gateway);
      const collections = async () =>
        (
          (await (
            await gateway.handle(clientRequest(SETTINGS_PATH, browserClientId))
          ).json()) as SettingsSnapshotV1
        ).auth?.collections;
      expect(await collections()).toEqual({ open: ["orders", "users"], ruled: 0 });
      current = listing(["users"], 1);
      expect(await collections()).toEqual({ open: ["users"], ruled: 1 });
      current = listing([], 2);
      expect(await collections()).toEqual({ open: [], ruled: 2 });
    });

    it("serves a snapshot up to the shared reply bound and refuses a larger one with KST_HELM_COMMAND_REFUSED", async () => {
      const management = fakeManagementPort();
      const port = management.port as ProjectHelmPort & ProjectHelmManagementPort;
      const read = port.settingsSnapshot.bind(port);
      let count = 0;
      port.settingsSnapshot = async (clientId, conversationId) => ({
        ...(await read(clientId, conversationId)),
        models: Array.from({ length: count }, (_, index) => ({
          provider: "openrouter",
          id: `vendor/model-${index}-preview`,
          name: `Vendor: Model ${index} Preview`,
          thinkingLevels: ["off", "minimal", "low", "medium", "high"],
        })),
      });
      const gateway = buildGateway(management.port);
      const browser = await bootstrap(gateway);
      // A full Pi catalogue (1,614 models on 2026-10-21) fits the bound.
      count = 1614;
      const catalogue = await gateway.handle(clientRequest(SETTINGS_PATH, browser.browserClientId));
      const body = await catalogue.text();
      expect(catalogue.status).toBe(200);
      expect(new TextEncoder().encode(body).byteLength).toBeLessThanOrEqual(
        SETTINGS_REPLY_MAX_BYTES,
      );
      count = Math.ceil(SETTINGS_REPLY_MAX_BYTES / (body.length / 1614));
      const oversized = await gateway.handle(clientRequest(SETTINGS_PATH, browser.browserClientId));
      expect(oversized.status).toBe(500);
      expect(await oversized.json()).toMatchObject({
        ok: false,
        error: { code: "KST_HELM_COMMAND_REFUSED" },
      });
    });

    it("returns no-store 404s when the settings port is unavailable", async () => {
      const gateway = buildGateway(() => undefined);
      const responses = await Promise.all([
        gateway.handle(browserRequest(SETTINGS_PATH)),
        gateway.handle(
          browserRequest(SETTINGS_COMMANDS_PATH, {
            method: "POST",
            headers: { origin: ORIGIN },
            body: "{}",
          }),
        ),
        gateway.handle(browserRequest(`${SETTINGS_LOGIN_PATH}?attemptId=attempt-1`)),
        gateway.handle(
          browserRequest(SETTINGS_LOGIN_ANSWER_PATH, {
            method: "POST",
            headers: { origin: ORIGIN },
            body: "{}",
          }),
        ),
      ]);
      expect(responses.map((response) => response.status)).toEqual([404, 404, 404, 404]);
      expect(responses.map((response) => response.headers.get("cache-control"))).toEqual([
        "no-store",
        "no-store",
        "no-store",
        "no-store",
      ]);
    });

    it("checks Host, Origin, and issued client identity before calling the settings port", async () => {
      const management = fakeManagementPort();
      const gateway = buildGateway(management.port);
      const browser = await bootstrap(gateway);

      const missingClient = await gateway.handle(browserRequest(SETTINGS_PATH));
      const unknownClient = await gateway.handle(
        clientRequest(SETTINGS_PATH, "pbc1_never-registered"),
      );
      const wrongHostRequest = clientRequest(SETTINGS_PATH, browser.browserClientId);
      wrongHostRequest.headers.set("host", "evil.example:3000");
      const wrongHost = await gateway.handle(wrongHostRequest);
      const wrongReadOrigin = await gateway.handle(
        clientRequest(SETTINGS_PATH, browser.browserClientId, {
          headers: { origin: "http://evil.example:3000" },
        }),
      );
      const missingPostOrigin = await gateway.handle(
        clientRequest(SETTINGS_COMMANDS_PATH, browser.browserClientId, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ revision: 1, id: "save-route-1", op: "save-route", route: null }),
        }),
      );
      const wrongPostOrigin = await gateway.handle(
        settingsPostRequest(
          browser.browserClientId,
          SETTINGS_COMMANDS_PATH,
          { revision: 1, id: "save-route-2", op: "save-route", route: null },
          { origin: "http://evil.example:3000" },
        ),
      );

      expect([
        missingClient.status,
        unknownClient.status,
        wrongHost.status,
        wrongReadOrigin.status,
        missingPostOrigin.status,
        wrongPostOrigin.status,
      ]).toEqual([403, 403, 403, 403, 403, 403]);
      expect(management.snapshotCalls).toEqual([]);
      expect(management.commandCalls).toEqual([]);
    });

    it("rejects oversized commands and invalid private answers before their port callbacks", async () => {
      const management = fakeManagementPort();
      const gateway = buildGateway(management.port);
      const browser = await bootstrap(gateway);

      const oversizedCommand = await gateway.handle(
        settingsPostRequest(
          browser.browserClientId,
          SETTINGS_COMMANDS_PATH,
          " ".repeat(8 * 1024 + 1),
        ),
      );
      const invalidCommand = await gateway.handle(
        settingsPostRequest(browser.browserClientId, SETTINGS_COMMANDS_PATH, {
          revision: 1,
          id: "login-1",
          op: "start-login",
          provider: "provider-1",
          loginType: "oauth",
          extra: "not-in-the-command-codec",
        }),
      );
      const invalidAnswer = await gateway.handle(
        settingsPostRequest(browser.browserClientId, SETTINGS_LOGIN_ANSWER_PATH, {
          revision: 1,
          attemptId: "attempt-1",
          promptId: "prompt-1",
          value: "answer-value",
          cancelled: true,
        }),
      );

      expect([oversizedCommand.status, invalidCommand.status, invalidAnswer.status]).toEqual([
        413, 400, 400,
      ]);
      expect(
        [oversizedCommand, invalidCommand, invalidAnswer].map((response) =>
          response.headers.get("cache-control"),
        ),
      ).toEqual(["no-store", "no-store", "no-store"]);
      expect(management.commandCalls).toEqual([]);
      expect(management.loginAnswerCalls).toEqual([]);
    });

    it("returns safe no-store JSON and scopes private login reads and answers to the requesting client", async () => {
      const management = fakeManagementPort();
      let clientNumber = 0;
      const gateway = buildGateway(management.port, ORIGIN, () => {
        clientNumber += 1;
        return `pbc1_${String(clientNumber).padStart(32, "0")}` as ProjectBrowserBootstrapV1["browserClientId"];
      });
      const initiatingClient = await bootstrap(gateway);
      const otherClient = await bootstrap(gateway);

      const snapshot = await gateway.handle(
        clientRequest(SETTINGS_PATH, initiatingClient.browserClientId),
      );
      expect(snapshot.status).toBe(200);
      expect(snapshot.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(snapshot.headers.get("cache-control")).toBe("no-store");
      expect(await snapshot.json()).toMatchObject({ revision: 1, generation: "generation-1" });

      const command = { revision: 1, id: "save-route-1", op: "save-route", route: null } as const;
      const commandResponse = await gateway.handle(
        settingsPostRequest(otherClient.browserClientId, SETTINGS_COMMANDS_PATH, command),
      );
      expect(commandResponse.status).toBe(200);
      expect(commandResponse.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(commandResponse.headers.get("cache-control")).toBe("no-store");
      expect(await commandResponse.json()).toMatchObject({
        revision: 1,
        id: "save-route-1",
        ok: true,
      });

      const loginEvent = await gateway.handle(
        clientRequest(
          `${SETTINGS_LOGIN_PATH}?attemptId=attempt-1`,
          initiatingClient.browserClientId,
        ),
      );
      expect(loginEvent.status).toBe(200);
      expect(loginEvent.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(loginEvent.headers.get("cache-control")).toBe("no-store");
      expect(await loginEvent.json()).toEqual({
        revision: 2,
        attemptId: "attempt-1",
        kind: "waiting",
      });

      const answer: SettingsLoginAnswerV1 = {
        revision: 1,
        attemptId: "attempt-1",
        promptId: "prompt-1",
        value: "answer-value",
      };
      const answerResponse = await gateway.handle(
        settingsPostRequest(initiatingClient.browserClientId, SETTINGS_LOGIN_ANSWER_PATH, answer),
      );
      expect(answerResponse.status).toBe(200);
      expect(answerResponse.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(answerResponse.headers.get("cache-control")).toBe("no-store");
      const answerBody = await answerResponse.text();
      expect(answerBody).not.toContain(answer.value);
      expect(JSON.parse(answerBody)).toEqual({ revision: 1, ok: true });

      expect(management.snapshotCalls).toEqual([
        { clientId: initiatingClient.browserClientId, conversationId: undefined },
      ]);
      expect(management.commandCalls).toEqual([{ clientId: otherClient.browserClientId, command }]);
      expect(management.loginEventCalls).toEqual([
        { clientId: initiatingClient.browserClientId, attemptId: "attempt-1" },
      ]);
      expect(management.loginAnswerCalls).toEqual([
        { clientId: initiatingClient.browserClientId, answer },
      ]);
    });
  });

  describe("real bind", () => {
    it("serves the conversation routes over a real HTTP listener", async () => {
      const port = await reserveLoopbackPort();
      const origin = `http://127.0.0.1:${port}`;
      const returned: HelmCommandResponseV1 = { id: "r1", ok: true, command: "abort" };
      const { port: helmPort } = fakePort({
        initial: [snapshotRecord(0)],
        command: async () => returned,
      });
      const gateway = buildGateway(helmPort, origin);
      const service = await startProjectBrowserService({ gateway, port });
      try {
        const bootstrapResponse = await fetch(service.browserUrl);
        const html = await bootstrapResponse.text();
        const payload = /data-project-bootstrap>([^<]+)<\/script>/.exec(html)?.[1];
        if (payload === undefined) throw new Error("bootstrap fixture missing");
        const browser = JSON.parse(payload) as ProjectBrowserBootstrapV1;

        const eventsResponse = await fetch(`${origin}${CONVERSATION_PATHS_V1.events}`, {
          headers: {
            accept: "text/event-stream",
            [PROJECT_BROWSER_CLIENT_HEADER]: browser.browserClientId,
            [CONVERSATION_CURSORS_HEADER]: `${CONVERSATION}=`,
          },
        });
        expect(eventsResponse.status).toBe(200);
        expect(eventsResponse.headers.get("content-type")).toBe("text/event-stream");
        await eventsResponse.body?.cancel();

        const commandsResponse = await fetch(`${origin}${COMMANDS}`, {
          method: "POST",
          headers: {
            origin,
            "content-type": "application/json",
            [PROJECT_BROWSER_CLIENT_HEADER]: browser.browserClientId,
          },
          body: JSON.stringify({ id: "r1", command: { type: "abort" } }),
        });
        expect(commandsResponse.status).toBe(200);
        expect(await commandsResponse.json()).toEqual(returned);

        // Over the route's bound the bridge still hands the gateway the body, so the refusal is
        // the coded KST_HELM_COMMAND_REFUSED JSON, not the bridge's plain 413.
        const oversizeResponse = await fetch(`${origin}${COMMANDS}`, {
          method: "POST",
          headers: {
            origin,
            "content-type": "application/json",
            [PROJECT_BROWSER_CLIENT_HEADER]: browser.browserClientId,
          },
          body: JSON.stringify({
            id: "r2",
            command: { type: "prompt", message: "x".repeat(40 * 1024) },
          }),
        });
        expect(oversizeResponse.status).toBe(413);
        expect(oversizeResponse.headers.get("content-type")).toBe(
          "application/json; charset=utf-8",
        );
        expect(await oversizeResponse.json()).toMatchObject({
          ok: false,
          failure: {
            kind: "diagnostic",
            diagnostic: {
              code: "KST_HELM_COMMAND_REFUSED",
              repair: { params: { reason: "oversize" } },
            },
          },
        });

        const missingClientResponse = await fetch(`${origin}${CONVERSATION_PATHS_V1.events}`, {
          headers: { accept: "text/event-stream" },
        });
        expect(missingClientResponse.status).toBe(403);
      } finally {
        await service.close();
      }
    });
  });
});

describe("conversation attachment read routes", () => {
  const PNG = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from("pixels"),
  ]);
  const NOTES = { id: "8e1d44a0c2f9", name: "my notes (v2)'s.md", text: "# Notes\nend é\n" };
  /** A port whose reads answer from one stored message; it records what it was asked. */
  function attachmentPort(owner: string | null = null) {
    const asked: [string, ConversationAttachmentQuery][] = [];
    const port: ProjectHelmPort = {
      ...fakePort().port,
      conversationOwner: () => owner,
      async readAttachment(conversationId, query) {
        asked.push([conversationId, query]);
        if (conversationId !== CONVERSATION) return { kind: "missing" };
        if (query.kind === "image")
          return query.timestamp === 1764240000123 && query.index === 1
            ? { kind: "image", mimeType: "image/png", data: PNG.toString("base64") }
            : { kind: "missing" };
        if (query.id === NOTES.id) return { kind: "file", ...NOTES };
        if (query.id === "dddddddddddd")
          throw new Error("EACCES: permission denied, open '/home/someone/.karst/state/x.jsonl'");
        if (query.id === "0a1b2c3d4e5f")
          return { kind: "image", mimeType: "image/jpeg", data: "/9j/" };
        if (query.id === "ffffffffffff")
          return {
            kind: "refused",
            diagnostic: helmAttachmentUnreadable("duplicate-session", "two files"),
          };
        return { kind: "missing" };
      },
    };
    return { port, asked };
  }
  const imagePath = (id: string, timestamp = 1764240000123, index = 1) =>
    conversationImagePathV1(id, timestamp, index);

  it("serves an image as PNG or JPEG and a file as a text download, never as a page", async () => {
    const { port, asked } = attachmentPort();
    const gateway = buildGateway(port);
    const clientId = (await bootstrap(gateway)).browserClientId;
    const image = await gateway.handle(clientRequest(imagePath(CONVERSATION), clientId));
    expect(image.status).toBe(200);
    expect(Object.fromEntries(image.headers)).toMatchObject({
      "content-type": "image/png",
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    });
    expect(Buffer.from(await image.arrayBuffer())).toEqual(PNG);
    const file = await gateway.handle(
      clientRequest(conversationFilePathV1(CONVERSATION, NOTES.id), clientId),
    );
    expect(file.status).toBe(200);
    expect(Object.fromEntries(file.headers)).toMatchObject({
      "content-type": "text/plain; charset=utf-8",
      "content-disposition": "attachment; filename*=UTF-8''my%20notes%20%28v2%29%27s.md",
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    });
    expect(await file.text()).toBe(NOTES.text);
    expect(asked).toEqual([
      [CONVERSATION, { kind: "image", timestamp: 1764240000123, index: 1 }],
      [CONVERSATION, { kind: "file", id: NOTES.id }],
    ]);
  });

  it("answers 404 for an absent image or file, an image id on the file route, and an unknown conversation; 409 for a coded refusal", async () => {
    const gateway = buildGateway(attachmentPort().port);
    const clientId = (await bootstrap(gateway)).browserClientId;
    for (const path of [
      imagePath(CONVERSATION, 1764240000123, 0),
      imagePath("conversation-2"),
      conversationFilePathV1(CONVERSATION, "222222222222"),
      conversationFilePathV1(CONVERSATION, "0a1b2c3d4e5f"),
    ]) {
      const response = await gateway.handle(clientRequest(path, clientId));
      expect([response.status, await response.text()], path).toEqual([
        404,
        "helm-attachment-not-found",
      ]);
    }
    const refused = await gateway.handle(
      clientRequest(conversationFilePathV1(CONVERSATION, "ffffffffffff"), clientId),
    );
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      ok: false,
      error: {
        code: "KST_HELM_ATTACHMENT_UNREADABLE",
        repair: { id: "review-attachment-read", params: { reason: "duplicate-session" } },
      },
    });
    // A read that throws is a 500 that does not repeat the error, which names a path.
    const failed = await gateway.handle(
      clientRequest(conversationFilePathV1(CONVERSATION, "dddddddddddd"), clientId),
    );
    expect(failed.status).toBe(500);
    const body = await failed.text();
    expect(body).toContain("KST_RUNTIME_OPERATION_FAILED");
    expect(body).not.toContain("/home/someone");
  });

  it("keeps the conversation guards: a client id, GET only, no query, integers and a minted id", async () => {
    const { port, asked } = attachmentPort();
    const gateway = buildGateway(port);
    const clientId = (await bootstrap(gateway)).browserClientId;
    expect((await gateway.handle(browserRequest(imagePath(CONVERSATION)))).status).toBe(403);
    expect(
      (
        await gateway.handle(
          clientRequest(imagePath(CONVERSATION), clientId, {
            method: "POST",
            headers: { origin: ORIGIN },
          }),
        )
      ).status,
    ).toBe(405);
    expect(
      (await gateway.handle(clientRequest(`${imagePath(CONVERSATION)}?x=1`, clientId))).status,
    ).toBe(400);
    for (const path of [
      `/__karst/conversations/${CONVERSATION}/images/01/1`,
      `/__karst/conversations/${CONVERSATION}/images/1.5/1`,
      `/__karst/conversations/${CONVERSATION}/files/..%2F..%2Fetc`,
    ])
      expect((await gateway.handle(clientRequest(path, clientId))).status, path).toBe(400);
    expect(asked).toEqual([]);
  });

  it("reads a row the caller does not reach as an unknown conversation", async () => {
    const hidden = attachmentPort("user-other");
    const gateway = buildGateway(hidden.port, ORIGIN, undefined, authorAuth(null));
    const clientId = (await bootstrap(gateway)).browserClientId;
    const hiddenRead = await gateway.handle(clientRequest(imagePath(CONVERSATION), clientId));
    const unknownRead = await gateway.handle(clientRequest(imagePath("conversation-2"), clientId));
    expect([hiddenRead.status, await hiddenRead.text()]).toEqual([
      unknownRead.status,
      await unknownRead.text(),
    ]);
    expect(hiddenRead.status).toBe(404);
    // The port was never asked about the hidden row by its id.
    expect(hidden.asked.map(([id]) => id)).not.toContain(CONVERSATION);
    // Its owner, or a row with no owner for an author, reads it.
    const own = attachmentPort("u1");
    const owned = buildGateway(own.port, ORIGIN, undefined, authorAuth(null));
    const ownedClient = (await bootstrap(owned)).browserClientId;
    expect((await owned.handle(clientRequest(imagePath(CONVERSATION), ownedClient))).status).toBe(
      200,
    );
  });
});
