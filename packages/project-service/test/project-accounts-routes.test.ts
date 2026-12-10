// The admin's account routes through the real gate and a real `@karst/auth`, and what each cause
// closes: each role-gated long response of the right user at once, and that user's query bindings
// through a recording host authority. Other users' stay open. The store's own rules are in
// `packages/auth/test/accounts.test.ts`.
import { withOpenQuestions } from "./helpers/open-questions";
import { createAuthoringGateway, type AuthoringGatewayOptions } from "./helpers/author-gateway.js";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  openProjectAuth,
  type PlatformRole,
  type ProjectAuth,
  type SessionsEnded,
} from "@karst/auth";
import { PROGRAM_GENERATION_PATHS_V1 } from "@karst/browser-shell/program-protocol";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import type { ProjectBrowserBootstrapV1 } from "@karst/browser-shell/project-bootstrap-protocol";
import {
  CONVERSATION_PATHS_V1,
  conversationCommandsPathV1,
  type HelmCommandRequestV1,
  type HelmConversationFrameV1,
} from "@karst/chat/protocol";
import { SETTINGS_LOGIN_PATH } from "@karst/chat/settings-protocol";
import {
  ACCOUNTS_COMMANDS_PATH,
  parseAccountsReplyV1,
  type AccountsCommandV1,
  type AccountsStatusV1,
} from "@karst/helm/accounts-protocol";
import { CONFIGURATION_COMMANDS_PATH } from "@karst/helm/configuration-protocol";
import { resolveResultType } from "@karst/nf-transform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER } from "../src/agent-composition.js";
import {
  createProjectConfigurationCommands,
  type ProjectConfigurationCommandsV1,
} from "../src/configuration-commands.js";
import { parseKarstConfiguration } from "../src/definition.js";
import { nodeProjectConfigurationFileSystem } from "../src/node-adapters.js";
import { createProgramIds } from "../src/program-ids.js";
import { createProgramLifetimes } from "../src/program-lifetimes.js";
import { createProgramQuestions } from "../src/program-questions.js";
import {
  type ProjectBrowserApplicationAuthority,
  type ProjectGatewayAuth,
} from "../src/project-browser-service.js";
import { createAuthoringEvents } from "../src/authoring-events.js";
import { classifyRoute, projectAccountsRoute, routeRefusal } from "../src/project-route-gate.js";

const ORIGIN = "http://127.0.0.1:4310";
const PASSWORD = "a long password";
const host = { host: new URL(ORIGIN).host };
const enc = new TextEncoder();

const shell = new ProjectShellAssets({
  javascript: enc.encode("globalThis.__projectShell=true;"),
  stylesheet: enc.encode("[inert]{cursor:progress}"),
  uiStylesheet: enc.encode("[data-helm]{display:block}"),
  graphJavascript: enc.encode("export class Graph {}"),
  highlighterJavascript: enc.encode("export async function highlightCode(){return ''}"),
  sansFontLatin: new Uint8Array([1]),
  sansFontLatinExt: new Uint8Array([2]),
  programRuntimeJavascript: enc.encode("export async function mountProgramClient(){}"),
});

interface OpenStream {
  readonly sink: (frame: HelmConversationFrameV1) => void;
  closed: boolean;
}

/** A Helm port that keeps every stream open until the gateway or its `ended` ends it. */
function fakeHelm() {
  const streams: OpenStream[] = [];
  const loginReads: AbortSignal[] = [];
  const commands: { readonly conversationId: string; readonly type: string }[] = [];
  const refusesCancel = { value: false };
  const port = {
    async command(_clientId: string, conversationId: string, request: HelmCommandRequestV1) {
      commands.push({ conversationId, type: request.command.type });
      return request.command.type === "cancel" && refusesCancel.value
        ? {
            id: request.id,
            ok: false,
            failure: { kind: "pi", command: "cancel", error: "refused" },
          }
        : { id: request.id, ok: true, command: request.command.type };
    },
    async openStream(
      _clientId: string,
      _cursors: unknown,
      sink: OpenStream["sink"],
    ): Promise<{ close(): void }> {
      const stream: OpenStream = { sink, closed: false };
      streams.push(stream);
      return {
        close() {
          stream.closed = true;
        },
      };
    },
    settingsSnapshot: async () => ({}),
    settingsLaunch: async () => ({}),
    settingsCommand: async () => ({}),
    settingsLoginEvent: (_client: string, attemptId: string, signal: AbortSignal) => {
      loginReads.push(signal);
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          resolve({ revision: 2, attemptId, kind: "done", outcome: "cancelled" });
        });
      });
    },
    settingsLoginAnswer: async () => ({ revision: 1, ok: true }),
  };
  return { port, streams, loginReads, commands, refusesCancel };
}

let directory: string;
let auth: ProjectAuth;
let nextClient: number;
let terminal: string[];
let bindingCloses: SessionsEnded[];
let closeBindings: (ended: SessionsEnded) => Promise<void>;
let helm: ReturnType<typeof fakeHelm>;
let gateway: ReturnType<typeof createAuthoringGateway>;
// The library's limiter is one module-level map, so no two requests in this file share an address.
let nextAddress = 0;
const socket = () => {
  nextAddress += 1;
  return {
    remoteAddress: `10.62.${String(Math.floor(nextAddress / 250))}.${String((nextAddress % 250) + 1)}`,
  };
};

function composedAuth(overrides: Partial<ProjectGatewayAuth> = {}): ProjectGatewayAuth {
  return {
    ...auth,
    mintUserAssertion: () => "minted",
    routeGate: { classifyRoute, routeRefusal },
    accountsRoute: projectAccountsRoute(auth.accounts),
    ...overrides,
  };
}

/** What a generation port was asked, with its caller fields; `failsCancel` refuses the cancel. */
function fakeGeneration(failsCancel = false) {
  const asked: { readonly method: string; readonly request: Record<string, unknown> }[] = [];
  const cancelled: string[] = [];
  const started = (method: string) => async (request: Record<string, unknown>) => {
    asked.push({ method, request });
    return { ok: true, programId: "notes-1a2b3c", runId: "mgr1_1" };
  };
  const port = {
    generate: started("generate"),
    repair: started("repair"),
    retry: started("retry"),
    async cancel() {
      throw new Error("not asked");
    },
    async status(request: { readonly programId: string }) {
      return {
        programId: request.programId,
        head: null,
        persistence: "durable",
        settledHead: null,
        savedHead: null,
        reservation: null,
        run: null,
        asking: false,
      };
    },
    subscribe: () => () => undefined,
    async cancelStartedBy(userId: string) {
      cancelled.push(userId);
      if (failsCancel) throw new Error("generations did not cancel: notes-1a2b3c");
    },
  };
  return { port, asked, cancelled };
}

function gatewayWith(
  auth?: ProjectGatewayAuth,
  configuration?: ProjectConfigurationCommandsV1,
  programGeneration?: ReturnType<typeof fakeGeneration>["port"],
  programs: Pick<
    AuthoringGatewayOptions,
    "programNames" | "programQuestions" | "programExists" | "history"
  > = {},
) {
  const application: ProjectBrowserApplicationAuthority = {
    async forward() {
      return new Response("application-unavailable", { status: 503 });
    },
    async closeQueryBindings(_records, request) {
      await closeBindings(request);
    },
  };
  return createAuthoringGateway({
    events: createAuthoringEvents(() => undefined),
    browserOrigin: `${ORIGIN}/`,
    application,
    shell,
    mintClientId: () => `pbc1_${String((nextClient += 1)).padStart(32, "0")}`,
    helm: helm.port as never,
    configuration: () => configuration,
    ...(auth === undefined ? {} : { auth }),
    ...(programGeneration === undefined
      ? {}
      : { programGeneration: () => programGeneration as never }),
    ...programs,
  });
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "karst-accounts-routes-"));
  terminal = [];
  bindingCloses = [];
  closeBindings = async (ended) => void bindingCloses.push(ended);
  nextClient = 0;
  helm = fakeHelm();
  auth = await openProjectAuth({
    stateDirectory: join(directory, "auth"),
    signup: "open",
    writeTerminal: (line) => void terminal.push(line),
    appRoles: ["accountant", "staff"],
  });
  gateway = gatewayWith(composedAuth());
});
afterEach(async () => {
  auth.close();
  await rm(directory, { recursive: true, force: true });
});

const platformRoleOf = async (userId: string): Promise<PlatformRole | null> => {
  const answer = await auth.accounts.read();
  if (answer.kind !== "done") throw new Error(`expected done, got ${answer.kind}`);
  return answer.state.accounts.find((row) => row.id === userId)!.role;
};

const sessionCookie = (response: Response): string =>
  response.headers
    .getSetCookie()
    .find((line) => line.includes(".session_token="))!
    .split(";", 1)[0]!;

function post(path: string, cookie: string | undefined, body: unknown): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      ...host,
      origin: ORIGIN,
      "content-type": "application/json",
      ...(cookie === undefined ? {} : { cookie }),
    },
    body: JSON.stringify(body),
  });
}

interface Person {
  readonly email: string;
  readonly cookie: string;
  readonly userId: string;
  readonly sessionId: string;
}

async function who(email: string, cookie: string): Promise<Person> {
  const read = await auth.readSession(new Headers({ cookie }));
  if (read?.kind !== "session") throw new Error(`no session for ${email}`);
  return { email, cookie, userId: read.userId, sessionId: read.sessionId };
}

