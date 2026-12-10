import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HandlerFailureReport } from "../src/server-operation-runtime.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PARTIAL_PREVIEW_HEADER } from "@karst/server-operation";
import { projectShape, renderKarstMetadataDdl } from "@karst/db/shape";
import {
  fileRouteInventoryV1,
  fileRouteModuleFactsV1,
  nativeFileRoutePagesStructureV1,
} from "@karst/nf-transform";
import { renderApprovedKitBootstrap } from "../../db/src/shape/kit-diff.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import type { VersionArtifact } from "../src/artifact.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost } from "../src/host.js";
import {
  HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER,
  HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER,
  HTTP_ENTRY_PUBLIC_ORIGIN_HEADER,
  httpEntryPublicOriginCredentialV1,
} from "../src/http-entry-protocol.js";
import type { HttpEntryStreamFault } from "../src/http-entry.js";
import {} from "../src/database-port.js";
import { USER_ASSERTION_HEADER } from "../src/user-assertion-protocol.js";
import {
  createUserAssertionSigner,
  createUserAssertionVerifier,
  type UserAssertionVerifier,
} from "../src/user-assertion.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";

// HTTP entries of an explicit-page project served by the native host.
const ROUTING = { directory: "app/routes", pages: "explicit" } as const;
const OPERATOR_TOKEN = "http-entry-operator";
const PINS = { programId: "program:http-entry", activationId: "activation:http-entry" };
type Event = "{ request: Request; params: Record<string, string> }";
const EVENT: Event = "{ request: Request; params: Record<string, string> }";

const DB = 'import { create, drizzle, find } from "karst/db";';
// Route handlers are server entry roots: they and their handler-only helpers import the database
// directly. `app/notes.ts` keeps one server function, called from a handler.
const SOURCES: Readonly<Record<string, string>> = {
  "app/main.tsx": "export function App() { return <main />; }\n",
  "app/notes.ts": `"use server";
import { collection, create } from "karst/db";
const Notes = collection("notes", { title: { type: "text", required: true, unique: true } });
export async function createNote(title: string) {
  const note = await create({ collection: "notes", data: { title } });
  return note.title;
}
`,
  "app/routes/api/notes.ts": `${DB}
function listed() {
  return find({ collection: "notes", select: { title: true }, sort: [{ title: "asc" }] });
}
export async function GET() { return listed(); }
export async function POST(event: ${EVENT}) {
  const body = await event.request.json();
  const note = await create({ collection: "notes", data: { title: body.title } });
  return Response.json({ title: note.title }, { status: 201 });
}
`,
  "app/routes/api/items/[id].ts": `export function GET(event: ${EVENT}) {
  const headers = event.request.headers;
  return { id: event.params.id, url: event.request.url, authorization: headers.get("authorization"),
    cookie: headers.get("cookie"), apiKey: headers.get("x-api-key"), user: headers.get("x-karst-user") };
}
export function PUT() { return "replaced"; }
export function DELETE() { return new Response(null, { status: 204 }); }
`,
  "app/routes/api/cookies.ts": `export function GET(event: ${EVENT} & { response: { headers: Headers } }) {
  // Response-stub writes fold onto the returned response as upstream's server entry folds them.
  event.response.headers.append("set-cookie", "c=3; Path=/");
  event.response.headers.set("x-stub", "1");
  event.response.headers.set("x-own", "stub");
  const headers = new Headers({ "x-own": "response" });
  headers.append("set-cookie", "a=1; Path=/");
  headers.append("set-cookie", "b=2; Path=/");
  return new Response("cookies", { status: 203, headers });
}
`,
  "app/routes/api/parse-fails.ts": `export function GET() { JSON.parse("{"); return new Response("x"); }
`,
  "app/routes/api/head.ts": `export function GET() { return new Response("get body", { headers: { "x-served": "get" } }); }
export function HEAD() { return new Response(null, { headers: { "x-served": "head", "content-length": "8" } }); }
`,
  "app/routes/api/empty.ts": `export function GET() { return undefined; }
export function PATCH() { return undefined; }
`,
  "app/routes/api/echo.ts": `export function GET(event: ${EVENT}) {
  const headers = event.request.headers;
  return new Response(JSON.stringify({ url: event.request.url, host: headers.get("host"), origin: headers.get("origin"),
    referer: headers.get("referer"), names: [...headers.keys()].filter((name) => name.startsWith("x-")) }), {
    headers: { "content-type": "application/json", "x-karst-invocation-id": "forged", "x-app": "kept" },
  });
}
`,
  // A route file may re-export its handler; the declaring module is the handler's module.
  "app/lib/notes-handler.ts": `${DB}
export async function GET() { return { count: (await find({ collection: "notes", select: { title: true } })).length }; }
`,
  "app/routes/api/count.ts": 'export { GET } from "../../lib/notes-handler";\n',
  "app/routes/api/redirect.ts": `export function GET() {
  return new Response(null, { status: 302, headers: { location: "/next" } });
}
`,
  "app/routes/api/cached.ts": `export function GET() {
  return new Response(null, { status: 304, headers: { etag: '"v1"' } });
}
`,
  "app/routes/api/caught.ts": `${DB}
export async function POST() {
  await create({ collection: "notes", data: { title: "caught-before" } });
  try {
    await create({ collection: "notes", data: { title: "dup" } });
  } catch {
    return new Response("duplicate", { status: 409 });
  }
  return "inserted";
}
`,
  "app/routes/api/throws.ts": `import { createNote } from "../../notes";
export async function POST() {
  await createNote("throw-a");
  await createNote("throw-b");
  throw new Error("handler failed");
}
`,
  "app/routes/api/native.ts": `${DB}
import { notes } from "karst/db/schema";
import { eq } from "drizzle-orm";
export async function POST() {
  await create({ collection: "notes", data: { title: "native-before" } });
  try {
    await drizzle.update(notes).set({ title: "dup" }).where(eq(notes.title, "native-before"));
  } catch {
    return "caught";
  }
  return "renamed";
}
`,
  "app/routes/api/native-insert.ts": `${DB}
import { notes } from "karst/db/schema";
export async function POST() {
  await create({ collection: "notes", data: { title: "native-insert-before" } });
  try {
    await drizzle.insert(notes).values({ title: "dup" });
  } catch {
    return "caught";
  }
  return "inserted";
}
`,
  "app/routes/api/native-read.ts": `${DB}
import { notes } from "karst/db/schema";
import { eq } from "drizzle-orm";
export async function POST() {
  try {
    await drizzle.select().from(notes).where(eq(notes.id, "not-a-uuid"));
  } catch {
    return "caught";
  }
  return "read";
}
`,
  "app/routes/api/native-next.ts": `${DB}
import { notes } from "karst/db/schema";
import { eq } from "drizzle-orm";
export async function POST() {
  try {
    await drizzle.select().from(notes).where(eq(notes.id, "not-a-uuid"));
  } catch {}
  await create({ collection: "notes", data: { title: "native-next" } });
  return "created";
}
`,
  "app/routes/api/secret.ts": `${DB}
export async function POST() {
  await create({ collection: "notes", data: { title: "secret-echo" } });
  return "token sk-abcdefghijklmnop";
}
`,
  "app/routes/api/me.ts": `import { currentUser } from "karst/auth";
export function GET() { return { user: currentUser() }; }
`,
  "app/routes/api/late.ts": `${DB}
async function* lateBody() {
  const rows = await find({ collection: "notes", select: { title: true } });
  yield new TextEncoder().encode(String(rows.length));
}
export function GET() { return new Response(ReadableStream.from(lateBody())); }
`,
  // Streamed bodies. `hold()` parks a producer until `POST /api/gate`, so
  // each case controls exactly when the body moves on.
  "app/lib/gate.ts": `let release: (() => void) | undefined = undefined;
let produced = 0;
const finished: string[] = [];
export function hold(): Promise<void> { return new Promise((resolve) => { release = resolve; }); }
export function open(): void { release?.(); }
export function piece(size: number): Uint8Array { produced += 1; return new Uint8Array(size).fill(97); }
export function finish(title: string): void { finished.push(title); }
export function counts() { return { produced, finished }; }
`,
  "app/routes/api/abortable.ts": `let started = false;
let aborted = false;
export async function GET(event: ${EVENT}) {
  started = true;
  await new Promise((resolve) => event.request.signal.addEventListener("abort", resolve));
  aborted = true;
  return "after abort";
}
export function POST() { return { started, aborted }; }
`,
  "app/routes/api/gate.ts": `import { counts, open } from "../../lib/gate";
export function POST() { open(); return "opened"; }
export function GET() { return counts(); }
`,
  "app/routes/api/stream.ts": `${DB}
import { hold, piece, finish } from "../../lib/gate";
async function* body(title: string) {
  try {
    yield new TextEncoder().encode("first;");
    await hold();
    if (title === "stream-late") await find({ collection: "notes", select: { title: true } });
    if (title === "stream-fails") throw new Error("stream source failed");
    if (title === "stream-secret") yield new TextEncoder().encode("token sk-abcdefghijklmnop");
    if (title === "stream-endless") for (;;) yield piece(16384);
    yield new TextEncoder().encode("second");
  } finally {
    finish(title);
  }
}
export async function POST(event: ${EVENT}) {
  const title = new URL(event.request.url).searchParams.get("title")!;
  if (title !== "stream-late" && title !== "stream-endless") await create({ collection: "notes", data: { title } });
  return new Response(ReadableStream.from(body(title)), { headers: { "content-type": "text/plain" } });
}
`,
};

