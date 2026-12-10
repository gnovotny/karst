/**
 * Solid catalog membership: `SolidCatalogSurface` snapshots disjoint
 * component/utility Sets from `solidCatalogKnowledge.runtimeMembership`, and
 * member heads resolve through their root binding.
 */
import { describe, expect, test } from "vitest";
import { solidCatalogKnowledge } from "@karst/catalog/solid-knowledge";

import { SOLID_CATALOG_SPECIFIER, SolidCatalogSurface } from "../src/solid-catalog-surface";
import { acceptedSourceAuthorImportableMembership } from "../src/accepted-source-membership";
import type { DerivedProject } from "../src/project-derive";
import {
  deriveColdSemanticProject,
  deriveProject,
  resolveComponentTag,
  unresolvedElementTagDiagnostic,
} from "../src/project-derive";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const MAIN = "app/main.tsx";

function withImport(
  project: DerivedProject,
  binding: { readonly local: string; readonly imported: string; readonly specifier: string },
): DerivedProject {
  return {
    ...project,
    files: project.files.map((file) =>
      file.path === MAIN ? { ...file, imports: [...file.imports, binding] } : file,
    ),
  };
}

describe("SolidCatalogSurface", () => {
  test("snapshots copied disjoint Sets from solidCatalogKnowledge.runtimeMembership", () => {
    const surface = SolidCatalogSurface.open();
    const membership = solidCatalogKnowledge.runtimeMembership;
    expect(surface.knowledgeId).toBe(solidCatalogKnowledge.knowledgeId);
    expect(surface.membershipId).toMatch(/^b3:[0-9a-f]+$/u);
    expect(surface.packageSpecifier).toBe(SOLID_CATALOG_SPECIFIER);
    expect(surface.componentNames).toEqual([...membership.components].sort());
    expect(surface.utilityNames).toEqual([...membership.utilities].sort());
    expect(surface.hasMember("Button")).toBe(true);
    expect(surface.hasMember("cn")).toBe(true);
    expect(surface.hasMember("Ghost")).toBe(false);
    for (const name of membership.components) {
      expect(surface.hasComponent(name), name).toBe(true);
      expect(surface.hasUtility(name), name).toBe(false);
    }
    for (const name of membership.utilities) {
      expect(surface.hasUtility(name), name).toBe(true);
      expect(surface.hasComponent(name), name).toBe(false);
    }
    expect(membership.utilities).toContain("cn");
    expect(surface.hasComponent("cn")).toBe(false);
  });

  test("Dialog family members are components and cn never is", () => {
    const surface = SolidCatalogSurface.open();
    for (const name of ["Button", "Dialog", "DialogTrigger", "DialogContent"]) {
      expect(surface.hasComponent(name), name).toBe(true);
    }
    expect(surface.hasUtility("cn")).toBe(true);
    expect(surface.hasComponent("cn")).toBe(false);
  });

  test("copied Sets ignore later mutation of the knowledge arrays", () => {
    const surface = SolidCatalogSurface.open();
    const membership = solidCatalogKnowledge.runtimeMembership;
    expect(() => {
      (membership.components as string[]).push("Hostile");
    }).toThrow();
    expect(surface.hasComponent("Hostile")).toBe(false);
    expect(surface.hasComponent("Button")).toBe(true);
  });

  test("accepted-source admission imports the confirming composites as catalog components", () => {
    const members = acceptedSourceAuthorImportableMembership().get(SOLID_CATALOG_SPECIFIER);
    for (const name of ["ConfirmedAction", "CreateRecordForm"]) {
      expect(SolidCatalogSurface.open().hasComponent(name), name).toBe(true);
      expect(members?.has(name), name).toBe(true);
    }
  });
});

