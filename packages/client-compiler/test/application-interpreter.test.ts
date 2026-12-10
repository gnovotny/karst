import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import {
  admittedNativeClientInput,
  clientRevisionClaimOwnerV1,
  emitPreparedRevisionImageV1,
  materializeClientRevisionPublicationOwnerV1,
  prepareRevisionImageV1,
} from "../../authoring/src/client-revision-core";
import {
  clientInputForRevision,
  moduleScopeEmissionForDeclaration,
} from "../src/compile/client-input";
import {
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  asReleaseImageId,
  nativeServerReferenceIdOf,
  nativeCallableKeyOf,
  nativeDirectiveBindingName,
  admitPatchManifest,
  type NativeServerIdentitiesV1,
  clientDataUrl,
  authoredSiteRosterContentIdV1,
} from "@karst/atlas";
import { decodeNfSuccessorV1, encodeNfSuccessorV1, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import {
  issuedRecordOfPreparedV1,
  issueInterpretedSuccessorV1,
} from "../../project-service/src/interpreted-successor-issuer";
import type { PreparedNfRecord } from "@karst/nf-interpreter";
import { emitRevision } from "../src/compile/emit-revision";
import { compileRevisionChunks } from "../src/compile/emit-revision-core";
import {
  prepareNfRecordCold,
  nfResolutionOfProject,
  nfUnitHeldSiteRows,
} from "@karst/nf-interpreter";
import {
  clientHostBindingOf,
  clientModuleCandidatesOf,
  clientModuleTransportOf,
  clientOwnershipOf,
  clientSiteRowsByModuleOf,
  clientTransportIndexOf,
  planApplicationClient,
  prepareApplicationClient,
} from "../src/compile/application-interpreter";
import type { EmitRevisionInput, NativeRouterQueryStub } from "../src/compile/contracts";
import {
  frozenClientLibraryFixture,
  testEcosystemBundleBuilder,
} from "./frozen-client-library-fixture";
import { deriveProject, normalizeOptionsForDerive } from "../../authoring/src/project-derive";
import { clientEcosystemBuilderFixture } from "../../authoring/test/fixtures";
import { interpretedClientData as clientData } from "./native-browser-differential";
import { newChromeContext } from "./shared-chrome";
// @ts-expect-error untyped test memory server.
import { serveMemory } from "./differential/serve.mjs";
import { interpretedClientTransportOfLaneInputV1 } from "../src/compile/interpreted-client-transport";
import type { InterpretedClientTransportV1 } from "../src/compile/interpreted-client-transport";

const projectId = `npr2_b3:${"a".repeat(32)}` as const;
const defaults = {
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
} as const;
const configuration = { ...defaults, ssr: false, candidateDiscoveryMode: "nf" } as const;
const vehicle = { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true };
const projectOf = (files: Record<string, string>) =>
  normalizeProjectModules(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    vehicle,
  );
const rosterOf = (project: Awaited<ReturnType<typeof projectOf>>) =>
  deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "application",
    walEpoch: "epoch",
    seq: 0,
    projectId,
  });
const libraryIds = (specifier: string) => `b3:lib-${specifier}`;
/** The coded refusal `run` throws. */
const refusal = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a coded refusal");
};
/** `input` with its NF record planned the way the producer plans it. */
function withInterpreted(
  input: EmitRevisionInput,
  project: Awaited<ReturnType<typeof projectOf>>,
): EmitRevisionInput {
  const plan = planApplicationClient({
    project,
    defaults,
    ssr: false,
    entry: input.entryCarrier ?? input.entry,
  });
  return plan === undefined
    ? input
    : {
        ...input,
        interpretedClient: {
          slots: plan.slots,
          prepare: (ids) => plan.prepare(ids, interpretedClientTransportOfLaneInputV1(input)),
        },
      };
}
/**
 * `input` with the release table its native data would carry (`nativeServerIdentitiesV1`): each
 * admitted reference under its callable key, and each managed Router action.
 */
function withReleaseTable(
  input: EmitRevisionInput,
  references: readonly (Parameters<typeof nativeCallableKeyOf>[0] & {
    readonly serverReferenceId: string;
  })[],
  actions: readonly NativeServerIdentitiesV1["actions"][number][] = [],
): EmitRevisionInput {
  return {
    ...input,
    nativeServerIdentities: {
      revision: 2,
      callables: references
        .map((row) => ({
          callableKey: nativeCallableKeyOf(row),
          serverReferenceId: row.serverReferenceId,
        }))
        .sort((left, right) => (left.callableKey < right.callableKey ? -1 : 1)),
      actions: actions.map((row) => ({
        actionProjectionId: row.actionProjectionId,
        declarationSiteId: row.declarationSiteId,
        serverReferenceId: row.serverReferenceId,
      })),
      queries: [],
      routes: [],
      optimisticMappings: [],
    },
  };
}
/** Count work events (name -> total) while `run` executes. */
async function counted<T>(
  run: () => Promise<T>,
): Promise<{ value: T; counts: ReadonlyMap<string, number> }> {
  const counts = new Map<string, number>();
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
    count: (name: string, value = 1) => {
      counts.set(name, (counts.get(name) ?? 0) + value);
    },
    span: () => {},
    mark: () => {},
  };
  try {
    return { value: await run(), counts };
  } finally {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  }
}

/**
 * The admitted cold image of `project` with its interpreted record, served as files; `/index.html`
 * boots it and sets `ready`, or `failure`, and collects reports in `reports`.
 */
async function coldImageFiles(project: Awaited<ReturnType<typeof projectOf>>) {
  await prepareRevisionImageV1({
    project,
    projectId,
    authoredSiteRoster: rosterOf(project),
    admissionConfiguration: configuration,
  });
  const input = clientInputForRevision({
    routing: undefined,
    project,
    projectId,
    authoredSiteRoster: rosterOf(project),
  });
  const library = await frozenClientLibraryFixture();
  const emitted = await emitRevision(
    withInterpreted(input, project),
    Object.assign(
      async () => {
        throw new Error("unexpected ecosystem build");
      },
      { library },
    ),
  );
  const prepared = emitted.interpreted!;
  const manifest = {
    imageId: emitted.cold.hash,
    projectId,
    library: [{ url: library.url, hash: library.hash }],
    cold: { url: emitted.cold.url, hash: emitted.cold.hash },
    entry: input.entry,
    ecosystemTouched: [...emitted.ecosystemTouched],
    authoredImportTables: emitted.authoredImportTables,
    projectNamespaces: emitted.projectNamespaces,
    interpreted: { record: { url: clientDataUrl(prepared.id), hash: prepared.id } },
  };
  const files: Record<string, string | Buffer> = {
    [library.url]: Buffer.from(library.bytes),
    [emitted.cold.url]: Buffer.from(emitted.cold.bytes),
    ...clientData(prepared),
    "/index.html": `<div id="root"></div><script type="module">import * as library from ${JSON.stringify(library.url)}; globalThis.platform=library; const refusal = async () => ({ok:false,code:"KST_SERVER_TRANSPORT_UNAVAILABLE",fault:"system",repair:{id:"retry-after",params:{}}}); globalThis.reports=[]; globalThis.boot=library.bootClientRevision(${JSON.stringify(manifest)}, {mount:document.getElementById("root"),importModule:(url)=>import(url),moduleBroker:{importServed:(ref)=>import(ref.url),importAuthored:()=>{throw Error("unexpected")}},invocation:{accept:refusal,acceptServerReference:refusal},report:(d)=>reports.push(d)}).then(()=>{globalThis.ready=true}).catch(e=>{globalThis.failure=String(e.stack??JSON.stringify(e))});</script>`,
  };
  return { emitted, files };
}