// Immediate handlers: each collection operation commits alone. `hold()` stands in for a `fetch`.
const IMMEDIATE_SOURCES: Readonly<Record<string, string>> = {
  "app/main.tsx": "export function App() { return <main />; }\n",
  "app/notes.ts": `"use server";
import { collection } from "karst/db";
const Notes = collection("notes", { title: { type: "text", required: true, unique: true } });
`,
  "app/lib/gate.ts": `let opened = false;
let release: (() => void) | undefined = undefined;
export function hold(): Promise<void> {
  return opened ? Promise.resolve() : new Promise((resolve) => { release = resolve; });
}
export function open(): void { opened = true; release?.(); }
`,
  "app/routes/api/open.ts": `import { open } from "../../lib/gate";
export function POST() { open(); return "opened"; }
`,
  "app/routes/api/write.ts": `${DB}
export async function POST(event: ${EVENT}) {
  const title = new URL(event.request.url).searchParams.get("title")!;
  await create({ collection: "notes", data: { title } });
  return "written";
}
`,
  "app/routes/api/throws.ts": `${DB}
export async function POST() {
  "use autocommit";
  await create({ collection: "notes", data: { title: "throw-a" } });
  await create({ collection: "notes", data: { title: "throw-b" } });
  throw new Error("handler failed");
}
`,
  "app/routes/api/whole-throws.ts": `${DB}
export async function POST() {
  "use transaction";
  await create({ collection: "notes", data: { title: "whole-a" } });
  throw new Error("handler failed");
}
`,
  "app/routes/api/held.ts": `${DB}
import { hold } from "../../lib/gate";
export async function POST() {
  "use autocommit";
  await create({ collection: "notes", data: { title: "held-before" } });
  await hold();
  await create({ collection: "notes", data: { title: "held-after" } });
  return "done";
}
`,
  "app/routes/api/secret.ts": `${DB}
export async function POST() {
  "use autocommit";
  await create({ collection: "notes", data: { title: "secret-echo" } });
  return "token sk-abcdefghijklmnop";
}
`,
  "app/routes/api/unawaited.ts": `${DB}
export async function POST() {
  "use autocommit";
  void create({ collection: "notes", data: { title: "unawaited" } });
  return "returned";
}
`,
  "app/routes/api/unawaited-failure.ts": `${DB}
export async function POST() {
  "use autocommit";
  await create({ collection: "notes", data: { title: "unawaited-duplicate" } });
  void create({ collection: "notes", data: { title: "unawaited-duplicate" } }).catch(() => undefined);
  return "returned";
}
`,
  "app/routes/api/caught.ts": `${DB}
export async function POST() {
  "use autocommit";
  await create({ collection: "notes", data: { title: "caught-1" } });
  let outcome = "not caught";
  try {
    await create({ collection: "notes", data: { title: "caught-1" } });
  } catch {
    outcome = "caught";
  }
  await create({ collection: "notes", data: { title: "caught-2" } });
  return outcome;
}
`,
  "app/routes/api/native.ts": `${DB}
import { notes } from "karst/db/schema";
export async function POST() {
  "use autocommit";
  await drizzle.insert(notes).values({ title: "native-1" });
  try {
    await drizzle.insert(notes).values({ title: "native-1" });
  } catch {}
  await create({ collection: "notes", data: { title: "native-2" } });
  return "kept";
}
`,
  "app/routes/api/stream.ts": `${DB}
async function* body() {
  yield new TextEncoder().encode("first;");
  await find({ collection: "notes", select: { title: true } });
  yield new TextEncoder().encode("second");
}
export async function POST() {
  "use autocommit";
  await create({ collection: "notes", data: { title: "streamed" } });
  return new Response(ReadableStream.from(body()));
}
`,
  ...transactionRoutes("immediate", "use autocommit"),
  ...transactionRoutes("whole", "use transaction"),
};

