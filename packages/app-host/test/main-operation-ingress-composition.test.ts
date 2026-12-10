import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { HostConfig } from "../src/host.js";
import type { ProductionHostConfig } from "../src/main.js";
import type { OperationInvocationResponse } from "../src/operation-ingress.js";
import type {
  RuntimeInvocationAuthority,
  ServerOperationRuntimeResult,
} from "../src/server-operation-runtime.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { verifyProductionHostBootEnvelope } from "../src/production-host-boot.js";
import {
  signedProductionHostBootEnvelope,
  TEST_PRODUCTION_HOST_VERIFICATION_KEY,
} from "./production-host-boot-fixture.js";

function activationInput(
  versionId: string,
  shapes: readonly { entity: string; ordinal: number; contentId: string }[] = [],
) {
  return Object.freeze({
    tenantId: "main-operation-ingress-composition",
    moduleId: versionId,
    acceptedSelector: Object.freeze({
      head: Object.freeze({
        sessionId: "session-1",
        walEpoch: "epoch-1",
        seq: 1,
        projectId: "npr2_b3:00000000000000000000000000000001",
      }),
      acceptedRevisionId: "apr2_b3:00000000000000000000000000000001" as const,
      acceptedRecordId: "aprr3_b3:00000000000000000000000000000001" as const,
    }),
    shapes: Object.freeze(shapes),
  });
}

function activationProof(input: ReturnType<typeof activationInput>) {
  return verifyProductionHostBootEnvelope(
    signedProductionHostBootEnvelope(input),
    TEST_PRODUCTION_HOST_VERIFICATION_KEY,
  );
}

const observations = vi.hoisted(() => ({
  hostConfig: undefined as HostConfig | undefined,
  hostServing: Object.freeze({
    pin() {
      throw new Error("composition test does not pin");
    },
    onRetire() {},
  }),
  session: Object.freeze({
    sessionId: "session:production-composition",
    incarnation: 4,
  }),
  runtimeOptions: undefined as Record<string, unknown> | undefined,
  invocationOptions: undefined as Record<string, unknown> | undefined,
  runtimeInvokeArgs: [] as unknown[][],
  invocationInvocations: 0,
  listened: 0,
  closed: 0,
  pools: 0,
  poolConnects: 0,
  poolEnds: 0,
  constructorFails: false,
  active: null as string | null,
  openQueryDuringListen: false,
  shapeStarts: [] as unknown[][],
  shapeStartFails: false,
  hostActivations: [] as unknown[],
  artifactEntities: [] as readonly unknown[],
  publication: Object.freeze({
    revision: 4,
    publicationRef: `pp1_b3:${"a".repeat(32)}`,
    publicationDigest: `b3:${"b".repeat(32)}`,
    artifactDigest: `b3:${"c".repeat(32)}`,
    releaseImageId: `b3:${"d".repeat(32)}`,
  }),
}));

vi.mock("pg", () => ({
  Pool: class {
    constructor() {
      observations.pools += 1;
    }

    async query(): Promise<{ rows: never[] }> {
      return { rows: [] };
    }

    async connect() {
      observations.poolConnects += 1;
      return {
        async query(): Promise<{ rows: never[] }> {
          return { rows: [] };
        },
        release() {},
        on() {},
        removeListener() {},
      };
    }

    async end(): Promise<void> {
      observations.poolEnds += 1;
    }
  },
}));

vi.mock("../src/artifact-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/artifact-store.js")>();
  return {
    ...actual,
    FsArtifactStore: class {
      readonly #root: string;

      constructor(root: string) {
        this.#root = root;
      }

      async getActive(tenantId: string): Promise<string | null> {
        if (observations.active !== null) {
          const versionRoot = join(this.#root, tenantId, observations.active);
          mkdirSync(versionRoot, { recursive: true });
          writeFileSync(
            join(versionRoot, "publication.json"),
            `${JSON.stringify({ ...observations.publication, versionId: observations.active })}\n`,
          );
          writeFileSync(
            join(versionRoot, actual.IMAGE_POINTER_KEY),
            observations.publication.releaseImageId,
          );
        }
        return observations.active;
      }

      async getImage(
        tenantId: string,
        v: string,
      ): Promise<{
        artifact: { tenantId: string; v: string; entities?: readonly unknown[] };
        releaseImageId: string;
      }> {
        return {
          artifact: { tenantId, v, entities: observations.artifactEntities as never },
          releaseImageId: observations.publication.releaseImageId,
        };
      }
    },
  };
});

