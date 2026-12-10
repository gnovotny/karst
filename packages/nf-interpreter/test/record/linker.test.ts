import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, it } from "vitest";

import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  declarationLocalNames,
  type ExternalPartitionDependency,
  type NfDiagnostic,
  type NfRecordView,
  type NfProjectEnvelope,
  type NormNode,
  type PartitionManifest,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";

import { Call, ChainCall } from "@karst/nf-core/nodes";
import {
  deriveNfProjections,
  deriveNfProjectionsCold,
  nfDeclarationGraphCold,
  type LinkNfOptions,
  type NfDeclarationGraph,
  type NfProjectionState,
} from "@karst/nf-interpreter";

import { coldAdmit, coldAdmitted } from "./cold-link";

/** Cold preparation under the fixed profile; the admitted record view. */
function linkNfRecord(
  project: NfProjectEnvelope,
  manifest: PartitionManifest,
  options?: LinkNfOptions,
):
  | { readonly ok: true; readonly view: NfRecordView }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] } {
  const result = coldAdmit(project, manifest, options);
  return result.ok ? { ok: true, view: result.view } : result;
}

/** A call's runtime and type arguments. */
function callArguments(call: NormNode): {
  readonly runtimeArguments: readonly NormNode[];
  readonly typeArguments: readonly NormNode[];
} {
  if (Call.is(call))
    return { runtimeArguments: Call.args(call), typeArguments: Call.typeArgs(call) };
  if (ChainCall.is(call))
    return { runtimeArguments: ChainCall.args(call), typeArguments: ChainCall.typeArgs(call) };
  throw new Error(`not a call: ${call.kind}`);
}

type ManifestOptions = {
  readonly entries?: readonly string[];
  readonly externalPartitions?: readonly ExternalPartitionDependency[];
  readonly partitionDependencyEdges?: PartitionManifest["partitionDependencyEdges"];
  readonly environment?: PartitionManifest["environment"];
};

