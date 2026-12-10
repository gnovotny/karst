// The gateway side of auth, over a real `@karst/auth` store and a real listener: routes answer in
// every application phase, the same-Origin POST rule applies, and the limiter sees socket addresses.
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openProjectAuth, type ProjectAuth } from "@karst/auth";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createHttpInvocationTransport } from "../../client-runtime/src/index.js";
import type { ProjectActivityEventV1 } from "../src/activity.js";
import {
  createProjectBrowserGateway,
  startProjectBrowserService,
  type RunningProjectBrowserService,
} from "../src/project-browser-service.js";
import { createServedRelease } from "../src/served-release.js";
import { createAuthoringEvents } from "../src/authoring-events.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import { classifyRoute, routeRefusal } from "../src/project-route-gate.js";

const SIGN_UP = "/__karst/auth/sign-up/email";
const SIGN_IN = "/__karst/auth/sign-in/email";
const SIGN_IN_PAGE = "/__karst/sign-in";
const CREDENTIALS = { email: "visitor@example.test", password: "a long password", name: "V" };

const bytes = (name: string) => new TextEncoder().encode(`/* ${name} */`);
const shell = new ProjectShellAssets({
  javascript: bytes("javascript"),
  stylesheet: bytes("stylesheet"),
  uiStylesheet: bytes("uiStylesheet"),
  graphJavascript: bytes("export class Graph {}"),
  highlighterJavascript: bytes("highlighterJavascript"),
  sansFontLatin: new Uint8Array([1]),
  sansFontLatinExt: new Uint8Array([2]),
  programRuntimeJavascript: bytes("programRuntimeJavascript"),
});

interface Served {
  readonly origin: string;
  readonly port: number;
  emit(event: ProjectActivityEventV1): void;
  close(): Promise<void>;
}

async function serve(auth?: ProjectAuth): Promise<Served> {
  const port = await reserveLoopbackPort();
  const listeners = new Set<(event: ProjectActivityEventV1) => void>();
  const subscribe = (listener: (event: ProjectActivityEventV1) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const events = createAuthoringEvents(() => undefined);
  createServedRelease({ subscribeActivity: subscribe, events });
  const gateway = createProjectBrowserGateway({
    events,
    browserOrigin: `http://127.0.0.1:${String(port)}/`,
    bindHost: "0.0.0.0",
    shell,
    ...(auth === undefined
      ? {}
      : {
          auth: {
            ...auth,
            mintUserAssertion: () => "not-reached-without-a-session",
            routeGate: { classifyRoute, routeRefusal },
          },
        }),
  });
  const running: RunningProjectBrowserService = await startProjectBrowserService({ gateway, port });
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    port,
    emit: (event) => {
      for (const listener of listeners) listener(event);
      events.post({ kind: "activity", event });
    },
    close: () => running.close(),
  };
}

interface Answer {
  readonly status: number;
  readonly text: string;
  readonly headers: import("node:http").IncomingHttpHeaders;
  json(): { readonly code?: string };
}

/** One request over a real socket, from `localAddress`, so the service sees that address. */
function call(
  served: Served,
  path: string,
  options: {
    readonly method?: string;
    readonly localAddress?: string;
    readonly origin?: string | null;
    readonly body?: string;
    readonly headers?: Readonly<Record<string, string>>;
  } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const origin = options.origin === undefined ? served.origin : options.origin;
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port: served.port,
        path,
        method: options.method ?? (options.body === undefined ? "GET" : "POST"),
        // A fresh connection per call, so `localAddress` applies.
        agent: false,
        ...(options.localAddress === undefined ? {} : { localAddress: options.localAddress }),
        headers: {
          ...(origin === null ? {} : { origin }),
          ...(options.body === undefined ? {} : { "content-type": "application/json" }),
          ...options.headers,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({
            status: response.statusCode ?? 0,
            text,
            headers: response.headers,
            json: () => JSON.parse(text) as { readonly code?: string },
          });
        });
      },
    );
    request.on("error", reject);
    request.end(options.body);
  });
}

