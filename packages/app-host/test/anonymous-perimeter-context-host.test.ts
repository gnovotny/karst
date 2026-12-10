import { testApplicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import type { PgClient } from "../src/write-stage.js";
import { createServer, type AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import {
  validateAnonymousPerimeterConfig,
  type AnonymousPerimeterProfile,
  type AnonymousPerimeterRecord,
  type AnonymousPerimeterRefusalRecord,
} from "../src/local-anonymous-perimeter.js";
import { createOperationInvocationService } from "../src/operation-ingress.js";
import type { ServerOperationRuntime } from "../src/server-operation-runtime.js";
import { ServingState } from "../src/serving-state.js";
import { applicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import {
  ANONYMOUS_OPERATION_PINS,
  anonymousOperationArtifact,
  anonymousOperationReferenceId,
} from "./anonymous-operation-artifact.js";
import { anonymousPerimeterArtifact } from "./anonymous-perimeter-artifact.js";

const TENANT = "anonymous-context-host-test";
const LOCAL_APP_ID = `local-app:${TENANT}`;
const PRE_READY_PORT = 18_479;
const TOKEN = "operator-bearer";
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
    localAppId: LOCAL_APP_ID,
    bindAddress: "127.0.0.1",
    advertisedBaseUrl: origin,
    origin,
    cors: { kind: "none" },
    zeroVehicle: "none",
  });
  if ("refusal" in result) throw new Error(result.refusal.message);
  return result.ok;
}

/** Each carrier names a client-chosen coordinate the anonymous `/_server` call must refuse. */
const CLIENT_COORDINATE_CARRIERS: readonly {
  readonly carrier: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly phase: string;
}[] = [
  {
    carrier: "header",
    path: "/_server/data/server-ref",
    headers: { "x-karst-local-app-id": "local-app:neighbor" },
    phase: "isolation-predicate",
  },
  {
    carrier: "query-param",
    path: "/_server/data/server-ref?versionId=version%3Aneighbor",
    headers: {},
    phase: "isolation-predicate",
  },
  {
    carrier: "cookie",
    path: "/_server/data/server-ref",
    headers: { cookie: "host-request-id=request:client-chosen" },
    phase: "attachment-claim",
  },
];

