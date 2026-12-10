import { describe, expect, test } from "vitest";
import {
  assemblyMarkerBodyV1,
  assemblyRecordAtomsV1,
  assemblyRecordNodeV1,
  catalogRecordDigestV1,
  catalogRecordTextV1,
  instanceMarkerBodyV1,
  instanceMetadataV1,
  instanceRecordAtomsV1,
  type AssemblyRecordV1,
  type CatalogRecordV1,
  type InstanceRecordV1,
  type NormNodeOf,
} from "@karst/nf-core";
import {
  catalogRecordDigestOfNodeV1,
  catalogRecordOfNodeV1,
  catalogRecordsOfModulesV1,
  NormalizeError,
  normalizeProjectModulesSync,
  type ProjectSource,
} from "../src/index";
import { applyNfOperationsV1, type NfOperationsOutcomeV1 } from "../src/nf-operations/index";
import { printProject } from "../src/print-project";
import { EMPTY_CATALOG_RECORDS, inMemoryCatalogRecordResolverV1 } from "./support/catalog-records";

const version = `v:${"a".repeat(32)}`;
const seal = `b3:${"b".repeat(32)}`;
const record: InstanceRecordV1 = {
  id: "i:k1",
  item: "library:RecordList",
  version,
  seal,
  fills: { title: { kind: "literal", value: "ends */ safely, a b" } },
  overrides: { "root/title": { base: "x", value: "y" } },
  assembly: { id: "a:k1", part: "main" },
  privateNames: { "root/0": { item: "row" } },
};
const bare: InstanceRecordV1 = { id: "i:k2", item: "library:RecordList", version, seal, fills: {} };
const assembly: AssemblyRecordV1 = {
  id: "a:k1",
  blueprint: { name: "Issues", version },
  params: { title: "Issues", "10": 1, "2": [] },
  parts: { main: { state: "present", instance: "i:k1", placement: { at: "x" } } },
  borrowed: {},
  seal,
};

const rootMarker = (r: CatalogRecordV1, id = r.id) =>
  `/** ${instanceMarkerBodyV1(id, catalogRecordDigestV1(r))} */`;
const assemblyMarkerOf = (r: AssemblyRecordV1) =>
  `/** ${assemblyMarkerBodyV1(r.id, catalogRecordDigestV1(r))} */`;
const all = inMemoryCatalogRecordResolverV1([record, bare, assembly]);
const normalize = (files: ProjectSource, catalogRecords = all) =>
  normalizeProjectModulesSync(files, { catalogRecords });

function refusal(run: () => unknown): NormalizeError {
  try {
    run();
  } catch (error) {
    if (error instanceof NormalizeError) return error;
    throw error;
  }
  throw new Error("expected a NormalizeError");
}

const instanceOf = (nf: Parameters<typeof instanceMetadataV1>[0]) =>
  instanceMetadataV1(nf) as NormNodeOf<"Instance">;

