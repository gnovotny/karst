import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { acceptedProjectRevisionIdV2 } from "@karst/atlas";
import { sourceContentHash } from "@karst/nf-transform";
import {
  assemblyMarkerBodyV1,
  assemblyRecordOfModuleV1,
  assemblyRecordSealV1,
  catalogRecordDigestV1,
  catalogRecordRowV1,
  instanceMarkerBodyV1,
  type AssemblyRecordV1,
  type CatalogRecordV1,
  type InstanceRecordV1,
} from "@karst/nf-core";
import { normalizedSourceFileForDerivedV1 } from "../src/project-derive.js";
import { factAuthoredSiteRosterV1 } from "../src/authored-site-occurrences.js";
import {
  acceptedAdmissionProofV3,
  acceptedProjectRevisionV3,
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import {
  createColdProjectRevisionPreparer,
  deriveColdProjectFacts,
  prepareProjectFactAnalysisSnapshotV1,
  projectFactAnalysisSnapshotV1,
  retainedCatalogInstanceMarkerDiagnosticsV1,
  observeResolutionInputOperationsV1,
  type ColdAcceptedMaterial,
} from "../src/project-revision-preparer.js";
import { projectNormalizationSnapshotV1 } from "../src/project-normalization-restore.js";
import type { PreparationRequest } from "../src/project-authoring-input.js";
import { createAcceptedProjectHistory } from "../src/accepted-project-history/history.js";
import { SqliteAcceptedHistoryStore } from "../src/accepted-project-history/sqlite-store.js";

const E = new TextEncoder();
const signal = new AbortController().signal;
const id = <P extends string>(prefix: P): `${P}${string}` =>
  hashCanonicalId(prefix, E.encode(prefix)) as `${P}${string}`;
const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
  derivationAuthorityV1({
    revision: 1,
    kind,
    components: [{ revision: 1, name: kind, version: "1", bytes: E.encode(kind) }],
  });
const context = resolvedDerivationContextV1({
  revision: 1,
  admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
  parserCompiler: authority("parser-compiler"),
  catalogContracts: authority("catalog-contracts"),
  importResolution: authority("import-resolution"),
  correspondenceImpact: authority("correspondence-impact"),
  claimExtraction: authority("claim-extraction"),
  authorityInputDerivation: authority("authority-input-derivation"),
  preparationAlgorithm: authority("preparation-algorithm"),
});
const assets = { revision: 1, assets: [] } as const;
// The project's record store: every record a marker below names, by digest.
const RECORDS = new Map<string, CatalogRecordV1>();
const readCatalogRecords = (digests: readonly string[]): ReadonlyMap<string, CatalogRecordV1> =>
  new Map(digests.flatMap((d) => (RECORDS.has(d) ? [[d, RECORDS.get(d)!] as const] : [])));
const stored = (record: CatalogRecordV1): string => {
  const digest = catalogRecordDigestV1(record);
  RECORDS.set(digest, record);
  return digest;
};
const instanceComment = (record: InstanceRecordV1) =>
  `/** ${instanceMarkerBodyV1(record.id, stored(record))} */`;
const assemblyComment = (record: AssemblyRecordV1) =>
  `/** ${assemblyMarkerBodyV1(record.id, stored(record))} */`;
const root = (name: string, value = 1) =>
  `${instanceComment({
    id: "i:fixture",
    item: "library:Fixture",
    version: id("v:"),
    seal: id("b3:"),
    fills: {},
  })}\nexport function ${name}(): number { return ${value}; }`;
const member =
  "/** @template-instance-member i:fixture root 1 */\nexport function helper(): number { return 2; }";
const source = (second = member) =>
  ({
    revision: 1,
    files: [
      { path: "app/main.ts", kind: "module", bytes: E.encode(root("value")) },
      { path: "app/other.ts", kind: "module", bytes: E.encode(second) },
    ],
  }) as const;
// One assembly part: the record above the part it lists, and a copy of the part with a fresh instance id.
const partRoot = (instance: string, name: string, assemblyId = "a:fixture") =>
  `${instanceComment({
    id: instance,
    item: "library:Fixture",
    version: id("v:"),
    seal: id("b3:"),
    fills: {},
    assembly: { id: assemblyId, part: "main" },
  })}\nexport function ${name}(): number { return 1; }`;
const partRecord = (assemblyId = "a:fixture") => {
  const fields = {
    id: assemblyId,
    blueprint: { name: "Fixture", version: id("v:") },
    params: {},
    parts: { main: { state: "present" as const, instance: "i:fixture" } },
    borrowed: {},
  };
  return assemblyComment({ ...fields, seal: assemblyRecordSealV1(fields) });
};
const groupSource = (copy: string) =>
  ({
    revision: 1,
    files: [
      {
        path: "app/main.ts",
        kind: "module",
        bytes: E.encode(`${partRecord()}\n${partRoot("i:fixture", "value")}`),
      },
      { path: "app/other.ts", kind: "module", bytes: E.encode(copy) },
    ],
  }) as const;
const assembly = (key: string, collection = "issues"): AssemblyRecordV1 => {
  const fields = {
    id: `a:${key}`,
    blueprint: { name: "Fixture", version: id("v:") },
    params: { collection },
    parts: {
      main: { state: "present" as const, instance: `i:${key}` },
      create: { state: "off" as const },
    },
    borrowed: {},
  };
  return { ...fields, seal: assemblyRecordSealV1(fields) };
};
// The three places a record lives: alone in a module nothing imports, above code that keeps its own
// marker, and above code another module imports.
const instance = (key: string, name: string) =>
  `${instanceComment({
    id: `i:${key}`,
    item: "library:Fixture",
    version: id("v:"),
    seal: id("b3:"),
    fills: {},
  })}\nexport function ${name}(): number { return 1; }`;
const ASSEMBLY_MODULES = {
  "app/Issues.assembly.ts": {
    record: assembly("alone"),
    text: `${assemblyComment(assembly("alone"))}\n`,
  },
  "app/coded.ts": {
    record: assembly("coded"),
    text: `${assemblyComment(assembly("coded"))}\n${instance("coded", "coded")}\n`,
  },
  "app/imported.ts": {
    record: assembly("imported"),
    text: `${assemblyComment(assembly("imported"))}\n${instance("imported", "imported")}\n`,
  },
} as const;
const assemblySource = () =>
  ({
    revision: 1,
    files: [
      ...Object.entries(ASSEMBLY_MODULES).map(([path, row]) => ({
        path,
        kind: "module" as const,
        bytes: E.encode(row.text),
      })),
      {
        path: "app/main.ts",
        kind: "module" as const,
        bytes: E.encode(
          'import { imported } from "./imported";\nexport const value = imported();\n',
        ),
      },
    ].sort((left, right) => (left.path < right.path ? -1 : 1)),
  }) as const;
const assemblyRecords = (facts: Awaited<ReturnType<typeof deriveColdProjectFacts>>["facts"]) =>
  Object.fromEntries(
    facts.derived.files.flatMap((file) => {
      const record = assemblyRecordOfModuleV1(normalizedSourceFileForDerivedV1(file).nf);
      return record === undefined ? [] : [[file.path, record]];
    }),
  );

async function fixture(
  files:
    | ReturnType<typeof source>
    | ReturnType<typeof groupSource>
    | ReturnType<typeof assemblySource> = source(),
  recordStore: { readonly readCatalogRecords: typeof readCatalogRecords } = { readCatalogRecords },
) {
  const { facts } = await deriveColdProjectFacts(
    {
      recordStore,
      source: files,
      assets,
      derivationContext: context,
    },
    signal,
  );
  const head = {
    sessionId: "catalog-marker",
    walEpoch: "epoch",
    seq: 0,
    projectId: facts.normalized.revision.normalizedProjectRevisionId,
  } as const;
  const acceptedRevisionId = acceptedProjectRevisionIdV2({
    head,
    sourceManifestId: facts.source.manifest.manifestId,
    projectAssetManifestId: facts.assets.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
  });
  const accepted = acceptedProjectRevisionV3({
    revision: 3,
    admissionConfiguration: context.admissionConfiguration,
    acceptedRevisionId,
    head,
    sourceManifestId: facts.source.manifest.manifestId,
    projectAssetManifestId: facts.assets.manifest.manifestId,
    derivedManifestId: facts.normalized.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
    derivationAuthority: { kind: "derivation-context", derivationContextId: context.id },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: id("prep3_b3:"),
      assessment: { kind: "admission-assessment", admissionAssessmentId: id("aa2_b3:") },
    }),
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    authoredSites: {
      rosterId: factAuthoredSiteRosterV1(facts.derived, head).rosterId,
      lineageWitnessIds: [],
    },
  });
  const material: ColdAcceptedMaterial = {
    accepted,
    source: facts.source.source,
    assets: facts.assets.complete,
    normalized: facts.normalized,
  };
  const preparer = createColdProjectRevisionPreparer({
    readCatalogRecords: recordStore.readCatalogRecords,
    accepted: () => accepted,
    loadAccepted: async () => ({ kind: "loaded", material }),
  });
  const recovered = await preparer.recover(
    {
      kind: "accepted-revision",
      acceptedRevision: accepted,
      derivationContext: context,
    },
    "accepted-facts-missing",
    signal,
  );
  expect(recovered.kind).toBe("recovered");
  const change = async (replacements: readonly (readonly [string, string])[]) =>
    preparer.prepare(
      {
        kind: "project-source",
        derivationContext: context,
        change: {
          kind: "source-change",
          version: 1,
          basis: {
            revision: 3,
            accepted: { acceptedRevisionId, acceptedRecordId: accepted.acceptedRecordId },
            head,
            derivationContextId: context.id,
          },
          changes: await Promise.all(
            replacements.map(async ([path, text]) => ({
              operation: "replace-source-unit" as const,
              path,
              expectedContentHash: await sourceContentHash(
                material.source.files.find((file) => file.path === path)!.bytes,
              ),
              source: E.encode(text),
            })),
          ),
        } as unknown as Extract<PreparationRequest, { kind: "project-source" }>["change"],
      },
      signal,
    );
  return { facts, preparer, change };
}

