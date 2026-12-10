/** Managed projection journeys on the checkout service: accepted source, real Drizzle writes, browser rows. */
import { once } from "node:events";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createConnection, type Socket } from "node:net";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import ts from "@typescript/typescript6";
import {
  decodeProjectAgentHandshakeReply,
  encodeProjectAgentHandshake,
  nodeProjectRootFileSystem,
  validateProjectRoot,
  type ProjectControlStatus,
  type ValidatedProjectRoot,
} from "@karst/project-service";
import {
  encodeProjectMcpSocketFrame,
  ProjectMcpFrameDecoder,
} from "@karst/project-service/mcp-framing";
import { SOLID_ECOSYSTEM as SOLID } from "@karst/catalog/solid-ecosystem";
import { reserveLoopbackPort } from "@karst/project-service/local-process-lifecycle";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "@karst/project-service/node-project-service";
import type { Browser, ElementHandle, Page } from "playwright";
import { expect } from "vitest";

import { verifyAttachedAgentGrant } from "../../src/project/agent-system-prompt.js";
import { streamMuxOpensOf } from "../../../browser-shell/test/helpers/stream-mux-observer.js";
import {
  attachAgentControl,
  confirmProjectControl,
  inspectControlServer,
} from "../../src/project/control-client.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "../../../project-service/test/project-dependencies-fixture";
import {
  cleanupProductVertical,
  fetchPromoted,
  scaffoldStarter,
  services,
  waitUntil,
} from "./product-vertical.js";
import { nodeDuplexChannel } from "@karst/os/node";
import {
  ownSourceTargetBasisV1,
  type SourceTargetBasisV1,
} from "@karst/authoring-surface/source-target-contract";

/** The app `openManagedProject` starts from: Router-less, so the generated root serves it. */
const ROUTERLESS_APP =
  'import "./app.css";\n\nexport default function App() {\n  return <main class="grid min-h-screen place-items-center text-8xl font-bold">BLANK</main>;\n}\n';

/** Cleanups registered by the journeys; the test file drains them in `afterEach`. */
export const resources: Array<() => Promise<void>> = [];

export async function closeResources(): Promise<void> {
  for (const close of resources.splice(0).reverse()) await close().catch(() => undefined);
  await cleanupProductVertical();
}

type Running = Readonly<{ browserUrl: string }>;

const REACTIVE_DATA_SOURCE = fileURLToPath(
  new URL("../../../karst/src/exports/reactive-data/", import.meta.url),
);
const releaseRequire = createRequire(new URL("../../../karst/package.json", import.meta.url));

/**
 * The test catalog authority installs `karst/catalog` and `karst/db` only. These journeys also
 * import `karst/reactive-data`, so the project's `karst` package gains that export the way
 * release assembly emits it: one esbuild browser bundle with package imports external, plus
 * declarations. Built once per process from workspace source.
 */
let reactiveDataFiles: Promise<ReadonlyMap<string, string>> | undefined;
function buildReactiveDataFiles(): Promise<ReadonlyMap<string, string>> {
  return (reactiveDataFiles ??= (async () => {
    const files = new Map<string, string>();
    const program = ts.createProgram([join(REACTIVE_DATA_SOURCE, "index.ts")], {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      declaration: true,
      emitDeclarationOnly: true,
      skipLibCheck: true,
      types: [],
      lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    });
    const emitted = program.emit(
      undefined,
      (_name, text, _bom, _error, sources) => {
        const source = sources?.[0]?.fileName;
        if (source === undefined || dirname(source) !== REACTIVE_DATA_SOURCE.replace(/\/$/u, "")) {
          throw new Error(`unexpected reactive-data declaration source: ${String(source)}`);
        }
        files.set(basename(source).replace(/\.ts$/u, ".d.ts"), text);
      },
      undefined,
      true,
    );
    if (emitted.emitSkipped || emitted.diagnostics.length > 0) {
      throw new Error("reactive-data declaration emit failed");
    }
    // The CLI package does not depend on esbuild; the release package's copy is the assembler's.
    const { build } = releaseRequire("esbuild") as {
      build(
        options: Record<string, unknown>,
      ): Promise<{ outputFiles: readonly { text: string }[] }>;
    };
    const bundled = await build({
      entryPoints: [join(REACTIVE_DATA_SOURCE, "index.ts")],
      bundle: true,
      write: false,
      platform: "browser",
      format: "esm",
      target: "es2022",
      packages: "external",
      legalComments: "none",
    });
    files.set("index.js", bundled.outputFiles[0]!.text);
    return files;
  })());
}

