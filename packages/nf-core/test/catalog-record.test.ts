import { expect, test } from "vitest";
import {
  ASSEMBLY_MARKER_BODY_V1,
  assemblyMarkerBodyV1,
  catalogRecordDigestOfTextV1,
  catalogRecordDigestsInTextV1,
  catalogRecordDigestV1,
  catalogRecordMarkersNamingV1,
  catalogRecordOfTextV1,
  catalogRecordRowV1,
  catalogRecordTextV1,
  INSTANCE_MARKER_BODY_V1,
  instanceMarkerBodyV1,
  isCatalogRecordDigestV1,
  joinCatalogRecordsFileV1,
  splitCatalogRecordsFileV1,
  type AssemblyRecordV1,
  type InstanceRecordV1,
} from "@karst/nf-core";

const record: InstanceRecordV1 = {
  version: `v:${"a".repeat(32)}`,
  seal: `b3:${"b".repeat(32)}`,
  item: "library:CollectionPage",
  id: "i:k1",
  fills: { collection: { kind: "literal", value: "todo" } },
};

test("the digest covers the canonical JSON of the full record, key order aside", () => {
  const text = catalogRecordTextV1(record);
  expect(text.startsWith('{"fills":')).toBe(true);
  const digest = catalogRecordDigestV1(record);
  expect(isCatalogRecordDigestV1(digest)).toBe(true);
  expect(digest).toMatch(/^r:[0-9a-f]{32}$/u);
  expect(catalogRecordDigestOfTextV1(text)).toBe(digest);
  const reordered = Object.fromEntries(Object.entries(record).reverse()) as InstanceRecordV1;
  expect(catalogRecordDigestV1(reordered)).toBe(digest);
  expect(catalogRecordDigestV1({ ...record, id: "i:k2" })).not.toBe(digest);
});

test("marker bodies match their grammar, and the inline JSON form does not", () => {
  const digest = catalogRecordDigestV1(record);
  expect(INSTANCE_MARKER_BODY_V1.exec(instanceMarkerBodyV1("i:k1", digest))?.slice(1)).toEqual([
    "i:k1",
    digest,
  ]);
  expect(ASSEMBLY_MARKER_BODY_V1.exec(assemblyMarkerBodyV1("a:k1", digest))?.slice(1)).toEqual([
    "a:k1",
    digest,
  ]);
  expect(INSTANCE_MARKER_BODY_V1.test(`@template-instance ${catalogRecordTextV1(record)}`)).toBe(
    false,
  );
  expect(ASSEMBLY_MARKER_BODY_V1.test(`@assembly {"id":"a:k1"}`)).toBe(false);
});

test("the prefetch scan collects each named digest once", () => {
  const one = catalogRecordDigestV1(record);
  const two = catalogRecordDigestV1({ ...record, id: "i:k2" });
  const text = [
    `/** ${assemblyMarkerBodyV1("a:k9", two)} */`,
    `/** ${instanceMarkerBodyV1("i:k1", one)} */`,
    "export function A() {}",
    `/** ${instanceMarkerBodyV1("i:k1", one)} */`,
    `/** @template-instance-member i:k1 root 0 */`,
  ].join("\n");
  expect(catalogRecordDigestsInTextV1(text)).toEqual([two, one]);
  expect(catalogRecordDigestsInTextV1("export const x = 1;")).toEqual([]);
});

test("the id scan finds the root and assembly markers naming one id, with their offsets", () => {
  const one = catalogRecordDigestV1(record);
  const two = catalogRecordDigestV1({ ...record, id: "i:k12" });
  const root = `/** ${instanceMarkerBodyV1("i:k1", one)} */`;
  const text = [
    `/** ${instanceMarkerBodyV1("i:k12", two)} */`,
    root,
    "export function A() {}",
    `/** @template-instance-member i:k1 root 0 */`,
  ].join("\n");
  expect(catalogRecordMarkersNamingV1(text, "i:k1")).toEqual([
    { index: text.indexOf(root) + 4, digest: one },
  ]);
  expect(catalogRecordMarkersNamingV1(text, "i:k12")).toEqual([{ index: 4, digest: two }]);
  expect(
    catalogRecordMarkersNamingV1(`/** ${assemblyMarkerBodyV1("a:k9", two)} */`, "a:k9"),
  ).toEqual([{ index: 4, digest: two }]);
  expect(catalogRecordMarkersNamingV1(text, "i:k9")).toEqual([]);
  expect(catalogRecordMarkersNamingV1(text, "i:.*")).toEqual([]);
});

