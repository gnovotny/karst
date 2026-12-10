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

test("native HTTP tuples preserve omitted and undefined rest slots through the compiled worker", async () => {
  const tenantId = `optional-args-${globalThis.crypto.randomUUID()}`;
  const database = await openPostgresTestDatabase();
  const root = await mkdtemp(join(tmpdir(), "optional-args-live-"));
  let host: ServerHost | undefined;
  try {
    await database.exec(renderKarstMetadataDdl());
    await database.exec(INVOCATION_JOURNAL_DDL);
    const pins = { programId: `program:${tenantId}`, activationId: `activation:${tenantId}` };
    const project = await deriveProject(
      [
        {
          path: "src/App.tsx",
          source: `
import { action, query } from "@solidjs/router";
import { createMemo } from "solid-js";
export function inspectSlot(name: string, ...rest: (string | undefined)[]) {
  "use server";
  return { count: 1 + rest.length, name, missing: rest[0] === undefined, value: rest[0] ?? null };
}
export const inspectAction = action(inspectSlot);
export const inspectQuery = query(inspectSlot, "optional-slots");
export function App() {
  const result = createMemo(() => inspectQuery("new"));
  return <div>{String(result())}</div>;
}`,
        },
      ],
      { routing: undefined, artifactPins: pins },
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
      authToken: "optional-args-test",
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
        headers.set("authorization", "Bearer optional-args-test");
        headers.set("sec-fetch-site", "same-origin");
        return fetch(`${origin}${input}`, { ...init, headers });
      },
    });
    for (const kind of ["operation", "query"] as const) {
      const reference = operations.serverReferences.find((row) => row.transport === kind)!;
      for (const [args, expected] of [
        [["new"], { count: 1, name: "new", missing: true, value: null }],
        [["new", undefined], { count: 2, name: "new", missing: true, value: null }],
        [["rename", "p1"], { count: 2, name: "rename", missing: false, value: "p1" }],
      ] as const) {
        const accepted = await transport.acceptServerReference!({
          serverReferenceId: reference.serverReferenceId,
          transport: kind,
          args,
          signal: new AbortController().signal,
        });
        expect(accepted.ok).toBe(true);
        if (!accepted.ok) throw new Error(`native request refused: ${JSON.stringify(accepted)}`);
        expect(await accepted.settlement).toMatchObject({ status: "succeeded", result: expected });
      }
    }
  } finally {
    await host?.close();
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