describe("interpreted client admission and delivery", () => {
  it(
    "registers the genuine admitted server transport scope without an application client caller",
    { timeout: 60_000 },
    async () => {
      const project = await projectOf({
        "app/main.tsx": "export default function App() { return <p>application</p>; }",
        "app/server.ts":
          'export function load() { "use server"; return "server-body-must-not-run"; }',
      });
      const declaration = project.files
        .find((row) => row.path === "app/server.ts")!
        .nf.children.find((row) => row.kind === "FuncDecl")!;
      const pins = {
        programId: "program:transport-scope",
        activationId: "activation:transport-scope",
      };
      const callableVersion = declaration.id;
      const serverReferenceId = nativeServerReferenceIdOf({
        callableId: "app/server.ts#load",
        callableVersion,
        transport: "operation",
        ...pins,
      });
      const admittedServerReferences = {
        pins,
        references: [
          {
            serverReferenceId,
            transport: "operation" as const,
            callableId: "app/server.ts#load",
            declarationId: declaration.id,
            callableVersion,
            modulePath: "app/server.ts",
            exportName: "load",
          },
        ],
        bindings: [{ modulePath: "app/server.ts", exportName: "load", serverReferenceId }],
        occurrences: [
          {
            declarationId: declaration.id,
            ownerId: serverReferenceId,
            occurrence: declaration.id,
            callableId: "app/server.ts#load",
            operationVersion: callableVersion,
          },
        ],
      };
      for (const executor of ["esm", "interpreter"] as const) {
        const input = withReleaseTable(
          clientInputForRevision({
            routing: undefined,
            project,
            projectId,
            authoredSiteRoster: rosterOf(project),
            admittedServerReferences,
          }),
          admittedServerReferences.references,
        );
        const scope = input.declarations.find((row) => row.def === "app/server.ts#<module-scope>");
        expect(scope).toBeDefined();
        const stub = input.declarations.find(
          (row) => row.admittedServerStub !== undefined,
        )!.admittedServerStub!;
        expect(moduleScopeEmissionForDeclaration(scope!)?.recordNames).toEqual([
          { authored: "load", emitted: stub.emittedName, live: false },
        ]);
        expect(scope!.admittedServerUses).toEqual([stub]);
        expect(scope!.source).toBe("");
        const library = await frozenClientLibraryFixture();
        const emitted = await emitRevision(
          executor === "interpreter" ? withInterpreted(input, project) : input,
          Object.assign(
            async () => {
              throw new Error("unexpected ecosystem build");
            },
            { library },
          ),
        );
        const code = new TextDecoder().decode(emitted.cold.bytes);
        if (executor === "esm") {
          expect(code).toContain("app/server.ts#<module-scope>");
          expect(code).toContain(stub.emittedName);
          expect(code).not.toContain("server-body-must-not-run");
          expect(emitted.interpreted).toBeUndefined();
        } else {
          // Interpreted: no JS for the module; its unit carries the operation row. The image id,
          // not the cold module, names the record.
          expect(code).not.toContain("app/server.ts#<module-scope>");
          expect(
            emitted
              .interpreted!.units.get("app/server.ts")!
              .unit.operations.map((row) => row.serverReferenceId),
          ).toEqual([serverReferenceId]);
          expect(code).not.toContain(emitted.interpreted!.id);
        }
      }
      const unadmitted = clientInputForRevision({
        routing: undefined,
        project,
        projectId,
        authoredSiteRoster: rosterOf(project),
      });
      expect(
        unadmitted.declarations.some((row) => row.def === "app/server.ts#<module-scope>"),
      ).toBe(false);
    },
  );

  it("authenticated defaults refuse interpreted rendering before SSR emission, including a native importer", async () => {
    const project = await projectOf({
      "app/main.tsx":
        '"use esm"; import { Panel } from "./panel"; export default function App() { return <Panel/>; }',
      "app/panel.tsx": "export function Panel() { return <p>interpreted</p>; }",
    });
    await expect(
      prepareRevisionImageV1({
        project,
        projectId,
        authoredSiteRoster: rosterOf(project),
        admissionConfiguration: { ...configuration, ssr: true },
      }),
    ).rejects.toMatchObject({
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
      diagnostics: [
        expect.objectContaining({ modulePath: "app/panel.tsx", reason: "unsupported-projection" }),
      ],
    });
  });

  it('SSR on a split default refuses an interpreted rendered page with its "use esm" repair; "use esm" passes', async () => {
    const split = {
      defaultExecutor: { client: "interpreter", server: "esm" },
      interpreterProfile: "relaxed",
    } as const;
    const page = "export default function App() { return <p>page</p>; }";
    const interpreted = await projectOf({ "app/main.tsx": page });
    expect(
      refusal(() =>
        planApplicationClient({
          project: interpreted,
          defaults: split,
          ssr: true,
          entry: "app/main.tsx#App",
        }),
      ),
    ).toMatchObject({
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
      diagnostics: [
        expect.objectContaining({
          modulePath: "app/main.tsx",
          reason: "unsupported-projection",
          repair: {
            id: "choose-supported-execution-profile",
            params: expect.objectContaining({
              projection: "ssr",
              modulePath: "app/main.tsx",
              setting: "execution.defaultExecutor",
              value: "esm",
              directive: "use esm",
              replacement: expect.stringContaining("defaultExecutor"),
            }),
          },
        }),
      ],
    });
    const esm = await projectOf({ "app/main.tsx": `"use esm"; ${page}` });
    expect(
      planApplicationClient({
        project: esm,
        defaults: split,
        ssr: true,
        entry: "app/main.tsx#App",
      }),
    ).toBeUndefined();
  });

  it("SSR reach follows a side-effect import and skips a type-only one", async () => {
    const entry =
      '"use esm"; import "./setup"; import type { Row } from "./types"; export default function App() { const row: Row = { id: 1 }; return <p>{row.id}</p>; }';
    const project = await projectOf({
      "app/main.tsx": entry,
      "app/setup.ts": 'console.log("setup");',
      "app/types.ts": "export type Row = { id: number };",
    });
    expect(
      refusal(() =>
        planApplicationClient({ project, defaults, ssr: true, entry: "app/main.tsx#App" }),
      ),
    ).toMatchObject({
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
      diagnostics: [
        expect.objectContaining({ modulePath: "app/setup.ts", reason: "unsupported-projection" }),
      ],
    });
    const typeOnly = await projectOf({
      "app/main.tsx": entry.replace('import "./setup"; ', ""),
      "app/types.ts": "export type Row = { id: number };",
    });
    expect(
      planApplicationClient({
        project: typeOnly,
        defaults,
        ssr: true,
        entry: "app/main.tsx#App",
      }),
    ).toBeUndefined();
  });

  it("SSR reach stops at a module-level server directive", async () => {
    const project = await projectOf({
      "app/main.tsx":
        '"use esm"; import { load } from "./server"; export default function App() { void load; return <p>app</p>; }',
      "app/server.ts":
        '"use server"; import "./setup"; async function read() { return 1; } export const load = read;',
      "app/setup.ts": 'console.log("server setup");',
    });
    expect(
      planApplicationClient({ project, defaults, ssr: true, entry: "app/main.tsx#App" }),
    ).toBeUndefined();
  });

  it("explicit native SSR entry may import an interpreted function-level server transport", async () => {
    const project = await projectOf({
      "app/main.tsx":
        '"use esm"; import { load } from "./server"; export default function App() { return <button onClick={() => load()}>load</button>; }',
      "app/server.ts": 'export function load() { "use server"; return 7; }',
    });
    expect(
      planApplicationClient({ project, defaults, ssr: true, entry: "app/main.tsx#App" }),
    ).toBeUndefined();
  });

  it("gives an interpreted function-level server import one transport binding", async () => {
    const project = await projectOf({
      "app/main.tsx":
        'import { load } from "./server"; export default function App() { return <button onClick={() => load()}>load</button>; }',
      "app/server.ts": 'export function load() { "use server"; return 7; }',
    });
    const prepared = prepareApplicationClient({
      project,
      defaults,
      ssr: false,
      entry: "app/main.tsx#App",
      installedLibraryIdOf: libraryIds,
    });
    expect(prepared?.manifest.crossHostLinks).toEqual([
      expect.objectContaining({
        importingModulePath: "app/main.tsx",
        localName: "load",
        serverModulePath: "app/server.ts",
        serverLocalName: "load",
      }),
    ]);
    expect(prepared?.record.externalTargets).toEqual([]);
  });

  it("native SSR compilation leaves unreachable interpreted browser owners inert", async () => {
    const project = await projectOf({
      "app/main.tsx":
        '"use esm"; export default function App() { return <p>native rendering</p>; }',
      "app/browser.tsx": "export function BrowserOnly() { return <p>browser only</p>; }",
    });
    const plain = clientInputForRevision({
      routing: undefined,
      project,
      projectId,
      authoredSiteRoster: rosterOf(project),
    });
    const plan = planApplicationClient({
      project,
      defaults,
      ssr: true,
      entry: plain.entryCarrier ?? plain.entry,
    })!;
    expect(plan.slots.has("app/browser.tsx#BrowserOnly")).toBe(true);
    const input = {
      ...plain,
      interpretedClient: {
        slots: plan.slots,
        prepare: (ids: (specifier: string) => string | undefined) =>
          plan.prepare(ids, interpretedClientTransportOfLaneInputV1(plain)),
      },
    };
    const library = await frozenClientLibraryFixture();
    const builder = Object.assign(
      async () => {
        throw new Error("unexpected ecosystem build");
      },
      { library },
    );
    const compiled = await compileRevisionChunks(input, library, builder, undefined, {
      target: "ssr",
      specifierUrls: new Map([
        ["solid-js", "solid-js"],
        ["@solidjs/web", "@solidjs/web"],
      ]),
    });
    // The interpreted owner enters no compile job in either projection.
    expect(compiled.chunks.filter((chunk) => chunk.ownerPath === "app/browser.tsx")).toEqual([]);
    expect(compiled.chunks.find((chunk) => chunk.slot === "app/main.tsx#App")?.code).toContain(
      "native rendering",
    );
  });

  it('admits JavaScript\'s own "use strict" in an interpreted client module', async () => {
    const project = await projectOf({
      "app/main.tsx": '"use strict"; export default function App() { return <p/>; }',
    });
    expect(
      planApplicationClient({
        project,
        defaults,
        ssr: false,
        entry: "app/main.tsx#App",
      })?.slots.has("app/main.tsx#App"),
    ).toBe(true);
  });

  it("refuses a strict client while allowing source-local ESM escape", async () => {
    const project = await projectOf({
      "app/main.tsx": '"use strict-profile"; export default function App() { return <p/>; }',
    });
    expect(
      refusal(() =>
        planApplicationClient({ project, defaults, ssr: false, entry: "app/main.tsx#App" }),
      ),
    ).toMatchObject({
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
      diagnostics: [expect.objectContaining({ reason: "unsupported-projection" })],
    });
    const native = await projectOf({
      "app/main.tsx":
        '"use esm"; "use strict-profile"; export default function App() { return <p/>; }',
    });
    expect(
      planApplicationClient({
        project: native,
        defaults,
        ssr: false,
        entry: "app/main.tsx#App",
      }),
    ).toBeUndefined();
  });

  it("boots an entirely interpreted entry through the admitted cold image and shares native context, signals and live module data", async () => {
    const project = await projectOf({
      "app/native.ts":
        '"use esm"; import { interpretedChange } from "./helper"; import { createContext } from "solid-js"; export const Context = createContext("missing"); export const live = { value: 4 }; export function change() { interpretedChange(live); }',
      "app/helper.ts":
        "export function interpretedChange(value: { value: number }) { value.value += 1; }",
      "app/main.tsx":
        'import { createSignal, useContext } from "solid-js"; import { Context, live, change } from "./native"; function Child() { return <span id="context">{useContext(Context)}</span>; } export default function App() { const [count, setCount] = createSignal(0); return <Context value="exact"><div><Child/><button id="add" onClick={() => { change(); setCount(count() + 1); }}>add</button><span id="count">{count()}</span><span id="live">{live.value}</span></div></Context>; }',
    });
    const { emitted, files } = await coldImageFiles(project);
    const coldText = new TextDecoder().decode(emitted.cold.bytes);
    // No interpreted JavaScript: the entry and helper arrive as units named by the record.
    expect(coldText).not.toContain("value.value += 1");
    const prepared = emitted.interpreted!;
    expect([...prepared.units.keys()].sort()).toEqual(["app/helper.ts", "app/main.tsx"]);
    const library = await frozenClientLibraryFixture();
    expect(
      prepared.record.hostBindings.every((row) => row.installedLibraryId === library.hash),
    ).toBe(true);
    const server = await serveMemory({ files });
    const context = await newChromeContext();
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${server.origin}/index.html`);
      await page.waitForFunction(
        () => Reflect.get(globalThis, "ready") || Reflect.get(globalThis, "failure"),
      );
      expect(await page.evaluate(() => Reflect.get(globalThis, "failure"))).toBeUndefined();
      expect({
        errors,
        reports: await page.evaluate(() => Reflect.get(globalThis, "reports")),
        html: await page.locator("#root").innerHTML(),
      }).toMatchObject({ errors: [], reports: [], html: expect.stringContaining('id="context"') });
      expect(await page.locator("#context").textContent()).toBe("exact");
      expect(await page.locator("#count").textContent()).toBe("0");
      await page.locator("#add").click();
      expect({
        errors,
        reports: await page.evaluate(() => Reflect.get(globalThis, "reports")),
      }).toEqual({ errors: [], reports: [] });
      expect(await page.locator("#count").textContent()).toBe("1");
      // The object is the same installed native value; an authored event sees its mutation.
      await page.locator("#add").click();
      expect(await page.locator("#count").textContent()).toBe("2");
      expect(
        await page.evaluate(() => {
          const port = Reflect.get(globalThis, "platform").installedClientImagePort;
          const image = port.current();
          const value = port.resolveExport(image.installation, "app/native.ts", "live");
          return value.read().value;
        }),
      ).toBe(6);
      expect(errors).toEqual([]);
      expect(await page.evaluate(() => Reflect.get(globalThis, "reports"))).toEqual([]);
    } finally {
      await context.close();
      await server.close();
    }
  });

  it('binds an interpreted module\'s default imports of "use esm" components as its named ones', async () => {
    const project = await projectOf({
      "app/a.tsx": '"use esm"; const A = () => <b id="a">a</b>; export default A;',
      "app/b.tsx": '"use esm"; export default function B() { return <b id="b">b</b>; }',
      "app/c.tsx": '"use esm"; export const C = () => <b id="c">c</b>;',
      "app/main.tsx":
        'import A from "./a"; import B from "./b"; import { C } from "./c"; export default function App() { return <p><A/><B/><C/></p>; }',
    });
    const { emitted, files } = await coldImageFiles(project);
    expect([...emitted.interpreted!.units.keys()]).toEqual(["app/main.tsx"]);
    const server = await serveMemory({ files });
    const context = await newChromeContext();
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${server.origin}/index.html`);
      await page.waitForFunction(
        () => Reflect.get(globalThis, "ready") || Reflect.get(globalThis, "failure"),
      );
      expect(await page.evaluate(() => Reflect.get(globalThis, "failure"))).toBeUndefined();
      expect({
        errors,
        reports: await page.evaluate(() => Reflect.get(globalThis, "reports")),
        rendered: await page
          .locator("#root p")
          .evaluate((p) => [...p.children].map((child) => child.outerHTML).join("")),
      }).toEqual({
        errors: [],
        reports: [],
        rendered: '<b id="a">a</b><b id="b">b</b><b id="c">c</b>',
      });
    } finally {
      await context.close();
      await server.close();
    }
  });

  it("measures a 1,000-row admitted browser initialization, events and corresponding record update", async () => {
    const source =
      'import { createSignal } from "solid-js"; const rows = Array.from({ length: 1000 }, (_, i) => i); export default function App() { const [count, setCount] = createSignal(0); return <section title="before"><button id="add" onClick={() => setCount(count() + 1)}>add</button><span id="count">{count()}</span><ul>{rows.map(row => <li>{row}:{count()}</li>)}</ul></section>; }';
    const library = await frozenClientLibraryFixture();
    const builder = Object.assign(
      async () => {
        throw new Error("unexpected ecosystem build");
      },
      { library },
    );
    async function compile(text: string, seq: number) {
      const project = await projectOf({ "app/main.tsx": text });
      const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
        sessionId: "application",
        walEpoch: "epoch",
        seq,
        projectId,
      });
      await prepareRevisionImageV1({
        project,
        projectId,
        authoredSiteRoster: roster,
        admissionConfiguration: configuration,
      });
      const input = withInterpreted(
        clientInputForRevision({
          routing: undefined,
          project,
          projectId,
          authoredSiteRoster: roster,
        }),
        project,
      );
      const emitted = await emitRevision(input, builder);
      if (emitted.interpreted === undefined) throw new Error("NF record absent");
      return { input, emitted, roster, interpreted: emitted.interpreted };
    }
    const before = await compile(source, 0);
    const after = await compile(source.replace('title="before"', 'title="after"'), 1);
    const imageId = asReleaseImageId(after.emitted.cold.hash);
    const predecessorImageId = asReleaseImageId(before.emitted.cold.hash);
    const sourceTarget = certifiedSourceTargetV1({
      revision: 1,
      head: after.roster.head,
      rosterId: after.roster.rosterId,
      acceptedRevisionId: `apr2_b3:${"4".repeat(32)}`,
      acceptedTransitionId: `apt3_b3:${"5".repeat(32)}`,
      correspondenceId: `pci1_b3:${"7".repeat(32)}`,
    });
    // This fixture supplies certified delivery metadata directly. Use the distinct cold hashes
    // as execution-id stand-ins for this semantic edit; source-map-only transitions are separate.
    const recordRef = (prepared: PreparedNfRecord) => ({
      record: { url: clientDataUrl(prepared.id), hash: prepared.id },
    });
    const cold = {
      imageId: predecessorImageId,
      projectId,
      compilerExecutionId: before.emitted.cold.hash,
      library: [{ url: library.url, hash: library.hash }],
      cold: { url: before.emitted.cold.url, hash: before.emitted.cold.hash },
      entry: before.input.entry,
      ecosystemTouched: [],
      interpreted: recordRef(before.interpreted),
    };
    // The issuer's release answer against the cold record: only the changed unit, with accepted evidence.
    const held = new Set(before.interpreted.record.units.map((row) => row.unitId));
    const successor = new TextDecoder().decode(
      encodeNfSuccessorV1({
        abi: "nf-successor/6",
        projection: "client",
        basis: before.interpreted.id,
        record: {
          id: after.interpreted.id,
          bytes: after.interpreted.recordBytes,
          parts: after.interpreted.recordParts,
        },
        units: [...after.interpreted.units.values()]
          .filter((row) => !held.has(row.id))
          .map((row) => ({ id: row.id, bytes: row.bytes })),
        correspondence: {
          previous: before.interpreted.id,
          next: after.interpreted.id,
          step: "accepted",
          breaks: [],
        },
        binding: { kind: "release", revision: { imageId } },
      }),
    );
    const patch = {
      ...cold,
      imageId,
      predecessorImageId,
      compilerExecutionId: after.emitted.cold.hash,
      cold: { url: after.emitted.cold.url, hash: after.emitted.cold.hash },
      sourceTarget,
      removed: [],
      interpreted: recordRef(after.interpreted),
      // Every slot is interpreted, so the patch carries no ES module deltas.
      deltas: [],
      applicationPlan: currentClientApplicationPlanV1({
        revision: 1,
        sourceTarget,
        imageId,
        predecessorImageId,
        bindings: [],
        renames: [],
        disposals: [],
      }),
      signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageId, predecessorImageId),
    };
    admitPatchManifest(patch);
    // The release each delivery serves is its record's page-observation basis.
    // A client edit outside the carrier module keeps `versionId`; the client image names the successor.
    const VERSION = `b3:${"a".repeat(32)}`;
    const [V1, V2] = [
      { versionId: VERSION, clientImageId: predecessorImageId },
      { versionId: VERSION, clientImageId: imageId },
    ];
    const files: Record<string, string | Buffer> = {
      [library.url]: Buffer.from(library.bytes),
      [before.emitted.cold.url]: Buffer.from(before.emitted.cold.bytes),
      [after.emitted.cold.url]: Buffer.from(after.emitted.cold.bytes),
      ...clientData(before.interpreted),
    };
    files["/index.html"] =
      `<div id="root"></div><script type="module">import * as library from ${JSON.stringify(library.url)}; globalThis.platform=library; globalThis.reports=[]; const refusal = async () => ({ok:false,code:"KST_SERVER_TRANSPORT_UNAVAILABLE",fault:"system",repair:{id:"retry-after",params:{}}}); const ports={mount:document.getElementById("root"),importModule:url=>import(url),moduleBroker:{importServed:ref=>import(ref.url),importAuthored:()=>{throw Error("unexpected")}},invocation:{accept:refusal,acceptServerReference:refusal},report:d=>reports.push(d),release:${JSON.stringify(V1)},interpreted:{successor:async()=>new TextEncoder().encode(${JSON.stringify(successor)})}}; globalThis.observed=(selector)=>{const page=globalThis[Symbol.for("karst.runtime-observation.page")];const node=page.resolve(document.querySelector(selector));return {bases:page.bases(),basis:node.kind==="exact"?node.occurrence.basis:node};}; globalThis.sample=()=>library.clientUsageSnapshot(library.installedClientImagePort.current().installation._$clientStore); const start=performance.now(); library.bootClientRevision(${JSON.stringify(cold)},ports).then(()=>{globalThis.bootMs=performance.now()-start;globalThis.ready=true}); globalThis.update=async()=>{const start=performance.now();const handle=await library.bootClientRevision.applyPatch(${JSON.stringify(patch)},{...ports,release:${JSON.stringify(V2)}});const result={landed:handle.landed,failed:handle.failed};handle.commit();globalThis.updateMs=performance.now()-start;return result};</script>`;
    const server = await serveMemory({ files });
    const context = await newChromeContext();
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${server.origin}/index.html`);
      await page.waitForFunction(() => Reflect.get(globalThis, "ready"));
      expect(await page.locator("li").count()).toBe(1000);
      expect(await page.locator("#count").textContent()).toBe("0");
      const initialized = await page.evaluate(() => Reflect.get(globalThis, "sample")());
      const project = (release: typeof V1) => ({ kind: "project", ...release });
      expect(await page.evaluate(() => Reflect.get(globalThis, "observed")("section"))).toEqual({
        bases: [project(V1)],
        basis: project(V1),
      });
      for (let i = 0; i < 3; i += 1) await page.locator("#add").click();
      expect(await page.locator("#count").textContent()).toBe("3");
      expect(await page.locator("li").last().textContent()).toBe("999:3");
      const events = await page.evaluate(() => Reflect.get(globalThis, "sample")());
      const update = await page.evaluate(() => Reflect.get(globalThis, "update")());
      expect(update.failed).toEqual([]);
      // The edit is inside `App`: its entry slot keeps its key and the interpreter re-runs it in
      // place, so only the unit's module-scope slot re-lands.
      expect(update.landed).toEqual(["app/main.tsx#<module-scope>"]);
      expect(await page.locator("section").getAttribute("title")).toBe("after");
      expect(await page.locator("#count").textContent()).toBe("3");
      expect(await page.evaluate(() => Reflect.get(globalThis, "observed")("section"))).toEqual({
        bases: [project(V2)],
        basis: project(V2),
      });
      const updated = await page.evaluate(() => Reflect.get(globalThis, "sample")());
      expect(initialized).toEqual([
        { phase: "initialization", fuel: 1037, allocation: 3 },
        { phase: "read", fuel: 26055, allocation: 1 },
        { phase: "callback", fuel: 5000, allocation: 0 },
        { phase: "render", fuel: 57, allocation: 1 },
      ]);
      expect(events).toEqual([
        { phase: "initialization", fuel: 1037, allocation: 3 },
        { phase: "read", fuel: 104133, allocation: 1 },
        { phase: "callback", fuel: 5162, allocation: 0 },
        { phase: "render", fuel: 57, allocation: 1 },
      ]);
      expect(updated).toEqual([
        { phase: "initialization", fuel: 1037, allocation: 3 },
        { phase: "read", fuel: 130188, allocation: 2 },
        { phase: "callback", fuel: 10162, allocation: 0 },
        { phase: "render", fuel: 114, allocation: 2 },
      ]);
      expect(errors).toEqual([]);
      expect(await page.evaluate(() => Reflect.get(globalThis, "reports"))).toEqual([]);
    } finally {
      await context.close();
      await server.close();
    }
  });

  it("keeps an unchanged unit's URL and bytes across an unrelated edit, and its successor omits it", async () => {
    const library = await frozenClientLibraryFixture();
    const builder = Object.assign(
      async () => {
        throw new Error("unexpected ecosystem build");
      },
      { library },
    );
    const emit = async (label: string) => {
      const project = await projectOf({
        "app/main.tsx":
          'import { View } from "./view"; export default function App() { return <main><View/></main>; }',
        "app/view.tsx": `export function View() { return <p>${label}</p>; }`,
      });
      return (
        await emitRevision(
          withInterpreted(
            clientInputForRevision({
              routing: undefined,
              project,
              projectId,
              authoredSiteRoster: rosterOf(project),
            }),
            project,
          ),
          builder,
        )
      ).interpreted!;
    };
    const before = await emit("one");
    const after = await emit("two");
    const main = (prepared: PreparedNfRecord) => prepared.units.get("app/main.tsx")!;
    expect(clientDataUrl(main(after).id)).toBe(clientDataUrl(main(before).id));
    expect(Buffer.from(main(after).bytes).equals(Buffer.from(main(before).bytes))).toBe(true);
    expect(after.units.get("app/view.tsx")!.id).not.toBe(before.units.get("app/view.tsx")!.id);
    const target = issuedRecordOfPreparedV1(after);
    const basis = issuedRecordOfPreparedV1(before);
    const message = decodeNfSuccessorV1(
      issueInterpretedSuccessorV1({
        target,
        basis: { id: basis.id, roster: basis.roster },
        binding: { kind: "release", revision: { test: "unrelated-edit" } },
      }).bytes,
      { verify: "issuer" },
      (id) => (id === basis.id ? before.record : undefined),
    );
    expect(message.units.map((row) => row.id)).toEqual([after.units.get("app/view.tsx")!.id]);
    expect(message.record.value).toEqual(after.record);
  });

  it("issues no Babel compile job for an interpreted declaration", async () => {
    const project = await projectOf({
      "app/main.tsx":
        '"use esm"; import { View } from "./view"; export default function App() { return <main><View/></main>; }',
      "app/view.tsx": "export function View() { return <p>interpreted view</p>; }",
    });
    const input = withInterpreted(
      clientInputForRevision({
        routing: undefined,
        project,
        projectId,
        authoredSiteRoster: rosterOf(project),
      }),
      project,
    );
    expect(input.interpretedClient?.slots.has("app/view.tsx#View")).toBe(true);
    const library = await frozenClientLibraryFixture();
    const builder = Object.assign(
      async () => {
        throw new Error("unexpected ecosystem build");
      },
      { library },
    );
    const native = clientInputForRevision({
      routing: undefined,
      project,
      projectId,
      authoredSiteRoster: rosterOf(project),
    });
    const all = await counted(() => compileRevisionChunks(native, library, builder));
    const { value: compiled, counts } = await counted(() =>
      compileRevisionChunks(input, library, builder),
    );
    // Every interpreted slot leaves the job set; the native entry still compiles.
    const nativeJobs = native.declarations.filter(
      (row) => !input.interpretedClient!.slots.has(row.def),
    ).length;
    expect(counts.get("client-executor.compile-jobs.declarations")).toBe(nativeJobs);
    expect(nativeJobs).toBeLessThan(all.counts.get("client-executor.compile-jobs.declarations")!);
    expect(compiled.chunks.some((chunk) => input.interpretedClient!.slots.has(chunk.slot))).toBe(
      false,
    );
    expect(compiled.chunks.find((chunk) => chunk.slot === "app/main.tsx#App")).toBeDefined();
    const emitted = await emitRevision(input, builder);
    const code = new TextDecoder().decode(emitted.cold.bytes);
    expect(code).not.toContain("interpreted view");
    expect(code).not.toContain(emitted.interpreted!.id);
  });
});

describe("compiled code of an interpreted image and the public environment", () => {
  const routing = { directory: "src/routes", pages: "files" as const };
  const router = (imports = "", options = "") =>
    'import { createRouter } from "@solidjs/router"; import { fileRoutes } from "@solidjs/router/fs"; ' +
    `import { pageRoutes } from "virtual:file-routes"; ${imports} export const Router = createRouter({ routes: fileRoutes(pageRoutes)${options} });`;
  const APP =
    'import { Router } from "./router"; export default function App() { return <main><Router /></main>; }';
  const HOME =
    'import { createSignal } from "solid-js"; export default function Home() { const [n, setN] = createSignal(0); return <h1><button id="add" onClick={() => setN(n() + 1)}>{n()}</button><b id="x">{import.meta.env.PUBLIC_X}</b></h1>; }';
  /** The starter shape: an authored Router over file pages, every module interpreted. */
  const starter = (over: Record<string, string> = {}): Record<string, string> => ({
    "src/router.ts": router(),
    "src/App.tsx": APP,
    "src/routes/index.tsx": HOME,
    ...over,
  });

  /** The installed Router, bundled from this package's dependencies: a page that runs. */
  async function installedRouter() {
    const library = await frozenClientLibraryFixture();
    const installedGraphIdentity = `b3:${"a".repeat(32)}` as const;
    const built = testEcosystemBundleBuilder(
      join(import.meta.dirname, ".."),
      installedGraphIdentity,
      [],
      true,
    );
    return Object.defineProperties(async (options: Parameters<typeof built>[0]) => built(options), {
      library: { value: library },
      installedGraphIdentity: { value: installedGraphIdentity },
    });
  }

  /**
   * What publication receives for `sources`: the production prepare, emit and link. `ecosystem`
   * defaults to the identity-only fixture, whose modules do not run.
   */
  async function published(sources: Record<string, string>, ecosystem?: unknown, seq = 0) {
    const files = Object.entries(sources).map(([path, source]) => ({ path, source }));
    const derived = await deriveProject(files, {
      routing,
      artifactPins: { programId: "environment", activationId: "environment" },
      projectScope: "environment",
    });
    const project = await normalizeProjectModules(files, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      ...normalizeOptionsForDerive(),
      routing,
    } as never);
    const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "application",
      walEpoch: "epoch",
      seq,
      projectId,
    });
    const prepared = await prepareRevisionImageV1({
      project,
      preferredModule: "src/App.tsx",
      projectId,
      authoredSiteRoster: roster,
      admissionConfiguration: { ...configuration, routing },
      admittedServerReferences: derived.nativeServerReferences,
      nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
      nativeRouterActions: derived.nativeRouterActions,
    } as never);
    const manifest = await emitPreparedRevisionImageV1(prepared, {
      clientEcosystemBuilder: ecosystem ?? (await clientEcosystemBuilderFixture()),
      ports: {
        publish: async (modules: readonly { hash: string }[]) => ({
          imageId: asReleaseImageId(modules[0]!.hash),
        }),
      },
    } as never);
    return {
      ...(await materializeClientRevisionPublicationOwnerV1(clientRevisionClaimOwnerV1(manifest)!)),
      roster,
    };
  }
  type Publication = Awaited<ReturnType<typeof published>>;
  type Ecosystem = Awaited<ReturnType<typeof installedRouter>>;

  /** The manifest a page boots `publication` from, and the files it fetches. */
  async function imageOf(publication: Publication, ecosystem: Ecosystem) {
    const prepared = publication.interpreted!.prepared;
    // The installed library module the image links: the builder's module for its roster.
    const libraries = [
      publication.library,
      await ecosystem({
        specifiers: publication.ecosystemTouched,
        dev: false,
        libraryUrl: publication.library.url,
        libraryHash: publication.library.hash,
      }),
    ];
    const manifest = {
      // The compiler execution id names the record too; the cold module alone does not.
      imageId: asReleaseImageId(publication.compilerExecutionId),
      compilerExecutionId: publication.compilerExecutionId,
      projectId,
      library: libraries.map(({ url, hash }) => ({ url, hash })),
      cold: { url: publication.cold!.url, hash: publication.cold!.hash },
      entry: publication.entry,
      ecosystemTouched: [...publication.ecosystemTouched],
      authoredImportTables: publication.authoredImportTables,
      projectNamespaces: publication.projectNamespaces,
      interpreted: { record: { url: clientDataUrl(prepared.id), hash: prepared.id } },
    };
    const files: Record<string, string | Buffer> = {
      ...Object.fromEntries(
        [
          ...libraries,
          publication.cold!,
          ...publication.deltas.values(),
          ...publication.dynamicModules,
        ].map((module) => [module.url, Buffer.from(module.bytes)]),
      ),
      ...clientData(prepared),
    };
    return { manifest, files };
  }

  /**
   * A served document that boots `before` under `PUBLIC_X = "one"`. `install(value)` replaces
   * the public environment object as the shell does; `update()` delivers `after` as the release
   * path does (a patch manifest with the changed compiled slots and the record's successor).
   */
  async function documentOf(before: Publication, after: Publication | undefined) {
    const ecosystem = await installedRouter();
    const cold = await imageOf(before, ecosystem);
    // The slot roster the shell passes: every compiled slot of the image.
    const slots = [...before.deltas].map(([slot, module]) => [slot, module.hash]);
    let patch: unknown;
    let successor = "";
    let files = cold.files;
    if (after !== undefined) {
      const next = await imageOf(after, ecosystem);
      files = { ...files, ...next.files };
      const { imageId } = next.manifest;
      const predecessorImageId = cold.manifest.imageId;
      const sourceTarget = certifiedSourceTargetV1({
        revision: 1,
        head: after.roster.head,
        rosterId: after.roster.rosterId,
        acceptedRevisionId: `apr2_b3:${"4".repeat(32)}`,
        acceptedTransitionId: `apt3_b3:${"5".repeat(32)}`,
        correspondenceId: `pci1_b3:${"7".repeat(32)}`,
      });
      patch = {
        ...next.manifest,
        predecessorImageId,
        sourceTarget,
        removed: [...before.deltas.keys()].filter((slot) => !after.deltas.has(slot)),
        deltas: [...after.deltas]
          .filter(([slot, module]) => before.deltas.get(slot)?.hash !== module.hash)
          .map(([slot, module]) => ({ slot, url: module.url, hash: module.hash })),
        applicationPlan: currentClientApplicationPlanV1({
          revision: 1,
          sourceTarget,
          imageId,
          predecessorImageId,
          bindings: [],
          renames: [],
          disposals: [],
        }),
        signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageId, predecessorImageId),
      };
      const from = before.interpreted!.prepared;
      const to = after.interpreted!.prepared;
      const held = new Set(from.record.units.map((row) => row.unitId));
      successor = new TextDecoder().decode(
        encodeNfSuccessorV1({
          abi: "nf-successor/6",
          projection: "client",
          basis: from.id,
          record: { id: to.id, bytes: to.recordBytes, parts: to.recordParts },
          units: [...to.units.values()]
            .filter((row) => !held.has(row.id))
            .map((row) => ({ id: row.id, bytes: row.bytes })),
          correspondence: { previous: from.id, next: to.id, step: "accepted", breaks: [] },
          binding: { kind: "release", revision: { imageId } },
        }),
      );
    }
    const VERSION = `b3:${"a".repeat(32)}`;
    const release = (clientImageId: unknown) => ({ versionId: VERSION, clientImageId });
    files["/index.html"] = `<div id="root"></div><script type="module">
