import type { PgClient } from "../src/write-stage.js";
import { createServer, type AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemorySigningKeyStore } from "../src/storage/signing-key.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";

import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import {
  ANONYMOUS_REFUSAL_ENVELOPE,
  validateAnonymousPerimeterConfig,
  type AnonymousPerimeterProfile,
  type AnonymousPerimeterRecord,
  type AnonymousPerimeterRefusalRecord,
} from "../src/local-anonymous-perimeter.js";
import {
  applicationDatabasePortForClient,
  storageDatabaseForClient,
} from "./fixtures/application-database-port.js";
import { anonymousPerimeterArtifact } from "./anonymous-perimeter-artifact.js";

const TENANT = "anonymous-perimeter-test";
const TOKEN = "operator-bearer";
const AUTH_SECRET = "anonymous-perimeter-auth-secret-0000";
const AUTH_NOW = 1_700_000_000_000;
const BUDGETS: HostConfig["budgets"] = {
  allocPerRequest: 20_000,
  residueDeadlineMs: 2_000,
};

async function unusedLoopbackPort(): Promise<number> {
  const reservation = createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const address = reservation.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => {
    reservation.close((error) => (error === undefined ? resolve() : reject(error)));
  });
  return address.port;
}

function profileFor(port: number): AnonymousPerimeterProfile {
  const origin = `http://127.0.0.1:${port}`;
  const result = validateAnonymousPerimeterConfig({
    localAppId: `local-app:${TENANT}`,
    bindAddress: "127.0.0.1",
    advertisedBaseUrl: origin,
    origin,
    cors: { kind: "none" },
    zeroVehicle: "none",
  });
  if ("refusal" in result) {
    throw new Error(`fixture profile refused: ${result.refusal.message}`);
  }
  return result.ok;
}

interface WireResponse {
  readonly status: number;
  readonly body: string;
  readonly headerNames: readonly string[];
  /** Name/value pairs without `date`, sorted by name. */
  readonly headerValues: readonly (readonly [string, string])[];
}

async function request(
  port: number,
  method: "GET" | "POST",
  path: string,
  options: {
    readonly bearer?: string;
    readonly headers?: Readonly<Record<string, string>>;
  } = {},
): Promise<WireResponse> {
  const headers: Record<string, string> = {
    ...(method === "POST" ? { "content-type": "application/json" } : {}),
    ...options.headers,
  };
  if (options.bearer !== undefined) {
    headers.authorization = `Bearer ${options.bearer}`;
  }
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers,
    ...(method === "POST" ? { body: "{}" } : {}),
  });
  return {
    status: response.status,
    body: await response.text(),
    headerNames: [...response.headers.keys()].sort(),
    headerValues: [...response.headers.entries()]
      .filter(([name]) => name !== "date")
      .sort(([left], [right]) => left.localeCompare(right)),
  };
}