test("cold and analysis restore derive marker ownership from their exact NF without parsing again", async () => {
  const { facts } = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords },
      source: source(root("other")),
      assets,
      derivationContext: context,
    },
    signal,
  );
  expect(retainedCatalogInstanceMarkerDiagnosticsV1(facts)).toMatchObject([
    { code: "KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID", repair: { params: { id: "i:fixture" } } },
  ]);
  await prepareProjectFactAnalysisSnapshotV1(facts);
  const snapshot = projectNormalizationSnapshotV1(
    facts.derived,
    projectFactAnalysisSnapshotV1(facts),
  );
  if (snapshot === undefined) throw new Error("No authentic normalization snapshot");
  const parses: string[] = [];
  const restored = await observeResolutionInputOperationsV1(
    (operation) => {
      if (operation.kind === "source-parsed") parses.push(operation.path);
    },
    () =>
      deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords },
          source: facts.source.source,
          assets,
          derivationContext: context,
          restoredNormalization: { normalized: facts.normalized, snapshot },
        },
        signal,
      ),
  );
  expect(parses).toEqual([]);
  expect(retainedCatalogInstanceMarkerDiagnosticsV1(restored.facts)).toEqual(
    retainedCatalogInstanceMarkerDiagnosticsV1(facts),
  );
});

