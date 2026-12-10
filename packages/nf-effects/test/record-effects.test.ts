import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  DETERMINISTIC_STDLIB_GLOBAL_NAMES,
  declarationLocalNames,
  type ExternalPartitionDependency,
  type ExternalPartitionTarget,
  type NfRecordView,
  type NfProjectEnvelope,
  type NormNode,
  type PartitionManifest,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import { coldAdmit } from "../../nf-interpreter/test/record/cold-link";

import {
  analyzeLinkedModuleFacts,
  analyzeModule,
  composeRecordEffects,
  recordEffectsClaimOwnerV1,
  projectRecordEffectsByUnit,
  projectLinkedUnitEffects,
  renderEffect,
  sameLinkedUnitEffectsV1,
  type LinkedUnitEffectsResult,
  type ExternalEffectSummary,
  type ForeignImport,
  type LinkedModuleEffectFacts,
  type ProjectFunctionImport,
  type Signature,
  type EffectEdge,
} from "../src/index";

const WRITE_EDGE: EffectEdge = {
  kind: "writes",
  subject: "module:saved",
  tier: "exact",
};

const EXTERNAL_TARGET: ExternalPartitionTarget = {
  kind: "same-image",
  partitionId: "base",
};

type FixtureOptions = {
  readonly ownedModulePaths?: readonly string[];
  readonly entries?: readonly {
    readonly entryId: string;
    readonly modulePath: string;
    readonly exportName: string;
  }[];
  readonly externalPartitions?: readonly ExternalPartitionDependency[];
  readonly partitionDependencyEdges?: PartitionManifest["partitionDependencyEdges"];
};

async function linkedFixture(
  sources: Readonly<Record<string, string>>,
  options: FixtureOptions = {},
): Promise<NfRecordView> {
  const normalized = await normalizeProjectModules(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const project: NfProjectEnvelope = {
    files: normalized.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports,
    })),
    exports: projectExportRowsV1(normalized.files),
  };
  const ownedModulePaths = options.ownedModulePaths ?? project.files.map((file) => file.path);
  const ownedPathSet = new Set(ownedModulePaths);
  const owned = project.files
    .filter((file) => ownedPathSet.has(file.path))
    .flatMap((file) =>
      file.module.children.flatMap((declaration) =>
        declarationLocalNames(declaration).map((localName) => ({
          modulePath: file.path,
          localName,
          nodeId: declaration.id,
          cellKind: declaration.kind === "VarDecl" ? ("state" as const) : ("definition" as const),
        })),
      ),
    );
  const manifest: PartitionManifest = {
    partitionId: "nf",
    projection: "server",
    ownedModules: ownedModulePaths.map((modulePath) => ({
      modulePath,
      moduleId: project.files.find((file) => file.path === modulePath)!.module.id,
    })),
    owned,
    entries: (options.entries ?? []).map((entry) => ({
      ...entry,
      callAbi: "linked-call/1" as const,
    })),
    externalPartitions: options.externalPartitions ?? [],
    partitionDependencyEdges: options.partitionDependencyEdges ?? [],
    environment: [],
  };
  const linked = coldAdmit(project, manifest);
  expect(linked.ok).toBe(true);
  if (!linked.ok) throw new Error(JSON.stringify(linked.diagnostics));
  return linked.view;
}

function linkedImportsFor(view: NfRecordView, modulePath: string) {
  return view.bindings
    .filter(
      (binding) =>
        binding.from.modulePath === modulePath &&
        (binding.kind !== "internal-cell" || binding.to.modulePath !== modulePath),
    )
    .map((binding) => ({ local: binding.from.localName }));
}

function analyzeView(view: NfRecordView): LinkedModuleEffectFacts[] {
  return view.modules.map((module) => {
    const root = view.project.files.find((file) => file.path === module.path)!.module;
    return analyzeLinkedModuleFacts(root, {
      modulePath: module.path,
      linkedImports: linkedImportsFor(view, module.path),
    });
  });
}

/**
 * The per-unit projection composed in initialization order. Every corpus case also checks that
 * the record's rows are a function of its unit rows alone: composing the retained units again
 * reproduces the result.
 */
function project(
  view: NfRecordView,
  modules = analyzeView(view),
  external: readonly ExternalEffectSummary[] = [],
) {
  const composed = projectRecordEffectsByUnit({ view, modules, external });
  if (composed.ok) {
    const units = recordEffectsClaimOwnerV1(composed)!.units;
    const again = composeRecordEffects(
      view,
      new Map([...units].map(([path, value]) => [path, { ok: true as const, value }])),
    );
    expect(again).toEqual(composed);
  }
  return composed;
}

function expectValue(result: ReturnType<typeof projectRecordEffectsByUnit>) {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.value;
}

function signature(name: string, effects: readonly EffectEdge[]): Signature {
  return { name, effects };
}

function internalRecordSources(entryBody = "return write();") {
  return {
    "src/entry.tsx": `import { write } from "./helper";
export function run() { ${entryBody} }`,
    "src/helper.tsx": `export let saved = 0;
export function write() { saved = 1; }`,
  };
}

async function externalView(): Promise<NfRecordView> {
  const external: ExternalPartitionDependency = {
    localSlot: "base-remote",
    importingModulePath: "src/entry.tsx",
    localName: "remote",
    target: EXTERNAL_TARGET,
    exportName: "remote",
    callAbi: "linked-call/1",
  };
  return linkedFixture(
    {
      "src/entry.tsx": `import { remote } from "./base";
export function run() { remote(); }`,
      "src/base.tsx": `export function remote() { return 1; }`,
    },
    {
      ownedModulePaths: ["src/entry.tsx"],
      externalPartitions: [external],
      partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
    },
  );
}

