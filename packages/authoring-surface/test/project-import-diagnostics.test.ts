import { describe, expect, it } from "vitest";
import {
  NO_ROUTE_DIRECTORY_V1,
  nativeFactsViewV1,
  nativeRouteProjectionV1,
  NormalizeError,
  type ProjectSource,
} from "@karst/nf-transform";
import { buildDeclIndex, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

import {
  deriveColdSemanticProject,
  normalizedSourceFileForDerivedV1,
} from "../../authoring/src/project-derive.js";
import { projectExecutableProjectionV1 } from "../../authoring/src/project-executable-projection.js";
import { serveRegisteredDiagnosticV1 } from "../src/final-authoring-surface.js";
import { ownAuthoringDiagnosticV2 } from "../src/authoring-results-v2.js";
import { projectPatchDiagnosticV1 } from "../src/patch-diagnostic-contract.js";

const PINS = {
  programId: "program:import-diagnostics",
  activationId: "activation:import-diagnostics",
};

async function servedRefusal(sources: ProjectSource) {
  let failure: unknown;
  try {
    const project = await deriveColdSemanticProject(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      observeParseVisit: () => {},
    });
    const view = nativeFactsViewV1(project);
    await projectExecutableProjectionV1({
      sources,
      normalizedProject: {
        files: project.files.map(normalizedSourceFileForDerivedV1),
        autofixCount: project.autofixCount,
        rewrites: project.rewrites,
        classDegrades: [],
      },
      derivedProject: project,
      view,
      // Import refusal precedes declaration-index consumption at this boundary.
      declarationIndex: buildDeclIndex([]),
      pins: PINS,
      routing: NO_ROUTE_DIRECTORY_V1,
      routes: nativeRouteProjectionV1({
        view,
        paths: project.files.map((file) => file.path),
        ...NO_ROUTE_DIRECTORY_V1,
      }),
    });
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(NormalizeError);
  if (!(failure instanceof NormalizeError)) throw new Error("expected a normalization refusal");
  const served = serveRegisteredDiagnosticV1(failure);
  expect(projectPatchDiagnosticV1(served)).toEqual(served);
  expect(ownAuthoringDiagnosticV2(served)).toEqual(served);
  return served;
}

const importer = (specifier: string) => ({
  path: "src/App.tsx",
  source: `import { createProject } from ${JSON.stringify(specifier)};\nexport const unrelated = 1;\nexport const create = createProject;\nexport function App() { return <main>tracker</main>; }\n`,
});

describe("served project import repairs", () => {
  it("serves duplicate-import and type-declaration collision repairs through authoring codecs", async () => {
    const duplicate = await servedRefusal([
      {
        path: "src/App.tsx",
        source:
          'import { createSignal } from "solid-js";\nimport { createMemo as createSignal } from "solid-js";\nexport function App() { return <main />; }\n',
      },
    ]);
    expect(duplicate).toMatchObject({
      code: "KST_DUPLICATE_IMPORT_LOCAL",
      fault: "user",
      repair: { id: "resolve-import-collision", params: { name: "createSignal" } },
    });
    const types = await servedRefusal([
      {
        path: "src/App.tsx",
        source:
          "type Row = string;\ntype Row = number;\nexport function App() { return <main />; }\n",
      },
    ]);
    expect(types).toMatchObject({
      code: "KST_DUPLICATE_TYPE_NAME",
      repair: { id: "rename-declaration", params: { name: "Row" } },
    });
  });

  it("identifies the absent module without offering importer exports", async () => {
    const result = await servedRefusal([importer("./operations")]);
    expect(result).toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      fault: "user",
      repair: {
        id: "fix-import",
        params: {
          name: "createProject",
          candidateFile: "src/App.tsx",
          specifier: "./operations",
          reason: "missing-module",
          candidates: [],
        },
      },
    });
    expect(result.message).toContain(
      'module "./operations" imported by src/App.tsx does not resolve to a project module (missing)',
    );
    expect(result.repair?.params).not.toHaveProperty("targetFile");
  });

  it("names the resolved explicit-extension target and offers only its exports", async () => {
    const result = await servedRefusal([
      importer("./operations.ts"),
      {
        path: "src/operations.ts",
        source:
          'export const zTask = 1;\nexport { aTask } from "./other";\nconst privateTask = 3;\n',
      },
      { path: "src/other.ts", source: "export const aTask = 2;\nexport const otherTask = 4;\n" },
    ]);
    expect(result).toMatchObject({
      repair: {
        id: "fix-import",
        params: {
          name: "createProject",
          candidateFile: "src/App.tsx",
          specifier: "./operations.ts",
          reason: "missing-export",
          targetFile: "src/operations.ts",
          candidates: ["aTask", "zTask"],
        },
      },
    });
    expect(result.message).toContain("does not name an exported declaration in src/operations.ts");
  });

  it("a named import of a default-only declaration names the default import as its repair", async () => {
    const result = await servedRefusal([
      {
        path: "src/App.tsx",
        source:
          "export default function App() { return <main>tracker</main>; }\nexport const unrelated = 1;\n",
      },
      {
        path: "src/routes.tsx",
        source: 'import { App } from "./App";\nexport function Shell() { return <App />; }\n',
      },
    ]);
    expect(result).toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      repair: {
        id: "fix-import",
        params: {
          name: "App",
          candidateFile: "src/routes.tsx",
          reason: "missing-export",
          targetFile: "src/App.tsx",
          candidates: ["default", "unrelated"],
        },
      },
    });
    expect(result.message).toContain(
      "names the module's default export, which has no named export; use a default import: `import App from` the same module",
    );
  });

  it("a default import of a module without a default says so and offers its named exports", async () => {
    const result = await servedRefusal([
      { path: "src/App.tsx", source: "export function App() { return <main>tracker</main>; }\n" },
      {
        path: "src/routes.tsx",
        source: 'import App from "./App";\nexport function Shell() { return <App />; }\n',
      },
    ]);
    expect(result).toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      repair: {
        id: "fix-import",
        params: {
          name: "default",
          candidateFile: "src/routes.tsx",
          reason: "missing-export",
          targetFile: "src/App.tsx",
          candidates: ["App"],
        },
      },
    });
    expect(result.message).toContain('default import "App" from');
    expect(result.message).toContain("the module has no default export");
  });

  it("names the specifier, reason and target of an unread (type) binding's repair", async () => {
    const unread = (specifier: string) => ({
      path: "src/App.tsx",
      source: `import { createProject } from ${JSON.stringify(specifier)};\nexport function App() { return <main>tracker</main>; }\n`,
    });
    const missing = await servedRefusal([unread("./operations")]);
    expect(missing).toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      repair: {
        id: "fix-import",
        params: {
          name: "createProject",
          candidateFile: "src/App.tsx",
          specifier: "./operations",
          reason: "missing-module",
          candidates: [],
        },
      },
    });
    expect(missing.repair?.params).not.toHaveProperty("targetFile");
    const exported = await servedRefusal([
      unread("./operations"),
      { path: "src/operations.ts", source: "export const zTask = 1;\n" },
    ]);
    expect(exported.repair?.params).toMatchObject({
      specifier: "./operations",
      reason: "missing-export",
      targetFile: "src/operations.ts",
      candidates: ["zTask"],
    });
  });

  it("bounds the target roster and reports its omitted suffix", async () => {
    const names = Array.from({ length: 41 }, (_, index) => `task${String(index).padStart(2, "0")}`);
    const result = await servedRefusal([
      importer("./operations"),
      {
        path: "src/operations.tsx",
        source: names.map((name) => `export const ${name} = 1;`).join("\n"),
      },
    ]);
    expect(result.repair?.params).toMatchObject({
      targetFile: "src/operations.tsx",
      candidates: names.slice(0, 40),
      omittedCandidates: 1,
    });
  });
});