test("warm source candidates join accepted marker owners and do not mutate accepted ownership", async () => {
  const h = await fixture();
  const parses: string[] = [];
  const duplicate = await observeResolutionInputOperationsV1(
    (operation) => {
      if (operation.kind === "source-parsed") parses.push(operation.path);
    },
    () => h.change([["app/other.ts", root("other")]]),
  );
  expect(duplicate.kind, JSON.stringify(duplicate)).toBe("prepared");
  if (duplicate.kind !== "prepared") throw new Error("No duplicate candidate");
  expect(parses).toEqual(["app/other.ts"]);
  expect(retainedCatalogInstanceMarkerDiagnosticsV1(duplicate.prepared.facts)).toMatchObject([
    { code: "KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID" },
  ]);
  h.preparer.releasePrepared(duplicate.prepared);
  expect(retainedCatalogInstanceMarkerDiagnosticsV1(h.facts)).toEqual([]);
  const stray = await h.change([["app/main.ts", "export function value(): number { return 1; }"]]);
  expect(stray.kind).toBe("prepared");
  if (stray.kind !== "prepared") throw new Error("No stray candidate");
  expect(retainedCatalogInstanceMarkerDiagnosticsV1(stray.prepared.facts)).toMatchObject([
    {
      code: "KST_TEMPLATE_INSTANCE_MEMBER_INVALID",
      repair: { params: { reason: "stray-member" } },
    },
  ]);
  h.preparer.releasePrepared(stray.prepared);
  const moved = await h.change([
    ["app/main.ts", member.replace("helper", "helperMoved")],
    ["app/other.ts", root("other")],
  ]);
  expect(moved.kind, JSON.stringify(moved)).toBe("prepared");
  if (moved.kind !== "prepared") throw new Error("No root relocation candidate");
  expect(retainedCatalogInstanceMarkerDiagnosticsV1(moved.prepared.facts)).toEqual([]);
  h.preparer.releasePrepared(moved.prepared);
  const diverged = await h.change([["app/main.ts", root("value", 99)]]);
  expect(diverged.kind).toBe("prepared");
  if (diverged.kind !== "prepared") throw new Error("No ordinary code edit candidate");
  expect(retainedCatalogInstanceMarkerDiagnosticsV1(diverged.prepared.facts)).toEqual([]);
  h.preparer.releasePrepared(diverged.prepared);
});

