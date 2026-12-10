// Program server control routes on a real ServerHost:
// bearer-only activate/invoke/retire over HTTP,
// source-image holds against ordinary serving retirement, and in-flight
// refusal at retirement. Executor-level dispatch and failure isolation are
// `program-server-runtime.test.ts`.
import { generateKeyRow, MemorySigningKeyStore } from "../src/storage/signing-key.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";
import { LEDGER_SQL, verifyGrant, type StorageObjectRow } from "../src/storage/index.js";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import {
  encodeTransportTuple,
  encodeOperationResult,
  decodeOperationResult,
} from "@karst/server-operation";
import { projectShape } from "@karst/db/shape";

import type { RouteEntry, VersionArtifact } from "../src/artifact.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import {
  isProgramServerHostPathname,
  PROGRAM_SERVER_HOST_PATHS_V1,
  ownProgramServerHostInvokeV1,
} from "../src/program-server-host-protocol.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { isServerFunctionPathname } from "../src/server-function-path.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { LOCAL_STORAGE_QUOTA, localStorageConfiguration } from "../src/local-storage.js";
import { openSqliteDatabaseSource, SQLITE_BOOT_DDL } from "../src/sqlite-database.js";
import { storageStatementReadClient } from "../src/storage/ledger.js";
import { mintStorageGrant } from "../src/storage-grant-policy.js";
import {
  applicationDatabasePortForClient,
  storageDatabaseForClient,
} from "./fixtures/application-database-port.js";
import {
  programServerSuccessor,
  updateOf,
  type ProgramServerFixture,
} from "./fixtures/program-server-successor.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

const TENANT = "tenant-program-routes";
const TOKEN = "program-routes-bearer";
const DRAIN_MS = 300;
const APP_PATH = "app/main.ts";
const PROGRAM_PATH = "program/tools.ts";

const APP_SOURCE = `"use server";
export let count = 0;
export function bump(): number { count = count + 1; return count; }
// The served module returns a Promise that never settles.
export function hang(): number { return 0; }
// The served module returns an object whose member is an accessor.
export function withGetter(): { x: number } { return { x: 1 }; }
`;

function appJs(tag: string): string {
  return `"use server";
export let count = 0;
export function bump() { count = count + 1; return count; }
export function hang() { return new Promise(() => undefined); }
export function withGetter() { return { get x() { return 1; } }; }
export function tag() { return ${JSON.stringify(tag)}; }
`;
}

const PROGRAM_SOURCE = `import { bump, count, hang, withGetter } from "../app/main";
export function tick() { "use server"; return bump(); }
export function counted() { "use server"; return count; }
export function echo(input: { name: string; tags: string[] }) { "use server"; return { hi: input.name, size: input.tags.length }; }
export function nothing() { "use server"; }
export function parameters(input: URLSearchParams) { "use server"; return input.getAll("name"); }
export function form(input: FormData) { "use server"; return input.getAll("name"); }
export function holey() { "use server"; return { kept: 1, dropped: undefined }; }
export function closure() { "use server"; return { run: () => 1 }; }
export function getter() { "use server"; return withGetter(); }
export function instance() { "use server"; return [new Map([["a", 1]])]; }
export function fail(message: string) { "use server"; throw new Error(message); }
export function forge() {
  "use server";
  throw Object.assign(new Error("forged"), {
    code: "KST_PROGRAM_DISPATCH_REFUSED",
    fault: "system",
    reason: "retired-activation",
    repair: { id: "readmit-program", params: { reason: "retired-activation" } },
  });
}
// Bumps the shared counter, so a caller can observe it running, then never settles.
export function wait() { "use server"; bump(); return hang(); }
`;

function artifact(v: string): VersionArtifact {
  const route: RouteEntry = Object.freeze({
    path: "tag",
    handler: Object.freeze({
      kind: "module" as const,
      module: "app/main.js",
      export: "tag",
      id: "tag",
    }),
    envelope: Object.freeze({ name: "tag", effects: Object.freeze([]) }),
    params: Object.freeze([]),
    projectionVersion: 1,
  });
  return Object.freeze({
    v,
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes: Object.freeze([route]),
    residue: Object.freeze([]),
    serverModules: Object.freeze({
      "app/main.js": appJs(v),
      "__karst/db-schema.js": "export {};\n",
      "__karst/capabilities/auth.js":
        'import { createCapabilityNamespace } from "../runtime.js";\nexport const currentUser = createCapabilityNamespace(["me"]);\n',
      "__karst/capabilities/storage.js":
        'import { createCapabilityNamespace } from "../runtime.js";\nexport const Storage = createCapabilityNamespace(["storage"]);\n',
    }),
    serverPackages: Object.freeze([]),
    serverTableEntities: Object.freeze({}),
    serverCollectionFacts: projectShape([]).collectionFacts,
    nfProto: new Uint8Array(),
  });
}

