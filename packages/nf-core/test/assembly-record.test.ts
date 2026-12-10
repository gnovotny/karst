import { expect, test } from "vitest";
import {
  assemblyRecordAtomsV1,
  assemblyRecordFaultV1,
  assemblyRecordFromNodeV1,
  assemblyRecordNodeV1,
  assemblyRecordOfModuleV1,
  assemblyRecordSealV1,
  decode,
  encodeToString,
  forEachChild,
  forEachRuntimeChild,
  isMetadataChild,
  isRuntimeChild,
  makeNode,
  moduleCodeStatementsV1,
  moduleStatements,
  someRuntimeChild,
  validateNode,
  withAssemblyRecordV1,
  type AssemblyRecordV1,
  type NormNode,
} from "../src/index";

const fields = {
  id: "a:k3f9a",
  blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
  params: { collection: "issues", fields: [{ name: "title", kind: "text" }] },
  parts: {
    main: { state: "present", instance: "i:k3f9a", placement: { kind: "route", path: "/issues" } },
    create: { state: "off", placement: { kind: "module", module: "app/IssuesCreate.tsx" } },
    detail: { state: "detached", instance: "i:k3f9b" },
    collection: { state: "borrowed" },
  },
  borrowed: { collection: "issues" },
} as const satisfies Omit<AssemblyRecordV1, "seal">;
const record: AssemblyRecordV1 = { ...fields, seal: assemblyRecordSealV1(fields) };
const node = (value: AssemblyRecordV1 = record) =>
  makeNode("Assembly", assemblyRecordAtomsV1(value), []);
const constant = (name: string) =>
  makeNode(
    "VarDecl",
    ["const"],
    [makeNode("Ident", [name], []), makeNode("Missing", [], []), makeNode("NumLit", ["1"], [])],
  );
const directive = makeNode("ExprStmt", [], [makeNode("StrLit", ["use interpreter"], [])]);

test("a record's atoms hold every field and read back as the same record", () => {
  const read = assemblyRecordFromNodeV1(node());
  expect(read).toEqual(record);
  // Key order is not identity: the atoms are canonical.
  const shuffled = {
    seal: record.seal,
    borrowed: record.borrowed,
    parts: record.parts,
    params: record.params,
    blueprint: record.blueprint,
    id: record.id,
  };
  expect(node(shuffled).id).toBe(node().id);
  expect(node({ ...record, params: { ...record.params, collection: "tasks" } }).id).not.toBe(
    node().id,
  );
});

test("the seal covers every other field", () => {
  for (const edited of [
    { ...record, id: "a:other" },
    { ...record, blueprint: { ...record.blueprint, version: `v:${"c".repeat(32)}` } },
    { ...record, params: { ...record.params, collection: "tasks" } },
    { ...record, parts: { ...record.parts, create: { state: "skipped" as const } } },
    { ...record, parts: { ...record.parts, collection: { state: "off" as const } }, borrowed: {} },
  ]) {
    expect(assemblyRecordFaultV1(edited)).toBeUndefined();
    expect(assemblyRecordSealV1(edited)).not.toBe(record.seal);
  }
});

test("malformed records name the field they fail at and refuse KST_ASSEMBLY_RECORD_INVALID as NF", () => {
  const refused: readonly (readonly [string, unknown])[] = [
    ["shape", null],
    ["shape", { ...record, extra: 1 }],
    [
      "shape",
      {
        id: record.id,
        blueprint: record.blueprint,
        params: record.params,
        parts: record.parts,
        seal: record.seal,
      },
    ],
    ["json", { ...record, params: { ratio: -0 } }],
    ["id", { ...record, id: "i:k3f9a" }],
    ["id", { ...record, id: "a:K3" }],
    ["blueprint", { ...record, blueprint: { name: "CRUD" } }],
    ["blueprint", { ...record, blueprint: { name: "", version: record.blueprint.version } }],
    ["blueprint", { ...record, blueprint: { ...record.blueprint, version: "v:1" } }],
    ["blueprint", { ...record, blueprint: { ...record.blueprint, group: "g:k3f9a" } }],
    ["params", { ...record, params: [] }],
    ["parts", { ...record, parts: [] }],
    ["parts", { ...record, parts: { ...record.parts, main: { state: "hidden" } } }],
    ["parts", { ...record, parts: { ...record.parts, main: { state: "present" } } }],
    [
      "parts",
      { ...record, parts: { ...record.parts, main: { state: "present", instance: "main" } } },
    ],
    [
      "parts",
      {
        ...record,
        parts: {
          ...record.parts,
          main: { state: "present", instance: "i:k3f9a", placement: "app/main.tsx" },
        },
      },
    ],
    [
      "parts",
      {
        ...record,
        parts: { ...record.parts, main: { state: "present", instance: "i:k3f9a", extra: 1 } },
      },
    ],
    [
      "parts",
      {
        ...record,
        parts: { ...record.parts, collection: { state: "borrowed", instance: "i:k3f9c" } },
      },
    ],
    // One template instance occupies one part.
    [
      "parts",
      { ...record, parts: { ...record.parts, create: { state: "present", instance: "i:k3f9a" } } },
    ],
    ["borrowed", { ...record, borrowed: {} }],
    ["borrowed", { ...record, borrowed: { collection: "issues", main: "issues" } }],
    ["borrowed", { ...record, borrowed: { collection: "" } }],
    ["seal", { ...record, seal: "b3:short" }],
  ];
  for (const [fault, value] of refused)
    expect([fault, assemblyRecordFaultV1(value)], JSON.stringify(value)).toEqual([fault, fault]);
  expect(() => assemblyRecordAtomsV1({ ...record, id: "k3f9a" })).toThrowError(
    expect.objectContaining({ code: "KST_ASSEMBLY_RECORD_INVALID" }),
  );
  const atoms = assemblyRecordAtomsV1(record);
  for (const data of [
    "{",
    "{}",
    '{"params":{},"parts":{},"borrowed":{},"extra":1}',
    ` ${atoms[4]!}`,
  ]) {
    expect(() => makeNode("Assembly", [...atoms.slice(0, 4), data], []), data).toThrowError(
      expect.objectContaining({ code: "KST_ASSEMBLY_RECORD_INVALID" }),
    );
  }
  expect(() => makeNode("Assembly", ["i:k3f9a", ...atoms.slice(1)], [])).toThrowError(
    expect.objectContaining({ code: "KST_ASSEMBLY_RECORD_INVALID" }),
  );
});

