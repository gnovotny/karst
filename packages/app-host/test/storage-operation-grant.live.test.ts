/**
 * A server function a client calls runs in the operation lane: it gets a grant from `Storage`, and
 * the bytes go to `POST /storage`. A browser-shaped caller, with no bearer token, on both engines.
 */
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHttpInvocationTransport } from "@karst/client-runtime";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { handlerRejectDiagnostic } from "@karst/server-operation";
import { mintInvocationId } from "@karst/server-operation/host";
import { projectShape } from "@karst/db/shape";
import { afterAll, afterEach, expect, test } from "vitest";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { querySnapshotAttemptForHost, ServerHost, type HostConfig } from "../src/host.js";
import { createInvocationJournalPg } from "../src/invocation-journal-pg.js";
import { makeNowPin } from "../src/serve-helpers.js";
import {
  createOperationInvocationService,
  INVOCATION_CORRELATION_HEADER,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { generateKeyRow, MemorySigningKeyStore } from "../src/storage/signing-key.js";
import { storageStatementReadClient } from "../src/storage/index.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";
import {
  openTestEngineDatabase,
  SQL_TEST_ENGINES,
  type TestEngine,
  type TestEngineDatabase,
} from "./fixtures/test-engine.js";

/** Both sources declare the shape, because the cases share a database and it realizes one shape. */
const COLLECTIONS = `
export const Notes = collection("notes", { label: { type: "text" } });
export const Filed = collection("filed", { file: { type: "blob" } });
export const Memo = collection("memo", { ownerId: { type: "text" }, file: { type: "blob" } }, {
  access: { ownerField: "ownerId", read: "owner", write: "public" },
});
export const Sealed = collection("sealed", { file: { type: "blob" } }, {
  access: { read: "none", write: "public" },
});`;

const SOURCE = `
import { action, query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { collection, create, find, transaction } from "karst/db";
import { Storage } from "karst/storage";
${COLLECTIONS}
type Policy = { accept: string; maxBytes?: number };
export async function grant(policy: Policy) {
  "use server";
  return await Storage.grantUpload(policy);
}
export async function caughtThenGrant(refused: Policy, policy: Policy) {
  "use server";
  let code = "none";
  try {
    await Storage.grantUpload(refused);
  } catch (error) {
    code = (error as { code: string }).code;
  }
  return { code, token: await Storage.grantUpload(policy) };
}
export async function info(blob: { ref: string }) {
  "use server";
  return await Storage.metadata(blob);
}
export async function readInfo(blob: { ref: string }) {
  "use server";
  await find({ collection: "notes" });
  return await Storage.metadata(blob);
}
export async function immediate(policy: Policy, blob: { ref: string }) {
  "use server";
  "use autocommit";
  return { token: await Storage.grantUpload(policy), meta: await Storage.metadata(blob) };
}
export async function heldInfo(blob: { ref: string }) {
  "use server";
  "use autocommit";
  return await transaction(async () => {
    await create({ collection: "notes", data: { label: "held" } });
    return await Storage.metadata(blob);
  });
}
export async function nestedHeldInfo(blob: { ref: string }) {
  "use server";
  "use autocommit";
  return await transaction(async () => {
    return await transaction(async () => {
      await create({ collection: "notes", data: { label: "nested" } });
      return await Storage.metadata(blob);
    });
  });
}
export async function alongsideInfo(blob: { ref: string }) {
  "use server";
  "use autocommit";
  const [, meta] = await Promise.all([
    create({ collection: "notes", data: { label: "alongside" } }),
    Storage.metadata(blob),
  ]);
  return meta;
}
export async function storageOnlyHeldInfo(blob: { ref: string }) {
  "use server";
  "use autocommit";
  return await transaction(async () => await Storage.metadata(blob));
}
export async function heldGrant(policy: Policy) {
  "use server";
  "use autocommit";
  return await transaction(async () => {
    await create({ collection: "notes", data: { label: "granted" } });
    return await Storage.grantUpload(policy);
  });
}
export async function attemptHeldInfo(blob: { ref: string }) {
  "use server";
  return await transaction(async () => {
    await create({ collection: "notes", data: { label: "attempt" } });
    return await Storage.metadata(blob);
  });
}
export async function aliasGrant(policy: Policy) {
  "use server";
  const s = Storage;
  return await s.grantUpload(policy);
}
export async function dynamicGrant(policy: Policy, name: string) {
  "use server";
  return await (Storage as any)[name](policy);
}
export async function listNotes() {
  "use server";
  return await find({ collection: "notes" });
}
export async function readGrant() {
  "use server";
  return await Storage.grantUpload({ accept: "image/png" });
}
export const grantAction = action(grant);
export const caughtAction = action(caughtThenGrant);
export const infoAction = action(info);
export const immediateAction = action(immediate);
export const aliasAction = action(aliasGrant);
export const dynamicAction = action(dynamicGrant);
export const heldAction = action(heldInfo);
export const nestedHeldAction = action(nestedHeldInfo);
export const alongsideAction = action(alongsideInfo);
export const storageOnlyHeldAction = action(storageOnlyHeldInfo);
export const heldGrantAction = action(heldGrant);
export const attemptHeldAction = action(attemptHeldInfo);
export const infoQuery = query(readInfo, "info");
export const notesQuery = query(listNotes, "notes");
export const grantQuery = query(readGrant, "grant");
export function App() {
  const value = createMemo(() => [infoQuery({ ref: "" }), grantQuery(), notesQuery()]);
  return <div>{String(value())}</div>;
}`;

const RULED_SOURCE = `
import { action, query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { collection, create, find, transaction } from "karst/db";
import { Storage } from "karst/storage";
import { asSystem } from "karst/auth";
${COLLECTIONS}
type Blob = { ref: string };
export async function grant() {
  "use server";
  return await Storage.grantUpload({ accept: "image/png" });
}
export async function memo(file: Blob) {
  "use server";
  return (await create({ collection: "memo", data: { file } })).id;
}
export async function filed(file: Blob) {
  "use server";
  return (await create({ collection: "filed", data: { file } })).id;
}
export async function attemptInfo(blob: Blob) {
  "use server";
  return await Storage.metadata(blob);
}
export async function attemptReadInfo(blob: Blob) {
  "use server";
  await find({ collection: "notes" });
  return await Storage.metadata(blob);
}
export async function immediateInfo(blob: Blob) {
  "use server";
  "use autocommit";
  return await Storage.metadata(blob);
}
export async function immediateReadInfo(blob: Blob) {
  "use server";
  "use autocommit";
  await find({ collection: "notes" });
  return await Storage.metadata(blob);
}
export async function heldInfo(blob: Blob) {
  "use server";
  "use autocommit";
  return await transaction(async () => {
    await create({ collection: "notes", data: { label: "held" } });
    return await Storage.metadata(blob);
  });
}
export async function alongsideInfo(blob: Blob) {
  "use server";
  "use autocommit";
  const [, meta] = await Promise.all([
    create({ collection: "notes", data: { label: "alongside" } }),
    Storage.metadata(blob),
  ]);
  return meta;
}
export async function attemptSystemInfo(blob: Blob) {
  "use server";
  return await asSystem(() => Storage.metadata(blob));
}
export async function immediateSystemInfo(blob: Blob) {
  "use server";
  "use autocommit";
  await find({ collection: "notes" });
  return await asSystem(() => Storage.metadata(blob));
}
export async function afterSystemInfo(blob: Blob) {
  "use server";
  await asSystem(() => Storage.metadata(blob));
  return await Storage.metadata(blob);
}
export async function caughtInfo(blob: Blob) {
  "use server";
  let code = "none";
  try {
    await Storage.metadata(blob);
  } catch (error) {
    code = (error as any).code;
  }
  await create({ collection: "notes", data: { label: "after-caught" } });
  return code;
}
export async function attemptAttachInfo(blob: Blob) {
  "use server";
  await create({ collection: "sealed", data: { file: blob } });
  return await Storage.metadata(blob);
}
export async function heldAttachInfo(blob: Blob) {
  "use server";
  "use autocommit";
  return await transaction(async () => {
    await create({ collection: "sealed", data: { file: blob } });
    return await Storage.metadata(blob);
  });
}
export async function listNotes() {
  "use server";
  "use autocommit";
  return await find({ collection: "notes" });
}
export async function queryInfo(blob: Blob) {
  "use server";
  return await Storage.metadata(blob);
}
export async function queryReadInfo(blob: Blob) {
  "use server";
  await find({ collection: "notes" });
  return await Storage.metadata(blob);
}
export async function querySystemInfo(blob: Blob) {
  "use server";
  await find({ collection: "notes" });
  return await asSystem(() => Storage.metadata(blob));
}
export const grantAction = action(grant);
export const memoAction = action(memo);
export const filedAction = action(filed);
export const attemptInfoAction = action(attemptInfo);
export const attemptReadInfoAction = action(attemptReadInfo);
export const immediateInfoAction = action(immediateInfo);
export const immediateReadInfoAction = action(immediateReadInfo);
export const heldInfoAction = action(heldInfo);
export const alongsideInfoAction = action(alongsideInfo);
export const attemptSystemInfoAction = action(attemptSystemInfo);
export const immediateSystemInfoAction = action(immediateSystemInfo);
export const afterSystemInfoAction = action(afterSystemInfo);
export const caughtInfoAction = action(caughtInfo);
export const attemptAttachInfoAction = action(attemptAttachInfo);
export const heldAttachInfoAction = action(heldAttachInfo);
export const listNotesAction = action(listNotes);
export const q1 = query(queryInfo, "queryInfo");
export const q2 = query(queryReadInfo, "queryReadInfo");
export const q3 = query(querySystemInfo, "querySystemInfo");
export function App() {
  const value = createMemo(() => [q1({ ref: "" }), q2({ ref: "" }), q3({ ref: "" })]);
  return <div>{String(value())}</div>;
}`;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const QUOTA = {
  maxBytes: 1_000_000n,
  maxObjects: 100n,
  maxFileBytes: 4096,
  pendingFraction: 0.5,
  pendingTtlMs: 86_400_000,
  orphanGraceMs: 604_800_000,
  grantTtlMs: 60_000,
};

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

// A case's host, tenant and artifact are its own, so it needs no fresh database; PGlite takes a
// second to open. The cases share one shape (`COLLECTIONS`).
const databases = new Map<TestEngine, Promise<TestEngineDatabase>>();
/** Bootstrap is first realization: it refuses a database that already holds the shape. */
const realized = new Set<TestEngine>();
function databaseOf(engine: TestEngine): Promise<TestEngineDatabase> {
  let database = databases.get(engine);
  if (database === undefined) {
    database = openTestEngineDatabase(engine, { hostTables: true });
    databases.set(engine, database);
  }
  return database;
}
afterAll(async () => {
  for (const database of databases.values()) await (await database).close();
});

/** The accepted artifact of `source` as its own tenant, with effects analysis when asked. */
async function publishedOperations(source: string, tenantId: string, effectsAnalysis?: true) {
  const pins = { programId: `program:${tenantId}`, activationId: `activation:${tenantId}` };
  const project = await deriveProject([{ path: "src/App.tsx", source }], {
    routing: undefined,
    artifactPins: pins,
    effectsAnalysis: effectsAnalysis === true,
  });
  return buildAcceptedProjectArtifact({
    admissionConfiguration:
      effectsAnalysis === true
        ? DEFAULT_ADMISSION_CONFIGURATION_V1
        : { ...DEFAULT_ADMISSION_CONFIGURATION_V1, effectsAnalysis: false as const },
    project,
    tenantId,
    coordinate: { kind: "publication", versionId: tenantId, carrierPath: "src/App.tsx" },
    nativeSolidDataOperations: assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness: project.nativeSolidDataCompileWitness!,
        generatedRootEntrySlot: "src/App.tsx#App",
      }),
      routerActions: project.nativeRouterActions!,
    }),
  });
}

