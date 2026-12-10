import type { PgClient } from "../src/write-stage.js";
/**
 * Platform `/storage/*` is dispatched before `resolveRoute` and
 * shadows artifact routes under that namespace. Flag-off, the app route is
 * reachable. Only `storageEnabled` flips between hosts.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MemorySigningKeyStore } from "../src/storage/signing-key.js";
import type { StorageProvider } from "../src/storage/index.js";

import { FsArtifactStore } from "../src/artifact-store.js";
import type { RouteEntry, VersionArtifact } from "../src/artifact.js";
import { ServerHost } from "../src/host.js";
import { STORAGE_CSP, type StorageQuotaConfig } from "../src/storage-lane.js";
import {
  applicationDatabasePortForClient,
  storageDatabaseForClient,
} from "./fixtures/application-database-port.js";
import { nativeModuleFields, nativeModuleProjection } from "./fixtures/native-module.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

const TENANT = "storage-shadow";
const TOKEN = "storage-shadow-bearer-secret";

const APP_MARKER = "app-route-storage-grant-marker";

/** A perimeter native module (no `exposure` ⇒ bearer-reachable, no user needed). */
const RESIDUE_SRC = `export function marker() { return { appRoute: ${JSON.stringify(APP_MARKER)} }; }`;

/**
 * The published artifact declares app routes under the reserved `storage/*` namespace:
 * `storage/grant` (the retired grant endpoint) and `storage/impersonate` (a
 * never-mounted path). Both must be shadowed flag-on — the whole namespace is reserved,
 * not only the platform's own endpoints.
 */
function routes(): RouteEntry[] {
  return [
    {
      path: "storage/grant",
      handler: { kind: "module", module: "module.js", export: "marker", id: "storage-grant" },
      envelope: { name: "storage/grant", effects: [] },
      ...nativeModuleProjection(),
    },
    {
      path: "storage/impersonate",
      handler: { kind: "module", module: "module.js", export: "marker", id: "storage-impersonate" },
      envelope: { name: "storage/impersonate", effects: [] },
      ...nativeModuleProjection(),
    },
    {
      path: "ping",
      handler: { kind: "module", module: "module.js", export: "marker", id: "ping" },
      envelope: { name: "ping", effects: [] },
      ...nativeModuleProjection(),
    },
  ];
}

function artifact(v: string): VersionArtifact {
  return {
    v,
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes: routes(),
    ...nativeModuleFields(RESIDUE_SRC, ["marker"]),
    nfProto: new Uint8Array([1, 2, 3]),
  };
}

const QUOTA: StorageQuotaConfig = {
  maxBytes: 10_000_000n,
  maxObjects: 1000n,
  maxFileBytes: 1_000_000,
  pendingTtlMs: 86_400_000,
  orphanGraceMs: 604_800_000,
  pendingFraction: 0.25,
  grantTtlMs: 900_000,
};

/** pg-class stub — the refusal paths under test never query it. */
function stubProvider(): StorageProvider {
  return {
    put: async (hash) => ({ hash, sizeBytes: 0n, deduplicated: false }),
    get: async () => null,
    head: async () => null,
    delete: async () => {},
    list: async () => [],
  };
}

const roots: string[] = [];
const openHosts: ServerHost[] = [];
/** One host per flag value for the whole file; the cases only send requests. */
let flagOn: ServerHost;
let flagOff: ServerHost;

beforeAll(async () => {
  flagOn = await makeHost(true);
  flagOff = await makeHost(false);
});

afterAll(async () => {
  for (const h of openHosts.splice(0)) await h.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function makeHost(storageEnabled: boolean): Promise<ServerHost> {
  const pgClient: PgClient = {
    async query() {
      return { rows: [] };
    },
  };
  const root = await mkdtemp(join(tmpdir(), "storage-shadow-"));
  roots.push(root);
  // Every storage dependency is held CONSTANT across both hosts; ONLY `storageEnabled` flips.
  // So the test isolates the flag: a mount gated on something present in both would fail to
  // shadow flag-off and be caught, not pass all three cases.
  const host = new ServerHost({
    tenantId: TENANT,
    artifactRoot: root,
    port: 0,
    pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
    authToken: TOKEN,
    budgets: { allocPerRequest: 0, residueDeadlineMs: 2000 },
    applicationDatabasePort: applicationDatabasePortForClient(pgClient),
    storageSigning: {
      store: new MemorySigningKeyStore(),
      secret: "storage-shadow-envelope-secret-0000",
    },
    storageEnabled,
    storageQuota: QUOTA,
    nowSource: () => 1_700_000_000_000,
    storageNewJti: () => "jti-shadow-fixed",
    storageProvider: stubProvider(),
    storageDatabase: storageDatabaseForClient(pgClient),
  });
  openHosts.push(host);
  await new FsArtifactStore(root).publish(artifact("v1"));
  await host.listen();
  await host.activate("v1");
  return host;
}

interface Resp {
  status: number;
  csp: string | null;
  body: unknown;
}

async function post(port: number, path: string, headers: Record<string, string>): Promise<Resp> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({}),
  });
  const text = await res.text();
  let body: unknown = undefined;
  try {
    body = text === "" ? undefined : JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, csp: res.headers.get("content-security-policy"), body };
}

