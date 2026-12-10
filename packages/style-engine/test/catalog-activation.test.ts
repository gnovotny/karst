/**
 * The catalog stylesheet's activation (`coldStyleCatalogActiveV1`) over the import bindings
 * normalization records, and the class-free list's tie to the catalog's public surface.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModules } from "@karst/nf-transform";

import { PUBLIC_UTILITY_EXPORTS } from "../../catalog/src/solid-roster/public-surface";
import { CLASS_FREE_CATALOG_EXPORTS, coldStyleCatalogActiveV1 } from "../src/nf-project-candidates";

const CATALOG_MEMBERSHIP = new Map([
  ["karst/catalog", new Set(["provideApp", "pageTitle", "Button"])],
]);
const PAGE = "export default function Page() { return <main>x</main>; }\n";

async function active(...imports: readonly string[]): Promise<boolean> {
  const { files } = await normalizeProjectModules(
    [
      { path: "src/app.tsx", source: `${imports.join("\n")}\n${PAGE}` },
      { path: "src/other.tsx", source: "export const other = 1;\n" },
    ],
    {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: (specifier) =>
        specifier === "solid-js" || specifier === "karst/catalog",
      authorImportableMembership: CATALOG_MEMBERSHIP,
    },
  );
  return coldStyleCatalogActiveV1(files);
}

const USE = "export const used = [provideApp, pageTitle];";
const PROVIDE = "provideApp({});";

describe("catalog activation", () => {
  test("the class-free names alone leave the catalog off", async () => {
    expect(await active('import { provideApp, pageTitle } from "karst/catalog";', USE)).toBe(false);
  });

  test("a type-only import does not count", async () => {
    const config = "export const app: AppConfig = {};";
    expect(await active('import type { AppConfig } from "karst/catalog";', config)).toBe(false);
    expect(
      await active('import { type AppConfig, provideApp } from "karst/catalog";', config, PROVIDE),
    ).toBe(false);
  });

  test("any other value turns it on, beside the class-free names too", async () => {
    const button = "export const B = () => <Button>b</Button>;";
    expect(await active('import { Button } from "karst/catalog";', button)).toBe(true);
    expect(
      await active('import { provideApp, Button } from "karst/catalog";', button, PROVIDE),
    ).toBe(true);
    expect(
      await active('import { provideApp as record } from "karst/catalog";', "record({});"),
    ).toBe(false);
  });

  test("a namespace binding turns it on; project source refuses it, and default and side-effect imports", async () => {
    const binding = (imported: string) => [
      { imports: [{ local: "c", imported, specifier: "karst/catalog" }] },
    ];
    expect(coldStyleCatalogActiveV1(binding("*"))).toBe(true);
    expect(coldStyleCatalogActiveV1(binding("default"))).toBe(true);
    await expect(
      active('import * as catalog from "karst/catalog";', "catalog.provideApp({});"),
    ).rejects.toThrow(/KST_IMPORT_EXPORT_FORM_UNSUPPORTED/u);
    await expect(active('import catalog from "karst/catalog";', "catalog;")).rejects.toThrow(
      /KST_IMPORT_EXPORT_FORM_UNSUPPORTED/u,
    );
    await expect(active('import "karst/catalog";')).rejects.toThrow(
      /KST_SIDE_EFFECT_IMPORT_UNSUPPORTED/u,
    );
  });

  test("no catalog import leaves it off", async () => {
    expect(await active('import { createSignal } from "solid-js";', "createSignal(0);")).toBe(
      false,
    );
  });

  test("each class-free name is a public utility whose module renders and imports no component", () => {
    const rows = PUBLIC_UTILITY_EXPORTS.filter((row) =>
      CLASS_FREE_CATALOG_EXPORTS.has(row.exportName),
    );
    expect(rows.map((row) => row.exportName).sort()).toEqual(
      [...CLASS_FREE_CATALOG_EXPORTS].sort(),
    );
    for (const row of rows) {
      const text = readFileSync(
        new URL(`../../catalog/src/solid/${row.modulePath}.ts`, import.meta.url),
        "utf8",
      );
      expect(text, row.modulePath).not.toMatch(/\bclass(?:Name)?\s*=/u);
      expect([...text.matchAll(/from\s+"([^"]+)"/gu)].map((match) => match[1])).toEqual([
        "solid-js",
      ]);
    }
  });
});