describe("anonymous perimeter context host ordering", () => {
  let root: string;
  const openHosts: ServerHost[] = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "anonymous-context-host-"));
  });

  afterEach(async () => {
    for (const host of openHosts.splice(0)) await host.close();
    await rm(root, { recursive: true, force: true });
  });

  async function makeHost(port: number, overrides: Partial<HostConfig> = {}): Promise<ServerHost> {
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
      previewEnabled: false,
      anonymousPerimeter: profileFor(port),
      anonymousPerimeterRecordSink: () => undefined,
      ...overrides,
    });
    openHosts.push(host);
    await host.listen();
    return host;
  }

  it("refuses a profile whose local app identity disagrees with the host tenant", () => {
    const origin = "http://127.0.0.1:18481";
    const checked = validateAnonymousPerimeterConfig({
      localAppId: "local-app:neighbor",
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    if ("refusal" in checked) throw new Error(checked.refusal.message);

    let thrown: unknown;
    try {
      new ServerHost({
        tenantId: TENANT,
        artifactRoot: root,
        port: 18_481,
        pg: {
          host: "127.0.0.1",
          port: 5432,
          user: "test",
          password: "test",
          database: "test",
        },
        authToken: TOKEN,
        budgets: BUDGETS,
        applicationDatabasePort: testApplicationDatabasePortForClient({
          async query() {
            return { rows: [] };
          },
        }),
        anonymousPerimeter: checked.ok,
        anonymousPerimeterRecordSink: () => undefined,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      repair: {
        params: {
          phase: "isolation-predicate",
        },
      },
    });
  });

  it("advances and retires the process-owned session incarnation", async () => {
    const port = await unusedLoopbackPort();
    const host = await makeHost(port);
    const initial = host.anonymousSessionIncarnation();
    expect(initial).toMatchObject({ incarnation: 0 });

    const artifact = await anonymousPerimeterArtifact(TENANT);
    await new FsArtifactStore(root).publish(artifact);
    await host.activate(artifact.v);

    const active = host.anonymousSessionIncarnation();
    expect(active).toMatchObject({
      sessionId: initial?.sessionId,
      incarnation: 1,
    });
    await host.close();
    expect(host.anonymousSessionIncarnation()).toBeUndefined();
  });

  it.each(CLIENT_COORDINATE_CARRIERS)(
    "refuses a client-chosen $carrier coordinate before the invocation service is touched",
    async ({ path, headers, phase }) => {
      const port = await unusedLoopbackPort();
      const mutationStore: unknown[] = [];
      const host = await makeHost(port, {
        operationInvocation: {
          invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
          owns() {
            return true;
          },
          async invoke(request) {
            mutationStore.push(request);
            return {
              ok: true,
              value: {
                invocationId: "invocation:must-not-exist",
                outcome: {
                  kind: "succeeded",
                  encodedResult: "null",
                  result: null,
                },
              },
            };
          },
        },
      });
      const artifact = await anonymousPerimeterArtifact(TENANT);
      await new FsArtifactStore(root).publish(artifact);
      await host.activate(artifact.v);

      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-server-function-format": "8",
          "x-server-function-instance": "ignored-instance",
          ...headers,
        },
        body: "[]",
      });

      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
        fault: "system",
        repair: { params: { phase } },
      });
      expect(mutationStore).toEqual([]);
    },
  );

  it("refuses under context-mint when the minted context cannot be recorded", async () => {
    const port = await unusedLoopbackPort();
    const invoke = vi.fn(async () => ({
      ok: true as const,
      value: {
        invocationId: "invocation:must-not-exist",
        outcome: {
          kind: "succeeded" as const,
          encodedResult: "null",
          result: null,
        },
      },
    }));
    const host = await makeHost(port, {
      artifactPins: ANONYMOUS_OPERATION_PINS,
      // The produced operation artifact names the drizzle-orm server package.
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      anonymousPerimeterRecordSink() {
        throw new Error("record sink unavailable");
      },
      operationInvocation: {
        invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
        owns() {
          return true;
        },
        invoke,
      },
    });
    const artifact = await anonymousOperationArtifact(TENANT);
    await new FsArtifactStore(root).publish(artifact);
    await host.activate(artifact.v);
    const origin = `http://127.0.0.1:${port}`;

    const serverReferenceId = anonymousOperationReferenceId(artifact);
    if (serverReferenceId === undefined) {
      throw new Error("anonymous operation fixture has no server reference");
    }

    const response = await fetch(
      `${origin}/_server/data/${encodeURIComponent(serverReferenceId)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin,
          "x-server-function-format": "8",
          "x-server-function-instance": "ignored-instance",
        },
        body: "[]",
      },
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      ok: false,
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      repair: {
        params: {
          phase: "context-mint",
          reason: "context-record-failed",
        },
      },
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("refuses a real native Solid invocation under the pre-ready cause", async () => {
    const origin = `http://127.0.0.1:${PRE_READY_PORT}`;
    const checked = validateAnonymousPerimeterConfig({
      localAppId: LOCAL_APP_ID,
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    if ("refusal" in checked) throw new Error(checked.refusal.message);

    const runtimeInvoke = vi.fn<ServerOperationRuntime["invoke"]>(async () => {
      throw new Error("runtime.invoke must not run before activation");
    });
    const serving = new ServingState(new FsArtifactStore(root), TENANT);
    const records: AnonymousPerimeterRecord[] = [];
    const host = new ServerHost({
      tenantId: TENANT,
      artifactRoot: root,
      port: PRE_READY_PORT,
      pg: {
        host: "127.0.0.1",
        port: 5432,
        user: "test",
        password: "test",
        database: "test",
      },
      authToken: TOKEN,
      budgets: BUDGETS,
      applicationDatabasePort: testApplicationDatabasePortForClient({
        async query() {
          return { rows: [] };
        },
      }),
      anonymousPerimeter: checked.ok,
      anonymousPerimeterRecordSink: (record) => {
        records.push(record);
      },
      operationInvocation: createOperationInvocationService({
        serving,
        runtime: { invoke: runtimeInvoke, terminalOf: () => Promise.resolve(undefined) },
      }),
    });
    openHosts.push(host);
    await host.listen();

    const control = await fetch(`${origin}/`);
    expect(control.status).toBe(403);
    expect(await control.json()).toEqual({
      ok: false,
      code: "KST_ANONYMOUS_REQUEST_REFUSED",
      fault: "user",
      message: "not authorized",
    });
    expect(
      (records.at(-1) as AnonymousPerimeterRefusalRecord | undefined)?.cause.repair.params.reason,
    ).toBe("pre-ready");
    records.length = 0;

    const response = await fetch(`${origin}/_server/data/${encodeURIComponent("server-ref")}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        "x-server-function-format": "8",
        "x-server-function-instance": "ignored-instance",
      },
      body: "[]",
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      ok: false,
      code: "KST_ANONYMOUS_REQUEST_REFUSED",
      fault: "user",
      message: "not authorized",
    });
    expect(records).toHaveLength(1);
    expect(
      (records[0] as AnonymousPerimeterRefusalRecord | undefined)?.cause.repair.params.reason,
    ).toBe("pre-ready");
    expect(runtimeInvoke).not.toHaveBeenCalled();
  });
});
