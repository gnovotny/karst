import { describe, expect, test } from "vitest";
import {
  assemblyMarkerBodyV1,
  assemblyRecordSealV1,
  catalogRecordDigestV1,
  type CatalogRecordV1,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { deriveProject } from "../../authoring/src/project-derive";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree";
import {
  authenticatedSourceMapOccurrencesOf,
  normalizeProjectModules,
  issuedNormalizationOfV1,
  restoreNormalizedFileV1,
} from "@karst/nf-transform";
import {
  clientInputForRevision,
  clientClaimPartitionInputAtPathV1,
} from "../src/compile/client-input";

const inputFor = async (source: string) => {
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  return {
    project,
    input: clientInputForRevision({
      routing: undefined,
      project,
      projectId: "debug",
      authoredSourceMaps: true,
    }),
  };
};

describe("canonical client input origins", () => {
  test("maps duplicate noncanonical expressions by occurrence and shares one source snapshot", async () => {
    const source =
      "const first = (1e3), second = 1_000;\nexport function App() { return <main>{first + second}</main>; }";
    const { project, input } = await inputFor(source);
    const scope = input.declarations.find((row) => row.placement === "scope")!;
    const app = input.declarations.find((row) => row.def === "app/main.tsx#App")!;
    const scopeOrigins = input.sourceOrigins!.get(scope.def)!;
    const appOrigins = input.sourceOrigins!.get(app.def)!;
    expect(scopeOrigins.canonicalSource).toBe(scope.source);
    expect(appOrigins.canonicalSource).toBe(app.source);
    expect(scopeOrigins.source).toBe(appOrigins.source);
    expect(scopeOrigins.source.text).toBe(source);
    const literals = authenticatedSourceMapOccurrencesOf(project.files[0]!)!.filter(
      (row) => row.kind === "NumLit",
    );
    const mapped = literals.map((row) =>
      scopeOrigins.spans.find(
        (span) =>
          span.occurrencePath === `root${row.occurrencePath.map((part) => `.${part}`).join("")}`,
      )!,
    );
    expect(mapped.map((span) => source.slice(span.authoredStart, span.authoredEnd))).toEqual([
      "1e3",
      "1_000",
    ]);
    expect(
      mapped.map((span) => scope.source.slice(span.generatedStart, span.generatedEnd)),
    ).toEqual(["1000", "1000"]);
    expect(mapped[0]!.generatedStart).not.toBe(mapped[1]!.generatedStart);
    const partition = clientClaimPartitionInputAtPathV1(input, "app/main.tsx")!;
    expect(partition.sourceOrigins!.get(scope.def)).toBe(scopeOrigins);
    expect(Object.isFrozen(scopeOrigins.spans)).toBe(true);
    expect(Object.isFrozen(scopeOrigins.source)).toBe(true);
  });

  test("retains authored executable anchors while generated import prefixes stay unmapped", async () => {
    const source =
      'import { createSignal } from "solid-js";\nexport function App() { const [value] = createSignal(1); return <main>{value()}</main>; }';
    const { input } = await inputFor(source);
    const app = input.declarations.find((row) => row.def === "app/main.tsx#App")!;
    const origin = input.sourceOrigins!.get(app.def)!;
    const importsEnd = app.source.indexOf("export function App");
    expect(importsEnd).toBeGreaterThan(0);
    expect(origin.generatedRanges).toContainEqual({ start: 0, end: importsEnd });
    expect(origin.spans.every((span) => span.generatedStart >= importsEnd)).toBe(true);
    expect(
      origin.spans.some(
        (span) => source.slice(span.authoredStart, span.authoredEnd) === "createSignal(1)",
      ),
    ).toBe(true);
  });

  test("identifies generated Helm roots separately from missing authored origins", async () => {
    const { project } = await inputFor("export function App() { return <main />; }");
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "debug",
      helmRoot: true,
      authoredSourceMaps: true,
    });
    expect(input.generatedSourceSlots).toEqual(new Set(["debug#host-helm-root"]));
    expect(input.sourceOrigins!.has("debug#host-helm-root")).toBe(false);
    expect(input.sourceOrigins!.has("app/main.tsx#App")).toBe(true);
    expect(clientClaimPartitionInputAtPathV1(input, "debug")!.generatedSourceSlots).toEqual(
      input.generatedSourceSlots,
    );
  });

  test("source-only changes preserve canonical input and restore accepted origins", async () => {
    const first = await inputFor("export function App() { return <main>{1e3}</main>; }");
    const second = await inputFor(
      "/* comment */\nexport function App() {\n\treturn <main>{(1_000)}</main>;\n}",
    );
    expect(first.project.files[0]!.nf.id).toBe(second.project.files[0]!.nf.id);
    expect(first.input.declarations[0]!.source).toBe(second.input.declarations[0]!.source);
    expect(first.input.sourceOrigins!.get("app/main.tsx#App")!.source.fingerprint).not.toBe(
      second.input.sourceOrigins!.get("app/main.tsx#App")!.source.fingerprint,
    );
    const file = second.project.files[0]!;
    const restored = restoreNormalizedFileV1(
      file.nf,
      second.input.sourceOrigins!.get("app/main.tsx#App")!.source.text,
      structuredClone(issuedNormalizationOfV1(file)!),
      file.imports,
    );
    const restoredInput = clientInputForRevision({
      routing: undefined,
      project: { ...second.project, files: [restored] },
      projectId: "debug",
      authoredSourceMaps: true,
    });
    expect(restoredInput.sourceOrigins).toEqual(second.input.sourceOrigins);
  });
});