async function projectOf(
  sources: Readonly<Record<string, string>>,
  normalizeOptions: { readonly admitsVehicleSpecifier?: (specifier: string) => boolean } = {},
): Promise<NfProjectEnvelope> {
  const project = await normalizeProjectModules(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
    { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptions },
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
): { readonly modulePath: string; readonly localName: string; readonly declaration: NormNode } {
  // `path#name` selects one module's declaration when two modules declare the name.
  const separator = name.lastIndexOf("#");
  const path = separator < 0 ? undefined : name.slice(0, separator);
  const localName = name.slice(separator + 1);
  const matches = project.files
    .filter((file) => path === undefined || file.path === path)
    .flatMap((file) =>
      file.module.children
        .filter((declaration) => declarationLocalNames(declaration).includes(localName))
        .map((declaration) => ({ modulePath: file.path, localName, declaration })),
    );
  expect(matches, `one declaration named ${name}`).toHaveLength(1);
  return matches[0]!;
}

function manifestOwning(
  project: NfProjectEnvelope,
  names: readonly string[],
  options: ManifestOptions = {},
): PartitionManifest {
  const declarations = names.map((name) => declarationOf(project, name));
  const modulePaths = [...new Set(declarations.map((row) => row.modulePath))].sort();
  const entries = options.entries ?? [];
  return {
    partitionId: "nf",
    projection: "server",
    ownedModules: modulePaths.map((modulePath) => ({
      modulePath,
      moduleId: project.files.find((file) => file.path === modulePath)!.module.id,
    })),
    owned: declarations.map(({ localName, modulePath, declaration }) => ({
      modulePath,
      localName,
      nodeId: declaration.id,
      cellKind: declaration.kind === "VarDecl" ? "state" : "definition",
    })),
    entries: entries.map((name) => {
      const { modulePath, localName } = declarationOf(project, name);
      return {
        entryId: name,
        modulePath,
        exportName: localName,
        callAbi: "linked-call/1" as const,
      };
    }),
    externalPartitions: options.externalPartitions ?? [],
    partitionDependencyEdges: options.partitionDependencyEdges ?? [],
    environment: options.environment ?? [],
  };
}

function expectView(result: ReturnType<typeof linkNfRecord>): NfRecordView {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.view;
}

function countOwnedNode(view: NfRecordView, name: string): number {
  return view.modules.reduce(
    (count, module) =>
      count + module.body.filter((node) => declarationLocalNames(node).includes(name)).length,
    0,
  );
}

function reasons(result: ReturnType<typeof linkNfRecord>): readonly string[] {
  expect(result.ok).toBe(false);
  return result.ok ? [] : result.diagnostics.map((diagnostic) => diagnostic.reason);
}

describe("linkNfRecord", () => {
  it("admits conventional mixed-case TSX project paths", async () => {
    const project = await projectOf({
      "src/App.tsx": "export function app(value: string) { return value; }",
    });
    const view = expectView(
      linkNfRecord(project, manifestOwning(project, ["app"], { entries: ["app"] })),
    );
    expect(view.modules.map((module) => module.path)).toContain("src/App.tsx");
  });

  it("classifies deterministic stdlib globals as built-in lexical roots", async () => {
    const project = await projectOf({
      "app.tsx": `const values = [undefined, NaN, Infinity, Math, JSON, Number, String, Array, Object, Error, Date, Set, Map];
export function entry() { return values.length; }`,
    });

    const view = expectView(
      linkNfRecord(project, manifestOwning(project, ["values", "entry"], { entries: ["entry"] })),
    );

    expect(view.bindings).toEqual([
      {
        kind: "internal-cell",
        from: { modulePath: "app.tsx", localName: "values" },
        to: { modulePath: "app.tsx", localName: "values" },
      },
    ]);
  });

  it("does not reclassify an imported capability alias as a stdlib root", async () => {
    const project = await projectOf({
      "app.tsx": `import { currentUser as Math } from "karst/auth";
export function entry() { return Math(); }`,
    });
    const manifest = manifestOwning(project, ["entry"], {
      entries: ["entry"],
      environment: [
        {
          localSlot: "auth-current-user",
          importingModulePath: "app.tsx",
          localName: "Math",
          specifier: "karst/auth",
          importedName: "currentUser",
          bindingClass: "capability",
        },
      ],
    });

    const view = expectView(linkNfRecord(project, manifest));
    expect(view.bindings).toContainEqual({
      kind: "environment",
      from: { modulePath: "app.tsx", localName: "Math" },
      slot: "auth-current-user",
      bindingClass: "capability",
    });
    expect(reasons(linkNfRecord(project, { ...manifest, environment: [] }))).toContain(
      "missing-binding",
    );
  });

  it("shares one same-file helper body across two entries", async () => {
    const project = await projectOf({
      "app.tsx": `export function helper(x) { return x + 1; }
export function a(x) { return helper(x); }
export function b(x) { return helper(x) * 2; }`,
    });

    const view = expectView(
      linkNfRecord(project, manifestOwning(project, ["a", "b", "helper"], { entries: ["a", "b"] })),
    );

    expect(countOwnedNode(view, "helper")).toBe(1);
    expect(view.bindings).toContainEqual({
      kind: "internal-cell",
      from: { modulePath: "app.tsx", localName: "helper" },
      to: { modulePath: "app.tsx", localName: "helper" },
    });
  });

  it("links a cross-file imported helper", async () => {
    const project = await projectOf({
      "app.tsx": `import { helper } from "./tools";
export function entry(x) { return helper(x); }`,
      "tools.tsx": `export function helper(x) { return x + 1; }`,
    });

    const view = expectView(
      linkNfRecord(project, manifestOwning(project, ["entry", "helper"], { entries: ["entry"] })),
    );

    expect(view.bindings).toContainEqual({
      kind: "internal-cell",
      from: { modulePath: "app.tsx", localName: "helper" },
      to: { modulePath: "tools.tsx", localName: "helper" },
    });
    expect(
      view.initialization.filter((step) => step.kind === "evaluate").map((step) => step.modulePath),
    ).toEqual(["tools.tsx", "app.tsx"]);
    expect(view.initialization.map((step) => step.kind)).toEqual([
      "allocate",
      "allocate",
      "hoist",
      "hoist",
      "alias",
      "evaluate",
      "evaluate",
    ]);
  });

  it("hoists function declarations only; arrow consts and arrow components initialize in order", async () => {
    const project = await projectOf({
      "app.tsx": `export function entry(x) { return helper(x); }
export const helper = (x) => x + 1;
export function Panel() { return <p />; }
export const Card = () => <p />;`,
    });

    const view = expectView(
      linkNfRecord(
        project,
        manifestOwning(project, ["entry", "helper", "Panel", "Card"], {
          entries: ["entry", "helper"],
        }),
      ),
    );

    expect(
      view.initialization
        .filter((step) => step.kind === "hoist")
        .map((step) => (step.kind === "hoist" ? step.localName : "")),
    ).toEqual(["Panel", "entry"]);
  });

  it("links an internal project import used only during module initialization", async () => {
    const project = await projectOf({
      "init.tsx": `import { write } from "./helper";
write();
export function run() { return 1; }`,
      "helper.tsx": `export function write() { return 1; }`,
    });

    const view = expectView(
      linkNfRecord(project, manifestOwning(project, ["run", "write"], { entries: ["run"] })),
    );

    expect(view.bindings).toContainEqual({
      kind: "internal-cell",
      from: { modulePath: "init.tsx", localName: "write" },
      to: { modulePath: "helper.tsx", localName: "write" },
    });
  });

  it("links an external partition import used only during module initialization", async () => {
    const project = await projectOf({
      "init.tsx": `import { write } from "./helper";
write();
export function run() { return 1; }`,
      "helper.tsx": `export function write() { return 1; }`,
    });
    const external: ExternalPartitionDependency = {
      localSlot: "base-write",
      importingModulePath: "init.tsx",
      localName: "write",
      target: {
        kind: "same-image",
        partitionId: "base",
      },
      exportName: "write",
      callAbi: "linked-call/1",
    };

    const view = expectView(
      linkNfRecord(
        project,
        manifestOwning(project, ["run"], {
          entries: ["run"],
          externalPartitions: [external],
          partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
        }),
      ),
    );

    expect(view.bindings).toContainEqual({
      kind: "external-export",
      from: { modulePath: "init.tsx", localName: "write" },
      target: external.target,
      targetModulePath: "helper.tsx",
      exportName: "write",
      callAbi: "linked-call/1",
    });
  });

  it("links an environment import used only during module initialization", async () => {
    const project = await projectOf({
      "init.tsx": `import { currentUser } from "karst/auth";
currentUser();
export function run() { return 1; }`,
    });

    const view = expectView(
      linkNfRecord(
        project,
        manifestOwning(project, ["run"], {
          entries: ["run"],
          environment: [
            {
              localSlot: "auth-current-user",
              importingModulePath: "init.tsx",
              localName: "currentUser",
              specifier: "karst/auth",
              importedName: "currentUser",
              bindingClass: "capability",
            },
          ],
        }),
      ),
    );

    expect(view.bindings).toContainEqual({
      kind: "environment",
      from: { modulePath: "init.tsx", localName: "currentUser" },
      slot: "auth-current-user",
      bindingClass: "capability",
    });
  });

  it("admission retains exact external and environment bindings used only by executed parameter defaults", async () => {
    const project = await projectOf({
      "app.tsx": `import { helper } from "./tools";
import { currentUser } from "karst/auth";
function initialize(callback = helper(), user = currentUser()) {
  return [callback, user];
}
const initialized = initialize();
export function run() { return initialized; }`,
      "tools.tsx": `export function helper() { return 1; }`,
    });
    const external: ExternalPartitionDependency = {
      localSlot: "base-helper",
      importingModulePath: "app.tsx",
      localName: "helper",
      target: {
        kind: "same-image",
        partitionId: "base",
      },
      exportName: "helper",
      callAbi: "linked-call/1",
    };
    const environment: PartitionManifest["environment"][number] = {
      localSlot: "auth-current-user",
      importingModulePath: "app.tsx",
      localName: "currentUser",
      specifier: "karst/auth",
      importedName: "currentUser",
      bindingClass: "capability",
    };
    const partition = manifestOwning(project, ["initialize", "initialized", "run"], {
      entries: ["run"],
      externalPartitions: [external],
      partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
      environment: [environment],
    });

    const linked = expectView(linkNfRecord(project, partition));
    expect(linked.bindings).toEqual(
      expect.arrayContaining([
        {
          kind: "external-export",
          from: { modulePath: "app.tsx", localName: "helper" },
          target: external.target,
          targetModulePath: "tools.tsx",
          exportName: "helper",
          callAbi: "linked-call/1",
        },
        {
          kind: "environment",
          from: { modulePath: "app.tsx", localName: "currentUser" },
          slot: "auth-current-user",
          bindingClass: "capability",
        },
      ]),
    );
    expect(coldAdmit(project, partition)).toMatchObject({ ok: true });

    expect(
      coldAdmit(project, {
        ...partition,
        externalPartitions: [],
        partitionDependencyEdges: [],
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ reason: "missing-binding", localName: "helper" })],
    });
    expect(coldAdmit(project, { ...partition, environment: [] })).toMatchObject({
      ok: false,
      diagnostics: [
        expect.objectContaining({ reason: "missing-binding", localName: "currentUser" }),
      ],
    });
  });

  it("refuses an unresolved reference used only during module initialization", async () => {
    const project = await projectOf({
      "init.tsx": `import { write } from "./helper";
write();
export function run() { return 1; }`,
      "helper.tsx": `export function write() { return 1; }`,
    });

    const result = linkNfRecord(project, manifestOwning(project, ["run"], { entries: ["run"] }));

    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "missing-binding",
          modulePath: "init.tsx",
          localName: "write",
        },
      ],
    });
  });

  it("refuses a vehicle-authenticated solid-js generic call without a supported binding", async () => {
    const project = await projectOf(
      {
        "app.tsx": `import { createSignal, createEffect } from "solid-js";
export function entry() {
  const [n] = createSignal<number>(0);
  const result = createEffect(() => 1, value => value);
  return result;
}`,
      },
      { admitsVehicleSpecifier: (specifier) => specifier === "solid-js" },
    );

    const calls: NormNode[] = [];
    const walk = (node: NormNode): void => {
      if (node.kind === "Call" || node.kind === "ChainCall") calls.push(node);
      for (const child of node.children) walk(child);
    };
    walk(project.files.find((file) => file.path === "app.tsx")!.module);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const call of calls) {
      const parts = callArguments(call);
      expect(parts.runtimeArguments.some((child) => child.kind === "TypeAnn")).toBe(false);
      expect(parts.typeArguments.every((child) => child.kind === "TypeAnn")).toBe(true);
    }
    const generic = calls.filter((call) => callArguments(call).typeArguments.length > 0);
    expect(generic).toHaveLength(1);
    expect(callArguments(generic[0]!).runtimeArguments.map((child) => child.kind)).toEqual([
      "NumLit",
    ]);
    expect(
      callArguments(generic[0]!).typeArguments.map((child) => child.children[0]!.atoms[0]),
    ).toEqual(["number"]);
    const boundEffect = calls.find((call) => callArguments(call).runtimeArguments.length === 2);
    expect(boundEffect, "bound createEffect call").toBeDefined();
    expect(callArguments(boundEffect!).runtimeArguments.map((child) => child.kind)).toEqual([
      "Arrow",
      "Arrow",
    ]);

    const partition = manifestOwning(project, ["entry"], { entries: ["entry"] });
    const result = linkNfRecord(project, partition);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "missing-binding",
          modulePath: "app.tsx",
          localName: "createSignal",
        }),
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "missing-binding",
          modulePath: "app.tsx",
          localName: "createEffect",
        }),
      ]),
    );
    expect(result.diagnostics.map((diagnostic) => diagnostic.localName)).not.toContain("number");

    expect(coldAdmit(project, partition)).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "missing-binding",
          localName: "createSignal",
        }),
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "missing-binding",
          localName: "createEffect",
        }),
      ]),
    });
  });

  it("does not refuse a generic ordinary call by callee spelling", async () => {
    const project = await projectOf({
      "app.tsx": `const createSignal: <T>(value: T) => T = value => value;
export function entry() { return createSignal<number>(0); }`,
    });
    const partition = manifestOwning(project, ["createSignal", "entry"], { entries: ["entry"] });
    const view = expectView(linkNfRecord(project, partition));
    expect(view.bindings).toContainEqual({
      kind: "internal-cell",
      from: { modulePath: "app.tsx", localName: "createSignal" },
      to: { modulePath: "app.tsx", localName: "createSignal" },
    });
    expect(coldAdmit(project, partition)).toMatchObject({ ok: true });
  });

  it("preserves an imported alias as the local binding", async () => {
    const project = await projectOf({
      "app.tsx": `import { helper as plus } from "./tools";
export function entry(x) { return plus(x); }`,
      "tools.tsx": `export function helper(x) { return x + 1; }`,
    });

    const view = expectView(
      linkNfRecord(project, manifestOwning(project, ["entry", "helper"], { entries: ["entry"] })),
    );

    expect(view.bindings).toContainEqual({
      kind: "internal-cell",
      from: { modulePath: "app.tsx", localName: "plus" },
      to: { modulePath: "tools.tsx", localName: "helper" },
    });
  });

  it("retains a private helper owned by the partition", async () => {
    const project = await projectOf({
      "app.tsx": `function privateHelper(x) { return x + 1; }
export function entry(x) { return privateHelper(x); }`,
    });

    const view = expectView(
      linkNfRecord(
        project,
        manifestOwning(project, ["entry", "privateHelper"], { entries: ["entry"] }),
      ),
    );

    expect(countOwnedNode(view, "privateHelper")).toBe(1);
    expect(view.modules[0]!.exports).toEqual([{ exportName: "entry", localName: "entry" }]);
  });

  it("links a function used as a returned value", async () => {
    const project = await projectOf({
      "app.tsx": `function helper(x) { return x + 1; }
export function entry() { return helper; }`,
    });

    const view = expectView(
      linkNfRecord(project, manifestOwning(project, ["entry", "helper"], { entries: ["entry"] })),
    );

    expect(view.bindings).toContainEqual(
      expect.objectContaining({
        kind: "internal-cell",
        to: { modulePath: "app.tsx", localName: "helper" },
      }),
    );
  });

  it("links a function passed as a callback", async () => {
    const project = await projectOf({
      "app.tsx": `function helper(x) { return x + 1; }
function apply(fn, x) { return fn(x); }
export function entry(x) { return apply(helper, x); }`,
    });

    const view = expectView(
      linkNfRecord(
        project,
        manifestOwning(project, ["entry", "helper", "apply"], { entries: ["entry"] }),
      ),
    );

    expect(countOwnedNode(view, "helper")).toBe(1);
    expect(view.bindings.filter((binding) => binding.kind === "internal-cell")).toHaveLength(2);
  });

  it("links a helper captured by a nested closure", async () => {
    const project = await projectOf({
      "app.tsx": `function helper(x) { return x + 1; }
export function entry(x) { return () => helper(x); }`,
    });

    const view = expectView(
      linkNfRecord(project, manifestOwning(project, ["entry", "helper"], { entries: ["entry"] })),
    );

    expect(view.bindings).toContainEqual(
      expect.objectContaining({
        kind: "internal-cell",
        to: { modulePath: "app.tsx", localName: "helper" },
      }),
    );
  });

  it("links an imported mutable export through a live internal cell", async () => {
    const project = await projectOf({
      "app.tsx": `import { counter, increment } from "./state";
export function entry() { increment(); return counter; }`,
      "state.tsx": `export let counter = 0;
export function increment() { counter += 1; }`,
    });

    const view = expectView(
      linkNfRecord(
        project,
        manifestOwning(project, ["entry", "counter", "increment"], { entries: ["entry"] }),
      ),
    );

    expect(view.bindings).toContainEqual({
      kind: "internal-cell",
      from: { modulePath: "app.tsx", localName: "counter" },
      to: { modulePath: "state.tsx", localName: "counter" },
    });
  });

  it("links an exact external function without owning its module", async () => {
    const project = await projectOf({
      "app.tsx": `import { helper } from "./tools";
export function entry(x) { return helper(x); }`,
      "tools.tsx": `export function helper(x) { return x + 1; }`,
    });
    const external: ExternalPartitionDependency = {
      localSlot: "base-helper",
      importingModulePath: "app.tsx",
      localName: "helper",
      target: {
        kind: "external-image",
        releaseImageId: `b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as ReleaseImageId,
        partitionId: "base",
      },
      exportName: "helper",
      callAbi: "linked-call/1",
    };

    const view = expectView(
      linkNfRecord(
        project,
        manifestOwning(project, ["entry"], {
          entries: ["entry"],
          externalPartitions: [external],
          partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
        }),
      ),
    );

    expect(view.modules.map((module) => module.path)).toEqual(["app.tsx"]);
    expect(view.bindings).toContainEqual({
      kind: "external-export",
      from: { modulePath: "app.tsx", localName: "helper" },
      target: external.target,
      targetModulePath: "tools.tsx",
      exportName: "helper",
      callAbi: "linked-call/1",
    });
  });

  it("links to the same record without the tag option, with it off, and with it on absent tags", async () => {
    const project = await projectOf({
      "app.tsx": `import { helper } from "./tools";
export function entry() { return <div>{helper()}</div>; }`,
      "tools.tsx": "export function helper() { return 1; }",
    });
    const manifest = manifestOwning(project, ["entry", "helper"], { entries: ["entry"] });
    const bytes = (options?: LinkNfOptions) => coldAdmitted(project, manifest, options).prepared.id;
    const ordinary = bytes();
    expect(bytes({})).toEqual(ordinary);
    expect(bytes({ jsxTagReferences: false })).toEqual(ordinary);
    expect(bytes({ declarationOwnership: false })).toEqual(ordinary);
    // Only component tags differ under the option; this record has none.
    expect(bytes({ jsxTagReferences: true })).toEqual(ordinary);
  });

  it("refuses partial module ownership and cross-host rows without declarationOwnership", async () => {
    const project = await projectOf({
      "app.tsx": `function helper() { return 1; }
export function entry() { return helper(); }`,
    });
    const partial = manifestOwning(project, ["entry"], { entries: ["entry"] });
    expect(reasons(linkNfRecord(project, partial))).toContain("ownership-gap");
    expect(
      reasons(
        linkNfRecord(project, {
          ...manifestOwning(project, ["entry", "helper"], { entries: ["entry"] }),
          crossHostLinks: [],
        }),
      ),
    ).toEqual(["unsupported-external-binding"]);
    // Under the option the same partial partition needs a cross-host row for `helper`.
    expect(reasons(linkNfRecord(project, partial, { declarationOwnership: true }))).toEqual([
      "missing-binding",
    ]);
  });

  it("binds a tag-only component import only under jsxTagReferences", async () => {
    const project = await projectOf({
      "app.tsx": `import { Row } from "./tools";
export function entry() { return <div><Row /></div>; }`,
      "tools.tsx": `export function Row() { return <b />; }`,
    });
    const external: ExternalPartitionDependency = {
      localSlot: "base-row",
      importingModulePath: "app.tsx",
      localName: "Row",
      target: {
        kind: "external-image",
        releaseImageId: `b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as ReleaseImageId,
        partitionId: "base",
      },
      exportName: "Row",
      callAbi: "linked-call/1",
    };
    const manifest = manifestOwning(project, ["entry"], {
      entries: ["entry"],
      externalPartitions: [external],
      partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
    });
    const rowBinding = (view: NfRecordView) =>
      view.bindings.filter((binding) => binding.from.localName === "Row");

    expect(rowBinding(expectView(linkNfRecord(project, manifest)))).toEqual([]);
    const probe = expectView(linkNfRecord(project, manifest, { jsxTagReferences: true }));
    expect(rowBinding(probe)).toEqual([
      {
        kind: "external-export",
        from: { modulePath: "app.tsx", localName: "Row" },
        target: external.target,
        targetModulePath: "tools.tsx",
        exportName: "Row",
        callAbi: "linked-call/1",
      },
    ]);
    expect(probe.bindings.some((binding) => binding.from.localName === "div")).toBe(false);

    // An independent preparation with the same options reproduces the record id;
    // the application preparation of the same material does not.
    const program = coldAdmitted(project, manifest, { jsxTagReferences: true });
    expect(coldAdmitted(project, manifest, { jsxTagReferences: true }).prepared.id).toBe(
      program.prepared.id,
    );
    expect(coldAdmitted(project, manifest).prepared.id).not.toBe(program.prepared.id);
  });

  it("refuses an environment import reclassified as an external partition export", async () => {
    const project = await projectOf({
      "app.tsx": `import { currentUser } from "karst/auth";
export function entry() { return currentUser(); }`,
    });
    const external: ExternalPartitionDependency = {
      localSlot: "base-current-user",
      importingModulePath: "app.tsx",
      localName: "currentUser",
      target: {
        kind: "same-image",
        partitionId: "base",
      },
      exportName: "currentUser",
      callAbi: "linked-call/1",
    };

    const result = linkNfRecord(
      project,
      manifestOwning(project, ["entry"], {
        entries: ["entry"],
        externalPartitions: [external],
        partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
      }),
    );

    expect(reasons(result)).toContain("unsupported-external-binding");
  });

  it("links an exact environment requirement", async () => {
    const project = await projectOf({
      "app.tsx": `import { currentUser } from "karst/auth";
export async function entry() { "use server"; return currentUser(); }`,
    });

    const view = expectView(
      linkNfRecord(
        project,
        manifestOwning(project, ["entry"], {
          entries: ["entry"],
          environment: [
            {
              localSlot: "auth-current-user",
              importingModulePath: "app.tsx",
              localName: "currentUser",
              specifier: "karst/auth",
              importedName: "currentUser",
              bindingClass: "capability",
            },
          ],
        }),
      ),
    );

    expect(view.bindings).toContainEqual({
      kind: "environment",
      from: { modulePath: "app.tsx", localName: "currentUser" },
      slot: "auth-current-user",
      bindingClass: "capability",
    });
  });

  it("refuses a project import reclassified as an environment slot", async () => {
    const project = await projectOf({
      "app.tsx": `import { helper } from "./tools";
export function entry() { return helper(); }`,
      "tools.tsx": `export function helper() { return 1; }`,
    });

    const result = linkNfRecord(
      project,
      manifestOwning(project, ["entry"], {
        entries: ["entry"],
        environment: [
          {
            localSlot: "library-helper",
            importingModulePath: "app.tsx",
            localName: "helper",
            specifier: "./tools",
            importedName: "helper",
            bindingClass: "library",
          },
        ],
      }),
    );

    expect(reasons(result)).toContain("unsupported-external-binding");
  });

  it("returns canonical ownership-gap and ownership-overlap diagnostics", async () => {
    const gapProject = await projectOf({
      "z.tsx": `function helper() { return 1; }
export function entry() { return helper(); }`,
    });
    const gap = manifestOwning(gapProject, ["entry"], { entries: ["entry"] });

    const overlapProject = await projectOf({
      "app.tsx": `import { helper } from "./tools";
export function entry() { return helper(); }`,
      "tools.tsx": `export function helper() { return 1; }`,
    });
    const external: ExternalPartitionDependency = {
      localSlot: "base-helper",
      importingModulePath: "app.tsx",
      localName: "helper",
      target: {
        kind: "same-image",
        partitionId: "base",
      },
      exportName: "helper",
      callAbi: "linked-call/1",
    };
    const overlap = manifestOwning(overlapProject, ["entry", "helper"], {
      entries: ["entry"],
      externalPartitions: [external],
      partitionDependencyEdges: [{ fromPartitionId: "nf", toPartitionId: "base" }],
    });

    const gapResult = linkNfRecord(gapProject, gap);
    const overlapResult = linkNfRecord(overlapProject, overlap);

    expect(reasons(gapResult)).toContain("ownership-gap");
    expect(reasons(overlapResult)).toContain("ownership-overlap");
    if (!gapResult.ok) {
      expect(gapResult.diagnostics[0]).toMatchObject({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        fault: "user",
        repair: {
          id: "choose-supported-execution-profile",
          params: expect.objectContaining({ reason: expect.any(String) }),
        },
      });
    }
  });

  it("returns permutation-invariant diagnostics for conflicting duplicate manifest rows", async () => {
    const project = await projectOf({
      "app.tsx": `export function entry() { return 1; }`,
    });
    const manifest = manifestOwning(project, ["entry"], { entries: ["entry"] });
    const admitted = manifest.ownedModules[0]!;
    const conflicting = { ...admitted, moduleId: `b3:${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` };

    const forward = linkNfRecord(project, {
      ...manifest,
      ownedModules: [admitted, conflicting],
    });
    const reverse = linkNfRecord(project, {
      ...manifest,
      ownedModules: [conflicting, admitted],
    });

    expect(forward).toEqual(reverse);
    expect(reasons(forward)).toContain("ownership-overlap");
  });

  it("refuses an NF-owned module cycle", async () => {
    const project = await projectOf({
      "a.tsx": `import { b } from "./b";
export function a() { return b(); }`,
      "b.tsx": `import { a } from "./a";
export function b() { return a(); }`,
    });

    const result = linkNfRecord(project, manifestOwning(project, ["a", "b"], { entries: ["a"] }));

    expect(reasons(result)).toContain("dependency-cycle");
  });

  it("refuses an NF-owned module self-cycle", async () => {
    const project = await projectOf({
      "app.tsx": `import { entry as again } from "./app";
export function entry() { return again(); }`,
    });

    const result = linkNfRecord(
      project,
      manifestOwning(project, ["entry"], { entries: ["entry"] }),
    );

    expect(reasons(result)).toContain("dependency-cycle");
  });

  it("refuses a gate-derived partition dependency cycle containing NF", async () => {
    const project = await projectOf({
      "app.tsx": `import { helper } from "./tools";
export function entry() { return helper(); }`,
      "tools.tsx": `export function helper() { return 1; }`,
    });
    const external: ExternalPartitionDependency = {
      localSlot: "base-helper",
      importingModulePath: "app.tsx",
      localName: "helper",
      target: {
        kind: "same-image",
        partitionId: "base",
      },
      exportName: "helper",
      callAbi: "linked-call/1",
    };

    const result = linkNfRecord(
      project,
      manifestOwning(project, ["entry"], {
        entries: ["entry"],
        externalPartitions: [external],
        partitionDependencyEdges: [
          { fromPartitionId: "nf", toPartitionId: "base" },
          { fromPartitionId: "base", toPartitionId: "nf" },
        ],
      }),
    );

    expect(reasons(result)).toContain("dependency-cycle");
  });

  it("uses KST_ADMISSION_ARTIFACT_MISMATCH for a gate-owned project identity disagreement", async () => {
    const project = await projectOf({
      "app.tsx": `export function entry() { return 1; }`,
    });
    const manifest = manifestOwning(project, ["entry"], { entries: ["entry"] });
    const mismatched: PartitionManifest = {
      ...manifest,
      ownedModules: [{ ...manifest.ownedModules[0]!, moduleId: "b3:not-the-module" }],
    };

    const result = linkNfRecord(project, mismatched);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "KST_ADMISSION_ARTIFACT_MISMATCH",
          fault: "system",
          reason: "project-envelope-mismatch",
          repair: { id: "report-system-fault", params: { reason: "project-envelope-mismatch" } },
        }),
      );
    }
  });

  it("uses KST_ADMISSION_ARTIFACT_MISMATCH when a present owned declaration has the wrong node id", async () => {
    const project = await projectOf({
      "app.tsx": `export function entry() { return 1; }`,
    });
    const manifest = manifestOwning(project, ["entry"], { entries: ["entry"] });
    const mismatched: PartitionManifest = {
      ...manifest,
      owned: [{ ...manifest.owned[0]!, nodeId: `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` }],
    };

    const result = linkNfRecord(project, mismatched);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "KST_ADMISSION_ARTIFACT_MISMATCH",
          fault: "system",
          reason: "project-envelope-mismatch",
          modulePath: "app.tsx",
          localName: "entry",
          repair: { id: "report-system-fault", params: { reason: "project-envelope-mismatch" } },
        }),
      );
    }
  });

  it("uses KST_ADMISSION_ARTIFACT_MISMATCH when a present owned declaration has the wrong cell kind", async () => {
    const project = await projectOf({
      "app.tsx": `export function entry() { return 1; }`,
    });
    const manifest = manifestOwning(project, ["entry"], { entries: ["entry"] });
    const mismatched: PartitionManifest = {
      ...manifest,
      owned: [{ ...manifest.owned[0]!, cellKind: "state" }],
    };

    const result = linkNfRecord(project, mismatched);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "KST_ADMISSION_ARTIFACT_MISMATCH",
          fault: "system",
          reason: "project-envelope-mismatch",
          modulePath: "app.tsx",
          localName: "entry",
          repair: { id: "report-system-fault", params: { reason: "project-envelope-mismatch" } },
        }),
      );
    }
  });
});