async function signUp(email: string, inviteCookie?: string): Promise<Person> {
  const response = await gateway.handle(
    post("/__karst/auth/sign-up/email", inviteCookie, { email, password: PASSWORD, name: email }),
    socket(),
  );
  expect(response.status).toBe(200);
  return who(email, sessionCookie(response));
}

async function signInAgain({ email }: Person): Promise<Person> {
  const response = await gateway.handle(
    post("/__karst/auth/sign-in/email", undefined, { email, password: PASSWORD }),
    socket(),
  );
  expect(response.status).toBe(200);
  return who(email, sessionCookie(response));
}

async function seedOwner(): Promise<Person> {
  const opened = await gateway.handle(
    new Request(`${ORIGIN}${(await auth.issueAdminLink())!}`, { headers: host }),
    socket(),
  );
  return signUp("admin@example.test", opened.headers.getSetCookie()[0]!.split(";", 1)[0]!);
}

/** An admin, and one signed-up account at each named role. */
async function people<T extends string>(...names: readonly (readonly [T, PlatformRole | null])[]) {
  const admin = await seedOwner();
  const found = {} as Record<T, Person>;
  for (const [name, role] of names) {
    found[name] = await signUp(`${name}@example.test`);
    if (role !== null) await command(admin, { kind: "set-role", userId: found[name].userId, role });
  }
  bindingCloses.length = 0;
  return { admin, ...found };
}

function command(caller: Person | undefined, body: AccountsCommandV1 | object) {
  return gateway.handle(post(ACCOUNTS_COMMANDS_PATH, caller?.cookie, body));
}

async function status(caller: Person, body: AccountsCommandV1): Promise<AccountsStatusV1> {
  const response = await command(caller, body);
  const text = await response.text();
  expect([response.status, text.slice(0, 200)]).toEqual([200, text.slice(0, 200)]);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const reply = parseAccountsReplyV1(JSON.parse(text));
  if (reply.outcome !== "status") throw new Error("expected a status");
  return reply;
}

async function clientId(cookie?: string): Promise<string> {
  const response = await gateway.handle(
    new Request(`${ORIGIN}/`, {
      headers: { ...host, ...(cookie === undefined ? {} : { cookie }) },
    }),
  );
  const payload = /data-project-bootstrap>([^<]+)<\/script>/.exec(await response.text())?.[1];
  if (payload === undefined) throw new Error("no bootstrap");
  return (JSON.parse(payload) as ProjectBrowserBootstrapV1).browserClientId;
}

interface Held {
  /** Whether the response's body has ended, as a client's next read would see. */
  ended(): boolean;
  /** Reads and discards what the stream has sent so far. */
  next(): Promise<string>;
}

/** Opens Helm's one events stream as this person, and reads it continuously. */
async function openEvents(person: Person): Promise<Held> {
  const before = helm.streams.length;
  const response = await gateway.handle(
    new Request(`${ORIGIN}${CONVERSATION_PATHS_V1.events}`, {
      headers: {
        ...host,
        cookie: person.cookie,
        accept: "text/event-stream",
        [PROJECT_BROWSER_CLIENT_HEADER]: await clientId(person.cookie),
      },
    }),
  );
  expect(response.status).toBe(200);
  await vi.waitFor(() => expect(helm.streams.length).toBe(before + 1));
  const reader = response.body!.getReader();
  let done = false;
  const read = reader.read();
  void read.then((part) => {
    done = part.done;
  });
  return {
    ended: () => done,
    next: async () => {
      const part = await read;
      return new TextDecoder().decode(part.value);
    },
  };
}

/** Lets the once-at-open read and any abort finish. */
const settled = async () => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

const expectEnded = (held: Held) => vi.waitFor(() => expect(held.ended()).toBe(true));

async function expectOpenAndServed(held: Held, index: number) {
  await settled();
  expect(held.ended()).toBe(false);
  expect(helm.streams[index]!.closed).toBe(false);
  helm.streams[index]!.sink({
    kind: "unavailable",
    conversationId: "conversation-1",
    error: {
      code: "KST_HISTORY_REQUEST_INVALID",
      fault: "user",
      message: "m",
      repair: { id: "x", params: {} },
    },
  } as unknown as HelmConversationFrameV1);
  expect(await held.next()).toContain("conversation-1");
}

describe("what the route does", () => {
  it("lists accounts and invites with no token or hash, and answers an invite's link once", async () => {
    const { admin, ada } = await people(["ada", null]);
    const created = await status(admin, {
      kind: "create-invite",
      role: "author",
      email: "new@example.test",
      expiresInHours: 2,
    });
    const { id, link } = created.createdInvite!;
    expect(link).toMatch(/^\/__karst\/sign-in\?invite=[\w-]{43}$/u);
    const token = new URL(link, ORIGIN).searchParams.get("invite")!;
    const invite = created.invites.find((row) => row.id === id)!;
    expect(invite.expiresAt - invite.createdAt).toBe(2 * 60 * 60 * 1000);
    expect(terminal.join("\n")).not.toContain(token);

    const listed = await status(admin, { kind: "status" });
    expect(listed.callerId).toBe(admin.userId);
    expect(listed.createdInvite).toBeUndefined();
    expect(listed.accounts.map((row) => [row.id, row.role, row.hasLiveSessions])).toEqual([
      [admin.userId, "admin", true],
      [ada.userId, null, true],
    ]);
    const body = JSON.stringify(listed);
    expect(body).not.toContain(token);
    expect(body).not.toMatch(/[0-9a-f]{64}/u);
    expect(body).not.toContain(decodeURIComponent(ada.cookie.split("=")[1]!).split(".")[0]);

    // The link works, at its role, and once revoked it would not.
    const opened = await gateway.handle(
      new Request(`${ORIGIN}${link}`, { headers: host }),
      socket(),
    );
    const held = opened.headers.getSetCookie()[0]!.split(";", 1)[0]!;
    await signUp("new@example.test", held);
    const after = await status(admin, { kind: "status" });
    expect(after.accounts.at(-1)).toMatchObject({ email: "new@example.test", role: "author" });
    expect(after.invites.find((row) => row.id === id)?.usedAt).toEqual(expect.any(Number));
    expect((await status(admin, { kind: "revoke-invite", inviteId: id })).invites).toEqual([
      expect.not.objectContaining({ id }),
    ]);
  });

  it("gives a role effect on the next request, in both directions, with no restart", async () => {
    const { admin, ada } = await people(["ada", null]);
    const asAda = () =>
      gateway.handle(
        new Request(`${ORIGIN}/__karst/settings`, { headers: { ...host, cookie: ada.cookie } }),
      );
    expect(await (await asAda()).text()).toContain("KST_ROLE_REQUIRED");
    await status(admin, { kind: "set-role", userId: ada.userId, role: "author" });
    // Past the gate: this request names no page client, which that route's own guard refuses.
    expect(await (await asAda()).text()).toBe("project-client-refused");
    await status(admin, { kind: "set-role", userId: ada.userId, role: null });
    const refused = await asAda();
    expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([
      403,
      "KST_ROLE_REQUIRED",
    ]);
  });

  it("refuses the last admin with KST_LAST_ADMIN_REMOVAL, and allows self-demotion past that", async () => {
    const { admin, ada } = await people(["ada", "admin"]);
    await status(admin, { kind: "set-role", userId: admin.userId, role: "author" });
    const refused = await command(ada, { kind: "set-role", userId: ada.userId, role: null });
    expect(refused.status).toBe(409);
    expect(parseAccountsReplyV1(await refused.json())).toEqual({
      revision: 1,
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_LAST_ADMIN_REMOVAL",
          fault: "user",
          message: expect.any(String),
          repair: { id: "request-platform-role", params: { role: "admin" } },
        },
      ],
    });
    // A demoted admin's next request meets the gate.
    expect((await command(admin, { kind: "status" })).status).toBe(403);
  });

  it("leaves one admin when two admins, both past the gate, demote each other at once", async () => {
    const { admin, ada } = await people(["ada", "admin"]);
    // Neither command starts until both have read their role, so the second is refused inside its
    // transaction: the first has already demoted its caller.
    let release!: () => void;
    const bothRead = new Promise<void>((resolve) => (release = resolve));
    let reads = 0;
    gateway = gatewayWith(
      composedAuth({
        readSession: async (headers) => {
          const read = await auth.readSession(headers);
          reads += 1;
          if (reads === 2) release();
          await bothRead;
          return read;
        },
      }),
    );
    const answers = await Promise.all([
      command(admin, { kind: "set-role", userId: ada.userId, role: null }),
      command(ada, { kind: "set-role", userId: admin.userId, role: null }),
    ]);
    expect(answers.map(({ status: code }) => code).sort()).toEqual([200, 403]);
    const refused = answers.find(({ status: code }) => code === 403)!;
    expect(await refused.json()).toMatchObject({ diagnostics: [{ code: "KST_ROLE_REQUIRED" }] });
    const roles = [await platformRoleOf(admin.userId), await platformRoleOf(ada.userId)];
    expect(roles.sort()).toEqual(["admin", null]);
    // Only the change that landed closes anything, and only for the one it demoted.
    const demoted = answers[0]!.status === 200 ? ada : admin;
    expect(bindingCloses).toEqual([{ userId: demoted.userId, sessions: "all" }]);
  });

  it("refuses a demoted admin who held their body past the gate, with nothing changed", async () => {
    const { admin, ada } = await people(["ada", "admin"]);
    let gateRead!: () => void;
    const adaRead = new Promise<void>((resolve) => (gateRead = resolve));
    gateway = gatewayWith(
      composedAuth({
        readSession: async (headers) => {
          const read = await auth.readSession(headers);
          if (read?.kind === "session" && read.userId === ada.userId) gateRead();
          return read;
        },
      }),
    );
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const held = gateway.handle(
      new Request(`${ORIGIN}${ACCOUNTS_COMMANDS_PATH}`, {
        method: "POST",
        headers: {
          ...host,
          origin: ORIGIN,
          "content-type": "application/json",
          cookie: ada.cookie,
        },
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            body = controller;
          },
        }),
        duplex: "half",
      } as RequestInit),
    );
    await adaRead;
    await status(admin, { kind: "set-role", userId: ada.userId, role: null });
    await status(admin, { kind: "revoke-sessions", userId: ada.userId });
    body.enqueue(
      enc.encode(JSON.stringify({ kind: "set-role", userId: ada.userId, role: "admin" })),
    );
    body.close();
    const answer = await held;
    expect(answer.status).toBe(403);
    expect(parseAccountsReplyV1(await answer.json())).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_ROLE_REQUIRED",
          fault: "user",
          repair: { id: "request-platform-role", params: { role: "admin" } },
        },
      ],
    });
    expect(await platformRoleOf(ada.userId)).toBe(null);
  });

  it("answers 409 for an id no account has, and refuses a malformed command with nothing changed", async () => {
    const { admin } = await people();
    const unknown = await command(admin, { kind: "set-role", userId: "nobody", role: "author" });
    expect(unknown.status).toBe(409);
    expect(parseAccountsReplyV1(await unknown.json())).toMatchObject({
      diagnostics: [{ code: "KST_HISTORY_REQUEST_INVALID" }],
    });
    for (const body of [
      { kind: "nope" },
      { kind: "set-role", userId: admin.userId, role: "owner" },
      { kind: "set-role", userId: admin.userId, role: "member" },
      { kind: "set-role", userId: admin.userId },
      { kind: "status", extra: 1 },
      { kind: "create-invite", role: null, email: "not an address" },
      { kind: "create-invite", role: null, expiresInHours: 0 },
      { kind: "create-invite", role: null, expiresInHours: 721 },
      { kind: "create-invite", role: null, expiresInHours: 1.5 },
      { kind: "revoke-sessions", userId: "" },
    ]) {
      const refused = await command(admin, body);
      expect([JSON.stringify(body), refused.status]).toEqual([JSON.stringify(body), 400]);
    }
    const huge = await command(admin, { kind: "revoke-invite", inviteId: "x".repeat(20_000) });
    expect(huge.status).toBe(413);
    const asGet = await gateway.handle(
      new Request(`${ORIGIN}${ACCOUNTS_COMMANDS_PATH}`, {
        headers: { ...host, cookie: admin.cookie },
      }),
    );
    expect(asGet.status).toBe(415);
    // Only the admin link's own row, used.
    expect((await status(admin, { kind: "status" })).invites).toHaveLength(1);
  });

  it("codes a store fault in the reply's envelope", async () => {
    const route = projectAccountsRoute({
      read: async () => ({
        kind: "fault",
        response: Response.json(
          {
            code: "KST_ACCOUNT_STORE_UNAVAILABLE",
            fault: "system",
            message: "unavailable",
            repair: { id: "report-system-fault", params: { reason: "store-fault" } },
          },
          { status: 503 },
        ),
      }),
    } as never);
    const answer = await route.handle(
      post(ACCOUNTS_COMMANDS_PATH, undefined, { kind: "status" }),
      "u",
      async () => undefined,
      async () => undefined,
    );
    expect(answer.status).toBe(503);
    expect(parseAccountsReplyV1(await answer.json())).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_ACCOUNT_STORE_UNAVAILABLE", fault: "system" }],
    });
  });
});