describe("client projection origins", () => {
  test("managed action projection keeps its key origin and leaves the server reference generated", async () => {
    const source = `import { action } from "@solidjs/router";
export const save = action(async (): Promise<string> => {
  "use server";
  return "saved";
}, "save-key");
export function App() { return <form method="post" action={save} />; }`;
    const sources = [{ path: "app/main.tsx", source }];
    const derived = await deriveProject(sources, {
      routing: undefined,
      artifactPins: { programId: "debug-program", activationId: "debug-activation" },
    });
    const project = await normalizeProjectModules(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "debug",
      authoredSourceMaps: true,
      admittedServerReferences: derived.nativeServerReferences,
      nativeRouterActions: derived.nativeRouterActions,
      nativeRouterActionEmission: derived.nativeSolidDataCompileWitness!.actionEmission,
    });
    const scope = input.declarations.find(
      (row) => row.placement === "scope" && row.source.includes('"save-key"'),
    )!;
    const origins = input.sourceOrigins!.get(scope.def)!;
    expect(
      origins.spans.some(
        (span) => source.slice(span.authoredStart, span.authoredEnd) === '"save-key"',
      ),
    ).toBe(true);
    expect(scope.source).not.toContain('"use server"');
    const generatedReference = scope.source.indexOf("_$action_save");
    expect(generatedReference).toBeGreaterThan(0);
    expect(
      origins.generatedRanges.some(
        (range) => range.start <= generatedReference && range.end > generatedReference,
      ),
    ).toBe(true);
    expect(
      input.declarations
        .filter((row) => row.admittedServerStub !== undefined)
        .every(
          (row) => !input.sourceOrigins!.has(row.def) && input.generatedSourceSlots!.has(row.def),
        ),
    ).toBe(true);
  });

  test("a native Router project compiles the same with assembly records in and beside its route module", async () => {
    const records = new Map<string, CatalogRecordV1>();
    const catalogRecords = (digest: string) => records.get(digest);
    const record = (key: string) => {
      const fields = {
        id: `a:${key}`,
        blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
        params: {},
        parts: {},
        borrowed: {},
      };
      const value = { ...fields, seal: assemblyRecordSealV1(fields) };
      const digest = catalogRecordDigestV1(value);
      records.set(digest, value);
      return `/** ${assemblyMarkerBodyV1(value.id, digest)} */\n`;
    };
    const routes = `import { createRouter } from "@solidjs/router";
function Root() { return <main />; }
const definitions = [{ path: "/", component: Root, preload: () => 1e3 }];
const Router = createRouter({ routes: definitions });
export default function App() { return <Router>{(props) => props.children}</Router>; }`;
    const compiled = async (sources: readonly { path: string; source: string }[]) => {
      const derived = await deriveProject(sources, {
        routing: undefined,
        artifactPins: { programId: "debug-program", activationId: "debug-activation" },
        catalogRecords,
      });
      const project = await normalizeProjectModules(sources, {
        catalogRecords,
        admitsVehicleSpecifier: () => true,
      });
      const witness = derived.nativeSolidDataCompileWitness!;
      const input = clientInputForRevision({
        routing: undefined,
        project,
        projectId: "debug",
        nativeRouterTree: deriveNativeRouterTreeFromWitness({ witness }),
        nativeRouterQueries: witness.census,
      });
      return input.declarations.map((row) => [row.def, row.placement, row.source]);
    };
    // The route verification reads every module's statements: the record is none of them.
    expect(
      await compiled([
        { path: "app/Issues.assembly.ts", source: record("alone") },
        { path: "app/main.tsx", source: `${record("main")}${routes}` },
      ]),
    ).toEqual(await compiled([{ path: "app/main.tsx", source: routes }]));
  });

  test("compiles a Router owner the same again after a different route table", async () => {
    const routesOf = (paths: readonly string[]) => `import { createRouter } from "@solidjs/router";
function Root() { return <main />; }
function Other() { return <aside />; }
const definitions = [${paths
      .map(
        (path, index) =>
          `{ path: ${JSON.stringify(path)}, component: ${index === 0 ? "Root" : "Other"} }`,
      )
      .join(", ")}];
const Router = createRouter({ routes: definitions });
export default function App() { return <Router>{(props) => props.children}</Router>; }`;
    const owner = async (source: string) => {
      const sources = [{ path: "app/main.tsx", source }];
      const derived = await deriveProject(sources, {
        routing: undefined,
        artifactPins: { programId: "debug-program", activationId: "debug-activation" },
      });
      const project = await normalizeProjectModules(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      });
      const witness = derived.nativeSolidDataCompileWitness!;
      const input = clientInputForRevision({
        routing: undefined,
        project,
        projectId: "debug",
        authoredSourceMaps: true,
        nativeRouterTree: deriveNativeRouterTreeFromWitness({ witness }),
        nativeRouterQueries: witness.census,
      });
      const row = input.declarations.find(
        (declaration) => declaration.def === "app/main.tsx#Router",
      )!;
      return { source: row.source, origins: input.sourceOrigins!.get(row.def) };
    };
    const one = await owner(routesOf(["/"]));
    const two = await owner(routesOf(["/", "/other"]));
    // The owner names its routes through their occurrence descriptors.
    expect(two.source).not.toBe(one.source);
    expect(await owner(routesOf(["/"]))).toStrictEqual(one);
    expect(await owner(routesOf(["/", "/other"]))).toStrictEqual(two);
  });

  test("retains executable route expressions through the config and initializer projections", async () => {
    const source = `import { createRouter } from "@solidjs/router";
function Root() { return <main />; }
const definitions = [{ path: "/", component: Root, preload: () => 1e3 }];
const Router = createRouter({ routes: definitions });
export default function App() { return <Router>{(props) => props.children}</Router>; }`;
    const sources = [{ path: "app/main.tsx", source }];
    const derived = await deriveProject(sources, {
      routing: undefined,
      artifactPins: { programId: "debug-program", activationId: "debug-activation" },
    });
    const project = await normalizeProjectModules(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const witness = derived.nativeSolidDataCompileWitness!;
    const projection = deriveNativeRouterTreeFromWitness({ witness });
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "debug",
      authoredSourceMaps: true,
      nativeRouterTree: projection,
      nativeRouterQueries: witness.census,
    });
    const scope = input.declarations.find((row) => row.placement === "scope")!;
    const scopeOrigins = input.sourceOrigins!.get(scope.def)!;
    expect(scopeOrigins.canonicalSource).toBe(scope.source);
    expect(scopeOrigins.spans.some((span) => span.authoredStart === source.indexOf("1e3"))).toBe(
      true,
    );
    // The route row's component wrapper maps to the component reference it replaces.
    const wrapperStart = scope.source.indexOf("Object.assign(");
    const wrapperEnd = scope.source.indexOf("), preload") + 1;
    expect(wrapperStart).toBeGreaterThan(0);
    const reference = source.indexOf("Root, preload");
    expect(
      scopeOrigins.spans.filter(
        (span) => span.generatedStart === wrapperStart && span.generatedEnd === wrapperEnd,
      ),
    ).toEqual([
      expect.objectContaining({ authoredStart: reference, authoredEnd: reference + "Root".length }),
    ]);
    const owner = input.declarations.find((row) => row.def === "app/main.tsx#Router")!;
    const ownerOrigins = input.sourceOrigins!.get(owner.def)!;
    expect(ownerOrigins.canonicalSource).toBe(owner.source);
    expect(ownerOrigins.warnings).toEqual([]);
    expect(
      ownerOrigins.spans.some((span) => span.authoredStart === source.lastIndexOf("definitions")),
    ).toBe(true);
    const scaffold = owner.source.indexOf("_$materializeNativeRoutes =");
    expect(scaffold).toBeGreaterThan(0);
    expect(
      ownerOrigins.generatedRanges.some((range) => range.start <= scaffold && range.end > scaffold),
    ).toBe(true);
    const helperComments = [...owner.source.matchAll(/\/\/[^\n]*/gu)];
    expect(helperComments.length).toBeGreaterThan(0);
    for (const comment of helperComments) {
      const start = comment.index;
      const end = start + comment[0].length;
      expect(
        ownerOrigins.generatedRanges.some((range) => range.start <= start && range.end >= end),
      ).toBe(true);
      expect(
        ownerOrigins.spans.some((span) => span.generatedStart < end && span.generatedEnd > start),
      ).toBe(false);
    }
  });
});