function evaluationOrder(view: NfRecordView): readonly string[] {
  return view.initialization.flatMap((step) => (step.kind === "evaluate" ? [step.modulePath] : []));
}

describe("module initialization order", () => {
  it("follows authored statement order, not path order", async () => {
    const project = await projectOf({
      "app.tsx": `import { zed } from "./zed";
import { beta } from "./beta";
export function entry() { return zed() + beta(); }`,
      "beta.tsx": "export function beta() { return 1; }",
      "zed.tsx": "export function zed() { return 2; }",
    });

    const view = expectView(
      linkNfRecord(
        project,
        manifestOwning(project, ["entry", "beta", "zed"], { entries: ["entry"] }),
      ),
    );

    expect(evaluationOrder(view)).toEqual(["zed.tsx", "beta.tsx", "app.tsx"]);
  });

  it("initializes a side-effect import's module before its importer", async () => {
    const project = await projectOf({
      "app.tsx": `import "./setup";
export function entry() { return 1; }`,
      "setup.tsx": "export const log = [1];",
    });
    expect(project.files.find((file) => file.path === "app.tsx")!.imports).toEqual([]);

    const view = expectView(
      linkNfRecord(project, manifestOwning(project, ["entry", "log"], { entries: ["entry"] })),
    );

    expect(evaluationOrder(view)).toEqual(["setup.tsx", "app.tsx"]);
    expect(
      view.modules
        .find((module) => module.path === "app.tsx")!
        .body.some((node) => node.kind === "SideEffectImport"),
    ).toBe(false);
  });

  it("refuses a side-effect import of a module the partition does not own", async () => {
    const project = await projectOf({
      "app.tsx": `import "./setup";
export function entry() { return 1; }`,
      "setup.tsx": "export const log = [1];",
    });

    const result = linkNfRecord(
      project,
      manifestOwning(project, ["entry"], { entries: ["entry"] }),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          reason: "ownership-gap",
          modulePath: "app.tsx",
          repair: expect.objectContaining({
            params: expect.objectContaining({ binding: "setup.tsx" }),
          }),
        }),
      );
    }
  });

  it("keeps the authored order when a carried subset drops an unused row", async () => {
    // `Zed` is read only as a JSX tag: a value row that linking without `jsxTagReferences` does
    // not use.
    const project = await projectOf({
      "app.tsx": `import { Zed } from "./zed";
import { beta } from "./beta";
export function entry() { const view = <Zed />; return beta(); }`,
      "beta.tsx": "export function beta() { return 1; }",
      "zed.tsx": "export function Zed() { return <b />; }",
    });
    const manifest = manifestOwning(project, ["entry", "beta", "Zed"], { entries: ["entry"] });
    const subset: NfProjectEnvelope = {
      ...project,
      files: project.files.map((file) =>
        file.path !== "app.tsx"
          ? file
          : {
              ...file,
              imports: file.imports.filter((row) => row.local !== "Zed"),
            },
      ),
    };

    expect(evaluationOrder(expectView(linkNfRecord(project, manifest)))).toEqual([
      "zed.tsx",
      "beta.tsx",
      "app.tsx",
    ]);
    expect(evaluationOrder(expectView(linkNfRecord(subset, manifest)))).toEqual([
      "zed.tsx",
      "beta.tsx",
      "app.tsx",
    ]);
  });

  it("refuses a declaration-grain side-effect import of a module the partition does not own", async () => {
    const project = await projectOf({
      "app.tsx": `import "./setup";
export function entry() { return 1; }`,
      "setup.tsx": "export const log = [1];",
    });

    const result = linkNfRecord(
      project,
      manifestOwning(project, ["entry"], { entries: ["entry"] }),
      { declarationOwnership: true },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          reason: "ownership-gap",
          modulePath: "app.tsx",
          repair: expect.objectContaining({
            params: expect.objectContaining({ binding: "setup.tsx" }),
          }),
        }),
      );
    }
  });

  it("evaluates only the routed declaring module of a barrel import", async () => {
    const project = await projectOf({
      "app.tsx": `import { helper } from "./barrel";
export function entry() { return helper(); }`,
      "barrel.tsx": `export { helper } from "./tools";`,
      "tools.tsx": "export function helper() { return 1; }",
    });
    expect(project.files.find((file) => file.path === "app.tsx")!.imports).toEqual([
      { local: "helper", imported: "helper", specifier: "./tools.tsx" },
    ]);

    const view = expectView(
      linkNfRecord(project, manifestOwning(project, ["entry", "helper"], { entries: ["entry"] })),
    );

    expect(evaluationOrder(view)).toEqual(["tools.tsx", "app.tsx"]);
  });

  it("refuses a cycle a side-effect import closes", async () => {
    const project = await projectOf({
      "a.tsx": `import { b } from "./b";
export function a() { return b(); }`,
      "b.tsx": `import "./a";
export function b() { return 1; }`,
    });

    const result = linkNfRecord(project, manifestOwning(project, ["a", "b"], { entries: ["a"] }));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(
        result.diagnostics.filter((diagnostic) => diagnostic.reason === "dependency-cycle"),
      ).toEqual([expect.objectContaining({ modulePath: "a.tsx" })]);
    }
  });

  it("adds no edge for a type-only import", async () => {
    const project = await projectOf({
      "app.tsx": `import type { Shape } from "./zed";
import { beta } from "./beta";
export function entry(shape: Shape) { return beta(); }`,
      "beta.tsx": "export function beta() { return 1; }",
      "zed.tsx": `export type Shape = { readonly size: number };
export function zed() { return 2; }`,
    });

    const view = expectView(
      linkNfRecord(
        project,
        manifestOwning(project, ["entry", "beta", "zed"], { entries: ["entry"] }),
      ),
    );

    expect(evaluationOrder(view)).toEqual(["beta.tsx", "app.tsx", "zed.tsx"]);
  });
});

