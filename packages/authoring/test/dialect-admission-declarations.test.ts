// Declaration forms of the dialect (`docs/specs/dialect.md`) through the gate: each row derives a
// project, emits the client and the server artifact on the ESM executor and on the interpreted
// default, and runs the ESM server module. The strict interpreter profile refuses a construct the
// relaxed profile runs with KST_EXECUTION_PROFILE_UNSUPPORTED.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { asReleaseImageId } from "@karst/atlas";
import { hashCanonicalId } from "@karst/crypto";
import {
  moduleStatements,
  NO_CATALOG_RECORDS_V1,
  type AdmissionConfigurationV1,
} from "@karst/nf-core";
import { ImportDecl } from "@karst/nf-core/nodes";
import { normalizeProjectModules } from "@karst/nf-transform/project";

import { FsArtifactStore } from "../../app-host/src/artifact-store.js";
import { ModuleExecutor } from "../../app-host/src/module-executor.js";
import { admitSelectedArtifactForServing } from "../../app-host/src/selected-artifact-admission.js";
import { interpretedRecordOf, interpretedRoutesOf } from "../../app-host/test/fixtures/nf.js";
import {
  dynamic,
  fakeJsx,
  relaxedHarness,
  staticValue,
  type ComponentCall,
  type Rendered,
} from "../../nf-interpreter/test/evaluator/relaxed-harness.js";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences.js";
import {
  clientRevisionClaimOwnerV1,
  compileRevisionImage,
  materializeClientRevisionPublicationOwnerV1,
} from "../src/client-revision.js";
import { deriveProject } from "../src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs.js";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish.js";
import { clientEcosystemBuilderFixture } from "./fixtures.js";

const PINS = { programId: "program:declarations", activationId: "activation:declarations" };

const INTERPRETED: AdmissionConfigurationV1 = Object.freeze({
  ...DEFAULT_ADMISSION_CONFIGURATION_V1,
  defaultExecutor: Object.freeze({ client: "interpreter", server: "interpreter" }),
});

type Files = readonly { readonly path: string; readonly source: string }[];

let executor: ModuleExecutor | undefined;
let root: string | undefined;

