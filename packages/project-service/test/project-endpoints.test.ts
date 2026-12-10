import { once } from "node:events";
import { createServer } from "node:net";
import type { HttpEndpoints } from "@karst/os";
import { nodeHttpEndpoints } from "@karst/os/node";
import { afterEach, describe, expect, it } from "vitest";
import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import {
  PROJECT_APPLICATION_PORT_MAX,
  PROJECT_APPLICATION_PORT_MIN,
  PROJECT_BROWSER_DEFAULT_PORT,
  createProjectApplicationEndpointPlan,
  type OpenProjectEndpointsInput,
  type RunningProjectEndpoints,
} from "../src/index.js";
import {
  openProjectEndpointsWithBinder,
  loopbackPortAnswers,
  requireAvailableLoopbackPort,
  type ProjectEndpointBinder,
  type ProjectLoopbackEndpoint,
} from "../src/project-endpoints.js";

const handles: RunningProjectEndpoints[] = [];

afterEach(async () => {
  await Promise.allSettled(handles.splice(0).map((handle) => handle.close()));
});

type TestOpenProjectEndpointsInput = OpenProjectEndpointsInput & {
  readonly bind: ProjectEndpointBinder;
};

function openTestProjectEndpoints(
  input: TestOpenProjectEndpointsInput,
): Promise<RunningProjectEndpoints> {
  const { bind, ...browserInput } = input;
  return openProjectEndpointsWithBinder(browserInput, bind);
}

async function openTracked(input: TestOpenProjectEndpointsInput): Promise<RunningProjectEndpoints> {
  const handle = await openTestProjectEndpoints(input);
  handles.push(handle);
  return handle;
}

function recordingBinder(inner: ProjectEndpointBinder): ProjectEndpointBinder & {
  readonly attempts: readonly ProjectLoopbackEndpoint[];
} {
  const attempts: ProjectLoopbackEndpoint[] = [];
  return {
    get attempts() {
      return attempts;
    },
    async listen(endpoint) {
      attempts.push(Object.freeze({ ...endpoint }));
      return inner.listen(endpoint);
    },
  };
}

function createMemoryProjectEndpointBinder(): ProjectEndpointBinder {
  const occupied = new Set<number>();
  return {
    async listen(endpoint) {
      if (occupied.has(endpoint.port)) {
        throw Object.assign(new Error("exact loopback endpoint is already bound"), {
          code: "EADDRINUSE",
        });
      }
      occupied.add(endpoint.port);
      let closed = false;
      return {
        endpoint: Object.freeze({ ...endpoint }),
        async close() {
          if (closed) return;
          closed = true;
          occupied.delete(endpoint.port);
        },
      };
    },
  };
}

