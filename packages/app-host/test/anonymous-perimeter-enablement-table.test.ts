import { testApplicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import {
  ANONYMOUS_REFUSAL_ENVELOPE,
  validateAnonymousPerimeterConfig,
  type AnonymousPerimeterRecord,
  type AnonymousPerimeterProfile,
} from "../src/local-anonymous-perimeter.js";
import { admitProductionHostConfig, configFromEnv } from "../src/main.js";
import {
  ANONYMOUS_COMPOSITION_AUTHORITY_TABLE,
  ANONYMOUS_SURFACE_TABLE,
  READINESS_UNDER_PROFILE_TABLE,
  type AnonymousSurfaceFixture,
  type BearerPosture,
} from "./fixtures/anonymous-perimeter/enablement-table.js";
import {
  ANONYMOUS_OPERATION_PINS,
  anonymousOperationArtifact,
} from "./anonymous-operation-artifact.js";
import { anonymousPerimeterArtifact } from "./anonymous-perimeter-artifact.js";

const FIXED_PORT = 18_473;
const TENANT = "anonymous-enablement-table";
const TOKEN = "operator-bearer";
const BUDGETS: HostConfig["budgets"] = {
  allocPerRequest: 0,
  residueDeadlineMs: 2_000,
};

interface WireResponse {
  readonly status: number;
  readonly body: string;
  readonly headerNames: readonly string[];
  /** Complete response header values except the nondeterministic Date value. */
  readonly headerValues: readonly (readonly [string, string])[];
}

function profile(): AnonymousPerimeterProfile {
  const advertisedBaseUrl = `http://127.0.0.1:${FIXED_PORT}`;
  const checked = validateAnonymousPerimeterConfig({
    localAppId: `local-app:${TENANT}`,
    bindAddress: "127.0.0.1",
    advertisedBaseUrl,
    origin: advertisedBaseUrl,
    cors: { kind: "none" },
    zeroVehicle: "none",
  });
  if ("refusal" in checked) {
    throw new Error(`enablement profile refused: ${checked.refusal.message}`);
  }
  return checked.ok;
}

function baseConfig(overrides: Partial<HostConfig> = {}): HostConfig {
  return {
    tenantId: TENANT,
    artifactRoot: "/not-used-by-enablement-table",
    port: FIXED_PORT,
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
      query: async () => ({ rows: [] }),
    }),
    ...overrides,
  };
}

function operationInvocation(): NonNullable<HostConfig["operationInvocation"]> {
  return {
    invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
    owns() {
      return true;
    },
    async invoke() {
      return {
        ok: true,
        value: {
          invocationId: "invocation:enablement-table",
          outcome: {
            kind: "succeeded",
            encodedResult: "null",
            result: null,
          },
        },
      };
    },
  };
}