/** The release `karst` manifest's Router dependency and Solid peers, mirrored by its lock row. */
const KARST_EDGES = Object.freeze({
  dependencies: Object.freeze({ "@solidjs/router": SOLID["@solidjs/router"] }),
  peerDependencies: Object.freeze({
    "@solidjs/web": SOLID["@solidjs/web"],
    "solid-js": SOLID["solid-js"],
  }),
});

async function installReactiveDataExport(root: string): Promise<void> {
  const packageRoot = join(root, "node_modules/karst");
  const target = join(packageRoot, "dist/reactive-data");
  await mkdir(target, { recursive: true });
  await Promise.all(
    [...(await buildReactiveDataFiles())].map(([name, text]) =>
      writeFile(join(target, name), text),
    ),
  );
  const manifestPath = join(packageRoot, "package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    exports: Record<string, unknown>;
  };
  manifest.exports["./reactive-data"] = {
    import: "./dist/reactive-data/index.js",
    types: "./dist/reactive-data/index.d.ts",
  };
  await writeFile(manifestPath, JSON.stringify({ ...manifest, ...KARST_EDGES }));
}

/** The in-process checkout service over the prepared project-service runtime fixture. */
async function startManagedService(root: string): Promise<RunningNodeProjectService> {
  const found = await validateProjectRoot(root, nodeProjectRootFileSystem);
  await installTestReleasePackages(root);
  await installReactiveDataExport(root);
  const installed = await installTestDependencies(root, KARST_EDGES);
  const service = await startNodeProjectService(
    found,
    { browserPort: await reserveLoopbackPort() },
    {
      ...TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
      projectDependencies: installed,
    },
  );
  services.push(service);
  await waitUntil(
    "project service readiness",
    async () => {
      const status = await inspect(service.project);
      return status.session.kind === "accepted" &&
        status.promotion.kind === "served" &&
        status.promotion.availability === "active" &&
        status.application.kind === "active"
        ? status
        : undefined;
    },
    90_000,
  );
  return service;
}

/** Whole-file patch: replaces each file in `current`, adds the rest. */
function patchFiles(
  files: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>>,
): string {
  const lines = ["*** Begin Patch"];
  for (const [path, source] of Object.entries(files)) {
    const before = current[path];
    if (before !== undefined) {
      lines.push(
        `*** Update File: ${path}`,
        "@@",
        ...before
          .trimEnd()
          .split("\n")
          .map((line) => `-${line}`),
        ...source
          .trimEnd()
          .split("\n")
          .map((line) => `+${line}`),
      );
    } else {
      lines.push(
        `*** Add File: ${path}`,
        ...source
          .trimEnd()
          .split("\n")
          .map((line) => `+${line}`),
      );
    }
  }
  lines.push("*** End Patch");
  return lines.join("\n");
}

async function inspect(project: ValidatedProjectRoot): Promise<ProjectControlStatus> {
  const result = await inspectControlServer(project, nodeDuplexChannel);
  if (result.service !== "running") throw new Error("project service stopped");
  return result.status;
}

async function until<T>(probe: () => Promise<T | undefined>, timeoutMs = 180_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const result = await probe();
      if (result !== undefined) return result;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`project did not settle: ${String(last)}`);
}

async function agent(project: ValidatedProjectRoot): Promise<{
  call(
    id: number,
    name: string,
    args: Record<string, unknown>,
    invocationId?: number,
  ): Promise<Record<string, unknown>>;
  close(): void;
}> {
  const attached = await attachAgentControl(project, nodeDuplexChannel);
  const grant = verifyAttachedAgentGrant(attached.attachment);
  const credential = grant.credential;
  const target = Object.freeze({ kind: "project" as const });
  let basis: SourceTargetBasisV1 = { kind: "project", snapshot: grant.snapshot };
  const socket: Socket = createConnection(join(project.socketsDirectory, "agent.sock"));
  socket.setNoDelay(true);
  await once(socket, "connect");
  socket.write(encodeProjectAgentHandshake(credential));
  const handshake = await Promise.race([
    once(socket, "data").then(([bytes]) => decodeProjectAgentHandshakeReply(bytes as Buffer)),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("agent handshake timed out")), 10_000),
    ),
  ]);
  if (!handshake.ok) throw new Error("agent attachment refused");
  const decoder = new ProjectMcpFrameDecoder();
  const waiters = new Map<number, (message: JSONRPCMessage) => void>();
  socket.on("data", (chunk: Buffer) => {
    for (const frame of decoder.push(chunk)) {
      if (!("id" in frame.message) || typeof frame.message.id !== "number") continue;
      const resolve = waiters.get(frame.message.id);
      if (resolve !== undefined) {
        waiters.delete(frame.message.id);
        resolve(frame.message);
      }
    }
  });
  const send = (message: JSONRPCMessage) =>
    socket.write(
      encodeProjectMcpSocketFrame({
        revision: 1,
        kind: "jsonrpc",
        message,
      }),
    );
  const receive = (id: number): Promise<JSONRPCMessage> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(id);
        reject(new Error(`MCP response ${id} timed out`));
      }, 300_000);
      waiters.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
  const initialized = receive(1);
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "managed-optimistic-product", version: "0.0.0" },
    },
  });
  await initialized;
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  resources.push(async () => {
    socket.destroy();
  });
  return {
    async call(id, name, args, invocationId = id) {
      const pending = receive(id);
      send({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: {
          name,
          arguments: { target, ...(name === "apply_patch" ? { basis } : {}), ...args },
          _meta: {
            "io.karst/invocation": {
              revision: 1,
              id: `ati1_b3:${invocationId.toString(16).padStart(32, "0")}`,
            },
            "io.karst/attachment": {
              revision: 1,
              client: "other",
              key: "managed-optimistic-product",
            },
          },
        },
      });
      const message = await pending;
      if ("error" in message && message.error !== undefined) {
        throw new Error(JSON.stringify(message.error));
      }
      const result =
        "result" in message
          ? (message.result as {
              isError?: boolean;
              structuredContent?: Record<string, unknown>;
              content?: { text?: string }[];
            })
          : undefined;
      const text = result?.content?.[0]?.text;
      if (result?.isError || typeof text !== "string") throw new Error(String(text));
      // The whole result, bases included; the model's text omits them.
      const response = result?.structuredContent ?? (JSON.parse(text) as Record<string, unknown>);
      const observed =
        name === "recover_write" && response.outcome === "recovered"
          ? (response.result as Record<string, unknown>)
          : response;
      if (observed.basis !== undefined) basis = ownSourceTargetBasisV1(observed.basis, target);
      return response;
    },
    close: () => socket.destroy(),
  };
}

