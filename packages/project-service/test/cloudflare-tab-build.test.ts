// The Cloudflare tab build's pure parts: the page routes it serves (route groups and nested
// layouts as `filesystem-routing` nests them) and the Worker configuration it reads from
// `wrangler.jsonc`, refusing a migration step the deploy does not send; and the TypeScript strip
// before Babel, which must keep every "use server" directive.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";

import { build } from "esbuild";
import { describe, expect, it, vi } from "vitest";

import { memoryFileStore } from "@karst/dependencies/files";
import { parseLockfile } from "@karst/dependencies/lockfile";

import { relativeAssetUrlsPlugin } from "../src/cloudflare/build/asset-urls.js";
import { buildCloudflareWorker, stripTypes } from "../src/cloudflare/build/build.js";
import { graphPlugin, type RefusalSink } from "../src/cloudflare/build/bundle.js";
import {
  catalogImports,
  catalogMap,
  rewriteCatalogImports,
} from "../src/cloudflare/build/catalog-imports.js";
import { buildInGuest, checkCompilerVersions } from "../src/cloudflare/build/guest.js";
import { buildCloudflareWorkerOffThread } from "../src/cloudflare/build/launch.js";
import { projectPackages, registryPackages } from "../src/cloudflare/build/native.js";
import { treeModule } from "../src/cloudflare/build/tree-plugins.js";

import {
  fileRoutesModuleCode,
  pageRoutesOf,
  pickModuleCode,
  type ModuleExport,
} from "../src/cloudflare/build/file-routes.js";
import {
  serverFunctionsPlugin,
  type ServerFunctionRecord,
} from "../src/cloudflare/build/server-functions.js";
import { cssUrlPath, replaceCssUrls } from "../src/cloudflare/build/css.js";
import { buildDefines } from "../src/cloudflare/build/env.js";
import type { DeployBuildFactsV1 } from "../src/cloudflare/build/facts.js";
import { readWorkerConfig } from "../src/cloudflare/build/wrangler-config.js";
import { clientRuntimeCode } from "../src/cloudflare/build/start-modules.js";

const page: ModuleExport[] = [{ name: "default", local: false }];

describe("tab build page routes", () => {
  // The gate's page rows (`acceptedFileRoutePagesV1`), as the deploy facts carry them.
  const row = (file: string, manifestPath: string, id: string, parent: string | null) => ({
    file,
    manifestPath,
    id,
    path: id.replace(/\([^)/]+\)/gu, "").replace(/\/+/gu, "/"),
    parent,
    config: file === "src/routes/users/[id].tsx",
  });
  const pages = [
    row("src/routes/index.tsx", "/", "/", null),
    row("src/routes/(app).tsx", "/(app)", "/(app)", null),
    row("src/routes/(app)/dashboard.tsx", "/(app)/dashboard", "/dashboard", "src/routes/(app).tsx"),
    row(
      "src/routes/(app)/settings/[tab].tsx",
      "/(app)/settings/:tab",
      "/settings/:tab",
      "src/routes/(app).tsx",
    ),
    row("src/routes/users.tsx", "/users", "/users", null),
    row("src/routes/users/[id].tsx", "/users/:id", "/:id", "src/routes/users.tsx"),
  ];
  const exportsOf = (file: string): ModuleExport[] =>
    file === "src/routes/users/[id].tsx"
      ? [
          ...page,
          { name: "route", local: true },
          { name: "GET", local: true },
          { name: "helper", local: true },
        ]
      : page;
  const routes = pageRoutesOf(pages, exportsOf);

  it("gives each page the export's pick list", () => {
    // A handler export is the middleware's; the page module's other local exports stay picked.
    expect(routes.at(-1)!.pick).toEqual(["$css", "default", "helper", "route"]);
    expect(routes[0]!.pick).toEqual(["$css", "default"]);
  });

  it("nests the pages by their parents, with group-free paths, and keeps the manifest paths", async () => {
    const code = fileRoutesModuleCode(routes);
    const namespaces = Object.fromEntries(
      routes.map((_, index) => [`routeModule${index}`, { default: index }]),
    );
    const body = code
      .replace(/^import \* as (routeModule\d+) from .*$/gmu, "")
      .replace(/export default routes;/u, "")
      .replace(/export const pageRoutes =/u, "return [routes,")
      .replace(/;\n$/u, "];");
    const [flat, pageRoutes] = new Function(...Object.keys(namespaces), body)(
      ...Object.values(namespaces),
    ) as [
      { path: string }[],
      {
        id: string;
        path: string;
        children?: { id: string; path: string; children?: unknown[] }[];
      }[],
    ];
    expect(flat.map((route) => route.path)).toEqual(pages.map((page) => page.manifestPath));
    const shape = (nodes: typeof pageRoutes): unknown =>
      nodes.map((node) => [
        node.id,
        node.path,
        ...(node.children ? [shape(node.children as typeof pageRoutes)] : []),
      ]);
    expect(shape(pageRoutes)).toEqual([
      ["/", "/"],
      [
        "/(app)",
        "/",
        [
          ["/dashboard", "/dashboard"],
          ["/settings/:tab", "/settings/:tab"],
        ],
      ],
      ["/users", "/users", [["/:id", "/:id"]]],
    ]);
  });

  it("loads a page's picked exports through one module that re-exports them", () => {
    expect(
      pickModuleCode(
        "karst-pick:src/routes/users/[id].tsx|$css,default,helper,route",
        (file) => `/app/${file}`,
      ),
    ).toBe(
      'export { default, helper, route } from "/app/src/routes/users/[id].tsx";\nexport const $css = undefined;\n',
    );
  });
});

