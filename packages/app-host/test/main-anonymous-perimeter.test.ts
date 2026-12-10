import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import type { HostConfig } from "../src/host.js";
import { PgAnonymousPerimeterRecordStore } from "../src/anonymous-perimeter-record-store.js";
import { configFromEnv } from "../src/main.js";

const ENV = {
  DATABASE_URL: "postgres://test:test@127.0.0.1:5432/test",
  TENANT_ID: "anonymous-enablement-table",
  SERVER_HOST_AUTH_TOKEN: "operator-bearer",
  RPC_SHELL_ENABLED: "0",
} satisfies NodeJS.ProcessEnv;

const ENABLED_ENV = {
  ...ENV,
  ANONYMOUS_PERIMETER_ENABLED: "1",
  ANONYMOUS_LOCAL_APP_ID: "local-app:anonymous-enablement-table",
  ANONYMOUS_ADVERTISED_BASE_URL: "http://127.0.0.1:8393/",
  ANONYMOUS_BIND_ADDRESS: "127.0.0.1",
} satisfies NodeJS.ProcessEnv;

// The two stderr-envelope cases spawn the real server entry. The 120s child
// clock tolerates bounded external host load and still reaps a hung process;
// Vitest gets a small reporting margin to inspect that result.
const SERVER_MAIN_SUBPROCESS_LIVENESS_MS = 120_000;
const SERVER_MAIN_ASSERTION_TIMEOUT_MS = SERVER_MAIN_SUBPROCESS_LIVENESS_MS + 5_000;

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected function to throw");
}

function lastJsonStderrLine(stderr: string): unknown {
  for (const line of stderr.trim().split(/\r?\n/).reverse()) {
    try {
      return JSON.parse(line);
    } catch {
      // Node may emit terminal-environment warnings before the coded envelope.
    }
  }
  throw new Error(`stderr did not contain a JSON envelope: ${stderr}`);
}

async function closeAnonymousPool(cfg: HostConfig): Promise<void> {
  await (
    cfg as HostConfig & {
      anonymousPerimeterPool?: { end(): Promise<void> };
    }
  ).anonymousPerimeterPool?.end();
}