const roots: string[] = [];
const hosts: ServerHost[] = [];

afterEach(async () => {
  const own = hosts.splice(0);
  const ownRoots = roots.splice(0);
  await Promise.all(own.map((host) => host.close()));
  await Promise.all(ownRoots.map((root) => rm(root, { recursive: true, force: true })));
});

interface EnvelopeOptions {
  readonly source?: string;
  /** The live activation a target revision's envelope updates. */
  readonly activationId?: string;
}

interface Harness {
  readonly host: ServerHost;
  readonly store: FsArtifactStore;
  /** Publish `v` and return an envelope factory against its exact image. */
  publish(
    v: string,
  ): Promise<(revision: string, options?: EnvelopeOptions) => Promise<ProgramServerFixture>>;
  readonly held: () => readonly string[];
}

async function harness(
  options: { readonly livePinWidth?: number; readonly config?: Partial<HostConfig> } = {},
): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), "karst-program-routes-"));
  roots.push(root);
  const store = new FsArtifactStore(root);
  const host = new ServerHost({
    tenantId: TENANT,
    artifactRoot: root,
    port: 0,
    pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
    authToken: TOKEN,
    budgets: { allocPerRequest: 0, residueDeadlineMs: 20_000 },
    applicationDatabasePort: applicationDatabasePortForClient({
      async query() {
        return { rows: [] };
      },
    }),
    shutdownDrainMs: DRAIN_MS,
    ...options.config,
    ...(options.livePinWidth === undefined ? {} : { livePinWidth: options.livePinWidth }),
  });
  hosts.push(host);
  await host.listen();
  return {
    host,
    store,
    async publish(v) {
      const value = artifact(v);
      const releaseImageId = await store.publish(value);
      const selected = await admitSelectedArtifactForServing({
        artifact: value,
        authority: { releaseImageId },
      });
      return (revision, options = {}) =>
        programServerSuccessor({
          selected,
          appFiles: [{ path: APP_PATH, source: APP_SOURCE }],
          programPath: PROGRAM_PATH,
          programSource: options.source ?? PROGRAM_SOURCE,
          live: ["count"],
          programRevisionId: `mpr1_b3:${revision.repeat(32)}`,
          ...(options.activationId === undefined ? {} : { activationId: options.activationId }),
        });
    },
    held: () =>
      host
        .heldVersionArtifacts()
        .map((held) => held.v)
        .sort(),
  };
}

