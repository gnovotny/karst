import { testApplicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import { createConnection, createServer, type AddressInfo } from "node:net";

import { describe, expect, it } from "vitest";

import { ServerHost, type HostConfig } from "../src/host.js";
import {
  ANONYMOUS_REFUSAL_ENVELOPE,
  type AnonymousPerimeterProfile,
  type AnonymousPerimeterRecord,
  type AnonymousPerimeterRefusalRecord,
} from "../src/local-anonymous-perimeter.js";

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

async function observesListener(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const finish = (listening: boolean): void => {
      socket.destroy();
      resolve(listening);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.setTimeout(1_000, () => finish(false));
  });
}

describe("anonymous perimeter boot gate", () => {
  it("refuses a rejected profile before opening the HTTP listener", async () => {
    const port = await unusedLoopbackPort();
    const rejected = {
      localAppId: "local-app:anonymous-perimeter-boot-test",
      bindAddress: "0.0.0.0",
      advertisedBaseUrl: `http://127.0.0.1:${port}`,
      origin: `http://127.0.0.1:${port}`,
      cors: { kind: "none" },
      zeroVehicle: "none",
    } as unknown as AnonymousPerimeterProfile;
    const cfg: HostConfig = {
      tenantId: "anonymous-perimeter-boot-test",
      artifactRoot: "/not-used-before-listen",
      port,
      pg: {
        host: "127.0.0.1",
        port: 5432,
        user: "test",
        password: "test",
        database: "test",
      },
      authToken: "test-operator-bearer",
      budgets: {
        allocPerRequest: 0,
        residueDeadlineMs: 2_000,
      },
      applicationDatabasePort: testApplicationDatabasePortForClient({
        query: async () => ({ rows: [] }),
      }),
      anonymousPerimeter: rejected,
    };

    let host: ServerHost | undefined;
    let caught: unknown;
    try {
      host = new ServerHost(cfg);
      await host.listen();
    } catch (error) {
      caught = error;
    }

    const listening = await observesListener(port);
    await host?.close();

    expect(caught).toMatchObject({
      code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK",
      fault: "system",
      repair: {
        id: "use-loopback-profile",
        params: { field: "bindAddress", actual: "0.0.0.0" },
      },
    });
    expect(listening).toBe(false);
  });

  it("converts a throwing profile getter to KST_LOCAL_PERIMETER_NOT_LOOPBACK in the constructor", () => {
    const throwingCors = new Proxy(
      {},
      {
        get(_target, property) {
          if (property === "kind") throw new Error("proxy-cors");
          return undefined;
        },
      },
    );
    const rejected = {
      localAppId: "local-app:anonymous-perimeter-proxy-boot-test",
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: "http://127.0.0.1:8393",
      advertisedOrigin: "http://127.0.0.1:8393",
      cors: throwingCors,
      zeroVehicle: "none",
    } as unknown as AnonymousPerimeterProfile;

    expect(
      () =>
        new ServerHost({
          tenantId: "anonymous-perimeter-proxy-boot-test",
          artifactRoot: "/not-used-before-listen",
          port: 8393,
          pg: {
            host: "127.0.0.1",
            port: 5432,
            user: "test",
            password: "test",
            database: "test",
          },
          authToken: "test-operator-bearer",
          budgets: {
            allocPerRequest: 0,
            residueDeadlineMs: 2_000,
          },
          applicationDatabasePort: testApplicationDatabasePortForClient({
            query: async () => ({ rows: [] }),
          }),
          anonymousPerimeter: rejected,
        }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK",
        fault: "system",
        repair: {
          id: "use-loopback-profile",
          params: { field: "cors", actual: "[unreadable]" },
        },
      }),
    );
  });

  it("accepts, stores a revalidated copy, and gives health a profile-scoped dual contract", async () => {
    const port = await unusedLoopbackPort();
    const origin = `http://127.0.0.1:${port}`;
    const input = {
      localAppId: "local-app:anonymous-perimeter-happy-boot-test",
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      advertisedOrigin: origin,
      cors: "none",
      zeroVehicle: "none",
    } as unknown as AnonymousPerimeterProfile;
    const records: AnonymousPerimeterRecord[] = [];
    const cfg: HostConfig = {
      tenantId: "anonymous-perimeter-happy-boot-test",
      artifactRoot: "/not-used-by-health",
      port,
      pg: {
        host: "127.0.0.1",
        port: 5432,
        user: "test",
        password: "test",
        database: "test",
      },
      authToken: "test-operator-bearer",
      budgets: {
        allocPerRequest: 0,
        residueDeadlineMs: 2_000,
      },
      applicationDatabasePort: testApplicationDatabasePortForClient({
        query: async () => ({ rows: [] }),
      }),
      anonymousPerimeter: input,
      pinPolicyEnabled: true,
      anonymousPerimeterRecordSink: (record) => {
        records.push(record);
      },
    };

    const host = new ServerHost(cfg);
    (input as { advertisedOrigin: string }).advertisedOrigin = "http://127.0.0.2:8393";
    try {
      await host.listen();

      const anonymousHealth = await fetch(`${origin}/health`);
      expect({
        status: anonymousHealth.status,
        body: await anonymousHealth.text(),
      }).toEqual({
        status: 200,
        body: '{"ok":true}',
      });

      const invalidHealth = await fetch(`${origin}/health`, {
        headers: { authorization: "Bearer wrong-operator-bearer" },
      });
      expect({
        status: invalidHealth.status,
        body: await invalidHealth.text(),
      }).toEqual({
        status: 200,
        body: '{"ok":true}',
      });

      const detailedHealth = await fetch(`${origin}/health`, {
        headers: {
          authorization: `Bearer ${cfg.authToken}`,
        },
      });
      expect(detailedHealth.status).toBe(200);
      expect(await detailedHealth.json()).toEqual({
        ok: true,
        tenantId: cfg.tenantId,
        serving: null,
      });

      const operator = await fetch(`${origin}/platform/pin-policy`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(operator.status).toBe(403);
      expect(await operator.json()).toEqual(ANONYMOUS_REFUSAL_ENVELOPE);
      expect(
        (records.at(-1) as AnonymousPerimeterRefusalRecord | undefined)?.cause.repair.params.reason,
      ).toBe("operator-route");
    } finally {
      await host.close();
    }

    const baselinePort = await unusedLoopbackPort();
    const baseline = new ServerHost({
      ...cfg,
      port: baselinePort,
      anonymousPerimeter: undefined,
      anonymousPerimeterRecordSink: undefined,
    });
    try {
      await baseline.listen();
      const health = await fetch(`http://127.0.0.1:${baselinePort}/health`);
      expect({
        status: health.status,
        body: await health.text(),
      }).toEqual({
        status: 200,
        body: '{"ok":true,"tenantId":"anonymous-perimeter-happy-boot-test","serving":null}',
      });
    } finally {
      await baseline.close();
    }
  });
});