// Under `synchronous=NORMAL` an OS crash can drop a record row while text outside history (a
// folder's files, a returned draft, the model's transcript) still names it. Later revisions cannot
// name it: the record is committed before them and WAL recovery keeps a prefix.
test("a source candidate naming a record the project store lost refuses KST_TEMPLATE_INSTANCE_MARKER_INVALID unknown-record", async () => {
  const parent = mkdtempSync(join(tmpdir(), "karst-lost-record-"));
  const root = join(parent, "history");
  try {
    const lost: InstanceRecordV1 = {
      id: "i:lost",
      item: "library:Fixture",
      version: id("v:"),
      seal: id("b3:"),
      fills: {},
    };
    const marker = instanceComment(lost);
    const digest = catalogRecordDigestV1(lost);
    SqliteAcceptedHistoryStore.create(root, {
      sessionId: "lost-record",
      walEpoch: "epoch",
      mode: "offline",
    }).close();
    let history = createAcceptedProjectHistory({ store: SqliteAcceptedHistoryStore.open(root) });
    await history.writeCatalogRecords([...RECORDS.values()].map(catalogRecordRowV1));
    await history.close();
    const database = new DatabaseSync(join(root, "history.sqlite"));
    database.prepare("DELETE FROM catalog_records WHERE digest = ?").run(digest);
    database.close();
    history = createAcceptedProjectHistory({ store: SqliteAcceptedHistoryStore.open(root) });
    try {
      // The reopened store holds every other record and reads the lost one as absent.
      expect(history.readCatalogRecords([digest]).size).toBe(0);
      const h = await fixture(source(), {
        readCatalogRecords: (digests) => history.readCatalogRecords(digests),
      });
      const text = `${marker}\nexport function lost(): number { return 3; }`;
      const refused = await h.change([["app/other.ts", text]]);
      expect(refused).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_TEMPLATE_INSTANCE_MARKER_INVALID",
            repair: {
              id: "fix-instance-marker",
              params: { reason: "unknown-record", id: "i:lost", digest },
            },
          },
        ],
      });
    } finally {
      await history.close();
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a copied assembly part with a fresh instance id refuses KST_ASSEMBLY_MEMBERSHIP_CONFLICT by the record, and a copied record KST_DUPLICATE_ASSEMBLY_ID", async () => {
  const copy = partRoot("i:copy", "copied");
  const refusal = {
    code: "KST_ASSEMBLY_MEMBERSHIP_CONFLICT",
    fault: "user",
    message: expect.any(String),
    repair: {
      id: "detach-catalog-instance",
      params: { id: "i:copy", assembly: "a:fixture", part: "main" },
    },
  };
  const { facts } = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords },
      source: groupSource(copy),
      assets,
      derivationContext: context,
    },
    signal,
  );
  expect(retainedCatalogInstanceMarkerDiagnosticsV1(facts)).toEqual([refusal]);
  // The record names the owner, so a copy whose path sorts first is still the one refused.
  const first = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords },
      source: {
        revision: 1,
        files: [
          { path: "app/main.ts", kind: "module", bytes: E.encode(copy) },
          {
            path: "app/other.ts",
            kind: "module",
            bytes: E.encode(`${partRecord()}\n${partRoot("i:fixture", "value")}`),
          },
        ],
      },
      assets,
      derivationContext: context,
    },
    signal,
  );
  expect(retainedCatalogInstanceMarkerDiagnosticsV1(first.facts)).toEqual(
    retainedCatalogInstanceMarkerDiagnosticsV1(facts),
  );
  // The accepted assembly index catches a revision that changes only the copy's module.
  const h = await fixture(groupSource("export function copied(): number { return 1; }"));
  expect(retainedCatalogInstanceMarkerDiagnosticsV1(h.facts)).toEqual([]);
  const copied = await h.change([["app/other.ts", copy]]);
  expect(copied.kind, JSON.stringify(copied)).toBe("prepared");
  if (copied.kind !== "prepared") throw new Error("No copied part candidate");
  expect(retainedCatalogInstanceMarkerDiagnosticsV1(copied.prepared.facts)).toEqual([refusal]);
  h.preparer.releasePrepared(copied.prepared);
  // A backlink to an assembly no record carries is not a save refusal.
  const other = await h.change([["app/other.ts", partRoot("i:copy", "copied", "a:other")]]);
  expect(other.kind).toBe("prepared");
  if (other.kind !== "prepared") throw new Error("No separate assembly candidate");
  expect(retainedCatalogInstanceMarkerDiagnosticsV1(other.prepared.facts)).toEqual([]);
  h.preparer.releasePrepared(other.prepared);
  // A second module with the same record: neither is the authority for the id.
  const twin = await h.change([["app/other.ts", `${partRecord()}\n`]]);
  expect(twin.kind, JSON.stringify(twin)).toBe("prepared");
  if (twin.kind !== "prepared") throw new Error("No copied record candidate");
  expect(retainedCatalogInstanceMarkerDiagnosticsV1(twin.prepared.facts)).toEqual([
    {
      code: "KST_DUPLICATE_ASSEMBLY_ID",
      fault: "user",
      message: expect.any(String),
      repair: {
        id: "fix-assembly-record",
        params: { reason: "duplicate-id", id: "a:fixture", paths: ["app/main.ts", "app/other.ts"] },
      },
    },
  ]);
  h.preparer.releasePrepared(twin.prepared);
});