describe("root and assembly markers lift through the record resolver", () => {
  const source = [
    rootMarker(record),
    "export const value = 1;",
    "/** @template-instance-member i:k1 c:child 0 */",
    "export const child = 2;",
    rootMarker(bare),
    "export const other = 3;",
    assemblyMarkerOf(assembly),
    "",
  ].join("\n");

  test("a one-line marker lifts to the record's atoms; member markers are unchanged", () => {
    const nf = normalize([{ path: "app/main.ts", source }]).files[0]!.nf;
    const [value, child, other] = nf.children;
    expect(instanceOf(value!).atoms).toEqual(instanceRecordAtomsV1(record));
    expect(instanceOf(other!).atoms).toEqual(instanceRecordAtomsV1(bare));
    expect(instanceMetadataV1(child!)?.atoms).toEqual(["i:k1", "c:child", "0"]);
    expect(assemblyRecordNodeV1(nf)?.atoms).toEqual(assemblyRecordAtomsV1(assembly));
  });

  test("a record round-trips through its atoms byte for byte, so a reprint writes the same digest", () => {
    const project = normalize([{ path: "app/main.ts", source }]);
    const nf = project.files[0]!.nf;
    const nodes = [
      instanceOf(nf.children[0]!),
      instanceOf(nf.children[2]!),
      assemblyRecordNodeV1(nf)!,
    ];
    expect(nodes.map((node) => catalogRecordTextV1(catalogRecordOfNodeV1(node as never)))).toEqual(
      [record, bare, assembly].map(catalogRecordTextV1),
    );
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain(`${rootMarker(record)}\nexport const value`);
    expect(printed).toContain(`${rootMarker(bare)}\nexport const other`);
    expect(printed.startsWith(`${assemblyMarkerOf(assembly)}\n`)).toBe(true);
    expect(printed).not.toContain('"fills"');
    const again = normalize([{ path: "app/main.ts", source: printed }]);
    expect(again.files[0]!.nf.id).toBe(nf.id);
    expect(printProject(again)[0]!.text).toBe(printed);
  });

  test("a node's digest is memoized by content id, and the modules' records resolve by digest", () => {
    const nf = normalize([{ path: "app/main.ts", source }]).files[0]!.nf;
    const node = instanceOf(nf.children[0]!);
    const digest = catalogRecordDigestOfNodeV1(node);
    expect(digest).toBe(catalogRecordDigestV1(record));
    expect(catalogRecordDigestOfNodeV1(node)).toBe(digest);
    const records = catalogRecordsOfModulesV1([nf]);
    expect([...records.keys()].sort()).toEqual(
      [record, bare, assembly].map(catalogRecordDigestV1).sort(),
    );
    expect(catalogRecordTextV1(records.get(digest)!)).toBe(catalogRecordTextV1(record));
  });

  test("an unknown digest refuses unknown-record", () => {
    const text = `${rootMarker(record)}\nexport const value = 1;\n`;
    const error = refusal(() =>
      normalize([{ path: "app/main.ts", source: text }], EMPTY_CATALOG_RECORDS),
    );
    expect(error.code).toBe("KST_TEMPLATE_INSTANCE_MARKER_INVALID");
    expect(error.repair).toMatchObject({
      id: "fix-instance-marker",
      params: {
        reason: "unknown-record",
        id: "i:k1",
        digest: catalogRecordDigestV1(record),
        start: 0,
        end: rootMarker(record).length,
      },
    });
    const assemblyError = refusal(() =>
      normalize(
        [{ path: "app/a.ts", source: `${assemblyMarkerOf(assembly)}\n` }],
        EMPTY_CATALOG_RECORDS,
      ),
    );
    expect(assemblyError.code).toBe("KST_ASSEMBLY_RECORD_INVALID");
    expect(assemblyError.repair.params).toMatchObject({
      reason: "unknown-record",
      id: "a:k1",
      digest: catalogRecordDigestV1(assembly),
    });
  });

  test("a digest naming another id's record refuses record-mismatch", () => {
    const text = `${rootMarker(bare, "i:k1")}\nexport const value = 1;\n`;
    const error = refusal(() => normalize([{ path: "app/main.ts", source: text }]));
    expect(error.code).toBe("KST_TEMPLATE_INSTANCE_MARKER_INVALID");
    expect(error.repair.params).toMatchObject({ reason: "record-mismatch", id: "i:k1" });
    const swapped = `/** ${assemblyMarkerBodyV1("a:k9", catalogRecordDigestV1(assembly))} */\n`;
    const assemblyError = refusal(() => normalize([{ path: "app/a.ts", source: swapped }]));
    expect(assemblyError.code).toBe("KST_ASSEMBLY_RECORD_INVALID");
    expect(assemblyError.repair.params).toMatchObject({ reason: "record-mismatch", id: "a:k9" });
  });

  test("an inline JSON record refuses as malformed", () => {
    const inline = `/** @template-instance ${JSON.stringify(bare)} */\nexport const value = 1;\n`;
    const error = refusal(() => normalize([{ path: "app/main.ts", source: inline }]));
    expect(error.code).toBe("KST_TEMPLATE_INSTANCE_MARKER_INVALID");
    expect(error.repair.params).toMatchObject({ reason: "malformed" });
    const inlineAssembly = `/** @assembly ${JSON.stringify(assembly)} */\n`;
    const assemblyError = refusal(() => normalize([{ path: "app/a.ts", source: inlineAssembly }]));
    expect(assemblyError.code).toBe("KST_ASSEMBLY_RECORD_INVALID");
    expect(assemblyError.repair.params).toMatchObject({ reason: "malformed" });
  });

  test.each([
    [
      "before an import",
      `${rootMarker(record)}\nimport { x } from "./x";\nexport const value = x;\n`,
    ],
    ["at the end of the module", `export const value = 1;\n${rootMarker(record)}\n`],
    ["inside an object literal", `export const value = { a: 1, ${rootMarker(record)} b: 2 };\n`],
    ["after an expression", `export const value = [1, 2] ${rootMarker(record)};\n`],
  ])("a marker %s, with no declaration to own it, refuses", (_where, text) => {
    const error = refusal(() =>
      normalize([
        { path: "app/main.ts", source: text },
        { path: "app/x.ts", source: "export const x = 1;\n" },
      ]),
    );
    expect(error.code).toBe("KST_TEMPLATE_INSTANCE_MARKER_INVALID");
    expect(error.message).toContain("catalog instance marker has no owning declaration");
  });

  test("a stored value that is not a valid record refuses as malformed", () => {
    const text = `${rootMarker(bare)}\nexport const value = 1;\n`;
    const broken = (digest: string) =>
      digest === catalogRecordDigestV1(bare) ? { ...bare, seal: "x" } : undefined;
    const error = refusal(() => normalize([{ path: "app/main.ts", source: text }], broken));
    expect(error.code).toBe("KST_TEMPLATE_INSTANCE_MARKER_INVALID");
    expect(error.repair.params).toMatchObject({ reason: "malformed" });
  });
});

describe("NF operation operands lift markers through the input's resolver", () => {
  const files = normalize([{ path: "app/util.ts", source: "export const helper = 1;\n" }]).files;
  const replace = (catalogRecords = all): NfOperationsOutcomeV1 =>
    applyNfOperationsV1({
      files,
      catalogRecords,
      operations: [
        {
          kind: "declaration.replace",
          target: { kind: "declaration", scope: "module", path: "app/util.ts", name: "helper" },
          source: `${rootMarker(bare)}\nexport const helper = 2;`,
        },
      ],
    });

  test("an operand marker resolves to its record", () => {
    const outcome = replace();
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
    const changed = outcome.changed[0]!;
    expect(instanceOf(changed.file.nf.children[0]!).atoms).toEqual(instanceRecordAtomsV1(bare));
    expect(changed.text).toContain(`${rootMarker(bare)}\nexport const helper = 2;`);
  });

  test("an operand marker naming an unknown digest refuses", () => {
    const outcome = replace(EMPTY_CATALOG_RECORDS);
    expect(outcome.kind).toBe("refused");
    expect(JSON.stringify(outcome)).toContain("unknown-record");
  });
});
