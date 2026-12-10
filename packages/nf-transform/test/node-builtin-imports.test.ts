import { describe, expect, test } from "vitest";
import { builtinModules } from "node:module";
import {
  NODE_BUILTIN_MODULE_NAMES,
  normalizeProjectModules,
  type NormalizeProjectOptions,
} from "../src/project";
import { NormalizeError } from "../src/proto";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

describe("authored Node builtin import policy", () => {
  const admits: NormalizeProjectOptions = {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    admitsServerTierSpecifier: () => true,
    admitsVehicleSpecifier: () => true,
  };
  const serverFile = (body: string): string =>
    ["export function saveTask(id: string) {", '  "use server";', `  ${body}`, "}", ""].join("\n");
  const serverImport =
    'import { randomUUID } from "node:crypto";\n' + serverFile("return randomUUID() + id;");
  const clientImport =
    'import { join } from "node:path";\nexport function label(a: string) { return join(a, "x"); }\n';
  const dynamicImport = serverFile('return import("node:fs").then(() => id);');
  const bareServerImport =
    'import { readFileSync } from "fs";\n' + serverFile("return readFileSync(id);");
  const bareDynamicImport = serverFile('return import("path").then(() => id);');

  test.each([
    ["static server-tier import", serverImport, "app/server.tsx", "node:crypto"],
    ["static client import", clientImport, "app/label.tsx", "node:path"],
    ["literal dynamic import", dynamicImport, "app/server.tsx", "node:fs"],
    ["bare server-tier builtin", bareServerImport, "app/server.tsx", "fs"],
    ["bare literal dynamic builtin", bareDynamicImport, "app/server.tsx", "path"],
  ] as const)(
    "refuses a %s with KST_NODE_BUILTIN_IMPORT and typed repair",
    async (_label, source, path, specifier) => {
      let caught: unknown;
      try {
        await normalizeProjectModules([{ path, source }], {
          ...admits,
          nodeBuiltinImports: "refused",
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(NormalizeError);
      const error = caught as NormalizeError;
      expect(error.code).toBe("KST_NODE_BUILTIN_IMPORT");
      expect(error.fault).toBe("user");
      expect(error.repair.id).toBe("replace-node-builtin-import");
      expect(error.repair.params).toMatchObject({
        specifier,
        setting: "execution.nodeBuiltinImports",
        candidateFile: path,
        candidateLine: expect.any(Number),
      });
    },
  );

  test("an absent policy refuses", async () => {
    await expect(
      normalizeProjectModules([{ path: "app/server.tsx", source: serverImport }], admits),
    ).rejects.toMatchObject({ code: "KST_NODE_BUILTIN_IMPORT" });
  });

  test.each([
    ["node: specifier", serverImport, "node:crypto"],
    ["bare builtin name", bareServerImport, "fs"],
  ])("the admitted policy admits a server-tier %s", async (_label, source, specifier) => {
    const project = await normalizeProjectModules([{ path: "app/server.tsx", source }], {
      ...admits,
      nodeBuiltinImports: "admitted",
    });
    expect(project.files[0]!.imports.map((row) => row.specifier)).toEqual([specifier]);
  });

  test("a client-tier package installed under a builtin name is not a builtin import", async () => {
    // Client bundling resolves `buffer` / `events` to the installed polyfill package.
    const source =
      'import { Buffer } from "buffer";\nexport function bytes(a: string) { return Buffer.from(a).length; }\n';
    const project = await normalizeProjectModules([{ path: "app/bytes.tsx", source }], {
      ...admits,
      nodeBuiltinImports: "refused",
    });
    expect(project.files[0]!.imports.map((row) => row.specifier)).toEqual(["buffer"]);
  });

  test("the embedded bare builtin roster is Node's builtinModules", () => {
    expect([...NODE_BUILTIN_MODULE_NAMES].sort()).toEqual(
      builtinModules.filter((name) => !name.startsWith("node:")).sort(),
    );
  });

  test("admits a type-only node: import, which binds no runtime module", async () => {
    const source =
      'import type { UUID } from "node:crypto";\n' +
      serverFile("const value: UUID | string = id; return value;");
    const project = await normalizeProjectModules([{ path: "app/server.tsx", source }], {
      ...admits,
      nodeBuiltinImports: "refused",
    });
    expect(project.files[0]!.imports).toEqual([]);
  });
});
