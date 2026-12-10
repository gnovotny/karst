/**
 * `asSystem` on a real host and a real database, with auth enabled: a webhook, and the project service's
 * `userScope` reaching the Worker through a program call. The extent's own cases are in
 * `invocation-access.test.ts`, and the strict refusals in `program-collection-bindings.test.ts`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { projectShape } from "@karst/db/shape";
import { fileRouteInventoryV1, fileRouteModuleFactsV1 } from "@karst/nf-transform";
import { decodeOperationResult, encodeTransportTuple } from "@karst/server-operation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { deriveProject } from "../../authoring/src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { PROGRAM_SERVER_HOST_PATHS_V1 } from "../src/program-server-host-protocol.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import { USER_ASSERTION_HEADER } from "../src/user-assertion-protocol.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";
import { programServerSuccessor } from "./fixtures/program-server-successor.js";
import {
  openTestEngineDatabase,
  SQL_TEST_ENGINES,
  type TestEngineDatabase,
} from "./fixtures/test-engine.js";

const TENANT = "as-system-host";
const TOKEN = "as-system-host-bearer";
const RUNTIME_IDENTITY = `b3:${"a".repeat(32)}`;
const ROUTING = { directory: "app/routes", pages: "explicit" } as const;
const PINS = { programId: "program:as-system", activationId: "activation:as-system" };
const ADA = "00000000-0000-8000-8000-00000000000a";

const APP_FILES = [
  { path: "app/main.tsx", source: "export default function App() { return <main>app</main>; }" },
  {
    path: "app/schema.ts",
    source: `import { collection } from "karst/db";
export const Invoice = collection("invoice", {
  ownerId: { type: "text" },
  amount: { type: "number", required: true },
}, { access: { ownerField: "ownerId", read: "owner", write: "none" } });
`,
  },
  {
    path: "app/source.ts",
    source: `import { asSystem } from "karst/auth";
import { find } from "karst/db";
export async function everyInvoice(): Promise<readonly { amount: number }[]> {
  "use server";
  return asSystem(() => find({ collection: "invoice", select: { amount: true }, limit: null }));
}
`,
  },
  {
    path: "app/routes/api/hook.ts",
    source: `import { asSystem, currentUser } from "karst/auth";
import { create, find, remove } from "karst/db";
const invoices = () => "invoice" as const;
export async function POST() {
  const before = await find({ collection: invoices(), select: { amount: true }, limit: null });
  await asSystem(() => create({ collection: invoices(), data: { ownerId: "${ADA}", amount: 5 }, select: { id: true } }));
  const everyone = await asSystem(() => find({ collection: invoices(), select: { amount: true }, limit: null }));
  const after = await find({ collection: invoices(), select: { amount: true }, limit: null });
  return { user: currentUser(), before: before.length, everyone: everyone.length, after: after.length };
}
export async function PUT() {
  try {
    await asSystem(() => create({ collection: invoices(), data: { ownerId: "${ADA}", amount: "not a number" as never }, select: { id: true } }));
    return { code: null };
  } catch (error) {
    return { code: (error as { code?: string }).code };
  }
}
export async function PATCH() {
  const codeOf = async (run: () => Promise<unknown>) => {
    try { await run(); return null; } catch (error) { return (error as { code?: string }).code; }
  };
  const row = { collection: invoices(), data: { ownerId: "${ADA}", amount: 7 }, select: { id: true } };
  const refused = await codeOf(() => create(row));
  const written = await asSystem(() => create(row));
  const removed = await codeOf(() => remove({ collection: invoices(), id: written.id }));
  const everyone = await asSystem(() => find({ collection: invoices(), select: { amount: true }, limit: null }));
  await asSystem(() => remove({ collection: invoices(), id: written.id }));
  return { refused, removed, written: everyone.some((invoice) => invoice.amount === 7) };
}
export async function GET() {
  const rows = await find({ collection: invoices(), select: { amount: true }, limit: null });
  return { user: currentUser(), rows: rows.length };
}
`,
  },
];

const PROGRAM_SOURCE = `import { query } from "@solidjs/router";
import { asSystem } from "karst/auth";
import { find } from "karst/db";
import { everyInvoice } from "../../app/source";
export function direct() {
  "use server";
  return asSystem(() => find({ collection: "invoice", select: { amount: true }, limit: null }));
}
export function linked() {
  "use server";
  return everyInvoice();
}
export function bound() {
  "use server";
  return find({ collection: "invoice", select: { amount: true }, limit: null });
}
const every = query(everyInvoice, "program-every");
export function Main() { return <button onClick={() => every()}>read</button>; }
`;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

describe.each(SQL_TEST_ENGINES)("asSystem on a host with auth enabled, on %s", (engine) => {
  let host: ServerHost;
  let database: TestEngineDatabase;
  let root: string;
  let origin: string;
  let token: string;
  let invokeEntry: (
    exportName: string,
    options: { userScope?: true; userToken?: string },
  ) => Promise<Record<string, unknown>>;
  let invokeSource: (options: { userScope?: true }) => Promise<Record<string, unknown>>;

  const postHost = async (path: string, body: Uint8Array | object) => {
    const response = await fetch(`http://127.0.0.1:${host.port()}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type":
          body instanceof Uint8Array ? "application/octet-stream" : "application/json",
      },
      body: body instanceof Uint8Array ? Buffer.from(body) : JSON.stringify(body),
    });
    const answer = (await response.json()) as Record<string, unknown>;
    expect(response.status, JSON.stringify(answer)).toBe(200);
    return answer;
  };
  const changeFacts = async () =>
    (
      await database.query(
        `select scope from ${engine === "sqlite" ? "karst_change_facts" : "karst.change_facts"} where scope = 'invoice'`,
      )
    ).rows.length;
  const hook = async (method: string, headers: Record<string, string> = {}) => {
    const response = await fetch(`${origin}/api/hook`, { method, headers });
    expect(response.status).toBe(200);
    return response.json();
  };

  beforeAll(async () => {
    const http = APP_FILES.find((file) => file.path.startsWith("app/routes/"))!;
    const project = await deriveProject(APP_FILES, {
      artifactPins: PINS,
      httpRoots: ["POST", "PUT", "PATCH", "GET"].map((localName) => ({
        modulePath: http.path,
        localName,
      })),
      routing: ROUTING,
    });
    const modules = new Map(project.files.map((file) => [file.path, file.module.nf]));
    const inventory = fileRouteInventoryV1({
      routing: ROUTING,
      modules: project.files.flatMap((file) => {
        const facts = fileRouteModuleFactsV1(
          { moduleAt: (path: string) => modules.get(path) as never },
          ROUTING,
          file.path,
          file.module.nf,
        );
        return facts === undefined ? [] : [facts];
      }),
      reservedHostPath: () => undefined,
    });
    const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
    const artifact = await buildPartitionedVersionArtifact({
      admissionConfiguration: { ...DEFAULT_ADMISSION_CONFIGURATION_V1, routing: ROUTING },
      project,
      tenantId: TENANT,
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: { modulePath: carrier.path, imports: carrier.imports },
      http: { projectScope: "project-as-system", structure: inventory.http },
    });
    root = await mkdtemp(join(tmpdir(), "karst-as-system-host-"));
    const image = await new FsArtifactStore(root).publish(artifact);
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: image,
        artifactPins: PINS,
        runtimePackageMaterialIdentity: RUNTIME_IDENTITY,
      },
    });
    database = await openTestEngineDatabase(engine, { hostTables: true });
    await createShapeDatabaseTransactionBinding(
      database.port,
      projectShape(artifact.entities ?? []),
    ).bootstrap();
    const port = await freePort();
    origin = `http://127.0.0.1:${port}`;
    const perimeter = validateAnonymousPerimeterConfig({
      localAppId: `local-app:${TENANT}`,
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
    const now = Date.now();
    const assertion = createUserAssertionSigner(TENANT);
    token = assertion.mint(
      {
        sub: ADA,
        sid: "session-ada",
        name: "Ada",
        email: "ada@example.test",
        platformRole: null,
        roles: [],
      },
      now,
    );
    host = new ServerHost({
      tenantId: TENANT,
      artifactRoot: root,
      port,
      pg: {} as HostConfig["pg"],
      authToken: TOKEN,
      applicationDatabasePort: database.port,
      ...(engine === "sqlite" ? { databaseEngine: "sqlite" as const } : {}),
      budgets: { allocPerRequest: 100_000, residueDeadlineMs: 15_000 },
      runtimePackageMaterialIdentity: RUNTIME_IDENTITY,
      artifactPins: PINS,
      userAssertion: createUserAssertionVerifier(assertion.verification),
      anonymousPerimeter: perimeter.ok,
      anonymousPerimeterRecordSink() {},
    });
    await host.listen();
    await host.activate(artifact.v);
    const fixture = await programServerSuccessor({
      selected,
      appFiles: APP_FILES.filter((file) => !file.path.startsWith("app/routes/")),
      programPath: "karst-programs/ops/main.tsx",
      programSource: PROGRAM_SOURCE,
      live: [],
    });
    await postHost(PROGRAM_SERVER_HOST_PATHS_V1.activate, fixture.bytes);
    const empty = encodeTransportTuple([]);
    if (!empty.ok) throw new Error("empty tuple refused");
    invokeEntry = (exportName, options) =>
      postHost(PROGRAM_SERVER_HOST_PATHS_V1.invoke, {
        activationId: fixture.binding.activationId,
        entryId: fixture.entries.get(exportName)!,
        encodedArgs: empty.encoded,
        ...options,
      });
    invokeSource = (options) =>
      postHost(PROGRAM_SERVER_HOST_PATHS_V1.invoke, {
        activationId: fixture.binding.activationId,
        querySourceId: fixture.binding.querySources[0]!.querySourceId,
        encodedArgs: empty.encoded,
        ...options,
      });
  }, 120_000);
  afterAll(async () => {
    await host?.close();
    await database?.close();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  it("a webhook with no session writes a rule-bearing collection and records its change fact", async () => {
    const before = await changeFacts();
    expect(await hook("POST")).toEqual({ user: null, before: 0, everyone: 1, after: 0 });
    expect(await changeFacts()).toBe(before + 1);
    expect((await database.query("select amount from invoice")).rows).toHaveLength(1);
    // Rules are back for the same signed-out caller, and bind the row's owner as themselves.
    expect(await hook("GET")).toEqual({ user: null, rows: 0 });
    expect(await hook("GET", { [USER_ASSERTION_HEADER]: token })).toEqual({
      user: { id: ADA, name: "Ada", email: "ada@example.test" },
      rows: 1,
    });
  });

  it("still validates inside the extent, and an invalid write records nothing", async () => {
    const facts = await changeFacts();
    const rows = (await database.query("select id from invoice")).rows.length;
    expect(await hook("PUT")).toEqual({ code: "KST_FIELD_TYPE_MISMATCH" });
    expect(await changeFacts()).toBe(facts);
    expect((await database.query("select id from invoice")).rows).toHaveLength(rows);
  });

  it("a write its rules would refuse passes inside the extent, and refuses again outside it", async () => {
    const rows = (await database.query("select id from invoice")).rows.length;
    expect(await hook("PATCH")).toEqual({
      refused: "KST_ACCESS_RULE_DENIED",
      removed: "KST_WRITE_TARGET_STALE",
      written: true,
    });
    expect((await database.query("select id from invoice")).rows).toHaveLength(rows);
  });

  it("the project service's userScope refuses a program KST_AS_SYSTEM_REFUSED, directly and through a linked export", async () => {
    for (const name of ["direct", "linked"]) {
      expect(await invokeEntry(name, { userScope: true, userToken: token }), name).toMatchObject({
        ok: false,
        error: {
          code: "KST_AS_SYSTEM_REFUSED",
          repair: { id: "remove-as-system", params: { reason: "user-scope-program" } },
        },
      });
    }
    // A program's query source never gets that far: asSystem is outside its closed read envelope,
    // whoever owns the program.
    for (const options of [{ userScope: true as const }, {}]) {
      expect(await invokeSource(options)).toMatchObject({
        ok: false,
        error: {
          code: "KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED",
          reason: "environment-unsupported",
          message: expect.stringContaining("callable asSystem"),
        },
      });
    }
    // Its own rows, under the rules, are all such a program reads.
    const bound = await invokeEntry("bound", { userScope: true, userToken: token });
    expect(decodeOperationResult(bound.encodedResult as string)).toMatchObject({
      ok: true,
      value: [{ amount: 5 }],
    });
  });

  it("an author's program call passes", async () => {
    for (const name of ["direct", "linked"]) {
      const answer = await invokeEntry(name, {});
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(decodeOperationResult(answer.encodedResult as string)).toMatchObject({
        ok: true,
        value: [{ amount: 5 }],
      });
    }
    const signedOut = await invokeEntry("bound", {});
    expect(decodeOperationResult(signedOut.encodedResult as string)).toEqual({
      ok: true,
      value: [],
    });
  });
});
