import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHttpInvocationTransport } from "@karst/client-runtime";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { mintInvocationId } from "@karst/server-operation/host";
import { renderKarstMetadataDdl } from "@karst/db/shape";
import { expect, test } from "vitest";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { createPgDatabasePort } from "../src/database-port.js";
import { querySnapshotAttemptForHost, ServerHost } from "../src/host.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import {
  createOperationInvocationService,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";

test.each(["dynamic imports", "private helpers"] as const)(
  "%s own native transactions, query snapshots and rollback",
  async (composition) => {
    const tenantId = `dynamic-db-${globalThis.crypto.randomUUID()}`;
    const database = await openPostgresTestDatabase();
    const root = await mkdtemp(join(tmpdir(), "dynamic-db-live-"));
    let host: ServerHost | undefined;
    const table = `dynamic_items_${globalThis.crypto.randomUUID().replaceAll("-", "")}`;
    try {
      await database.exec(renderKarstMetadataDdl());
      await database.exec(INVOCATION_JOURNAL_DDL);
      const pins = { programId: `program:${tenantId}`, activationId: `activation:${tenantId}` };
      await database.exec(`create table public."${table}" (id uuid primary key, title text)`);
      // The caught-duplicate case needs a statement failure inside one collection operation.
      await database.exec(`create unique index on public."${table}" (title)`);
      const project = await deriveProject(
        [
          {
            path: "src/schema.tsx",
            source: `import {collection} from "karst/db";
        collection("${table}", {title: {type:"text", required:true}});`,
          },
          {
            path: "src/operations.tsx",
            source:
              composition === "private helpers"
                ? `
        import {GET} from "@solidjs/web/server-functions";
        import {create, remove, find, transaction} from "karst/db";
        async function record(mode: "create" | "remove" | "caught" | "grouped", id: string) {
          if (mode === "create") {
            const created = (await create({collection:"${table}",data:{title:"retained"}})).id;
            await find({collection:"${table}",limit:null});
            return created;
          }
          if (mode === "caught") {
            try { await create({collection:"${table}",data:{title:"retained"}}); } catch {}
            return (await create({collection:"${table}",data:{title:"after duplicate"}})).id;
          }
          if (mode === "grouped") {
            const kept = await transaction(async () => (await create({collection:"${table}",data:{title:"grouped"}})).id);
            await transaction(async () => {
              await create({collection:"${table}",data:{title:"grouped lost"}});
              throw new Error("the group fails");
            }).catch(() => undefined);
            return kept;
          }
          await remove({collection:"${table}",id});
          return id;
        }
        async function readItems(skipId?: string) {
          const rows = await find({collection:"${table}",limit:null,select:{id:true,title:true}});
          return rows.filter(row => row.id !== skipId);
        }
        export async function mutate(mode: "create" | "remove" | "caught" | "grouped", id: string, fail: boolean) {
          "use server";
          const value = await record(mode, id);
          if (fail) throw new Error("rollback requested");
          return value;
        }
        export const listItems = GET(async () => {
          "use server";
          const omitted = await readItems();
          const explicitUndefined = await readItems(undefined);
          const concrete = await readItems(omitted[0]?.id);
          return {omitted, explicitUndefined, concrete};
        });
      `
                : `
        import {GET} from "@solidjs/web/server-functions";
        export async function mutate(mode: "create" | "remove" | "caught" | "grouped", id: string, fail: boolean) {
          "use server";
          const db = await import("karst/db");
          let value = id;
          if (mode === "create") {
            value = (await db.create({collection:"${table}",data:{title:"retained"}})).id;
            await db.find({collection:"${table}",limit:null});
          } else if (mode === "caught") {
            try { await db.create({collection:"${table}",data:{title:"retained"}}); } catch {}
            value = (await db.create({collection:"${table}",data:{title:"after duplicate"}})).id;
          } else if (mode === "grouped") {
            value = await db.transaction(async () => (await db.create({collection:"${table}",data:{title:"grouped"}})).id);
            await db.transaction(async () => {
              await db.create({collection:"${table}",data:{title:"grouped lost"}});
              throw new Error("the group fails");
            }).catch(() => undefined);
          }
          else await db.remove({collection:"${table}",id});
          if (fail) throw new Error("rollback requested");
          return value;
        }
        export const listItems = GET(async () => {
          "use server";
          const db = await import("karst/db");
          return db.find({collection:"${table}",limit:null,select:{id:true,title:true}});
        });`,
          },
          {
            path: "src/App.tsx",
            source: `
        import {action,query} from "@solidjs/router";
        import {createMemo} from "solid-js";
        import {mutate,listItems} from "./operations";
        export const change = action(mutate);
        export const items = query(listItems,"dynamic-items");
        export function App() {const rows=createMemo(()=>items()); return <p>{JSON.stringify(rows())}</p>;}`,
          },
        ],
        // Analysis on: the capability rosters below are the derived ones.
        { routing: undefined, artifactPins: pins, effectsAnalysis: true },
      );
      const data = assembleNativeSolidDataOperations({
        operationReferences: project.nativeServerReferences!,
        queryReferences: project.nativeRouterQueryReferences!.serverReferences,
        queryCensus: project.nativeRouterQueries!,
        routerTree: deriveNativeRouterTreeFromWitness({
          witness: project.nativeSolidDataCompileWitness!,
          generatedRootEntrySlot: "src/App.tsx#App",
        }),
        routerActions: project.nativeRouterActions!,
      });
      const artifact = await buildAcceptedProjectArtifact({
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        project,
        tenantId,
        coordinate: { kind: "publication", versionId: tenantId, carrierPath: "src/App.tsx" },
        nativeSolidDataOperations: data,
      });
      const operations = decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations!);
      if (composition === "dynamic imports") {
        for (const route of artifact.routes) expect(route.capabilityImports ?? []).toEqual([]);
      } else {
        expect(artifact.routes.map((route) => route.path).sort()).toEqual([
          "src/operations.tsx/listItems",
          "src/operations.tsx/mutate",
        ]);
        expect(operations.serverReferences.map((reference) => reference.exportName).sort()).toEqual(
          ["listItems", "mutate"],
        );
        for (const route of artifact.routes) expect(route.handler.kind).toBe("module");
      }
      await new FsArtifactStore(root).publish(artifact);
      const reservation = createServer();
      await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
      const port = (reservation.address() as AddressInfo).port;
      await new Promise<void>((resolve) => reservation.close(() => resolve()));
      const origin = `http://127.0.0.1:${port}`;
      const perimeter = validateAnonymousPerimeterConfig({
        localAppId: `local-app:${tenantId}`,
        bindAddress: "127.0.0.1",
        advertisedBaseUrl: origin,
        origin,
        cors: { kind: "none" },
        zeroVehicle: "none",
      });
      if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
      let target: OperationInvocationService | undefined;
      const operationInvocation: OperationInvocationService = {
        invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
        owns: (reference, pinned) => target?.owns(reference, pinned) ?? false,
        invoke(...args) {
          if (!target) throw new Error("invocation not bound");
          return target.invoke(...args);
        },
      };
      const budgets = { allocPerRequest: 100_000_000, residueDeadlineMs: 2_000 };
      const next = new ServerHost({
        tenantId,
        artifactRoot: root,
        port,
        pg: database.config,
        authToken: "dynamic-db-test",
        budgets,
        runtimePackageMaterialIdentity: `b3:${"d".repeat(32)}`,
        artifactPins: pins,
        operationInvocation,
        applicationDatabasePort: database.port(),
        anonymousPerimeter: perimeter.ok,
        anonymousPerimeterRecordSink() {},
      });
      host = next;
      const serving = next.operationServingAuthority();
      let ordinal = 0;
      target = createOperationInvocationService({
        serving,
        runtime: createServerOperationRuntime({
          tenantId,
          serving,
          sessionStore: { currentSession: () => next.anonymousSessionIncarnation() },
          invocationStore: { currentHandle: () => undefined },
          journal: createInvocationJournalPg({
            database: createPgDatabasePort(database.pool),
            reportSystemFault() {},
          }),
          budgets,
          querySnapshotAttemptFor: (image) => querySnapshotAttemptForHost(next, image),
          mintInvocationId: () => mintInvocationId(`inv:${tenantId}:${++ordinal}`),
        }),
      });
      await next.listen();
      await next.activate(artifact.v);
      const transport = createHttpInvocationTransport({
        fetch: (input, init) => {
          const headers = new Headers(init.headers);
          headers.set("authorization", "Bearer dynamic-db-test");
          headers.set("sec-fetch-site", "same-origin");
          return fetch(`${origin}${input}`, { ...init, headers });
        },
      });
      const invoke = async (kind: "operation" | "query", args: readonly unknown[]) => {
        const reference = operations.serverReferences.find((row) => row.transport === kind)!;
        const accepted = await transport.acceptServerReference!({
          serverReferenceId: reference.serverReferenceId,
          transport: kind,
          args,
          signal: new AbortController().signal,
        });
        if (!accepted.ok) throw new Error(`native request refused: ${JSON.stringify(accepted)}`);
        return accepted.settlement;
      };
      const queryResult = (rows: readonly { id: string; title: string }[]) =>
        composition === "private helpers"
          ? { omitted: rows, explicitUndefined: rows, concrete: [] }
          : rows;
      const initial = await invoke("query", []);
      expect(initial, JSON.stringify(initial)).toMatchObject({
        status: "succeeded",
        result: queryResult([]),
      });
      const created = await invoke("operation", ["create", "", false]);
      expect(created, JSON.stringify(created)).toMatchObject({
        status: "succeeded",
        result: expect.any(String),
      });
      if (created.status !== "succeeded" || typeof created.result !== "string")
        throw new Error("create failed");
      const expected = [{ id: created.result, title: "retained" }];
      expect(await invoke("query", [])).toMatchObject({
        status: "succeeded",
        result: queryResult(expected),
      });
      expect(await invoke("operation", ["remove", created.result, true])).toMatchObject({
        status: "failed",
      });
      expect((await database.query(`select id,title from public."${table}"`)).rows).toEqual(
        expected,
      );
      expect(await invoke("query", [])).toMatchObject({
        status: "succeeded",
        result: queryResult(expected),
      });
      expect(await invoke("operation", ["remove", created.result, false])).toMatchObject({
        status: "succeeded",
        result: created.result,
      });
      expect((await database.query(`select id from public."${table}"`)).rows).toEqual([]);
      expect(await invoke("query", [])).toMatchObject({
        status: "succeeded",
        result: queryResult([]),
      });
      // Durable attempts: two operations in one invocation, then a caught duplicate whose
      // savepoint rollback keeps the invocation's later write and drops the duplicate, then an
      // authored `transaction` that commits beside one that rolls back.
      const again = await invoke("operation", ["create", "", false]);
      expect(again, JSON.stringify(again)).toMatchObject({
        status: "succeeded",
        result: expect.any(String),
      });
      const caught = await invoke("operation", ["caught", "", false]);
      expect(caught, JSON.stringify(caught)).toMatchObject({
        status: "succeeded",
        result: expect.any(String),
      });
      const grouped = await invoke("operation", ["grouped", "", false]);
      expect(grouped, JSON.stringify(grouped)).toMatchObject({
        status: "succeeded",
        result: expect.any(String),
      });
      expect(
        (await database.query(`select id,title from public."${table}" order by title`)).rows,
      ).toEqual([
        { id: caught.status === "succeeded" ? caught.result : "", title: "after duplicate" },
        { id: grouped.status === "succeeded" ? grouped.result : "", title: "grouped" },
        { id: again.status === "succeeded" ? again.result : "", title: "retained" },
      ]);
    } finally {
      await host?.close();
      await database.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);
