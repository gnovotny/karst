import { testApplicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import type { PgClient } from "../src/write-stage.js";
import { createServer, type AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import {
  validateAnonymousPerimeterConfig,
  type AnonymousPerimeterProfile,
} from "../src/local-anonymous-perimeter.js";
import type { OperationInvocationResponse } from "../src/operation-ingress.js";
import {
  ANONYMOUS_OPERATION_PINS,
  anonymousOperationArtifact,
  anonymousOperationReferenceId,
} from "./anonymous-operation-artifact.js";
import { anonymousPerimeterArtifact } from "./anonymous-perimeter-artifact.js";
import { storageDatabaseForClient } from "./fixtures/application-database-port.js";
import { localStorageConfiguration } from "../src/local-storage.js";
import { acceptProductionHostChannelSuccessor } from "../src/production-host-boot.js";
import { TEST_PRODUCTION_HOST_LAUNCH } from "./production-host-boot-fixture.js";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { ANONYMOUS_CANARY_CORPUS } from "./fixtures/anonymous-perimeter/index.js";
import { hashCanonicalId } from "@karst/crypto";

const TENANT = "anonymous-secret-exclusion-test";
const TOKEN = "operator-bearer";
const PLANTED_SECRET = "karst-canary-bearer-DO-NOT-USE";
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

function invocationResponseWithExtraField(): OperationInvocationResponse {
  return {
    ok: true,
    value: {
      invocationId: "invocation:projection-canary",
      outcome: {
        kind: "succeeded",
        encodedResult: "null",
        result: null,
      },
    },
    pipelineDebug: PLANTED_SECRET,
  } as OperationInvocationResponse & { readonly pipelineDebug: string };
}

describe("anonymous perimeter secret exclusion", () => {
  let root: string;
  const openHosts: ServerHost[] = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "anonymous-secret-exclusion-"));
  });

  afterEach(async () => {
    for (const host of openHosts.splice(0)) await host.close();
    await rm(root, { recursive: true, force: true });
  });

  async function makeHost(
    port: number,
    invocationResponse: () => OperationInvocationResponse = invocationResponseWithExtraField,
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
      // The produced operation artifact names the drizzle-orm server package.
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      artifactPins: ANONYMOUS_OPERATION_PINS,
      applicationDatabasePort: testApplicationDatabasePortForClient(pgClient),
      anonymousPerimeter: profileFor(port),
      anonymousPerimeterRecordSink: () => undefined,
      operationInvocation: {
        invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
        owns() {
          return true;
        },
        async invoke() {
          return invocationResponse();
        },
      },
    });
    openHosts.push(host);
    await host.listen();
    const artifact = await anonymousOperationArtifact(TENANT);
    await new FsArtifactStore(root).publish(artifact);
    await host.activate(artifact.v);
    return host;
  }

  async function invoke(port: number): Promise<{
    readonly status: number;
    readonly body: string;
  }> {
    const origin = `http://127.0.0.1:${port}`;
    const artifact = await anonymousOperationArtifact(TENANT);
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
    return { status: response.status, body: await response.text() };
  }

  it("closed projection keeps an unlisted planted secret off the wire", async () => {
    const port = await unusedLoopbackPort();
    await makeHost(port);

    const response = await invoke(port);
    expect(response.body).not.toContain(PLANTED_SECRET);
    expect(response.status).toBe(200);
    expect(response.body).toBe("null");
  });

  it("scanner replaces an allowlisted-value canary with a coded refusal", async () => {
    const port = await unusedLoopbackPort();
    await makeHost(port, () => ({
      ok: true,
      value: {
        invocationId: "invocation:scanner-canary",
        outcome: {
          kind: "succeeded",
          encodedResult: JSON.stringify(PLANTED_SECRET),
          result: PLANTED_SECRET,
        },
      },
    }));

    const response = await invoke(port);
    expect(response.status).toBe(500);
    expect(response.body).not.toContain(PLANTED_SECRET);
    expect(JSON.parse(response.body)).toMatchObject({
      ok: false,
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      message: "system fault",
      repair: {
        params: {
          phase: "secret-exclusion",
          reason: "secret-pattern-detected",
        },
      },
    });
  });

  it("refuses a canary-bearing asset during profile artifact admission", async () => {
    const port = await unusedLoopbackPort();
    const host = await makeHost(port);
    const artifact = await anonymousPerimeterArtifact(TENANT);
    const body = Buffer.from(`<script>${PLANTED_SECRET}</script>`, "utf8");
    const [first, ...rest] = artifact.assets ?? [];
    if (first === undefined) throw new Error("fixture asset missing");
    const tainted = {
      ...artifact,
      assets: [
        {
          ...first,
          bytesBase64: body.toString("base64"),
          contentId: hashCanonicalId("b3:", body),
        },
        ...rest,
      ],
    };
    await new FsArtifactStore(root).publish(tainted);

    await expect(host.activate(tainted.v)).rejects.toMatchObject({
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      field: "asset-body",
      repair: {
        params: {
          phase: "secret-exclusion",
          reason: "secret-pattern-detected",
        },
      },
    });
  });

  it("scans an early admission made before a database attach brought the perimeter, at its adoption", async () => {
    const port = await unusedLoopbackPort();
    const pgClient: PgClient = {
      async query() {
        return { rows: [] };
      },
    };
    // A host launched without a database has no perimeter until its attach.
    const host = new ServerHost({
      tenantId: TENANT,
      artifactRoot: root,
      port,
      pg: { host: "127.0.0.1", port: 5432, user: "test", password: "test", database: "test" },
      authToken: TOKEN,
      budgets: BUDGETS,
      storageUnprovisioned: true,
    });
    openHosts.push(host);
    await host.listen();
    const store = new FsArtifactStore(root);
    const clean = await anonymousPerimeterArtifact(TENANT, "v1");
    await store.publish(clean);
    await host.activate(clean.v);
    const [first, ...rest] = clean.assets ?? [];
    if (first === undefined) throw new Error("fixture asset missing");
    const body = Buffer.from(`<script>${PLANTED_SECRET}</script>`, "utf8");
    await store.publish({
      ...clean,
      v: "v2",
      assets: [
        { ...first, bytesBase64: body.toString("base64"), contentId: hashCanonicalId("b3:", body) },
        ...rest,
      ],
    });
    const prepared = await store.getImage(TENANT, "v2");
    const preparation = await host.prepareEarly(prepared, undefined);
    host.attachDatabase({
      applicationDatabasePort: testApplicationDatabasePortForClient(pgClient),
      storageDatabase: storageDatabaseForClient(pgClient),
      ...(await localStorageConfiguration(root)),
      anonymousPerimeter: profileFor(port),
      anonymousPerimeterRecordSink: () => undefined,
    });
    const proof = acceptProductionHostChannelSuccessor({
      activationInput: {
        tenantId: TENANT,
        moduleId: "v2",
        shapes: [],
        acceptedSelector: {
          head: { sessionId: "s", walEpoch: "e", seq: 2, projectId: `npr2_b3:${"1".repeat(32)}` },
          acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
          acceptedRecordId: `aprr3_b3:${"3".repeat(32)}`,
        },
      },
      activationDigest: `b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      artifactPins: null,
      launch: TEST_PRODUCTION_HOST_LAUNCH,
      publication: {
        publicationRef: `pp1_b3:${"5".repeat(32)}`,
        publicationDigest: `b3:${"6".repeat(32)}`,
        releaseImageId: prepared.releaseImageId,
      },
    });
    await expect(
      host.admitVerifiedRuntimeSuccessor({ proof, preparedImage: prepared }, preparation),
    ).rejects.toMatchObject({
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      field: "asset-body",
      repair: { params: { phase: "secret-exclusion", reason: "secret-pattern-detected" } },
    });
  });

  it("scanner replaces a canary in a failure envelope's repair diagnostic before the wire", async () => {
    const canary = ANONYMOUS_CANARY_CORPUS.find(
      (entry) => entry.id === "postgres-url-in-diagnostic",
    );
    if (canary === undefined || canary.payload.kind !== "bytes") {
      throw new Error("canary fixture missing");
    }
    const diagnostic = JSON.parse(canary.payload.value) as unknown;
    const port = await unusedLoopbackPort();
    await makeHost(port, () => ({
      ok: false,
      code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
      fault: "system",
      message: "durable invocation system invariant",
      repair: { id: "report-system-fault", params: { phase: "attempt", diagnostic } },
    }));

    const response = await invoke(port);
    expect(response.status).toBe(500);
    expect(response.body).not.toContain(canary.payload.value);
    expect(JSON.parse(response.body)).toMatchObject({
      ok: false,
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      message: "system fault",
      repair: {
        params: {
          phase: "secret-exclusion",
          reason: "secret-pattern-detected",
        },
      },
    });
  });
});
