import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { fileRouteInventoryV1, fileRouteModuleFactsV1 } from "@karst/nf-transform";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import type { VersionArtifact } from "../src/artifact.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import {
  MODULE_HTTP_CHUNK_BYTES,
  MODULE_HTTP_CREDIT_CHUNKS,
  ModuleExecutor,
  type ModuleHttpBody,
  type ModuleHttpEntryResponse,
} from "../src/module-executor.js";
import { httpEntrySecretScanner } from "../src/http-entry.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { interpretedRecordOf } from "./fixtures/nf.js";

// The HTTP entry response carrier between the host and the module Worker:
// a complete small body crosses inline with the head, a larger one streams by credit, and the
// invocation stays pending until the body settles. Each case runs for compiled and relaxed
// handlers. Producer progress is read from a counter module in the same Worker, so every bound
// below is a count of pulls, not a timing.
const ROUTING = { directory: "app/routes", pages: "explicit" } as const;
const PINS = { programId: "program:http-stream", activationId: "activation:http-stream" };
const CHUNK = MODULE_HTTP_CHUNK_BYTES;
const TOOLS = `"use esm";
let produced = 0;
let cancelled = 0;
const release: (() => void)[] = [];
export function piece(size: number): Uint8Array { produced = produced + 1; return new Uint8Array(size).fill(97); }
export function cancelledOnce(): void { cancelled = cancelled + 1; }
export function counts(): { produced: number; cancelled: number } { return { produced, cancelled }; }
export function reset(): void { produced = 0; cancelled = 0; }
export function hold(): Promise<void> { return new Promise((resolve) => { release[0] = resolve; }); }
export function open(): void { if (release.length > 0) release[0](); }
export function settle(ms: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, ms)); }
export function never(): Promise<void> { return new Promise(() => {}); }
`;

/** The route files; `prologue` selects the executor (`"use interpreter";` for relaxed). */
function sources(prologue: string, tag: string): Record<string, string> {
  const tools = `import { piece, cancelledOnce, counts, reset, hold, open, settle, never } from "../../tools";`;
  return {
    // Compiled only: a source that blocks its Worker on its fifth pull, once the host gave credit
    // (the stream's own queue and the peek run two pulls ahead of the head).
    ...(prologue === ""
      ? {
          "app/routes/api/spin.ts": `${tools}
export function GET() {
  let step = 0;
  return new Response(new ReadableStream({
    pull(controller: ReadableStreamDefaultController<Uint8Array>) {
      step += 1;
      if (step === 5) for (;;) piece(0);
      controller.enqueue(piece(4));
    },
  }));
}
`,
        }
      : {}),
    "app/main.tsx": "export function App() { return <main />; }\n",
    "app/tools.ts": TOOLS,
    "app/routes/api/small.ts": `${prologue}\nexport function GET() { return "${tag}"; }\n`,
    "app/routes/api/counts.ts": `${prologue}\n${tools}
export function GET() { return counts(); }
export function POST() { reset(); return "reset"; }
`,
    "app/routes/api/open.ts": `${prologue}\n${tools}\nexport function POST() { open(); return "opened"; }\n`,
    // \`n\` chunks of one carrier chunk each, one per pull.
    "app/routes/api/big.ts": `${prologue}\n${tools}
export function GET(event: { request: Request }) {
  const total = Number(event.request.headers.get("x-n"));
  let sent = 0;
  return new Response(new ReadableStream({
    pull: (controller: ReadableStreamDefaultController<Uint8Array>) => {
      sent = sent + 1;
      controller.enqueue(piece(${CHUNK}));
      if (sent >= total) controller.close();
    },
    cancel: () => { cancelledOnce(); },
  }), { headers: { "x-image": "${tag}" } });
}
`,
    // The first chunk at once; the second only after \`POST /api/open\`.
    "app/routes/api/gated.ts": `${prologue}\n${tools}
export function GET() {
  let step = 0;
  return new Response(new ReadableStream({
    pull: async (controller: ReadableStreamDefaultController<Uint8Array>) => {
      step = step + 1;
      if (step === 1) {
        controller.enqueue(piece(5));
        return;
      }
      await hold();
      controller.enqueue(piece(6));
      controller.close();
    },
  }));
}
`,
    "app/routes/api/fails.ts": `${prologue}\n${tools}
export function GET() {
  let step = 0;
  return new Response(new ReadableStream({
    pull: async (controller: ReadableStreamDefaultController<Uint8Array>) => {
      step = step + 1;
      if (step === 1) {
        controller.enqueue(piece(3));
        return;
      }
      await hold();
      // An authored error that carries the Worker's own fault code keeps neither it nor its text.
      ${prologue === "" ? 'throw Object.assign(new Error("body text leak"), { code: "KST_HTTP_STREAM_FAILED" });' : 'throw new Error("body text leak");'}
    },
  }));
}
`,
    // A first chunk slower than every invocation deadline (SSE, long poll, slow upstream).
    "app/routes/api/slow.ts": `${prologue}\n${tools}
export function GET(event: { request: Request }) {
  const ms = Number(event.request.headers.get("x-n"));
  return new Response(new ReadableStream({
    pull: async (controller: ReadableStreamDefaultController<Uint8Array>) => {
      await settle(ms);
      controller.enqueue(piece(7));
      controller.close();
    },
  }));
}
`,
    // A source whose cancel never settles.
    "app/routes/api/stuck.ts": `${prologue}\n${tools}
export function GET() {
  return new Response(new ReadableStream({
    pull: (controller: ReadableStreamDefaultController<Uint8Array>) => { controller.enqueue(piece(8)); },
    cancel: () => never(),
  }));
}
`,
  };
}

