import { testApplicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import type { PgClient } from "../src/write-stage.js";
/**
 * Entity + argsSchema admission prongs on
 * {@link admitPreviewArtifact}. Each prong refuses; active version survives a
 * refused swap; clean / entity-free / schema-free artifacts admit.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Signature } from "@karst/nf-effects";
import type { EntityStatement } from "@karst/nf-core";
import { projectShape } from "@karst/db/shape";
import { FsArtifactStore } from "../src/artifact-store.js";
import {
  admitPreviewArtifact,
  type ArtifactAdmissionFailure,
  type RouteEntry,
  type VersionArtifact,
} from "../src/artifact.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import { nativeModuleFields, nativeModuleProjection } from "./fixtures/native-module.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";
import {
  AUTHORED_ARGUMENT_PROJECTION_VERSION,
  moduleInvocationArguments,
} from "../src/residue-arguments.js";

const sig = (name: string): Signature => ({ name, effects: [] });

function baseArtifact(overrides: Partial<VersionArtifact> = {}): VersionArtifact {
  const artifact: VersionArtifact = {
    v: "blake3-admission-test",
    tenantId: "tenant-admission",
    emitterAbi: TEST_EMITTER_ABI,
    routes: [
      {
        path: "tasks:list",
        handler: { kind: "nf", partitionId: "nf", entryId: "n1", id: "n1" },
        envelope: sig("tasks:list"),
        params: [],
        projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
      },
    ],
    residue: [],
    nfProto: new Uint8Array([0, 1, 2, 3, 255]),
    ...overrides,
  };
  if (artifact.serverModules === undefined) return artifact;
  let facts: VersionArtifact["serverCollectionFacts"];
  try {
    facts = projectShape(artifact.entities ?? []).collectionFacts;
  } catch {
    return artifact;
  }
  return {
    ...artifact,
    serverModules:
      Object.keys(facts.collections).length === 0
        ? { ...artifact.serverModules, "__karst/db-schema.js": "export {};\n" }
        : artifact.serverModules,
    serverCollectionFacts: facts,
  };
}

function entity(
  name: string,
  fields: EntityStatement["fields"] = { name: { type: { kind: "string" } } },
): EntityStatement {
  return { stmt: "entity", name, fields };
}

function failuresFor(
  v: VersionArtifact,
  pred: (f: ArtifactAdmissionFailure) => boolean,
): readonly ArtifactAdmissionFailure[] {
  return admitPreviewArtifact(v).filter(pred);
}

describe("artifact admission — entities + argsSchema", () => {
  describe("trivially admits", () => {
    it("no entities and no argsSchema → empty failures", () => {
      expect(admitPreviewArtifact(baseArtifact())).toEqual([]);
    });

    it("well-formed entities + usable argsSchema admit", () => {
      const v = baseArtifact({
        entities: [
          entity("User", {
            email: { type: { kind: "string" }, unique: true },
          }),
          entity("Task", {
            title: { type: { kind: "string" } },
            owner: { type: { kind: "reference", entity: "User" }, optional: true },
          }),
        ],
        routes: [
          {
            path: "tasks:list",
            handler: { kind: "nf", partitionId: "nf", entryId: "n1", id: "n1" },
            envelope: sig("tasks:list"),
            params: [],
            projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
            argsSchema: {
              type: "object",
              properties: {
                cursor: { type: "string" },
                limit: { type: "integer" },
              },
              required: ["cursor"],
            },
          },
        ],
      });
      expect(admitPreviewArtifact(v)).toEqual([]);
    });

    it("absent argsSchema on a route admits", () => {
      const v = baseArtifact({
        routes: [
          {
            path: "tasks:add",
            handler: { kind: "module", module: "t.js", export: "add", id: "add" },
            envelope: sig("tasks:add"),
            ...nativeModuleProjection(),
          },
        ],
      });
      expect(admitPreviewArtifact(v)).toEqual([]);
      expect("argsSchema" in v.routes[0]!).toBe(false);
    });

    it("admits storage effects on the async compiled module lane", () => {
      const v = baseArtifact({
        routes: [
          {
            path: "storage:grant",
            handler: { kind: "module", module: "storage.js", export: "grant", id: "grant" },
            envelope: {
              name: "storage:grant",
              effects: [{ kind: "calls", subject: "storage.grantUpload", tier: "exact" }],
            },
            ...nativeModuleProjection(),
          },
        ],
      });
      expect(admitPreviewArtifact(v)).toEqual([]);
    });
  });

  describe("KST_ARTIFACT_COLLECTIONS_INVALID — entity prongs", () => {
    it("duplicate entity name refuses with fix-entity-decl {reason: duplicate-name}", () => {
      const v = baseArtifact({
        entities: [entity("User"), entity("Task"), entity("User")],
      });
      const fails = failuresFor(v, (f) => f.code === "KST_ARTIFACT_COLLECTIONS_INVALID");
      expect(fails).toEqual([
        {
          code: "KST_ARTIFACT_COLLECTIONS_INVALID",
          fault: "user",
          message: expect.any(String),
          repair: { id: "fix-entity-decl", reason: "duplicate-name", name: "User" },
        },
      ]);
    });

    it("dangling ref target refuses with fix-entity-decl {reason: dangling-ref}", () => {
      const v = baseArtifact({
        entities: [
          entity("Task", {
            title: { type: { kind: "string" } },
            owner: { type: { kind: "reference", entity: "User" } },
          }),
        ],
      });
      const fails = failuresFor(v, (f) => f.code === "KST_ARTIFACT_COLLECTIONS_INVALID");
      expect(fails).toEqual([
        {
          code: "KST_ARTIFACT_COLLECTIONS_INVALID",
          fault: "user",
          message: expect.any(String),
          repair: {
            id: "fix-entity-decl",
            reason: "dangling-ref",
            entity: "Task",
            field: "owner",
            target: "User",
          },
        },
      ]);
    });

    it("reports every refusal (duplicate + dangling on the same artifact)", () => {
      const v = baseArtifact({
        entities: [
          entity("Task", {
            owner: { type: { kind: "reference", entity: "Missing" } },
          }),
          entity("Task"),
        ],
      });
      const fails = failuresFor(v, (f) => f.code === "KST_ARTIFACT_COLLECTIONS_INVALID");
      expect(fails).toHaveLength(2);
      expect(
        fails
          .filter(
            (
              f,
            ): f is Extract<
              ArtifactAdmissionFailure,
              { code: "KST_ARTIFACT_COLLECTIONS_INVALID" }
            > => f.code === "KST_ARTIFACT_COLLECTIONS_INVALID",
          )
          .map((f) => f.repair.reason)
          .sort(),
      ).toEqual(["dangling-ref", "duplicate-name"]);
    });
  });

  describe("KST_ARGS_SCHEMA_INVALID — argsSchema prong", () => {
    function routeWithSchema(argsSchema: unknown): RouteEntry {
      return {
        path: "tasks:list",
        handler: { kind: "nf", partitionId: "nf", entryId: "n1", id: "n1" },
        envelope: sig("tasks:list"),
        params: [],
        projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
        // Cast: tests deliberately inject unusable store-shaped values past the
        // typed RouteEntry slot so admission's runtime grammar is exercised.
        argsSchema: argsSchema as RouteEntry["argsSchema"],
      };
    }

    const badSchemas: readonly { note: string; schema: unknown }[] = [
      { note: "not an object", schema: "string-schema" },
      { note: "array", schema: [] },
      { note: "null", schema: null },
      { note: "wrong type", schema: { type: "array", properties: {} } },
      { note: "missing properties", schema: { type: "object" } },
      { note: "properties is array", schema: { type: "object", properties: [] } },
      {
        note: "leaf type array",
        schema: { type: "object", properties: { x: { type: "array" } } },
      },
      {
        note: "required not array",
        schema: { type: "object", properties: { x: { type: "string" } }, required: "x" },
      },
      {
        note: "required member not a declared property",
        schema: {
          type: "object",
          properties: { x: { type: "string" } },
          required: ["y"],
        },
      },
    ];

    it.each(badSchemas)("refuses $note with fix-args-schema", ({ schema }) => {
      const v = baseArtifact({ routes: [routeWithSchema(schema)] });
      const fails = failuresFor(v, (f) => f.code === "KST_ARGS_SCHEMA_INVALID");
      expect(fails).toEqual([
        {
          code: "KST_ARGS_SCHEMA_INVALID",
          fault: "system",
          message: expect.any(String),
          repair: { id: "fix-args-schema", path: "tasks:list" },
        },
      ]);
    });

    it("admits every closed leaf type + optional required naming declared props", () => {
      const v = baseArtifact({
        routes: [
          routeWithSchema({
            type: "object",
            properties: {
              a: { type: "string" },
              b: { type: "number" },
              c: { type: "integer" },
              d: { type: "boolean" },
            },
            required: ["a", "c"],
          }),
        ],
      });
      expect(admitPreviewArtifact(v)).toEqual([]);
    });
  });

  describe("projection descriptor admission", () => {
    const projectionRoute: RouteEntry = {
      path: "tasks:move",
      handler: { kind: "module", module: "tasks.js", export: "move", id: "move" },
      envelope: sig("tasks:move"),
      params: ["id", "dest"],
      projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
    };
    const unknownProjectionVersion = AUTHORED_ARGUMENT_PROJECTION_VERSION + 1;
    const unknownProjectionRoute: RouteEntry = {
      ...projectionRoute,
      projectionVersion: unknownProjectionVersion,
    };
    const malformedProjectionRoutes: readonly (readonly [string, RouteEntry])[] = [
      [
        "absent params",
        {
          path: projectionRoute.path,
          handler: projectionRoute.handler,
          envelope: projectionRoute.envelope,
          projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
        },
      ],
      [
        "non-string params",
        {
          ...projectionRoute,
          params: [1, 2] as unknown as readonly string[],
        },
      ],
    ];

    it("admits a well-formed projectionVersion 1 route", () => {
      expect(admitPreviewArtifact(baseArtifact({ routes: [projectionRoute] }))).toEqual([]);
    });

    it("refuses an unknown projectionVersion at activation with KST_ARGUMENT_PROJECTION_VERSION_UNSUPPORTED", () => {
      expect(admitPreviewArtifact(baseArtifact({ routes: [unknownProjectionRoute] }))).toEqual([
        {
          code: "KST_ARGUMENT_PROJECTION_VERSION_UNSUPPORTED",
          fault: "system",
          message: expect.stringContaining(
            `unsupported projectionVersion ${unknownProjectionVersion}`,
          ),
        },
      ]);
    });

    it("defensively re-checks projectionVersion at use with the same coded shape", () => {
      expect(() =>
        moduleInvocationArguments(unknownProjectionRoute, {
          id: "T1",
          dest: "done",
        }),
      ).toThrowError(
        expect.objectContaining({
          code: "KST_ARGUMENT_PROJECTION_VERSION_UNSUPPORTED",
          fault: "system",
          message: expect.stringContaining(
            `unsupported projectionVersion ${unknownProjectionVersion}`,
          ),
        }),
      );
    });

    it.each(malformedProjectionRoutes)(
      "refuses projectionVersion 1 with %s at activation with own coded shape",
      (_note, route) => {
        const [failure] = admitPreviewArtifact(baseArtifact({ routes: [route] }));

        expect(failure).toMatchObject({
          code: "KST_ARGUMENT_PROJECTION_PARAMS_INVALID",
          fault: "system",
          message: expect.stringContaining("projection params are not a string array"),
        });
        expect(Object.hasOwn(failure!, "code")).toBe(true);
        expect(Object.hasOwn(failure!, "fault")).toBe(true);
      },
    );

    it.each(malformedProjectionRoutes)(
      "refuses projectionVersion 1 with %s at use with own coded shape",
      (_note, route) => {
        let thrown: unknown;
        try {
          moduleInvocationArguments(route, { id: "T1", dest: "done" });
        } catch (error) {
          thrown = error;
        }

        expect(thrown).toMatchObject({
          code: "KST_ARGUMENT_PROJECTION_PARAMS_INVALID",
          fault: "system",
          message: expect.stringContaining("projection params are not a string array"),
        });
        expect(Object.hasOwn(thrown as object, "code")).toBe(true);
        expect(Object.hasOwn(thrown as object, "fault")).toBe(true);
      },
    );

    it("refuses a module route missing projectionVersion before activation", () => {
      const route: RouteEntry = {
        path: projectionRoute.path,
        handler: projectionRoute.handler,
        envelope: projectionRoute.envelope,
      };

      expect(admitPreviewArtifact(baseArtifact({ routes: [route] }))).toEqual([
        {
          code: "KST_ARGUMENT_PROJECTION_VERSION_UNSUPPORTED",
          fault: "system",
          message: expect.stringContaining("missing required projectionVersion"),
        },
      ]);
    });

    it("defensively re-checks a missing projectionVersion at use", () => {
      const route: RouteEntry = {
        path: projectionRoute.path,
        handler: projectionRoute.handler,
        envelope: projectionRoute.envelope,
      };

      expect(() => moduleInvocationArguments(route, { id: "T1", dest: "done" })).toThrowError(
        expect.objectContaining({
          code: "KST_ARGUMENT_PROJECTION_VERSION_UNSUPPORTED",
          fault: "system",
          message: expect.stringContaining("missing required projectionVersion"),
        }),
      );
    });

    it("projects a bound ctx parameter from the payload, never request context", () => {
      const route: RouteEntry = {
        ...projectionRoute,
        params: ["ctx", "id", "dest"],
      };

      expect(
        moduleInvocationArguments(route, {
          ctx: "NOT_THE_CAPABILITY",
          id: "T1",
          dest: "done",
        }),
      ).toEqual(["NOT_THE_CAPABILITY", "T1", "done"]);
    });
  });
});

describe("artifact admission — native physical/entity correspondence", () => {
  const native = (): VersionArtifact =>
    baseArtifact({
      entities: [entity("User")],
      serverModules: { "app/main.js": "export const run = () => 1;\n" },
      serverPackages: [],
      serverTableEntities: { "public.user": "User" },
    });

  it("admits the exact generated-schema physical map", () => {
    expect(admitPreviewArtifact(native())).toEqual([]);
  });

  it.each([
    ["missing", {}],
    ["relabelled", { "public.user": "Account" }],
    ["extra", { "public.user": "User", "public.ghost": "User" }],
  ] as const)("refuses a %s native physical map before activation", (_note, map) => {
    expect(admitPreviewArtifact({ ...native(), serverTableEntities: map })).toContainEqual({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      message: expect.stringContaining("serverTableEntities"),
      repair: {
        id: "republish-version",
        params: {
          version: "blake3-admission-test",
          reason: "invalid-layout",
          module: "serverTableEntities",
        },
      },
    });
  });

  it("refuses two entity identities that collapse to one physical table", () => {
    const artifact = native();
    expect(
      admitPreviewArtifact({
        ...artifact,
        entities: [entity("User"), entity("user")],
        serverTableEntities: { "public.user": "User" },
      }),
    ).toContainEqual(
      expect.objectContaining({ code: "KST_SERVER_MODULE_UNAVAILABLE", fault: "system" }),
    );
  });
});

describe("activation — refused entity/schema swap leaves active version", () => {
  const TENANT = "tenant-admission";
  const TOKEN = "admission-test-bearer-0000";
  const BUDGETS: HostConfig["budgets"] = {
    allocPerRequest: 0,
    residueDeadlineMs: 2000,
  };
  const STUB_PG: HostConfig["pg"] = {
    host: "127.0.0.1",
    port: 5432,
    user: "u",
    password: "p",
    database: "d",
  };
  const STUB_PG_CLIENT: PgClient = {
    async query() {
      return { rows: [] };
    },
  };

  let root: string;
  let store: FsArtifactStore;
  const openHosts: ServerHost[] = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "karst-admission-"));
    store = new FsArtifactStore(root);
  });

  afterEach(async () => {
    for (const h of openHosts.splice(0)) await h.close();
    await rm(root, { recursive: true, force: true });
  });

  async function makeHost(): Promise<ServerHost> {
    const host = new ServerHost({
      tenantId: TENANT,
      artifactRoot: root,
      port: 0,
      pg: STUB_PG,
      authToken: TOKEN,
      budgets: BUDGETS,
      applicationDatabasePort: testApplicationDatabasePortForClient(STUB_PG_CLIENT),
    });
    openHosts.push(host);
    await host.listen();
    return host;
  }

  async function http(
    port: number,
    method: string,
    path: string,
  ): Promise<{ status: number; bodyJson: unknown }> {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method });
    const bodyText = await res.text();
    let bodyJson: unknown = undefined;
    if (bodyText !== "") {
      try {
        bodyJson = JSON.parse(bodyText);
      } catch {
        bodyJson = undefined;
      }
    }
    return { status: res.status, bodyJson };
  }

  it("KST_ARTIFACT_COLLECTIONS_INVALID refuse leaves prior version active", async () => {
    const good = baseArtifact({
      v: "v-good",
      tenantId: TENANT,
      entities: [entity("User")],
      routes: [],
    });
    const bad = baseArtifact({
      v: "v-bad-entity",
      tenantId: TENANT,
      entities: [entity("User"), entity("User")],
      routes: [],
    });
    expect(admitPreviewArtifact(good)).toEqual([]);
    expect(
      admitPreviewArtifact(bad).some((f) => f.code === "KST_ARTIFACT_COLLECTIONS_INVALID"),
    ).toBe(true);
    await store.publish(good);
    await store.publish(bad);

    const host = await makeHost();
    await host.activate(good.v);

    await expect(host.activate(bad.v)).rejects.toMatchObject({
      code: "KST_ARTIFACT_COLLECTIONS_INVALID",
      fault: "user",
      failures: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_ARTIFACT_COLLECTIONS_INVALID",
          repair: { id: "fix-entity-decl", reason: "duplicate-name", name: "User" },
        }),
      ]),
    });

    const health = await http(host.port(), "GET", "/health");
    expect(health.status).toBe(200);
    expect(health.bodyJson).toMatchObject({ ok: true, serving: good.v });
  });

  it("KST_ARGS_SCHEMA_INVALID refuse leaves prior version active", async () => {
    const nativeList = nativeModuleFields(
      "export function list() { return null; }",
      ["list"],
      "tasks.js",
    );
    const good = baseArtifact({
      v: "v-good-schema",
      tenantId: TENANT,
      routes: [
        {
          path: "tasks:list",
          handler: { kind: "module", module: "tasks.js", export: "list", id: "list" },
          envelope: sig("tasks:list"),
          ...nativeModuleProjection(),
          argsSchema: {
            type: "object",
            properties: { cursor: { type: "string" } },
          },
        },
      ],
      ...nativeList,
    });
    const bad = baseArtifact({
      v: "v-bad-schema",
      tenantId: TENANT,
      routes: [
        {
          path: "tasks:list",
          handler: { kind: "module", module: "tasks.js", export: "list", id: "list" },
          envelope: sig("tasks:list"),
          ...nativeModuleProjection(),
          // Unusable store-shaped value forced past the typed slot (KST_ARGS_SCHEMA_INVALID pin).
          argsSchema: { type: "array" } as unknown as RouteEntry["argsSchema"],
        },
      ],
      ...nativeList,
    });
    expect(admitPreviewArtifact(good)).toEqual([]);
    expect(admitPreviewArtifact(bad).some((f) => f.code === "KST_ARGS_SCHEMA_INVALID")).toBe(true);
    await store.publish(good);
    await store.publish(bad);

    const host = await makeHost();
    await host.activate(good.v);

    await expect(host.activate(bad.v)).rejects.toMatchObject({
      code: "KST_ARGS_SCHEMA_INVALID",
      fault: "system",
      failures: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_ARGS_SCHEMA_INVALID",
          repair: { id: "fix-args-schema", path: "tasks:list" },
        }),
      ]),
    });

    const health = await http(host.port(), "GET", "/health");
    expect(health.status).toBe(200);
    expect(health.bodyJson).toMatchObject({ ok: true, serving: good.v });
  });

  it("a failed disposal stops serving: /health names no version and the owner is told", async () => {
    const prior = baseArtifact({
      v: "v-prior",
      tenantId: TENANT,
      entities: [entity("User")],
      routes: [],
    });
    const next = baseArtifact({
      v: "v-next",
      tenantId: TENANT,
      entities: [entity("User"), entity("Team")],
      routes: [],
    });
    await store.publish(prior);
    await store.publish(next);
    const host = await makeHost();
    await host.activate(prior.v);
    host.operationServingAuthority().onRetire(() => {
      throw new Error("dispose failed");
    });
    const stops: unknown[] = [];
    host.onServingStopped((fault) => {
      stops.push(fault);
    });

    // The pointer moved to v-next before v-prior's disposal failed; neither can be pinned now.
    await expect(host.activate(next.v)).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
    });

    expect(stops).toEqual([expect.objectContaining({ code: "KST_SERVER_MODULE_UNAVAILABLE" })]);
    const health = await http(host.port(), "GET", "/health");
    expect(health.bodyJson).toMatchObject({ ok: true, serving: null });
    // A stopped host names no predecessor; admitting a successor refuses with its fault
    // before reading it.
    await expect(host.admitVerifiedRuntimeSuccessor({} as never)).rejects.toBe(stops[0]);
    openHosts.splice(openHosts.indexOf(host), 1);
    await expect(host.close()).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE" });
  });

  it("a disposal that fails while a later version activates refuses that activation", async () => {
    const first = baseArtifact({
      v: "v-first",
      tenantId: TENANT,
      entities: [entity("User")],
      routes: [],
    });
    const second = baseArtifact({
      v: "v-second",
      tenantId: TENANT,
      entities: [entity("User"), entity("Team")],
      routes: [],
    });
    const third = baseArtifact({
      v: "v-third",
      tenantId: TENANT,
      entities: [entity("User"), entity("Team"), entity("Org")],
      routes: [],
    });
    for (const artifact of [first, second, third]) await store.publish(artifact);
    const host = await makeHost();
    await host.activate(first.v);
    const serving = host.operationServingAuthority();
    const held = serving.pin();
    // v-first stays pinned across this switch, so nothing is disposed yet.
    await host.activate(second.v);
    let stopped!: () => void;
    const stopSeen = new Promise<void>((resolve) => {
      stopped = resolve;
    });
    host.onServingStopped(() => {
      stopped();
    });
    serving.onRetire(async (v) => {
      if (v === first.v) throw new Error("dispose failed");
      // v-second retires inside v-third's activation, after that activation's own stopped check.
      held.release();
      await stopSeen;
    });

    await expect(host.activate(third.v)).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
    });

    const health = await http(host.port(), "GET", "/health");
    expect(health.bodyJson).toMatchObject({ ok: true, serving: null });
    openHosts.splice(openHosts.indexOf(host), 1);
    await expect(host.close()).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE" });
  });
});

describe("interpreted server routes in selected admission", () => {
  const PACKAGE_MATERIAL = `b3:${"a".repeat(32)}`;

  function esmOnlyArtifact(routes?: VersionArtifact["routes"]): VersionArtifact {
    return {
      v: "esm-only",
      tenantId: "tenant-admission",
      emitterAbi: TEST_EMITTER_ABI,
      routes: routes ?? [
        {
          path: "add",
          handler: { kind: "module", module: "app/main.js", export: "add", id: "nf:decl:add@x" },
          envelope: sig("add"),
          params: ["x"],
          projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
        },
      ],
      residue: [],
      serverModules: { "app/main.js": "export const add = (x) => x + 1;\n" },
      serverPackages: ["zod"],
      serverPackageIdentity: "test-dependency-state",
      serverTableEntities: {},
      serverCollectionFacts: projectShape([]).collectionFacts,
      nfProto: new Uint8Array([1, 2, 3]),
    };
  }

  it("an ESM-only artifact admits with no interpreted server record", async () => {
    const artifact = esmOnlyArtifact();
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
      },
    });
    expect(selected.artifact.serverRecordId).toBeUndefined();
    expect(selected.artifact.routes.map((route) => route.handler.kind)).toEqual(["module"]);
  });

  it("refuses an interpreted route row carried by the image instead of its server record", async () => {
    // Interpreted routes are the record units' rows; an image `nf` row names an entry
    // no admitted record supplies.
    const artifact = esmOnlyArtifact([
      ...esmOnlyArtifact().routes,
      {
        path: "missing",
        handler: {
          kind: "nf",
          partitionId: "nf",
          entryId: "missing",
          id: "nf:decl:missing@x",
        },
        envelope: sig("missing"),
        params: [],
        projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
      },
    ]);
    await expect(
      admitSelectedArtifactForServing({
        artifact,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      failures: [
        expect.objectContaining({
          message: expect.stringContaining("interpreted-route-in-image"),
        }),
      ],
    });
  });
});
