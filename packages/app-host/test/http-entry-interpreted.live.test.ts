import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { projectShape, renderKarstMetadataDdl } from "@karst/db/shape";
import { fileRouteInventoryV1, fileRouteModuleFactsV1 } from "@karst/nf-transform";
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
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import type { HandlerFailureReport } from "../src/server-operation-runtime.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";

// Relaxed-interpreted HTTP entries served by the native host: each handler is
// an entry of the interpreted server record, on the compiled handlers' adapter and transaction.
const ROUTING = { directory: "app/routes", pages: "explicit" } as const;
const PINS = { programId: "program:http-interpreted", activationId: "activation:http-interpreted" };
const EVENT = "{ request: Request; params: Record<string, string> }";
const PROLOGUE = '"use interpreter";\nimport { create, find } from "karst/db";';

const SOURCES: Readonly<Record<string, string>> = {
  "app/main.tsx": "export function App() { return <main />; }\n",
  "app/notes.ts": `"use server";
import { collection } from "karst/db";
const Notes = collection("notes", { title: { type: "text", required: true, unique: true } });
`,
  "app/routes/api/notes.ts": `${PROLOGUE}
function listed() {
  return find({ collection: "notes", select: { title: true }, sort: [{ title: "asc" }] });
}
export async function GET() { return listed(); }
export async function POST(event: ${EVENT}) {
  const body = await event.request.json();
  const note = await create({ collection: "notes", data: { title: body.title } });
  const headers = new Headers({ "x-created": note.title });
  return Response.json({ title: note.title }, { status: 201, headers });
}
`,
  "app/routes/api/items/[id].ts": `"use interpreter";
export function GET(event: ${EVENT}) {
  const echoed = new Request(event.request.url, { headers: event.request.headers });
  const json = JSON.stringify({ id: event.params.id, url: echoed.url, probe: echoed.headers.get("x-probe"),
    method: event.request.method });
  // A host stream the handler builds from another response's body.
  const body = ReadableStream.from(new Response(json).body!);
  return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
}
`,
  "app/routes/api/throws.ts": `${PROLOGUE}
export async function POST() {
  await create({ collection: "notes", data: { title: "throw-a" } });
  throw new Error("handler failed");
}
`,
  "app/routes/api/immediate-throws.ts": `${PROLOGUE}
export async function POST() {
  "use autocommit";
  await create({ collection: "notes", data: { title: "immediate-a" } });
  await create({ collection: "notes", data: { title: "immediate-b" } });
  throw new Error("handler failed");
}
`,
  "app/routes/api/immediate-unawaited.ts": `${PROLOGUE}
export async function POST() {
  "use autocommit";
  void create({ collection: "notes", data: { title: "immediate-unawaited" } });
  return "returned";
}
`,
  ...Object.fromEntries(
    [
      ["immediate", "use autocommit"],
      ["whole", "use transaction"],
    ]
      .map(([tag, directive]) => [
        `app/routes/api/group-${tag}.ts`,
        `"use interpreter";
import { create, transaction } from "karst/db";
export async function POST() {
  "${directive}";
  const kept = await transaction(async () => {
    await create({ collection: "notes", data: { title: "${tag}-kept-a" } });
    let outcome = "not caught";
    try {
      await create({ collection: "notes", data: { title: "${tag}-kept-a" } });
    } catch {
      outcome = "caught";
    }
    await create({ collection: "notes", data: { title: "${tag}-kept-b" } });
    return outcome;
  });
  let thrown = "not thrown";
  try {
    await transaction(async () => {
      await create({ collection: "notes", data: { title: "${tag}-discarded" } });
      throw new Error("declined");
    });
  } catch {
    thrown = "declined";
  }
  return Response.json({ kept, thrown });
}
`,
      ])
      .flatMap(([path, source], index) => {
        const tag = index === 0 ? "immediate" : "whole";
        const directive = index === 0 ? "use autocommit" : "use transaction";
        const head = `"use interpreter";
import { create, transaction } from "karst/db";
export async function POST() {
  "${directive}";
`;
        return [
          [path, source],
          [
            `app/routes/api/group-${tag}-deadline.ts`,
            `${head}  return transaction(async () => {
    await create({ collection: "notes", data: { title: "${tag}-deadline" } });
    await new Promise(() => {});
  });
}
`,
          ],
          [
            `app/routes/api/group-${tag}-late.ts`,
            `${head}  let resume = () => {};
  const gate = new Promise((resolve) => { resume = resolve; });
  let late = Promise.resolve();
  await transaction(async () => {
    late = gate.then(() => create({ collection: "notes", data: { title: "${tag}-late" } }));
  });
  resume();
  try {
    await late;
    return Response.json({ code: "ran" });
  } catch (error) {
    return Response.json({ code: error.code });
  }
}
`,
          ],
        ];
      }),
  ),
  "app/routes/api/empty.ts": `"use interpreter";
export function PATCH() { return undefined; }
`,
  // A multipart body read as the server table's FormData, File and Blob.
  "app/routes/api/upload.ts": `"use interpreter";
export async function POST(event: ${EVENT}) {
  const form = await event.request.formData();
  const file = form.get("file") as File;
  const copy = new Blob([await file.arrayBuffer()], { type: file.type });
  return Response.json({ name: form.get("name"), file: file.name, type: copy.type,
    text: await copy.text(), isFile: file instanceof File });
}
`,
  // The project environment file's variables as frozen data; the host's own are absent.
  "app/routes/api/env.ts": `"use interpreter";
export function GET() {
  return Response.json({ secret: process.env.KARST_INTERPRETED_SECRET ?? null,
    hostOnly: process.env.KARST_INTERPRETED_HOST_ONLY ?? null, docs: import.meta.env.PUBLIC_KARST_DOCS ?? null,
    hidden: import.meta.env[["KARST", "INTERPRETED", "SECRET"].join("_")] ?? null });
}
`,
  // A key the closed server \`process\` does not own refuses at the read, even under typeof.
  "app/routes/api/builtin.ts": `"use interpreter";
export function GET() { return Response.json({ builtin: typeof process.getBuiltinModule }); }
`,
  // A route file and a handler-only helper run their whole top level on the server, in order,
  // statements that declare no name included.
  "app/lib/order.ts": `"use interpreter";
let hits = 0;
function init(): void { hits = hits + 1; }
init();
export function helperHits(): number { return hits; }
`,
  "app/routes/api/init.ts": `"use interpreter";
import { helperHits } from "../../lib/order";
let trace = "";
function mark(tag: string): void { trace = trace + tag; }
mark("a");
const mid = "b";
mark(mid);
mark("c");
export function GET() { return Response.json({ trace, helper: helperHits() }); }
`,
  // An interpreted pull source streams on the handler's retained frame.
  // The handler's write commits before the head; the `stream-fail` title throws on the third pull, after the head.
  "app/routes/api/parse-fails.ts": `"use interpreter";
export function GET() { JSON.parse("{"); return new Response("x"); }
`,
  "app/routes/api/stream-parse-fails.ts": `"use interpreter";
export function GET() {
  let sent = 0;
  return new Response(new ReadableStream({
    pull: async (controller: ReadableStreamDefaultController<Uint8Array>) => {
      sent = sent + 1;
      if (sent === 3) JSON.parse("{");
      controller.enqueue(await new Response("chunk;").bytes());
    },
  }));
}
`,
  "app/routes/api/stream.ts": `${PROLOGUE}
export async function POST(event: ${EVENT}) {
  const title = event.request.headers.get("x-title")!;
  await create({ collection: "notes", data: { title } });
  let sent = 0;
  return new Response(new ReadableStream({
    pull: async (controller: ReadableStreamDefaultController<Uint8Array>) => {
      sent = sent + 1;
      if (sent === 3 && title === "stream-fail") throw new Error("pull failed");
      controller.enqueue(await new Response("chunk" + sent + ";").bytes());
      if (sent === 3) controller.close();
    },
  }));
}
`,
};