describe("tab build Worker configuration", () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const exported = `{
  // The Worker.
  "name": "cloudflare-d1",
  "main": "./karst/worker.ts",
  "compatibility_date": "2026-11-01",
  "compatibility_flags": ["nodejs_compat"], /* Node APIs */
  "d1_databases": [{ "binding": "DB", "database_name": "cloudflare-d1" }],
  "durable_objects": { "bindings": [{ "name": "DATA", "class_name": "KarstData" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["KarstData"] },],
}`;

  it("reads the export's wrangler.jsonc, comments and trailing commas included", () => {
    const worker = readWorkerConfig(encode(exported));
    expect(worker).toEqual({
      name: "cloudflare-d1",
      compatibilityDate: "2026-11-01",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: [{ binding: "DB", databaseName: "cloudflare-d1" }],
      durableObjects: [{ name: "DATA", className: "KarstData" }],
      migrations: [{ tag: "v1", newSqliteClasses: ["KarstData"] }],
    });
    // A comment marker inside a string is text.
    expect(
      readWorkerConfig(encode(exported.replace('cloudflare-d1",\n  "main', 'a//b",\n  "main')))
        .name,
    ).toBe("a//b");
  });

  it("refuses a migration step other than new_sqlite_classes, naming the file and the step", () => {
    const renamed = exported.replace(
      '"new_sqlite_classes"',
      '"renamed_classes": [{ "from": "A", "to": "B" }], "new_sqlite_classes"',
    );
    expect(() => readWorkerConfig(encode(renamed))).toThrow(
      expect.objectContaining({
        code: "KST_CLOUDFLARE_BUILD_UNSUPPORTED",
        repair: {
          id: "rewrite-for-cloudflare-build",
          params: { file: "wrangler.jsonc", form: "migration step renamed_classes" },
        },
      }),
    );
  });
});

describe("tab build Karst-generated inputs", () => {
  // The exporter writes these; one missing or failing is Karst's fault, not the project's.
  const fault = expect.objectContaining({
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    repair: { id: "report-system-fault", params: { reason: "cloudflare-build" } },
  });
  const facts: DeployBuildFactsV1 = {
    ssr: false,
    pages: undefined,
    serverModules: [],
    publicEnvironment: {},
    styleAssets: {},
  };
  const encode = (text: string) => new TextEncoder().encode(text);
  const wrangler = `{ "name": "app", "main": "./karst/worker.ts", "compatibility_date": "2026-11-01" }`;
  const built = (tree: Record<string, string>) =>
    buildCloudflareWorker({
      tree: new Map(Object.entries(tree).map(([path, text]) => [path, encode(text)])),
      files: memoryFileStore({}),
      root: "/build",
      tools: { build } as never,
      facts,
    });

  it("is a system fault when wrangler.jsonc, a start module or the lockfile is missing, or the Worker configuration is invalid", async () => {
    await expect(built({})).rejects.toEqual(fault);
    await expect(built({ "wrangler.jsonc": wrangler })).rejects.toEqual(fault);
    expect(() => readWorkerConfig(encode("{ name: 1 }"))).toThrow(fault);
    await expect(buildInGuest({} as never, "/project", new Map(), facts)).rejects.toEqual(fault);
  });

  it("is a system fault when a generated Vite plugin module fails to load", async () => {
    await expect(
      treeModule({ build } as never, 'throw new Error("boom");', "karst/commit-modes.ts"),
    ).rejects.toEqual(fault);
  });
});