/** One handler per `transaction` behaviour, under one commit mode, its titles prefixed with `tag`. */
function transactionRoutes(tag: string, directive: string): Readonly<Record<string, string>> {
  const IMPORTS =
    'import { create, drizzle, transaction } from "karst/db";\nimport { notes } from "karst/db/schema";';
  const route = (name: string, body: string): Readonly<Record<string, string>> => ({
    [`app/routes/api/group-${tag}-${name}.ts`]: `${IMPORTS}
export async function POST() {
  "${directive}";
${body}
}
`,
  });
  const write = (title: string) =>
    `create({ collection: "notes", data: { title: "${tag}-${title}" } })`;
  return {
    ...route(
      "returns",
      `  return transaction(async () => {
    await ${write("returns-a")};
    await ${write("returns-b")};
    return "kept";
  });`,
    ),
    // The handler catches the throw and goes on: only the group is discarded.
    ...route(
      "throws",
      `  let outcome = "not thrown";
  try {
    await transaction(async () => {
      await ${write("throws-a")};
      await ${write("throws-b")};
      throw new Error("declined");
    });
  } catch (error) {
    outcome = (error as Error).message;
  }
  await ${write("throws-after")};
  return outcome;`,
    ),
    ...route(
      "caught",
      `  return transaction(async () => {
    await ${write("caught-a")};
    let outcome = "not caught";
    try {
      await ${write("caught-a")};
    } catch {
      outcome = "caught";
    }
    await ${write("caught-b")};
    return outcome;
  });`,
    ),
    ...route(
      "nested",
      `  return transaction(async () => {
    await ${write("nested-outer")};
    const outcome = await transaction(async () => {
      await ${write("nested-inner")};
      throw new Error("inner");
    }).catch((error) => (error as Error).message);
    await ${write("nested-after")};
    return outcome;
  });`,
    ),
    // PostgreSQL aborted the transaction: returning from the callback refuses and saves nothing.
    ...route(
      "native",
      `  await drizzle.insert(notes).values({ title: "${tag}-native-a" });
  let code: string | undefined;
  try {
    await transaction(async () => {
      await drizzle.insert(notes).values({ title: "${tag}-native-b" });
      try {
        await drizzle.insert(notes).values({ title: "${tag}-native-b" });
      } catch {}
    });
  } catch (error) {
    code = (error as { code?: string }).code;
  }
  await drizzle.insert(notes).values({ title: "${tag}-native-c" });
  return code ?? "saved";`,
    ),
    // The savepoint of `caught-a`'s operation cannot be released in an aborted transaction.
    ...route(
      "native-after-operation",
      `  let code: string | undefined;
  try {
    await transaction(async () => {
      await ${write("poison-a")};
      try {
        await drizzle.insert(notes).values({ title: "${tag}-poison-a" });
      } catch {}
    });
  } catch (error) {
    code = (error as { code?: string }).code;
  }
  await ${write("poison-after")};
  return code ?? "saved";`,
    ),
    [`app/group-saver-${tag}.ts`]: `import { create } from "karst/db";
export async function saver${tag}(title: string) {
  "use server";
  return create({ collection: "notes", data: { title } });
}
`,
    [`app/routes/api/group-${tag}-callee.ts`]: `import { transaction } from "karst/db";
import { saver${tag} } from "../../group-saver-${tag}";
export async function POST() {
  "${directive}";
  await transaction(async () => { await saver${tag}("${tag}-callee-kept"); });
  let outcome = "not thrown";
  try {
    await transaction(async () => {
      await saver${tag}("${tag}-callee-discarded");
      throw new Error("declined");
    });
  } catch (error) {
    outcome = (error as Error).message;
  }
  return outcome;
}
`,
    ...route(
      "queued",
      `  void ${write("queued-a")};
  void transaction(async () => { await ${write("queued-b")}; });
  return "returned";`,
    ),
    ...route(
      "two-unawaited",
      `  await ${write("two-before")};
  void ${write("two-a")};
  void ${write("two-b")};
  return "returned";`,
    ),
    ...route(
      "deadline",
      `  return transaction(async () => {
    await ${write("deadline")};
    await new Promise(() => {});
  });`,
    ),
    ...route(
      "late",
      `  let resume = () => {};
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  let late: Promise<unknown> = Promise.resolve();
  await transaction(async () => {
    late = gate.then(() => ${write("late")});
  });
  resume();
  return late.then(() => "ran", (error) => (error as { code?: string }).code);`,
    ),
  };
}

async function publish(
  input: Readonly<Record<string, string>> = SOURCES,
  extraRoots: readonly { modulePath: string; localName: string }[] = [
    { modulePath: "app/lib/notes-handler.ts", localName: "GET" },
  ],
  commit?: "autocommit",
): Promise<VersionArtifact> {
  const sources = Object.entries(input).map(([path, source]) => ({ path, source }));
  // Handler functions are server entry roots, so their database imports derive: name them here
  // and check them against the inventory the derived modules produce.
  const roots = [
    ...Object.entries(input)
      .filter(([path]) => path.startsWith("app/routes/"))
      .flatMap(([path, source]) =>
        [...source.matchAll(/export (?:async )?function ([A-Z]+)\(/gu)].map((match) => ({
          modulePath: path,
          localName: match[1]!,
        })),
      ),
    ...extraRoots,
  ];
  const project = await deriveProject(sources, {
    artifactPins: PINS,
    httpRoots: roots,
    routing: ROUTING,
  });
  const modules = new Map(project.files.map((file) => [file.path, file.module.nf]));
  const resolution = { moduleAt: (path: string) => modules.get(path) as never };
  const inventory = fileRouteInventoryV1({
    routing: ROUTING,
    modules: project.files.flatMap((file) => {
      const facts = fileRouteModuleFactsV1(resolution, ROUTING, file.path, file.module.nf);
      return facts === undefined ? [] : [facts];
    }),
    reservedHostPath: () => undefined,
  });
  expect(inventory.diagnostics).toEqual([]);
  const key = (root: { modulePath: string; localName: string }) =>
    `${root.modulePath}#${root.localName}`;
  expect(inventory.http.entries.map((entry) => key(entry.declaration)).sort()).toEqual(
    roots.map(key).sort(),
  );
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  return buildPartitionedVersionArtifact({
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      routing: ROUTING,
      ...(commit === undefined ? {} : { commit }),
    },
    project,
    tenantId: "http-entry-dispatch",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { modulePath: carrier.path, imports: carrier.imports },
    http: { projectScope: "project-http-entry", structure: inventory.http },
  });
}

async function freePort(): Promise<number> {
  const reservation = createServer();
  await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  return port;
}