const install = (x) => Object.defineProperty(globalThis, Symbol.for("karst.public-env.v1"), { value: Object.freeze({ PUBLIC_X: x }), configurable: true });
globalThis.install = install;
install("one");
history.replaceState(null, "", "/");
const library = await import(${JSON.stringify(before.library.url)});
globalThis.platform = library;
const refusal = async () => ({ ok: false, code: "KST_SERVER_TRANSPORT_UNAVAILABLE", fault: "system", repair: { id: "retry-after", params: {} } });
globalThis.reports = [];
const cold = ${JSON.stringify(cold.manifest)};
const patch = ${JSON.stringify(patch ?? null)};
let tables = cold.authoredImportTables;
// The shell's broker: an authored dynamic import resolves through the image's import table.
const importAuthored = (request) => {
  const entry = tables.find((table) => table.tableId === request.tableId)?.entries.find((row) => row.authoredSpecifier === request.authoredSpecifier);
  if (entry === undefined) return Promise.reject(Error("no admitted import"));
  return entry.target.kind === "module" ? import(entry.target.ref.url) : Promise.resolve().then(library.currentClient().projectNamespace(entry.target.namespaceId));
};
const ports = {
  mount: document.getElementById("root"),
  importModule: (url) => import(url),
  moduleBroker: { importServed: (ref) => import(ref.url), importAuthored },
  invocation: { accept: refusal, acceptServerReference: refusal },
  report: (d) => reports.push(d),
  initialSlotHashes: new Map(${JSON.stringify(slots)}),
  release: ${JSON.stringify(release(cold.manifest.imageId))},
  interpreted: { successor: async () => new TextEncoder().encode(${JSON.stringify(successor)}) },
};
globalThis.update = async () => {
  tables = patch.authoredImportTables;
  const handle = await library.bootClientRevision.applyPatch(patch, { ...ports, release: { ...ports.release, clientImageId: patch.imageId } });
  const result = { landed: handle.landed, failed: handle.failed };
  handle.commit();
  return result;
};
library.bootClientRevision(cold, ports).then(() => { globalThis.ready = true; }).catch((e) => { globalThis.failure = String(e.stack ?? JSON.stringify(e)); });
</script>`;
    return files;
  }

  /** Open `files` in a new page of `context` and wait for its boot. */
  async function opened(
    context: Awaited<ReturnType<typeof newChromeContext>>,
    files: Record<string, string | Buffer>,
  ) {
    const server = await serveMemory({ files });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${server.origin}/index.html`);
    await page.waitForFunction(
      () => Reflect.get(globalThis, "ready") || Reflect.get(globalThis, "failure"),
    );
    expect(await page.evaluate(() => Reflect.get(globalThis, "failure"))).toBeUndefined();
    return {
      page,
      /** No page error and no boot report so far. */
      async clean() {
        expect(errors).toEqual([]);
        expect(await page.evaluate(() => Reflect.get(globalThis, "reports"))).toEqual([]);
      },
      async close() {
        await page.close();
        await server.close();
      },
    };
  }

  it(
    "says which images follow the public environment in place: those whose compiled code holds none of its values",
    { timeout: 120_000 },
    async () => {
      // The generated Router of an interpreted image is compiled. It renders the interpreted page
      // through its entry slot and holds none of its values.
      const plain = await published(starter());
      expect([...plain.deltas.keys()]).toEqual(["src/router.ts#Router"]);
      expect(plain.environmentFollowsInPlace).toBe(true);
      // The Router's initializer calls an interpreted function, which reads the object.
      const called = await published(
        starter({
          "src/router.ts": router('import { basePath } from "./base";', ", base: basePath()"),
          "src/base.ts":
            'export function basePath() { return import.meta.env.PUBLIC_BASE ?? "/"; }',
        }),
      );
      expect([...called.deltas.keys()]).toEqual(["src/router.ts#Router"]);
      expect(called.environmentFollowsInPlace).toBe(false);
      // It reads a value of its own interpreted module scope.
      const scoped = await published(
        starter({
          "src/router.ts": router("const BASE = import.meta.env.PUBLIC_BASE;", ", base: BASE"),
        }),
      );
      expect(scoped.environmentFollowsInPlace).toBe(false);
      // A compiled component reads the object itself, through an alias the name list misses.
      const compiled = await published(
        starter({
          "src/routes/esm.tsx":
            '"use esm"; const env = import.meta.env; export default function Esm() { return <p>{env["PUBLIC_" + "X"]}</p>; }',
        }),
      );
      expect(compiled.environmentFollowsInPlace).toBe(false);
      // A compiled component that reads nothing of it leaves the image updatable in place.
      const inert = await published(
        starter({
          "src/routes/esm.tsx": '"use esm"; export default function Esm() { return <p>esm</p>; }',
        }),
      );
      expect([...inert.deltas.keys()]).toContain("src/routes/esm.tsx#Esm");
      expect(inert.environmentFollowsInPlace).toBe(true);
    },
  );

  it(
    "a starter-shaped page follows a replaced public environment in place: the page re-runs, its signal stays, nothing reloads",
    { timeout: 120_000 },
    async () => {
      const publication = await published(starter(), await installedRouter());
      // The fact the page's shell reads: with it true the shell asks the runtime, below; without
      // it the shell reloads without asking.
      expect(publication.environmentFollowsInPlace).toBe(true);
      const context = await newChromeContext();
      try {
        const { page, clean } = await opened(context, await documentOf(publication, undefined));
        await page.locator("#add").click();
        expect(await page.locator("#root").innerHTML()).toBe(
          '<main><h1><button id="add">1</button><b id="x">one</b></h1></main>',
        );
        // The document survives: a mark on it is still there afterwards.
        const followed = await page.evaluate(() => {
          Reflect.set(globalThis, "sameDocument", true);
          Reflect.get(globalThis, "install")("two");
          return Reflect.get(globalThis, "platform").refreshClientEnvironment();
        });
        expect(followed).toBe(true);
        await page.waitForFunction(() => document.getElementById("x")?.textContent === "two");
        expect(await page.locator("#root").innerHTML()).toBe(
          '<main><h1><button id="add">1</button><b id="x">two</b></h1></main>',
        );
        await page.locator("#add").click();
        expect(await page.locator("#add").textContent()).toBe("2");
        expect(await page.evaluate(() => Reflect.get(globalThis, "sameDocument"))).toBe(true);
        await clean();
      } finally {
        await context.close();
      }
    },
  );

  // Rule (plan section 2, "What in place keeps"; rulings R2 and R5): an environment change is
  // delivered as the equal source edit is, and state a call wrote keeps its value as that edit
  // leaves it. A dynamic `import()` of a project module is a call, not a link: what its holder
  // wrote from the module's value is such state. So the page after the environment refresh is
  // the page after the equal edit, here with the holder still on the first value in both, and
  // the next `import()` reads the new one in both.
  it(
    "a value taken through a dynamic project import stays as the equal source edit leaves it",
    { timeout: 300_000 },
    async () => {
      const ecosystem = await installedRouter();
      const HOLDER = (load: string) =>
        `const [base, setBase] = createSignal("pending"); const load = () => ${load}; load(); return <p><b id="x">{base()}</b><button id="again" onClick={load}>again</button></p>;`;
      const shapes: Record<string, Record<string, string>> = {
        // A compiled component imports the module.
        esm: {
          "src/Esm.tsx": `"use esm"; import { createSignal } from "solid-js"; export default function Esm() { ${HOLDER('import("./config").then((m) => setBase(m.BASE))')} }`,
          "src/routes/index.tsx":
            'import Esm from "../Esm"; export default function Home() { return <Esm />; }',
        },
        // A plain function of an interpreted module imports it; an interpreted component calls it.
        loader: {
          "src/loader.ts":
            'export function loadCfg() { return import("./config").then((m) => m.BASE); }',
          "src/routes/index.tsx": `import { createSignal } from "solid-js"; import { loadCfg } from "../loader"; export default function Home() { ${HOLDER("loadCfg().then(setBase)")} }`,
        },
        // An interpreted component imports it; the image compiles only its Router.
        inline: {
          "src/routes/index.tsx": `import { createSignal } from "solid-js"; export default function Home() { ${HOLDER('import("../config").then((m) => setBase(m.BASE))')} }`,
        },
      };
      const page = (value: string) =>
        `<main><p><b id="x">${value}</b><button id="again">again</button></p></main>`;
      const context = await newChromeContext();
      try {
        for (const [shape, over] of Object.entries(shapes)) {
          const of = (config: string, seq = 0) =>
            published(starter({ ...over, "src/config.ts": config }), ecosystem, seq);
          const reading = await of("export const BASE = import.meta.env.PUBLIC_X;");
          // No link reaches the module's value, so the image follows in place.
          expect([shape, reading.environmentFollowsInPlace]).toEqual([shape, true]);
          // The plain function holding the import is its own compiled slot.
          expect([shape, reading.deltas.has("src/loader.ts#loadCfg")]).toEqual([
            shape,
            shape === "loader",
          ]);
          const environment = await opened(context, await documentOf(reading, undefined));
          const edit = await opened(
            context,
            await documentOf(
              await of('export const BASE = "one";'),
              await of('export const BASE = "two";', 1),
            ),
          );
          const html = () =>
            Promise.all(
              [environment, edit].map(async (row) => {
                // Let a re-run's import settle before reading.
                await row.page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
                return row.page.locator("#root").innerHTML();
              }),
            );
          try {
            await environment.page.waitForFunction(
              () => document.getElementById("x")?.textContent === "one",
            );
            await edit.page.waitForFunction(
              () => document.getElementById("x")?.textContent === "one",
            );
            expect(
              await environment.page.evaluate(() => {
                Reflect.get(globalThis, "install")("two");
                return Reflect.get(globalThis, "platform").refreshClientEnvironment();
              }),
            ).toBe(true);
            expect(await edit.page.evaluate(() => Reflect.get(globalThis, "update")())).toEqual({
              landed: ["src/config.ts#<module-scope>"],
              failed: [],
            });
            // Parity: the holder keeps what it wrote, after the refresh as after the edit.
            expect([shape, ...(await html())]).toEqual([shape, page("one"), page("one")]);
            // The module's value did change in both: the next import reads it.
            await environment.page.locator("#again").click();
            await edit.page.locator("#again").click();
            expect([shape, ...(await html())]).toEqual([shape, page("two"), page("two")]);
            await environment.clean();
            await edit.clean();
          } finally {
            await environment.close();
            await edit.close();
          }
        }
      } finally {
        await context.close();
      }
    },
  );
});