describe("configFromEnv — exact anonymous perimeter enablement", () => {
  it("keeps the profile-absent EnvHostConfig byte-identical", () => {
    const expected = {
      tenantId: "anonymous-enablement-table",
      artifactRoot: "/var/lib/karst/artifacts",
      port: 8080,
      pg: {
        host: "127.0.0.1",
        port: 5432,
        user: "test",
        password: "test",
        database: "test",
      },
      authToken: "operator-bearer",
      rpcShellEnabled: false,
      previewEnabled: false,
      pinPolicyEnabled: false,
      livePinWidth: 4,
      storageEnabled: false,
      budgets: {
        allocPerRequest: 4_000_000,
        residueDeadlineMs: 5_000,
      },
    };

    const absent = configFromEnv(ENV);
    const explicitlyOff = configFromEnv({
      ...ENV,
      ANONYMOUS_PERIMETER_ENABLED: "anything-other-than-1",
      ANONYMOUS_LOCAL_APP_ID: "ignored",
      ANONYMOUS_ADVERTISED_BASE_URL: "ignored",
      ANONYMOUS_BIND_ADDRESS: "ignored",
    });
    const absentBytes = Buffer.from(JSON.stringify(absent), "utf8");
    const explicitlyOffBytes = Buffer.from(JSON.stringify(explicitlyOff), "utf8");

    expect(absentBytes).toEqual(Buffer.from(JSON.stringify(expected), "utf8"));
    expect(explicitlyOffBytes).toEqual(absentBytes);
    expect(Object.keys(absent).sort()).toEqual(Object.keys(expected).sort());
    expect(Object.keys(explicitlyOff).sort()).toEqual(Object.keys(expected).sort());
    expect(Object.keys(absent).some((key) => key.startsWith("anonymousPerimeter"))).toBe(false);
    expect(Object.keys(explicitlyOff).some((key) => key.startsWith("anonymousPerimeter"))).toBe(
      false,
    );
  });

  it("composes the exact validated profile, durable sink, and diagnostic sink without native invocation service", async () => {
    const cfg = configFromEnv(ENABLED_ENV);
    try {
      expect(cfg.anonymousPerimeter).toMatchObject({
        localAppId: "local-app:anonymous-enablement-table",
        bindAddress: "127.0.0.1",
        advertisedBaseUrl: "http://127.0.0.1:8393/",
        advertisedOrigin: "http://127.0.0.1:8393",
        cors: "none",
        zeroVehicle: "none",
      });
      expect(cfg.anonymousPerimeterRecordSink).toBeTypeOf("function");
      expect(cfg.anonymousPerimeterDiagnosticSink).toBeTypeOf("function");
      expect(cfg.operationInvocation).toBeUndefined();
    } finally {
      await closeAnonymousPool(cfg);
    }
  });

  it.each([
    ["ANONYMOUS_LOCAL_APP_ID", "", "localAppId"],
    ["ANONYMOUS_ADVERTISED_BASE_URL", "not-an-absolute-url", "advertisedBaseUrl"],
    ["ANONYMOUS_ADVERTISED_BASE_URL", "http://127.0.0.2:8393/", "advertisedBaseUrlHost"],
    ["ANONYMOUS_BIND_ADDRESS", "127.0.0.1:", "bindAddress"],
  ] as const)(
    "refuses malformed %s with the exact KST_LOCAL_PERIMETER_NOT_LOOPBACK field token",
    (key, value, field) => {
      const error = thrownBy(() => configFromEnv({ ...ENABLED_ENV, [key]: value }));
      expect(error).toMatchObject({
        code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK",
        fault: "system",
        repair: {
          id: "use-loopback-profile",
          params: { field },
        },
      });
    },
  );

  it("passes localAppId through to the validator's tenant agreement gate", () => {
    const error = thrownBy(() =>
      configFromEnv({
        ...ENABLED_ENV,
        ANONYMOUS_LOCAL_APP_ID: "local-app:neighbor",
      }),
    );
    expect(error).toMatchObject({
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "isolation-predicate",
          reason: "local-app-tenant-mismatch",
        },
      },
    });
  });

  it("refuses preview and anonymous together with the named coded carrier", () => {
    const error = thrownBy(() =>
      configFromEnv({
        ...ENABLED_ENV,
        PREVIEW_ENABLED: "1",
      }),
    );
    expect(error).toMatchObject({
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "route-separation",
          reason: "preview-and-anonymous",
        },
      },
    });
  });

  // FORCE_COLOR plus NO_COLOR adds a Node warning line to stderr; the envelope is still the last
  // JSON line, so this one spawn covers the plain posture too.
  it(
    "writes a malformed enabled profile as a KST_LOCAL_PERIMETER_NOT_LOOPBACK stderr envelope with FORCE_COLOR and NO_COLOR both set",
    () => {
      const terminalEnv = { FORCE_COLOR: "1", NO_COLOR: "1" };
      const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
      const childEnv = { ...process.env };
      delete childEnv.FORCE_COLOR;
      delete childEnv.NO_COLOR;
      const result = spawnSync(
        process.execPath,
        ["--import", "tsx", join(packageRoot, "src/main.ts")],
        {
          cwd: packageRoot,
          encoding: "utf8",
          env: {
            ...childEnv,
            ...ENABLED_ENV,
            ...terminalEnv,
            ANONYMOUS_BIND_ADDRESS: "127.0.0.1:",
          },
          timeout: SERVER_MAIN_SUBPROCESS_LIVENESS_MS,
          killSignal: "SIGKILL",
        },
      );
      expect(result.status).toBe(1);
      expect(lastJsonStderrLine(result.stderr)).toMatchObject({
        code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK",
        fault: "system",
        repair: {
          id: "use-loopback-profile",
          params: { field: "bindAddress" },
        },
      });
    },
    SERVER_MAIN_ASSERTION_TIMEOUT_MS,
  );
});

describe("PgAnonymousPerimeterRecordStore", () => {
  it("projects an absent version as SQL NULL without forging RequestRecord fields", async () => {
    const query = vi.fn(async (_text: string, _values?: readonly unknown[]) => ({ rows: [] }));
    const store = new PgAnonymousPerimeterRecordStore({ query });
    const cause = {
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "route-separation",
          reason: "pre-ready",
        },
      },
    } as const;

    await store.append({
      requestId: "req-no-served-frame",
      tenantId: "anonymous-enablement-table",
      route: "",
      cause,
    });

    expect(query).toHaveBeenCalledOnce();
    const [sql, values] = query.mock.calls[0]!;
    expect(sql).toContain("karst.anonymous_perimeter_records");
    expect(values).toEqual([
      "req-no-served-frame",
      "anonymous-enablement-table",
      "",
      null,
      JSON.stringify(cause),
      null,
    ]);
    expect(sql).not.toContain("meters");
    expect(sql).not.toContain("outcome");
    expect(sql).not.toContain("argsHash");
  });
});