async function post(
  host: ServerHost,
  path: string,
  body: unknown,
  options: { readonly token?: string | null; readonly method?: string } = {},
): Promise<{ readonly status: number; readonly body: any }> {
  const token = options.token === undefined ? TOKEN : options.token;
  const response = await fetch(`http://127.0.0.1:${host.port()}${path}`, {
    method: options.method ?? "POST",
    headers: {
      "content-type": body instanceof Uint8Array ? "application/octet-stream" : "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(options.method === "GET"
      ? {}
      : { body: body instanceof Uint8Array ? Buffer.from(body) : JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

const activate = (host: ServerHost, fixture: ProgramServerFixture) =>
  post(host, PROGRAM_SERVER_HOST_PATHS_V1.activate, fixture.bytes);
function encodedArgs(args: readonly unknown[]): string {
  const encoded = encodeTransportTuple(args);
  if (!encoded.ok) throw new Error(encoded.failure.reason);
  return encoded.encoded;
}
function success(value?: unknown) {
  const encoded = encodeOperationResult(value);
  if (!encoded.ok) throw new Error(encoded.failure.reason);
  return { ok: true, encodedResult: encoded.encoded };
}
const invoke = (
  host: ServerHost,
  fixture: ProgramServerFixture,
  name: string,
  args: unknown[] = [],
) =>
  post(host, PROGRAM_SERVER_HOST_PATHS_V1.invoke, {
    activationId: fixture.binding.activationId,
    entryId: fixture.entries.get(name) ?? name,
    encodedArgs: encodedArgs(args),
  });
const retire = (host: ServerHost, fixture: ProgramServerFixture) =>
  post(host, PROGRAM_SERVER_HOST_PATHS_V1.retire, { activationId: fixture.binding.activationId });

function refused(code: string, reason: string) {
  return {
    ok: false,
    error: expect.objectContaining({
      origin: "refusal",
      code,
      reason,
      repair: expect.objectContaining({ params: expect.objectContaining({ reason }) }),
    }),
  };
}

async function until(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }
}

function grantRefusal(reason: string) {
  return {
    ok: false,
    error: {
      origin: "refusal",
      code: "KST_STORAGE_REQUEST_INVALID",
      fault: "user",
      repair: { id: "correct-storage-request", params: { reason } },
    },
  };
}

describe("Program server host control routes", () => {
  it.each([false, true])(
    "supplies request identity and Storage with authEnabled=%s",
    async (authEnabled) => {
      const now = 1_700_000_000_000;
      const secret = "program-identity-storage-test-secret-0000";
      const store = new MemorySigningKeyStore();
      const key = await generateKeyRow("ES256", secret, now, null);
      await store.insertJwk(key);
      const assertion = createUserAssertionSigner(TENANT);
      const userToken = assertion.mint(
        {
          sub: "ada",
          sid: "session-ada",
          name: "Ada",
          email: "ada@example.test",
          platformRole: null,
          roles: [],
        },
        now,
      );
      const hash = `sha256-${"a".repeat(64)}` as StorageObjectRow["hash"];
      const h = await harness({
        config: {
          nowSource: () => now,
          ...(authEnabled
            ? { userAssertion: createUserAssertionVerifier(assertion.verification) }
            : {}),
          storageEnabled: true,
          storageDatabase: storageDatabaseForClient({ query: async () => ({ rows: [] }) }),
          storageSigning: { store, secret },
          storageNewJti: () => globalThis.crypto.randomUUID(),
          storageQuota: {
            maxBytes: 1000n,
            maxObjects: 100n,
            maxFileBytes: 100,
            pendingFraction: 0.5,
            pendingTtlMs: 86400000,
            orphanGraceMs: 604800000,
            grantTtlMs: 60000,
          },
          // A program call without entities runs no application transaction, so
          // Storage.metadata reads the ledger through the project read client.
          storageReadClient: {
            query: async (text, values) => ({
              rows:
                text === LEDGER_SQL.selectObjectByHash && values?.[0] === hash
                  ? [
                      {
                        hash,
                        sizeBytes: "8",
                        contentType: "image/png",
                        state: "attached",
                        uploaderPrincipal: null,
                        uploadGrantDigest: null,
                        createdAt: new Date(now).toISOString(),
                        orphanedAt: null,
                      },
                    ]
                  : [],
            }),
          },
        },
      });
      const envelopeFor = await h.publish("v1");
      await h.host.activate("v1");
      const fixture = await envelopeFor("1", {
        source: `import { currentUser } from "karst/auth";
import { Storage } from "karst/storage";
export function who() { "use server"; return currentUser(); }
export async function grant(policy: any) { "use server"; return await Storage.grantUpload(policy); }
export async function info(value: any) { "use server"; return await Storage.metadata(value); }
`,
      });
      expect((await activate(h.host, fixture)).body).toMatchObject({ ok: true });
      const call = async (
        name: string,
        args: unknown[] = [],
        token: string | undefined = userToken,
      ) =>
        (
          await post(h.host, PROGRAM_SERVER_HOST_PATHS_V1.invoke, {
            activationId: fixture.binding.activationId,
            entryId: fixture.entries.get(name),
            encodedArgs: encodedArgs(args),
            ...(token === undefined ? {} : { userToken: token }),
          })
        ).body;
      expect(await call("who")).toEqual(
        success(authEnabled ? { id: "ada", name: "Ada", email: "ada@example.test" } : null),
      );
      expect((await invoke(h.host, fixture, "who")).body).toEqual(success(null));
      // Server code names the policy; an omitted maxBytes is the host maxFileBytes.
      const granted = await call("grant", [{ accept: "image/png" }]);
      expect(granted.ok).toBe(true);
      const decoded = decodeOperationResult(granted.encodedResult);
      if (!decoded.ok || typeof decoded.value !== "string") throw new Error("missing grant");
      await expect(
        verifyGrant(decoded.value, [key], {
          tenant: TENANT,
          principal: null,
          nowMs: now,
        }),
      ).resolves.toMatchObject({
        principal: null,
        allowedTypes: ["image/png"],
        maxBytes: 100,
      });
      for (const [policy, reason] of [
        ["view", "bad-policy"],
        [{ accept: "image/png", public: true }, "bad-policy"],
        [{ accept: "image/png", maxBytes: 101 }, "max-bytes"],
        [{ accept: "" }, "accept"],
      ] as const) {
        expect(await call("grant", [policy])).toMatchObject(grantRefusal(reason));
      }
      // Storage is no stricter than the data its files belong to: a grant needs no request user.
      const anonymous = (await invoke(h.host, fixture, "grant", [{ accept: "image/png" }])).body;
      expect(anonymous.ok).toBe(true);
      expect(await call("info", [{ ref: hash }])).toEqual(
        success({
          size: 8,
          contentType: "image/png",
          state: "attached",
        }),
      );
      if (authEnabled) {
        const refused = {
          ok: false,
          error: { origin: "refusal", code: "KST_USER_ASSERTION_INVALID" },
        };
        expect(await call("who", [], "forged")).toMatchObject(refused);
        const claims = {
          sub: "ada",
          sid: "session-ada",
          name: "Ada",
          email: "ada@example.test",
          platformRole: null,
          roles: [],
        };
        const otherKey = createUserAssertionSigner(TENANT).mint(claims, now);
        expect(await call("who", [], otherKey)).toMatchObject(refused);
        // A role rides only on a token this process's key signed, and a program call has no other carrier.
        const raised = createUserAssertionSigner(TENANT).mint(
          { ...claims, platformRole: "admin", roles: ["staff"] },
          now,
        );
        expect(await call("who", [], raised)).toMatchObject(refused);
        const otherProject = createUserAssertionSigner("another-project");
        expect(await call("who", [], otherProject.mint(claims, now))).toMatchObject(refused);
        expect(await call("who", [], assertion.mint(claims, now - 3_600_000))).toMatchObject(
          refused,
        );
      } else {
        expect(await call("who", [], "not-a-user")).toEqual(success(null));
      }
      expect(
        ownProgramServerHostInvokeV1({
          activationId: fixture.binding.activationId,
          entryId: fixture.entries.get("who"),
          encodedArgs: encodedArgs([]),
          currentUser: { id: "forged" },
        }),
      ).toBeUndefined();
      // Only the project service knows a program's owner, and only `true` says so.
      const scoped = {
        activationId: fixture.binding.activationId,
        entryId: fixture.entries.get("who"),
        encodedArgs: encodedArgs([]),
      };
      expect(ownProgramServerHostInvokeV1({ ...scoped, userScope: true })?.userScope).toBe(true);
      expect(ownProgramServerHostInvokeV1({ ...scoped, userScope: false })).toBeUndefined();
      expect(
        (await post(h.host, PROGRAM_SERVER_HOST_PATHS_V1.invoke, { ...scoped, userScope: true }))
          .body,
      ).toEqual(success(null));
    },
  );

  it("refuses program Storage with coded diagnostics on a project host without a database", async () => {
    const h = await harness({ config: { storageUnprovisioned: true } });
    const envelopeFor = await h.publish("v1");
    await h.host.activate("v1");
    const fixture = await envelopeFor("1", {
      source: `import { Storage } from "karst/storage";
export async function grant(policy: any) { "use server"; return await Storage.grantUpload(policy); }
export async function info(value: any) { "use server"; return await Storage.metadata(value); }
`,
    });
    expect((await activate(h.host, fixture)).body).toMatchObject({ ok: true });
    expect((await invoke(h.host, fixture, "grant", [{ accept: "image/png" }])).body).toMatchObject(
      grantRefusal("no-project-database"),
    );
    // No database holds no object: the ordinary unknown-object refusal.
    expect(
      (await invoke(h.host, fixture, "info", [{ ref: `sha256-${"a".repeat(64)}` }])).body,
    ).toMatchObject({
      ok: false,
      error: { origin: "refusal", code: "KST_STORAGE_ACCESS_DENIED", fault: "user" },
    });
  });

  describe("attaching the database to a host started without one", () => {
    const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
    /** A host with no database serving `v1`, and a lazy SQLite source over an absent file. */
    const unattached = async () => {
      const h = await harness({
        config: { storageUnprovisioned: true, applicationDatabasePort: undefined },
      });
      await h.publish("v1");
      await h.host.activate("v1");
      const directory = await mkdtemp(join(tmpdir(), "karst-attach-"));
      roots.push(directory);
      const path = join(directory, "sqlite");
      const source = await openSqliteDatabaseSource({
        path,
        projectInstanceId: "local-app:attach-test",
        bootDdl: SQLITE_BOOT_DDL,
        lazy: true,
      });
      const storage = await localStorageConfiguration(directory);
      const attachment = Object.freeze({
        applicationDatabasePort: source.port,
        imageShapeGuard: true as const,
        storageDatabase: source.hostPort,
        storageReadClient: storageStatementReadClient(source.hostPort),
        ...storage,
        databaseEngine: "sqlite" as const,
      });
      const upload = (grant?: string) =>
        fetch(`http://127.0.0.1:${h.host.port()}/storage`, {
          method: "POST",
          headers: {
            "content-type": "image/png",
            ...(grant === undefined ? {} : { "x-karst-grant": grant }),
          },
          body: PNG,
        });
      return { h, path, source, storage, attachment, upload };
    };

    it("grants and stores an upload once attached, and the upload creates the file; a failed or second attach changes nothing", async () => {
      const { h, path, source, storage, attachment, upload } = await unattached();
      try {
        const unprovisioned = await upload();
        expect(unprovisioned.status).toBe(409);
        expect(await unprovisioned.json()).toMatchObject({
          code: "KST_STORAGE_REQUEST_INVALID",
          repair: { params: { reason: "no-project-database" } },
        });
        // An attachment the host refuses (an invalid perimeter) leaves the refusal.
        expect(() =>
          h.host.attachDatabase({
            ...attachment,
            anonymousPerimeter: { localAppId: "not-a-profile" } as never,
            anonymousPerimeterRecordSink: () => undefined,
          }),
        ).toThrow();
        expect((await upload()).status).toBe(409);

        h.host.attachDatabase(attachment);
        // The lazy source creates nothing before a write.
        expect(existsSync(path)).toBe(false);
        const { token } = await mintStorageGrant({
          tenantId: TENANT,
          principal: null,
          policy: { accept: "image/png", maxBytes: 1_000 },
          quota: LOCAL_STORAGE_QUOTA,
          nowMs: Date.now(),
          jti: globalThis.crypto.randomUUID(),
          rows: await storage.storageSigning!.store.allJwks(),
          secret: storage.storageSigning!.secret,
        });
        const uploaded = await upload(token);
        const body = (await uploaded.json()) as { readonly value: { readonly ref: string } };
        expect(uploaded.status, JSON.stringify(body)).toBe(200);
        expect(existsSync(path)).toBe(true);

        // A host has one database: a second attach refuses, and the first keeps serving.
        expect(() => h.host.attachDatabase(attachment)).toThrow();
        const download = await fetch(
          `http://127.0.0.1:${h.host.port()}/storage/${body.value.ref}`,
          { headers: { "x-karst-grant": token } },
        );
        expect(download.status).toBe(200);
        expect(new Uint8Array(await download.arrayBuffer())).toEqual(PNG);
      } finally {
        source.close();
      }
    });

    it("refuses a request that straddles the attach under either wiring", async () => {
      const { h, source, attachment } = await unattached();
      try {
        const origin = `http://127.0.0.1:${h.host.port()}`;
        const profile = validateAnonymousPerimeterConfig({
          localAppId: `local-app:${TENANT}`,
          bindAddress: "127.0.0.1",
          advertisedBaseUrl: origin,
          origin,
          cors: { kind: "none" },
          zeroVehicle: "none",
        });
        if ("refusal" in profile) throw new Error(profile.refusal.message);
        // Before the attach the saved image declares no server function and no storage exists,
        // so each branch the attach rewires has nothing to serve under either wiring.
        const requests = () => [
          new Request(`${origin}/storage`, {
            method: "POST",
            headers: [
              ["host", `127.0.0.1:${h.host.port()}`],
              ["content-type", "image/png"],
            ],
            body: PNG,
          }),
          new Request(`${origin}/_server/${"f".repeat(16)}`, {
            method: "POST",
            headers: [
              ["host", `127.0.0.1:${h.host.port()}`],
              ["content-type", "application/json"],
            ],
            body: "[]",
          }),
        ];
        const statuses = async (responses: Promise<Response>[]) =>
          Promise.all(responses.map(async (response) => (await response).status));
        const before = await statuses(requests().map((request) => h.host.handle(request)));
        const straddling = requests().map((request) => h.host.handle(request));
        h.host.attachDatabase({
          ...attachment,
          anonymousPerimeter: profile.ok,
          anonymousPerimeterRecordSink: () => undefined,
        });
        const during = await statuses(straddling);
        const after = await statuses(requests().map((request) => h.host.handle(request)));
        for (const status of [...before, ...during, ...after]) {
          expect(status).toBeGreaterThanOrEqual(400);
          expect(status).toBeLessThan(500);
        }
      } finally {
        source.close();
      }
    });
  });

  it("refuses a module route whose repeated Host names no URL as a user fault", async () => {
    const h = await harness();
    await h.publish("v1");
    await h.host.activate("v1");
    const response = await h.host.handle(
      new Request("http://127.0.0.1/tag", {
        method: "POST",
        headers: [
          ["host", "127.0.0.1"],
          ["host", "evil.invalid"],
          ["authorization", `Bearer ${TOKEN}`],
          ["content-type", "application/json"],
        ],
        body: "{}",
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      ok: false,
      code: "host-header-invalid",
      fault: "user",
    });
  });

  it("keeps readonly source dispatch separate from server entries and refuses ambiguous authority", () => {
    const activationId = "00000000-0000-4000-8000-000000000001";
    const querySourceId = `b3:${"1".repeat(32)}`;
    const tuple = encodedArgs(["Ada"]);
    expect(
      ownProgramServerHostInvokeV1({ activationId, querySourceId, encodedArgs: tuple }),
    ).toEqual({ activationId, querySourceId, args: ["Ada"] });
    expect(
      ownProgramServerHostInvokeV1({
        activationId,
        querySourceId,
        entryId: "server:other",
        encodedArgs: tuple,
      }),
    ).toBeUndefined();
    expect(
      ownProgramServerHostInvokeV1({ activationId, querySourceId, args: ["Ada"] }),
    ).toBeUndefined();
  });
  it("activates, invokes and retires by exact ids over the bearer-only routes", async () => {
    const h = await harness();
    const envelopeFor = await h.publish("v1");
    await h.host.activate("v1");
    const a = await envelopeFor("1");

    const activated = await activate(h.host, a);
    expect(activated).toEqual({
      status: 200,
      body: {
        ok: true,
        activation: expect.objectContaining({
          activationId: a.binding.activationId,
          programRevisionId: a.binding.programRevisionId,
          binding: "exact",
        }),
      },
    });
    expect([...activated.body.activation.entryIds].sort()).toEqual([...a.entries.values()].sort());
    expect(await activate(h.host, a)).toEqual({
      status: 200,
      body: {
        ok: false,
        error: expect.objectContaining({
          code: "KST_PROGRAM_SERVER_BINDING_REFUSED",
          reason: "activation-reused",
        }),
      },
    });

    // Ordinary tuple and result domains preserve unit separately from null.
    expect(await invoke(h.host, a, "tick")).toEqual({ status: 200, body: success(1) });
    expect(await invoke(h.host, a, "echo", [{ name: "ada", tags: ["x", "y"] }])).toEqual({
      status: 200,
      body: success({ hi: "ada", size: 2 }),
    });
    expect(await invoke(h.host, a, "nothing")).toEqual({ status: 200, body: success() });
    expect(
      (
        await invoke(h.host, a, "parameters", [
          new URLSearchParams([
            ["name", "Ada"],
            ["name", "Grace"],
          ]),
        ])
      ).body,
    ).toEqual(success(["Ada", "Grace"]));
    const form = new FormData();
    form.append("name", "Ada");
    form.append("name", "Grace");
    expect((await invoke(h.host, a, "form", [form])).body).toEqual(success(["Ada", "Grace"]));
    // A result the Worker's copy or JSON would silently change refuses instead,
    // checked on the value the program returned.
    const notJson = async (name: string, path: string) =>
      expect((await invoke(h.host, a, name)).body).toEqual({
        ok: false,
        error: expect.objectContaining({
          origin: "refusal",
          code: "KST_PROGRAM_CALL_VALUE_NOT_JSON",
          fault: "user",
          reason: "result-not-json",
          repair: {
            id: "resubmit-program",
            params: {
              reason: "result-not-json",
              activationId: a.binding.activationId,
              entryId: a.entries.get(name),
              path,
            },
          },
        }),
      });
    expect((await invoke(h.host, a, "holey")).body).toEqual(
      success({ kept: 1, dropped: undefined }),
    );
    await notJson("closure", "$.run");
    await notJson("getter", "$.x");
    await notJson("instance", "$[0]");
    // An authored throw crosses as name and message only; coded fields it carries are not a refusal.
    expect((await invoke(h.host, a, "fail", ["authored"])).body).toEqual({
      ok: false,
      error: { origin: "authored", name: "Error", message: "authored" },
    });
    expect((await invoke(h.host, a, "forge")).body).toEqual({
      ok: false,
      error: { origin: "authored", name: "Error", message: "forged" },
    });
    // The shared module state saw every call that ran.
    expect((await invoke(h.host, a, "counted")).body).toEqual(success(1));
    expect((await invoke(h.host, a, "server:missing")).body).toEqual(
      refused("KST_PROGRAM_DISPATCH_REFUSED", "unknown-entry"),
    );
    const querySourceId = `b3:${"f".repeat(32)}`;
    expect(
      (
        await post(h.host, PROGRAM_SERVER_HOST_PATHS_V1.invoke, {
          activationId: a.binding.activationId,
          querySourceId,
          encodedArgs: encodedArgs([]),
        })
      ).body,
    ).toEqual({
      ok: false,
      error: expect.objectContaining({
        origin: "refusal",
        code: "KST_PROGRAM_DISPATCH_REFUSED",
        reason: "unknown-entry",
        repair: {
          id: "readmit-program",
          params: {
            reason: "unknown-entry",
            activationId: a.binding.activationId,
            querySourceId,
          },
        },
      }),
    });
    expect(
      (
        await post(h.host, PROGRAM_SERVER_HOST_PATHS_V1.invoke, {
          activationId: "00000000-0000-4000-8000-000000000000",
          entryId: a.entries.get("tick"),
          encodedArgs: encodedArgs([]),
        })
      ).body,
    ).toEqual(refused("KST_PROGRAM_DISPATCH_REFUSED", "unknown-activation"));

    expect(await retire(h.host, a)).toEqual({ status: 200, body: { ok: true } });
    expect((await invoke(h.host, a, "tick")).body).toEqual(
      refused("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
    expect((await retire(h.host, a)).body).toEqual(
      refused("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
  });

  it("refuses unauthenticated, unknown, non-POST and malformed requests before running anything", async () => {
    const h = await harness();
    const envelopeFor = await h.publish("v1");
    await h.host.activate("v1");
    const a = await envelopeFor("1");
    for (const path of Object.values(PROGRAM_SERVER_HOST_PATHS_V1)) {
      // The gateway's forwarding predicate is private to project-service; it
      // forwards `/_server/query-refresh` and `isServerFunctionPathname` paths
      // only, so asserting the latter proves these paths are never forwarded.
      expect(await post(h.host, path, {}, { token: null })).toEqual({
        status: 401,
        body: { ok: false, reason: "program-server-unauthorized" },
      });
      expect(await post(h.host, path, {}, { token: "not-the-token" })).toEqual({
        status: 401,
        body: { ok: false, reason: "program-server-unauthorized" },
      });
      expect(await post(h.host, path, {}, { method: "GET" })).toEqual({
        status: 405,
        body: { ok: false, reason: "program-server-method-not-allowed" },
      });
      // The browser gateway forwards only `/_server` operation paths to the host.
      expect(isProgramServerHostPathname(path)).toBe(true);
      expect(isServerFunctionPathname(path)).toBe(false);
    }
    // The refused activation did not spend the envelope's id.
    expect(
      (await post(h.host, PROGRAM_SERVER_HOST_PATHS_V1.activate, a.bytes, { token: null })).status,
    ).toBe(401);
    expect((await activate(h.host, a)).body.ok).toBe(true);
    expect(await post(h.host, "/__karst/program-server/other", {})).toEqual({
      status: 404,
      body: { ok: false, reason: "program-server-route-unknown" },
    });
    expect(
      await post(h.host, PROGRAM_SERVER_HOST_PATHS_V1.invoke, {
        activationId: a.binding.activationId,
      }),
    ).toEqual({ status: 400, body: { ok: false, reason: "program-server-request-malformed" } });
    expect(await post(h.host, PROGRAM_SERVER_HOST_PATHS_V1.retire, { activationId: 7 })).toEqual({
      status: 400,
      body: { ok: false, reason: "program-server-request-malformed" },
    });
    expect((await invoke(h.host, a, "tick")).body).toEqual(success(1));
  });

  it("updates a live activation in place: same ids, kept module state, superseded entries refuse", async () => {
    const h = await harness();
    const envelopeFor = await h.publish("v1");
    await h.host.activate("v1");
    const counter = (greeting: string) => `import { bump } from "../app/main";
let visits = 0;
export function visit() { "use server"; visits = visits + 1; return "${greeting} " + visits; }
export function tick() { "use server"; return bump(); }
`;
    const r = await envelopeFor("1", { source: counter("hi") });
    const activated = (await activate(h.host, r)).body.activation;
    expect((await invoke(h.host, r, "visit")).body).toEqual(success("hi 1"));

    const t = await envelopeFor("2", {
      source: counter("hey"),
      activationId: r.binding.activationId,
    });
    // The route takes the successor message: the target record against the record the activation runs.
    const updated = await post(h.host, PROGRAM_SERVER_HOST_PATHS_V1.update, updateOf(t, r));
    expect(updated).toEqual({
      status: 200,
      body: {
        ok: true,
        activation: {
          ...activated,
          programRevisionId: t.binding.programRevisionId,
          recordId: t.recordId,
          entryIds: expect.arrayContaining([...t.entries.values()]),
        },
      },
    });
    expect(updated.body.activation.entryIds).toHaveLength(t.entries.size);
    expect((await invoke(h.host, t, "visit")).body).toEqual(success("hey 2"));
    expect((await invoke(h.host, r, "visit")).body).toEqual(
      refused("KST_PROGRAM_DISPATCH_REFUSED", "superseded-entry"),
    );
    // The unchanged entry keeps its id across the update.
    expect(t.entries.get("tick")).toBe(r.entries.get("tick"));
    expect((await invoke(h.host, r, "tick")).body).toEqual(success(1));

    expect(
      (await post(h.host, PROGRAM_SERVER_HOST_PATHS_V1.update, new Uint8Array([1]))).body,
    ).toEqual({
      ok: false,
      error: expect.objectContaining({
        origin: "refusal",
        code: "KST_EXECUTION_UNIT_UNDECODABLE",
        reason: "malformed",
      }),
    });
    // A message computed against another record is refused, naming the record the activation runs.
    expect((await post(h.host, PROGRAM_SERVER_HOST_PATHS_V1.update, t.bytes)).body).toEqual({
      ok: false,
      error: expect.objectContaining({
        origin: "refusal",
        code: "KST_SERVER_SUCCESSOR_BASIS_MISMATCH",
        reason: "program",
        repair: {
          id: "report-system-fault",
          params: { reason: "program", basis: null, runningRecordId: t.recordId },
        },
      }),
    });
    expect((await retire(h.host, r)).body).toEqual({ ok: true });
    expect((await post(h.host, PROGRAM_SERVER_HOST_PATHS_V1.update, updateOf(t, t))).body).toEqual(
      refused("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
  });
});

describe("Program source-image holds on the serving state", () => {
  it("keeps a superseded image past the disposal wait until its last activation retires", async () => {
    const h = await harness();
    const v1 = await h.publish("v1");
    await h.publish("v2");
    await h.host.activate("v1");
    const a = await v1("1");
    const b = await v1("2");
    expect((await activate(h.host, a)).body.ok).toBe(true);
    expect((await activate(h.host, b)).body.ok).toBe(true);
    expect((await invoke(h.host, a, "tick")).body).toEqual(success(1));

    // v1 is superseded and serves no request, but its activations hold it.
    await h.host.activate("v2");
    await new Promise((resolveWait) => setTimeout(resolveWait, DRAIN_MS * 2));
    expect(h.held()).toEqual(["v1", "v2"]);
    // Both reach v1's one shared module instance.
    expect((await invoke(h.host, b, "tick")).body).toEqual(success(2));

    // Retiring one activation leaves the other and the shared module state live.
    expect((await retire(h.host, a)).body).toEqual({ ok: true });
    expect(h.held()).toEqual(["v1", "v2"]);
    expect((await invoke(h.host, b, "tick")).body).toEqual(success(3));

    // The last retirement releases v1, which then retires as usual.
    expect((await retire(h.host, b)).body).toEqual({ ok: true });
    await until(() => h.held().length === 1);
    expect(h.held()).toEqual(["v2"]);
    const late = await v1("3");
    expect((await activate(h.host, late)).body).toEqual({
      ok: false,
      error: expect.objectContaining({
        code: "KST_PROGRAM_ACTIVATION_NOT_STARTED",
        reason: "source-image-not-loaded",
      }),
    });
  });

  it("sheds every activation of the oldest held image rather than block publication", async () => {
    const h = await harness({ livePinWidth: 2 });
    const v1 = await h.publish("v1");
    const v2 = await h.publish("v2");
    await h.publish("v3");
    await h.host.activate("v1");
    // Two activations hold v1: shedding one would leave it held.
    const a = await v1("1");
    const a2 = await v1("3");
    expect((await activate(h.host, a)).body.ok).toBe(true);
    expect((await activate(h.host, a2)).body.ok).toBe(true);
    await h.host.activate("v2");
    const b = await v2("2");
    expect((await activate(h.host, b)).body.ok).toBe(true);
    // Both live images are held, so v3 does not fit without shedding.
    await h.host.activate("v3");
    expect(h.held()).toEqual(["v2", "v3"]);
    // The owner can tell a shed from its own retirement.
    expect((await invoke(h.host, a, "tick")).body).toEqual(
      refused("KST_PROGRAM_DISPATCH_REFUSED", "pin-width-shed"),
    );
    expect((await invoke(h.host, a2, "tick")).body).toEqual(
      refused("KST_PROGRAM_DISPATCH_REFUSED", "pin-width-shed"),
    );
    expect((await retire(h.host, a)).body).toEqual(
      refused("KST_PROGRAM_DISPATCH_REFUSED", "pin-width-shed"),
    );
    expect((await invoke(h.host, b, "tick")).body).toEqual(success(1));
  });

  it("refuses a call in flight when its activation retires, and shutdown retires the rest", async () => {
    const h = await harness();
    const v1 = await h.publish("v1");
    await h.host.activate("v1");
    const a = await v1("1");
    const b = await v1("2");
    expect((await activate(h.host, a)).body.ok).toBe(true);
    expect((await activate(h.host, b)).body.ok).toBe(true);

    const pending = invoke(h.host, a, "wait");
    // The call is running once its bump is visible in the shared module state.
    for (let tries = 0; ; tries++) {
      const counted = decodeOperationResult(
        (await invoke(h.host, b, "counted")).body.encodedResult,
      );
      if (counted.ok && counted.value === 1) break;
      if (tries > 200) throw new Error("the pending call never ran");
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    }
    expect((await retire(h.host, a)).body).toEqual({ ok: true });
    // It already ran: its outcome is unknown, never a dispatch refusal its owner could retry.
    expect((await pending).body).toEqual(
      refused("KST_PROGRAM_DISPATCH_REFUSED", "abandoned-in-flight"),
    );
    expect((await invoke(h.host, a, "tick")).body).toEqual(
      refused("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
    expect((await invoke(h.host, b, "tick")).body).toEqual(success(2));

    // A live activation neither blocks nor fails host shutdown.
    hosts.splice(hosts.indexOf(h.host), 1);
    await h.host.close();
  });
});