describe("component-scoped native Router queries under the interpreter", () => {
  it(
    "compiles two components' same-named query locals to distinct unit rows of their own declarations",
    { timeout: 60_000 },
    async () => {
      const derived = await deriveProject(
        [
          {
            path: "app/server.ts",
            source:
              'import { GET } from "@solidjs/web/server-functions"; export const load = GET(async (key: string): Promise<string> => { "use server"; return key; }); export const other = GET(async (key: string): Promise<string> => { "use server"; return key; });',
          },
          {
            path: "app/main.tsx",
            source:
              'import { query } from "@solidjs/router"; import { withLiveRefresh } from "karst/reactive-data"; import { load, other } from "./server"; ' +
              'export function Board() { const tasks = withLiveRefresh(query(load, "Board")); return <p>{String(tasks.key)}</p>; } ' +
              'export function List() { const tasks = query(other, "List"); return <p>{String(tasks.key)}</p>; } ' +
              "export default function App() { return <main><Board /><Board /><List /></main>; }",
          },
        ],
        {
          routing: undefined,
          artifactPins: { programId: "nested-query", activationId: "nested-query" },
        },
      );
      const witness = derived.nativeSolidDataCompileWitness!;
      const project = {
        autofixCount: derived.autofixCount,
        rewrites: Object.freeze([]),
        classDegrades: [],
        files: derived.files.map((file) => ({
          path: file.path,
          nf: file.module.nf,
          imports: file.imports,
        })),
      };
      const statements = project.files.find((file) => file.path === "app/main.tsx")!.nf.children;
      // Each record names its component's body statement; both locals are `tasks`.
      const recordOf = (component: string) => {
        const index = statements.findIndex(
          (row) => row.kind === "ComponentDecl" && row.atoms[0] === component,
        );
        const record = witness.census.queries.find(
          (row) => row.declarationOccurrencePath === `root.${index}.2.0`,
        )!;
        expect(record.exportName).toBe("tasks");
        return { record, nodeId: statements[index]!.children[2]!.children[0]!.id };
      };
      const board = recordOf("Board");
      const list = recordOf("List");
      // The production composition: the native operations artifact carries the query-transport
      // references the stubs name and the release table interpreted emission reads.
      const input = (
        await admittedNativeClientInput({
          project: project as never,
          projectId,
          admittedServerReferences: derived.nativeServerReferences,
          authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, {
            sessionId: "application",
            walEpoch: "epoch",
            seq: 0,
            projectId,
          }),
          nativeSolidDataProjection: witness,
          ...(derived.nativeRouterActions === undefined
            ? {}
            : { nativeRouterActions: derived.nativeRouterActions }),
        })
      ).revision;
      const emitted = await emitRevision(
        withInterpreted(input, project as never),
        await clientEcosystemBuilderFixture(),
      );
      const unit = emitted.interpreted!.units.get("app/main.tsx")!.unit;
      expect(
        unit.queries
          .map((row) => [
            row.queryId,
            row.declarationNodeId,
            row.routerKey,
            row.liveRefreshSlot ?? null,
          ])
          .sort(),
      ).toEqual(
        [
          [board.record.queryId, board.nodeId, "Board", "app/main.tsx#withLiveRefresh"],
          [list.record.queryId, list.nodeId, "List", null],
        ].sort(),
      );
      // Each source import is linked to its own query.
      expect(unit.crossHost.map((row) => [row.localName, row.call]).sort()).toEqual([
        ["load", { kind: "query", queryId: board.record.queryId }],
        ["other", { kind: "query", queryId: list.record.queryId }],
      ]);
    },
  );
});

