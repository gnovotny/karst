import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHttpInvocationTransport } from "@karst/client-runtime";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  ACTIVE_QUERY_KEYS_REVISION,
  encodeActiveQueryKeyRequest,
} from "@karst/server-operation/query";
import { mintInvocationId, type InvocationId } from "@karst/server-operation/host";
import { renderKarstMetadataDdl } from "@karst/db/shape";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { FsArtifactStore } from "../src/artifact-store.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import type { ArtifactPins, VersionArtifact } from "../src/artifact.js";
import { createPgDatabasePort } from "../src/database-port.js";
import { querySnapshotAttemptForHost, ServerHost } from "../src/host.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import {
  createOperationInvocationService,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";

const BUDGETS = {
  allocPerRequest: 100_000_000,
  residueDeadlineMs: 2_000,
} as const;
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"b".repeat(32)}`;
const AUTH_TOKEN = "unit-result-live-token";

type Settlement =
  | { readonly status: "succeeded"; readonly result: unknown }
  | { readonly status: "failed"; readonly fault: { readonly code: string } };

describe("native server callable unit result — pooled PostgreSQL", () => {
  let database: PostgresTestDatabase;
  let truth: Pool;
  let host: ServerHost;
  let root: string;
  let tenantId: string;
  let table: string;
  let quotedTable: string;
  let version: VersionArtifact;
  let restartHost: () => Promise<void>;
  const references = new Map<string, string>();
  let leafRouteId: string;
  const invocationIds: InvocationId[] = [];

  beforeAll(async () => {
    const suffix = globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    tenantId = `unit-live-${suffix}`;
    const entityName = `U${suffix}`;
    table = entityName.toLowerCase();
    quotedTable = `public."${table}"`;
    database = await openPostgresTestDatabase({ max: 4 });
    const config = database.config;
    const writer = database.pool;
    truth = new Pool({ ...config, max: 2 });
    await writer.query(renderKarstMetadataDdl());
    await writer.query(INVOCATION_JOURNAL_DDL);
    await writer.query(`
      create table ${quotedTable} (
        id uuid primary key,
        title text not null
      )
    `);

    const pins: ArtifactPins = Object.freeze({
      programId: `program:unit-live:${suffix}`,
      activationId: `activation:unit-live:${suffix}`,
    });
    const project = await deriveProject(
      [
        {
          path: "src/schema.tsx",
          source: `import { collection } from "karst/db";
export const ${entityName} = collection("${table}", {
  title: { type: "text", required: true },
});
`,
        },
        {
          path: "src/operations.tsx",
          source: `"use server";
"use esm";
import { drizzle } from "karst/db";
import { ${table} } from "karst/db/schema";
export async function seed(title: string): Promise<void> {
  await drizzle.insert(${table}).values({ title });
  if (title.endsWith("-rollback")) throw new Error("injected after write");
}
export async function seedNull(title: string): Promise<null> {
  await drizzle.insert(${table}).values({ title });
  return null;
}
export async function seedNested(title: string): Promise<{ readonly value: undefined }> {
  await drizzle.insert(${table}).values({ title });
  return { value: undefined };
}
export async function seedArray(title: string) {
  await drizzle.insert(${table}).values({ title });
  return [undefined];
}
`,
        },
        {
          path: "src/read-unit.tsx",
          source: `"use esm";
