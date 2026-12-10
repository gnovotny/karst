import { analyzeModule } from "@karst/nf-effects";
import { describe, expect, test, vi } from "vitest";
import * as effects from "@karst/nf-effects";
import { nativeFactsViewV1 } from "@karst/nf-transform";
import { buildDeclIndex, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

import { admittedCallableOccurrencesOf } from "../src/admitted-callable-occurrences.js";
import { walkAuthoredProject } from "../src/authored-project-inventory.js";
import {
  deriveColdSemanticProject,
  deriveProject,
  unresolvedElementTagDiagnostic,
} from "../src/project-derive.js";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs.js";
import {
  adoptRestoredServerCallablePartsV1,
  analyzeProjectServerCallables,
  deriveServerOperations,
  serverCallableAnalysisDerivationOriginV1,
  serverCallableAnalysisSnapshotV1,
  restoreServerCallableAnalysisV1,
  serverInlineCallableAnalysisV1,
} from "../src/server-operation-derive.js";
import {
  planNativeServerReferences,
  projectNativeServerReferences,
} from "../src/native-server-references.js";
import { createServerAnalysisRetentionV1 } from "../src/server-analysis-retention.js";
import { serverAnalysisModuleKeysV1 } from "../src/project-owner-provider.js";
import { createClientRestoreGuardV1 } from "@karst/client-compiler/session-compile";

const PATH = "app/main.tsx";
const SOURCE = [
  "let hits = 0;",
  "export function producer() { hits = hits + 1; }",
  "function makeHandler() { return () => producer(); }",
  "const handler = makeHandler();",
  'export async function route() { "use server"; handler(); }',
  "export function App() { return <button onClick={handler}>Run</button>; }",
  "export function unrelatedFactory() {",
  "  function producer() { return 0; }",
  "  return () => producer();",
  "}",
  "",
].join("\n");

async function project() {
  return deriveProject([{ path: PATH, source: SOURCE }]);
}

/** Publication with effects analysis on, whose route envelopes these tests read. */
function publish(derived: Awaited<ReturnType<typeof deriveProject>>, tenantId: string) {
  const file = derived.files[0]!;
  return buildPartitionedVersionArtifact({
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    project: derived,
    tenantId,
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { modulePath: file.path, imports: file.imports },
  });
}

// These tests read the effects analysis' facts: each derivation passes `effectsAnalysis: true`.
describe("retained callable facts at daemon analysis producers", () => {
  test("an HTTP handler is an analyzed server root without an operation row or reference", async () => {
    const path = "app/routes/api/hits.tsx";
    const derived = await deriveProject([
      {
        path,
        source: [
          "let hits = 0;",
          "function bump() { hits = hits + 1; }",
          "export async function POST(): Promise<number> { bump(); return hits; }",
          'export async function save(): Promise<number> { "use server"; return hits; }',
          "export function App() { return <button onClick={() => void save()}>Save</button>; }",
          "",
        ].join("\n"),
      },
    ]);
    const declarations = buildDeclIndex(
      derived.files.map((file) => ({
        path: file.path,
        module: file.module.nf,
        imports: file.imports,
      })),
    );
    const pins = { programId: "program:http", activationId: "activation:http" };
    const plan = planNativeServerReferences(nativeFactsViewV1(derived), derived);
    const derivation = await deriveServerOperations(
      derived,
      declarations,
      pins,
      {
        ...plan,
        httpRoots: [{ modulePath: path, localName: "POST" }],
      },
      undefined,
      undefined,
      true,
    );
    const post = derivation.callableAnalysis.closures.find(
      (closure) => closure.root.localName === "POST",
    );
    expect(post?.effects.transitive).toContain("writes module:hits (exact)");
    expect(post?.reachedDeclarations.map((row) => row.localName)).toContain("bump");
    // Only the "use server" function mints an operation row and an RPC reference.
    expect(derivation.serverOperations).toHaveLength(1);
    expect(JSON.stringify(derivation.serverOperations)).not.toContain("POST");
    expect(plan.functions.map((row) => row.key)).not.toContainEqual(
      expect.stringContaining("POST"),
    );
    const references = await projectNativeServerReferences({
      plan,
      project: derived,
      operations: derivation.serverOperations,
      pins,
    });
    expect(references.references.map((row) => row.exportName)).toEqual(["save"]);
  });

  test("memo reuse retains each operation derivation's exact project and pins", async () => {
    const derived = await project();
    const declarations = buildDeclIndex(
      derived.files.map((file) => ({
        path: file.path,
        module: file.module.nf,
        imports: file.imports,
      })),
    );
    const firstPins = { programId: "program:first", activationId: "activation:first" };
    const secondPins = { programId: "program:second", activationId: "activation:second" };
    const first = await deriveServerOperations(derived, declarations, firstPins);
    const second = await deriveServerOperations(derived, declarations, secondPins);
    expect(first.callableAnalysis).not.toBe(second.callableAnalysis);
    expect(first.callableAnalysis.closures).toBe(second.callableAnalysis.closures);
    expect(serverCallableAnalysisDerivationOriginV1(first.callableAnalysis)).toEqual({
      project: derived,
      pins: firstPins,
    });
    expect(serverCallableAnalysisDerivationOriginV1(second.callableAnalysis)).toEqual({
      project: derived,
      pins: secondPins,
    });
    const successor = { ...derived, files: Object.freeze([...derived.files]) };
    await deriveServerOperations(successor, declarations, secondPins);
    const firstRoots = serverCallableAnalysisSnapshotV1(derived)[0]!.roots;
    const successorRoots = serverCallableAnalysisSnapshotV1(successor)[0]!.roots;
    expect(successorRoots).not.toBe(firstRoots);
    expect(successorRoots).toEqual(firstRoots);
    expect(successorRoots.length).toBeGreaterThan(0);
    for (const [at, root] of successorRoots.entries()) expect(root).toBe(firstRoots[at]);
  });

  test("restores server-policy results separately and misses changed roots, exports, imports and helpers", async () => {
    const derived = await project();
    const roots = [{ modulePath: PATH, localName: "route" }];
    const original = analyzeProjectServerCallables(derived, roots, true);
    const saved = JSON.parse(JSON.stringify(serverCallableAnalysisSnapshotV1(derived)));
    const restored = Object.freeze({ ...derived, files: Object.freeze([...derived.files]) });
    restoreServerCallableAnalysisV1(restored, saved);
    const producer = vi.spyOn(effects, "analyzeProjectCallables");
    try {
      expect(analyzeProjectServerCallables(restored, roots, true)).toEqual(original);
      expect(producer).not.toHaveBeenCalled();
      expect(
        analyzeProjectServerCallables(
          restored,
          [{ modulePath: PATH, localName: "producer" }],
          true,
        ),
      ).not.toEqual(original);
      expect(producer).toHaveBeenCalledTimes(1);
      const differentImports = {
        ...restored,
        files: restored.files.map((file) => ({
          ...file,
          imports: [
            ...file.imports,
            { local: "named", imported: "named", specifier: "some-library", resolved: true },
          ],
        })),
      };
      analyzeProjectServerCallables(differentImports, roots, true);
      expect(producer).toHaveBeenCalledTimes(2);
    } finally {
      producer.mockRestore();
    }
    const changed = await deriveProject([
      { path: PATH, source: SOURCE.replace("hits = hits + 1", "hits = hits + 2") },
    ]);
    expect(
      analyzeProjectServerCallables(changed, roots, true).closures[0]!.reachedDeclarations.find(
        (row) => row.localName === "producer",
      )!.declarationId,
    ).not.toBe(
      original.closures[0]!.reachedDeclarations.find((row) => row.localName === "producer")!
        .declarationId,
    );
  });

  test("server-policy snapshot distinguishes equal inline declarations by occurrence and rewritten name", async () => {
    const pins = {
      programId: "program:restored-inline",
      activationId: "activation:restored-inline",
    };
    const derived = await deriveProject(
      [
        {
          path: PATH,
          source:
            'export function First(){ const run = async () => { "use server"; return 1; }; return <button>{String(run)}</button>; }\n' +
            'export function Second(){ const run = async () => { "use server"; return 1; }; return <button>{String(run)}</button>; }\n',
        },
      ],
      { routing: undefined, artifactPins: pins },
    );
    const additions = serverCallableAnalysisSnapshotV1(derived).flatMap((entry) => entry.additions);
    expect(additions).toHaveLength(2);
    expect(additions[0]!.declarationId).toBe(additions[1]!.declarationId);
    expect(additions[0]!.occurrencePath).not.toEqual(additions[1]!.occurrencePath);
    expect(additions[0]!.analysisName).not.toBe(additions[1]!.analysisName);
  });

  test("one project callable pass covers named roots and every inline site", async () => {
    const pins = { programId: "program:one-pass", activationId: "activation:one-pass" };
    const sources = [
      ...[0, 1, 2].map((at) => ({
        path: `app/s${at}.ts`,
        source: `export const f${at} = async (x: string): Promise<string> => { "use server"; return x; };\n`,
      })),
      {
        path: PATH,
        source: [
          ...[0, 1, 2].map((at) => `import { f${at} } from "./s${at}";`),
          'export async function named(): Promise<string> { "use server"; return "n"; }',
          'export function App() { return <button onClick={() => { void f0("a"); void f1("b"); void f2("c"); void named(); }} />; }',
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(sources, { routing: undefined, artifactPins: pins });
    const declarations = buildDeclIndex(
      derived.files.map((file) => ({
        path: file.path,
        module: file.module.nf,
        imports: file.imports,
      })),
    );
    // A fresh files array misses the producer memo, as a new revision does.
    const fresh = { ...derived, files: Object.freeze([...derived.files]) };
    const producer = vi.spyOn(effects, "analyzeProjectCallables");
    try {
      const derivation = await deriveServerOperations(
        fresh,
        declarations,
        pins,
        planNativeServerReferences(nativeFactsViewV1(fresh), fresh),
        undefined,
        undefined,
        true,
      );
      expect(producer).toHaveBeenCalledTimes(1);
      expect(producer.mock.calls[0]![0].roots).toHaveLength(4);
      expect(derivation.serverOperations).toHaveLength(4);
      expect(derivation.callableAnalysis.closures.map((closure) => closure.root.localName)).toEqual(
        ["named"],
      );
    } finally {
      producer.mockRestore();
    }
  });

  test("the shared projection contains only admitted retained callables", async () => {
    const derived = await project();
    const module = derived.files[0]!.module;
    const facts = admittedCallableOccurrencesOf(PATH, module);

    expect([...facts]).toEqual(
      [...module.admittedClosures]
        .filter(
          ([, row]) =>
            row.disposition === "retained-compiled" &&
            row.occurrence.role === "callable" &&
            row.occurrence.owner.modulePath === PATH,
        )
        .map(([key, row]) => [
          key,
          {
            occurrence: row.occurrence,
            disposition: "retained-compiled",
          },
        ]),
    );
    expect([...facts.values()].every((fact) => Object.isFrozen(fact))).toBe(true);
    expect(
      [...facts.values()].some((fact) => fact.occurrence.owner.localName === "makeHandler"),
    ).toBe(true);
    expect(
      [...facts.values()].some(
        (fact) =>
          fact.occurrence.owner.localName === "makeHandler" &&
          fact.occurrence.occurrencePath.length > 0,
      ),
    ).toBe(true);
  });

  test("the shared projection leaves a reached imported callable with its owner module", async () => {
    const derived = await deriveProject([
      {
        path: "app/lib.tsx",
        source: "export function helper() { return 1; }\n",
      },
      {
        path: "app/main.tsx",
        source: [
          'import { helper } from "./lib";',
          "export function App() { return <p>{helper()}</p>; }",
          "",
        ].join("\n"),
      },
    ]);
    const main = derived.files.find((file) => file.path === "app/main.tsx")!;
    const lib = derived.files.find((file) => file.path === "app/lib.tsx")!;

    // The caller keeps no copy of the callee's row: a copy would follow the callee's body.
    expect(
      [...main.module.admittedClosures.values()].some(
        (row) => row.occurrence.owner.modulePath === "app/lib.tsx",
      ),
    ).toBe(false);
    expect(
      [...admittedCallableOccurrencesOf(main.path, main.module).values()].every(
        (fact) => fact.occurrence.owner.modulePath === main.path,
      ),
    ).toBe(true);
    expect([...admittedCallableOccurrencesOf(lib.path, lib.module).values()]).toContainEqual(
      expect.objectContaining({
        occurrence: expect.objectContaining({
          owner: { modulePath: "app/lib.tsx", localName: "helper" },
        }),
      }),
    );
  });

  test("publication and server-callable derivation retain the factory callback effect", async () => {
    const derived = await project();
    const analysis = analyzeProjectServerCallables(
      derived,
      [
        {
          modulePath: PATH,
          localName: "route",
        },
      ],
      true,
    );
    const closure = analysis.closures[0]!;

    expect(closure.effects.transitive).toContain("writes module:hits (exact)");
    expect(closure.reachedDeclarations.map((row) => row.localName)).toEqual(
      expect.arrayContaining(["route", "makeHandler", "producer"]),
    );

    const artifact = await publish(derived, "tenant-retained-callable");
    expect(
      artifact.routes.find((candidate) => candidate.path === `${PATH}/route`)?.envelope.effects,
    ).toContainEqual({ kind: "writes", subject: "module:hits", tier: "exact" });
  });

  test("server-callable derivation authenticates callbacks inside a nested JSX component", async () => {
    const derived = await deriveProject([
      {
        path: PATH,
        source: [
          'import * as Solid from "solid-js";',
          "const events = [];",
          "function record(entry) { events.push(entry); }",
          'export async function route() { "use server"; return 1; }',
          "export function App() {",
          "  const [value, setValue] = Solid.createSignal(0);",
          "  function Watcher() {",
          '    return <button onClick={() => { record("increment"); setValue(value() + 1); }}>Increment</button>;',
          "  }",
          "  return <Watcher />;",
          "}",
          "",
        ].join("\n"),
      },
    ]);

    const analysis = analyzeProjectServerCallables(derived, [
      {
        modulePath: PATH,
        localName: "route",
      },
    ]);
    expect(unresolvedElementTagDiagnostic(derived)).toBeNull();
    expect(analysis.closures).toHaveLength(1);
    await expect(publish(derived, "tenant-nested-component")).resolves.toBeDefined();
  });

  test("server-callable derivation authenticates a retained handler inside an ordinary map callback", async () => {
    const derived = await deriveProject([
      {
        path: PATH,
        source: [
          'import { createSignal } from "solid-js";',
          'export async function route() { "use server"; return 1; }',
          "export function App() {",
          '  const [filter, setFilter] = createSignal<"all" | "active">("all");',
          '  return <div>{(["all", "active"] as const).map(option =>',
          "    <button onClick={() => setFilter(option)}>{option}</button>",
          "  )}</div>;",
          "}",
          "",
        ].join("\n"),
      },
    ]);
    const file = derived.files[0]!;

    expect(() =>
      analyzeProjectServerCallables(derived, [
        {
          modulePath: PATH,
          localName: "route",
        },
      ]),
    ).not.toThrow();

    const retainedHandler = [...file.module.admittedClosures.values()].find(
      (closure) =>
        closure.disposition === "retained-compiled" &&
        closure.dependencies.some((dependency) => dependency.reference.name === "option"),
    );
    expect(retainedHandler).toEqual(
      expect.objectContaining({
        disposition: "retained-compiled",
        dependencies: expect.arrayContaining([
          expect.objectContaining({
            reference: expect.objectContaining({ name: "option" }),
            resolution: expect.objectContaining({
              status: "bound",
              target: expect.objectContaining({
                localName: "option",
                bindingKind: "parameter",
              }),
            }),
          }),
        ]),
      }),
    );
  });

  test("authored inventory keeps DOM-id-colliding nested JSX sites distinct in the enclosing owner", async () => {
    const derived = await deriveProject([
      {
        path: PATH,
        source: [
          "export function App() {",
          '  function Watcher() { return <span id="watcher">on</span>; }',
          '  return <><Watcher /><span id="watcher">off</span></>;',
          "}",
          "",
        ].join("\n"),
      },
    ]);

    const sites = walkAuthoredProject(derived).elementSites.filter(
      (site) => site.node.atoms[0] === "span",
    );
    expect(sites.map((site) => site.ref.container)).toEqual([
      { scope: "module", modulePath: PATH, localName: "App" },
      { scope: "module", modulePath: PATH, localName: "App" },
    ]);
    expect(new Set(sites.map((site) => site.ref.siteId)).size).toBe(2);
  });

  test("the captured producer's write lands on its factory, not on an unrelated shadow", async () => {
    const derived = await project();
    const file = derived.files[0]!;
    const facts = admittedCallableOccurrencesOf(file.path, file.module);
    const effects = analyzeModule(file.module.nf, {
      admittedCallableOccurrences: { modulePath: file.path, facts },
    });
    const write = { kind: "writes", subject: "module:hits", tier: "exact" };

    expect(effects.functions.makeHandler!.effects).toContainEqual(write);
    expect(effects.functions.unrelatedFactory!.effects).not.toContainEqual(write);
  });

  test("native and package server Promise timers prepare and opaque callback refusals locate the authored owner (#967)", async () => {
    const app =
      'import { createMemo } from "solid-js";\n' +
      'import { pause } from "./server";\nexport function App(){ const value = createMemo(() => pause(1)); return <p>{value()}</p>; }';
    // A package calls the executor with unmodelled data (#1372); a returned
    // callback receives unknown future arguments and refuses where it escapes.
    const REFUSED = "return (resolve: () => void) => setTimeout(resolve, ms);";
    const source = (constructor: string, tail = 'return "done";') =>
      'import { Promise as PackagePromise } from "opaque-timer-package";\n\n' +
      "export async function pause(ms: number): Promise<unknown> {\n" +
      '  "use server";\n' +
      `  await new ${constructor}((resolve) => setTimeout(resolve, ms));\n` +
      `  ${tail}\n}`;
    const derive = async (constructor: string, tail?: string) => {
      const project = await deriveColdSemanticProject(
        [
          { path: "src/App.tsx", source: app },
          { path: "src/server.ts", source: source(constructor, tail) },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      );
      return analyzeProjectServerCallables(
        project,
        [
          {
            modulePath: "src/server.ts",
            localName: "pause",
          },
        ],
        true,
      );
    };
    await expect(derive("Promise")).resolves.toHaveProperty("closures");
    await expect(derive("PackagePromise")).resolves.toHaveProperty("closures");
    await expect(derive("PackagePromise", REFUSED)).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining(
        "pause: unknown future callback argument escaped (candidate src/server.ts:3:",
      ),
      repair: {
        id: "fix-parse-error",
        params: {
          localName: "pause",
          modulePath: "src/server.ts",
          candidateFile: "src/server.ts",
          candidateLine: 3,
          candidateColumn: 1,
        },
      },
    });
    const calleeProject = await deriveColdSemanticProject(
      [
        {
          path: "src/caller.ts",
          source:
            'import { pause } from "./server";\n' +
            'export async function callPause(ms: number): Promise<string> { "use server"; return pause(ms); }',
        },
        { path: "src/server.ts", source: source("PackagePromise", REFUSED) },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    expect(() =>
      analyzeProjectServerCallables(
        calleeProject,
        [
          {
            modulePath: "src/caller.ts",
            localName: "callPause",
          },
        ],
        true,
      ),
    ).toThrow(
      expect.objectContaining({
        code: "KST_UNSUPPORTED_SOURCE_FORM",
        repair: {
          id: "fix-parse-error",
          params: {
            localName: "pause",
            modulePath: "src/server.ts",
            candidateFile: "src/server.ts",
            candidateLine: 3,
            candidateColumn: 1,
            candidateStart: source("PackagePromise", REFUSED).indexOf(
              "export async function pause",
            ),
          },
        },
      }),
    );
  });

  // A reader's refusal depends on stores in modules its closure never reads: a warm successor
  // that starts storing a function in what the reader reads refuses as a cold one does.
  test.each(["use esm", "use interpreter"])(
    "%s: a store another module adds refuses a retained reader",
    async (tier) => {
      const pins = { programId: "program:warm-store", activationId: "activation:warm-store" };
      const directive = `"${tier}";\n`;
      const files = (store: boolean) => [
        {
          path: "app/a.ts",
          source: `${directive}import { Storage } from "karst/storage";\nexport async function act() { "use server"; return Storage.grantUpload({ accept: "" }); }\n`,
        },
        { path: "app/u.ts", source: `${directive}export const list: (() => unknown)[] = [];\n` },
        {
          path: "app/w.ts",
          source: `${directive}import { list } from "./u";\nimport { act } from "./a";\n${store ? "list.push(() => act());\n" : ""}export async function add() { "use server"; return 1; }\n`,
        },
        {
          path: "app/reader.ts",
          source: `${directive}import { list } from "./u";\nexport async function run() { "use server"; return list[0]!(); }\n`,
        },
        {
          path: PATH,
          source:
            'import { run } from "./reader";\nimport { add } from "./w";\nexport function App() { return <button onClick={() => { void run(); void add(); }} />; }\n',
        },
      ];
      const derive = async (store: boolean, frame?: ReturnType<typeof frameOf>) => {
        const derived = await deriveColdSemanticProject(files(store), {
          catalogRecords: NO_CATALOG_RECORDS_V1,
        });
        const declarations = buildDeclIndex(
          derived.files.map((file) => ({
            path: file.path,
            module: file.module.nf,
            imports: file.imports,
          })),
        );
        const run = deriveServerOperations(
          derived,
          declarations,
          pins,
          undefined,
          frame?.(derived),
          undefined,
          true,
        ).then(
          () => undefined,
          (error: { code?: string }) => error.code,
        );
        return run;
      };
      const retention = createServerAnalysisRetentionV1();
      const frameOf = () => (derived: Awaited<ReturnType<typeof deriveColdSemanticProject>>) =>
        retention.frame({
          modules: serverAnalysisModuleKeysV1(derived.files),
          affected: new Set(["app/w.ts"]),
          context: "context",
        });
      expect(await derive(true)).toBe("KST_VALUE_HELD_IN_MODULE_STATE");
      expect(await derive(false, frameOf())).toBeUndefined();
      expect(await derive(true, frameOf())).toBe("KST_VALUE_HELD_IN_MODULE_STATE");
    },
  );

  // A re-export retargeted to the value another module stores a function in refuses the reader,
  // whose own source and import bindings are unchanged; retargeted back, it admits. Warm equals cold.
  test.each([
    ["use esm", "reader"],
    ["use interpreter", "reader"],
    ["use esm", "writer"],
    ["use interpreter", "writer"],
  ])(
    "%s: a re-export the %s reads retargeted between module values refuses or admits as cold",
    async (tier, through) => {
      const pins = { programId: "program:retarget", activationId: "activation:retarget" };
      const directive = `"${tier}";\n`;
      // `through` names the module that imports `list` through `r.ts`: the writer or the reader.
      const files = (target: string) => [
        {
          path: "app/a.ts",
          source: `${directive}import { Storage } from "karst/storage";\nexport async function act() { "use server"; return Storage.grantUpload({ accept: "" }); }\n`,
        },
        { path: "app/u.ts", source: `${directive}export const list: (() => unknown)[] = [];\n` },
        { path: "app/v.ts", source: `${directive}export const list: (() => unknown)[] = [];\n` },
        { path: "app/r.ts", source: `${directive}export { list } from "./${target}";\n` },
        {
          path: "app/w.ts",
          source: `${directive}import { list } from "./${through === "writer" ? "r" : "u"}";\nimport { act } from "./a";\nlist.push(() => act());\nexport async function add() { "use server"; return 1; }\n`,
        },
        {
          path: "app/reader.ts",
          source: `${directive}import { list } from "./${through === "reader" ? "r" : "u"}";\nexport async function run() { "use server"; return list.length; }\n`,
        },
        {
          path: PATH,
          source:
            'import { run } from "./reader";\nimport { add } from "./w";\nexport function App() { return <button onClick={() => { void run(); void add(); }} />; }\n',
        },
      ];
      const retention = createServerAnalysisRetentionV1();
      const derive = async (target: string, warm: boolean) => {
        const derived = await deriveColdSemanticProject(files(target), {
          catalogRecords: NO_CATALOG_RECORDS_V1,
        });
        const declarations = buildDeclIndex(
          derived.files.map((file) => ({
            path: file.path,
            module: file.module.nf,
            imports: file.imports,
          })),
        );
        return deriveServerOperations(
          derived,
          declarations,
          pins,
          undefined,
          warm
            ? retention.frame({
                modules: serverAnalysisModuleKeysV1(derived.files),
                affected: new Set(["app/r.ts"]),
                context: "context",
              })
            : undefined,
          undefined,
          true,
        ).then(
          () => undefined,
          (error: { code?: string }) => error.code,
        );
      };
      const cold = { v: await derive("v", false), u: await derive("u", false) };
      // The writer's store fills `v.list` or `u.list`; the reader reads `u.list` or `r`'s target.
      expect(cold).toEqual({ v: undefined, u: "KST_VALUE_HELD_IN_MODULE_STATE" });
      const warm = [];
      for (const target of ["v", "u", "v", "u"]) warm.push(await derive(target, true));
      expect(warm).toEqual([cold.v, cold.u, cold.v, cold.u]);
    },
  );

  // The combined stores are retained: an edit that changes no store summary and no import
  // resolution they read combines nothing; one that adds a store combines once.
  test("a body-only edit combines no stores", async () => {
    const pins = { programId: "program:combine", activationId: "activation:combine" };
    const files = (body: string, store: boolean) => [
      {
        path: "app/a.ts",
        source: `import { Storage } from "karst/storage";\nexport async function act() { "use server"; return Storage.grantUpload({ accept: "" }); }\n`,
      },
      { path: "app/u.ts", source: "export const list: (() => unknown)[] = [];\n" },
      {
        path: "app/w.ts",
        source: `import { list } from "./u";\nimport { act } from "./a";\n${store ? "list.push(() => act());\n" : ""}export async function add() { "use server"; return 1; }\n`,
      },
      {
        path: "app/reader.ts",
        source: `import { list } from "./u";\nexport async function run() { "use server"; ${body} }\n`,
      },
      {
        path: PATH,
        source:
          'import { run } from "./reader";\nimport { add } from "./w";\nexport function App() { return <button onClick={() => { void run(); void add(); }} />; }\n',
      },
    ];
    const retention = createServerAnalysisRetentionV1();
    const combines: number[] = [];
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    let last: Awaited<ReturnType<typeof deriveServerOperations>> | undefined;
    const derive = async (body: string, store = false, held = retention) => {
      const derived = await deriveColdSemanticProject(files(body, store), {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      });
      const declarations = buildDeclIndex(
        derived.files.map((file) => ({
          path: file.path,
          module: file.module.nf,
          imports: file.imports,
        })),
      );
      let count = 0;
      global.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => {
          if (name === "service.server-analysis.store-combines") count += amount;
        },
        span: () => {},
        mark: () => {},
      };
      try {
        await deriveServerOperations(
          derived,
          declarations,
          pins,
          undefined,
          held.frame({
            modules: serverAnalysisModuleKeysV1(derived.files),
            affected: new Set(["app/reader.ts", "app/w.ts"]),
            context: "context",
          }),
          undefined,
          true,
        ).then(
          (result) => void (last = result),
          (error: { code?: string }) => error.code,
        );
      } finally {
        delete global.__karstWorkSinkV1;
      }
      combines.push(count);
    };
    await derive("return list.length;");
    await derive("return list.length + 1;");
    const accepted = last!.callableAnalysis;
    await derive("return list.length + 2;", true);
    // A restart restores the combined stores: its first body-only edit combines nothing either.
    const restarted = createServerAnalysisRetentionV1();
    const guard = createClientRestoreGuardV1();
    const project = await deriveColdSemanticProject(files("return list.length + 1;", false), {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    adoptRestoredServerCallablePartsV1(
      project,
      accepted.closures,
      accepted,
      restarted.frame({
        modules: serverAnalysisModuleKeysV1(project.files),
        affected: new Set(),
        context: "context",
        guard,
      }),
      true,
    );
    guard.settle(true);
    await derive("return list.length + 3;", false, restarted);
    expect(combines).toEqual([1, 0, 1, 0]);
  });

  // The analysis carries only the stores it read, so a retained analysis equals one without
  // retention (the server analysis cutoff check derives that one), whatever earlier edits combined.
  test("an analysis that reads no module state carries no stores, as one without retention", async () => {
    const pins = { programId: "program:stores", activationId: "activation:stores" };
    const files = (body: string, writes: boolean) => [
      { path: "app/u.ts", source: "export const list: number[] = [];\n" },
      {
        path: "app/reader.ts",
        source: `import { list } from "./u";\nexport async function run() { "use server"; ${body} }\n`,
      },
      {
        path: "app/w.ts",
        source: `import { list } from "./u";\n${writes ? "list.push(1);\n" : ""}export const w = 1;\n`,
      },
      {
        path: PATH,
        source:
          'import { run } from "./reader";\nimport { w } from "./w";\nexport function App() { return <button onClick={() => void run()}>{w}</button>; }\n',
      },
    ];
    const retention = createServerAnalysisRetentionV1();
    const analysisOf = async (body: string, writes: boolean, framed: boolean) => {
      const derived = await deriveColdSemanticProject(files(body, writes), {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      });
      const declarations = buildDeclIndex(
        derived.files.map((file) => ({
          path: file.path,
          module: file.module.nf,
          imports: file.imports,
        })),
      );
      const result = await deriveServerOperations(
        derived,
        declarations,
        pins,
        undefined,
        framed
          ? retention.frame({
              modules: serverAnalysisModuleKeysV1(derived.files),
              affected: new Set(["app/reader.ts", "app/w.ts"]),
              context: "context",
            })
          : undefined,
        undefined,
        true,
      );
      return result.callableAnalysis;
    };
    // Combined while `run` reads `list`.
    expect(Object.keys(await analysisOf("return list.length;", false, true)).sort()).toEqual([
      "closures",
      "storeSummaries",
      "stores",
    ]);
    // `run` stops reading module state: the retained stores still hold, then a summary changes.
    for (const writes of [false, true]) {
      const retained = await analysisOf("return 1;", writes, true);
      const unretained = await analysisOf("return 1;", writes, false);
      expect(Object.keys(retained)).toEqual(["closures"]);
      expect(Object.keys(retained)).toEqual(Object.keys(unretained));
    }
  });
});

/**
 * A closure is retained under a read key over declaration ids, not its module's id: an edit to a
 * declaration it does not reach keeps it, and every other edit re-analyzes it. Either way the warm
 * derivation equals a cold one: closures, inline closures and operation rows.
 */
describe("callable analysis keyed on what a closure reads", () => {
  interface Edit {
    readonly title: string;
    readonly lead: string;
    readonly banner: string;
    readonly imports: readonly string[];
    readonly scale: string;
    readonly helper: string;
    readonly spare: string;
    readonly store: string;
    readonly plain: string;
    readonly libSpare: string;
    readonly arm: string;
    readonly via: string;
  }
  const BASE: Edit = {
    title: "Title",
    lead: "",
    banner: "const banner = <p>Banner</p>;",
    imports: [
      'import { query } from "@solidjs/router";',
      'import { grant, plain } from "./lib";',
      'import { shared } from "./other";',
    ],
    scale: "const SCALE = 2;",
    helper: "return grant();",
    spare: "function spare() { return shared(); }",
    store: "",
    plain: "return 1;",
    libSpare: "export function libSpare() { return 1; }",
    arm: "function arm() { return list.length; }",
    via: 'export { pick } from "./pa";',
  };
  const files = (edit: Edit) => [
    {
      path: "app/main.tsx",
      source: [
        ...edit.imports,
        'import { pick } from "./via";',
        'let mode: unknown = "a";',
        "const list: (() => unknown)[] = [];",
        edit.scale,
        edit.banner,
        `function helper() { ${edit.helper} }`,
        edit.spare,
        edit.arm,
        // `grant` stays a value binding whichever edit reads it, so its import keeps its mode.
        "function held() { return grant; }",
        'export async function upload() { "use server"; return helper(); }',
        'export async function count() { "use server"; return plain() * SCALE; }',
        'export async function which() { "use server"; return list.length > 0 ? list[0]!() : String(mode); }',
        'export async function ping() { "use server"; return pick(); }',
        'const pinged = query(async (): Promise<number> => { "use server"; return ping(); }, "pinged");',
        `export function App() { return <main>${edit.lead}<h1>${edit.title}</h1><button onClick={() => { ${edit.store}void upload(); void count(); void which(); }}>{pinged()}</button></main>; }`,
        "",
      ].join("\n"),
    },
    {
      path: "app/lib.ts",
      source: [
        'import { Storage } from "karst/storage";',
        'export async function grant() { "use server"; return Storage.grantUpload({ accept: "" }); }',
        `export function plain() { ${edit.plain} }`,
        edit.libSpare,
        "",
      ].join("\n"),
    },
    { path: "app/lib2.ts", source: "export function grant() { return 7; }\n" },
    { path: "app/via.ts", source: `${edit.via}\n` },
    { path: "app/pa.ts", source: "export function pick() { return 1; }\n" },
    {
      path: "app/pb.ts",
      source: 'import { grant } from "./lib";\nexport function pick() { return grant(); }\n',
    },
    {
      path: "app/other.ts",
      source: "export function shared() { return 3; }\nexport function unrelated() { return 2; }\n",
    },
  ];
  const pins = { programId: "program:read-key", activationId: "activation:read-key" };
  type DerivedFiles = Awaited<ReturnType<typeof deriveColdSemanticProject>>;
  type Frame = NonNullable<Parameters<typeof deriveServerOperations>[4]>;

  async function derive(
    sources: ReturnType<typeof files>,
    frameOf?: (derived: DerivedFiles) => Frame,
  ) {
    const derived = await deriveColdSemanticProject(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const declarations = buildDeclIndex(
      derived.files.map((file) => ({
        path: file.path,
        module: file.module.nf,
        imports: file.imports,
      })),
    );
    const frame = frameOf?.(derived);
    const outcome = await deriveServerOperations(
      derived,
      declarations,
      pins,
      planNativeServerReferences(nativeFactsViewV1(derived), derived),
      frame,
      undefined,
      true,
    ).then(
      (derivation) => {
        const inline = (rows: readonly { readonly callableId: string }[]) =>
          rows.map((row) => [
            row.callableId,
            serverInlineCallableAnalysisV1(derivation.callableAnalysis, row.callableId) ?? null,
          ]);
        return {
          closures: derivation.callableAnalysis.closures,
          operations: derivation.serverOperations,
          queries: derivation.nativeRouterQueryCallables,
          inline: [
            ...inline(derivation.serverOperations),
            ...inline(derivation.nativeRouterQueryCallables),
          ],
        };
      },
      (error: { code?: string; message?: string }) => ({ refused: error.code ?? error.message }),
    );
    frame?.finish(derived.files.map((file) => file.path));
    return { derived, outcome };
  }

  /** A frame over `retention` whose affected modules are those whose NF id changed since `previous`. */
  const warmFrame =
    (retention: ReturnType<typeof createServerAnalysisRetentionV1>, previous?: DerivedFiles) =>
    (derived: DerivedFiles): Frame =>
      retention.frame({
        modules: serverAnalysisModuleKeysV1(derived.files),
        affected: new Set(
          derived.files
            .filter(
              (file) =>
                previous?.files.find((row) => row.path === file.path)?.module.nf.id !==
                file.module.nf.id,
            )
            .map((file) => file.path),
        ),
        context: "context",
      });

  /**
   * Derives each project of `sequence` cold and warm, the warm ones over one retention, and
   * expects them equal. Returns each cold outcome ("admitted" or the refusal's code, and whole),
   * and each warm derivation's closures reused and analyzed.
   */
  async function warmEqualsColdCounted(sequence: readonly ReturnType<typeof files>[]) {
    const retention = createServerAnalysisRetentionV1();
    let previous: DerivedFiles | undefined;
    const outcomes: unknown[] = [];
    const counted: (readonly [reused: number, analyzed: number])[] = [];
    const colds: Awaited<ReturnType<typeof derive>>["outcome"][] = [];
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    for (const sources of sequence) {
      const cold = await derive(sources);
      const work = new Map<string, number>();
      global.__karstWorkSinkV1 = {
        count: (counter: string, amount: number) =>
          work.set(counter, (work.get(counter) ?? 0) + amount),
        span: () => {},
        mark: () => {},
      };
      let warm: Awaited<ReturnType<typeof derive>>;
      try {
        warm = await derive(sources, warmFrame(retention, previous));
      } finally {
        delete global.__karstWorkSinkV1;
      }
      expect(warm.outcome).toEqual(cold.outcome);
      outcomes.push("refused" in cold.outcome ? cold.outcome.refused : "admitted");
      colds.push(cold.outcome);
      counted.push([
        work.get("service.server-analysis.closures.reused") ?? 0,
        work.get("service.server-analysis.closures.analyzed") ?? 0,
      ]);
      previous = warm.derived;
    }
    return { outcomes, counted, colds };
  }

  async function warmEqualsCold(sequence: readonly ReturnType<typeof files>[]) {
    return (await warmEqualsColdCounted(sequence)).outcomes;
  }

  test("each warm derivation over a sequence of edits equals a cold one", async () => {
    const retention = createServerAnalysisRetentionV1();
    const steps: readonly (readonly [name: string, change: (edit: Edit) => Edit])[] = [
      ["base", (edit) => edit],
      ["App, which no closure reaches", (edit) => ({ ...edit, title: "Changed" })],
      // A handler in App is an admitted callable occurrence App owns, which no analysis reads.
      [
        "a handler added to App",
        (edit) => ({ ...edit, lead: "<button onClick={() => void ping()}>p</button>" }),
      ],
      ["App's handlers moved", (edit) => ({ ...edit, lead: `<p>moved</p>${edit.lead}` })],
      // The server module omits a module element, as it omits a component.
      ["an omitted statement", (edit) => ({ ...edit, banner: "const banner = <p>Changed</p>;" })],
      [
        "an unreached sibling's body",
        (edit) => ({ ...edit, spare: "function spare() { return shared() + 1; }" }),
      ],
      [
        "an import retargeted",
        (edit) => ({
          ...edit,
          imports: [
            edit.imports[0]!,
            'import { grant } from "./lib2";',
            'import { plain } from "./lib";',
            edit.imports[2]!,
          ],
        }),
      ],
      ["the import retargeted back", (edit) => ({ ...edit, imports: BASE.imports })],
      // The importing statement stays; the routed import row names another module.
      ["a re-export retargeted", (edit) => ({ ...edit, via: 'export { pick } from "./pb";' })],
      ["a reached sibling", (edit) => ({ ...edit, helper: "return plain();" })],
      ["a module-level statement", (edit) => ({ ...edit, scale: "const SCALE = 3;" })],
      // The same kind of module value, computed by a call whose effects change: no declaration
      // the closure reaches changes, only the statement.
      [
        "a module value computed by a call",
        (edit) => ({ ...edit, scale: "const SCALE = Number(plain());" }),
      ],
      [
        "the module value's callee",
        (edit) => ({ ...edit, scale: "const SCALE = Number(grant());" }),
      ],
      ["the module value plain again", (edit) => ({ ...edit, scale: "const SCALE = 3;" })],
      [
        "an import added",
        (edit) => ({
          ...edit,
          imports: [...edit.imports, 'import { unrelated } from "./other";'],
        }),
      ],
      [
        "an import removed",
        (edit) => ({
          ...edit,
          imports: [edit.imports[0]!, edit.imports[1]!],
          spare: "function spare() { return 4; }",
        }),
      ],
      [
        "a reached declaration in another module",
        (edit) => ({ ...edit, plain: "return grant();" }),
      ],
      [
        "an unreached declaration in another module",
        (edit) => ({ ...edit, libSpare: "export function libSpare() { return 2; }" }),
      ],
      ["a renamed sibling", (edit) => ({ ...edit, spare: "function spare2() { return 4; }" })],
      ["a sibling's kind", (edit) => ({ ...edit, spare: "const spare2 = () => 4;" })],
      // No closure reaches `arm`; the store re-check of the closure that reads `list` refuses it.
      [
        "an unreached sibling storing a function in a module value",
        (edit) => ({ ...edit, arm: "function arm() { list.push(() => grant()); }" }),
      ],
      ["the store removed", (edit) => ({ ...edit, arm: BASE.arm })],
      // A write to a module `let` changes how a reader sees it, which every read key names.
      ["a sibling writing a module let", (edit) => ({ ...edit, store: "mode = () => 1; " })],
    ];
    const work = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    let edit = BASE;
    let previous: DerivedFiles | undefined;
    const counted: Record<string, readonly [reused: number, analyzed: number]> = {};
    const outcomes: Record<string, Awaited<ReturnType<typeof derive>>["outcome"]> = {};
    for (const [name, change] of steps) {
      edit = change(edit);
      const cold = await derive(files(edit));
      work.clear();
      global.__karstWorkSinkV1 = {
        count: (counter: string, amount: number) =>
          work.set(counter, (work.get(counter) ?? 0) + amount),
        span: () => {},
        mark: () => {},
      };
      let warm: Awaited<ReturnType<typeof derive>>;
      try {
        warm = await derive(files(edit), warmFrame(retention, previous));
      } finally {
        delete global.__karstWorkSinkV1;
      }
      // Separate derivations: the cold one shares no analysis memo with the warm one.
      expect(warm.derived.files).not.toBe(cold.derived.files);
      expect({ name, outcome: warm.outcome }).toEqual({ name, outcome: cold.outcome });
      counted[name] = [
        work.get("service.server-analysis.closures.reused") ?? 0,
        work.get("service.server-analysis.closures.analyzed") ?? 0,
      ];
      previous = warm.derived;
      outcomes[name] = cold.outcome;
    }
    // The edits change what the analysis derives: a retargeted import drops the capability, and
    // an unreached sibling's store refuses the closure that reads the value.
    const effectsOf = (step: string, root: string) => {
      const outcome = outcomes[step]!;
      return "closures" in outcome
        ? outcome.closures.find((closure) => closure.root.localName === root)?.effects.transitive
        : undefined;
    };
    expect(effectsOf("base", "upload")).toContain("calls storage.grantUpload (exact)");
    expect(effectsOf("an import retargeted", "upload")).not.toContain(
      "calls storage.grantUpload (exact)",
    );
    expect(effectsOf("a re-export retargeted", "ping")).toContain(
      "calls storage.grantUpload (exact)",
    );
    expect(effectsOf("a module value computed by a call", "count")).not.toContain(
      "calls storage.grantUpload (exact)",
    );
    expect(effectsOf("the module value's callee", "count")).toContain(
      "calls storage.grantUpload (exact)",
    );
    expect(outcomes["an unreached sibling storing a function in a module value"]).toEqual({
      refused: "KST_VALUE_HELD_IN_MODULE_STATE",
    });
    // Six roots: five named server functions and one inline query source.
    expect(counted).toMatchObject({
      base: [0, 6],
      "App, which no closure reaches": [6, 0],
      "a handler added to App": [6, 0],
      "App's handlers moved": [6, 0],
      "an omitted statement": [6, 0],
      "an unreached sibling's body": [6, 0],
      "an unreached declaration in another module": [6, 0],
      // The closures retained before the refused store hold again.
      "the store removed": [6, 0],
    });
    // An edit to a reached declaration re-analyzes only the closures that reach it.
    expect(counted["a reached sibling"]).toEqual([5, 1]);
    expect(counted["a reached declaration in another module"]).toEqual([4, 2]);
  }, 120_000);

  // A root that reads an imported query's key checks the plain data the query's fetcher reads,
  // and what that data is built from, for a stored function (`refuseUnfollowable`). That data is
  // no reached declaration, and `b.ts` is no module the closure reaches or one their imports name.
  test("a change to the plain data a read query is built from refuses as cold", async () => {
    const sources = (base: string) => [
      {
        path: "app/a.ts",
        source: `import { Storage } from "karst/storage";\nexport async function act() { "use server"; return Storage.grantUpload({ accept: "" }); }\n`,
      },
      { path: "app/h.ts", source: "export const HOLD: (() => unknown)[] = [];\n" },
      {
        path: "app/w.ts",
        source: `import { HOLD } from "./h";\nimport { act } from "./a";\nHOLD.push(() => act());\nexport async function add() { "use server"; return 1; }\n`,
      },
      { path: "app/b.ts", source: base },
      { path: "app/l.ts", source: 'import { BASE } from "./b";\nexport const LIST = [BASE];\n' },
      {
        path: "app/q.ts",
        source:
          'import { query } from "@solidjs/router";\nimport { LIST } from "./l";\nexport const q = query(async (): Promise<number> => LIST.length, "q");\n',
      },
      {
        path: "app/main.tsx",
        source:
          'import { q } from "./q";\nimport { add } from "./w";\nexport async function root() { "use server"; return q.key; }\nexport function App() { return <button onClick={() => { void root(); void add(); }}>{q()}</button>; }\n',
      },
    ];
    const plain = 'export const BASE = "x";\n';
    const held = 'import { HOLD } from "./h";\nexport const BASE = HOLD;\n';
    expect(await warmEqualsCold([plain, held, plain].map(sources))).toEqual([
      "admitted",
      "KST_VALUE_HELD_IN_MODULE_STATE",
      "admitted",
    ]);
  }, 60_000);

  test("a change to what a module-init callee keeps of its result refuses as cold", async () => {
    // `register` is reached by no closure; only its stored positions' `results` change.
    const sources = (register: string) => [
      {
        path: "app/a.ts",
        source: `import { Storage } from "karst/storage";\nexport async function act() { "use server"; return Storage.grantUpload({ accept: "" }); }\n`,
      },
      {
        path: "app/m.ts",
        source: `const REG: unknown[] = [];\nexport function register(f: () => unknown, g: unknown) { ${register} }\nexport function size() { return REG.length; }\n`,
      },
      {
        path: "app/s.ts",
        source:
          'import { register } from "./m";\nimport { act } from "./a";\nregister(act, 1);\nexport async function root() { "use server"; return 1; }\n',
      },
      {
        path: "app/main.tsx",
        source:
          'import { root } from "./s";\nimport { act } from "./a";\nexport function App() { return <button onClick={() => { void root(); void act(); }}>x</button>; }\n',
      },
    ];
    const registers = ["REG.push(g);", "REG.push(g); REG.push(f());", "REG.push(g);"];
    expect(await warmEqualsCold(registers.map(sources))).toEqual([
      "admitted",
      "KST_VALUE_HELD_IN_MODULE_STATE",
      "admitted",
    ]);
  }, 60_000);

  // A module with a component is mixed: its server copy omits each top-level statement no server
  // code depends on (`serverModuleProjectionOmissions`). An unreached sibling that starts reading
  // `box` keeps the statement that writes it, which module initialization cannot complete. The
  // statement's text and the sibling's kind and names are unchanged: only the omission rows are.
  test("an unreached sibling's body that keeps an omitted statement refuses as cold", async () => {
    const sources = (spare: string) => [
      {
        path: "app/main.tsx",
        source: [
          "const box = { v: 1 };",
          '{ box.v = 2; throw new Error("box"); }',
          `export function spare() { ${spare} }`,
          'export async function up() { "use server"; return 1; }',
          "export function App() { return <button onClick={() => void up()}>x</button>; }",
          "",
        ].join("\n"),
      },
    ];
    const spares = ["return 0;", "return box.v;", "return 0;"];
    expect(await warmEqualsCold(spares.map(sources))).toEqual([
      "admitted",
      "KST_UNSUPPORTED_SOURCE_FORM",
      "admitted",
    ]);
  }, 60_000);

  // A closure reads the collections its analysis looked up by name: the operation's own, the
  // relations it follows, the collections a read rule's path crosses; and a module's table imports
  // read the roster's names. No route imports the declaring module.
  test("a closure re-analyzes only for a change to a collection it read", async () => {
    interface Roster {
      readonly team: string;
      readonly invoice: string;
      readonly notes: string;
      readonly extra: string;
      readonly label: string;
    }
    const BASE_ROSTER: Roster = {
      team: 'collection("team", { name: { type: "text" } });',
      invoice:
        'collection("invoice", { team: { type: "relationship", collection: "team" } }, { access: { read: "public" } });',
      notes: 'collection("notes", { body: { type: "text" } });',
      extra: "",
      label: 'export const LABEL = "a";',
    };
    const db = 'import { drizzle, find } from "karst/db";';
    const sources = (roster: Roster) => [
      {
        path: "app/schema.ts",
        source: [
          'import { collection } from "karst/db";',
          roster.team,
          roster.invoice,
          roster.notes,
          roster.extra,
          roster.label,
          "",
        ].join("\n"),
      },
      // `invoices` reads invoice through a helper it reaches.
      {
        path: "app/helper.ts",
        source: `${db}\nexport function loadInvoices() { return find({ collection: "invoice" }); }\n`,
      },
      {
        path: "app/reader.ts",
        source:
          'import { loadInvoices } from "./helper";\nexport async function invoices() { "use server"; return loadInvoices(); }\n',
      },
      {
        path: "app/rel.ts",
        source: `${db}\nexport async function withTeam() { "use server"; return find({ collection: "invoice", select: { team: true } }); }\n`,
      },
      {
        path: "app/archive.ts",
        source: `${db}\nexport async function archived() { "use server"; return find({ collection: "archive" }); }\n`,
      },
      {
        path: "app/tables.ts",
        source: `${db}\nimport { notes } from "karst/db/schema";\nexport async function rows() { "use server"; return drizzle.select().from(notes); }\n`,
      },
      {
        path: "app/ns.ts",
        source: `${db}\nimport * as schema from "karst/db/schema";\nexport async function all() { "use server"; return drizzle.select().from(schema.notes); }\n`,
      },
      {
        path: "app/plain.ts",
        source: 'export async function ping() { "use server"; return 1; }\n',
      },
      {
        path: "app/main.tsx",
        source: [
          'import { invoices } from "./reader";',
          'import { withTeam } from "./rel";',
          'import { archived } from "./archive";',
          'import { rows } from "./tables";',
          'import { all } from "./ns";',
          'import { ping } from "./plain";',
          "export function App() { return <button onClick={() => { void invoices(); void withTeam(); void archived(); void rows(); void all(); void ping(); }}>x</button>; }",
          "",
        ].join("\n"),
      },
    ];
    // tags is read by no closure; org only once team's rule crosses it.
    const unrelated =
      'collection("tags", { name: { type: "text" } });\ncollection("org", { name: { type: "text" } });';
    const grown: Roster = { ...BASE_ROSTER, extra: unrelated };
    const steps: readonly (readonly [name: string, roster: Roster])[] = [
      ["base", BASE_ROSTER],
      ["unrelated collections added", grown],
      [
        "a collection read directly",
        {
          ...grown,
          invoice:
            'collection("invoice", { team: { type: "relationship", collection: "team" } }, { access: { read: { path: "team.name", contains: "acme" } } });',
        },
      ],
      ["that collection back", grown],
      [
        "a collection read through a relation",
        {
          ...grown,
          team: 'collection("team", { name: { type: "text" }, org: { type: "relationship", collection: "org" } }, { access: { read: { path: "org.name", contains: "acme" } } });',
        },
      ],
      ["the related collection back", grown],
      [
        "a collection looked up while absent added",
        { ...grown, extra: `${unrelated}\ncollection("archive", { body: { type: "text" } });` },
      ],
      ["that collection removed", grown],
      [
        "a collection a table import names renamed",
        { ...grown, notes: 'collection("memo", { body: { type: "text" } });' },
      ],
      ["renamed back", grown],
      ["the declaring module's other statements", { ...grown, label: 'export const LABEL = "b";' }],
    ];
    const { outcomes, counted, colds } = await warmEqualsColdCounted(
      steps.map(([, roster]) => sources(roster)),
    );
    // Six roots: the namespace importer `all` reads every name, so a name added or removed
    // re-analyzes it too; every other closure only for a collection it looked up.
    expect(
      Object.fromEntries(steps.map(([name], at) => [name, [outcomes[at], counted[at]]])),
    ).toEqual({
      base: ["admitted", [0, 6]],
      "unrelated collections added": ["admitted", [5, 1]],
      "a collection read directly": ["admitted", [4, 2]],
      "that collection back": ["admitted", [4, 2]],
      "a collection read through a relation": ["admitted", [5, 1]],
      "the related collection back": ["admitted", [5, 1]],
      "a collection looked up while absent added": ["admitted", [4, 2]],
      "that collection removed": ["admitted", [4, 2]],
      "a collection a table import names renamed": ["admitted", [4, 2]],
      "renamed back": ["admitted", [4, 2]],
      "the declaring module's other statements": ["admitted", [6, 0]],
    });
    // Each change alters what the closures that read it derive, so equal warm and cold results
    // show the re-analysis.
    const reads = (step: string, root: string) => {
      const outcome = colds[steps.findIndex(([name]) => name === step)]!;
      if (!("closures" in outcome)) return undefined;
      const { effects } = outcome.closures.find((closure) => closure.root.localName === root)!;
      return [...effects.direct, ...effects.transitive].filter((effect) =>
        effect.startsWith("reads "),
      );
    };
    expect(reads("unrelated collections added", "invoices")).toEqual(["reads invoice (exact)"]);
    expect(reads("a collection read directly", "invoices")).toContain("reads team (exact)");
    expect(reads("unrelated collections added", "withTeam")).not.toContain("reads org (exact)");
    expect(reads("a collection read through a relation", "withTeam")).toContain(
      "reads org (exact)",
    );
    expect(reads("base", "archived")).toEqual(["reads db.* (envelope)"]);
    expect(reads("a collection looked up while absent added", "archived")).toEqual([
      "reads archive (exact)",
    ]);
    expect(reads("base", "rows")).toEqual(["reads notes (exact)"]);
    expect(reads("a collection a table import names renamed", "rows")).not.toEqual([
      "reads notes (exact)",
    ]);
  }, 120_000);
});
