/**
 * Conformance family: files-identity (multi-file substrate).
 * `deriveProject` + authored inventory.
 */
import { describe, expect, it } from "vitest";

import {
  buildProjectExpansionContext,
  deriveProject,
  type DerivedProject,
} from "../src/project-derive";
import { walkAuthoredProject } from "../src/authored-project-inventory";

const declarationsOf = (project: DerivedProject) =>
  new Map(
    walkAuthoredProject(project).declarationRows.map(({ declaration, node }) => [
      declaration.runtimeIdentity,
      node.id,
    ]),
  );

/** A single-file source with no export. */
const singleFileSource = `
function greet(name: string) {
  return name;
}
const root = <div className="p-4"><button id="go" label="Go" onTap={greet} /></div>;
`;

const THREE_FILE_SOURCES = [
  {
    path: "app/main.tsx",
    source: `import { entry } from "./routes";\nexport function boot() { return entry(); }\n`,
  },
  {
    path: "app/entities.tsx",
    source:
      `import { collection } from "karst/db";\nexport const Company = collection("company", { name: { type: "text" } });\n` +
      `function helper() { return "entities"; }\n` +
      `export function entityLabel() { return helper(); }\n`,
  },
  {
    path: "app/routes.tsx",
    source:
      `import { Company, entityLabel } from "./entities";\n` +
      `function helper() { return "routes"; }\n` +
      `export function entry() { return entityLabel() + String(Company); }\n`,
  },
] as const;