vi.mock("../src/shape-activation.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/shape-activation.js")>();
  return {
    ...actual,
    preflightProductionProjectShapeActivation: async () => undefined,
    runProductionProjectShapeLifecycle: async (...args: unknown[]) => {
      observations.shapeStarts.push(args);
      if (observations.shapeStartFails) {
        throw Object.assign(
          new Error("KST_DATABASE_EXECUTION_FAILED: production shape activation failed"),
          {
            code: "KST_DATABASE_EXECUTION_FAILED",
          },
        );
      }
      return undefined;
    },
  };
});

vi.mock("../src/host.js", () => ({
  querySnapshotAttemptForHost: () => undefined,
  querySnapshotFaultForHost: () => undefined,
  ServerHost: class {
    readonly #cfg: HostConfig;

    constructor(cfg: HostConfig) {
      if (observations.constructorFails) {
        throw new Error("host construction failed");
      }
      this.#cfg = cfg;
      observations.hostConfig = cfg;
    }

    operationServingAuthority() {
      return observations.hostServing;
    }

    anonymousSessionIncarnation() {
      return observations.session;
    }

    async listen(): Promise<void> {
      observations.listened += 1;
      if (observations.openQueryDuringListen) {
        expect(this.#cfg.queryRefresh).toBeUndefined();
      }
      const response = await this.#cfg.operationInvocation?.invoke({
        serverReferenceId: "ref:production-composition",
        transport: "operation",
        args: ["reachable"],
      });
      expect(response).toMatchObject({ ok: true });
    }

    async admit(version: unknown): Promise<unknown> {
      return version;
    }

    async admitVerifiedRuntimeSuccessor(): Promise<unknown> {
      return observations.active;
    }

    // Like the host: publishes only after `publishAfter` (the boot shape commit) resolves.
    async activateAdmitted(admitted: unknown, publishAfter?: Promise<unknown>): Promise<void> {
      await publishAfter;
      observations.hostActivations.push(admitted);
    }

    async close(): Promise<void> {
      observations.closed += 1;
    }
  },
}));

vi.mock("../src/invocation-journal-pg.js", () => ({
  INVOCATION_JOURNAL_DDL: "invocation journal ddl",
  createInvocationJournalPg: vi.fn(() => Object.freeze({ kind: "pg-journal" })),
}));

vi.mock("../src/server-operation-runtime.js", () => ({
  createServerOperationRuntime: vi.fn((options: Record<string, unknown>) => {
    observations.runtimeOptions = options;
    return Object.freeze({
      async invoke(
        ...args: [unknown, RuntimeInvocationAuthority]
      ): Promise<ServerOperationRuntimeResult> {
        observations.runtimeInvokeArgs.push(args);
        return {
          ok: true,
          invocationId: "inv:production-composition" as never,
          outcome: {
            kind: "succeeded",
            encodedResult: JSON.stringify("reachable"),
            result: "reachable",
          },
        };
      },
    });
  }),
}));

// `importOriginal` rather than a hand-written export list: this mock only needs to replace
// `createOperationInvocationService`. Spreading the real module keeps the mock from silently
// narrowing a surface it does not own.
vi.mock("../src/operation-ingress.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/operation-ingress.js")>()),
  createOperationInvocationService: vi.fn((options: Record<string, unknown>) => {
    observations.invocationOptions = options;
    const runtime = options["runtime"] as {
      invoke(
        request: unknown,
        authority: RuntimeInvocationAuthority,
      ): Promise<ServerOperationRuntimeResult>;
    };
    return Object.freeze({
      owns() {
        return true;
      },
      async invoke(request: unknown): Promise<OperationInvocationResponse> {
        observations.invocationInvocations += 1;
        await runtime.invoke(request, {
          pinned: {
            v: "v:production-composition",
            releaseImageId: "v:production-composition" as never,
            artifact: {} as never,
            release() {},
          },
          handle: {
            owner: { ownerId: "InvocationSubject" },
            occurrence: {
              occurrenceId: "submitInvocation",
              sequence: 0,
            },
          },
        });
        return {
          ok: true,
          value: {
            invocationId: "inv:production-composition",
            outcome: {
              kind: "succeeded",
              encodedResult: JSON.stringify("reachable"),
              result: "reachable",
            },
          },
        };
      },
    });
  }),
}));