async function wireRequest(
  row: {
    readonly method: AnonymousSurfaceFixture["method"] | "OPTIONS" | "PUT" | "DELETE";
    readonly path: string;
  },
  bearer: BearerPosture = "absent",
): Promise<WireResponse> {
  const solid = row.path === "/_server";
  const path = solid ? `/_server/data/${encodeURIComponent("server-ref")}` : row.path;
  const response = await fetch(`http://127.0.0.1:${FIXED_PORT}${path}`, {
    method: row.method,
    headers: {
      connection: "close",
      ...(row.method === "POST" ? { "content-type": "application/json" } : {}),
      ...(row.method === "POST" ? { origin: `http://127.0.0.1:${FIXED_PORT}` } : {}),
      ...(bearer === "valid" ? { authorization: `Bearer ${TOKEN}` } : {}),
      ...(solid
        ? {
            "x-server-function-format": "8",
            "x-server-function-instance": "ignored-instance",
          }
        : {}),
    },
    ...(row.method === "POST"
      ? { body: solid ? "[]" : '{"callable":"app.todo.echo","args":[]}' }
      : {}),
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

describe("anonymous perimeter enablement fixtures", () => {
  let host: ServerHost | undefined;

  afterEach(async () => {
    await host?.close();
    host = undefined;
  });

  it("drives the landed direct-composition authority rows", async () => {
    const rows = ANONYMOUS_COMPOSITION_AUTHORITY_TABLE.filter(
      (row) => row.availability === "landed" && row.compositionPath === "direct",
    );
    const operationRoot = await mkdtemp(join(tmpdir(), "anonymous-enablement-operation-"));
    const operationArtifact = await anonymousOperationArtifact(TENANT);
    await new FsArtifactStore(operationRoot).publish(operationArtifact);
    try {
      for (const row of rows) {
        const config = baseConfig({
          ...(row.ingress === "present"
            ? {
                artifactRoot: operationRoot,
                artifactPins: ANONYMOUS_OPERATION_PINS,
                // The produced operation artifact names the drizzle-orm server package.
                runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
              }
            : {}),
          ...(row.profile === "present" ? { anonymousPerimeter: profile() } : {}),
          ...(row.recordSink === "present"
            ? { anonymousPerimeterRecordSink: () => undefined }
            : {}),
          ...(row.ingress === "present" ? { operationInvocation: operationInvocation() } : {}),
        });
        if (row.expected.kind === "boot-refusal") {
          expect(() => new ServerHost(config), row.id).toThrowError(
            expect.objectContaining({
              code: row.expected.code,
              fault: row.expected.fault,
              repair: row.expected.repair,
            }),
          );
          continue;
        }

        host = new ServerHost(config);
        await host.listen();
        if (row.ingress === "present") await host.activate(operationArtifact.v);
        if (row.expected.kind === "http") {
          const response = await wireRequest({ method: "POST", path: "/_server" }, row.bearer);
          expect(response.status, row.id).toBe(row.expected.status);
          if (row.expected.status === 200) {
            expect(response.body, row.id).toBe("null");
          } else {
            expect(JSON.parse(response.body), row.id).toMatchObject(ANONYMOUS_REFUSAL_ENVELOPE);
          }
        } else {
          const response = await wireRequest({ method: "GET", path: "/health" }, row.bearer);
          expect(response.status, row.id).toBe(200);
          expect(response.body, row.id).toBe(row.expected.healthBody);
        }
        await host.close();
        host = undefined;
      }
    } finally {
      await host?.close();
      host = undefined;
      await rm(operationRoot, { recursive: true, force: true });
    }
  }, 15_000);

  it("behaviorally refuses ingress without a profile at main", () => {
    const rows = ANONYMOUS_COMPOSITION_AUTHORITY_TABLE.filter(
      (candidate) =>
        candidate.compositionPath === "main" && candidate.expected.kind === "boot-refusal",
    );
    for (const row of rows) {
      if (row.expected.kind !== "boot-refusal") {
        throw new Error(`non-refusal row selected: ${row.id}`);
      }
      const config = baseConfig({
        ...(row.profile === "present" ? { anonymousPerimeter: profile() } : {}),
        ...(row.recordSink === "present" ? { anonymousPerimeterRecordSink: () => undefined } : {}),
        ...(row.ingress === "present" ? { operationInvocation: operationInvocation() } : {}),
      });
      const admit =
        row.expected.repair.params.reason === "ingress-without-profile"
          ? () => admitProductionHostConfig(config)
          : () => new ServerHost(admitProductionHostConfig(config));
      expect(admit, row.id).toThrowError(
        expect.objectContaining({
          code: row.expected.code,
          fault: row.expected.fault,
          repair: row.expected.repair,
        }),
      );
    }
  });

  it("enables only the exact profile and excludes operation ingress at main", async () => {
    const config = configFromEnv({
      DATABASE_URL: "postgres://test:test@127.0.0.1:5432/test",
      TENANT_ID: TENANT,
      SERVER_HOST_AUTH_TOKEN: TOKEN,
      ANONYMOUS_PERIMETER_ENABLED: "1",
      ANONYMOUS_LOCAL_APP_ID: "local-app:anonymous-enablement-table",
      ANONYMOUS_ADVERTISED_BASE_URL: `http://127.0.0.1:${FIXED_PORT}`,
      ANONYMOUS_BIND_ADDRESS: "127.0.0.1",
    });
    try {
      expect(config.anonymousPerimeter).toBeDefined();
      expect(config.anonymousPerimeterRecordSink).toBeDefined();
      expect(config.operationInvocation).toBeUndefined();
    } finally {
      await (
        config as HostConfig & {
          anonymousPerimeterPool?: { end(): Promise<void> };
        }
      ).anonymousPerimeterPool?.end();
    }
  });

  it("drives /health across profile and bearer posture", async () => {
    for (const profilePosture of ["absent", "present"] as const) {
      host = new ServerHost(
        baseConfig(
          profilePosture === "present"
            ? {
                anonymousPerimeter: profile(),
                anonymousPerimeterRecordSink: () => undefined,
              }
            : {},
        ),
      );
      await host.listen();
      for (const row of READINESS_UNDER_PROFILE_TABLE.filter(
        (candidate) => candidate.profile === profilePosture,
      )) {
        const response = await wireRequest({ method: "GET", path: "/health" }, row.bearer);
        expect(response.status, row.id).toBe(row.wire.status);
        expect(response.body, row.id).toBe(row.wire.body);
      }
      await host.close();
      host = undefined;
    }
  });

  it("drives the enabled anonymous surface and proves route-existence uniformity within GET and HEAD", async () => {
    const records: AnonymousPerimeterRecord[] = [];
    const measured: Record<string, WireResponse> = {};
    for (const compositionPath of ["direct", "main"] as const) {
      host = new ServerHost(
        baseConfig({
          anonymousPerimeter: profile(),
          anonymousPerimeterRecordSink: (record) => {
            records.push(record);
          },
          ...(compositionPath === "direct" ? { operationInvocation: operationInvocation() } : {}),
        }),
      );
      await host.listen();
      for (const row of ANONYMOUS_SURFACE_TABLE.filter(
        (candidate) => candidate.compositionPath === compositionPath,
      )) {
        const actual = await wireRequest(row);
        measured[`${compositionPath} ${row.method} ${row.path}`] = actual;
        expect(actual, row.id).toEqual(row.expected);
      }
      await host.close();
      host = undefined;
    }

    const routeExistenceRows = ANONYMOUS_SURFACE_TABLE.filter(
      (row) => row.availability === "measured" && row.compositionPath === "direct",
    );
    const routeExistencePaths = [
      "/",
      "/platform/pin-policy",
      "/push",
      "/storage",
      "/no-such-route-xyz",
    ];
    for (const method of ["GET", "HEAD"] as const) {
      const methodRows = routeExistenceRows.filter((row) => row.method === method);
      expect(
        methodRows.map((row) => row.path),
        `${method} route-existence set`,
      ).toEqual(routeExistencePaths);
      expect(
        new Set(methodRows.map((row) => JSON.stringify(row.expected))),
        `${method} whole-response uniformity`,
      ).toEqual(new Set([JSON.stringify(methodRows[0]!.expected)]));

      const unknown = methodRows.find((row) => row.path === "/no-such-route-xyz")!;
      const known = methodRows.find((row) => row.path === "/")!;
      expect(
        measured[`direct ${method} ${unknown.path}`],
        `${method} unknown route is indistinguishable from known route`,
      ).toEqual(measured[`direct ${method} ${known.path}`]);
    }

    expect(measured["direct GET /"]).toEqual({
      status: 403,
      body: JSON.stringify(ANONYMOUS_REFUSAL_ENVELOPE),
      headerNames: measured["direct GET /"]!.headerNames,
      headerValues: measured["direct GET /"]!.headerValues,
    });
    expect(
      records.filter((record) => record.route === ""),
      "GET / must be refused by the named anonymous asset lane",
    ).toEqual([
      expect.objectContaining({
        cause: expect.objectContaining({
          repair: expect.objectContaining({
            params: expect.objectContaining({ reason: "pre-ready" }),
          }),
        }),
      }),
    ]);
    expect(measured["direct HEAD /"]).not.toEqual(measured["direct GET /"]);
  });

  it("HRD-172 keeps each non-admitted method's 405 body byte-identical across the route-existence set", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-hrd172-uniformity-"));
    try {
      host = new ServerHost(
        baseConfig({
          artifactRoot: root,
          anonymousPerimeter: profile(),
          anonymousPerimeterRecordSink: () => undefined,
        }),
      );
      await host.listen();
      const artifact = await anonymousPerimeterArtifact(TENANT);
      await new FsArtifactStore(root).publish(artifact);
      await host.activate(artifact.v);

      const routeExistencePaths = [
        "/",
        "/platform/pin-policy",
        "/push",
        "/storage",
        "/assets/app.js",
        "/no-such-route-xyz",
      ];
      const methods = ["HEAD", "OPTIONS", "PUT", "DELETE"] as const;

      for (const method of methods) {
        const responses = await Promise.all(
          routeExistencePaths.map(async (path) => ({
            path,
            response: await wireRequest({ method, path }),
          })),
        );
        const reference = responses[0]!;
        for (const { path, response } of responses) {
          expect(response.status, `${method} ${path}`).toBe(405);
          expect(response.body, `${method} ${path} body diverged from ${reference.path}`).toBe(
            reference.response.body,
          );
        }

        if (method === "HEAD") {
          expect(reference.response.body, "HEAD body is transport-suppressed").toBe("");
        } else {
          expect(JSON.parse(reference.response.body), `${method} coded envelope`).toEqual({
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
    } finally {
      await host?.close();
      host = undefined;
      await rm(root, { recursive: true, force: true });
    }
  });
});
