import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { ed25519Generate } from "@karst/crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { HostConfig, VerifiedRuntimeSuccessorV1 } from "../src/host.js";
import type { ProductionHostConfig } from "../src/main.js";
import {
  productionHostBootFromProof,
  verifyProductionHostBootEnvelope,
} from "../src/production-host-boot.js";
import {
  productionHostBootSeal,
  signedProductionHostBootEnvelope,
  TEST_PRODUCTION_HOST_LAUNCH,
  TEST_PRODUCTION_HOST_VERIFICATION_KEY,
} from "./production-host-boot-fixture.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";

const observations = vi.hoisted(() => ({
  hostConfig: undefined as HostConfig | undefined,
  listened: 0,
  closed: 0,
  hostActivations: [] as unknown[],
  events: [] as string[],
  admissionFails: false,
  active: null as string | null,
  artifactEntities: [] as readonly unknown[],
  activeReleaseImageId: `b3:${"d".repeat(32)}`,
  openingTestDatabase: false,
  publication: Object.freeze({
    revision: 4,
    publicationRef: `pp1_b3:${"a".repeat(32)}`,
    publicationDigest: `b3:${"b".repeat(32)}`,
    artifactDigest: `b3:${"c".repeat(32)}`,
    releaseImageId: `b3:${"d".repeat(32)}`,
  }),
}));

vi.mock("pg", async (importOriginal) => {
  const actual = await importOriginal<typeof import("pg")>();
  class MockPool {
    async query(): Promise<{ rows: never[] }> {
      return { rows: [] };
    }

    async connect() {
      return {
        async query(): Promise<{ rows: never[] }> {
          return { rows: [] };
        },
        release() {},
        on() {},
        removeListener() {},
      };
    }

    async end(): Promise<void> {}
  }
  function Pool(...args: ConstructorParameters<typeof actual.Pool>) {
    return observations.openingTestDatabase ? Reflect.construct(actual.Pool, args) : new MockPool();
  }
  return { ...actual, Pool };
});

vi.mock("../src/artifact-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/artifact-store.js")>();
  return {
    ...actual,
    ArtifactStoreError: class ArtifactStoreError extends Error {},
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
            observations.activeReleaseImageId,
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
          releaseImageId: observations.activeReleaseImageId,
        };
      }
    },
  };
});

vi.mock("../src/host.js", () => ({
  ServerHost: class {
    constructor(cfg: HostConfig) {
      observations.hostConfig = cfg;
    }

    async listen(): Promise<void> {
      observations.listened += 1;
    }

    async admit(version: unknown): Promise<unknown> {
      return version;
    }

    async admitVerifiedRuntimeSuccessor(successor: VerifiedRuntimeSuccessorV1): Promise<unknown> {
      if (observations.admissionFails) throw new Error("admission refused");
      return successor;
    }

    // Like the host: the server execution prepares at once and publishes only after
    // `publishAfter` (the boot shape commit); its rejection discards the preparation.
    async activateAdmitted(admitted: unknown, publishAfter?: Promise<unknown>): Promise<void> {
      observations.events.push("prepared");
      try {
        await publishAfter;
      } catch (error) {
        observations.events.push("discarded");
        throw error;
      }
      observations.hostActivations.push(admitted);
    }

    async close(): Promise<void> {
      observations.closed += 1;
      observations.events.push("closed");
    }
  },
}));

import { configFromProductionHostBootEnvelopeEnv, main } from "../src/main.js";
import {
  refuseParallelProductionActivationSelector,
  sourceProductionActivationInput,
} from "../src/shape-activation.js";

const roots: string[] = [];
const openDatabases = new Set<PostgresTestDatabase>();

const ACCEPTED_SELECTOR = Object.freeze({
  head: Object.freeze({
    sessionId: "session-1",
    walEpoch: "epoch-1",
    seq: 1,
    projectId: "npr2_b3:00000000000000000000000000000001",
  }),
  acceptedRevisionId: "apr2_b3:00000000000000000000000000000001" as const,
  acceptedRecordId: "aprr3_b3:00000000000000000000000000000001" as const,
});

