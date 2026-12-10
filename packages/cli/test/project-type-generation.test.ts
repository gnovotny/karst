import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { generateProjectTypes } from "@karst/project-service/project-type-generation";
import {
  catalogRecordDigestV1,
  instanceMarkerBodyV1,
  joinCatalogRecordsFileV1,
  type CatalogRecordV1,
} from "@karst/nf-core";
import { runTypesCli } from "../src/project/types-command.js";

describe("stopped-project type generation", () => {
  it.each(["action", "query"] as const)(
    "classifies resolved Router %s declarations without execution or runtime state",
    async (kind) => {
      const root = await mkdtemp(join(tmpdir(), `karst-stopped-types-${kind}-`));
      try {
        await mkdir(join(root, "src"));
        await writeFile(
          join(root, "karst.config.json"),
          JSON.stringify({
            data: { database: { kind: "pglite" } },
            agent: { protocols: ["patch", "source-edit"] },
            authoring: { nativeFilesystem: true },
          }),
        );
        const sources = {
          "schema.tsx": `import { collection } from "karst/db";
          export const Stock = collection("map_stock", { sku: { type: "text", required: true } });`,
          "operations.tsx": `import { create, find } from "karst/db";
          export async function operation() { "use server";
            ${kind === "action" ? 'return create({collection:"map_stock",data:{sku:"Alpha"}});' : 'return find({collection:"map_stock"});'}
          }`,
          "app.tsx": `import { ${kind} as native } from "@solidjs/router";
          import { operation } from "./operations";
          const data = native(operation${kind === "query" ? ', "stock"' : ""});
          export function App() { return <main>Stock</main>; }`,
        };
        for (const [path, source] of Object.entries(sources))
          await writeFile(join(root, "src", path), source);
        const output = await generateProjectTypes(root);
        expect(await readFile(output, "utf8")).toContain('readonly "map_stock":');
        for (const [path, source] of Object.entries(sources))
          expect(await readFile(join(root, "src", path), "utf8")).toBe(source);
        await expect(access(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it("regenerates from current source without creating runtime state and refuses broken schemas", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-stopped-types-"));
    try {
      await mkdir(join(root, "src"));
      await writeFile(
        join(root, "karst.config.json"),
        JSON.stringify({
          data: { database: { kind: "pglite" } },
          agent: { protocols: ["patch", "source-edit"] },
          authoring: { nativeFilesystem: true },
        }),
      );
      await writeFile(
        join(root, "src", "app.tsx"),
        `import "./App.css";
        import type { ProgramHandle } from "karst/programs";
        export type AppMountHandle = ProgramHandle;
        export default function App() { return <div>Tasks</div>; }`,
      );
      await writeFile(join(root, "src", "App.css"), "body { margin: 0; }");
      const schemaPath = join(root, "src", "schema.ts");
      const source = `import { collection } from "karst/db"; export const Tasks = collection("tasks", {
        title: { type: "text", required: true }, state: { type: "enum", values: ["open", "done"] },
      });`;
      await writeFile(schemaPath, source);
      const output = await generateProjectTypes(root);
      expect(output).toBe(join(root, "karst-env.d.ts"));
      const first = await readFile(output, "utf8");
      expect(first).toContain('readonly "tasks":');
      expect(first).toContain('readonly ["open", "done"]');
      await expect(access(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
      await rm(output);
      await writeFile(schemaPath, source.replace('["open", "done"]', '["open", "done", "paused"]'));
      await generateProjectTypes(root);
      const next = await readFile(output, "utf8");
      expect(next).toContain('readonly ["open", "done", "paused"]');
      await writeFile(
        schemaPath,
        source.replace(
          'type: "text", required: true',
          'type: "relationship", collection: "missing"',
        ),
      );
      await expect(generateProjectTypes(root)).rejects.toMatchObject({
        code: "KST_COLLECTION_DECLARATIONS_INVALID",
      });
      expect(await readFile(output, "utf8")).toBe(next);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("matches the project's configured auto-repair setting", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-stopped-types-autorepair-"));
    try {
      await mkdir(join(root, "src"));
      // Missing the `createSignal` import: the auto-repair roster would supply it.
      await writeFile(
        join(root, "src", "app.tsx"),
        "export function App() { const [count] = createSignal(0); return <div>{count()}</div>; }",
      );
      const configPath = join(root, "karst.config.json");
      const baseConfig = {
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch", "source-edit"] },
        authoring: { nativeFilesystem: true },
      };
      // Default (auto-repair off): refuses, naming the exact provider — same as ordinary
      // preparation with the project's default settings.
      await writeFile(configPath, JSON.stringify(baseConfig));
      await expect(generateProjectTypes(root)).rejects.toMatchObject({
        code: "KST_UNRESOLVED_IMPORT",
      });
      // `authoring.autoRepair: true`: ordinary preparation would repair this source, so type
      // generation must not refuse it either.
      await writeFile(
        configPath,
        JSON.stringify({ ...baseConfig, authoring: { nativeFilesystem: true, autoRepair: true } }),
      );
      const output = await generateProjectTypes(root);
      expect(output).toBe(join(root, "karst-env.d.ts"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("resolves an ejected tree's markers against its records file", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-stopped-types-records-"));
    try {
      await mkdir(join(root, "src"));
      await writeFile(
        join(root, "karst.config.json"),
        JSON.stringify({
          data: { database: { kind: "pglite" } },
          agent: { protocols: ["patch", "source-edit"] },
          authoring: { nativeFilesystem: true },
        }),
      );
      const record = {
        id: "i:tasks",
        item: "library:RecordList",
        version: `v:${"a".repeat(32)}`,
        seal: `b3:${"b".repeat(32)}`,
        fills: {},
      } as CatalogRecordV1;
      await writeFile(
        join(root, "src", "app.tsx"),
        `import { collection } from "karst/db";
export const Tasks = collection("tasks", { title: { type: "text", required: true } });
/** ${instanceMarkerBodyV1(record.id, catalogRecordDigestV1(record))} */
export default function App() { return <div>Tasks</div>; }
`,
      );
      // An ejected tree carries the records its source names; with no history, types reads them.
      await writeFile(join(root, "karst.records.json"), joinCatalogRecordsFileV1([record]));
      expect(await readFile(await generateProjectTypes(root), "utf8")).toContain(
        'readonly "tasks":',
      );

      await writeFile(join(root, "karst.records.json"), "{}\n");
      await expect(generateProjectTypes(root)).rejects.toMatchObject({
        code: "KST_TEMPLATE_INSTANCE_MARKER_INVALID",
        message: expect.stringContaining("karst.records.json is malformed"),
      });
      await rm(join(root, "karst.records.json"));
      // Without the file every marker refuses `unknown-record`.
      await expect(generateProjectTypes(root)).rejects.toThrow(
        /^KST_TEMPLATE_INSTANCE_MARKER_INVALID: no stored record has digest/u,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses a history-sourced project with KST_SOURCE_FOLDER_REQUIRED and prints the coded diagnostic", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-stopped-types-history-"));
    try {
      await writeFile(
        join(root, "karst.config.json"),
        JSON.stringify({
          data: { database: { kind: "pglite" } },
          agent: { protocols: ["patch", "source-edit"] },
          authoring: { nativeFilesystem: false },
        }),
      );
      await expect(generateProjectTypes(root)).rejects.toMatchObject({
        code: "KST_SOURCE_FOLDER_REQUIRED",
        repair: {
          id: "eject-project-sources",
          params: { command: "karst eject", reason: "folder-required" },
        },
      });
      await expect(access(join(root, "karst-env.d.ts"))).rejects.toMatchObject({
        code: "ENOENT",
      });

      const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(await runTypesCli([])).toBe(1);
        const printed = errors.mock.calls.map((call) => String(call[0])).join("\n");
        expect(printed).toContain("KST_SOURCE_FOLDER_REQUIRED");
        expect(printed).toContain("repair=eject-project-sources");
      } finally {
        cwd.mockRestore();
        errors.mockRestore();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