describe("module-level native Router actions under the interpreter", () => {
  it(
    "binds the action declaration's constructor call to its managed stub; direct calls of the source stay plain",
    { timeout: 60_000 },
    async () => {
      const derived = await deriveProject(
        [
          {
            path: "app/server.ts",
            source:
              '"use server"; export async function save(title: string): Promise<string> { return title; } export async function ping(): Promise<number> { return 1; }',
          },
          {
            path: "app/main.tsx",
            source:
              'import { action, useAction } from "@solidjs/router"; import { ping, save } from "./server"; const add = action(save, "add"); ' +
              'export default function App() { const run = useAction(add); return <button onClick={() => { void run("t"); void save("direct"); void ping(); }}>add</button>; }',
          },
        ],
        {
          routing: undefined,
          artifactPins: { programId: "module-action", activationId: "module-action" },
        },
      );
      const project = {
        autofixCount: derived.autofixCount,
        rewrites: Object.freeze([]),
        classDegrades: [],
        files: derived.files.map((file) => ({
          path: file.path,
          nf: file.module.nf,
          imports: file.imports,
        })),
      };
      const action = derived.nativeRouterActions!.actions;
      expect(action).toHaveLength(1);
      const input = withReleaseTable(
        clientInputForRevision({
          routing: undefined,
          project,
          projectId,
          admittedServerReferences: derived.nativeServerReferences,
          nativeRouterActions: derived.nativeRouterActions,
          authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, {
            sessionId: "application",
            walEpoch: "epoch",
            seq: 0,
            projectId,
          }),
        }),
        derived.nativeServerReferences!.references,
        action,
      );
      const emitted = await emitRevision(
        withInterpreted(input, project as never),
        await clientEcosystemBuilderFixture(),
      );
      const unit = emitted.interpreted!.units.get("app/main.tsx")!.unit;
      const declaration = project.files
        .find((file) => file.path === "app/main.tsx")!
        .nf.children.find((row) => row.kind === "RouterServerActionDecl")!;
      // Only the declaration's `action(...)` call receives the managed binding (the compiled stub's place).
      expect(unit.actions).toEqual([
        {
          declarationNodeId: declaration.id,
          callNodeId: expect.any(String),
          constructorSlot: "app/main.tsx#action",
          binding: action[0]!,
        },
      ]);
      // Every other use of `save`, and `ping`, is a plain operation.
      const referenceOf = (name: string) =>
        derived.nativeServerReferences!.references.find((row) => row.exportName === name)!
          .serverReferenceId;
      expect(unit.operations.every((row) => !("actionProjectionId" in row.binding))).toBe(true);
      expect(unit.crossHost.map((row) => [row.localName, row.call]).sort()).toEqual([
        ["ping", { kind: "operation", serverReferenceId: referenceOf("ping") }],
        ["save", { kind: "operation", serverReferenceId: referenceOf("save") }],
      ]);
    },
  );

  // Compiled code replaces an inline source with the managed stub, so it has no plain stub; the
  // view's directive binding links to the callable's operation reference in the release table.
  it("links an inline action source's view binding to its callable's operation reference", async () => {
    const derived = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { action, useAction } from "@solidjs/router"; ' +
            'const add = action(async (title: string) => { "use server"; return title; }, "add"); ' +
            'export default function App() { const run = useAction(add); return <button onClick={() => void run("t")}>add</button>; }',
        },
      ],
      {
        routing: undefined,
        artifactPins: { programId: "inline-action", activationId: "inline-action" },
      },
    );
    const project = {
      autofixCount: derived.autofixCount,
      rewrites: Object.freeze([]),
      classDegrades: [],
      files: derived.files.map((file) => ({
        path: file.path,
        nf: file.module.nf,
        imports: file.imports,
      })),
    };
    const actions = derived.nativeRouterActions!;
    const references = derived.nativeServerReferences!.references;
    const emitted = await emitRevision(
      withInterpreted(
        withReleaseTable(
          clientInputForRevision({
            routing: undefined,
            project,
            projectId,
            admittedServerReferences: derived.nativeServerReferences,
            nativeRouterActions: actions,
            authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, {
              sessionId: "application",
              walEpoch: "epoch",
              seq: 0,
              projectId,
            }),
          }),
          references,
          actions.actions,
        ),
        project as never,
      ),
      await clientEcosystemBuilderFixture(),
    );
    const unit = emitted.interpreted!.units.get("app/main.tsx")!.unit;
    expect(unit.actions.map((row) => row.binding)).toEqual(actions.actions);
    const [reference] = references;
    expect(unit.crossHost.map((row) => [row.localName, row.call])).toEqual([
      [
        nativeDirectiveBindingName(reference!.callableId),
        { kind: "operation", serverReferenceId: reference!.serverReferenceId },
      ],
    ]);
  });

  it("refuses a withOptimism action that has no managed binding instead of dropping its predictions", async () => {
    const project = await projectOf({
      "app/main.tsx":
        'import { action } from "@solidjs/router"; import { withOptimism } from "karst/reactive-data"; ' +
        'export const add = withOptimism(action(async (title: string) => title, "add"), { updates: [] }); export default function App() { return <p>{typeof add}</p>; }',
    });
    const file = project.files.find((row) => row.path === "app/main.tsx")!;
    const declaration = file.nf.children.find((row) => row.kind === "RouterClientActionDecl")!;
    const transport = clientModuleTransportOf(
      clientTransportIndexOf({ declarations: [], fileRemaps: new Map() } as never),
      {
        modulePath: file.path,
        module: file.nf,
        owned: file.nf.children.map((row) => ({ modulePath: file.path, nodeId: row.id })) as never,
        crossHostLinks: [],
      },
    );
    expect(transport.actions).toEqual([]);
    expect(transport.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-server-form",
        localName: "add",
        repair: expect.objectContaining({
          params: expect.objectContaining({ nodeId: declaration.id }),
        }),
      }),
    ]);
  });
});