test("a module's record is set, replaced and removed without moving its code", () => {
  const code = [directive, constant("a"), constant("b")];
  const module = makeNode("Module", ["path", "app/types.d.ts"], code);
  expect(assemblyRecordOfModuleV1(module)).toBeUndefined();
  const held = withAssemblyRecordV1(module, record);
  expect(assemblyRecordOfModuleV1(held)).toEqual(record);
  expect(held.atoms).toEqual(module.atoms);
  expect(moduleCodeStatementsV1(held).map((statement) => statement.id)).toEqual(
    code.map((statement) => statement.id),
  );
  expect(moduleStatements(held).map((statement) => statement.kind)).toEqual([
    "ExprStmt",
    "VarDecl",
    "VarDecl",
    "Assembly",
  ]);
  expect(() => validateNode(held)).not.toThrow();
  const next = { ...fields, params: { collection: "tasks" } };
  const replaced = withAssemblyRecordV1(held, { ...next, seal: assemblyRecordSealV1(next) });
  expect(assemblyRecordOfModuleV1(replaced)?.params).toEqual({ collection: "tasks" });
  expect(moduleStatements(replaced)).toHaveLength(4);
  expect(withAssemblyRecordV1(replaced, undefined).id).toBe(module.id);
  expect(withAssemblyRecordV1(held, record).id).toBe(held.id);
  // The wire carries the record: a retained module decodes to the same identity and record.
  const decoded = decode(encodeToString(held));
  expect(decoded.id).toBe(held.id);
  expect(assemblyRecordOfModuleV1(decoded)).toEqual(record);
  // A module of only its record is a valid, non-empty module.
  const alone = withAssemblyRecordV1(makeNode("Module", [], []), record);
  expect(moduleStatements(alone)).toHaveLength(1);
  expect(moduleCodeStatementsV1(alone)).toEqual([]);
  expect(() => validateNode(alone)).not.toThrow();
});

test("a record is legal only as the last statement of a Module", () => {
  const assembly = node();
  const refusal = (root: () => NormNode) => {
    try {
      validateNode(root());
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? String(error);
    }
  };
  expect(refusal(() => makeNode("Module", [], [assembly, constant("a")]))).toBe(
    "KST_ASSEMBLY_RECORD_INVALID",
  );
  expect(refusal(() => makeNode("Module", [], [constant("a"), assembly, assembly]))).toBe(
    "KST_ASSEMBLY_RECORD_INVALID",
  );
  expect(refusal(() => makeNode("Module", [], [makeNode("Block", [], [assembly])]))).toBe(
    "KST_MALFORMED_WIRE_INPUT",
  );
  expect(assemblyRecordNodeV1(makeNode("Module", [], [assembly, constant("a")]))).toBeUndefined();
});

test("a module's record is structural identity and is excluded from runtime walks", () => {
  const module = makeNode("Module", [], [constant("a"), constant("b")]);
  const held = withAssemblyRecordV1(module, record);
  expect(held.id).not.toBe(module.id);
  const structural: string[] = [];
  forEachChild(held, (child) => {
    structural.push(child.kind);
  });
  expect(structural).toEqual(["VarDecl", "VarDecl", "Assembly"]);
  const runtime: [string, number][] = [];
  forEachRuntimeChild(held, (child, index) => {
    runtime.push([child.kind, index]);
  });
  expect(runtime).toEqual([
    ["VarDecl", 0],
    ["VarDecl", 1],
  ]);
  expect(someRuntimeChild(held, (child) => child.kind === "Assembly")).toBe(false);
  expect([0, 1, 2].map((index) => isRuntimeChild(held, index))).toEqual([true, true, false]);
  expect([0, 1, 2].map((index) => isMetadataChild(held, index))).toEqual([false, false, true]);
  expect([0, 1].map((index) => isMetadataChild(module, index))).toEqual([false, false]);
});