import { main } from "../src/main.js";

const roots: string[] = [];

afterEach(async () => {
  observations.hostConfig = undefined;
  observations.runtimeOptions = undefined;
  observations.invocationOptions = undefined;
  observations.runtimeInvokeArgs = [];
  observations.invocationInvocations = 0;
  observations.listened = 0;
  observations.closed = 0;
  observations.pools = 0;
  observations.poolConnects = 0;
  observations.poolEnds = 0;
  observations.constructorFails = false;
  observations.active = null;
  observations.openQueryDuringListen = false;
  observations.shapeStarts = [];
  observations.shapeStartFails = false;
  observations.hostActivations = [];
  observations.artifactEntities = [];
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function productionConfig(artifactRoot: string): ProductionHostConfig {
  const checked = validateAnonymousPerimeterConfig(
    {
      localAppId: "local-app:main-operation-ingress-composition",
      advertisedBaseUrl: "http://127.0.0.1:0/",
      bindAddress: "127.0.0.1",
      origin: "http://127.0.0.1:0",
      cors: "none",
      zeroVehicle: "none",
    },
    { tenantId: "main-operation-ingress-composition" },
  );
  if ("refusal" in checked) {
    throw new Error(checked.refusal.message);
  }
  return {
    tenantId: "main-operation-ingress-composition",
    artifactRoot,
    port: 0,
    pg: {
      host: "127.0.0.1",
      port: 5_432,
      user: "test",
      password: "test",
      database: "test",
    },
    authToken: "operator-bearer",
    budgets: {
      allocPerRequest: 20_000,
      residueDeadlineMs: 2_000,
    },
    anonymousPerimeter: checked.ok,
    anonymousPerimeterRecordSink() {},
    ...(observations.active === null
      ? {}
      : {
          projectShapeActivationProof: activationProof(activationInput(observations.active)),
        }),
  };
}

describe("production operation-invocation composition", () => {
  it("does not install a caller query refresh while the host is listening", async () => {
    const root = await mkdtemp(join(tmpdir(), "main-query-listen-race-"));
    roots.push(root);
    observations.openQueryDuringListen = true;
    observations.active = "v:native-query-listen-race";
    const started = await main(productionConfig(root));
    expect(observations.hostConfig?.queryRefresh).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(observations.hostConfig ?? {}, "queryWire")).toBe(
      false,
    );
    await started.shutdown();
  });

  it("boots with profile and reachable invocation service on the host's own serving authority", async () => {
    const root = await mkdtemp(join(tmpdir(), "main-operation-invocation-composition-"));
    roots.push(root);
    const started = await main(productionConfig(root));
    expect(observations.hostConfig?.anonymousPerimeter).toBeDefined();
    expect(observations.hostConfig?.operationInvocation).toBeDefined();
    expect(observations.hostConfig?.applicationDatabasePort).toBeDefined();
    expect(observations.listened).toBe(1);
    expect(observations.invocationInvocations).toBe(1);
    expect(observations.runtimeOptions?.["serving"]).toBe(observations.hostServing);
    expect(typeof observations.runtimeOptions?.["querySnapshotAttemptFor"]).toBe("function");
    expect(observations.hostServing).not.toHaveProperty("querySnapshotAttemptFor");
    expect(observations.invocationOptions?.["serving"]).toBe(observations.hostServing);
    expect(observations.invocationOptions?.["runtime"]).toEqual(
      expect.objectContaining({ invoke: expect.any(Function) }),
    );
    const sessionStore = observations.runtimeOptions?.["sessionStore"] as {
      currentSession(): unknown;
    };
    expect(await sessionStore.currentSession()).toBe(observations.session);
    const invocationStore = observations.runtimeOptions?.["invocationStore"] as {
      currentHandle(): unknown;
    };
    expect(await invocationStore.currentHandle()).toBeUndefined();
    expect(observations.runtimeInvokeArgs).toHaveLength(1);
    expect(observations.runtimeInvokeArgs[0]).toHaveLength(2);

    expect(observations.runtimeOptions).not.toHaveProperty("fetchRow");

    const mainSource = await readFile(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(mainSource).not.toContain("invokeWithAmbientAuthority");
    const productionStart = mainSource.indexOf("function productionOperationInvocation(");
    const productionEnd = mainSource.indexOf("/** Apply the boot DDL", productionStart);
    expect(productionStart).toBeGreaterThanOrEqual(0);
    expect(productionEnd).toBeGreaterThan(productionStart);
    const productionSource = mainSource.slice(productionStart, productionEnd);
    expect(productionSource).not.toMatch(
      /\b(?:select|entityProjectionView|toLowerCase|begin|commit|rollback)\b/i,
    );

    await started.shutdown();
    expect(observations.closed).toBe(1);
    expect(observations.poolEnds).toBe(3);
  });

  it("ends the operation pool when ServerHost construction fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "main-operation-invocation-constructor-failure-"));
    roots.push(root);
    observations.constructorFails = true;
    await expect(main(productionConfig(root))).rejects.toThrow("host construction failed");
    expect({
      pools: observations.pools,
      poolEnds: observations.poolEnds,
      leaked: observations.pools - observations.poolEnds,
    }).toEqual({ pools: 3, poolEnds: 3, leaked: 0 });
  });

  it("supplies an injected additive transition before flipping serving", async () => {
    const root = await mkdtemp(join(tmpdir(), "main-shape-additive-"));
    roots.push(root);
    observations.active = "v:shape-additive";
    observations.artifactEntities = [
      {
        stmt: "entity",
        name: "Task",
        fields: { title: { type: { kind: "string" } } },
      },
    ];
    const input = activationInput("v:shape-additive", [
      Object.freeze({ entity: "Task", ordinal: 1, contentId: "task-v2" }),
    ]);
    const activation = Object.freeze({
      transition: Object.freeze({
        kind: "compatible" as const,
        packet: Object.freeze({ kind: "compatible-transition" as const }),
      }),
    });
    const started = await main({
      ...productionConfig(root),
      projectShapeActivationProof: activationProof(input),
      projectShapeActivation: activation,
    });
    expect(observations.shapeStarts).toHaveLength(1);
    expect(observations.shapeStarts[0]?.[0]).toMatchObject({
      tenantId: "main-operation-ingress-composition",
      activeVersion: "v:shape-additive",
      activationInput: input,
      activation,
    });
    expect(observations.hostActivations).toEqual(["v:shape-additive"]);
    await started.shutdown();
  });

  it("composes an additive successor transition from accepted prior declarations", async () => {
    const root = await mkdtemp(join(tmpdir(), "main-shape-compose-additive-"));
    roots.push(root);
    observations.active = "v:shape-compose";
    observations.artifactEntities = [
      {
        stmt: "entity",
        name: "Task",
        fields: {
          title: { type: { kind: "string" } },
          tag: { type: { kind: "string" }, optional: true },
        },
      },
    ];
    const prior = [
      {
        stmt: "entity" as const,
        name: "Task",
        fields: { title: { type: { kind: "string" as const } } },
      },
    ];
    const input = activationInput("v:shape-compose", [
      { entity: "Task", ordinal: 1, contentId: "task-v2" },
    ]);
    const started = await main({
      ...productionConfig(root),
      projectShapePriorEntities: prior,
      projectShapeActivationProof: activationProof(input),
    });
    expect(observations.shapeStarts).toHaveLength(1);
    expect(observations.shapeStarts[0]?.[0]).toMatchObject({
      tenantId: "main-operation-ingress-composition",
      activeVersion: "v:shape-compose",
      priorEntities: prior,
      activationInput: input,
    });
    expect(observations.hostActivations).toEqual(["v:shape-compose"]);
    await started.shutdown();
  }, 30_000);

  it("does not flip serving when production shape activation fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "main-shape-activation-fail-"));
    roots.push(root);
    observations.active = "v:shape-fail";
    observations.artifactEntities = [
      {
        stmt: "entity",
        name: "Task",
        fields: { title: { type: { kind: "string" } } },
      },
    ];
    observations.shapeStartFails = true;
    await expect(
      main({
        ...productionConfig(root),
        projectShapeActivationProof: activationProof(
          activationInput("v:shape-fail", [{ entity: "Task", ordinal: 1, contentId: "task-v2" }]),
        ),
        projectShapeActivation: {
          transition: {
            kind: "compatible",
            packet: {} as never,
          },
        },
      }),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    expect(observations.hostActivations).toEqual([]);
    expect(observations.listened).toBe(0);
    expect(observations.closed).toBe(1);
  });
});
