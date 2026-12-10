import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, it } from "vitest";

import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  KINDS,
  declarationLocalNames,
  decodeNfRecordV1,
  decodeNfUnitV1,
  nodeOf,
  type DecodedNfUnitV1,
  type ExternalPartitionDependency,
  type NfRecordV1,
  type NfProjectEnvelope,
  type NormNode,
  type PartitionManifest,
  type SharedHostBinding,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";

import {
  admitNfRecordView,
  createNfHostUnitStore,
  createSharedHostBindingRegistry,
  keepNfHostUnitValue,
  nfHostUnitValue,
  qualifyNfRecordAtIssuer,
  qualifyNfRecordForHost,
  qualifyNfUnitAtIssuer,
  type NfHostUnitStore,
  type SharedHostBindingRegistry,
  type SharedNfQualificationResult,
} from "@karst/nf-interpreter";
import { Call } from "@karst/nf-core/nodes";
import {
  deriveNfProjections,
  nfDeclarationGraphCold,
  nfProjectionModules,
} from "../../src/record/nf-projections";
import { BOUNDED_NF_SERVER_V1_KIND_POSTURE } from "../../src/record/qualification";
import { sharedNfExecutionSlotOf } from "../../src/record/host-qualification";
import { coldAdmit, issuerQualify, type ColdAdmitResult } from "./cold-link";
import {
  counting,
  hostComposeOf,
  issuerOf,
  prepareIssuerCase,
  successorCase,
  verdictOf,
  type IssuerCaseOptions,
  type IssuerSource,
  type PreparedIssuerCase,
} from "./issuer-qualification-fixture";

interface FixtureOptions {
  readonly projection?: "server" | "client";
  readonly externalPartitions?: readonly ExternalPartitionDependency[];
  readonly partitionDependencyEdges?: PartitionManifest["partitionDependencyEdges"];
  readonly environment?: PartitionManifest["environment"];
}

async function projectOf(sources: Readonly<Record<string, string>>): Promise<NfProjectEnvelope> {
  // Every module is a strict `"use server"` module: its declarations are server-owned.
  const project = await normalizeProjectModules(
    Object.entries(sources).map(([path, source]) => ({
      path,
      source: `"use server";\n"use strict-profile";\n${source}`,
    })),
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  return {
    files: project.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports,
    })),
    exports: projectExportRowsV1(project.files),
  };
}

function declarationOf(
  project: NfProjectEnvelope,
  name: string,
): { readonly modulePath: string; readonly declaration: NormNode } {
  const matches = project.files.flatMap((file) =>
    file.module.children
      .filter((declaration) => declarationLocalNames(declaration).includes(name))
      .map((declaration) => ({ modulePath: file.path, declaration })),
  );
  expect(matches, `one declaration named ${name}`).toHaveLength(1);
  return matches[0]!;
}

function manifestOwning(
  project: NfProjectEnvelope,
  names: readonly string[],
  entries: readonly string[],
  options: FixtureOptions = {},
): PartitionManifest {
  const declarations = names.map((name) => ({ name, ...declarationOf(project, name) }));
  const modulePaths = [...new Set(declarations.map((row) => row.modulePath))].sort();
  return {
    partitionId: "nf",
    projection: options.projection ?? "server",
    ownedModules: modulePaths.map((modulePath) => ({
      modulePath,
      moduleId: project.files.find((file) => file.path === modulePath)!.module.id,
    })),
    owned: declarations.map(({ name, modulePath, declaration }) => ({
      modulePath,
      localName: name,
      nodeId: declaration.id,
      cellKind: declaration.kind === "VarDecl" ? "state" : "definition",
    })),
    entries: entries.map((name) => ({
      entryId: name,
      modulePath: declarationOf(project, name).modulePath,
      exportName: name,
      callAbi: "linked-call/1" as const,
    })),
    externalPartitions: options.externalPartitions ?? [],
    partitionDependencyEdges: options.partitionDependencyEdges ?? [],
    environment: options.environment ?? [],
  };
}

/** Strict module grain: every module is a `"use server"` strict module (see `projectOf`). */
const STRICT = { interpreterProfile: "strict" } as const;

async function admit(
  sources: Readonly<Record<string, string>>,
  names: readonly string[],
  entries: readonly string[],
  options: FixtureOptions = {},
): Promise<ColdAdmitResult> {
  const project = await projectOf(sources);
  return coldAdmit(project, manifestOwning(project, names, entries, options), STRICT);
}

function expectReasons(result: ReturnType<typeof issuerQualify>): readonly string[] {
  expect(result.ok).toBe(false);
  return result.ok ? [] : result.diagnostics.map((diagnostic) => diagnostic.reason);
}

const INITIALIZER_EXTERNAL_TARGET = {
  kind: "same-image" as const,
  partitionId: "base",
};

const INVOCATION_EXTERNAL_TARGET = {
  kind: "same-image" as const,
  partitionId: "base",
};

async function qualifyExternalInvocation(body: string): Promise<ReturnType<typeof issuerQualify>> {
  const external: ExternalPartitionDependency = {
    localSlot: "base-later",
    importingModulePath: "app.tsx",
    localName: "later",
    target: INVOCATION_EXTERNAL_TARGET,
    exportName: "later",
    callAbi: "linked-call/1",
  };
  const admitted = await admit(
    {
      "app.tsx": `import { later } from "./tools";
export function entry(value) { ${body} }`,
      "tools.tsx": "export function later(value) { return value; }",
    },
    ["entry"],
    ["entry"],
    {
      externalPartitions: [external],
      partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
    },
  );
  expect(admitted.ok).toBe(true);
  if (!admitted.ok) return admitted;
  return issuerQualify(admitted);
}

function initializerExternalDependency(): ExternalPartitionDependency {
  return {
    localSlot: "base-helper",
    importingModulePath: "app.tsx",
    localName: "helper",
    target: INITIALIZER_EXTERNAL_TARGET,
    exportName: "helper",
    callAbi: "linked-call/1",
  };
}

async function qualifyExternalInitializer(
  source: string,
  names: readonly string[],
): Promise<ReturnType<typeof issuerQualify>> {
  const admitted = await admit(
    {
      "app.tsx": `import { helper } from "./tools";\n${source}`,
      "tools.tsx": "export function helper() { return 1; }",
    },
    names,
    ["entry"],
    {
      externalPartitions: [initializerExternalDependency()],
      partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
    },
  );
  expect(admitted.ok).toBe(true);
  if (!admitted.ok) return admitted;
  return issuerQualify(admitted);
}

