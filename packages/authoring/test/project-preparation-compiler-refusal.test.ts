import { describe, expect, it, vi } from "vitest";
import type { WorkSinkV1 } from "@karst/crypto/work";
import {
  ClientCompileError,
  ClientMissingClientEntryError,
  ClientUnboundTagError,
} from "@karst/client-compiler";
import { EffectsRejectError } from "@karst/nf-effects";
import { NormalizeError } from "@karst/nf-transform";
import { hashCanonicalId } from "@karst/crypto";
import { asReleaseImageId } from "@karst/atlas";
import {
  ApplicationClientAdmissionError,
  type EcosystemBundleBuilder,
} from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";

import { ViewStateError } from "../src/diagnostics.js";
import { NfPublicationError } from "../src/publish.js";
import {
  adaptPreparationFailureV1,
  currentOwnerCompilerFactsV1,
} from "../src/project-revision-preparer-join.js";
import { clientEcosystemBuilderFixture } from "./fixtures.js";
import { deriveColdProjectFacts } from "../src/project-revision-preparer.js";
import { deriveColdSemanticProject } from "../src/project-derive.js";
import { createProjectOwnerProviderV1 } from "../src/project-owner-provider.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../src/publish.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

function context() {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        { revision: 1, name: kind, version: "1", bytes: new TextEncoder().encode(kind) },
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    parserCompiler: authority("parser-compiler"),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution"),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
}

/** Fixture ecosystem builder that also names the installed candidate emission persists. */
async function installedEcosystemBuilder(): Promise<EcosystemBundleBuilder> {
  const baseBuilder = await clientEcosystemBuilderFixture();
  const installedGraphIdentity = `b3:${"a".repeat(32)}` as const;
  return Object.assign((options: Parameters<EcosystemBundleBuilder>[0]) => baseBuilder(options), {
    library: baseBuilder.library,
    installedGraphIdentity,
    candidateFor(
      options: Parameters<EcosystemBundleBuilder>[0],
      module: Awaited<ReturnType<EcosystemBundleBuilder>>,
    ) {
      return {
        revision: 1 as const,
        installedGraphIdentity,
        ecosystemCandidateDigest: hashCanonicalId("b3:", new TextEncoder().encode(module.hash)),
        sortedRequestedSpecifiers: sourceOnlyRequestedEcosystemSpecifiers(options.specifiers),
        baseClientLibraryHash: options.libraryHash as `b3:${string}`,
        ecosystemModuleHash: module.hash as `b3:${string}`,
        ecosystemModuleUrl: module.url,
      };
    },
  });
}

