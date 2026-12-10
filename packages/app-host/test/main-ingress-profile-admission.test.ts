import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HostConfig } from "../src/host.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";

const resources = vi.hoisted(() => ({
  pools: 0,
  hosts: 0,
  listeners: 0,
}));

vi.mock("pg", () => ({
  Pool: class {
    constructor() {
      resources.pools += 1;
    }

    async query(): Promise<{ rows: never[] }> {
      return { rows: [] };
    }

    async end(): Promise<void> {}
  },
}));

vi.mock("../src/host.js", () => ({
  ServerHost: class {
    constructor() {
      resources.hosts += 1;
    }

    async listen(): Promise<void> {
      resources.listeners += 1;
    }

    async close(): Promise<void> {}
  },
}));

import { admitProductionHostConfig, main } from "../src/main.js";

const BASE_CONFIG: HostConfig = {
  tenantId: "main-ingress-profile-admission",
  artifactRoot: "/not-used-by-main-ingress-profile-admission",
  port: 18_474,
  pg: {
    host: "127.0.0.1",
    port: 5_432,
    user: "test",
    password: "test",
    database: "test",
  },
  authToken: "unit-test-fake-bearer",
  budgets: {
    allocPerRequest: 0,
    residueDeadlineMs: 2_000,
  },
};

const INVOCATION_WITHOUT_PROFILE: HostConfig = {
  ...BASE_CONFIG,
  operationInvocation: {
    invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
    owns() {
      return true;
    },
    async invoke() {
      return {
        ok: true,
        value: {
          invocationId: "invocation:main-admission",
          outcome: {
            kind: "succeeded",
            encodedResult: "null",
            result: null,
          },
        },
      };
    },
  },
};

const INVOCATION_WITH_NULL_PROFILE = {
  ...INVOCATION_WITHOUT_PROFILE,
  anonymousPerimeter: null,
} as unknown as HostConfig;

const NULL_INVOCATION_WITHOUT_PROFILE = {
  ...BASE_CONFIG,
  operationInvocation: null,
} as unknown as HostConfig;

const QUERY_REFRESH_WITHOUT_PROFILE: HostConfig = {
  ...BASE_CONFIG,
  queryRefresh: {
    lookup() {
      return undefined;
    },
    async scanBinding() {
      return undefined;
    },
  },
};

const EXPECTED_REFUSAL = {
  code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
  fault: "system",
  repair: {
    id: "report-system-fault",
    params: {
      phase: "route-separation",
      reason: "ingress-without-profile",
    },
  },
} as const;

const EXPECTED_QUERY_REFUSAL = {
  code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
  fault: "system",
  repair: {
    id: "report-system-fault",
    params: {
      phase: "route-separation",
      reason: "query-refresh-without-profile",
    },
  },
} as const;

const EXPECTED_PRECONFIGURED_QUERY_REFUSAL = {
  code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
  fault: "system",
  repair: {
    id: "report-system-fault",
    params: {
      phase: "route-separation",
      reason: "query-refresh-preconfigured",
    },
  },
} as const;

describe("production operation-invocation admission", () => {
  beforeEach(() => {
    resources.pools = 0;
    resources.hosts = 0;
    resources.listeners = 0;
  });

  it("refuses native invocation without a profile by code and repair reason", () => {
    expect(() => admitProductionHostConfig(INVOCATION_WITHOUT_PROFILE)).toThrowError(
      expect.objectContaining(EXPECTED_REFUSAL),
    );
  });

  it("refuses native invocation with a null profile by code and repair reason", () => {
    expect(() => admitProductionHostConfig(INVOCATION_WITH_NULL_PROFILE)).toThrowError(
      expect.objectContaining(EXPECTED_REFUSAL),
    );
  });

  it("refuses a query refresh without a profile by its sibling reason", () => {
    expect(() => admitProductionHostConfig(QUERY_REFRESH_WITHOUT_PROFILE)).toThrowError(
      expect.objectContaining(EXPECTED_QUERY_REFUSAL),
    );
  });

  it("refuses a caller-supplied production query refresh even with a profile", () => {
    const checked = validateAnonymousPerimeterConfig(
      {
        localAppId: "local-app:main-ingress-profile-admission",
        advertisedBaseUrl: "http://127.0.0.1:18474/",
        bindAddress: "127.0.0.1",
        origin: "http://127.0.0.1:18474",
        cors: "none",
        zeroVehicle: "none",
      },
      { tenantId: "main-ingress-profile-admission" },
    );
    if ("refusal" in checked) throw new Error(checked.refusal.message);

    expect(() =>
      admitProductionHostConfig({
        ...QUERY_REFRESH_WITHOUT_PROFILE,
        anonymousPerimeter: checked.ok,
      }),
    ).toThrowError(expect.objectContaining(EXPECTED_PRECONFIGURED_QUERY_REFUSAL));
  });

  it("fires when an admitted invocation-plus-profile config is mutated to remove the profile", () => {
    const checked = validateAnonymousPerimeterConfig(
      {
        localAppId: "local-app:main-ingress-profile-admission",
        advertisedBaseUrl: "http://127.0.0.1:18474/",
        bindAddress: "127.0.0.1",
        origin: "http://127.0.0.1:18474",
        cors: "none",
        zeroVehicle: "none",
      },
      { tenantId: "main-ingress-profile-admission" },
    );
    if ("refusal" in checked) {
      throw new Error(checked.refusal.message);
    }
    const admitted: HostConfig = {
      ...INVOCATION_WITHOUT_PROFILE,
      anonymousPerimeter: checked.ok,
    };
    const mutated = {
      ...admitted,
      anonymousPerimeter: undefined,
    };

    expect(() => admitProductionHostConfig(mutated)).toThrowError(
      expect.objectContaining(EXPECTED_REFUSAL),
    );
  });

  it("preserves the admitted config identity without dropping fields", () => {
    expect(admitProductionHostConfig(BASE_CONFIG)).toBe(BASE_CONFIG);
  });

  it("treats a null operation invocation service as absent", () => {
    expect(admitProductionHostConfig(NULL_INVOCATION_WITHOUT_PROFILE)).toBe(
      NULL_INVOCATION_WITHOUT_PROFILE,
    );
  });

  it("main refuses the same shape before acquiring a pool, host, or listener", async () => {
    await expect(main(INVOCATION_WITHOUT_PROFILE)).rejects.toMatchObject(EXPECTED_REFUSAL);
    expect(resources).toEqual({ pools: 0, hosts: 0, listeners: 0 });
  });

  it("main refuses a null profile before acquiring a pool, host, or listener", async () => {
    await expect(main(INVOCATION_WITH_NULL_PROFILE)).rejects.toMatchObject(EXPECTED_REFUSAL);
    expect(resources).toEqual({ pools: 0, hosts: 0, listeners: 0 });
  });
});