const OWNER_LOCAL_CASES: readonly {
  readonly form: string;
  readonly sources: Readonly<Record<string, string>>;
}[] = [
  {
    form: "named nested helper",
    sources: {
      "src/app.tsx": `export let saved = 0;
export function run() {
  function nested() { saved = 1; }
  nested();
}`,
    },
  },
  {
    form: "IIFE",
    sources: {
      "src/app.tsx": `export let saved = 0;
export function run() { (() => { saved = 1; })(); }`,
    },
  },
  {
    form: "callback-local opaque may-call",
    sources: {
      "src/app.tsx": `import { consume } from "./consumer";
export let saved = 0;
export function run() { consume(() => { saved = 1; }); }`,
      "src/consumer.tsx": `export function consume(fn) { return 0; }`,
    },
  },
];

describe("record effects", () => {
  it("accepts every deterministic stdlib root admitted by the linker", async () => {
    const expressions = new Map<string, string>([
      ["undefined", "undefined"],
      ["NaN", "NaN"],
      ["Infinity", "Infinity"],
      ["Math", "Math.max(1, 2)"],
      ["JSON", "JSON.stringify({ value: 1 })"],
      ["Number", "Number.isFinite(1)"],
      ["String", "String.fromCharCode(65)"],
      ["Array", "Array.isArray([])"],
      ["Object", "Object.keys({ value: 1 })"],
      ["Error", 'new Error("expected")'],
      ["Date", "new Date(0)"],
      ["Set", "new Set([])"],
      ["Map", "new Map([])"],
    ]);
    const rosterExpressions = [...DETERMINISTIC_STDLIB_GLOBAL_NAMES].map(
      (name) => expressions.get(name) ?? `${name}("probe")`,
    );
    const view = await linkedFixture({
      "src/app.tsx": `export function run() {
  return [${rosterExpressions.join(",\n")}].length;
}`,
    });

    expect(() => analyzeView(view)).not.toThrow();
  });

  it("keeps a helper write on the helper's direct signature", async () => {
    const view = await linkedFixture(internalRecordSources(), {
      entries: [{ entryId: "run", modulePath: "src/entry.tsx", exportName: "run" }],
    });

    const value = expectValue(project(view));

    expect(value.definitions).toContainEqual({
      definition: { modulePath: "src/helper.tsx", localName: "write" },
      direct: signature("write", [WRITE_EDGE]),
      effective: signature("write", [WRITE_EDGE]),
    });
  });

  it("keeps ModuleEffects.functions effective for legacy consumers", async () => {
    const view = await linkedFixture({
      "src/app.tsx": `export let saved = 0;
function write() { saved = 1; }
export function run() { write(); }`,
    });
    const root = view.project.files[0]!.module;

    const legacy = analyzeModule(root);

    expect(legacy.functions.run).toEqual(signature("run", [WRITE_EDGE]));
    expect(JSON.stringify(legacy.functions.run)).toBe(
      JSON.stringify(signature("run", [WRITE_EDGE])),
    );
  });

  it("projects a helper write transitively onto its linked entry", async () => {
    const view = await linkedFixture(internalRecordSources(), {
      entries: [{ entryId: "run", modulePath: "src/entry.tsx", exportName: "run" }],
    });

    const value = expectValue(project(view));

    expect(value.entries).toEqual([
      {
        entryId: "run",
        target: { modulePath: "src/entry.tsx", localName: "run" },
        effective: signature("run", [WRITE_EDGE]),
      },
    ]);
    expect(
      value.definitions.find(
        (row) =>
          row.definition.modulePath === "src/entry.tsx" && row.definition.localName === "run",
      )!.direct.effects,
    ).toEqual([]);
  });

  it.each(OWNER_LOCAL_CASES)(
    "preserves owner-local effects through a $form",
    async ({ sources }) => {
      const view = await linkedFixture(sources);
      const appRoot = view.project.files.find((file) => file.path === "src/app.tsx")!.module;

      expect(analyzeModule(appRoot).functions.run!.effects).toEqual([WRITE_EDGE]);

      const run = expectValue(project(view)).definitions.find(
        (row) => row.definition.modulePath === "src/app.tsx" && row.definition.localName === "run",
      )!;
      expect(run.direct.effects).toEqual([WRITE_EDGE]);
      expect(run.effective.effects).toEqual([WRITE_EDGE]);
    },
  );

  it("projects a returned owner-local closure through its public definition", async () => {
    const view = await linkedFixture({
      "src/app.tsx": `export let saved = 0;
export function make() { return () => { saved = 1; }; }
export function run() { make()(); }`,
    });
    const root = view.project.files[0]!.module;

    expect(analyzeModule(root).functions.run!.effects).toEqual([WRITE_EDGE]);

    const value = expectValue(project(view));
    const effectRow = (localName: string) =>
      value.definitions.find((row) => row.definition.localName === localName)!;
    expect(effectRow("make")).toEqual({
      definition: { modulePath: "src/app.tsx", localName: "make" },
      direct: signature("make", [WRITE_EDGE]),
      effective: signature("make", [WRITE_EDGE]),
    });
    expect(effectRow("run")).toEqual({
      definition: { modulePath: "src/app.tsx", localName: "run" },
      direct: signature("run", []),
      effective: signature("run", [WRITE_EDGE]),
    });
  });

  it("keeps a returned closure's public helper transitive", async () => {
    const view = await linkedFixture({
      "src/app.tsx": `export let saved = 0;
export function write() { saved = 1; }
export function make() { return () => { write(); }; }
export function run() { make()(); }`,
    });

    const value = expectValue(project(view));
    const effectRow = (localName: string) =>
      value.definitions.find((row) => row.definition.localName === localName)!;
    expect(effectRow("make")).toEqual({
      definition: { modulePath: "src/app.tsx", localName: "make" },
      direct: signature("make", []),
      effective: signature("make", [WRITE_EDGE]),
    });
    expect(effectRow("run")).toEqual({
      definition: { modulePath: "src/app.tsx", localName: "run" },
      direct: signature("run", []),
      effective: signature("run", [WRITE_EDGE]),
    });
  });

  it("attributes a directly returned public helper to the returning definition", async () => {
    const view = await linkedFixture(
      {
        "src/app.tsx": `import { write } from "./helper";
export function make() { return write; }`,
        "src/helper.tsx": `export let saved = 0;
export function write() { saved = 1; }`,
      },
      {
        entries: [{ entryId: "make", modulePath: "src/app.tsx", exportName: "make" }],
      },
    );

    const appFacts = analyzeView(view).find((module) => module.modulePath === "src/app.tsx")!;
    expect(appFacts.lexicalCalls).toContainEqual({
      caller: { kind: "definition", localName: "make" },
      calleeLocalName: "write",
      mode: "may-call",
    });
    expect(appFacts.lexicalCalls).not.toContainEqual({
      caller: { kind: "module-init" },
      calleeLocalName: "write",
      mode: "may-call",
    });

    const value = expectValue(project(view));
    expect(value.definitions.find((row) => row.definition.localName === "make")).toEqual({
      definition: { modulePath: "src/app.tsx", localName: "make" },
      direct: signature("make", []),
      effective: signature("make", [WRITE_EDGE]),
    });
    expect(value.entries[0]!.effective.effects).toEqual([WRITE_EDGE]);
    expect(value.moduleInitializations.find((row) => row.modulePath === "src/app.tsx")).toEqual({
      modulePath: "src/app.tsx",
      direct: [],
      effective: [],
    });
  });

  it("projects a module-initializer IIFE onto the initializer owner", async () => {
    const view = await linkedFixture({
      "src/app.tsx": `export let saved = 0;
(() => { saved = 1; })();
export function run() { return 1; }`,
    });

    const facts = analyzeView(view)[0]!;
    expect(facts.moduleInitDirect).toEqual([WRITE_EDGE]);
    expect(expectValue(project(view, [facts])).moduleInitializations[0]).toEqual({
      modulePath: "src/app.tsx",
      direct: [WRITE_EDGE],
      effective: [WRITE_EDGE],
    });
  });

  it("projects an initializer-local opaque callback onto the initializer owner", async () => {
    const view = await linkedFixture({
      "src/app.tsx": `import { consume } from "./consumer";
export let saved = 0;
consume(() => { saved = 1; });
export function run() { return 1; }`,
      "src/consumer.tsx": `export function consume(fn) { return 0; }`,
    });

    const init = expectValue(project(view)).moduleInitializations.find(
      (row) => row.modulePath === "src/app.tsx",
    )!;
    expect(init.direct).toEqual([WRITE_EDGE]);
    expect(init.effective).toEqual([WRITE_EDGE]);
  });

  it("does not project an uninvoked initializer-local closure", async () => {
    const view = await linkedFixture({
      "src/app.tsx": `export let saved = 0;
(() => {
  const never = () => { saved = 1; };
  return 0;
})();
export function run() { return 1; }`,
    });

    const init = expectValue(project(view)).moduleInitializations[0]!;
    expect(init.direct).toEqual([]);
    expect(init.effective).toEqual([]);
  });

  it("records a cross-file import alias as a lexical direct call", async () => {
    const view = await linkedFixture({
      "src/entry.tsx": `import { write as persist } from "./helper";
export function run() { persist(); }`,
      "src/helper.tsx": `export let saved = 0;
export function write() { saved = 1; }`,
    });

    const entryFacts = analyzeView(view).find((module) => module.modulePath === "src/entry.tsx")!;

    expect(entryFacts.lexicalCalls).toEqual([
      {
        caller: { kind: "definition", localName: "run" },
        calleeLocalName: "persist",
        mode: "direct-call",
      },
    ]);
  });

  it("deduplicates one effect reached through two import aliases", async () => {
    const view = await linkedFixture({
      "src/entry.tsx": `import { write as first, write as second } from "./helper";
export function run() { first(); second(); }`,
      "src/helper.tsx": `export let saved = 0;
export function write() { saved = 1; }`,
    });

    const run = expectValue(project(view)).definitions.find(
      (row) => row.definition.modulePath === "src/entry.tsx" && row.definition.localName === "run",
    )!;

    expect(run.effective.effects).toEqual([WRITE_EDGE]);
  });

  it("records a callable handed to another linked callable as may-call", async () => {
    const view = await linkedFixture({
      "src/entry.tsx": `import { write } from "./helper";
import { consume } from "./consumer";
export function run() { return consume(write); }`,
      "src/helper.tsx": `export let saved = 0;
export function write() { saved = 1; }`,
      "src/consumer.tsx": `export function consume(fn) { return 0; }`,
    });

    const entryFacts = analyzeView(view).find((module) => module.modulePath === "src/entry.tsx")!;

    expect(entryFacts.lexicalCalls).toContainEqual({
      caller: { kind: "definition", localName: "run" },
      calleeLocalName: "write",
      mode: "may-call",
    });
  });

  it("reaches a stable project fixed point through recursion", async () => {
    const view = await linkedFixture({
      "src/app.tsx": `export let saved = 0;
export function left() { right(); }
export function right() { saved = 1; left(); }`,
    });

    const value = expectValue(project(view));
    const effectOf = (localName: string) =>
      value.definitions.find((row) => row.definition.localName === localName)!.effective.effects;

    expect(effectOf("left")).toEqual([WRITE_EDGE]);
    expect(effectOf("right")).toEqual([WRITE_EDGE]);
  });

  it("folds an exact external ESM summary into its NF caller", async () => {
    const external: ExternalPartitionDependency = {
      localSlot: "base-remote",
      importingModulePath: "src/entry.tsx",
      localName: "remote",
      target: EXTERNAL_TARGET,
      exportName: "remote",
      callAbi: "linked-call/1",
    };
    const view = await linkedFixture(
      {
        "src/entry.tsx": `import { remote } from "./base";
export function run() { remote(); }`,
        "src/base.tsx": `export function remote() { return 1; }`,
      },
      {
        ownedModulePaths: ["src/entry.tsx"],
        externalPartitions: [external],
        partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
      },
    );

    const value = expectValue(
      project(view, analyzeView(view), [
        {
          target: EXTERNAL_TARGET,
          targetModulePath: "src/base.tsx",
          exportName: "remote",
          callAbi: "linked-call/1",
          signature: signature("remote", [WRITE_EDGE]),
        },
      ]),
    );

    expect(value.definitions[0]!.effective.effects).toEqual([WRITE_EDGE]);
  });

  it("rejects conflicting exact external summaries deterministically", async () => {
    const view = await externalView();
    const summaries: readonly ExternalEffectSummary[] = [
      {
        target: EXTERNAL_TARGET,
        targetModulePath: "src/base.tsx",
        exportName: "remote",
        callAbi: "linked-call/1",
        signature: signature("remote", [WRITE_EDGE]),
      },
      {
        target: EXTERNAL_TARGET,
        targetModulePath: "src/base.tsx",
        exportName: "remote",
        callAbi: "linked-call/1",
        signature: signature("remote", [{ kind: "reads", subject: "module:saved", tier: "exact" }]),
      },
    ];

    const forward = project(view, analyzeView(view), summaries);
    const reversed = project(view, analyzeView(view), [...summaries].reverse());

    expect(forward).toEqual(reversed);
    expect(forward).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          fault: "user",
          reason: "unsupported-external-binding",
          modulePath: "src/entry.tsx",
          localName: "remote",
          repair: {
            id: "choose-supported-execution-profile",
            params: {
              reason: "unsupported-external-binding",
              failure: "conflicting-exact-external-summaries",
              exportName: "remote",
              callAbi: "linked-call/1",
            },
          },
        },
      ],
    });
  });

  it("canonical-deduplicates identical exact external summaries", async () => {
    const view = await externalView();
    const summary: ExternalEffectSummary = {
      target: EXTERNAL_TARGET,
      targetModulePath: "src/base.tsx",
      exportName: "remote",
      callAbi: "linked-call/1",
      signature: signature("remote", [WRITE_EDGE]),
    };

    const value = expectValue(project(view, analyzeView(view), [summary, summary]));

    expect(value.definitions[0]!.effective.effects).toEqual([WRITE_EDGE]);
  });

  it("rejects a missing external summary with KST_EXECUTION_PROFILE_UNSUPPORTED", async () => {
    const external: ExternalPartitionDependency = {
      localSlot: "base-remote",
      importingModulePath: "src/entry.tsx",
      localName: "remote",
      target: EXTERNAL_TARGET,
      exportName: "remote",
      callAbi: "linked-call/1",
    };
    const view = await linkedFixture(
      {
        "src/entry.tsx": `import { remote } from "./base";
export function run() { remote(); }`,
        "src/base.tsx": `export function remote() { return 1; }`,
      },
      {
        ownedModulePaths: ["src/entry.tsx"],
        externalPartitions: [external],
        partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
      },
    );

    const result = project(view);

    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_EXECUTION_PROFILE_UNSUPPORTED", reason: "unsupported-external-binding" },
      ],
    });
  });

  it("keys external summaries by target partition", async () => {
    const external: ExternalPartitionDependency = {
      localSlot: "base-remote",
      importingModulePath: "src/entry.tsx",
      localName: "remote",
      target: EXTERNAL_TARGET,
      exportName: "remote",
      callAbi: "linked-call/1",
    };
    const view = await linkedFixture(
      {
        "src/entry.tsx": `import { remote } from "./base";
export function run() { remote(); }`,
        "src/base.tsx": `export function remote() { return 1; }`,
      },
      {
        ownedModulePaths: ["src/entry.tsx"],
        externalPartitions: [external],
        partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
      },
    );

    const summary = (target: ExternalPartitionTarget) => ({
      target,
      targetModulePath: "src/base.tsx",
      exportName: "remote",
      callAbi: "linked-call/1" as const,
      signature: signature("remote", [WRITE_EDGE]),
    });
    const samePartition = project(view, analyzeView(view), [summary(EXTERNAL_TARGET)]);
    expect(
      expectValue(samePartition).definitions.find((row) => row.definition.localName === "run")!
        .effective.effects,
    ).toContainEqual(WRITE_EDGE);

    const otherPartition = project(view, analyzeView(view), [
      summary({ ...EXTERNAL_TARGET, partitionId: "elsewhere" }),
    ]);
    expect(otherPartition).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_EXECUTION_PROFILE_UNSUPPORTED", reason: "unsupported-external-binding" },
      ],
    });
  });

  it("keys external summaries by declaring module", async () => {
    // Two ESM modules export `remote`; one interpreted unit calls each.
    const slot = (localName: string): ExternalPartitionDependency => ({
      localSlot: `base-${localName}`,
      importingModulePath: "src/entry.tsx",
      localName,
      target: EXTERNAL_TARGET,
      exportName: "remote",
      callAbi: "linked-call/1",
    });
    const view = await linkedFixture(
      {
        "src/entry.tsx": `import { remote } from "./base";
import { remote as other } from "./other";
export function run() { remote(); }
export function runOther() { other(); }`,
        "src/base.tsx": `export function remote() { return 1; }`,
        "src/other.tsx": `export function remote() { return 2; }`,
      },
      {
        ownedModulePaths: ["src/entry.tsx"],
        externalPartitions: [slot("remote"), slot("other")],
        partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
      },
    );
    const READ_EDGE: EffectEdge = { kind: "reads", subject: "module:saved", tier: "exact" };
    const summary = (
      targetModulePath: string,
      effects: readonly EffectEdge[],
    ): ExternalEffectSummary => ({
      target: EXTERNAL_TARGET,
      targetModulePath,
      exportName: "remote",
      callAbi: "linked-call/1",
      signature: signature("remote", effects),
    });
    const effectsOf = (external: readonly ExternalEffectSummary[], localName: string) =>
      expectValue(project(view, analyzeView(view), external)).definitions.find(
        (row) => row.definition.localName === localName,
      )!.effective.effects;

    const both = [summary("src/base.tsx", [WRITE_EDGE]), summary("src/other.tsx", [READ_EDGE])];
    expect(effectsOf(both, "run")).toEqual([WRITE_EDGE]);
    expect(effectsOf(both, "runOther")).toEqual([READ_EDGE]);

    // The other module's summary is not this binding's: the same name does not match it.
    expect(project(view, analyzeView(view), [summary("src/base.tsx", [WRITE_EDGE])])).toMatchObject(
      {
        ok: false,
        diagnostics: [
          {
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
            localName: "other",
            repair: {
              params: {
                failure: "missing-exact-external-summary",
                targetModulePath: "src/other.tsx",
                exportName: "remote",
              },
            },
          },
        ],
      },
    );
  });

  it("is invariant to shuffled set-like facts", async () => {
    const view = await linkedFixture({
      "src/entry.tsx": `import { write as first, write as second } from "./helper";
export function run() { first(); second(); }`,
      "src/helper.tsx": `export let saved = 0;
export function write() { saved = 1; }`,
    });
    const modules = analyzeView(view);
    const shuffled = [...modules].reverse().map((module) => ({
      ...module,
      directFunctions: Object.fromEntries(Object.entries(module.directFunctions).reverse()),
      lexicalCalls: [...module.lexicalCalls].reverse(),
      moduleInitDirect: [...module.moduleInitDirect].reverse(),
    }));

    expect(JSON.stringify(project(view, modules))).toBe(JSON.stringify(project(view, shuffled)));
  });

  it("canonicalizes non-empty direct initializer facts without mutating input", async () => {
    const view = await linkedFixture({
      "src/init.tsx": `export function run() { return 1; }`,
    });
    const initializerEffects: readonly EffectEdge[] = [
      { kind: "writes", subject: "module:b", tier: "exact" },
      { kind: "writes", subject: "module:a", tier: "exact" },
    ];
    const modules = analyzeView(view).map((module) => ({
      ...module,
      moduleInitDirect: initializerEffects,
    }));
    const shuffled = modules.map((module) => ({
      ...module,
      moduleInitDirect: [...module.moduleInitDirect].reverse(),
    }));
    const modulesBefore = JSON.stringify(modules);
    const shuffledBefore = JSON.stringify(shuffled);

    const forward = project(view, modules);
    const reversed = project(view, shuffled);

    expect(JSON.stringify(forward)).toBe(JSON.stringify(reversed));
    expect(expectValue(forward).moduleInitializations[0]!.direct).toEqual([
      { kind: "writes", subject: "module:a", tier: "exact" },
      { kind: "writes", subject: "module:b", tier: "exact" },
    ]);
    expect(JSON.stringify(modules)).toBe(modulesBefore);
    expect(JSON.stringify(shuffled)).toBe(shuffledBefore);
  });

  it("projects an imported helper onto module initialization", async () => {
    const view = await linkedFixture({
      "src/init.tsx": `import { write } from "./helper";
write();
export function run() { return 1; }`,
      "src/helper.tsx": `export let saved = 0;
export function write() { saved = 1; }`,
    });

    const init = expectValue(project(view)).moduleInitializations.find(
      (row) => row.modulePath === "src/init.tsx",
    )!;

    expect(init.direct).toEqual([]);
    expect(init.effective).toEqual([WRITE_EDGE]);
  });

  it("rejects a missing module analysis deterministically", async () => {
    const view = await linkedFixture(internalRecordSources());
    const modules = analyzeView(view).filter((module) => module.modulePath !== "src/helper.tsx");

    const result = project(view, modules);

    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_EXECUTION_PROFILE_UNSUPPORTED", reason: "unsupported-external-binding" },
      ],
    });
  });

  it("rejects an unresolved lexical edge without cross-module name matching", async () => {
    const view = await linkedFixture(internalRecordSources());
    const modules = analyzeView(view).map((module) =>
      module.modulePath === "src/entry.tsx"
        ? {
            ...module,
            lexicalCalls: [
              ...module.lexicalCalls,
              {
                caller: { kind: "definition" as const, localName: "run" },
                calleeLocalName: "ghost",
                mode: "direct-call" as const,
              },
            ],
          }
        : module,
    );

    const result = project(view, modules);

    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_EXECUTION_PROFILE_UNSUPPORTED", reason: "unsupported-external-binding" },
      ],
    });
  });

  it("rejects an internal binding alias cycle", async () => {
    const linked = await linkedFixture({
      "src/app.tsx": `export function run() { return 1; }`,
    });
    const view: NfRecordView = {
      ...linked,
      bindings: [
        ...linked.bindings,
        {
          kind: "internal-cell",
          from: { modulePath: "src/app.tsx", localName: "a" },
          to: { modulePath: "src/app.tsx", localName: "b" },
        },
        {
          kind: "internal-cell",
          from: { modulePath: "src/app.tsx", localName: "b" },
          to: { modulePath: "src/app.tsx", localName: "a" },
        },
      ],
    };
    const modules = analyzeView(linked).map((module) => ({
      ...module,
      lexicalCalls: [
        ...module.lexicalCalls,
        {
          caller: { kind: "definition" as const, localName: "run" },
          calleeLocalName: "a",
          mode: "direct-call" as const,
        },
      ],
    }));

    const result = project(view, modules);

    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_EXECUTION_PROFILE_UNSUPPORTED", reason: "unsupported-external-binding" },
      ],
    });
  });

  it("reports a callee unit's refusal once, not again at its callers", async () => {
    const view = await linkedFixture(internalRecordSources());
    const modules = analyzeView(view).map((module) =>
      module.modulePath === "src/helper.tsx"
        ? {
            ...module,
            lexicalCalls: [
              ...module.lexicalCalls,
              {
                caller: { kind: "definition" as const, localName: "write" },
                calleeLocalName: "ghost",
                mode: "direct-call" as const,
              },
            ],
          }
        : module,
    );

    const result = project(view, modules);

    expect(result).toMatchObject({
      ok: false,
      diagnostics: [{ modulePath: "src/helper.tsx", localName: "ghost" }],
    });
    if (!result.ok) expect(result.diagnostics).toHaveLength(1);
  });
});