function activationProof(input: Parameters<typeof signedProductionHostBootEnvelope>[0]) {
  return verifyProductionHostBootEnvelope(
    signedProductionHostBootEnvelope(input),
    TEST_PRODUCTION_HOST_VERIFICATION_KEY,
  );
}

function activatedModuleIds(): readonly string[] {
  return observations.hostActivations.map(
    (activation) =>
      productionHostBootFromProof((activation as VerifiedRuntimeSuccessorV1).proof).activationInput
        .moduleId,
  );
}

const TASK_ENTITY = Object.freeze({
  stmt: "entity" as const,
  name: "Task",
  fields: Object.freeze({
    title: Object.freeze({ type: Object.freeze({ kind: "string" as const }) }),
  }),
});

async function openDatabase(): Promise<PostgresTestDatabase> {
  observations.openingTestDatabase = true;
  try {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    return database;
  } finally {
    observations.openingTestDatabase = false;
  }
}

async function publicAndKarstTables(database: PostgresTestDatabase): Promise<
  readonly {
    readonly schema: string;
    readonly table: string;
  }[]
> {
  const result = await database.query<{ schema: string; table: string }>(
    `select schemaname as schema, tablename as table
       from pg_catalog.pg_tables
      where schemaname in ('public', 'karst')
      order by 1, 2`,
  );
  return result.rows;
}

function productionConfig(
  artifactRoot: string,
  database: PostgresTestDatabase,
  statements?: string[],
): ProductionHostConfig {
  return {
    tenantId: "production-first-realization",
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
    applicationDatabasePort:
      statements === undefined
        ? database.port()
        : database.port((sql) => {
            statements.push(sql);
          }),
  };
}

const ACTIVATION_INSERT = /^\s*insert into "karst"\."version_activations"/i;
const DDL_STATEMENT = /^\s*(create|alter|drop)\b/i;

