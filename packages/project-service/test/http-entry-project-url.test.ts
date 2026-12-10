import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import type { ProjectHistoryRequestV1 } from "@karst/authoring-surface/project-history-contract";
import { encodeTransportTuple } from "@karst/server-operation";
import {
  decodeProjectControlReply,
  encodeProjectControlRequest,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
} from "../src/control-protocol.js";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "../src/node-project-service.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import { retainedProjectPublicationFromAcceptedRevision } from "../src/publication-store.js";
import { acceptedServerArtifactOfPublishedFile } from "../src/publication-reader.js";
import {
  browserClient,
  cleanupLifecycle,
  lifecycleFixture,
  releaseHeaders,
  startRuntime,
  submitSource,
  waitForServed,
} from "./helpers/program-lifecycle.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "./project-dependencies-fixture.js";

// HTTP entries through a real native project URL: the gateway routes
// method-table paths of the promoted image to its host, before document fallback. The accepted
// lifecycle: restart, a historical view, a refused successor and an accepted successor
// whose activation fails serve retained images, with no client compile or route
// inventory work on the serving path of the first three.

let root: string | undefined;
let service: RunningNodeProjectService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
  await cleanupLifecycle();
});

const EVENT = "{ request: Request; params: Record<string, string> }";

const ITEMS = "src/routes/api/items/[id].ts";
/** The item handlers; `rev` tells accepted revisions apart. */
const items = (rev: number) => `export function GET(event: ${EVENT}) {
  return { id: event.params.id, url: event.request.url, auth: event.request.headers.get("authorization"), rev: ${rev} };
}
export async function POST(event: ${EVENT}) {
  const body = await event.request.json() as { next: string };
  return new Response(null, { status: 303, headers: { location: body.next } });
}
`;

/** A native project directory of HTTP route files under `pages`; file pages add a Router root and pages. */
async function projectDirectory(pages: "explicit" | "files"): Promise<string> {
  const directory = (root = await mkdtemp(join(tmpdir(), "karst-http-entry-url-")));
  await mkdir(join(directory, "src/routes/api/items"), { recursive: true });
  if (pages === "explicit") {
    await writeFile(
      join(directory, "src/app.tsx"),
      "export default function App() { return <main><h1>Routed</h1></main>; }\n",
    );
  } else {
    await writeFile(
      join(directory, "src/app.tsx"),
      'import { Router } from "./router";\nexport default function App() { return <main><Router /></main>; }\n',
    );
    // The default interpreted Router resolves its generated manifest before library binding.
    await writeFile(
      join(directory, "src/router.ts"),
      'import { createRouter } from "@solidjs/router";\n' +
        'import { fileRoutes } from "@solidjs/router/fs";\nimport { pageRoutes } from "virtual:file-routes";\n' +
        "export const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n",
    );
    await writeFile(
      join(directory, "src/routes/index.tsx"),
      "export default function Home() { return <h1>Home</h1>; }\n",
    );
    await writeFile(
      join(directory, "src/visits.ts"),
      `"use server";
import { collection, find } from "karst/db";
const Visits = collection("visits", { name: { type: "text", required: true, unique: true } });
export async function visitCount() { return (await find({ collection: "visits", select: { name: true } })).length; }
`,
    );
    // A mixed file: its GET answers `?data` requests, and records a `?visit` before falling through
    // to its page; the write commits before the page renders.
    await writeFile(
      join(directory, "src/routes/about.tsx"),
      `"use esm";
import { create, find } from "karst/db";
export async function GET(event: ${EVENT}) {
  const url = new URL(event.request.url);
  const visit = url.searchParams.get("visit");
  if (visit !== null) await create({ collection: "visits", data: { name: visit } });
  if (!url.searchParams.has("data")) return undefined;
  const rows = await find({ collection: "visits", select: { name: true }, sort: [{ name: "asc" }] });
  return { about: "data", visits: rows.map((row) => row.name) };
}
export default function About() { return <h1>About page</h1>; }
`,
    );
  }
  await writeFile(join(directory, ITEMS), items(1));
  // A streamed body whose second chunk waits for `POST /api/stream`.
  await writeFile(
    join(directory, "src/routes/api/stream.ts"),
    `let release: (() => void) | undefined = undefined;
export function GET() {
  let step = 0;
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      step += 1;
      if (step === 1) {
        controller.enqueue(new TextEncoder().encode("first;"));
        return;
      }
      await new Promise<void>((resolve) => { release = resolve; });
      controller.enqueue(new TextEncoder().encode("second"));
      controller.close();
    },
  }), { headers: { "content-type": "text/plain" } });
}
export function POST() { release?.(); return "opened"; }
`,
  );
  await writeFile(
    join(directory, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: true },
      routing: { directory: "src/routes", pages },
    }),
  );
  return directory;
}

