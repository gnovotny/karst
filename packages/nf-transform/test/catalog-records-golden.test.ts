/**
 * Moving records out of source text changes no identity: every module of the golden file
 * (captured on the inline-record normalizer) converted to one-line markers normalizes to the same
 * NF id and record seals, and a reprint writes the digests it read.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  assemblyRecordOfModuleV1,
  instanceMetadataV1,
  instanceRecordFromNodeV1,
  moduleStatements,
  type CatalogRecordV1,
} from "@karst/nf-core";
import { Instance } from "@karst/nf-core/nodes";
import { printProject } from "../src/print-project";
import { normalizeProjectModules } from "../src/project";
import { inlineRecordsToMarkersV1 } from "./support/catalog-record-markers";
import { inMemoryCatalogRecordResolverV1 } from "./support/catalog-records";
import {
  CATALOG_RECORDS_GOLDEN_OPTIONS,
  type CatalogRecordsGoldenModule,
} from "./support/catalog-records-golden";

const golden = JSON.parse(
  readFileSync(new URL("./fixtures/catalog-records-golden.json", import.meta.url), "utf8"),
) as { readonly modules: readonly CatalogRecordsGoldenModule[] };

/** Marker id to digest, for every root and assembly marker in `text`. */
function markerDigests(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of text.matchAll(
    /\/\*\*\s*@(?:template-instance|assembly) ([ai]:[a-z0-9]+) (r:[0-9a-f]{32}) \*\//gu,
  ))
    out[match[1]!] = match[2]!;
  return out;
}

describe("catalog records golden", () => {
  test("the golden file holds modules", () => {
    expect(golden.modules.length).toBeGreaterThan(0);
  });

  test.each(golden.modules.map((module) => [module.name, module] as const))(
    "%s keeps its NF id and seals and reprints its digests",
    async (_name, module) => {
      const records = new Map<string, CatalogRecordV1>();
      const convert = (text: string) => {
        const converted = inlineRecordsToMarkersV1(text);
        for (const [digest, record] of converted.records) records.set(digest, record);
        return converted.text;
      };
      const text = convert(module.text);
      const files = [
        { path: module.path, source: text },
        ...(module.siblings ?? []).map((file) => ({ path: file.path, source: convert(file.text) })),
      ];
      const project = await normalizeProjectModules(files, {
        catalogRecords: inMemoryCatalogRecordResolverV1(records),
        ...CATALOG_RECORDS_GOLDEN_OPTIONS,
      });
      const nf = project.files.find((file) => file.path === module.path)!.nf;
      expect(nf.id).toBe(module.nfId);

      const seals: Record<string, string> = {};
      for (const declaration of moduleStatements(nf)) {
        const marker = instanceMetadataV1(declaration);
        if (marker === undefined || !Instance.is(marker)) continue;
        const record = instanceRecordFromNodeV1(marker);
        seals[record.id] = record.seal;
      }
      const assembly = assemblyRecordOfModuleV1(nf);
      if (assembly !== undefined) seals[assembly.id] = assembly.seal;
      expect(
        Object.fromEntries(Object.entries(seals).sort(([a], [b]) => (a < b ? -1 : 1))),
      ).toEqual(module.seals);

      const printed = printProject(project).find((file) => file.path === module.path)!.text;
      expect(Object.keys(markerDigests(text)).length).toBeGreaterThan(0);
      expect(markerDigests(printed)).toEqual(markerDigests(text));
    },
  );
});
