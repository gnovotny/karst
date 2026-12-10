import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { decodeNativeSolidDataOperations } from "@karst/atlas";
import {
  encodeSubmissionCorrelationHeader,
  SUBMISSION_CORRELATION_HEADER,
} from "@karst/client-runtime/invocation-transport";
import {
  mintInvocationId,
  type InvocationId,
  type JournalPort,
} from "@karst/server-operation/host";
import { mintRowId, renderKarstMetadataDdl } from "@karst/db/shape";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { FsArtifactStore } from "../src/artifact-store.js";
import type { ArtifactPins, VersionArtifact } from "../src/artifact.js";
import { createPgDatabasePort } from "../src/database-port.js";
import { ServerHost } from "../src/host.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import {
  createOperationInvocationService,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import {
  createServerOperationRuntime,
  type RuntimeServing,
} from "../src/server-operation-runtime.js";
import { USER_ASSERTION_HEADER } from "../src/user-assertion-protocol.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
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
const DEFAULT_DUE = "2026-03-04T05:06:07.123Z";
const EXPLICIT_DUE = "2027-08-09T10:11:12.345Z";
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;
const DUPLICATE_ROW_ID = "00000000-0000-4000-8000-0000000000d1";

describe("application callers — pooled PostgreSQL", () => {
  let database: PostgresTestDatabase;
  let writer: Pool;
  let truth: Pool;
  let host: ServerHost;
  let root: string;
  let tenantId: string;
  let entityName: string;
  let table: string;
  let quotedTable: string;
  let serverReferenceId: string;
  let whoReferenceId: string;
  const signer = createUserAssertionSigner("runtime-live-project");
  let failFirstWhoModule = true;
  let image: string;
  let version: VersionArtifact;
  let pins: ArtifactPins;
  let exactAuthorityBeforeActivation: unknown;
  let legacyTransactAttempt = vi.fn(() => undefined);
  let injectCommittedAmbiguity = false;
  let injectFailedSettlement = false;
  let ambiguousCommitReturns = 0;
  let failedSettlementReturns = 0;
  let moduleInvocations = 0;
  let failFirstRecoveryModule = true;
  let fixedInvocationId: InvocationId | undefined;
  let keepReferenceId: string;
  let injectRecordWriteFailure = false;
  let bindInvocationTarget: (() => void) | undefined;
  let restartHost: (() => Promise<void>) | undefined;
  const preparedIds: string[][] = [];
  const invocationIds: InvocationId[] = [];

  beforeAll(async () => {
    const suffix = globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    tenantId = `t5-live-${suffix}`;
    entityName = `T${suffix}`;
    table = entityName.toLowerCase();
    quotedTable = `public."${table}"`;
    database = await openPostgresTestDatabase({ max: 4 });
    const config = database.config;
    writer = database.pool;
    truth = new Pool({ ...config, max: 2 });
    await writer.query(renderKarstMetadataDdl());
    await writer.query(INVOCATION_JOURNAL_DDL);
    await writer.query(`
      create table ${quotedTable} (
        id uuid primary key,
        title text not null,
        due timestamptz not null
      )
    `);

    pins = Object.freeze({
      programId: `program:t5-live:${suffix}`,
      activationId: `activation:t5-live:${suffix}`,
    });
    const versionId = `t5-live-${suffix}`;
    const project = await deriveProject(
      [
        {
          path: "src/schema.tsx",
          source: `import { collection } from "karst/db";
export const ${entityName} = collection("${table}", {
  title: { type: "text", required: true },
  due: { type: "date", default: ${Date.parse("2026-03-04T05:06:07.123Z")} },
});
`,
        },
        {
          path: "src/operations.tsx",
          source: `"use server";
"use esm";
import { drizzle } from "karst/db";
import { ${table} } from "karst/db/schema";
import { eq } from "drizzle-orm";
import { redirect } from "@solidjs/web";
export async function keep(raw: string): Promise<string> {
  "use autocommit";
  await drizzle.insert(${table}).values({ title: raw + "-0" });
  await drizzle.insert(${table}).values({ title: raw + "-1" });
  if (raw.endsWith("-throw")) throw new Error("after two creates");
  if (raw.endsWith("-redirect")) throw redirect("/after");
  if (raw.endsWith("-encoding")) return Symbol("no transport") as unknown as string;
  if (raw.endsWith("-stopped")) {
    while ((await drizzle.select().from(${table}).where(eq(${table}.title, raw + "-go"))).length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  return raw;
}
import { currentUser } from "karst/auth";
export async function whoRecovers(raw: string): Promise<string> {
  return raw + ":" + (currentUser()?.id ?? "signed-out");
}
export async function write(raw: string): Promise<string> {
  if (raw.startsWith("operation-aborted-")) {
    if (raw === "operation-aborted-write") await drizzle.insert(${table}).values({ title: raw + "-0" });
    try {
      await drizzle.select().from(${table}).where(eq(${table}.id, "not-a-uuid"));
    } catch {
      if (raw === "operation-aborted-redirect") throw redirect("/error");
      if (raw !== "operation-aborted-next") return "caught";
    }
    await drizzle.insert(${table}).values({ title: raw + "-0" });
    return raw;
  }
  if (raw.startsWith("operation-rows-")) {
    const selection = { id: ${table}.id, title: ${table}.title };
    const titles = [0, 1, 2].map((index) => raw + "-" + index);
    if (raw === "operation-rows-empty") {
      await drizzle.insert(${table}).values(titles.slice(3).map((title) => ({ title })));
      return raw;
    }
    const inserted = raw === "operation-rows-literal"
      ? await drizzle.insert(${table}).values([
          { title: titles[0] },
          { title: titles[1] },
          { title: titles[2] },
        ]).returning(selection)
      : raw === "operation-rows-caught"
        ? await drizzle.insert(${table}).values([
            { id: ${JSON.stringify(DUPLICATE_ROW_ID)}, title: titles[0] },
            { id: ${JSON.stringify(DUPLICATE_ROW_ID)}, title: titles[1] },
          ]).then(() => "inserted", () => "caught")
      : raw === "operation-rows-duplicate"
        ? await drizzle.insert(${table}).values([
            { id: ${JSON.stringify(DUPLICATE_ROW_ID)}, title: titles[0] },
            { id: ${JSON.stringify(DUPLICATE_ROW_ID)}, title: titles[1] },
          ]).returning(selection)
        : await drizzle.insert(${table}).values(titles.map((title) => ({ title }))).returning(selection);
    return JSON.stringify(inserted);
  }
  if (raw === "operation-recovery") {
    await drizzle.insert(${table}).values({ title: raw + "-0" });
    await drizzle.insert(${table}).values({ title: raw + "-1" });
    return raw;
  }
  await drizzle.insert(${table}).values({
    title: raw,
    ...(raw === "operation-explicit-date" ? { due: new Date(${JSON.stringify(EXPLICIT_DUE)}) } : {}),
  });
  if (raw === "operation-rollback") throw new Error("injected post-packet failure");
  return raw;
}
export async function nativeRows(rows, fail) {
  const first = rows[0];
  const second = rows[1];
  await drizzle.insert(${table}).values({
    ...first,
    ...(first.due === undefined ? {} : { due: new Date(first.due) }),
  });
  await drizzle.insert(${table}).values({
    ...second,
    ...(second.due === undefined ? {} : { due: new Date(second.due) }),
  });
  if (fail) throw new Error("after native packets");
  return "inserted-two";
}
`,
        },
        {
          path: "src/App.tsx",
          source: `import { action } from "@solidjs/router";
import { keep, whoRecovers, write } from "./operations";
export const writeAction = action(write, "write");
export const keepAction = action(keep, "keep");
export const whoRecoversAction = action(whoRecovers, "who-recovers");
export function App() { return <div>live</div>; }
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
    const nativeSolidDataOperations = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences,
      queryReferences: project.nativeRouterQueryReferences.serverReferences,
      queryCensus: project.nativeRouterQueries,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness: project.nativeSolidDataCompileWitness,
        generatedRootEntrySlot: "src/App.tsx#App",
      }),
      routerActions: project.nativeRouterActions,
    });
    version = await buildPartitionedVersionArtifact({
      project,
      tenantId,
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        modulePath: operationFile.path,
        imports: operationFile.imports,
        serverOperations: project.serverOperations,
        nativeSolidDataOperations,
        publication: { versionId, carrierPath: operationFile.path },
      },
    });
    const encoded = version.nativeSolidDataOperations;
    if (encoded === undefined) throw new Error("expected native operation data");
    const references = decodeNativeSolidDataOperations(encoded).serverReferences;
    const referenceTo = (name: string) => {
      const row = references.find((candidate) => candidate.exportName === name);
      if (row === undefined) throw new Error(`no native operation reference ${name}`);
      return row.serverReferenceId;
    };
    whoReferenceId = referenceTo("whoRecovers");
    serverReferenceId = referenceTo("write");
    keepReferenceId = referenceTo("keep");

    root = await mkdtemp(join(tmpdir(), "t5-server-operation-live-"));
    const store = new FsArtifactStore(root);
    await store.publish(version);
    image = await store.imageOf(tenantId, version.v);
    const physicalJournal = createInvocationJournalPg({
      database: createPgDatabasePort(writer),
      reportSystemFault() {},
    });
    legacyTransactAttempt = vi.fn();
    const journal: JournalPort = {
      accept: physicalJournal.accept.bind(physicalJournal),
      claimCorrelation: physicalJournal.claimCorrelation!.bind(physicalJournal),
      resolveCorrelation: physicalJournal.resolveCorrelation!.bind(physicalJournal),
      openAttempt: physicalJournal.openAttempt.bind(physicalJournal),
      transactAttempt(invocationId, fence, work) {
        legacyTransactAttempt();
        return physicalJournal.transactAttempt(invocationId, fence, work);
      },
      rollbackAttempt: physicalJournal.rollbackAttempt.bind(physicalJournal),
      settle(invocationId, outcome) {
        if (injectFailedSettlement && outcome.kind === "failed" && failedSettlementReturns === 0) {
          failedSettlementReturns += 1;
          return Promise.resolve({ ok: false as const, reason: "adapter-failure" as const });
        }
        return physicalJournal.settle(invocationId, outcome);
      },
      get: physicalJournal.get.bind(physicalJournal),
      recover: physicalJournal.recover.bind(physicalJournal),
    };
    let invocationTarget: OperationInvocationService | undefined;
    const operationInvocation = Object.freeze({
      owns(reference, pinned) {
        return invocationTarget?.owns(reference, pinned) ?? false;
      },
      invoke(request, pinned, queryRefresh, correlation, resolveOnly, _session, requestUrl, me) {
        if (invocationTarget === undefined) {
          throw new Error("operation invocation used before binding");
        }
        // This fixture's runtime owns its session through `sessionStore`.
        return invocationTarget.invoke(
          request,
          pinned,
          queryRefresh,
          correlation,
          resolveOnly,
          undefined,
          requestUrl,
          me,
        );
      },
      invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
    } satisfies OperationInvocationService);
    const startHost = async (): Promise<void> => {
      host = new ServerHost({
        tenantId,
        artifactRoot: root,
        port: 0,
        pg: config,
        authToken: "t5-live-token",
        budgets: BUDGETS,
        runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
        artifactPins: pins,
        operationInvocation,
        applicationDatabasePort: database.port(),
        userAssertion: createUserAssertionVerifier(signer.verification),
      });
      const hostServing = host.operationServingAuthority();
      exactAuthorityBeforeActivation = hostServing.applicationTransactionFor?.(image as never);
      const serving: RuntimeServing = {
        ...hostServing,
        applicationTransactionFor(releaseImageId) {
          const authority = hostServing.applicationTransactionFor?.(releaseImageId);
          if (authority === undefined) return undefined;
          return {
            ...authority,
            writeStage: {
              ...authority.writeStage,
              writeIn(transaction, prepared) {
                if (injectRecordWriteFailure) throw new Error("record write failed");
                return authority.writeStage.writeIn(transaction, prepared);
              },
            },
            runner: {
              ...authority.runner,
              async transactInvocationAttempt(invocationId, fence, work) {
                const result = await authority.runner.transactInvocationAttempt(
                  invocationId,
                  fence,
                  work,
                );
                if (
                  injectCommittedAmbiguity &&
                  ambiguousCommitReturns === 0 &&
                  result.ok &&
                  result.value.kind === "committed"
                ) {
                  ambiguousCommitReturns += 1;
                  return { ok: false as const, reason: "adapter-failure" as const };
                }
                return result;
              },
            },
          };
        },
        async invokeModule(input) {
          moduleInvocations += 1;
          const ids: string[] = [];
          preparedIds.push(ids);
          const value = await hostServing.invokeModule!({
            ...input,
            ...(input.databaseQuery === undefined
              ? {}
              : {
                  databaseQuery: async (packet) => {
                    if (packet.operation.kind === "insert") {
                      ids.push(String(packet.operation.values["id"]));
                    } else if (packet.operation.kind === "insert-rows") {
                      ids.push(...packet.operation.rows.map((row) => String(row.values["id"])));
                    }
                    return input.databaseQuery!(packet);
                  },
                }),
          });
          if (input.args[0] === "operation-recovery" && failFirstRecoveryModule) {
            failFirstRecoveryModule = false;
            throw new Error("first recovery attempt rolls back after compiled writes");
          }
          if (input.args[0] === "who-recovery" && failFirstWhoModule) {
            failFirstWhoModule = false;
            throw new Error("first attempt rolls back so a restart must recover it");
          }
          return value;
        },
      };
      bindInvocationTarget = () => {
        invocationTarget = createOperationInvocationService({
          serving,
          runtime: createServerOperationRuntime({
            tenantId,
            serving,
            sessionStore: {
              currentSession: () => ({ sessionId: `session:${suffix}`, incarnation: 1 }),
            },
            invocationStore: { currentHandle: () => undefined },
            journal,
            budgets: BUDGETS,
            mintInvocationId: () => {
              const id =
                fixedInvocationId ??
                mintInvocationId(`inv:t5-live:${suffix}:${invocationIds.length + 1}`);
              if (!invocationIds.includes(id)) invocationIds.push(id);
              return id;
            },
          }),
        });
      };
      bindInvocationTarget();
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

  it("commits and rolls back real native Drizzle packets with their request records", async () => {
    const committed = [0, 1].map((index) => ({
      id: globalThis.crypto.randomUUID(),
      title: `native-commit-${index}`,
      ...(index === 0 ? { due: EXPLICIT_DUE } : {}),
    }));
    const success = await fetch(`http://127.0.0.1:${host.port()}/src/operations.tsx/nativeRows`, {
      method: "POST",
      headers: {
        authorization: "Bearer t5-live-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ rows: committed, fail: false }),
    });
    const successBody = await success.json();
    expect(success.status, JSON.stringify(successBody)).toBe(200);
    expect(successBody).toMatchObject({ ok: true, value: "inserted-two" });

    const rolledBack = [0, 1].map((index) => ({
      id: globalThis.crypto.randomUUID(),
      title: `native-rollback-${index}`,
    }));
    const failure = await fetch(`http://127.0.0.1:${host.port()}/src/operations.tsx/nativeRows`, {
      method: "POST",
      headers: {
        authorization: "Bearer t5-live-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ rows: rolledBack, fail: true }),
    });
    expect(failure.status).toBe(400);
    expect(await failure.json()).toMatchObject({
      ok: false,
      code: "KST_UNCAUGHT_THROW",
      fault: "user",
    });

    const missingRequired = await fetch(
      `http://127.0.0.1:${host.port()}/src/operations.tsx/nativeRows`,
      {
        method: "POST",
        headers: {
          authorization: "Bearer t5-live-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          rows: [
            { id: globalThis.crypto.randomUUID() },
            { id: globalThis.crypto.randomUUID(), title: "unused-after-missing" },
          ],
          fail: false,
        }),
      },
    );
    const missingBody = await missingRequired.json();
    expect(missingRequired.status).toBe(400);
    expect(missingBody).toMatchObject({
      ok: false,
      code: "KST_REQUIRED_FIELD_MISSING",
      fault: "user",
    });

    const constraintFailure = await fetch(
      `http://127.0.0.1:${host.port()}/src/operations.tsx/nativeRows`,
      {
        method: "POST",
        headers: {
          authorization: "Bearer t5-live-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          rows: [
            { id: committed[0]!.id, title: "native-duplicate" },
            { id: globalThis.crypto.randomUUID(), title: "unused-after-constraint" },
          ],
          fail: false,
        }),
      },
    );
    const constraintBody = await constraintFailure.json();
    expect(constraintFailure.status).toBe(500);
    // Primary-key collisions retain the structured physical-database fault.
    expect(constraintBody).toMatchObject({
      ok: false,
      code: "KST_DATABASE_EXECUTION_FAILED",
      fault: "system",
    });

    const data = await truth.query(
      `select title, due from ${quotedTable} where title = any($1::text[]) order by title`,
      [
        [
          ...[...committed, ...rolledBack].map((row) => row.title),
          "unused-after-missing",
          "native-duplicate",
          "unused-after-constraint",
        ],
      ],
    );
    expect(data.rows).toEqual([
      { title: "native-commit-0", due: new Date(EXPLICIT_DUE) },
      { title: "native-commit-1", due: new Date(DEFAULT_DUE) },
    ]);
    const records = await truth.query(
      `select outcome, "substrateTxn"
         from karst.request_records
        where "tenantId"=$1 and route='src/operations.tsx/nativeRows'
        order by outcome`,
      [tenantId],
    );
    expect(records.rows).toEqual([
      { outcome: "aborted:KST_DATABASE_EXECUTION_FAILED", substrateTxn: null },
      { outcome: "ok", substrateTxn: expect.objectContaining({ kind: "pg-lsn" }) },
      { outcome: "rejected:KST_REQUIRED_FIELD_MISSING", substrateTxn: null },
      { outcome: "rejected:KST_UNCAUGHT_THROW", substrateTxn: null },
    ]);
  }, 30_000);

  it("commits or rolls back operation packet data with exact-image request/attempt state", async () => {
    expect(exactAuthorityBeforeActivation).toBeUndefined();
    expect(
      host.operationServingAuthority().applicationTransactionFor?.(image as never),
    ).toMatchObject({ runner: expect.any(Object), writeStage: expect.any(Object) });
    const invoke = async (title: string): Promise<Response> =>
      fetch(
        `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(serverReferenceId)}`,
        {
          method: "POST",
          headers: {
            authorization: "Bearer t5-live-token",
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
            "x-server-function-format": "8",
            "x-server-function-instance": "karst",
          },
          body: JSON.stringify([title]),
        },
      );

    injectCommittedAmbiguity = true;
    const success = await invoke("operation-commit");
    const successBody = await success.json();
    expect(success.status, JSON.stringify(successBody)).toBe(200);
    expect(successBody).toBe("operation-commit");
    injectCommittedAmbiguity = false;
    const explicitDate = await invoke("operation-explicit-date");
    expect(explicitDate.status).toBe(200);
    expect(await explicitDate.json()).toBe("operation-explicit-date");
    const failure = await invoke("operation-rollback");
    expect(failure.status).toBe(400);
    expect(await failure.json()).toMatchObject({
      code: "KST_UNCAUGHT_THROW",
      fault: "user",
      thrown: "Error: injected post-packet failure",
      repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
    });

    expect(legacyTransactAttempt).not.toHaveBeenCalled();
    expect(ambiguousCommitReturns).toBe(1);
    const data = await truth.query(
      `select title, due from ${quotedTable}
        where title = any($1::text[])
        order by title`,
      [["operation-commit", "operation-explicit-date", "operation-rollback"]],
    );
    expect(data.rows).toEqual([
      { title: "operation-commit", due: new Date(DEFAULT_DUE) },
      { title: "operation-explicit-date", due: new Date(EXPLICIT_DUE) },
    ]);
    const records = await truth.query(
      `select "requestId", outcome, "substrateTxn"
         from karst.request_records
        where "requestId" = any($1::text[])
        order by "requestId"`,
      [invocationIds.map(String)],
    );
    expect(records.rows).toEqual(
      invocationIds.slice(0, 2).map((invocationId) => ({
        requestId: String(invocationId),
        outcome: "ok",
        substrateTxn: expect.objectContaining({ kind: "pg-lsn" }),
      })),
    );
    const attempts = await truth.query(
      `select "invocationId", status
         from karst.invocation_attempts
        where "invocationId" = any($1::text[])
        order by "invocationId"`,
      [invocationIds.map(String)],
    );
    expect(attempts.rows).toEqual([
      { invocationId: String(invocationIds[0]), status: "committed" },
      { invocationId: String(invocationIds[1]), status: "committed" },
      { invocationId: String(invocationIds[2]), status: "rolled-back" },
    ]);
  }, 30_000);

  it("recovers a confirmed PostgreSQL rollback with identical IDs and replays its terminal outcome across host restarts", async () => {
    const invocationId = mintInvocationId(`inv:t5-live:${tenantId}:recovery`);
    fixedInvocationId = invocationId;
    injectFailedSettlement = true;
    failedSettlementReturns = 0;
    const moduleBaseline = moduleInvocations;
    const preparedBaseline = preparedIds.length;
    const invoke = (): Promise<Response> =>
      fetch(
        `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(serverReferenceId)}`,
        {
          method: "POST",
          headers: {
            authorization: "Bearer t5-live-token",
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
            "x-server-function-format": "8",
            "x-server-function-instance": "karst",
          },
          body: JSON.stringify(["operation-recovery"]),
        },
      );

    try {
      const first = await invoke();
      expect(first.status).toBe(500);
      expect(await first.json()).toMatchObject({
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        fault: "system",
      });
      await expect(
        truth.query(`select title from ${quotedTable} where title like 'operation-recovery-%'`),
      ).resolves.toMatchObject({ rows: [] });

      const failedHost = host;
      injectFailedSettlement = false;
      ambiguousCommitReturns = 0;
      injectCommittedAmbiguity = true;
      await restartHost!();
      expect(host).not.toBe(failedHost);
      const recovered = await invoke();
      const recoveredBody = await recovered.json();
      expect(recovered.status, JSON.stringify(recoveredBody)).toBe(200);
      expect(recoveredBody).toBe("operation-recovery");
      expect(ambiguousCommitReturns).toBe(1);

      const recoveredHost = host;
      await restartHost!();
      expect(host).not.toBe(recoveredHost);
      const terminal = await invoke();
      expect(terminal.status).toBe(200);
      expect(await terminal.json()).toBe("operation-recovery");
      expect(moduleInvocations - moduleBaseline).toBe(2);
      expect(preparedIds.slice(preparedBaseline)).toEqual([
        [mintRowId(invocationId, 0), mintRowId(invocationId, 1)],
        [mintRowId(invocationId, 0), mintRowId(invocationId, 1)],
      ]);

      await expect(
        truth.query(
          `select id, title from ${quotedTable}
          where title like 'operation-recovery-%'
          order by title`,
        ),
      ).resolves.toMatchObject({
        rows: [
          { id: mintRowId(invocationId, 0), title: "operation-recovery-0" },
          { id: mintRowId(invocationId, 1), title: "operation-recovery-1" },
        ],
      });
      await expect(
        truth.query(
          `select fence, status from karst.invocation_attempts
          where "invocationId"=$1 order by fence`,
          [String(invocationId)],
        ),
      ).resolves.toMatchObject({
        rows: [
          { fence: 1, status: "rolled-back" },
          { fence: 2, status: "committed" },
        ],
      });
      await expect(
        truth.query(
          `select phase, "committedFence", "terminalKind", "terminalFence"
           from karst.invocation_journal where "invocationId"=$1`,
          [String(invocationId)],
        ),
      ).resolves.toMatchObject({
        rows: [
          {
            phase: "settled",
            committedFence: 2,
            terminalKind: "succeeded",
            terminalFence: null,
          },
        ],
      });
    } finally {
      fixedInvocationId = undefined;
      injectFailedSettlement = false;
      injectCommittedAmbiguity = false;
    }
  }, 30_000);

  it("runs a recovered invocation as the user of the request that drives it", async () => {
    fixedInvocationId = mintInvocationId(`inv:t5-live:${tenantId}:who-recovery`);
    injectFailedSettlement = true;
    failedSettlementReturns = 0;
    const invoke = (): Promise<Response> =>
      fetch(`http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(whoReferenceId)}`, {
        method: "POST",
        headers: {
          authorization: "Bearer t5-live-token",
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
          "x-server-function-format": "8",
          "x-server-function-instance": "karst",
          [USER_ASSERTION_HEADER]: signer.mint(
            {
              sub: "user:ada",
              sid: "s",
              name: "Ada",
              email: "ada@example.test",
              platformRole: null,
              roles: [],
            },
            Date.now(),
          ),
        },
        body: JSON.stringify(["who-recovery"]),
      });
    try {
      const first = await invoke();
      expect(first.status).toBe(500);
      expect(await first.json()).toMatchObject({
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        fault: "system",
      });

      injectFailedSettlement = false;
      await restartHost!();
      const recovered = await invoke();
      const body = await recovered.json();
      expect(recovered.status, JSON.stringify(body)).toBe(200);
      expect(body).toBe("who-recovery:user:ada");
      // The retransmit opened a second attempt: it re-ran, it did not replay a stored result.
      await expect(
        truth.query(
          `select fence, status from karst.invocation_attempts
          where "invocationId"=$1 order by fence`,
          [String(fixedInvocationId)],
        ),
      ).resolves.toMatchObject({
        rows: [
          { fence: 1, status: "rolled-back" },
          { fence: 2, status: "committed" },
        ],
      });
    } finally {
      fixedInvocationId = undefined;
      injectFailedSettlement = false;
    }
  }, 30_000);

  describe("immediate server function", () => {
    const tokenOf = (raw: string): string =>
      createHash("sha256").update(raw).digest("hex").slice(0, 32);
    const invokeKeep = (raw: string): Promise<Response> =>
      fetch(`http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(keepReferenceId)}`, {
        method: "POST",
        headers: {
          authorization: "Bearer t5-live-token",
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
          "x-server-function-format": "8",
          "x-server-function-instance": "karst",
          [SUBMISSION_CORRELATION_HEADER]: encodeSubmissionCorrelationHeader(tokenOf(raw))!,
        },
        body: JSON.stringify([raw]),
      });
    const keptTitles = async (raw: string): Promise<readonly string[]> =>
      (
        await truth.query(`select title from ${quotedTable} where title like $1 order by title`, [
          `${raw}-%`,
        ])
      ).rows.map((row: { title: string }) => row.title);
    const journalRow = async (id: InvocationId) =>
      (
        await truth.query(
          `select "phase", "terminalKind", "terminalFence", "terminalFault", "committedFence"
           from karst.invocation_journal where "invocationId" = $1`,
          [id],
        )
      ).rows[0];
    const attemptStatuses = async (id: InvocationId) =>
      (
        await truth.query(
          `select "status" from karst.invocation_attempts where "invocationId" = $1 order by "fence"`,
          [id],
        )
      ).rows.map((row: { status: string }) => row.status);

    const lastInvocation = (): InvocationId => invocationIds.at(-1)!;

    it("commits each write alone, then its result", async () => {
      const raw = "immediate-ok";
      const response = await invokeKeep(raw);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toBe(raw);
      expect(await keptTitles(raw)).toEqual([`${raw}-0`, `${raw}-1`]);
      expect(await journalRow(lastInvocation())).toMatchObject({
        terminalKind: "succeeded",
        committedFence: 1,
      });
    }, 30_000);

    it("a throw after two creates keeps both, and a retransmission never runs it again", async () => {
      const raw = "immediate-throw";
      const first = await invokeKeep(raw);
      const id = lastInvocation();
      expect(first.status).toBe(400);
      const body = await first.json();
      expect(body).toMatchObject({
        code: "KST_UNCAUGHT_THROW",
        thrown: "Error: after two creates",
      });
      expect(await keptTitles(raw)).toEqual([`${raw}-0`, `${raw}-1`]);
      expect(await journalRow(id)).toMatchObject({
        terminalKind: "kept-writes",
        terminalFence: 1,
        committedFence: null,
      });
      expect(await attemptStatuses(id)).toEqual(["open"]);

      const baseline = moduleInvocations;
      const again = await invokeKeep(raw);
      expect(again.status).toBe(first.status);
      expect(await again.json()).toEqual(body);
      expect(moduleInvocations).toBe(baseline);
      expect(await keptTitles(raw)).toEqual([`${raw}-0`, `${raw}-1`]);
    }, 30_000);

    it("a thrown redirect keeps both writes", async () => {
      const raw = "immediate-redirect";
      const response = await invokeKeep(raw);
      await response.text();
      expect(await keptTitles(raw)).toEqual([`${raw}-0`, `${raw}-1`]);
      expect(await journalRow(lastInvocation())).toMatchObject({ terminalKind: "succeeded" });
    }, 30_000);

    it("keeps both when its result does not cross", async () => {
      const raw = "immediate-encoding";
      const response = await invokeKeep(raw);
      // A Symbol does not clone out of the Worker; the author changes the return value.
      expect(await response.json()).toMatchObject({
        code: "KST_SERVER_RESULT_NOT_TRANSPORTABLE",
        fault: "user",
        repair: { id: "return-plain-data", params: { path: "result", type: "symbol" } },
      });
      expect(await keptTitles(raw)).toEqual([`${raw}-0`, `${raw}-1`]);
      expect(await journalRow(lastInvocation())).toMatchObject({ terminalKind: "kept-writes" });
    }, 30_000);

    it("keeps both when its result write fails", async () => {
      const raw = "immediate-record";
      injectRecordWriteFailure = true;
      try {
        const response = await invokeKeep(raw);
        const id = lastInvocation();
        expect(await response.json()).toMatchObject({
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          fault: "system",
        });
        expect(await keptTitles(raw)).toEqual([`${raw}-0`, `${raw}-1`]);
        expect(await journalRow(id)).toMatchObject({
          terminalKind: "kept-writes",
          committedFence: null,
        });
        expect(await attemptStatuses(id)).toEqual(["open"]);
      } finally {
        injectRecordWriteFailure = false;
      }
    }, 30_000);

    it("a lost run makes a later join report outcome-unknown, and its late end changes nothing", async () => {
      const raw = "immediate-stopped";
      const running = invokeKeep(raw);
      await vi.waitFor(async () => expect(await keptTitles(raw)).toHaveLength(2), {
        timeout: 20_000,
      });
      const id = lastInvocation();

      // A successor holds its own running set over the same journal and image, as after a kill.
      bindInvocationTarget!();
      const fault = {
        code: "KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN",
        fault: "system",
        repair: { id: "check-kept-writes", params: { invocationId: id, fence: 1 } },
      };
      const joined = await invokeKeep(raw);
      expect(joined.status).toBe(500);
      expect(await joined.json()).toMatchObject(fault);
      const settled = await journalRow(id);
      expect(settled).toMatchObject({
        terminalKind: "outcome-unknown",
        terminalFence: 1,
        committedFence: null,
      });

      // The lost run ends after all: its result write refuses and the terminal stands.
      await truth.query(`insert into ${quotedTable} (id, title, due) values ($1, $2, now())`, [
        globalThis.crypto.randomUUID(),
        `${raw}-go`,
      ]);
      const late = await running;
      expect(await late.json()).toMatchObject(fault);
      expect(await journalRow(id)).toEqual(settled);
      expect(await keptTitles(raw)).toEqual([`${raw}-0`, `${raw}-1`, `${raw}-go`]);
    }, 60_000);
  });

  it("refuses KST_REQUEST_TRANSACTION_ABORTED when a caught native statement aborted the transaction", async () => {
    const invoke = (raw: string): Promise<Response> =>
      fetch(
        `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(serverReferenceId)}`,
        {
          method: "POST",
          headers: {
            authorization: "Bearer t5-live-token",
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
            "x-server-function-format": "8",
            "x-server-function-instance": "karst",
          },
          body: JSON.stringify([raw]),
        },
      );
    // The failed select has no savepoint. After a write the write does not commit; without one
    // the attempt would otherwise commit as a silent ROLLBACK.
    for (const raw of ["operation-aborted-write", "operation-aborted-read"]) {
      const response = await invoke(raw);
      const body = await response.json();
      expect([response.status, body], raw).toEqual([
        500,
        {
          ok: false,
          code: "KST_REQUEST_TRANSACTION_ABORTED",
          fault: "user",
          message: expect.any(String),
          repair: { id: "isolate-failed-statement" },
        },
      ]);
      const invocationId = invocationIds.at(-1)!;
      await expect(
        truth.query(`select status from karst.invocation_attempts where "invocationId"=$1`, [
          String(invocationId),
        ]),
      ).resolves.toMatchObject({ rows: [{ status: "rolled-back" }] });
    }
    // A statement after the caught failure refuses KST_REQUEST_TRANSACTION_ABORTED itself, without reaching PostgreSQL.
    const next = await invoke("operation-aborted-next");
    expect([next.status, await next.json()]).toEqual([
      500,
      {
        ok: false,
        code: "KST_REQUEST_TRANSACTION_ABORTED",
        fault: "user",
        message: expect.any(String),
        repair: { id: "isolate-failed-statement" },
      },
    ]);
    // A thrown redirect discards the attempt's writes, so it is answered, as the export does.
    const redirected = await invoke("operation-aborted-redirect");
    expect([redirected.status, redirected.headers.get("x-karst-redirect")]).toEqual([
      200,
      "302 /error",
    ]);
    await expect(
      truth.query(`select title from ${quotedTable} where title like 'operation-aborted-%'`),
    ).resolves.toMatchObject({ rows: [] });
  }, 30_000);

  it("commits ordered multi-row inserts and rolls back a failing row list", async () => {
    const invoke = (raw: string): Promise<Response> =>
      fetch(
        `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(serverReferenceId)}`,
        {
          method: "POST",
          headers: {
            authorization: "Bearer t5-live-token",
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
            "x-server-function-format": "8",
            "x-server-function-instance": "karst",
          },
          body: JSON.stringify([raw]),
        },
      );
    const stored = async (raw: string) =>
      (
        await truth.query(
          `select id, title from ${quotedTable} where title like $1 order by title`,
          [`${raw}-%`],
        )
      ).rows;

    // A literal and a computed row list commit the same ordered, deterministic rows.
    for (const raw of ["operation-rows-literal", "operation-rows-computed"]) {
      const response = await invoke(raw);
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      const invocationId = invocationIds.at(-1)!;
      const expected = [0, 1, 2].map((index) => ({
        id: mintRowId(invocationId, index),
        title: `${raw}-${index}`,
      }));
      expect(JSON.parse(body as string)).toEqual(expected);
      expect(preparedIds.at(-1)).toEqual(expected.map((row) => row.id));
      await expect(stored(raw)).resolves.toEqual(expected);
    }

    // The second row's primary-key collision fails the attempt and rolls back the first row.
    const duplicate = await invoke("operation-rows-duplicate");
    expect(duplicate.status).toBe(500);
    expect(await duplicate.json()).toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          component: "physical-database",
          phase: "translate",
          reason: "primary-key-collision",
        },
      },
    });
    await expect(stored("operation-rows-duplicate")).resolves.toEqual([]);

    // The second row's collision aborted the transaction: catching it and returning normally
    // refuses KST_REQUEST_TRANSACTION_ABORTED, and the first row does not commit.
    const caught = await invoke("operation-rows-caught");
    expect(caught.status).toBe(500);
    expect(await caught.json()).toMatchObject({
      code: "KST_REQUEST_TRANSACTION_ABORTED",
      fault: "user",
      repair: { id: "isolate-failed-statement" },
    });
    await expect(stored("operation-rows-caught")).resolves.toEqual([]);

    const empty = await invoke("operation-rows-empty");
    expect(empty.status).toBe(400);
    expect(await empty.json()).toMatchObject({
      ok: false,
      code: "KST_EMPTY_INSERT",
      fault: "user",
      repair: { id: "skip-empty-insert" },
    });
  }, 30_000);
});