describe("per-unit linked effects", () => {
  const REMOTE_SLOT: ExternalPartitionDependency = {
    localSlot: "base-remote",
    importingModulePath: "src/a.tsx",
    localName: "remote",
    target: EXTERNAL_TARGET,
    exportName: "remote",
    callAbi: "linked-call/1",
  };
  // c -> b -> a -> remote (ESM); d -> e is unrelated to the ESM callee.
  const chain = () =>
    linkedFixture(
      {
        "src/a.tsx": `import { remote } from "./base";
export function fa() { remote(); }`,
        "src/b.tsx": `import { fa } from "./a";
export function fb() { fa(); }`,
        "src/c.tsx": `import { fb } from "./b";
export function fc() { fb(); }`,
        "src/d.tsx": `import { fe } from "./e";
export function fd() { fe(); }`,
        "src/e.tsx": `export let saved = 0;
export function fe() { saved = 1; }`,
        "src/base.tsx": `export function remote() { return 1; }`,
      },
      {
        ownedModulePaths: ["src/a.tsx", "src/b.tsx", "src/c.tsx", "src/d.tsx", "src/e.tsx"],
        entries: [{ entryId: "c", modulePath: "src/c.tsx", exportName: "fc" }],
        externalPartitions: [REMOTE_SLOT],
        partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
      },
    );
  const remote = (effects: readonly EffectEdge[]): ExternalEffectSummary => ({
    target: EXTERNAL_TARGET,
    targetModulePath: "src/base.tsx",
    exportName: "remote",
    callAbi: "linked-call/1",
    signature: signature("remote", effects),
  });
  const unitsOf = (result: ReturnType<typeof project>) => recordEffectsClaimOwnerV1(result)!.units;

  it("composes units that read their callee units' exported signatures", async () => {
    const view = await chain();
    const units = unitsOf(project(view, analyzeView(view), [remote([WRITE_EDGE])]));

    expect([...units.keys()]).toEqual([
      "src/a.tsx",
      "src/b.tsx",
      "src/c.tsx",
      "src/d.tsx",
      "src/e.tsx",
    ]);
    expect(units.get("src/c.tsx")!.reads).toEqual(["src/b.tsx"]);
    expect(units.get("src/b.tsx")!.reads).toEqual(["src/a.tsx"]);
    expect(units.get("src/a.tsx")!.reads).toEqual([]);
    // The summary rows: each exported definition's effective signature.
    expect(units.get("src/b.tsx")!.exported).toEqual([
      { name: "fb", signature: signature("fb", [WRITE_EDGE]) },
    ]);
    expect(units.get("src/c.tsx")!.entries.map((row) => row.effective.effects)).toEqual([
      [WRITE_EDGE],
    ]);
  });

  it("an ESM callee's effect change changes exactly the units its calls reach", async () => {
    const view = await chain();
    const modules = analyzeView(view);
    const before = unitsOf(project(view, modules, [remote([])]));
    const after = unitsOf(project(view, modules, [remote([WRITE_EDGE])]));

    const changed = [...after.keys()].filter(
      (path) => !sameLinkedUnitEffectsV1(before.get(path), after.get(path)),
    );
    expect(changed).toEqual(["src/a.tsx", "src/b.tsx", "src/c.tsx"]);
    for (const path of changed)
      expect(after.get(path)!.exported).not.toEqual(before.get(path)!.exported);
  });

  it("refuses a composition in which a unit read a unit that initializes after it", async () => {
    const view = await chain();
    const facts = new Map(analyzeView(view).map((row) => [row.modulePath, row]));
    const units = new Map<string, LinkedUnitEffectsResult>();
    for (const step of view.initialization) {
      if (step.kind !== "evaluate") continue;
      const module = view.modules.find((row) => row.path === step.modulePath)!;
      units.set(
        module.path,
        projectLinkedUnitEffects({
          modulePath: module.path,
          facts: facts.get(module.path)!,
          bindings: view.bindings.filter((row) => row.from.modulePath === module.path),
          exports: module.exports,
          entries: view.entries.filter((row) => row.target.modulePath === module.path),
          imported: (target) => {
            const unit = units.get(target.modulePath);
            if (unit === undefined || !unit.ok) return { kind: "unavailable" };
            const row = unit.value.exported.find(
              (candidate) => candidate.name === target.localName,
            );
            return row === undefined ? undefined : { kind: "signature", signature: row.signature };
          },
          external: [remote([])],
        }),
      );
    }
    expect(composeRecordEffects(view, units).ok).toBe(true);
    const reordered: NfRecordView = {
      ...view,
      initialization: [
        ...view.initialization.filter((step) => step.kind !== "evaluate"),
        ...view.initialization.filter((step) => step.kind === "evaluate").reverse(),
      ],
    };
    expect(() => composeRecordEffects(reordered, units)).toThrow(/does not initialize before it/);
  });
});

