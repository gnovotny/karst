import { testApplicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import type { PgClient } from "../src/write-stage.js";
/**
 * Served-shell and still-refused corpus, driven against the real host.
 * Does not re-prove serving machinery. Rows owed and skipped fail closed
 * with an explicit reason, never by absence.
 */
import { createServer, type AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { BROWSER_SHELL_PUBLICATION_FILES_V4 as IR_BROWSER_SHELL_PUBLICATION_FILES_V4 } from "@karst/nf-core/browser-publication-v4";
import { mintInvocationId } from "@karst/server-operation/host";

import type { VersionArtifact } from "../src/artifact.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import {
  ANONYMOUS_REFUSAL_ENVELOPE,
  validateAnonymousPerimeterConfig,
  type AnonymousPerimeterProfile,
  type AnonymousPerimeterRecord,
} from "../src/local-anonymous-perimeter.js";
import { admitProductionHostConfig } from "../src/main.js";
import {
  createOperationInvocationService,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import { anonymousPerimeterArtifact } from "./anonymous-perimeter-artifact.js";
import { QUERY_WIRE_PINS, queryWireArtifact, queryWireBody } from "./query-wire-support.js";
import {
  LANDED_SHELL_ROWS,
  OWED_SHELL_ROWS,
  SERVED_SHELL_TABLE,
  STILL_REFUSED_TABLE,
  UNIFORM_REFUSAL_ROWS,
} from "./fixtures/browser-shell/index.js";
import { SERVER_HOST_PUBLICATION_FILES_V4 } from "./fixtures/browser-shell/served-shell-table.js";
import { linkedServerOperationArtifact } from "./fixtures/nf.js";

const TENANT = "browser-shell-corpus";
const TOKEN = "operator-bearer";
const OPERATION_PINS = Object.freeze({
  programId: "program:browser-shell-corpus",
  activationId: "activation:browser-shell-corpus",
});
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;
// Perimeter measurement keeps #401's independently measured integration budget.
const PERIMETER_MEASUREMENT_BUDGET_MS = 10_000;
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

function profileFor(port: number, tenant: string = TENANT): AnonymousPerimeterProfile {
  const origin = `http://127.0.0.1:${port}`;
  const result = validateAnonymousPerimeterConfig({
    localAppId: `local-app:${tenant}`,
    bindAddress: "127.0.0.1",
    advertisedBaseUrl: origin,
    origin,
    cors: { kind: "none" },
    zeroVehicle: "none",
  });
  if ("refusal" in result) {
    throw new Error(`corpus profile refused: ${result.refusal.message}`);
  }
  return result.ok;
}

interface WireResponse {
  readonly status: number;
  readonly body: string;
  readonly headerNames: readonly string[];
  readonly headers: Readonly<Record<string, string | null>>;
}

async function request(
  port: number,
  method: "GET" | "HEAD" | "POST" | "OPTIONS",
  path: string,
  body?: unknown,
): Promise<WireResponse> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    ...(method === "POST"
      ? {
          headers: {
            "content-type": "application/json",
            ...(path.startsWith("/_server/data/") ? { "x-server-function-format": "8" } : {}),
          },
          body: JSON.stringify(body ?? {}),
        }
      : {}),
  });
  return {
    status: response.status,
    body: await response.text(),
    headerNames: [...response.headers.keys()],
    headers: Object.freeze({
      cacheControl: response.headers.get("cache-control"),
      contentSecurityPolicy: response.headers.get("content-security-policy"),
      contentType: response.headers.get("content-type"),
      contentTypeOptions: response.headers.get("x-content-type-options"),
    }),
  };
}