describe("project endpoints", () => {
  it("binds the documented default browser port and exact loopback URL", async () => {
    const handle = await openTracked({ bind: createMemoryProjectEndpointBinder() });

    expect(PROJECT_BROWSER_DEFAULT_PORT).toBe(3000);
    expect(handle.host).toBe("127.0.0.1");
    expect(handle.port).toBe(3000);
    expect(handle.browserUrl).toBe("http://127.0.0.1:3000/");
    expect(Object.keys(handle).sort()).toEqual(["browserUrl", "close", "host", "port"]);
  });

  it("uses the canonical project root to select the application range offset", () => {
    const alpha = createProjectApplicationEndpointPlan({ canonicalProjectRoot: "/projects/alpha" });
    const beta = createProjectApplicationEndpointPlan({ canonicalProjectRoot: "/projects/beta" });

    expect([alpha.portForGeneration(1), alpha.portForGeneration(2)]).not.toEqual([
      beta.portForGeneration(1),
      beta.portForGeneration(2),
    ]);
  });

  it("keeps every planned application port in the private range", () => {
    for (const root of ["/projects/alpha", "/projects/beta", "/other/root"]) {
      const plan = createProjectApplicationEndpointPlan({ canonicalProjectRoot: root });
      for (const generation of [1, 2, 3, 4, Number.MAX_SAFE_INTEGER]) {
        expect(plan.portForGeneration(generation)).toBeGreaterThanOrEqual(
          PROJECT_APPLICATION_PORT_MIN,
        );
        expect(plan.portForGeneration(generation)).toBeLessThanOrEqual(
          PROJECT_APPLICATION_PORT_MAX,
        );
      }
    }
  });

  it("is injective across the available range and wraps deterministically afterward", () => {
    const privateRangeSize = PROJECT_APPLICATION_PORT_MAX - PROJECT_APPLICATION_PORT_MIN + 1;
    const defaultPlan = createProjectApplicationEndpointPlan({
      canonicalProjectRoot: "/projects/full-range",
    });
    const defaultPorts = Array.from({ length: privateRangeSize }, (_, index) =>
      defaultPlan.portForGeneration(index + 1),
    );
    expect(new Set(defaultPorts).size).toBe(privateRangeSize);
    expect(defaultPlan.portForGeneration(privateRangeSize + 1)).toBe(defaultPorts[0]);

    const excludedBrowserPort = defaultPorts[123] as number;
    const excludedPlan = createProjectApplicationEndpointPlan({
      canonicalProjectRoot: "/projects/full-range",
      browserPort: excludedBrowserPort,
    });
    const availableCount = privateRangeSize - 1;
    const excludedPorts = Array.from({ length: availableCount }, (_, index) =>
      excludedPlan.portForGeneration(index + 1),
    );
    expect(new Set(excludedPorts).size).toBe(availableCount);
    expect(excludedPorts).not.toContain(excludedBrowserPort);
    expect(excludedPlan.portForGeneration(availableCount + 1)).toBe(excludedPorts[0]);
  });

  it("wraps huge safe generations deterministically", () => {
    const first = createProjectApplicationEndpointPlan({ canonicalProjectRoot: "/projects/huge" });
    const second = createProjectApplicationEndpointPlan({ canonicalProjectRoot: "/projects/huge" });

    const port = first.portForGeneration(Number.MAX_SAFE_INTEGER);
    expect(port).toBeGreaterThanOrEqual(PROJECT_APPLICATION_PORT_MIN);
    expect(port).toBeLessThanOrEqual(PROJECT_APPLICATION_PORT_MAX);
    expect(second.portForGeneration(Number.MAX_SAFE_INTEGER)).toBe(port);
  });

  it("does not hunt or adopt another endpoint when a wrapped port collides", async () => {
    const privateRangeSize = PROJECT_APPLICATION_PORT_MAX - PROJECT_APPLICATION_PORT_MIN + 1;
    const plan = createProjectApplicationEndpointPlan({
      canonicalProjectRoot: "/projects/wrapped-collision",
    });
    const firstPort = plan.portForGeneration(1);
    const wrappedPort = plan.portForGeneration(privateRangeSize + 1);
    const bind = recordingBinder(createMemoryProjectEndpointBinder());
    await openTracked({ port: firstPort, bind });

    await expect(openTestProjectEndpoints({ port: wrappedPort, bind })).rejects.toMatchObject({
      code: "KST_BROWSER_PORT_UNAVAILABLE",
      repair: {
        params: {
          reason: "address-in-use",
          port: { kind: "requested", value: firstPort },
        },
      },
    });
    expect(wrappedPort).toBe(firstPort);
    expect(bind.attempts).toEqual([
      { host: "127.0.0.1", port: firstPort },
      { host: "127.0.0.1", port: firstPort },
    ]);
  });

  it("refuses invalid application generations", () => {
    const plan = createProjectApplicationEndpointPlan({ canonicalProjectRoot: "/projects/alpha" });

    for (const generation of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() => plan.portForGeneration(generation)).toThrow("positive safe integer");
    }
  });

  it("memoizes an in-flight close for concurrent callers", async () => {
    let closeCalls = 0;
    let finishClose!: () => void;
    const closeGate = new Promise<void>((resolve) => {
      finishClose = resolve;
    });
    const bind: ProjectEndpointBinder = {
      async listen(endpoint) {
        return {
          endpoint,
          close() {
            closeCalls += 1;
            return closeGate;
          },
        };
      },
    };
    const handle = await openTracked({ port: 4000, bind });

    const first = handle.close();
    const second = handle.close();
    expect(second).toBe(first);
    expect(closeCalls).toBe(1);
    finishClose();
    await Promise.all([first, second]);
    await handle.close();
    expect(closeCalls).toBe(1);
  });

  it("permits retry after a close failure", async () => {
    let closeCalls = 0;
    const bind: ProjectEndpointBinder = {
      async listen(endpoint) {
        return {
          endpoint,
          async close() {
            closeCalls += 1;
            if (closeCalls === 1) throw new Error("injected cleanup failure");
          },
        };
      },
    };
    const handle = await openTracked({ port: 4000, bind });

    await expect(handle.close()).rejects.toMatchObject({
      code: "KST_BROWSER_ENDPOINT_HOST_FAILED",
      repair: { params: { reason: "cleanup-failed" } },
    });
    await expect(handle.close()).resolves.toBeUndefined();
    expect(closeCalls).toBe(2);
  });

  it("refuses an invalid port range without listening", async () => {
    const bind = recordingBinder(createMemoryProjectEndpointBinder());

    const cases = [
      { port: 0, classification: "zero" },
      { port: -1, classification: "below-range" },
      { port: 65_536, classification: "above-range" },
      { port: 1.5, classification: "non-integer" },
      { port: Number.NaN, classification: "non-finite" },
      { port: Number.POSITIVE_INFINITY, classification: "non-finite" },
    ] as const;
    for (const { port, classification } of cases) {
      const failure = await openTestProjectEndpoints({ port, bind }).then(
        (handle) => {
          handles.push(handle);
          throw new Error(`expected invalid-port refusal for ${String(port)}`);
        },
        (error: unknown) => error,
      );
      expect(isProjectDiagnosticError(failure)).toBe(true);
      expect(failure).toMatchObject({
        code: "KST_BROWSER_PORT_UNAVAILABLE",
        fault: "user",
        repair: {
          id: "resolve-project-browser-endpoint",
          params: {
            host: "127.0.0.1",
            port: { kind: "invalid", classification },
            reason: "invalid-port",
          },
        },
      });
      const encoded = JSON.stringify((failure as { repair: unknown }).repair);
      expect(encoded).not.toContain('"port":null');
      expect(JSON.parse(encoded)).toEqual((failure as { repair: unknown }).repair);
    }
    expect(bind.attempts).toEqual([]);
  });

  it("reports endpoint-mismatch cleanup failure with bounded evidence", async () => {
    let closeCalls = 0;
    const bind: ProjectEndpointBinder = {
      async listen(endpoint) {
        return {
          endpoint: { ...endpoint, port: endpoint.port + 1 },
          async close() {
            closeCalls += 1;
            throw new Error("x".repeat(2_000));
          },
        };
      },
    };

    const failure = await openTestProjectEndpoints({ port: 4000, bind }).catch(
      (error: unknown) => error,
    );

    expect(failure).toMatchObject({
      code: "KST_BROWSER_ENDPOINT_HOST_FAILED",
      repair: { params: { component: "project-endpoint", reason: "cleanup-failed" } },
    });
    expect((failure as Error).message.length).toBeLessThan(600);
    expect(closeCalls).toBe(1);
  });

  it("classifies unexpected bind failure as a system fault", async () => {
    const bind: ProjectEndpointBinder = {
      listen: async () => {
        throw new Error("injected bind collapse");
      },
    };

    const failure = await openTestProjectEndpoints({ port: 4000, bind }).then(
      (handle) => {
        handles.push(handle);
        throw new Error("expected system bind failure");
      },
      (error: unknown) => error,
    );

    expect(isProjectDiagnosticError(failure)).toBe(true);
    expect(failure).toMatchObject({
      code: "KST_BROWSER_ENDPOINT_HOST_FAILED",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: { component: "project-endpoint", reason: "bind-failed" },
      },
    });
  });
});

