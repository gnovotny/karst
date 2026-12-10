import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { StartedHost } from "../src/main.js";
import {
  ANONYMOUS_SURFACE_TABLE,
  ENABLEMENT_BODY_HEADER_NAMES,
  ENABLEMENT_BODY_HEADER_VALUES,
  READINESS_UNDER_PROFILE_TABLE,
} from "./fixtures/anonymous-perimeter/enablement-table.js";

import {
  openPostgresTestDatabaseLease,
  type PostgresTestDatabaseLease,
} from "./fixtures/postgres-test-database.js";

const TENANT = "anonymous-enablement-table";
const TOKEN = "operator-bearer";
const disabledAnonymousSurfaceScanner = vi.fn(() => undefined);

interface WireResponse {
  readonly status: number;
  readonly body: string;
  readonly headerNames: readonly string[];
  readonly headerValues: readonly (readonly [string, string])[];
}

async function wireRequest(
  port: number,
  path: string,
  options: {
    readonly method?: "GET" | "POST";
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
  } = {},
): Promise<WireResponse> {
  const method = options.method ?? "POST";
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      connection: "close",
      ...(method === "POST"
        ? {
            "content-type": "application/json",
            origin: "http://127.0.0.1:0",
          }
        : {}),
      ...options.headers,
    },
    ...(method === "POST" ? { body: options.body ?? "{}" } : {}),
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

describe("production-composed anonymous perimeter", () => {
  let database: PostgresTestDatabaseLease | undefined;
  let started: StartedHost | undefined;
  let artifactRoot: string | undefined;
  const savedEnvironment = new Map<string, string | undefined>();

  afterEach(async () => {
    if (started !== undefined) {
      await started.shutdown();
      started = undefined;
    }
    if (artifactRoot !== undefined) {
      await rm(artifactRoot, { recursive: true, force: true });
      artifactRoot = undefined;
    }
    for (const [key, value] of savedEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await database?.close();
    database = undefined;
    savedEnvironment.clear();
    disabledAnonymousSurfaceScanner.mockClear();
    vi.doUnmock("../src/local-anonymous-perimeter.js");
    vi.resetModules();
  });

  it("refuses uniformly through the production composition path with the scanner disabled", async () => {
    vi.resetModules();
    vi.doMock("../src/local-anonymous-perimeter.js", async (importOriginal) => {
      const actual = await importOriginal<typeof import("../src/local-anonymous-perimeter.js")>();
      return {
        ...actual,
        scanAnonymousSurface: disabledAnonymousSurfaceScanner,
      };
    });
    const { admitProductionHostConfig, configFromEnv, main } = await import("../src/main.js");

    artifactRoot = await mkdtemp(join(tmpdir(), "anonymous-perimeter-enabled-live-"));
    database = await openPostgresTestDatabaseLease();
    const pg = database.config;
    const env = {
      DATABASE_URL:
        `postgres://${encodeURIComponent(pg.user)}:` +
        `${encodeURIComponent(pg.password)}@${pg.host}:${pg.port}/` +
        encodeURIComponent(pg.database),
      TENANT_ID: TENANT,
      ARTIFACT_ROOT: artifactRoot,
      SERVER_HOST_PORT: "0",
      SERVER_HOST_AUTH_TOKEN: TOKEN,
      RPC_SHELL_ENABLED: "1",
      PIN_POLICY_ENABLED: "1",
      ANONYMOUS_PERIMETER_ENABLED: "1",
      ANONYMOUS_LOCAL_APP_ID: `local-app:${TENANT}`,
      ANONYMOUS_ADVERTISED_BASE_URL: "http://127.0.0.1:0/",
      ANONYMOUS_BIND_ADDRESS: "127.0.0.1",
    } satisfies NodeJS.ProcessEnv;

    const productionConfig = admitProductionHostConfig(configFromEnv(env));
    expect(productionConfig.anonymousPerimeter).toBeDefined();
    expect(productionConfig.anonymousPerimeterRecordSink).toBeDefined();
    expect(productionConfig.operationInvocation).toBeUndefined();

    started = await main(productionConfig);
    const port = started.host.port();
    expect(port).toBeGreaterThan(0);

    const root = await wireRequest(port, "/", { method: "GET" });
    const expectedRefusal = ANONYMOUS_SURFACE_TABLE.find(
      (row) => row.id === "initial-html-without-asset-subject",
    )?.expected;
    expect(expectedRefusal).toBeDefined();
    expect(root).toEqual(expectedRefusal);
    expect(root.headerNames).toEqual(ENABLEMENT_BODY_HEADER_NAMES);
    expect(root.headerValues).toEqual(ENABLEMENT_BODY_HEADER_VALUES);

    const routeExistenceSet = [
      {
        kind: "no-operation-subject",
        path: "/_server",
        body: "[]",
      },
      { kind: "unknown-former-push", path: "/push" },
      { kind: "operator-pin-policy", path: "/platform/pin-policy" },
      { kind: "mount-storage", path: "/storage" },
      { kind: "non-exposed-route-spelling", path: "/admin/rebuild" },
      { kind: "unknown-route", path: "/no-such-route-xyz" },
    ] as const;
    const responses = [
      root,
      ...(await Promise.all(
        routeExistenceSet.map((row) =>
          wireRequest(port, row.path, {
            body: "body" in row ? row.body : "{}",
          }),
        ),
      )),
    ];
    // Native protocol headers follow the requested endpoint spelling, including
    // requests with no operation subject. They carry no route-existence fact.
    const native = responses[1]!;
    expect(native.headerValues.filter(([name]) => name.startsWith("x-server-function-"))).toEqual([
      ["x-server-function-error", "true"],
      ["x-server-function-format", "8"],
    ]);
    const withoutProtocolHeaders = (response: WireResponse): WireResponse => ({
      ...response,
      headerNames: response.headerNames.filter((name) => !name.startsWith("x-server-function-")),
      headerValues: response.headerValues.filter(
        ([name]) => !name.startsWith("x-server-function-"),
      ),
    });
    expect(
      new Set(responses.map((response) => JSON.stringify(withoutProtocolHeaders(response)))),
      "application refusal and non-protocol headers stay uniform",
    ).toEqual(new Set([JSON.stringify(root)]));

    const bareHealth = await wireRequest(port, "/health", { method: "GET" });
    expect(bareHealth).toMatchObject(
      READINESS_UNDER_PROFILE_TABLE.find((row) => row.id === "profile-present-bearer-absent")!.wire,
    );
    const bearerHealth = await wireRequest(port, "/health", {
      method: "GET",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(bearerHealth).toMatchObject(
      READINESS_UNDER_PROFILE_TABLE.find((row) => row.id === "profile-present-bearer-valid")!.wire,
    );

    expect(disabledAnonymousSurfaceScanner).toHaveBeenCalled();
  }, 30_000);
});