import { GET } from "@solidjs/web/server-functions";
export const readUnit = GET(async (key: string): Promise<void> => {
  "use server";
  if (key === "never") return;
});
`,
        },
        {
          path: "src/App.tsx",
          source: `import { action, query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { seed, seedArray, seedNested, seedNull } from "./operations";
import { readUnit } from "./read-unit";
export const seedAction = action(seed, "seed");
export const seedNullAction = action(seedNull, "seed-null");
export const seedNestedAction = action(seedNested, "seed-nested");
export const seedArrayAction = action(seedArray, "seed-array");
export const readUnitQuery = query(readUnit, "read-unit");
export function App() {
  const value = createMemo(() => readUnitQuery("key"));
  return <div>{String(value())}</div>;
}
`,
        },
      ],
      { routing: undefined, artifactPins: pins },
    );
    const operationFile = project.files.find((file) => file.path === "src/operations.tsx");
    if (
      operationFile === undefined ||
      project.nativeServerReferences === undefined ||
      project.nativeRouterQueryReferences === undefined ||
      project.nativeRouterQueries === undefined ||
      project.nativeSolidDataCompileWitness === undefined ||
      project.nativeRouterActions === undefined
    )
      throw new Error("native compiled operation derivation incomplete");
    const router = deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness,
      generatedRootEntrySlot: "src/App.tsx#App",
    });
    const nativeSolidDataOperations = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences,
      queryReferences: project.nativeRouterQueryReferences.serverReferences,
      queryCensus: project.nativeRouterQueries,
      routerTree: router,
      routerActions: project.nativeRouterActions,
    });
    version = await buildAcceptedProjectArtifact({
      project,
      tenantId,
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      coordinate: {
        kind: "publication",
        versionId: `unit-live-${suffix}`,
        carrierPath: operationFile.path,
      },
      nativeSolidDataOperations,
    });
    const encoded = version.nativeSolidDataOperations;
    if (encoded === undefined) throw new Error("expected native operation data");
    const operations = decodeNativeSolidDataOperations(encoded);
    for (const reference of operations.serverReferences) {
      references.set(`${reference.exportName}:${reference.transport}`, reference.serverReferenceId);
    }
    const leaves = operations.router.routes.filter((route) => route.children.length === 0);
    if (leaves.length !== 1) throw new Error("expected one generated leaf route");
    leafRouteId = leaves[0]!.routeId;

    root = await mkdtemp(join(tmpdir(), "unit-result-live-"));
    const store = new FsArtifactStore(root);
    await store.publish(version);
    const journal = createInvocationJournalPg({
      database: createPgDatabasePort(writer),
      reportSystemFault() {},
    });
    let invocationTarget: OperationInvocationService | undefined;
    const operationInvocation = Object.freeze({
      owns(reference, pinned) {
        return invocationTarget?.owns(reference, pinned) ?? false;
      },
      invoke(...args) {
        if (invocationTarget === undefined) {
          throw new Error("operation invocation used before binding");
        }
        return invocationTarget.invoke(...args);
      },
      invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
    } satisfies OperationInvocationService);
    // Keep one session across host reconstruction to exercise durable replay.
    // HTTP ingress captures this authority explicitly, including its absence.
    const session = Object.freeze({ sessionId: `session:${suffix}`, incarnation: 1 });
    const startHost = async (): Promise<void> => {
      host = new ServerHost({
        tenantId,
        artifactRoot: root,
        port: 0,
        pg: config,
        authToken: AUTH_TOKEN,
        budgets: BUDGETS,
        runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
        artifactPins: pins,
        operationInvocation,
        applicationDatabasePort: database.port(),
      });
      vi.spyOn(host, "anonymousSessionIncarnation").mockReturnValue(session);
      const serving = host.operationServingAuthority();
      invocationTarget = createOperationInvocationService({
        serving,
        runtime: createServerOperationRuntime({
          tenantId,
          serving,
          sessionStore: {
            currentSession: () => host.anonymousSessionIncarnation(),
          },
          invocationStore: { currentHandle: () => undefined },
          journal,
          budgets: BUDGETS,
          querySnapshotAttemptFor: (releaseImageId) =>
            querySnapshotAttemptForHost(host, releaseImageId),
          mintInvocationId: () => {
            const id = mintInvocationId(`inv:unit-live:${suffix}:${invocationIds.length + 1}`);
            invocationIds.push(id);
            return id;
          },
        }),
      });
      await host.listen();
      await host.activate(version.v);
    };
    restartHost = async () => {
      await host.close();
      invocationTarget = undefined;
      await startHost();
    };
    await startHost();
  }, 60_000);

  afterAll(async () => {
    await host?.close().catch(() => undefined);
    vi.restoreAllMocks();
    await truth
      ?.query(`delete from karst.request_records where "tenantId"=$1`, [tenantId])
      .catch(() => undefined);
    if (invocationIds.length > 0) {
      const ids = invocationIds.map(String);
      await truth
        ?.query(`delete from karst.invocation_attempts where "invocationId" = any($1::text[])`, [
          ids,
        ])
        .catch(() => undefined);
      await truth
        ?.query(`delete from karst.invocation_journal where "invocationId" = any($1::text[])`, [
          ids,
        ])
        .catch(() => undefined);
    }
    if (quotedTable !== undefined) {
      await truth?.query(`drop table if exists ${quotedTable}`).catch(() => undefined);
    }
    await truth?.end().catch(() => undefined);
    await database?.close().catch(() => undefined);
    if (root !== undefined) {
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  }, 30_000);

  const client = () =>
    createHttpInvocationTransport({
      fetch: (input, init) => {
        const headers = new Headers(init.headers);
        headers.set("authorization", `Bearer ${AUTH_TOKEN}`);
        headers.set("sec-fetch-site", "same-origin");
        return fetch(`http://127.0.0.1:${host.port()}${input}`, { ...init, headers });
      },
    });

  const reference = (exportName: string, transport = "operation"): string => {
    const id = references.get(`${exportName}:${transport}`);
    if (id === undefined) throw new Error(`missing ${transport} reference ${exportName}`);
    return id;
  };

  async function settle(
    exportName: string,
    title: string,
    options: {
      readonly transport?: "operation" | "query";
      readonly correlationToken?: string;
    } = {},
  ): Promise<Settlement> {
    const acceptance = await client().acceptServerReference!({
      serverReferenceId: reference(exportName, options.transport),
      ...(options.transport === undefined ? {} : { transport: options.transport }),
      args: [title],
      signal: new AbortController().signal,
      ...(options.correlationToken === undefined
        ? {}
        : { correlationToken: options.correlationToken }),
    });
    if (!acceptance.ok) throw new Error(`refused before acceptance: ${JSON.stringify(acceptance)}`);
    return (await acceptance.settlement) as Settlement;
  }

  async function titles(prefix: string): Promise<readonly string[]> {
    const rows = await truth.query(
      `select title from ${quotedTable} where title like $1 order by title`,
      [`${prefix}%`],
    );
    return rows.rows.map((row: { title: string }) => row.title);
  }

  it("commits a Promise<void> write and publishes undefined, distinct from explicit null", async () => {
    const unit = await settle("seed", "unit-commit");
    expect(unit).toEqual({
      status: "succeeded",
      invocationId: String(invocationIds.at(-1)),
      result: undefined,
    });
    expect(unit).toHaveProperty("result", undefined);

    const explicitNull = await settle("seedNull", "null-commit");
    expect(explicitNull).toMatchObject({ status: "succeeded", result: null });

    const published = await fetch(
      `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(reference("seed"))}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${AUTH_TOKEN}`,
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
          "x-server-function-format": "8",
          "x-server-function-instance": "unit-live",
        },
        body: JSON.stringify(["unit-wire"]),
      },
    );
    expect(published.status).toBe(200);
    expect(published.headers.get("x-karst-unit-result")).toBe("1");
    expect(published.headers.has("x-server-function-error")).toBe(false);
    expect(await published.text()).toBe("");

    expect(await titles("unit-commit")).toEqual(["unit-commit"]);
    expect(await titles("null-commit")).toEqual(["null-commit"]);
    expect(await titles("unit-wire")).toEqual(["unit-wire"]);
  }, 30_000);

  it("publishes a single-flight unit result as {data} without value and restores undefined", async () => {
    const activeKeys = encodeActiveQueryKeyRequest({
      revision: ACTIVE_QUERY_KEYS_REVISION,
      leafRouteId,
      matches: [{ routeId: leafRouteId, params: {} }],
      keys: [],
    });
    if (activeKeys === undefined) throw new Error("active-key request must encode");
    const flightHeaders = {
      authorization: `Bearer ${AUTH_TOKEN}`,
      "sec-fetch-site": "same-origin",
      referer: `http://127.0.0.1:${host.port()}/`,
      "x-single-flight": "true",
      [ACTIVE_QUERY_KEYS_HEADER]: activeKeys,
    };
    const published = await fetch(
      `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(reference("seed"))}`,
      {
        method: "POST",
        headers: {
          ...flightHeaders,
          "content-type": "application/json",
          "x-server-function-format": "8",
          "x-server-function-instance": "unit-live",
        },
        body: JSON.stringify(["unit-flight-wire"]),
      },
    );
    const text = await published.text();
    expect(published.status, text).toBe(200);
    expect(published.headers.get("x-single-flight")).toBe("true");
    expect(published.headers.get("x-karst-unit-result")).toBe("1");
    expect(JSON.parse(text)).toEqual({ data: {} });

    const flightClient = createHttpInvocationTransport({
      fetch: (input, init) => {
        const headers = new Headers(init.headers);
        for (const [name, value] of Object.entries(flightHeaders)) headers.set(name, value);
        return fetch(`http://127.0.0.1:${host.port()}${input}`, { ...init, headers });
      },
    });
    const acceptance = await flightClient.acceptServerReference!({
      serverReferenceId: reference("seed"),
      transport: "operation",
      args: ["unit-flight"],
      signal: new AbortController().signal,
    });
    if (!acceptance.ok) throw new Error(`refused: ${JSON.stringify(acceptance)}`);
    const settled = (await acceptance.settlement) as Settlement;
    expect(settled).toMatchObject({ status: "succeeded" });
    expect(settled).toHaveProperty("result", undefined);
    expect(await titles("unit-flight")).toEqual(["unit-flight", "unit-flight-wire"]);
  }, 30_000);

  it("rolls back a Promise<void> write with its authored rejection", async () => {
    const rolledBack = await settle("seed", "unit-rollback");
    expect(rolledBack).toMatchObject({
      status: "failed",
      fault: {
        code: "KST_UNCAUGHT_THROW",
        fault: "user",
        thrown: "Error: injected after write",
        repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
      },
    });
    expect(await titles("unit-rollback")).toEqual([]);
  }, 30_000);

  it("commits an explicit undefined record field without losing its presence", async () => {
    const nested = await settle("seedNested", "nested-undefined");
    expect(nested).toMatchObject({ status: "succeeded", result: { value: undefined } });
    if (nested.status !== "succeeded") throw new Error("nested result did not commit");
    expect(Object.hasOwn(nested.result as object, "value")).toBe(true);
    expect(await titles("nested-undefined")).toEqual(["nested-undefined"]);
  }, 30_000);

  it("refuses an undefined array element and rolls back its write", async () => {
    const invalid = await settle("seedArray", "array-undefined");
    expect(invalid).toMatchObject({
      status: "failed",
      fault: {
        code: "KST_SERVER_RESULT_NOT_TRANSPORTABLE",
        fault: "user",
        repair: {
          id: "return-plain-data",
          params: { operation: "seedArray", path: "result[0]", type: "undefined" },
        },
      },
    });
    expect(await titles("array-undefined")).toEqual([]);
  }, 30_000);

  it("replays unit and pre-change value rows from the PostgreSQL journal after host restart", async () => {
    // A pre-change row holds value-domain bytes only; explicit null writes
    // exactly those bytes, pinned here as a literal.
    const cases = [
      ["seed", "unit-replay", "karst.server-operation.v1/unit\n", undefined],
      ["seedNull", "null-replay", "karst.server-operation.v1/value\nnull", null],
    ] as const;
    const tokens = new Map<string, string>();
    for (const [exportName, title, encodedResult, result] of cases) {
      const token = globalThis.crypto.randomUUID().replace(/-/g, "");
      tokens.set(title, token);
      const first = await settle(exportName, title, { correlationToken: token });
      expect(first).toEqual({
        status: "succeeded",
        invocationId: String(invocationIds.at(-1)),
        result,
      });
      const row = await truth.query(
        `select phase, "encodedResult" from karst.invocation_journal where "invocationId"=$1`,
        [String(invocationIds.at(-1))],
      );
      expect(row.rows).toEqual([{ phase: "settled", encodedResult }]);
    }

    await restartHost();
    for (const [exportName, title, , result] of cases) {
      const resolution = await client().resolveServerReference!({
        serverReferenceId: reference(exportName),
        transport: "operation",
        args: [title],
        signal: new AbortController().signal,
        correlationToken: tokens.get(title)!,
      });
      if (resolution.state !== "response" || !resolution.acceptance.ok) {
        throw new Error(`replay refused: ${JSON.stringify(resolution)}`);
      }
      const replayed = (await resolution.acceptance.settlement) as Settlement;
      expect(replayed, title).toMatchObject({ status: "succeeded" });
      expect(replayed, title).toHaveProperty("result", result);
      expect(await titles(title)).toEqual([title]);
    }
  }, 60_000);
});