describe("gateway with auth mounted", () => {
  let directory: string;
  let auth: ProjectAuth;
  let served: Served;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "karst-gateway-auth-"));
    auth = await openProjectAuth({
      stateDirectory: join(directory, "auth"),
      signup: "invite",
      writeTerminal: () => undefined,
    });
    served = await serve(auth);
  });
  afterAll(async () => {
    await served.close();
    auth.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("answers the closed route table and 404 for everything else under the mount", async () => {
    expect((await call(served, "/__karst/auth/get-session")).status).toBe(200);
    for (const path of [
      "/__karst/auth/list-sessions",
      "/__karst/auth/not-a-route",
      "/__karst/auth/get-session/",
    ]) {
      const answer = await call(served, path);
      expect([path, answer.status, answer.text]).toEqual([path, 404, "auth-route-not-found"]);
    }
    const posted = await call(served, "/__karst/auth/get-session", { body: "{}" });
    expect([posted.status, posted.text]).toEqual([404, "auth-route-not-found"]);
  });

  it("refuses a POST with an absent or foreign Origin before it reaches the library", async () => {
    for (const path of [SIGN_UP, SIGN_IN, SIGN_IN_PAGE, "/__karst/auth/sign-out"]) {
      for (const origin of [null, "http://other.example.test"]) {
        const answer = await call(served, path, {
          origin,
          body: JSON.stringify(CREDENTIALS),
        });
        expect([path, origin, answer.status, answer.text]).toEqual([
          path,
          origin,
          403,
          "project-origin-refused",
        ]);
      }
    }
  });

  it("answers with the application absent and with its delivery held, while / keeps its state", async () => {
    const answers = async () => {
      const page = await call(served, SIGN_IN_PAGE);
      expect(page.status).toBe(200);
      expect(page.headers["content-type"]).toContain("text/html");
      const signUp = await call(served, SIGN_UP, {
        localAddress: "127.0.0.4",
        body: JSON.stringify(CREDENTIALS),
      });
      // Reached the admission rule: no admin exists and the request holds no admin link.
      expect([signUp.status, signUp.json().code]).toEqual([403, "KST_SIGN_UP_REFUSED"]);
    };
    // Absent: nothing was ever delivered.
    const absent = await call(served, "/storage/x");
    expect([absent.status, absent.text]).toEqual([503, "project-waiting"]);
    expect((await call(served, "/")).text).toContain("data-project-bootstrap");
    await answers();
    // Failed: the application's delivery is held, and what needs it reads the coded hold.
    served.emit({
      kind: "delivery-held",
      acceptedRecordId: "record",
      stage: "serving-ready",
      diagnostic: {
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
        fault: "system",
        message: "the application failed",
      },
    } as unknown as ProjectActivityEventV1);
    const held = await call(served, "/storage/x");
    expect(held.status).toBe(503);
    expect(held.text).toContain("KST_PROJECT_HOST_OPERATION_FAILED");
    await answers();
  });

  it("limits two socket addresses separately and ignores a forged forwarding header", async () => {
    const attempt = (localAddress: string, forged?: string) =>
      call(served, SIGN_IN, {
        localAddress,
        body: JSON.stringify({ email: "nobody@example.test", password: "wrong password" }),
        ...(forged === undefined ? {} : { headers: { "x-forwarded-for": forged } }),
      });
    let requests = 0;
    for (; requests < 20; requests += 1) {
      // A new forged value per request: were it the key, this address would never be limited.
      if ((await attempt("127.0.0.2", `203.0.113.${String(requests)}`)).status === 429) break;
    }
    expect(requests).toBeGreaterThan(0);
    expect(requests).toBeLessThan(20);
    // One address's limit: still limited under another forged value, and another address is not.
    expect((await attempt("127.0.0.2", "198.51.100.7")).status).toBe(429);
    const other = await attempt("127.0.0.3");
    expect(other.status).not.toBe(429);
    expect(other.json().code).toBeDefined();
  });

  it("answers KST_ACCOUNT_STORE_UNAVAILABLE on an identity route when the store cannot read a session, and nothing else needs it", async () => {
    const owner = await mkdtemp(join(tmpdir(), "karst-gateway-fault-"));
    const failing = await openProjectAuth({
      stateDirectory: join(owner, "auth"),
      signup: "invite",
      writeTerminal: () => undefined,
    });
    const faulted = await serve(failing);
    try {
      const invite = (
        await failing.handle(
          new Request(`${faulted.origin}${(await failing.issueAdminLink())!}`, {
            headers: { host: `127.0.0.1:${String(faulted.port)}` },
          }),
          { remoteAddress: "127.0.0.9" },
        )
      ).headers
        .getSetCookie()[0]!
        .split(";", 1)[0]!;
      const signUp = await call(faulted, SIGN_UP, {
        localAddress: "127.0.0.9",
        headers: { cookie: invite },
        body: JSON.stringify(CREDENTIALS),
      });
      const session = (signUp.headers["set-cookie"] ?? [])
        .find((line) => line.includes(".session_token="))!
        .split(";", 1)[0]!;
      failing.close();
      for (const path of ["/", "/storage/x", "/deep/link"]) {
        const answer = await call(faulted, path, {
          headers: { cookie: session, accept: "text/html" },
        });
        expect([path, answer.status, answer.json().code]).toEqual([
          path,
          503,
          "KST_ACCOUNT_STORE_UNAVAILABLE",
        ]);
      }
      // The page's own transport reads a server function's fault as this code: nothing ran.
      const transport = createHttpInvocationTransport({
        fetch: async (url, init) => {
          const answer = await call(faulted, String(url), {
            ...(typeof init?.body === "string" ? { body: init.body } : {}),
            headers: {
              ...Object.fromEntries(new Headers(init?.headers)),
              cookie: session,
              accept: "application/json",
            },
          });
          return new Response(answer.text, {
            status: answer.status,
            headers: answer.headers as Record<string, string>,
          });
        },
      });
      const send = {
        serverReferenceId: "ref",
        args: [],
        signal: new AbortController().signal,
      };
      for (const operation of ["operation", "query"] as const) {
        expect(await transport.acceptServerReference!({ ...send, transport: operation })).toEqual({
          ok: false,
          code: "KST_ACCOUNT_STORE_UNAVAILABLE",
          fault: "system",
          message: expect.stringContaining("account store is unavailable"),
          repair: { id: "report-system-fault", params: { reason: "store-fault" } },
        });
      }
      // A resolve asks about an earlier send, whose outcome stays as unknown as it was.
      expect(
        await transport.resolveServerReference!({
          ...send,
          transport: "operation",
          correlationToken: "a".repeat(32),
        }),
      ).toEqual({ state: "unknown" });
      // A visitor holds no session, so an outage reads nothing for them.
      const visitor = await call(faulted, "/");
      expect([visitor.status, visitor.text.includes("data-project-bootstrap")]).toEqual([
        200,
        true,
      ]);
    } finally {
      await faulted.close();
      await rm(owner, { recursive: true, force: true });
    }
  });

  it("passes a body under the transport cap and answers 413 for one over it", async () => {
    const padded = (size: number) =>
      JSON.stringify({
        ...CREDENTIALS,
        name: "n".repeat(size - JSON.stringify(CREDENTIALS).length),
      });
    const under = await call(served, SIGN_UP, {
      localAddress: "127.0.0.5",
      body: padded(16 * 1024),
    });
    expect([under.status, under.json().code]).toEqual([403, "KST_SIGN_UP_REFUSED"]);
    const over = await call(served, SIGN_UP, {
      localAddress: "127.0.0.5",
      body: padded(64 * 1024),
    });
    expect([over.status, over.text]).toEqual([413, "project-browser-failed"]);
    // Far past the cap, the listener still answers rather than reading to the end or hanging.
    const far = await call(served, SIGN_UP, {
      localAddress: "127.0.0.5",
      body: padded(4 * 1024 * 1024),
    });
    expect([far.status, far.text]).toEqual([413, "project-browser-failed"]);
  });
});

describe("gateway with auth disabled", () => {
  let served: Served;
  beforeAll(async () => {
    served = await serve();
  });
  afterAll(() => served.close());

  it("treats the auth paths like any other path", async () => {
    // The gateway's answer to any unclaimed path while no application is served.
    const page = await call(served, SIGN_IN_PAGE);
    expect([page.status, page.text]).toEqual([503, "project-waiting"]);
    expect((await call(served, "/__karst/auth/get-session")).text).toBe("project-waiting");
    for (const path of [SIGN_IN_PAGE, SIGN_UP, "/__karst/auth/get-session"]) {
      // No Origin on a POST: mounted, this refuses `project-origin-refused`.
      const posted = await call(served, path, { origin: null, body: "{}" });
      const control = await call(served, "/some/page", { origin: null, body: "{}" });
      expect([path, posted.status, posted.text]).toEqual([path, control.status, control.text]);
    }
  });
});