describe("pre-acceptance compiler refusal adaptation", () => {
  it.each([
    [
      "export const a = b ||= 3;",
      "KST_UNSUPPORTED_SOURCE_FORM",
      {
        candidateDeclaration: "a",
        candidateStart: 19,
        candidateEnd: 22,
        candidateLine: 1,
        candidateColumn: 20,
      },
    ],
  ])("locates the candidate refusal in %s", async (source, code, location) => {
    let failure: unknown;
    try {
      await deriveColdSemanticProject(
        [
          { path: "src/Other.tsx", source: "export const other = 1;" },
          { path: "src/Tasks.tsx", source },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1, observeParseVisit() {} },
      );
    } catch (error) {
      failure = error;
    }
    const result = adaptPreparationFailureV1(failure);
    expect(result).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code,
          fault: "user",
          repair: { params: { candidateFile: "src/Tasks.tsx", ...location } },
        },
      ],
    });
    expect(result.diagnostics[0]).not.toHaveProperty("line");
    expect(result.diagnostics[0]).not.toHaveProperty("node");
  });

  it("derives local and imported object props aliases with the same contract", async () => {
    const { files } = await deriveColdSemanticProject(
      [
        {
          path: "src/Types.ts",
          source:
            "type Save = (text: string) => Promise<void>; export type TasksProps = { title: string; onSave: Save };",
        },
        {
          path: "src/Tasks.tsx",
          source:
            'import type { TasksProps } from "./Types"; type Props = TasksProps; export function Tasks(props: Props) { return <div>{props.title}</div>; }',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, observeParseVisit() {} },
    );
    expect(
      files.find((file) => file.path === "src/Tasks.tsx")?.module.componentNodes.get("Tasks")?.nf
        .kind,
    ).toBe("ComponentDecl");
  });

  it("derives every exported declarator and resolves imports of later siblings", async () => {
    const { files } = await deriveColdSemanticProject(
      [
        { path: "src/Values.ts", source: "export const first = 1, second = first + 1;" },
        {
          path: "src/App.tsx",
          source:
            'import { second } from "./Values"; export function App() { return <div>{second}</div>; }',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, observeParseVisit() {} },
    );
    const values = files.find((file) => file.path === "src/Values.ts")!.module.nf.children;
    expect(
      values.map((value) => ({ name: value.children[0]?.atoms[0], exported: value.exported })),
    ).toEqual([
      { name: "first", exported: true },
      { name: "second", exported: true },
    ]);
  });

  it("derives component action declarators from the reported authoring pattern", async () => {
    const { files } = await deriveColdSemanticProject(
      [
        {
          path: "src/Operations.ts",
          source:
            'export function addTodo() { "use server"; return 1; } export function toggleTodo() { "use server"; return 2; }',
        },
        {
          path: "src/App.tsx",
          source:
            'import { action } from "@solidjs/router"; import { addTodo, toggleTodo } from "./Operations"; export function App() { const add = action(addTodo), toggle = action(toggleTodo); return <div />; }',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, observeParseVisit() {} },
    );
    const app = files
      .find((file) => file.path === "src/App.tsx")!
      .module.componentNodes.get("App")!.nf;
    // The ComponentDecl body Block sits at slot 2: [params, returnType, body, typeParams].
    expect(app.children[2]!.children.slice(0, 2).map((node) => [node.kind, node.atoms[0]])).toEqual(
      [
        ["RouterServerActionDecl", "add"],
        ["RouterServerActionDecl", "toggle"],
      ],
    );
  });

  it.each([
    {
      label: "removed export",
      operations:
        'async function listCustomers() { "use server"; return []; } export const other = 1;',
      reason: "missing-export",
      candidates: ["other"],
    },
    { label: "deleted module", operations: undefined, reason: "missing-module", candidates: [] },
  ])(
    "#1054: $label has the same repair in cold and incremental compiler preparation",
    async ({ operations, reason, candidates }) => {
      const { facts } = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: {
            revision: 1,
            files: [
              {
                path: "src/App.tsx",
                kind: "module",
                bytes: new TextEncoder().encode(
                  'import { listCustomers } from "./orders"; export default function App() { return <button onClick={listCustomers}>Load</button>; }',
                ),
              },
              ...(operations === undefined
                ? []
                : [
                    {
                      path: "src/orders.ts",
                      kind: "module" as const,
                      bytes: new TextEncoder().encode(operations),
                    },
                  ]),
            ],
          },
          assets: { revision: 1, assets: [] },
          derivationContext: context(),
        },
        new AbortController().signal,
      );
      const provider = createProjectOwnerProviderV1({
        projectId: "missing-import",
        tenantId: "missing-import",
        activationId: `b3:${"a".repeat(64)}`,
        linkedProfile: BOUNDED_SERVER_NF_PROFILE,
        clientPorts: {
          publish: async () => {
            throw new Error("must refuse before publication");
          },
        },
        sourceRosterHead: (projectId) => ({
          sessionId: "missing-import",
          walEpoch: "epoch",
          seq: 1,
          projectId,
        }),
      });
      for (const prepare of [
        () => provider.prepare(facts, new AbortController().signal),
        () => currentOwnerCompilerFactsV1(facts, ["src/App.tsx"], "src/App.tsx#App", () => {}),
      ]) {
        let failure: unknown;
        try {
          await prepare();
        } catch (error) {
          failure = error;
        }
        expect(adaptPreparationFailureV1(failure)).toMatchObject({
          kind: "refused",
          diagnostics: [
            {
              code: "KST_UNRESOLVED_IMPORT",
              fault: "user",
              file: "src/App.tsx",
              repair: {
                id: "fix-import",
                params: {
                  name: "listCustomers",
                  candidateFile: "src/App.tsx",
                  specifier: operations === undefined ? "./orders" : "./orders.ts",
                  reason,
                  candidates,
                  ...(operations === undefined ? {} : { targetFile: "src/orders.ts" }),
                },
              },
            },
          ],
        });
      }
    },
  );

  it("refuses a missing import during warm preparation and prepares its repaired module", async () => {
    const factsFor = async (source: string, operations?: string) =>
      (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: {
              revision: 1,
              files: [
                { path: "src/App.tsx", kind: "module", bytes: new TextEncoder().encode(source) },
                ...(operations === undefined
                  ? []
                  : [
                      {
                        path: "src/operations.ts",
                        kind: "module" as const,
                        bytes: new TextEncoder().encode(operations),
                      },
                    ]),
              ],
            },
            assets: { revision: 1, assets: [] },
            derivationContext: context(),
          },
          new AbortController().signal,
        )
      ).facts;
    const clientEcosystemBuilder = await installedEcosystemBuilder();
    const provider = createProjectOwnerProviderV1({
      projectId: "missing-import",
      tenantId: "missing-import",
      activationId: `b3:${"a".repeat(64)}`,
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      preferredModule: "src/App.tsx",
      clientEcosystemBuilder,
      clientPorts: {
        publish: async (modules) => ({
          imageId: asReleaseImageId(
            hashCanonicalId(
              "b3:",
              new TextEncoder().encode(modules.map((module) => module.hash).join("\0")),
            ),
          ),
        }),
      },
      sourceRosterHead: (projectId) => ({
        sessionId: "missing-import",
        walEpoch: "epoch",
        seq: 1,
        projectId,
      }),
    });
    const beforeFacts = await factsFor(
      "export default function App() { return <button>Add</button>; }",
    );
    const prepared = await provider.prepare(beforeFacts, new AbortController().signal);
    if (prepared.kind !== "prepared") throw new Error("opening was not prepared");
    const opening = await provider.emit(
      beforeFacts,
      prepared.prepared,
      new AbortController().signal,
    );
    if (opening.kind !== "prepared") throw new Error("opening was not emitted");
    const source =
      'import { addTodo } from "./operations"; export default function App() { return <button onClick={addTodo}>Add</button>; }';
    const prospective = await factsFor(source);
    let failure: unknown;
    try {
      await provider.prepareAffected!(
        {
          beforeFacts,
          before: opening.owners,
          prospective,
          affectedPaths: ["src/App.tsx"],
          currentEntryChanged: false,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            ["src/App.tsx"],
            opening.owners.client.entry,
            () => {},
          ),
          observe() {},
        },
        new AbortController().signal,
      );
    } catch (error) {
      failure = error;
    }
    expect(adaptPreparationFailureV1(failure)).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_UNRESOLVED_IMPORT", fault: "user" }],
    });
    const repaired = await factsFor(source, "export function addTodo() { return undefined; }");
    expect(await provider.prepare(repaired, new AbortController().signal)).toMatchObject({
      kind: "prepared",
    });
    // Real work, not variance: preparation plus one real opening emission and a
    // second preparation measured ~12s under package load (~15s solo), against
    // the 5s file default. The ceiling leaves ordinary CI headroom.
  }, 30_000);

  it("emits a Router-table client entry whose route components live in another file", async () => {
    // BUG-019: the entry renders the createRouter table, and its route components live in
    // another file.
    const { facts } = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: {
          revision: 1,
          files: [
            ["src/Home.tsx", "export function Home() { return <div>home</div>; }"],
            [
              "src/App.tsx",
              'import { createRouter } from "@solidjs/router"; import { Home } from "./Home"; const Router = createRouter({ routes: [{ path: "/", component: Home }] }); export default function App() { return <Router>{(props) => props.children}</Router>; }',
            ],
          ].map(([path, source]) => ({
            path: path!,
            kind: "module" as const,
            bytes: new TextEncoder().encode(source),
          })),
        },
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    const provider = createProjectOwnerProviderV1({
      projectId: "routes-only",
      tenantId: "routes-only",
      activationId: `b3:${"a".repeat(64)}`,
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      preferredModule: "src/App.tsx",
      clientEcosystemBuilder: await installedEcosystemBuilder(),
      clientPorts: {
        publish: async (modules) => ({
          imageId: asReleaseImageId(
            hashCanonicalId(
              "b3:",
              new TextEncoder().encode(modules.map((module) => module.hash).join("\0")),
            ),
          ),
        }),
      },
      sourceRosterHead: (projectId) => ({
        sessionId: "routes-only",
        walEpoch: "epoch",
        seq: 1,
        projectId,
      }),
    });
    const prepared = await provider.prepare(facts, new AbortController().signal);
    if (prepared.kind !== "prepared") throw new Error("opening was not prepared");
    const emitted = await provider.emit(facts, prepared.prepared, new AbortController().signal);
    if (emitted.kind !== "prepared") throw new Error("opening was not emitted");
    expect(emitted.owners.client.entryPath).toBe("src/App.tsx");
  });

  it.each([
    { client: "fails", server: "fails", reported: "client" },
    { client: "fails", server: "admits", reported: "client" },
    { client: "succeeds", server: "fails", reported: "server" },
  ] as const)(
    "a complete owner pass whose client compile $client and whose server build $server reports the $reported failure",
    async ({ client, server, reported }) => {
      // The server build overlaps the client compile; a client failure still precedes a server one.
      const { facts } = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: {
            revision: 1,
            files: [
              [
                "src/App.tsx",
                'import { load } from "./orders"; export default function App() { return <button onClick={() => load()}>Load</button>; }',
              ],
              [
                "src/orders.ts",
                server === "fails"
                  ? 'import pad from "left-pad"; export async function load() { "use server"; return pad("x", 3); }'
                  : 'export async function load() { "use server"; return "x"; }',
              ],
            ].map(([path, source]) => ({
              path: path!,
              kind: "module" as const,
              bytes: new TextEncoder().encode(source),
            })),
          },
          assets: { revision: 1, assets: [] },
          derivationContext: context(),
        },
        new AbortController().signal,
      );
      const provider = createProjectOwnerProviderV1({
        projectId: "precedence",
        tenantId: "precedence",
        activationId: `b3:${"a".repeat(64)}`,
        linkedProfile: BOUNDED_SERVER_NF_PROFILE,
        preferredModule: "src/App.tsx",
        clientEcosystemBuilder: await installedEcosystemBuilder(),
        clientPorts: {
          publish: async (modules) => {
            if (client === "fails")
              throw new ClientCompileError("<image>", "transpile", "publish failed");
            return {
              imageId: asReleaseImageId(
                hashCanonicalId(
                  "b3:",
                  new TextEncoder().encode(modules.map((module) => module.hash).join("\0")),
                ),
              ),
            };
          },
        },
        sourceRosterHead: (projectId) => ({
          sessionId: "precedence",
          walEpoch: "epoch",
          seq: 1,
          projectId,
        }),
      });
      const prepared = await provider.prepare(facts, new AbortController().signal);
      if (prepared.kind !== "prepared") throw new Error("opening was not prepared");
      let builds = 0;
      const sink: Partial<WorkSinkV1> = {
        count: (name, amount = 1) => {
          if (name === "service.server-artifact-build") builds += amount;
        },
      };
      const globals = globalThis as { __karstWorkSinkV1?: unknown };
      globals.__karstWorkSinkV1 = sink;
      let failure: unknown;
      try {
        await provider.emit(facts, prepared.prepared, new AbortController().signal);
      } catch (error) {
        failure = error;
      } finally {
        delete globals.__karstWorkSinkV1;
      }
      // The server build ran beside the failing client compile.
      expect(builds).toBe(1);
      expect(adaptPreparationFailureV1(failure)).toMatchObject(
        reported === "client"
          ? {
              kind: "held",
              diagnostics: [
                {
                  code: "KST_CLIENT_COMPILE_FAILED",
                  message: "KST_CLIENT_COMPILE_FAILED: publish failed",
                },
              ],
            }
          : {
              kind: "refused",
              diagnostics: [
                {
                  code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
                  fault: "user",
                  repair: { id: "add-direct-dependency", params: { package: "left-pad" } },
                },
              ],
            },
      );
    },
    30_000,
  );

  it("preserves coded effects refusals as terminal user diagnostics", () => {
    const error = new EffectsRejectError(
      "KST_UNSUPPORTED_SOURCE_FORM",
      "App: unknown future callback argument used for member authority extraction",
    );
    expect(adaptPreparationFailureV1(error)).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_UNSUPPORTED_SOURCE_FORM",
          fault: "user",
          message: error.message,
          repair: { id: "fix-parse-error", params: {} },
        },
      ],
    });
  });

  it("preserves effects-owned metadata for ambient-authority refusals", () => {
    const error = new EffectsRejectError(
      "KST_AMBIENT_AUTHORITY_FORBIDDEN",
      "App: free undeclared call root 'Date'",
      {
        name: "Date",
      },
    );
    expect(adaptPreparationFailureV1(error)).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_AMBIENT_AUTHORITY_FORBIDDEN",
          fault: "user",
          message: error.message,
          repair: { id: "remove-ambient-authority", params: { name: "Date" } },
        },
      ],
    });
  });

  it("names the admitted form of a JSX && under ||, an import() and an ownership overlap", () => {
    // The rows of three refused live-brief writes (2026-11-27): support-dashboard and tool-library.
    const row = (modulePath: string, params: Record<string, unknown>) => ({
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
      fault: "user" as const,
      reason: params.reason as "unsupported-construct" | "ownership-overlap",
      modulePath,
      repair: { id: "choose-supported-execution-profile" as const, params },
    });
    const messages = (params: Record<string, unknown>, modulePath = "src/routes/index.tsx") =>
      adaptPreparationFailureV1(new NfPublicationError([row(modulePath, params)])).diagnostics.map(
        (diagnostic) => diagnostic.message,
      );
    const nodeId = "b3:904857ab0e65a87f3b259b21e3371ca9";
    expect(
      messages({ kind: "jsx-and-condition-under-or", nodeId, reason: "unsupported-construct" }),
    ).toEqual([
      "KST_EXECUTION_PROFILE_UNSUPPORTED unsupported-construct: src/routes/index.tsx (jsx-and-condition-under-or): " +
        "a JSX && condition under || or ??, such as a && <X /> || c. Write it as a ? <X /> : c.",
    ]);
    expect(
      messages(
        {
          kind: "DynamicImport",
          nodeId: "b3:0ae6aa8dd2858889fbaef254af2e1727",
          reason: "unsupported-construct",
          replacement: "use-static-import",
          specifier: "karst/db",
        },
        "src/operations.ts",
      ),
    ).toEqual([
      'KST_EXECUTION_PROFILE_UNSUPPORTED unsupported-construct: src/operations.ts (DynamicImport): Replace import("karst/db") ' +
        'with a static import at the top of the module: import { … } from "karst/db".',
    ]);
    // A package names dependency_add; a computed specifier names both forms.
    const dynamicImport = (specifier?: string) =>
      messages(
        {
          kind: "DynamicImport",
          nodeId,
          reason: "unsupported-construct",
          replacement: "use-static-import",
          ...(specifier === undefined ? {} : { specifier }),
        },
        "src/chess.ts",
      );
    expect(dynamicImport("js-chess-engine")).toEqual([
      "KST_EXECUTION_PROFILE_UNSUPPORTED unsupported-construct: src/chess.ts (DynamicImport): " +
        "Add js-chess-engine with dependency_add if it is not installed, then import it statically " +
        'at the top of the module: import { … } from "js-chess-engine".',
    ]);
    // A subpath names its package; a vendored URL is imported statically.
    expect(dynamicImport("@scope/pkg/sub")).toEqual([
      "KST_EXECUTION_PROFILE_UNSUPPORTED unsupported-construct: src/chess.ts (DynamicImport): " +
        "Add @scope/pkg with dependency_add if it is not installed, then import it statically " +
        'at the top of the module: import { … } from "@scope/pkg/sub".',
    ]);
    expect(dynamicImport("lodash/debounce")).toEqual([
      "KST_EXECUTION_PROFILE_UNSUPPORTED unsupported-construct: src/chess.ts (DynamicImport): " +
        "Add lodash with dependency_add if it is not installed, then import it statically " +
        'at the top of the module: import { … } from "lodash/debounce".',
    ]);
    // A `package.json` "imports" subpath is the project's own: no package to add.
    expect(dynamicImport("#utils/a")).toEqual([
      "KST_EXECUTION_PROFILE_UNSUPPORTED unsupported-construct: src/chess.ts (DynamicImport): " +
        'Replace import("#utils/a") with a static import at the top of the module: ' +
        'import { … } from "#utils/a".',
    ]);
    expect(dynamicImport("https://mods.test/a.js")).toEqual([
      "KST_EXECUTION_PROFILE_UNSUPPORTED unsupported-construct: src/chess.ts (DynamicImport): " +
        'Replace import("https://mods.test/a.js") with a static import at the top of the module: ' +
        'import { … } from "https://mods.test/a.js".',
    ]);
    expect(dynamicImport()).toEqual([
      "KST_EXECUTION_PROFILE_UNSUPPORTED unsupported-construct: src/chess.ts (DynamicImport): " +
        "Import the module statically at the top of the module. For a package, add it with " +
        'dependency_add and import its name: import { … } from "name".',
    ]);
    expect(
      messages(
        {
          binding: "src/operations.ts",
          reason: "ownership-overlap",
          users: ["src/routes/index.tsx"],
        },
        "src/operations.ts",
      ),
    ).toEqual([
      "KST_EXECUTION_PROFILE_UNSUPPORTED ownership-overlap: src/operations.ts. src/routes/index.tsx runs as an ES module " +
        "and imports src/operations.ts, which is interpreted. When src/routes/index.tsx has " +
        '"use esm" only for a construct the interpreter refused, rewrite that construct and remove its ' +
        '"use esm"; otherwise add "use esm" as the first line of src/operations.ts.',
    ]);
    expect(
      messages(
        {
          binding: "src/market/tickers.ts",
          reason: "ownership-overlap",
          users: ["src/market/ledger.ts", "src/market/engine.ts"],
        },
        "src/market/tickers.ts",
      ),
    ).toEqual([
      "KST_EXECUTION_PROFILE_UNSUPPORTED ownership-overlap: src/market/tickers.ts. src/market/ledger.ts, " +
        "src/market/engine.ts run as an ES module and import src/market/tickers.ts, which is interpreted. " +
        'When src/market/ledger.ts, src/market/engine.ts have "use esm" only for a construct the ' +
        'interpreter refused, rewrite that construct and remove its "use esm"; otherwise add "use esm" ' +
        "as the first line of src/market/tickers.ts.",
    ]);
  });

  it("refuses a user row of a publication refusal and holds a system row", () => {
    const row = {
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
      fault: "user" as const,
      reason: "unsupported-construct" as const,
      modulePath: "src/actions.ts",
      localName: "i",
      repair: {
        id: "choose-supported-execution-profile" as const,
        params: {
          reason: "unsupported-construct",
          binding: "i",
          cause:
            "KST_UNSUPPORTED_SOURCE_FORM: top-level: unsupported fork-local callable in binding 'i'",
        },
      },
    };
    const refused = adaptPreparationFailureV1(new NfPublicationError([row]));
    expect(refused.kind).toBe("refused");
    expect(refused.diagnostics[0].message).toBe(
      "KST_EXECUTION_PROFILE_UNSUPPORTED unsupported-construct: i in src/actions.ts (KST_UNSUPPORTED_SOURCE_FORM: top-level: unsupported fork-local callable in binding 'i')",
    );
    const system = {
      code: "KST_ADMISSION_ARTIFACT_MISMATCH" as const,
      fault: "system" as const,
      reason: "project-envelope-mismatch" as const,
      repair: {
        id: "report-system-fault" as const,
        params: { reason: "project-envelope-mismatch" },
      },
    };
    const held = adaptPreparationFailureV1(new NfPublicationError([row, system]));
    expect(held.kind).toBe("held");
    expect(held.diagnostics[0].code).toBe("KST_ADMISSION_ARTIFACT_MISMATCH");
  });

  it("preserves coded client compile refusals including file from the slot", () => {
    const error = new ClientUnboundTagError("src/App.tsx#App", "DoesNotExist");
    expect(adaptPreparationFailureV1(error)).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_UNBOUND_COMPONENT_TAG",
          fault: "user",
          message: error.message,
          file: "src/App.tsx",
          repair: { id: "bind-or-import-component", params: { tag: "DoesNotExist" } },
        },
      ],
    });
  });

  it("holds coded system compiler failures", () => {
    const error = new ClientCompileError(
      "<ecosystem>",
      "transpile",
      "ecosystem candidate was not persisted before acceptance",
    );
    expect(adaptPreparationFailureV1(error)).toEqual({
      kind: "held",
      diagnostics: [
        {
          code: "KST_CLIENT_COMPILE_FAILED",
          fault: "system",
          message: error.message,
          repair: {
            id: "report-system-fault",
            params: { slot: "<ecosystem>", phase: "transpile" },
          },
        },
      ],
    });
  });

  it("remaps a missing client entry to an author refusal", () => {
    expect(adaptPreparationFailureV1(new ClientMissingClientEntryError())).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_CLIENT_ENTRY_MISSING",
          fault: "user",
          message: "KST_CLIENT_ENTRY_MISSING: revision has no client declaration to enter",
          repair: { id: "add-client-entry", params: { action: "add a client entry" } },
        },
      ],
    });
  });

  it("remaps an unresolved admitted ecosystem specifier to an author refusal", () => {
    const error = new ClientCompileError(
      "<ecosystem>",
      "transpile",
      'Build failed with 1 error:\nclient-ecosystem-entry.js:1:14: ERROR: Could not resolve "no-such-pkg-xyz"',
    );
    expect(adaptPreparationFailureV1(error)).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_UNLOADABLE_IMPORT_SPECIFIER",
          fault: "user",
          message:
            'KST_UNLOADABLE_IMPORT_SPECIFIER: admitted foreign specifier "no-such-pkg-xyz" does not resolve',
          repair: {
            id: "remove-import",
            params: { specifier: "no-such-pkg-xyz" },
          },
        },
      ],
    });
  });

  it("preserves catalog Tier-0 contract refusals with file and node", () => {
    const error = new ViewStateError({
      code: "KST_ELEMENT_BINDING_INVALID",
      fault: "user",
      message:
        "checkpoint element binding violates its component contract: catalog Tier-0 production derivation refused an occurrence",
      file: "src/App.tsx",
      node: "#local:root.1",
      repair: {
        id: "fix-element-binding",
        params: {
          view: "#local:root.1",
          component: "For",
          issues: [{ kind: "unknown", path: ["fallback"] }],
        },
      },
    });
    expect(adaptPreparationFailureV1(error)).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ELEMENT_BINDING_INVALID",
          fault: "user",
          message: error.message,
          file: "src/App.tsx",
          node: "#local:root.1",
          repair: {
            id: "fix-element-binding",
            params: {
              view: "#local:root.1",
              component: "For",
              issues: [{ kind: "unknown", path: ["fallback"] }],
            },
          },
        },
      ],
    });
  });

  it("preserves normalize refusals as terminal diagnostics", () => {
    const error = new NormalizeError("KST_UNSUPPORTED_SOURCE_FORM", "unsupported AsExpression");
    expect(adaptPreparationFailureV1(error)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_UNSUPPORTED_SOURCE_FORM",
          fault: "user",
          repair: { id: "fix-parse-error" },
        },
      ],
    });
  });

  it("refuses a coded user producer error whose registry row names no repair, with no repair", () => {
    // KST_INTERPRETED_FORM_UNSUPPORTED's registry row has `repairId: null`.
    const error = Object.assign(new Error("String.prototype.substr is not supported"), {
      code: "KST_INTERPRETED_FORM_UNSUPPORTED",
      fault: "user" as const,
    });
    const adapted = adaptPreparationFailureV1(error);
    expect(adapted).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_INTERPRETED_FORM_UNSUPPORTED",
          fault: "user",
          message: error.message,
        },
      ],
    });
    expect("repair" in adapted.diagnostics[0]).toBe(false);
  });

  it("holds a refusal row set that contains a system row, reporting every row with the system row first", () => {
    const repair = (binding: string) => ({
      id: "choose-supported-execution-profile",
      params: { reason: "missing-binding", binding },
    });
    const error = new ApplicationClientAdmissionError([
      {
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        fault: "user",
        reason: "missing-binding",
        modulePath: "src/App.tsx",
        localName: "x",
        repair: repair("x"),
      },
      {
        code: "KST_ADMISSION_ARTIFACT_MISMATCH",
        fault: "system",
        reason: "project-envelope-mismatch",
        repair: { id: "report-system-fault", params: { reason: "project-envelope-mismatch" } },
      },
      {
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        fault: "user",
        reason: "missing-binding",
        modulePath: "src/App.tsx",
        localName: "y",
        repair: repair("y"),
      },
    ]);
    expect(adaptPreparationFailureV1(error)).toEqual({
      kind: "held",
      diagnostics: [
        {
          code: "KST_ADMISSION_ARTIFACT_MISMATCH",
          fault: "system",
          message: "KST_ADMISSION_ARTIFACT_MISMATCH project-envelope-mismatch",
          repair: { id: "report-system-fault", params: { reason: "project-envelope-mismatch" } },
        },
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          fault: "user",
          file: "src/App.tsx",
          message: "KST_EXECUTION_PROFILE_UNSUPPORTED missing-binding: x in src/App.tsx",
          repair: repair("x"),
        },
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          fault: "user",
          file: "src/App.tsx",
          message: "KST_EXECUTION_PROFILE_UNSUPPORTED missing-binding: y in src/App.tsx",
          repair: repair("y"),
        },
      ],
    });
  });

  it("holds an unknown throw under the step that failed and logs its stack, keeping its message", () => {
    const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      const error = new Error("Unsupported platform: linux wasm LE");
      expect(adaptPreparationFailureV1(error, "owner-emission")).toEqual({
        kind: "held",
        diagnostics: [
          {
            code: "KST_AUTHORING_COORDINATION_FAILED",
            fault: "system",
            message: "Unsupported platform: linux wasm LE",
            repair: {
              id: "report-system-fault",
              params: { component: "project-preparation", step: "owner-emission" },
            },
          },
        ],
      });
      expect(write).toHaveBeenCalledExactlyOnceWith(
        `preparation-fault: owner-emission: ${error.stack}\n`,
      );
    } finally {
      write.mockRestore();
    }
  });

  it("logs nothing when a caller only classifies a failure and rethrows it", () => {
    const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      expect(adaptPreparationFailureV1(new TypeError("not a user fault")).kind).toBe("held");
      expect(write).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  it("keeps legitimate KST_AUTHORING_COORDINATION_FAILED envelopes held", () => {
    const error = Object.assign(new Error("selector is not a final-schema record"), {
      code: "KST_AUTHORING_COORDINATION_FAILED",
      fault: "system" as const,
      repair: {
        id: "report-system-fault",
        params: { component: "accepted-history-input", reason: "malformed-input" },
      },
    });
    expect(adaptPreparationFailureV1(error)).toEqual({
      kind: "held",
      diagnostics: [
        {
          code: "KST_AUTHORING_COORDINATION_FAILED",
          fault: "system",
          message: error.message,
          repair: {
            id: "report-system-fault",
            params: { component: "accepted-history-input", reason: "malformed-input" },
          },
        },
      ],
    });
  });

  it("keeps lost-commit recovery codes reconciling", () => {
    const error = Object.assign(
      new Error("durable tool invocation recovery cannot yet prove accepted or refused"),
      {
        code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN",
        fault: "system" as const,
        repair: {
          id: "reconcile-tool-invocation",
          params: { reason: "outcome-unknown" },
        },
      },
    );
    expect(adaptPreparationFailureV1(error)).toEqual({
      kind: "held",
      diagnostics: [
        {
          code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN",
          fault: "system",
          message: error.message,
          repair: { id: "reconcile-tool-invocation", params: { reason: "outcome-unknown" } },
        },
      ],
    });
  });
});
