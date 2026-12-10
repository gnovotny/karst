import { normalizeProjectModules } from "@karst/nf-transform";
import { describe, expect, test } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { hashCanonicalId } from "@karst/crypto";
import {
  clientModuleUrl,
  ecosystemLibraryIdsFromBytes,
  libraryLinkRootUrls,
  nativeServerIdentitiesV1,
} from "@karst/atlas";
import { NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT } from "../../client-runtime/src/image-shared/native-single-flight-publication";
import { clientInputForRevision } from "../src/compile/client-input";
import { emitRevision, emitRevisionUnlinked } from "../src/compile/emit-revision";
import type { EmitRevisionOutput, EmittedModule } from "../src/compile/contracts";
import { clientCompiledOwnerCompileUnitV1 } from "../src/compile/emit-revision-core";
import {
  ClientAnalysisRestoreRejectedError,
  releaseRestoredClientClosureFactsV1,
  restoreClientCompileJobsV1,
} from "../src/compile/compile-job-restore";
import {
  inProcessClientTransformPort,
  installClientTransformPort,
} from "../src/compile/client-transform-port";
import { resetChunkScanCachesForTests } from "../src/compile/import-merge";
import {
  attachNativeUiServerUnitsV1,
  composeNativeUiEmissionV1,
  nativeUiServerCompileUnitV1,
  nativeUiServerEmissionV1,
  nativeUiServerLinkScanUnitV1,
  nativeUiIslandLinkScanUnitV1,
  startNativeUiServerLinkV1,
} from "../src/compile/ui-server-revision";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "./frozen-client-library-fixture";
import { solidForkEsbuild } from "./solid-fork-esbuild";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { normalizeOptionsForDerive } from "../../authoring/src/project-derive";
import { compileUiProject, uiEcosystemBuilder, type UiSource } from "./ui-render-fixture";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

