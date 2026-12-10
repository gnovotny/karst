import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { normalizeProjectModulesSync } from "@karst/nf-transform/project";
import {
  COLLECTION_AUTHORING_DECLARATION_PATH,
  createCollectionAuthoringCompilerHost,
} from "@karst/nf-transform/testing";
import { describe, expect, it } from "vitest";
import { encodeRetainedNfModule } from "@karst/nf-core/retained-module";
import {
  acceptedSchemaExportNamesV1,
  generateProjectCollectionTypings,
} from "../src/project-collection-typings";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const source = `
import { collection } from "karst/db";
const Users = collection("users", {
  name: { type: "text", required: true },
  tasks: { type: "join", collection: "work-items", on: "owner" },
}, { title: "name" });
export const Tasks = collection("work-items", {
  title: { type: "text", required: true },
  state: { type: "enum", values: ["open", "done"], default: "open", required: true },
  owner: { type: "relationship", collection: "users" },
});
`;
const serving = { topicNames: [] };
const normalized = (text: string) =>
  normalizeProjectModulesSync([{ path: "schema.ts", source: text }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
const generated = (projection: { readonly topicNames: readonly string[] } = serving) =>
  generateProjectCollectionTypings(normalized(source), projection);

describe("source-derived collection typings", () => {
  it("emits the whole typings file for two collections, a relationship, a title and blob storage", () => {
    expect(generated({ topicNames: ["storage"] }).declarations).toBe(
      [
        "/** Generated collection types — run the project types script after changing declarations. */",
        "// Projection: 04a6d0b87cdf06c0e88084632e708b11fcb9f01c7a734d3abe7b22fdb94dc728",
        "interface KarstCollectionRegistry {",
        '  readonly "users": { readonly "name": { readonly "required": true; readonly "type": "text"; readonly "unique": false; }; readonly "tasks": { readonly "collection": "work-items"; readonly "hasMany": true; readonly "on": "owner"; readonly "type": "join"; }; };',
        '  readonly "work-items": { readonly "owner": { readonly "collection": "users"; readonly "required": false; readonly "type": "relationship"; readonly "unique": false; }; readonly "state": { readonly "default": "open"; readonly "required": true; readonly "type": "enum"; readonly "unique": false; readonly "values": readonly ["open", "done"]; }; readonly "title": { readonly "required": true; readonly "type": "text"; readonly "unique": false; }; };',
        "}",
        "interface KarstCollectionTitles {",
        '  readonly "users": "name";',
        "}",
        "interface KarstCollectionCapabilities {",
        "  readonly blob: true;",
        "}",
        'declare module "karst/db/schema" {',
        '  const __collection0: import("karst/db").CollectionTable<"users">;',
        '  export { __collection0 as "users" };',
        '  const __collection1: import("karst/db").CollectionTable<"work-items">;',
        '  export { __collection1 as "work-items" };',
        "}",
        'declare module "karst" {',
        '  module "@solidjs/web/jsx-runtime" {',
        "    namespace JSX {",
        "      interface ElementAttributes<T> {",
        '        className?: import("@solidjs/web/jsx-runtime").JSX.ElementAttributes<T>["class"];',
        "      }",
        "    }",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("changes only the entry of the collection whose field changed", () => {
    const base = generated();
    const changed = generateProjectCollectionTypings(
      normalized(source.replace("owner: {", 'due: { type: "text" },\n  owner: {')),
      serving,
    );
    expect([...changed.entries.keys()]).toEqual(["users", "work-items"]);
    expect(changed.entries.get("users")).toEqual(base.entries.get("users"));
    expect(changed.entries.get("work-items")!.registry).not.toBe(
      base.entries.get("work-items")!.registry,
    );
    expect(changed.entries.get("work-items")!.registry).toContain('readonly "due":');
    expect(changed.remainderSha256).toBe(base.remainderSha256);
    for (const entry of base.entries.values()) expect(base.declarations).toContain(entry.registry);
    expect(base.declarations).toContain(base.entries.get("users")!.title);
  });

  it("lists relationship and join targets, and digests the blob capability in the remainder", () => {
    const withNotes = generateProjectCollectionTypings(
      normalized(
        `${source}
collection("notes", {
  reviewer: { type: "relationship", collection: "work-items" },
  author: { type: "relationship", collection: "users" },
  editor: { type: "relationship", collection: "users" },
  body: { type: "text" },
});
collection("tags", { label: { type: "text" } });
`,
      ),
      serving,
    );
    expect(
      Object.fromEntries([...withNotes.entries].map(([name, entry]) => [name, entry.targets])),
    ).toEqual({
      notes: ["users", "work-items"],
      tags: [],
      users: ["work-items"],
      "work-items": ["users"],
    });
    expect(withNotes.entries.get("users")).toEqual({
      registry: expect.stringMatching(/^ {2}readonly "users": /u),
      title: '  readonly "users": "name";',
      targets: ["work-items"],
    });
    expect(withNotes.entries.get("tags")).not.toHaveProperty("title");
    expect(Object.isFrozen(withNotes.entries.get("notes"))).toBe(true);
    expect(Object.isFrozen(withNotes.entries.get("notes")!.targets)).toBe(true);

    const withoutBlob = generated();
    const withBlob = generated({ topicNames: ["storage"] });
    expect(withBlob.entries).toEqual(withoutBlob.entries);
    expect(withBlob.remainderSha256).not.toBe(withoutBlob.remainderSha256);
    expect(withBlob.remainderSha256).toMatch(/^sha256:[0-9a-f]{64}$/u);
  });

  it("generates private and string-named exports without executing declarations or requiring a prior check", () => {
    const result = generated();
    expect(result.declarations).toContain('readonly "users":');
    expect(result.declarations).toContain('as "work-items"');
    expect(result.declarations).not.toContain("typeof Tasks");
    expect(result.declarations).not.toContain("readonly blob: true");
    expect(result.declarations).toContain(
      'interface KarstCollectionTitles {\n  readonly "users": "name";\n}',
    );
    const renamed = generateProjectCollectionTypings(
      normalizeProjectModulesSync(
        [
          {
            path: "schema.ts",
            source: source
              .replace("const Users", "const People")
              .replace("const Tasks", "const Work"),
          },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      ),
      serving,
    );
    expect(renamed.declarations).toBe(result.declarations);
  });

  it("feeds ordinary installed TypeScript resolution and precise selected/native results", () => {
    const directory = mkdtempSync(join(tmpdir(), "karst-collection-types-"));
    try {
      const env = join(directory, "karst-env.d.ts");
      const programFile = join(directory, "app.ts");
      writeFileSync(env, generated().declarations);
      writeFileSync(
        programFile,
        `
        import { find, create, collection } from "karst/db";
        import * as schema from "karst/db/schema";
        ${source.replace('import { collection } from "karst/db";', "")}
        async function check() {
          const rows = await find({ collection: "work-items", select: { title: true, owner: { select: { name: true } } } });
          const title: string | null = rows[0]!.title;
          const owner: { name: string | null } | null = rows[0]!.owner;
          // @ts-expect-error selected results exclude ID
          rows[0]!.id;
          // @ts-expect-error enum members come from the current source
          find({ collection: "work-items", where: { state: { equals: "unknown" } } });
          // @ts-expect-error unknown collection
          find({ collection: "missing" });
          create({ collection: "work-items", data: { title: "new", ownerId: null } });
          const labeled = await find({ collection: "work-items", labels: true });
          const ownerLabel: { label: string; collection: "users" } | undefined = labeled[0]!._labels.ownerId;
          const ownLabel: string = labeled[0]!._label;
          // @ts-expect-error rows read without labels carry no _labels
          rows[0]!._labels;
          type Native = typeof schema["work-items"]["$inferSelect"];
          const nullable: Native["title"] = null;
          return { title, owner, nullable, ownerLabel, ownLabel };
        }
      `,
      );
      const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: [],
        paths: { "karst/db": [COLLECTION_AUTHORING_DECLARATION_PATH] },
      };
      const program = ts.createProgram(
        [env, programFile],
        options,
        createCollectionAuthoringCompilerHost(options),
      );
      expect(
        ts
          .getPreEmitDiagnostics(program)
          .map((item) => ts.flattenDiagnosticMessageText(item.messageText, "\n")),
      ).toEqual([]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 15_000);

  it("refuses a broken same-edit relationship before producing replacement types", () => {
    expect(() =>
      generateProjectCollectionTypings(
        normalizeProjectModulesSync(
          [
            {
              path: "schema.ts",
              source: source.replace('collection: "users"', 'collection: "missing"'),
            },
          ],
          { catalogRecords: NO_CATALOG_RECORDS_V1 },
        ),
        serving,
      ),
    ).toThrowError(expect.objectContaining({ code: "KST_COLLECTION_DECLARATIONS_INVALID" }));
  });

  it("refuses an invalid access path before producing replacement types, and types an owner field as optional", () => {
    const declared = (path: string) =>
      normalizeProjectModulesSync(
        [
          {
            path: "schema.ts",
            source: `import { collection } from "karst/db";
collection("team", { user: { type: "text" } });
collection("invoice", { ownerId: { type: "text" }, team: { type: "relationship", collection: "team" } }, {
  access: { ownerField: "ownerId", write: "owner", read: { path: ${JSON.stringify(path)}, contains: "$userId" } },
});`,
          },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      );
    expect(() => generateProjectCollectionTypings(declared("team.missing"), serving)).toThrowError(
      expect.objectContaining({
        code: "KST_COLLECTION_ACCESS_INVALID",
        repair: {
          id: "fix-collection-access",
          params: { reason: "unknown-path", collection: "invoice", path: "read.path" },
        },
      }),
    );
    // Admission refuses a required owner field, so its descriptor never says `required`.
    expect(generateProjectCollectionTypings(declared("team.user"), serving).declarations).toContain(
      '"ownerId": { readonly "required": false; readonly "type": "text"; readonly "unique": false; }',
    );
  });

  it("types both exact discarded tracker operation candidates with complete relation shorthand", () => {
    const fixture = (name: string) =>
      readFileSync(
        new URL(`./fixtures/relation-selection-shorthand/${name}.tsx.txt`, import.meta.url),
        "utf8",
      );
    const schemaSource = fixture("schema");
    const declarations = generateProjectCollectionTypings(
      normalizeProjectModulesSync([{ path: "schema.tsx", source: schemaSource }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      }),
      serving,
    ).declarations;
    const directory = mkdtempSync(join(tmpdir(), "karst-relation-shorthand-types-"));
    try {
      const env = join(directory, "karst-env.d.ts");
      const programFile = join(directory, "operations.ts");
      const proof = join(directory, "proof.ts");
      writeFileSync(env, declarations);
      for (const variant of ["operations", "operations-retry"]) {
        writeFileSync(programFile, fixture(variant));
        writeFileSync(
          proof,
          `
          import { listData } from "./operations";
          type Row = Awaited<ReturnType<typeof listData>>["tasks"][number];
          declare const row: Row;
          const id: string = row.id;
          const title: string | null = row.title;
          const done: boolean | null = row.done;
          const project: { id: string; name: string | null } | null = row.project;
          ${variant === "operations" ? "// @ts-expect-error the exact first candidate does not select projectId" : "const projectId: string ="}
          row.projectId;
        `,
        );
        const options: ts.CompilerOptions = {
          target: ts.ScriptTarget.ESNext,
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          types: [],
          paths: { "karst/db": [COLLECTION_AUTHORING_DECLARATION_PATH] },
        };
        const program = ts.createProgram(
          [env, programFile, proof],
          options,
          createCollectionAuthoringCompilerHost(options),
        );
        expect(
          ts
            .getPreEmitDiagnostics(program)
            .map((item) => ts.flattenDiagnosticMessageText(item.messageText, "\n")),
          variant,
        ).toEqual([]);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it("reads the same schema export names from a revision's retained normal form", () => {
    const project = normalizeProjectModulesSync(
      [
        { path: "schema.ts", source },
        { path: "App.tsx", source: "export default function App() { return <main />; }\n" },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const retained = {
      material: project.files.map((file) => ({
        kind: "module" as const,
        id: file.nf.id as `b3:${string}`,
        bytes: encodeRetainedNfModule(file.nf),
      })),
      nodes: project.files.map((file) => ({
        kind: "leaf",
        value: { kind: "module", path: file.path, nfId: file.nf.id, exports: [] },
      })),
    } as unknown as Parameters<typeof acceptedSchemaExportNamesV1>[0];
    const names = acceptedSchemaExportNamesV1(retained);
    expect(names).toEqual(
      generateProjectCollectionTypings(
        project,
        serving,
      ).projection.collectionFacts.nativeExports.map((row) => row.name),
    );
    expect(names).toEqual(["users", "work-items"]);
    expect(() => acceptedSchemaExportNamesV1({ ...retained, material: [] })).toThrow(/omits/u);
  });
});