describe("storage-route-shadow — letter-(i) fence", () => {
  it("a normal app route resolves (routing control)", async () => {
    const host = flagOn;
    const r = await post(host.port(), "/ping", { authorization: `Bearer ${TOKEN}` });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, value: { appRoute: APP_MARKER } });
  });

  it("flag-ON: the reserved namespace shadows the published app route named storage/grant", async () => {
    const host = flagOn;
    const r = await post(host.port(), "/storage/grant", { authorization: `Bearer ${TOKEN}` });
    // The grant endpoint is retired, so the storage lane refuses it as an unknown
    // reserved endpoint — NOT the app residue route.
    expect(r.status).toBe(404);
    expect(r.csp).toBe(STORAGE_CSP);
    expect(r.body).toEqual({
      ok: false,
      reason: "bad-request",
      code: "KST_STORAGE_REQUEST_INVALID",
      fault: "user",
      message: "unknown storage endpoint",
      repair: { id: "correct-storage-request", params: { reason: "bad-request" } },
    });
    expect(r.body).not.toMatchObject({ value: { appRoute: APP_MARKER } });
  });

  it("flag-OFF: the same app route is reachable when the platform mount is absent", async () => {
    const host = flagOff;
    const r = await post(host.port(), "/storage/grant", { authorization: `Bearer ${TOKEN}` });
    // No platform mount → dispatch falls through to resolveRoute → the app route runs.
    expect(r.status).toBe(200);
    expect(r.csp).not.toBe(STORAGE_CSP);
    expect(r.body).toMatchObject({ ok: true, value: { appRoute: APP_MARKER } });
  });

  it("flag-ON: a NON-endpoint storage/* app route is also shadowed (whole namespace reserved)", async () => {
    const host = flagOn;
    const r = await post(host.port(), "/storage/impersonate", { authorization: `Bearer ${TOKEN}` });
    // `storage/impersonate` is not a platform endpoint, yet the reserved namespace
    // refuses it (storage refusal + hardening) rather than letting the artifact route
    // run — this is the letter-(i) fence for the whole POST namespace, not just grant.
    expect(r.status).toBe(404);
    expect(r.csp).toBe(STORAGE_CSP);
    // Honest diagnostic: an unknown storage POST endpoint is the invalid-request
    // family (KST_STORAGE_REQUEST_INVALID → correct-storage-request), NOT the serve/authz family — a
    // POST is never a "GET/HEAD serve refusal", and authz cannot fix the request.
    expect(r.body).toMatchObject({
      ok: false,
      reason: "bad-request",
      code: "KST_STORAGE_REQUEST_INVALID",
      fault: "user",
      repair: { id: "correct-storage-request" },
    });
    expect(r.body).not.toMatchObject({ value: { appRoute: APP_MARKER } });
  });

  it("flag-OFF: the non-endpoint storage/* app route is reachable when the mount is absent", async () => {
    const host = flagOff;
    const r = await post(host.port(), "/storage/impersonate", { authorization: `Bearer ${TOKEN}` });
    expect(r.status).toBe(200);
    expect(r.csp).not.toBe(STORAGE_CSP);
    expect(r.body).toMatchObject({ ok: true, value: { appRoute: APP_MARKER } });
  });

  it("flag-ON: a GET under storage/* that is not a valid hash is refused (no artifact oracle)", async () => {
    const host = flagOn;
    const res = await fetch(`http://127.0.0.1:${host.port()}/storage/not-a-hash`, {
      method: "GET",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const text = await res.text();
    let body: unknown = undefined;
    try {
      body = text === "" ? undefined : JSON.parse(text);
    } catch {
      body = text;
    }
    expect(res.status).toBe(404);
    expect(res.headers.get("content-security-policy")).toBe(STORAGE_CSP);
    expect(body).toEqual({
      ok: false,
      reason: "not-found",
      code: "KST_STORAGE_ACCESS_DENIED",
      fault: "user",
      message: "unknown storage object",
      repair: { id: "check-storage-authorization", params: { reason: "not-found" } },
    });
    expect(body).not.toMatchObject({ value: { appRoute: APP_MARKER } });
  });
});
