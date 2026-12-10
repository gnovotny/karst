import { applicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { encodeToString, type EntityStatement, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { projectShape } from "@karst/db/shape";
import { afterEach, describe, expect, it } from "vitest";

import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import type { PgClient } from "../src/write-stage.js";
import {
  ANONYMOUS_REFUSAL_ENVELOPE,
  validateAnonymousPerimeterConfig,
  type AnonymousPerimeterProfile,
} from "../src/local-anonymous-perimeter.js";
import {
  ANONYMOUS_OPERATION_PINS,
  anonymousOperationArtifact,
  anonymousOperationReferenceId,
} from "./anonymous-operation-artifact.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";
import { protectedSchemaModule } from "./fixtures/nf.js";

const TENANT = "anonymous-perimeter-t4";
const TOKEN = "operator-bearer";
const BUDGETS: HostConfig["budgets"] = {
  allocPerRequest: 1_000_000,
  residueDeadlineMs: 2_000,
};
const TASK: EntityStatement = {
  stmt: "entity",
  name: "Task",
  fields: { title: { type: { kind: "string" } } },
  relations: {},
};
const CARRIER_SOURCE = `function adminRebuild(args) { return args; }
`;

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

async function carrierArtifact(): Promise<VersionArtifact> {
  const module = await normalizeSource(CARRIER_SOURCE, { catalogRecords: NO_CATALOG_RECORDS_V1 });
  const adminHandler = module.children.find(
    (node) => node.kind === "FuncDecl" && node.atoms[0] === "adminRebuild",
  );
  if (adminHandler === undefined) throw new Error("carrier fixture function missing");
  const encoded = new TextEncoder().encode(encodeToString(module));
  const projection = projectShape([TASK]);
  return {
    v: module.id,
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes: [
      {
        path: "admin/rebuild",
        handler: {
          kind: "module",
          module: "app/main.js",
          export: "adminRebuild",
          id: adminHandler.id,
        },
        envelope: { name: "adminRebuild", effects: [] },
        params: ["args"],
        projectionVersion: 1,
      },
    ],
    residue: [],
    serverModules: {
      "app/main.js": "export function adminRebuild(args) { return args; }",
      "__karst/db-schema.js": protectedSchemaModule(projection),
    },
    serverPackages: ["drizzle-orm"],
    serverPackageIdentity: "test-dependency-state",
    serverTableEntities: { "public.task": "Task" },
    serverCollectionFacts: projection.collectionFacts,
    nfProto: encoded,
    entities: [TASK],
  };
}

function pgClient(): PgClient {
  return {
    async query() {
      return { rows: [] };
    },
  };
}

interface WireResponse {
  readonly status: number;
  readonly body: string;
}

async function post(
  port: number,
  path: string,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): Promise<WireResponse> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.text() };
}