async function image(prologue: string, tag: string) {
  const files = Object.entries(sources(prologue, tag)).map(([path, source]) => ({ path, source }));
  const roots = files
    .filter(({ path }) => path.startsWith("app/routes/"))
    .flatMap(({ path, source }) =>
      [...source.matchAll(/export (?:async )?function ([A-Z]+)\(/gu)].map((match) => ({
        modulePath: path,
        localName: match[1]!,
      })),
    );
  const project = await deriveProject(files, {
    artifactPins: PINS,
    routing: ROUTING,
    httpRoots: roots,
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
  expect(inventory.diagnostics).toEqual([]);
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  const artifact: VersionArtifact = await buildPartitionedVersionArtifact({
    admissionConfiguration: { ...DEFAULT_ADMISSION_CONFIGURATION_V1, routing: ROUTING },
    project,
    tenantId: "tenant-stream",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { modulePath: carrier.path, imports: carrier.imports },
    http: {
      projectScope: "project-http-stream",
      structure: inventory.http,
      serverOnly: [...new Set(inventory.http.entries.map((entry) => entry.file)), "app/tools.ts"],
    },
  });
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: { releaseImageId: imageId, runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}` },
  });
  const interpreted = interpretedRecordOf(artifact);
  const executor = artifact.httpEntries!.entries[0]!.binding.executor;
  return { artifact, imageId, selected, interpreted, executor };
}
type Image = Awaited<ReturnType<typeof image>>;

const roots: string[] = [];
const executors: ModuleExecutor[] = [];
afterEach(async () => {
  for (const executor of executors.splice(0)) await executor.disposeAll().catch(() => undefined);
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A long disposal wait: a body left pending would hold disposal past the case timeout. */
async function executorOf(deadlineMs = 4_000) {
  const root = await mkdtemp(join(tmpdir(), "karst-http-stream-"));
  roots.push(root);
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: "tenant-stream",
    deadlineMs,
    watchdogGraceMs: 100,
    disposeWaitMs: 120_000,
  });
  executors.push(executor);
  return executor;
}

const publish = (executor: ModuleExecutor, target: Image, predecessor?: Image) =>
  executor.activateVersion(
    target.imageId,
    target.artifact.serverModules,
    target.artifact.routes,
    target.artifact.serverPackages ?? [],
    target.artifact.v,
    target.interpreted,
    target.selected,
    predecessor?.imageId,
  );

function call(
  executor: ModuleExecutor,
  target: Image,
  method: "GET" | "POST",
  path: string,
  immediate?: true,
): Promise<ModuleHttpEntryResponse> {
  const url = new URL(path, "http://local.test");
  const entry = target.artifact.httpEntries!.entries.find(
    (row) => row.path === url.pathname && row.method === method,
  )!;
  return executor.invokeHttpEntry(target.imageId, {
    entryId: entry.entryId,
    method,
    path: entry.path,
    file: entry.file,
    export: entry.export,
    params: {},
    ...(immediate === undefined ? {} : { immediate }),
    request: {
      url: url.href,
      method,
      headers: url.searchParams.has("n") ? [["x-n", url.searchParams.get("n")!]] : [],
    },
  });
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
async function counts(
  executor: ModuleExecutor,
  target: Image,
): Promise<{ produced: number; cancelled: number }> {
  return JSON.parse(text((await call(executor, target, "GET", "/api/counts")).body.head)) as never;
}
async function rest(body: ModuleHttpBody): Promise<number> {
  let bytes = 0;
  for (let chunk = await body.next(); chunk !== null; chunk = await body.next())
    bytes += chunk.byteLength;
  return bytes;
}

describe.each([
  ["compiled", ""],
  ["relaxed", '"use interpreter";'],
] as const)("HTTP entry response carrier: %s handlers", (kind, prologue) => {
  let a: Image;
  let b: Image;
  beforeAll(async () => {
    [a, b] = await Promise.all([image(prologue, "a"), image(prologue, "b")]);
    expect(a.executor).toBe(kind === "compiled" ? "esm" : "interpreter");
  }, 120_000);

  it("sends a complete body of at most one chunk inline with the head", async () => {
    const executor = await executorOf();
    await publish(executor, a);
    const small = await call(executor, a, "GET", "/api/small");
    expect([small.status, small.body.complete, text(small.body.head)]).toEqual([200, true, "a"]);
    await expect(small.body.next()).resolves.toBeNull();
    // One chunk exactly is still inline; one more chunk streams.
    const one = await call(executor, a, "GET", "/api/big?n=1");
    expect([one.body.complete, one.body.head.byteLength]).toEqual([true, CHUNK]);
    const two = await call(executor, a, "GET", "/api/big?n=2");
    expect([two.body.complete, two.body.head.byteLength]).toEqual([false, CHUNK]);
    expect(await rest(two.body)).toBe(CHUNK);
    await two.body.settled;
  }, 60_000);

  it("carries an immediate entry's response the same way, inline or streamed", async () => {
    const executor = await executorOf();
    await publish(executor, a);
    const small = await call(executor, a, "GET", "/api/small", true);
    expect([small.status, small.body.complete, text(small.body.head)]).toEqual([200, true, "a"]);
    const two = await call(executor, a, "GET", "/api/big?n=2", true);
    expect([two.body.complete, two.body.head.byteLength]).toEqual([false, CHUNK]);
    expect(await rest(two.body)).toBe(CHUNK);
    await two.body.settled;
  }, 60_000);

  it("bounds what a slow reader leaves queued independently of the response size", async () => {
    const executor = await executorOf();
    await publish(executor, a);
    const total = 64;
    const response = await call(executor, a, "GET", `/api/big?n=${total}`);
    expect([response.status, response.headers]).toEqual([200, [["x-image", "a"]]]);
    const { body } = response;
    expect(body.complete).toBe(false);
    // Before the first read only the head's chunk and the one peek exist.
    const before = await counts(executor, a);
    expect(before.produced).toBeLessThanOrEqual(3);
    let consumed = 1;
    const ahead: number[] = [];
    for (let read = 0; read < 8; read += 1) {
      expect((await body.next())!.byteLength).toBe(CHUNK);
      consumed += 1;
      // The counter request queues behind every credit the read granted.
      ahead.push((await counts(executor, a)).produced - consumed);
      expect(body.bufferedBytes).toBeLessThanOrEqual(MODULE_HTTP_CREDIT_CHUNKS * CHUNK);
    }
    // Credit window, the source's own one-chunk queue and the Worker's one-read lookahead.
    expect(Math.max(...ahead)).toBeLessThanOrEqual(MODULE_HTTP_CREDIT_CHUNKS + 2);
    expect(await rest(body)).toBe((total - consumed) * CHUNK);
    await body.settled;
    expect(await counts(executor, a)).toMatchObject({ produced: total, cancelled: 0 });
  }, 60_000);

  it("delivers the first chunk before the producer finishes", async () => {
    const executor = await executorOf();
    await publish(executor, a);
    const { body } = await call(executor, a, "GET", "/api/gated");
    // The head carries the first chunk while the second waits for a later request.
    expect([body.complete, text(body.head)]).toEqual([false, "aaaaa"]);
    const second = body.next();
    expect(text((await call(executor, a, "POST", "/api/open")).body.head)).toBe("opened");
    expect(text((await second)!)).toBe("aaaaaa");
    await expect(body.next()).resolves.toBeNull();
    await body.settled;
  }, 60_000);

  it("cuts a body that fails after its head with a coded fault", async () => {
    const executor = await executorOf();
    await publish(executor, a);
    const { body } = await call(executor, a, "GET", "/api/fails");
    expect(text(body.head)).toBe("aaa");
    const failed = expect(body.next()).rejects.toMatchObject({
      code: "KST_HTTP_STREAM_FAILED",
      repair: { id: "http-stream-failed", params: { reason: "source-failed", path: "/api/fails" } },
    });
    await call(executor, a, "POST", "/api/open");
    await failed;
    await expect(body.next()).rejects.not.toMatchObject({
      message: expect.stringContaining("body text leak"),
    });
    await body.settled;
    // The Worker serves on.
    expect(text((await call(executor, a, "GET", "/api/small")).body.head)).toBe("a");
  }, 60_000);

  it("cancels the source on cancel and releases the invocation, and on disposal of its image", async () => {
    const executor = await executorOf();
    await publish(executor, a);
    const { body } = await call(executor, a, "GET", "/api/big?n=64");
    await body.next();
    body.cancel();
    await expect(body.next()).resolves.toBeNull();
    await body.settled;
    expect(await counts(executor, a)).toMatchObject({ cancelled: 1 });
    // A body still open when its image is disposed (host shutdown) is cancelled, not waited for.
    const open = await call(executor, a, "GET", "/api/big?n=64");
    await executor.disposeVersion(a.imageId);
    await open.body.settled;
    await expect(open.body.next()).resolves.toBeNull();
  }, 60_000);

  it.runIf(kind === "compiled")(
    "retires a Worker that cannot acknowledge a cancel",
    async () => {
      const executor = await executorOf(500);
      await publish(executor, a);
      const { body } = await call(executor, a, "GET", "/api/spin");
      expect(body.complete).toBe(false);
      // The first read grants credit: the source blocks its Worker on its fifth pull.
      await body.next();
      body.cancel();
      // No acknowledgement arrives; after the invocation deadline and grace the generation retires.
      await body.settled;
      await expect(body.next()).resolves.toBeNull();
      // As after a watchdog retirement, the image is unloaded until it is activated again.
      await expect(call(executor, a, "GET", "/api/small")).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
      });
      await publish(executor, a);
      expect(text((await call(executor, a, "GET", "/api/small")).body.head)).toBe("a");
    },
    60_000,
  );

  it("sends the head at once when the first chunk is slower than every deadline, and the Worker serves on", async () => {
    // Executor deadline 500 ms; a relaxed invocation's own is the profile's 5 s.
    const executor = await executorOf(500);
    await publish(executor, a);
    const slowMs = kind === "compiled" ? 1_000 : 5_400;
    const started = Date.now();
    const { body } = await call(executor, a, "GET", `/api/slow?n=${slowMs}`);
    expect(Date.now() - started).toBeLessThan(slowMs);
    expect([body.complete, body.head.byteLength]).toEqual([false, 0]);
    expect((await body.next())!.byteLength).toBe(7);
    await expect(body.next()).resolves.toBeNull();
    expect(body.ended).toBe(true);
    // No watchdog retired the generation: the same image answers without a new activation.
    expect(text((await call(executor, a, "GET", "/api/small")).body.head)).toBe("a");
  }, 60_000);

  it("releases a body's frame when its source's cancel never settles", async () => {
    const executor = await executorOf(500);
    await publish(executor, a);
    const { body } = await call(executor, a, "GET", "/api/stuck");
    await body.next();
    body.cancel();
    await body.settled;
    expect(body.ended).toBe(false);
    // After the invocation deadline the relaxed frame is released: the instance is idle again, so
    // a successor updates the running instance in place.
    await new Promise((resolve) => setTimeout(resolve, 800));
    const updated = await publish(executor, b, a);
    if (kind === "relaxed") expect(updated).toMatchObject({ kind: "updated" });
    expect(text((await call(executor, b, "GET", "/api/small")).body.head)).toBe("b");
  }, 60_000);

  it("keeps a body on its own image across a promotion", async () => {
    const executor = await executorOf();
    await publish(executor, a);
    const { body, headers } = await call(executor, a, "GET", "/api/big?n=16");
    expect(headers).toEqual([["x-image", "a"]]);
    await body.next();
    // A relaxed successor cannot update in place while the body runs: it gets a new generation at
    // once instead of waiting out the activation deadline.
    const promoted = await publish(executor, b, a);
    if (kind === "relaxed") {
      expect(promoted).toMatchObject({
        stateReset: {
          reason: "drain-timeout",
          message: expect.stringContaining("an HTTP response body still streams"),
        },
      });
    }
    expect(text((await call(executor, b, "GET", "/api/small")).body.head)).toBe("b");
    expect(await rest(body)).toBe(14 * CHUNK);
    await body.settled;
    expect(await counts(executor, a)).toMatchObject({ produced: 16 });
  }, 60_000);
});

describe("a provisional update over a streaming relaxed body", () => {
  it("an abort while an HTTP body streams falls back at once to a new generation of the saved image", async () => {
    const [a, b] = await Promise.all([
      image('"use interpreter";', "a"),
      image('"use interpreter";', "b"),
    ]);
    const executor = await executorOf();
    await publish(executor, a);
    const key = "preview:1:1";
    const prepared = await executor.prepareProvisional({
      provisionalKey: key,
      savedKey: a.imageId,
      savedRecordId: a.interpreted!.recordId,
      serverModules: b.artifact.serverModules,
      routes: b.artifact.routes,
      serverPackages: b.artifact.serverPackages ?? [],
      logicalVersion: b.artifact.v,
      interpreted: b.interpreted!,
      selectedArtifact: b.selected,
      fallback: {
        serverModules: a.artifact.serverModules,
        routes: a.artifact.routes,
        serverPackages: a.artifact.serverPackages ?? [],
        logicalVersion: a.artifact.v,
        interpreted: a.interpreted!,
        selectedArtifact: a.selected,
      },
      onEnded: () => {
        throw new Error("the executor ended the preview on its own");
      },
    });
    if ("refused" in prepared) throw new Error(`refused: ${prepared.reason}`);
    await expect(prepared.apply()).resolves.toBe("applied");
    const { body, headers } = await call(
      executor,
      { ...b, imageId: key as Image["imageId"] },
      "GET",
      "/api/big?n=16",
    );
    expect(headers).toEqual([["x-image", "b"]]);
    await body.next();
    // Nothing bounded to wait for: no drain, the generation is retired whole and its body cut.
    await expect(executor.abortProvisional(key)).resolves.toMatchObject({
      kind: "fallback",
      reason: "http-body",
      disposition: {
        kind: "created",
        stateReset: {
          reason: "drain-timeout",
          message: expect.stringContaining("an HTTP response body still streams"),
        },
      },
    });
    await body.settled;
    expect(text((await call(executor, a, "GET", "/api/small")).body.head)).toBe("a");
  }, 60_000);
});

describe("streamed HTTP entry secret scan", () => {
  const bytes = (value: string) => new TextEncoder().encode(value);
  it("scans the head with its headers and finds a later match that spans one chunk boundary", () => {
    expect(
      httpEntrySecretScanner().head([["x-key", "sk-abcdefghijklmnop"]], bytes("clean"))?.refusal
        .field,
    ).toBe("header");
    const scanner = httpEntrySecretScanner();
    expect(scanner.head([["content-type", "text/plain"]], bytes("token sk-abcd"))).toBeUndefined();
    expect(scanner.chunk(bytes("efghijklmnop"))?.refusal).toMatchObject({
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      field: "diagnostic-payload",
    });
    // A UTF-8 sequence split across chunks decodes as one stream.
    const split = httpEntrySecretScanner();
    const euro = bytes("\u20ac sk-");
    expect(split.head([], euro.subarray(0, 1))).toBeUndefined();
    expect(split.chunk(euro.subarray(1))).toBeUndefined();
    expect(split.chunk(bytes("abcdefghijk"))?.refusal.code).toBe(
      "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
    );
    // The overlap is the previous chunk only: a match spread over three chunks is missed (recorded).
    const far = httpEntrySecretScanner();
    expect(far.head([], bytes("sk-"))).toBeUndefined();
    expect(far.chunk(bytes("abcd"))).toBeUndefined();
    expect(far.chunk(bytes("efghijklmnop"))).toBeUndefined();
  });
});