describe("anonymous perimeter host wiring", () => {
  let root: string;
  const openHosts: ServerHost[] = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "anonymous-perimeter-host-"));
  });

  afterEach(async () => {
    for (const host of openHosts.splice(0)) await host.close();
    await rm(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  async function makeHost(
    port: number,
    records: AnonymousPerimeterRecord[],
    overrides: Partial<HostConfig> = {},
  ): Promise<ServerHost> {
    const pgClient: PgClient = {
      async query() {
        return { rows: [] };
      },
    };
    const host = new ServerHost({
      tenantId: TENANT,
      artifactRoot: root,
      port,
      pg: {
        host: "127.0.0.1",
        port: 5432,
        user: "test",
        password: "test",
        database: "test",
      },
      authToken: TOKEN,
      budgets: BUDGETS,
      applicationDatabasePort:
        overrides.applicationDatabasePort ?? applicationDatabasePortForClient(pgClient),
      rpcShellEnabled: true,
      pinPolicyEnabled: true,
      previewEnabled: false,
      anonymousPerimeter: profileFor(port),
      anonymousPerimeterRecordSink: (record) => {
        records.push(record);
      },
      ...overrides,
    });
    openHosts.push(host);
    await host.listen();
    return host;
  }

  it("serves declared assets with preview disabled and the strict HTML CSP", async () => {
    const port = await unusedLoopbackPort();
    const records: AnonymousPerimeterRecord[] = [];
    const host = await makeHost(port, records);
    const artifact = await anonymousPerimeterArtifact(TENANT);
    await new FsArtifactStore(root).publish(artifact);
    await host.activate(artifact.v);

    const html = await fetch(`http://127.0.0.1:${port}/`);
    const script = await fetch(`http://127.0.0.1:${port}/assets/app.js`);

    expect(html.status).toBe(200);
    expect(await html.text()).toContain("/assets/app.js");
    expect(html.headers.get("content-security-policy")).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src * data: blob:; frame-ancestors 'none'; base-uri 'none'",
    );
    expect(html.headers.get("content-security-policy")).not.toContain("unsafe-eval");
    expect(script.status).toBe(200);
    expect(await script.text()).toContain("anonymous-perimeter");
    expect(records).toEqual([]);
  });

  it("makes all five uniform-refusal categories byte- and header-identical", async () => {
    const port = await unusedLoopbackPort();
    const records: AnonymousPerimeterRecord[] = [];
    const host = await makeHost(port, records);

    const responses: WireResponse[] = [];
    responses.push(await request(port, "POST", "/todo/create"));

    const artifact = await anonymousPerimeterArtifact(TENANT);
    await new FsArtifactStore(root).publish(artifact);
    await host.activate(artifact.v);

    responses.push(await request(port, "POST", "/unknown/route"));
    responses.push(await request(port, "POST", "/versions/version:old/todo/create"));
    responses.push(await request(port, "POST", "/admin/rebuild"));
    responses.push(await request(port, "POST", "/platform/pin-policy"));

    const expectedBody = JSON.stringify(ANONYMOUS_REFUSAL_ENVELOPE);
    expect(new Set(responses.map((response) => response.status))).toEqual(new Set([403]));
    expect(new Set(responses.map((response) => response.body))).toEqual(new Set([expectedBody]));
    expect(new Set(responses.map((response) => JSON.stringify(response.headerNames)))).toHaveLength(
      1,
    );
    expect(
      new Set(responses.map((response) => JSON.stringify(response.headerValues))),
    ).toHaveLength(1);

    expect(
      records.map(
        (record) => (record as AnonymousPerimeterRefusalRecord).cause.repair.params.reason,
      ),
    ).toEqual([
      "pre-ready",
      "unknown-route",
      "inactive-version",
      "non-exposed-route",
      "operator-route",
    ]);
    expect(records[0]).not.toHaveProperty("v");
    expect(records[1]).not.toHaveProperty("v");
    expect(records[2]).not.toHaveProperty("v");
    expect(records[3]).toHaveProperty("v", artifact.v);
    expect(records[4]).not.toHaveProperty("v");
    expect(records.every((record) => record.v === undefined || record.v === artifact.v)).toBe(true);
  });

  it("treats a wrong bearer as anonymous without changing valid-bearer behavior", async () => {
    const port = await unusedLoopbackPort();
    const records: AnonymousPerimeterRecord[] = [];
    const host = await makeHost(port, records);
    const artifact = await anonymousPerimeterArtifact(TENANT);
    await new FsArtifactStore(root).publish(artifact);
    await host.activate(artifact.v);

    const wrong = await request(port, "POST", "/unknown/route", {
      bearer: "wrong",
    });
    const valid = await request(port, "POST", "/unknown/route", {
      bearer: TOKEN,
    });

    expect(wrong).toMatchObject({
      status: 403,
      body: JSON.stringify(ANONYMOUS_REFUSAL_ENVELOPE),
    });
    expect(valid.status).toBe(404);
    expect(JSON.parse(valid.body)).toMatchObject({ code: "KST_SERVER_OPERATION_ROUTE_NOT_FOUND" });
  });

  it("uses the mount credential matrix instead of a bearer-only predicate", async () => {
    const profilePort = await unusedLoopbackPort();
    const profileRecords: AnonymousPerimeterRecord[] = [];
    const profileHost = await makeHost(profilePort, profileRecords);
    const artifact = await anonymousPerimeterArtifact(TENANT);
    await new FsArtifactStore(root).publish(artifact);
    await profileHost.activate(artifact.v);

    const profileRows = {
      anonymous: await request(profilePort, "POST", "/platform/pin-policy"),
      apiKey: await request(profilePort, "POST", "/platform/pin-policy", {
        headers: { "x-api-key": TOKEN },
      }),
      bearer: await request(profilePort, "POST", "/platform/pin-policy", { bearer: TOKEN }),
      goodKeyWrongBearer: await request(profilePort, "POST", "/platform/pin-policy", {
        bearer: "wrong",
        headers: { "x-api-key": TOKEN },
      }),
      wrongKeyGoodBearer: await request(profilePort, "POST", "/platform/pin-policy", {
        bearer: TOKEN,
        headers: { "x-api-key": "wrong" },
      }),
    };
    expect(profileRows.anonymous.status).toBe(403);
    expect(profileRows.apiKey.status).toBe(400);
    expect(profileRows.bearer.status).toBe(400);
    expect(profileRows.goodKeyWrongBearer.status).toBe(400);
    expect(profileRows.wrongKeyGoodBearer.status).toBe(403);

    const absentPort = await unusedLoopbackPort();
    const absentRecords: AnonymousPerimeterRecord[] = [];
    await makeHost(absentPort, absentRecords, {
      anonymousPerimeter: undefined,
      anonymousPerimeterRecordSink: undefined,
    });
    const absentApiKey = await request(absentPort, "POST", "/platform/pin-policy", {
      headers: { "x-api-key": TOKEN },
    });
    const absentAnonymous = await request(absentPort, "POST", "/platform/pin-policy");
    expect(absentApiKey.status).toBe(400);
    expect(absentAnonymous.status).toBe(401);
    expect(absentRecords).toEqual([]);
  });

  it("defers storage authentication to its session and grant perimeter", async () => {
    const assertion = createUserAssertionSigner(TENANT);
    const accessToken = assertion.mint(
      {
        sub: "anonymous-user",
        sid: "s",
        name: "Anonymous-user",
        email: "anonymous-user@example.test",
        platformRole: null,
        roles: [],
      },
      AUTH_NOW,
    );
    const storageConfig = {
      userAssertion: createUserAssertionVerifier(assertion.verification),
      storageSigning: { store: new MemorySigningKeyStore(), secret: AUTH_SECRET },
      storageEnabled: true,
      storageQuota: {
        maxBytes: 1_000_000n,
        maxObjects: 100n,
        maxFileBytes: 100_000,
        pendingFraction: 0.5,
        grantTtlMs: 60_000,
        pendingTtlMs: 60_000,
        orphanGraceMs: 60_000,
      },
      storageNewJti: () => "anonymous-perimeter-storage-jti",
      storageProvider: {
        put: async (hash) => ({ hash, sizeBytes: 0n, deduplicated: false }),
        get: async () => null,
        head: async () => null,
        delete: async () => {},
        list: async () => [],
      },
      storageDatabase: storageDatabaseForClient({
        query: async () => ({ rows: [] }),
      }),
      nowSource: () => AUTH_NOW,
    } satisfies Partial<HostConfig>;

    const profilePort = await unusedLoopbackPort();
    await makeHost(profilePort, [], storageConfig);
    // POST /storage/grant is retired; it is now an unknown reserved storage endpoint.
    const retiredGrantRoute = await request(profilePort, "POST", "/storage/grant", {
      headers: { "x-karst-user": accessToken },
    });
    const absentGrant = await request(profilePort, "POST", "/storage");
    const authenticatedUpload = await request(profilePort, "POST", "/storage", {
      headers: { "x-karst-user": accessToken },
    });
    expect(retiredGrantRoute.status).toBe(404);
    expect(JSON.parse(retiredGrantRoute.body)).toMatchObject({
      reason: "bad-request",
      code: "KST_STORAGE_REQUEST_INVALID",
      message: "unknown storage endpoint",
    });
    expect(absentGrant.status).toBe(403);
    expect(absentGrant.body).toBe(JSON.stringify(ANONYMOUS_REFUSAL_ENVELOPE));
    expect(authenticatedUpload.status).toBe(401);
    expect(JSON.parse(authenticatedUpload.body)).toMatchObject({
      ok: false,
      reason: "missing-grant",
      code: "KST_STORAGE_ACCESS_DENIED",
      repair: { id: "check-storage-authorization" },
    });

    const absentPort = await unusedLoopbackPort();
    await makeHost(absentPort, [], {
      ...storageConfig,
      anonymousPerimeter: undefined,
      anonymousPerimeterRecordSink: undefined,
    });
    const absentProfileGrant = await request(absentPort, "POST", "/storage");
    expect(absentProfileGrant.status).toBe(401);
    expect(JSON.parse(absentProfileGrant.body)).toMatchObject({
      reason: "missing-grant",
    });
  });

  it("keeps the refusal wire uniform when the refusal record sink throws", async () => {
    const port = await unusedLoopbackPort();
    const diagnostics: unknown[] = [];
    await makeHost(port, [], {
      anonymousPerimeterRecordSink: () => {
        throw new Error("sink-failure");
      },
      anonymousPerimeterDiagnosticSink: (diagnostic) => {
        diagnostics.push(diagnostic);
      },
    });

    const response = await request(port, "POST", "/platform/pin-policy");
    expect(response).toMatchObject({
      status: 403,
      body: JSON.stringify(ANONYMOUS_REFUSAL_ENVELOPE),
    });
    expect(diagnostics).toEqual([
      {
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
        fault: "system",
        message: "anonymous perimeter refusal record sink failed",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "route-separation",
            reason: "record-sink-failed",
          },
        },
      },
    ]);
  });

  it("records non-canonical enabled operator paths honestly", async () => {
    const port = await unusedLoopbackPort();
    const records: AnonymousPerimeterRecord[] = [];
    const host = await makeHost(port, records);
    const artifact = await anonymousPerimeterArtifact(TENANT);
    await new FsArtifactStore(root).publish(artifact);
    await host.activate(artifact.v);

    await request(port, "POST", "//platform/pin-policy");
    await request(port, "POST", "/./platform/pin-policy");
    await request(port, "POST", "/platform/unknown-route");

    expect(
      records.map(
        (record) => (record as AnonymousPerimeterRefusalRecord).cause.repair.params.reason,
      ),
    ).toEqual(["operator-route", "operator-route", "unknown-route"]);
  });
});