describe("browser-shell corpus", () => {
  it("derives its production rows from the one IR publication vocabulary", () => {
    expect(SERVER_HOST_PUBLICATION_FILES_V4).toBe(IR_BROWSER_SHELL_PUBLICATION_FILES_V4);
    expect(SERVER_HOST_PUBLICATION_FILES_V4).toEqual([
      { storageKey: "index.html", servedPath: "/", role: "initial-html" },
      {
        storageKey: "assets/shell.js",
        servedPath: "/assets/shell.js",
        role: "browser-asset",
      },
      {
        storageKey: "assets/boot-guard.js",
        servedPath: "/assets/boot-guard.js",
        role: "browser-asset",
      },
      {
        storageKey: "assets/shell.css",
        servedPath: "/assets/shell.css",
        role: "browser-asset",
      },
      {
        storageKey: "assets/nf.json",
        servedPath: "/assets/nf.json",
        role: "browser-asset",
      },
      {
        storageKey: "assets/routes.json",
        servedPath: "/assets/routes.json",
        role: "browser-asset",
      },
      {
        storageKey: "assets/catalog.json",
        servedPath: "/assets/catalog.json",
        role: "browser-asset",
      },
    ]);
  });
  let root: string;
  const openHosts: ServerHost[] = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "browser-shell-corpus-"));
  });

  afterEach(async () => {
    for (const host of openHosts.splice(0)) await host.close();
    await rm(root, { recursive: true, force: true });
  });

  async function makeHost(
    port: number,
    records: AnonymousPerimeterRecord[],
    options: Readonly<{
      readonly tenant?: string;
      readonly artifactRoot?: string;
      readonly artifactPins?: HostConfig["artifactPins"];
      readonly operationInvocation?: OperationInvocationService;
    }> = {},
  ): Promise<ServerHost> {
    const tenant = options.tenant ?? TENANT;
    const pgClient: PgClient = {
      async query() {
        return { rows: [] };
      },
    };
    const admitted = admitProductionHostConfig({
      tenantId: tenant,
      artifactRoot: options.artifactRoot ?? root,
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
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      ...(options.artifactPins === undefined ? {} : { artifactPins: options.artifactPins }),
      applicationDatabasePort: testApplicationDatabasePortForClient(pgClient),
      rpcShellEnabled: true,
      previewEnabled: false,
      anonymousPerimeter: profileFor(port, tenant),
      anonymousPerimeterRecordSink: (record) => {
        records.push(record);
      },
      ...(options.operationInvocation === undefined
        ? {}
        : { operationInvocation: options.operationInvocation }),
    });
    const host = new ServerHost(admitted);
    openHosts.push(host);
    await host.listen();
    return host;
  }

  /**
   * The historical before-picture artifact: assets-free. `assets` is simply
   * absent so the uniform refusal controls remain executable after cutover.
   */
  async function assetsFreeArtifact(): Promise<
    Awaited<ReturnType<typeof anonymousPerimeterArtifact>>
  > {
    const carrying = await anonymousPerimeterArtifact(TENANT);
    const { assets: _dropped, ...withoutAssets } = carrying;
    return withoutAssets as typeof carrying;
  }

  async function operationArtifact(): Promise<VersionArtifact> {
    return linkedServerOperationArtifact({
      v: "browser-shell-corpus-operations",
      tenantId: TENANT,
      functionName: "recordInvocation",
      pins: OPERATION_PINS,
    });
  }

  function operationInvocation(): OperationInvocationService {
    return createOperationInvocationService({
      serving: {
        pin() {
          throw new Error("the host must supply its production serving pin");
        },
        onRetire() {},
      },
      runtime: {
        terminalOf: () => Promise.resolve(undefined),
        async invoke() {
          return {
            ok: true,
            invocationId: mintInvocationId("inv:browser-shell-corpus"),
            outcome: {
              kind: "succeeded",
              encodedResult: JSON.stringify("probe-reachable"),
              result: "probe-reachable",
            },
          };
        },
      },
    });
  }

  function requestBody(variant: (typeof STILL_REFUSED_TABLE)[number]["bodyVariant"]): unknown {
    switch (variant) {
      case "declared-occurrence":
        return ["probe-reachable"];
      case "wrong-callable":
        return ["probe-reachable"];
      case "query-valid":
        return queryWireBody();
      case "query-scope-claim":
        return queryWireBody({ scope: "client-supplied-scope" });
      case "query-query-scope-claim":
        return queryWireBody({
          queryScope: "client-supplied-query-scope",
        });
      case undefined:
        return {};
    }
  }

  function requestPath(
    row: (typeof STILL_REFUSED_TABLE)[number],
    artifact: VersionArtifact,
  ): string {
    const base = `/${row.requestPath}`;
    if (!row.id.startsWith("operation-ingress")) return base;
    const witness =
      artifact.nativeSolidDataOperations === undefined
        ? undefined
        : decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations).serverReferences.find(
            (candidate) => candidate.callableId === "app/linked.tsx#recordInvocation",
          );
    if (witness === undefined) {
      throw new Error("operation corpus fixture has no recordInvocation reference");
    }
    const id =
      row.bodyVariant === "wrong-callable"
        ? `${witness.serverReferenceId}:spliced`
        : witness.serverReferenceId;
    return `${base}/data/${encodeURIComponent(id)}`;
  }

  // ---- corpus integrity: non-vacuous, and every claim carries its evidence ---

  it("states both tables with unique ids and the load-bearing admitting rows", () => {
    const ids = SERVED_SHELL_TABLE.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    const refusedIds = STILL_REFUSED_TABLE.map((row) => row.id);
    expect(new Set(refusedIds).size).toBe(refusedIds.length);

    // If either of these were empty the suite would pass while proving nothing.
    expect(OWED_SHELL_ROWS.length).toBeGreaterThan(0);
    expect(LANDED_SHELL_ROWS.length).toBeGreaterThan(0);
    expect(UNIFORM_REFUSAL_ROWS.length).toBeGreaterThan(0);

    const requiredS20cRows = [
      {
        id: "operation-ingress",
        expected: "admitted",
        bodyVariant: "declared-occurrence",
        hostState: "active",
      },
      {
        id: "operation-ingress-wrong-callable",
        expected: "uniform-refusal",
        bodyVariant: "wrong-callable",
        hostState: "active",
      },
      {
        id: "operation-ingress-pre-ready",
        expected: "solid-refusal",
        bodyVariant: "declared-occurrence",
        hostState: "pre-ready",
      },
    ] as const;
    const missingS20cRowIds = requiredS20cRows
      .filter((required) => !STILL_REFUSED_TABLE.some((row) => row.id === required.id))
      .map((required) => required.id);
    expect(
      missingS20cRowIds,
      `S20c corpus is missing load-bearing rows: ${missingS20cRowIds.join(", ")}`,
    ).toEqual([]);
    for (const required of requiredS20cRows) {
      const row = STILL_REFUSED_TABLE.find((candidate) => candidate.id === required.id)!;
      expect(
        {
          id: row.id,
          expected: row.expected.kind,
          bodyVariant: row.bodyVariant,
          hostState: row.hostState ?? "active",
        },
        `${required.id} load-bearing row changed`,
      ).toEqual(required);
    }

    expect(
      STILL_REFUSED_TABLE.filter((row) => row.id.startsWith("query-ingress")).map((row) => row.id),
    ).toEqual([
      "query-ingress",
      "query-ingress-pre-ready",
      "query-ingress-scope-claim",
      "query-ingress-query-scope-claim",
      "query-ingress-wrong-method",
    ]);
  });

  // ---- the BEFORE picture, driven against a real host -----------------------

  it("refuses every asset request uniformly while the active artifact is assets-free", async () => {
    const port = await unusedLoopbackPort();
    const records: AnonymousPerimeterRecord[] = [];
    const host = await makeHost(port, records);
    const artifact = await assetsFreeArtifact();
    await new FsArtifactStore(root).publish(artifact);
    await host.activate(artifact.v);

    const expectedBody = JSON.stringify(ANONYMOUS_REFUSAL_ENVELOPE);
    const assetRows = SERVED_SHELL_TABLE.filter(
      (row) =>
        row.availability === "landed" &&
        row.expected.kind === "refused" &&
        row.expected.cause === "asset-not-declared",
    );
    expect(assetRows.length).toBeGreaterThan(0);

    let reference: WireResponse | undefined;
    for (const row of assetRows) {
      const response = await request(port, "GET", `/${row.requestPath}`);
      expect(response.status, row.id).toBe(403);
      expect(response.body, row.id).toBe(expectedBody);
      // Indistinguishability: identical header NAMES, not merely identical status.
      if (reference === undefined) reference = response;
      else expect(response.headerNames, row.id).toEqual(reference.headerNames);
    }
  });

  it("answers the same envelope before any version is active (pre-ready)", async () => {
    const port = await unusedLoopbackPort();
    const records: AnonymousPerimeterRecord[] = [];
    await makeHost(port, records);

    const preReady = SERVED_SHELL_TABLE.find(
      (row) => row.expected.kind === "refused" && row.expected.cause === "pre-ready",
    );
    expect(preReady).toBeDefined();

    const response = await request(port, "GET", `/${preReady!.requestPath}`);
    expect(response.status).toBe(403);
    expect(response.body).toBe(JSON.stringify(ANONYMOUS_REFUSAL_ENVELOPE));
  });

  it("refuses the still-refused set uniformly today, so a re-measurement reads a fixed list", async () => {
    const port = await unusedLoopbackPort();
    const records: AnonymousPerimeterRecord[] = [];
    const host = await makeHost(port, records);
    const artifact = await assetsFreeArtifact();
    await new FsArtifactStore(root).publish(artifact);
    await host.activate(artifact.v);

    const expectedBody = JSON.stringify(ANONYMOUS_REFUSAL_ENVELOPE);
    // Only the rows whose BEFORE was actually measured are asserted here.
    // The rest are this table's own additions.
    const measured = UNIFORM_REFUSAL_ROWS.filter(
      (row) => row.before === "verified-live-2026-07-28",
    );
    expect(measured.length).toBeGreaterThan(0);

    let reference: WireResponse | undefined;
    for (const row of measured) {
      const response = await request(port, row.method, `/${row.requestPath}`);
      expect(response.status, row.id).toBe(403);
      expect(response.body, row.id).toBe(expectedBody);
      if (reference === undefined) reference = response;
      else expect(response.headerNames, row.id).toEqual(reference.headerNames);
    }
  });

  it(
    "re-measures the whole perimeter after production admission",
    async () => {
      const activePort = await unusedLoopbackPort();
      const queryActivePort = await unusedLoopbackPort();
      const preReadyPort = await unusedLoopbackPort();
      const records: AnonymousPerimeterRecord[] = [];
      const invocation = operationInvocation();
      const activeHost = await makeHost(activePort, records, {
        artifactPins: OPERATION_PINS,
        operationInvocation: invocation,
      });
      const queryActiveHost = await makeHost(queryActivePort, records, {
        artifactPins: QUERY_WIRE_PINS,
        operationInvocation: invocation,
      });
      await makeHost(preReadyPort, records, {
        operationInvocation: invocation,
      });
      const artifact = await operationArtifact();
      const queryArtifact = await queryWireArtifact(TENANT);
      await new FsArtifactStore(root).publish(artifact);
      await new FsArtifactStore(root).publish(queryArtifact);
      await activeHost.activate(artifact.v);
      await queryActiveHost.activate(queryArtifact.v);

      const unknown = STILL_REFUSED_TABLE.find((row) => row.id === "unknown-route");
      expect(unknown?.expected.kind).toBe("uniform-refusal");
      if (unknown === undefined || unknown.expected.kind !== "uniform-refusal") {
        throw new Error("unknown-route uniform control missing");
      }
      const uniformControl = await request(
        activePort,
        unknown.method,
        `/${unknown.requestPath}`,
        requestBody(unknown.bodyVariant),
      );
      const rowMeasurements = [];
      for (const row of STILL_REFUSED_TABLE) {
        const port =
          row.hostState === "pre-ready"
            ? preReadyPort
            : row.id.startsWith("query-ingress")
              ? queryActivePort
              : activePort;
        const response = await request(
          port,
          row.method,
          requestPath(row, artifact),
          requestBody(row.bodyVariant),
        );
        expect(response.status, `${row.id}: ${response.body}`).toBe(row.expected.status);
        if (row.expected.kind === "uniform-refusal") {
          expect(response.body, `${row.id} body uniformity`).toBe(uniformControl.body);
          expect(response.headerNames, `${row.id} header-name uniformity`).toEqual(
            uniformControl.headerNames,
          );
        } else if (row.expected.kind === "solid-refusal") {
          expect(response.body, `${row.id} body uniformity`).toBe(uniformControl.body);
          expect(response.headerNames, `${row.id} Solid refusal headers`).toEqual(
            [
              ...uniformControl.headerNames,
              "x-server-function-error",
              "x-server-function-format",
            ].sort(),
          );
        } else if (row.expected.kind === "admitted") {
          expect(JSON.parse(response.body), `${row.id} executed outcome`).toBe("probe-reachable");
        } else if (row.expected.kind === "method-refused") {
          expect(JSON.parse(response.body), row.id).toMatchObject({
            ok: false,
            code: row.expected.code,
            fault: "user",
          });
        }
        rowMeasurements.push({
          row: row.id,
          hostState: row.hostState ?? "active",
          bodyVariant: row.bodyVariant ?? "none",
          expected: row.expected.kind,
          status: response.status,
          uniform:
            row.expected.kind === "uniform-refusal"
              ? response.body === uniformControl.body &&
                response.headerNames.join("\0") === uniformControl.headerNames.join("\0")
              : false,
        });
      }
      expect(rowMeasurements).toHaveLength(STILL_REFUSED_TABLE.length);

      const routeExistencePaths = [
        { row: "existing-route", path: "/health" },
        { row: "query-refresh", path: "/_server/query-refresh" },
        { row: "platform-pin-policy", path: "/platform/pin-policy" },
        { row: "push-mount", path: "/push" },
        { row: "storage-mount", path: "/storage" },
        { row: "declared-asset", path: "/assets/shell.js" },
        { row: "unknown-route", path: "/unknown/route" },
      ];
      for (const method of ["HEAD", "OPTIONS"] as const) {
        const responses = await Promise.all(
          routeExistencePaths.map(async ({ row, path }) => ({
            row,
            path,
            response: await request(activePort, method, path),
          })),
        );
        const reference = responses[0]!;
        for (const measured of responses) {
          expect(measured.response.status, `${method} ${measured.row}`).toBe(405);
          expect(
            measured.response.body,
            `${method} ${measured.row} body diverged from ${reference.row}`,
          ).toBe(reference.response.body);
          expect(
            measured.response.headerNames,
            `${method} ${measured.row} headers diverged from ${reference.row}`,
          ).toEqual(reference.response.headerNames);
        }
        if (method === "HEAD") {
          expect(
            reference.response.body,
            "HEAD transport suppresses the KST_HTTP_METHOD_NOT_ALLOWED response body",
          ).toBe("");
        } else {
          expect(JSON.parse(reference.response.body)).toEqual({
            ok: false,
            code: "KST_HTTP_METHOD_NOT_ALLOWED",
            fault: "user",
            repair: {
              id: "use-admitted-method",
              params: { method, admitted: "POST" },
            },
          });
        }
      }
    },
    PERIMETER_MEASUREMENT_BUDGET_MS,
  );
});