describe("loopback port probes", () => {
  /** Binds as macOS does with `SO_REUSEADDR` (Node sets it): only an exact host:port conflicts. */
  function bsdEndpoints(): HttpEndpoints & { readonly events: string[] } {
    const bound = new Set<string>();
    const events: string[] = [];
    return {
      events,
      fetch,
      async serve({ host = "0.0.0.0", port }) {
        const key = `${host}:${port}`;
        events.push(`serve ${key}`);
        if (bound.has(key))
          throw Object.assign(new Error(`listen EADDRINUSE: ${key}`), { code: "EADDRINUSE" });
        bound.add(key);
        return {
          host,
          port,
          async close() {
            events.push(`close ${key}`);
            bound.delete(key);
          },
        };
      },
    };
  }

  async function listening(host: string): Promise<{ port: number; close(): Promise<void> }> {
    const listener = createServer((socket) => socket.destroy());
    listener.listen({ host, port: 0 });
    await once(listener, "listening");
    return {
      port: (listener.address() as { readonly port: number }).port,
      close: async () => {
        listener.close();
        await once(listener, "close");
      },
    };
  }

  it("on macOS refuses a port whose loopback connect another listener answers, listening only on loopback", async () => {
    // macOS binds 127.0.0.1 beside a same-user wildcard listener; the connect reaches that listener.
    const endpoints = bsdEndpoints();
    const asked: number[] = [];
    await expect(
      requireAvailableLoopbackPort(endpoints, 51_000, "darwin", async (port) => {
        asked.push(port);
        return true;
      }),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
    // The connect follows the released bind, which would otherwise answer it.
    expect(endpoints.events).toEqual(["serve 127.0.0.1:51000", "close 127.0.0.1:51000"]);
    expect(asked).toEqual([51_000]);
    await requireAvailableLoopbackPort(endpoints, 51_000, "darwin", async () => false);
  });

  it("on Linux binds loopback only and never connects: that bind already refuses a wildcard listener", async () => {
    const endpoints = bsdEndpoints();
    await requireAvailableLoopbackPort(endpoints, 51_000, "linux", async () => {
      throw new Error("Linux does not probe");
    });
    expect(endpoints.events).toEqual(["serve 127.0.0.1:51000", "close 127.0.0.1:51000"]);
    const wildcard = await listening("0.0.0.0");
    try {
      await expect(
        requireAvailableLoopbackPort(nodeHttpEndpoints, wildcard.port, "linux"),
      ).rejects.toMatchObject({ code: "EADDRINUSE" });
    } finally {
      await wildcard.close();
    }
  });

  it("the connect probe answers for an exact, a wildcard and a dual-stack listener, and not for a free port", async () => {
    for (const host of ["127.0.0.1", "0.0.0.0", "::"]) {
      const listener = await listening(host);
      try {
        expect(await loopbackPortAnswers(listener.port), host).toBe(true);
      } finally {
        await listener.close();
      }
      expect(await loopbackPortAnswers(listener.port), `${host} closed`).toBe(false);
    }
  });

  it("on macOS the real probes leave a free port free", async () => {
    const released = await listening("127.0.0.1");
    await released.close();
    await requireAvailableLoopbackPort(nodeHttpEndpoints, released.port, "darwin");
    const again = await nodeHttpEndpoints.serve({ port: released.port }, async () =>
      Response.error(),
    );
    await again.close();
  });
});