describe("two modules exporting one name", () => {
  const sources = {
    "app.tsx": `import { helper } from "./tools";
import { helper as second } from "./other";
export function entry(value) { return helper(value) + second(value); }`,
    "other.tsx": "export function helper(value) { return value + 3; }",
    "tools.tsx": "export function helper(value) { return value + 1; }",
  };
  const owned = ["entry", "tools.tsx#helper", "other.tsx#helper"];

  it("links each import to the module its specifier names", async () => {
    const project = await projectOf(sources);
    const view = expectView(
      linkNfRecord(project, manifestOwning(project, owned, { entries: ["entry"] })),
    );
    expect(
      view.bindings
        .filter((binding) => binding.from.modulePath === "app.tsx")
        .map((binding) => [
          binding.from.localName,
          binding.kind === "internal-cell"
            ? `${binding.to.modulePath}#${binding.to.localName}`
            : binding.kind,
        ]),
    ).toEqual(
      expect.arrayContaining([
        ["helper", "tools.tsx#helper"],
        ["second", "other.tsx#helper"],
      ]),
    );
  });

  it("refuses a row that spells the other module exporting the same name under byte-identical NF", async () => {
    const project = await projectOf(sources);
    const forged = {
      ...project,
      files: project.files.map((file) =>
        file.path !== "app.tsx"
          ? file
          : {
              ...file,
              imports: file.imports.map((row) =>
                row.local === "helper" ? { ...row, specifier: "./other" } : row,
              ),
            },
      ),
    };
    const result = linkNfRecord(forged, manifestOwning(project, owned, { entries: ["entry"] }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "KST_ADMISSION_ARTIFACT_MISMATCH",
          reason: "project-envelope-mismatch",
          modulePath: "app.tsx",
          localName: "helper",
        }),
      );
    }
  });
});