/** The routed project of `sources`, published with its HTTP method table. */
async function publish(
  sources: Readonly<Record<string, string>>,
  effectsAnalysis?: true,
): Promise<VersionArtifact> {
  const files = Object.entries(sources).map(([path, source]) => ({ path, source }));
  const roots = Object.entries(sources)
    .filter(([path]) => path.startsWith("app/routes/"))
    .flatMap(([path, source]) =>
      [...source.matchAll(/export (?:async )?function ([A-Z]+)\(/gu)].map((match) => ({
        modulePath: path,
        localName: match[1]!,
      })),
    );
  const project = await deriveProject(files, {
    artifactPins: PINS,
    httpRoots: roots,
    routing: ROUTING,
    effectsAnalysis: effectsAnalysis === true,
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
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  return buildPartitionedVersionArtifact({
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      routing: ROUTING,
      ...(effectsAnalysis === true ? {} : { effectsAnalysis: false as const }),
    },
    project,
    tenantId: "http-entry-interpreted",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { modulePath: carrier.path, imports: carrier.imports },
    // The gate's server-only set (`fileRouteClientProjectionV1.serverOnly`): the route files and
    // the one module only handlers reach.
    http: {
      projectScope: "project-http-interpreted",
      structure: inventory.http,
      serverOnly: [
        ...new Set(inventory.http.entries.map((entry) => entry.file)),
        ...(sources["app/lib/order.ts"] === undefined ? [] : ["app/lib/order.ts"]),
      ],
    },
  });
}

async function freePort(): Promise<number> {
  const reservation = createServer();
  await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  return port;
}

describe("relaxed HTTP entry dispatch on the native host", () => {
  const cleanup: Array<() => Promise<unknown>> = [];
  const handlerFailures: HandlerFailureReport[] = [];
  let artifact: VersionArtifact;
  let database: Awaited<ReturnType<typeof openPostgresTestDatabase>>;
  let origin: string;
  let host: ServerHost;

  beforeAll(async () => {
    artifact = await publish(SOURCES);
    const root = await mkdtemp(join(tmpdir(), "karst-http-interpreted-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    await new FsArtifactStore(root).publish(artifact);
    database = await openPostgresTestDatabase();
    cleanup.push(() => database.close());
    await database.exec(
      renderKarstMetadataDdl() +
        "\n" +
        (await renderApprovedKitBootstrap(projectShape(artifact.entities ?? []))),
    );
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
    // The interpreter instance copies the environment when its instance is created. The project
    // service lists the `.env` names for the host child; a variable it does not list is the host's.
    process.env.KARST_INTERPRETED_SECRET = "from-env-file";
    process.env.KARST_INTERPRETED_HOST_ONLY = "host-secret";
    process.env.PUBLIC_KARST_DOCS = "https://docs.test";
    process.env.KARST_PROJECT_ENVIRONMENT_NAMES = JSON.stringify(["KARST_INTERPRETED_SECRET"]);
    cleanup.push(async () => {
      delete process.env.KARST_INTERPRETED_SECRET;
      delete process.env.KARST_INTERPRETED_HOST_ONLY;
      delete process.env.PUBLIC_KARST_DOCS;
      delete process.env.KARST_PROJECT_ENVIRONMENT_NAMES;
    });
    host = new ServerHost({
      tenantId: artifact.tenantId,
      artifactRoot: root,
      port,
      pg: database.config,
      authToken: "http-interpreted-operator",
      applicationDatabasePort: database.port(),
      // Short enough that the held `transaction` above reaches it.
      budgets: { allocPerRequest: 100_000, residueDeadlineMs: 5_000 },
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      artifactPins: PINS,
      anonymousPerimeter: perimeter.ok,
      anonymousPerimeterRecordSink() {},
      reportHandlerFailure: (failure) => handlerFailures.push(failure),
    });
    await host.listen();
    await host.activate(artifact.v);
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

  it("binds each handler to the interpreted record, not an emitted module", () => {
    const bindings = artifact.httpEntries!.entries.map((row) => [
      row.method,
      row.file,
      row.binding.executor,
      row.binding.module,
    ]);
    expect(bindings).toEqual(
      expect.arrayContaining([
        ["GET", "app/routes/api/notes.ts", "interpreter", "app/routes/api/notes.ts"],
        ["POST", "app/routes/api/notes.ts", "interpreter", "app/routes/api/notes.ts"],
      ]),
    );
    expect(artifact.routes).toEqual([]);
    expect(
      Object.keys(artifact.serverModules ?? {}).filter((path) => path.startsWith("app/routes/")),
    ).toEqual([]);
  });

  it("serves GET and a POST that writes the database, through Request, Response, Headers and ReadableStream", async () => {
    const created = await request("/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "first" }),
    });
    expect([created.status, created.headers.get("x-created")]).toEqual([201, "first"]);
    expect(await created.json()).toEqual({ title: "first" });
    expect(await titles()).toEqual(["first"]);
    const listed = await request("/api/notes");
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual([{ title: "first" }]);
    const item = await request("/api/items/7?q=1", { headers: { "x-probe": "p-1" } });
    expect(item.status).toBe(200);
    expect(await item.json()).toEqual({
      id: "7",
      url: `${origin}/api/items/7?q=1`,
      probe: "p-1",
      method: "GET",
    });
  });

  it("runs a route file's and a handler-only helper's top level once on the server, in order", async () => {
    const first = await request("/api/init");
    expect([first.status, await first.json()]).toEqual([200, { trace: "abc", helper: 1 }]);
    expect(await (await request("/api/init")).json()).toEqual({ trace: "abc", helper: 1 });
  });

  it("streams an interpreted pull source after the commit, and a later pull failure cuts it with the write kept once", async () => {
    const streamed = await request("/api/stream", {
      method: "POST",
      headers: { "x-title": "stream-ok" },
    });
    expect([streamed.status, streamed.headers.get("transfer-encoding")]).toEqual([200, "chunked"]);
    expect(await streamed.text()).toBe("chunk1;chunk2;chunk3;");
    const failed = await request("/api/stream", {
      method: "POST",
      headers: { "x-title": "stream-fail" },
    });
    expect(failed.status).toBe(200);
    await expect(failed.text()).rejects.toThrow();
    // The cut is coded KST_HTTP_STREAM_FAILED whatever failed, so even an authored throw's text is reported.
    await expect
      .poll(() =>
        handlerFailures.some(
          (failure) =>
            failure.entry === "POST /api/stream" && failure.text === "Error: pull failed",
        ),
      )
      .toBe(true);
    const kept = await titles();
    expect(kept.filter((title) => title.startsWith("stream-"))).toEqual([
      "stream-fail",
      "stream-ok",
    ]);
  });

  it("reads the .env variables through the frozen process, never the host's own, and PUBLIC_ names through import.meta.env", async () => {
    const response = await request("/api/env");
    expect([response.status, await response.json()]).toEqual([
      200,
      {
        secret: "from-env-file",
        hostOnly: null,
        docs: "https://docs.test",
        hidden: null,
      },
    ]);
  });

  it("reads a multipart request body through formData, File and Blob", async () => {
    const body = new FormData();
    body.set("name", "Zoë");
    body.set("file", new File(["hello"], "notes.txt", { type: "text/plain" }));
    const response = await request("/api/upload", { method: "POST", body });
    expect([response.status, await response.json()]).toEqual([
      200,
      { name: "Zoë", file: "notes.txt", type: "text/plain", text: "hello", isFile: true },
    ]);
  });

  it("carries an interpreter refusal across the Worker with its code and fault", async () => {
    const response = await request("/api/builtin");
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(await response.json()).toMatchObject({
      code: "KST_INTERPRETED_FORM_UNSUPPORTED",
      fault: "user",
    });
  });

  it("binds a directive and commits each operation of an immediate handler alone", async () => {
    expect(
      artifact.httpEntries!.entries.find((entry) => entry.path === "/api/immediate-throws")?.binding
        .commit,
    ).toBe("autocommit");
    const thrown = await request("/api/immediate-throws", { method: "POST" });
    expect(thrown.status).toBeGreaterThanOrEqual(400);
    expect(await thrown.json()).toMatchObject({ code: "KST_UNCAUGHT_THROW" });
    expect(await titles()).toEqual(expect.arrayContaining(["immediate-a", "immediate-b"]));
    const unawaited = await request("/api/immediate-unawaited", { method: "POST" });
    expect(unawaited.status).toBe(500);
    expect(await unawaited.json()).toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
    expect(await titles()).toContain("immediate-unawaited");
  });

  it.each(["immediate", "whole"])(
    "runs an interpreted transaction callback on a %s handler",
    async (tag) => {
      const response = await request(`/api/group-${tag}`, { method: "POST" });
      expect(await response.json()).toEqual({ kept: "caught", thrown: "declined" });
      const saved = await titles();
      expect(saved).toEqual(expect.arrayContaining([`${tag}-kept-a`, `${tag}-kept-b`]));
      expect(saved).not.toContain(`${tag}-discarded`);
    },
  );

  it.each(["immediate", "whole"])(
    "refuses work that outlives an interpreted transaction callback on a %s handler",
    async (tag) => {
      const response = await request(`/api/group-${tag}-late`, { method: "POST" });
      expect(await response.json()).toEqual({ code: "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK" });
      expect(await titles()).not.toContain(`${tag}-late`);
    },
  );

  it.each(["immediate", "whole"])(
    "rolls an interpreted transaction back at the deadline on a %s handler",
    async (tag) => {
      const response = await request(`/api/group-${tag}-deadline`, { method: "POST" });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.json()).toMatchObject({ code: "KST_SERVER_DEADLINE_EXCEEDED" });
      expect(await titles()).not.toContain(`${tag}-deadline`);
    },
    30_000,
  );

  it("answers a built-in's own throw as the author's fault without its text", async () => {
    const parse = await request("/api/parse-fails");
    expect(parse.status).toBe(400);
    const answer = await parse.text();
    expect(JSON.parse(answer)).toMatchObject({
      code: "KST_INTERPRETED_FORM_UNSUPPORTED",
      fault: "user",
    });
    expect(answer).not.toContain("SyntaxError");
    // The text is the project's log's, as an uncoded failure's is.
    await expect
      .poll(() =>
        handlerFailures.some(
          (failure) =>
            failure.entry === "GET /api/parse-fails" && failure.text.includes("SyntaxError"),
        ),
      )
      .toBe(true);
    const streamed = await request("/api/stream-parse-fails");
    await expect(streamed.text()).rejects.toThrow();
    await expect
      .poll(() =>
        handlerFailures.some(
          (failure) =>
            failure.entry === "GET /api/stream-parse-fails" && failure.text.includes("SyntaxError"),
        ),
      )
      .toBe(true);
  });

  it("rolls back a throwing handler's write and codes a missing response", async () => {
    const thrown = await request("/api/throws", { method: "POST" });
    expect(thrown.status).toBeGreaterThanOrEqual(400);
    expect(await thrown.json()).toMatchObject({ code: "KST_UNCAUGHT_THROW" });
    expect(await titles()).not.toContain("throw-a");
    // The caller sees an authored throw, so nothing is hidden and nothing is reported.
    expect(handlerFailures.map((failure) => failure.text).join()).not.toContain("handler failed");
    const patched = await request("/api/empty", { method: "PATCH" });
    expect(patched.status).toBe(500);
    expect(await patched.json()).toMatchObject({
      code: "KST_HTTP_RESPONSE_MISSING",
      repair: { id: "http-response-missing" },
    });
  });
});

describe.each([
  ["on", true],
  ["off", undefined],
] as const)("relaxed HTTP handler ambient table, effects analysis %s", (_mode, analysis) => {
  const handler = (use: string) =>
    publish(
      {
        "app/main.tsx": "export function App() { return <main />; }\n",
        "app/routes/api/x.ts": `"use interpreter";\nexport function GET() { ${use}; return new Response("x"); }\n`,
      },
      analysis,
    );
  /** Off mode's qualification refusal of `binding`, a name outside the server table. */
  const unknownGlobal = (binding: string) => ({
    diagnostics: [
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unknown-global",
        localName: binding,
      }),
    ],
  });
  // The server table has no timers: with analysis on a call refuses as an undeclared call root,
  // off as a name outside the table. Its `process` is frozen data: calls, `new` and writes on it
  // refuse in qualification.
  it("refuses a call to a non-admitted server global", async () => {
    await expect(handler("setTimeout(() => {}, 0)")).rejects.toMatchObject(
      analysis
        ? {
            code: "KST_AMBIENT_AUTHORITY_FORBIDDEN",
            repair: { id: "remove-ambient-authority", params: { name: "setTimeout" } },
          }
        : unknownGlobal("setTimeout"),
    );
    // Proxy is outside the table too: the in-place update guard cannot see its forwarding.
    await expect(handler("void new Proxy({}, {})")).rejects.toMatchObject(
      analysis
        ? {
            code: "KST_AMBIENT_AUTHORITY_FORBIDDEN",
            repair: { id: "remove-ambient-authority", params: { name: "Proxy" } },
          }
        : unknownGlobal("Proxy"),
    );
  }, 60_000);
  it("publishes fetch: the server table lists it", async () => {
    await expect(handler('void fetch("http://example.test/")')).resolves.toBeDefined();
  }, 60_000);
  it("publishes a route file's top-level calls on its own array", async () => {
    await expect(
      publish(
        {
          "app/main.tsx": "export function App() { return <main />; }\n",
          "app/routes/api/x.ts":
            '"use interpreter";\nconst xs = [1, 2].map((x) => x + 1);\nconst seen: number[] = [];\nfor (const x of xs) seen.push(x);\nexport function GET() { return Response.json({ n: seen.length }); }\n',
        },
        analysis,
      ),
    ).resolves.toBeDefined();
  }, 60_000);
  it("refuses a route-file top-level call the module initializer cannot analyze, coded", async () => {
    await expect(
      publish(
        {
          "app/main.tsx": "export function App() { return <main />; }\n",
          "app/routes/api/x.ts":
            '"use interpreter";\nconst first = () => 1;\nconst second = () => 2;\nconst flag = 1 < 2;\n(flag ? first : second)();\nexport function GET() { return Response.json({ n: 1 }); }\n',
        },
        analysis,
      ),
    ).rejects.toMatchObject({
      diagnostics: [
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          modulePath: "app/routes/api/x.ts",
          repair: expect.objectContaining({
            params: expect.objectContaining({ kind: "ambiguous-initializer-call" }),
          }),
        }),
      ],
    });
  }, 60_000);
  it("refuses a call or a write on the frozen process", async () => {
    await expect(handler('void process.getBuiltinModule("node:fs")')).rejects.toMatchObject({
      diagnostics: [
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-construct",
          repair: expect.objectContaining({
            params: expect.objectContaining({ kind: "uncallable-ambient", binding: "process" }),
          }),
        }),
      ],
    });
    // With analysis on, the effects analysis refuses the write before qualification would
    // (`ambient-assignment`); off, qualification refuses it.
    await expect(handler('process.env.HOME = "/"')).rejects.toMatchObject(
      analysis
        ? { code: "KST_UNSUPPORTED_SOURCE_FORM" }
        : { diagnostics: [expect.objectContaining({ code: "KST_EXECUTION_PROFILE_UNSUPPORTED" })] },
    );
  }, 60_000);
});