describe("strict module qualification at the issuer", () => {
  it("classifies every closed NF kind explicitly", () => {
    expect(Object.keys(BOUNDED_NF_SERVER_V1_KIND_POSTURE).sort()).toEqual([...KINDS].sort());
  });

  it("refuses an owned Fragment before linked execution activation", async () => {
    const id = (digit: string): string => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const node = (
      kind: NormNode["kind"],
      nodeId: string,
      atoms: readonly string[] = [],
      children: readonly NormNode[] = [],
      exported?: true,
    ): NormNode =>
      nodeOf({
        kind,
        id: nodeId,
        atoms,
        children,
        ...(exported === true ? { exported: true as const } : {}),
      });

    const fragment = node("Fragment", id("1"), [], [node("JsxText", id("2"), ["child"])]);
    const component = node(
      "ComponentDecl",
      id("3"),
      ["Card"],
      [
        node("Missing", id("7")),
        node("Missing", id("7")),
        node("Block", id("4"), [], [node("Return", id("5"), [], [fragment])]),
        node("Missing", id("7")),
        node("Missing", id("7")),
        node("Missing", id("7")),
      ],
      true,
    );
    const module = node("Module", id("6"), [], [component]);
    const project: NfProjectEnvelope = {
      files: [{ path: "app.tsx", module, imports: [] }],
      exports: [{ name: "Card", modulePath: "app.tsx" }],
    };
    const partition: PartitionManifest = {
      partitionId: "nf",
      projection: "server",
      ownedModules: [{ modulePath: "app.tsx", moduleId: module.id }],
      owned: [
        {
          modulePath: "app.tsx",
          localName: "Card",
          nodeId: component.id,
          cellKind: "definition",
        },
      ],
      entries: [
        {
          entryId: "Card",
          modulePath: "app.tsx",
          exportName: "Card",
          callAbi: "linked-call/1",
        },
      ],
      externalPartitions: [],
      partitionDependencyEdges: [],
      environment: [],
    };
    const admitted = coldAdmit(project, partition, STRICT);
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    const result = issuerQualify(admitted);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          fault: "user",
          reason: "unsupported-construct",
          modulePath: "app.tsx",
          repair: {
            id: "choose-supported-execution-profile",
            params: expect.objectContaining({
              kind: "Fragment",
              nodeId: fragment.id,
            }),
          },
        }),
      ]),
    );
  });

  it("qualifies a strict server module under the shared profile", async () => {
    const admitted = await admit(
      { "app.tsx": "export function entry(value) { return value + 1; }" },
      ["entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({
      ok: true,
      execution: {
        recordId: admitted.record.id,
        profileId: "unified-interpreter/v1",
      },
    });
  });

  it("admits String() and Object.is at module initialization (#1012)", async () => {
    const qualify = async (source: string) => {
      const admitted = await admit({ "app.tsx": source }, ["label", "same", "entry"], ["entry"]);
      if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
      return issuerQualify(admitted);
    };
    expect(
      await qualify(`const label = String(1);
const same = Object.is(1, 1);
export function entry() { return [label, same]; }`),
    ).toMatchObject({ ok: true });
  });

  it("qualifies a generic ordinary Call without treating type arguments as operands", async () => {
    const project = await projectOf({
      "app.tsx": `const identity: <T>(value: T) => T = value => value;
export function entry() { return identity<number>(0); }`,
    });
    const calls: NormNode[] = [];
    const walk = (node: NormNode): void => {
      if (node.kind === "Call") calls.push(node);
      for (const child of node.children) walk(child);
    };
    walk(project.files[0]!.module);
    const generic = calls.find((call) => Call.is(call) && Call.typeArgCount(call) > 0);
    expect(generic).toBeDefined();
    if (!Call.is(generic!)) throw new Error("expected a Call");
    expect(Call.args(generic).map((child) => child.kind)).toEqual(["NumLit"]);
    expect(Call.typeArgs(generic).map((child) => child.kind)).toEqual(["TypeAnn"]);
    expect(Call.typeArgs(generic).map((child) => child.children[0]!.atoms[0])).toEqual(["number"]);

    const admitted = coldAdmit(
      project,
      manifestOwning(project, ["identity", "entry"], ["entry"]),
      STRICT,
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;
    expect(issuerQualify(admitted)).toMatchObject({ ok: true });
  });

  it("generic constructor initialization reads the constructor roster, not the type arguments", async () => {
    for (const [source, ok] of [
      ['new Map<string, MissingType>([["a", 7]])', true],
      ['new String<MissingType>("a")', true],
    ] as const) {
      const admitted = await admit(
        {
          "app.tsx": `const value = ${source}; export function entry() { return value; }`,
        },
        ["value", "entry"],
        ["entry"],
      );
      expect(admitted.ok).toBe(true);
      if (!admitted.ok) continue;
      expect(issuerQualify(admitted)).toMatchObject({ ok });
    }
  });

  it("refuses Await anywhere in a complete owned body", async () => {
    // Positions relaxed resumes refuse here too.
    for (const statement of [
      "return await 1;",
      "box.value = await 1;",
      "return new Date(await 1);",
      "return box?.toString(await 1);",
    ]) {
      const admitted = await admit(
        {
          "app.tsx": `export async function entry() {
  "use server";
  const box = { value: 0 };
  ${statement}
}`,
        },
        ["entry"],
        ["entry"],
      );
      expect(admitted.ok, statement).toBe(true);
      if (!admitted.ok) continue;

      expect(expectReasons(issuerQualify(admitted)), statement).toContain("unsupported-construct");
    }
  });

  it("refuses Yield anywhere in a complete owned body", async () => {
    const admitted = await admit(
      { "app.tsx": "function* gen() { yield 1; }\nexport function entry() { return gen(); }" },
      ["gen", "entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(expectReasons(issuerQualify(admitted))).toContain("unsupported-construct");
  });

  it("refuses property mutation of a frozen invocation input", async () => {
    const admitted = await admit(
      { "app.tsx": "export function entry(input) { input.value = 2; return input; }" },
      ["entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(expectReasons(issuerQualify(admitted))).toContain("unsupported-construct");
  });

  it.each([
    ["optional member", "input?.push(1);"],
    ["optional call", "input.push?.(1);"],
    ["static optional index", 'input?.["splice"](0, 1);'],
    ["nested member prefix", "input?.items.push(1);"],
    ["grouped member optional call", "(input.push)?.(1);"],
    ["grouped index optional call", '(input["push"])?.(1);'],
    ["terminated optional member outer call", "(input?.push)(1);"],
    ["terminated optional index outer call", '(input?.["push"])(1);'],
    ["terminated optional member optional call", "(input?.push)?.(1);"],
    ["terminated optional index optional call", '(input?.["push"])?.(1);'],
  ])("refuses %s mutation of a frozen invocation input", async (_label, mutation) => {
    const admitted = await admit(
      { "app.tsx": `export function entry(input) { ${mutation} return input; }` },
      ["entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({
      ok: false,
      diagnostics: [
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-construct",
          repair: {
            id: "choose-supported-execution-profile",
            params: expect.objectContaining({ kind: "frozen-input-mutation" }),
          },
        }),
      ],
    });
  });

  it("does not attribute a post-call mutation to the frozen input receiver", async () => {
    const admitted = await admit(
      { "app.tsx": "export function entry(input) { input?.slice().push(1); return input; }" },
      ["entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({ ok: true });
  });

  it("does not attribute a shadowing helper parameter to the outer frozen input", async () => {
    const admitted = await admit(
      {
        "app.tsx": `export function entry(input) {
  function helper(input) { input?.push(1); return input; }
  return helper([1]);
}`,
      },
      ["entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({ ok: true });
  });

  it("refuses a nested helper that mutates its captured frozen input", async () => {
    const admitted = await admit(
      {
        "app.tsx": `export function entry(input) {
  function helper() { input?.push(1); }
  helper();
  return input;
}`,
      },
      ["entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({
      ok: false,
      diagnostics: [
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-construct",
          repair: {
            id: "choose-supported-execution-profile",
            params: expect.objectContaining({ kind: "frozen-input-mutation" }),
          },
        }),
      ],
    });
  });

  it("does not treat a name read by a parameter default as a frozen input", async () => {
    const admitted = await admit(
      {
        "app.tsx": `const seen = [];
function read({ last = seen }) { seen.push(1); return last.length; }
export function entry(input) { return read(input); }`,
      },
      ["seen", "read", "entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({ ok: true });
  });

  it("keeps property mutation of an interpreter-local object supported", async () => {
    const admitted = await admit(
      {
        "app.tsx": `export function entry() {
  const local = { value: 1 };
  local.value = 2;
  return local.value;
}`,
      },
      ["entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({ ok: true });
  });

  it("does not attribute an ordinary function named push to the frozen input", async () => {
    const admitted = await admit(
      {
        "app.tsx": `export function entry(input) {
  const push = (value) => value;
  return push(input);
}`,
      },
      ["entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({ ok: true });
  });

  it("qualifies ordinary function expressions, switch, and optional chains for runtime", async () => {
    const admitted = await admit(
      {
        "app.tsx": `const choose = function choose(value) {
  switch (value?.kind) {
    case "again":
      return choose({ kind: "done", result: value?.result });
    default:
      return value?.result;
  }
};
export function entry(value) { return choose(value); }`,
      },
      ["choose", "entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({ ok: true });
  });

  it.each([
    {
      label: "async function declaration",
      source: "async function selected() { return 1; }",
      kind: "FuncDecl",
      flavor: "async",
    },
    {
      label: "generator function declaration",
      source: "function* selected() { yield 1; }",
      kind: "FuncDecl",
      flavor: "generator",
    },
    {
      label: "async-generator function declaration",
      source: "async function* selected() { yield 1; }",
      kind: "FuncDecl",
      flavor: "async-generator",
    },
    {
      label: "generator function expression",
      source: "const selected = function* () { yield 1; };",
      kind: "FunctionExpr",
      flavor: "generator",
    },
    {
      label: "async function expression",
      source: "const selected = async function () { return 1; };",
      kind: "FunctionExpr",
      flavor: "async",
    },
    {
      label: "async-generator function expression",
      source: "const selected = async function* () { yield 1; };",
      kind: "FunctionExpr",
      flavor: "async-generator",
    },
    {
      label: "async arrow",
      source: "const selected = async () => 1;",
      kind: "Arrow",
      flavor: "async",
    },
    {
      label: "for-await statement",
      source: "async function selected(values) { for await (const value of values) return value; }",
      kind: "ForOf",
      flavor: "await",
    },
  ])("refuses compiled-only $label during qualification", async ({ source, kind, flavor }) => {
    const admitted = await admit(
      {
        "app.tsx": `${source}\nexport function entry() { return 1; }`,
      },
      ["selected", "entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    const result = issuerQualify(admitted);
    expect(result).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-construct",
          repair: {
            id: "choose-supported-execution-profile",
            params: expect.objectContaining({
              reason: "unsupported-construct",
              kind,
              flavor,
            }),
          },
        }),
      ]),
    });
  });

  it("admits a switch and a loop reached during module initialization", async () => {
    const admitted = await admit(
      {
        "app.tsx": `let initialized = "other";
switch (initialized) { case "other": initialized = "ready"; break; }
for (let i = 0; i < 2; i++) { initialized = "looped"; }
export function entry() { return initialized; }`,
      },
      ["initialized", "entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;
    expect(issuerQualify(admitted)).toMatchObject({ ok: true });
  });

  it.each([
    {
      label: "an unbounded loop",
      source: `let initialized = "other";
while (true) { initialized = "ready"; }`,
      kind: "unbounded-initializer-loop",
    },
  ])("refuses $label reached during module initialization", async ({ source, kind }) => {
    const admitted = await admit(
      {
        "app.tsx": `${source}\nexport function entry() { return initialized; }`,
      },
      ["initialized", "entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    const result = issuerQualify(admitted);
    expect(result).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-construct",
          repair: {
            id: "choose-supported-execution-profile",
            params: expect.objectContaining({
              reason: "unsupported-construct",
              kind,
            }),
          },
        }),
      ]),
    });
  });

  describe("optional chains reached during module initialization", () => {
    async function qualifyInitializer(source: string, names: readonly string[]) {
      const admitted = await admit(
        {
          "app.tsx": `${source}\nexport function entry() { return initialized; }`,
        },
        [...names, "initialized", "entry"],
        ["entry"],
      );
      expect(admitted.ok).toBe(true);
      if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
      return issuerQualify(admitted);
    }
    function refusedKinds(result: ReturnType<typeof issuerQualify>): readonly unknown[] {
      expect(result.ok).toBe(false);
      return result.ok
        ? []
        : result.diagnostics.map((diagnostic) => diagnostic.repair?.params?.kind);
    }

    it.each([
      {
        label: "a member of an object literal",
        source: "const initialized = ({ value: 1 })?.value;",
        names: [],
      },
      {
        label: "an index of an object literal",
        source: 'const initialized = ({ value: 1 })?.["value"];',
        names: [],
      },
      {
        label: "an optional call of a known function",
        source: "function make() { return 1; }\nconst initialized = make?.();",
        names: ["make"],
      },
      {
        label: "an optional call short-circuited by a nullish callee",
        source: "let missing;\nconst initialized = missing?.();",
        names: ["missing"],
      },
      {
        label: "a method of an authored record",
        source: "const box = { run: () => 1 };\nconst initialized = box?.run();",
        names: ["box"],
      },
    ])("admits $label", async ({ source, names }) => {
      expect(await qualifyInitializer(source, names)).toMatchObject({ ok: true });
    });

    it("refuses the plain call a nullish short-circuit skips", async () => {
      // `missing?.()` above admits only because the call never runs.
      expect(
        refusedKinds(
          await qualifyInitializer("let missing;\nconst initialized = missing();", ["missing"]),
        ),
      ).toContain("ambiguous-initializer-call");
    });

    it.each([
      {
        label: "an ambiguous optional callee",
        source: `function first() { return 1; }
function second() { return 2; }
const condition = 1 < 2;
const selected = condition ? first : second;
const initialized = selected?.();`,
        names: ["first", "second", "condition", "selected"],
        kind: "ambiguous-initializer-call",
      },
      {
        label: "recursion through an optional call",
        source: "const initialized = (function recur() { return recur?.(); })();",
        names: [],
        kind: "recursive-initializer-call",
      },
    ])("still refuses $label", async ({ source, names, kind }) => {
      expect(refusedKinds(await qualifyInitializer(source, names))).toContain(kind);
    });

    // `choose()` runs only when `box` is not nullish. Each proved base takes its one branch and
    // calls one exact function; an unproved base joins both states, so `selected` is ambiguous.
    it.each([
      { base: "first", ok: true },
      { base: "null", ok: true },
      { base: "{ value: 1 }", ok: false },
    ])("joins the skipped and evaluated effects of a chain over $base", async ({ base, ok }) => {
      const result = await qualifyInitializer(
        `function first() { return 1; }
function second() { return 2; }
let selected = first;
function choose() { selected = second; return "value"; }
const box = ${base};
const read = box?.[choose()];
const initialized = [read, selected()];`,
        ["first", "second", "selected", "choose", "box", "read"],
      );
      if (ok) expect(result).toMatchObject({ ok: true });
      else expect(refusedKinds(result)).toContain("ambiguous-initializer-call");
    });

    // Each base below is not nullish at run time, so `choose()` runs and `selected` changes.
    it.each([
      {
        label: "a compound assignment",
        setup: "let box = null;\nbox += undefined;",
        names: ["box"],
      },
      {
        label: "a parameter after a spread argument",
        setup: "function pick(a, b) { return b; }\nconst box = pick(...[null, first]);",
        names: ["pick", "box"],
      },
    ])("does not prove a base nullish through $label", async ({ setup, names }) => {
      const result = await qualifyInitializer(
        `function first() { return 1; }
function second() { return 2; }
let selected = first;
function choose() { selected = second; return "value"; }
${setup}
const read = box?.[choose()];
const initialized = [read, selected()];`,
        ["first", "second", "selected", "choose", ...names, "read"],
      );
      expect(refusedKinds(result)).toContain("ambiguous-initializer-call");
    });
  });

  it("refuses an NF module cycle before an admitted handle can exist", async () => {
    const admitted = await admit(
      {
        "a.tsx": `import { b } from "./b";
export function a() { return b(); }`,
        "b.tsx": `import { a } from "./a";
export function b() { return a(); }`,
      },
      ["a", "b"],
      ["a"],
    );

    expect(admitted).toMatchObject({
      ok: false,
      diagnostics: [{ code: "KST_EXECUTION_PROFILE_UNSUPPORTED", reason: "dependency-cycle" }],
    });
  });

  it("refuses an NF-to-ESM partition cycle before an admitted handle can exist", async () => {
    const target = {
      kind: "same-image" as const,
      partitionId: "base",
    };
    const external: ExternalPartitionDependency = {
      localSlot: "base-helper",
      importingModulePath: "app.tsx",
      localName: "helper",
      target,
      exportName: "helper",
      callAbi: "linked-call/1",
    };
    const admitted = await admit(
      {
        "app.tsx": `import { helper } from "./tools";
export function entry(value) { return helper(value); }`,
        "tools.tsx": "export function helper(value) { return value + 1; }",
      },
      ["entry"],
      ["entry"],
      {
        externalPartitions: [external],
        partitionDependencyEdges: [
          { fromPartitionId: "nf", toPartitionId: "base" },
          { fromPartitionId: "base", toPartitionId: "nf" },
        ],
      },
    );

    expect(admitted).toMatchObject({
      ok: false,
      diagnostics: [{ code: "KST_EXECUTION_PROFILE_UNSUPPORTED", reason: "dependency-cycle" }],
    });
  });

  it("does not execute a bare internal function value retained by an initializer", async () => {
    const result = await qualifyExternalInitializer(
      `function initialize() { return helper(); }
const selected = initialize;
export function entry() { return selected(); }`,
      ["initialize", "selected", "entry"],
    );

    expect(result).toMatchObject({ ok: true });
  });

  it("qualifies an anonymous FunctionExpr IIFE during initialization", async () => {
    const admitted = await admit(
      {
        "app.tsx": `const initialized = (function () { return 1; })();
export function entry() { return initialized; }`,
      },
      ["initialized", "entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({ ok: true });
  });

  it("retains a named FunctionExpr self-binding during initializer analysis", async () => {
    const admitted = await admit(
      {
        "app.tsx": `const initialized = (function recur() { return recur(); })();
export function entry() { return initialized; }`,
      },
      ["initialized", "entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({
      ok: false,
      diagnostics: [
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-construct",
          repair: {
            id: "choose-supported-execution-profile",
            params: expect.objectContaining({ kind: "recursive-initializer-call" }),
          },
        }),
      ],
    });
  });

  it("keeps a parameter default in the parameter lexical environment", async () => {
    const result = await qualifyExternalInitializer(
      `function initialize(helper = helper()) {
  return 1;
}
const initialized = initialize();
export function entry() { return helper() + initialized; }`,
      ["initialize", "initialized", "entry"],
    );

    const reasons = expectReasons(result);
    expect(reasons).toContain("unsupported-construct");
    expect(reasons).not.toContain("unsupported-external-binding");
  });

  it("does not execute a callback merely passed to an inert internal function", async () => {
    const result = await qualifyExternalInitializer(
      `function initialize() { return helper(); }
function inert(callback) { return 1; }
const initialized = inert(initialize);
export function entry() { return initialized; }`,
      ["initialize", "inert", "initialized", "entry"],
    );

    expect(result).toMatchObject({ ok: true });
  });

  it("does not execute an internal closure merely returned during initialization", async () => {
    const result = await qualifyExternalInitializer(
      `function initialize() { return helper(); }
function choose() { return initialize; }
const selected = choose();
export function entry() { return selected(); }`,
      ["initialize", "choose", "selected", "entry"],
    );

    expect(result).toMatchObject({ ok: true });
  });

  it("does not follow authority in a statically unreachable initializer branch", async () => {
    const result = await qualifyExternalInitializer(
      `function initialize() {
  if (false) return helper();
  return 1;
}
const initialized = initialize();
export function entry() { return initialized; }`,
      ["initialize", "initialized", "entry"],
    );

    expect(result).toMatchObject({ ok: true });
  });

  it("refuses state-changing recursive initializer re-entry", async () => {
    const result = await qualifyExternalInitializer(
      `let flag = false;
function initialize() {
  if (flag) return helper();
  flag = true;
  return initialize();
}
const initialized = initialize();
export function entry() { return helper() + initialized; }`,
      ["flag", "initialize", "initialized", "entry"],
    );

    expect(result.ok).toBe(false);
  });

  it("refuses an ambiguous conditional initializer callee with a coded diagnostic", async () => {
    const admitted = await admit(
      {
        "app.tsx": `function first() { return 1; }
function second() { return 2; }
const condition = 1 < 2;
const selected = condition ? first : second;
const initialized = selected();
export function entry() { return initialized; }`,
      },
      ["first", "second", "condition", "selected", "initialized", "entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(expectReasons(issuerQualify(admitted))).toContain("unsupported-construct");
  });

  it("retains the zero-iteration path of an ambiguous while initializer", async () => {
    const result = await qualifyExternalInitializer(
      `function risky() { return helper(); }
function inert() { return 1; }
let selected = risky;
while (Math.max(0, 0)) { selected = inert; }
const initialized = selected();
export function entry() { return initialized; }`,
      ["risky", "inert", "selected", "initialized", "entry"],
    );

    expect(result.ok).toBe(false);
  });

  it("retains the zero-iteration path of an ambiguous for-of initializer", async () => {
    const result = await qualifyExternalInitializer(
      `function risky() { return helper(); }
function inert() { return 1; }
let selected = risky;
const values = false ? [1] : [];
for (const value of values) { selected = inert; }
const initialized = selected();
export function entry() { return initialized; }`,
      ["risky", "inert", "selected", "values", "initialized", "entry"],
    );

    expect(result.ok).toBe(false);
  });

  it("binds a catch parameter lexically during initialization", async () => {
    const result = await qualifyExternalInitializer(
      `let initialized = 0;
try {
  throw ((value) => value);
} catch (helper) {
  initialized = helper(1);
}
export function entry() { return helper() + initialized; }`,
      ["initialized", "entry"],
    );

    expect(result).toMatchObject({ ok: true });
  });

  it("keeps a conditional initializer callee exact when both branches are identical", async () => {
    const admitted = await admit(
      {
        "app.tsx": `function initialize() { return 1; }
const condition = 1 < 2;
const selected = condition ? initialize : initialize;
const initialized = selected();
export function entry() { return initialized; }`,
      },
      ["initialize", "condition", "selected", "initialized", "entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({ ok: true });
  });

  it("keeps deterministic stdlib member calls supported during initialization", async () => {
    const admitted = await admit(
      {
        "app.tsx": `const initialized = Math.max(1, 2);
export function entry() { return initialized; }`,
      },
      ["initialized", "entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({ ok: true });
  });

  it("admits a destructured initializer callee as the member read it binds", async () => {
    // `selected` binds what `[initialize][0]` reads: a member of an array the analysis does not
    // track, which holds only callables handed to the host. Its call is a host call.
    const admitted = await admit(
      {
        "app.tsx": `function initialize() { return 1; }
const [selected] = [initialize];
const initialized = selected();
export function entry() { return initialized; }`,
      },
      ["initialize", "selected", "initialized", "entry"],
      ["entry"],
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({ ok: true });
  });

  it("does not follow a shadowed external name from a module initializer", async () => {
    const target = {
      kind: "same-image" as const,
      partitionId: "base",
    };
    const external: ExternalPartitionDependency = {
      localSlot: "base-helper",
      importingModulePath: "app.tsx",
      localName: "helper",
      target,
      exportName: "helper",
      callAbi: "linked-call/1",
    };
    const admitted = await admit(
      {
        "app.tsx": `import { helper } from "./tools";
const initialized = ((helper) => helper(1))((value) => value);
export function entry(value) { return helper(value) + initialized; }`,
        "tools.tsx": "export function helper(value) { return value + 1; }",
      },
      ["initialized", "entry"],
      ["entry"],
      {
        externalPartitions: [external],
        partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
      },
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({ ok: true });
  });

  it("qualifies a supported async ESM call without awaiting or wrapping its Promise", async () => {
    const target = {
      kind: "same-image" as const,
      partitionId: "base",
    };
    const external: ExternalPartitionDependency = {
      localSlot: "base-helper",
      importingModulePath: "app.tsx",
      localName: "helper",
      target,
      exportName: "helper",
      callAbi: "linked-call/1",
    };
    const admitted = await admit(
      {
        "app.tsx": `import { helper } from "./tools";
export function entry(value) { return helper(value); }`,
        "tools.tsx": "export function helper(value) { return value + 1; }",
      },
      ["entry"],
      ["entry"],
      {
        externalPartitions: [external],
        partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
      },
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;

    expect(issuerQualify(admitted)).toMatchObject({ ok: true });
  });

  it.each([
    ["direct then", "return later(value).then((next) => next + 1);", "then"],
    [
      "aliased then",
      "const pending = later(value); return pending.then((next) => next + 1);",
      "then",
    ],
    [
      "string-indexed then",
      'const pending = later(value); return pending["then"]((next) => next + 1);',
      "then",
    ],
    ["direct catch", "return later(value).catch((next) => next + 1);", "catch"],
    ["direct finally", "return later(value).finally((next) => next + 1);", "finally"],
    [
      "optional member then",
      "const pending = later(value); return pending?.then((next) => next + 1);",
      "then",
    ],
    [
      "optional index then",
      'const pending = later(value); return pending?.["then"]((next) => next + 1);',
      "then",
    ],
    [
      "optional call then",
      "const pending = later(value); return pending.then?.((next) => next + 1);",
      "then",
    ],
    ...(["then", "catch", "finally"] as const).flatMap((member) => [
      [
        `grouped ${member} member optional call`,
        `const pending = later(value); return (pending.${member})?.((next) => next + 1);`,
        member,
      ],
      [
        `grouped ${member} index optional call`,
        `const pending = later(value); return (pending["${member}"])?.((next) => next + 1);`,
        member,
      ],
      [
        `terminated optional ${member} member outer call`,
        `const pending = later(value); return (pending?.${member})((next) => next + 1);`,
        member,
      ],
      [
        `terminated optional ${member} index outer call`,
        `const pending = later(value); return (pending?.["${member}"])((next) => next + 1);`,
        member,
      ],
      [
        `terminated optional ${member} member optional call`,
        `const pending = later(value); return (pending?.${member})?.((next) => next + 1);`,
        member,
      ],
      [
        `terminated optional ${member} index optional call`,
        `const pending = later(value); return (pending?.["${member}"])?.((next) => next + 1);`,
        member,
      ],
    ]),
  ])("refuses an NF-authored %s continuation", async (_label, body, member) => {
    const result = await qualifyExternalInvocation(body);

    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-construct",
          repair: {
            id: "choose-supported-execution-profile",
            params: {
              reason: "unsupported-construct",
              kind: "promise-continuation",
              member,
            },
          },
        },
      ],
    });
  });

  it.each([
    ["unrelated member call", "later(value); return value.map((next) => next + 1);"],
    ["synchronous ESM composition", "return later(value) + 1;"],
    ["direct Promise pass-through", "return later(value);"],
    ["ESM-invoked NF callback", "return later((next) => next + 1);"],
    ["uninvoked continuation member", "const pending = later(value); return pending?.then;"],
    [
      "ordinary function named then",
      "later(value); const then = (next) => next; return then(value);",
    ],
  ])("keeps %s supported", async (_label, body) => {
    expect(await qualifyExternalInvocation(body)).toMatchObject({ ok: true });
  });
});

// ── Issuer qualification split ──────────────────────────────────

interface CorpusCase {
  readonly name: string;
  readonly sources: readonly IssuerSource[];
  readonly options?: IssuerCaseOptions;
}

const one = (path: string, source: string): readonly IssuerSource[] => [{ path, source }];

/** Module-local, cross-module, profile and host refusals of the shared profile, and admitted records. */
const ISSUER_CORPUS: readonly CorpusCase[] = [
  {
    name: "relaxed component",
    sources: one("app.tsx", "export function App() { return <div>hi</div>; }"),
    options: { projection: "client" },
  },
  {
    name: "fragment as an intrinsic child",
    sources: one("app.tsx", "export function App() { return <div><>x</></div>; }"),
    options: { projection: "client" },
  },
  {
    name: "children attribute",
    sources: one("app.tsx", 'export function App() { return <div children={"x"} />; }'),
    options: { projection: "client" },
  },
  {
    name: "JSX let confidence",
    sources: one(
      "app.tsx",
      'export function View() { let label = "a"; return <b class={label}>{label}</b>; }',
    ),
    options: { projection: "client" },
  },
  {
    name: "unknown global",
    sources: one("m.ts", "export function f() { return Buffer; }"),
    options: { projection: "client" },
  },
  {
    name: "await position",
    sources: one(
      "m.ts",
      'export async function run(p: Promise<number>) { "use server"; const box = { value: 0 }; box.value = await p; return box; }',
    ),
  },
  {
    name: "strict input mutation",
    sources: one(
      "m.ts",
      '"use server"; "use strict-profile"; export function f(x: { a: number }) { x.a = 1; return x.a; }',
    ),
  },
  {
    name: "strict promise continuation",
    sources: one(
      "m.ts",
      '"use server"; "use strict-profile"; import { find } from "karst/db"; export function f(q: { c: string }) { return find(q).then((v: unknown) => v); }',
    ),
  },
  {
    name: "strict free name",
    sources: one(
      "m.ts",
      '"use server"; "use strict-profile"; export function f() { return Buffer; }',
    ),
  },
  {
    name: "strict client placement",
    sources: one("m.ts", '"use strict-profile"; export function v() { return 1; }'),
    options: { projection: "client" },
  },
  {
    name: "strict JSX",
    sources: one("m.tsx", '"use strict-profile"; export function V() { return <b>x</b>; }'),
    options: { projection: "client" },
  },
  {
    name: "conflicting directives",
    sources: one(
      "m.ts",
      '"use server"; "use strict-profile"; "use relaxed"; export function f() { return 1; }',
    ),
  },
  {
    name: "initializer switch",
    sources: one("m.ts", "export const v = (() => { switch (1) { default: return 1; } })();"),
    options: { projection: "client" },
  },
  {
    name: "ambiguous initializer callee",
    sources: one(
      "m.ts",
      "function a() { return 1; } function b() { return 2; } export const pick = Math.random() > 0.5 ? a : b; export const v = pick();",
    ),
    options: { projection: "client" },
  },
  {
    name: "initializer loop",
    sources: one("m.ts", "let i = 0; while (i < 3) { i = i + 1; } export const n = i;"),
    options: { projection: "client" },
  },
  {
    name: "throwing initializer callee in another module",
    sources: [
      { path: "helper.ts", source: 'export function make() { throw new Error("x"); }' },
      { path: "main.ts", source: 'import { make } from "./helper"; export const v = make();' },
    ],
    options: { projection: "client" },
  },
  {
    name: "cross-host call at client initialization",
    sources: [
      {
        path: "server.ts",
        source: '"use server"; export async function save(n: number) { return n; }',
      },
      {
        path: "client.ts",
        source: 'import { save } from "./server"; export const initial = save(1);',
      },
    ],
    options: { projection: "client" },
  },
  {
    name: "strict-to-relaxed call without a grant",
    sources: [
      {
        path: "strict.ts",
        source:
          '"use server"; "use strict-profile"; import { increment } from "./helper"; export function strictRun() { return increment(); }',
      },
      {
        path: "helper.ts",
        source: "let count = 0; export function increment() { count += 1; return count; }",
      },
    ],
  },
  {
    name: "external ESM call and a library binding",
    sources: [
      {
        path: "relaxed.ts",
        source:
          '"use server"; import { read } from "native-kit"; import { nativeRead } from "./native"; export function relaxedRun() { return read() + nativeRead(1); }',
      },
      {
        path: "native.ts",
        source: '"use esm"; export function nativeRead(n: number) { return n; }',
      },
    ],
    options: { external: ["native.ts"] },
  },
  {
    name: "inline server site in a strict module",
    sources: one(
      "strict.ts",
      '"use server"; "use strict-profile"; export function run(value: number) { return (async (v: number) => { "use server"; return v; })(value); }',
    ),
    options: { sourceOwner: "program" },
  },
  {
    name: "mixed module, client projection",
    sources: one(
      "panel.tsx",
      'export async function save(n: number) { "use server"; return n; }\nexport function Panel() { return <button onClick={() => save(1)}>x</button>; }',
    ),
    options: { projection: "client" },
  },
  {
    name: "mixed module, server projection",
    sources: one(
      "panel.tsx",
      'export async function save(n: number) { "use server"; return n; }\nexport function Panel() { return <button onClick={() => save(1)}>x</button>; }',
    ),
  },
  {
    name: "initializer reads through imports",
    sources: [
      {
        path: "a.ts",
        source: "export const base = 1; export function inc(n: number) { return n + base; }",
      },
      { path: "b.ts", source: 'import { inc } from "./a"; export const v = inc(1);' },
      { path: "c.ts", source: "export const unrelated = 2;" },
    ],
    options: { projection: "client" },
  },
];

async function prepared(c: CorpusCase): Promise<PreparedIssuerCase> {
  const result = await prepareIssuerCase(c.sources, c.options);
  if (!result.ok)
    throw new Error(`${c.name}: preparation refused ${JSON.stringify(result.diagnostics)}`);
  return result;
}

describe("issuer qualification split", () => {
  it("refuses a cycle an edited unit's new import edge closes before any record exists: hosts do not re-check cycles", async () => {
    const b = {
      path: "b.ts",
      source: 'import { a } from "./a"; export function b() { return a(); }',
    };
    const forward = await prepared({
      name: "forward",
      sources: [{ path: "a.ts", source: "export function a() { return 1; }" }, b],
      options: { projection: "client" },
    });
    expect(issuerOf(forward).ok).toBe(true);
    const cyclic = await prepareIssuerCase(
      [{ path: "a.ts", source: 'import { b } from "./b"; export function a() { return b(); }' }, b],
      { projection: "client" },
    );
    expect(cyclic).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "dependency-cycle",
          modulePath: "a.ts",
        },
      ],
    });
  });

  it("raises module and record refusals by unit checks and composition, cold", async () => {
    let refusedCases = 0;
    for (const c of ISSUER_CORPUS) {
      const p = await prepared(c);
      const issuer = issuerOf(p);
      if (!issuer.ok) refusedCases += 1;
      // The issuer's execution has the id a host composes from the issuer's bytes.
      const host = hostComposeOf(p);
      if (issuer.ok && host.ok)
        expect(issuer.execution.executionId, c.name).toBe(host.execution.executionId);
    }
    // The corpus exercises refusals, not only admitted records.
    expect(refusedCases).toBeGreaterThan(ISSUER_CORPUS.length / 2);
  });

  it("admits this in a relaxed module and refuses it in a strict one", async () => {
    const source = "export const self = function () { return this; };";
    const relaxed = await prepared({
      name: "relaxed this",
      sources: one("m.ts", `"use server"; ${source}`),
    });
    expect(issuerOf(relaxed).ok).toBe(true);
    const strict = await prepared({
      name: "strict this",
      sources: one("m.ts", `"use server"; "use strict-profile"; ${source}`),
    });
    expect(issuerOf(strict)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-construct",
          repair: {
            id: "choose-supported-execution-profile",
            params: { reason: "unsupported-construct", kind: "This", directive: "use relaxed" },
          },
        },
      ],
    });
  });

  it("admits a class in a relaxed module and refuses it in a strict one, naming the relaxed profile", async () => {
    const source = `export class Counter extends Error {
  static readonly kind = "counter";
  n = 0;
  constructor(message: string) { super(message); }
  get doubled(): number { return this.n * 2; }
  increment() { return super.toString() + ++this.n; }
}
export function make() { return new Counter("m").increment(); }`;
    const relaxed = await prepared({
      name: "relaxed class",
      sources: one("m.ts", `"use server"; ${source}`),
    });
    expect(issuerOf(relaxed).ok).toBe(true);
    const strict = await prepared({
      name: "strict class",
      sources: one("m.ts", `"use server"; "use strict-profile"; ${source}`),
    });
    const issuer = issuerOf(strict);
    expect(issuer.ok).toBe(false);
    if (issuer.ok) return;
    const kinds = issuer.diagnostics.map((diagnostic) => {
      expect(diagnostic).toMatchObject({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-construct",
        repair: {
          id: "choose-supported-execution-profile",
          params: { reason: "unsupported-construct", directive: "use relaxed" },
        },
      });
      return (diagnostic.repair.params as { kind: string }).kind;
    });
    expect(new Set(kinds)).toEqual(
      new Set(["ClassDecl", "ClassField", "ClassMethod", "ClassConstructor", "Super", "This"]),
    );
  });

  it("admits #private members and computed keys in a relaxed module and refuses them in a strict one", async () => {
    const source = `export class Store {
  #items: number[] = [];
  static #made = 0;
  get #size(): number { return this.#items.length; }
  #push(n: number) { this.#items.push(n); }
  [Symbol.iterator]() { return this.#items[Symbol.iterator](); }
  [Symbol.asyncIterator] = undefined;
  constructor() { Store.#made++; }
  async load(p: Promise<number[]>) { this.#items = await p; this.#push(this.#size); return Store.#made; }
  static async size(p: Promise<Store>) { return (await p).#size + (await p).#items.length; }
}
export function make() { return new Store(); }`;
    const relaxed = await prepared({
      name: "relaxed private and computed members",
      sources: one("m.ts", `"use server"; ${source}`),
    });
    expect(issuerOf(relaxed).ok).toBe(true);
    const strict = await prepared({
      name: "strict private and computed members",
      sources: one("m.ts", `"use server"; "use strict-profile"; ${source}`),
    });
    const issuer = issuerOf(strict);
    expect(issuer.ok).toBe(false);
    if (issuer.ok) return;
    // Each kind refuses naming the relaxed profile, which runs it.
    for (const kind of ["PrivateMember", "ClassComputedField", "ClassComputedMethod"])
      expect(issuer.diagnostics, kind).toContainEqual(
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          repair: expect.objectContaining({
            params: expect.objectContaining({ kind, directive: "use relaxed" }),
          }),
        }),
      );
  });

  // A private field and a computed-key field initialize per instance, as a public field does; a
  // private member reads as a member of its object.
  it.each([
    ["a public field", "x = f();", "this.g();", "g = () => 1;"],
    ["a private field", "#x = f();", "this.#g();", "#g = () => 1;"],
    ["a computed-key field", "[Symbol.iterator] = f();", "this.g();", "g = () => 1;"],
  ])(
    "module initialization analyses %s initializer of a constructed class",
    async (_label, field, call, callee) => {
      const refused = await prepared({
        name: `initializer ${_label}`,
        sources: one(
          "m.ts",
          `"use server";
const f = undefined;
class A { ${field} }
export const a = new A();
export function read() { return a; }`,
        ),
      });
      expect(issuerOf(refused)).toMatchObject({
        ok: false,
        diagnostics: [
          {
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
            localName: "f",
            repair: { params: { kind: "ambiguous-initializer-call" } },
          },
        ],
      });
      const admitted = await prepared({
        name: `initializer ${_label} call`,
        sources: one(
          "m.ts",
          `"use server";
class B { ${callee} constructor() { ${call} } }
export const b = new B();
export function read() { return b; }`,
        ),
      });
      expect(issuerOf(admitted).ok).toBe(true);
    },
  );

  it("module initialization constructs a class: fields, constructor and an authored or standard super run", async () => {
    const ok = await prepared({
      name: "initializer constructs",
      sources: one(
        "m.ts",
        `"use server";
class Base { n = 1; }
class Store extends Base { items = new Map(); constructor() { super(); this.n += 1; } }
class Failure extends Error { constructor(message: string) { super(message); } }
class Plain extends Base {}
export const store = new Store();
export const failure = new Failure("m");
export const plain = new Plain();
export function read() { return store.n; }`,
      ),
    });
    expect(issuerOf(ok).ok).toBe(true);
    // The constructor body runs: its call of a value the analysis cannot resolve refuses.
    const constructorCall = await prepared({
      name: "initializer constructor call",
      sources: one(
        "m.ts",
        `"use server";
const f = undefined;
class A { constructor() { f(); } }
export const a = new A();
export function read() { return a; }`,
      ),
    });
    expect(issuerOf(constructorCall)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          localName: "f",
          repair: { params: { kind: "ambiguous-initializer-call" } },
        },
      ],
    });
    // A class called without `new` throws its native TypeError.
    const call = await prepared({
      name: "initializer class call",
      sources: one(
        "m.ts",
        `"use server";
class A {}
export const a = A();
export function read() { return a; }`,
      ),
    });
    expect(issuerOf(call)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          localName: "A",
          repair: { params: { kind: "ambiguous-initializer-call" } },
        },
      ],
    });
  });

  it.each([
    ["directly", "const boxed = new Box(install);"],
    [
      "through super",
      "class Sub extends Box { constructor(f: () => void) { super(f); } }\nconst boxed = new Sub(install);",
    ],
  ])("a constructor's returned object reaches the host %s", async (_label, construct) => {
    const p = await prepared({
      name: `constructor return ${_label}`,
      sources: one(
        "m.ts",
        `let fn: (() => void) | null = null;
function install() { fn = () => {}; }
class Box { constructor(f: () => void) { return f; } }
${construct}
Array.from([1], boxed as never);
export const r = fn?.();`,
      ),
      options: { projection: "client" },
    });
    expect(issuerOf(p)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          repair: {
            params: { kind: "ambiguous-initializer-call", hostWrittenBinding: "fn" },
          },
        },
      ],
    });
  });

  it("construction uses the heritage value the class declaration read", async () => {
    const p = await prepared({
      name: "heritage at declaration",
      sources: one(
        "m.ts",
        `const g = undefined;
class A {}
class D { constructor() { g(); } }
let B = A;
class C extends B {}
B = D;
export const c = new C();`,
      ),
      options: { projection: "client" },
    });
    expect(issuerOf(p).ok).toBe(true);
  });

  it("admits relaxed generator methods and refuses an async generator method by its flavor", async () => {
    const method = (source: string) =>
      prepared({
        name: `relaxed method ${source}`,
        sources: one(
          "m.ts",
          `"use server"; class Bag { ${source} } export function make() { return new Bag(); }`,
        ),
      });
    expect(issuerOf(await method("*items() { yield 1; }")).ok).toBe(true);
    expect(issuerOf(await method("*[Symbol.iterator]() { yield 1; }")).ok).toBe(true);
    expect(issuerOf(await method("*#items() { yield 1; }")).ok).toBe(true);
    expect(issuerOf(await method("async *items() { yield 1; }"))).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-construct",
          repair: {
            id: "choose-supported-execution-profile",
            params: expect.objectContaining({ kind: "FunctionExpr", flavor: "async-generator" }),
          },
        }),
      ]),
    });
  });

  it("admits yield at statement level and as a return operand, also under a type-only wrapper; any other position refuses yield-position", async () => {
    const generator = (body: string) =>
      prepared({
        name: `yield ${body}`,
        sources: one(
          "m.ts",
          `const o = { x: 0 }; function f(v) { return v; }
export function* run(v) { let a; ${body} }`,
        ),
        options: { projection: "client" },
      });
    for (const body of [
      "yield v;",
      "yield;",
      "yield* [v];",
      "const x = yield v;",
      "const [y] = yield v;",
      "a = yield v;",
      "if (v) { yield 1; } for (const i of [1]) { yield i; }",
      "try { yield 1; } finally { yield 2; }",
      "switch (v) { case 1: { const z = yield 1; } }",
      "const q = { *[Symbol.iterator]() { yield 1; } }; for (const x of q) { yield x; }",
      "return yield v;",
      "return yield;",
      // A type-only wrapper around the yield (TypeScript types a yield's result as `any`).
      "const t = (yield v) as number;",
      "const u = (yield v)!;",
      "a = (yield v) as number;",
      "return (yield v) as number;",
    ])
      expect(issuerOf(await generator(body)), body).toMatchObject({ ok: true });
    for (const body of [
      "f(yield v);",
      "return (yield v) + 1;",
      "const s = ((yield v) as number) + 1;",
      "o.x = yield v;",
      "[a] = yield v;",
      "a += yield v;",
      "if (yield v) {}",
      "const s = (yield v) + 1;",
    ])
      expect(issuerOf(await generator(body)), body).toMatchObject({
        ok: false,
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
            reason: "unsupported-construct",
            repair: {
              id: "choose-supported-execution-profile",
              params: expect.objectContaining({
                kind: "yield-position",
                replacement: "hoist-yield-into-const",
              }),
            },
          }),
        ]),
      });
  });

  it("analyses a module-scope generator call as a host-held callable that runs nothing", async () => {
    const p = await prepared({
      name: "generator initializer",
      sources: one(
        "m.ts",
        `let seen = 0;
function* items(n) { seen = n; yield n; }
const first = items(1);
const values = [...items(2)];
class Q { *items() { yield 1; } }
Q.prototype[Symbol.iterator] = Q.prototype.items;
const fromClass = [...new Q()];
export function read() { return [seen, first, values, fromClass]; }`,
      ),
      options: { projection: "client" },
    });
    expect(issuerOf(p)).toMatchObject({ ok: true });
  });

  it("raises strict and profile refusals in the unit alone, before composition", async () => {
    for (const name of [
      "strict input mutation",
      "strict client placement",
      "conflicting directives",
    ]) {
      const p = await prepared(ISSUER_CORPUS.find((c) => c.name === name)!);
      const issuer = issuerOf(p);
      expect(issuer.ok, name).toBe(false);
      // Every refusal of the qualification came from the unit checks for these modules.
      const local = [...p.prepared.units.values()].flatMap((unit) => {
        const result = qualifyNfUnitAtIssuer({ unit, profile: p.prepared.record.profile });
        return result.ok ? [] : result.diagnostics;
      });
      expect(verdictOf({ ok: false, diagnostics: local }), name).toEqual(verdictOf(issuer));
    }
  });

  it("reuses a unit's facts by unit id and profile header", async () => {
    // The facts map is process-wide: names no other case uses keep these unit ids new.
    const sources = (unrelated: number): readonly IssuerSource[] => [
      {
        path: "a.ts",
        source:
          "export const factsBase = 1; export function factsInc(n: number) { return n + factsBase; }",
      },
      {
        path: "b.ts",
        source: 'import { factsInc } from "./a"; export const factsV = factsInc(1);',
      },
      { path: "c.ts", source: `export const factsUnrelated = ${String(unrelated)};` },
    ];
    const c = { name: "facts by unit id", options: { projection: "client" as const } };
    const first = issuerOf(await prepared({ ...c, sources: sources(2) }));
    if (!first.ok) throw new Error(JSON.stringify(first.diagnostics));
    expect(first.units).toEqual({ checked: ["a.ts", "b.ts", "c.ts"], reused: [] });
    const edited = await prepared({ ...c, sources: sources(3) });
    // No retained state is named: the facts are found by unit id.
    const second = issuerOf(edited);
    expect(second.units).toEqual({ checked: ["c.ts"], reused: ["a.ts", "b.ts"] });
    expect(verdictOf(second)).toEqual(verdictOf(issuerOf(edited, first.state)));
    // Another profile header checks the unit again; the same header then reuses it.
    const unit = edited.prepared.units.get("a.ts")!;
    const header = { ...edited.prepared.record.profile, sourceOwner: "program" as const };
    expect(qualifyNfUnitAtIssuer({ unit, profile: header }).reused).toBe(false);
    expect(qualifyNfUnitAtIssuer({ unit, profile: { ...header } }).reused).toBe(true);
  });

  // A record `updateNfRecord` derived from the predecessor's is qualified by change: only its
  // changed units are visited, and the others' facts and refusals are the predecessor state's.
  it("visits only a derived record's changed units, carrying unchanged refusals, warm equal to cold", async () => {
    const sources = (k: number, write: boolean): readonly IssuerSource[] => [
      {
        path: "a.ts",
        source:
          "export const byChangeBase = 1; export function byChangeInc(n: number) { return n + byChangeBase; }",
      },
      {
        path: "b.ts",
        source: 'import { byChangeInc } from "./a"; export const byChangeV = byChangeInc(1);',
      },
      { path: "c.ts", source: `export const byChangeK = ${String(k)};` },
      {
        path: "d.ts",
        source: `"use server"; "use strict-profile"; export function byChangeF(x: { a: number }) { ${write ? "x.a = 1; " : ""}return x.a; }`,
      },
    ];
    const caseOf = (k: number, write: boolean) =>
      prepared({ name: "by change", sources: sources(k, write) });
    const outcome = (result: ReturnType<typeof issuerOf>) =>
      result.ok ? result.execution.executionId : result.diagnostics;
    let previous = await caseOf(0, false);
    const first = issuerOf(previous).state!;
    let state = first;
    for (const [step, k, write, visited] of [
      ["unit body", 1, false, ["c.ts"]],
      ["unit refused", 1, true, ["d.ts"]],
      ["another unit after the refusal", 2, true, ["c.ts"]],
      ["refusal repaired", 2, false, ["d.ts"]],
    ] as const) {
      const next = successorCase(previous, await caseOf(k, write));
      const warm = counting(() => issuerOf(next, state));
      expect(warm.calls("nf.issuer-qualification.by-change-declined"), step).toBe(0);
      expect(warm.calls("nf.issuer-compose.units"), step).toBe(visited.length);
      expect([...warm.value.units.checked, ...warm.value.units.reused], step).toEqual(visited);
      expect(warm.value.ok, step).toBe(!write);
      expect(outcome(warm.value), step).toEqual(outcome(issuerOf(next)));
      previous = next;
      state = warm.value.state!;
    }
    // A state of another record than the derived record's predecessor is declined: every unit is
    // visited, with the same outcome.
    const next = successorCase(previous, await caseOf(3, false));
    const declined = counting(() => issuerOf(next, first));
    expect(declined.calls("nf.issuer-qualification.by-change-declined")).toBe(1);
    expect(declined.calls("nf.issuer-compose.units")).toBe(4);
    expect(outcome(declined.value)).toEqual(outcome(issuerOf(next)));
  });

  // Roster changes by change: a unit added before others in path order, a refused unit removed
  // while another changes, several units removed at once; each equals cold (the assert compares
  // every carried unit's checks run again), with or without coverage.
  it("qualifies added and removed units by change, warm equal to cold, with coverage", async () => {
    const SOURCES: Readonly<Record<string, string>> = {
      "aa.ts": "export const rosterAa = 1;",
      "b.ts": "export const rosterB = 1;",
      "c.ts": "export const rosterC = 1;",
      "c2.ts": "export const rosterC = 2;",
      "d.ts":
        '"use server"; "use strict-profile"; export function rosterD(x: { a: number }) { x.a = 1; return x.a; }',
      "e.ts": "export const rosterE = 1;",
      "f.ts": "export const rosterF = 1;",
    };
    const caseOf = (names: readonly string[]) =>
      prepared({
        name: "roster by change",
        sources: names.map((name) => ({
          path: name === "c2.ts" ? "c.ts" : name,
          source: SOURCES[name]!,
        })),
      });
    const outcome = (result: ReturnType<typeof issuerOf>) =>
      result.ok ? result.execution.executionId : result.diagnostics;
    let previous = await caseOf(["b.ts", "c.ts", "d.ts", "e.ts", "f.ts"]);
    let state = issuerOf(previous).state!;
    for (const [step, names, visited, ok] of [
      [
        "unit added before the others",
        ["aa.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"],
        ["aa.ts"],
        false,
      ],
      [
        "refused unit removed while another changes",
        ["aa.ts", "b.ts", "c2.ts", "e.ts", "f.ts"],
        ["c.ts"],
        true,
      ],
      ["several units removed", ["b.ts", "c2.ts"], [], true],
    ] as const) {
      const next = successorCase(previous, await caseOf(names));
      const warm = counting(() => issuerOf(next, state));
      expect(warm.calls("nf.issuer-qualification.by-change-declined"), step).toBe(0);
      expect(warm.calls("nf.issuer-compose.units"), step).toBe(visited.length);
      expect([...warm.value.units.checked, ...warm.value.units.reused], step).toEqual(visited);
      expect(warm.value.ok, step).toBe(ok);
      expect(outcome(warm.value), step).toEqual(outcome(issuerOf(next)));
      previous = next;
      state = warm.value.state!;
    }
    // Coverage that exempts no unit goes by change too.
    const next = successorCase(previous, await caseOf(["b.ts", "c.ts"]));
    const none = () => undefined;
    const covered = counting(() => issuerOf(next, state, none));
    expect(covered.calls("nf.issuer-qualification.by-change-declined")).toBe(0);
    expect(covered.calls("nf.issuer-compose.units")).toBe(1);
    expect(outcome(covered.value)).toEqual(outcome(issuerOf(next, undefined, none)));
  });

  // The retained execution profile is reused, without encoding its input, exactly when the profile
  // header, roster, module profiles, host bindings and grants are equal; each step equals cold.
  // Composition by change keeps host authority, source ownership and each unchanged module's
  // ownership refusals only while what they read holds: a strict edge's target, the source path
  // set, the module's projection rows. Each step equals cold; the assert also composes whole.
  it("keeps composed host authority and ownership only while their inputs hold, warm equal to cold", async () => {
    const CALLABLE = "let count = 0; export function increment() { count += 1; return count; }";
    const sources = (helper: string, other: number): readonly IssuerSource[] => [
      {
        path: "strict.ts",
        source:
          '"use server"; "use strict-profile"; import { increment } from "./helper"; export function strictRun() { return increment(); }',
      },
      { path: "helper.ts", source: helper },
      { path: "other.ts", source: `"use server"; export function other() { return ${other}; }` },
    ];
    const probe = await prepared({ name: "probe", sources: sources(CALLABLE, 1) });
    const target = probe.prepared.units
      .get("helper.ts")!
      .node.children.find((node) => declarationLocalNames(node).includes("increment"))!;
    const grant = {
      from: { modulePath: "strict.ts", localName: "increment" },
      to: { modulePath: "helper.ts", localName: "increment" },
      targetNodeId: target.id,
      operation: "call" as const,
      adapter: "strict-data/v1" as const,
    };
    const caseOf = (helper: string, other: number, callGrants = [grant]) =>
      prepared({
        name: "composition by change",
        sources: sources(helper, other),
        options: { callGrants },
      });
    const qualify = (
      c: PreparedIssuerCase,
      previous?: ReturnType<typeof issuerOf>["state"],
      options: {
        readonly sourceModulePaths?: readonly string[];
        readonly projections?: PreparedIssuerCase["projections"];
      } = {},
    ) =>
      qualifyNfRecordAtIssuer({
        prepared: c.prepared,
        sourceModulePaths: options.sourceModulePaths ?? c.paths,
        projections: options.projections ?? c.projections,
        ...(previous === undefined ? {} : { previous }),
      });
    // Each warm step goes by change.
    const byChange = (run: () => ReturnType<typeof issuerOf>) => {
      const warm = counting(run);
      expect(warm.calls("nf.issuer-qualification.by-change-declined")).toBe(0);
      return warm.value;
    };
    const kinds = (result: ReturnType<typeof issuerOf>) =>
      result.ok
        ? []
        : result.diagnostics.map((row) => [
            row.modulePath ?? null,
            row.repair.params["kind"] ?? row.reason,
          ]);
    const first = await caseOf(CALLABLE, 1);
    const firstResult = qualify(first);
    expect(kinds(firstResult)).toEqual([]);

    // The strict edge's target stops being callable: the grant is unused.
    const second = successorCase(first, await caseOf("export const increment = 1;", 1));
    const secondResult = byChange(() => qualify(second, firstResult.state));
    expect(kinds(secondResult)).toEqual([["strict.ts", "unused-call-grant"]]);
    expect(verdictOf(secondResult)).toEqual(verdictOf(qualify(second)));

    // A source path the record has no unit for, while only other.ts changes: the carried host
    // authority keeps its refusal.
    const third = successorCase(second, await caseOf("export const increment = 1;", 2));
    const ghost = Object.freeze([...third.paths, "ghost.ts"]);
    const secondState = qualify(second).state;
    const thirdResult = byChange(() => qualify(third, secondState, { sourceModulePaths: ghost }));
    expect(kinds(thirdResult)).toContainEqual(["ghost.ts", "ownership-gap"]);
    expect(kinds(thirdResult)).toContainEqual(["strict.ts", "unused-call-grant"]);
    expect(verdictOf(thirdResult)).toEqual(
      verdictOf(qualify(third, undefined, { sourceModulePaths: ghost })),
    );

    // Unchanged other.ts's owner rows move to the client projection while only helper.ts changes.
    const fourth = successorCase(third, await caseOf(`${CALLABLE}\nexport const more = 1;`, 2));
    const moved = {
      ...fourth.projections,
      owners: fourth.projections.owners.map((owner) =>
        owner.modulePath === "other.ts" ? { ...owner, projection: "client" as const } : owner,
      ),
    };
    const thirdState = qualify(third).state;
    const fourthResult = byChange(() => qualify(fourth, thirdState, { projections: moved }));
    expect(kinds(fourthResult)).toContainEqual(["other.ts", "unsupported-projection"]);
    expect(verdictOf(fourthResult)).toEqual(
      verdictOf(qualify(fourth, undefined, { projections: moved })),
    );

    // The grant table loses unchanged strict.ts's grant while only other.ts changes: another
    // execution, so strict.ts's host facts are derived again.
    const fifth = successorCase(fourth, await caseOf(`${CALLABLE}\nexport const more = 1;`, 3, []));
    const fourthState = qualify(fourth).state;
    const fifthResult = byChange(() => qualify(fifth, fourthState));
    expect(kinds(fifthResult)).toEqual([["strict.ts", "strict-call-grant"]]);
    expect(verdictOf(fifthResult)).toEqual(verdictOf(qualify(fifth)));
  });

  // Projections derived as a successor keep an unchanged module's rows object and refresh the
  // changed module's: only the changed module's ownership is checked again, equal to cold.
  it("checks ownership again only for modules whose projection rows changed, warm equal to cold", async () => {
    const caseOf = (body: number) =>
      prepared({
        name: "projection rows by change",
        sources: [
          { path: "a.ts", source: '"use server"; export function a() { return 1; }' },
          { path: "b.ts", source: `"use server"; export function b() { return ${body}; }` },
          { path: "c.ts", source: '"use server"; export function c() { return 3; }' },
        ],
      });
    const graphOf = (c: PreparedIssuerCase) => {
      const graph = nfDeclarationGraphCold(c.projectionInput);
      if (!graph.ok) throw new Error(JSON.stringify(graph.diagnostics));
      return graph.graph;
    };
    const first = await caseOf(1);
    const firstGraph = graphOf(first);
    const firstDerived = deriveNfProjections(firstGraph, { serverPartitionId: "server" });
    if (!firstDerived.ok) throw new Error(JSON.stringify(firstDerived.diagnostics));
    const second = successorCase(first, await caseOf(2));
    // As a warm producer does: the unchanged modules keep their graph rows objects.
    const secondGraph = {
      modules: new Map(
        [...graphOf(second).modules].map(([path, rows]) => [
          path,
          path === "b.ts" ? rows : firstGraph.modules.get(path)!,
        ]),
      ),
    };
    const secondDerived = deriveNfProjections(secondGraph, {
      serverPartitionId: "server",
      previous: firstDerived.state,
    });
    if (!secondDerived.ok) throw new Error(JSON.stringify(secondDerived.diagnostics));
    const before = nfProjectionModules(firstDerived.projections);
    const after = nfProjectionModules(secondDerived.projections);
    expect(after.get("a.ts")).toBe(before.get("a.ts"));
    expect(after.get("c.ts")).toBe(before.get("c.ts"));
    expect(after.get("b.ts")).not.toBe(before.get("b.ts"));
    const qualify = (
      c: PreparedIssuerCase,
      projections: PreparedIssuerCase["projections"],
      previous?: ReturnType<typeof issuerOf>["state"],
    ) =>
      qualifyNfRecordAtIssuer({
        prepared: c.prepared,
        sourceModulePaths: c.paths,
        projections,
        ...(previous === undefined ? {} : { previous }),
      });
    const state = qualify(first, firstDerived.projections).state;
    const warm = counting(() => qualify(second, secondDerived.projections, state));
    expect(warm.calls("nf.issuer-qualification.by-change-declined")).toBe(0);
    expect(warm.calls("nf.issuer-compose.ownership-modules")).toBe(1);
    expect(verdictOf(warm.value)).toEqual(verdictOf(qualify(second, secondDerived.projections)));
    expect(verdictOf(warm.value)).toEqual(verdictOf(issuerOf(second)));
  });

  it("reuses the execution profile only while its input rows hold, warm equal to cold", async () => {
    const sources = (imported: string, body: number, extra: boolean): readonly IssuerSource[] => [
      {
        path: "relaxed.ts",
        source: `"use server"; import { ${imported} } from "native-kit"; export function run() { return ${imported}(); }`,
      },
      { path: "helper.ts", source: `"use server"; export function helper() { return ${body}; }` },
      ...(extra
        ? [{ path: "extra.ts", source: '"use server"; export function extra() { return 0; }' }]
        : []),
    ];
    const caseOf = (imported: string, body: number, extra: boolean) =>
      prepared({ name: "execution profile reuse", sources: sources(imported, body, extra) });
    let state = issuerOf(await caseOf("read", 1, false)).state!;
    for (const [step, imported, body, extra, reused] of [
      ["unit body", "read", 2, false, 1],
      ["module added", "read", 2, true, 0],
      ["module removed", "read", 2, false, 0],
      ["host binding", "write", 2, false, 0],
      ["unit body after", "write", 3, false, 1],
    ] as const) {
      const next = await caseOf(imported, body, extra);
      const warm = counting(() => issuerOf(next, state));
      expect(warm.value.ok, step).toBe(true);
      expect(warm.calls("nf.issuer-execution-profile.reused"), step).toBe(reused);
      expect(verdictOf(warm.value), step).toEqual(verdictOf(issuerOf(next)));
      state = warm.value.state!;
    }
  });

  it("re-evaluates the importer's initialization when an imported body changes, and not an unrelated module", async () => {
    const sources = (body: string): readonly IssuerSource[] => [
      { path: "a.ts", source: `export function f() { ${body} }` },
      { path: "b.ts", source: 'import { f } from "./a"; export const x = f();' },
      { path: "c.ts", source: "export const y = 2;" },
    ];
    const base = await prepared({
      name: "base",
      sources: sources("return 1;"),
      options: { projection: "client" },
    });
    const cold = issuerOf(base);
    if (!cold.ok) throw new Error(JSON.stringify(cold.diagnostics));
    expect(cold.work.initializer).toEqual({ mode: "cold", evaluated: ["a.ts", "b.ts", "c.ts"] });

    const edited = await prepared({
      name: "edited",
      sources: sources("while (true) {}"),
      options: { projection: "client" },
    });
    const warm = counting(() => issuerOf(edited, cold.state));
    // The importer's verdict follows the callee body it evaluated...
    expect(warm.value.ok).toBe(false);
    expect(verdictOf(warm.value)).toEqual(verdictOf(issuerOf(edited)));
    expect(warm.value.ok ? [] : warm.value.diagnostics).toContainEqual(
      expect.objectContaining({
        modulePath: "a.ts",
        repair: expect.objectContaining({
          params: expect.objectContaining({ kind: "unbounded-initializer-loop" }),
        }),
      }),
    );
    // ...and only the changed module and its reader re-ran.
    expect(warm.value.work?.initializer).toEqual({
      mode: "incremental",
      evaluated: ["a.ts", "b.ts"],
    });
    expect(warm.calls("nf.initializer.steps-evaluated")).toBe(2);

    const restored = await prepared({
      name: "restored",
      sources: sources("return 1;"),
      options: { projection: "client" },
    });
    const back = issuerOf(restored, warm.value.state);
    expect(verdictOf(back)).toEqual(verdictOf(cold));
    expect(back.work?.initializer.evaluated).toEqual(["a.ts", "b.ts"]);
  });

  it("follows a callee reached through another module's value without re-running that module", async () => {
    const sources = (body: string): readonly IssuerSource[] => [
      { path: "a.ts", source: `export function f() { ${body} }` },
      { path: "b.ts", source: 'import { f } from "./a"; export const g = () => f();' },
      { path: "c.ts", source: 'import { g } from "./b"; export const z = g();' },
    ];
    const base = issuerOf(
      await prepared({
        name: "base",
        sources: sources("return 1;"),
        options: { projection: "client" },
      }),
    );
    if (!base.ok) throw new Error(JSON.stringify(base.diagnostics));
    const edited = await prepared({
      name: "edited",
      sources: sources('throw new Error("x");'),
      options: { projection: "client" },
    });
    const warm = issuerOf(edited, base.state);
    expect(verdictOf(warm)).toEqual(verdictOf(issuerOf(edited)));
    expect(warm.ok).toBe(false);
    // `b.ts` only allocates an arrow: its initialization read nothing of `a.ts`.
    expect(warm.work?.initializer).toEqual({ mode: "incremental", evaluated: ["a.ts", "c.ts"] });
  });

  it("re-evaluates a step that handed another module's function to a host call when that function changes", async () => {
    const sources = (body: string): readonly IssuerSource[] => [
      {
        path: "a.ts",
        source: `export let current = null; export function choose() { return 1; } export function f() { ${body} }`,
      },
      {
        path: "b.ts",
        source: 'import { f } from "./a"; export const v = Array.from([1], () => f());',
      },
      {
        path: "c.ts",
        source:
          'import { v } from "./b"; import { current } from "./a"; export const w = [v, current?.()];',
      },
      { path: "d.ts", source: "export const y = 2;" },
    ];
    const base = issuerOf(
      await prepared({
        name: "base",
        sources: sources("return 1;"),
        options: { projection: "client" },
      }),
    );
    if (!base.ok) throw new Error(JSON.stringify(base.diagnostics));
    // The host may run `f` during `b.ts`'s step, so that step read `a.ts`.
    const changed = await prepared({
      name: "changed",
      sources: sources("return 2;"),
      options: { projection: "client" },
    });
    const warm = issuerOf(changed, base.state);
    expect(warm.ok).toBe(true);
    expect(warm.work?.initializer).toEqual({
      mode: "incremental",
      evaluated: ["a.ts", "b.ts", "c.ts"],
    });
    // Once `f` writes `current`, `c.ts` cannot know whether `current?.()` calls `choose`.
    const writing = await prepared({
      name: "writing",
      sources: sources("current = choose;"),
      options: { projection: "client" },
    });
    const cold = issuerOf(writing);
    expect(cold.ok ? [] : cold.diagnostics).toContainEqual(
      expect.objectContaining({
        modulePath: "c.ts",
        repair: expect.objectContaining({
          params: expect.objectContaining({ kind: "ambiguous-initializer-call" }),
        }),
      }),
    );
    expect(verdictOf(issuerOf(writing, base.state))).toEqual(verdictOf(cold));
  });

  it("stays incremental when a rendered component writes module state", async () => {
    // `render` hands `App` to the host, which may run `makeId` and change `ids.ts`'s `nextId`. That
    // marks the binding for later reads; it does not change `ids.ts`'s retained scope.
    const sources = (header: string): readonly IssuerSource[] => [
      {
        path: "ids.ts",
        source: "let nextId = 0; export function makeId() { nextId++; return nextId; }",
      },
      {
        path: "Button.tsx",
        source:
          'import { makeId } from "./ids"; export function Button() { const id = makeId(); return <button id={String(id)}>x</button>; }',
      },
      { path: "Header.tsx", source: `export function Header() { return <h1>${header}</h1>; }` },
      {
        path: "App.tsx",
        source:
          'import { Button } from "./Button"; import { Header } from "./Header"; export function App() { return <div><Header /><Button /></div>; }',
      },
      {
        path: "main.tsx",
        source:
          'import { render } from "solid-js/web"; import { App } from "./App"; render(() => <App />, document.getElementById("root"));',
      },
    ];
    const base = issuerOf(
      await prepared({ name: "base", sources: sources("Hi"), options: { projection: "client" } }),
    );
    if (!base.ok) throw new Error(JSON.stringify(base.diagnostics));
    let state = base.state;
    for (const header of ["Hello", "Hey"]) {
      const edited = await prepared({
        name: header,
        sources: sources(header),
        options: { projection: "client" },
      });
      const warm = issuerOf(edited, state);
      expect(verdictOf(warm)).toEqual(verdictOf(issuerOf(edited)));
      // The edited module and the step that handed the component tree to the host.
      expect(warm.work?.initializer).toEqual({
        mode: "incremental",
        evaluated: ["Header.tsx", "main.tsx"],
      });
      if (warm.state === undefined) throw new Error("no retained state");
      state = warm.state;
    }
  });

  it("evaluates the whole program when a re-run step newly marks a binding a retained step read", async () => {
    // `r.ts` reads `a.ts`'s `fn` and does not read `m.ts`; the edit makes `m.ts` hand `install`,
    // which writes `fn`, to the host before `r.ts` runs.
    const sources = (m: string): readonly IssuerSource[] => [
      {
        path: "a.ts",
        source:
          "export let fn = null; export function choose() { return 1; } export function install() { fn = choose; }",
      },
      { path: "m.ts", source: m },
      { path: "r.ts", source: 'import { fn } from "./a"; export const w = fn?.();' },
    ];
    const base = issuerOf(
      await prepared({
        name: "base",
        sources: sources("export const x = 1;"),
        options: { projection: "client" },
      }),
    );
    if (!base.ok) throw new Error(JSON.stringify(base.diagnostics));
    const edited = await prepared({
      name: "edited",
      sources: sources(
        'import { install } from "./a"; export const x = Array.from([1], () => install());',
      ),
      options: { projection: "client" },
    });
    const cold = issuerOf(edited);
    expect(cold.ok ? [] : cold.diagnostics).toContainEqual(
      expect.objectContaining({
        modulePath: "r.ts",
        repair: expect.objectContaining({
          params: expect.objectContaining({
            kind: "ambiguous-initializer-call",
            hostWrittenBinding: "fn",
          }),
        }),
      }),
    );
    const warm = issuerOf(edited, base.state);
    expect(verdictOf(warm)).toEqual(verdictOf(cold));
    expect(warm.work?.initializer).toEqual({
      mode: "whole-program",
      reason: "cross-module-write",
      evaluated: ["a.ts", "m.ts", "r.ts"],
    });
  });

  it("keeps the marks of a retained step that hands over a callable an earlier step stops handing over", async () => {
    // `r.ts` and `s.ts` both hand `install` to the host; `install` may make `m.ts`'s `fn` call
    // `choose`, whose ambiguous call `u.ts` then reaches through `useFn()`.
    const sources = (r: string): readonly IssuerSource[] => [
      {
        path: "m.ts",
        source:
          "let fn = null; function choose() { const box = {}; box.run(); } export function install() { fn = choose; } export function useFn() { return fn?.(); }",
      },
      { path: "r.ts", source: r },
      {
        path: "s.ts",
        source: 'import { install } from "./m"; Array.from([1], install); export const s = 1;',
      },
      { path: "u.ts", source: 'import { useFn } from "./m"; export const w = useFn();' },
      {
        path: "main.ts",
        source:
          'import { r } from "./r"; import { s } from "./s"; import { w } from "./u"; export const all = [r, s, w];',
      },
    ];
    const base = issuerOf(
      await prepared({
        name: "base",
        sources: sources(
          'import { install } from "./m"; Array.from([1], () => install()); export const r = 1;',
        ),
        options: { projection: "client" },
      }),
    );
    expect(base.ok).toBe(false);
    const edited = await prepared({
      name: "edited",
      sources: sources("export const r = 2;"),
      options: { projection: "client" },
    });
    const cold = issuerOf(edited);
    expect(cold.ok).toBe(false);
    expect(verdictOf(issuerOf(edited, base.state))).toEqual(verdictOf(cold));
  });

  it("evaluates the whole program, and says so, when a step changed another module's scope", async () => {
    const sources = (bThen: string): readonly IssuerSource[] => [
      {
        path: "a.ts",
        source:
          "let n = 0; export function bump() { n = n + 1; return n; } export function read() { return n; } export function one() { return 1; } export function two() { return 2; }",
      },
      { path: "b.ts", source: `import { bump } from "./a"; export const v = ${bThen};` },
      {
        path: "c.ts",
        source: 'import { read, one, two } from "./a"; export const w = (read() ? one : two)();',
      },
    ];
    const bumped = await prepared({
      name: "bumped",
      sources: sources("bump()"),
      options: { projection: "client" },
    });
    const first = issuerOf(bumped);
    expect(verdictOf(first)).toEqual(verdictOf(issuerOf(bumped)));
    // `b.ts` made `a.ts`'s `n` ambiguous, so `c.ts` refuses the ambiguous callee.
    expect(first.ok).toBe(false);
    const quiet = await prepared({
      name: "quiet",
      sources: sources("1"),
      options: { projection: "client" },
    });
    const warm = issuerOf(quiet, first.state);
    expect(verdictOf(warm)).toEqual(verdictOf(issuerOf(quiet)));
    expect(warm.ok).toBe(true);
    expect(warm.work?.initializer).toEqual({
      mode: "whole-program",
      reason: "cross-module-write",
      evaluated: ["a.ts", "b.ts", "c.ts"],
    });
  });

  it("composes warm verdicts equal to cold ones over edit sequences of the corpus", async () => {
    const sequences: readonly (readonly CorpusCase[])[] = [
      // Every corpus case after its predecessor: unrelated records, so state is replaced or reused.
      ISSUER_CORPUS,
      [
        {
          name: "s0",
          sources: [
            { path: "x.tsx", source: "export function X() { return <i>x</i>; }" },
            { path: "y.tsx", source: "export function Y() { return <b>y</b>; }" },
          ],
          options: { projection: "client" },
        },
        {
          name: "s1",
          sources: [
            { path: "x.tsx", source: "export function X() { return <i>x</i>; }" },
            { path: "y.tsx", source: "export function Y() { return <div><>y</></div>; }" },
          ],
          options: { projection: "client" },
        },
        {
          name: "s2",
          sources: [
            { path: "x.tsx", source: "export function X() { return <i>x</i>; }" },
            {
              path: "y.tsx",
              source:
                'import { X } from "./x"; export const made = X(); export function Y() { return <b><X /></b>; }',
            },
          ],
          options: { projection: "client" },
        },
        {
          name: "s3",
          sources: [{ path: "x.tsx", source: "export function X() { return <i>x</i>; }" }],
          options: { projection: "client" },
        },
        {
          name: "s4",
          sources: [
            { path: "x.tsx", source: "export function X() { return <i>x</i>; }" },
            { path: "z.ts", source: 'import { X } from "./x"; export const copy = X;' },
          ],
          options: { projection: "client" },
        },
      ],
      [
        {
          name: "t0",
          sources: [
            { path: "a.ts", source: "export const k = 1; export function f() { return k; }" },
            { path: "b.ts", source: 'import { f } from "./a"; export const v = f();' },
            { path: "c.ts", source: 'import { v } from "./b"; export const w = v;' },
          ],
          options: { projection: "client" },
        },
        {
          name: "t1",
          sources: [
            { path: "a.ts", source: "export const k = 1; export function f() { while (true) {} }" },
            { path: "b.ts", source: 'import { f } from "./a"; export const v = f();' },
            { path: "c.ts", source: 'import { v } from "./b"; export const w = v;' },
          ],
          options: { projection: "client" },
        },
        {
          name: "t2",
          sources: [
            { path: "a.ts", source: "export const k = 1; export function f() { return k; }" },
            { path: "b.ts", source: 'import { f } from "./a"; export const v = 1;' },
            { path: "c.ts", source: 'import { v } from "./b"; export const w = v;' },
          ],
          options: { projection: "client" },
        },
        {
          name: "t3",
          sources: [
            {
              path: "a.ts",
              source: '"use strict-profile"; export const k = 1; export function f() { return k; }',
            },
            { path: "b.ts", source: 'import { f } from "./a"; export const v = f();' },
            { path: "c.ts", source: 'import { v } from "./b"; export const w = v;' },
          ],
          options: { projection: "client" },
        },
      ],
    ];
    for (const sequence of sequences) {
      let state: Parameters<typeof issuerOf>[1];
      for (const c of sequence) {
        const p = await prepared(c);
        const warm = issuerOf(p, state);
        const cold = issuerOf(p);
        expect(verdictOf(warm), c.name).toEqual(verdictOf(cold));
        state = warm.state ?? state;
      }
    }
  });
});

