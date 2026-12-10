/**
 * Generated collection types, with Karst stopped, type the project's own code: a TypeScript 7
 * compiler (the repository's tsrs; an export declares `typescript@7`) checks a consumer
 * against the generated declarations (the Solid and Tailwind Vite plugins get declaration stubs), and stock
 * editor services complete and resolve through them. Generation runs through the same function
 * `karst types` calls. The created build script's order (`karst types && vite build`) is pinned
 * by collection-type-scripts.test.ts; regeneration and broken-schema refusal without runtime state
 * by project-type-generation.test.ts.
 */
import { execFile as execFileCallback } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import ts from "@typescript/typescript6";
import { generateProjectTypes } from "@karst/project-service/project-type-generation";
import { afterEach, describe, expect, it } from "vitest";

import { installTestReleasePackages } from "../../project-service/test/project-dependencies-fixture";
import { TSRS_EXECUTABLE } from "../../ts-checker/test/installed-checker-fixture";
import { embeddedTemplate, materializeTemplate } from "../src/create.js";
import { cleanupProductVertical, roots } from "./helpers/product-vertical.js";

const execFile = promisify(execFileCallback);
const VITE_ROOT = dirname(
  createRequire(new URL("../../karst/package.json", import.meta.url)).resolve("vite/package.json"),
);
const ROUTER_ROOT = dirname(
  dirname(
    createRequire(new URL("../../karst/package.json", import.meta.url)).resolve("@solidjs/router"),
  ),
);
/**
 * The pinned `filesystem-routing` a file-pages starter's `vite.config.ts` and `tsconfig.json` name;
 * the workspace installs it for `@karst/nf-transform`.
 */
const FILESYSTEM_ROUTING_ROOT = dirname(
  dirname(
    createRequire(new URL("../../nf-transform/package.json", import.meta.url)).resolve(
      "filesystem-routing",
    ),
  ),
);
/** The repository's TypeScript 7 (tsrs); a created project declares no TypeScript. */
const TSC = TSRS_EXECUTABLE;

afterEach(cleanupProductVertical, 120_000);

/** A created pnpm project with the test catalog authority and Vite type inputs installed. */
async function checkoutProject(): Promise<string> {
  const parent = await mkdtemp(join(tmpdir(), "karst-collection-types-"));
  roots.push(parent);
  const projectPath = join(parent, "types-app");
  await materializeTemplate(
    projectPath,
    embeddedTemplate(
      "types-app",
      `0.0.0-dev.g${"0".repeat(40)}`,
      "pnpm",
      "11.1.1",
      undefined,
      [],
      true,
      "empty",
    ),
  );
  // The consumer below proves native typing, which only a Postgres project admits.
  const configurationPath = join(projectPath, "karst.config.json");
  await writeFile(
    configurationPath,
    (await readFile(configurationPath, "utf8")).replace('"kind": "sqlite"', '"kind": "pglite"'),
  );
  await installTestReleasePackages(projectPath);
  await mkdir(join(projectPath, "node_modules"), { recursive: true });
  await symlink(VITE_ROOT, join(projectPath, "node_modules/vite"), "dir");
  // The file-pages starter's router: the real `@solidjs/router`, and the children attribute in the
  // test JSX declaration, so `<Router>{(props) => props.children}</Router>` types its render prop.
  await symlink(ROUTER_ROOT, join(projectPath, "node_modules/@solidjs/router"), "dir");
  const jsxRuntime = join(projectPath, "node_modules/@solidjs/web/jsx-runtime.d.ts");
  await writeFile(
    jsxRuntime,
    (await readFile(jsxRuntime, "utf8")).replace(
      "export namespace JSX {",
      "export namespace JSX {\n  interface ElementChildrenAttribute { children: {}; }",
    ),
  );
  await symlink(
    FILESYSTEM_ROUTING_ROOT,
    join(projectPath, "node_modules/filesystem-routing"),
    "dir",
  );
  // The starter's entry renders `<Title>`, `<Link>`, a `<Show>`-guarded `<Meta>` and an `<Errored>`
  // around each page: the test Solid declaration gains `Show` and `Errored`, and `@solidjs/meta` a
  // declaration of the three components.
  const solidTypes = join(projectPath, "node_modules/solid-js/types/index.d.ts");
  await writeFile(
    solidTypes,
    [
      await readFile(solidTypes, "utf8"),
      "export declare function Show<T>(props: { when: T; children: Element }): Element;",
      "export declare function Errored(props: { fallback: Element | ((error: () => unknown, reset: () => void) => Element); children: Element }): Element;",
      "",
    ].join("\n"),
  );
  const metaRoot = join(projectPath, "node_modules/@solidjs/meta");
  await mkdir(metaRoot, { recursive: true });
  await writeFile(
    join(metaRoot, "package.json"),
    JSON.stringify({ name: "@solidjs/meta", version: "0.0.0-test", types: "index.d.ts" }),
  );
  await writeFile(
    join(metaRoot, "index.d.ts"),
    [
      'import type { Element } from "solid-js";',
      "export declare function Title(props: { children?: Element }): Element;",
      "export declare function Meta(props: { name?: string; content?: string }): Element;",
      "export declare function Link(props: { rel?: string; type?: string; href?: string }): Element;",
      "",
    ].join("\n"),
  );
  // Declarations for the two Vite plugins the created vite.config.ts imports; tsc checks that file.
  for (const [name, declaration] of [
    [
      "@solidjs/vite-plugin",
      "export default function solid(options?: Record<string, unknown>): Plugin;",
    ],
    ["@tailwindcss/vite", "export default function tailwindcss(): Plugin[];"],
  ] as const) {
    const root = join(projectPath, "node_modules", name);
    await mkdir(root, { recursive: true });
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ name, version: "0.0.0-test", types: "index.d.ts" }),
    );
    await writeFile(
      join(root, "index.d.ts"),
      `import type { Plugin } from "vite";\n${declaration}\n`,
    );
  }
  return projectPath;
}