describe("HTTP entry dispatch on the native host", () => {
  const cleanup: Array<() => Promise<unknown>> = [];
  let artifact: VersionArtifact;
  let root: string;
  let database: Awaited<ReturnType<typeof openPostgresTestDatabase>>;
  let origin: string;

  // One host per state: the restart case starts the second on the same artifact root.
  async function startHost(
    options: {
      readonly perimeter?: boolean;
      readonly userAssertion?: UserAssertionVerifier;
    } = {},
  ): Promise<ServerHost> {
    const port = await freePort();
    origin = `http://127.0.0.1:${port}`;
    const perimeter = validateAnonymousPerimeterConfig({
      localAppId: `local-app:${artifact.tenantId}`,
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
    const host = new ServerHost({
      tenantId: artifact.tenantId,
      artifactRoot: root,
      port,
      pg: database.config,
      authToken: OPERATOR_TOKEN,
      applicationDatabasePort: database.port(),
      budgets: { allocPerRequest: 100_000, residueDeadlineMs: 15_000 },
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      artifactPins: PINS,
      httpEntryStreamFaultSink: (fault) => streamFaults.push(fault),
      reportHandlerFailure: (failure) => handlerFailures.push(failure),
      // Long enough that a close waiting on an open body would show: shutdown cuts bodies first.
      shutdownDrainMs: 20_000,
      ...(options.userAssertion === undefined ? {} : { userAssertion: options.userAssertion }),
      ...(options.perimeter === false
        ? {}
        : { anonymousPerimeter: perimeter.ok, anonymousPerimeterRecordSink() {} }),
    });
    await host.listen();
    await host.activate(artifact.v);
    return host;
  }

  let host: ServerHost;
  const streamFaults: HttpEntryStreamFault[] = [];
  const handlerFailures: HandlerFailureReport[] = [];
  beforeAll(async () => {
    artifact = await publish();
    root = await mkdtemp(join(tmpdir(), "karst-http-entry-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    await new FsArtifactStore(root).publish(artifact);
    database = await openPostgresTestDatabase();
    cleanup.push(() => database.close());
    await database.exec(
      renderKarstMetadataDdl() +
        "\n" +
        (await renderApprovedKitBootstrap(projectShape(artifact.entities ?? []))),
    );
    host = await startHost();
  }, 120_000);
  afterAll(async () => {
    await host?.close();
    for (const close of cleanup.splice(0).reverse()) await close();
  });

  const request = (path: string, init: RequestInit = {}) =>
    fetch(`${origin}${path}`, { redirect: "manual", ...init });
  const titles = async (): Promise<string[]> =>
    (await database.query("select title from notes order by title")).rows.map((row) =>
      String(row.title),
    );

  it("serves GET and POST with params, the request's own URL and its application headers", async () => {
    // HTTP entries mint no server-function routes; the one server function is the only route.
    expect(artifact.routes.map((route) => route.path).sort()).toEqual(["app/notes.ts/createNote"]);
    const created = await request("/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "dup" }),
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ title: "dup" });
    const listed = await request("/api/notes");
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual([{ title: "dup" }]);

    // The operator bearer is application data here: the handler receives it and the request
    // stays anonymous, so an unknown path is still the coded 404 rather than the bearer ladder.
    const item = await request("/api/items/7?q=1", {
      headers: {
        authorization: `Bearer ${OPERATOR_TOKEN}`,
        "x-api-key": "key-1",
        "x-karst-user": "user-1",
        cookie: "a=1; b=2",
      },
    });
    expect(await item.json()).toEqual({
      id: "7",
      url: `${origin}/api/items/7?q=1`,
      authorization: `Bearer ${OPERATOR_TOKEN}`,
      cookie: "a=1; b=2",
      apiKey: "key-1",
      user: null,
    });
    const operatorMiss = await request("/api/nope", {
      headers: { authorization: `Bearer ${OPERATOR_TOKEN}` },
    });
    expect(operatorMiss.status).toBe(404);
    expect(await operatorMiss.json()).toMatchObject({ code: "KST_HTTP_ROUTE_NOT_FOUND" });
    const put = await request("/api/items/7", { method: "PUT" });
    expect([put.status, await put.text()]).toEqual([200, "replaced"]);
  });

  it("refuses a write a page marks while it shows a partial preview, before the handler runs, and serves its reads", async () => {
    const marked = { [PARTIAL_PREVIEW_HEADER]: "1" };
    const before = await titles();
    const refused = await request("/api/notes", {
      method: "POST",
      headers: { ...marked, "content-type": "application/json" },
      body: JSON.stringify({ title: "partial" }),
    });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
      fault: "user",
      repair: { id: "retry-after", params: { reason: "preview-in-progress", use: "write" } },
    });
    expect(await titles()).toEqual(before);
    // A GET runs; a handler whose effects show no write runs whatever its method.
    const listed = await request("/api/notes", { headers: marked });
    expect([listed.status, await listed.json()]).toEqual([200, before.map((title) => ({ title }))]);
    const put = await request("/api/items/7", { method: "PUT", headers: marked });
    expect([put.status, await put.text()]).toEqual([200, "replaced"]);
    // Unmarked, the same write runs.
    const created = await request("/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "partial" }),
    });
    expect(created.status).toBe(201);
    await database.query("delete from notes where title = 'partial'");
  });

  it("names the gateway's proven public origin to the handler and keeps Karst-private headers out both ways", async () => {
    const publicOrigin = "http://127.0.0.1:3000";
    const echoed = await request("/api/echo?x=1", {
      headers: {
        [HTTP_ENTRY_PUBLIC_ORIGIN_HEADER]: publicOrigin,
        [HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER]: httpEntryPublicOriginCredentialV1(
          OPERATOR_TOKEN,
          publicOrigin,
        ),
        origin,
        referer: `${origin}/page?y=2`,
        "x-karst-project-client": "pbc1_forged",
        "x-app-request": "1",
      },
    });
    expect(echoed.status).toBe(200);
    expect(await echoed.json()).toEqual({
      url: `${publicOrigin}/api/echo?x=1`,
      host: "127.0.0.1:3000",
      origin: publicOrigin,
      referer: `${publicOrigin}/page?y=2`,
      names: ["x-app-request"],
    });
    // A handler cannot hand the gateway a Karst-private header.
    expect([echoed.headers.get("x-karst-invocation-id"), echoed.headers.get("x-app")]).toEqual([
      null,
      "kept",
    ]);
    // An origin the host token does not prove is refused as a Host that names no URL.
    const forged = await request("/api/echo", {
      headers: {
        [HTTP_ENTRY_PUBLIC_ORIGIN_HEADER]: "http://forged.invalid",
        [HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER]: httpEntryPublicOriginCredentialV1(
          "other-token",
          "http://forged.invalid",
        ),
      },
    });
    expect(forged.status).toBe(400);
    expect(await forged.json()).toMatchObject({ code: "host-header-invalid", fault: "user" });
    // Without the gateway the request's own Host names the origin.
    expect((await (await request("/api/echo")).json()).url).toBe(`${origin}/api/echo`);
  });

  it("serves a handler a route file re-exports from another module", async () => {
    const counted = await request("/api/count");
    expect(counted.status).toBe(200);
    expect(await counted.json()).toMatchObject({ count: expect.any(Number) });
  });

  it("preserves repeated Set-Cookie, redirects and bodyless statuses", async () => {
    const cookies = await request("/api/cookies");
    expect(cookies.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/", "c=3; Path=/"]);
    expect([cookies.status, cookies.headers.get("x-stub"), cookies.headers.get("x-own")]).toEqual([
      203,
      "1",
      "response",
    ]);
    expect(await cookies.text()).toBe("cookies");
    const redirect = await request("/api/redirect");
    expect([redirect.status, redirect.headers.get("location")]).toEqual([302, "/next"]);
    const deleted = await request("/api/items/7", { method: "DELETE" });
    expect([deleted.status, await deleted.text()]).toEqual([204, ""]);
    const cached = await request("/api/cached");
    expect([cached.status, cached.headers.get("etag"), await cached.text()]).toEqual([
      304,
      '"v1"',
      "",
    ]);
  });

  it("serves HEAD from an explicit HEAD, else from GET without its body", async () => {
    const explicit = await request("/api/head", { method: "HEAD" });
    // HEAD keeps the handler's own Content-Length and adds none, as the stock built server does.
    expect([
      explicit.status,
      explicit.headers.get("x-served"),
      explicit.headers.get("content-length"),
    ]).toEqual([200, "head", "8"]);
    const fromGet = await request("/api/cookies", { method: "HEAD" });
    expect(fromGet.headers.get("content-length")).toBeNull();
    expect([fromGet.status, fromGet.headers.getSetCookie().length, await fromGet.text()]).toEqual([
      203,
      3,
      "",
    ]);
    // A GET handler that returns nothing answers 404 with no body, and so does HEAD served by it
    // (filesystem-routing 0.5.0 declines HEAD like GET); other methods fault.
    const empty = await request("/api/empty");
    expect([empty.status, await empty.text()]).toEqual([404, ""]);
    const emptyHead = await request("/api/empty", { method: "HEAD" });
    expect(emptyHead.status).toBe(404);
    const patched = await request("/api/empty", { method: "PATCH" });
    expect(patched.status).toBe(500);
    expect(await patched.json()).toMatchObject({
      code: "KST_HTTP_RESPONSE_MISSING",
      repair: {
        id: "http-response-missing",
        params: {
          method: "PATCH",
          path: "/api/empty",
          file: "app/routes/api/empty.ts",
          export: "PATCH",
        },
      },
    });
  });

  it("hides a built-in's error from the caller and reports its text", async () => {
    const parse = await request("/api/parse-fails");
    expect(parse.status).toBe(500);
    const answer = await parse.text();
    expect(JSON.parse(answer)).toMatchObject({
      code: "KST_UNCODED_INTERNAL_ERROR",
      message: "internal error",
    });
    expect(answer).not.toContain("SyntaxError");
    expect(handlerFailures).toContainEqual({
      entry: "GET /api/parse-fails",
      text: expect.stringContaining("SyntaxError"),
    });
  });

  it("answers unmatched requests with the coded 404 and leaves page navigations and artifact routes to the ladder", async () => {
    const unknown = await request("/api/unknown", { headers: { accept: "application/json" } });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({
      code: "KST_HTTP_ROUTE_NOT_FOUND",
      repair: {
        id: "http-route-not-found",
        params: { method: "GET", path: "/api/unknown", reason: "no-route" },
      },
    });
    const method = await request("/api/items/7", { method: "PATCH" });
    expect(method.status).toBe(404);
    expect(await method.json()).toMatchObject({
      code: "KST_HTTP_ROUTE_NOT_FOUND",
      repair: { params: { reason: "method" } },
    });
    // A POST is no exception: an entry path without POST is `method`, an unknown path `no-route`.
    const postMethod = await request("/api/items/7", { method: "POST" });
    expect([postMethod.status, (await postMethod.json()).repair.params.reason]).toEqual([
      404,
      "method",
    ]);
    const postMissing = await request("/missing/api", { method: "POST" });
    expect(await postMissing.json()).toMatchObject({
      code: "KST_HTTP_ROUTE_NOT_FOUND",
      repair: { params: { method: "POST", reason: "no-route" } },
    });
    // The ladder still receives page navigations and POSTs to the image's artifact routes.
    for (const [path, init] of [
      ["/missing/page", { headers: { accept: "text/html" } }],
      ["/missing/page", { headers: { "sec-fetch-dest": "document" } }],
      ["/app/notes.ts/createNote", { method: "POST" }],
    ] as const) {
      const passed = await request(path, init);
      expect(passed.status, JSON.stringify(init)).not.toBe(404);
      expect(await passed.text(), JSON.stringify(init)).not.toContain("KST_HTTP_ROUTE_NOT_FOUND");
    }
    // A gateway-forwarded POST never reaches an artifact route, even with an operator bearer: the
    // forwarded `authorization` is the application's.
    const publicOrigin = "http://127.0.0.1:3000";
    const forwarded = await request("/app/notes.ts/createNote", {
      method: "POST",
      headers: {
        authorization: `Bearer ${OPERATOR_TOKEN}`,
        "content-type": "application/json",
        [HTTP_ENTRY_PUBLIC_ORIGIN_HEADER]: publicOrigin,
        [HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER]: httpEntryPublicOriginCredentialV1(
          OPERATOR_TOKEN,
          publicOrigin,
        ),
      },
      body: JSON.stringify(["forwarded"]),
    });
    expect(forwarded.status).toBe(404);
    expect(await forwarded.json()).toMatchObject({
      code: "KST_HTTP_ROUTE_NOT_FOUND",
      repair: { params: { method: "POST", reason: "no-route" } },
    });
  });

  it("refuses an over-limit body before the handler runs", async () => {
    const body = new Uint8Array(8 * 1024 * 1024 + 1);
    const refused = await request("/api/notes", { method: "POST", body });
    expect(refused.status).toBe(413);
    expect(await refused.json()).toMatchObject({
      code: "KST_HTTP_BODY_TOO_LARGE",
      repair: { id: "http-body-too-large" },
    });
  });

  it("commits a handler's caught collection failure with its other writes and rolls back a throw", async () => {
    const caught = await request("/api/caught", { method: "POST" });
    expect([caught.status, await caught.text()]).toEqual([409, "duplicate"]);
    expect(await titles()).toEqual(["caught-before", "dup"]);
    const thrown = await request("/api/throws", { method: "POST" });
    expect(thrown.status).toBeGreaterThanOrEqual(400);
    expect(await thrown.json()).toMatchObject({ code: "KST_UNCAUGHT_THROW" });
    // A native update whose target is not an exact id fails at staging, before any SQL: the
    // transaction is not aborted, so catching it keeps the handler's other write.
    const native = await request("/api/native", { method: "POST" });
    expect([native.status, await native.text()]).toEqual([200, "caught"]);
    expect(await titles()).toEqual(["caught-before", "dup", "native-before"]);
    // A native statement PostgreSQL fails has no savepoint and aborts the transaction. Catching
    // it refuses KST_REQUEST_TRANSACTION_ABORTED as the export does, after a write (nothing it wrote commits) and
    // without one (COMMIT would end as ROLLBACK). A later operation refuses it itself, without
    // reaching PostgreSQL.
    for (const path of ["/api/native-insert", "/api/native-read", "/api/native-next"]) {
      const aborted = await request(path, { method: "POST" });
      expect([aborted.status, await aborted.json()], path).toEqual([
        500,
        {
          ok: false,
          code: "KST_REQUEST_TRANSACTION_ABORTED",
          fault: "user",
          message: "KST_REQUEST_TRANSACTION_ABORTED: request-transaction-aborted",
          repair: { id: "isolate-failed-statement", params: { method: "POST", path } },
        },
      ]);
    }
    expect(await titles()).toEqual(["caught-before", "dup", "native-before"]);
  });

  it("refuses a response carrying a secret before its writes commit", async () => {
    const leaked = await request("/api/secret", { method: "POST" });
    expect(leaked.status).toBe(500);
    expect(await leaked.text()).not.toContain("sk-abcdefghijklmnop");
    expect(await titles()).toEqual(["caught-before", "dup", "native-before"]);
  });

  it("answers currentUser() with null signed out", async () => {
    const me = await request("/api/me");
    expect([me.status, await me.json()]).toEqual([200, { user: null }]);
  });

  it("answers currentUser() with the verified user, and hides the assertion from the handler", async () => {
    const priorHost = host;
    const priorOrigin = origin;
    const signer = createUserAssertionSigner("http-entry-project");
    const signedIn = await startHost({
      userAssertion: createUserAssertionVerifier(signer.verification),
    });
    try {
      const token = signer.mint(
        {
          sub: "user:ada",
          sid: "session-ada",
          name: "Ada",
          email: "ada@example.test",
          platformRole: null,
          roles: [],
        },
        Date.now(),
      );
      const headers = { [USER_ASSERTION_HEADER]: token };
      const me = await request("/api/me", { headers });
      expect([me.status, await me.json()]).toEqual([
        200,
        { user: { id: "user:ada", name: "Ada", email: "ada@example.test" } },
      ]);
      const anonymous = await request("/api/me");
      expect([anonymous.status, await anonymous.json()]).toEqual([200, { user: null }]);
      const echoed = await request("/api/echo", { headers: { ...headers, "x-app": "kept" } });
      const { names } = (await echoed.json()) as { names: string[] };
      expect(names).toContain("x-app");
      expect(names).not.toContain(USER_ASSERTION_HEADER);
      const refused = await request("/api/me", { headers: { [USER_ASSERTION_HEADER]: "forged" } });
      expect(refused.status).toBe(401);
      expect(await refused.json()).toMatchObject({
        code: "KST_USER_ASSERTION_INVALID",
        fault: "system",
      });
    } finally {
      await signedIn.close();
      host = priorHost;
      origin = priorOrigin;
    }
  });

  /** Read a streamed response's next chunk as text; `null` at its end. */
  const reader = (response: Response) => {
    const read = response.body!.getReader();
    const decoder = new TextDecoder();
    return async () => {
      const part = await read.read();
      return part.done ? null : decoder.decode(part.value, { stream: true });
    };
  };
  const gate = async () =>
    expect(await (await request("/api/gate", { method: "POST" })).text()).toBe("opened");
  const gateCounts = async (): Promise<{ produced: number; finished: string[] }> =>
    (await request("/api/gate")).json();
  const streamPost = (title: string, init: RequestInit = {}) =>
    request(`/api/stream?title=${title}`, { method: "POST", ...init });

  it("streams a body: its first byte arrives before the producer finishes, after the commit", async () => {
    const response = await streamPost("stream-ok");
    expect([
      response.status,
      response.headers.get("content-length"),
      response.headers.get("transfer-encoding"),
    ]).toEqual([200, null, "chunked"]);
    const next = reader(response);
    expect(await next()).toBe("first;");
    // The head left after the commit: the write is visible while the producer still waits.
    expect(await titles()).toContain("stream-ok");
    await gate();
    let rest = "";
    for (let part = await next(); part !== null; part = await next()) rest += part;
    expect(rest).toBe("second");
  });

  it("cuts a body that fails after its head; the committed write stays, once", async () => {
    streamFaults.length = 0;
    for (const [title, code] of [
      ["stream-fails", "KST_HTTP_STREAM_FAILED"],
      ["stream-late", "KST_CAPABILITY_USED_AFTER_RETURN"],
      ["stream-secret", "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN"],
    ] as const) {
      const response = await streamPost(title);
      const next = reader(response);
      expect(await next()).toBe("first;");
      await gate();
      // The client sees a cut connection, never a clean end or the secret.
      let seen = "";
      await expect(
        (async () => {
          for (let part = await next(); part !== null; part = await next()) seen += part;
        })(),
      ).rejects.toThrow();
      expect(seen).not.toContain("sk-");
      await vi.waitFor(() => expect(streamFaults.map((fault) => fault.code)).toContain(code));
      const fault = streamFaults.find((candidate) => candidate.code === code)!;
      expect(fault).toMatchObject({
        method: "POST",
        path: "/api/stream",
        file: "app/routes/api/stream.ts",
        export: "POST",
        imageId: expect.any(String),
      });
      expect(JSON.stringify(fault)).not.toContain("sk-abcdefghijklmnop");
    }
    expect(streamFaults.find((fault) => fault.code === "KST_HTTP_STREAM_FAILED")).toMatchObject({
      repair: { id: "http-stream-failed", params: { reason: "source-failed" } },
    });
    expect(
      streamFaults.find((fault) => fault.code === "KST_CAPABILITY_USED_AFTER_RETURN"),
    ).toMatchObject({
      repair: { id: "http-capability-lifetime" },
    });
    // A failure after the commit neither erases nor repeats it.
    const all = await titles();
    expect(all.filter((title) => title === "stream-fails")).toHaveLength(1);
    expect(all.filter((title) => title === "stream-secret")).toHaveLength(1);
  });

  it("cancels the body when the client disconnects and bounds what the producer ran ahead", async () => {
    const before = await gateCounts();
    const abort = new AbortController();
    const response = await streamPost("stream-endless", { signal: abort.signal });
    const next = reader(response);
    expect(await next()).toBe("first;");
    await gate();
    await next();
    abort.abort();
    // The producer's finally runs once the host cancelled the body through the Worker.
    await vi.waitFor(
      () => gateCounts().then((now) => expect(now.finished).toContain("stream-endless")),
      { timeout: 10_000 },
    );
    const after = await gateCounts();
    // Karst hops hold a fixed few chunks (carrier credit 2, the host's 16 KiB queue plus one write,
    // the Worker's lookahead and the source queue; counted exactly in http-entry-stream.test.ts). The
    // rest is loopback socket buffering the kernel autotunes (about 170 chunks of 16 KiB measured on
    // Linux), which no Karst bound covers; 512 chunks (8 MiB) allows that headroom.
    expect(after.produced - before.produced).toBeLessThanOrEqual(512);
    expect((await gateCounts()).produced).toBe(after.produced);
  });

  it("aborts the handler's request signal when the client leaves before the head", async () => {
    const abort = new AbortController();
    const pending = request("/api/abortable", { signal: abort.signal }).catch(
      (error: unknown) => error,
    );
    const state = async () => (await request("/api/abortable", { method: "POST" })).json();
    await vi.waitFor(async () => expect(await state()).toMatchObject({ started: true }));
    expect(await state()).toEqual({ started: true, aborted: false });
    abort.abort();
    await vi.waitFor(async () => expect(await state()).toEqual({ started: true, aborted: true }));
    expect(await pending).toBeInstanceOf(Error);
  });

  it("refuses database use after the handler returned", async () => {
    const late = await request("/api/late");
    expect(late.status).toBe(500);
    expect(await late.json()).toMatchObject({
      code: "KST_CAPABILITY_USED_AFTER_RETURN",
      repair: { id: "http-capability-lifetime" },
    });
  });

  it("serves the same handlers from the stored image after a restart", async () => {
    // A body still streaming at shutdown is cut, never ended as if whole, and the close does not
    // wait out the drain window for it.
    const open = await streamPost("stream-shutdown");
    const next = reader(open);
    expect(await next()).toBe("first;");
    const closing = Date.now();
    await host.close();
    expect(Date.now() - closing).toBeLessThan(10_000);
    await expect(
      (async () => {
        while ((await next()) !== null);
      })(),
    ).rejects.toThrow();
    host = await startHost();
    const listed = await request("/api/notes");
    expect((await listed.json()).map((row: { title: string }) => row.title)).toEqual([
      "caught-before",
      "dup",
      "native-before",
      "stream-fails",
      "stream-ok",
      "stream-secret",
      "stream-shutdown",
    ]);
    const item = await request("/api/items/9");
    expect(await item.json()).toMatchObject({ id: "9" });
  });

  it("answers HTTP entries coded on a host without the anonymous perimeter", async () => {
    await host.close();
    host = await startHost({ perimeter: false });
    // A matched entry refuses rather than reaching the operator ladder, with or without its bearer.
    for (const init of [
      {},
      { method: "POST" },
      { headers: { authorization: `Bearer ${OPERATOR_TOKEN}` } },
    ]) {
      const refused = await request("/api/notes", init);
      expect(refused.status).toBe(503);
      expect(await refused.json()).toMatchObject({
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
        repair: {
          id: "report-system-fault",
          params: { phase: "route-separation", reason: "ingress-without-profile" },
        },
      });
    }
    const missing = await request("/api/nope", { method: "DELETE" });
    expect([missing.status, (await missing.json()).code]).toEqual([
      404,
      "KST_HTTP_ROUTE_NOT_FOUND",
    ]);
    expect(await titles()).toEqual([
      "caught-before",
      "dup",
      "native-before",
      "stream-fails",
      "stream-ok",
      "stream-secret",
      "stream-shutdown",
    ]);
  });
});

// File pages: a GET in a page's own file that returns `undefined` falls through to the
// page, marked for the project gateway; one in an HTTP-only file is upstream's empty 404.
describe("HTTP entries beside file pages on the native host", () => {
  const FILE_PAGES = { directory: "app/routes", pages: "files" } as const;
  const SOURCES: Readonly<Record<string, string>> = {
    "app/main.tsx":
      'import { Router } from "./router";\nexport function App() { return <main><Router /></main>; }\n',
    "app/router.ts":
      'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
      'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
    "app/routes/index.tsx": "export default function Home() { return <h1>home</h1>; }\n",
    "app/routes/about.tsx": `export function GET(event: ${EVENT}) {
  return new URL(event.request.url).searchParams.has("data") ? { about: "data" } : undefined;
}
export default function About() { return <h1>about</h1>; }
`,
    "app/routes/api/empty.ts": "export function GET() { return undefined; }\n",
  };
  let artifact: VersionArtifact;
  let root: string;
  let database: Awaited<ReturnType<typeof openPostgresTestDatabase>>;
  let host: ServerHost;
  let origin: string;
  beforeAll(async () => {
    const sources = Object.entries(SOURCES).map(([path, source]) => ({ path, source }));
    const roots = [
      { modulePath: "app/routes/about.tsx", localName: "GET" },
      { modulePath: "app/routes/api/empty.ts", localName: "GET" },
    ];
    const project = await deriveProject(sources, {
      artifactPins: PINS,
      httpRoots: roots,
      routing: FILE_PAGES,
      projectScope: "project-http-entry-file-pages",
    });
    const modules = new Map(project.files.map((file) => [file.path, file.module.nf]));
    const inventory = fileRouteInventoryV1({
      routing: FILE_PAGES,
      modules: project.files.flatMap((file) => {
        const facts = fileRouteModuleFactsV1(
          { moduleAt: (path: string) => modules.get(path) as never },
          FILE_PAGES,
          file.path,
          file.module.nf,
        );
        return facts === undefined ? [] : [facts];
      }),
      reservedHostPath: () => undefined,
    });
    expect(inventory.diagnostics).toEqual([]);
    const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
    artifact = await buildPartitionedVersionArtifact({
      admissionConfiguration: { ...DEFAULT_ADMISSION_CONFIGURATION_V1, routing: FILE_PAGES },
      project,
      tenantId: "http-entry-file-pages",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        modulePath: carrier.path,
        imports: carrier.imports,
        filePages: nativeFileRoutePagesStructureV1(inventory, "project-http-entry-file-pages"),
      },
      http: {
        projectScope: "project-http-entry-file-pages",
        structure: inventory.http,
        serverOnly: ["app/routes/api/empty.ts"],
      },
    });
    expect(artifact.httpEntries!.entries.map((row) => [row.path, row.page ?? false])).toEqual([
      ["/about", true],
      ["/api/empty", false],
    ]);
    root = await mkdtemp(join(tmpdir(), "karst-http-entry-file-pages-"));
    await new FsArtifactStore(root).publish(artifact);
    database = await openPostgresTestDatabase();
    await database.exec(renderKarstMetadataDdl());
    const port = await freePort();
    origin = `http://127.0.0.1:${port}`;
    const perimeter = validateAnonymousPerimeterConfig({
      localAppId: `local-app:${artifact.tenantId}`,
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
    host = new ServerHost({
      tenantId: artifact.tenantId,
      artifactRoot: root,
      port,
      pg: database.config,
      authToken: OPERATOR_TOKEN,
      applicationDatabasePort: database.port(),
      budgets: { allocPerRequest: 100_000, residueDeadlineMs: 15_000 },
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      artifactPins: PINS,
      anonymousPerimeter: perimeter.ok,
      anonymousPerimeterRecordSink() {},
    });
    await host.listen();
    await host.activate(artifact.v);
  }, 120_000);
  afterAll(async () => {
    await host?.close();
    await database?.close();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });
  const request = (path: string, init: RequestInit = {}) =>
    fetch(`${origin}${path}`, { redirect: "manual", ...init });

  it("declines exactly as filesystem-routing 0.5.0 createAPIHandler does", async () => {
    // The installed upstream adapter (a dependency of @karst/nf-transform) over the same two
    // modules: `next()` is the page fall-through, a throw is the host's coded 500.
    const { createAPIHandler } =
      (await import("../../nf-transform/node_modules/filesystem-routing/dist/api.js")) as {
        createAPIHandler: (
          routes: unknown[],
          options: { getEvent: () => { request: Request } },
        ) => (request: Request, next: () => Promise<Response>) => Promise<Response>;
      };
    const about = {
      GET: (event: { request: Request }) =>
        new URL(event.request.url).searchParams.has("data") ? { about: "data" } : undefined,
    };
    const empty = { GET: () => undefined };
    let current: Request | undefined;
    const upstream = createAPIHandler(
      [
        { path: "/about", page: true, $component: {}, $GET: { require: () => about } },
        { path: "/api/empty", $GET: { require: () => empty } },
      ],
      { getEvent: () => ({ request: current! }) },
    );
    const NEXT = new Response("next");
    const outcome = async (response: Response): Promise<string> =>
      response === NEXT || response.headers.get(HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER) === "1"
        ? "page"
        : response.status >= 500
          ? "throws"
          : `${response.status} ${await response.text()}`;
    for (const [path, method] of [
      ["/about?data=1", "GET"],
      ["/about", "GET"],
      ["/about", "HEAD"],
      ["/api/empty", "GET"],
      ["/api/empty", "HEAD"],
    ] as const) {
      current = new Request(`http://local${path}`, { method });
      const expected = await upstream(current, async () => NEXT).then(outcome, () => "throws");
      expect(await outcome(await request(path, { method })), `${method} ${path}`).toBe(expected);
    }
  });

  it("answers a page file's GET, falls through marked when it returns undefined, and keeps HEAD and HTTP-only files upstream's", async () => {
    const data = await request("/about?data=1");
    expect([data.status, await data.json()]).toEqual([200, { about: "data" }]);
    const declined = await request("/about");
    expect([declined.status, declined.headers.get(HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER)]).toEqual([
      404,
      "1",
    ]);
    expect(await declined.json()).toMatchObject({
      code: "KST_HTTP_ROUTE_NOT_FOUND",
      repair: {
        id: "http-route-not-found",
        params: { method: "GET", path: "/about", reason: "page" },
      },
    });
    // HEAD served by GET declines with it (filesystem-routing 0.5.0), falling through to the page.
    const head = await request("/about", { method: "HEAD" });
    expect([head.status, head.headers.get(HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER)]).toEqual([
      404,
      "1",
    ]);
    const empty = await request("/api/empty");
    expect([
      empty.status,
      empty.headers.get(HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER),
      await empty.text(),
    ]).toEqual([404, null, ""]);
  });
});

describe("the commit mode an HTTP entry binds", () => {
  const sources = {
    "app/main.tsx": "export function App() { return <main />; }\n",
    "app/routes/api/plain.ts": "export function GET() { return 'plain'; }\n",
    "app/routes/api/immediate.ts": "export function GET() { 'use autocommit'; return 'i'; }\n",
    "app/routes/api/whole.ts": "export function GET() { 'use transaction'; return 'w'; }\n",
  };
  const modes = (artifact: VersionArtifact) =>
    Object.fromEntries(
      artifact.httpEntries!.entries.map((entry) => [entry.path, entry.binding.commit ?? null]),
    );

  it("takes the handler's directive, else the project setting, and moves only then", async () => {
    await expect(publish(sources, []).then(modes)).resolves.toEqual({
      "/api/plain": null,
      "/api/immediate": "autocommit",
      "/api/whole": null,
    });
    await expect(publish(sources, [], "autocommit").then(modes)).resolves.toEqual({
      "/api/plain": "autocommit",
      "/api/immediate": "autocommit",
      "/api/whole": null,
    });
  }, 60_000);
});

describe("immediate HTTP entries on postgres", () => {
  const cleanup: Array<() => Promise<unknown>> = [];
  let origin: string;
  let host: ServerHost;
  let query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;

  beforeAll(async () => {
    const artifact = await publish(IMMEDIATE_SOURCES, []);
    const root = await mkdtemp(join(tmpdir(), "karst-http-immediate-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    await new FsArtifactStore(root).publish(artifact);
    const postgres = await openPostgresTestDatabase();
    cleanup.push(() => postgres.close());
    const bootstrap =
      renderKarstMetadataDdl() +
      "\n" +
      (await renderApprovedKitBootstrap(projectShape(artifact.entities ?? [])));
    await postgres.exec(bootstrap);
    const databasePort = postgres.port();
    query = (sql) => postgres.query(sql);
    const port = await freePort();
    origin = `http://127.0.0.1:${port}`;
    const perimeter = validateAnonymousPerimeterConfig({
      localAppId: `local-app:${artifact.tenantId}`,
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
    host = new ServerHost({
      tenantId: artifact.tenantId,
      artifactRoot: root,
      port,
      pg: postgres.config,
      authToken: OPERATOR_TOKEN,
      applicationDatabasePort: databasePort,
      // Short enough that the held `transaction` below reaches it.
      budgets: { allocPerRequest: 100_000, residueDeadlineMs: 5_000 },
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      artifactPins: PINS,
      anonymousPerimeter: perimeter.ok,
      anonymousPerimeterRecordSink() {},
    });
    await host.listen();
    await host.activate(artifact.v);
  }, 120_000);
  afterAll(async () => {
    await host?.close();
    for (const close of cleanup.splice(0).reverse()) await close();
  });

  const post = (path: string) => fetch(`${origin}${path}`, { method: "POST", redirect: "manual" });
  const titles = async (): Promise<string[]> =>
    (await query("select title from notes order by title")).rows.map((row) => String(row.title));

  it("keeps both writes of a handler that throws, and answers its failure", async () => {
    const thrown = await post("/api/throws");
    expect(thrown.status).toBeGreaterThanOrEqual(400);
    expect(await thrown.json()).toMatchObject({ code: "KST_UNCAUGHT_THROW" });
    expect(await titles()).toEqual(["throw-a", "throw-b"]);
  });

  it('keeps one transaction for a "use transaction" handler', async () => {
    expect((await post("/api/whole-throws")).status).toBeGreaterThanOrEqual(400);
    expect(await titles()).not.toContain("whole-a");
  });

  it("holds nothing while the handler waits: another request's write completes", async () => {
    const held = post("/api/held");
    // A transaction left open would block this read on PGlite, which has one connection.
    await vi.waitFor(async () => expect(await titles()).toContain("held-before"), {
      timeout: 15_000,
    });
    const second = await post("/api/write?title=second-request");
    expect([second.status, await second.text()]).toEqual([200, "written"]);
    expect(await titles()).toContain("second-request");
    expect(await titles()).not.toContain("held-after");
    await post("/api/open");
    expect(await (await held).text()).toBe("done");
    expect(await titles()).toContain("held-after");
  }, 60_000);

  it("refuses a response carrying a secret, and its write stays", async () => {
    const leaked = await post("/api/secret");
    expect(leaked.status).toBe(500);
    expect(await leaked.text()).not.toContain("sk-abcdefghijklmnop");
    expect(await titles()).toContain("secret-echo");
  });

  it("refuses a handler that returned with an operation still running", async () => {
    const refused = await post("/api/unawaited");
    expect(refused.status).toBe(500);
    expect(await refused.json()).toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
    // The operation ran to its end under the request rather than being cut.
    expect(await titles()).toContain("unawaited");
    // A failing one is refused the same way: the failure never passes as a success.
    const failing = await post("/api/unawaited-failure");
    expect(failing.status).toBe(500);
    expect(await failing.json()).toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
  });

  it("lets a handler catch a failed operation and go on, with no sticky refusal", async () => {
    const caught = await post("/api/caught");
    expect([caught.status, await caught.text()]).toEqual([200, "caught"]);
    expect(await titles()).toEqual(expect.arrayContaining(["caught-1", "caught-2"]));
    const native = await post("/api/native");
    expect([native.status, await native.text()]).toEqual([200, "kept"]);
    expect(await titles()).toEqual(expect.arrayContaining(["native-1", "native-2"]));
  });

  it("refuses database use after the handler returned, and earlier writes stay", async () => {
    const late = await post("/api/stream");
    expect(late.status).toBe(500);
    expect(await late.json()).toMatchObject({
      code: "KST_CAPABILITY_USED_AFTER_RETURN",
      repair: { id: "http-capability-lifetime" },
    });
    expect(await titles()).toContain("streamed");
  });

  describe.each(["immediate", "whole"])("transaction on a %s handler", (tag) => {
    const answer = async (name: string): Promise<[number, string]> => {
      const response = await post(`/api/group-${tag}-${name}`);
      return [response.status, await response.text()];
    };
    const saved = async (): Promise<string[]> =>
      (await titles()).filter((title) => title.startsWith(`${tag}-`));

    it("keeps the callback's writes when it returns, and none when it throws", async () => {
      expect(await answer("returns")).toEqual([200, "kept"]);
      expect(await saved()).toEqual([`${tag}-returns-a`, `${tag}-returns-b`]);
      expect(await answer("throws")).toEqual([200, "declined"]);
      expect(await saved()).toEqual([
        `${tag}-returns-a`,
        `${tag}-returns-b`,
        `${tag}-throws-after`,
      ]);
    });

    it("keeps earlier writes through a caught failure, and nests as a savepoint", async () => {
      expect(await answer("caught")).toEqual([200, "caught"]);
      expect(await saved()).toEqual(expect.arrayContaining([`${tag}-caught-a`, `${tag}-caught-b`]));
      expect(await answer("nested")).toEqual([200, "inner"]);
      const titled = await saved();
      expect(titled).toEqual(
        expect.arrayContaining([`${tag}-nested-outer`, `${tag}-nested-after`]),
      );
      expect(titled).not.toContain(`${tag}-nested-inner`);
    });

    it("refuses a callback that returns from an aborted transaction, and the handler goes on", async () => {
      expect(await answer("native")).toEqual([200, "KST_REQUEST_TRANSACTION_ABORTED"]);
      const titled = await saved();
      expect(titled).toEqual(expect.arrayContaining([`${tag}-native-a`, `${tag}-native-c`]));
      expect(titled).not.toContain(`${tag}-native-b`);
    });

    it("refuses and discards after a caught native failure that follows an operation", async () => {
      expect(await answer("native-after-operation")).toEqual([
        200,
        "KST_REQUEST_TRANSACTION_ABORTED",
      ]);
      const titled = await saved();
      expect(titled).toContain(`${tag}-poison-after`);
      expect(titled).not.toContain(`${tag}-poison-a`);
    });

    it("runs a called server function's write inside the group", async () => {
      expect(await answer("callee")).toEqual([200, "declined"]);
      const titled = await saved();
      expect(titled).toContain(`${tag}-callee-kept`);
      expect(titled).not.toContain(`${tag}-callee-discarded`);
    });

    it("refuses a handler that returned with work still queued", async () => {
      for (const name of ["queued", "two-unawaited"]) {
        const response = await post(`/api/group-${tag}-${name}`);
        expect(response.status).toBe(500);
        expect(await response.json()).toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
      }
      const titled = await saved();
      // An immediate handler's work finished and committed, one transaction at a time; a
      // whole-handler transaction rolled back, the awaited write with it.
      const expected = ["queued-a", "queued-b", "two-a", "two-b", "two-before"];
      for (const title of expected) {
        if (tag === "immediate") expect(titled).toContain(`${tag}-${title}`);
        else expect(titled).not.toContain(`${tag}-${title}`);
      }
    });

    it("refuses work that outlives the callback", async () => {
      expect(await answer("late")).toEqual([200, "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK"]);
      expect(await saved()).not.toContain(`${tag}-late`);
    });

    it("rolls back at the deadline, which frees the connection", async () => {
      const held = await post(`/api/group-${tag}-deadline`);
      expect(held.status).toBeGreaterThanOrEqual(400);
      expect(await held.json()).toMatchObject({ code: "KST_SERVER_DEADLINE_EXCEEDED" });
      expect(await saved()).not.toContain(`${tag}-deadline`);
      // PGlite has one connection: a transaction left open would block this write until the end.
      const next = await post(`/api/write?title=${tag}-after-deadline`);
      expect([next.status, await next.text()]).toEqual([200, "written"]);
      expect(await saved()).toContain(`${tag}-after-deadline`);
    }, 30_000);
  });
});