// ── Host reuse of self-qualified units ──────────────────────────

const HOST_CALL = (): undefined => undefined;
const HOST_LIVE = Object.freeze({});

/** One host install: decode (reusing a held decoded unit by id), admit, qualify the record. */
interface HostInstall {
  readonly record: NfRecordV1;
  readonly byId: ReadonlyMap<string, DecodedNfUnitV1>;
  readonly registry: SharedHostBindingRegistry;
  readonly store: NfHostUnitStore<string>;
  readonly composed: SharedNfQualificationResult;
  /** `nf.qualify-unit-host.checked`: units qualified, not taken from the store. */
  readonly checked: number;
  /** `nf.consumed-key.computed`: units whose record rows were read. */
  readonly consumed: number;
}

function hostInstall(input: {
  readonly id: PreparedIssuerCase["prepared"]["id"];
  readonly record: NfRecordV1;
  readonly unit: (path: string, unitId: string) => DecodedNfUnitV1;
  /** The install this one succeeds: its store, registry and composition. */
  readonly previous?: HostInstall;
  /** Decode every unit again instead of reusing `previous`'s decoded units. */
  readonly decode?: boolean;
  /** Installs each host binding row as given instead of the record's. */
  readonly installed?: (row: SharedHostBinding) => SharedHostBinding;
}): HostInstall {
  const { record, previous } = input;
  const units = new Map<string, DecodedNfUnitV1>();
  const byId = new Map<string, DecodedNfUnitV1>();
  for (const { path, unitId } of record.units) {
    const decoded =
      (input.decode === true ? undefined : previous?.byId.get(unitId)) ?? input.unit(path, unitId);
    units.set(path, decoded);
    byId.set(unitId, decoded);
  }
  const registry = createSharedHostBindingRegistry(
    record.hostBindings.map((binding) => ({
      binding: input.installed?.(binding) ?? binding,
      value: binding.operation === "call" ? HOST_CALL : HOST_LIVE,
    })),
    record.callGrants,
    previous?.registry,
  );
  const admitted = admitNfRecordView({ record, id: input.id, units });
  if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
  const store = previous?.store ?? createNfHostUnitStore<string>();
  const prior = previous?.composed.ok === true ? previous.composed.execution : undefined;
  const run = counting(() =>
    qualifyNfRecordForHost({
      store,
      admitted: admitted.record,
      record,
      units,
      hostRegistry: registry,
      ...(prior === undefined ? {} : { previous: prior }),
    }),
  );
  return {
    record,
    byId,
    registry,
    store,
    composed: run.value,
    checked: run.calls("nf.qualify-unit-host.checked"),
    consumed: run.calls("nf.consumed-key.computed"),
  };
}