// The export's client server-functions module (`clientRuntimeCode`), loaded over a stub of
// `@solidjs/web/server-functions` that records each configuration it receives.
describe("tab build server-function client", () => {
  type Send = (url: string, init: RequestInit) => Promise<Response>;
  type Config = {
    readonly fetch?: Send;
    readonly prepareRequest?: (init: RequestInit, context: unknown) => RequestInit;
  };
  let loads = 0;
  async function loaded(): Promise<{
    readonly configured: Config[];
    readonly configure: (config?: Config) => void;
  }> {
    const dir = await mkdtemp(join(tmpdir(), "karst-client-runtime-"));
    const stub = join(dir, "stub.mjs");
    await writeFile(
      stub,
      "export const configured = [];\nexport function configureServerFunctionsClient(config) { configured.push(config); }\n",
    );
    const module = join(dir, `client-${loads++}.mjs`);
    await writeFile(module, clientRuntimeCode(stub, "build-1"));
    try {
      const loaded = (await import(module)) as {
        configured: Config[];
        configureServerFunctionsClient: (config?: Config) => void;
      };
      return { configured: loaded.configured, configure: loaded.configureServerFunctionsClient };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const answer = () => new Response("{}", { status: 200 });
  /** The coded failure a call that got no answer rejects with, holding the try's own failure. */
  const noAnswer = (cause: (value: unknown) => boolean) => (settled: unknown) => {
    expect(settled).toBeInstanceOf(Error);
    expect(settled).toMatchObject({
      code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
      fault: "system",
    });
    expect(cause((settled as Error).cause)).toBe(true);
  };
  const isTypeError = (value: unknown) => value instanceof TypeError;
  const lostNetwork = () => Promise.reject(new TypeError("Failed to fetch"));
  const stalled = (init: RequestInit) =>
    new Promise<Response>((_resolve, reject) =>
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
    );
  /** Where the stubbed carriers send: the last call's `sending` carrier. */
  let route: Send = () => Promise.reject(new Error("no call is being sent"));
  const routed: Send = (url, init) => route(url, init);
  /** Sends one call through `send` and records each try's time and init. */
  function sending(
    send: Send,
    answers: Array<(init: RequestInit) => Promise<Response>>,
    method: "GET" | "POST",
    signal = new AbortController().signal,
    extra: object = {},
  ) {
    const calls: Array<{ readonly at: number; readonly init: RequestInit }> = [];
    const start = Date.now();
    const carrier = async (_url: string, init: RequestInit) => {
      calls.push({ at: Date.now() - start, init });
      return answers[Math.min(calls.length, answers.length) - 1]!(init);
    };
    route = carrier;
    let settled: unknown;
    const sent = send("/_server/data/q", { method, headers: {}, signal, ...extra });
    void sent.then(
      (value) => (settled = value),
      (error: unknown) => (settled = error),
    );
    return { calls, sent, settled: () => settled };
  }

  it("sends a read that got no answer again after 0.5 s, 1.5 s and 3 s, through the global fetch", async () => {
    const { configured } = await loaded();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      vi.stubGlobal("fetch", routed);
      const read = sending(
        configured[0]!.fetch!,
        [lostNetwork, lostNetwork, async () => answer()],
        "GET",
      );
      await vi.advanceTimersByTimeAsync(5_000);
      expect(read.calls.map((call) => call.at)).toEqual([0, 500, 2_000]);
      expect(read.settled()).toBeInstanceOf(Response);
      const failing = sending(configured[0]!.fetch!, [lostNetwork], "GET");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(failing.calls.map((call) => call.at)).toEqual([0, 500, 2_000, 5_000]);
      noAnswer(isTypeError)(failing.settled());
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("aborts a read unanswered for 15 s and sends it again, and stops when the caller aborts", async () => {
    const { configured } = await loaded();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      vi.stubGlobal("fetch", routed);
      const read = sending(configured[0]!.fetch!, [stalled, async () => answer()], "GET");
      await vi.advanceTimersByTimeAsync(15_000);
      expect(read.calls[0]!.init.signal!.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(500);
      expect(read.calls.map((call) => call.at)).toEqual([0, 15_500]);
      expect(read.settled()).toBeInstanceOf(Response);

      const caller = new AbortController();
      const aborted = sending(configured[0]!.fetch!, [lostNetwork], "GET", caller.signal);
      await vi.advanceTimersByTimeAsync(100);
      caller.abort();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(aborted.calls).toHaveLength(1);
      expect(aborted.settled()).toBe(caller.signal.reason);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("fails with no answer after the last try times out, and with the caller's reason when it aborts", async () => {
    const { configured } = await loaded();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      vi.stubGlobal("fetch", routed);
      const read = sending(configured[0]!.fetch!, [stalled], "GET");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(read.calls).toHaveLength(4);
      noAnswer((cause) => (cause as Error).name === "TimeoutError")(read.settled());

      const caller = new AbortController();
      const aborted = sending(configured[0]!.fetch!, [stalled], "GET", caller.signal);
      await vi.advanceTimersByTimeAsync(100);
      caller.abort();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(aborted.calls).toHaveLength(1);
      expect(aborted.settled()).toBe(caller.signal.reason);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  // Solid closes a live wire or a streamed result only by aborting the call's signal, which must
  // still reach the body after the headers answered.
  it("keeps an answered read's body following the caller's abort", async () => {
    const { configured } = await loaded();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      vi.stubGlobal("fetch", routed);
      const caller = new AbortController();
      const read = sending(
        configured[0]!.fetch!,
        [lostNetwork, async () => answer()],
        "GET",
        caller.signal,
      );
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read.settled()).toBeInstanceOf(Response);
      caller.abort();
      expect(read.calls[1]!.init.signal!.aborted).toBe(true);
      expect(read.calls[1]!.init.signal!.reason).toBe(caller.signal.reason);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("does not send again when the caller aborted during a try that then failed", async () => {
    const { configured } = await loaded();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      vi.stubGlobal("fetch", routed);
      const caller = new AbortController();
      const read = sending(
        configured[0]!.fetch!,
        [
          () =>
            new Promise<Response>((_resolve, reject) =>
              setTimeout(() => reject(new TypeError("Failed to fetch")), 100),
            ),
        ],
        "GET",
        caller.signal,
      );
      await vi.advanceTimersByTimeAsync(50);
      caller.abort();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read.calls).toHaveLength(1);
      expect(read.settled()).toBe(caller.signal.reason);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("retries without AbortSignal.any, and a read POST is a read", async () => {
    const { configured } = await loaded();
    const any = AbortSignal.any;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      // @ts-expect-error simulating an older browser
      delete AbortSignal.any;
      vi.stubGlobal("fetch", routed);
      const read = sending(configured[0]!.fetch!, [lostNetwork, async () => answer()], "GET");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read.calls.map((call) => call.at)).toEqual([0, 500]);
      expect(read.settled()).toBeInstanceOf(Response);
      const post = sending(
        configured[0]!.fetch!,
        [stalled, async () => answer()],
        "POST",
        undefined,
        { read: true },
      );
      await vi.advanceTimersByTimeAsync(16_000);
      expect(post.calls.map((call) => call.at)).toEqual([0, 15_500]);
      expect(post.settled()).toBeInstanceOf(Response);
    } finally {
      AbortSignal.any = any;
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("sends once a read that got a response or failed otherwise, and a write, which gets no deadline", async () => {
    const { configured } = await loaded();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      vi.stubGlobal("fetch", routed);
      const failed = new Response("", { status: 503 });
      let read = sending(configured[0]!.fetch!, [async () => failed], "GET");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read.calls).toHaveLength(1);
      expect(read.settled()).toBe(failed);
      const app = new Error("app");
      read = sending(configured[0]!.fetch!, [() => Promise.reject(app)], "GET");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read.calls).toHaveLength(1);
      expect(read.settled()).toBe(app);
      // A write whose request failed may have run: it is sent once and has no answer.
      read = sending(configured[0]!.fetch!, [lostNetwork], "POST");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read.calls).toHaveLength(1);
      noAnswer(isTypeError)(read.settled());
      // A write the caller aborted fails with the abort.
      const caller = new AbortController();
      read = sending(configured[0]!.fetch!, [stalled], "POST", caller.signal);
      caller.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(read.settled()).toBe(caller.signal.reason);
      read = sending(configured[0]!.fetch!, [stalled], "POST");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(read.calls).toHaveLength(1);
      expect(read.calls[0]!.init.signal!.aborted).toBe(false);
      expect(read.settled()).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("retries reads through an app's own fetch, and keeps the build stamp on writes", async () => {
    const { configured, configure } = await loaded();
    const stamp = (method: string, config: Config) =>
      new Headers(config.prepareRequest!({ method, headers: {} }, {}).headers).get(
        "X-Server-Function-Build",
      );
    expect(stamp("POST", configured[0]!)).toBe("build-1");
    expect(stamp("GET", configured[0]!)).toBeNull();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const own = vi.fn<Send>(routed);
      configure({
        fetch: own,
        prepareRequest: (init) => init,
      });
      const app = configured.at(-1)!;
      expect(stamp("POST", app)).toBe("build-1");
      const read = sending(app.fetch!, [lostNetwork, async () => answer()], "GET");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(own).toHaveBeenCalledTimes(2);
      expect(read.settled()).toBeInstanceOf(Response);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("tab build TypeScript strip", () => {
  const compilers = createRequire(new URL("../../client-compiler/package.json", import.meta.url));
  const babel = compilers("@babel/core") as {
    transformAsync(code: string, options: object): Promise<{ code: string }>;
  };
  const modules: Record<string, string> = {
    "src/actions.ts": `"use server";
import type { Row } from "./types";
import { create } from "karst/db";

export async function save(row: Row): Promise<string> {
  await create({ collection: "row", data: row });
  return row.title as string;
}
export const remove = async (id: number): Promise<void> => {};
export const LIMIT: number = 10;
`,
    "src/routes/index.tsx": `import { create } from "karst/db";
import type { JSX } from "solid-js";

async function addTitle(title: string): Promise<string> {
  "use server";
  await create({ collection: "row", data: { title } });
  return title;
}
export default function Home(): JSX.Element {
  return <button onClick={async () => { "use server"; await create({ collection: "row", data: { title: "inline" } }); }}>{addTitle.name}</button>;
}
`,
  };

  it("keeps module-level, function-level and inline-arrow directives for the server-function pass", async () => {
    const found: ServerFunctionRecord[] = [];
    for (const [path, source] of Object.entries(modules)) {
      const code = await stripTypes({ build }, source, `/build/${path}`);
      expect(code).not.toMatch(/import type|: Promise|: Row|: JSX/u);
      expect(code.match(/"use server"/gu)?.length, path).toBe(path.endsWith(".ts") ? 1 : 2);
      if (path.endsWith(".tsx"))
        expect(code).toMatch(/<button onClick=\{async \(\) => \{\s*"use server";/u);
      const server = await babel.transformAsync(code, {
        filename: `/build/${path}`,
        babelrc: false,
        configFile: false,
        parserOpts: { plugins: ["jsx"] },
        plugins: [
          serverFunctionsPlugin(
            "server",
            path,
            "h",
            (detail) => new Error(detail),
            (records) => found.push(...records),
          ),
        ],
      });
      expect(server.code).not.toMatch(/"use server"/u);
      if (path.endsWith(".ts")) {
        // The client keeps the two references and their export, nothing of the server code.
        const client = await babel.transformAsync(code, {
          filename: `/build/${path}`,
          babelrc: false,
          configFile: false,
          plugins: [
            serverFunctionsPlugin(
              "client",
              path,
              "h",
              (detail) => new Error(detail),
              () => {},
            ),
          ],
        });
        expect(client.code).not.toMatch(/karst\/db|LIMIT|create\(/u);
        expect(client.code).toMatch(/const save = _createServerReference\("save-h"\)/u);
        expect(client.code).toMatch(/const remove = _createServerReference\("remove-h"\)/u);
        expect(client.code).toMatch(/export \{\s*(?:remove, save|save, remove)\s*\}/u);
      }
    }
    expect(found.map((record) => record.name).sort()).toEqual([
      "Home.anonymous",
      "addTitle",
      "remove",
      "save",
    ]);
  });
});

describe("tab build resolution", () => {
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const lockOf = (packages: Record<string, { version: string }>) =>
    parseLockfile({
      "package-lock.json": encode({
        name: "app",
        lockfileVersion: 3,
        packages: {
          "": {
            name: "app",
            dependencies: Object.fromEntries(
              Object.entries(packages).map(([name, row]) => [name, row.version]),
            ),
          },
          ...Object.fromEntries(
            Object.entries(packages).map(([name, row]) => [
              `node_modules/${name}`,
              {
                version: row.version,
                resolved: `https://registry.npmjs.org/${name}/-/x.tgz`,
                integrity: "sha512-x",
              },
            ]),
          ),
        },
      }),
    })!;

  it("refuses a compiler the lockfile pins at another version than the image runs", async () => {
    const image = await mkdtemp(join(tmpdir(), "karst-tab-compilers-"));
    try {
      for (const [path, version] of [
        ["starter/node_modules/@babel/core/package.json", "7.29.7"],
        ["starter/node_modules/@solidjs/babel-plugin/package.json", "2.0.0"],
        ["node_modules/lightningcss-wasm/package.json", "1.32.0"],
      ] as const) {
        await mkdir(dirname(join(image, path)), { recursive: true });
        await writeFile(join(image, path), JSON.stringify({ version }));
      }
      expect(() =>
        checkCompilerVersions(
          lockOf({ "@babel/core": { version: "7.29.7" }, tailwindcss: { version: "4.2.0" } }),
          image,
        ),
      ).not.toThrow();
      expect(() =>
        checkCompilerVersions(lockOf({ lightningcss: { version: "1.33.0" } }), image),
      ).toThrow(
        expect.objectContaining({
          code: "KST_CLOUDFLARE_BUILD_PACKAGE_UNAVAILABLE",
          message:
            "The Cloudflare build needs lightningcss@1.33.0, which it could not find. Export the project with a SQLite database and build and deploy it with Node, as the Cloudflare section of its README says.",
          repair: {
            id: "deploy-with-node",
            params: { package: "lightningcss", version: "1.33.0" },
          },
        }),
      );
    } finally {
      await rm(image, { recursive: true, force: true });
    }
  });

  it("resolves a relative import in Vite's extension order and loads each virtual module once, when bundled", async () => {
    const files = memoryFileStore({
      "/build/src/a.ts": 'export const which = "ts";',
      "/build/src/a.tsx": 'export const which = "tsx";',
    });
    const loads: string[] = [];
    const sink: RefusalSink = {};
    const result = await build({
      entryPoints: ["virtual:entry"],
      bundle: true,
      write: false,
      format: "esm",
      logLevel: "silent",
      plugins: [
        graphPlugin(
          {
            files,
            root: "/build",
            target: "client",
            aliases: new Map(),
            virtual: (id) =>
              id.startsWith("virtual:")
                ? () => {
                    loads.push(id);
                    return {
                      contents:
                        id === "virtual:entry"
                          ? 'import "virtual:other"; export { which } from "/build/src/a";'
                          : "export {};",
                      loader: "js" as const,
                    };
                  }
                : undefined,
          },
          sink,
        ),
      ],
    });
    expect(result.outputFiles[0]!.text).toContain('"ts"');
    expect(loads.sort()).toEqual(["virtual:entry", "virtual:other"]);
  });
});

describe("tab build catalog imports", () => {
  const barrel = [
    'export { Button } from "./chunks/chunk-button.js";',
    'export { Field as FormischField } from "./chunks/chunk-form.js";',
    'export { Form, FormError as Error } from "./chunks/chunk-form.js";',
    'export { Chart } from "./chunks/chunk-chart.js";',
    'export * from "./chunks/chunk-star.js";',
    'export { Outside } from "solid-js";',
    "export const Local = 1;",
  ].join("\n");
  const BARREL = "/k/dist/catalog/index.js";
  const map = catalogMap(barrel);
  const rewrite = (code: string) => rewriteCatalogImports(code, BARREL, map);

  it("maps each name the barrel re-exports from a relative chunk, by its exported name", () => {
    expect(Object.fromEntries(map)).toEqual({
      Button: { file: "./chunks/chunk-button.js", name: "Button" },
      FormischField: { file: "./chunks/chunk-form.js", name: "Field" },
      Form: { file: "./chunks/chunk-form.js", name: "Form" },
      Error: { file: "./chunks/chunk-form.js", name: "FormError" },
      Chart: { file: "./chunks/chunk-chart.js", name: "Chart" },
    });
  });

  it("imports each named catalog import from the chunks that define it, grouped per chunk", () => {
    expect(rewrite('import { Button } from "karst/catalog";\nButton;')).toBe(
      'import { Button } from "/k/dist/catalog/chunks/chunk-button.js";\nButton;',
    );
    // The barrel's alias and the importer's own `as`.
    expect(
      rewrite("import { FormischField, FormischField as F, Button as B } from 'karst/catalog'"),
    ).toBe(
      'import { Field as FormischField, Field as F } from "/k/dist/catalog/chunks/chunk-form.js"; ' +
        'import { Button as B } from "/k/dist/catalog/chunks/chunk-button.js"',
    );
    expect(rewrite('import { Form, Chart, Error, } from "karst/catalog";')).toBe(
      'import { Form, FormError as Error } from "/k/dist/catalog/chunks/chunk-form.js"; ' +
        'import { Chart } from "/k/dist/catalog/chunks/chunk-chart.js";',
    );
  });

  it("keeps every other form on the barrel", () => {
    for (const code of [
      'import * as catalog from "karst/catalog";',
      'import Default, { Button } from "karst/catalog";',
      'import "karst/catalog";',
      'export { Button } from "karst/catalog";',
      'export * from "karst/catalog";',
      'const lazy = import("karst/catalog");',
      // One unknown name keeps the whole statement.
      'import { Button, Unknown } from "karst/catalog";',
      'import { "Button" as B } from "karst/catalog";',
      'import { Button } from "karst/catalog/extra";',
      'import { Button /* one */ } from "karst/catalog";',
      "const sample = \"import { Button } from 'karst/catalog'\";",
      'const sample = `\nimport { Button } from "karst/catalog";\n`;',
      '// import { Button } from "karst/catalog";',
    ])
      expect(rewrite(code)).toBe(code);
  });

  it("keeps the line of every statement after a multi-line import", () => {
    const code = [
      "import {",
      "  Button,",
      "  Chart,",
      '} from "karst/catalog";',
      "const label = \"import { Form } from 'karst/catalog'\";",
      "export const app = [Button, Chart, label];",
    ].join("\n");
    const lines = rewrite(code).split("\n");
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe(
      'import { Button } from "/k/dist/catalog/chunks/chunk-button.js"; ' +
        'import { Chart } from "/k/dist/catalog/chunks/chunk-chart.js"',
    );
    expect(lines.slice(4)).toEqual(code.split("\n").slice(4));
  });

  const karst = "/store/.pnpm/karst@1.0.0/node_modules/karst";
  /** A fake `karst` package (pnpm-linked) and an app over it, bundled through the rewrite. */
  const bundleCatalog = async (sideEffects: unknown) => {
    const files = memoryFileStore({
      "/build/node_modules/karst": { link: karst },
      [`${karst}/package.json`]: JSON.stringify({
        name: "karst",
        type: "module",
        exports: {
          "./catalog": { import: "./dist/catalog/index.js" },
          "./chat": { import: "./dist/chat/index.js" },
        },
        ...(sideEffects === undefined ? {} : { sideEffects }),
      }),
      [`${karst}/dist/catalog/index.js`]: barrel.split("\n").slice(0, 5).join("\n"),
      [`${karst}/dist/catalog/chunks/chunk-shared.js`]:
        "export const shared = { count: 0 };\nexport const tag = (name) => `<${name}>`;",
      // Reached only through chunk-button.
      [`${karst}/dist/catalog/chunks/chunk-effect.js`]:
        "globalThis.__catalogEffect = (globalThis.__catalogEffect ?? 0) + 1;",
      [`${karst}/dist/catalog/chunks/chunk-button.js`]: [
        'import { shared, tag } from "./chunk-shared.js";',
        'import "./chunk-effect.js";',
        'export const Button = () => { shared.count += 1; return tag("button"); };',
      ].join("\n"),
      [`${karst}/dist/catalog/chunks/chunk-form.js`]: [
        'import { shared } from "./chunk-shared.js";',
        "export const Field = () => shared.count;",
        'export const Form = "form";',
        'export const FormError = "error";',
      ].join("\n"),
      [`${karst}/dist/catalog/chunks/chunk-chart.js`]: 'export const Chart = "chart";',
      [`${karst}/dist/catalog/chunks/chunk-star.js`]: "export const Star = 1;",
      // As `karst/chat` does: a package module importing from its own catalog.
      [`${karst}/dist/chat/index.js`]: [
        'import { Button, FormischField as F } from "karst/catalog";',
        "export const chat = () => [Button(), F()];",
      ].join("\n"),
      "/build/src/app.js": [
        'import { Button, FormischField } from "karst/catalog";',
        'import { chat } from "karst/chat";',
        "export const result = [Button(), FormischField(), ...chat()];",
      ].join("\n"),
    });
    const catalog = catalogImports(files);
    const rewritten: string[] = [];
    const result = await build({
      entryPoints: ["virtual:entry"],
      bundle: true,
      write: false,
      format: "cjs",
      metafile: true,
      absWorkingDir: "/",
      logLevel: "silent",
      plugins: [
        graphPlugin(
          {
            files,
            root: "/build",
            target: "client",
            aliases: new Map(),
            virtual: (id) =>
              id === "virtual:entry"
                ? () => ({
                    contents: 'export { result } from "/build/src/app.js";',
                    loader: "js" as const,
                  })
                : undefined,
            load: async (path, text) => {
              const code = await catalog(text, path);
              if (code === text) return undefined;
              rewritten.push(path);
              return { contents: code, loader: "js" };
            },
          },
          {},
        ),
      ],
    });
    const module = { exports: {} as { result?: unknown } };
    const global = globalThis as { __catalogEffect?: number };
    delete global.__catalogEffect;
    try {
      new Function("module", "exports", result.outputFiles[0]!.text)(module, module.exports);
      return {
        rewritten: rewritten.sort(),
        catalogInputs: Object.keys(result.metafile.inputs)
          .filter((path) => path.includes("/dist/catalog/"))
          .map((path) => path.slice(path.indexOf("/dist/catalog/") + "/dist/catalog/".length))
          .sort(),
        result: module.exports.result,
        effect: global.__catalogEffect,
      };
    } finally {
      delete global.__catalogEffect;
    }
  };

  it("bundles only the imported chunks and what they import, each chunk once, its side effects run", async () => {
    // As the release's `karst` lists its files with side effects: never the barrel.
    const built = await bundleCatalog([
      "./dist/chat/*.js",
      "./dist/catalog/chunks/chunk-effect.js",
    ]);
    expect(built.rewritten).toEqual([`${karst}/dist/chat/index.js`, "/build/src/app.js"].sort());
    expect(built.catalogInputs).toEqual(
      ["chunk-button.js", "chunk-effect.js", "chunk-form.js", "chunk-shared.js"].map(
        (chunk) => `chunks/${chunk}`,
      ),
    );
    // One `shared` instance: the app's and the chat module's buttons count on the same object.
    expect(built.result).toEqual(["<button>", 1, "<button>", 2]);
    expect(built.effect).toBe(1);
  });

  it("keeps the barrel when its package does not declare it free of side effects", async () => {
    // Then the barrel build runs every chunk it names, which the rewrite would leave out.
    for (const sideEffects of [undefined, true, ["./dist/catalog/index.js"]]) {
      const built = await bundleCatalog(sideEffects);
      expect(built.rewritten, JSON.stringify(sideEffects)).toEqual([]);
      expect(built.catalogInputs).toContain("index.js");
      expect(built.catalogInputs).toContain("chunks/chunk-chart.js");
      expect(built.result).toEqual(["<button>", 1, "<button>", 2]);
    }
  });
});

describe("tab build Worker thread", () => {
  const facts: DeployBuildFactsV1 = {
    ssr: true,
    pages: undefined,
    serverModules: [],
    publicEnvironment: {},
    styleAssets: {},
  };
  it("ends a build past its deadline with a system fault, and an uncoded failure as one", async () => {
    await expect(
      buildCloudflareWorkerOffThread(new Map(), { projectRoot: "/nowhere", facts, deadlineMs: 1 }),
    ).rejects.toMatchObject({
      code: "KST_INTERNAL_FAULT",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "cloudflare-build-deadline" } },
    });
    // Outside the browser runtime the Worker builds natively; its refusal crosses coded.
    await expect(
      buildCloudflareWorkerOffThread(new Map(), { projectRoot: "/nowhere", facts }),
    ).rejects.toMatchObject({
      code: "KST_INTERNAL_FAULT",
      repair: { params: { reason: "cloudflare-build" } },
      message: expect.stringContaining("the export holds no lockfile"),
    });
  }, 60_000);
});

describe("tab build stylesheet URLs", () => {
  it("names each relative url's file from the stylesheet's directory, and leaves root, data and external urls", () => {
    const seen: string[] = [];
    const css = replaceCssUrls(
      '@font-face { src: url("./dm.woff2?v=1") format("woff2"), url(/abs.woff2) } .a { background: url(data:image/png;base64,AA) } .b { background: url(https://x.test/a.png) } .c { background: image-set("../a.png" 1x) }',
      (url) => {
        seen.push(url);
        return `/assets/${cssUrlPath("/build/karst/fonts", url).split("/").at(-1)}`;
      },
    );
    // A tab-build caller passes a root URL through unchanged.
    expect(seen).toEqual(["./dm.woff2?v=1", "../a.png"]);
    expect(css).toBe(
      '@font-face { src: url("/assets/dm.woff2") format("woff2"), url(/abs.woff2) } .a { background: url(data:image/png;base64,AA) } .b { background: url(https://x.test/a.png) } .c { background: image-set(url("/assets/a.png") 1x) }',
    );
    expect(cssUrlPath("/build/karst/fonts", "../a.png#x")).toBe("/build/karst/a.png");
  });
});

describe("tab build env", () => {
  it("defines import.meta.env as one sorted object of the preview's public values, and process.env as Vite and the Cloudflare plugin do", () => {
    const env = { PUBLIC_TITLE: "Cloud" };
    const client = buildDefines(env, "client", true);
    // Sorted, as Vite serializes it, so `JSON.stringify(import.meta.env)` reads the same.
    expect(client["import.meta.env"]).toBe(
      JSON.stringify({
        BASE_URL: "/",
        DEV: false,
        MODE: "cloudflare",
        PROD: true,
        PUBLIC_TITLE: "Cloud",
        SSR: false,
      }),
    );
    expect(client["process.env"]).toBe("{}");
    // `nodejs_compat` keeps the Worker's `process.env`, but its `NODE_ENV`.
    expect(buildDefines(env, "server", true)["process.env"]).toBeUndefined();
    expect(buildDefines(env, "server", true)["process.env.NODE_ENV"]).toBe('"production"');
    expect(buildDefines(env, "server", false)["process.env"]).toBe("{}");
  });
});

describe("tab build asset URLs", () => {
  const compilers = createRequire(new URL("../../client-compiler/package.json", import.meta.url));
  const babel = compilers("@babel/core") as {
    transformAsync(code: string, options: object): Promise<{ code: string }>;
  };

  const found = async (jsx: string) => {
    const sites: string[] = [];
    await babel
      .transformAsync(`export const A = () => ${jsx};\n`, {
        babelrc: false,
        configFile: false,
        parserOpts: { plugins: ["jsx"] },
        plugins: [relativeAssetUrlsPlugin((site, url) => sites.push(`${site} ${url}`))],
      })
      .catch(() => undefined);
    return sites;
  };

  it("finds a relative URL in an asset attribute, which Solid's Vite plugin would import", async () => {
    expect(await found(`<img src="./logo.png#top" />`)).toEqual(["<img src> ./logo.png#top"]);
    expect(await found(`<img srcset="/a.png 1x, ../b.png 2x" />`)).toEqual([
      "<img srcset> ../b.png",
    ]);
    expect(await found("<video poster={`../poster.jpg`} />")).toEqual([
      "<video poster> ../poster.jpg",
    ]);
    expect(await found(`<use xlink:href="./sprite.svg#icon" />`)).toEqual([
      "<use xlink:href> ./sprite.svg#icon",
    ]);
  });

  it("finds it before Solid's JSX transform, which runs in the same traversal", async () => {
    const solidJsx = compilers("@solidjs/babel-plugin");
    const sites: string[] = [];
    await babel
      .transformAsync(`export const A = () => <img src="./logo.png" />;\n`, {
        babelrc: false,
        configFile: false,
        parserOpts: { plugins: ["jsx"] },
        plugins: [
          relativeAssetUrlsPlugin((site, url) => sites.push(`${site} ${url}`)),
          [solidJsx, { moduleName: "@solidjs/web", generate: "dom" }],
        ],
      })
      .catch(() => undefined);
    expect(sites).toEqual(["<img src> ./logo.png"]);
  });

  it("leaves root, external and data URLs and other attributes and elements alone", async () => {
    expect(
      await found(
        `<><img src="/public.png" alt="./not.png" /><img src="https://x.test/a.png" /><img src="data:image/png;base64,AA" /><div src="./x.png" /><img src={url} /></>`,
      ),
    ).toEqual([]);
  });
});

describe("tab build side effects", () => {
  /** The bundled client output of a tree whose `/build/src/main.js` the entry imports. */
  const bundled = async (files: Record<string, string>) => {
    const sink: RefusalSink = {};
    const result = await build({
      entryPoints: ["virtual:entry"],
      bundle: true,
      write: false,
      format: "esm",
      logLevel: "silent",
      plugins: [
        graphPlugin(
          {
            files: memoryFileStore(files),
            root: "/build",
            target: "client",
            aliases: new Map(),
            virtual: (id) =>
              id === "virtual:entry"
                ? () => ({ contents: 'import "/build/src/main.js";', loader: "js" as const })
                : undefined,
          },
          sink,
        ),
      ],
    });
    return result.outputFiles[0]!.text;
  };
  const manifest = (name: string, sideEffects?: unknown) =>
    JSON.stringify({
      name,
      version: "1.0.0",
      ...(sideEffects === undefined ? {} : { sideEffects }),
    });

  it("drops an unused module of a package whose sideEffects is false, scoped or not", async () => {
    const js = await bundled({
      "/build/src/main.js":
        'import { unused } from "free"; import { other } from "@s/free"; console.log("tree-main");',
      "/build/node_modules/free/package.json": manifest("free", false),
      "/build/node_modules/free/index.js": 'console.log("free-effect"); export const unused = 1;',
      "/build/node_modules/@s/free/package.json": manifest("@s/free", false),
      "/build/node_modules/@s/free/index.js":
        'console.log("scoped-effect"); export const other = 1;',
    });
    expect(js).toContain("tree-main");
    expect(js).not.toContain("free-effect");
    expect(js).not.toContain("scoped-effect");
  });

  it("keeps the files a sideEffects array lists, at any depth for a pattern without a slash, and drops the rest", async () => {
    const js = await bundled({
      "/build/src/main.js": [
        'import "listed/dist/polyfill.js";',
        'import "listed/dist/effects/deep/run.js";',
        'import "listed/dist/nested/setup.js";',
        'import "listed/dist/q1.js";',
        'import { unused } from "listed/dist/other.js";',
        'import { alsoUnused } from "listed/dist/effects.js";',
      ].join("\n"),
      "/build/node_modules/listed/package.json": manifest("listed", [
        "*.css",
        "setup.js",
        "./dist/polyfill.js",
        "./dist/effects/**",
        "./dist/q?.js",
        7,
      ]),
      "/build/node_modules/listed/dist/polyfill.js": 'console.log("polyfill-effect");',
      "/build/node_modules/listed/dist/effects/deep/run.js": 'console.log("deep-effect");',
      "/build/node_modules/listed/dist/nested/setup.js": 'console.log("setup-effect");',
      "/build/node_modules/listed/dist/q1.js": 'console.log("q-effect");',
      "/build/node_modules/listed/dist/other.js":
        'console.log("other-effect"); export const unused = 1;',
      "/build/node_modules/listed/dist/effects.js":
        'console.log("sibling-effect"); export const alsoUnused = 1;',
    });
    for (const kept of ["polyfill-effect", "deep-effect", "setup-effect", "q-effect"])
      expect(js).toContain(kept);
    expect(js).not.toContain("other-effect");
    // `./dist/effects/**` covers files under the directory, not a sibling file named like it.
    expect(js).not.toContain("sibling-effect");
  });

  it("marks nothing in a package whose sideEffects array holds a brace or a class, which Vite expands", async () => {
    const js = await bundled({
      "/build/src/main.js":
        'import { a } from "braced/dist/a.js"; import { b } from "classed/dist/b.js";',
      "/build/node_modules/braced/package.json": manifest("braced", ["./dist/{a,b}.js"]),
      "/build/node_modules/braced/dist/a.js": 'console.log("braced-effect"); export const a = 1;',
      "/build/node_modules/classed/package.json": manifest("classed", ["./dist/[ab].js"]),
      "/build/node_modules/classed/dist/b.js": 'console.log("classed-effect"); export const b = 1;',
    });
    expect(js).toContain("braced-effect");
    expect(js).toContain("classed-effect");
  });

  it("keeps every module of a package without sideEffects, or with true or a malformed value, and every tree module", async () => {
    const js = await bundled({
      "/build/package.json": manifest("app", false),
      "/build/src/main.js": [
        'import { a } from "plain";',
        'import { b } from "yes";',
        'import { c } from "odd";',
        'import { d } from "./unused.js";',
      ].join("\n"),
      "/build/src/unused.js": 'console.log("tree-effect"); export const d = 1;',
      "/build/node_modules/plain/package.json": manifest("plain"),
      "/build/node_modules/plain/index.js": 'console.log("plain-effect"); export const a = 1;',
      "/build/node_modules/yes/package.json": manifest("yes", true),
      "/build/node_modules/yes/index.js": 'console.log("yes-effect"); export const b = 1;',
      "/build/node_modules/odd/package.json": manifest("odd", "false"),
      "/build/node_modules/odd/index.js": 'console.log("odd-effect"); export const c = 1;',
    });
    for (const kept of ["plain-effect", "yes-effect", "odd-effect", "tree-effect"])
      expect(js).toContain(kept);
  });

  it("never marks a sideEffects-false package's stylesheet", async () => {
    // esbuild 0.28 keeps a marked stylesheet's import, so the resolve result itself is the check.
    let resolve: ((args: object) => Promise<unknown>) | undefined;
    const plugin = graphPlugin(
      {
        files: memoryFileStore({
          "/build/src/main.js": "",
          "/build/node_modules/free/package.json": manifest("free", false),
          "/build/node_modules/free/dist/style.css": ".free-style { color: red; }",
          "/build/node_modules/free/dist/index.js": "export {};",
        }),
        root: "/build",
        target: "client",
        aliases: new Map(),
        virtual: () => undefined,
      },
      {},
    );
    await plugin.setup({
      onResolve: (_: unknown, callback: typeof resolve) => (resolve = callback),
      onLoad: () => undefined,
    } as never);
    const resolved = (path: string) =>
      resolve!({
        path,
        importer: "/build/src/main.js",
        resolveDir: "/build/src",
        kind: "import-statement",
      });
    expect(await resolved("free/dist/style.css")).toEqual({
      path: "/build/node_modules/free/dist/style.css",
    });
    expect(await resolved("free/dist/index.js")).toEqual({
      path: "/build/node_modules/free/dist/index.js",
      sideEffects: false,
    });
  });

  it("applies the package's sideEffects to a tree module's import by absolute path", async () => {
    const js = await bundled({
      "/build/src/main.js":
        'import { x } from "/build/node_modules/abs/dist/x.js"; import "/build/node_modules/abs/dist/keep.js";',
      "/build/node_modules/abs/package.json": manifest("abs", ["./dist/keep.js"]),
      "/build/node_modules/abs/dist/x.js": 'console.log("abs-effect"); export const x = 1;',
      "/build/node_modules/abs/dist/keep.js": 'console.log("abs-kept");',
    });
    expect(js).not.toContain("abs-effect");
    expect(js).toContain("abs-kept");
  });
});

describe("native build packages", () => {
  const locked = (name: string, version: string, key: string, integrity: string | null = null) =>
    ({ key, name, version, integrity, resolved: null, dependencies: {} }) as never;
  const manifest = (name: string, version: string) =>
    new TextEncoder().encode(JSON.stringify({ name, version }));

  it("finds a pnpm package in the virtual store by exact version, and an npm one at its lock location", async () => {
    const pnpm = memoryFileStore({
      "/p/node_modules/.pnpm/@solidjs+signals@2.0.4/node_modules/@solidjs/signals/package.json":
        manifest("@solidjs/signals", "2.0.4"),
      "/p/node_modules/.pnpm/vite@8.1.7_esbuild@0.28.1/node_modules/vite/package.json": manifest(
        "vite",
        "8.1.7",
      ),
    });
    const source = projectPackages(pnpm, "/p", "pnpm");
    expect((await source(locked("@solidjs/signals", "2.0.4", "")))?.dir).toBe(
      "/p/node_modules/.pnpm/@solidjs+signals@2.0.4/node_modules/@solidjs/signals",
    );
    expect((await source(locked("vite", "8.1.7", "")))?.dir).toBe(
      "/p/node_modules/.pnpm/vite@8.1.7_esbuild@0.28.1/node_modules/vite",
    );
    expect(await source(locked("vite", "8.1.70", ""))).toBeUndefined();
    expect(await source(locked("radix3", "1.1.2", ""))).toBeUndefined();

    const nested = "node_modules/a/node_modules/b";
    const npm = memoryFileStore({ [`/p/${nested}/package.json`]: manifest("b", "1.0.0") });
    const npmSource = projectPackages(npm, "/p", "npm");
    expect((await npmSource(locked("b", "1.0.0", nested)))?.dir).toBe(`/p/${nested}`);
    expect(await npmSource(locked("b", "2.0.0", nested))).toBeUndefined();
  });

  it("says why the registry holds no package: no answer, a status, a broken body, or other bytes", async () => {
    const wrong = `sha512-${Buffer.alloc(64).toString("base64")}`;
    const x = locked("@scope/x", "1.0.0", "", wrong);
    const refused = (answer: () => Promise<Response>) =>
      registryPackages(answer as typeof fetch)(x).then(
        () => undefined,
        (error: unknown) => error,
      );
    const coded = (message: RegExp) => ({
      code: "KST_CLOUDFLARE_BUILD_PACKAGE_UNAVAILABLE",
      message: expect.stringMatching(message),
      repair: { params: { package: "@scope/x", version: "1.0.0" } },
    });
    expect(await refused(() => Promise.reject(new TypeError("fetch failed")))).toMatchObject(
      coded(/registry\.npmjs\.org did not send; deploy again/u),
    );
    expect(await refused(() => Promise.resolve(new Response("", { status: 503 })))).toMatchObject(
      coded(/refused with HTTP 503/u),
    );
    const broken = new ReadableStream({ start: (stream) => stream.error(new Error("reset")) });
    expect(await refused(() => Promise.resolve(new Response(broken)))).toMatchObject(
      coded(/did not send/u),
    );
    expect(await refused(() => Promise.resolve(new Response("other bytes")))).toMatchObject(
      coded(/fail the lockfile's integrity/u),
    );
    // A symbolic link, which Karst's installer refuses: one ustar header, then the end blocks.
    const header = Buffer.alloc(512);
    header.write("package/link", 0);
    header.write("0000777\0", 100);
    header.write("00000000000\0", 124);
    header.write("        ", 148);
    header.write("2", 156);
    header.write("target", 157);
    header.write("ustar\u000000", 257);
    const sum = header.reduce((total, byte) => total + byte, 0);
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    const linked = gzipSync(Buffer.concat([header, Buffer.alloc(1024)]));
    const held = `sha512-${createHash("sha512").update(linked).digest("base64")}`;
    const link = registryPackages((() =>
      Promise.resolve(new Response(new Uint8Array(linked)))) as typeof fetch);
    await expect(link(locked("@scope/x", "1.0.0", "", held))).rejects.toMatchObject(
      coded(/cannot unpack \(KST_/u),
    );
    const asked: string[] = [];
    const none = registryPackages(((url: string) => {
      asked.push(url);
      return Promise.resolve(new Response(""));
    }) as typeof fetch);
    expect(await none(locked("y", "1.0.0", ""))).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it("names a missing compiler package by its own code across the Worker", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-native-build-"));
    try {
      await writeFile(join(root, "package.json"), "{}");
      const lock = new TextEncoder().encode(
        JSON.stringify({ name: "app", lockfileVersion: 3, packages: { "": { name: "app" } } }),
      );
      await expect(
        buildCloudflareWorkerOffThread(new Map([["package-lock.json", lock]]), {
          projectRoot: root,
          facts: {
            ssr: false,
            pages: [],
            serverModules: [],
            publicEnvironment: {},
            styleAssets: {},
          } as never,
        }),
      ).rejects.toMatchObject({ code: "KST_INSTALLED_PACKAGE_MISSING" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
