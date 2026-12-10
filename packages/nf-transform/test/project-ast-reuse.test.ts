import { describe, expect, test, vi } from "vitest";

const PROJECT_SOURCE_PARSES = vi.hoisted(() => [] as string[]);

vi.mock("@typescript/typescript6", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@typescript/typescript6")>();
  const compiler = new Proxy((actual as unknown as { readonly default: typeof actual }).default, {
    get(target, property, receiver) {
      if (property !== "createSourceFile") return Reflect.get(target, property, receiver);
      return (...args: Parameters<typeof target.createSourceFile>) => {
        if (args[0] === "module.tsx" || args[0] === "module.ts") {
          PROJECT_SOURCE_PARSES.push(args[1]);
        }
        return target.createSourceFile(...args);
      };
    },
  });
  return { ...actual, default: compiler };
});

import { normalizeProjectModules } from "../src/project";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

describe("normalizeProjectModules guarded AST reuse", () => {
  test("parses each admitted project source exactly once", async () => {
    const sources = [
      { path: "app/alpha.tsx", source: "export function alpha() { return 1; }\n" },
      { path: "app/beta.tsx", source: "export function beta() { return 2; }\n" },
    ];
    PROJECT_SOURCE_PARSES.length = 0;

    const project = await normalizeProjectModules(sources, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });

    expect(project.files).toHaveLength(2);
    expect(PROJECT_SOURCE_PARSES).toEqual(sources.map(({ source }) => source));
  });

  test("does not publish the preparsed project helper", async () => {
    const graph = await import("../src/index");
    expect(graph).not.toHaveProperty("parseModuleToProtoForProjectFromSourceFile");
  });

  test("the deferred JSX/import project path still parses each source once", async () => {
    const sources = [
      { path: "app/item.tsx", source: "export const Item = <Text>item</Text>;\n" },
      {
        path: "app/main.tsx",
        source: 'import { Item } from "./item";\nexport const root = <Stack>{Item}</Stack>;\n',
      },
    ];
    PROJECT_SOURCE_PARSES.length = 0;

    const project = await normalizeProjectModules(sources, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });

    expect(project.files).toHaveLength(2);
    expect(PROJECT_SOURCE_PARSES).toEqual(sources.map(({ source }) => source));
  });

  test("canonical ordering does not reparse reverse-ordered sources", async () => {
    const sources = [
      { path: "app/zeta.tsx", source: "export function zeta() { return 2; }\n" },
      { path: "app/alpha.tsx", source: "export function alpha() { return 1; }\n" },
    ];
    PROJECT_SOURCE_PARSES.length = 0;

    const project = await normalizeProjectModules(sources, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });

    expect(project.files.map(({ path }) => path)).toEqual(["app/alpha.tsx", "app/zeta.tsx"]);
    expect(PROJECT_SOURCE_PARSES).toEqual([sources[1]!.source, sources[0]!.source]);
  });

  test("duplicate paths refuse before any source parse", async () => {
    PROJECT_SOURCE_PARSES.length = 0;

    await expect(
      normalizeProjectModules(
        [
          { path: "app/main.tsx", source: "export const one = 1;\n" },
          { path: "app/main.tsx", source: "export const two = 2;\n" },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).rejects.toThrow(/duplicate project path/);
    expect(PROJECT_SOURCE_PARSES).toEqual([]);
  });

  test("invalid paths refuse before any source parse", async () => {
    PROJECT_SOURCE_PARSES.length = 0;

    await expect(
      normalizeProjectModules([{ path: "../outside.tsx", source: "export const value = 1;\n" }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).rejects.toThrow(/project path/);
    expect(PROJECT_SOURCE_PARSES).toEqual([]);
  });
});