async function applyAcceptedPatch(
  project: ValidatedProjectRoot,
  session: Awaited<ReturnType<typeof agent>>,
  patch: string,
  callId: number,
): Promise<number> {
  const before = await inspect(project);
  if (before.session.kind !== "accepted") throw new Error("bootstrap is not accepted");
  let accepted = await session.call(callId, "apply_patch", { patch });
  if (accepted.status === "confirmation-required") {
    const confirmation = accepted.confirmation as { operationId: string };
    const confirmed = await confirmProjectControl(
      project,
      nodeDuplexChannel,
      confirmation.operationId,
    );
    expect(confirmed.outcome).toBe("accepted");
    const recovered = await session.call(callId + 100_000, "recover_write", {}, callId);
    expect(recovered.outcome).toBe("recovered");
    accepted = recovered.result as Record<string, unknown>;
  }
  const seq = before.session.head.seq + 1;
  expect(accepted, JSON.stringify(accepted)).toMatchObject({
    revision: 1,
    target: { kind: "project" },
    status: "saved",
    basis: { kind: "project", snapshot: { head: { seq } } },
    draft: { dirty: false, invalidated: false },
  });
  expect(accepted.savedBasis).toEqual(accepted.basis);
  await until(async () => {
    const status = await inspect(project);
    return status.session.kind === "accepted" &&
      status.session.head.seq === seq &&
      status.sourceSynchronization.kind === "synchronized" &&
      status.sourceSynchronization.acceptedHead.seq === seq &&
      status.application.kind === "active" &&
      status.application.acceptedHead.seq === seq &&
      status.promotion.kind === "served" &&
      status.promotion.availability === "active" &&
      status.promotion.acceptedHead.seq === seq &&
      status.application.versionId === status.promotion.versionId &&
      status.application.publicationRef === status.promotion.publicationRef
      ? status
      : undefined;
  });
  return seq;
}

/** One accepted checkout-service project on the template PGlite database, authored in a single patch. */
export interface ManagedProject {
  readonly projectPath: string;
  readonly project: ValidatedProjectRoot;
  readonly published: Readonly<{ versionId: string; publicationRef: string; js?: string }>;
  readonly ssr: boolean;
  running(): Running;
  /** Control status for failure messages; the in-process service logs to this process. */
  describe(): Promise<string>;
  /** Applies one accepted successor with these whole files; resolves once it serves. Not after `restart`. */
  update(files: Readonly<Record<string, string>>): Promise<void>;
  /** Stops and restarts the service; resolves once the same accepted head serves again. */
  restart(): Promise<Running>;
}

async function stopService(service: RunningNodeProjectService): Promise<void> {
  await service.close();
  const index = services.indexOf(service);
  if (index >= 0) services.splice(index, 1);
}