describe("carried import rows (#133)", () => {
  // `Spare` and `Card` are read only as JSX tags: value rows that linking without
  // `jsxTagReferences` does not use.
  const sources = {
    "app.tsx": `import { helper, Spare } from "./tools";
import { Card } from "ui-kit";
export function entry(value) { const view = <Card><Spare /></Card>; return helper(value); }`,
    "other.tsx": `export function alternate(value) { return value + 2; }
export function Card() { return null; }`,
    "tools.tsx": `export function helper(value) { return value + 1; }
export function Spare() { return <b />; }`,
  };
  const owned = ["entry", "helper", "Spare", "alternate", "Card"];
  const VEHICLE = { admitsVehicleSpecifier: (specifier: string) => specifier === "ui-kit" };

  const withAppImports = (
    project: NfProjectEnvelope,
    rewrite: (
      imports: NfProjectEnvelope["files"][number]["imports"],
    ) => NfProjectEnvelope["files"][number]["imports"],
  ): NfProjectEnvelope => ({
    ...project,
    files: project.files.map((file) =>
      file.path === "app.tsx" ? { ...file, imports: rewrite(file.imports) } : file,
    ),
  });

  it("links the derived rows and a filtered subset of them", async () => {
    const project = await projectOf(sources, VEHICLE);
    expect(project.files.find((file) => file.path === "app.tsx")!.imports).toEqual([
      { local: "Spare", imported: "Spare", specifier: "./tools.tsx" },
      { local: "helper", imported: "helper", specifier: "./tools.tsx" },
      { local: "Card", imported: "Card", specifier: "ui-kit" },
    ]);
    const manifest = manifestOwning(project, owned, { entries: ["entry"] });

    expectView(linkNfRecord(project, manifest));
    expectView(
      linkNfRecord(
        withAppImports(project, (imports) => imports.filter((row) => row.local === "helper")),
        manifest,
      ),
    );
  });

  it.each([
    [
      "rebinds an alias to another export",
      "helper",
      { imported: "alternate", specifier: "./other" },
    ],
    ["names another export of the same module", "helper", { imported: "Spare" }],
    ["rewrites a package specifier", "Card", { specifier: "karst/db" }],
    [
      "spells a package binding as the project module exporting its name",
      "Card",
      { specifier: "./other" },
    ],
    ["names a local no import node binds", "helper", { local: "ghost" }],
  ] as const)("refuses a row that %s under byte-identical NF", async (_case, local, forged) => {
    const project = await projectOf(sources, VEHICLE);
    const forgedProject = withAppImports(project, (imports) =>
      imports.map((row) => (row.local === local ? { ...row, ...forged } : row)),
    );
    const manifest = manifestOwning(project, owned, { entries: ["entry"] });

    const result = linkNfRecord(forgedProject, manifest);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "KST_ADMISSION_ARTIFACT_MISMATCH",
          reason: "project-envelope-mismatch",
          modulePath: "app.tsx",
          localName: "local" in forged ? forged.local : local,
        }),
      );
    }
  });
});