describe("the gate on the route", () => {
  it("holds it for an admin: signed-out 401, a lesser role 403, with nothing run", async () => {
    const { admin, plain, author } = await people(["plain", null], ["author", "author"]);
    const attempt = { kind: "set-role", userId: admin.userId, role: null };
    const signedOut = await command(undefined, attempt);
    expect([signedOut.status, ((await signedOut.json()) as { code: string }).code]).toEqual([
      401,
      "KST_SIGN_IN_REQUIRED",
    ]);
    for (const caller of [plain, author]) {
      const refused = await command(caller, attempt);
      expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([
        403,
        "KST_ROLE_REQUIRED",
      ]);
    }
    expect(await platformRoleOf(admin.userId)).toBe("admin");
  });

  it("gives a cross-site POST no identity, whatever cookie it carries", async () => {
    const { admin } = await people();
    const send = (headers: Record<string, string>) =>
      gateway.handle(
        new Request(`${ORIGIN}${ACCOUNTS_COMMANDS_PATH}`, {
          method: "POST",
          headers: {
            ...host,
            cookie: admin.cookie,
            "content-type": "application/json",
            ...headers,
          },
          body: JSON.stringify({ kind: "revoke-sessions", userId: admin.userId }),
        }),
      );
    const foreign = await send({ origin: "http://evil.example.test" });
    expect([foreign.status, await foreign.text()]).toEqual([403, "project-origin-refused"]);
    const none = await send({});
    expect([none.status, ((await none.json()) as { code: string }).code]).toEqual([
      401,
      "KST_SIGN_IN_REQUIRED",
    ]);
    expect((await status(admin, { kind: "status" })).accounts[0]?.hasLiveSessions).toBe(true);
  });

  it("with auth disabled, the path answers as an unknown path does", async () => {
    const off = gatewayWith();
    const known = await off.handle(post(ACCOUNTS_COMMANDS_PATH, undefined, { kind: "status" }));
    const unknown = await off.handle(
      post("/__karst/a-route-nobody-has", undefined, { kind: "status" }),
    );
    expect(known.status).toBe(unknown.status);
    expect(await known.text()).toBe(await unknown.text());
  });
});

describe("the configuration route's auth block, with auth enabled", () => {
  const FILE = {
    data: { database: { kind: "pglite" } },
    agent: { protocols: ["patch"] },
    auth: { enabled: true, signup: "invite" },
  };
  const text = (value: object) => `${JSON.stringify(value, null, 2)}\n`;
  const { auth: _auth, ...withoutAuth } = FILE;

  async function configured() {
    const root = join(directory, "project");
    const path = join(root, "karst.config.json");
    await mkdir(root);
    await writeFile(path, text(FILE));
    const cast = await people(["author", "author"], ["plain", null]);
    gateway = gatewayWith(
      composedAuth(),
      createProjectConfigurationCommands({
        project: { root, configurationPath: path },
        running: parseKarstConfiguration(text(FILE)),
        runtime: "native",
        registries: PRODUCTION_PROJECT_AGENT_COMPOSITION_RESOLVER.registries,
        fileSystem: nodeProjectConfigurationFileSystem,
        inspectDrift: async () => ({ status: { state: "current", activeDigest: "b3:0" } }),
      }),
    );
    const send = async (caller: Person, body: object) =>
      gateway.handle(
        new Request(`${ORIGIN}${CONFIGURATION_COMMANDS_PATH}`, {
          method: "POST",
          headers: {
            ...host,
            origin: ORIGIN,
            "content-type": "application/json",
            cookie: caller.cookie,
            [PROJECT_BROWSER_CLIENT_HEADER]: await clientId(caller.cookie),
          },
          body: JSON.stringify(body),
        }),
      );
    const replace = async (caller: Person, value: object) => {
      const { digest } = (await (await send(cast.admin, { kind: "status" })).json()) as {
        digest: string;
      };
      return send(caller, { kind: "replace", basis: digest, text: text(value) });
    };
    return { ...cast, replace, send, read: () => readFile(path, "utf8") };
  }

  it("refuses an author's change to it with KST_ROLE_REQUIRED naming admin, writing nothing", async () => {
    const { author, replace, read } = await configured();
    for (const next of [
      withoutAuth,
      { ...FILE, auth: { enabled: false, signup: "invite" } },
      { ...FILE, auth: { enabled: true, signup: "open" } },
      { ...FILE, auth: { enabled: true } },
    ]) {
      const answer = await replace(author, next);
      expect(answer.status).toBe(403);
      expect(await answer.json()).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_ROLE_REQUIRED",
            fault: "user",
            repair: { id: "request-platform-role", params: { role: "admin" } },
          },
        ],
      });
      expect(await read()).toBe(text(FILE));
    }
  });

  it("keeps an author's replace that leaves it unchanged, whatever its key order", async () => {
    const { author, replace, read } = await configured();
    const next = {
      ...FILE,
      agent: { protocols: ["patch", "source-edit"] },
      auth: { signup: "invite", enabled: true },
    };
    expect((await replace(author, next)).status).toBe(200);
    expect(await read()).toBe(text(next));
  });

  it("lets an admin change it, and holds the route from a no-role account", async () => {
    const { admin, plain, replace, read } = await configured();
    const refused = await replace(plain, withoutAuth);
    expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([
      403,
      "KST_ROLE_REQUIRED",
    ]);
    expect(await read()).toBe(text(FILE));
    expect((await replace(admin, withoutAuth)).status).toBe(200);
    expect(await read()).toBe(text(withoutAuth));
  });

  it("gives an author no `set` row that reaches it", async () => {
    const { author, send, read } = await configured();
    const { digest } = (await (await send(author, { kind: "status" })).json()) as {
      digest: string;
    };
    for (const path of ["auth", "auth.enabled", "auth.signup"]) {
      const answer = await send(author, {
        kind: "set",
        basis: digest,
        changes: [{ path, remove: true }],
      });
      expect(answer.status).toBe(409);
      expect(await answer.json()).toMatchObject({
        diagnostics: [{ code: "KST_HISTORY_REQUEST_INVALID" }],
      });
    }
    expect(await read()).toBe(text(FILE));
  });
});

