import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, it, vi } from "vitest";

import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  declarationLocalNames,
  decodeNfRecordV1,
  decodeNfUnitV1,
  type DecodedNfUnitV1,
  type NfProjectEnvelope,
  type NormNode,
  type PartitionManifest,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { nfRecordIdOf, nfUnitIdOf, type NfRecordId } from "@karst/atlas";

import {
  admitNfRecordView,
  admittedNfClaimOwnerV1,
  assembleNfRecordView,
  createNfHostUnitStore,
  qualifyNfRecordForHost,
  type AdmittedNfRecord,
} from "@karst/nf-interpreter";
import { coldAdmit, coldAdmitted, fixedHostRegistry, issuerQualify } from "./cold-link";
import {
  counting,
  prepareIssuerCase,
  type IssuerSource,
  type PreparedIssuerCase,
} from "./issuer-qualification-fixture";

async function projectOf(sources: Readonly<Record<string, string>>): Promise<NfProjectEnvelope> {
  const project = await normalizeProjectModules(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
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

function firstNodeOfKind(root: NormNode, kind: NormNode["kind"]): NormNode | undefined {
  if (root.kind === kind) return root;
  for (const child of root.children) {
    const match = firstNodeOfKind(child, kind);
    if (match !== undefined) return match;
  }
  return undefined;
}

function manifestOwning(
  project: NfProjectEnvelope,
  names: readonly string[],
  entries: readonly string[] = [],
): PartitionManifest {
  const declarations = names.map((name) => ({ name, ...declarationOf(project, name) }));
  const modulePaths = [...new Set(declarations.map((row) => row.modulePath))].sort();
  return {
    partitionId: "nf",
    projection: "client",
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
    externalPartitions: [],
    partitionDependencyEdges: [],
    environment: [],
  };
}

describe("cold admission", () => {
  it("derives the same identity on cold and warm admission", async () => {
    const project = await projectOf({
      "app.tsx": "export function entry(value) { return value + 1; }",
    });
    const request = { project, partition: manifestOwning(project, ["entry"], ["entry"]) };

    const cold = coldAdmit(request.project, request.partition);
    const warm = coldAdmit(structuredClone(request.project), structuredClone(request.partition));

    expect(cold.ok && warm.ok && cold.record.id).toBe(warm.ok && warm.record.id);
    expect(cold.ok && Object.keys(cold.record)).toEqual(["id"]);
  });

  it("refuses a carried import row that rebinds an alias under byte-identical NF (#133)", async () => {
    const project = await projectOf({
      "app.tsx": `import { helper } from "./tools";
export function entry(value) { return helper(value); }`,
      "other.tsx": "export function alternate(value) { return value + 2; }",
      "tools.tsx": "export function helper(value) { return value + 1; }",
    });
    const partition = manifestOwning(project, ["entry", "helper", "alternate"], ["entry"]);
    expect(coldAdmit(project, partition)).toMatchObject({ ok: true });
    const retargeted: NfProjectEnvelope = {
      ...project,
      files: project.files.map((file) =>
        file.path === "app.tsx"
          ? {
              ...file,
              imports: file.imports.map((binding) =>
                binding.local === "helper"
                  ? { ...binding, imported: "alternate", specifier: "./other" }
                  : binding,
              ),
            }
          : file,
      ),
    };

    expect(coldAdmit(retargeted, partition)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_ADMISSION_ARTIFACT_MISMATCH",
          reason: "project-envelope-mismatch",
          modulePath: "app.tsx",
          localName: "helper",
        },
      ],
    });
  });

  it("refuses an export roster that disagrees with the normalized project", async () => {
    const project = await projectOf({
      "app.tsx": "export function entry() { return 1; }",
    });
    const changed: NfProjectEnvelope = { ...project, exports: [] };

    expect(coldAdmit(changed, manifestOwning(project, ["entry"], ["entry"]))).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_ADMISSION_ARTIFACT_MISMATCH", reason: "project-envelope-mismatch" },
      ],
    });
  });

  it("commits changed module-grain partition ownership", async () => {
    const project = await projectOf({
      "app.tsx": "export function entry() { return 1; }",
      "extra.tsx": "export function extra() { return 2; }",
    });
    const narrow = coldAdmit(project, manifestOwning(project, ["entry"], ["entry"]));
    const wide = coldAdmit(project, manifestOwning(project, ["entry", "extra"], ["entry"]));

    expect(narrow.ok).toBe(true);
    expect(wide.ok).toBe(true);
    expect(narrow.ok && wide.ok && narrow.record.id).not.toBe(wide.ok && wide.record.id);
  });

  it("deep-freezes retained source state before returning the opaque handle", async () => {
    const project = await projectOf({
      "app.tsx": "export function entry(value) { return value + 1; }",
    });
    const result = coldAdmitted(project, manifestOwning(project, ["entry"], ["entry"]));

    expect(() => {
      (project.files[0]!.module.children as NormNode[]).push(project.files[0]!.module.children[0]!);
    }).toThrow(TypeError);
    expect(issuerQualify(result)).toMatchObject({
      ok: true,
      execution: { recordId: result.record.id },
    });
  });

  it("admits the prepared view by reference and freezes it in place", async () => {
    const project = await projectOf({
      "app.tsx": "export function entry() { return 1; }",
    });
    const request = structuredClone({
      project,
      partition: manifestOwning(project, ["entry"], ["entry"]),
    });
    const literal = firstNodeOfKind(request.project.files[0]!.module, "NumLit");
    expect(literal).toBeDefined();

    const admitted = coldAdmitted(request.project, request.partition);
    // No snapshot copy: the caller's module is the admitted module, now frozen.
    expect(() => {
      (literal!.atoms as string[])[0] = "2";
    }).toThrow(TypeError);
    const retained = admittedNfClaimOwnerV1(admitted.record)?.view;
    expect(retained?.project.files[0]!.module).toBe(request.project.files[0]!.module);
  });

  it("refuses a structurally forged handle that did not pass admission", async () => {
    const project = await projectOf({
      "app.tsx": "export function entry() { return 1; }",
    });
    const real = coldAdmitted(project, manifestOwning(project, ["entry"], ["entry"]));
    const forged = Object.freeze({
      id: `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as NfRecordId,
    }) as AdmittedNfRecord;
    const forgedCase = {
      ...real,
      record: forged,
      prepared: { ...real.prepared, admitted: forged },
    };

    expect(issuerQualify(forgedCase)).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_ADMISSION_ARTIFACT_MISMATCH", reason: "project-envelope-mismatch" },
      ],
    });
  });
});

function workSink(): { readonly calls: Map<string, number>; readonly uninstall: () => void } {
  const calls = new Map<string, number>();
  const sink = {
    count: (name: string) => {
      calls.set(name, (calls.get(name) ?? 0) + 1);
    },
    span: () => {},
    mark: () => {},
  };
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = sink;
  return {
    calls,
    uninstall: () => {
      delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
    },
  };
}

describe("cold preparation admission", () => {
  const sources = {
    "app.tsx": `import { helper } from "./tools";
export function entry(value) { return helper(value); }`,
    "tools.tsx": "export function helper(value) { return value + 1; }",
    "other.tsx": "export function other() { return 2; }",
  };

  it("encodes and hashes each unit and the record once, never clones, and ids the view by its record", async () => {
    const project = await projectOf(sources);
    const partition = manifestOwning(project, ["entry", "helper", "other"], ["entry"]);
    const clone = vi.spyOn(globalThis, "structuredClone");
    const work = workSink();
    let result: ReturnType<typeof coldAdmit>;
    try {
      result = coldAdmit(project, partition);
    } finally {
      work.uninstall();
    }
    const clones = clone.mock.calls.length;
    clone.mockRestore();
    expect(result.ok).toBe(true);
    expect(clones).toBe(0);
    expect(
      Object.fromEntries(
        [...work.calls].filter(
          ([name]) =>
            name.startsWith("nf.unit-encode") ||
            name.startsWith("nf.record-encode") ||
            name.startsWith("program.nf"),
        ),
      ),
    ).toEqual({
      "nf.unit-encode.bytes": 3,
      "program.nf-unit-id.bytes": 3,
      "nf.record-encode.bytes": 1,
      "program.nf-record-id.bytes": 1,
    });

    if (!result.ok) return;
    const cold = result;
    expect(cold.prepared.id).toBe(nfRecordIdOf(cold.prepared.recordBytes));
    expect(cold.prepared.admitted.id).toBe(cold.prepared.id);
    expect(cold.prepared.record.units.map((row) => row.path)).toEqual([
      "app.tsx",
      "other.tsx",
      "tools.tsx",
    ]);
    for (const [path, unit] of cold.prepared.units) {
      expect(unit.id).toBe(nfUnitIdOf(unit.bytes));
      expect(cold.prepared.record.units.find((row) => row.path === path)?.unitId).toBe(unit.id);
    }
  });

  it("admits decoded record and units as a host does, to the same view and id", async () => {
    const project = await projectOf(sources);
    const partition = manifestOwning(project, ["entry", "helper", "other"], ["entry"]);
    const cold = coldAdmitted(project, partition);
    const record = decodeNfRecordV1(
      cold.prepared.recordBytes,
      { verify: "stored" },
      cold.prepared.recordParts,
    );
    const units = new Map(
      [...cold.prepared.units].map(([path, unit]) => [
        path,
        decodeNfUnitV1(unit.bytes, { verify: "stored" }),
      ]),
    );
    expect(record).toEqual(cold.prepared.record);
    for (const [path, decoded] of units)
      expect(decoded.unit).toEqual(cold.prepared.units.get(path)!.unit);

    const hash = workSink();
    let hosted: ReturnType<typeof admitNfRecordView>;
    try {
      hosted = admitNfRecordView({ record, id: cold.prepared.id, units });
    } finally {
      hash.uninstall();
    }
    expect(
      [...hash.calls.keys()].filter(
        (name) => name.startsWith("program.") || name.includes("encode"),
      ),
    ).toEqual([]);
    expect(hosted.ok).toBe(true);
    if (!hosted.ok) return;
    expect(hosted.record.id).toBe(cold.prepared.id);
    expect(admittedNfClaimOwnerV1(hosted.record)!.view).toEqual(
      assembleNfRecordView(cold.prepared.record, cold.prepared.units),
    );
    const hostRegistry = fixedHostRegistry(cold);
    expect(
      qualifyNfRecordForHost({
        store: createNfHostUnitStore(),
        admitted: hosted.record,
        record,
        units,
        hostRegistry,
      }),
    ).toMatchObject({ ok: true, execution: { recordId: cold.prepared.id } });
  });

  it("refuses a record and units that do not form one view", async () => {
    const project = await projectOf(sources);
    const partition = manifestOwning(project, ["entry", "helper", "other"], ["entry"]);
    const cold = coldAdmitted(project, partition);
    const { record, id } = cold.prepared;
    const units = new Map(
      [...cold.prepared.units].map(([path, unit]) => [path, { unit: unit.unit, node: unit.node }]),
    );
    const refused = {
      ok: false,
      diagnostics: [
        expect.objectContaining({
          code: "KST_ADMISSION_ARTIFACT_MISMATCH",
          reason: "project-envelope-mismatch",
        }),
      ],
    };

    const missing = new Map(units);
    missing.delete("tools.tsx");
    expect(admitNfRecordView({ record, id, units: missing })).toMatchObject(refused);

    const swapped = new Map(units);
    swapped.set("tools.tsx", units.get("other.tsx")!);
    expect(admitNfRecordView({ record, id, units: swapped })).toMatchObject(refused);

    // Concatenation in path order must reproduce canonical record order.
    const app = units.get("app.tsx")!;
    const extra = { ...app.unit, owned: [...app.unit.owned].reverse().concat(app.unit.owned) };
    expect(
      admitNfRecordView({
        record,
        id,
        units: new Map(units).set("app.tsx", { ...app, unit: extra }),
      }),
    ).toMatchObject(refused);

    const unbound = { ...record, initialization: record.initialization.slice(1) };
    expect(admitNfRecordView({ record: unbound, id, units })).toMatchObject(refused);
  });
});

describe("successor view assembly by reference", () => {
  const decodedOf = (
    c: PreparedIssuerCase,
    held: ReadonlyMap<string, DecodedNfUnitV1> = new Map(),
  ) => {
    const record = decodeNfRecordV1(
      c.prepared.recordBytes,
      { verify: "issuer" },
      c.prepared.recordParts,
    );
    const byId = new Map([...c.prepared.units.values()].map((unit) => [unit.id as string, unit]));
    const units = new Map(
      record.units.map(
        ({ path, unitId }) =>
          [
            path,
            held.get(unitId) ?? decodeNfUnitV1(byId.get(unitId)!.bytes, { verify: "issuer" }),
          ] as const,
      ),
    );
    return {
      record,
      units,
      byId: new Map(record.units.map(({ path, unitId }) => [unitId as string, units.get(path)!])),
    };
  };
  const caseOf = async (
    sources: readonly IssuerSource[],
    options: Parameters<typeof prepareIssuerCase>[1],
  ) => {
    const c = await prepareIssuerCase(sources, options);
    if (!c.ok) throw new Error(JSON.stringify(c.diagnostics));
    return c;
  };

  it("assembles only the edited unit and keeps every other module and body by reference, at any record size", async () => {
    const pages = (count: number, label: string): readonly IssuerSource[] => [
      {
        path: "shared.ts",
        source: "export const base = 1; export function inc(n: number) { return n + base; }",
      },
      ...Array.from({ length: count }, (_, index) => ({
        path: `page${String(index).padStart(2, "0")}.tsx`,
        source: `import { inc } from "./shared"; export const v${index} = inc(${index}); export function Page${index}() { return <b>${index === 0 ? label : "x"}{v${index}}</b>; }`,
      })),
    ];
    const assembled: number[] = [];
    for (const count of [2, 24]) {
      const before = decodedOf(await caseOf(pages(count, "one"), { projection: "client" }));
      const afterCase = await caseOf(pages(count, "two"), { projection: "client" });
      const running = assembleNfRecordView(before.record, before.units);
      // The host holds unchanged units by id, as decoded for the running record.
      const after = decodedOf(afterCase, before.byId);
      const warm = counting(() => assembleNfRecordView(after.record, after.units));
      assembled.push(warm.calls("nf.view-assembly.units-assembled"));
      expect(warm.calls("nf.view-assembly.units-reused")).toBe(count);
      for (const [index, module] of warm.value.modules.entries()) {
        const kept = running.modules[index]!;
        expect(module.path).toBe(kept.path);
        if (module.path === "page00.tsx") expect(module.body).not.toBe(kept.body);
        else expect(module.body, module.path).toBe(kept.body);
      }
      // The same view a fresh assembly of the issuer's units gives.
      expect(warm.value).toEqual(
        assembleNfRecordView(afterCase.prepared.record, afterCase.prepared.units),
      );
    }
    expect(assembled).toEqual([1, 1]);
  });

  it("re-assembles a kept unit whose external target row changed, and only that unit", async () => {
    const c = await caseOf(
      [
        { path: "helper.ts", source: '"use server"; export function increment() { return 1; }' },
        {
          path: "relaxed.ts",
          source:
            '"use server"; import { nativeRead } from "./native"; export function relaxedRun() { return nativeRead(1); }',
        },
        {
          path: "native.ts",
          source: '"use esm"; export function nativeRead(n: number) { return n; }',
        },
      ],
      { external: ["native.ts"] },
    );
    const { record, units } = decodedOf(c);
    assembleNfRecordView(record, units);
    const live = {
      ...record,
      externalTargets: record.externalTargets.map((row) => ({
        ...row,
        callAbi: "live-value/1" as const,
      })),
    };
    const warm = counting(() => assembleNfRecordView(live, units));
    expect(warm.calls("nf.view-assembly.units-assembled")).toBe(1);
    expect(
      warm.value.bindings.filter((row) => row.kind === "external-export").map((row) => row.callAbi),
    ).toEqual(["live-value/1"]);
    // Equal rows in another record object reuse every unit.
    const copy = counting(() =>
      assembleNfRecordView(
        { ...live, externalTargets: live.externalTargets.map((row) => ({ ...row })) },
        units,
      ),
    );
    expect(copy.calls("nf.view-assembly.units-assembled")).toBe(0);
    // Back to the original row: rebuilt again, never served from the superseded pieces.
    const back = counting(() => assembleNfRecordView(record, units));
    expect(back.calls("nf.view-assembly.units-assembled")).toBe(1);
    expect(
      back.value.bindings.filter((row) => row.kind === "external-export").map((row) => row.callAbi),
    ).toEqual(["linked-call/1"]);
  });
});