describe("declaration graph ownership and entry ids", () => {
  const BASE = {
    "app/ops.ts": `import { format, unused } from "./util";
export function load() { "use server"; return helperA() + format(1); }
export function save() { "use server"; return helperB(); }
function helperA() { return 1; }
function helperB() { return 2; }
export function plain() { return unused; }`,
    "app/util.ts":
      "export function format(n: number) { return String(n); }\nexport function unused() { return 0; }",
    "app/page.tsx":
      'import { load, save } from "./ops";\nexport function Page() { return <button onClick={() => load()}>{save()}</button>; }',
    "app/other.tsx":
      'import { save } from "./ops";\nexport function Other() { return <i onClick={() => save()}>x</i>; }',
  };
  const PATHS = Object.keys(BASE);

  async function coldOf(sources: Readonly<Record<string, string>>) {
    const project = await projectOf(sources);
    const graph = nfDeclarationGraphCold({
      project,
      interpretedModulePaths: PATHS,
      serverPartitionId: "server",
    });
    if (!graph.ok) throw new Error(JSON.stringify(graph.diagnostics));
    const cold = deriveNfProjectionsCold({
      project,
      interpretedModulePaths: PATHS,
      serverPartitionId: "server",
    });
    if (!cold.ok) throw new Error(JSON.stringify(cold.diagnostics));
    return { graph: graph.graph, projections: cold.projections };
  }

  /** The successor graph as a warm caller builds it: an unchanged module keeps its rows object. */
  function retained(previous: NfDeclarationGraph, next: NfDeclarationGraph): NfDeclarationGraph {
    return {
      modules: new Map(
        [...next.modules].map(([path, rows]) => {
          const before = previous.modules.get(path);
          return [
            path,
            before !== undefined && JSON.stringify(before) === JSON.stringify(rows) ? before : rows,
          ];
        }),
      ),
    };
  }

  async function successorOf(
    base: { graph: NfDeclarationGraph; state: NfProjectionState },
    edits: Readonly<Record<string, string>>,
  ) {
    const cold = await coldOf({ ...BASE, ...edits });
    const warm = deriveNfProjections(retained(base.graph, cold.graph), {
      serverPartitionId: "server",
      previous: base.state,
    });
    if (!warm.ok) throw new Error(JSON.stringify(warm.diagnostics));
    // Incremental entry ids, owners and cross-host rows equal the cold derivation.
    expect(warm.projections).toEqual(cold.projections);
    return warm;
  }

  async function baseOf() {
    const { graph, projections } = await coldOf(BASE);
    const derived = deriveNfProjections(graph, { serverPartitionId: "server" });
    if (!derived.ok) throw new Error(JSON.stringify(derived.diagnostics));
    expect(derived.projections).toEqual(projections);
    expect(derived.changes.walked).toBe(true);
    return { graph, state: derived.state, projections };
  }

  const entryOf = (
    projections: { readonly serverEntries: readonly { entryId: string; localName: string }[] },
    name: string,
  ) => projections.serverEntries.find((entry) => entry.localName === name)!.entryId;

  it("a helper body edit re-digests only the entries reaching it and names their callers", async () => {
    const base = await baseOf();
    const warm = await successorOf(base, {
      "app/ops.ts": BASE["app/ops.ts"].replace("return 1;", "return 3;"),
    });
    expect(warm.changes).toMatchObject({
      walked: false,
      digested: ["app/ops.ts#load"],
      entries: [
        {
          label: "app/ops.ts#load",
          before: entryOf(base.projections, "load"),
          after: entryOf(warm.projections, "load"),
        },
      ],
      ownership: { client: [], server: [] },
      crossHost: ["app/page.tsx"],
    });
    expect(entryOf(warm.projections, "save")).toBe(entryOf(base.projections, "save"));
  });

  it("a body edit in another module re-digests the entries reaching it across the import", async () => {
    const base = await baseOf();
    const warm = await successorOf(base, {
      "app/util.ts": BASE["app/util.ts"].replace("String(n)", "String(n + 1)"),
    });
    expect(warm.changes).toMatchObject({
      walked: false,
      digested: ["app/ops.ts#load"],
      crossHost: ["app/page.tsx"],
    });
    expect(warm.changes.entries.map((row) => row.label)).toEqual(["app/ops.ts#load"]);
  });

  it("a client-only body edit digests nothing and changes no cross-host row", async () => {
    const base = await baseOf();
    const warm = await successorOf(base, {
      "app/other.tsx": BASE["app/other.tsx"].replace(">x<", ">y<"),
    });
    expect(warm.changes).toMatchObject({
      walked: false,
      digested: [],
      entries: [],
      ownership: { client: [], server: [] },
      crossHost: [],
    });
  });

  it("a new outgoing reference changes the ownership of exactly the newly reached module", async () => {
    const base = await baseOf();
    expect(
      base.projections.owners
        .filter((row) => row.modulePath === "app/util.ts")
        .map((row) => [row.localName, row.projection]),
    ).toEqual([
      ["format", "server"],
      ["unused", "client"],
    ]);
    const warm = await successorOf(base, {
      "app/ops.ts": BASE["app/ops.ts"].replace("return helperB();", "return helperB() + unused();"),
    });
    expect(warm.changes).toMatchObject({
      walked: true,
      ownership: { client: [], server: ["app/util.ts"] },
    });
    expect(
      warm.projections.owners
        .filter((row) => row.modulePath === "app/util.ts")
        .map((row) => [row.localName, row.projection]),
    ).toEqual([
      ["format", "server"],
      ["unused", "client"],
      ["unused", "server"],
    ]);
    expect(warm.changes.entries.map((row) => row.label)).toEqual(["app/ops.ts#save"]);
  });

  it("successors of one retained state derive independently", async () => {
    const base = await baseOf();
    const first = await successorOf(base, {
      "app/ops.ts": BASE["app/ops.ts"].replace("return 1;", "return 3;"),
    });
    const second = await successorOf(base, {
      "app/ops.ts": BASE["app/ops.ts"].replace("return 2;", "return 4;"),
    });
    expect(first.changes.digested).toEqual(["app/ops.ts#load"]);
    expect(second.changes.digested).toEqual(["app/ops.ts#save"]);
    expect(second.changes.crossHost).toEqual(["app/other.tsx", "app/page.tsx"]);
    // A chain of edits stays equal to cold at every step.
    const chained = await successorOf(
      { graph: first.state.graph, state: first.state },
      {
        "app/ops.ts": BASE["app/ops.ts"]
          .replace("return 1;", "return 3;")
          .replace("return 2;", "return 4;"),
      },
    );
    expect(chained.changes.digested).toEqual(["app/ops.ts#save"]);
  });
});