export async function openManagedProject(
  files: Readonly<Record<string, string>>,
  options: Readonly<{ ssr?: boolean; defaultExecutor?: "esm" }> = {},
): Promise<ManagedProject> {
  const projectPath = await scaffoldStarter();
  const configPath = join(projectPath, "karst.config.json");
  const config = JSON.parse(await readFile(configPath, "utf8")) as {
    data: { database: { kind: string } };
    agent: Record<string, unknown>;
    delivery?: { ssr?: boolean };
    execution?: { defaultExecutor: "esm" };
  };
  config.data.database.kind = "pglite";
  // The journeys author whole apps that render their own `createRouter` tables in `src/app.tsx`,
  // which competes with file pages: the starter loses its routing, Router module and home page,
  // and its `src/app.tsx` renders no Router.
  delete (config as { routing?: unknown }).routing;
  await rm(join(projectPath, "src/router.ts"));
  await rm(join(projectPath, "src/routes"), { recursive: true });
  await writeFile(join(projectPath, "src/app.tsx"), ROUTERLESS_APP);
  if (options.ssr) config.delivery = { ...config.delivery, ssr: true };
  if (options.defaultExecutor !== undefined)
    config.execution = { defaultExecutor: options.defaultExecutor };
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
  let service = await startManagedService(projectPath);
  const project = service.project;
  const describe = async () => JSON.stringify(await inspect(project).catch(String)).slice(-8000);
  const session = await agent(project).catch(async (error: unknown) => {
    throw new Error(`agent attach failed: ${String(error)}\n${await describe()}`);
  });
  // The first patch replaces the Router-less `src/app.tsx`.
  const current: Record<string, string> = {
    "src/app.tsx": await readFile(join(projectPath, "src/app.tsx"), "utf8"),
  };
  let callId = 2;
  const apply = async (next: Readonly<Record<string, string>>) => {
    await applyAcceptedPatch(project, session, patchFiles(next, current), callId++).catch(
      async (error: unknown) => {
        throw new Error(`authored patch failed: ${String(error)}\n${await describe()}`);
      },
    );
    Object.assign(current, next);
  };
  await apply(files);
  // `until` retries a control read that times out on a loaded host.
  const status = await until(() => inspect(project));
  if (status.application.kind !== "active") throw new Error("accepted application is not active");
  // Server-owned pages have island modules, rather than a whole-page cold module.
  const published = options.ssr
    ? {
        versionId: status.application.versionId,
        publicationRef: status.application.publicationRef,
      }
    : await fetchPromoted(service.browserUrl);
  expect(status.application).toMatchObject({
    kind: "active",
    versionId: published.versionId,
    publicationRef: published.publicationRef,
  });
  if ("js" in published) expect(published.js.length).toBeGreaterThan(0);
  return {
    projectPath,
    project,
    published,
    ssr: options.ssr === true,
    running: () => ({ browserUrl: service.browserUrl }),
    describe,
    update: apply,
    async restart() {
      const beforeRestart = await until(() => inspect(project));
      if (
        beforeRestart.session.kind !== "accepted" ||
        beforeRestart.application.kind !== "active"
      ) {
        throw new Error("restart requires an accepted, active session");
      }
      const acceptedSeq = beforeRestart.session.head.seq;
      const versionId = beforeRestart.application.versionId;
      session.close();
      await stopService(service);
      service = await startManagedService(projectPath);
      await until(async () => {
        const current = await inspect(service.project);
        return current.session.kind === "accepted" &&
          current.session.head.seq === acceptedSeq &&
          current.application.kind === "active" &&
          current.application.versionId === versionId
          ? current
          : undefined;
      });
      return { browserUrl: service.browserUrl };
    },
  };
}

type Projection = Readonly<{
  rows: readonly Readonly<{
    key: string;
    id?: string;
    data: { title: string; done: boolean };
    provisional: boolean;
    submissions: readonly { status: string }[];
  }>[];
  pending: readonly { status: string }[];
  fault: unknown;
  count: number;
  countPending: readonly { status: string }[];
}>;

async function projection(page: Page): Promise<Projection> {
  return JSON.parse(await page.locator("#projection").innerText()) as Projection;
}

async function waitProjection(
  page: Page,
  predicate: (value: Projection) => boolean,
): Promise<Projection> {
  let last: Projection | undefined;
  return until(async () => {
    const value = await projection(page);
    last = value;
    return predicate(value) ? value : undefined;
  }, 30_000).catch((error: unknown) => {
    throw new Error(`projection did not settle; last=${JSON.stringify(last)}`, { cause: error });
  });
}

/** A committed write whose response the browser never saw. */
export type LostCall = Readonly<{
  url: string;
  body: string;
  correlation: string;
  invocationId: string;
  releaseHeaders: Record<string, string>;
}>;

