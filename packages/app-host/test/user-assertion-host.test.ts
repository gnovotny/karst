/**
 * The gateway's user assertion on real host request paths: a compiled page, its Router query and its
 * action served by a real host and the module-executor Worker, against a real database. The HTTP
 * entry and program paths own their cases in `http-entry-dispatch.live.test.ts`,
 * `program-native-query-http.test.ts` and `program-server-host-routes.test.ts`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { encodeTransportTuple } from "@karst/server-operation";
import { mintInvocationId } from "@karst/server-operation/host";
import { renderKarstMetadataDdl } from "@karst/db/shape";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  ACTIVE_QUERY_KEYS_REVISION,
  encodeActiveQueryKeyRequest,
} from "@karst/server-operation/query";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import { createPgDatabasePort } from "../src/database-port.js";
import { runtimeCollectionSchema } from "../src/module-database.js";
import {
  ServerHost,
  querySnapshotAttemptForHost,
  querySnapshotFaultForHost,
  type HostConfig,
} from "../src/host.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import {
  createOperationInvocationService,
  INVOCATION_CORRELATION_HEADER,
  INVOCATION_CORRELATION_RESOLVE_HEADER,
  INVOCATION_CORRELATION_STATE_HEADER,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import { QUERY_REFRESH_BINDING_HEADER } from "../src/query-refresh-binding.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";
import {
  UI_BOOTSTRAP_ATTEMPT_HEADER,
  UI_BOOTSTRAP_PATHS_V1,
  UI_BOOTSTRAP_RENDER_DEADLINE_MS,
  type UiBootstrapAttemptIdV1,
} from "../src/ui-bootstrap-protocol.js";
import { UI_DELIVERY_HOST_PATHS_V1 } from "../src/ui-delivery-host-protocol.js";
import {
  QUERY_BINDING_CLOSE_PATH_V1,
  USER_ASSERTION_HEADER,
  type QueryBindingCloseRequestV1,
} from "../src/user-assertion-protocol.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";
import {
  createHttpQueryRefreshTransport,
  type QueryRefreshEvent,
} from "../../client-runtime/src/query-transport.js";
import { readUiBootstrapTestAnswer } from "./ui-bootstrap-answer-support.js";
import { CHANGE_JOURNAL_TEST_DDL } from "./fixtures/physical-change-journal.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";
import { buildUiArtifact, UI_RENDER_PINS, UI_RENDER_TENANT } from "./ui-render-worker-support.js";

const verifications = vi.hoisted(() => ({ count: 0 }));
vi.mock("../src/user-assertion.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/user-assertion.js")>();
  return {
    ...actual,
    createUserAssertionVerifier: (
      ...args: Parameters<typeof actual.createUserAssertionVerifier>
    ) => {
      const verify = actual.createUserAssertionVerifier(...args);
      return (token: string, nowMs: number) => {
        verifications.count += 1;
        return verify(token, nowMs);
      };
    },
  };
});

const TOKEN = "user-assertion-host-bearer-000";
const AUDIENCE = "project-instance-a";
const ADA = {
  sub: "user:ada",
  sid: "session-ada",
  name: "Ada",
  email: "ada@example.test",
  platformRole: null,
  roles: [],
};
// Bob's account was created with no name.
const BOB = {
  sub: "user:bob",
  sid: "session-bob",
  name: "",
  email: "bob@example.test",
  platformRole: null,
  roles: [],
};
const SOURCES = [
  {
    path: "app/main.tsx",
    source: `import { action, query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
import { whoActs } from "./load";
import { whoReads } from "./reads";
import { notesRead } from "./notes";
import { notesSlowly } from "./notes-slow";
const who = query(whoReads, "who");
export const act = action(whoActs, "who-acts");
export const notes = action(notesRead, "notes-read");
export const notesLater = query(notesSlowly, "notes-later");
export function Who() { const value = createMemo(() => who()); return <p id="who">{value()}</p>; }
export default function App() { return <main><Loading fallback={<i>wait</i>}><Who /></Loading></main>; }`,
  },
  {
    path: "app/load.tsx",
    source: `"use server";
"use esm";
import { getRequestEvent } from "@solidjs/web";
import { currentUser } from "karst/auth";
const who = (user: { id: string; name: string; email: string } | null): string =>
  user === null ? "signed-out" : [user.id, user.name, user.email].join("|");
export async function whoActs(): Promise<string> {
  const seen = getRequestEvent().request.headers.has("x-karst-user");
  return "acted:" + who(currentUser()) + ":" + String(seen);
}
`,
  },
  {
    path: "app/reads.tsx",
    source: `"use esm";
import { GET } from "@solidjs/web/server-functions";
import { currentUser } from "karst/auth";
const who = (user: { id: string; name: string; email: string } | null): string =>
  user === null ? "signed-out" : [user.id, user.name, user.email].join("|");
export const whoReads = GET(async (): Promise<string> => {
  "use server";
  return "read:" + who(currentUser());
});
`,
  },
  {
    path: "app/notes-slow.tsx",
    source: `"use esm";
import { GET } from "@solidjs/web/server-functions";
import { find } from "karst/db";
export const notesSlowly = GET(async (): Promise<string> => {
  "use server";
  await new Promise<void>((resolve) => setTimeout(() => resolve(), 1_000));
  const rows = await find({ collection: "note", select: { body: true } });
  return rows.map((row) => row.body).sort().join(",");
});
`,
  },
  {
    path: "app/notes.tsx",
    source: `"use server";
"use esm";
import { find } from "karst/db";
export async function notesRead(): Promise<string> {
  const rows = await find({ collection: "note", select: { body: true } });
  return rows.map((row) => row.body).sort().join(",");
}
`,
  },
  {
    path: "app/schema.ts",
    source: `import { collection } from "karst/db";
export const Task = collection("task", { title: { type: "text", required: true } });
export const Note = collection("note", { ownerId: { type: "text" }, body: { type: "text" } }, {
  access: { ownerField: "ownerId", read: { any: ["owner", { role: "staff" }] } },
});
`,
  },
];

async function unusedLoopbackPort(): Promise<number> {
  const reservation = createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) =>
    reservation.close((error) => (error === undefined ? resolve() : reject(error))),
  );
  return port;
}

describe("the gateway's user assertion on host request paths", () => {
  let artifact: VersionArtifact;
  let root: string;
  let database: PostgresTestDatabase;
  const signer = createUserAssertionSigner(AUDIENCE);
  const hosts: ServerHost[] = [];

  beforeAll(async () => {
    artifact = (await buildUiArtifact(SOURCES, true)).published;
    root = await mkdtemp(join(tmpdir(), "karst-user-assertion-host-"));
    await new FsArtifactStore(root).publish(artifact);
    database = await openPostgresTestDatabase();
    await database.exec(CHANGE_JOURNAL_TEST_DDL);
    await database.exec(renderKarstMetadataDdl());
    await database.exec(INVOCATION_JOURNAL_DDL);
    await database.exec("create table public.task (id uuid primary key, title text)");
    const note = runtimeCollectionSchema(artifact.serverCollectionFacts!).collections.note!;
    const owner = note.fields.ownerId!.physicalName;
    const body = note.fields.body!.physicalName;
    await database.exec(
      `create table ${note.physicalTable} (id uuid primary key, "${owner}" text, "${body}" text);
       insert into ${note.physicalTable} (id, "${owner}", "${body}") values
         ('00000000-0000-4000-8000-000000000001', '${ADA.sub}', 'ada-note'),
         ('00000000-0000-4000-8000-000000000002', '${BOB.sub}', 'bob-note')`,
    );
  }, 300_000);

  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.close();
  });

  afterAll(async () => {
    await database?.close().catch(() => undefined);
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  async function openHost(
    extra: Partial<HostConfig> = {
      userAssertion: createUserAssertionVerifier(signer.verification),
    },
  ) {
    const port = await unusedLoopbackPort();
    const origin = `http://127.0.0.1:${port}`;
    const perimeter = validateAnonymousPerimeterConfig({
      localAppId: `local-app:${UI_RENDER_TENANT}`,
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
    let target: OperationInvocationService | undefined;
    const host = new ServerHost({
      tenantId: UI_RENDER_TENANT,
      artifactRoot: root,
      port,
      authToken: TOKEN,
      anonymousPerimeter: perimeter.ok,
      anonymousPerimeterRecordSink: () => undefined,
      pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
      budgets: { allocPerRequest: 20_000, residueDeadlineMs: 5_000 },
      enableUiPlanBinding: true,
      artifactPins: UI_RENDER_PINS,
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      applicationDatabasePort: database.port(),
      operationInvocation: {
        invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
        owns: (reference, pinned) => target?.owns(reference, pinned) ?? false,
        invoke: (...args) => target!.invoke(...args),
      },
      ...extra,
    });
    hosts.push(host);
    let next = 0;
    target = createOperationInvocationService({
      serving: host.operationServingAuthority(),
      runtime: createServerOperationRuntime({
        tenantId: UI_RENDER_TENANT,
        serving: host.operationServingAuthority(),
        querySnapshotAttemptFor: (image) => querySnapshotAttemptForHost(host, image),
        querySnapshotFaultFor: (image) => querySnapshotFaultForHost(host, image),
        sessionStore: { currentSession: () => host.anonymousSessionIncarnation() },
        invocationStore: { currentHandle: () => undefined },
        journal: createInvocationJournalPg({
          database: createPgDatabasePort(database.pool),
          reportSystemFault() {},
        }),
        budgets: { allocPerRequest: 20_000, residueDeadlineMs: 5_000 },
        mintInvocationId: () =>
          mintInvocationId(`inv:user-assertion:${globalThis.crypto.randomUUID()}:${++next}`),
      }),
    });
    await host.listen();
    await host.activate(artifact.v);
    return { host, origin };
  }

  const operations = () => decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations!);
  const reference = (name: string) => {
    const row = operations().serverReferences.find((candidate) => candidate.exportName === name);
    if (row === undefined) throw new Error(`no server reference ${name}`);
    return row.serverReferenceId;
  };
  const dataUrl = (origin: string, name: string) =>
    `${origin}/_server/data/${encodeURIComponent(reference(name))}`;
  const asUser = (token: string | undefined): Record<string, string> =>
    token === undefined ? {} : { [USER_ASSERTION_HEADER]: token };
  const read = (origin: string, headers: Record<string, string>) =>
    fetch(`${dataUrl(origin, "whoReads")}?args=${encodeURIComponent("[]")}`, { headers });
  const act = (origin: string, headers: Record<string, string>, name = "whoActs") =>
    fetch(dataUrl(origin, name), {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "x-server-function-format": "8",
        "x-server-function-instance": "user-assertion",
        ...headers,
      },
      body: "[]",
    });
  const valueOf = async (response: Response): Promise<unknown> => {
    const text = await response.text();
    expect(response.status, text).toBe(200);
    const parsed = JSON.parse(text) as unknown;
    return typeof parsed === "object" && parsed !== null && "value" in parsed
      ? parsed.value
      : parsed;
  };
  const renderedHtml = async (origin: string, fill: string, headers: Record<string, string>) => {
    const attemptId = `pba1_${fill.repeat(32)}` as UiBootstrapAttemptIdV1;
    const response = await fetch(`${origin}${UI_BOOTSTRAP_PATHS_V1.open}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`,
        ...headers,
      },
      body: JSON.stringify({
        revision: 1,
        kind: "open",
        attemptId,
        versionId: artifact.v,
        url: `${origin}/`,
        reserved: false,
        renderBudgetMs: UI_BOOTSTRAP_RENDER_DEADLINE_MS,
      }),
    });
    expect(response.status).toBe(200);
    return JSON.stringify(await readUiBootstrapTestAnswer(response, attemptId));
  };

  it("runs a page render, a /_server query and an action as the user, and as null signed out", async () => {
    const { origin } = await openHost();
    const token = () => signer.mint(ADA, Date.now());

    expect(await renderedHtml(origin, "a", asUser(token()))).toContain(
      "read:user:ada|Ada|ada@example.test",
    );
    expect(await renderedHtml(origin, "b", {})).toContain("read:signed-out");

    expect(await valueOf(await read(origin, asUser(token())))).toBe(
      "read:user:ada|Ada|ada@example.test",
    );
    expect(await valueOf(await read(origin, {}))).toBe("read:signed-out");

    // The second field is whether authored code could see the assertion: it never can.
    expect(await valueOf(await act(origin, asUser(token())))).toBe(
      "acted:user:ada|Ada|ada@example.test:false",
    );
    expect(await valueOf(await act(origin, {}))).toBe("acted:signed-out:false");
  }, 120_000);

  it("a route with no karst/auth import reads as the caller, with the roles the assertion carries", async () => {
    const { origin } = await openHost();
    const notes = async (claims?: Parameters<typeof signer.mint>[0]) =>
      valueOf(
        await act(
          origin,
          asUser(claims === undefined ? undefined : signer.mint(claims, Date.now())),
          "notesRead",
        ),
      );
    expect(await notes(ADA)).toBe("ada-note");
    expect(await notes(BOB)).toBe("bob-note");
    expect(await notes()).toBe("");
    expect(await notes({ ...BOB, roles: ["staff"] })).toBe("ada-note,bob-note");
  }, 120_000);

  const singleFlight = (origin: string) => {
    const decoded = operations();
    const leaves = decoded.router.routes.filter((route) => route.children.length === 0);
    const reads = decoded.reads.filter((row) => row.settlement === "active-key");
    const noArguments = encodeTransportTuple([]);
    if (!noArguments.ok || leaves.length !== 1 || reads.length !== 1)
      throw new Error("the single-flight fixture is incomplete");
    const activeKeys = encodeActiveQueryKeyRequest({
      revision: ACTIVE_QUERY_KEYS_REVISION,
      leafRouteId: leaves[0]!.routeId,
      matches: [{ routeId: leaves[0]!.routeId, params: {} }],
      keys: [
        {
          queryUseSiteId: reads[0]!.queryUseSiteId,
          queryVersion: reads[0]!.queryVersion,
          encodedArguments: noArguments.encoded,
        },
      ],
    });
    if (activeKeys === undefined) throw new Error("the active keys do not encode");
    return {
      referer: `${origin}/`,
      "x-single-flight": "true",
      [ACTIVE_QUERY_KEYS_HEADER]: activeKeys,
    };
  };

  it("re-reads a single flight's active queries as the user, verifying the request once", async () => {
    const { origin } = await openHost();
    const flight = singleFlight(origin);

    const token = signer.mint(ADA, Date.now());
    verifications.count = 0;
    const signedIn = await act(origin, { ...flight, ...asUser(token) });
    const signedInText = await signedIn.text();
    expect(signedIn.status, signedInText).toBe(200);
    expect(signedIn.headers.get("x-single-flight")).toBe("true");
    expect(signedInText).toContain("read:user:ada|Ada|ada@example.test");
    expect(signedInText).not.toContain("read:signed-out");
    expect(verifications.count).toBe(1);

    const signedOut = await act(origin, flight);
    const signedOutText = await signedOut.text();
    expect(signedOut.status, signedOutText).toBe(200);
    expect(signedOutText).toContain("read:signed-out");
    expect(verifications.count).toBe(1);
  }, 120_000);

  it("runs a bootstrap lease only for the user it was opened for", async () => {
    const { origin } = await openHost();
    const attemptId = `pba1_${"c".repeat(32)}`;
    const reserved = await fetch(`${origin}${UI_BOOTSTRAP_PATHS_V1.reserve}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`,
        ...asUser(signer.mint(ADA, Date.now())),
      },
      body: JSON.stringify({ revision: 1, kind: "reserve", attemptId, versionId: artifact.v }),
    });
    expect(reserved.status).toBe(200);
    const onLease = { [UI_BOOTSTRAP_ATTEMPT_HEADER]: attemptId };

    const ada = () => asUser(signer.mint(ADA, Date.now()));
    expect(await valueOf(await read(origin, { ...onLease, ...ada() }))).toBe(
      "read:user:ada|Ada|ada@example.test",
    );
    for (const other of [asUser(signer.mint(BOB, Date.now())), {}]) {
      const refused = await read(origin, { ...onLease, ...other });
      expect(refused.status).toBe(410);
      const text = await refused.text();
      expect(text).toContain("KST_BOOTSTRAP_EXCHANGE_REFUSED");
      expect(text).toContain("not-issued");
      expect(text).not.toContain("user:ada");
    }
    // A failed assertion is refused even on a lease that holds a user.
    const refused = await read(origin, { ...onLease, ...asUser("forged") });
    expect(refused.status).toBe(401);
    // Refusing another user leaves the lease its own user's.
    expect(await valueOf(await read(origin, { ...onLease, ...ada() }))).toBe(
      "read:user:ada|Ada|ada@example.test",
    );
  }, 120_000);

  it("renders a reserved target only for the user who reserved it; signed out never gets it", async () => {
    const { origin } = await openHost();
    const attemptId = `pba1_${"d".repeat(32)}` as UiBootstrapAttemptIdV1;
    const control = (path: string, headers: Record<string, string>, body: object) =>
      fetch(`${origin}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${TOKEN}`,
          ...headers,
        },
        body: JSON.stringify({ revision: 1, attemptId, versionId: artifact.v, ...body }),
      });
    const ada = () => asUser(signer.mint(ADA, Date.now()));
    expect((await control(UI_BOOTSTRAP_PATHS_V1.reserve, ada(), { kind: "reserve" })).status).toBe(
      200,
    );
    const open = async (headers: Record<string, string>) =>
      JSON.stringify(
        await readUiBootstrapTestAnswer(
          await control(UI_BOOTSTRAP_PATHS_V1.open, headers, {
            kind: "open",
            url: `${origin}/`,
            reserved: true,
            renderBudgetMs: UI_BOOTSTRAP_RENDER_DEADLINE_MS,
          }),
          attemptId,
        ),
      );
    for (const other of [asUser(signer.mint(BOB, Date.now())), {}]) {
      const answer = await open(other);
      expect(answer).toContain("KST_RELOAD_TARGET_UNAVAILABLE");
      expect(answer).not.toContain("read:");
    }
    expect(await open(ada())).toContain("read:user:ada|Ada|ada@example.test");
  }, 120_000);

  it("gives two users of one route their own results, and a live binding attaches only for its reader", async () => {
    const { origin } = await openHost();
    const ada = () => asUser(signer.mint(ADA, Date.now()));
    const bob = () => asUser(signer.mint(BOB, Date.now()));
    expect(await valueOf(await read(origin, ada()))).toBe("read:user:ada|Ada|ada@example.test");
    expect(await valueOf(await read(origin, bob()))).toBe("read:user:bob||bob@example.test");

    const adaRead = await read(origin, ada());
    const handle = adaRead.headers.get(QUERY_REFRESH_BINDING_HEADER);
    await adaRead.body?.cancel();
    expect(handle).not.toBeNull();
    const attach = async (headers: Record<string, string>) => {
      const abort = new AbortController();
      const response = await fetch(`${origin}/_server/query-refresh`, {
        method: "POST",
        headers: { origin, "content-type": "application/json", ...headers },
        body: JSON.stringify({ bindings: [handle] }),
        signal: abort.signal,
      });
      const contentType = response.headers.get("content-type");
      const status = response.status;
      abort.abort();
      return { status, live: contentType?.startsWith("application/x-ndjson") === true };
    };
    expect(await attach(bob())).toMatchObject({ live: false });
    expect(await attach({})).toMatchObject({ live: false });
    expect(await attach(ada())).toEqual({ status: 200, live: true });
  }, 120_000);

  describe("closing live bindings", () => {
    const ADA_ELSEWHERE = {
      ...ADA,
      sid: "session-ada-elsewhere",
      platformRole: null,
      roles: [],
    };
    const opened: { dispose(): void }[] = [];
    afterEach(() => {
      for (const view of opened.splice(0)) view.dispose();
    });

    const closeBindings = async (origin: string, request: QueryBindingCloseRequestV1) => {
      const response = await fetch(`${origin}${QUERY_BINDING_CLOSE_PATH_V1}`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify(request),
      });
      expect(response.status).toBe(200);
      return ((await response.json()) as { value: { closed: number } }).value.closed;
    };

    it("a binding minted after its user's close attaches only under the roles it read with", async () => {
      const { origin } = await openHost();
      const STAFF = {
        sub: "user:cara",
        sid: "session-cara",
        name: "Cara",
        email: "cara@example.test",
        platformRole: null,
        roles: ["staff"],
      };
      const DEMOTED = { ...STAFF, roles: [] };
      const headers = (claims: typeof STAFF | typeof DEMOTED) =>
        asUser(signer.mint(claims, Date.now()));
      const later = (claims: typeof STAFF | typeof DEMOTED) =>
        fetch(`${dataUrl(origin, "notesSlowly")}?args=${encodeURIComponent("[]")}`, {
          headers: headers(claims),
        });
      const attached = async (handle: string, identity: Record<string, string>) => {
        const abort = new AbortController();
        const response = await fetch(`${origin}/_server/query-refresh`, {
          method: "POST",
          headers: { origin, "content-type": "application/json", ...identity },
          body: JSON.stringify({ bindings: [handle] }),
          signal: abort.signal,
        });
        const live = response.headers.get("content-type")?.startsWith("application/x-ndjson");
        abort.abort();
        return live === true;
      };

      const inFlight = later(STAFF);
      await new Promise((resolve) => setTimeout(resolve, 300));
      // Nothing to close yet: the query is still running, so its binding is minted after this.
      expect(await closeBindings(origin, { userId: STAFF.sub, sessions: "all" })).toBe(0);
      const answer = await inFlight;
      const handle = answer.headers.get(QUERY_REFRESH_BINDING_HEADER)!;
      expect(await valueOf(answer)).toBe("ada-note,bob-note");
      expect(handle).not.toBeNull();

      expect(await attached(handle, headers(DEMOTED))).toBe(false);
      // A sign-out takes the same order; a signed-out request has no user to attach as.
      expect(await attached(handle, {})).toBe(false);
      expect(await attached(handle, headers(STAFF))).toBe(true);

      // The client's refetch reads under the current roles, and that binding attaches.
      const refetched = await later(DEMOTED);
      const fresh = refetched.headers.get(QUERY_REFRESH_BINDING_HEADER)!;
      expect(await valueOf(refetched)).toBe("");
      expect(await attached(fresh, headers(DEMOTED))).toBe(true);
    }, 120_000);

    /** A query read as `claims`, its live binding attached through the browser's refresh transport. */
    const liveView = async (origin: string, claims: typeof ADA | null) => {
      const identity = () => (claims === null ? {} : asUser(signer.mint(claims, Date.now())));
      const answer = await read(origin, identity());
      const value = await answer.clone().text();
      const binding = answer.headers.get(QUERY_REFRESH_BINDING_HEADER)!;
      await answer.body?.cancel();
      const events: QueryRefreshEvent[] = [];
      const attachment = createHttpQueryRefreshTransport({
        fetch: (body, signal) =>
          fetch(`${origin}/_server/query-refresh`, {
            method: "POST",
            headers: { origin, "content-type": "application/json", ...identity() },
            body,
            signal,
          }),
      }).open({ binding }, { publish: (event) => events.push(event) });
      opened.push(attachment);
      await vi.waitFor(() => expect(events.map((event) => event.type)).toEqual(["ready"]));
      return { binding, events, value };
    };
    const closedBy = (view: { events: QueryRefreshEvent[] }) =>
      vi.waitFor(() =>
        expect(view.events.at(-1)).toMatchObject({
          type: "failure",
          failure: { code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN", retryable: true },
        }),
      );
    const stillOpen = (...views: { events: QueryRefreshEvent[] }[]) => {
      for (const view of views) expect(view.events.map((event) => event.type)).toEqual(["ready"]);
    };

    it("a sign-out closes that session's stream alone, and the page reconnects signed out", async () => {
      const { origin } = await openHost();
      const signingOut = await liveView(origin, ADA);
      const elsewhere = await liveView(origin, ADA_ELSEWHERE);
      const bob = await liveView(origin, BOB);
      const visitor = await liveView(origin, null);

      expect(await closeBindings(origin, { userId: ADA.sub, sessions: { only: ADA.sid } })).toBe(1);
      await closedBy(signingOut);
      stillOpen(elsewhere, bob, visitor);

      // A closed binding is gone for its own user too, so only a refetch makes a new one.
      const replay = await fetch(`${origin}/_server/query-refresh`, {
        method: "POST",
        headers: {
          origin,
          "content-type": "application/json",
          ...asUser(signer.mint(ADA, Date.now())),
        },
        body: JSON.stringify({ bindings: [signingOut.binding] }),
      });
      expect(replay.headers.get("content-type")).not.toContain("ndjson");
      await replay.body?.cancel();

      const reconnected = await liveView(origin, null);
      expect(signingOut.value).toContain("read:user:ada|Ada|ada@example.test");
      expect(reconnected.value).toContain("read:signed-out");
      expect(reconnected.binding).not.toBe(signingOut.binding);
    }, 120_000);

    it("revoking the others spares the session asking, and another user", async () => {
      const { origin } = await openHost();
      const asking = await liveView(origin, ADA);
      const other = await liveView(origin, ADA_ELSEWHERE);
      const bob = await liveView(origin, BOB);

      expect(await closeBindings(origin, { userId: ADA.sub, sessions: { except: ADA.sid } })).toBe(
        1,
      );
      await closedBy(other);
      stillOpen(asking, bob);
    }, 120_000);

    it("closing all of a user's, as revocation and a password change do, reconnects under the new session", async () => {
      const { origin } = await openHost();
      const first = await liveView(origin, ADA);
      const second = await liveView(origin, ADA_ELSEWHERE);
      const bob = await liveView(origin, BOB);

      expect(await closeBindings(origin, { userId: ADA.sub, sessions: "all" })).toBe(2);
      await closedBy(first);
      await closedBy(second);
      stillOpen(bob);

      const renewed = await liveView(origin, { ...ADA, sid: "session-ada-renewed" });
      expect(renewed.value).toContain("read:user:ada|Ada|ada@example.test");
      stillOpen(renewed, bob);

      // Bob's stream was live all along, not merely quiet.
      expect(await closeBindings(origin, { userId: BOB.sub, sessions: "all" })).toBe(1);
      await closedBy(bob);
      stillOpen(renewed);
    }, 120_000);

    it("a rendered page's binding records the session its document was opened under", async () => {
      const { origin } = await openHost();
      await renderedHtml(origin, "e", asUser(signer.mint(ADA, Date.now())));
      expect(
        await closeBindings(origin, { userId: ADA.sub, sessions: { only: "another-session" } }),
      ).toBe(0);
      expect(
        await closeBindings(origin, { userId: ADA.sub, sessions: { only: ADA.sid } }),
      ).toBeGreaterThan(0);
    }, 120_000);

    it("a reload target reserved under an ended session records the session that opens it", async () => {
      const { origin } = await openHost();
      const attemptId = `pba1_${"f".repeat(32)}` as UiBootstrapAttemptIdV1;
      const control = (path: string, claims: typeof ADA, body: object) =>
        fetch(`${origin}${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${TOKEN}`,
            ...asUser(signer.mint(claims, Date.now())),
          },
          body: JSON.stringify({ revision: 1, attemptId, versionId: artifact.v, ...body }),
        });
      await (await control(UI_BOOTSTRAP_PATHS_V1.reserve, ADA, { kind: "reserve" })).body?.cancel();
      await readUiBootstrapTestAnswer(
        await control(UI_BOOTSTRAP_PATHS_V1.open, ADA_ELSEWHERE, {
          kind: "open",
          url: `${origin}/`,
          reserved: true,
          renderBudgetMs: UI_BOOTSTRAP_RENDER_DEADLINE_MS,
        }),
        attemptId,
      );
      expect(await closeBindings(origin, { userId: ADA.sub, sessions: { only: ADA.sid } })).toBe(0);
      expect(
        await closeBindings(origin, { userId: ADA.sub, sessions: { only: ADA_ELSEWHERE.sid } }),
      ).toBeGreaterThan(0);
    }, 120_000);

    it("a frame on a mount after a re-sign-in records the new session", async () => {
      const { origin } = await openHost();
      const attemptId = `pba1_${"9".repeat(32)}` as UiBootstrapAttemptIdV1;
      const post = (path: string, claims: typeof ADA, body: object) =>
        fetch(`${origin}${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${TOKEN}`,
            ...asUser(signer.mint(claims, Date.now())),
          },
          body: JSON.stringify({ revision: 1, ...body }),
        });
      const answer = await readUiBootstrapTestAnswer(
        await post(UI_BOOTSTRAP_PATHS_V1.open, ADA, {
          kind: "open",
          attemptId,
          versionId: artifact.v,
          url: `${origin}/`,
          reserved: false,
          renderBudgetMs: UI_BOOTSTRAP_RENDER_DEADLINE_MS,
        }),
        attemptId,
      );
      if (answer.kind !== "ssr") throw new Error(`expected a rendered document: ${answer.kind}`);
      const attached = (await (
        await post(UI_DELIVERY_HOST_PATHS_V1.attach, ADA, {
          kind: "attach",
          browserClientId: `pbc1_${"b".repeat(32)}`,
          attemptId,
          versionId: artifact.v,
          releaseImageId: answer.shell.releaseImageId,
          url: `${origin}/`,
          cursor: { epoch: "epoch-1", seq: 1 },
        })
      ).json()) as { kind: string; mountId: string };
      expect(attached.kind).toBe("attached");

      // Signed out everywhere, then signed in again: the mount's document session is gone.
      expect(await closeBindings(origin, { userId: ADA.sub, sessions: "all" })).toBeGreaterThan(0);
      const { mountId } = attached;
      const admission = (await (
        await post(UI_DELIVERY_HOST_PATHS_V1.navigate, ADA_ELSEWHERE, {
          kind: "navigate",
          mountId,
          intent: {
            revision: 1,
            kind: "navigation-intent",
            epoch: 1,
            url: { pathname: "/", search: "" },
            adopt: [],
          },
        })
      ).json()) as { kind: string; levels: { routeId: string }[] };
      expect(admission.kind).toBe("navigation-accepted");
      const issued = (await (
        await post(UI_DELIVERY_HOST_PATHS_V1.issue, ADA_ELSEWHERE, {
          kind: "issue",
          mountId,
          trigger: { kind: "navigation", epoch: 1, routeId: admission.levels[0]!.routeId },
        })
      ).json()) as { deliveryId: string };
      const frames = await (
        await post(UI_DELIVERY_HOST_PATHS_V1.open, ADA_ELSEWHERE, {
          kind: "open",
          deliveryId: issued.deliveryId,
        })
      ).text();
      expect(frames).toContain("read:user:ada|Ada|ada@example.test");

      expect(await closeBindings(origin, { userId: ADA.sub, sessions: { only: ADA.sid } })).toBe(0);
      expect(
        await closeBindings(origin, { userId: ADA.sub, sessions: { only: ADA_ELSEWHERE.sid } }),
      ).toBeGreaterThan(0);
    }, 120_000);

    it("a single flight's re-read records the session of its request", async () => {
      const { origin } = await openHost();
      const flight = await act(origin, {
        ...singleFlight(origin),
        ...asUser(signer.mint(ADA, Date.now())),
      });
      expect(flight.status).toBe(200);
      await flight.body?.cancel();
      expect(
        await closeBindings(origin, { userId: ADA.sub, sessions: { only: ADA_ELSEWHERE.sid } }),
      ).toBe(0);
      expect(
        await closeBindings(origin, { userId: ADA.sub, sessions: { only: ADA.sid } }),
      ).toBeGreaterThan(0);
    }, 120_000);

    it("is the gateway's alone, and takes only a well-formed request", async () => {
      const { origin } = await openHost();
      const view = await liveView(origin, ADA);
      const send = (init: RequestInit) =>
        fetch(`${origin}${QUERY_BINDING_CLOSE_PATH_V1}`, init).then((response) => response.status);
      const bearer = { authorization: `Bearer ${TOKEN}` };
      const body = JSON.stringify({ userId: ADA.sub, sessions: "all" });
      expect(await send({ method: "POST", body })).toBe(401);
      expect(
        await send({ method: "POST", body, headers: { authorization: "Bearer not-the-token" } }),
      ).toBe(401);
      expect(await send({ headers: bearer })).toBe(405);
      for (const invalid of [
        {},
        { userId: ADA.sub },
        { userId: "", sessions: "all" },
        { userId: ADA.sub, sessions: "some" },
        { userId: ADA.sub, sessions: { only: ADA.sid, except: ADA.sid } },
        { userId: ADA.sub, sessions: "all", extra: true },
      ]) {
        expect(await send({ method: "POST", headers: bearer, body: JSON.stringify(invalid) })).toBe(
          400,
        );
      }
      stillOpen(view);
    }, 120_000);
  });

  it("finds nothing on another user's correlation token, and its own user recovers the result", async () => {
    const { origin } = await openHost();
    const token = globalThis.crypto.randomUUID().replaceAll("-", "");
    const correlated = {
      [INVOCATION_CORRELATION_HEADER]: Buffer.from(JSON.stringify({ revision: 1, token })).toString(
        "base64url",
      ),
    };
    const ada = () => ({ ...correlated, ...asUser(signer.mint(ADA, Date.now())) });
    const stateOf = async (response: Response) => {
      const state = response.headers.get(INVOCATION_CORRELATION_STATE_HEADER);
      const text = await response.text();
      expect(text).not.toContain("user:ada");
      return state;
    };

    expect(await valueOf(await act(origin, ada()))).toBe(
      "acted:user:ada|Ada|ada@example.test:false",
    );
    const resolve = { [INVOCATION_CORRELATION_RESOLVE_HEADER]: "1" };
    for (const other of [asUser(signer.mint(BOB, Date.now())), {}]) {
      const sent = { ...correlated, ...other };
      expect(await stateOf(await act(origin, sent))).toBe("unknown");
      expect(await stateOf(await act(origin, { ...sent, ...resolve }))).toBe("unknown");
    }
    expect(await valueOf(await act(origin, ada()))).toBe(
      "acted:user:ada|Ada|ada@example.test:false",
    );
    expect(await valueOf(await act(origin, { ...ada(), ...resolve }))).toBe(
      "acted:user:ada|Ada|ada@example.test:false",
    );
  }, 120_000);

  it("refuses every assertion that does not verify with KST_USER_ASSERTION_INVALID, before the handler", async () => {
    const { origin } = await openHost();
    const now = Date.now();
    const valid = signer.mint(ADA, now);
    const [, payload] = valid.split(".") as [string, string, string];
    const unsigned = Buffer.from('{"alg":"none","typ":"karst-user"}').toString("base64url");
    const refused: readonly (readonly [string, string])[] = [
      ["wrong key", createUserAssertionSigner(AUDIENCE).mint(ADA, now)],
      ["another project", createUserAssertionSigner("project-instance-b").mint(ADA, now)],
      ["expired", signer.mint(ADA, now - 3_600_000)],
      ["alg none", `${unsigned}.${payload}.`],
      ["garbage", "not-a-token"],
    ];
    const wrongAudience = createUserAssertionSigner("project-instance-b");
    const sameKey = await openHost({
      userAssertion: createUserAssertionVerifier({
        publicKey: wrongAudience.verification.publicKey,
        audience: AUDIENCE,
      }),
    });
    const expectRefused = async (response: Response, label: string) => {
      const body = await response.text();
      expect(response.status, label).toBe(401);
      expect(JSON.parse(body), label).toMatchObject({
        ok: false,
        code: "KST_USER_ASSERTION_INVALID",
        fault: "system",
      });
      expect(body, label).not.toContain("acted:");
    };
    await expectRefused(
      await act(sameKey.origin, asUser(wrongAudience.mint(ADA, now))),
      "wrong aud",
    );
    for (const [label, token] of refused) {
      await expectRefused(await act(origin, asUser(token)), label);
      await expectRefused(await read(origin, asUser(token)), label);
      const bootstrap = await fetch(`${origin}${UI_BOOTSTRAP_PATHS_V1.reserve}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${TOKEN}`,
          ...asUser(token),
        },
        body: JSON.stringify({
          revision: 1,
          kind: "reserve",
          attemptId: `pba1_${"d".repeat(32)}`,
          versionId: artifact.v,
        }),
      });
      await expectRefused(bootstrap, label);
    }
  }, 120_000);

  it("admits only the verified assertion at the perimeter; every other coordinate still refuses", async () => {
    const { origin } = await openHost();
    const token = signer.mint(ADA, Date.now());
    const coordinate = await fetch(
      `${dataUrl(origin, "whoReads")}?args=${encodeURIComponent("[]")}&versionId=other`,
      { headers: asUser(token) },
    );
    expect(coordinate.status).toBe(500);
    expect(await coordinate.json()).toMatchObject({
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      repair: { params: { phase: "isolation-predicate" } },
    });

    // With no key configured the header is an attachment claim like any other.
    const noKey = await openHost({});
    const unverified = await read(noKey.origin, asUser(token));
    expect(unverified.status).toBe(500);
    expect(await unverified.json()).toMatchObject({
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      repair: { params: { phase: "attachment-claim" } },
    });
    expect(await valueOf(await read(noKey.origin, {}))).toBe("read:signed-out");
  }, 120_000);
});