/** The method-table checks both page modes share, against revision `rev` of the item handlers. */
async function servedHandlers(origin: string, rev: number): Promise<void> {
  const get = await fetch(`${origin}/api/items/7?q=1`, {
    headers: { accept: "application/json", authorization: "Bearer app-token" },
  });
  const body = await get.text();
  expect(get.status, body).toBe(200);
  expect(JSON.parse(body)).toEqual({
    id: "7",
    url: `${origin}/api/items/7?q=1`,
    auth: "Bearer app-token",
    rev,
  });
  const post = await fetch(`${origin}/api/items/7`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ next: "/items/7" }),
  });
  expect([post.status, post.headers.get("location")]).toEqual([303, "/items/7"]);
  // The first chunk crosses worker, host and gateway before the producer finishes.
  const streamed = await fetch(`${origin}/api/stream`, { headers: { accept: "text/plain" } });
  expect(streamed.status).toBe(200);
  const reader = streamed.body!.getReader();
  const decoder = new TextDecoder();
  let first = "";
  while (first.length < "first;".length)
    first += decoder.decode((await reader.read()).value, { stream: true });
  expect(first).toBe("first;");
  const opened = await fetch(`${origin}/api/stream`, {
    method: "POST",
    headers: { accept: "text/plain" },
  });
  expect(await opened.text()).toBe("opened");
  let rest = "";
  for (let part = await reader.read(); !part.done; part = await reader.read())
    rest += decoder.decode(part.value, { stream: true });
  expect(rest).toBe("second");
  // A method the path's entries do not serve and an unknown API path are the host's coded 404.
  for (const [path, method] of [
    ["/api/items/7", "DELETE"],
    ["/api/unknown", "GET"],
  ] as const) {
    const missed = await fetch(`${origin}${path}`, {
      method,
      headers: { accept: "application/json" },
    });
    expect(missed.status, `${method} ${path}`).toBe(404);
    expect(await missed.json()).toMatchObject({ code: "KST_HTTP_ROUTE_NOT_FOUND" });
  }
  // A client-rendered project answers HTML at a handler path, and an unknown page, with its document.
  for (const path of ["/api/items/7", "/missing/page"]) {
    const page = await fetch(`${origin}${path}`, { headers: { accept: "text/html" } });
    expect(page.status, path).toBe(200);
    expect(await page.text(), path).toContain("data-project-bootstrap");
  }
}

async function projectControl(
  path: string,
  request: Parameters<typeof encodeProjectControlRequest>[0],
) {
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const socket = createConnection(path);
    const chunks: Buffer[] = [];
    socket.once("connect", () => socket.end(encodeProjectControlRequest(request)));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);
  });
  return decodeProjectControlReply(bytes);
}

async function viewRevision(
  path: string,
  target: Extract<ProjectHistoryRequestV1, { kind: "view_revision" }>["target"],
  operationId: string,
) {
  const reply = await projectControl(path, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "history",
    request: { kind: "view_revision", operationId, target },
  });
  if (!reply.ok || reply.result.kind !== "history" || reply.result.result.outcome !== "served") {
    throw new Error(`history request failed: ${JSON.stringify(reply)}`);
  }
  return reply.result.result.value as { readonly activation: { readonly kind: string } };
}

/** Work counters observed while `run` runs (the harness sink of `@karst/crypto/work`). */
async function observed(run: () => Promise<void>): Promise<ReadonlyMap<string, number>> {
  const counts = new Map<string, number>();
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
    count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
    span: (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1),
    mark: () => {},
  };
  try {
    await run();
  } finally {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  }
  return counts;
}

/** Route inventory and client compile work among `counts`. */
const routeWork = (counts: ReadonlyMap<string, number>) =>
  Object.fromEntries(
    [...counts].filter(
      ([name, count]) =>
        count > 0 &&
        (name.startsWith("file-routes.") || name === "client-executor.compile-jobs.issued"),
    ),
  );