describe("files-identity", () => {
  describe("project identity and authored ownership", () => {
    it("a one-file project has a project identity distinct from its module", async () => {
      const project = await deriveProject([{ path: "app/main.tsx", source: singleFileSource }]);

      expect(project.files).toHaveLength(1);
      expect(project.files[0]!.path).toBe("app/main.tsx");
      expect(project.id).toMatch(/^prj_/);
      expect(project.id).not.toBe(project.files[0]!.module.nf.id);
    });

    it("exposes imported entities with owningPath and multi-file occupiedNames", async () => {
      const project = await deriveProject([...THREE_FILE_SOURCES]);
      const ctx = buildProjectExpansionContext(project);

      // The authoring context is module-only; head.projectId is the
      // compatibility-named styled project coordinate and must not be compared here.
      expect(ctx.projectId).toBe(project.id);

      const routesEntities = ctx.entitiesBySourcePath.get("app/routes.tsx");
      expect(routesEntities).toBeDefined();
      const company = routesEntities!.get("Company");
      expect(company).toBeDefined();
      expect(company!.owningPath).toBe("app/entities.tsx");
      expect(company!.statement).toMatchObject({
        stmt: "entity",
        name: "company",
        fields: { name: { type: { kind: "string" } } },
      });

      // Owner file sees its own entity; main has no entity decl and no import of Company.
      expect(ctx.entitiesBySourcePath.get("app/entities.tsx")?.get("Company")?.owningPath).toBe(
        "app/entities.tsx",
      );

      // Same-named private helpers in two files — both paths survive, sorted.
      expect(ctx.occupiedNames.get("helper")).toEqual(["app/entities.tsx", "app/routes.tsx"]);
      // Declarations from all three files appear.
      expect(ctx.occupiedNames.get("boot")).toEqual(["app/main.tsx"]);
      expect(ctx.occupiedNames.get("Company")).toEqual(["app/entities.tsx"]);
      expect(ctx.occupiedNames.get("entry")).toEqual(["app/routes.tsx"]);
      expect(ctx.occupiedNames.get("entityLabel")).toEqual(["app/entities.tsx"]);
    });

    it("private same-name across two files yields two distinct qualified keys", async () => {
      const project = await deriveProject([
        {
          path: "app/util.tsx",
          source: `
function formatTitle(title: string) {
  return title.toUpperCase();
}
export function utilLabel(title: string) {
  return formatTitle(title);
}
`,
        },
        {
          path: "app/tasks.tsx",
          source: `
function formatTitle(title: string) {
  return title.trim();
}
export function listTasks() {
  return null;
}
`,
        },
      ]);

      const declarations = declarationsOf(project);
      expect(declarations.get("app/util.tsx#formatTitle")).toBeDefined();
      expect(declarations.get("app/tasks.tsx#formatTitle")).toBeDefined();
      expect(declarations.get("app/util.tsx#formatTitle")).not.toBe(
        declarations.get("app/tasks.tsx#formatTitle"),
      );

      // occupiedNames keeps both owning paths for the private twin.
      const ctx = buildProjectExpansionContext(project);
      expect(ctx.projectId).toBe(project.id);
      expect(ctx.occupiedNames.get("formatTitle")).toEqual(["app/tasks.tsx", "app/util.tsx"]);
    });

    it("exported and private declarations both carry file-qualified identities", async () => {
      const project = await deriveProject([
        {
          path: "app/util.tsx",
          source: `
export function utilLabel(title: string) {
  return title;
}
`,
        },
        {
          path: "app/main.tsx",
          source: `
import { utilLabel } from "./util";
function localHelper() {
  return utilLabel("x");
}
export function entry() {
  return localHelper();
}
`,
        },
      ]);

      expect([...declarationsOf(project).keys()].sort()).toEqual([
        "app/main.tsx#entry",
        "app/main.tsx#localHelper",
        "app/util.tsx#utilLabel",
      ]);
    });

    it("repeated nested ids under two private roots do not collide", async () => {
      const project = await deriveProject([
        {
          path: "app/a.tsx",
          source: `
function Card() { return <div className="p-4"><button id="x" label="A" /></div>; }
export function entryA() {
  return null;
}
`,
        },
        {
          path: "app/b.tsx",
          source: `
function Card() { return <div className="p-4"><button id="x" label="B" /></div>; }
export function entryB() {
  return null;
}
`,
        },
      ]);

      const a = project.files.find((file) => file.path === "app/a.tsx")!.module;
      const b = project.files.find((file) => file.path === "app/b.tsx")!.module;
      expect(a.nf.id).not.toBe(b.nf.id);
      expect([...declarationsOf(project).keys()]).toEqual(
        expect.arrayContaining(["app/a.tsx#Card", "app/b.tsx#Card"]),
      );
    });

    it("private and exported components and entities retain ownership", async () => {
      const project = await deriveProject([
        {
          path: "app/widgets.tsx",
          source: `
import { collection } from "karst/db";
function PrivatePanel() { return <div className="p-4"><button id="chip" label="p" /></div>; }
const LocalEntity = collection("local", { name: { type: "text" } });
export function PublicPanel() { return <div className="p-2"><button id="badge" label="e" /></div>; }
export const SharedEntity = collection("shared", { title: { type: "text" } });
export function widgetsEntry() {
  return null;
}
`,
        },
        {
          path: "app/main.tsx",
          source: `
import { PublicPanel, SharedEntity, widgetsEntry } from "./widgets";
export function main() {
  return widgetsEntry();
}
`,
        },
      ]);

      expect([...declarationsOf(project).keys()]).toEqual(
        expect.arrayContaining([
          "app/widgets.tsx#PrivatePanel",
          "app/widgets.tsx#PublicPanel",
          "app/widgets.tsx#LocalEntity",
          "app/widgets.tsx#SharedEntity",
        ]),
      );
      const module = project.files.find((file) => file.path === "app/widgets.tsx")!.module;
      expect([...module.entityNodes.keys()].sort()).toEqual(["LocalEntity", "SharedEntity"]);
    });
  });

  describe("file moves", () => {
    it("an export move changes its authored identity while retaining its content hash", async () => {
      const beforeSources = [
        {
          path: "app/main.tsx",
          source: `export function entry() { return null; }\n`,
        },
        {
          path: "app/tasks.tsx",
          source:
            `export function listTasks() { return "tasks"; }\n` +
            `function formatTitle(title: string) { return title.trim(); }\n`,
        },
      ];
      const before = await deriveProject(beforeSources);
      // listTasks does not reference formatTitle — closure-free export move.
      const afterSources = [
        {
          path: "app/main.tsx",
          source:
            `export function entry() { return null; }\n` +
            `export function listTasks() { return "tasks"; }\n`,
        },
        {
          path: "app/tasks.tsx",
          source: `function formatTitle(title: string) { return title.trim(); }\nexport function keep() { return formatTitle("x"); }\n`,
        },
      ];
      // tasks.tsx must keep ≥1 decl (file existence is derived); formatTitle stays private.
      const after = await deriveProject(afterSources);

      expect(after.id).not.toBe(before.id);
      const declarationsBefore = declarationsOf(before);
      const declarationsAfter = declarationsOf(after);
      expect(declarationsBefore.get("app/tasks.tsx#listTasks")).toBeDefined();
      expect(declarationsAfter.has("app/tasks.tsx#listTasks")).toBe(false);
      expect(declarationsAfter.get("app/main.tsx#listTasks")).toBe(
        declarationsBefore.get("app/tasks.tsx#listTasks"),
      );
    });
  });
});