/** Install the issuer's record of `c`, decoding each unit from its bytes unless `previous` holds its id. */
function hostInstallOf(
  c: PreparedIssuerCase,
  previous?: HostInstall,
  record?: NfRecordV1,
  decode?: boolean,
): HostInstall {
  const byId = new Map([...c.prepared.units.values()].map((unit) => [unit.id as string, unit]));
  return hostInstall({
    id: c.prepared.id,
    record:
      record ??
      decodeNfRecordV1(c.prepared.recordBytes, { verify: "issuer" }, c.prepared.recordParts),
    unit: (_path, unitId) => decodeNfUnitV1(byId.get(unitId)!.bytes, { verify: "issuer" }),
    ...(previous === undefined ? {} : { previous }),
    ...(decode === undefined ? {} : { decode }),
  });
}

const executionIdOf = (result: SharedNfQualificationResult | undefined): string | undefined =>
  result?.ok === true ? result.execution.executionId : undefined;

const unitIdAt = (install: HostInstall, path: string): string =>
  install.record.units.find((row) => row.path === path)!.unitId;

describe("host reuse of self-qualified units", () => {
  const chain = (cBody: string): readonly IssuerSource[] => [
    {
      path: "a.ts",
      source: "export const base = 1; export function inc(n: number) { return n + base; }",
    },
    { path: "b.ts", source: 'import { inc } from "./a"; export const v = inc(1);' },
    { path: "c.ts", source: cBody },
  ];
  const chainCase = (n: number) =>
    prepared({
      name: `c${n}`,
      sources: chain(`export const unrelated = ${n};`),
      options: { projection: "client" },
    });

  it("reuses unchanged units' facts and composes the same executionId as fresh qualification", async () => {
    const before = await chainCase(2);
    const after = await chainCase(3);
    const cold = hostInstallOf(before);
    expect([cold.checked, cold.consumed, cold.composed.ok]).toEqual([3, 3, true]);
    const warm = hostInstallOf(after, cold);
    expect(warm.registry).toBe(cold.registry);
    expect([warm.checked, warm.consumed]).toEqual([1, 1]);
    expect(executionIdOf(warm.composed)).toBeDefined();
    expect(executionIdOf(warm.composed)).toBe(executionIdOf(hostComposeOf(after)));
    expect(executionIdOf(warm.composed)).toBe(executionIdOf(hostInstallOf(after).composed));
    // The issuer mints the same id.
    expect(executionIdOf(warm.composed)).toBe(executionIdOf(issuerOf(after)));
  });

  it("finds a unit by id across records: a preview's unit serves its release", async () => {
    const saved = hostInstallOf(await chainCase(2));
    const next = await chainCase(3);
    const preview = hostInstallOf(next, saved);
    expect(preview.checked).toBe(1);
    // The release is a new record object over newly decoded units, succeeding the saved record.
    const release = hostInstallOf(next, saved, undefined, true);
    expect([release.checked, release.consumed]).toEqual([0, 0]);
    expect(executionIdOf(release.composed)).toBe(executionIdOf(preview.composed));
  });

  it("requalifies exactly the unit whose grant, host binding, external target or profile changed", async () => {
    const sources = (helper: string): readonly IssuerSource[] => [
      {
        path: "strict.ts",
        source:
          '"use server"; "use strict-profile"; import { increment } from "./helper"; export function strictRun() { return increment(); }',
      },
      { path: "helper.ts", source: helper },
      {
        path: "relaxed.ts",
        source:
          '"use server"; import { read } from "native-kit"; import { nativeRead } from "./native"; export function relaxedRun() { return read() + nativeRead(1); }',
      },
      {
        path: "native.ts",
        source: '"use esm"; export function nativeRead(n: number) { return n; }',
      },
    ];
    const base = await prepared({
      name: "base",
      sources: sources("let count = 0; export function increment() { count += 1; return count; }"),
      options: { external: ["native.ts"] },
    });
    const record = hostInstallOf(base).record;
    const grant = {
      from: { modulePath: "strict.ts", localName: "increment" },
      to: { modulePath: "helper.ts", localName: "increment" },
      targetNodeId: "n0",
      operation: "call" as const,
      adapter: "strict-data/v1" as const,
    };
    // Each changed row is read by one unit: strict.ts reads the grant, relaxed.ts the binding and target.
    const variants: readonly (readonly [string, NfRecordV1])[] = [
      ["call grant", { ...record, callGrants: [grant] }],
      [
        "host binding",
        {
          ...record,
          hostBindings: record.hostBindings.map((row) => ({
            ...row,
            installedLibraryId: "native-kit@2",
          })),
        },
      ],
      [
        "external target",
        {
          ...record,
          externalTargets: record.externalTargets.map((row) => ({
            ...row,
            callAbi: "live-value/1" as const,
          })),
        },
      ],
    ];
    expect(record.hostBindings.map((row) => row.slot)).toEqual(["relaxed.ts#read"]);
    expect(record.externalTargets.length).toBe(1);
    for (const [name, variant] of variants) {
      const warm = hostInstallOf(base, hostInstallOf(base), variant);
      // Every unit's rows are compared; the one reading the changed row is qualified again.
      expect([warm.checked, warm.consumed], name).toEqual([1, 3]);
    }
    // Equal rows in another record object and a new registry with equal entries: no row is read.
    const cold = hostInstallOf(base);
    const copy = hostInstallOf(base, cold, {
      ...record,
      hostBindings: record.hostBindings.map((row) => ({ ...row })),
    });
    expect([copy.checked, copy.consumed]).toEqual([0, 0]);
    // A profile change is a new unit of that module only: helper.ts becomes strict.
    const strictHelper = await prepared({
      name: "strict helper",
      sources: sources(
        '"use server"; "use strict-profile"; export function increment() { return 1; }',
      ),
      options: { external: ["native.ts"] },
    });
    const profiled = hostInstallOf(strictHelper, cold);
    expect([profiled.checked, profiled.consumed]).toEqual([1, 1]);
    // The host installs another library under the record's binding: relaxed.ts is refused, not reused.
    const byId = new Map(
      [...base.prepared.units.values()].map((unit) => [unit.id as string, unit]),
    );
    const elsewhere = hostInstall({
      id: base.prepared.id,
      record,
      unit: (_path, unitId) => decodeNfUnitV1(byId.get(unitId)!.bytes, { verify: "issuer" }),
      previous: cold,
      installed: (row) => ({ ...row, installedLibraryId: "native-kit@2" }),
    });
    expect(elsewhere.checked).toBe(1);
    expect(
      !elsewhere.composed.ok && elsewhere.composed.diagnostics.map((row) => row.repair.params.kind),
    ).toContain("host-registry");
  });

  it("encodes a roster or host-binding change from its predecessor's profile rows, as cold", async () => {
    const reader = {
      path: "a.ts",
      source:
        '"use server"; import { read } from "native-kit"; export function run() { return read(); }',
    };
    const variants: readonly (readonly IssuerSource[])[] = [
      [reader],
      // A unit and its host bindings added.
      [
        reader,
        {
          path: "b.ts",
          source:
            '"use server"; import { read, write } from "native-kit"; export function more() { return read() + write(); }',
        },
      ],
      // That unit removed and another without bindings added.
      [reader, { path: "c.ts", source: '"use server"; export function c() { return 1; }' }],
      // A unit that sorts first, and a binding of the same slot naming another export.
      [
        { path: "0.ts", source: '"use server"; export function zero() { return 0; }' },
        {
          path: "a.ts",
          source:
            '"use server"; import { write as read } from "native-kit"; export function run() { return read(); }',
        },
      ],
      [reader],
    ];
    const cases = await Promise.all(
      variants.map((sources, n) => prepared({ name: `roster ${n}`, sources })),
    );
    expect(hostInstallOf(cases[1]!).record.hostBindings.length).toBe(3);
    let previous: HostInstall | undefined;
    for (const [index, c] of cases.entries()) {
      const name = `roster ${index}`;
      const warm = hostInstallOf(c, previous);
      const cold = hostInstallOf(c);
      expect(warm.composed.ok && cold.composed.ok, name).toBe(true);
      if (!warm.composed.ok || !cold.composed.ok) return;
      expect(warm.composed.execution.executionId, name).toBe(cold.composed.execution.executionId);
      expect(warm.composed.execution.executionId, name).toBe(executionIdOf(issuerOf(c)));
      expect(sharedNfExecutionSlotOf(warm.composed.execution)!.profile, name).toEqual(
        sharedNfExecutionSlotOf(cold.composed.execution)!.profile,
      );
      previous = warm;
    }
  });

  it("keeps the units of its last three qualifications and of the records they succeeded", async () => {
    const saved = hostInstallOf(await chainCase(0));
    keepNfHostUnitValue(saved.store, unitIdAt(saved, "c.ts"), "saved");
    const previews: HostInstall[] = [];
    for (const n of [1, 2, 3, 4]) {
      const preview = hostInstallOf(await chainCase(n), saved);
      keepNfHostUnitValue(saved.store, unitIdAt(preview, "c.ts"), `preview ${n}`);
      previews.push(preview);
    }
    const held = (install: HostInstall) => nfHostUnitValue(saved.store, unitIdAt(install, "c.ts"));
    // Each preview succeeded the saved record, which stays held.
    expect([held(saved), ...previews.map(held)]).toEqual([
      "saved",
      undefined,
      "preview 2",
      "preview 3",
      "preview 4",
    ]);
  });
});