const assembly: AssemblyRecordV1 = {
  id: "a:k1",
  blueprint: { name: "Todo", version: `v:${"c".repeat(32)}` },
  params: { title: "Todo" },
  parts: { main: { state: "present", instance: "i:k1", placement: { "10": 1, "2": [] } } },
  borrowed: {},
  seal: `b3:${"d".repeat(32)}`,
};

test("split(join(records)) returns their rows, sorted by digest", () => {
  const rows = [catalogRecordRowV1(record), catalogRecordRowV1(assembly)].sort((a, b) =>
    a.digest < b.digest ? -1 : 1,
  );
  const text = joinCatalogRecordsFileV1([assembly, record, rows[0]!]);
  expect(text.endsWith("}\n")).toBe(true);
  expect(text.split("\n")[1]).toBe('  "records": {');
  // Integer-like keys sort as text too.
  expect(text.indexOf('"10": 1')).toBeLessThan(text.indexOf('"2": []'));
  expect(joinCatalogRecordsFileV1(rows)).toBe(text);
  expect(splitCatalogRecordsFileV1(text)).toEqual({ ok: true, rows });
  expect(splitCatalogRecordsFileV1(joinCatalogRecordsFileV1([]))).toEqual({ ok: true, rows: [] });
});

test("split refuses each malformed records file", () => {
  const text = joinCatalogRecordsFileV1([record]);
  const parsed = JSON.parse(text) as { records: Record<string, unknown>; schema: string };
  const key = Object.keys(parsed.records)[0]!;
  const fault = (candidate: string) => {
    const result = splitCatalogRecordsFileV1(candidate);
    return result.ok ? "ok" : result.fault;
  };
  expect(fault(text.slice(0, -3))).toBe("invalid-json");
  expect(fault(JSON.stringify([parsed]))).toBe("shape");
  expect(fault(JSON.stringify({ ...parsed, extra: 1 }))).toBe("shape");
  expect(fault(text.replace("karst.records.v1", "karst.records.v2"))).toBe("schema");
  expect(
    fault(JSON.stringify({ records: { [key]: { ...record, seal: "x" } }, schema: parsed.schema })),
  ).toBe("record");
  expect(fault(joinCatalogRecordsFileV1([record]).replace(key, "0".repeat(32)))).toBe(
    "digest-mismatch",
  );
  expect(fault(text.replace('"i:k1"', '"i:k2"'))).toBe("digest-mismatch");
  expect(fault(text.trimEnd())).toBe("not-canonical");
  expect(fault(JSON.stringify(parsed))).toBe("not-canonical");
  expect(fault(text)).toBe("ok");
});

test("a marker body is one line, and a store row must be a canonical well-formed record", () => {
  const digest = catalogRecordDigestV1(record);
  expect(INSTANCE_MARKER_BODY_V1.test(`@template-instance i:k1\n${digest}`)).toBe(false);
  const text = catalogRecordTextV1(record);
  expect(catalogRecordOfTextV1(text)).toEqual(record);
  expect(catalogRecordOfTextV1(JSON.stringify(record))).toBeUndefined();
  expect(catalogRecordOfTextV1(catalogRecordTextV1({ ...record, seal: "x" }))).toBeUndefined();
  expect(() => catalogRecordRowV1({ ...record, seal: "x" })).toThrow();
});

test("a stored record's prints are well formed, or the record is refused", () => {
  const prints = {
    places: { "root/0": [{ slot: "title", path: [2, 0], kind: "text" }] },
    decides: ["mode", "size"],
  };
  const fault = (candidate: unknown) =>
    catalogRecordOfTextV1(
      catalogRecordTextV1({ ...record, prints: candidate } as InstanceRecordV1),
    ) === undefined
      ? "record"
      : "ok";
  expect(fault(prints)).toBe("ok");
  expect(fault({ ...prints, decides: ["size", "mode"] })).toBe("record");
  expect(fault({ ...prints, extra: [] })).toBe("record");
  expect(fault({ ...prints, places: { root: prints.places["root/0"] } })).toBe("record");
  expect(fault({ ...prints, places: { "root/0": [] } })).toBe("record");
  expect(
    fault({ ...prints, places: { "root/0": [{ slot: "title", path: [2, 0], kind: "bold" }] } }),
  ).toBe("record");
  expect(
    fault({ ...prints, places: { "root/0": [{ slot: "title", path: [-1], kind: "text" }] } }),
  ).toBe("record");
});