describe("SSR through the existing declaration compiler", () => {
  test("retains real component site tokens and native state in the server projection", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal } from "solid-js";
       export async function loadPrimitive() { return import("solid-js"); }
       export async function loadBrowser() { return import("/browser-only"); }
       export async function loadProject() { return import("./lazy"); }
       export function Summary() { return <p>Summary</p>; }
       export function Editor() { const [draft, setDraft] = createSignal("draft");
         return <button onClick={() => setDraft("changed")}>{draft()}</button>; }
       export default function App() { return <main><Summary /><Editor /></main>; }`,
        },
        {
          path: "app/lazy.tsx",
          source: "export function LazyPage() { return <aside>lazy</aside>; }",
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
    );
    const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "s2",
      walEpoch: "e",
      seq: 0,
      projectId: `npr2_b3:${"a".repeat(32)}`,
    });
    const browserBytes = new TextEncoder().encode("export const browserValue = 1;\n");
    const browserHash = hashCanonicalId("b3:", browserBytes);
    const revision = {
      ...clientInputForRevision({
        routing: undefined,
        project,
        authoredSiteRoster: roster,
        projectId: "s2",
      }),
      authenticatedModules: new Map([
        [
          "/browser-only",
          {
            bytes: browserBytes,
            hash: browserHash,
            url: clientModuleUrl(browserHash),
            map: new Uint8Array(),
          },
        ],
      ]),
    };
    const library = await frozenClientLibraryFixture();
    const ecosystemBuilder = Object.assign(
      async () => {
        throw new Error("fixture has no ecosystem import");
      },
      { library },
    );
    const browser = await emitRevision(revision, ecosystemBuilder);
    await attachNativeUiServerUnitsV1({ revision, owners: browser.linkOwners, ecosystemBuilder });
    const { server: emission } = await composeNativeUiEmissionV1({
      owners: browser.linkOwners,
      entry: revision.entry,
      entryCarrier: revision.entryCarrier ?? revision.entry,
      sourceRoster: roster,
      browser,
      runtimeSpecifier: "./ui-runtime.js",
    });
    const entryCode = new TextDecoder().decode(emission.module.bytes);
    const code = [...emission.ownerModules.values()]
      .map((module) => new TextDecoder().decode(module.bytes))
      .join("\n");
    expect(code).toContain("ssr");
    expect(code).not.toContain("getNextElement");
    expect(code).not.toContain(library.url);
    expect(emission.chunks.flatMap((chunk) => chunk.authoredSiteBindings)).toHaveLength(2);
    expect(emission.chunks.flatMap((chunk) => chunk.signalFacts.origins)).toHaveLength(1);
    expect(nativeUiServerEmissionV1(emission)).toBe(emission);
    expect(() => nativeUiServerEmissionV1({ ...emission })).toThrow(/provenance/);
    const bytes = emission.module.bytes;
    bytes.fill(0);
    expect(new TextDecoder().decode(emission.module.bytes)).toBe(entryCode);
    const projectModule = await import(
      `data:text/javascript;base64,${Buffer.from(emission.projectModule.bytes).toString("base64")}`
    );
    const register = (installation: string) => {
      const namespaces = new Map<string, () => { LazyPage: unknown }>();
      projectModule.default({
        _$namespace: (id: string, factory: () => { LazyPage: unknown }) =>
          namespaces.set(id, factory),
        _$ref: (slot: string) => ({ installation, slot }),
      });
      return [...namespaces.values()][0]!().LazyPage;
    };
    expect(register("first")).toEqual({ installation: "first", slot: "app/lazy.tsx#LazyPage" });
    expect(register("second")).toEqual({ installation: "second", slot: "app/lazy.tsx#LazyPage" });

    // A bounded native-renderer probe of the actual declaration compiler output.
    // Product request setup, plan-bound Frames placement and browser hydration are later consumers.
    const fork = solidForkEsbuild("server");
    const bundle = await build({
      stdin: {
        contents: `import initialize from "emitted-ui";
        import { nativeRouterNotFoundV1 } from "@karst/client-runtime/image-shared";
        import { _$uiRenderContext, _$createGeneratedSolidServerReference } from "./ui-runtime.js";
        import { renderToStream } from "@solidjs/web";
        export async function permissions(tableId) {
          let invoked = false;
          const context = _$uiRenderContext({ _$namespace() {},
            _$bindAdmittedServerOperation: () => () => { invoked = true; } }, request => {
              if (request.authoredSpecifier === "solid-js") return import("solid-js");
              throw { code: "KST_UI_PLAN_INVALID" };
            });
          const failures = [];
          for (const operation of [context._$bindAdmittedServerOperation({ callableKey: "generic" }),
            context._$bindManagedRouterAction({ callableKey: "action" }),
            _$createGeneratedSolidServerReference("native-action", "operation", () => { invoked = true; })]) {
            try { operation(); } catch (error) { failures.push(error); }
          }
          const loaded = await context._$import({ tableId, authoredSpecifier: "solid-js" });
          const reads = _$uiRenderContext({ _$bindUiRenderRead: () => () => "read" });
          let unknown;
          try { await context._$import({ tableId, authoredSpecifier: "not-admitted" }); } catch (error) { unknown = error.code; }
          let browserLoad;
          try { await context._$import({ tableId, authoredSpecifier: "/browser-only" }); } catch (error) { browserLoad = error.code; }
          return { invoked, failures, loaded: typeof loaded.createSignal, unknown,
            browserLoad,
            read: reads._$bindAdmittedServerOperation({ callableKey: "read" })() };
        }
        export async function run() {
          const definitions = new Map();
          const ref = id => props => {
            const body = definitions.get(id);
            if (typeof body !== "function") throw new Error("missing compiled definition: " + id);
            return body(props);
          };
          initialize({ _$define: (id, body) => definitions.set(id, body), _$ref: ref,
            _$sites: () => {}, _$at: component => component, _$origin: (_slot, _id, pair) => pair,
            _$namespace: () => {}, _$import: () => { throw new Error("unexpected import"); },
            // Production's wrapper (\`ui-render.ts\`): the server renders no default page, a browser does.
            _$notFound: nativeRouterNotFoundV1,
            // Server observation records nothing here: a pass-through tracking table.
            _$track: () => ({ d: (x) => x, i: () => undefined, r: () => undefined, w: (u) => u, h: (f) => f, e: (f) => f() }), });
          return await renderToStream(() => ref(${JSON.stringify(emission.entry)})({}), { renderId: "s2" });
        }`,
        loader: "js",
        resolveDir: fileURLToPath(new URL("../", import.meta.url)),
      },
      plugins: [
        ...fork.plugins,
        {
          name: "exact-emission",
          setup(builder) {
            builder.onResolve({ filter: /^emitted-ui$/ }, () => ({
              path: "ui.js",
              namespace: "emitted-ui",
            }));
            builder.onResolve({ filter: /^\.\/(ui-runtime|runtime)\.js$/ }, () => ({
              path: "runtime.js",
              namespace: "emitted-ui",
            }));
            builder.onResolve({ filter: /^\.\/[0-9a-f]{32}\.js$/ }, (args) => ({
              path: args.path.slice(2),
              namespace: "emitted-ui",
            }));
            builder.onLoad({ filter: /.*/, namespace: "emitted-ui" }, (args) => ({
              contents:
                args.path === "runtime.js"
                  ? new TextDecoder().decode(emission.runtimeModule.bytes)
                  : args.path === "ui.js"
                    ? entryCode
                    : new TextDecoder().decode(
                        [...emission.ownerModules.values(), emission.projectModule].find(
                          (module) => `${module.hash.slice(3)}.js` === args.path,
                        )!.bytes,
                      ),
              loader: "js",
              resolveDir: fileURLToPath(new URL("../", import.meta.url)),
            }));
          },
        },
      ],
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      conditions: ["node", "import"],
      alias: fork.alias,
      define: fork.define,
      logLevel: "silent",
    });
    const probe: { run(): Promise<string>; permissions(tableId: string): Promise<unknown> } =
      await import(
        `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0]!.contents).toString("base64")}`
      );
    const html = await probe.run();
    expect(html).toContain("Summary");
    expect(html).toContain("<button");
    expect(html).toContain("draft");
    const tableId = code.match(/tableId:\s*["']([^"']+)["']/u)?.[1];
    expect(tableId).toBeDefined();
    expect(await probe.permissions(tableId!)).toMatchObject({
      invoked: false,
      loaded: "function",
      unknown: "KST_UI_PLAN_INVALID",
      browserLoad: "KST_UI_PLAN_INVALID",
      read: "read",
      failures: [
        { code: "KST_SERVER_TRANSPORT_UNAVAILABLE", fault: "system" },
        ...["action", "native-action"].map((referenceId) => ({
          code: "KST_ACTION_DURING_RENDER",
          fault: "user",
          repair: { id: "move-managed-operation-out-of-render", params: { referenceId } },
        })),
      ],
    });
  });
});

describe("a started SSR link", () => {
  const compiled = async (text: string) => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: `export default function App() { return <main>${text}</main>; }`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
    );
    const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "s2",
      walEpoch: "e",
      seq: 0,
      projectId: `npr2_b3:${"a".repeat(32)}`,
    });
    const revision = clientInputForRevision({
      routing: undefined,
      project,
      authoredSiteRoster: roster,
      projectId: "s2",
    });
    const library = await frozenClientLibraryFixture();
    const ecosystemBuilder = Object.assign(
      async () => {
        throw new Error("fixture has no ecosystem import");
      },
      { library },
    );
    const browser = await emitRevision(revision, ecosystemBuilder);
    await attachNativeUiServerUnitsV1({ revision, owners: browser.linkOwners, ecosystemBuilder });
    const compose = (serverLink: ReturnType<typeof startNativeUiServerLinkV1>) =>
      composeNativeUiEmissionV1({
        owners: browser.linkOwners,
        entry: revision.entry,
        entryCarrier: revision.entryCarrier ?? revision.entry,
        sourceRoster: roster,
        browser,
        runtimeSpecifier: "./ui-runtime.js",
        serverLink,
      });
    const start = (change: Partial<Parameters<typeof startNativeUiServerLinkV1>[0]> = {}) =>
      startNativeUiServerLinkV1({
        owners: browser.linkOwners,
        entry: revision.entry,
        runtimeSpecifier: "./ui-runtime.js",
        sourceRosterId: roster.rosterId,
        ...change,
      });
    return { compose, start };
  };

  test("is the composition's server module only for the same owners, runtime and roster", async () => {
    const one = await compiled("one");
    const link = one.start();
    expect((await one.compose(link)).server).toBe(await link);
    expect(
      [...(await link).ownerModules.values()]
        .map((module) => new TextDecoder().decode(module.bytes))
        .join("\n"),
    ).toContain("one");
    const refusal = /SSR link is not the composition of the supplied owners/;
    await expect(
      one.compose(one.start({ runtimeSpecifier: "./other-runtime.js" })),
    ).rejects.toThrow(refusal);
    await expect(one.compose(one.start({ sourceRosterId: "another-roster" }))).rejects.toThrow(
      refusal,
    );
    const two = await compiled("two");
    await expect(one.compose(two.start())).rejects.toThrow(refusal);
  });
});

const RESTART_SOURCES: readonly UiSource[] = [
  {
    path: "app/main.tsx",
    source: `import { Summary } from "./summary";
        export default function App() { return <main><Summary /></main>; }`,
  },
  { path: "app/summary.tsx", source: "export function Summary() { return <p>S</p>; }" },
];

/** Owners compiled cold and again from a restart snapshot; two by default. */
async function restartFixture(sources: readonly UiSource[] = RESTART_SOURCES) {
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive(),
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "s2",
    walEpoch: "e",
    seq: 0,
    projectId: `npr2_b3:${"a".repeat(32)}`,
  });
  const revision = clientInputForRevision({
    routing: undefined,
    project,
    authoredSiteRoster: roster,
    projectId: "s2",
  });
  const library = await frozenClientLibraryFixture();
  const ecosystemBuilder = Object.assign(
    async () => {
      throw new Error("fixture has no ecosystem import");
    },
    { library },
  );
  type Restored = ReturnType<typeof restoreClientCompileJobsV1>;
  const attachUnits = async <Browser extends Pick<EmitRevisionOutput, "linkOwners">>(
    browser: Browser,
    restored?: Restored,
  ) => {
    await attachNativeUiServerUnitsV1({
      revision,
      owners: browser.linkOwners,
      ecosystemBuilder,
      ...(restored === undefined ? {} : { restored }),
    });
    return browser;
  };
  /** Compile both projections, from restored outputs where the snapshot has them. */
  const attach = async (restored?: Restored) =>
    attachUnits(await emitRevision(revision, ecosystemBuilder, undefined, restored), restored);
  /** As `attach`, for an island publication, which links no whole-root or delta modules. */
  const attachIsland = async (restored?: Restored) =>
    attachUnits(
      await emitRevisionUnlinked(revision, ecosystemBuilder, undefined, restored),
      restored,
    );
  /** Link `browser`'s UI projections, the whole root or the selected islands. */
  const project_ = async (
    browser: Omit<EmitRevisionOutput, "cold"> & { readonly cold?: EmittedModule },
    islands?: Readonly<{ client: readonly string[]; server: readonly string[] }>,
  ) =>
    composeNativeUiEmissionV1({
      owners: browser.linkOwners,
      entry: revision.entry,
      entryCarrier: revision.entryCarrier ?? revision.entry,
      sourceRoster: roster,
      browser,
      runtimeSpecifier: "./ui-runtime.js",
      ...(islands === undefined
        ? {}
        : {
            clientDeclarationSlots: islands.client,
            serverOwnedDeclarationSlots: islands.server,
          }),
    });
  /** Link the SSR owner modules of `browser`'s retained units. */
  const compose = async (browser: Awaited<ReturnType<typeof attach>>) =>
    (await project_(browser)).server;
  const compile = async (restored?: ReturnType<typeof restoreClientCompileJobsV1>) => {
    const browser = await attach(restored);
    return { browser, server: await compose(browser) };
  };
  return { attach, attachIsland, compose, compile, project: project_ };
}

describe("a restart SSR compile restore", () => {
  test("links restored SSR outputs without compiling, and links a changed output as another module", async () => {
    const { compile } = await restartFixture();
    const cold = await compile();
    const domUnits = cold.browser.linkOwners.map(clientCompiledOwnerCompileUnitV1);
    const ssrUnits = cold.browser.linkOwners.map(nativeUiServerCompileUnitV1);
    expect(cold.browser.linkOwners).toHaveLength(2);
    expect([...domUnits, ...ssrUnits].every((unit) => unit instanceof Uint8Array)).toBe(true);

    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    let restored: Awaited<ReturnType<typeof compile>>;
    try {
      restored = await compile(
        restoreClientCompileJobsV1([...domUnits, ...ssrUnits] as Uint8Array[]),
      );
    } finally {
      delete global.__karstWorkSinkV1;
    }
    // Both projections take every job from the snapshot, ahead of the in-process compile store.
    expect(counts.get("client-executor.compile-jobs.issued")).toBe(0);
    expect(counts.get("client-executor.compile-jobs.declarations")).toBeGreaterThan(0);
    expect(counts.get("client-executor.compile-jobs.restored")).toBe(
      counts.get("client-executor.compile-jobs.declarations"),
    );
    expect(restored.server.module.bytes).toEqual(cold.server.module.bytes);
    expect([...restored.server.ownerModules].map(([path, module]) => [path, module.hash])).toEqual(
      [...cold.server.ownerModules].map(([path, module]) => [path, module.hash]),
    );

    // A changed SSR output is linked as restored. The browser module stays the accepted one, so
    // only the server artifact, which names these SSR modules by content, can refuse it.
    const rows = JSON.parse(new TextDecoder().decode(ssrUnits[0]!)) as [string, unknown[]][];
    const output = rows[0]![1];
    const code = output.indexOf("code");
    expect(code % 2).toBe(1);
    expect(String(output[code + 1])).toContain('"</main>"');
    output[code + 1] = String(output[code + 1]).replace('"</main>"', '"restore-poison</main>"');
    const poisoned = await compile(
      restoreClientCompileJobsV1([
        ...domUnits,
        new TextEncoder().encode(JSON.stringify(rows)),
        ...ssrUnits.slice(1),
      ] as Uint8Array[]),
    );
    expect(poisoned.browser.cold.hash).toBe(cold.browser.cold.hash);
    expect(poisoned.server.module.hash).not.toBe(cold.server.module.hash);
    expect(
      [...poisoned.server.ownerModules.values()].some((module) =>
        new TextDecoder().decode(module.bytes).includes("restore-poison"),
      ),
    ).toBe(true);
  });

  test("links SSR owner modules from snapshot scans without scan or check jobs", async () => {
    const { attach, compose, compile } = await restartFixture();
    const cold = await compile();
    const owners = cold.browser.linkOwners;
    const compileUnits = owners.flatMap((owner) => [
      clientCompiledOwnerCompileUnitV1(owner)!,
      nativeUiServerCompileUnitV1(owner)!,
    ]);
    const scanUnits = owners.map(nativeUiServerLinkScanUnitV1);
    expect(scanUnits.every((unit) => unit instanceof Uint8Array)).toBe(true);
    /** The worker jobs the SSR link issues from empty caches, or its failure. */
    const link = async (units: readonly Uint8Array[]) => {
      const browser = await attach(restoreClientCompileJobsV1(units as Uint8Array[]));
      resetChunkScanCachesForTests();
      const ops: string[] = [];
      const restore = installClientTransformPort({
        run(op, input) {
          ops.push(op);
          return inProcessClientTransformPort.run(op, input);
        },
      });
      try {
        return { ops, server: await compose(browser) };
      } catch (error) {
        return { ops, error };
      } finally {
        restore();
      }
    };
    const scanned = await link(compileUnits);
    expect(scanned.ops).toContain("chunkScan");
    expect(scanned.ops).toContain("checkMergedModule");
    expect(scanned.server?.module.hash).toBe(cold.server.module.hash);

    const restored = await link([...compileUnits, ...(scanUnits as Uint8Array[])]);
    expect(restored.ops).toEqual([]);
    expect(restored.server?.module.hash).toBe(cold.server.module.hash);
    expect([...restored.server!.ownerModules].map(([path, module]) => [path, module.hash])).toEqual(
      [...cold.server.ownerModules].map(([path, module]) => [path, module.hash]),
    );

    // A malformed stored scan refuses the restore, so recovery links cold.
    const rows = (unit: Uint8Array) =>
      JSON.parse(new TextDecoder().decode(unit)) as [string, string, unknown][];
    const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    const malformed = rows(scanUnits[0]!).map(([tag, key]) => [tag, key, "restore-poison"]);
    const refused = await link([
      ...compileUnits,
      encode(malformed),
      ...scanUnits.slice(1),
    ] as Uint8Array[]);
    expect(refused.error).toBeInstanceOf(ClientAnalysisRestoreRejectedError);

    // A well-formed wrong scan links another SSR module, which the server artifact names.
    const shifted = rows(scanUnits[0]!).map(([tag, key, value]) => {
      const fields = value as unknown[];
      const body = fields.indexOf("body");
      if (!Array.isArray(fields) || body < 0 || !Array.isArray(fields[body + 1]))
        return [tag, key, value];
      const span = [...(fields[body + 1] as unknown[])];
      span[span.indexOf("end") + 1] = (span[span.indexOf("end") + 1] as number) - 1;
      return [tag, key, fields.map((field, index) => (index === body + 1 ? span : field))];
    });
    expect(JSON.stringify(shifted)).not.toBe(JSON.stringify(rows(scanUnits[0]!)));
    const wrong = await link([
      ...compileUnits,
      encode(shifted),
      ...scanUnits.slice(1),
    ] as Uint8Array[]);
    expect(wrong.error).toBeUndefined();
    expect(wrong.server!.module.hash).not.toBe(cold.server.module.hash);
  });
  test("refuses an island that reads an unselected declaration's binding free", async () => {
    const { attachIsland, compile, project } = await restartFixture([
      {
        path: "app/main.tsx",
        source: `export function Summary() { return <p>S</p>; }
        export default function App() { return <main><Summary /></main>; }`,
      },
    ]);
    const islands = { client: ["app/main.tsx#Summary"], server: ["app/main.tsx#App"] };
    const cold = await compile();
    const unit = clientCompiledOwnerCompileUnitV1(cold.browser.linkOwners[0]!)!;
    expect((await project(await attachIsland(), islands)).browser.cold).toBeDefined();

    // A compiler regression: Summary's island code reads App's slot body, bound in the same file
    // but outside the island, as a free name.
    const rows = JSON.parse(new TextDecoder().decode(unit)) as [string, unknown[]][];
    const codeOf = (row: [string, unknown[]]) => row[1][row[1].indexOf("code") + 1] as string;
    const app = /_\$define\("app\/main\.tsx#App", (?:[\w$]+\.d\()?([\w$]+)\)/u.exec(
      rows.map(codeOf).join("\n"),
    )?.[1];
    expect(app).toBeDefined();
    const summary = rows.find((row) => codeOf(row).includes('_$define("app/main.tsx#Summary"'))!;
    const code = summary[1].indexOf("code") + 1;
    expect(codeOf(summary)).toContain("return _el$;");
    summary[1][code] = codeOf(summary).replace("return _el$;", `void ${app};\n    return _el$;`);
    const poisoned = await attachIsland(
      restoreClientCompileJobsV1([new TextEncoder().encode(JSON.stringify(rows))]),
    );
    await expect(project(poisoned, islands)).rejects.toThrow(
      new RegExp(
        `KST_CLIENT_COMPILE_FAILED: "${app!.replaceAll("$", "\\$")}", bound by another declaration's chunk`,
        "u",
      ),
    );
  });

  test("links one island module, its bytes in owner path order, from any caller order", async () => {
    const { attachIsland, project } = await restartFixture([
      {
        path: "app/badge.tsx",
        source: "export function Badge() { return <b>B</b>; }",
      },
      {
        path: "app/counter.tsx",
        source: "export function Counter() { return <i>C</i>; }",
      },
      {
        path: "app/main.tsx",
        source: `import { Badge } from "./badge";
        import { Counter } from "./counter";
        export default function App() { return <main><Counter /><Badge /></main>; }`,
      },
    ]);
    const islands = {
      client: ["app/badge.tsx#Badge", "app/counter.tsx#Counter"],
      server: ["app/main.tsx#App"],
    };
    const browser = await attachIsland();
    const composed = (await project(browser, islands)).browser.cold;
    const reversed = (
      await project({ ...browser, linkOwners: [...browser.linkOwners].reverse() }, islands)
    ).browser.cold;
    expect(reversed.hash).toBe(composed.hash);
    const source = new TextDecoder().decode(composed.bytes);
    expect(source.indexOf("app/badge.tsx#Badge")).toBeGreaterThan(-1);
    expect(source.indexOf("app/badge.tsx#Badge")).toBeLessThan(
      source.indexOf("app/counter.tsx#Counter"),
    );
  });

  test("encodes an unchanged island's link scans once across compositions", async () => {
    const { attachIsland, project } = await restartFixture([
      {
        path: "app/main.tsx",
        source: `export function Summary() { return <p>S</p>; }
        export default function App() { return <main><Summary /></main>; }`,
      },
    ]);
    const islands = { client: ["app/main.tsx#Summary"], server: ["app/main.tsx#App"] };
    const browser = await attachIsland();
    const first = (await project(browser, islands)).browser;
    const second = (await project(browser, islands)).browser;
    expect(second).not.toBe(first);
    const unit = nativeUiIslandLinkScanUnitV1(first);
    expect(unit).toBeInstanceOf(Uint8Array);
    // The second composition reused the first one's layout and its records: no second encode.
    expect(nativeUiIslandLinkScanUnitV1(second)).toBe(unit);
  });
});