afterEach(async () => {
  await executor?.disposeAll();
  executor = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

/**
 * Client emission of a derived project: the cold modules' texts joined, and each delta module's
 * text by declaration slot (what an edit publishes).
 */
async function compileClient(derived: Awaited<ReturnType<typeof deriveProject>>) {
  const published = new Map<string, string>();
  const manifest = await compileRevisionImage({
    // A component element is an authored site: the compiler matches it to a roster row.
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, {
      sessionId: "declarations",
      walEpoch: "declarations",
      seq: 1,
      projectId: hashCanonicalId("npr2_b3:", new TextEncoder().encode("declarations")),
    }),
    project: {
      files: derived.files.map((file) => ({
        path: file.path,
        nf: file.module.nf,
        imports: file.imports,
      })),
      autofixCount: derived.autofixCount,
      rewrites: [],
      classDegrades: [],
    },
    projectId: "declarations",
    admittedServerReferences: derived.nativeServerReferences,
    clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
    ports: {
      publish: async (modules) => {
        for (const module of modules)
          published.set(module.url, new TextDecoder().decode(module.bytes));
        return { imageId: asReleaseImageId(modules[0]!.hash) };
      },
    },
  });
  const publication = await materializeClientRevisionPublicationOwnerV1(
    clientRevisionClaimOwnerV1(manifest)!,
    () => {},
  );
  const deltas = new Map(
    [...publication.deltas].map(([slot, module]) => [slot, new TextDecoder().decode(module.bytes)]),
  );
  return { cold: [...published.values()].join("\n"), deltas };
}

/** The server artifact of `files`, its carrier the module that declares `carrier`. */
async function serverArtifact(
  files: Files,
  carrier: string,
  admissionConfiguration: AdmissionConfigurationV1,
) {
  const project = await deriveProject(files, { routing: undefined, artifactPins: PINS });
  const file = project.files.find((row) => row.path === carrier)!;
  return buildPartitionedVersionArtifact({
    project,
    tenantId: "declarations",
    profile: BOUNDED_SERVER_NF_PROFILE,
    admissionConfiguration,
    base: { imports: file.imports, modulePath: file.path },
  });
}

/**
 * Runs the ESM server function `name` of `files`; `carrier` declares it. The interpreted artifact
 * must admit the same project. Returns the result and the emitted client modules.
 */
async function admitAndRun(files: Files, carrier: string, name: string) {
  await expect(serverArtifact(files, carrier, INTERPRETED)).resolves.toBeDefined();
  return runEsm(files, carrier, name);
}

/** Runs the ESM server function `name` of `files`; returns it with the emitted client modules. */
async function runEsm(files: Files, carrier: string, name: string) {
  const { cold: client, deltas } = await compileClient(
    await deriveProject(files, { routing: undefined, artifactPins: PINS }),
  );
  const artifact = await serverArtifact(files, carrier, DEFAULT_ADMISSION_CONFIGURATION_V1);
  const route = artifact.routes.find((row) => row.path.endsWith(name))!;
  if (route.handler.kind !== "module") throw new Error("expected a native module route");
  root = await mkdtemp(join(tmpdir(), "karst-declarations-"));
  executor = new ModuleExecutor({ artifactRoot: root, tenantId: "test", deadlineMs: 4000 });
  await executor.loadVersion(
    "v1",
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages,
  );
  const result: unknown = await executor.invoke("v1", route.handler.id, [], {
    event: { url: "http://karst.test/_server", method: "POST" },
  });
  return { result, client, deltas };
}

/**
 * Runs the relaxed-interpreted server function `name` of `files`; `carrier` declares it.
 * `admissionConfiguration` defaults to the interpreted default.
 */
async function runInterpreted(
  files: Files,
  carrier: string,
  name: string,
  admissionConfiguration: AdmissionConfigurationV1 = INTERPRETED,
) {
  const artifact = await serverArtifact(files, carrier, admissionConfiguration);
  root = await mkdtemp(join(tmpdir(), "karst-declarations-"));
  const store = new FsArtifactStore(root);
  const imageId = await store.publish(artifact);
  const stored = await store.getImage(artifact.tenantId, artifact.v);
  executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 4000,
  });
  const selected = await admitSelectedArtifactForServing({
    artifact: stored.artifact,
    authority: { releaseImageId: imageId, runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}` },
  });
  await executor.loadVersion(
    imageId,
    stored.artifact.serverModules,
    stored.artifact.routes,
    stored.artifact.serverPackages,
    stored.artifact.v,
    interpretedRecordOf(stored.artifact),
    selected,
  );
  const route = interpretedRoutesOf(stored.artifact).find((row) => row.path.endsWith(name))!;
  return executor.invoke(imageId, route.handler.id, [], {
    event: { url: "http://karst.test/_server", method: "POST", headers: [] },
    nowMs: 0,
    requestId: `interpreted:${name}`,
  });
}

/** The KST_EXECUTION_PROFILE_UNSUPPORTED refusal a strict-profile interpreted server module takes for `kind`. */
async function strictRefusal(source: string, kind: string) {
  const files = [
    {
      path: "app/main.tsx",
      source: `"use server";\n"use interpreter";\n"use strict-profile";\n${source}`,
    },
  ];
  await expect(
    serverArtifact(files, "app/main.tsx", DEFAULT_ADMISSION_CONFIGURATION_V1),
  ).rejects.toMatchObject({
    diagnostics: expect.arrayContaining([
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-construct",
        repair: expect.objectContaining({
          params: expect.objectContaining({ kind, directive: "use relaxed" }),
        }),
      }),
    ]),
  });
}

describe("enums", () => {
  const FLAGS = `export enum Color { Red, Green = 4, Blue, Mixed = Blue * 2 + Color.Red }
export enum Mode { On = "on", Off = "off" }
export const enum Size { Small = 1, Large = Size.Small * 8 }
`;
  const MAIN = `import { Color, Mode, Size } from "./flags";
export async function read() {
  "use server";
  return [Color.Red, Color.Green, Color.Blue, Color[5], Color.Mixed, Mode.Off, Size.Large, Object.keys(Mode)];
}
export function App() { return <main>{Color.Blue + Mode.On + Size.Small}</main>; }
`;

  it("runs numeric, string and const enums imported by another module, with reverse mappings", async () => {
    const files = [
      { path: "app/flags.ts", source: FLAGS },
      { path: "app/main.tsx", source: MAIN },
    ];
    const { result, client } = await admitAndRun(files, "app/main.tsx", "read");
    expect(result).toEqual([0, 4, 5, "Blue", 10, "off", 8, ["On", "Off"]]);
    // The client builds the same objects: a numeric member maps back to its key.
    expect(client).toMatch(/Color\[Color\["Blue"\] = 5\] = "Blue";/u);
    expect(client).toMatch(/Mode\["Off"\] = "off";/u);
  }, 120_000);

  // Babel builds the client's enum object and `transpileModule` the server's. Each admitted
  // initializer form must give both the same keys, values and reverse mappings, in the cold client
  // module and in the delta module an edit publishes.
  it("builds the same enum objects on the client, cold and delta, as on the server", async () => {
    const enums = {
      Str: 'Str { A = "a", T = `t` }',
      Num: 'Num { A, B = 3, C = -B, D, E = Num.B * 2 + Num["C"], F = +4 % 3, G = (A - 7) / 2 }',
      Odd: "Odd { Half = 1 / 2, Inf = 1 / 0, Nan = 0 / 0, Zero = -1 + 1 }",
      Mixed: 'Mixed { S = "s", N = 2, M = N - 1 }',
    };
    const names = Object.keys(enums);
    const files = [
      {
        path: "app/flags.ts",
        source: Object.values(enums)
          .map((body) => `export enum ${body}\n`)
          .join(""),
      },
      {
        path: "app/main.tsx",
        source: `import { ${names.join(", ")} } from "./flags";
const shape = (e: object) =>
  Object.entries(e).map(([k, v]) => [k, typeof v, Object.is(v, -0) ? "-0" : String(v)]);
export async function read() { "use server"; return [${names.map((name) => `shape(${name})`).join(", ")}]; }
export function App() { return <main>{Str.A}</main>; }
`,
      },
    ];
    const { result, client, deltas } = await admitAndRun(files, "app/main.tsx", "read");
    const delta = [...deltas.values()].find((text) => text.includes("app/flags.ts#"));
    expect(delta).toBeDefined();
    // Each enum's emitted `var E$… = function (E) { … }(E$… || {})` (`/*#__PURE__*/` when Babel
    // folds every member), run alone.
    const built = (text: string, name: string) => {
      const emitted = new RegExp(
        String.raw`var (${name}\$[0-9a-f]+) = (?:\/\*#__PURE__\*\/)?function \(${name}\) \{[\s\S]*?\n\s*return ${name};\n\s*\}\(\1 \|\| \{\}\);`,
        "u",
      ).exec(text);
      if (emitted === null) throw new Error(`no emitted enum ${name}`);
      const object = new Function(`${emitted[0]}\nreturn ${emitted[1]};`)() as object;
      return Object.entries(object).map(([k, v]) => [
        k,
        typeof v,
        Object.is(v, -0) ? "-0" : String(v),
      ]);
    };
    expect(names.map((name) => built(client, name))).toEqual(result);
    expect(names.map((name) => built(delta!, name))).toEqual(result);
    expect((result as unknown[])[0]).toEqual([
      ["A", "string", "a"],
      ["T", "string", "t"],
    ]);
  }, 120_000);

  // Babel and `transpileModule` build different objects for these, so they refuse.
  it.each([
    [
      "a unary operator on a string",
      'enum E { A = +"7" }',
      /string literal is admitted only as a whole/u,
    ],
    [
      "a unary operator on the empty string",
      'enum E { A = +"" }',
      /string literal is admitted only as a whole/u,
    ],
    [
      "a string concatenation",
      'enum E { A = "a" + "b" }',
      /string literal is admitted only as a whole/u,
    ],
    ["a bare read of a string member", 'enum E { A = "a", C = A }', /string member E\.A/u],
    ["a member read of a string member", 'enum E { A = "a", C = E.A }', /string member E\.A/u],
    ["an index read of a string member", 'enum E { A = "a", C = E["A"] }', /string member E\.A/u],
    ["a string member under an operator", 'enum E { A = "a", C = -A }', /string member E\.A/u],
    ["a value of -0", "enum E { A = 0, B = -A }", /value is -0/u],
    [
      "a member without an initializer after a string member",
      'enum E { A = "a", B }',
      /E\.B follows a string member/u,
    ],
  ])("refuses %s with KST_UNSUPPORTED_SOURCE_FORM", async (_label, declaration, message) => {
    await expect(
      normalizeProjectModules([{ path: "app/e.ts", source: `export ${declaration}\n` }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(message),
    });
  });

  // Both emitters write a non-finite member as the identifier `Infinity` or `NaN`; a module binding
  // of that name changes it on ESM only, so the pair refuses. Either alone admits.
  it.each([
    ["Infinity", "const Infinity = 5;\nexport enum E { A = 1 / 0 }\n", "refused"],
    ["-Infinity", "export function Infinity() {}\nexport enum E { A = -1 / 0 }\n", "refused"],
    ["NaN", 'import { NaN } from "./n";\nexport enum E { A = 0 / 0 }\n', "refused"],
    ["a finite member", "const Infinity = 5;\nexport enum E { A = 1 }\n", "admitted"],
    ["a binding of the other name", "const NaN = 5;\nexport enum E { A = 1 / 0 }\n", "admitted"],
  ])(
    "a module binding %s beside a non-finite enum member is %s",
    async (_label, source, outcome) => {
      const normalized = normalizeProjectModules(
        [
          { path: "app/e.ts", source },
          { path: "app/n.ts", source: "export const NaN = 1;\n" },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      );
      if (outcome === "admitted") await expect(normalized).resolves.toBeDefined();
      else
        await expect(normalized).rejects.toMatchObject({
          code: "KST_UNSUPPORTED_SOURCE_FORM",
          message: expect.stringMatching(/this module binds the name (Infinity|NaN)/u),
        });
    },
  );

  // An import binding's mode follows its use: an enum is a value and a type, so the importer's
  // reads decide. `typeof E` and an annotation read no value.
  it.each([
    ["an annotation", "Color", "export function pick(c: Color): number { return c; }", "type"],
    ["a typeof query", "Color", "export const keys: (keyof typeof Color)[] = [];", "type"],
    ["a member read", "Color", "export function pick(): number { return Color.Red; }", "value"],
    [
      "a const enum member read",
      "Size",
      "export function pick(): number { return Size.Large; }",
      "value",
    ],
    [
      "a const enum annotation",
      "Size",
      "export function pick(s: Size): number { return s; }",
      "type",
    ],
  ] as const)(
    "settles an import of an enum read in %s to a %s binding",
    async (_label, local, body, mode) => {
      const norm = await normalizeProjectModules(
        [
          { path: "app/flags.ts", source: FLAGS },
          { path: "app/main.ts", source: `import { ${local} } from "./flags";\n${body}\n` },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      );
      const main = norm.files.find((file) => file.path === "app/main.ts")!;
      const modes = moduleStatements(main.nf).flatMap((statement) =>
        ImportDecl.is(statement)
          ? Array.from({ length: ImportDecl.bindingCount(statement) }, (_, at) => [
              ImportDecl.bindingLocal(statement, at),
              ImportDecl.bindingMode(statement, at),
            ])
          : [],
      );
      expect(modes).toEqual([[local, mode]]);
    },
  );

  it("runs a server function whose enum import is read only as a type", async () => {
    const files = [
      { path: "app/flags.ts", source: FLAGS },
      {
        path: "app/main.tsx",
        source: `import { Color } from "./flags";
export async function read() { "use server"; const green: Color = 4; return green; }
export function App() { return <main>app</main>; }
`,
      },
    ];
    const { result } = await admitAndRun(files, "app/main.tsx", "read");
    expect(result).toBe(4);
  }, 120_000);

  // An enum is an ordinary object: a function stored in it is a module store, as in a `const`.
  it.each([
    ["an enum", "enum E { A = 1 }"],
    ["a const object", "const E = { A: 1 };"],
  ])(
    "refuses a route calling a function stored in %s, local or imported",
    async (_label, declaration) => {
      const routes = `export async function put() { "use server"; Object.assign(E, { f: () => currentUser() }); return 1; }
export async function run() { "use server"; return (E as any).f(); }
`;
      const auth = 'import { currentUser } from "karst/auth";\n';
      const refused = expect.objectContaining({ code: "KST_VALUE_HELD_IN_MODULE_STATE" });
      await expect(
        serverArtifact(
          [{ path: "app/main.ts", source: `${auth}${declaration}\n${routes}` }],
          "app/main.ts",
          DEFAULT_ADMISSION_CONFIGURATION_V1,
        ),
      ).rejects.toEqual(refused);
      await expect(
        serverArtifact(
          [
            { path: "app/e.ts", source: `export ${declaration}\n` },
            { path: "app/main.ts", source: `${auth}import { E } from "./e";\n${routes}` },
          ],
          "app/main.ts",
          DEFAULT_ADMISSION_CONFIGURATION_V1,
        ),
      ).rejects.toEqual(refused);
    },
    120_000,
  );

  it("refuses an enum on the strict profile with KST_EXECUTION_PROFILE_UNSUPPORTED", async () => {
    await strictRefusal("enum E { A }\nexport function read() { return E.A; }\n", "EnumDecl");
  }, 120_000);
});

// `const X: Component<P> = (props) => …`: the declarator's type is the props contract, so the
// parameter may go unannotated. The checker reads the authored source, so TypeScript checks it.
describe("annotated component declarators", () => {
  const BADGES = `import type { Component, ParentComponent } from "solid-js";
export const Badge: Component<{ n: number }> = (props) => <b>{props.n}</b>;
export const Pair: ParentComponent<{ a: string }> = ({ a, children }) => <i>{a}{children}</i>;
export const Rule: Component = () => <hr />;
`;
  const APP = `import { Badge, Pair, Rule } from "./badges";
export function App() { return <main><Badge n={3} /><Pair a="x">y</Pair><Rule /></main>; }
`;

  it.each([
    ["the ESM client", ""],
    ["the interpreted client", '"use interpreter";\n'],
  ])(
    "emits typed arrow components on %s",
    async (_label, directive) => {
      const derived = await deriveProject(
        [
          { path: "app/badges.tsx", source: `${directive}${BADGES}` },
          { path: "app/main.tsx", source: APP },
        ],
        { routing: undefined, artifactPins: PINS },
      );
      const { cold: client } = await compileClient(derived);
      if (directive === "") {
        // The declarator type is erased; the arrow is the component.
        expect(client).toMatch(/Badge\$[0-9a-f]{32} = props =>/u);
        expect(client).not.toContain("Component<");
      }
    },
    120_000,
  );

  it("renders a typed arrow component on the relaxed interpreter", async () => {
    const harness = await relaxedHarness(
      `${BADGES}export function Outer(props: { n: number }) { return <div><Badge n={props.n} /></div>; }\n`,
      {},
      { jsx: fakeJsx(() => true) },
    );
    const props = { n: 3 };
    const div = harness.invoke("Outer", props) as Rendered;
    const b = (staticValue(div.children[0]) as ComponentCall).rendered as Rendered;
    expect(b.tag).toBe("b");
    expect(dynamic(b.children[0]).read()).toBe(3);
    props.n = 4;
    expect(dynamic(b.children[0]).read()).toBe(4);
  });
});

// Type-only forms: every executor erases them, so a program runs as without them.
describe("type-only declarations", () => {
  it("runs a server function and a component that declare types in their bodies", async () => {
    const files = [
      {
        path: "app/main.tsx",
        source: `export async function read() {
  "use server";
  type Pair = { a: number; b: number };
  interface Named { name: string }
  const p = { a: 1, b: 2 } as Pair;
  const sum = (q: Pair): number => {
    type Total = number;
    return (q.a + q.b) as Total;
  };
  const named: Named = { name: "x" };
  return [sum(p), named.name];
}
export function App() {
  type Label = string;
  const label: Label = "hi";
  return <main>{label}</main>;
}
`,
      },
    ];
    const { result, client } = await admitAndRun(files, "app/main.tsx", "read");
    expect(result).toEqual([3, "x"]);
    expect(client).not.toMatch(/\btype Label\b|\binterface Named\b/u);
  }, 120_000);

  it.each([
    ["a module type alias", "type N = string;"],
    ["an interface", "interface N { a: number }"],
    ["a class", "class N {}"],
    ["an import", 'import { N } from "./n";'],
  ])("refuses a block-level type that reuses the name of %s", async (_label, outer) => {
    await expect(
      normalizeProjectModules(
        [
          { path: "app/n.ts", source: "export const N = 1;\n" },
          {
            path: "app/main.ts",
            source: `${outer}\nexport function f(x: unknown) { type N = number; return x as N; }\n`,
          },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      ),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("may not reuse the module-scope type name N"),
    });
  });

  it("refuses a block-level type on the strict profile with KST_EXECUTION_PROFILE_UNSUPPORTED", async () => {
    await strictRefusal(
      "export function read(x: unknown) { type N = number; return x as N; }\n",
      "TypeAliasDecl",
    );
  }, 120_000);

  it("runs a .ts module that exports a single-parameter generic arrow without a comma", async () => {
    const files = [
      { path: "app/id.ts", source: "export const id = <T>(x: T): T => x;\n" },
      {
        path: "app/main.tsx",
        source: `import { id } from "./id";
export async function read() { "use server"; return id(7); }
export function App() { return <main>{id("x")}</main>; }
`,
      },
    ];
    const { result } = await admitAndRun(files, "app/main.tsx", "read");
    expect(result).toBe(7);
  }, 120_000);

  it("admits declare global and erases it on every executor", async () => {
    const files = [
      {
        path: "app/globals.ts",
        source: `declare global {
  interface Window { karstFlag: number }
  var karstDepth: number;
}
export const marker = 1;
`,
      },
      {
        path: "app/main.tsx",
        source: `export async function read() { "use server"; return 2; }
export function App() { return <main>{window.karstFlag}</main>; }
`,
      },
    ];
    const { result, client } = await admitAndRun(files, "app/main.tsx", "read");
    expect(result).toBe(2);
    expect(client).not.toContain("declare global");
    expect(client).toContain("window.karstFlag");
    // The relaxed interpreter runs a module holding one.
    const harness = await relaxedHarness(
      "declare global {\n  interface Window { karstFlag: number }\n  var karstDepth: number;\n}\nexport function read() { return 2; }\n",
      {},
    );
    expect(harness.invoke("read")).toBe(2);
    // The strict interpreter refuses it; its repair names the relaxed profile, which erases it.
    await strictRefusal(
      "declare global {\n  interface Window { karstFlag: number }\n}\nexport function read() { return 1; }\n",
      "GlobalAugmentation",
    );
  }, 120_000);

  it.each([
    ["a namespace", "namespace eval { const value: number; }", "a namespace in declare global"],
    ["an enum", "enum Function { value }", "an enum in declare global"],
    ["a class", "class Function { constructor(source: string); }", "a class in declare global"],
    ["a function", "function g(): void;", "a function in declare global"],
    ["an initialized variable", "var k: number = 1;", "takes a type and no initializer"],
    ["an untyped variable", "var k;", "takes a type and no initializer"],
    ["an exported interface", "export interface W { k: number }", "a modifier on a declaration"],
  ])(
    "refuses %s in declare global with KST_UNSUPPORTED_SOURCE_FORM",
    async (_label, declaration, message) => {
      await expect(
        normalizeProjectModules(
          [{ path: "app/g.ts", source: `declare global {\n  ${declaration}\n}\nexport {};\n` }],
          { catalogRecords: NO_CATALOG_RECORDS_V1 },
        ),
      ).rejects.toMatchObject({
        code: "KST_UNSUPPORTED_SOURCE_FORM",
        message: expect.stringContaining(message),
      });
    },
  );

  it("refuses a value read of an ambient variable with KST_UNRESOLVED_IDENTIFIER", async () => {
    await expect(
      normalizeProjectModules(
        [
          {
            path: "app/g.ts",
            source:
              "declare global {\n  var karstDepth: number;\n}\nexport const d = karstDepth;\n",
          },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      ),
    ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IDENTIFIER" });
  });
});

// Stage 7 class forms: `#private` members, `[Symbol.iterator]` members and bodiless overloads.
// ESM and the relaxed interpreter run them; strict interpretation refuses `#private` and
// computed-key members KST_EXECUTION_PROFILE_UNSUPPORTED, and the relaxed one erases overloads.
describe("class forms", () => {
  // The forms of Melty's `ReactiveECS.ts`. A fluent method (`(): this`) that calls another method
  // of `this` exceeds the effects work budget whatever the member names (BACKLOG #1493), so the
  // instance private calls sit in `Ticker`, whose methods return nothing.
  const STORE = `export class Store<T> {
  #items: T[];
  #label: string;
  #count = 0;
  #tick?: () => void;
  static #base = 7;
  constructor(label: string, items: T[]) {
    this.#label = label;
    this.#items = items;
  }
  get #size(): number { return this.#items.length; }
  static #twice(n: number): number { return n * 2; }
  add(): this;
  add(times: number): this;
  add(times = 1): this {
    this.#count += times;
    this.#count++;
    return this;
  }
  maybe?(): void;
  hasTick(): boolean { return this.#tick !== undefined; }
  describe(): string { return \`\${this.#label}:\${this.#size}:\${Store.#twice(this.#count)}:\${Store.#base}\`; }
  *[Symbol.iterator](): Iterator<T> { yield* this.#items; }
}
export class Ticker {
  #n = 0;
  #tick?: () => void;
  #bump(): void { this.#n++; this.#tick?.(); }
  step(): void { this.#bump(); }
  count(): number { return this.#n; }
}
`;
  const MAIN = `import { Store, Ticker } from "./store";
export async function probe() {
  "use server";
  const store = new Store<string>("s", ["a", "b"]);
  store.add();
  store.add(2);
  const ticker = new Ticker();
  ticker.step();
  ticker.step();
  return [[...store], store.describe(), typeof store.maybe, store.hasTick(), ticker.count()];
}
export function App() { return <main>{new Store<number>("c", [1]).describe()}</main>; }
`;
  const files = [
    { path: "app/store.ts", source: STORE },
    { path: "app/main.tsx", source: MAIN },
  ];
  const EXPECTED = [["a", "b"], "s:2:10:7", "undefined", false, 2];
  // The same members with a hand-written iterator in place of the generator method.
  const iteratorFiles = [
    {
      path: "app/store.ts",
      source: STORE.replace(
        "*[Symbol.iterator](): Iterator<T> { yield* this.#items; }",
        `[Symbol.iterator](): Iterator<T> {
    let at = 0;
    const items = this.#items;
    return { next: () => (at < items.length ? { value: items[at++]!, done: false } : { value: undefined, done: true }) };
  }`,
      ),
    },
    { path: "app/main.tsx", source: MAIN },
  ];

  it("runs #private members, an iterator method and overloads on ESM", async () => {
    const { result, client } = await runEsm(files, "app/main.tsx", "probe");
    expect(result).toEqual(EXPECTED);
    expect(client).toContain("this.#items");
    expect(client).toContain("*[Symbol.iterator]()");
    expect(client).toContain("this.#tick?.()");
    expect(client).not.toContain("add(times: number): this;");
  }, 120_000);

  it.each([
    ["ESM", async () => (await runEsm(iteratorFiles, "app/main.tsx", "probe")).result],
    // The relaxed server unit's effects analysis refuses this route (KST_UNSUPPORTED_SOURCE_FORM "local container
    // member assignment is outside the analyzable slice") with public members too; without the
    // analysis, every route holds every capability.
    [
      "the relaxed interpreter",
      () =>
        runInterpreted(iteratorFiles, "app/main.tsx", "probe", {
          ...INTERPRETED,
          effectsAnalysis: false,
        }),
    ],
  ] as const)(
    "runs #private members and a computed iterator method on %s",
    async (_label, run) => {
      expect(iteratorFiles[0]!.source).not.toContain("yield");
      expect(await run()).toEqual(EXPECTED);
    },
    120_000,
  );

  it("runs #private members, a generator iterator method and overloads on the relaxed interpreter", async () => {
    expect(files[0]!.source).toContain("*[Symbol.iterator]()");
    expect(
      await runInterpreted(files, "app/main.tsx", "probe", {
        ...INTERPRETED,
        effectsAnalysis: false,
      }),
    ).toEqual(EXPECTED);
  }, 120_000);

  it("refuses #private and computed-key members on the strict profile with KST_EXECUTION_PROFILE_UNSUPPORTED", async () => {
    for (const [source, kind] of [
      ["class A { #n = 1; read() { return this.#n; } }", "PrivateMember"],
      ["class A { [Symbol.iterator] = 1; }", "ClassComputedField"],
      ["class A { [Symbol.iterator]() { return [].values(); } }", "ClassComputedMethod"],
    ])
      await strictRefusal(`${source}\nexport function read() { return new A(); }\n`, kind);
  }, 120_000);

  it("runs function and method overloads on every executor", async () => {
    const overloads = [
      {
        path: "app/main.tsx",
        source: `export function twice(a: string): string;
export function twice(a: number): number;
export function twice(a: string | number): string | number {
  return typeof a === "string" ? a + a : a * 2;
}
class Box {
  get(key: "n"): number;
  get(key: string): unknown;
  get(key: string): unknown { return key === "n" ? 1 : key; }
}
export async function probe() { "use server"; return [twice("a"), twice(2), new Box().get("n")]; }
export function App() { return <main>{twice(1)}</main>; }
`,
      },
    ];
    const { result, client } = await admitAndRun(overloads, "app/main.tsx", "probe");
    expect(result).toEqual(["aa", 4, 1]);
    expect(client).not.toContain("twice(a: string): string;");
  }, 120_000);

  it("refuses a function overload on the strict profile with KST_EXECUTION_PROFILE_UNSUPPORTED", async () => {
    await strictRefusal(
      'function f(a: string): string;\nfunction f(a: string) { return a; }\nexport function read() { return f("x"); }\n',
      "FuncOverload",
    );
  }, 120_000);
});