describe("collection types with Karst stopped", () => {
  it(
    "types consumer code and editor services from generated declarations, and rejects invalid schema and API use",
    {
      timeout: 900_000,
    },
    async () => {
      const projectPath = await checkoutProject();
      const schemaPath = join(projectPath, "src/schema.ts");
      const consumerPath = join(projectPath, "src/collection-consumer.ts");
      const declarationPath = join(projectPath, "karst-env.d.ts");
      const schema = `import { collection } from "karst/db";
const Users = collection("users", { name: { type: "text", required: true },
  tasks: { type: "join", collection: "tasks", on: "owner" } });
const Tasks = collection("tasks", { title: { type: "text", required: true },
  status: { type: "enum", values: ["open", "done"], default: "open" },
  owner: { type: "relationship", collection: "users" } });
`;
      const consumer = `import { create, find, drizzle } from "karst/db";
import { tasks } from "karst/db/schema";
import { count } from "drizzle-orm";
export async function typedRows() {
  "use server";
  const rows = await find({ collection: "users", select: { name: true,
    tasks: { select: { title: true, status: true }, limit: 2 } } });
  const name: string | null | undefined = rows[0]?.name;
  const status: "open" | "done" | null | undefined = rows[0]?.tasks[0]?.status;
  const totals = await drizzle.select({ ownerId: tasks.ownerId, total: count() })
    .from(tasks).groupBy(tasks.ownerId);
  // @ts-expect-error unknown collection
  await find({ collection: "typo" });
  // @ts-expect-error unknown column
  await find({ collection: "tasks", where: { typo: { equals: "x" } } });
  // @ts-expect-error invalid enum value
  await create({ collection: "tasks", data: { title: "X", status: "paused" } });
  // @ts-expect-error unselected field
  rows[0]?.id;
  return { name, status, totals };
}
`;
      await writeFile(schemaPath, schema);
      await writeFile(consumerPath, consumer);
      // A TypeScript 7 compiler over the project, run directly after generation.
      const typecheck = () =>
        execFile(TSC, ["-p", "tsconfig.json"], {
          cwd: projectPath,
          timeout: 180_000,
          maxBuffer: 8 * 1024 * 1024,
        });
      expect(await generateProjectTypes(projectPath)).toBe(declarationPath);
      const first = await readFile(declarationPath, "utf8");
      expect(first).toContain('readonly "tasks":');
      expect(first).toContain('readonly "users":');
      // Stock editor services read the generated file and installed package declarations.
      // The incomplete probe exists only in the editor buffer, as it would while typing.
      const configFile = ts.readConfigFile(join(projectPath, "tsconfig.json"), ts.sys.readFile);
      expect(configFile.error).toBeUndefined();
      const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, projectPath);
      const probePath = join(projectPath, "src/editor-probe.ts");
      let buffer = "";
      let edit = 0;
      const service = ts.createLanguageService({
        getCompilationSettings: () => config.options,
        getScriptFileNames: () => [...config.fileNames, probePath],
        getScriptVersion: (file) => (file === probePath ? String(edit) : "0"),
        getScriptSnapshot: (file) => {
          const source = file === probePath ? buffer : ts.sys.readFile(file);
          return source === undefined ? undefined : ts.ScriptSnapshot.fromString(source);
        },
        getCurrentDirectory: () => projectPath,
        getDefaultLibFileName: ts.getDefaultLibFilePath,
        fileExists: (file) => file === probePath || ts.sys.fileExists(file),
        readFile: (file) => (file === probePath ? buffer : ts.sys.readFile(file)),
        readDirectory: ts.sys.readDirectory,
        directoryExists: ts.sys.directoryExists,
        realpath: ts.sys.realpath,
      });
      const probe = (source: string): number => {
        const position = source.indexOf("/*cursor*/");
        if (position < 0) throw new Error("editor probe has no cursor");
        buffer = source.replace("/*cursor*/", "");
        edit += 1;
        return position;
      };
      try {
        const fields = probe(
          'import { find } from "karst/db"; find({ collection: "tasks", where: { /*cursor*/ } });',
        );
        expect(
          service
            .getCompletionsAtPosition(probePath, fields, {})
            ?.entries.map((entry) => entry.name),
        ).toEqual(expect.arrayContaining(["title", "status", "ownerId", "owner"]));
        const selected = probe(
          'import { find } from "karst/db"; async function run() { const rows = await find({ collection: "users", select: { name: true } }); rows[0]!./*cursor*/ }',
        );
        const selectedNames = service
          .getCompletionsAtPosition(probePath, selected, {})
          ?.entries.map((entry) => entry.name);
        expect(selectedNames).toContain("name");
        expect(selectedNames).not.toContain("id");
        const table = probe('import { tasks } from "karst/db/schema"; ta/*cursor*/sks;');
        const definitions = service.getDefinitionAtPosition(probePath, table) ?? [];
        expect(definitions.some((definition) => definition.fileName === declarationPath)).toBe(
          true,
        );
        const operation = probe(
          'import { find } from "karst/db"; fi/*cursor*/nd({ collection: "tasks" });',
        );
        const operationDefinitions = service.getDefinitionAtPosition(probePath, operation) ?? [];
        expect(
          operationDefinitions.some(
            (definition) =>
              definition.fileName.includes("node_modules/") &&
              definition.fileName.startsWith(projectPath),
          ),
        ).toBe(true);
      } finally {
        service.dispose();
      }
      // Generation and editor services write no runtime state: `.karst` holds only create's starter record.
      expect(await readdir(join(projectPath, ".karst"))).toEqual(["starter.json"]);
      await typecheck();

      await writeFile(consumerPath, consumer.replaceAll("@ts-expect-error", "negative-control"));
      await expect(typecheck()).rejects.toMatchObject({ code: expect.any(Number) });
      await writeFile(
        consumerPath,
        consumer
          .replace('"open" | "done" | null', '"open" | "done" | "paused" | null')
          .replace("  // @ts-expect-error invalid enum value\n", ""),
      );
      await writeFile(schemaPath, schema.replace('["open", "done"]', '["open", "done", "paused"]'));
      await generateProjectTypes(projectPath);
      expect(await readFile(declarationPath, "utf8")).toContain(
        'readonly ["open", "done", "paused"]',
      );
      await typecheck();

      await writeFile(schemaPath, schema.replace('collection: "users"', 'collection: "missing"'));
      await expect(generateProjectTypes(projectPath)).rejects.toMatchObject({
        code: "KST_COLLECTION_DECLARATIONS_INVALID",
      });
      expect(await readdir(join(projectPath, ".karst"))).toEqual(["starter.json"]);
    },
  );
});