it.each(["explicit", "files"] as const)(
  "serves handlers at the project URL with the public request URL, and serves accepted images after restart, in a historical view, past a refused successor and past a failed activation (pages %s)",
  async (pages) => {
    const directory = await projectDirectory(pages);
    const project = await validateProjectRoot(directory, nodeProjectRootFileSystem);
    await installTestReleasePackages(directory);
    const installed = await installTestDependencies(directory);
    const dependencies = {
      ...TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
      projectDependencies: installed,
    };
    const browserPort = await reserveLoopbackPort();
    const visits: string[] = [];
    const served = async (rev: number) => {
      const origin = new URL(service!.browserUrl).origin;
      await servedHandlers(origin, rev);
      if (pages === "explicit") return;
      // The mixed file: a declined GET that wrote falls through to the document, and the write persists.
      const visit = `v${visits.length + 1}`;
      visits.push(visit);
      const page = await fetch(`${origin}/about?visit=${visit}`, {
        headers: { accept: "application/json" },
      });
      expect(page.status).toBe(200);
      expect(page.headers.get("x-karst-http-page-fall-through")).toBeNull();
      expect(await page.text()).toContain("data-project-bootstrap");
      const data = await fetch(`${origin}/about?data=1`, {
        headers: { accept: "application/json" },
      });
      expect([data.status, await data.json()]).toEqual([200, { about: "data", visits }]);
    };
    /** The served image of the accepted revision the application runs. */
    const application = async () => {
      const status = await service!.status();
      if (status.application.kind !== "active") throw new Error(JSON.stringify(status.application));
      const { acceptedRevisionId, acceptedRecordId, publicationRef, versionId } =
        status.application;
      return { acceptedRevisionId, acceptedRecordId, publicationRef, versionId };
    };
    const servedSeq = async (seq: number) => {
      await expect
        .poll(async () => (await service!.status()).delivery, { timeout: 90_000, interval: 100 })
        .toMatchObject({ kind: "served", acceptedHead: { seq } });
    };
    service = await startNodeProjectService(project, { browserPort }, dependencies);
    await served(1);
    const opening = await application();
    // An accepted successor changes the item handler.
    await writeFile(join(directory, ITEMS), items(2));
    await servedSeq(1);
    await served(2);
    const latest = await application();
    expect(latest.publicationRef).not.toEqual(opening.publicationRef);

    // Historical serving: viewing the opening revision serves its retained image, then the latest
    // again, with no route or compile work.
    const control = service.controlSocketPath;
    const historical = await observed(async () => {
      const viewed = await viewRevision(
        control,
        {
          kind: "revision",
          selector: {
            acceptedRevisionId: opening.acceptedRevisionId,
            acceptedRecordId: opening.acceptedRecordId,
          },
        },
        "view-opening",
      );
      expect(viewed.activation).toMatchObject({ kind: "active" });
      expect(await application()).toEqual(opening);
      await served(1);
      expect(
        (await viewRevision(control, { kind: "latest" }, "return-latest")).activation,
      ).toMatchObject({ kind: "active" });
      expect(await application()).toEqual(latest);
      await served(2);
    });
    expect(routeWork(historical)).toEqual({});

    // Restart: the persisted accepted image serves; no client compile or matcher build. The
    // preparer's cold recovery derives the route inventory once from the accepted source bytes
    // for its gate state, not for serving; its recovered owners also derive the
    // client projection and bind the method table once.
    const accepted = (await service.status()).session;
    await service.close();
    service = undefined;
    const restart = await observed(async () => {
      service = await startNodeProjectService(project, { browserPort }, dependencies);
      // The restarted service serves the same accepted image's method table: no new revision.
      expect((await service.status()).session).toEqual(accepted);
      expect(await application()).toEqual(latest);
      await served(2);
    });
    expect((await service!.status()).diagnostics).toEqual([]);
    expect(restart.get("gate.complete-owners.recovery")).toBe(1);
    expect(routeWork(restart)).toEqual({
      "file-routes.inventory-builds": 1,
      "file-routes.client-projections": 1,
      "file-routes.http-table-binds": 1,
      "file-routes.module-facts": pages === "files" ? 7 : 3,
      ...(pages === "files" ? { "file-routes.page-structure-builds": 1 } : {}),
    });

    // Predecessor recovery: a successor that claims `/api/stream` from a second file refuses
    // (KST_ROUTE_PATH_CONFLICT); the predecessor's image keeps serving.
    await mkdir(join(directory, "src/routes/(copy)/api"), { recursive: true });
    await writeFile(
      join(directory, "src/routes/(copy)/api/stream.ts"),
      'export function GET() { return "copy"; }\n',
    );
    await expect
      .poll(async () => (await service!.status()).diagnostics.map((row) => row.code), {
        timeout: 90_000,
        interval: 100,
      })
      .toEqual(["KST_ROUTE_PATH_CONFLICT"]);
    expect((await service!.status()).session).toEqual(accepted);
    expect(await application()).toEqual(latest);
    await served(2);

    // Activation failure: an accepted successor whose handler module throws at initialization
    // (its `JSON.parse` initializer) is accepted at seq 2, and its delivery holds with the user's
    // initializer fault; the predecessor's image keeps serving.
    await rm(join(directory, "src/routes/(copy)"), { recursive: true, force: true });
    await expect
      .poll(async () => (await service!.status()).diagnostics, { timeout: 90_000, interval: 100 })
      .toEqual([]);
    await writeFile(
      join(directory, ITEMS),
      `${items(3)}export const LIMIT: number = JSON.parse("not json");\n`,
    );
    await expect
      .poll(async () => (await service!.status()).delivery, { timeout: 90_000, interval: 100 })
      .toMatchObject({
        kind: "held",
        acceptedHead: { seq: 2 },
        diagnostic: {
          code: "KST_SERVER_MODULE_INIT_FAILED",
          fault: "user",
          repair: { id: "fix-server-initializer" },
        },
      });
    expect((await service!.status()).session).toMatchObject({ kind: "accepted", head: { seq: 2 } });
    expect(await application()).toEqual(latest);
    await served(2);
  },
  300_000,
);

