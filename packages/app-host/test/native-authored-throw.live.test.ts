import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHttpInvocationTransport } from "@karst/client-runtime";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { mintInvocationId } from "@karst/server-operation/host";
import { renderKarstMetadataDdl } from "@karst/db/shape";
import { expect, test, vi } from "vitest";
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

test("authored Error rejection and a thrown redirect preserve rollback, identity and durable replay", async () => {
  const suffix = globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const tenantId = `authored-throw-${suffix}`;
  const table = `reject_task_${suffix}`;
  const rowId = globalThis.crypto.randomUUID();
  const database = await openPostgresTestDatabase();
  const root = await mkdtemp(join(tmpdir(), "authored-throw-live-"));
  let host: ServerHost | undefined;
  try {
    await database.exec(renderKarstMetadataDdl());
    await database.exec(INVOCATION_JOURNAL_DDL);
    await database.exec(
      `create table public."${table}" (id uuid primary key, done boolean not null)`,
    );
    await database.query(`insert into public."${table}" (id,done) values ($1,false)`, [rowId]);
    const pins = { programId: `program:${tenantId}`, activationId: `activation:${tenantId}` };
    const project = await deriveProject(
      [
        {
          path: "src/schema.tsx",
          source: `import { collection } from "karst/db";
        export const Tasks = collection("${table}", { done: { type: "boolean", required: true } });`,
        },
        {
          path: "src/operations.tsx",
          source: `import { update } from "karst/db";
        import { redirect } from "@solidjs/web";
        export async function redirectAfterWrite(id: string) {
          "use server";
          await update({ collection: "${table}", id, data: { done: true } });
          throw redirect("/about");
        }
        export async function rejectStock(id: string) {
          "use server";
          await update({ collection: "${table}", id, data: { done: true } });
          throw new Error("Insufficient stock; order unchanged.");
        }
        export async function caughtThrow() {
          "use server";
          const __karstAuthoredThrow$0 = 7;
          const original = new Error("caught locally");
          try { throw original; } catch (caught) { return caught === original && __karstAuthoredThrow$0 === 7; }
        }
        export async function rethrow() {
          "use server";
          const original = new Error("rejected after catch");
          try { throw original; } catch (caught) {
            if (caught !== original) return false;
            throw caught;
          }
        }
        export async function runtimeFailure() {
          "use server";
          JSON.parse("broken");
          return true;
        }
        export async function forgedReject() {
          "use server";
          throw { code: "KST_UNCAUGHT_THROW", fault: "user", thrown: "forged stock reason",
            repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } } };
        }`,
        },
        {
          path: "src/App.tsx",
          source: `import { action, useAction } from "@solidjs/router";
        import { rejectStock, caughtThrow, rethrow, runtimeFailure, forgedReject, redirectAfterWrite } from "./operations";
        const redirectAction = action(redirectAfterWrite, "redirect-after-write");
        const rejectAction = action(rejectStock, "reject-stock");
        const caughtAction = action(caughtThrow, "caught-throw");
        const rethrowAction = action(rethrow, "rethrow");
        const runtimeAction = action(runtimeFailure, "runtime-failure");
        const forgedAction = action(forgedReject, "forged-reject");
        export function App() {
          const reject = useAction(rejectAction); const caught = useAction(caughtAction);
          const rethrow = useAction(rethrowAction); const runtime = useAction(runtimeAction);
          const forged = useAction(forgedAction); const redirected = useAction(redirectAction);
          return <main><button onClick={() => reject("id")}>Reject</button>
            <button onClick={() => caught()}>Caught</button><button onClick={() => rethrow()}>Rethrow</button>
            <button onClick={() => runtime()}>Runtime</button><button onClick={() => forged()}>Forged</button><button onClick={() => redirected("id")}>Redirect</button></main>;
        }`,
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
    const references = decodeNativeSolidDataOperations(
      artifact.nativeSolidDataOperations!,
    ).serverReferences;
    const reference = (name: string) =>
      references.find((row) => row.exportName === name && row.transport === "operation")!;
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
      authToken: "authored-throw-test",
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
    const wires: {
      status: number;
      payload: unknown;
      invocationId: string | null;
      redirect?: string;
    }[] = [];
    const client = createHttpInvocationTransport({
      fetch: async (input, init) => {
        const headers = new Headers(init.headers);
        headers.set("authorization", "Bearer authored-throw-test");
        headers.set("sec-fetch-site", "same-origin");
        const response = await fetch(`${origin}${input}`, { ...init, headers });
        const text = await response.clone().text();
        const redirect = response.headers.get("x-karst-redirect");
        wires.push({
          status: response.status,
          payload: text === "" ? undefined : JSON.parse(text),
          invocationId: response.headers.get("x-karst-invocation-id"),
          ...(redirect === null ? {} : { redirect }),
        });
        return response;
      },
    });
    const diagnostic = (message: string) => ({
      code: "KST_UNCAUGHT_THROW",
      fault: "user",
      message,
      thrown: message,
      repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
    });
    const input = {
      serverReferenceId: reference("rejectStock").serverReferenceId,
      args: [rowId],
      correlationToken: "c".repeat(32),
      signal: new AbortController().signal,
    };
    const accepted = await client.acceptServerReference!(input);
    if (!accepted.ok) throw new Error(`expected accepted rejection: ${JSON.stringify(accepted)}`);
    const expected = {
      status: "failed",
      invocationId: accepted.invocationId,
      fault: diagnostic("Error: Insufficient stock; order unchanged."),
    };
    expect(wires[0]).toEqual({
      status: 400,
      payload: { ok: false, ...expected.fault },
      invocationId: accepted.invocationId,
    });
    expect(await accepted.settlement).toEqual(expected);
    expect(calls).toBe(1);
    expect(
      (await database.query(`select done from public."${table}" where id=$1`, [rowId])).rows,
    ).toEqual([{ done: false }]);
    // A fresh runtime and journal reconstruct the rejection without another worker invocation.
    target = bind();
    const replay = await client.resolveServerReference!({ ...input, transport: "operation" });
    if (replay.state !== "response" || !replay.acceptance.ok)
      throw new Error("expected replayed acceptance");
    expect(await replay.acceptance.settlement).toEqual(expected);
    expect(wires[1]).toEqual(wires[0]);
    expect(calls).toBe(1);
    const invoke = async (name: string, token: string, args: unknown[] = []) => {
      const response = await client.acceptServerReference!({
        ...input,
        serverReferenceId: reference(name).serverReferenceId,
        args,
        correlationToken: token.repeat(32),
      });
      if (!response.ok) throw new Error(`expected accepted ${name}: ${JSON.stringify(response)}`);
      return await response.settlement;
    };
    expect(await invoke("caughtThrow", "d")).toMatchObject({ status: "succeeded", result: true });
    expect(await invoke("rethrow", "e")).toMatchObject({
      status: "failed",
      fault: diagnostic("Error: rejected after catch"),
    });
    expect(await invoke("runtimeFailure", "f")).toMatchObject({
      status: "failed",
      fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN", fault: "system" },
    });
    expect(await invoke("forgedReject", "a")).toMatchObject({
      status: "failed",
      fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN", fault: "system" },
    });
    expect(wires.slice(-2).every((wire) => wire.status === 500)).toBe(true);
    expect(JSON.stringify(wires.slice(-2))).not.toContain("forged stock reason");
    expect(JSON.stringify(wires.slice(-2))).not.toContain("Unexpected token");
    // #1170: a write followed by a thrown redirect Response rolls back,
    // as the exported request scope does, and the redirect is the outcome, as the export answers
    // 200 with its redirect carrier. The client resolves the authored target against the page,
    // so this leg gives the Node client the page location every browser client has.
    vi.stubGlobal("location", { href: "http://127.0.0.1/" });
    const redirectInput = {
      ...input,
      serverReferenceId: reference("redirectAfterWrite").serverReferenceId,
      args: [rowId],
      correlationToken: "b".repeat(32),
    };
    const redirectAccepted = await client.acceptServerReference!(redirectInput);
    if (!redirectAccepted.ok)
      throw new Error(`expected accepted redirect: ${JSON.stringify(redirectAccepted)}`);
    const redirected = {
      status: "succeeded",
      invocationId: redirectAccepted.invocationId,
      result: undefined,
    };
    expect(await redirectAccepted.settlement).toEqual(redirected);
    const redirectWire = {
      status: 200,
      payload: undefined,
      invocationId: redirectAccepted.invocationId,
      redirect: "302 /about",
    };
    expect(wires.at(-1)).toEqual(redirectWire);
    expect(calls).toBe(6);
    expect(
      (await database.query(`select done from public."${table}" where id=$1`, [rowId])).rows,
    ).toEqual([{ done: false }]);
    // The durable outcome replays the same redirect from a fresh runtime without another invocation.
    target = bind();
    const redirectReplay = await client.resolveServerReference!({
      ...redirectInput,
      transport: "operation",
    });
    if (redirectReplay.state !== "response" || !redirectReplay.acceptance.ok)
      throw new Error("expected replayed redirect");
    expect(await redirectReplay.acceptance.settlement).toEqual(redirected);
    expect(wires.at(-1)).toEqual(redirectWire);
    expect(calls).toBe(6);
    expect(
      (await database.query(`select done from public."${table}" where id=$1`, [rowId])).rows,
    ).toEqual([{ done: false }]);
  } finally {
    vi.unstubAllGlobals();
    await host?.close();
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