/** Work counts of `run`, from a fresh sink. */
async function countedWork<T>(run: () => Promise<T>): Promise<[T, ReadonlyMap<string, number>]> {
  const counts = new Map<string, number>();
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  global.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    return [await run(), counts];
  } finally {
    delete global.__karstWorkSinkV1;
  }
}

describe("a restart island projection restore", () => {
  // Summary is the island; it reads Badge through `_$ref`, and Badge reads the module scope, so
  // composition parses chunks for slot references and declarations for their source facts.
  const sources: readonly UiSource[] = [
    {
      path: "app/main.tsx",
      source: `const label = "S";
      export function Badge() { return <b>{label}</b>; }
      export function Summary() { return <p><Badge /></p>; }
      export default function App() { return <main><Summary /></main>; }`,
    },
  ];
  const islands = { client: ["app/main.tsx#Summary"], server: ["app/main.tsx#App"] };
  type Row = [string, unknown[], unknown[]?];

  test("composes from stored closure facts without parsing a chunk or declaration", async () => {
    const { attachIsland, project } = await restartFixture(sources);
    const cold = await attachIsland();
    const [accepted, coldWork] = await countedWork(() => project(cold, islands));
    expect(coldWork.get("client-executor.ui-closure-parse.parsed")).toBeGreaterThan(0);
    const code = new TextDecoder().decode(accepted.browser.cold.bytes);
    expect(code).toContain("app/main.tsx#Badge");
    expect(code).not.toContain("app/main.tsx#App");
    const domUnit = clientCompiledOwnerCompileUnitV1(cold.linkOwners[0]!)!;
    const units = [domUnit, nativeUiServerCompileUnitV1(cold.linkOwners[0]!)!];

    // A restart: the facts come back with the restored outputs, so the closure walk parses no
    // chunk or declaration.
    const restored = await attachIsland(restoreClientCompileJobsV1(units));
    const [composed, work] = await countedWork(() => project(restored, islands));
    expect(work.get("client-executor.ui-closure-parse.parsed")).toBeUndefined();
    expect(work.get("client-executor.ui-closure-parse.restored")).toBe(
      coldWork.get("client-executor.ui-closure-parse.parsed"),
    );
    expect(composed.browser.cold.hash).toBe(accepted.browser.cold.hash);
    expect(composed.server.module.hash).toBe(accepted.server.module.hash);
    // The restored owner's next unit carries the facts it read, so a later restart restores them.
    expect(clientCompiledOwnerCompileUnitV1(restored.linkOwners[0]!)).toEqual(domUnit);
  });

  test("a stored fact the restore did not read is parsed by a later edit, whose refusal keeps its code", async () => {
    // Panel reads Header. The restore composes the Summary island only, so Panel's stored fact is
    // never checked; the later edit selects Panel with Header on the server.
    const withPanel: readonly UiSource[] = [
      {
        path: "app/main.tsx",
        source: `const label = "S";
      export function Badge() { return <b>{label}</b>; }
      export function Summary() { return <p><Badge /></p>; }
      export function Header() { return <h1>H</h1>; }
      export function Panel() { return <div><Header /></div>; }
      export default function App() { return <main><Summary /><Panel /></main>; }`,
      },
    ];
    const panel = { client: ["app/main.tsx#Panel"], server: ["app/main.tsx#App"] };
    const serverHeader = {
      client: ["app/main.tsx#Panel"],
      server: ["app/main.tsx#App", "app/main.tsx#Header"],
    };
    const { attachIsland, project } = await restartFixture(withPanel);
    const cold = await attachIsland();
    await project(cold, panel);
    await project(cold, islands);
    const owner = cold.linkOwners[0]!;
    const rows = JSON.parse(
      new TextDecoder().decode(clientCompiledOwnerCompileUnitV1(owner)!),
    ) as Row[];
    const codeOf = (row: Row) => String(row[1][row[1].indexOf("code") + 1]);
    const panelRow = rows.find((row) => codeOf(row).includes('_$define("app/main.tsx#Panel"'))!;
    // Panel's stored references lose Header: read, the server-owned Header would go unnoticed.
    const refs = panelRow[2]![panelRow[2]!.indexOf("slotRefs") + 1] as unknown[];
    expect(refs).toEqual(["a", "app/main.tsx#Header"]);
    refs.length = 1;
    const restore = restoreClientCompileJobsV1([
      new TextEncoder().encode(JSON.stringify(rows)),
      nativeUiServerCompileUnitV1(owner)!,
    ]);
    const restored = await attachIsland(restore);
    const [, work] = await countedWork(() => project(restored, islands));
    expect(work.get("client-executor.ui-closure-parse.restored")).toBeGreaterThan(0);
    // Recovery ends the attempt's stored facts. The unread Panel fact leaves the next unit.
    expect(releaseRestoredClientClosureFactsV1(restore)).toBe(true);
    const next = JSON.parse(
      new TextDecoder().decode(clientCompiledOwnerCompileUnitV1(restored.linkOwners[0]!)!),
    ) as Row[];
    expect(next.find((row) => codeOf(row).includes('_$define("app/main.tsx#Panel"'))![2]).toBe(
      undefined,
    );
    const [refusal, edit] = await countedWork(() =>
      project(restored, serverHeader).then(
        () => undefined,
        (error: unknown) => error,
      ),
    );
    expect(edit.get("client-executor.ui-closure-parse.parsed")).toBeGreaterThan(0);
    expect(edit.get("client-executor.ui-closure-parse.restored")).toBeUndefined();
    expect(refusal).not.toBeInstanceOf(ClientAnalysisRestoreRejectedError);
    expect(refusal).toMatchObject({
      code: "KST_UI_PLAN_INVALID",
      field: "browser-closure.server-slot:app/main.tsx#Header",
    });
  });

  test("a wrong stored closure fact projects another module or refuses the restore", async () => {
    const { attachIsland, project } = await restartFixture(sources);
    const cold = await attachIsland();
    const accepted = await project(cold, islands);
    const owner = cold.linkOwners[0]!;
    const rows = () =>
      JSON.parse(new TextDecoder().decode(clientCompiledOwnerCompileUnitV1(owner)!)) as Row[];
    const ssr = nativeUiServerCompileUnitV1(owner)!;
    const codeOf = (row: Row) => String(row[1][row[1].indexOf("code") + 1]);
    /** Compose from the snapshot after `edit` changes the stored facts of the row `select` picks. */
    const composeEdited = async (
      select: (row: Row) => boolean,
      edit: (facts: unknown[]) => void,
    ) => {
      const edited = rows();
      const row = edited.find((candidate) => select(candidate) && candidate[2] !== undefined)!;
      edit(row[2]!);
      const units = [new TextEncoder().encode(JSON.stringify(edited)), ssr];
      return project(await attachIsland(restoreClientCompileJobsV1(units)), islands).then(
        (value) => ({ value, error: undefined }),
        (error: unknown) => ({ value: undefined, error }),
      );
    };
    const summary = (row: Row) => codeOf(row).includes('_$define("app/main.tsx#Summary"');
    /** The tagged `slotRefs` array of stored facts. */
    const refsOf = (facts: unknown[]) => facts[facts.indexOf("slotRefs") + 1] as unknown[];

    // Summary's stored references lose Badge: the island leaves Badge out, another module.
    const dropped = await composeEdited(summary, (facts) => {
      const refs = refsOf(facts);
      expect(refs).toContain("app/main.tsx#Badge");
      refs.splice(refs.indexOf("app/main.tsx#Badge"), 1);
    });
    expect(dropped.value?.browser.cold.hash).not.toBe(accepted.browser.cold.hash);
    // Summary's stored references name the server-owned App: the refusal refuses the restore.
    const server = await composeEdited(summary, (facts) => refsOf(facts).push("app/main.tsx#App"));
    expect(server.error).toBeInstanceOf(ClientAnalysisRestoreRejectedError);
    // The module scope's stored source facts claim a side effect: the restore is refused.
    const scope = await composeEdited(
      (row) => codeOf(row).includes("label"),
      (facts) => {
        const source = facts[facts.indexOf("source") + 1] as unknown[];
        source[source.indexOf("scopeSideEffect") + 1] = true;
      },
    );
    expect(scope.error).toBeInstanceOf(ClientAnalysisRestoreRejectedError);
    // Summary's stored references name a module scope nothing defines: only a load read may.
    const absent = await composeEdited(summary, (facts) =>
      refsOf(facts).push("app/absent.ts#<module-scope>"),
    );
    expect(absent.error).toBeInstanceOf(ClientAnalysisRestoreRejectedError);
    // Summary's stored source facts name a library it does not import: the island selects
    // another ecosystem, so composition fails or projects another artifact.
    const foreign = await composeEdited(summary, (facts) => {
      const source = facts[facts.indexOf("source") + 1] as unknown[];
      (source[source.indexOf("foreignSpecifiers") + 1] as unknown[]).push("nanoid");
    });
    expect(
      foreign.error !== undefined ||
        foreign.value!.server.module.hash !== accepted.server.module.hash,
    ).toBe(true);
    // Facts that are not their stored shape refuse the whole restore before composition.
    const malformed = rows();
    malformed.find((row) => row[2] !== undefined)![2] = ["o", "slotRefs", "x"];
    expect(() =>
      restoreClientCompileJobsV1([new TextEncoder().encode(JSON.stringify(malformed)), ssr]),
    ).toThrow(/malformed/u);
  });
});