describe("initializer names a pattern binds", () => {
  const TSL = 'import { TSL } from "three/webgpu";\n';
  const client = async (sources: readonly IssuerSource[]) =>
    issuerOf(
      await prepared({ name: sources[0]!.source, sources, options: { projection: "client" } }),
    );
  const qualify = (source: string) => client(one("m.tsx", source));
  const initializerKinds = (result: { readonly ok: boolean; diagnostics?: readonly unknown[] }) =>
    result.ok
      ? []
      : (result.diagnostics as readonly { repair?: { params?: { kind?: string } } }[]).map(
          (diagnostic) => diagnostic.repair?.params?.kind,
        );

  // A pattern-bound name reads as the equivalent member read (`o.x` for `const { x } = o`).
  it.each([
    [
      "a destructured library value",
      `${TSL}const { uniform } = TSL;\nexport const u = uniform(0);`,
    ],
    [
      "a named library import",
      'import { uniform } from "three/tsl";\nexport const u = uniform(0);',
    ],
    [
      "member calls of a library value",
      `${TSL}export const u = TSL.uniform(0);\nexport const f = TSL.Fn(() => 1)();`,
    ],
    [
      "a member read into a const",
      `${TSL}const uniform = TSL.uniform;\nexport const u = uniform(0);`,
    ],
    [
      "a parameter pattern",
      `${TSL}function make({ uniform }) { return uniform(0); }\nexport const u = make(TSL);`,
    ],
    [
      "a method of an authored record",
      "function init() { return 1; }\nconst o = { init };\nexport const v = o.init();",
    ],
    [
      "a renamed property of an authored record",
      "function init() { return 1; }\nconst o = { init };\nconst { init: f } = o;\nexport const v = f();",
    ],
    [
      "an element of an authored array",
      "function init() { return 1; }\nconst [s] = [init];\nexport const v = s();",
    ],
    [
      "a nested pattern and an object rest",
      `${TSL}const { math: { list: [first] }, ...rest } = TSL;\nexport const v = [first(1), rest.uniform(0)];`,
    ],
    [
      "an array rest",
      `${TSL}const [head, ...tail] = TSL.list;\nexport const v = [head(), tail[0]()];`,
    ],
  ])("admits a call through %s", async (_label, source) => {
    expect(await qualify(source)).toMatchObject({ ok: true });
  });

  it("a destructuring assignment leaf takes the member read of its source", async () => {
    expect(await qualify(`${TSL}let f;\n({ f } = TSL);\nexport const v = f();`)).toMatchObject({
      ok: true,
    });
    // A member of an authored function is ambiguous, as `g.call` is.
    expect(
      initializerKinds(
        await qualify("function g() { return 1; }\nlet f;\n({ call: f } = g);\nf();"),
      ),
    ).toContain("ambiguous-initializer-call");
  });

  it("joins a default holding an authored callable", async () => {
    expect(
      initializerKinds(
        await qualify(
          `${TSL}function g() { return 1; }\nconst { f = g } = TSL;\nexport const v = f();`,
        ),
      ),
    ).toContain("ambiguous-initializer-call");
  });

  it("reads a pattern-bound name a host-held callable writes as ambiguous", async () => {
    const result = await qualify(
      `${TSL}import { register } from "registry";
function g() { return 1; }
let { f } = TSL;
register(() => { f = g; });
export const v = f();`,
    );
    expect(result.ok ? [] : result.diagnostics).toContainEqual(
      expect.objectContaining({
        repair: expect.objectContaining({
          params: expect.objectContaining({
            kind: "ambiguous-initializer-call",
            hostWrittenBinding: "f",
          }),
        }),
      }),
    );
  });

  // A member of a rest parameter or of a spread argument list is untracked: every callable among
  // those arguments reaches the host, which may run `install` and write `fn`.
  it.each([
    ["a rest parameter", "function run(...fs) { return 1; }\nrun(0, install);"],
    ["an argument after a spread", "function run(a, b) { return 1; }\nrun(...[], install);"],
  ])("hands the callables %s binds to the host", async (_label, call) => {
    const result = await qualify(
      `let fn = null;
function choose() { return 1; }
function install() { fn = choose; }
${call}
export const r = fn?.();`,
    );
    expect(result.ok ? [] : result.diagnostics).toContainEqual(
      expect.objectContaining({
        repair: expect.objectContaining({
          params: expect.objectContaining({
            kind: "ambiguous-initializer-call",
            hostWrittenBinding: "fn",
          }),
        }),
      }),
    );
  });

  const hostWritesFn = (result: Awaited<ReturnType<typeof qualify>>) =>
    expect(result.ok ? [] : result.diagnostics).toContainEqual(
      expect.objectContaining({
        repair: expect.objectContaining({
          params: expect.objectContaining({
            kind: "ambiguous-initializer-call",
            hostWrittenBinding: "fn",
          }),
        }),
      }),
    );
  const INSTALL = `let fn = null;
function choose() { return 1; }
function install() { fn = choose; }
const o = {};
`;

  // `o.x` may be `undefined`, so a default may run or not: its state and value join both paths.
  it.each([
    ["a parameter pattern's default", "function f([a] = [install]) { return a(); }\nf(o.x);"],
    [
      "a nested default of a parameter after a spread",
      "function f({ a = install }) { const { call } = a; return call(); }\nf(...[{}]);",
    ],
    ["a binding pattern's default", "const { a = install } = o;"],
  ])("evaluates %s and hands its callables to the host", async (_label, code) => {
    hostWritesFn(await qualify(`${INSTALL}${code}\nexport const r = fn?.();`));
  });

  it.each([
    ["a parameter default", "function f(p = h) { return p(); }\nexport const v = f(o.x);"],
    [
      "a pattern default that writes a binding",
      `${TSL}let x = h;\nconst { a = (x = () => 1) } = TSL;\nexport const v = x();`,
    ],
  ])("joins the skipped and evaluated paths of %s", async (_label, code) => {
    expect(
      initializerKinds(await qualify(`function h() { return 1; }\nconst o = {};\n${code}`)),
    ).toContain("ambiguous-initializer-call");
  });

  it("calls a member of a parameter default as a member of its literal", async () => {
    // `a` reads as `({ a: h }).a`: a host call, so the server call inside `h` refuses at
    // activation, not here.
    const sources = (call: string): readonly IssuerSource[] => [
      {
        path: "m.tsx",
        source: `import { save } from "./server";
function h() { return save(1); }
const o = {};
${call}`,
      },
      { path: "server.ts", source: '"use server";\nexport async function save(n) { return n; }' },
    ];
    const literal = await client(sources("export const v = ({ a: h }).a();"));
    const pattern = await client(
      sources("function f({ a } = { a: h }) { return a(); }\nexport const v = f(o.x);"),
    );
    expect(initializerKinds(pattern)).toEqual(initializerKinds(literal));
    expect(initializerKinds(pattern)).not.toContain("ambiguous-initializer-call");
  });

  // Reduced from Melty Karts' TSL models (`Bomb.tsx`, `Lightning.tsx`, `SlotMachine.tsx`).
  const melty = (iifeCount: string, other: string): readonly IssuerSource[] => [
    {
      path: "models/Bolt.tsx",
      source: `import * as THREE from "three";
import { TSL } from "three/webgpu";
const { uniform, Fn, vec3, float, mul, add, sin, positionWorld, output, Discard } = TSL;

const _sharedBolts = (() => {
  const count = ${iifeCount};
  const data = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) data[i] = Math.random();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(data, 3));
  const uTime = uniform(0);
  const hash11 = Fn(([p], builder) => mul(p, 0.1031).fract());
  const boltPoint = Fn(([t]) => add(vec3(hash11(t)), sin(mul(uTime, 2.0))));
  return { geometry, uTime, point: boltPoint(float(0.5)) };
})();

const hash11 = Fn(([p], builder) => {
  const v = mul(p, 0.1031).fract().toVar();
  v.assign(mul(v, add(v, 33.33)));
  return v.fract();
});
const glow = hash11(float(0.25));

const clipResult = Fn(() => {
  const outside = positionWorld.x.lessThan(-0.5);
  Discard(outside);
  return output;
})();

export function Bolt() {
  return <div>{String(glow)}{String(_sharedBolts.point)}{String(clipResult)}</div>;
}
`,
    },
    { path: "other.ts", source: other },
  ];

  it("admits the Melty TSL patterns, warm as cold", async () => {
    const base = await client(melty("4", "export const label = 1;"));
    expect(base).toMatchObject({ ok: true });
    if (!base.ok) return;
    for (const [label, edited] of [
      ["an unrelated module", melty("4", "export const label = 2;")],
      ["the IIFE", melty("5", "export const label = 1;")],
    ] as const) {
      const prepared_ = await prepared({
        name: label,
        sources: edited,
        options: { projection: "client" },
      });
      const cold = issuerOf(prepared_);
      const warm = issuerOf(prepared_, base.state);
      expect(cold, label).toMatchObject({ ok: true });
      expect(verdictOf(warm), label).toEqual(verdictOf(cold));
      expect(warm.work?.initializer?.mode, label).toBe("incremental");
    }
  });
});
