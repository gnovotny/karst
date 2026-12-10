import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  ASSEMBLY_MARKER_BODY_V1,
  catalogRecordDigestV1,
  INSTANCE_MARKER_BODY_V1,
  type CatalogRecordV1,
} from "@karst/nf-core";
import { inlineRecordsToMarkersV1 } from "./support/catalog-record-markers";
import type { CatalogRecordsGoldenModule } from "./support/catalog-records-golden";

const instance = {
  fills: { title: { kind: "literal", value: "ends */ safely " } },
  id: "i:k1",
  item: "library:RecordList",
  seal: `b3:${"b".repeat(32)}`,
  version: `v:${"a".repeat(32)}`,
};
const assembly = {
  blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
  borrowed: { collection: "issues" },
  id: "a:k2",
  params: { collection: "issues" },
  parts: {
    main: { instance: "i:k1", placement: { kind: "route", path: "/issues" }, state: "present" },
  },
  seal: `b3:${"c".repeat(32)}`,
};

/** The printer's multi-line form: one line per field, each value compact. */
const multiLine = (pad: string, tag: string, record: object): string =>
  `${pad}/** @${tag} {\n${Object.entries(record)
    .map(([key, value]) => `${pad} *   ${JSON.stringify(key)}: ${JSON.stringify(value)}`)
    .join(",\n")
    .replaceAll("*/", "*\\/")}\n${pad} * }\n${pad} */\n`;
const singleLine = (tag: string, record: object): string =>
  `/** @${tag} ${JSON.stringify(record).replaceAll("*/", "*\\/")} */`;

const instanceDigest = catalogRecordDigestV1(instance as unknown as CatalogRecordV1);
const assemblyDigest = catalogRecordDigestV1(assembly as unknown as CatalogRecordV1);

describe("inlineRecordsToMarkersV1", () => {
  test("replaces multi-line records in place, keeping indentation and the code around them", () => {
    const source = `${multiLine("", "assembly", assembly)}\n${multiLine("  ", "template-instance", instance)}  export function List() { return <ul />; }\n`;
    const { text, records } = inlineRecordsToMarkersV1(source);
    expect(text).toBe(
      `/** @assembly a:k2 ${assemblyDigest} */\n\n  /** @template-instance i:k1 ${instanceDigest} */\n  export function List() { return <ul />; }\n`,
    );
    expect([...records]).toEqual([
      [assemblyDigest, assembly],
      [instanceDigest, instance],
    ]);
  });

  test("replaces single-line records and keys a repeated record once", () => {
    const marker = singleLine("template-instance", instance);
    const { text, records } = inlineRecordsToMarkersV1(
      `${marker}\nexport const a = 1;\n${marker}\nexport const b = 2;\n`,
    );
    const line = `/** @template-instance i:k1 ${instanceDigest} */`;
    expect(text).toBe(`${line}\nexport const a = 1;\n${line}\nexport const b = 2;\n`);
    expect([...records.keys()]).toEqual([instanceDigest]);
  });

  test("leaves members, lookalikes and records without an id unchanged", () => {
    const source = [
      "/** @template-instance-member i:k1 c:child 0 */",
      "/* @assembly {} */",
      "/** @Assembly {} */",
      "/** @assembly {} */",
      "/** @template-instance {not json} */",
      'export const text = "/** @assembly {} */";',
      "",
    ].join("\n");
    expect(inlineRecordsToMarkersV1(source)).toEqual({ text: source, records: new Map() });
  });
});

test("every golden module converts to markers naming its sealed records", () => {
  const { modules } = JSON.parse(
    readFileSync(new URL("fixtures/catalog-records-golden.json", import.meta.url), "utf8"),
  ) as { modules: CatalogRecordsGoldenModule[] };
  expect(modules.length).toBeGreaterThan(0);
  for (const module of modules) {
    const { text, records } = inlineRecordsToMarkersV1(module.text);
    expect(text, module.name).not.toMatch(/@template-instance \{|@assembly \{/u);
    const markers = [...text.matchAll(/\/\*\* (@(?:template-instance|assembly) \S+ \S+) \*\//gu)];
    for (const [, body] of markers)
      expect(INSTANCE_MARKER_BODY_V1.test(body!) || ASSEMBLY_MARKER_BODY_V1.test(body!), body).toBe(
        true,
      );
    const seals = Object.fromEntries(
      [...records.values()].map((record) => [record.id, record.seal]),
    );
    expect(seals, module.name).toEqual(module.seals);
  }
});