const RECORD_HELPER = `export function confirmedAction(spec: {
  readonly label: string;
  readonly input: (row: { id: string }) => { id: string };
  readonly run: (input: { id: string }) => Promise<void>;
}) {
  return {
    label: spec.label,
    capture: (row: { id: string }) => {
      const input = spec.input(row);
      return { invoke: () => spec.run(input) };
    },
  };
}
`;

const RECORD_CALLER = `import { useAction } from "@solidjs/router";
import { track } from "analytics";
import { confirmedAction } from "./actions";
export function View(props: { archive: unknown }) {
  const run = useAction(props.archive);
  const action = confirmedAction({
    label: "Archive",
    input: (row) => ({ id: row.id }),
    run: async (input) => { track(input.id); await run(input); },
  });
  return <Consumer action={action} />;
}
`;

const RECORD_FOREIGN_IMPORTS = [
  { local: "useAction", specifier: "@solidjs/router", imported: "useAction" },
  { local: "track", specifier: "analytics", imported: "track" },
] as const;

/**
 * The caller's spec also carries a callback the helper never calls. Only an opaque call of the
 * helper, which may call every callback it holds (with unmodelled data), charges `mark`.
 */
function withUnusedCallback(caller: string): string {
  return caller
    .replace('import { track } from "analytics";', 'import { mark, track } from "analytics";')
    .replace('label: "Archive",', 'label: "Archive",\n    unused: () => mark(),');
}
const MARK_IMPORTS = [
  ...RECORD_FOREIGN_IMPORTS,
  { local: "mark", specifier: "analytics", imported: "mark" },
];
const OPAQUE_HELPER_EFFECTS = [
  "calls foreign:@solidjs/router#useAction (envelope)",
  "calls foreign:analytics#mark (envelope)",
  "calls foreign:analytics#track (envelope)",
];