describe("what each cause closes", () => {
  /** An author's stream beside another author's and that first author's second session's. */
  async function twoAuthorsThreeStreams() {
    const { admin, ada, bob } = await people(["ada", "author"], ["bob", "author"]);
    const ada2 = await signInAgain(ada);
    const adaFirst = await openEvents(ada);
    const adaSecond = await openEvents(ada2);
    const bobs = await openEvents(bob);
    return { admin, ada, ada2, bob, adaFirst, adaSecond, bobs };
  }

  const authPost = (path: string, person: Person, body: object = {}) =>
    gateway.handle(post(`/__karst/auth/${path}`, person.cookie, body), socket());

  async function sendTurn(person: Person, conversationId: string): Promise<void> {
    const response = await gateway.handle(
      new Request(`${ORIGIN}${conversationCommandsPathV1(conversationId)}`, {
        method: "POST",
        headers: {
          ...host,
          origin: ORIGIN,
          "content-type": "application/json",
          cookie: person.cookie,
          [PROJECT_BROWSER_CLIENT_HEADER]: await clientId(person.cookie),
        },
        body: JSON.stringify({
          id: `send-${conversationId}`,
          command: { type: "prompt", message: "go" },
        }),
      }),
    );
    expect(response.status).toBe(200);
  }

  describe("a running turn", () => {
    const cancelled = () =>
      helm.commands
        .filter((row) => row.type === "cancel")
        .map((row) => row.conversationId)
        .sort();

    it("demotion below author cancels what that author last sent, and nothing else", async () => {
      const { admin, ada, bob } = await people(["ada", "author"], ["bob", "author"]);
      await sendTurn(ada, "c-ada");
      await sendTurn(bob, "c-bob");
      await sendTurn(ada, "c-both");
      await sendTurn(bob, "c-both");
      await status(admin, { kind: "set-role", userId: ada.userId, role: null });
      expect(cancelled()).toEqual(["c-ada"]);
      // One demotion cancels once.
      await status(admin, { kind: "set-role", userId: ada.userId, role: "author" });
      await status(admin, { kind: "set-role", userId: ada.userId, role: null });
      expect(cancelled()).toEqual(["c-ada"]);
    });

    it("a role that can still author, and a sign-out, leave the turn running", async () => {
      const { admin, ada, bob } = await people(["ada", "admin"], ["bob", "author"]);
      await sendTurn(ada, "c-ada");
      await sendTurn(bob, "c-bob");
      await status(admin, { kind: "set-role", userId: ada.userId, role: "author" });
      expect((await authPost("sign-out", bob)).status).toBe(200);
      expect(cancelled()).toEqual([]);
    });

    it("says so on the terminal when a cancel fails, and the demotion stands", async () => {
      const { admin, ada } = await people(["ada", "author"]);
      await sendTurn(ada, "c-ada");
      helm.refusesCancel.value = true;
      await status(admin, { kind: "set-role", userId: ada.userId, role: null });
      expect(terminal.join("\n")).toContain("turns did not cancel: c-ada");
      expect(await platformRoleOf(ada.userId)).toBe(null);
    });
  });

  describe("a running generation", () => {
    it("demotion below author cancels what that person started; a role that can author and a sign-out do not", async () => {
      const generation = fakeGeneration();
      gateway = gatewayWith(composedAuth(), undefined, generation.port);
      const { admin, ada, bob } = await people(["ada", "author"], ["bob", "author"]);
      await status(admin, { kind: "set-role", userId: ada.userId, role: "admin" });
      await status(admin, { kind: "set-role", userId: ada.userId, role: "author" });
      expect((await authPost("sign-out", bob)).status).toBe(200);
      expect(generation.cancelled).toEqual([]);
      await status(admin, { kind: "set-role", userId: ada.userId, role: null });
      expect(generation.cancelled).toEqual([ada.userId]);
    });

    it("says so on the terminal when the cancel fails, and the demotion stands", async () => {
      gateway = gatewayWith(composedAuth(), undefined, fakeGeneration(true).port);
      const { admin, ada } = await people(["ada", "author"]);
      await status(admin, { kind: "set-role", userId: ada.userId, role: null });
      expect(terminal.join("\n")).toContain("generations did not cancel: notes-1a2b3c");
      expect(await platformRoleOf(ada.userId)).toBe(null);
    });
  });

  it("sign-out: that session's stream and bindings, and no other", async () => {
    const { ada, adaFirst, adaSecond, bobs } = await twoAuthorsThreeStreams();
    expect((await authPost("sign-out", ada)).status).toBe(200);
    await expectEnded(adaFirst);
    expect(helm.streams[0]!.closed).toBe(true);
    await expectOpenAndServed(adaSecond, 1);
    await expectOpenAndServed(bobs, 2);
    expect(bindingCloses).toEqual([{ userId: ada.userId, sessions: { only: ada.sessionId } }]);
  });

  it("revoke-other-sessions: all but the session asking", async () => {
    const { ada, adaFirst, adaSecond, bobs } = await twoAuthorsThreeStreams();
    expect((await authPost("revoke-other-sessions", ada)).status).toBe(200);
    await expectEnded(adaSecond);
    await expectOpenAndServed(adaFirst, 0);
    await expectOpenAndServed(bobs, 2);
    expect(bindingCloses).toEqual([{ userId: ada.userId, sessions: { except: ada.sessionId } }]);
  });

  it("a user's own revoke-sessions: all of theirs", async () => {
    const { ada, adaFirst, adaSecond, bobs } = await twoAuthorsThreeStreams();
    expect((await authPost("revoke-sessions", ada)).status).toBe(200);
    await expectEnded(adaFirst);
    await expectEnded(adaSecond);
    await expectOpenAndServed(bobs, 2);
    expect(bindingCloses).toEqual([{ userId: ada.userId, sessions: "all" }]);
  });

  it("an admin's revoke-sessions: all of that user's, signing them out", async () => {
    const { admin, ada, ada2, bob, adaFirst, adaSecond, bobs } = await twoAuthorsThreeStreams();
    await status(admin, { kind: "revoke-sessions", userId: ada.userId });
    await expectEnded(adaFirst);
    await expectEnded(adaSecond);
    await expectOpenAndServed(bobs, 2);
    expect(bindingCloses).toEqual([{ userId: ada.userId, sessions: "all" }]);
    for (const person of [ada, ada2]) {
      expect(await auth.readSession(new Headers({ cookie: person.cookie }))).toBeNull();
    }
    expect((await auth.readSession(new Headers({ cookie: bob.cookie })))?.kind).toBe("session");
  });

  it("an admin revoking their own sessions: theirs, and their next request is signed out", async () => {
    const { admin, bob } = await people(["bob", "author"]);
    const own = await openEvents(admin);
    const bobs = await openEvents(bob);
    await status(admin, { kind: "revoke-sessions", userId: admin.userId });
    await expectEnded(own);
    await expectOpenAndServed(bobs, 1);
    expect((await command(admin, { kind: "status" })).status).toBe(401);
  });

  it("a demotion below the author tier: all of theirs, and the reconnect opens a no-role account's view", async () => {
    const { admin, ada, adaFirst, adaSecond, bobs } = await twoAuthorsThreeStreams();
    await status(admin, { kind: "set-role", userId: ada.userId, role: null });
    await expectEnded(adaFirst);
    await expectEnded(adaSecond);
    await expectOpenAndServed(bobs, 2);
    expect(bindingCloses).toEqual([{ userId: ada.userId, sessions: "all" }]);
    const reconnect = await openEvents(ada);
    await settled();
    expect(reconnect.ended()).toBe(false);
    // Filtered to their rows now: the fake's rows have no owner, so an author's chat frame is dropped.
    helm.streams.at(-1)!.sink({
      kind: "unavailable",
      conversationId: "conversation-1",
      error: {
        code: "KST_HISTORY_REQUEST_INVALID",
        fault: "user",
        message: "m",
        repair: { id: "x", params: {} },
      },
    } as unknown as HelmConversationFrameV1);
    await settled();
    expect(await Promise.race([reconnect.next(), settled().then(() => "nothing")])).toBe("nothing");
  });

  it("a no-role caller's refusal on an author route ends none of their views", async () => {
    const { ada } = await people(["ada", null]);
    const held = await openEvents(ada);
    const refused = await gateway.handle(
      new Request(`${ORIGIN}/__karst/settings`, { headers: { ...host, cookie: ada.cookie } }),
    );
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      code: "KST_ROLE_REQUIRED",
      repair: { id: "request-platform-role", params: { role: "author" } },
    });
    await settled();
    expect(held.ended()).toBe(false);
  });

  it("a promotion: the stream stays, and their bindings close so a refetch sees the new role", async () => {
    const { admin, ada, bob } = await people(["ada", "author"], ["bob", "author"]);
    const first = await openEvents(ada);
    const bobs = await openEvents(bob);
    await status(admin, { kind: "set-role", userId: ada.userId, role: "admin" });
    await expectOpenAndServed(first, 0);
    await expectOpenAndServed(bobs, 1);
    expect(bindingCloses).toEqual([{ userId: ada.userId, sessions: "all" }]);
  });

  it("a demotion the row still admits: the stream stays, and their bindings close", async () => {
    const { admin, ada } = await people(["ada", "admin"]);
    const first = await openEvents(ada);
    await status(admin, { kind: "set-role", userId: ada.userId, role: "author" });
    await expectOpenAndServed(first, 0);
    expect(bindingCloses).toEqual([{ userId: ada.userId, sessions: "all" }]);
  });

  describe("an app role change", () => {
    it("states the roles in the reply and on the next session read, with no sign-in", async () => {
      const { admin, ada } = await people(["ada", null]);
      const reply = await status(admin, {
        kind: "set-app-roles",
        userId: ada.userId,
        roles: ["staff"],
      });
      expect(reply.appRoles).toEqual(["accountant", "staff"]);
      expect(reply.accounts.find((row) => row.id === ada.userId)?.roles).toEqual(["staff"]);
      expect(await auth.readSession(new Headers({ cookie: ada.cookie }))).toMatchObject({
        platformRole: null,
        roles: ["staff"],
      });
    });

    it.each([
      ["an author", "author"],
      ["a no-role account", null],
    ] as const)(
      "closes only %s's query bindings: no stream, turn or generation of theirs ends",
      async (_who, role) => {
        const generation = fakeGeneration();
        gateway = gatewayWith(composedAuth(), undefined, generation.port);
        const { admin, ada, bob } = await people(["ada", role], ["bob", "author"]);
        const adas = await openEvents(ada);
        const bobs = await openEvents(bob);
        // A no-role account's stream carries no frame for a conversation it cannot reach.
        if (role === "author") await sendTurn(ada, "c-ada");
        await status(admin, { kind: "set-app-roles", userId: ada.userId, roles: ["staff"] });
        await settled();
        expect(adas.ended()).toBe(false);
        expect(helm.streams[0]!.closed).toBe(false);
        await expectOpenAndServed(bobs, 1);
        expect(bindingCloses).toEqual([{ userId: ada.userId, sessions: "all" }]);
        expect(helm.commands.filter((row) => row.type === "cancel")).toEqual([]);
        expect(generation.cancelled).toEqual([]);
        expect(await auth.readSession(new Headers({ cookie: ada.cookie }))).toMatchObject({
          userId: ada.userId,
          platformRole: role,
        });
      },
    );

    it("setting the list it holds closes nothing", async () => {
      const { admin, ada } = await people(["ada", null]);
      await status(admin, { kind: "set-app-roles", userId: ada.userId, roles: ["staff"] });
      bindingCloses.length = 0;
      await status(admin, { kind: "set-app-roles", userId: ada.userId, roles: ["staff"] });
      expect(bindingCloses).toEqual([]);
    });

    it("a failed close: the change and the answer stand, and one line names it", async () => {
      const { admin, ada } = await people(["ada", null]);
      closeBindings = async () => {
        throw new Error("1 of 1 host children did not answer");
      };
      await status(admin, { kind: "set-app-roles", userId: ada.userId, roles: ["staff"] });
      expect(terminal).toEqual([
        "auth: app roles: query bindings did not close: 1 of 1 host children did not answer",
      ]);
      expect(await auth.readSession(new Headers({ cookie: ada.cookie }))).toMatchObject({
        roles: ["staff"],
      });
    });

    it("refuses a role outside auth.roles, a reserved name and an unknown id with KST_HISTORY_REQUEST_INVALID, changing nothing", async () => {
      const { admin, ada } = await people(["ada", null]);
      for (const body of [
        { kind: "set-app-roles", userId: ada.userId, roles: ["ghost"] },
        { kind: "set-app-roles", userId: ada.userId, roles: ["admin"] },
        { kind: "set-app-roles", userId: "nobody", roles: ["staff"] },
      ]) {
        const response = await command(admin, body);
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          diagnostics: [{ code: "KST_HISTORY_REQUEST_INVALID" }],
        });
      }
      expect(bindingCloses).toEqual([]);
      expect(await auth.readSession(new Headers({ cookie: ada.cookie }))).toMatchObject({
        roles: [],
      });
    });

    it("holds for an admin: a lesser role's change is refused by the gate, with nothing changed", async () => {
      const { ada } = await people(["ada", "author"]);
      const response = await command(ada, {
        kind: "set-app-roles",
        userId: ada.userId,
        roles: ["staff"],
      });
      expect(response.status).toBe(403);
      expect(await auth.readSession(new Headers({ cookie: ada.cookie }))).toMatchObject({
        roles: [],
      });
    });
  });

  it("a role set to what it was closes nothing", async () => {
    const { admin, ada } = await people(["ada", "author"]);
    const held = await openEvents(ada);
    await status(admin, { kind: "set-role", userId: ada.userId, role: "author" });
    await expectOpenAndServed(held, 0);
    expect(bindingCloses).toEqual([]);
  });

  it("a failed close of bindings: the answer stands, the stream still ends, and one line names it", async () => {
    const { admin, ada } = await people(["ada", "author"]);
    const held = await openEvents(ada);
    closeBindings = async () => {
      throw new Error("1 of 1 host children did not answer");
    };
    await status(admin, { kind: "set-role", userId: ada.userId, role: null });
    await expectEnded(held);
    expect(terminal).toEqual([
      "auth: role change: live views did not close: 1 of 1 host children did not answer",
    ]);
  });

  const loginRead = async (person: Person) =>
    gateway.handle(
      new Request(`${ORIGIN}${SETTINGS_LOGIN_PATH}?attemptId=a1`, {
        headers: {
          ...host,
          cookie: person.cookie,
          [PROJECT_BROWSER_CLIENT_HEADER]: await clientId(person.cookie),
        },
      }),
    );

  it("a model login's long read survives every role that still admits it", async () => {
    const { admin, ada } = await people(["ada", "author"]);
    const adas = loginRead(ada);
    await vi.waitFor(() => expect(helm.loginReads).toHaveLength(1));
    await status(admin, { kind: "set-role", userId: ada.userId, role: "admin" });
    await settled();
    expect(helm.loginReads[0]!.aborted).toBe(false);
    await status(admin, { kind: "set-role", userId: ada.userId, role: "author" });
    await settled();
    expect(helm.loginReads[0]!.aborted).toBe(false);
    await status(admin, { kind: "set-role", userId: ada.userId, role: null });
    expect(helm.loginReads[0]!.aborted).toBe(true);
    await adas;
  });

  it("a model login's long read: that user's read is aborted, and another's is not", async () => {
    const { admin, ada, bob } = await people(["ada", "author"], ["bob", "author"]);
    const adas = loginRead(ada);
    await vi.waitFor(() => expect(helm.loginReads).toHaveLength(1));
    const bobs = loginRead(bob);
    await vi.waitFor(() => expect(helm.loginReads).toHaveLength(2));
    await status(admin, { kind: "set-role", userId: ada.userId, role: null });
    expect(helm.loginReads[0]!.aborted).toBe(true);
    expect(helm.loginReads[1]!.aborted).toBe(false);
    expect(await (await adas).json()).toMatchObject({ kind: "done", outcome: "cancelled" });
    await status(admin, { kind: "revoke-sessions", userId: bob.userId });
    expect(helm.loginReads[1]!.aborted).toBe(true);
    await bobs;
  });

  it("a close that ran after the gate's read and before the stream's record still ends it", async () => {
    const { ada } = await people(["ada", "author"]);
    const reads = vi.fn();
    const racing = createAuthoringGateway({
      events: createAuthoringEvents(() => undefined),
      browserOrigin: `${ORIGIN}/`,
      shell,
      mintClientId: () => `pbc1_${"7".repeat(32)}`,
      helm: helm.port as never,
      auth: composedAuth({
        // The gate's read, then the role an admin's change has already committed.
        readSession: async (headers) => {
          const read = await auth.readSession(headers);
          if (read?.kind !== "session") return read;
          reads();
          return { ...read, platformRole: reads.mock.calls.length === 1 ? "author" : null };
        },
      }),
    });
    const page = await racing.handle(new Request(`${ORIGIN}/`, { headers: host }));
    const client = (
      JSON.parse(
        /data-project-bootstrap>([^<]+)<\/script>/.exec(await page.text())![1]!,
      ) as ProjectBrowserBootstrapV1
    ).browserClientId;
    const response = await racing.handle(
      new Request(`${ORIGIN}${CONVERSATION_PATHS_V1.events}`, {
        headers: {
          ...host,
          cookie: ada.cookie,
          accept: "text/event-stream",
          [PROJECT_BROWSER_CLIENT_HEADER]: client,
        },
      }),
    );
    expect(response.status).toBe(200);
    expect((await response.body!.getReader().read()).done).toBe(true);
    expect(reads).toHaveBeenCalledTimes(2);
  });
});