afterEach(async () => {
  observations.hostConfig = undefined;
  observations.listened = 0;
  observations.closed = 0;
  observations.hostActivations = [];
  observations.events = [];
  observations.active = null;
  observations.artifactEntities = [];
  observations.activeReleaseImageId = observations.publication.releaseImageId;
  observations.openingTestDatabase = false;
  await Promise.all([...openDatabases].map((database) => database.close()));
  openDatabases.clear();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("production first realization", () => {
  it("authenticates the BOOT record inside the one ACTIVE immutable version", async () => {
    const root = await mkdtemp(join(tmpdir(), "prod-version-local-boot-"));
    roots.push(root);
    observations.active = "v:first";
    const input = {
      tenantId: "production-first-realization",
      moduleId: "v:first",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [],
    };
    await mkdir(join(root, input.tenantId, input.moduleId), { recursive: true });
    await writeFile(
      join(root, input.tenantId, input.moduleId, "BOOT.json"),
      `${JSON.stringify(signedProductionHostBootEnvelope(input))}\n`,
    );
    const config = await configFromProductionHostBootEnvelopeEnv({
      DATABASE_URL: "postgresql://test:test@127.0.0.1:5432/test",
      TENANT_ID: input.tenantId,
      ARTIFACT_ROOT: root,
      SERVER_HOST_AUTH_TOKEN: "platform-api-bearer-is-distinct",
      SERVER_HOST_ACTIVATION_PUBLIC_KEY: TEST_PRODUCTION_HOST_VERIFICATION_KEY,
    });
    expect(productionHostBootFromProof(config.projectShapeActivationProof).activationInput).toEqual(
      input,
    );
  });

  it.each([
    ["boot-record-missing", async (_path: string): Promise<void> => undefined],
    [
      "boot-record-unreadable",
      async (path: string): Promise<void> => {
        await mkdir(path);
      },
    ],
    [
      "boot-record-malformed",
      async (path: string): Promise<void> => {
        await writeFile(path, "{not-json\n");
      },
    ],
  ] as const)("wraps %s before any host activation or listen", async (reason, prepare) => {
    const root = await mkdtemp(join(tmpdir(), "prod-version-local-boot-refusal-"));
    roots.push(root);
    observations.active = "v:first";
    const directory = join(root, "production-first-realization", "v:first");
    await mkdir(directory, { recursive: true });
    await prepare(join(directory, "BOOT.json"));
    await expect(
      configFromProductionHostBootEnvelopeEnv({
        DATABASE_URL: "postgresql://test:test@127.0.0.1:5432/test",
        TENANT_ID: "production-first-realization",
        ARTIFACT_ROOT: root,
        SERVER_HOST_AUTH_TOKEN: "platform-api-bearer-is-distinct",
        SERVER_HOST_ACTIVATION_PUBLIC_KEY: TEST_PRODUCTION_HOST_VERIFICATION_KEY,
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason } },
    });
    expect(observations.hostActivations).toEqual([]);
    expect(observations.listened).toBe(0);
  });

  it("refuses wrong exact BOOT keys and types through the closed malformed reason", async () => {
    const root = await mkdtemp(join(tmpdir(), "prod-version-local-boot-shape-"));
    roots.push(root);
    observations.active = "v:first";
    const directory = join(root, "production-first-realization", "v:first");
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "BOOT.json"),
      JSON.stringify({ revision: 2, payload: {}, seal: 3, extra: true }),
    );
    await expect(
      configFromProductionHostBootEnvelopeEnv({
        DATABASE_URL: "postgresql://test:test@127.0.0.1:5432/test",
        TENANT_ID: "production-first-realization",
        ARTIFACT_ROOT: root,
        SERVER_HOST_AUTH_TOKEN: "platform-api-bearer-is-distinct",
        SERVER_HOST_ACTIVATION_PUBLIC_KEY: TEST_PRODUCTION_HOST_VERIFICATION_KEY,
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "boot-record-malformed" } },
    });
    expect(observations.hostActivations).toEqual([]);
    expect(observations.listened).toBe(0);
  });

  it("fails closed on default first boot without minting a selector or flipping serving", async () => {
    const root = await mkdtemp(join(tmpdir(), "prod-first-no-selector-"));
    roots.push(root);
    const database = await openDatabase();
    observations.active = "v:first";
    observations.artifactEntities = [TASK_ENTITY];
    await expect(main(productionConfig(root, database))).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      fault: "system",
      repair: { params: { reason: "unowned-activation-proof" } },
    });
    expect(observations.hostActivations).toEqual([]);
    expect(observations.listened).toBe(0);
    expect(observations.closed).toBe(0);
    expect(await publicAndKarstTables(database)).toEqual([]);
  }, 30_000);

  it("realizes accepted first boot and restarts without another activation row", async () => {
    const root = await mkdtemp(join(tmpdir(), "prod-first-selector-"));
    roots.push(root);
    const database = await openDatabase();
    observations.active = "v:first";
    observations.artifactEntities = [TASK_ENTITY];
    const input = {
      tenantId: "production-first-realization",
      moduleId: "v:first",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
    };
    const statements: string[] = [];
    const config = {
      ...productionConfig(root, database, statements),
      projectShapeActivationProof: activationProof(input),
    };
    const started = await main(config);
    expect(activatedModuleIds()).toEqual(["v:first"]);
    expect(observations.listened).toBe(1);
    expect(statements).not.toContain("rollback");
    expect(statements.filter((sql) => ACTIVATION_INSERT.test(sql))).toHaveLength(1);
    await expect(
      database.query(
        `select "moduleId", "acceptedRevisionId", "acceptedRecordId" from karst.version_activations`,
      ),
    ).resolves.toMatchObject({
      rows: [
        {
          moduleId: "v:first",
          acceptedRevisionId: ACCEPTED_SELECTOR.acceptedRevisionId,
          acceptedRecordId: ACCEPTED_SELECTOR.acceptedRecordId,
        },
      ],
    });
    await expect(
      database.query(`select to_regclass('public.task') as relation`),
    ).resolves.toMatchObject({ rows: [{ relation: expect.anything() }] });
    await expect(database.query(`select * from karst.change_facts`)).resolves.toMatchObject({
      rows: [],
    });
    await started.shutdown();
    statements.length = 0;
    observations.hostActivations = [];
    observations.listened = 0;
    observations.closed = 0;

    const restarted = await main(config);
    expect(activatedModuleIds()).toEqual(["v:first"]);
    expect(observations.listened).toBe(1);
    expect(
      statements.filter((sql) => ACTIVATION_INSERT.test(sql) || DDL_STATEMENT.test(sql)),
    ).toEqual([]);
    expect(statements).not.toContain("rollback");
    await expect(
      database.query(`select "moduleId" from karst.version_activations`),
    ).resolves.toMatchObject({ rows: [{ moduleId: "v:first" }] });
    await restarted.shutdown();
  }, 30_000);

  it("does not flip serving when an injected first-realization packet rolls back", async () => {
    const root = await mkdtemp(join(tmpdir(), "prod-first-crash-"));
    roots.push(root);
    const database = await openDatabase();
    observations.active = "v:first";
    observations.artifactEntities = [TASK_ENTITY];
    const input = {
      tenantId: "production-first-realization",
      moduleId: "v:first",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
    };
    const statements: string[] = [];
    await expect(
      main({
        ...productionConfig(root, database, statements),
        projectShapeActivationProof: activationProof(input),
        projectShapeActivation: {
          transition: {
            kind: "compatible",
            packet: { kind: "compatible-transition" },
          },
        },
      }),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    expect(statements).toContain("rollback");
    // The server execution prepared beside the failed commit is discarded before the host
    // closes; nothing published and no listener was bound.
    expect(observations.events).toEqual(["prepared", "discarded", "closed"]);
    expect(observations.hostActivations).toEqual([]);
    expect(observations.listened).toBe(0);
    expect(await publicAndKarstTables(database)).toEqual([]);

    const retried = await main({
      ...productionConfig(root, database),
      projectShapeActivationProof: activationProof(input),
    });
    expect(activatedModuleIds()).toEqual(["v:first"]);
    expect(observations.listened).toBe(1);
    await expect(
      database.query(`select "moduleId" from karst.version_activations`),
    ).resolves.toMatchObject({ rows: [{ moduleId: "v:first" }] });
    await retried.shutdown();
  }, 30_000);

  it("commits no shape for an image the host refuses to admit", async () => {
    const root = await mkdtemp(join(tmpdir(), "prod-first-admission-"));
    roots.push(root);
    const database = await openDatabase();
    observations.active = "v:first";
    observations.artifactEntities = [TASK_ENTITY];
    observations.admissionFails = true;
    const input = {
      tenantId: "production-first-realization",
      moduleId: "v:first",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
    };
    try {
      await expect(
        main({
          ...productionConfig(root, database),
          projectShapeActivationProof: activationProof(input),
        }),
      ).rejects.toThrow("admission refused");
      expect(observations.hostActivations).toEqual([]);
      expect(observations.listened).toBe(0);
      expect(await publicAndKarstTables(database)).toEqual([]);
    } finally {
      observations.admissionFails = false;
    }
  }, 30_000);

  it("refuses a same-version A/B ReleaseImage repoint before database mutation or listen", async () => {
    const root = await mkdtemp(join(tmpdir(), "prod-program-repoint-"));
    roots.push(root);
    const database = await openDatabase();
    observations.active = "v:same";
    observations.activeReleaseImageId = `b3:${"e".repeat(32)}`;
    const input = Object.freeze({
      tenantId: "production-first-realization",
      moduleId: "v:same",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: Object.freeze([]),
    });
    await expect(
      main({
        ...productionConfig(root, database),
        projectShapeActivationProof: activationProof(input),
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "release-image-mismatch" } },
    });
    expect(observations.hostActivations).toEqual([]);
    expect(observations.listened).toBe(0);
    expect(await publicAndKarstTables(database)).toEqual([]);
  });

  it("refuses every missing or mismatched realized-restart binding before mutation or listen", async () => {
    const root = await mkdtemp(join(tmpdir(), "prod-restart-binding-"));
    roots.push(root);
    const database = await openDatabase();
    observations.active = "v:first";
    observations.artifactEntities = [TASK_ENTITY];
    const input = Object.freeze({
      tenantId: "production-first-realization",
      moduleId: "v:first",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: Object.freeze([{ entity: "Task", ordinal: 0, contentId: "task-v1" }]),
    });
    const realized = await main({
      ...productionConfig(root, database),
      projectShapeActivationProof: activationProof(input),
    });
    await realized.shutdown();
    const before = await database.query(
      `select "tenantId", "moduleId", "acceptedHead", "acceptedRevisionId", "acceptedRecordId"
         from karst.version_activations order by 1, 2`,
    );
    const registryBefore = await database.query(
      `select "entity", "ordinal", "contentId" from karst.shape_registry order by 1, 2`,
    );
    const cases: readonly [string, unknown][] = [
      ["whole input", undefined],
      ["tenant", { ...input, tenantId: "wrong-tenant" }],
      ["module/version", { ...input, moduleId: "v:wrong" }],
      [
        "accepted revision",
        {
          ...input,
          acceptedSelector: {
            ...ACCEPTED_SELECTOR,
            acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
          },
        },
      ],
      [
        "accepted record",
        {
          ...input,
          acceptedSelector: {
            ...ACCEPTED_SELECTOR,
            acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
          },
        },
      ],
      [
        "head session",
        {
          ...input,
          acceptedSelector: {
            ...ACCEPTED_SELECTOR,
            head: { ...ACCEPTED_SELECTOR.head, sessionId: "other" },
          },
        },
      ],
      [
        "head WAL epoch",
        {
          ...input,
          acceptedSelector: {
            ...ACCEPTED_SELECTOR,
            head: { ...ACCEPTED_SELECTOR.head, walEpoch: "other" },
          },
        },
      ],
      [
        "head sequence",
        {
          ...input,
          acceptedSelector: { ...ACCEPTED_SELECTOR, head: { ...ACCEPTED_SELECTOR.head, seq: 2 } },
        },
      ],
      [
        "head project",
        {
          ...input,
          acceptedSelector: {
            ...ACCEPTED_SELECTOR,
            head: { ...ACCEPTED_SELECTOR.head, projectId: `npr2_b3:${"2".repeat(32)}` },
          },
        },
      ],
      [
        "canonical shape ordinal",
        { ...input, shapes: [{ entity: "Task", ordinal: 1, contentId: "task-v1" }] },
      ],
      [
        "canonical shape content",
        { ...input, shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v2" }] },
      ],
      ["canonical shape roster", { ...input, shapes: [] }],
    ];
    for (const [label, projectShapeActivationInput] of cases) {
      observations.hostActivations = [];
      observations.listened = 0;
      observations.closed = 0;
      await expect(
        main({
          ...productionConfig(root, database),
          ...(projectShapeActivationInput === undefined
            ? {}
            : {
                projectShapeActivationProof: activationProof(projectShapeActivationInput as never),
              }),
        }),
        label,
      ).rejects.toMatchObject({
        code:
          projectShapeActivationInput === undefined
            ? "KST_SERVER_ACTIVATION_HANDOFF_REFUSED"
            : "KST_DATABASE_EXECUTION_FAILED",
        fault: "system",
        repair:
          projectShapeActivationInput === undefined
            ? {
                id: "report-system-fault",
                params: {
                  component: "project-host-activation-handoff",
                  reason: "unowned-activation-proof",
                },
              }
            : { id: "report-system-fault", params: { component: "shape-database" } },
      });
      expect(observations.hostActivations, label).toEqual([]);
      expect(observations.listened, label).toBe(0);
      expect(observations.closed, label).toBe(0);
      await expect(
        database.query(
          `select "tenantId", "moduleId", "acceptedHead", "acceptedRevisionId", "acceptedRecordId"
           from karst.version_activations order by 1, 2`,
        ),
        label,
      ).resolves.toEqual(before);
      await expect(
        database.query(
          `select "entity", "ordinal", "contentId" from karst.shape_registry order by 1, 2`,
        ),
        label,
      ).resolves.toEqual(registryBefore);
    }
  }, 30_000);

  it("refuses a partial realized catalog from production main without mutation", async () => {
    const root = await mkdtemp(join(tmpdir(), "prod-first-partial-"));
    roots.push(root);
    const database = await openDatabase();
    await database.exec(`
      create schema karst;
      create table karst.version_activations ("tenantId" text not null)
    `);
    const before = await publicAndKarstTables(database);
    observations.active = "v:first";
    observations.artifactEntities = [TASK_ENTITY];
    await expect(
      main({
        ...productionConfig(root, database),
        projectShapeActivationProof: activationProof({
          tenantId: "production-first-realization",
          moduleId: "v:first",
          acceptedSelector: ACCEPTED_SELECTOR,
          shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
        }),
      }),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    expect(observations.hostActivations).toEqual([]);
    expect(observations.listened).toBe(0);
    expect(await publicAndKarstTables(database)).toEqual(before);
  }, 30_000);

  it("sources process-boot activation input only from injected ProductionHostConfig", () => {
    const input = {
      tenantId: "production-first-realization",
      moduleId: "v:first",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
    };
    expect(sourceProductionActivationInput({})).toBeUndefined();
    expect(sourceProductionActivationInput({ activationInput: input })).toBe(input);
    expect(
      sourceProductionActivationInput({
        activationInput: undefined,
      }),
    ).toBeUndefined();
    expect(() =>
      refuseParallelProductionActivationSelector({
        input,
        transition: { kind: "compatible", packet: { kind: "compatible-transition" } },
      }),
    ).toThrow();
    try {
      refuseParallelProductionActivationSelector({
        input,
        transition: { kind: "compatible", packet: { kind: "compatible-transition" } },
      });
      expect.unreachable("parallel selector must refuse");
    } catch (error) {
      expect(error).toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system",
        repair: { id: "report-system-fault", params: { reason: "parallel-activation-selector" } },
      });
    }
    expect(() =>
      refuseParallelProductionActivationSelector({
        transition: { kind: "compatible", packet: { kind: "compatible-transition" } },
      }),
    ).not.toThrow();
  });

  it("does not mint accepted-history ids from the ACTIVE version pointer", async () => {
    const root = await mkdtemp(join(tmpdir(), "prod-first-no-mint-"));
    roots.push(root);
    const database = await openDatabase();
    observations.active = "apr1_b3:ffffffffffffffffffffffffffffffff";
    observations.artifactEntities = [TASK_ENTITY];
    await expect(main(productionConfig(root, database))).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "unowned-activation-proof" } },
    });
    expect(observations.hostActivations).toEqual([]);
    expect(observations.listened).toBe(0);
    expect(await publicAndKarstTables(database)).toEqual([]);
  }, 30_000);

  it("does not reconstruct a selector from environment fragments or ACTIVE/artifact records", async () => {
    const root = await mkdtemp(join(tmpdir(), "prod-first-no-spoof-"));
    roots.push(root);
    const database = await openDatabase();
    const previousRevision = process.env.KARST_ACCEPTED_REVISION_ID;
    const previousRecord = process.env.KARST_ACCEPTED_RECORD_ID;
    const previousHead = process.env.KARST_ACCEPTED_HEAD;
    process.env.KARST_ACCEPTED_REVISION_ID = ACCEPTED_SELECTOR.acceptedRevisionId;
    process.env.KARST_ACCEPTED_RECORD_ID = ACCEPTED_SELECTOR.acceptedRecordId;
    process.env.KARST_ACCEPTED_HEAD = JSON.stringify(ACCEPTED_SELECTOR.head);
    observations.active = "v:first";
    observations.artifactEntities = [TASK_ENTITY];
    try {
      await expect(main(productionConfig(root, database))).rejects.toMatchObject({
        code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
        repair: { params: { reason: "unowned-activation-proof" } },
      });
      expect(observations.hostActivations).toEqual([]);
      expect(observations.listened).toBe(0);
      expect(await publicAndKarstTables(database)).toEqual([]);
    } finally {
      if (previousRevision === undefined) delete process.env.KARST_ACCEPTED_REVISION_ID;
      else process.env.KARST_ACCEPTED_REVISION_ID = previousRevision;
      if (previousRecord === undefined) delete process.env.KARST_ACCEPTED_RECORD_ID;
      else process.env.KARST_ACCEPTED_RECORD_ID = previousRecord;
      if (previousHead === undefined) delete process.env.KARST_ACCEPTED_HEAD;
      else process.env.KARST_ACCEPTED_HEAD = previousHead;
    }
  }, 30_000);

  it("refuses fake proofs and every post-seal selector mutation", async () => {
    const input = {
      tenantId: "production-first-realization",
      moduleId: "v:first",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
    };
    const sealed = signedProductionHostBootEnvelope(input);
    expect(() =>
      verifyProductionHostBootEnvelope(
        { ...sealed, revision: 2 },
        TEST_PRODUCTION_HOST_VERIFICATION_KEY,
      ),
    ).toThrowError(expect.objectContaining({ code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED" }));
    expect(() =>
      verifyProductionHostBootEnvelope(sealed, "platform-api-bearer-is-not-a-verifier"),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "activation-envelope-authentication-failed" }),
        }),
      }),
    );
    expect(() =>
      verifyProductionHostBootEnvelope(
        {
          ...sealed,
          payload: {
            ...sealed.payload,
            projectShapeActivationInput: {
              ...input,
              tenantId: "wrong-tenant",
            },
          },
        },
        TEST_PRODUCTION_HOST_VERIFICATION_KEY,
      ),
    ).toThrowError(expect.objectContaining({ code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED" }));

    const mutations = [
      { ...input, moduleId: "v:other" },
      {
        ...input,
        acceptedSelector: { ...ACCEPTED_SELECTOR, acceptedRevisionId: `apr2_b3:${"2".repeat(32)}` },
      },
      {
        ...input,
        acceptedSelector: { ...ACCEPTED_SELECTOR, acceptedRecordId: `aprr3_b3:${"2".repeat(32)}` },
      },
      {
        ...input,
        acceptedSelector: {
          ...ACCEPTED_SELECTOR,
          head: { ...ACCEPTED_SELECTOR.head, sessionId: "other" },
        },
      },
      {
        ...input,
        acceptedSelector: {
          ...ACCEPTED_SELECTOR,
          head: { ...ACCEPTED_SELECTOR.head, walEpoch: "other" },
        },
      },
      {
        ...input,
        acceptedSelector: { ...ACCEPTED_SELECTOR, head: { ...ACCEPTED_SELECTOR.head, seq: 2 } },
      },
      {
        ...input,
        acceptedSelector: {
          ...ACCEPTED_SELECTOR,
          head: {
            ...ACCEPTED_SELECTOR.head,
            projectId: `npr2_b3:${"2".repeat(32)}`,
          },
        },
      },
      {
        ...input,
        expectedPriorActivation: {
          moduleId: "v:prior",
          acceptedSelector: ACCEPTED_SELECTOR,
        },
      },
      { ...input, shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v2" }] },
    ];
    for (const mutation of mutations) {
      expect(() =>
        verifyProductionHostBootEnvelope(
          {
            ...sealed,
            payload: { projectShapeActivationInput: mutation, launch: TEST_PRODUCTION_HOST_LAUNCH },
          },
          TEST_PRODUCTION_HOST_VERIFICATION_KEY,
        ),
      ).toThrowError(
        expect.objectContaining({
          code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
          fault: "system",
          repair: {
            id: "report-system-fault",
            params: {
              component: "project-host-activation-handoff",
              reason: "activation-envelope-authentication-failed",
            },
          },
        }),
      );
    }
    expect(() =>
      verifyProductionHostBootEnvelope(
        {
          ...sealed,
          seal: `ed25519:${Buffer.alloc(64).toString("base64url")}`,
        },
        TEST_PRODUCTION_HOST_VERIFICATION_KEY,
      ),
    ).toThrowError(expect.objectContaining({ code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED" }));
    // The seal has one spelling: the valid signature in padded standard base64 is refused.
    const sealBytes = Buffer.from(sealed.seal.slice("ed25519:".length), "base64url");
    expect(() =>
      verifyProductionHostBootEnvelope(
        {
          ...sealed,
          seal: `ed25519:${sealBytes.toString("base64")}`,
        },
        TEST_PRODUCTION_HOST_VERIFICATION_KEY,
      ),
    ).toThrowError(expect.objectContaining({ code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED" }));

    const attackerKeys = ed25519Generate();
    const attackerPayload = Object.freeze({
      ...sealed.payload,
      projectShapeActivationInput: { ...input, tenantId: "attacker-rewritten-tenant" },
    });
    const attackerEnvelope = Object.freeze({
      revision: 4 as const,
      payload: attackerPayload,
      seal: productionHostBootSeal(attackerKeys.secretKey, attackerPayload),
    });
    expect(() =>
      verifyProductionHostBootEnvelope(attackerEnvelope, TEST_PRODUCTION_HOST_VERIFICATION_KEY),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "activation-envelope-authentication-failed" }),
        }),
      }),
    );

    const root = await mkdtemp(join(tmpdir(), "prod-first-fake-proof-"));
    roots.push(root);
    const database = await openDatabase();
    observations.active = "v:first";
    observations.artifactEntities = [TASK_ENTITY];
    await expect(
      main({
        ...productionConfig(root, database),
        projectShapeActivationProof: { kind: "verified-production-host-boot" },
      } as never),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          component: "project-host-activation-handoff",
          reason: "unowned-activation-proof",
        },
      },
    });
    expect(observations.hostActivations).toEqual([]);
    expect(observations.listened).toBe(0);
    expect(await publicAndKarstTables(database)).toEqual([]);
  }, 30_000);

  it("carries signed row rules into the activation input and refuses malformed ones", () => {
    const input = {
      tenantId: "production-first-realization",
      moduleId: "v:first",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
    };
    const rowRules = [{ misfit: "enum/Task/state/archived", action: "map-value", to: "done" }];
    expect(
      productionHostBootFromProof(activationProof({ ...input, rowRules } as never)).activationInput
        .rowRules,
    ).toEqual(rowRules);
    for (const malformed of [[], [{ misfit: "enum/Task/state/archived", action: "keep-one" }]]) {
      expect(() => activationProof({ ...input, rowRules: malformed } as never)).toThrowError(
        expect.objectContaining({ code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED" }),
      );
    }
  });

  it("carries signed renames into the activation input and refuses malformed ones", () => {
    const input = {
      tenantId: "production-first-realization",
      moduleId: "v:next",
      acceptedSelector: ACCEPTED_SELECTOR,
      expectedPriorActivation: { moduleId: "v:first", acceptedSelector: ACCEPTED_SELECTOR },
      shapes: [{ entity: "Task", ordinal: 1, contentId: "task-v2" }],
    };
    const renames = [
      { kind: "entity", from: "Todo", to: "Task" },
      { kind: "field", entity: "Task", from: "title", to: "name" },
    ];
    expect(
      productionHostBootFromProof(activationProof({ ...input, renames } as never)).activationInput
        .renames,
    ).toEqual(renames);
    for (const malformed of [[], [{ kind: "field", from: "a", to: "b" }], [...renames].reverse()]) {
      expect(() => activationProof({ ...input, renames: malformed } as never)).toThrowError(
        expect.objectContaining({ code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED" }),
      );
    }
    // Renames name a transition from a predecessor: without one they are malformed.
    const { expectedPriorActivation: _, ...first } = input;
    expect(() => activationProof({ ...first, renames } as never)).toThrowError(
      expect.objectContaining({ code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED" }),
    );
  });

  it("refuses malformed signed predecessor activation identity", () => {
    const malformed = signedProductionHostBootEnvelope({
      tenantId: "production-first-realization",
      moduleId: "v:next",
      acceptedSelector: ACCEPTED_SELECTOR,
      expectedPriorActivation: {
        moduleId: "v:first",
        acceptedSelector: {
          ...ACCEPTED_SELECTOR,
          acceptedRecordId: "not-an-accepted-record",
        },
      },
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
    } as never);
    expect(() =>
      verifyProductionHostBootEnvelope(malformed, TEST_PRODUCTION_HOST_VERIFICATION_KEY),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "boot-record-malformed" }),
        }),
      }),
    );
  });

  it("refuses a parallel selector on projectShapeActivation before listen", async () => {
    const root = await mkdtemp(join(tmpdir(), "prod-first-parallel-selector-"));
    roots.push(root);
    const database = await openDatabase();
    observations.active = "v:first";
    observations.artifactEntities = [TASK_ENTITY];
    const input = {
      tenantId: "production-first-realization",
      moduleId: "v:first",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
    };
    await expect(
      main({
        ...productionConfig(root, database),
        projectShapeActivation: {
          input,
          transition: {
            kind: "compatible",
            packet: { kind: "compatible-transition" },
          },
        } as never,
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "parallel-activation-selector" } },
    });
    expect(observations.hostActivations).toEqual([]);
    expect(observations.listened).toBe(0);
    expect(await publicAndKarstTables(database)).toEqual([]);
  }, 30_000);
});