describe("selected browser projection", () => {
  const differentRosters = [
    {
      path: "app/main.tsx",
      source: `import { readableLabel } from "karst/catalog";
      import { Editor } from "./editor";
      export default function App() { return <main><p>{readableLabel("createdAt")}</p><Editor /></main>; }`,
    },
    {
      path: "app/editor.tsx",
      source: `import { createSignal } from "solid-js";
      import { useLocation } from "@solidjs/router";
      import { type ProgramHandle } from "karst/programs";
      export function Editor(props: { handle?: ProgramHandle }) { const [value, setValue] = createSignal("draft"); const location = useLocation();
        return <button onClick={() => setValue("changed")}>{location.pathname}{value()}</button>; }`,
    },
  ];

  test("links only the islands' imports from the admitted partition when the app roster differs", async () => {
    const { browser, plan } = await compileUiProject(differentRosters, undefined, true);
    expect(plan.entry.client).toBeNull();
    expect(ecosystemLibraryIdsFromBytes(browser.ecosystem!.bytes)).toEqual({
      "@solidjs/router": hashCanonicalId("b3:", new TextEncoder().encode("@solidjs/router")),
    });
    const source = new TextDecoder().decode(browser.cold.bytes);
    expect(source).toContain("app/editor.tsx#Editor");
    expect(source).not.toContain("readableLabel");
  });

  test("retains literal dynamic-library registrations selected by an island", async () => {
    const sources = differentRosters.map((file) =>
      file.path !== "app/editor.tsx"
        ? file
        : {
            ...file,
            source: file.source.replace(
              'onClick={() => setValue("changed")}',
              'onClick={async () => { await import("karst/reactive-data"); setValue("changed"); }}',
            ),
          },
    );
    const { browser } = await compileUiProject(sources, undefined, true);
    expect(Object.keys(ecosystemLibraryIdsFromBytes(browser.ecosystem!.bytes))).toEqual([
      "@solidjs/router",
      "karst/reactive-data",
    ]);
    expect(browser.dynamicModules).not.toHaveLength(0);
  });

  test("keeps selected project imports outside the installed library roster", async () => {
    const sources = differentRosters.map((file) =>
      file.path !== "app/editor.tsx"
        ? file
        : {
            ...file,
            source:
              'import { helper } from "./helper";\n' +
              file.source.replace('setValue("changed")', "setValue(helper())"),
          },
    );
    sources.push({
      path: "app/helper.ts",
      source: 'export function helper() { return "project helper"; }',
    });
    const { browser } = await compileUiProject(sources, undefined, true);
    expect(Object.keys(ecosystemLibraryIdsFromBytes(browser.ecosystem!.bytes))).toEqual([
      "@solidjs/router",
    ]);
    expect(new TextDecoder().decode(browser.cold.bytes)).toContain("project helper");
  });

  test("refuses the island projection with the code its import check returns", async () => {
    for (const [kind, field] of [
      ["unused-import", "browser-closure.unused-import"],
      ["unparsed", "browser-closure.projected-parse"],
    ] as const) {
      // Distinct island bytes per case: a projection that passed the check once is not checked again.
      const sources = differentRosters.map((file) =>
        file.path === "app/editor.tsx"
          ? { ...file, source: file.source.replace('"changed"', `"refused ${kind}"`) }
          : file,
      );
      const ops: string[] = [];
      const restore = installClientTransformPort({
        run(op, input) {
          ops.push(op);
          return op === "checkProjectedModule"
            ? Promise.resolve({ kind } as never)
            : inProcessClientTransformPort.run(op, input);
        },
      });
      try {
        await expect(compileUiProject(sources, undefined, true)).rejects.toMatchObject({ field });
      } finally {
        restore();
      }
      expect(ops).toContain("checkProjectedModule");
    }
  });

  test("codes a missing selected library closure before admitting the island projection", async () => {
    const library = await frozenClientLibraryFixture();
    const root = await frozenEcosystemModuleFixture();
    const builder = Object.assign(uiEcosystemBuilder(library, root), {
      libraryModulesOf: async () => [],
    });
    await expect(
      compileUiProject(differentRosters, undefined, true, { ecosystemBuilder: builder }),
    ).rejects.toMatchObject({
      code: "KST_UI_PLAN_INVALID",
      field: "browser-closure.library-closure",
    });
  });

  test("keeps one source-derived publication across body edits and route metadata changes", async () => {
    const compile = (text: string, path = "/") =>
      compileUiProject([
        {
          path: "app/main.tsx",
          source: `import { createRouter } from "@solidjs/router";
        export function Page() { return <main>${text}</main>; }
        const Router = createRouter({ routes: [{ path: ${JSON.stringify(path)}, component: Page }] });
        export default function App() { return <Router>{(props) => props.children}</Router>; }`,
        },
      ]);
    const before = await compile("before");
    const after = await compile("after");
    expect(after.server.module.hash).not.toBe(before.server.module.hash);
    expect(after.server.projectModule).toBe(before.server.projectModule);
    const projectSource = new TextDecoder().decode(after.server.projectModule.bytes);
    const entrySource = new TextDecoder().decode(after.server.module.bytes);
    expect(projectSource).toContain(`export const ${NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT}`);
    expect(entrySource).not.toContain(NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT);
    expect(entrySource).toContain(
      `import _$project from "./${after.server.projectModule.hash.slice(3)}.js";`,
    );
    expect(
      after.artifact.serverModules[`uiModules/${after.server.projectModule.hash.slice(3)}.js`],
    ).toBe(projectSource);
    const loaded = await import(
      `data:text/javascript;base64,${Buffer.from(after.server.projectModule.bytes).toString("base64")}`
    );
    expect(Object.isFrozen(loaded[NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT])).toBe(true);
    // The Router table's publication names the entry that renders it.
    expect(Object.keys(loaded[NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT])).toEqual([
      "revision",
      "routerSlot",
      "renderedBy",
    ]);
    // Route rows are per-release data: a path change leaves the publication's module alone.
    const changed = await compile("after", "/changed");
    expect(changed.server.projectModule.hash).toBe(after.server.projectModule.hash);
    expect(changed.input.nativeSolidDataOperations!.operations.routes).not.toEqual(
      after.input.nativeSolidDataOperations!.operations.routes,
    );
  });

  test("links byte-identical projected entries for images that differ only in a route read's queryVersion", async () => {
    const sources = (marker: string): UiSource[] => [
      {
        path: "app/ops.ts",
        source: `import { GET } from "@solidjs/web/server-functions";
export async function save(id: string): Promise<boolean> { "use server"; return id.length > 0; }
export const load = GET(async (key: string): Promise<string> => { "use server"; return key + "-value ${marker}"; });
`,
      },
      {
        path: "app/action.ts",
        source: `import { action } from "@solidjs/router";
import { save } from "./ops";
export const act = action(save, "act");
`,
      },
      {
        path: "app/button.tsx",
        source: `import { useAction } from "@solidjs/router";
import { createSignal } from "solid-js";
import { act } from "./action";
export function Button() {
  const run = useAction(act);
  const [n, setN] = createSignal(0);
  return <button onClick={() => { setN(n() + 1); void run("a"); }}>{"button " + n()}</button>;
}
`,
      },
      {
        path: "app/page.tsx",
        source: `import { query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { load } from "./ops";
import { Button } from "./button";
const q = query(load, "q");
export function Page() {
  const value = createMemo(() => q("k"));
  return <article><p>{value()}</p><Button /></article>;
}
`,
      },
      {
        path: "app/main.tsx",
        source: `import { createRouter, type RouteSectionProps } from "@solidjs/router";
import { Page } from "./page";
export function Shell(props: RouteSectionProps) { return <div>{props.children}</div>; }
const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/p0", component: Page }] }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`,
      },
    ];
    const before = await compileUiProject(sources("before"), undefined, true);
    const after = await compileUiProject(sources("after"), undefined, true);
    // The read is in its leaf's active view: the roster, now per-release data, carries its version.
    const versions = (compiled: typeof before) =>
      nativeServerIdentitiesV1(compiled.input.nativeSolidDataOperations!.operations).routes.flatMap(
        (route) => route.reads.map((read) => read.queryVersion),
      );
    expect(versions(after)).toHaveLength(1);
    expect(versions(after)).not.toEqual(versions(before));
    expect(before.plan.entry.client).toBeNull();
    // The projected browser entry and the project module: the same bytes, the same link.
    expect(after.browser.cold.hash).toBe(before.browser.cold.hash);
    expect(after.browser.cold.bytes).toEqual(before.browser.cold.bytes);
    expect(after.server.projectModule).toBe(before.server.projectModule);
    expect(new TextDecoder().decode(after.browser.cold.bytes)).toContain(
      `export const ${NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT}`,
    );
  });

  test("links the same island bytes and owner authority across a query body edit and an action body edit", async () => {
    const sources = (loaded: string, saved: string): UiSource[] => [
      {
        path: "app/ops.ts",
        source: `import { GET } from "@solidjs/web/server-functions";
export async function save(id: string): Promise<boolean> { "use server"; return id.length > ${saved}; }
export const load = GET(async (key: string): Promise<string> => { "use server"; return key + "${loaded}"; });
`,
      },
      {
        path: "app/island.tsx",
        source: `import { action, query, useAction } from "@solidjs/router";
import { createMemo, createSignal } from "solid-js";
import { load, save } from "./ops";
const q = query(load, "q");
const act = action(save, "act");
export function Island() {
  const value = createMemo(() => q("k"));
  const run = useAction(act);
  const [n, setN] = createSignal(0);
  return <button onClick={() => { setN(n() + 1); void run("a"); }}>{value() + " " + n()}</button>;
}
`,
      },
      {
        path: "app/main.tsx",
        source: `import { createRouter, type RouteSectionProps } from "@solidjs/router";
import { Island } from "./island";
export function Shell(props: RouteSectionProps) { return <div>{props.children}</div>; }
export function Page() { return <article><Island /></article>; }
const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/p0", component: Page }] }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`,
      },
    ];
    const base = await compileUiProject(sources("a", "0"), undefined, true);
    const identities = (compiled: typeof base) =>
      nativeServerIdentitiesV1(compiled.input.nativeSolidDataOperations!.operations);
    // Every per-release value: no compiled module, DOM or SSR, may carry one.
    const perRelease = (compiled: typeof base) => {
      const table = identities(compiled);
      return [
        ...table.callables.map((row) => row.serverReferenceId),
        ...table.queries.flatMap((row) => [row.queryVersion, row.sourceServerReferenceId]),
      ];
    };
    const ownerAuthority = (compiled: typeof base) =>
      compiled.owners.map((owner) => [owner.path, owner.authorityId] as const);
    expect(base.plan.entry.client).toBeNull();
    const baseCode = new TextDecoder().decode(base.browser.cold.bytes);
    expect(baseCode).toContain("_$createGeneratedSolidServerReference(");
    expect(baseCode).toContain("_$bindManagedQueryReads");
    // The edited image reuses every compile job of an unchanged declaration. Only the edited
    // server function's own (empty) carrier declaration in app/ops.ts compiles again, once per
    // target: its authored statement's content id is its source.
    const issuedJobs = async (loaded: string, saved: string, reissued: number) => {
      const counts = new Map<string, number>();
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      global.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        const compiled = await compileUiProject(sources(loaded, saved), undefined, true);
        expect(counts.get("client-executor.compile-jobs.declarations")).toBeGreaterThan(0);
        expect(counts.get("client-executor.compile-jobs.issued")).toBe(reissued);
        return compiled;
      } finally {
        delete global.__karstWorkSinkV1;
      }
    };
    for (const [label, after] of [
      ["query body", await issuedJobs("b", "0", 0)],
      ["action body", await issuedJobs("a", "1", 2)],
    ] as const) {
      // The edit changes the callable's version, so its release reference (and the query's version).
      expect(perRelease(after), label).not.toEqual(perRelease(base));
      if (label === "query body") {
        expect(identities(after).queries[0]!.queryVersion).not.toBe(
          identities(base).queries[0]!.queryVersion,
        );
      } else {
        expect(identities(after).actions[0]!.serverReferenceId).not.toBe(
          identities(base).actions[0]!.serverReferenceId,
        );
      }
      expect(after.browser.cold.hash, label).toBe(base.browser.cold.hash);
      expect(after.browser.cold.bytes, label).toEqual(base.browser.cold.bytes);
      expect(ownerAuthority(after), label).toEqual(ownerAuthority(base));
      expect(after.server.module.hash, label).toBe(base.server.module.hash);
      const compiledText = [
        new TextDecoder().decode(after.browser.cold.bytes),
        ...Object.values(after.artifact.serverModules),
      ].join("\n");
      for (const value of [...perRelease(base), ...perRelease(after)]) {
        expect(compiledText, label).not.toContain(value);
      }
    }
  });

  test("keeps module-top managed query/action identities in the island without moving the server page", async () => {
    const { browser, plan } = await compileUiProject(
      [
        {
          path: "app/operations.ts",
          source: `import { GET } from "@solidjs/web/server-functions";
export const readValue = GET(async (): Promise<number> => {
          "use server"; return 1; });
        export async function increment(amount: number): Promise<number> {
          "use server"; return amount + 1; }`,
        },
        {
          path: "app/editor.tsx",
          source: `import { createSignal } from "solid-js";
        import { action, query, useAction } from "@solidjs/router";
        import { createOptimisticView, withLiveRefresh, withOptimism } from "karst/reactive-data";
        import { readValue, increment } from "./operations";
        const value = withLiveRefresh(query(readValue, "value"));
        const write = withOptimism(action(increment, "write"), { updates: [
          { query: value, args: (_args) => [], predict: ([amount]) => [{ op: "add", by: amount }] },
        ] });
        export function Editor() { const [draft, setDraft] = createSignal(0);
          const view = createOptimisticView(value, () => []);
          const run = useAction(write);
          return <button onClick={() => { setDraft(draft() + 1); void run(draft()); }}>
            {view.value()} {draft()}</button>; }`,
        },
        {
          path: "app/summary.tsx",
          source: `export function Summary() {
          return <p>SERVER_ONLY_SENTINEL</p>; }`,
        },
        {
          path: "app/main.tsx",
          source: `import { Editor } from "./editor";
        import { Summary } from "./summary";
        export default function App() { return <main><Summary /><Editor /></main>; }`,
        },
      ],
      undefined,
      true,
    );
    expect(plan.entry.client).toBeNull();
    expect(plan.slots).toHaveLength(1);
    expect(
      plan.sites.find((site) => site.server?.declarationSlot === "app/main.tsx#App")?.placement,
    ).toBe("server");
    expect(
      plan.sites.find((site) => site.server?.declarationSlot === "app/summary.tsx#Summary")
        ?.placement,
    ).toBe("server");
    const code = new TextDecoder().decode(browser.cold.bytes);
    expect(code).toContain("app/editor.tsx#<module-scope>");
    expect(code).toContain(
      `from ${JSON.stringify(libraryLinkRootUrls(browser.ecosystem!.bytes)?.get("@solidjs/router"))}`,
    );
    expect(code).toContain("createRouter as _$karstCreateUiRouter");
    expect(code).toContain("serverRouteComponent as _$karstUiLevel4");
    expect(code).toContain("export const _$karstUiLevelRouter");
    expect(code).toContain(`export const ${NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT}`);
    expect(code).not.toContain("SERVER_ONLY_SENTINEL");
    expect(code).not.toContain("app/main.tsx#App");
  });

  test("keeps the island Router off when no island imports Router; the level Router rides separately", async () => {
    const { browser } = await compileUiProject(
      [
        {
          path: "app/main.tsx",
          source: `import { defineRoutes } from "@solidjs/router";
        import { Editor } from "./editor";
        export function Home() { return <main><p>SERVER_ONLY_SENTINEL</p><Editor /></main>; }
        export const routes = defineRoutes([{ path: "/", component: Home }]);`,
        },
        {
          path: "app/editor.tsx",
          source: `import { createSignal } from "solid-js";
        export function Editor() { const [value, setValue] = createSignal("draft");
          return <button onClick={() => setValue("changed")}>{value()}</button>; }`,
        },
      ],
      undefined,
      true,
    );
    const code = new TextDecoder().decode(browser.cold.bytes);
    expect(code).toContain("app/editor.tsx#Editor");
    // An island document selects its island Router from this export alone: a routing project whose
    // islands do not import Router keeps hydrating its bare root Frame.
    expect(code).not.toContain("_$karstCreateUiRouter");
    expect(code).toContain("export const _$karstUiLevelRouter");
    expect(code).toContain(
      `from ${JSON.stringify(libraryLinkRootUrls(browser.ecosystem!.bytes)?.get("@solidjs/router"))}`,
    );
  });

  test("admits a keyed For crossing with its exact row input and entity path", async () => {
    const { plan } = await compileUiProject(
      [
        {
          path: "app/main.tsx",
          source: `import { For } from "solid-js";
        import { Editor } from "./editor";
        export default function App() { return <For each={[{ id: "a", name: "A" }, { id: "b", name: "B" }]}
          keyed={(row) => row.id}>{(row) => <Editor item={row()} />}</For>; }`,
        },
        {
          path: "app/editor.tsx",
          source: `import { createSignal } from "solid-js";
        export function Editor(props: { item: { id: string; name: string } }) {
          const [draft, setDraft] = createSignal("draft");
          return <button onClick={() => setDraft(props.item.name)}>{draft()}</button>; }`,
        },
      ],
      undefined,
      true,
    );
    expect(plan.entry.client).toBeNull();
    expect(plan.slots).toMatchObject([
      {
        key: "entity",
        inputs: [{ name: "item", channel: "native-data" }],
        entityKey: { input: "item", path: ["id"] },
      },
    ]);
  });
  test("keeps a separate-file server root and its implementation out of browser bytes", async () => {
    const { browser, server, plan } = await compileUiProject(
      [
        {
          path: "app/main.tsx",
          source: `import { Editor } from "./editor";
        export default function App() { return <main><p>SERVER_ONLY_SENTINEL</p><Editor /></main>; }`,
        },
        {
          path: "app/editor.tsx",
          source: `import { createSignal } from "solid-js";
        const initial = "draft";
        export function Editor() { const [value, setValue] = createSignal(initial);
          return <button onClick={() => setValue("changed")}>{value()}</button>; }`,
        },
      ],
      undefined,
      true,
    );
    const clientCode = new TextDecoder().decode(browser.cold.bytes);
    expect(clientCode).toContain("app/editor.tsx#Editor");
    expect(clientCode).toContain("app/editor.tsx#<module-scope>");
    expect(clientCode).not.toContain("SERVER_ONLY_SENTINEL");
    expect(clientCode).not.toContain("app/main.tsx#App");
    expect(
      [...server.ownerModules.values()]
        .map((module) => new TextDecoder().decode(module.bytes))
        .join("\n"),
    ).toContain("SERVER_ONLY_SENTINEL");
    expect(plan.entry.client).toBeNull();
    expect(plan.slots).toHaveLength(1);
    expect(plan.slots[0]?.component).toEqual(
      plan.sites.find((site) => site.placement === "client")?.site,
    );
  });

  describe("a static component an island reads as a value", () => {
    const page = (
      scope: string,
      local: string,
      body: string,
    ) => `import { createSignal } from "solid-js";
      export function Dot() { return <i>DOT_SENTINEL</i>; }
      ${scope}
      export function Counter() { const [n, setN] = createSignal(0); ${local}
        return <button onClick={() => setN(n() + 1)}>${body}{n()}</button>; }
      export default function App() { return <main><p>SERVER_ONLY_SENTINEL</p><Counter /></main>; }`;
    test.each([
      ["a body alias", page("", "const Icon = Dot;", "<Icon />")],
      [
        "a module-scope table",
        page("const icons = [{ icon: Dot }];", "", "{icons.map((row) => <row.icon />)}"),
      ],
      ["a direct call", page("", "", "{Dot({})}")],
    ])("is delivered with the island: %s", async (_form, source) => {
      const { browser, plan } = await compileUiProject(
        [{ path: "app/main.tsx", source }],
        undefined,
        true,
      );
      // Still an island document: the page stays on the server and the island is its one slot.
      expect(plan.entry.client).toBeNull();
      expect(plan.slots).toHaveLength(1);
      const placement = (slot: string) =>
        plan.sites.find((site) => site.server?.declarationSlot === slot)?.placement;
      expect([
        placement("app/main.tsx#App"),
        placement("app/main.tsx#Counter"),
        placement("app/main.tsx#Dot"),
      ]).toEqual(["server", "client", "client"]);
      const code = new TextDecoder().decode(browser.cold.bytes);
      expect(code).toContain("DOT_SENTINEL");
      expect(code).not.toContain("SERVER_ONLY_SENTINEL");
    });

    test("is delivered with the route level that reads it from a module-scope cell", async () => {
      // Module-scope JSX places every component that imports its module on the client. The component the cell names imports nothing, so only the value
      // read places it. The shell imports neither and stays on the server.
      const { browser, plan } = await compileUiProject(
        [
          { path: "app/dot.tsx", source: `export function Dot() { return <i>DOT_SENTINEL</i>; }` },
          {
            path: "app/cells.tsx",
            source: `import { Dot } from "./dot";
          export const cell = () => <Dot />;`,
          },
          {
            path: "app/home.tsx",
            source: `import { cell } from "./cells";
          export function Home() { return <p>{cell()}</p>; }`,
          },
          {
            path: "app/shell.tsx",
            source: `export function Shell(props: { children?: unknown }) {
          return <main><h1>SERVER_ONLY_SENTINEL</h1>{props.children}</main>; }`,
          },
          {
            path: "app/main.tsx",
            source: `import { createRouter } from "@solidjs/router";
          import { Home } from "./home";
          import { Shell } from "./shell";
          const Router = createRouter({ routes: [{ path: "/", component: Shell, children: [{ path: "/", component: Home }] }] });
          export default function App() { return <Router>{(props) => props.children}</Router>; }`,
          },
        ],
        undefined,
        true,
      );
      const placement = (slot: string) =>
        plan.sites.find((site) => site.server?.declarationSlot === slot)?.placement;
      expect([
        placement("app/shell.tsx#Shell"),
        placement("app/home.tsx#Home"),
        placement("app/dot.tsx#Dot"),
      ]).toEqual(["server", "client", "client"]);
      const code = new TextDecoder().decode(browser.cold.bytes);
      expect(code).toContain("DOT_SENTINEL");
      expect(code).not.toContain("SERVER_ONLY_SENTINEL");
    });
  });

  test("refuses a mixed file's module scope binding that only a server component reads", async () => {
    await expect(
      compileUiProject(
        [
          {
            path: "app/main.tsx",
            source: `import { createSignal } from "solid-js";
      const serverSecret = "SERVER_ONLY_SENTINEL";
      const initial = "draft";
      export function Editor() { const [value, setValue] = createSignal(initial);
        return <button onClick={() => setValue("changed")}>{value()}</button>; }
      export default function App() { return <main>{serverSecret}<Editor /></main>; }`,
          },
        ],
        undefined,
        true,
      ),
    ).rejects.toMatchObject({
      code: "KST_ISLAND_MODULE_SCOPE_UNSUPPORTED",
      fault: "user",
      repair: { id: "move-island-scope-code" },
      params: { reason: "unused-scope-binding", slot: "app/main.tsx#<module-scope>" },
    });
  });

  test("admits a mixed file's module scope that only its client component reads", async () => {
    const { browser, server, plan } = await compileUiProject(
      [
        {
          path: "app/operations.ts",
          source: `import { GET } from "@solidjs/web/server-functions";
export const readValue = GET(async (): Promise<number> => {
          "use server"; return 1; });
        export async function increment(amount: number): Promise<number> {
          "use server"; return amount + 1; }`,
        },
        {
          path: "app/main.tsx",
          source: `import { createSignal } from "solid-js";
        import { action, query, useAction } from "@solidjs/router";
        import { createOptimisticView, withLiveRefresh, withOptimism } from "karst/reactive-data";
        import { readValue, increment } from "./operations";
        const value = withLiveRefresh(query(readValue, "value"));
        const write = withOptimism(action(increment, "write"), { updates: [
          { query: value, args: (_args) => [], predict: ([amount]) => [{ op: "add", by: amount }] },
        ] });
        export function Editor() { const [draft, setDraft] = createSignal(0);
          const view = createOptimisticView(value, () => []);
          const run = useAction(write);
          return <button onClick={() => { setDraft(draft() + 1); void run(draft()); }}>
            {view.value()} {draft()}</button>; }
        export default function App() { return <main><p>SERVER_ONLY_SENTINEL</p><Editor /></main>; }`,
        },
      ],
      undefined,
      true,
    );
    expect(plan.entry.client).toBeNull();
    expect(
      plan.sites.find((site) => site.server?.declarationSlot === "app/main.tsx#App")?.placement,
    ).toBe("server");
    const code = new TextDecoder().decode(browser.cold.bytes);
    expect(code).toContain("app/main.tsx#<module-scope>");
    expect(code).toContain("app/main.tsx#Editor");
    expect(code).not.toContain("SERVER_ONLY_SENTINEL");
    expect(code).not.toContain("app/main.tsx#App");
    expect(
      [...server.ownerModules.values()]
        .map((module) => new TextDecoder().decode(module.bytes))
        .join("\n"),
    ).toContain("SERVER_ONLY_SENTINEL");
  });

  test("refuses an unrelated server binding in a selected client module scope", async () => {
    await expect(
      compileUiProject(
        [
          {
            path: "app/main.tsx",
            source: `import { Editor } from "./editor";
        export default function App() { return <main><Editor /></main>; }`,
          },
          {
            path: "app/editor.tsx",
            source: `import { createSignal } from "solid-js";
        const serverSecret = "SERVER_ONLY_SENTINEL";
        const initial = "draft";
        export function Editor() { const [value, setValue] = createSignal(initial);
          return <button onClick={() => setValue("changed")}>{value()}</button>; }`,
          },
        ],
        undefined,
        true,
      ),
    ).rejects.toMatchObject({
      code: "KST_ISLAND_MODULE_SCOPE_UNSUPPORTED",
      fault: "user",
      repair: { id: "move-island-scope-code" },
      params: { reason: "unused-scope-binding", slot: "app/editor.tsx#<module-scope>" },
    });
  });

  test("refuses an unproved module initializer side effect", async () => {
    await expect(
      compileUiProject(
        [
          {
            path: "app/main.tsx",
            source: `import { Editor } from "./editor";
        export default function App() { return <main><Editor /></main>; }`,
          },
          {
            path: "app/editor.tsx",
            source: `import { createSignal } from "solid-js";
        globalThis.__serverOnlySideEffect = "SERVER_ONLY_SENTINEL";
        const initial = "draft";
        export function Editor() { const [value, setValue] = createSignal(initial);
          return <button onClick={() => setValue("changed")}>{value()}</button>; }`,
          },
        ],
        undefined,
        true,
      ),
    ).rejects.toMatchObject({
      code: "KST_ISLAND_MODULE_SCOPE_UNSUPPORTED",
      fault: "user",
      repair: { id: "move-island-scope-code" },
      params: { reason: "scope-side-effect", slot: "app/editor.tsx#<module-scope>" },
    });
  });

  describe("an island file's effect import", () => {
    const island = (head: string) => ({
      path: "app/editor.tsx",
      source: `import { createSignal } from "solid-js";
        ${head}
        export function Editor() { const [value, setValue] = createSignal("draft");
          return <button onClick={() => setValue("changed")}>{value()}</button>; }`,
    });
    const page = {
      path: "app/main.tsx",
      source: `import { Editor } from "./editor";
        export default function App() { return <main><Editor /></main>; }`,
    };

    test("of a file with declarations alone is admitted and selects nothing", async () => {
      const { browser } = await compileUiProject(
        [
          page,
          island('import "./constants";'),
          { path: "app/constants.ts", source: 'export const X = "CONSTANT_SENTINEL";' },
        ],
        undefined,
        true,
      );
      const code = new TextDecoder().decode(browser.cold.bytes);
      expect(code).toContain("app/constants.ts#<module-scope>");
      expect(code).not.toContain("CONSTANT_SENTINEL");
    });

    test("on a whole-page client document ships the file, as CSR does", async () => {
      const { browser, plan } = await compileUiProject(
        [
          {
            path: "app/main.tsx",
            source: `import { createSignal } from "solid-js";
        import "./constants";
        export default function App() { const [value, setValue] = createSignal("draft");
          return <button onClick={() => setValue("changed")}>{value()}</button>; }`,
          },
          { path: "app/constants.ts", source: 'export const X = "CONSTANT_SENTINEL";' },
        ],
        undefined,
        true,
      );
      expect(plan.entry.client).not.toBeNull();
      expect(new TextDecoder().decode(browser.cold.bytes)).toContain("CONSTANT_SENTINEL");
    });

    test("of a file with no scope code is admitted", async () => {
      const { browser } = await compileUiProject(
        [
          page,
          island('import "./comp";'),
          { path: "app/comp.tsx", source: "export function Comp() { return <i>c</i>; }" },
        ],
        undefined,
        true,
      );
      expect(new TextDecoder().decode(browser.cold.bytes)).not.toContain('_$define("app/comp.tsx');
    });

    test("of a file with a statement refuses", async () => {
      await expect(
        compileUiProject(
          [
            page,
            island('import "./fx";'),
            { path: "app/fx.ts", source: "globalThis.__fx = 1;\nexport {};" },
          ],
          undefined,
          true,
        ),
      ).rejects.toMatchObject({
        code: "KST_ISLAND_MODULE_SCOPE_UNSUPPORTED",
        params: { reason: "scope-side-effect", slot: "app/fx.ts#<module-scope>" },
      });
    });

    test("through a file with none of its own still reaches the statement", async () => {
      await expect(
        compileUiProject(
          [
            page,
            island('import "./relay";'),
            { path: "app/relay.ts", source: 'import "./fx";\nexport {};' },
            { path: "app/fx.ts", source: "globalThis.__fx = 1;\nexport {};" },
          ],
          undefined,
          true,
        ),
      ).rejects.toMatchObject({
        code: "KST_ISLAND_MODULE_SCOPE_UNSUPPORTED",
        params: { reason: "scope-side-effect", slot: "app/fx.ts#<module-scope>" },
      });
    });

    test("a top-level control statement in the file refuses", async () => {
      await expect(
        compileUiProject(
          [page, island("if (globalThis.__flag) { globalThis.__other = 1; }")],
          undefined,
          true,
        ),
      ).rejects.toMatchObject({
        code: "KST_ISLAND_MODULE_SCOPE_UNSUPPORTED",
        params: { reason: "scope-side-effect", slot: "app/editor.tsx#<module-scope>" },
      });
    });
  });

  test("admits a whole-page client document's module scope as CSR does", async () => {
    // Nothing is server-owned: the same source served without SSR ships this whole module, so an
    // unread binding and a module initializer side effect are admitted, not refused.
    const { browser, plan } = await compileUiProject(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal } from "solid-js";
      const host = (globalThis as { process?: unknown }).process;
      (globalThis as { __scopeProbe?: unknown }).__scopeProbe = host;
      const probe = "module-scope";
      export default function App() { const [value, setValue] = createSignal(probe);
        return <button onClick={() => setValue("changed")}>{value()}</button>; }`,
        },
      ],
      undefined,
      true,
    );
    expect(plan.entry.client?.declarationSlot).toBe(plan.entry.server.declarationSlot);
    const cold = new TextDecoder().decode(browser.cold.bytes);
    // The whole entry is client owned: the browser keeps its native root.
    expect(cold).toContain(plan.entry.server.declarationSlot);
    expect(cold).toContain("app/main.tsx#<module-scope>");
  });

  test("imports only the selected client's bindings from a shared import statement", async () => {
    const compiled = await compileUiProject(
      [
        {
          path: "app/main.tsx",
          source: `import { createSignal, createMemo, Loading } from "solid-js";
      export function Editor() { const [value, setValue] = createSignal("draft");
        return <button onClick={() => setValue("changed")}>{value()}</button>; }
      export default function App() { const label = createMemo(() => "SERVER_ONLY_SENTINEL");
        return <main><p>{label()}</p><Loading fallback={<i>wait</i>}><Editor /></Loading></main>; }`,
        },
      ],
      undefined,
      true,
    );
    const code = new TextDecoder().decode(compiled.browser.cold.bytes);
    const header = code.split("\n").filter((line) => line.startsWith("import "));
    expect(header.join("\n")).toContain("createSignal");
    expect(header.join("\n")).not.toMatch(/\b(createMemo|Loading)\b/u);
    expect(code).not.toContain("SERVER_ONLY_SENTINEL");
    expect(compiled.plan.sites.some((site) => site.placement === "server")).toBe(true);
  });
});