describe("session expiry on a role-gated stream", () => {
  /** A real session row whose lifetime is `ms` from now, as a short-expiry session. */
  function expireSessionIn(person: Person, ms: number) {
    const database = new DatabaseSync(join(directory, "auth", "accounts.sqlite"));
    database
      .prepare("UPDATE session SET expiresAt = ? WHERE id = ?")
      .run(new Date(Date.now() + ms).toISOString(), person.sessionId);
    database.close();
  }

  it("ends at that session's expiry and leaves another's open, and the reconnect is signed out", async () => {
    const { ada, bob } = await people(["ada", "author"], ["bob", "author"]);
    expireSessionIn(ada, 400);
    const adas = await openEvents(ada);
    const bobs = await openEvents(bob);
    await settled();
    expect(adas.ended()).toBe(false);
    await vi.waitFor(() => expect(adas.ended()).toBe(true), { timeout: 3000 });
    await expectOpenAndServed(bobs, 1);
    // Expiry reports nothing: a query binding has no such timer, since its frames carry no rows.
    expect(bindingCloses).toEqual([]);
    const reconnect = await gateway.handle(
      new Request(`${ORIGIN}${CONVERSATION_PATHS_V1.events}`, {
        headers: { ...host, cookie: ada.cookie, accept: "text/event-stream" },
      }),
    );
    expect(reconnect.status).toBe(401);
  });

  it("clears its timer when the stream ends first", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const created = createAuthoringGateway({
        events: createAuthoringEvents(() => undefined),
        browserOrigin: `${ORIGIN}/`,
        shell,
        mintClientId: () => `pbc1_${"8".repeat(32)}`,
        helm: helm.port as never,
        auth: {
          handle: async () => new Response(),
          readSession: async () => ({
            kind: "session",
            userId: "u",
            name: "User",
            email: "user@example.test",
            sessionId: "s",
            expiresAt: Date.now() + 60_000,
            platformRole: "author",
            roles: [],
          }),
          mintUserAssertion: () => "minted",
          routeGate: { classifyRoute, routeRefusal },
        },
      });
      const page = await created.handle(new Request(`${ORIGIN}/`, { headers: host }));
      const client = (
        JSON.parse(
          /data-project-bootstrap>([^<]+)<\/script>/.exec(await page.text())![1]!,
        ) as ProjectBrowserBootstrapV1
      ).browserClientId;
      const before = vi.getTimerCount();
      const response = await created.handle(
        new Request(`${ORIGIN}${CONVERSATION_PATHS_V1.events}`, {
          headers: {
            ...host,
            cookie: "session=u",
            accept: "text/event-stream",
            [PROJECT_BROWSER_CLIENT_HEADER]: client,
          },
        }),
      );
      expect(vi.getTimerCount()).toBe(before + 1);
      await response.body!.cancel();
      expect(vi.getTimerCount()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a generation request's caller", () => {
  const generate = { revision: 1, prompt: "a notes tool", name: "notes" };
  const call = async (path: string, body: unknown, person?: Person, client?: string) =>
    gateway.handle(
      new Request(`${ORIGIN}${path}`, {
        method: "POST",
        headers: {
          ...host,
          origin: ORIGIN,
          "content-type": "application/json",
          ...(person === undefined ? {} : { cookie: person.cookie }),
          [PROJECT_BROWSER_CLIENT_HEADER]: client ?? (await clientId(person?.cookie)),
        },
        body: JSON.stringify(body),
      }),
    );
  /** Every program is the project's; the reach rule then admits by tier. */
  const projectOwners = {
    programNames: () =>
      ({ ownerOf: () => null, ownersKnown: () => true }) as unknown as ReturnType<
        NonNullable<AuthoringGatewayOptions["programNames"]>
      >,
  };

  it("passes the owner for a no-role account, and only who started it for an author and an admin", async () => {
    const generation = fakeGeneration();
    gateway = gatewayWith(composedAuth(), undefined, generation.port);
    const { admin, ada, bob } = await people(["ada", null], ["bob", "author"]);
    for (const person of [ada, bob, admin]) {
      expect((await call(PROGRAM_GENERATION_PATHS_V1.generate, generate, person)).status).toBe(200);
    }
    const callers = generation.asked.map(({ request }) => ({
      ownerUserId: request.ownerUserId,
      startedByUserId: request.startedByUserId,
    }));
    expect(callers).toEqual([
      { ownerUserId: ada.userId, startedByUserId: ada.userId },
      { ownerUserId: undefined, startedByUserId: bob.userId },
      { ownerUserId: undefined, startedByUserId: admin.userId },
    ]);
  });

  it("the route table still refuses a signed-out caller, before the handler", async () => {
    const generation = fakeGeneration();
    gateway = gatewayWith(composedAuth(), undefined, generation.port);
    const answered = await call(PROGRAM_GENERATION_PATHS_V1.generate, generate);
    expect(answered.status).toBe(401);
    expect(await answered.json()).toMatchObject({ code: "KST_SIGN_IN_REQUIRED" });
    expect(generation.asked).toEqual([]);
  });

  it("a repair and a retry record their own caller and never name an owner", async () => {
    const generation = fakeGeneration();
    gateway = gatewayWith(composedAuth(), undefined, generation.port, projectOwners);
    const { bob } = await people(["bob", "author"]);
    const named = { revision: 1, programId: "notes" };
    expect((await call(PROGRAM_GENERATION_PATHS_V1.repair, named, bob)).status).toBe(200);
    expect((await call(PROGRAM_GENERATION_PATHS_V1.retry, named, bob)).status).toBe(200);
    expect(generation.asked.map(({ method }) => method)).toEqual(["repair", "retry"]);
    for (const { request } of generation.asked) {
      expect(request.startedByUserId).toBe(bob.userId);
      expect(request).not.toHaveProperty("ownerUserId");
    }
  });

  it("with auth disabled, names nobody", async () => {
    const generation = fakeGeneration();
    gateway = gatewayWith(undefined, undefined, generation.port);
    expect((await call(PROGRAM_GENERATION_PATHS_V1.generate, generate)).status).toBe(200);
    expect(generation.asked[0]!.request).not.toHaveProperty("ownerUserId");
    expect(generation.asked[0]!.request).not.toHaveProperty("startedByUserId");
  });

  it("the status route, open to any page, reads the session once to carry its caller", async () => {
    const readSession = vi.fn(auth.readSession);
    gateway = gatewayWith(
      composedAuth({ readSession }),
      undefined,
      fakeGeneration().port,
      projectOwners,
    );
    const asked = { revision: 1, programId: "notes" };
    const client = await clientId();
    readSession.mockClear();
    const answered = await call(PROGRAM_GENERATION_PATHS_V1.generation, asked, undefined, client);
    expect(answered.status).toBe(200);
    expect(readSession).toHaveBeenCalledOnce();
  });

  it("answers a role store fault with its own response and starts nothing", async () => {
    const generation = fakeGeneration();
    let faults = false;
    gateway = gatewayWith(
      composedAuth({
        // Past the gate's own read, so the handler's read is the one that meets the fault.
        routeGate: {
          classifyRoute: (path) =>
            path === PROGRAM_GENERATION_PATHS_V1.generate
              ? ({ requires: "none" } as never)
              : classifyRoute(path),
          routeRefusal,
        },
        readSession: async (headers) =>
          faults
            ? { kind: "fault", response: new Response("store-fault", { status: 503 }) }
            : auth.readSession(headers),
      }),
      undefined,
      generation.port,
    );
    const { bob } = await people(["bob", "author"]);
    const client = await clientId(bob.cookie);
    faults = true;
    const answered = await call(PROGRAM_GENERATION_PATHS_V1.generate, generate, bob, client);
    expect([answered.status, await answered.text()]).toEqual([503, "store-fault"]);
    expect(generation.asked).toEqual([]);
  });
});

describe("what a no-role account's conversations reach", () => {
  const ROW_OWNERS: Record<string, string> = {};
  const NOT_FOUND = {
    code: "KST_HELM_COMMAND_REFUSED",
    fault: "user",
    message: "helm command refused (session-not-found): the conversation is not in this project",
    repair: { id: "x", params: {} },
  };
  /** A conversation port as the real one answers: known rows, and a fixed answer for any other id. */
  function rowsPort(known: () => readonly string[]) {
    const created: unknown[] = [];
    return {
      created,
      port: {
        ...helm.port,
        conversationOwner: (id: string) => ROW_OWNERS[id] ?? null,
        async list() {
          return {
            sessions: known().map((id) => ({
              id,
              preview: "",
              created: null,
              modified: null,
              active: false,
              persisted: false,
              policy: { refusedCommands: [] },
            })),
          };
        },
        async create(_client: string, request: { readonly programId?: string }) {
          created.push(request);
          return request.programId === "gone"
            ? {
                ok: false,
                error: {
                  code: "KST_PROGRAM_HEAD_CONFLICT",
                  fault: "user",
                  message: `Program ${request.programId} does not exist`,
                  repair: {
                    id: "refresh-program-head",
                    params: { reason: "missing", programId: request.programId, currentHead: null },
                  },
                },
              }
            : { ok: true, conversationId: "minted" };
        },
        async subscriptions(
          _client: string,
          request: { readonly subscribe?: readonly { readonly conversationId: string }[] },
        ) {
          return (request.subscribe ?? []).every((row) => known().includes(row.conversationId))
            ? { ok: true, subscriptions: [...known()] }
            : { ok: false, error: NOT_FOUND };
        },
        async command(_client: string, conversationId: string, request: HelmCommandRequestV1) {
          helm.commands.push({ conversationId, type: request.command.type });
          return known().includes(conversationId)
            ? { id: request.id, ok: true, command: request.command.type }
            : { id: request.id, ok: false, failure: { kind: "diagnostic", diagnostic: NOT_FOUND } };
        },
        async openStream(
          _client: string,
          cursors: ReadonlyMap<string, unknown>,
          sink: OpenStream["sink"],
        ) {
          const stream: OpenStream = { sink, closed: false };
          helm.streams.push(stream);
          for (const id of cursors.keys())
            if (!known().includes(id))
              sink({
                kind: "unavailable",
                conversationId: id,
                error: NOT_FOUND,
              } as unknown as HelmConversationFrameV1);
          return {
            close() {
              stream.closed = true;
            },
          };
        },
      },
    };
  }

  /** Rows of an author chat, Ada's and Bob's, over programs `project-report` and each user's. */
  async function world() {
    const ids = new Map<string, string | null>([["project-report", null]]);
    const programNames = () =>
      ({
        ownersKnown: () => true,
        ownerOf: (id: string) => ids.get(id) ?? null,
      }) as never;
    for (const id of Object.keys(ROW_OWNERS)) delete ROW_OWNERS[id];
    const rows = rowsPort(() => ["author-chat", "ada-chat", "bob-chat"]);
    helm.port = rows.port as never;
    gateway = gatewayWith(composedAuth(), undefined, undefined, {
      programNames,
      programExists: async (id: string) => ids.has(id),
    });
    const found = await people(["ada", null], ["bob", null], ["erin", "author"]);
    ROW_OWNERS["ada-chat"] = found.ada.userId;
    ROW_OWNERS["bob-chat"] = found.bob.userId;
    ids.set("ada-report", found.ada.userId);
    ids.set("bob-report", found.bob.userId);
    return { ...found, rows };
  }
  const asPerson = async (
    person: Person | undefined,
    path: string,
    body?: unknown,
    extra: Record<string, string> = {},
  ) =>
    gateway.handle(
      new Request(`${ORIGIN}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...host,
          origin: ORIGIN,
          "content-type": "application/json",
          ...(person === undefined ? {} : { cookie: person.cookie }),
          [PROJECT_BROWSER_CLIENT_HEADER]: await clientId(person?.cookie),
          ...extra,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  const sessionsOf = async (person: Person) => {
    const reply = (await (await asPerson(person, CONVERSATION_PATHS_V1.collection)).json()) as {
      sessions: { id: string }[];
    };
    return reply.sessions.map((row) => row.id);
  };

  it("lists a no-role account's own rows, an author every row but a no-role account's", async () => {
    const { ada, bob, erin, admin } = await world();
    expect(await sessionsOf(ada)).toEqual(["ada-chat"]);
    expect(await sessionsOf(bob)).toEqual(["bob-chat"]);
    expect(await sessionsOf(erin)).toEqual(["author-chat"]);
    expect(await sessionsOf(admin)).toEqual(["author-chat"]);
  });

  const commandOn = (person: Person, id: string) =>
    asPerson(person, conversationCommandsPathV1(id), {
      id: "c1",
      command: { type: "prompt", message: "go" },
    });

  it("answers a command on another's row byte for byte as on an unknown one, and runs nothing", async () => {
    const { ada, erin } = await world();
    const unknown = await (await commandOn(ada, "no-such-chat")).text();
    expect(JSON.parse(unknown)).toMatchObject({ ok: false, failure: { diagnostic: NOT_FOUND } });
    for (const hidden of ["bob-chat", "author-chat"])
      expect(await (await commandOn(ada, hidden)).text()).toBe(unknown);
    expect(await (await commandOn(erin, "ada-chat")).text()).toBe(
      await (await commandOn(erin, "no-such-chat")).text(),
    );
    expect(helm.commands.map((row) => row.conversationId)).not.toContain("bob-chat");
    expect(helm.commands.map((row) => row.conversationId)).not.toContain("ada-chat");
    expect(JSON.parse(await (await commandOn(ada, "ada-chat")).text())).toMatchObject({ ok: true });
    expect(helm.commands.map((row) => row.conversationId)).toContain("ada-chat");
  });

  it("answers a subscribe to another's row byte for byte as to an unknown one", async () => {
    const { ada } = await world();
    const subscribe = (conversationId: string) =>
      asPerson(ada, CONVERSATION_PATHS_V1.subscriptions, { subscribe: [{ conversationId }] });
    const unknown = await (await subscribe("no-such-chat")).text();
    expect(JSON.parse(unknown)).toMatchObject({ ok: false });
    expect(await (await subscribe("bob-chat")).text()).toBe(unknown);
    // Its own: the set it is told of names nothing it cannot reach.
    expect(await (await subscribe("ada-chat")).json()).toEqual({
      ok: true,
      subscriptions: ["ada-chat"],
    });
  });

  /** One person's events stream on these cursors, and each SSE data line as text. */
  async function eventsOf(person: Person, cursorIds: readonly string[]) {
    const before = helm.streams.length;
    const response = await asPerson(person, CONVERSATION_PATHS_V1.events, undefined, {
      accept: "text/event-stream",
      ...(cursorIds.length === 0
        ? {}
        : { "x-karst-conversation-cursors": cursorIds.map((id) => `${id}=`).join(",") }),
    });
    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(helm.streams.length).toBe(before + 1));
    const reader = response.body!.getReader();
    const frames: string[] = [];
    void (async () => {
      for (;;) {
        const part = await reader.read();
        if (part.done) return;
        frames.push(new TextDecoder().decode(part.value));
      }
    })().catch(() => undefined);
    return { frames, stream: helm.streams.at(-1)! };
  }
  const frameOn = (conversationId: string) =>
    ({
      kind: "unavailable",
      conversationId,
      error: NOT_FOUND,
    }) as unknown as HelmConversationFrameV1;

  it("answers a stream's cursor on another's row byte for byte as on an unknown one", async () => {
    const { ada } = await world();
    const hidden = await eventsOf(ada, ["bob-chat"]);
    const unknown = await eventsOf(ada, ["no-such-chat"]);
    await vi.waitFor(() => expect(hidden.frames.length).toBe(1));
    await vi.waitFor(() => expect(unknown.frames.length).toBe(1));
    expect(hidden.frames[0]!.replaceAll("bob-chat", "ID")).toBe(
      unknown.frames[0]!.replaceAll("no-such-chat", "ID"),
    );
  });

  it("drops every frame of a row the viewer cannot reach, whatever its client's set still names", async () => {
    const { ada, erin } = await world();
    const plain = await eventsOf(ada, []);
    for (const id of ["bob-chat", "author-chat", "ada-chat"]) plain.stream.sink(frameOn(id));
    await settled();
    expect(plain.frames.join("")).toContain("ada-chat");
    expect(plain.frames.join("")).not.toContain("bob-chat");
    expect(plain.frames.join("")).not.toContain("author-chat");
    const author = await eventsOf(erin, []);
    for (const id of ["ada-chat", "author-chat"]) author.stream.sink(frameOn(id));
    await settled();
    expect(author.frames.join("")).toContain("author-chat");
    expect(author.frames.join("")).not.toContain("ada-chat");
  });

  it("feeds project history to the author tier's stream only", async () => {
    const read = vi.fn(async () => ({ revision: 1, outcome: "refused", diagnostics: [] }));
    const { ada, erin } = await world();
    gateway = gatewayWith(composedAuth(), undefined, undefined, {
      programNames: () => ({ ownersKnown: () => true, ownerOf: () => null }) as never,
      history: () => ({ history: read }) as never,
    });
    await eventsOf(ada, []);
    await settled();
    expect(read).not.toHaveBeenCalled();
    await eventsOf(erin, []);
    await settled();
    expect(read).toHaveBeenCalled();
  });

  it("creates only a program chat for a no-role account, only on what they write; a refusal reads as absent but for a project program, which they can read", async () => {
    const { ada, erin, rows } = await world();
    const create = (person: Person | undefined, body: object) =>
      asPerson(person, CONVERSATION_PATHS_V1.collection, { id: "r1", ...body });
    const absentFor = async (programId: string, person: Person) => {
      const reply = await create(person, { kind: "program", programId });
      return { status: reply.status, body: (await reply.text()).replaceAll(programId, "ID") };
    };
    const absent = await absentFor("gone", erin);
    expect(JSON.parse(absent.body)).toMatchObject({
      ok: false,
      error: { code: "KST_PROGRAM_HEAD_CONFLICT" },
    });
    rows.created.length = 0;
    for (const program of ["bob-report", "gone"])
      expect(await absentFor(program, ada)).toEqual(absent);
    // An author on a no-role account's program answers absent as well.
    expect(await absentFor("ada-report", erin)).toEqual(absent);
    const unwritable = await create(ada, { kind: "program", programId: "project-report" });
    expect(unwritable.status).toBe(403);
    expect(await unwritable.json()).toEqual({
      ok: false,
      error: {
        code: "KST_ROLE_REQUIRED",
        fault: "user",
        message: expect.stringContaining("You cannot change this program"),
        repair: { id: "request-platform-role", params: { role: "author" } },
      },
    });
    expect(rows.created).toEqual([]);

    const own = await create(ada, { kind: "program", programId: "ada-report" });
    expect(await own.json()).toEqual({ ok: true, conversationId: "minted" });
    const project = await create(erin, { kind: "program", programId: "project-report" });
    expect(await project.json()).toEqual({ ok: true, conversationId: "minted" });

    for (const kind of [{ kind: "helm" }, { kind: "app" }]) {
      const refused = await create(ada, kind);
      expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([
        403,
        "KST_ROLE_REQUIRED",
      ]);
      expect((await create(erin, kind)).status).toBe(200);
    }
  });

  it("answers a project program as absent when its existence cannot be read", async () => {
    const { ada } = await world();
    gateway = gatewayWith(composedAuth(), undefined, undefined, {
      programNames: () => ({ ownersKnown: () => true, ownerOf: () => null }) as never,
      programExists: async () => {
        throw new Error("store fault");
      },
    });
    const reply = await asPerson(ada, CONVERSATION_PATHS_V1.collection, {
      id: "r1",
      kind: "program",
      programId: "project-report",
    });
    expect(await reply.json()).toMatchObject({
      ok: false,
      error: { code: "KST_PROGRAM_HEAD_CONFLICT" },
    });
  });

  it("answers a program create 503 while owners are unknown, not as absent", async () => {
    const { ada } = await world();
    gateway = gatewayWith(composedAuth(), undefined, undefined, {
      programNames: () => ({ ownersKnown: () => false, ownerOf: () => null }) as never,
    });
    const reply = await asPerson(ada, CONVERSATION_PATHS_V1.collection, {
      id: "r1",
      kind: "program",
      programId: "project-report",
    });
    expect(reply.status).toBe(503);
  });

  it("does not cancel a demoted person's turn in their own program chat, and does an author chat's", async () => {
    const { erin, admin } = await world();
    ROW_OWNERS["erin-chat"] = erin.userId;
    helm.port.command = (async (
      _client: string,
      conversationId: string,
      request: HelmCommandRequestV1,
    ) => {
      helm.commands.push({ conversationId, type: request.command.type });
      return { id: request.id, ok: true, command: request.command.type };
    }) as never;
    await commandOn(erin, "erin-chat");
    await commandOn(erin, "author-chat");
    await status(admin, { kind: "set-role", userId: erin.userId, role: null });
    expect(helm.commands.filter((row) => row.type === "cancel")).toEqual([
      { conversationId: "author-chat", type: "cancel" },
    ]);
  });

  it("ends a no-role account's view when they are promoted, so the reconnect gets an author's", async () => {
    const { ada, admin } = await world();
    const held = await openEvents(ada);
    await status(admin, { kind: "set-role", userId: ada.userId, role: "author" });
    await expectEnded(held);
  });

  it("with auth disabled, every row answers as it always did", async () => {
    await world();
    gateway = gatewayWith(undefined);
    ROW_OWNERS["ada-chat"] = "someone";
    const reply = await gateway.handle(
      new Request(`${ORIGIN}${CONVERSATION_PATHS_V1.collection}`, {
        headers: { ...host, [PROJECT_BROWSER_CLIENT_HEADER]: await clientId() },
      }),
    );
    const list = (await reply.json()) as { sessions: { id: string }[] };
    expect(list.sessions.map((row) => row.id)).toEqual(["author-chat", "ada-chat", "bob-chat"]);
  });
});

describe("a named mount's caller", () => {
  const post = async (path: string, body: unknown, person?: Person, client?: string) =>
    gateway.handle(
      new Request(`${ORIGIN}${path}`, {
        method: "POST",
        headers: {
          ...host,
          origin: ORIGIN,
          "content-type": "application/json",
          ...(person === undefined ? {} : { cookie: person.cookie }),
          [PROJECT_BROWSER_CLIENT_HEADER]: client ?? (await clientId(person?.cookie)),
        },
        body: JSON.stringify(body),
      }),
    );
  const resolve = async (person?: Person) =>
    (await post(PROGRAM_GENERATION_PATHS_V1.resolveName, asked, person)).json();
  const asked = { revision: 1, name: "report" };

  /** The real name index over stub stores: the project's program, durable, holds the name. */
  async function programsOnOneName() {
    const lifetimes = createProgramLifetimes({
      durable: { open: async (id) => (id === "project-report" ? ({} as never) : null) },
      marked: (id) => ids.ephemeral(id),
    });
    const ids = createProgramIds({
      lifetimes,
      durable: {
        open: async () => null,
        list: async () => [],
        detachName: async () => undefined,
      },
      generation: {
        open: async () => undefined,
        mark: async () => {
          throw new Error("not asked");
        },
      },
    });
    ids.recover([]);
    await ids.recoverNames();
    ids.marked("project-report", { persistence: "durable", invocation: null });
    ids.bindName("report", "project-report");
    const questions = withOpenQuestions(
      createProgramQuestions({
        programExists: async () => true,
        ownerOf: (id) => ids.ownerOf(id),
        lower: resolveResultType,
        endEphemeral: () => undefined,
        isEphemeral: () => false,
        creatingConversation: async () => undefined,
      }),
    );
    const own = (programId: string, ownerUserId: string) => {
      ids.marked(programId, { persistence: "ephemeral", invocation: null, ownerUserId });
      ids.bindName("report", programId);
    };
    return {
      ids,
      questions,
      own,
      programs: { programNames: () => ids, programQuestions: () => questions },
    };
  }
  it("an author's program is what a new account sees; a no-role account's own is what only they see", async () => {
    const world = await programsOnOneName();
    gateway = gatewayWith(composedAuth(), undefined, undefined, world.programs);
    const { admin, ada, bob, cid } = await people(["ada", null], ["bob", "author"], ["cid", null]);
    for (const person of [ada, cid, bob, admin, undefined])
      expect(await resolve(person)).toMatchObject({ programId: "project-report" });

    world.own("ada-report", ada.userId);
    expect(await resolve(ada)).toMatchObject({ programId: "ada-report" });
    for (const person of [cid, bob, admin, undefined])
      expect(await resolve(person)).toMatchObject({ programId: "project-report" });
  });

  it("says who cannot write what a name resolves to; an author, an admin and auth disabled get no mark", async () => {
    const world = await programsOnOneName();
    gateway = gatewayWith(composedAuth(), undefined, undefined, world.programs);
    const { admin, ada, bob } = await people(["ada", null], ["bob", "author"]);
    for (const person of [ada, undefined])
      expect(await resolve(person)).toMatchObject({
        programId: "project-report",
        writable: false,
      });
    for (const person of [bob, admin]) expect(await resolve(person)).not.toHaveProperty("writable");
    world.own("ada-report", ada.userId);
    expect(await resolve(ada)).toMatchObject({ programId: "ada-report" });
    expect(await resolve(ada)).not.toHaveProperty("writable");
    gateway = gatewayWith(undefined, undefined, undefined, world.programs);
    expect(await resolve()).not.toHaveProperty("writable");
  });

  it("answers each caller the question in their own key only, and a project's only to the author tier", async () => {
    const world = await programsOnOneName();
    gateway = gatewayWith(composedAuth(), undefined, undefined, world.programs);
    const { admin, ada, cid } = await people(["ada", null], ["cid", null]);
    world.own("ada-report", ada.userId);
    const ask = (programId: string, toolCallId: string) =>
      world.questions.ask(
        { programId, result: "number", placement: { name: "report" } },
        { sessionId: "chat", toolCallId },
      );
    const held = [ask("ada-report", "a"), ask("project-report", "b")];
    await vi.waitFor(() => expect(world.questions.open("chat")).toHaveLength(2));
    expect(await resolve(ada)).toMatchObject({ question: { programId: "ada-report" } });
    expect(await resolve(admin)).toMatchObject({ question: { programId: "project-report" } });
    for (const person of [cid, undefined]) {
      const answer = await resolve(person);
      expect(answer).toMatchObject({ programId: "project-report" });
      expect(answer).not.toHaveProperty("question");
    }
    world.questions.close();
    await Promise.allSettled(held);
  });

  it("a no-role account's reset frees only their own: none held answers as unbound, and the project's returns", async () => {
    const world = await programsOnOneName();
    gateway = gatewayWith(composedAuth(), undefined, undefined, world.programs);
    const { admin, ada, cid } = await people(["ada", null], ["cid", null]);
    world.own("ada-report", ada.userId);
    const reset = async (person: Person) =>
      (await post(PROGRAM_GENERATION_PATHS_V1.reset, asked, person)).json();

    expect(await reset(cid)).toEqual({ revision: 1, kind: "reset", programId: null });
    expect(world.ids.resolveName(null, "report")).toBe("project-report");

    expect(await reset(ada)).toEqual({ revision: 1, kind: "reset", programId: "ada-report" });
    expect(await resolve(ada)).toMatchObject({ programId: "project-report" });
    expect(await reset(ada)).toEqual({ revision: 1, kind: "reset", programId: null });
    expect(world.ids.resolveName(null, "report")).toBe("project-report");

    expect(await reset(admin)).toEqual({ revision: 1, kind: "reset", programId: "project-report" });
    expect(await resolve(ada)).toMatchObject({ programId: null });
  });

  it("the route table still refuses a signed-out reset, before the handler", async () => {
    const world = await programsOnOneName();
    gateway = gatewayWith(composedAuth(), undefined, undefined, world.programs);
    expect((await post(PROGRAM_GENERATION_PATHS_V1.reset, asked)).status).toBe(401);
    expect(world.ids.resolveName(null, "report")).toBe("project-report");
  });

  it("with auth disabled it acts on the project's name", async () => {
    const world = await programsOnOneName();
    gateway = gatewayWith(undefined, undefined, undefined, world.programs);
    expect(await resolve()).toMatchObject({ programId: "project-report" });
    expect(await (await post(PROGRAM_GENERATION_PATHS_V1.reset, asked)).json()).toEqual({
      revision: 1,
      kind: "reset",
      programId: "project-report",
    });
  });

  it("answers a role store fault with its own response and frees nothing", async () => {
    const world = await programsOnOneName();
    let faults = false;
    gateway = gatewayWith(
      composedAuth({
        readSession: async (headers) =>
          faults
            ? { kind: "fault", response: new Response("store-fault", { status: 503 }) }
            : auth.readSession(headers),
      }),
      undefined,
      undefined,
      world.programs,
    );
    const { admin } = await people();
    const client = await clientId(admin.cookie);
    faults = true;
    for (const path of [
      PROGRAM_GENERATION_PATHS_V1.resolveName,
      PROGRAM_GENERATION_PATHS_V1.reset,
    ]) {
      const answered = await post(path, asked, admin, client);
      expect([answered.status, await answered.text()]).toEqual([503, "store-fault"]);
    }
    expect(world.ids.resolveName(null, "report")).toBe("project-report");
  });
});