function lookup(page: Page, call: LostCall, releaseHeaders: Record<string, string>) {
  return page.evaluate(
    async ({ url, body, headers, correlation }) => {
      const original = new URL(url);
      const response = await fetch(`${original.pathname}${original.search}`, {
        method: "POST",
        credentials: "same-origin",
        body,
        headers: {
          ...headers,
          "content-type": "application/json",
          "x-server-function-format": "8",
          "x-karst-submission-correlation": correlation,
          "x-karst-correlation-resolve": "1",
        },
      });
      return {
        status: response.status,
        correlationState: response.headers.get("x-karst-correlation-state"),
        invocationId: response.headers.get("x-karst-invocation-id"),
        body: (await response.json()) as unknown,
      };
    },
    { url: call.url, body: call.body, headers: releaseHeaders, correlation: call.correlation },
  );
}

/**
 * Two clients of the optimistic task list: prediction paired with the real write, refusal,
 * overlapping writers, and a committed write whose response is lost. Returns the lost call
 * for the post-restart lookup.
 */
export async function driveOptimisticJourney(
  browser: Browser,
  managed: ManagedProject,
): Promise<LostCall> {
  const running = managed.running();
  const published = managed.published;
  const leftContext = await browser.newContext();
  const rightContext = await browser.newContext();
  resources.push(async () => {
    await Promise.all([leftContext.close(), rightContext.close()]);
  });
  const left = await leftContext.newPage();
  const right = await rightContext.newPage();
  const browserErrors: string[] = [];
  const bootstrapReadouts: Array<Promise<{ path: string; status: number; body: string }>> = [];
  const initialRequests: Array<{ page: Page; method: string; path: string }> = [];
  const pageErrors: string[] = [];
  for (const page of [left, right]) {
    page.on("pageerror", (error) => {
      pageErrors.push(error.message);
      browserErrors.push(error.message);
    });
    page.on("request", (request) => {
      initialRequests.push({
        page,
        method: request.method(),
        path: new URL(request.url()).pathname,
      });
      // A query-refresh attach is a virtual stream, opened by a stream mux control POST.
      for (const open of streamMuxOpensOf(request))
        initialRequests.push({ page, method: open.method, path: open.path });
    });
    await page.addInitScript(() => {
      const observed = globalThis as unknown as {
        __optimisticProof: { title: Element | null; counts: number[] };
      };
      observed.__optimisticProof = { title: null, counts: [] };
      new MutationObserver(() => {
        observed.__optimisticProof.title ??= document.getElementById("title");
        const text = document.getElementById("projection")?.textContent;
        if (!text) return;
        const { count } = JSON.parse(text) as { count: number };
        const counts = observed.__optimisticProof.counts;
        if (counts.at(-1) !== count) counts.push(count);
      }).observe(document, { subtree: true, childList: true, characterData: true });
    });
    page.on("console", (message) => {
      browserErrors.push(`${message.type()}: ${message.text()}`);
    });
    page.on("requestfailed", (request) =>
      browserErrors.push(
        `request failed ${request.method()} ${request.url()}: ${request.failure()?.errorText}`,
      ),
    );
    page.on("response", (response) => {
      if (
        response.url().includes("/__karst/project/client-state") ||
        response.url().includes("/__karst/project/snapshot") ||
        response.url().includes("/assets/client-revision.json")
      ) {
        bootstrapReadouts.push(
          response.text().then((body) => ({
            path: response.url(),
            status: response.status(),
            body: body.slice(0, 3000),
          })),
        );
      }
      if (response.status() >= 400 || response.request().resourceType() === "script") {
        browserErrors.push(`${response.status()} ${response.request().method()} ${response.url()}`);
      }
    });
  }
  const documents = await Promise.all([
    left.goto(running.browserUrl),
    right.goto(running.browserUrl),
  ]);
  try {
    await Promise.all(
      [left, right].map((page) => page.locator("#mode").waitFor({ timeout: 10_000 })),
    );
  } catch {
    throw new Error(
      JSON.stringify({
        browserErrors,
        html: (await left.content()).slice(-4000),
        frames: left.frames().map((frame) => frame.url()),
        resources: await left.evaluate(() =>
          performance
            .getEntriesByType("resource")
            .map((entry) => entry.name)
            .slice(-30),
        ),
        browserBootstrapResponses: await Promise.all(bootstrapReadouts),
        publishedMarkers: {
          Tasks: published.js?.includes("Tasks"),
          projection: published.js?.includes("projection"),
        },
        serviceStatus: await managed.describe(),
      }),
    );
  }
  expect(await left.locator("#mode").innerText()).toBe("managed");
  expect(await right.locator("#mode").innerText()).toBe("managed");
  expect(
    await waitProjection(left, (value) => value.rows.length === 0 && value.count === 0),
  ).toMatchObject({ rows: [], count: 0, fault: null });
  if (managed.ssr) {
    for (const [index, page] of [left, right].entries()) {
      const response = documents[index]!;
      expect(response?.status()).toBe(200);
      expect(response?.headers()["content-length"]).toBeUndefined();
      const html = await response!.text();
      expect(html).toContain("data-ssr-root");
      expect(html).toContain('id="projection"');
      expect(html).toContain('"kind":"ssr"');
      expect(html).toContain("data-bootstrap-witness");
      expect(html).toContain('"outcome":"complete"');
      await expect
        .poll(
          () =>
            initialRequests.filter(
              (request) =>
                request.page === page &&
                request.method === "POST" &&
                request.path === "/_server/query-refresh",
            ).length,
          { timeout: 30_000 },
        )
        .toBeGreaterThan(0);
      // Streamed hydration may precede query metadata and require a checked replacement read.
      // Assert DOM adoption here; live-query-refresh tests own paired-value reuse and fallback.
      expect(
        await page.evaluate(() => {
          const proof = (
            globalThis as unknown as {
              __optimisticProof: { title: Element | null; counts: number[] };
            }
          ).__optimisticProof;
          return {
            adopted: proof.title === document.getElementById("title"),
            counts: proof.counts,
          };
        }),
      ).toEqual({ adopted: true, counts: [0] });
      expect(await projection(page)).toMatchObject({ pending: [], countPending: [], fault: null });
    }
    expect(pageErrors, browserErrors.join("\n")).toEqual([]);
  }

  let releaseCreate!: () => void;
  let createRequestSeen!: () => void;
  let createRequestHandled!: () => void;
  const createRequest = new Promise<void>((resolve) => {
    createRequestSeen = resolve;
  });
  const createHandled = new Promise<void>((resolve) => {
    createRequestHandled = resolve;
  });
  const holdCreate = new Promise<void>((resolve) => {
    releaseCreate = resolve;
  });
  let releaseCreateReply!: () => void;
  const holdCreateReply = new Promise<void>((resolve) => {
    releaseCreateReply = resolve;
  });
  resources.push(async () => {
    releaseCreate();
    releaseCreateReply();
  });
  const coveringReads: Array<Promise<{ tokens: string[]; statuses: string[] }>> = [];
  let createReplies = 0;
  const observeCoverage = (response: import("playwright").Response) => {
    if (response.request().method() === "POST" && response.url().includes("/_server/data/")) {
      createReplies += 1;
    }
    if (response.request().method() !== "GET" || !response.url().includes("/_server/data/")) return;
    coveringReads.push(
      response.json().then(
        (body: {
          karstQuery?: {
            coverage?: { rows: { token: string; status: string }[] } | null;
          };
        }) => ({
          tokens: body.karstQuery?.coverage?.rows.map((row) => row.token) ?? [],
          statuses: body.karstQuery?.coverage?.rows.map((row) => row.status) ?? [],
        }),
      ),
    );
  };
  left.on("response", observeCoverage);
  let createToken: string | undefined;
  let createPosts = 0;
  let firstCreate = true;
  await left.route("**/_server/data/**", async (route) => {
    if (route.request().method() === "POST" && firstCreate) {
      firstCreate = false;
      createPosts += 1;
      const correlation = route.request().headers()["x-karst-submission-correlation"]!;
      createToken = (
        JSON.parse(Buffer.from(correlation, "base64url").toString("utf8")) as { token: string }
      ).token;
      createRequestSeen();
      await holdCreate;
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      createRequestHandled();
      await holdCreateReply;
      await route.fulfill({ response });
      return;
    }
    if (route.request().method() === "POST") createPosts += 1;
    await route.continue();
  });
  await left.locator("#title").fill("alpha");
  await left.locator("#create").click();
  await Promise.race([
    createRequest,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("create submission did not reach the browser proxy")),
        30_000,
      ),
    ),
  ]);
  let predicted: Projection;
  let provisionalOwner: ElementHandle<SVGElement | HTMLElement> | null = null;
  try {
    predicted = await waitProjection(
      left,
      (value) =>
        value.rows.length === 1 &&
        value.rows[0]?.provisional === true &&
        value.rows[0]?.id === undefined &&
        value.rows[0]?.data.title === "alpha" &&
        value.count === 1,
    );
    const row = left.locator("[data-row-key]").first();
    provisionalOwner = await row.elementHandle();
    if (provisionalOwner === null) throw new Error("provisional row owner was not mounted");
    expect(await row.getAttribute("data-row-key")).toBe(predicted.rows[0]?.key);
    await row.locator("[data-row-draft]").fill("unsaved draft");
  } finally {
    releaseCreate();
  }
  await createHandled;
  expect(predicted.rows[0]?.submissions).toEqual([expect.objectContaining({ status: "pending" })]);
  expect(predicted.pending).toEqual([expect.objectContaining({ status: "pending" })]);
  expect(predicted.countPending).toEqual([expect.objectContaining({ status: "pending" })]);
  const provisionalKey = predicted.rows[0]!.key;
  const created = await waitProjection(
    left,
    (value) =>
      value.rows.length === 1 &&
      value.rows[0]?.data.title === "ALPHA" &&
      value.count === 1 &&
      value.rows[0]?.provisional === false &&
      value.pending.length === 0 &&
      value.countPending.length === 0,
  );
  // The database refresh covered the create while its action reply is still held.
  expect(createReplies).toBe(0);
  expect(created).toMatchObject({ pending: [], countPending: [], fault: null });
  expect(createPosts).toBe(1);
  expect(createToken).toMatch(/^[0-9a-f]{32}$/u);
  expect(
    (await Promise.all(coveringReads)).some(
      (read) =>
        read.tokens.includes(createToken!) && read.statuses.every((status) => status === "covered"),
    ),
  ).toBe(true);
  left.off("response", observeCoverage);
  releaseCreateReply();
  await until(
    async () =>
      (await left.locator("#action-status").innerText()) === "committed" ? true : undefined,
    30_000,
  );
  await left.unroute("**/_server/data/**");
  expect(
    await left.evaluate(
      () =>
        (
          globalThis as unknown as {
            __optimisticProof: { counts: number[] };
          }
        ).__optimisticProof.counts,
    ),
  ).toEqual([0, 1]);
  expect(created.rows[0]?.id).toMatch(/^[0-9a-f-]{36}$/u);
  expect(created.rows[0]?.key).toBe(provisionalKey);
  expect(created.rows[0]?.submissions).toEqual([]);
  expect(provisionalOwner).not.toBeNull();
  expect(
    await provisionalOwner!.evaluate(
      (node) => node.isConnected && node === document.querySelector("[data-row-key]"),
    ),
  ).toBe(true);
  expect(await left.locator("[data-row-draft]").first().inputValue()).toBe("unsaved draft");
  expect(
    await waitProjection(
      right,
      (value) => value.rows[0]?.data.title === "ALPHA" && value.count === 1,
    ),
  ).toMatchObject({ fault: null });

  await left.locator("#correction").fill("beta");
  await left.locator("#correct").click();
  const corrected = await waitProjection(
    left,
    (value) => value.rows[0]?.data.title === "BETA" && value.rows[0]?.provisional === false,
  );
  expect(corrected.rows[0]?.key).toBe(created.rows[0]?.key);
  expect(
    await waitProjection(right, (value) => value.rows[0]?.data.title === "BETA"),
  ).toMatchObject({ fault: null });

  await left.locator("#correction").fill("bad!");
  await left.locator("#correct").click();
  await left.locator("#action-status").getByText("Title refused.").waitFor();
  const refused = await waitProjection(
    left,
    (value) =>
      value.rows[0]?.data.title === "BETA" &&
      value.rows[0]?.provisional === false &&
      value.pending.length === 0 &&
      value.rows[0]?.submissions.length === 0,
  );
  expect(refused.rows[0]?.key).toBe(created.rows[0]?.key);
  expect(refused.count).toBe(1);
  expect(refused.fault).toBeNull();
  expect(refused.rows[0]?.submissions).toEqual([]);
  expect(refused.pending).toEqual([]);

  let releaseFirst!: () => void;
  let firstResponseReady!: () => void;
  let releaseSecond!: () => void;
  let secondResponseReady!: () => void;
  const firstResponse = new Promise<void>((resolve) => {
    firstResponseReady = resolve;
  });
  const secondResponse = new Promise<void>((resolve) => {
    secondResponseReady = resolve;
  });
  const holdFirst = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const holdSecond = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  resources.push(async () => {
    releaseFirst();
    releaseSecond();
  });
  let postCount = 0;
  await left.route("**/_server/data/**", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    postCount += 1;
    if (postCount > 2) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    if (postCount === 1) {
      firstResponseReady();
      await holdFirst;
    } else {
      secondResponseReady();
      await holdSecond;
    }
    await route.fulfill({ response });
  });
  await left.locator("#correction").fill("gamma");
  await left.locator("#correct").click();
  await Promise.race([
    firstResponse,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("overlap writer response did not reach the browser proxy")),
        30_000,
      ),
    ),
  ]);
  await left.locator("#correction").fill("overlap!");
  await left.locator("#correct").click();
  await Promise.race([
    secondResponse,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("overlap refusal response did not reach the browser proxy")),
        30_000,
      ),
    ),
  ]);
  const stacked = await waitProjection(
    left,
    (value) =>
      value.rows[0]?.data.title === "overlap!" &&
      value.rows[0]?.submissions.some((row) => row.status === "pending"),
  );
  expect(stacked.rows[0]?.key).toBe(created.rows[0]?.key);
  expect(stacked.pending.some((row) => row.status === "pending")).toBe(true);
  releaseSecond();
  await left.locator("#action-status").getByText("Title refused.").waitFor();
  const overlapped = await waitProjection(
    left,
    (value) =>
      value.rows[0]?.data.title === "GAMMA" && value.rows.length === 1 && value.count === 1,
  );
  expect(overlapped.rows[0]?.key).toBe(created.rows[0]?.key);
  releaseFirst();
  await until(
    async () =>
      (await left.locator("#action-status").innerText()) === "committed" ? true : undefined,
    30_000,
  );
  await left.unroute("**/_server/data/**");
  expect(
    await waitProjection(right, (value) => value.rows[0]?.data.title === "GAMMA"),
  ).toMatchObject({ fault: null });

  let committedLostCall!: (value: LostCall) => void;
  const lostCall = new Promise<LostCall>((resolve) => {
    committedLostCall = resolve;
  });
  let loseNextPost = true;
  await left.route("**/_server/data/**", async (route) => {
    if (route.request().method() !== "POST" || !loseNextPost) {
      await route.continue();
      return;
    }
    loseNextPost = false;
    const request = route.request();
    const correlation = request.headers()["x-karst-submission-correlation"];
    const response = await route.fetch();
    if (correlation === undefined || response.status() !== 200) {
      throw new Error("lost-response subject did not commit with correlation");
    }
    await route.abort("failed");
    committedLostCall({
      url: request.url(),
      body: request.postData() ?? "",
      correlation,
      invocationId: response.headers()["x-karst-invocation-id"] ?? "",
      releaseHeaders: Object.fromEntries(
        Object.entries(request.headers()).filter(([name]) => name.startsWith("x-karst-project-")),
      ),
    });
  });
  await left.locator("#correction").fill("delta");
  await left.locator("#correct").click();
  const lost = await Promise.race([
    lostCall,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("lost-response writer did not commit")), 30_000),
    ),
  ]);
  expect(lost.invocationId).not.toBe("");
  await left.unroute("**/_server/data/**");
  const unknown = await waitProjection(left, (value) =>
    value.pending.some((row) => row.status === "outcome-unknown"),
  );
  expect(unknown.rows[0]?.key).toBe(created.rows[0]?.key);
  expect(unknown.rows[0]?.data.title).not.toBe("delta");
  expect(
    await waitProjection(
      right,
      (value) => value.rows[0]?.data.title === "DELTA" && value.count === 1,
    ),
  ).toMatchObject({ fault: null });
  const sameSessionLookup = await lookup(left, lost, lost.releaseHeaders);
  expect(sameSessionLookup).toMatchObject({
    status: 200,
    correlationState: null,
    invocationId: lost.invocationId,
  });
  await Promise.all([leftContext.close(), rightContext.close()]);
  return lost;
}