describe("resolveComponentTag — member heads resolve through their root", () => {
  const membership = { packageSpecifier: "karst/catalog", componentNames: ["Motion"] } as const;
  const motion = { local: "Motion", imported: "Motion", specifier: "karst/catalog" } as const;
  const body = `export function keep() { return 1; }\n`;

  test.each(["local", "Local", "input"])(
    "a module value owns member heads even with root spelling %s",
    async (name) => {
      const project = await deriveProject([
        {
          path: MAIN,
          source: `const ${name} = { Nested: { Content: () => <span>content</span> } };
export function App() { return <${name}.Nested.Content />; }`,
        },
      ]);
      expect(resolveComponentTag(project, MAIN, `${name}.Nested.Content`, membership)).toEqual({
        kind: "lexical-component",
      });
      expect(unresolvedElementTagDiagnostic(project, membership)).toBeNull();
    },
  );

  test("a named project import owns its member head", async () => {
    const project = await deriveProject([
      {
        path: "app/parts.tsx",
        source: `export const parts = { Content: () => <span>content</span> };`,
      },
      {
        path: MAIN,
        source: `import { parts as local } from "./parts"; export function App() { return <local.Content />; }`,
      },
    ]);
    expect(resolveComponentTag(project, MAIN, "local.Content", membership)).toEqual({
      kind: "lexical-component",
    });
    expect(unresolvedElementTagDiagnostic(project, membership)).toBeNull();
  });

  test("type-only roots and unbound intrinsic spellings do not become member values", async () => {
    const project = await deriveProject([
      { path: MAIN, source: `type Local = { Content: string }; ${body}` },
    ]);
    for (const tag of ["Local.Content", "input.Content"]) {
      expect(resolveComponentTag(project, MAIN, tag, membership)).toEqual({
        kind: "unknown",
      });
    }
    expect(
      resolveComponentTag(project, MAIN, "input.Content", membership, undefined, undefined, true),
    ).toEqual({ kind: "lexical-component" });
  });

  test("an unresolved project import cannot borrow another module's same-named export", async () => {
    const project = await deriveColdSemanticProject(
      [
        { path: "app/right.tsx", source: `export const parts = { Content: () => <span /> };` },
        { path: "app/wrong.ts", source: `export const other = 1;` },
        {
          path: MAIN,
          source: `import { parts as Local } from "./wrong"; export function App() { return <Local.Content />; }`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, observeParseVisit: () => {} },
    );
    expect(resolveComponentTag(project, MAIN, "Local.Content", membership)).toEqual({
      kind: "unknown",
    });
    expect(unresolvedElementTagDiagnostic(project, membership)).toMatchObject({
      code: "KST_ELEMENT_BINDING_INVALID",
    });
  });

  test("a selected catalog component's member is admitted for the checker verdict", async () => {
    const project = withImport(await deriveProject([{ path: MAIN, source: body }]), motion);
    expect(resolveComponentTag(project, MAIN, "Motion", membership)).toEqual({
      kind: "catalog-membership",
    });
    expect(resolveComponentTag(project, MAIN, "Motion.div", membership)).toEqual({
      kind: "installed-component",
    });
    expect(
      resolveComponentTag(project, MAIN, "Motion.div", {
        ...membership,
        componentNames: [],
      }),
    ).toEqual({ kind: "unknown" });
  });

  test.each([
    ['import { Dialog } from "@kobalte/core/dialog";', "Dialog.Trigger"],
    ['import * as K from "@kobalte/core/button";', "K.Button"],
  ])(
    "an installed import's member is admitted for the checker verdict: %s",
    async (imports, tag) => {
      const project = await deriveProject([
        {
          path: MAIN,
          source: `${imports}\nexport function App() { return <${tag}>open</${tag}>; }\n`,
        },
      ]);
      expect(resolveComponentTag(project, MAIN, tag, membership)).toEqual({
        kind: "installed-component",
      });
    },
  );

  test("an unbound root stays unknown and a lexical root stays lexical", async () => {
    const project = await deriveProject([{ path: MAIN, source: body }]);
    expect(resolveComponentTag(project, MAIN, "Nope.div", membership)).toEqual({
      kind: "unknown",
    });
    expect(
      resolveComponentTag(project, MAIN, "Nope.div", membership, undefined, undefined, true),
    ).toEqual({ kind: "lexical-component" });
  });
});