async function serveOperations(
  engine: TestEngine,
  source: string,
  options: {
    readonly userAssertion?: HostConfig["userAssertion"];
    readonly requestHeaders?: () => Record<string, string>;
  } = {},
) {
  const tenantId = `operation-storage-${globalThis.crypto.randomUUID()}`;
  const database = await databaseOf(engine);
  const recordedGrants = async (): Promise<readonly string[]> =>
    (
      await database.query(
        `select pins from ${engine === "sqlite" ? "karst_request_records" : "karst.request_records"}`,
      )
    ).rows.flatMap(({ pins }) => {
      const parsed = (typeof pins === "string" ? JSON.parse(pins) : pins) as {
        readonly grants?: readonly string[];
      } | null;
      return parsed?.grants ?? [];
    });
  const root = await mkdtemp(join(tmpdir(), "operation-storage-live-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const pins = { programId: `program:${tenantId}`, activationId: `activation:${tenantId}` };
  const artifact = await publishedOperations(source, tenantId);
  const references = decodeNativeSolidDataOperations(
    artifact.nativeSolidDataOperations!,
  ).serverReferences;
  if (!realized.has(engine)) {
    realized.add(engine);
    await createShapeDatabaseTransactionBinding(
      database.port,
      projectShape(artifact.entities ?? []),
    ).bootstrap();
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
  const budgets = { allocPerRequest: 100_000_000, residueDeadlineMs: 5_000 };
  const signing = new MemorySigningKeyStore();
  const secret = "operation-storage-signing-000000";
  await signing.insertJwk(await generateKeyRow("EdDSA", secret, Date.now(), null));
  const counters = { mints: 0 };
  const host = new ServerHost({
    tenantId,
    artifactRoot: root,
    port,
    pg: {} as HostConfig["pg"],
    applicationDatabasePort: database.port,
    databaseEngine: engine === "sqlite" ? "sqlite" : "postgres",
    storageDatabase: database.hostPort,
    storageReadClient: storageStatementReadClient(database.hostPort),
    authToken: "operation-storage-test",
    budgets,
    runtimePackageMaterialIdentity: `b3:${"d".repeat(32)}`,
    artifactPins: pins,
    operationInvocation: {
      invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
      owns: (reference, pinned) => target?.owns(reference, pinned) ?? false,
      invoke(...args) {
        if (!target) throw new Error("invocation not bound");
        return target.invoke(...args);
      },
    },
    anonymousPerimeter: perimeter.ok,
    anonymousPerimeterRecordSink() {},
    nowSource: Date.now,
    storageEnabled: true,
    ...(options.userAssertion === undefined ? {} : { userAssertion: options.userAssertion }),
    storageSigning: { store: signing, secret },
    storageNewJti: () => {
      counters.mints += 1;
      return globalThis.crypto.randomUUID();
    },
    storageQuota: QUOTA,
  });
  cleanup.push(() => host.close());
  const serving = host.operationServingAuthority();
  let ordinal = 0;
  target = createOperationInvocationService({
    serving,
    runtime: createServerOperationRuntime({
      tenantId,
      serving,
      sessionStore: { currentSession: () => host.anonymousSessionIncarnation() },
      invocationStore: { currentHandle: () => undefined },
      journal: createInvocationJournalPg({ database: database.hostPort, reportSystemFault() {} }),
      budgets,
      querySnapshotAttemptFor: (image) => querySnapshotAttemptForHost(host, image),
      mintInvocationId: () => mintInvocationId(`inv:${tenantId}:${++ordinal}`),
    }),
  });
  await host.listen();
  await host.activate(artifact.v);

  const browserHeaders = {
    "sec-fetch-site": "same-origin",
    origin,
  };
  const correlation: { header?: string } = {};
  const transport = createHttpInvocationTransport({
    fetch: (input, init) => {
      const headers = new Headers(init.headers);
      for (const [name, value] of Object.entries(browserHeaders)) headers.set(name, value);
      for (const [name, value] of Object.entries(options.requestHeaders?.() ?? {})) {
        headers.set(name, value);
      }
      if (correlation.header !== undefined) {
        headers.set(INVOCATION_CORRELATION_HEADER, correlation.header);
      }
      return fetch(`${origin}${input}`, { ...init, headers });
    },
  });
  const settled = async (exportName: string, args: readonly unknown[]): Promise<any> => {
    const reference = references.find((row) => row.exportName === exportName);
    if (reference === undefined) throw new Error(`no reference ${exportName}`);
    const accepted = await transport.acceptServerReference!({
      serverReferenceId: reference.serverReferenceId,
      transport: reference.transport,
      args,
      signal: new AbortController().signal,
    });
    expect(accepted.ok, JSON.stringify(accepted)).toBe(true);
    if (!accepted.ok) throw new Error("refused before acceptance");
    return await accepted.settlement;
  };
  const upload = async (token: string, body: Uint8Array = PNG) => {
    const response = await fetch(`${origin}/storage`, {
      method: "POST",
      headers: { "x-karst-grant": token, "content-type": "image/png" },
      body: Buffer.from(body),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const refusal = (code: string, id: string, reason: string) => ({
    status: "failed",
    fault: {
      code,
      fault: "user",
      message: `${code}: ${reason}`,
      repair: { id, params: { reason } },
    },
  });
  // Nothing may wait behind the session the function itself holds, so these answer in bound time.
  const answered = async (exportName: string, args: readonly unknown[]): Promise<any> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        settled(exportName, args),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${exportName} did not answer`)), 15_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    artifact,
    references,
    serving,
    origin,
    counters,
    correlation,
    recordedGrants,
    settled,
    answered,
    upload,
    refusal,
  };
}

test.each(SQL_TEST_ENGINES)(
  "a server function gets a grant and the bytes upload through POST /storage on %s",
  async (engine) => {
    const {
      artifact,
      serving,
      counters,
      correlation,
      recordedGrants,
      settled,
      answered,
      upload,
      refusal,
    } = await serveOperations(engine, SOURCE);

    // Effects analysis is off: the route holds the open authority, whose roster covers storage.
    const grantRoute = artifact.routes.find(({ path }) => path === "src/App.tsx/grant")!;
    expect(grantRoute.capabilityImports).toContainEqual({ local: "storage", path: ["storage"] });
    expect(grantRoute.envelope.effects).toEqual([
      { kind: "reads", subject: "ctx.*", tier: "envelope" },
      { kind: "reads", subject: "db.*", tier: "envelope" },
      { kind: "writes", subject: "db.*", tier: "envelope" },
    ]);

    // The flow: a grant from a server function, then the bytes.
    const earlierGrants = (await recordedGrants()).length;
    const granted = await settled("grant", [{ accept: "image/png", maxBytes: 1024 }]);
    expect(granted, JSON.stringify(granted)).toMatchObject({ status: "succeeded" });
    const token = granted.result as string;
    const uploaded = await upload(token);
    expect(uploaded, JSON.stringify(uploaded)).toMatchObject({
      status: 200,
      body: { ok: true, value: { contentType: "image/png", sizeBytes: PNG.length } },
    });
    const blob = { ref: uploaded.body.value.ref as string };
    // The mint is on the attempt's durable request record.
    expect((await recordedGrants()).slice(earlierGrants)).toEqual([token]);

    // One upload per grant. An anonymous caller's refused grant gets the perimeter's uniform refusal.
    expect(await upload(token)).toMatchObject({
      status: 403,
      body: { code: "KST_ANONYMOUS_REQUEST_REFUSED" },
    });

    // A retransmission reads the committed result: the same token, and no second mint.
    correlation.header = Buffer.from(
      JSON.stringify({
        revision: 1,
        token: globalThis.crypto.randomUUID().replaceAll("-", ""),
      }),
    ).toString("base64url");
    counters.mints = 0;
    const first = await settled("grant", [{ accept: "image/png" }]);
    const second = await settled("grant", [{ accept: "image/png" }]);
    expect(first).toMatchObject({ status: "succeeded" });
    expect(second).toMatchObject({ status: "succeeded", result: first.result });
    expect(counters.mints).toBe(1);
    delete correlation.header;

    // Refusals keep their code and repair through the settlement, and the attempt writes no mint.
    const before = (await recordedGrants()).length;
    for (const [policy, reason] of [
      [{ accept: "image/png", maxBytes: QUOTA.maxFileBytes + 1 }, "max-bytes"],
      [{ accept: "" }, "accept"],
      [{ nope: true }, "bad-policy"],
    ] as const) {
      expect(await settled("grant", [policy])).toMatchObject(
        refusal("KST_STORAGE_REQUEST_INVALID", "correct-storage-request", reason),
      );
    }
    expect((await recordedGrants()).length).toBe(before);

    // A refusal the function catches is its own, and it does not poison the next grant.
    const caught = await settled("caughtThenGrant", [{ accept: "" }, { accept: "image/png" }]);
    expect(caught).toMatchObject({
      status: "succeeded",
      result: { code: "KST_STORAGE_REQUEST_INVALID" },
    });
    expect((await upload(caught.result.token)).status).toBe(200);

    // `metadata` reads through the action's transaction and the query's snapshot.
    const metadata = {
      size: PNG.length,
      contentType: "image/png",
      state: "pending",
    };
    expect(await settled("info", [blob])).toMatchObject({ status: "succeeded", result: metadata });
    expect(await settled("readInfo", [blob])).toMatchObject({
      status: "succeeded",
      result: metadata,
    });
    const missing = { ref: `sha256-${"a".repeat(64)}` };
    for (const name of ["info", "readInfo"]) {
      expect(await settled(name, [missing])).toMatchObject(
        refusal("KST_STORAGE_ACCESS_DENIED", "check-storage-authorization", "not-found"),
      );
    }
    expect(await settled("info", [{ ref: "not-a-hash" }])).toMatchObject(
      refusal("KST_STORAGE_REQUEST_INVALID", "correct-storage-request", "bad-request"),
    );

    // An immediate function runs outside the attempt. Its grant still lands on its request record.
    const kept = await settled("immediate", [{ accept: "image/png" }, blob]);
    expect(kept).toMatchObject({ status: "succeeded", result: { meta: metadata } });
    expect(await recordedGrants()).toContain(kept.result.token);
    expect((await upload(kept.result.token)).status).toBe(200);

    const notes = async (): Promise<readonly unknown[]> =>
      (await answered("listNotes", [])).result as readonly unknown[];
    const noted = (await notes()).length;
    for (const name of [
      "heldInfo",
      "nestedHeldInfo",
      "alongsideInfo",
      "storageOnlyHeldInfo",
      "attemptHeldInfo",
    ]) {
      const read = await answered(name, [blob]);
      expect(read, `${name}: ${JSON.stringify(read)}`).toMatchObject({
        status: "succeeded",
        result: metadata,
      });
    }
    const heldGrant = await answered("heldGrant", [{ accept: "image/png" }]);
    expect(heldGrant, JSON.stringify(heldGrant)).toMatchObject({ status: "succeeded" });
    expect((await upload(heldGrant.result as string)).status).toBe(200);
    // The writes beside each read committed, and a later invocation still runs.
    expect((await notes()).length).toBe(noted + 5);

    // A reach analysis cannot name (an alias, a computed member) mints under the open authority.
    for (const [name, ...extra] of [["aliasGrant"], ["dynamicGrant", "grantUpload"]] as const) {
      const reached = await settled(name, [{ accept: "image/png" }, ...extra]);
      expect(reached, JSON.stringify(reached)).toMatchObject({ status: "succeeded" });
      expect((await upload(reached.result as string)).status).toBe(200);
    }

    // A query's value is cached, so it never holds a grant.
    expect(await settled("readGrant", [])).toMatchObject(
      refusal("KST_STORAGE_REQUEST_INVALID", "correct-storage-request", "query"),
    );

    // The capability is narrowed to the route's envelope: a metadata route cannot mint.
    const pinned = serving.pin();
    const narrowed = serving.storageFor!({
      route: {
        ...grantRoute,
        envelope: {
          name: "metadata",
          effects: [{ kind: "reads", subject: "storage", tier: "entity" }],
        },
      },
      nowPin: makeNowPin(Date.now),
      query: false,
      image: pinned,
      me: null,
    });
    pinned.release();
    expect(Object.keys(narrowed!.capability as object)).toEqual(["metadata"]);
  },
  120_000,
);

test.each(SQL_TEST_ENGINES)(
  "metadata answers by the caller's read rule on every server function lane on %s",
  async (engine) => {
    const signer = createUserAssertionSigner("storage-operation-rules");
    const assertion = (user: string | null): Record<string, string> =>
      user === null
        ? {}
        : {
            "x-karst-user": signer.mint(
              {
                sub: user,
                sid: `session-${user}`,
                name: user,
                email: `${user}@example.test`,
                platformRole: null,
                roles: [],
              },
              Date.now(),
            ),
          };
    const caller: { user: string | null } = { user: null };
    const { references, origin, answered, upload, refusal } = await serveOperations(
      engine,
      RULED_SOURCE,
      {
        userAssertion: createUserAssertionVerifier(signer.verification),
        requestHeaders: () => assertion(caller.user),
      },
    );
    const as = (user: string | null, name: string, args: readonly unknown[]): Promise<any> => {
      caller.user = user;
      return answered(name, args);
    };
    let uploads = 0;
    const uploaded = async (): Promise<{ ref: string }> => {
      const granted = await as(null, "grant", []);
      expect(granted, JSON.stringify(granted)).toMatchObject({ status: "succeeded" });
      const stored = await upload(granted.result, new Uint8Array([...PNG, ++uploads]));
      expect(stored.status, JSON.stringify(stored.body)).toBe(200);
      return { ref: stored.body.value.ref as string };
    };
    const hidden = await uploaded();
    expect(await as("bob", "memo", [hidden])).toMatchObject({ status: "succeeded" });
    const open = await uploaded();
    expect(await as(null, "filed", [open])).toMatchObject({ status: "succeeded" });
    const pending = await uploaded();

    // A hidden blob refuses as an unknown object does, so a caller cannot tell the two apart.
    const unknown = refusal(
      "KST_STORAGE_ACCESS_DENIED",
      "check-storage-authorization",
      "not-found",
    );
    const answer = (state: string) => ({ status: "succeeded", result: { state } });
    const ruled = [
      ["bob", hidden, answer("attached")],
      ["ada", hidden, unknown],
      [null, hidden, unknown],
    ] as const;
    const everyOutcome = [
      ...ruled,
      ["ada", open, answer("attached")],
      [null, open, answer("attached")],
      ["ada", pending, answer("pending")],
      [null, pending, answer("pending")],
    ] as const;
    // `storage-access-rules.test.ts` owns the rule's outcomes on SQLite and PGlite. Every lane here
    // answers the owner, a stranger and an anonymous caller; one lane answers them all, on each engine.
    for (const [lane, cases] of [
      ["attemptInfo", everyOutcome],
      ["attemptReadInfo", ruled],
      ["immediateInfo", ruled],
      ["immediateReadInfo", ruled],
      ["heldInfo", ruled],
      ["alongsideInfo", ruled],
    ] as const) {
      for (const [user, blob, expected] of cases) {
        const read = await as(user, lane, [blob]);
        expect(read, `${lane} as ${user}: ${JSON.stringify(read)}`).toMatchObject(expected);
      }
    }

    // A query reads through its own snapshot, over GET.
    const queried = async (name: string, blob: { ref: string }, user: string | null) => {
      const { serverReferenceId } = references.find((row) => row.exportName === name)!;
      const response = await fetch(
        `${origin}/_server/data/${encodeURIComponent(serverReferenceId)}?args=${encodeURIComponent(JSON.stringify([blob]))}`,
        { headers: assertion(user) },
      );
      const body = (await response.json()) as any;
      return response.ok ? body.value.state : body.code;
    };
    for (const lane of ["queryInfo", "queryReadInfo"]) {
      expect(await queried(lane, hidden, "bob"), lane).toBe("attached");
      expect(await queried(lane, hidden, "ada"), lane).toBe("KST_STORAGE_ACCESS_DENIED");
      expect(await queried(lane, hidden, null), lane).toBe("KST_STORAGE_ACCESS_DENIED");
      expect(await queried(lane, open, "ada"), lane).toBe("attached");
    }

    // `asSystem` lifts the rule for its callback and no further.
    for (const lane of ["attemptSystemInfo", "immediateSystemInfo"]) {
      expect(await as("ada", lane, [hidden]), lane).toMatchObject(answer("attached"));
    }
    expect(await queried("querySystemInfo", hidden, "ada")).toBe("attached");
    expect(await as("ada", "afterSystemInfo", [hidden])).toMatchObject(unknown);

    // A refusal the function catches stays its own: the function goes on, and its write commits.
    expect(await as("ada", "caughtInfo", [hidden])).toMatchObject({
      status: "succeeded",
      result: "KST_STORAGE_ACCESS_DENIED",
    });
    const notes = await as(null, "listNotes", []);
    expect(notes.result).toEqual(
      expect.arrayContaining([expect.objectContaining({ label: "after-caught" })]),
    );

    // A reference the function's own transaction wrote counts, and the refusal rolls it back.
    for (const lane of ["attemptAttachInfo", "heldAttachInfo"]) {
      const blob = await uploaded();
      expect(await as("ada", lane, [blob]), lane).toMatchObject(unknown);
      expect(await as("ada", "attemptInfo", [blob]), lane).toMatchObject(answer("pending"));
    }
  },
  120_000,
);

test("with effects analysis on, the grant routes carry the derived roster and envelopes", async () => {
  const artifact = await publishedOperations(SOURCE, "operation-storage-analysis", true);
  const route = (name: string) =>
    artifact.routes.find(({ path }) => path === `src/App.tsx/${name}`)!;
  // The effects analysis, the roster the gate reads and the host's narrowing name one capability.
  expect(route("grant").capabilityImports).toEqual([{ local: "Storage", path: ["storage"] }]);
  expect(route("grant").envelope.effects).toEqual([
    { kind: "calls", subject: "storage.grantUpload", tier: "exact" },
  ]);
  // A reach the analysis cannot name holds the whole namespace at envelope tier.
  for (const name of ["aliasGrant", "dynamicGrant"]) {
    expect(route(name).envelope.effects, name).toEqual(
      expect.arrayContaining([
        { kind: "reads", subject: "storage.*", tier: "envelope" },
        { kind: "writes", subject: "storage.*", tier: "envelope" },
      ]),
    );
  }
}, 60_000);

test("the closed rejection projection admits the capability refusals and nothing near them", () => {
  const repair = (id: string, params: object) => ({ id, params });
  const storage = repair("correct-storage-request", { reason: "query" });
  expect(handlerRejectDiagnostic("KST_STORAGE_REQUEST_INVALID", "user", storage)).toMatchObject({
    message: "KST_STORAGE_REQUEST_INVALID: query",
    repair: storage,
  });
  const denied = repair("sync-declaration", { add: ["storage.grantUpload"], remove: [] });
  expect(
    handlerRejectDiagnostic("KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS", "user", denied),
  ).toMatchObject({
    message: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    repair: denied,
  });
  for (const [code, fault, shape] of [
    ["KST_STORAGE_REQUEST_INVALID", "system", storage],
    [
      "KST_STORAGE_REQUEST_INVALID",
      "user",
      repair("correct-storage-request", { reason: "authored text" }),
    ],
    [
      "KST_STORAGE_REQUEST_INVALID",
      "user",
      repair("check-storage-authorization", { reason: "query" }),
    ],
    [
      "KST_STORAGE_ACCESS_DENIED",
      "user",
      repair("check-storage-authorization", { reason: "query" }),
    ],
    [
      "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      "user",
      repair("sync-declaration", { add: [1], remove: [] }),
    ],
  ] as const) {
    expect(handlerRejectDiagnostic(code, fault, shape)).toBeUndefined();
  }
});