/** Normalize a helper module and its caller; resolve the caller's helper import. */
async function helperProject(
  helper: string,
  caller: string = RECORD_CALLER,
): Promise<{
  readonly helperRoot: NormNode;
  readonly callerRoot: NormNode;
  readonly imports: readonly ProjectFunctionImport[];
}> {
  const normalized = await normalizeProjectModules(
    [
      { path: "src/actions.ts", source: helper },
      { path: "src/View.tsx", source: caller },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const helperFile = normalized.files.find((file) => file.path === "src/actions.ts")!;
  const helperRoot = helperFile.nf;
  const callerRoot = normalized.files.find((file) => file.path === "src/View.tsx")!.nf;
  const declaration = helperRoot.children.find(
    (node) => declarationLocalNames(node)[0] === "confirmedAction",
  )!;
  return {
    helperRoot,
    callerRoot,
    imports: [
      {
        local: "confirmedAction",
        modulePath: "src/actions.ts",
        exportName: "confirmedAction",
        declaration,
        moduleBindings: new Set([
          ...helperFile.imports.map((binding) => binding.local),
          ...helperRoot.children.flatMap((node) => declarationLocalNames(node)),
        ]),
      },
    ],
  };
}

function callerEffects(
  root: NormNode,
  imports: readonly ProjectFunctionImport[] | undefined,
  foreignImports: readonly ForeignImport[] = RECORD_FOREIGN_IMPORTS,
): readonly string[] {
  return analyzeModule(root, {
    foreignImports,
    grants: [],
    ...(imports === undefined ? {} : { projectFunctionImports: imports }),
  }).functions.View!.effects.map(renderEffect);
}

describe("imported parametric function instantiation", () => {
  it("instantiates an imported callback helper with the caller's closures", async () => {
    const { helperRoot, callerRoot, imports } = await helperProject(RECORD_HELPER);

    // Without the resolved import the helper is an opaque name, so its
    // callbacks escape with unmodelled arguments, the unused one included.
    const marked = await helperProject(RECORD_HELPER, withUnusedCallback(RECORD_CALLER));
    expect(callerEffects(marked.callerRoot, undefined, MARK_IMPORTS)).toEqual(
      OPAQUE_HELPER_EFFECTS,
    );
    expect(callerEffects(marked.callerRoot, marked.imports, MARK_IMPORTS)).toEqual([
      "calls foreign:@solidjs/router#useAction (envelope)",
      "calls foreign:analytics#track (envelope)",
    ]);
    // The helper's own entry has no caller-independent authority.
    expect(analyzeModule(helperRoot).functions.confirmedAction).toEqual({
      name: "confirmedAction",
      effects: [],
    });
    // The callback effects reached through `capture().invoke()` stay on the
    // caller, and match the same helper declared in the caller's module.
    const effects = callerEffects(callerRoot, imports);
    expect(effects).toEqual([
      "calls foreign:@solidjs/router#useAction (envelope)",
      "calls foreign:analytics#track (envelope)",
    ]);
    const local = await normalizeProjectModules(
      [
        {
          path: "src/View.tsx",
          source:
            RECORD_CALLER.replace('import { confirmedAction } from "./actions";\n', "") +
            RECORD_HELPER,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    expect(callerEffects(local.files[0]!.nf, [])).toEqual(effects);
  });

  it("re-derives the instantiation from the current helper declaration", async () => {
    const { callerRoot, imports } = await helperProject(
      RECORD_HELPER.replace(
        "return { invoke: () => spec.run(input) };",
        "return { invoke: () => input };",
      ),
    );
    expect(callerEffects(callerRoot, imports)).toEqual([
      "calls foreign:@solidjs/router#useAction (envelope)",
    ]);
  });

  it("instantiates an arrow const helper like its function spelling", async () => {
    const { callerRoot, imports } = await helperProject(
      RECORD_HELPER.replace(
        "export function confirmedAction(spec: {",
        "export const confirmedAction = (spec: {",
      )
        .replace("}) {\n  return {", "}) => {\n  return {")
        .replace(/\n$/, ";\n"),
    );
    expect(imports[0]!.declaration.kind).toBe("VarDecl");
    expect(callerEffects(callerRoot, imports)).toEqual([
      "calls foreign:@solidjs/router#useAction (envelope)",
      "calls foreign:analytics#track (envelope)",
    ]);
  });

  const GLOBAL_READING_HELPER = RECORD_HELPER.replace(
    "      const input = spec.input(row);",
    "      const input = { id: String(spec.input(row).id) };\n      console.log(JSON.stringify(input));",
  );

  it("instantiates a helper that reads stdlib and client globals", async () => {
    const { helperRoot, callerRoot, imports } = await helperProject(GLOBAL_READING_HELPER);
    expect(analyzeModule(helperRoot).functions.confirmedAction).toEqual({
      name: "confirmedAction",
      effects: [],
    });
    expect(callerEffects(callerRoot, imports)).toEqual([
      "calls foreign:@solidjs/router#useAction (envelope)",
      "calls foreign:analytics#track (envelope)",
    ]);
  });

  it("calls the helper opaquely when the helper's module binds a global the helper reads", async () => {
    const { callerRoot, imports } = await helperProject(
      `import { JSON } from "json5";\n${GLOBAL_READING_HELPER}`,
      withUnusedCallback(RECORD_CALLER),
    );
    expect(callerEffects(callerRoot, imports, MARK_IMPORTS)).toEqual(OPAQUE_HELPER_EFFECTS);
  });

  it("calls the helper opaquely when the caller's module binds a global the helper reads", async () => {
    const { callerRoot, imports } = await helperProject(
      GLOBAL_READING_HELPER,
      withUnusedCallback(RECORD_CALLER).replace(
        'import { mark, track } from "analytics";',
        'import { JSON, mark, track } from "analytics";',
      ),
    );
    expect(
      callerEffects(callerRoot, imports, [
        ...MARK_IMPORTS,
        { local: "JSON", specifier: "analytics", imported: "JSON" },
      ]),
    ).toEqual(OPAQUE_HELPER_EFFECTS);
  });

  it.each([
    [
      "stores a callback in module state",
      `let saved: unknown = undefined;\n${RECORD_HELPER.replace(
        "return {\n    label",
        "saved = spec.run;\n  return {\n    label",
      )}`,
    ],
    [
      // A client module cannot import a Karst capability at all (KST_SERVER_FUNCTION_INVALID);
      // any module binding it could pass is equally outside the helper.
      "passes one of its module bindings to a callback",
      `import { client } from "store";\n${RECORD_HELPER.replace(
        "spec.run(input)",
        "spec.run(client)",
      )}`,
    ],
    [
      "calls one of its own module bindings",
      `import { log } from "logger";\n${RECORD_HELPER.replace(
        "const input = spec.input(row);",
        "const input = spec.input(row);\n      log(input);",
      )}`,
    ],
  ])("calls the helper opaquely when it %s", async (_label, helper) => {
    const { callerRoot, imports } = await helperProject(helper, withUnusedCallback(RECORD_CALLER));
    expect(callerEffects(callerRoot, imports, MARK_IMPORTS)).toEqual(OPAQUE_HELPER_EFFECTS);
  });

  it("runs a helper handed to opaque code with unmodelled arguments", async () => {
    const { callerRoot, imports } = await helperProject(
      RECORD_HELPER,
      RECORD_CALLER.replace(
        "  return <Consumer action={action} />;",
        "  register(confirmedAction);\n  return <Consumer action={action} />;",
      ).replace(
        'import { track } from "analytics";',
        'import { register, track } from "analytics";',
      ),
    );
    expect(
      callerEffects(callerRoot, imports, [
        ...RECORD_FOREIGN_IMPORTS,
        { local: "register", specifier: "analytics", imported: "register" },
      ]),
    ).toEqual([
      "calls foreign:@solidjs/router#useAction (envelope)",
      "calls foreign:analytics#register (envelope)",
      "calls foreign:analytics#track (envelope)",
    ]);
  });

  const REGISTER_IMPORTS = [
    ...RECORD_FOREIGN_IMPORTS,
    { local: "register", specifier: "analytics", imported: "register" },
  ];

  it("charges the caller's callbacks when it hands the helper's result to an opaque consumer", async () => {
    const { callerRoot, imports } = await helperProject(
      RECORD_HELPER,
      RECORD_CALLER.replace(
        "  return <Consumer action={action} />;",
        "  register(action);\n  return <Consumer action={action} />;",
      ).replace(
        'import { track } from "analytics";',
        'import { register, track } from "analytics";',
      ),
    );
    // The opaque consumer may invoke `capture` with any row: the caller's `row.id`
    // closure reads unmodelled data.
    expect(callerEffects(callerRoot, imports, REGISTER_IMPORTS)).toEqual([
      "calls foreign:@solidjs/router#useAction (envelope)",
      "calls foreign:analytics#register (envelope)",
      "calls foreign:analytics#track (envelope)",
    ]);
  });

  it("calls the helper opaquely when its result is bound at module scope", async () => {
    const { callerRoot, imports } = await helperProject(
      RECORD_HELPER,
      `import { mark, track } from "analytics";
import { confirmedAction } from "./actions";
export const action = confirmedAction({
  label: "Archive",
  unused: () => mark(),
  input: (row) => ({ id: row.id }),
  run: async (input) => { track(input.id); },
});
export function View() { return <Consumer action={action} />; }
`,
    );
    // Module initialization makes the opaque call, so the callbacks are its effects; `View`
    // only reads the call's unmodelled result.
    expect(callerEffects(callerRoot, imports, MARK_IMPORTS)).toEqual([]);
  });

  it("does not instantiate the client helper for a server-tier caller", async () => {
    const normalized = await normalizeProjectModules(
      [
        { path: "src/actions.ts", source: RECORD_HELPER },
        {
          path: "src/server.ts",
          source: `import { mark, track } from "analytics";
import { confirmedAction } from "./actions";
export async function archive(id: string) {
  "use server";
  const action = confirmedAction({
    label: "Archive",
    unused: () => mark(),
    input: (row) => ({ id: row.id }),
    run: async (input) => { track(input.id); },
  });
  return action.label;
}
`,
        },
      ],
      {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
        admitsServerTierSpecifier: () => true,
      },
    );
    const helperRoot = normalized.files.find((file) => file.path === "src/actions.ts")!.nf;
    const serverRoot = normalized.files.find((file) => file.path === "src/server.ts")!.nf;
    const declaration = helperRoot.children.find((node) => node.kind === "FuncDecl")!;
    // The helper stays an opaque call, which may run the unused callback.
    expect(
      analyzeModule(serverRoot, {
        foreignImports: MARK_IMPORTS,
        grants: [],
        projectFunctionImports: [
          {
            local: "confirmedAction",
            modulePath: "src/actions.ts",
            exportName: "confirmedAction",
            declaration,
            moduleBindings: new Set(["confirmedAction"]),
          },
        ],
      }).functions.archive!.effects.map(renderEffect),
    ).toEqual([
      "calls foreign:analytics#mark (envelope)",
      "calls foreign:analytics#track (envelope)",
    ]);
  });
});
