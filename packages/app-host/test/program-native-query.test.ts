import { describe, expect, it } from "vitest";
import { analyzeProjectCallables } from "@karst/nf-effects";
import { declarationLocalNames, type ProgramNativeQuerySource } from "@karst/nf-core";

import type { RouteEntry, VersionArtifact } from "../src/artifact.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { programNativeQueryCallableOf } from "../src/program-native-query.js";
import { AUTHORED_ARGUMENT_PROJECTION_VERSION } from "../src/residue-arguments.js";
import {
  admitSelectedArtifactForServing,
  selectedProjectCallableInputs,
} from "../src/selected-artifact-admission.js";
import { serverModuleRouteHandlerIdOf } from "../src/server-module-artifact-digest.js";
import { interpretedRoutesOf, nfArtifact } from "./fixtures/nf.js";

const MODULE = "app/linked.tsx";
const SOURCES = {
  "a server function":
    'export function title(value: string): string { "use server"; return value; }',
  'a "use server" module\'s exported arrow':
    '"use server";\nexport const title = async (value: string): Promise<string> => value;',
} as const;

const PACKAGE_MATERIAL = `b3:${"a".repeat(32)}`;

async function sourceImage(executor: "esm" | "interpreter", form: keyof typeof SOURCES) {
  const base = await nfArtifact({
    v: "managed-query-source",
    tenantId: "managed-query-source",
    source: SOURCES[form],
  });
  const project = base.canonicalProject!;
  const declaration = project.files[0]!.module.children.find((node) =>
    declarationLocalNames(node).includes("title"),
  )!;
  let artifact: VersionArtifact;
  let routes: readonly RouteEntry[];
  if (executor === "interpreter") {
    artifact = base;
    // The pinned routes: the image's module routes and its server record's interpreted rows.
    routes = [...base.routes, ...interpretedRoutesOf(base)];
    expect(routes.map((route) => route.handler)).toEqual([
      expect.objectContaining({
        kind: "nf",
        entryId: `${MODULE}#title`,
        id: `nf:decl:title@${project.files[0]!.module.id}`,
      }),
    ]);
  } else {
    const analysis = analyzeProjectCallables({
      ...selectedProjectCallableInputs(project),
      roots: [{ modulePath: MODULE, localName: "title" }],
    }).closures[0]!;
    const route: RouteEntry = {
      path: `${MODULE}/title`,
      handler: {
        kind: "module",
        module: "app/linked.js",
        export: "title",
        id: serverModuleRouteHandlerIdOf(MODULE, "title"),
      },
      envelope: analysis.envelope,
      capabilityImports: analysis.capabilityImports,
      tableImports: analysis.tableImports,
      drizzleOperatorImports: analysis.drizzleOperatorImports,
      params: ["value"],
      projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
    };
    // The route above is the analyzed closure's, so the image records analysis on (no flag).
    const { serverRecordId: _record, effectsAnalysis: _mode, ...nativeBase } = base;
    artifact = {
      ...nativeBase,
      routes: [route],
      serverModules: {
        ...base.serverModules,
        "app/linked.js": "export function title(value) { return value; }",
      },
    };
    routes = artifact.routes;
  }
  // The selected image authenticates this exact function independently of any
  // ordinary operation/query roster. The activation separately proves the
  // program constructor occurrence before it may supply this source descriptor.
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: await releaseImageIdOfArtifact(artifact),
      runtimePackageMaterialIdentity: PACKAGE_MATERIAL,
    },
  });
  const source: ProgramNativeQuerySource = {
    querySourceId: declaration.id as `b3:${string}`,
    importingModulePath: "karst-programs/panel/main.tsx",
    declarationNodeId: declaration.id as `b3:${string}`,
    callNodeId: declaration.id as `b3:${string}`,
    localName: "title",
    targetModulePath: MODULE,
    exportName: "title",
    sourceDeclarationNodeId: declaration.id as `b3:${string}`,
  };
  return { selected, source, routes };
}

describe("Program-only native query source grants", () => {
  it.each(
    (["esm", "interpreter"] as const).flatMap((executor) =>
      Object.keys(SOURCES).map((form) => [executor, form as keyof typeof SOURCES] as const),
    ),
  )(
    "uses the exact admitted %s callable of %s without an ordinary query or operation wrapper",
    async (executor, form) => {
      const { selected, source, routes } = await sourceImage(executor, form);
      expect(selected.operationCatalog.size).toBe(0);
      expect(selected.nativeSolidDataOperations).toBeUndefined();
      const callable = programNativeQueryCallableOf(selected, source, routes);
      expect(callable.route.handler.kind).toBe(executor === "esm" ? "module" : "nf");
      // The application's live query of this declaration runs under the same callable, so the
      // program's run joins its read union.
      expect(callable.callableId).toBe(`${MODULE}#title`);
      expect(callable.args).toEqual({ elements: [{ kind: "server-function-argument" }] });
      expect(callable.result).toEqual({ kind: "canonical" });
      expect(() => programNativeQueryCallableOf({ ...selected }, source, routes)).toThrow(
        /KST_PROGRAM_SERVER_BINDING_REFUSED/u,
      );
      expect(() =>
        programNativeQueryCallableOf(
          selected,
          { ...source, targetModulePath: "app/other.tsx" },
          routes,
        ),
      ).toThrow(/KST_PROGRAM_SERVER_BINDING_REFUSED/u);
      expect(() =>
        programNativeQueryCallableOf(
          selected,
          { ...source, sourceDeclarationNodeId: `b3:${"0".repeat(32)}` },
          routes,
        ),
      ).toThrow(/KST_PROGRAM_SERVER_BINDING_REFUSED/u);
      // Without the pinned interpreted rows, an interpreted source has no executable route.
      if (executor === "interpreter") {
        expect(() => programNativeQueryCallableOf(selected, source, [])).toThrow(
          /KST_PROGRAM_SERVER_BINDING_REFUSED/u,
        );
      }
    },
  );
});