test("assembly modules are admitted, restored without parsing and changed warm in all three shapes", async () => {
  const expected = Object.fromEntries(
    Object.entries(ASSEMBLY_MODULES).map(([path, row]) => [path, row.record]),
  );
  const h = await fixture(assemblySource());
  // Admission lists the directory: the record-only module no module imports is a source file like any other.
  expect(h.facts.source.source.files.map((file) => file.path)).toEqual([
    "app/Issues.assembly.ts",
    "app/coded.ts",
    "app/imported.ts",
    "app/main.ts",
  ]);
  expect(assemblyRecords(h.facts)).toEqual(expected);
  expect(retainedCatalogInstanceMarkerDiagnosticsV1(h.facts)).toEqual([]);
  // Reopen: the retained NF restores every record without a parse.
  await prepareProjectFactAnalysisSnapshotV1(h.facts);
  const snapshot = projectNormalizationSnapshotV1(
    h.facts.derived,
    projectFactAnalysisSnapshotV1(h.facts),
  );
  if (snapshot === undefined) throw new Error("No authentic normalization snapshot");
  const parses: string[] = [];
  const restored = await observeResolutionInputOperationsV1(
    (operation) => {
      if (operation.kind === "source-parsed") parses.push(operation.path);
    },
    () =>
      deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords },
          source: h.facts.source.source,
          assets,
          derivationContext: context,
          restoredNormalization: { normalized: h.facts.normalized, snapshot },
        },
        signal,
      ),
  );
  expect(parses).toEqual([]);
  expect(assemblyRecords(restored.facts)).toEqual(expected);
  expect(restored.facts.normalized.revision.normalizedProjectRevisionId).toBe(
    h.facts.normalized.revision.normalizedProjectRevisionId,
  );
  // A warm change of each module's record is a new revision that holds the new record.
  for (const [path, row] of Object.entries(ASSEMBLY_MODULES)) {
    const next = assembly(row.record.id.slice(2), "tasks");
    const changed = await h.change([
      [path, row.text.replace(assemblyComment(row.record), assemblyComment(next))],
    ]);
    expect(changed.kind, JSON.stringify(changed)).toBe("prepared");
    if (changed.kind !== "prepared") throw new Error("No record change candidate");
    expect(assemblyRecords(changed.prepared.facts)).toEqual({ ...expected, [path]: next });
    expect(changed.prepared.facts.normalized.revision.normalizedProjectRevisionId).not.toBe(
      h.facts.normalized.revision.normalizedProjectRevisionId,
    );
    h.preparer.releasePrepared(changed.prepared);
  }
  // A malformed or second record refuses the candidate with the record's code.
  const text = ASSEMBLY_MODULES["app/coded.ts"].text;
  for (const broken of [
    text.replace("@assembly a:coded ", "@assembly coded "),
    `${text}${assemblyComment(assembly("second"))}\n`,
  ]) {
    const refused = await h.change([["app/coded.ts", broken]]);
    expect(JSON.stringify(refused)).toContain("KST_ASSEMBLY_RECORD_INVALID");
    expect(refused.kind).not.toBe("prepared");
  }
});