describe("client NF record preparation", () => {
  // Stubs as the compiler issues them: source keys only. The release's identities are its table.
  const stub = (name: string) => ({
    callableKey: `key:${name}`,
    emittedName: `_$${name}`,
    binding: { callableKey: `key:${name}` },
  });
  const queryStub = {
    ownerSlot: "app/main.tsx#<module-scope>",
    emittedName: "_$q",
    publicQueryEmittedName: "_$qPublic",
    querySiteId: "site-q",
    queryId: "query-q",
    sourceCallableKey: "key:load",
    routerKey: "q",
    contract: { arguments: { kind: "none" }, result: { kind: "string" } },
  } as unknown as NativeRouterQueryStub;
  const identities: NativeServerIdentitiesV1 = {
    revision: 2,
    callables: ["load", "ping", "save"].map((name) => ({
      callableKey: `key:${name}`,
      serverReferenceId: `sr-${name}`,
    })),
    actions: [],
    queries: [
      {
        queryId: "query-q",
        queryVersion: "v1",
        sourceServerReferenceId: "sr-load",
        routerKey: "q",
        declarationId: "site-q",
      },
    ],
    routes: [],
    optimisticMappings: [],
  };
  const files = (other = "other") => ({
    "app/server.ts":
      'export async function load(key: string) { "use server"; return key; } export async function save() { "use server"; return 1; } export async function ping() { "use server"; return 2; }',
    "app/main.tsx":
      'import { query } from "@solidjs/router"; import { load, save } from "./server"; const q = query(load, "q"); export default function App() { return <button onClick={() => save()}>{typeof q}</button>; }',
    "app/other.tsx": `import { ping } from "./server"; export function Other() { return <p onClick={() => ping()}>${other}</p>; }`,
  });
  const transportOf = (project: Awaited<ReturnType<typeof projectOf>>) =>
    ({
      recordNames: new Map(),
      declarations: [
        { def: "app/server.ts#<module-scope>", admittedServerUses: [stub("save"), stub("ping")] },
        { def: "app/main.tsx#<module-scope>", nativeRouterQueryUses: [queryStub] },
      ],
      fileRemaps: new Map([
        [
          "app/main.tsx",
          new Map([
            ["q", "_$qPublic"],
            ["save", "_$save"],
          ]),
        ],
        ["app/other.tsx", new Map([["ping", "_$ping"]])],
      ]),
      authoredSiteRoster: rosterOf(project),
      nativeServerIdentities: identities,
    }) as unknown as InterpretedClientTransportV1;
  const prepare = async (text: Record<string, string>) => {
    const project = await projectOf(text);
    const prepared = prepareApplicationClient({
      project,
      defaults,
      ssr: false,
      entry: "app/main.tsx#App",
      transport: transportOf(project),
      installedLibraryIdOf: libraryIds,
    });
    if (prepared === undefined) throw new Error("NF record absent");
    return { project, prepared };
  };

  it("refuses a stub its release table does not serve instead of naming a wrong reference", async () => {
    const project = await projectOf(files());
    const plan = planApplicationClient({
      project,
      defaults,
      ssr: false,
      entry: "app/main.tsx#App",
    })!;
    const without = (table: Partial<NativeServerIdentitiesV1> | undefined) =>
      ({
        ...transportOf(project),
        nativeServerIdentities: table === undefined ? undefined : { ...identities, ...table },
      }) as InterpretedClientTransportV1;
    expect(() => plan.prepare(libraryIds, without(undefined))).toThrow(
      'server operation "key:save" has no server reference in this release',
    );
    expect(() =>
      plan.prepare(
        libraryIds,
        without({
          callables: identities.callables.filter((row) => row.callableKey !== "key:ping"),
        }),
      ),
    ).toThrow('server operation "key:ping" has no server reference in this release');
    expect(() => plan.prepare(libraryIds, without({ queries: [] }))).toThrow(
      'native query "query-q" has no source reference in this release',
    );
  });

  // The producer's own lookups refuse a transport row they cannot bind (section 10, I7, I8, I12,
  // I15 of the transport design): forged rows, since a lane or edit transport never omits them.
  it("refuses a query without its stub, an unremapped link, two record names and two action stubs", async () => {
    const project = await projectOf(files());
    const plan = planApplicationClient({
      project,
      defaults,
      ssr: false,
      entry: "app/main.tsx#App",
    })!;
    const base = transportOf(project);
    expect(() =>
      plan.prepare(libraryIds, {
        ...base,
        declarations: base.declarations.filter((row) => row.def !== "app/main.tsx#<module-scope>"),
      }),
    ).toThrow("native query lacks its exact admitted readonly binding");
    expect(() =>
      plan.prepare(libraryIds, {
        ...base,
        fileRemaps: new Map([...base.fileRemaps].filter(([path]) => path !== "app/other.tsx")),
      }),
    ).toThrow("cross-host binding is not admitted: cross-host:app/other.tsx#ping");
    expect(() =>
      plan.prepare(libraryIds, {
        ...base,
        recordNames: new Map([
          [
            "app/server.ts",
            [
              { authored: "save", emitted: "_$save", live: false },
              { authored: "saveAlias", emitted: "_$save", live: false },
            ],
          ],
        ]),
      }),
    ).toThrow("one server operation has several module-scope record names");
    const withAction = await projectOf({
      ...files(),
      "app/main.tsx":
        'import { action, useAction } from "@solidjs/router"; import { save } from "./server"; const add = action(save, "add"); ' +
        "export default function App() { const run = useAction(add); return <button onClick={() => run()}>add</button>; }",
    });
    const managed = (def: string) => ({
      def,
      ownerAuthoredSlot: "app/main.tsx#add",
      admittedServerStub: {
        callableKey: "key:save",
        emittedName: "_$action_add",
        binding: {
          callableKey: "key:save",
          actionProjectionId: "action-add",
          declarationSiteId: "site-add",
        },
      },
    });
    expect(() =>
      planApplicationClient({
        project: withAction,
        defaults,
        ssr: false,
        entry: "app/main.tsx#App",
      })!.prepare(libraryIds, {
        ...transportOf(withAction),
        declarations: [
          managed("app/main.tsx#_$action_add"),
          managed("app/main.tsx#_$action_add$copy"),
        ],
      } as unknown as InterpretedClientTransportV1),
    ).toThrow("native Router action lacks its exact managed binding");
  });

  it("splits operation, query and site rows per module and binds a query only through its owner unit", async () => {
    const { prepared, project } = await prepare(files());
    const unit = (path: string) => prepared.units.get(path)!.unit;
    expect([...prepared.units.keys()]).toEqual(["app/main.tsx", "app/other.tsx", "app/server.ts"]);
    expect(
      unit("app/main.tsx").queries.map((row) => [
        row.queryId,
        row.constructorSlot,
        row.sourceLocal,
      ]),
    ).toEqual([["query-q", "app/main.tsx#query", "load"]]);
    expect(unit("app/other.tsx").queries).toEqual([]);
    expect(unit("app/server.ts").queries).toEqual([]);
    expect(unit("app/main.tsx").operations.map((row) => row.serverReferenceId)).toEqual([
      "sr-save",
    ]);
    expect(unit("app/other.tsx").operations.map((row) => row.serverReferenceId)).toEqual([
      "sr-ping",
    ]);
    expect(unit("app/server.ts").operations.map((row) => row.serverReferenceId)).toEqual([
      "sr-ping",
      "sr-save",
    ]);
    expect(unit("app/main.tsx").crossHost.map((row) => [row.localName, row.call])).toEqual([
      ["load", { kind: "query", queryId: "query-q" }],
      ["save", { kind: "operation", serverReferenceId: "sr-save" }],
    ]);
    expect(unit("app/other.tsx").crossHost.map((row) => [row.localName, row.call])).toEqual([
      ["ping", { kind: "operation", serverReferenceId: "sr-ping" }],
    ]);
    expect(unit("app/server.ts").crossHost).toEqual([]);
    for (const [path, { unit: row }] of prepared.units) {
      for (const site of row.sites)
        expect(
          site.ref.container.kind === "module"
            ? site.ref.container.modulePath
            : site.ref.container.declaration.modulePath,
        ).toBe(path);
    }
    // A unit carries only the rows of statements it holds; every statement of app/server.ts is withheld server code.
    expect(unit("app/main.tsx").sites.length).toBeGreaterThan(0);
    expect(unit("app/other.tsx").sites.length).toBeGreaterThan(0);
    expect(unit("app/server.ts").sites).toEqual([]);
    // The content id of the units' rows: the roster's head does not enter the record.
    expect(prepared.record.siteRosterId).toBe(
      authoredSiteRosterContentIdV1(
        rosterOf(project),
        prepared.record.units.map((row) => row.path),
      ),
    );
    expect(prepared.id).toBe(prepared.admitted.id);
  });

  it("keeps an unrelated module's unit id and bytes when another module is edited", async () => {
    const before = await prepare(files());
    const after = await prepare(files("edited"));
    for (const path of ["app/main.tsx", "app/server.ts"]) {
      expect(after.prepared.units.get(path)!.id).toBe(before.prepared.units.get(path)!.id);
      expect(after.prepared.units.get(path)!.bytes).toEqual(before.prepared.units.get(path)!.bytes);
    }
    expect(after.prepared.units.get("app/other.tsx")!.id).not.toBe(
      before.prepared.units.get("app/other.tsx")!.id,
    );
    expect(after.prepared.id).not.toBe(before.prepared.id);
  });

  it("runs one cold preparation per record and lists native targets by binding kind", async () => {
    const project = await projectOf({
      "app/native.tsx":
        '"use esm"; export function Panel() { return <p>native</p>; } export const live = { value: 1 };',
      "app/main.tsx":
        'import { Panel, live } from "./native"; export default function App() { return <Panel title={String(live.value)}/>; }',
    });
    const counts = new Map<string, number>();
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: (name: string) => {
        counts.set(name, (counts.get(name) ?? 0) + 1);
      },
      span: () => {},
      mark: () => {},
    };
    let prepared: Awaited<ReturnType<typeof prepareApplicationClient>>;
    try {
      prepared = prepareApplicationClient({
        project,
        defaults,
        ssr: false,
        entry: "app/main.tsx#App",
        installedLibraryIdOf: libraryIds,
      });
    } finally {
      delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
    }
    expect(counts.get("nf.prepare-cold.modules")).toBe(1);
    expect(counts.get("nf.unit-encode.bytes")).toBe(1);
    expect(counts.get("nf.record-encode.bytes")).toBe(1);
    expect(
      prepared!.record.externalTargets.map((row) => [
        row.slot,
        row.targetModulePath,
        row.exportName,
        row.bindingKind,
      ]),
    ).toEqual([
      ["app/main.tsx#Panel", "app/native.tsx", "Panel", "component"],
      ["app/main.tsx#live", "app/native.tsx", "live", "value"],
    ]);
    expect(
      prepared!.record.hostBindings.every(
        (row) => row.installedLibraryId === libraryIds(row.specifier),
      ),
    ).toBe(true);
  });

  it("names each host binding's served library module before preparation and refuses an unserved one", async () => {
    const project = await projectOf(files());
    const plan = planApplicationClient({
      project,
      defaults,
      ssr: false,
      entry: "app/main.tsx#App",
    })!;
    const prepared = plan.prepare(libraryIds, transportOf(project));
    expect(prepared.record.hostBindings.length).toBeGreaterThan(0);
    expect(prepared.record.hostBindings.map((row) => row.installedLibraryId)).toEqual(
      prepared.record.hostBindings.map((row) => libraryIds(row.specifier)),
    );
    expect(refusal(() => plan.prepare(() => undefined, transportOf(project)))).toMatchObject({
      code: expect.stringMatching(/^KST_/),
    });
  });

  it("binds no host export for a plain import used only as a type", async () => {
    // `Accessor` is a type-only export of `solid-js`: the installed library has no such value.
    const project = await projectOf({
      "app/main.tsx":
        'import { Accessor, createSignal } from "solid-js"; const read = (value: Accessor<number>): number => value(); export default function App() { const [n] = createSignal(1); return <p>{read(n)}</p>; }',
    });
    const plan = planApplicationClient({
      project,
      defaults,
      ssr: false,
      entry: "app/main.tsx#App",
    })!;
    const prepared = plan.prepare(libraryIds);
    const imported = prepared.record.hostBindings.map((row) => JSON.stringify(row));
    expect(imported.some((row) => row.includes("createSignal"))).toBe(true);
    expect(imported.some((row) => row.includes("Accessor"))).toBe(false);
  });

  it("an inline server site binds transport without importing its server-only capabilities on the client", async () => {
    const project = await projectOf({
      "app/main.tsx":
        'import { currentUser } from "karst/auth"; import { createMemo } from "solid-js"; export default function App() { const load = async () => { "use server"; return currentUser(); }; const rows = createMemo(() => load()); return <p>{String(rows())}</p>; }',
    });
    const plan = planApplicationClient({
      project,
      defaults,
      ssr: false,
      entry: "app/main.tsx#App",
    })!;
    const prepared = plan.prepare((specifier) =>
      specifier === "karst/auth" ? undefined : libraryIds(specifier),
    );
    expect(prepared.record.hostBindings.map((row) => row.specifier)).toEqual(["solid-js"]);
    expect(prepared.units.get("app/main.tsx")!.unit.crossHost).toHaveLength(1);
  });

  it("composes cold preparation from per-module builders and accepts ownership as an input", async () => {
    const project = await projectOf(files());
    const transport = transportOf(project);
    const plan = planApplicationClient({
      project,
      defaults,
      ssr: false,
      entry: "app/main.tsx#App",
    })!;
    const cold = plan.prepare(libraryIds, transport);
    // Ownership passed in: the same record and units, byte for byte.
    const given = planApplicationClient({
      project,
      defaults,
      ssr: false,
      entry: "app/main.tsx#App",
      ownership: plan.ownership,
    })!;
    expect(given.manifest).toEqual(plan.manifest);
    const again = given.prepare(libraryIds, transport);
    expect(again.id).toBe(cold.id);
    expect(again.recordBytes).toEqual(cold.recordBytes);
    expect([...again.units].map(([path, unit]) => [path, unit.id])).toEqual(
      [...cold.units].map(([path, unit]) => [path, unit.id]),
    );
    // Composed by hand from the builders over the same inputs.
    const envelope = {
      files: project.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
      })),
      exports: projectExportRowsV1(project.files),
    };
    const sourceModulePaths = project.files.map((file) => file.path);
    const ownership = clientOwnershipOf(envelope, sourceModulePaths, new Set());
    expect(ownership).toEqual(plan.ownership);
    const resolution = nfResolutionOfProject(envelope);
    const ownedPaths = new Set(ownership.owners.map((row) => row.modulePath));
    const candidates = envelope.files
      .filter((file) => ownedPaths.has(file.path))
      .map((file) =>
        clientModuleCandidatesOf({
          modulePath: file.path,
          imports: file.imports,
          ownedPaths,
          crossHostLinks: ownership.crossHostLinks,
          resolution,
        }),
      );
    const manifest = {
      ...plan.manifest,
      owned: ownership.owners,
      entries: ownership.entries,
      crossHostLinks: ownership.crossHostLinks,
      externalPartitions: candidates.flatMap((row) => row.external),
      environment: candidates.flatMap((row) => row.environment),
    };
    expect(manifest).toEqual(plan.manifest);
    const index = clientTransportIndexOf(transport);
    const transports = new Map(
      envelope.files.map((file) => [
        file.path,
        clientModuleTransportOf(index, {
          modulePath: file.path,
          module: file.module,
          owned: ownership.owners,
          crossHostLinks: ownership.crossHostLinks,
        }),
      ]),
    );
    const sites = clientSiteRowsByModuleOf(transport.authoredSiteRoster);
    const calls = new Map(
      [...transports.values()].flatMap((row) =>
        row.links.map((link) => [link.localSlot, link.call] as const),
      ),
    );
    const composed = prepareNfRecordCold({
      project: envelope,
      manifest,
      options: { jsxTagReferences: true, declarationOwnership: true },
      profile: plan.profile,
      hostBindings: (used) => used.map((row) => clientHostBindingOf(row, "relaxed", libraryIds)),
      crossHostCall: (row) => calls.get(row.localSlot) ?? { kind: "program" },
      perModule: (path) => ({
        operations: transports.get(path)!.operations,
        queries: transports.get(path)!.queries,
        sites: sites.get(path) ?? [],
      }),
      siteRosterId: authoredSiteRosterContentIdV1(
        transport.authoredSiteRoster!,
        manifest.ownedModules.map((row) => row.modulePath),
      ),
    });
    if (!composed.ok) throw new Error("composed preparation refused");
    expect(composed.prepared.id).toBe(cold.id);
    expect(composed.prepared.recordBytes).toEqual(cold.recordBytes);
    expect([...composed.prepared.units].map(([path, unit]) => [path, unit.id])).toEqual(
      [...cold.units].map(([path, unit]) => [path, unit.id]),
    );
  });

  it("one module's builder output is that module's slice of the cold inputs", async () => {
    const project = await projectOf(files());
    const transport = transportOf(project);
    const plan = planApplicationClient({
      project,
      defaults,
      ssr: false,
      entry: "app/main.tsx#App",
    })!;
    const cold = plan.prepare(libraryIds, transport);
    const envelope = {
      files: project.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
      })),
      exports: projectExportRowsV1(project.files),
    };
    const { ownership } = plan;
    const index = clientTransportIndexOf(transport);
    const sites = clientSiteRowsByModuleOf(transport.authoredSiteRoster);
    const ownedPaths = new Set(ownership.owners.map((row) => row.modulePath));
    for (const path of ["app/main.tsx", "app/other.tsx", "app/server.ts"]) {
      const file = envelope.files.find((row) => row.path === path)!;
      // Candidate rows: the module's slice of the cold manifest.
      const rows = clientModuleCandidatesOf({
        modulePath: path,
        imports: file.imports,
        ownedPaths,
        crossHostLinks: ownership.crossHostLinks,
        resolution: nfResolutionOfProject(envelope),
      });
      expect(rows.external).toEqual(
        plan.manifest.externalPartitions.filter((row) => row.importingModulePath === path),
      );
      expect(rows.environment).toEqual(
        plan.manifest.environment.filter((row) => row.importingModulePath === path),
      );
      // Transport and site rows: exactly what the cold unit of that module carries.
      const one = clientModuleTransportOf(index, {
        modulePath: path,
        module: file.module,
        owned: ownership.owners,
        crossHostLinks: ownership.crossHostLinks,
      });
      const { unit, node } = cold.units.get(path)!;
      // The unit lists its operation rows in server-reference order.
      expect(
        [...one.operations].sort((l, r) => l.serverReferenceId.localeCompare(r.serverReferenceId)),
      ).toEqual(unit.operations);
      expect(one.queries).toEqual(unit.queries);
      expect(one.links.map((row) => [row.localSlot, row.call])).toEqual(
        unit.crossHost.map((row) => [row.localSlot, row.call]),
      );
      // The builder's site slice is the module's roster rows; the unit keeps those of statements it holds.
      expect(nfUnitHeldSiteRows(sites.get(path) ?? [], node)).toEqual(unit.sites);
    }
    // The builders see only their module: main's transport holds its own query and operation.
    const main = clientModuleTransportOf(index, {
      modulePath: "app/main.tsx",
      module: envelope.files.find((row) => row.path === "app/main.tsx")!.module,
      owned: ownership.owners,
      crossHostLinks: ownership.crossHostLinks,
    });
    expect(main.queries.map((row) => row.queryId)).toEqual(["query-q"]);
    expect(main.operations.map((row) => row.serverReferenceId)).toEqual(["sr-save"]);
    expect(main.links.map((row) => row.call.kind)).toEqual(["query", "operation"]);
  });
});