/**
 * After a restart, a fresh browser reads the durable rows, and the lost call's correlation
 * from the prior session is refused rather than resolved.
 */
export async function verifyOptimisticAfterRestart(
  fresh: Page,
  running: Running,
  lost: LostCall,
): Promise<void> {
  let freshReleaseHeaders: Record<string, string> | undefined;
  fresh.on("request", (request) => {
    if (request.method() === "GET" && request.url().includes("/_server/data/"))
      freshReleaseHeaders ??= request.headers();
    // A query-refresh attach is a virtual stream: its headers are its open frame's.
    for (const open of streamMuxOpensOf(request))
      if (open.method === "POST" && open.path === "/_server/query-refresh")
        freshReleaseHeaders ??= { ...open.headers };
  });
  await fresh.goto(running.browserUrl);
  await fresh.locator("#mode").waitFor();
  expect(
    await waitProjection(
      fresh,
      (value) => value.rows[0]?.data.title === "DELTA" && value.count === 1,
    ),
  ).toMatchObject({ pending: [], countPending: [], fault: null });
  // SSR exposes the durable projection before hydration attaches its live query.
  await expect.poll(() => freshReleaseHeaders, { timeout: 30_000 }).toBeDefined();
  if (freshReleaseHeaders === undefined)
    throw new Error("restarted browser did not attach its query");
  const lookupHeaders = Object.fromEntries(
    Object.entries(freshReleaseHeaders).filter(
      ([name]) => name.startsWith("x-karst-project-") || name === "x-karst-browser-client",
    ),
  );
  const refusedOldSession = await lookup(fresh, lost, lookupHeaders);
  expect(refusedOldSession).toMatchObject({ correlationState: "refused", invocationId: null });
  expect(
    await waitProjection(
      fresh,
      (value) => value.rows[0]?.data.title === "DELTA" && value.count === 1,
    ),
  ).toMatchObject({ pending: [], countPending: [], fault: null });
}