// A server function's request event names the caller's origin, as an HTTP entry's request does:
// the gateway carries the public origin on `/_server/...` requests too, not only on entry requests.
// Both are esm server code (the project pins the ES module server; ESM against relaxed is the
// subject), which the gate admits reading the project `.env` through `process.env`.
// A relaxed-interpreted server function and HTTP handler read the same `.env` through the
// frozen `process` of their ambient table, and its `PUBLIC_` names through `import.meta.env`,
// and the caller's request through `getRequestEvent()`; client code reading `process` stays a
// coded refusal.
it("reports the caller's origin and the project .env in esm and relaxed server functions and HTTP entries; refuses process in client code", async () => {
  const APP =
    'import { whereAmI } from "./where";\nimport { region } from "./region";\n' +
    "export default function App() { return <button onClick={async () => { await whereAmI(); region(); }}>where</button>; }\n";
  // Relaxed-interpreted reads of the request URL, a `.env` name and a `PUBLIC_` name.
  const ENVIRONMENT =
    "{ url: getRequestEvent()!.request.url, secret: process.env.KARST_TEST_SECRET ?? null, docs: import.meta.env.PUBLIC_KARST_DOCS ?? null }";
  const REQUEST_EVENT = 'import { getRequestEvent } from "@solidjs/web";\n';
  const fixture = await lifecycleFixture(
    {
      ".env": "KARST_TEST_SECRET=from-env-file\nPUBLIC_KARST_DOCS=https://docs.test\n",
      "src/app.tsx": APP,
      "src/region.ts": `"use server";\n"use interpreter";\n${REQUEST_EVENT}export function region(): { url: string; secret: string | null; docs: string | null } {\n  return ${ENVIRONMENT};\n}\n`,
      "src/routes/api/region.ts": `"use interpreter";\n${REQUEST_EVENT}export function GET() {\n  return ${ENVIRONMENT};\n}\n`,
      "src/where.ts":
        'import { getRequestEvent } from "@solidjs/web";\n' +
        'export async function whereAmI(): Promise<{ url: string; secret: string | null; docs: string | null }> {\n  "use server";\n' +
        "  return { url: getRequestEvent()!.request.url, secret: process.env.KARST_TEST_SECRET ?? null, " +
        "docs: import.meta.env.PUBLIC_KARST_DOCS ?? null };\n}\n",
      "src/routes/api/where.ts": `export function GET(event: ${EVENT}) {
  return { url: event.request.url, secret: process.env["KARST_TEST_SECRET"] ?? null, docs: import.meta.env.PUBLIC_KARST_DOCS ?? null };
}\n`,
    },
    {
      routing: { directory: "src/routes", pages: "explicit" },
      execution: { defaultExecutor: { client: "interpreter", server: "esm" } },
    },
  );
  const lane = await startRuntime(fixture);
  const selected = await waitForServed(lane, 0);
  const origin = new URL(lane.runtime.browserUrl).origin;

  const entry = await fetch(`${origin}/api/where`, { headers: { accept: "application/json" } });
  const entryBody = await entry.text();
  expect(entry.status, entryBody).toBe(200);
  const entryAnswer = JSON.parse(entryBody) as {
    url: string;
    secret: string | null;
    docs: string | null;
  };

  const loaded = await lane.history.loadAcceptedRevision(selected);
  if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined)
    throw new Error(JSON.stringify(loaded));
  const publication = await retainedProjectPublicationFromAcceptedRevision({
    loaded,
    intent: loaded.material.deliveryIntent,
  });
  const serverFile = publication.material.files.find((file) => file.role === "server-artifact");
  if (serverFile === undefined) throw new Error("No server artifact");
  const reference = decodeNativeSolidDataOperations(
    acceptedServerArtifactOfPublishedFile(serverFile, publication.material.files)
      .nativeSolidDataOperations!,
  ).serverReferences.find((row) => row.transport === "operation" && row.exportName === "whereAmI");
  if (reference === undefined) throw new Error("No server reference whereAmI");
  const client = await browserClient(lane.runtime.browserUrl);
  const encoded = encodeTransportTuple([]);
  if (!encoded.ok) throw new Error(encoded.failure.reason);
  const call = await fetch(
    new URL(`/_server/data/${encodeURIComponent(reference.serverReferenceId)}`, origin),
    {
      method: "POST",
      headers: {
        origin,
        [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
        ...releaseHeaders(client.current),
        "content-type": "application/json",
        "x-server-function-format": "8",
        "x-server-function-instance": "server-function:1",
      },
      body: encoded.encoded.slice(encoded.encoded.indexOf("\n") + 1),
    },
  );
  const callBody = await call.text();
  expect(call.status, callBody).toBe(200);
  const event = JSON.parse(callBody) as { url: string; secret: string | null; docs: string | null };

  // Not the host child's `http://127.0.0.1:<child-port>`: both name the project URL's origin.
  expect(entryAnswer.url).toBe(`${origin}/api/where`);
  expect(new URL(event.url).origin).toBe(origin);
  expect([entryAnswer.secret, event.secret]).toEqual(["from-env-file", "from-env-file"]);
  // Esm server code reads `PUBLIC_` names through `import.meta.env`.
  expect([entryAnswer.docs, event.docs]).toEqual(["https://docs.test", "https://docs.test"]);

  // Client code: the checker types `process`, and client placement refuses it.
  await expect(
    submitSource(lane, "client-process", {
      "src/app.tsx": APP.replace(">where</button>", ">{process.env.KARST_TEST_SECRET}</button>"),
    }),
  ).rejects.toThrow(/"code":"KST_CLIENT_READS_PROCESS"/u);

  // Relaxed-interpreted server code reads the launch `.env` as frozen data.
  const environment = { secret: "from-env-file", docs: "https://docs.test" };
  const regionEntry = await fetch(`${origin}/api/region`, {
    headers: { accept: "application/json" },
  });
  const regionEntryBody = await regionEntry.text();
  expect(regionEntry.status, regionEntryBody).toBe(200);
  expect(JSON.parse(regionEntryBody)).toEqual({ url: `${origin}/api/region`, ...environment });
  const regionReference = decodeNativeSolidDataOperations(
    acceptedServerArtifactOfPublishedFile(serverFile, publication.material.files)
      .nativeSolidDataOperations!,
  ).serverReferences.find((row) => row.transport === "operation" && row.exportName === "region");
  if (regionReference === undefined) throw new Error("No server reference region");
  const regionCall = await fetch(
    new URL(`/_server/data/${encodeURIComponent(regionReference.serverReferenceId)}`, origin),
    {
      method: "POST",
      headers: {
        origin,
        [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
        ...releaseHeaders(client.current),
        "content-type": "application/json",
        "x-server-function-format": "8",
        "x-server-function-instance": "server-function:2",
      },
      body: encoded.encoded.slice(encoded.encoded.indexOf("\n") + 1),
    },
  );
  const regionCallBody = await regionCall.text();
  expect(regionCall.status, regionCallBody).toBe(200);
  const { url: regionUrl, ...regionEnvironment } = JSON.parse(regionCallBody) as {
    url: string;
  };
  expect(new URL(regionUrl).origin).toBe(origin);
  expect(regionEnvironment).toEqual(environment);
}, 300_000);
