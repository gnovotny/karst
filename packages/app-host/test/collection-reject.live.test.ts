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
import { ServerHost } from "../src/host.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import {
  createOperationInvocationService,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";

test("worker collection rejection survives durable replay and native HTTP settlement", async () => {
  const suffix = globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const tenantId = `collection-reject-${suffix}`;
  const table = `reject_task_${suffix}`;
  const crowd = `reject_crowd_${suffix}`;
  const picks = `reject_pick_${suffix}`;
  const rowId = globalThis.crypto.randomUUID();
  const database = await openPostgresTestDatabase();
  const root = await mkdtemp(join(tmpdir(), "collection-reject-live-"));
  let host: ServerHost | undefined;
  try {
    await database.exec(renderKarstMetadataDdl());
    await database.exec(INVOCATION_JOURNAL_DDL);
    await database.exec(
      `create table public."${table}" (id uuid primary key, done boolean not null, hits double precision)`,
    );
    await database.query(`insert into public."${table}" (id,done) values ($1,false)`, [rowId]);
    // 501 relationship targets: one more than relationshipOptions returns.
    await database.exec(`create table public."${crowd}" (id uuid primary key, name text)`);
    await database.exec(
      `insert into public."${crowd}" (id,name) select gen_random_uuid(), 'Member ' || i from generate_series(1, 501) as i`,
    );
    await database.exec(`create table public."${picks}" (id uuid primary key, "memberId" uuid)`);
    const pins = { programId: `program:${tenantId}`, activationId: `activation:${tenantId}` };
    const project = await deriveProject(
      [
        {
          path: "src/schema.tsx",
          source: `import { collection } from "karst/db";
        export const Tasks = collection("${table}", { done: { type: "boolean", required: true }, hits: { type: "number" } });
        export const Crowd = collection("${crowd}", { name: { type: "text" } }, { title: "name" });
        export const Picks = collection("${picks}", { member: { type: "relationship", collection: "${crowd}" } });`,
        },
        {
          path: "src/operations.tsx",
          source: `import { update, remove, relationshipOptions } from "karst/db";
        export async function updateTask(id: string, done: string) {
          "use server";
          await update({ collection: "${table}", id, data: { done: { value: undefined } } });
          return true;
        }
        export async function updateMissingTask(id: string) {
          "use server";
          await update({ collection: "${table}", id, data: { done: false } });
          return true;
        }
        export async function incrementMissingTask(id: string) {
          "use server";
          await update({ collection: "${table}", id, data: { hits: { $inc: 1 } } });
          return true;
        }
        export async function updateStaleTask(id: string) {
          "use server";
          await update({ collection: "${table}", id, where: { done: { equals: true } }, data: { done: false } });
          return true;
        }
        export async function removeMissingTask(id: string) {
          "use server";
          await remove({ collection: "${table}", id });
          return true;
        }
        export async function memberOptions() {
          "use server";
          return relationshipOptions({ collection: "${picks}", field: "memberId" });
        }`,
        },
        {
          path: "src/App.tsx",
          source: `import { action, useAction } from "@solidjs/router";
        import { updateTask, updateMissingTask, incrementMissingTask, updateStaleTask, removeMissingTask, memberOptions } from "./operations";
        export const updateTaskAction = action(updateTask, "update-task");
        export const updateMissingTaskAction = action(updateMissingTask, "update-missing-task");
        export const incrementMissingTaskAction = action(incrementMissingTask, "increment-missing-task");
        export const updateStaleTaskAction = action(updateStaleTask, "update-stale-task");
        export const removeMissingTaskAction = action(removeMissingTask, "remove-missing-task");
        export const memberOptionsAction = action(memberOptions, "member-options");
        export function App() { const update = useAction(updateTaskAction);
          const updateMissing = useAction(updateMissingTaskAction);
          const incrementMissing = useAction(incrementMissingTaskAction);
          const updateStale = useAction(updateStaleTaskAction);
          const removeMissing = useAction(removeMissingTaskAction);
          const options = useAction(memberOptionsAction);
          return <div><button onClick={() => update("id", "bad")}>Update</button>
            <button onClick={() => updateMissing("id")}>Missing</button>
            <button onClick={() => incrementMissing("id")}>Increment missing</button>
            <button onClick={() => updateStale("id")}>Stale</button>
            <button onClick={() => removeMissing("id")}>Remove missing</button>
            <button onClick={() => options()}>Options</button></div>; }`,
        },
      ],
      { routing: undefined, artifactPins: pins },
    );
    if (
      !project.nativeServerReferences ||
      !project.nativeRouterQueryReferences ||
      !project.nativeRouterQueries ||
      !project.nativeSolidDataCompileWitness ||
      !project.nativeRouterActions
    )
      throw new Error("native witness missing");
    const data = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences,
      queryReferences: project.nativeRouterQueryReferences.serverReferences,
      queryCensus: project.nativeRouterQueries,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness: project.nativeSolidDataCompileWitness,
        generatedRootEntrySlot: "src/App.tsx#App",
      }),
      routerActions: project.nativeRouterActions,
    });
    const artifact = await buildAcceptedProjectArtifact({
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      project,
      tenantId,
      coordinate: { kind: "publication", versionId: tenantId, carrierPath: "src/operations.tsx" },
      nativeSolidDataOperations: data,
    });
    const reference = decodeNativeSolidDataOperations(
      artifact.nativeSolidDataOperations!,
    ).serverReferences.find(
      (row) => row.exportName === "updateTask" && row.transport === "operation",
    )!;
    const missingReference = decodeNativeSolidDataOperations(
      artifact.nativeSolidDataOperations!,
    ).serverReferences.find(
      (row) => row.exportName === "updateMissingTask" && row.transport === "operation",
    )!;
    const incrementReference = decodeNativeSolidDataOperations(
      artifact.nativeSolidDataOperations!,
    ).serverReferences.find(
      (row) => row.exportName === "incrementMissingTask" && row.transport === "operation",
    )!;
    const staleReference = decodeNativeSolidDataOperations(
      artifact.nativeSolidDataOperations!,
    ).serverReferences.find(
      (row) => row.exportName === "updateStaleTask" && row.transport === "operation",
    )!;
    const removeReference = decodeNativeSolidDataOperations(
      artifact.nativeSolidDataOperations!,
    ).serverReferences.find(
      (row) => row.exportName === "removeMissingTask" && row.transport === "operation",
    )!;
    const optionsReference = decodeNativeSolidDataOperations(
      artifact.nativeSolidDataOperations!,
    ).serverReferences.find(
      (row) => row.exportName === "memberOptions" && row.transport === "operation",
    )!;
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
    let target: OperationInvocationService;
    const operationInvocation: OperationInvocationService = {
      invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
      owns: (ref, pinned) => target.owns(ref, pinned),
      invoke: (...args) => target.invoke(...args),
    };
    host = new ServerHost({
      tenantId,
      artifactRoot: root,
      port,
      pg: database.config,
      authToken: "collection-reject-test",
      budgets: { allocPerRequest: 100_000_000, residueDeadlineMs: 2_000 },
      runtimePackageMaterialIdentity: `b3:${"d".repeat(32)}`,
      artifactPins: pins,
      operationInvocation,
      applicationDatabasePort: database.port(),
      anonymousPerimeter: perimeter.ok,
      anonymousPerimeterRecordSink() {},
    });
    const activeHost = host;
    let calls = 0;
    let ordinal = 0;
    const authority = activeHost.operationServingAuthority();
    const serving = {
      ...authority,
      invokeModule: async (input: Parameters<NonNullable<typeof authority.invokeModule>>[0]) => {
        calls += 1;
        return authority.invokeModule!(input);
      },
    };
    const bind = () =>
      createOperationInvocationService({
        serving,
        runtime: createServerOperationRuntime({
          tenantId,
          serving,
          sessionStore: { currentSession: () => activeHost.anonymousSessionIncarnation() },
          invocationStore: { currentHandle: () => undefined },
          journal: createInvocationJournalPg({
            database: createPgDatabasePort(database.pool),
            reportSystemFault() {},
          }),
          budgets: { allocPerRequest: 100_000_000, residueDeadlineMs: 2_000 },
          mintInvocationId: () => mintInvocationId(`inv:${tenantId}:${++ordinal}`),
        }),
      });
    target = bind();
    await activeHost.listen();
    await activeHost.activate(artifact.v);
    const wires: { status: number; payload: unknown; invocationId: string | null }[] = [];
    const client = createHttpInvocationTransport({
      fetch: async (input, init) => {
        const headers = new Headers(init.headers);
        headers.set("authorization", "Bearer collection-reject-test");
        headers.set("sec-fetch-site", "same-origin");
        const response = await fetch(`${origin}${input}`, { ...init, headers });
        wires.push({
          status: response.status,
          payload: await response.clone().json(),
          invocationId: response.headers.get("x-karst-invocation-id"),
        });
        return response;
      },
    });
    const diagnostic = {
      code: "KST_COLLECTION_OPERATION_INVALID",
      fault: "user",
      message: "KST_COLLECTION_OPERATION_INVALID: invalid-value",
      repair: {
        id: "correct-collection-operation",
        params: {
          reason: "invalid-value",
          operation: "update",
          collection: table,
          path: "options.data.done.value",
        },
      },
    };
    const input = {
      serverReferenceId: reference.serverReferenceId,
      args: [rowId, "bad"],
      correlationToken: "c".repeat(32),
      signal: new AbortController().signal,
    };
    const accepted = await client.acceptServerReference!(input);
    expect(accepted).toMatchObject({ ok: true });
    if (!accepted.ok) throw new Error(`expected accepted rejection: ${JSON.stringify(accepted)}`);
    const expected = { status: "failed", invocationId: accepted.invocationId, fault: diagnostic };
    expect(wires[0]).toEqual({
      status: 400,
      payload: { ok: false, ...diagnostic },
      invocationId: accepted.invocationId,
    });
    expect(await accepted.settlement).toEqual(expected);
    expect(calls).toBe(1);
    // A fresh runtime and SQL journal adapter must reconstruct the terminal without rerunning its worker.
    target = bind();
    const replay = await client.resolveServerReference!({ ...input, transport: "operation" });
    expect(replay.state).toBe("response");
    if (replay.state !== "response" || !replay.acceptance.ok)
      throw new Error("expected replayed acceptance");
    expect(await replay.acceptance.settlement).toEqual(expected);
    expect(wires[1]).toEqual(wires[0]);
    expect(calls).toBe(1);
    const missingId = globalThis.crypto.randomUUID();
    const missingDiagnostic = {
      code: "KST_WRITE_TARGET_STALE",
      fault: "user",
      message: "KST_WRITE_TARGET_STALE",
      repair: {
        id: "refresh-row-and-retry",
        params: { op: "update", entity: table, id: missingId },
      },
    };
    const missingInput = {
      ...input,
      serverReferenceId: missingReference.serverReferenceId,
      args: [missingId],
      correlationToken: "d".repeat(32),
    };
    const missingAccepted = await client.acceptServerReference!(missingInput);
    if (!missingAccepted.ok)
      throw new Error(`expected accepted missing row: ${JSON.stringify(missingAccepted)}`);
    const missingExpected = {
      status: "failed",
      invocationId: missingAccepted.invocationId,
      fault: missingDiagnostic,
    };
    expect(wires[2]).toEqual({
      status: 409,
      payload: { ok: false, ...missingDiagnostic },
      invocationId: missingAccepted.invocationId,
    });
    expect(await missingAccepted.settlement).toEqual(missingExpected);
    target = bind();
    const missingReplay = await client.resolveServerReference!({
      ...missingInput,
      transport: "operation",
    });
    if (missingReplay.state !== "response" || !missingReplay.acceptance.ok)
      throw new Error("expected missing-row replay");
    expect(await missingReplay.acceptance.settlement).toEqual(missingExpected);
    expect(wires[3]).toEqual(wires[2]);
    expect(calls).toBe(2);
    const removeInput = {
      ...missingInput,
      serverReferenceId: removeReference.serverReferenceId,
      correlationToken: "e".repeat(32),
    };
    const removeDiagnostic = {
      ...missingDiagnostic,
      repair: {
        id: "refresh-row-and-retry",
        params: { op: "remove", entity: table, id: missingId },
      },
    };
    const removeAccepted = await client.acceptServerReference!(removeInput);
    if (!removeAccepted.ok)
      throw new Error(`expected accepted missing remove: ${JSON.stringify(removeAccepted)}`);
    const removeExpected = {
      status: "failed",
      invocationId: removeAccepted.invocationId,
      fault: removeDiagnostic,
    };
    expect(wires[4]).toEqual({
      status: 409,
      payload: { ok: false, ...removeDiagnostic },
      invocationId: removeAccepted.invocationId,
    });
    expect(await removeAccepted.settlement).toEqual(removeExpected);
    target = bind();
    const removeReplay = await client.resolveServerReference!({
      ...removeInput,
      transport: "operation",
    });
    if (removeReplay.state !== "response" || !removeReplay.acceptance.ok)
      throw new Error("expected missing-remove replay");
    expect(await removeReplay.acceptance.settlement).toEqual(removeExpected);
    expect(wires[5]).toEqual(wires[4]);
    expect(calls).toBe(3);
    // relationshipOptions above 500 targets: the typed KST_RELATIONSHIP_OPTIONS_TOO_MANY refusal, not a KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN system fault.
    const optionsInput = {
      serverReferenceId: optionsReference.serverReferenceId,
      args: [],
      correlationToken: "f".repeat(32),
      signal: new AbortController().signal,
    };
    const optionsDiagnostic = {
      code: "KST_RELATIONSHIP_OPTIONS_TOO_MANY",
      fault: "user",
      message:
        "KST_RELATIONSHIP_OPTIONS_TOO_MANY: More than 500 relationship options; narrow the list or use another filter.",
      repair: { id: "narrow-relationship-options", params: { collection: crowd, limit: 500 } },
    };
    const optionsAccepted = await client.acceptServerReference!(optionsInput);
    if (!optionsAccepted.ok)
      throw new Error(`expected accepted options refusal: ${JSON.stringify(optionsAccepted)}`);
    const optionsExpected = {
      status: "failed",
      invocationId: optionsAccepted.invocationId,
      fault: optionsDiagnostic,
    };
    expect(wires[6]).toEqual({
      status: 400,
      payload: { ok: false, ...optionsDiagnostic },
      invocationId: optionsAccepted.invocationId,
    });
    expect(await optionsAccepted.settlement).toEqual(optionsExpected);
    target = bind();
    const optionsReplay = await client.resolveServerReference!({
      ...optionsInput,
      transport: "operation",
    });
    if (optionsReplay.state !== "response" || !optionsReplay.acceptance.ok)
      throw new Error("expected options replay");
    expect(await optionsReplay.acceptance.settlement).toEqual(optionsExpected);
    expect(wires[7]).toEqual(wires[6]);
    expect(calls).toBe(4);
    // A guard that stops matching an existing row is the same durable refusal as a missing row.
    const staleInput = {
      ...missingInput,
      serverReferenceId: staleReference.serverReferenceId,
      args: [rowId],
      correlationToken: "9".repeat(32),
    };
    const staleDiagnostic = {
      ...missingDiagnostic,
      repair: {
        id: "refresh-row-and-retry",
        params: { op: "update", entity: table, id: rowId },
      },
    };
    const staleAccepted = await client.acceptServerReference!(staleInput);
    if (!staleAccepted.ok)
      throw new Error(`expected accepted stale guard: ${JSON.stringify(staleAccepted)}`);
    const staleExpected = {
      status: "failed",
      invocationId: staleAccepted.invocationId,
      fault: staleDiagnostic,
    };
    expect(wires.at(-1)).toEqual({
      status: 409,
      payload: { ok: false, ...staleDiagnostic },
      invocationId: staleAccepted.invocationId,
    });
    expect(await staleAccepted.settlement).toEqual(staleExpected);
    target = bind();
    const staleReplay = await client.resolveServerReference!({
      ...staleInput,
      transport: "operation",
    });
    if (staleReplay.state !== "response" || !staleReplay.acceptance.ok)
      throw new Error("expected stale-guard replay");
    expect(await staleReplay.acceptance.settlement).toEqual(staleExpected);
    expect(calls).toBe(5);
    // An increment of a missing row settles as the same durable refusal.
    const incrementAccepted = await client.acceptServerReference!({
      ...missingInput,
      serverReferenceId: incrementReference.serverReferenceId,
      correlationToken: "8".repeat(32),
    });
    if (!incrementAccepted.ok)
      throw new Error(`expected accepted increment: ${JSON.stringify(incrementAccepted)}`);
    expect(await incrementAccepted.settlement).toEqual({
      status: "failed",
      invocationId: incrementAccepted.invocationId,
      fault: missingDiagnostic,
    });
    expect(calls).toBe(6);
    expect(
      (await database.query(`select done from public."${table}" where id=$1`, [rowId])).rows,
    ).toEqual([{ done: false }]);
  } finally {
    await host?.close();
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