describe("anonymous perimeter carrier and invocation posture", () => {
  const roots: string[] = [];
  const hosts: ServerHost[] = [];

  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.close();
    for (const root of roots.splice(0)) {
      await rm(root, { recursive: true, force: true });
    }
  });

  async function makeHost(options: {
    readonly profile: boolean;
    readonly artifact?: VersionArtifact;
    readonly operationInvocation?: HostConfig["operationInvocation"];
  }): Promise<ServerHost> {
    const root = await mkdtemp(join(tmpdir(), "anonymous-perimeter-t4-"));
    roots.push(root);
    if (options.artifact !== undefined) {
      await new FsArtifactStore(root).publish(options.artifact);
    }
    const port = options.profile ? await unusedLoopbackPort() : 0;
    const client = pgClient();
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
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      artifactPins: ANONYMOUS_OPERATION_PINS,
      applicationDatabasePort: applicationDatabasePortForClient(client),
      rpcShellEnabled: true,
      pinPolicyEnabled: true,
      ...(options.operationInvocation === undefined
        ? {}
        : { operationInvocation: options.operationInvocation }),
      ...(options.profile
        ? {
            anonymousPerimeter: profileFor(port),
            anonymousPerimeterRecordSink: () => undefined,
          }
        : {}),
    });
    hosts.push(host);
    await host.listen();
    if (options.artifact !== undefined) await host.activate(options.artifact.v);
    return host;
  }

  it("retains each operator mount's own carrier and gives anonymous probes the uniform refusal envelope", async () => {
    const artifact = await carrierArtifact();
    const profile = await makeHost({ profile: true, artifact });
    const baseline = await makeHost({ profile: false, artifact });
    const bearer = { authorization: `Bearer ${TOKEN}` };
    const apiKey = { "x-api-key": TOKEN };

    const liveness = await fetch(`http://127.0.0.1:${profile.port()}/health`);
    expect({ status: liveness.status, body: await liveness.text() }).toEqual({
      status: 200,
      body: '{"ok":true}',
    });
    const readiness = await fetch(`http://127.0.0.1:${profile.port()}/health`, {
      headers: bearer,
    });
    expect(await readiness.json()).toEqual({
      ok: true,
      tenantId: TENANT,
      serving: artifact.v,
    });

    const rows = [
      {
        name: "pin-policy/api-key",
        path: "/platform/pin-policy",
        body: { policy: { pins: [] } },
        carrier: apiKey,
        expectedStatus: 200,
      },
      {
        name: "pin-policy/legacy-bearer",
        path: "/platform/pin-policy",
        body: { policy: { pins: [] } },
        carrier: bearer,
        expectedStatus: 200,
      },
      {
        name: "artifact-operator-route/bearer",
        path: "/admin/rebuild",
        body: {},
        carrier: bearer,
        expectedStatus: 200,
      },
    ] as const;

    for (const row of rows) {
      const anonymous = await post(profile.port(), row.path, row.body);
      expect(anonymous, `${row.name} anonymous`).toEqual({
        status: 403,
        body: JSON.stringify(ANONYMOUS_REFUSAL_ENVELOPE),
      });

      const profileCarrier = await post(profile.port(), row.path, row.body, row.carrier);
      const baselineCarrier = await post(baseline.port(), row.path, row.body, row.carrier);
      expect(profileCarrier.status, `${row.name} status`).toBe(row.expectedStatus);
      expect(profileCarrier, `${row.name} carrier`).toEqual(baselineCarrier);
    }
  });

  it("routes profile-present native Solid invocation through the classifier", async () => {
    const invoked: unknown[] = [];
    const invocation: NonNullable<HostConfig["operationInvocation"]> = {
      invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
      owns() {
        return true;
      },
      async invoke(request) {
        invoked.push(request);
        return {
          ok: true,
          value: {
            invocationId: "invocation:profile-present",
            outcome: {
              kind: "succeeded",
              encodedResult: "null",
              result: null,
            },
          },
        };
      },
    };
    const host = await makeHost({
      profile: true,
      artifact: await anonymousOperationArtifact(TENANT),
      operationInvocation: invocation,
    });
    const origin = `http://127.0.0.1:${host.port()}`;
    const artifact = await anonymousOperationArtifact(TENANT);
    const serverReferenceId = anonymousOperationReferenceId(artifact);
    if (serverReferenceId === undefined) {
      throw new Error("anonymous operation fixture has no server reference");
    }

    const admitted = await post(
      host.port(),
      `/_server/data/${encodeURIComponent(serverReferenceId)}`,
      [],
      {
        origin,
        "x-server-function-format": "8",
        "x-server-function-instance": "ignored-instance",
      },
    );
    expect(admitted.status).toBe(200);
    expect(admitted.body).toBe("null");
    expect(invoked).toEqual([
      {
        serverReferenceId,
        transport: "operation",
        args: [],
      },
    ]);

    const refused = await post(
      host.port(),
      `/_server/data/${encodeURIComponent(serverReferenceId)}`,
      [],
      { origin: "http://127.0.0.1:1" },
    );
    expect(refused).toEqual({
      status: 403,
      body: JSON.stringify(ANONYMOUS_REFUSAL_ENVELOPE),
    });
    expect(invoked).toHaveLength(1);
  });

  it("refuses malformed native Solid arguments without invoking under either perimeter", async () => {
    const profileInvocations: unknown[] = [];
    const baselineInvocations: unknown[] = [];
    const ingress = (
      invocations: unknown[],
      id: string,
    ): NonNullable<HostConfig["operationInvocation"]> => ({
      invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
      owns() {
        return true;
      },
      async invoke(request) {
        invocations.push(request);
        return {
          ok: true,
          value: {
            invocationId: id,
            outcome: {
              kind: "succeeded",
              encodedResult: "null",
              result: null,
            },
          },
        };
      },
    });
    const artifact = await anonymousOperationArtifact(TENANT);
    const serverReferenceId = anonymousOperationReferenceId(artifact);
    if (serverReferenceId === undefined) {
      throw new Error("anonymous operation fixture has no server reference");
    }
    const profile = await makeHost({
      profile: true,
      artifact,
      operationInvocation: ingress(profileInvocations, "invocation:profile"),
    });
    const baseline = await makeHost({
      profile: false,
      artifact,
      operationInvocation: ingress(baselineInvocations, "invocation:baseline"),
    });

    const malformed = async (
      host: ServerHost,
      headers: Readonly<Record<string, string>> = {},
    ): Promise<WireResponse> => {
      const response = await fetch(
        `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(serverReferenceId)}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-server-function-format": "8",
            "x-server-function-instance": "ignored-instance",
            ...headers,
          },
          body: "{not-json!!!",
        },
      );
      return { status: response.status, body: await response.text() };
    };

    const profileResponse = await malformed(profile, {
      origin: `http://127.0.0.1:${profile.port()}`,
    });
    expect(profileResponse.status).toBe(400);
    expect(JSON.parse(profileResponse.body)).toMatchObject({
      ok: false,
      code: "KST_SERVER_ARGUMENTS_INVALID",
      fault: "user",
    });
    expect(profileInvocations).toEqual([]);

    const baselineResponse = await malformed(baseline);
    expect(baselineResponse.status).toBe(400);
    expect(JSON.parse(baselineResponse.body)).toMatchObject({
      ok: false,
      code: "KST_SERVER_ARGUMENTS_INVALID",
      fault: "user",
    });
    expect(baselineInvocations).toEqual([]);
  });
});
