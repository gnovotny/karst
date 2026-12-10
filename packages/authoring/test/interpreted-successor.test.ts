/**
 * The interpreted successor loop over real revision-preparer facts: each case
 * prepares an accepted project, applies one source change through the preparer, runs the warm
 * successor from the accepted basis with the preparer's work items, and compares it byte for
 * byte with a cold successor over the same prospective facts.
 */
import type { InterpretedClientTransportV1 } from "@karst/client-compiler/session-compile";
import { prepareApplicationClient } from "@karst/client-compiler/session-compile";
import {
  analyzeLinkedModuleFacts,
  projectLinkedUnitEffects,
  linkedUnitEffectsKeyV1,
  type ExternalEffectSummary,
} from "@karst/nf-effects";
import { canonicalJsonText, hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform";
import {
  moduleStatements,
  resolveSpecifier,
  type LinkedBinding,
  type NfDiagnostic,
  type SharedHostBinding,
} from "@karst/nf-core";
import { acceptedProjectRevisionIdV2, sourceCompleteAcceptedTransitionV3 } from "@karst/atlas";
import { describe, expect, it } from "vitest";

import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory.js";
import {
  InterpretedSuccessorInvariantError,
  interpretedSuccessorV1,
  interpretedUnitStoreV1,
  type InterpretedPreparationReportV1,
  type InterpretedProjectionProducerV1,
  type InterpretedSuccessorBasisV1,
  type InterpretedSuccessorResultV1,
  type InterpretedUnitEffectsProducerV1,
  type InterpretedUnitReadsV1,
  type InterpretedUnitStoreV1,
} from "../src/interpreted-successor.js";
import {
  interpretedFactsPortOfSnapshotV1,
  applicationInterpretedClientProducerV1,
  applicationInterpretedSessionV1,
  applicationInterpretedServerProducerV1,
  type ApplicationInterpretedPredecessorV1,
  applicationServerBindingFactsOfSnapshotV1,
  prepareApplicationInterpretedSuccessorV1,
  retainedInterpretedBasisV1,
  retainedInterpretedReportsV1,
} from "../src/interpreted-successor-application.js";
import type { CurrentRouteOwnership, InterpretedServerRowsOf } from "../src/nf-partition.js";
import { applicationInterpretedSelectionV1 } from "../src/application-interpreted-module.js";
import type { PreparationRequest } from "../src/project-authoring-input.js";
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
  retainedInvalidationScheduleV1,
  type ColdAcceptedMaterial,
  type ColdFactProvider,
  type ColdFactSnapshot,
} from "../src/project-revision-preparer.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../src/publish.js";
import {
  bindSemanticInvalidationBasisV1,
  interpretedFactsPortOfBasisV1,
  semanticInvalidationSuccessorV1,
  type InvalidationWorkItemV1,
} from "../src/semantic-invalidation-basis.js";
import { normalizedSourceFileForDerivedV1 } from "../src/project-derive.js";

const E = new TextEncoder();
const SESSION = "interpreted-successor";
const id = <P extends string>(prefix: P, value: string): `${P}${string}` =>
  hashCanonicalId(prefix, E.encode(value));
const signal = () => new AbortController().signal;

// ---------------------------------------------------------------------------------------------
// Preparer harness (accepted seq-0 revision, one source change)

const contextFor = (
  defaultExecutor: {
    readonly client: "esm" | "interpreter";
    readonly server: "esm" | "interpreter";
  },
  routing?: { readonly directory: string; readonly pages: "files" },
  effectsAnalysis?: false,
) =>
  resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: Object.freeze({
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      ssr: false,
      defaultExecutor,
      ...(routing === undefined ? {} : { routing }),
      ...(effectsAnalysis === undefined ? {} : { effectsAnalysis }),
    }),
    ...(Object.fromEntries(
      [
        "parser-compiler",
        "catalog-contracts",
        "import-resolution",
        "correspondence-impact",
        "claim-extraction",
        "authority-input-derivation",
        "preparation-algorithm",
      ].map((kind) => [
        kind.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase()),
        derivationAuthorityV1({
          revision: 1,
          kind: kind as Parameters<typeof derivationAuthorityV1>[0]["kind"],
          components: [
            { revision: 1, name: `${kind}-fixture`, version: "v1", bytes: E.encode(kind) },
          ],
        }),
      ]),
    ) as unknown as Omit<
      Parameters<typeof resolvedDerivationContextV1>[0],
      "revision" | "admissionConfiguration"
    >),
  });
const CONTEXT = contextFor({ client: "esm", server: "esm" });

type Sources = Readonly<Record<string, string>>;
type Change =
  | { readonly operation: "replace"; readonly path: string; readonly text: string }
  | { readonly operation: "create"; readonly path: string; readonly text: string }
  | { readonly operation: "remove"; readonly path: string };

async function accepted(sources: Sources, context = CONTEXT) {
  const source = {
    revision: 1 as const,
    files: Object.entries(sources).map(([path, text]) => ({
      path,
      kind: "module" as const,
      bytes: E.encode(text),
    })),
  };
  const result = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source,
      assets: { revision: 1, assets: [] },
      derivationContext: context,
    },
    signal(),
  );
  const head = {
    sessionId: SESSION,
    walEpoch: "wal",
    seq: 0,
    projectId: result.facts.normalized.revision.normalizedProjectRevisionId,
  };
  const acceptedRevisionId = acceptedProjectRevisionIdV2({
    head,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
  });
  const roster = deriveAuthoredSiteRoster(result.facts.derived, head);
  const revision = acceptedProjectRevisionV3({
    revision: 3,
    acceptedRevisionId,
    head,
    admissionConfiguration: context.admissionConfiguration,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    derivedManifestId: result.facts.normalized.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
    derivationAuthority: { kind: "derivation-context", derivationContextId: context.id },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: id("prep3_b3:", `${SESSION}-prepared`),
      assessment: {
        kind: "admission-assessment",
        admissionAssessmentId: id("aa2_b3:", `${SESSION}-assessment`),
      },
    }),
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    authoredSites: { rosterId: roster.rosterId, lineageWitnessIds: [] },
  });
  // The accepted revisions so far: a change prepares from the last; `accept` appends its successor.
  const materials = [
    {
      accepted: revision,
      source: result.facts.source.source,
      assets: result.facts.assets.complete,
      normalized: result.facts.normalized,
    } as ColdAcceptedMaterial,
  ];
  const current = () => materials.at(-1)!;
  type Head = ColdAcceptedMaterial["accepted"]["head"];
  const materialAt = (head: Head) =>
    materials.find(
      (row) => row.accepted.head.seq === head.seq && row.accepted.head.projectId === head.projectId,
    );
  const endpoint = (value: ColdAcceptedMaterial) => ({
    head: value.accepted.head,
    acceptedRevisionId: value.accepted.acceptedRevisionId,
    sourceManifestId: value.accepted.sourceManifestId,
    projectAssetManifestId: value.accepted.projectAssetManifestId,
    normalizedProjectRevisionId: value.accepted.normalizedProjectRevisionId,
  });
  const provider: ColdFactProvider = {
    readCatalogRecords: () => new Map(),
    accepted: () => current().accepted,
    loadAccepted: async (selector) => {
      const found = materialAt(
        selector.kind === "accepted-revision" ? selector.accepted.head : selector.endpoint.head,
      );
      return found === undefined ? { kind: "missing" } : { kind: "loaded", material: found };
    },
    loadAcceptedTransitionAuthority: async (selected) => {
      const found = materialAt(selected.head);
      if (found === undefined) return { kind: "missing" };
      const from =
        found.correspondence === undefined ? undefined : materialAt(found.correspondence.fromHead);
      return {
        kind: "loaded",
        authority: {
          accepted: found.accepted,
          transition:
            from === undefined
              ? sourceCompleteAcceptedTransitionV3({
                  revision: 3,
                  kind: "opening",
                  from: null,
                  to: endpoint(found),
                })
              : sourceCompleteAcceptedTransitionV3({
                  revision: 3,
                  kind: "successor",
                  from: endpoint(from),
                  to: endpoint(found),
                  correspondenceId: found.correspondence!.correspondenceId,
                }),
        },
      };
    },
  };
  const preparer = createColdProjectRevisionPreparer(provider);
  const recovered = await preparer.recover(
    {
      kind: "accepted-revision",
      acceptedRevision: current().accepted,
      derivationContext: context,
    },
    "accepted-facts-missing",
    signal(),
  );
  if (recovered.kind !== "recovered") throw new Error(`recovery ${recovered.kind}`);
  const before = recovered.recovered[0].facts;
  const change = async (
    changes: readonly Change[],
  ): Promise<{
    facts: ColdFactSnapshot;
    workItems: readonly InvalidationWorkItemV1[];
    /** Accept this change: the next change prepares from it. */
    accept: () => void;
  }> => {
    const material = current();
    const attempt = await preparer.prepare(
      {
        kind: "project-source",
        change: {
          kind: "source-change",
          version: 1,
          basis: {
            revision: 3,
            accepted: {
              acceptedRevisionId: material.accepted.acceptedRevisionId,
              acceptedRecordId: material.accepted.acceptedRecordId,
            },
            head: material.accepted.head,
            derivationContextId: context.id,
          },
          changes: await Promise.all(
            changes.map(async (row) => {
              if (row.operation === "create")
                return {
                  operation: "create-source-unit",
                  path: row.path,
                  source: E.encode(row.text),
                };
              const file = material.source.files.find((candidate) => candidate.path === row.path)!;
              const expectedContentHash = await sourceContentHash(file.bytes);
              return row.operation === "remove"
                ? { operation: "remove-source-unit", path: row.path, expectedContentHash }
                : {
                    operation: "replace-source-unit",
                    path: row.path,
                    expectedContentHash,
                    source: E.encode(row.text),
                  };
            }),
          ),
        },
        derivationContext: context,
      } as unknown as PreparationRequest,
      signal(),
    );
    if (attempt.kind !== "prepared")
      throw new Error(
        `change ${attempt.kind}: ${JSON.stringify("diagnostics" in attempt ? attempt.diagnostics : [])}`,
      );
    const workItems = retainedInvalidationScheduleV1(attempt.prepared.facts);
    if (workItems === undefined) throw new Error("the preparer retained no work items");
    const accept = () => {
      const prepared = attempt.prepared;
      if (prepared.correspondence.kind !== "successor") throw new Error("expected a successor");
      const facts = prepared.facts;
      const correspondence = prepared.correspondence.value;
      const head = correspondence.toHead;
      const next = {
        accepted: acceptedProjectRevisionV3({
          revision: 3,
          acceptedRevisionId: acceptedProjectRevisionIdV2({
            head,
            sourceManifestId: facts.source.manifest.manifestId,
            projectAssetManifestId: facts.assets.manifest.manifestId,
            normalizedProjectRevisionId: facts.normalized.revision.normalizedProjectRevisionId,
          }),
          head,
          admissionConfiguration: prepared.admissionConfiguration,
          sourceManifestId: facts.source.manifest.manifestId,
          projectAssetManifestId: facts.assets.manifest.manifestId,
          derivedManifestId: facts.normalized.manifest.manifestId,
          normalizedProjectRevisionId: facts.normalized.revision.normalizedProjectRevisionId,
          derivationAuthority: { kind: "derivation-context", derivationContextId: context.id },
          admission: acceptedAdmissionProofV3({
            revision: 3,
            preparedRevisionId: id("prep3_b3:", `${SESSION}-${head.seq}`),
            assessment: {
              kind: "admission-assessment",
              admissionAssessmentId: id("aa2_b3:", `${SESSION}-${head.seq}`),
            },
          }),
          clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
          serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
          authoredSites: {
            rosterId: correspondence.nextRosterId,
            correspondenceId: correspondence.correspondenceId,
            lineageWitnessIds: [],
          },
        }),
        source: facts.source.source,
        assets: facts.assets.complete,
        normalized: facts.normalized,
        correspondence,
      } as ColdAcceptedMaterial;
      materials.push(next);
      preparer.retainAccepted(prepared, next.accepted);
    };
    return { facts: attempt.prepared.facts, workItems, accept };
  };
  return { before, change };
}

// ---------------------------------------------------------------------------------------------
// Producers over one snapshot

const libraryId = (version: string, specifier: string) => id("b3:", `${version}\0${specifier}`);

function hostBindingsOf(version: string): InterpretedProjectionProducerV1["hostBindings"] {
  return (used, profileOf) =>
    used.map((row): SharedHostBinding => ({
      slot: row.localSlot,
      installedLibraryId: libraryId(version, row.specifier),
      specifier: row.specifier,
      exportName: row.importedName,
      profile: profileOf(row.importingModulePath),
      operation: "live",
      adapter: "relaxed-live/v1",
    }));
}

/**
 * The test ESM effect summary of `exportName` declared in ESM module `modulePath`: one read whose
 * subject names the module's NF node, so any edit to that module changes the signature.
 */
function esmSignatureOf(
  facts: ColdFactSnapshot,
  modulePath: string,
  exportName: string,
): ExternalEffectSummary["signature"] {
  const file = facts.derived.files.find((candidate) => candidate.path === modulePath)!;
  return {
    name: exportName,
    effects: [{ kind: "reads", subject: `esm:${file.module.nf.id}`, tier: "exact" }],
  };
}

/** The project module the import `local` of `modulePath` names. */
function importOwnerOf(
  facts: ColdFactSnapshot,
  modulePath: string,
  local: string,
): string | undefined {
  const row = facts.derived.files
    .find((candidate) => candidate.path === modulePath)
    ?.imports.find((candidate) => candidate.local === local);
  return row === undefined
    ? undefined
    : (resolveSpecifier(modulePath, row.specifier, {
        has: (path) => facts.derived.files.some((candidate) => candidate.path === path),
      }) ?? undefined);
}

/** The ESM project imports of `modulePath` (module, export) whose owner is not interpreted. */
function esmImportsOf(
  facts: ColdFactSnapshot,
  modulePath: string,
): readonly { readonly modulePath: string; readonly exportName: string }[] {
  const file = facts.derived.files.find((candidate) => candidate.path === modulePath)!;
  return file.imports.flatMap((row) => {
    const owner = importOwnerOf(facts, modulePath, row.local);
    if (owner === undefined || owner === modulePath) return [];
    const nf = facts.derived.files.find((candidate) => candidate.path === owner)!.module.nf;
    return applicationInterpretedSelectionV1(nf, owner, facts.admissionConfiguration).ok &&
      (
        applicationInterpretedSelectionV1(nf, owner, facts.admissionConfiguration) as {
          server: string;
        }
      ).server === "esm"
      ? [{ modulePath: owner, exportName: row.imported }]
      : [];
  });
}

/**
 * A test effect producer: the unit's own linked analysis. With `summaries`, each used ESM export
 * has the summary `esmSignatureOf` (the publisher's ESM summaries, in miniature); without, none.
 */
function unitEffectsOf(
  facts: ColdFactSnapshot,
  summaries: boolean,
): InterpretedUnitEffectsProducerV1 {
  return {
    unit: (source, context) => {
      const statements = moduleStatements(source.module);
      const linkedImports = source.bindings
        .filter(
          (binding) =>
            binding.kind !== "environment" &&
            (binding.kind !== "internal-cell" || binding.to.modulePath !== source.path),
        )
        .map((binding) => ({ local: binding.local }));
      const analysis = analyzeLinkedModuleFacts(
        {
          ...source.module,
          children: source.body.map((index) => statements[index]!),
        } as typeof source.module,
        {
          modulePath: source.path,
          linkedImports,
          collectionOperationImports: [],
          collections: [],
        } as Parameters<typeof analyzeLinkedModuleFacts>[1],
      );
      // By local slot: each used external row with the ESM module it targets.
      const used = new Map(
        source.usedExternals.map((row) => {
          const owner = importOwnerOf(facts, row.importingModulePath, row.localName);
          if (owner === undefined)
            throw new Error(`external slot ${row.localSlot} names no module`);
          return [row.localSlot, { row, owner }] as const;
        }),
      );
      const bindings: LinkedBinding[] = source.bindings.map((binding) => {
        const from = { modulePath: source.path, localName: binding.local };
        if (binding.kind === "internal-cell")
          return { kind: "internal-cell", from, to: binding.to };
        if (binding.kind === "environment")
          return {
            kind: "environment",
            from,
            slot: binding.slot,
            bindingClass: binding.bindingClass,
          };
        const { row, owner } = used.get(binding.slot)!;
        return {
          kind: "external-export",
          from,
          target: row.target,
          targetModulePath: owner,
          exportName: row.exportName,
          callAbi: row.callAbi,
        };
      });
      const external: ExternalEffectSummary[] = !summaries
        ? []
        : [...used.values()].flatMap(({ row, owner }) =>
            row.callAbi !== "linked-call/1"
              ? []
              : [
                  {
                    target:
                      row.target.kind === "external-image"
                        ? {
                            kind: "external-image",
                            partitionId: row.target.partitionId,
                            releaseImageId: row.target.releaseImageId,
                          }
                        : { kind: "same-image", partitionId: row.target.partitionId },
                    targetModulePath: owner,
                    exportName: row.exportName,
                    callAbi: row.callAbi,
                    signature: esmSignatureOf(facts, owner, row.exportName),
                  } as ExternalEffectSummary,
                ],
          );
      return projectLinkedUnitEffects({
        modulePath: source.path,
        facts: analysis,
        bindings,
        exports: source.exports,
        entries: context.entries.map((entry) => ({
          entryId: entry.entryId,
          target: { modulePath: entry.modulePath, localName: entry.exportName },
          callAbi: "linked-call/1",
        })),
        imported: context.imported,
        external,
      });
    },
  };
}

/**
 * A version of the compiler-issued transport: `load`'s operation stub, named by `view.tsx`, and
 * the release table that serves its callable key under this version's server reference.
 */
function transportOf(version: string): InterpretedClientTransportV1 {
  const serverReferenceId = `sr-load-${version}`;
  return {
    recordNames: new Map(),
    declarations: [
      {
        def: "app/ops.ts#<module-scope>",
        admittedServerUses: [
          { callableKey: "key:load", emittedName: "_$load", binding: { callableKey: "key:load" } },
        ],
      },
    ],
    fileRemaps: new Map([["app/view.tsx", new Map([["load", "_$load"]])]]),
    nativeServerIdentities: {
      revision: 2,
      callables: [{ callableKey: "key:load", serverReferenceId }],
      actions: [],
      queries: [],
      routes: [],
      optimisticMappings: [],
    },
  } as unknown as InterpretedClientTransportV1;
}

interface ProducerOptions {
  readonly library?: string;
  readonly routes?: readonly CurrentRouteOwnership[];
  readonly serverRows?: (facts: ColdFactSnapshot) => InterpretedServerRowsOf;
  /** `unit`: own analysis only (no effects key); `esm`: with ESM summaries and their effects key. */
  readonly effects?: "unit" | "esm";
  readonly linkedProfile?: typeof BOUNDED_SERVER_NF_PROFILE;
  /** A client transport version (`transportOf`). */
  readonly transport?: string;
  /** The server's dynamic tables key and the library its host bindings name. */
  readonly tables?: { readonly library: string; readonly calls: { count: number } };
}

function producersOf(facts: ColdFactSnapshot, options: ProducerOptions = {}) {
  const library = options.library ?? "v1";
  const effects =
    options.effects === "unit"
      ? { effects: unitEffectsOf(facts, false), effectsKey: () => "" }
      : options.effects === "esm"
        ? {
            effects: unitEffectsOf(facts, true),
            effectsKey: (path: string) =>
              canonicalJsonText(
                esmImportsOf(facts, path).map((row) => [
                  row.modulePath,
                  row.exportName,
                  esmSignatureOf(facts, row.modulePath, row.exportName),
                ]),
              ),
          }
        : {};
  const tables = options.tables;
  return {
    client: applicationInterpretedClientProducerV1({
      defaults: facts.admissionConfiguration,
      tablesKey: library,
      installedLibraryIdOf: (specifier) => libraryId(library, specifier),
      ...(options.transport === undefined ? {} : { transport: transportOf(options.transport) }),
    }),
    server: applicationInterpretedServerProducerV1({
      defaults: facts.admissionConfiguration,
      linkedProfile: options.linkedProfile ?? BOUNDED_SERVER_NF_PROFILE,
      bindingFacts: applicationServerBindingFactsOfSnapshotV1(facts),
      routes: options.routes ?? [],
      ...(options.serverRows === undefined ? {} : { serverRows: options.serverRows(facts) }),
      ...effects,
      hostBindings: hostBindingsOf(tables?.library ?? library),
      tablesKey: library,
      ...(tables === undefined
        ? {}
        : {
            tables: () => {
              tables.calls.count += 1;
              return `bridges:${tables.library}`;
            },
          }),
    }),
  };
}

/** Run `work` with a work sink installed: the counters it reports, by name. */
function counted<T>(work: () => T): {
  readonly value: T;
  readonly counts: ReadonlyMap<string, number>;
} {
  const counts = new Map<string, number>();
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
    count: (name: string, amount: number) => {
      counts.set(name, (counts.get(name) ?? 0) + amount);
    },
    span: () => {},
    mark: () => {},
  };
  try {
    return { value: work(), counts };
  } finally {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  }
}

/** The `service.interpreted.*` counters of `counts`. */
const interpretedCounts = (counts: ReadonlyMap<string, number>) =>
  Object.fromEntries(
    [...counts]
      .filter(([name]) => name.startsWith("service.interpreted."))
      .sort(([left], [right]) => (left < right ? -1 : 1)),
  );

// ---------------------------------------------------------------------------------------------
// Comparison

type Ok = Extract<InterpretedSuccessorResultV1, { ok: true }>;

function ok(result: InterpretedSuccessorResultV1): Ok {
  if (!result.ok)
    throw new Error(`interpreted successor refused: ${JSON.stringify(result.diagnostics)}`);
  return result;
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** Units (path, id, bytes), record bytes and execution id of both projections. */
function shape(result: Ok) {
  const projection = (value: Ok["client"]) =>
    value === null
      ? null
      : {
          record: text(value.prepared.recordBytes),
          id: value.prepared.id,
          units: [...value.prepared.units].map(([path, unit]) => [path, unit.id, text(unit.bytes)]),
          executionId: value.execution.executionId,
          effects: value.effects === null ? null : JSON.stringify(value.effects.value),
        };
  return { client: projection(result.client), server: projection(result.server) };
}

function report(
  result: InterpretedSuccessorResultV1,
  projection: "client" | "server",
): InterpretedPreparationReportV1 {
  return result.reports.find((row) => row.projection === projection)!;
}

/** Cold successor over `facts` (no retention). */
function cold(facts: ColdFactSnapshot, options?: ProducerOptions): InterpretedSuccessorResultV1 {
  return interpretedSuccessorV1({
    facts: interpretedFactsPortOfSnapshotV1(facts),
    predecessor: { kind: "opening" },
    ...producersOf(facts, options),
  });
}

/**
 * Accept `sources` (opening successor retained), apply `changes`, run the warm successor and the
 * cold one over the prospective facts. Returns both, with the opening basis and the work items.
 */
async function successor(
  sources: Sources,
  changes: readonly Change[],
  options: ProducerOptions = {},
  after: ProducerOptions = options,
  context = CONTEXT,
) {
  const project = await accepted(sources, context);
  const opening = ok(
    prepareApplicationInterpretedSuccessorV1({
      facts: project.before,
      predecessor: { kind: "opening" },
      ...producersOf(project.before, options),
    }),
  );
  const next = await project.change(changes);
  const { value: warm, counts } = counted(() =>
    prepareApplicationInterpretedSuccessorV1({
      facts: next.facts,
      predecessor: { kind: "successor", beforeFacts: project.before, workItems: next.workItems },
      ...producersOf(next.facts, after),
    }),
  );
  const coldResult = cold(next.facts, after);
  return {
    opening,
    warm,
    cold: coldResult,
    facts: next.facts,
    before: project.before,
    workItems: next.workItems,
    counts,
  };
}

function expectParity(run: {
  warm: InterpretedSuccessorResultV1;
  cold: InterpretedSuccessorResultV1;
}) {
  if (!run.warm.ok || !run.cold.ok) {
    expect(run.warm.ok).toBe(run.cold.ok);
    expect((run.warm as { diagnostics: unknown }).diagnostics).toEqual(
      (run.cold as { diagnostics: unknown }).diagnostics,
    );
    return;
  }
  expect(shape(run.warm)).toEqual(shape(run.cold));
}

// ---------------------------------------------------------------------------------------------
// Fixture project

const BADGE =
  '"use interpreter";\nexport function Badge(props: { label: string }) { return <b>{props.label}</b>; }\n';
const CARD =
  '"use interpreter";\nimport { Badge } from "./badge";\nexport function Card() { return <div><Badge label="x" /></div>; }\n';
const OPS =
  '"use interpreter";\nimport { helper } from "./tools";\nexport async function load() { "use server"; return helper(); }\n';
const TOOLS =
  '"use interpreter";\nexport function helper() { return 1; }\nexport function other() { return 2; }\n';
const VIEW =
  '"use interpreter";\nimport { load } from "./ops";\nexport function View() { return <button onClick={() => load()}>go</button>; }\n';
const MAIN =
  'import { Card } from "./card";\nimport { View } from "./view";\nexport function App() { return <main><Card /><View /></main>; }\n';

const PROJECT: Sources = {
  "app/main.tsx": MAIN,
  "app/card.tsx": CARD,
  "app/badge.tsx": BADGE,
  "app/ops.ts": OPS,
  "app/tools.ts": TOOLS,
  "app/view.tsx": VIEW,
};
const ROUTES: readonly CurrentRouteOwnership[] = [
  { routeId: "app/ops.ts#load", modulePath: "app/ops.ts", exportName: "load", executor: "module" },
];

const ownersOf = (items: readonly InvalidationWorkItemV1[]) => items.map((item) => item.owner);
const reasonOf = (
  result: InterpretedSuccessorResultV1,
  projection: "client" | "server",
  path: string,
) => report(result, projection).reasons.find((row) => row.path === path)?.reason;

describe("interpreted successor", () => {
  it("lowers file routes before binding libraries and keeps route edits equal to cold preparation", async () => {
    const sources = {
      "app/main.tsx":
        'import { Router } from "./router"; export default function App() { return <Router />; }',
      "app/router.ts":
        'import { createRouter } from "@solidjs/router"; import { fileRoutes } from "@solidjs/router/fs"; ' +
        'import { pageRoutes as pages } from "virtual:file-routes"; export const Router = createRouter({ routes: fileRoutes(pages) });',
      "app/routes/index.tsx": "export default function Home() { return <p>Home</p>; }",
      "app/routes/people.tsx":
        '"use esm"; export const route = { info: { title: "People" } }; export default function People() { return <p>People</p>; }',
      // A configuration reached through a re-export chain whose middle module can change alone.
      "app/routes/about.tsx":
        'export { route } from "../about-route"; export default function About() { return <p>About</p>; }',
      "app/about-route.ts": 'export { route } from "./about-before";',
      "app/about-before.ts": 'export const route = { info: { title: "Before" } };',
      "app/about-after.ts": 'export const route = { info: { title: "After" } };',
    };
    const project = await accepted(
      sources,
      contextFor(
        { client: "interpreter", server: "esm" },
        { directory: "app/routes", pages: "files" },
      ),
    );
    const producers = (facts: ColdFactSnapshot) => ({
      ...producersOf(facts),
      client: applicationInterpretedClientProducerV1({
        defaults: facts.admissionConfiguration,
        tablesKey: "v1",
        installedLibraryIdOf: (specifier) =>
          specifier === "virtual:file-routes" ? undefined : libraryId("v1", specifier),
      }),
    });
    const opening = ok(
      prepareApplicationInterpretedSuccessorV1({
        facts: project.before,
        predecessor: { kind: "opening" },
        ...producers(project.before),
      }),
    );
    const direct = prepareApplicationClient({
      project: {
        files: project.before.derived.files.map((file) => ({
          path: file.path,
          nf: file.module.nf,
          imports: file.imports,
        })),
        autofixCount: 0,
        rewrites: [],
        classDegrades: [],
      },
      defaults: project.before.admissionConfiguration,
      ssr: false,
      entry: "app/main.tsx#App",
      installedLibraryIdOf: (specifier) =>
        specifier === "virtual:file-routes" ? undefined : libraryId("v1", specifier),
    });
    expect(direct!.recordBytes).toEqual(opening.client!.prepared.recordBytes);
    const router = opening.client!.prepared.units.get("app/router.ts")!;
    expect(
      opening.client!.prepared.record.entries.some(
        (row) => row.entryId === "app/routes/index.tsx#Home",
      ),
    ).toBe(true);
    expect(opening.client!.prepared.record.externalTargets.map((row) => row.exportName)).toEqual([
      "route",
    ]);
    const changes: readonly Change[][] = [
      [
        {
          operation: "create",
          path: "app/routes/people/[id].tsx",
          text: "export default function Person() { return <p>Person</p>; }",
        },
      ],
      [{ operation: "remove", path: "app/routes/people.tsx" }],
      [
        {
          operation: "replace",
          path: "app/routes/index.tsx",
          text: sources["app/routes/index.tsx"].replace("Home</p>", "Edited</p>"),
        },
      ],
      [
        {
          operation: "replace",
          path: "app/routes/index.tsx",
          text: `${sources["app/routes/index.tsx"]} export const route = { info: { title: "Home" } };`,
        },
      ],
      [
        {
          operation: "replace",
          path: "app/routes/index.tsx",
          text: sources["app/routes/index.tsx"].replace("function Home", "function Landing"),
        },
      ],
      [
        {
          operation: "replace",
          path: "app/about-route.ts",
          text: 'export { route } from "./about-after";',
        },
      ],
    ];
    for (const edits of changes) {
      const next = await project.change(edits);
      const warm = ok(
        prepareApplicationInterpretedSuccessorV1({
          facts: next.facts,
          predecessor: {
            kind: "successor",
            beforeFacts: project.before,
            workItems: next.workItems,
          },
          ...producers(next.facts),
        }),
      );
      const restarted = ok(
        interpretedSuccessorV1({
          facts: interpretedFactsPortOfSnapshotV1(next.facts),
          predecessor: { kind: "recovery" },
          ...producers(next.facts),
        }),
      );
      expect(shape(warm)).toEqual(shape(restarted));
      expect(
        warm.client!.prepared.record.hostBindings.some(
          (row) => row.specifier === "virtual:file-routes",
        ),
      ).toBe(false);
      const bodyOnly = edits[0]!.operation === "replace" && edits[0]!.text.includes("Edited");
      if (bodyOnly) expect(warm.client!.prepared.units.get("app/router.ts")).toBe(router);
      else expect(warm.client!.prepared.units.get("app/router.ts")!.id).not.toBe(router.id);
    }
  }, 120_000);

  it(
    "opening prepares both projections and retains their cold basis",
    { timeout: 120_000 },
    async () => {
      const project = await accepted(PROJECT);
      const opening = ok(
        prepareApplicationInterpretedSuccessorV1({
          facts: project.before,
          predecessor: { kind: "opening" },
          ...producersOf(project.before, { routes: ROUTES }),
        }),
      );
      expect(report(opening, "client").mode).toEqual({ kind: "cold", reason: "opening" });
      expect(report(opening, "server").mode).toEqual({ kind: "cold", reason: "opening" });
      expect(shape(opening)).toEqual(shape(ok(cold(project.before, { routes: ROUTES }))));
      expect(retainedInterpretedBasisV1(project.before)).toBe(opening.basis);
    },
  );

  it(
    "a body-only edit prepares one unit; the ESM chain C.esm -> B.interp -> A.interp keeps its affected set; " +
      "a client-only module has no server unit, so the server record stays",
    { timeout: 120_000 },
    async () => {
      const run = await successor(
        PROJECT,
        [
          {
            operation: "replace",
            path: "app/badge.tsx",
            text: BADGE.replace("<b>", "<i>").replace("</b>", "</i>"),
          },
        ],
        { routes: ROUTES },
      );
      // The scheduler's work items are unchanged: B and C still carry A's dependency reason.
      expect(ownersOf(run.workItems)).toEqual(["app/badge.tsx", "app/card.tsx", "app/main.tsx"]);
      // B's only reason is a dependency: a component's body is outside its public contract, so
      // the edit raises no resolution change on its importers.
      expect(
        run.workItems
          .find((item) => item.owner === "app/card.tsx")!
          .reasons.map((reason) => reason.kind),
      ).toEqual(["dependency"]);
      expectParity(run);
      const warm = ok(run.warm);
      expect(report(warm, "client").mode).toEqual({ kind: "warm", closure: "local" });
      expect(report(warm, "client").prepared).toEqual(["app/badge.tsx"]);
      expect(report(warm, "client").reasons).toEqual([{ path: "app/badge.tsx", reason: "own" }]);
      // The server runs nothing of the client components: only the server function and the helper
      // it calls have server units, cold and warm, and the edit leaves the server record as it was.
      for (const result of [run.opening, warm, ok(run.cold)])
        expect([...result.server!.prepared.units.keys()]).toEqual(["app/ops.ts", "app/tools.ts"]);
      expect(report(warm, "server")).toMatchObject({
        mode: { kind: "warm", closure: "local" },
        prepared: [],
        changed: [],
      });
      expect(warm.server!.prepared.id).toBe(run.opening.server!.prepared.id);
      // The record changes only the edited unit's roster entry; unchanged units keep their objects.
      const before = run.opening.client!.prepared;
      const after = warm.client!.prepared;
      expect(
        after.record.units
          .filter((row, index) => row.unitId !== before.record.units[index]!.unitId)
          .map((row) => row.path),
      ).toEqual(["app/badge.tsx"]);
      expect({ ...after.record, units: [] }).toEqual({ ...before.record, units: [] });
      expect(after.units.get("app/card.tsx")).toBe(before.units.get("app/card.tsx"));
      expect(report(warm, "client").changed).toEqual(["app/badge.tsx"]);
      expect(report(warm, "client").initializer?.mode).toBe("incremental");
      expect(interpretedCounts(run.counts)).toEqual({
        "service.interpreted.initializer-reevaluations": 1,
        "service.interpreted.stage.warm": 1,
        "service.interpreted.summary-rechecks": 0,
        "service.interpreted.units-prepared.client": 1,
        "service.interpreted.units-prepared.server": 0,
      });
    },
  );

  it(
    "a summary change rechecks exactly the interpreted importers",
    { timeout: 120_000 },
    async () => {
      const run = await successor(
        PROJECT,
        [
          {
            operation: "replace",
            path: "app/badge.tsx",
            text: `${BADGE}export function Pill() { return <i>p</i>; }\n`,
          },
        ],
        { routes: ROUTES },
      );
      expectParity(run);
      const warm = ok(run.warm);
      expect(report(warm, "client").prepared).toEqual(["app/badge.tsx", "app/card.tsx"]);
      expect(reasonOf(warm, "client", "app/card.tsx")).toBe("summary");
      // The importer's own summary is unchanged: propagation stops there.
      expect(warm.client!.prepared.units.get("app/card.tsx")!.id).toBe(
        run.opening.client!.prepared.units.get("app/card.tsx")!.id,
      );
      expect(interpretedCounts(run.counts)).toEqual({
        // The new component is a new graph node: one walk, and the client importer is rechecked.
        "service.interpreted.initializer-reevaluations": 1,
        "service.interpreted.ownership-walks": 1,
        "service.interpreted.stage.warm": 1,
        "service.interpreted.summary-rechecks": 1,
        "service.interpreted.units-prepared.client": 2,
        "service.interpreted.units-prepared.server": 0,
      });
    },
  );

  it(
    "a new module-private cell changes the summary but rechecks no importer",
    { timeout: 120_000 },
    async () => {
      // A filled template's shape: a private component the exported one renders.
      const run = await successor(
        PROJECT,
        [
          {
            operation: "replace",
            path: "app/badge.tsx",
            text: '"use interpreter";\nfunction Mark() { return <i>!</i>; }\nexport function Badge(props: { label: string }) { return <b><Mark />{props.label}</b>; }\n',
          },
        ],
        { routes: ROUTES },
      );
      expectParity(run);
      const warm = ok(run.warm);
      const owned = (result: Ok) =>
        result
          .client!.prepared.units.get("app/badge.tsx")!
          .unit.summary.owned.map((row) => row.localName);
      expect(owned(run.opening)).toEqual(["Badge"]);
      expect(owned(warm)).toEqual(["Badge", "Mark"]);
      expect(report(warm, "client").prepared).toEqual(["app/badge.tsx"]);
      expect(warm.client!.prepared.units.get("app/card.tsx")).toBe(
        run.opening.client!.prepared.units.get("app/card.tsx"),
      );
      expect(run.counts.get("service.interpreted.summary-rechecks")).toBe(0);
      expect(run.counts.get("service.interpreted.units-prepared.client")).toBe(1);
    },
  );

  it(
    "a server body reaching a helper re-prepares the modules whose ownership changed",
    { timeout: 120_000 },
    async () => {
      const run = await successor(
        PROJECT,
        [
          {
            operation: "replace",
            path: "app/ops.ts",
            text: OPS.replace("return helper();", "return helper() + other();").replace(
              "import { helper }",
              "import { helper, other }",
            ),
          },
        ],
        { routes: ROUTES },
      );
      expectParity(run);
      const warm = ok(run.warm);
      expect(report(warm, "server").prepared).toEqual(["app/ops.ts", "app/tools.ts"]);
      // The client's caller of `load` follows its entry id, whose closure now holds `other`.
      expect(report(warm, "client").prepared).toEqual([
        "app/ops.ts",
        "app/tools.ts",
        "app/view.tsx",
      ]);
      expect(reasonOf(warm, "client", "app/view.tsx")).toBe("identity");
      for (const projection of ["client", "server"] as const)
        expect(reasonOf(warm, projection, "app/tools.ts")).toBe("ownership");
      expect(report(warm, "server").ownershipWalked).toBe(true);
      expect(
        warm.server!.prepared.units.get("app/tools.ts")!.unit.owned.map((row) => row.localName),
      ).toEqual(["helper", "other"]);
    },
  );

  it(
    "a server function that starts calling a client-only helper gives it a server unit, and drops it when it stops, warm as cold",
    { timeout: 120_000 },
    async () => {
      const units = (result: InterpretedSuccessorResultV1) => [
        ...ok(result).server!.prepared.units.keys(),
      ];
      const sources = {
        ...PROJECT,
        "app/fmt.ts":
          '"use interpreter";\nexport function fmt(value: number) { return String(value); }\n',
        "app/card.tsx": CARD.replace(
          'import { Badge } from "./badge";',
          'import { Badge } from "./badge";\nimport { fmt } from "./fmt";',
        ).replace('label="x"', "label={fmt(1)}"),
      };
      const calling = OPS.replace(
        'import { helper } from "./tools";',
        'import { helper } from "./tools";\nimport { fmt } from "./fmt";',
      ).replace("return helper();", "return helper() + fmt(1).length;");
      const gain = await successor(
        sources,
        [{ operation: "replace", path: "app/ops.ts", text: calling }],
        { routes: ROUTES },
      );
      expectParity(gain);
      expect(units(gain.opening)).toEqual(["app/ops.ts", "app/tools.ts"]);
      expect(units(gain.warm)).toEqual(["app/fmt.ts", "app/ops.ts", "app/tools.ts"]);
      expect(report(gain.warm, "server").changed).toEqual(["app/fmt.ts", "app/ops.ts"]);
      expect(reasonOf(gain.warm, "server", "app/fmt.ts")).toBe("ownership");

      const drop = await successor(
        { ...sources, "app/ops.ts": calling },
        [{ operation: "replace", path: "app/ops.ts", text: OPS }],
        { routes: ROUTES },
      );
      expectParity(drop);
      expect(units(drop.opening)).toEqual(["app/fmt.ts", "app/ops.ts", "app/tools.ts"]);
      expect(units(drop.warm)).toEqual(["app/ops.ts", "app/tools.ts"]);
      expect(report(drop.warm, "server").changed).toEqual(["app/fmt.ts", "app/ops.ts"]);
    },
  );

  it(
    "a module a server unit imports for its load-time effect keeps a server unit, transitively, warm as cold",
    { timeout: 120_000 },
    async () => {
      const units = (result: InterpretedSuccessorResultV1) => [
        ...ok(result).server!.prepared.units.keys(),
      ];
      // Neither module owns a declaration on the server or runs a statement the server needs.
      const setup =
        '"use interpreter";\nimport "./more";\nconst seen: string[] = [];\nseen.push("a");\n';
      const sources = {
        ...PROJECT,
        "app/setup.ts": setup,
        "app/more.ts": '"use interpreter";\nconst marks: number[] = [];\nmarks.push(1);\n',
      };
      const importing = `${OPS.replace('"use interpreter";\n', '"use interpreter";\nimport "./setup";\n')}`;
      const gain = await successor(
        sources,
        [{ operation: "replace", path: "app/ops.ts", text: importing }],
        { routes: ROUTES },
      );
      expectParity(gain);
      expect(units(gain.opening)).toEqual(["app/ops.ts", "app/tools.ts"]);
      expect(units(gain.warm)).toEqual([
        "app/more.ts",
        "app/ops.ts",
        "app/setup.ts",
        "app/tools.ts",
      ]);
      expect(ok(gain.warm).server!.prepared.units.get("app/ops.ts")!.unit.initDependencies).toEqual(
        expect.arrayContaining(["app/setup.ts"]),
      );

      const imported = { ...sources, "app/ops.ts": importing };
      const body = await successor(
        imported,
        [{ operation: "replace", path: "app/setup.ts", text: setup.replace('"a"', '"b"') }],
        { routes: ROUTES },
      );
      expectParity(body);
      expect(units(body.warm)).toEqual([
        "app/more.ts",
        "app/ops.ts",
        "app/setup.ts",
        "app/tools.ts",
      ]);
      expect(report(body.warm, "server").prepared).toEqual(["app/setup.ts"]);

      const drop = await successor(
        imported,
        [{ operation: "replace", path: "app/ops.ts", text: OPS }],
        { routes: ROUTES },
      );
      expectParity(drop);
      expect(units(drop.warm)).toEqual(["app/ops.ts", "app/tools.ts"]);
    },
  );

  it(
    "a client-only module with a reserved capability import keeps a server unit, warm as cold",
    { timeout: 120_000 },
    async () => {
      const units = (result: InterpretedSuccessorResultV1) => [
        ...ok(result).server!.prepared.units.keys(),
      ];
      const capability = (text: string) =>
        text.replace(
          '"use interpreter";\n',
          '"use interpreter";\nimport { currentUser } from "karst/auth";\n',
        );
      const sources = { ...PROJECT, "app/badge.tsx": capability(BADGE) };
      const body = await successor(
        sources,
        [
          {
            operation: "replace",
            path: "app/badge.tsx",
            text: capability(BADGE).replace("<b>", "<i>").replace("</b>", "</i>"),
          },
        ],
        { routes: ROUTES },
      );
      expectParity(body);
      expect(units(body.opening)).toEqual(["app/badge.tsx", "app/ops.ts", "app/tools.ts"]);
      expect(units(body.warm)).toEqual(units(body.opening));

      const gain = await successor(
        sources,
        [{ operation: "replace", path: "app/card.tsx", text: capability(CARD) }],
        { routes: ROUTES },
      );
      expectParity(gain);
      expect(units(gain.warm)).toEqual([
        "app/badge.tsx",
        "app/card.tsx",
        "app/ops.ts",
        "app/tools.ts",
      ]);
      const drop = await successor(
        sources,
        [{ operation: "replace", path: "app/badge.tsx", text: BADGE }],
        { routes: ROUTES },
      );
      expectParity(drop);
      expect(units(drop.warm)).toEqual(["app/ops.ts", "app/tools.ts"]);
    },
  );

  it(
    "a helper body edit re-prepares the callers of the entries reaching it, not its importers",
    { timeout: 120_000 },
    async () => {
      const run = await successor(
        PROJECT,
        [
          {
            operation: "replace",
            path: "app/tools.ts",
            text: TOOLS.replace("return 1;", "return 3;"),
          },
        ],
        { routes: ROUTES },
      );
      // The ESM affected set: every transitive importer, through the interpreted ones to `main`.
      expect(ownersOf(run.workItems)).toEqual([
        "app/main.tsx",
        "app/ops.ts",
        "app/tools.ts",
        "app/view.tsx",
      ]);
      expectParity(run);
      const warm = ok(run.warm);
      expect(report(warm, "server").prepared).toEqual(["app/tools.ts"]);
      expect(report(warm, "client").prepared).toEqual(["app/tools.ts", "app/view.tsx"]);
      expect(reasonOf(warm, "client", "app/view.tsx")).toBe("identity");
      expect(report(warm, "server").ownershipWalked).toBe(false);
      const entry = (result: Ok) =>
        result.client!.prepared.units.get("app/view.tsx")!.unit.crossHost[0]!.entryId;
      expect(entry(warm)).not.toBe(entry(run.opening));
      expect(warm.server!.prepared.units.get("app/ops.ts")).toBe(
        run.opening.server!.prepared.units.get("app/ops.ts"),
      );
    },
  );

  it("a call-ABI change invalidates the callers", { timeout: 120_000 }, async () => {
    const run = await successor(
      PROJECT,
      [
        {
          operation: "replace",
          path: "app/tools.ts",
          text: TOOLS.replace("export function helper() { return 1; }", "export const helper = 1;"),
        },
      ],
      { routes: ROUTES },
    );
    expectParity(run);
    const warm = ok(run.warm);
    expect(report(warm, "server").prepared).toEqual(["app/ops.ts", "app/tools.ts"]);
    expect(reasonOf(warm, "server", "app/ops.ts")).toBe("summary");
  });

  it(
    "an import routed through a re-export to another module re-prepares the importer",
    { timeout: 120_000 },
    async () => {
      const sources = {
        ...PROJECT,
        "app/barrel.ts": '"use interpreter";\nexport { helper } from "./tools";\n',
        "app/ops.ts": OPS.replace('from "./tools"', 'from "./barrel"'),
        "app/tools.ts": TOOLS.replace("export function helper() { return 1; }\n", ""),
      };
      const run = await successor(
        {
          ...sources,
          "app/tools.ts": TOOLS,
          "app/tools2.ts": '"use interpreter";\nexport function helper2() { return 4; }\n',
        },
        [
          {
            operation: "replace",
            path: "app/tools.ts",
            text: TOOLS.replace("export function helper() { return 1; }\n", ""),
          },
          {
            operation: "replace",
            path: "app/tools2.ts",
            text: '"use interpreter";\nexport function helper() { return 4; }\n',
          },
          {
            operation: "replace",
            path: "app/barrel.ts",
            text: '"use interpreter";\nexport { helper } from "./tools2";\n',
          },
        ],
        { routes: ROUTES },
      );
      expectParity(run);
      const warm = ok(run.warm);
      expect(report(warm, "server").prepared).toContain("app/ops.ts");
      expect(reasonOf(warm, "server", "app/ops.ts")).not.toBe("own");
      expect(warm.server!.prepared.units.get("app/ops.ts")!.unit.bindings).toContainEqual({
        kind: "internal-cell",
        local: "helper",
        to: { modulePath: "app/tools2.ts", localName: "helper" },
      });
    },
  );

  it(
    "a client body that newly calls a server root gains its cross-host row",
    { timeout: 120_000 },
    async () => {
      const run = await successor(
        PROJECT,
        [
          {
            operation: "replace",
            path: "app/card.tsx",
            text: CARD.replace(
              'import { Badge } from "./badge";',
              'import { Badge } from "./badge";\nimport { load } from "./ops";',
            ).replace("<div>", "<div onClick={() => load()}>"),
          },
        ],
        { routes: ROUTES },
      );
      expectParity(run);
      const warm = ok(run.warm);
      expect(report(warm, "client").prepared).toEqual(["app/card.tsx"]);
      expect(
        warm.client!.prepared.units.get("app/card.tsx")!.unit.crossHost.map((row) => row.localName),
      ).toEqual(["load"]);
    },
  );

  it(
    "reachability that newly pulls in a browser-only import refuses with a code",
    { timeout: 120_000 },
    async () => {
      const tools =
        TOOLS.replace(
          '"use interpreter";\n',
          '"use interpreter";\nimport { Widget } from "./widget";\n',
        ) + "export function render() { return Widget; }\n";
      const sources = {
        ...PROJECT,
        "app/tools.ts": tools,
        "app/widget.tsx": "export function Widget() { return <p>w</p>; }\n",
      };
      const run = await successor(
        sources,
        [
          {
            operation: "replace",
            path: "app/ops.ts",
            text: OPS.replace("import { helper }", "import { helper, render }").replace(
              "return helper();",
              "return render() ? helper() : 0;",
            ),
          },
        ],
        { routes: ROUTES },
      );
      expectParity(run);
      expect(run.warm.ok).toBe(false);
      const diagnostics = (run.warm as { diagnostics: readonly NfDiagnostic[] }).diagnostics;
      expect(diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-external-binding",
          modulePath: "app/tools.ts",
          localName: "Widget",
          repair: expect.objectContaining({
            params: expect.objectContaining({ kind: "component", projection: "server" }),
          }),
        }),
      ]);
    },
  );

  it(
    "moves and deletes leave the roster; only readers are prepared",
    { timeout: 120_000 },
    async () => {
      const moved = await successor(
        PROJECT,
        [
          { operation: "remove", path: "app/badge.tsx" },
          { operation: "create", path: "app/label.tsx", text: BADGE },
          { operation: "replace", path: "app/card.tsx", text: CARD.replace("./badge", "./label") },
        ],
        { routes: ROUTES },
      );
      expectParity(moved);
      const warm = ok(moved.warm);
      expect(report(warm, "client").prepared).toEqual(["app/card.tsx", "app/label.tsx"]);
      // The added module has no predecessor position; it is prepared before its importer, once each.
      expect(moved.counts.get("service.interpreted.units-prepared.client")).toBe(2);
      expect(moved.counts.get("service.interpreted.summary-rechecks")).toBe(0);
      expect(report(warm, "client").changed).toEqual([
        "app/badge.tsx",
        "app/card.tsx",
        "app/label.tsx",
      ]);
      expect(warm.client!.prepared.record.units.map((row) => row.path)).not.toContain(
        "app/badge.tsx",
      );

      const extra = '"use interpreter";\nexport const unused = 1;\n';
      const deleted = await successor(
        { ...PROJECT, "app/extra.ts": extra },
        [{ operation: "remove", path: "app/extra.ts" }],
        { routes: ROUTES },
      );
      expectParity(deleted);
      expect(report(ok(deleted.warm), "client").prepared).toEqual([]);
      expect(report(ok(deleted.warm), "client").changed).toEqual(["app/extra.ts"]);
    },
  );

  it(
    "an import() target's export add and rename equal cold; an export add keeps the importer's unit",
    { timeout: 120_000 },
    async () => {
      const melty = '"use interpreter";\nexport function createMelty() { return 1; }\n';
      const system =
        '"use interpreter";\nexport function load() { return import("./melty").then((m) => m.createMelty()); }\n';
      const sources = { ...PROJECT, "app/melty.ts": melty, "app/system.ts": system };
      const added = await successor(
        sources,
        [
          {
            operation: "replace",
            path: "app/melty.ts",
            text: `${melty}export function other() { return 2; }\n`,
          },
        ],
        { routes: ROUTES },
      );
      expectParity(added);
      // The importer's unit records the target path, not its exports: a summary recheck (as for a
      // static importer) prepares it again to the same unit.
      const unitOf = (result: Ok) => result.client!.prepared.units.get("app/system.ts")!;
      expect(unitOf(ok(added.warm)).id).toBe(unitOf(added.opening).id);
      expect(unitOf(ok(added.warm)).unit.dynamicImports).toEqual([
        { specifier: "./melty", modulePath: "app/melty.ts" },
      ]);

      // The target leaves the partition (no directive: the default ESM executor); the importer is
      // unchanged, and its input key holds its `import()` rows, so it refuses warm as cold.
      const left = await successor(
        sources,
        [
          {
            operation: "replace",
            path: "app/melty.ts",
            text: melty.replace('"use interpreter";\n', ""),
          },
        ],
        { routes: ROUTES },
      );
      expectParity(left);
      expect(left.warm.ok).toBe(false);

      const renamed = await successor(
        sources,
        [
          { operation: "remove", path: "app/melty.ts" },
          { operation: "create", path: "app/lib.ts", text: melty },
          { operation: "replace", path: "app/system.ts", text: system.replace("./melty", "./lib") },
        ],
        { routes: ROUTES },
      );
      expectParity(renamed);
      expect(unitOf(ok(renamed.warm)).unit.dynamicImports).toEqual([
        { specifier: "./lib", modulePath: "app/lib.ts" },
      ]);
    },
  );

  it(
    "a profile change rechecks importers and grants follow strict bindings and their targets",
    { timeout: 120_000 },
    async () => {
      const db =
        '"use interpreter";\nimport { helper } from "./tools";\nexport function rows() { return helper(); }\n';
      const ops = OPS.replace(
        'import { helper } from "./tools";',
        'import { helper } from "./tools";\nimport { rows } from "./db";',
      ).replace("return helper();", "return helper() + rows();");
      const sources = { ...PROJECT, "app/db.ts": db, "app/ops.ts": ops };
      const strict = db.replace('"use interpreter";', '"use interpreter";\n"use strict-profile";');
      const profile = await successor(
        sources,
        [{ operation: "replace", path: "app/db.ts", text: strict }],
        { routes: ROUTES },
      );
      expectParity(profile);
      const warm = ok(profile.warm);
      expect(report(warm, "server").prepared).toEqual(["app/db.ts", "app/ops.ts"]);
      expect(reasonOf(warm, "server", "app/ops.ts")).toBe("summary");
      expect(
        warm.server!.prepared.record.callGrants.map((grant) => [
          grant.from.modulePath,
          grant.to.modulePath,
        ]),
      ).toEqual([["app/db.ts", "app/tools.ts"]]);

      // A target body edit changes the grant's node id; the strict unit is not prepared again.
      const grant = await successor(
        { ...sources, "app/db.ts": strict },
        [
          {
            operation: "replace",
            path: "app/tools.ts",
            text: TOOLS.replace("return 1;", "return 5;"),
          },
        ],
        { routes: ROUTES },
      );
      expectParity(grant);
      const grantWarm = ok(grant.warm);
      expect(report(grantWarm, "server").prepared).toEqual(["app/tools.ts"]);
      expect(grantWarm.server!.prepared.record.callGrants[0]!.targetNodeId).not.toBe(
        grant.opening.server!.prepared.record.callGrants[0]!.targetNodeId,
      );
    },
  );

  it("strict and profile refusals come before acceptance", { timeout: 120_000 }, async () => {
    const run = await successor(
      PROJECT,
      [
        {
          operation: "replace",
          path: "app/tools.ts",
          text: TOOLS.replace('"use interpreter";', '"use interpreter";\n"use strict-profile";'),
        },
      ],
      { routes: ROUTES },
    );
    expectParity(run);
    expect(run.warm.ok).toBe(false);
    expect((run.warm as { diagnostics: readonly NfDiagnostic[] }).diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-projection",
        modulePath: "app/tools.ts",
        repair: expect.objectContaining({
          params: expect.objectContaining({ projection: "client", profile: "strict" }),
        }),
      }),
    ]);
  });

  it("a library change rewrites host-binding rows, not units", { timeout: 120_000 }, async () => {
    const view = VIEW.replace(
      '"use interpreter";\n',
      '"use interpreter";\nimport { createSignal } from "solid-js";\n',
    )
      .replace(
        "export function View() {",
        "export function View() { const [count] = createSignal(0);",
      )
      .replace(">go<", ">{count()}<");
    const run = await successor(
      { ...PROJECT, "app/view.tsx": view },
      [
        {
          operation: "replace",
          path: "app/badge.tsx",
          text: BADGE.replace("<b>", "<i>").replace("</b>", "</i>"),
        },
      ],
      { routes: ROUTES },
      { routes: ROUTES, library: "v2" },
    );
    expectParity(run);
    const warm = ok(run.warm);
    expect(report(warm, "client").prepared).toEqual(["app/badge.tsx"]);
    expect(warm.client!.prepared.record.hostBindings.map((row) => row.installedLibraryId)).toEqual([
      libraryId("v2", "solid-js"),
    ]);
    expect(warm.client!.prepared.units.get("app/view.tsx")).toBe(
      run.opening.client!.prepared.units.get("app/view.tsx"),
    );
  });

  it(
    "an ESM target's binding change rewrites its external-target row and re-prepares the importer",
    { timeout: 120_000 },
    async () => {
      const card = CARD.replace(
        'import { Badge } from "./badge";',
        'import { Badge } from "./badge";\nimport { format } from "./format";',
      ).replace('label="x"', "label={format(1)}");
      const sources = {
        ...PROJECT,
        "app/card.tsx": card,
        "app/format.ts": "export function format(value: number) { return String(value); }\n",
      };
      const run = await successor(
        sources,
        [
          {
            operation: "replace",
            path: "app/format.ts",
            text: 'export const format = (value: number) => String(value);\nexport const unit = "x";\n',
          },
        ],
        { routes: ROUTES },
      );
      expectParity(run);
      const callAbi = await successor(
        sources,
        [{ operation: "replace", path: "app/format.ts", text: "export const format = 1;\n" }],
        { routes: ROUTES },
      );
      expectParity(callAbi);
      const warm = ok(callAbi.warm);
      expect(report(warm, "client").prepared).toEqual(["app/card.tsx"]);
      expect(reasonOf(warm, "client", "app/card.tsx")).toBe("inputs");
      expect(warm.client!.prepared.record.externalTargets.map((row) => row.callAbi)).toEqual([
        "live-value/1",
      ]);

      // The target module becomes interpreted: the importer's binding becomes an internal cell.
      const member = await successor(
        sources,
        [
          {
            operation: "replace",
            path: "app/format.ts",
            text: '"use interpreter";\nexport function format(value: number) { return String(value); }\n',
          },
        ],
        { routes: ROUTES },
      );
      expectParity(member);
      expect(report(ok(member.warm), "client").prepared).toEqual(["app/card.tsx", "app/format.ts"]);
      expect(
        ok(member.warm).client!.prepared.units.get("app/card.tsx")!.unit.bindings,
      ).toContainEqual({
        kind: "internal-cell",
        local: "format",
        to: { modulePath: "app/format.ts", localName: "format" },
      });

      // The target's binding kind changes. (The normalizer refuses a capitalized function that is not a
      // component and a renamed export, so a kind change always comes with a call-ABI or name change
      // today; the input key covers every field of the external-target row regardless.)
      const tagged = {
        ...PROJECT,
        "app/ui.tsx": "export const Tag = 1;\n",
        "app/card.tsx": CARD.replace(
          'import { Badge } from "./badge";',
          'import { Badge } from "./badge";\nimport { Tag } from "./ui";',
        ).replace("<div>", "<div onClick={() => String(Tag)}>"),
      };
      const kind = await successor(
        tagged,
        [
          {
            operation: "replace",
            path: "app/ui.tsx",
            text: "export function Tag() { return <b>x</b>; }\n",
          },
        ],
        { routes: ROUTES },
      );
      const tagRow = (result: Ok) =>
        result.client!.prepared.record.externalTargets.find((row) => row.exportName === "Tag")!;
      expect([tagRow(kind.opening).bindingKind, tagRow(ok(kind.warm)).bindingKind]).toEqual([
        "value",
        "component",
      ]);
      expectParity(kind);
      expect(text(ok(kind.warm).client!.prepared.recordBytes)).toBe(
        text(ok(kind.cold).client!.prepared.recordBytes),
      );
      expect(report(ok(kind.warm), "client").prepared).toEqual(["app/card.tsx"]);
      expect(reasonOf(kind.warm, "client", "app/card.tsx")).toBe("inputs");
    },
  );

  it(
    "a target leaving or joining the record re-prepares an importer that holds only an initialization edge",
    { timeout: 120_000 },
    async () => {
      // `view` keeps `helper` client-owned; `ops` has no client-owned code, so its client unit
      // holds the edge to `tools` and none of its rows read the target.
      const interpreted = contextFor({ client: "interpreter", server: "interpreter" });
      const tools = "export function helper() { return 1; }\n";
      const sources = {
        "app/main.tsx":
          'import { View } from "./view";\nexport function App() { return <main><View /></main>; }\n',
        "app/view.tsx":
          'import { helper } from "./tools";\nimport { load } from "./ops";\n' +
          "export function View() { return <button onClick={() => load()}>{helper()}</button>; }\n",
        "app/ops.ts":
          '"use server";\nimport { helper } from "./tools";\n' +
          "export async function load() { return helper(); }\n",
      };
      const edgeOf = (result: Ok, path: string) =>
        result.client!.prepared.units.get(path)!.unit.initDependencies;
      const leaving = await successor(
        { ...sources, "app/tools.ts": tools },
        [{ operation: "replace", path: "app/tools.ts", text: `"use esm";\n${tools}` }],
        {},
        {},
        interpreted,
      );
      expect(edgeOf(leaving.opening, "app/ops.ts")).toEqual(["app/tools.ts"]);
      expectParity(leaving);
      expect(edgeOf(ok(leaving.warm), "app/ops.ts")).toEqual([]);
      const joining = await successor(
        { ...sources, "app/tools.ts": `"use esm";\n${tools}` },
        [{ operation: "replace", path: "app/tools.ts", text: tools }],
        {},
        {},
        interpreted,
      );
      expectParity(joining);
      expect(edgeOf(ok(joining.warm), "app/ops.ts")).toEqual(["app/tools.ts"]);
    },
  );

  it(
    "an edit to only the ESM module declaring an interpreted-sourced query re-prepares the source unit",
    { timeout: 120_000 },
    async () => {
      // The publisher's query rows live in the source entry's unit and name the declaring module's
      // declaration: stand in for them with a row hashing that module's NF.
      const serverRows =
        (facts: ColdFactSnapshot): InterpretedServerRowsOf =>
        (modulePath, partition) => {
          const entries = partition.entries.filter((entry) => entry.modulePath === modulePath);
          const data = facts.derived.files.find((file) => file.path === "app/data.ts")!;
          return {
            entries: entries.map((entry) => ({
              entryId: entry.routeId,
              exportName: entry.exportName,
            })),
            routes: [],
            queries:
              modulePath !== "app/ops.ts"
                ? []
                : [
                    {
                      modulePath: "app/data.ts",
                      exportName: "tasks",
                      routerKey: "tasks",
                      queryId: "query:tasks",
                      queryVersion: id("b3:", data.module.nf.id),
                      declarationId: data.module.nf.id,
                      sourceServerReferenceId: "ref:load",
                      source: {
                        callableId: "app/ops.ts#load",
                        declarationId: "decl:load",
                        modulePath: "app/ops.ts",
                        exportName: "load",
                      },
                    },
                  ],
          };
        };
      const sources = {
        ...PROJECT,
        "app/data.ts": 'import { load } from "./ops";\nexport const tasks = load;\n',
      };
      const run = await successor(
        sources,
        [
          {
            operation: "replace",
            path: "app/data.ts",
            text: 'import { load } from "./ops";\nexport const tasks = load;\nexport const more = 1;\n',
          },
        ],
        { routes: ROUTES, serverRows },
      );
      expect(ownersOf(run.workItems)).not.toContain("app/ops.ts");
      expectParity(run);
      const warm = ok(run.warm);
      expect(report(warm, "server").prepared).toEqual(["app/ops.ts"]);
      expect(reasonOf(warm, "server", "app/ops.ts")).toBe("inputs");
    },
  );

  it("server effects compose from changed units only", { timeout: 120_000 }, async () => {
    const run = await successor(
      PROJECT,
      [
        {
          operation: "replace",
          path: "app/tools.ts",
          text: TOOLS.replace("return 1;", "return 3;"),
        },
      ],
      { routes: ROUTES, effects: "unit" },
    );
    expectParity(run);
    const warm = ok(run.warm);
    expect(warm.server!.effects).not.toBeNull();
    expect(report(warm, "server").prepared).toEqual(["app/tools.ts"]);
    const effectsOf = (basis: InterpretedSuccessorBasisV1, path: string) =>
      basis.server!.unitEffects!.get(path);
    expect(effectsOf(warm.basis, "app/ops.ts")).toBe(effectsOf(run.opening.basis, "app/ops.ts"));
    const keys = (result: Ok) =>
      [...result.basis.server!.unitEffects!].map(([path, unit]) => [
        path,
        unit.ok ? linkedUnitEffectsKeyV1(unit.value) : null,
      ]);
    expect(keys(warm)).toEqual(keys(ok(run.cold)));
  });

  it(
    "the semantic-invalidation basis port drives the same successor as the snapshot port",
    { timeout: 120_000 },
    async () => {
      const edit: Change = {
        operation: "replace",
        path: "app/tools.ts",
        text: TOOLS.replace("return 1;", "return 3;"),
      };
      const run = await successor(PROJECT, [edit], { routes: ROUTES });
      const authority = (basisId: string) => ({
        basisId,
        derivationContextId: CONTEXT.id,
        importResolution: CONTEXT.importResolution.authorityId,
      });
      const portOf = (
        basis: ReturnType<typeof bindSemanticInvalidationBasisV1>,
        facts: ColdFactSnapshot,
      ) =>
        interpretedFactsPortOfBasisV1(basis, {
          configurationKey: interpretedFactsPortOfSnapshotV1(facts).configurationKey,
          selection: (path, module) =>
            applicationInterpretedSelectionV1(module, path, facts.admissionConfiguration),
        });
      const before = bindSemanticInvalidationBasisV1({
        authority: authority("basis-0"),
        files: run.before.derived.files.map(normalizedSourceFileForDerivedV1),
      });
      const opening = ok(
        interpretedSuccessorV1({
          facts: portOf(before, run.before),
          predecessor: { kind: "opening" },
          ...producersOf(run.before, { routes: ROUTES }),
        }),
      );
      expect(shape(opening)).toEqual(shape(run.opening));
      const fileAt = (path: string) =>
        normalizedSourceFileForDerivedV1(
          run.facts.derived.files.find((file) => file.path === path)!,
        );
      const next = await semanticInvalidationSuccessorV1(before, {
        authority: authority("basis-1"),
        changed: new Map([[edit.path, fileAt(edit.path)]]),
        renormalize: async (paths) => new Map(paths.map((path) => [path, fileAt(path)] as const)),
      });
      expect(ownersOf(next.affected)).toEqual(ownersOf(run.workItems));
      const warm = interpretedSuccessorV1({
        facts: portOf(next.basis, run.facts),
        predecessor: { kind: "successor", basis: opening.basis, workItems: next.affected },
        ...producersOf(run.facts, { routes: ROUTES }),
      });
      expect(shape(ok(warm))).toEqual(shape(ok(run.warm)));
      expect(report(warm, "client").prepared).toEqual(report(run.warm, "client").prepared);
    },
  );

  it("names its cold reasons and a broad warm closure", { timeout: 180_000 }, async () => {
    const small = {
      "app/main.tsx":
        'import { Card } from "./card";\nexport function App() { return <main><Card /></main>; }\n',
      "app/card.tsx": CARD,
      "app/badge.tsx": BADGE,
    };
    const broad = await successor(small, [
      {
        operation: "replace",
        path: "app/badge.tsx",
        text: BADGE.replace("<b>", "<i>").replace("</b>", "</i>"),
      },
      {
        operation: "replace",
        path: "app/card.tsx",
        text: CARD.replace("<div>", "<section>").replace("</div>", "</section>"),
      },
    ]);
    expectParity(broad);
    expect(report(ok(broad.warm), "client").mode).toEqual({
      kind: "warm",
      closure: "whole-program",
    });
    expect(report(ok(broad.warm), "server").mode).toEqual({ kind: "none" });

    // No retained basis for the predecessor (the first edit after a restart).
    const missing = interpretedSuccessorV1({
      facts: interpretedFactsPortOfSnapshotV1(broad.facts),
      predecessor: { kind: "successor", basis: undefined, workItems: broad.workItems },
      ...producersOf(broad.facts),
    });
    expect(report(missing, "client").mode).toEqual({
      kind: "cold",
      reason: "retained-basis-missing",
    });
    expect(shape(ok(missing))).toEqual(shape(ok(broad.cold)));

    // Execution configuration and ABI: the producer's profile differs from the basis's record.
    const fuel = {
      ...BOUNDED_SERVER_NF_PROFILE,
      activationResources: {
        ...BOUNDED_SERVER_NF_PROFILE.activationResources,
        fuel: BOUNDED_SERVER_NF_PROFILE.activationResources.fuel + 1,
      },
    };
    const configuration = await successor(
      PROJECT,
      [
        {
          operation: "replace",
          path: "app/badge.tsx",
          text: BADGE.replace("<b>", "<i>").replace("</b>", "</i>"),
        },
      ],
      { routes: ROUTES },
      { routes: ROUTES, linkedProfile: fuel },
    );
    expectParity(configuration);
    expect(report(configuration.warm, "server").mode).toEqual({
      kind: "cold",
      reason: "execution-configuration",
    });
    expect(report(configuration.warm, "client").mode).toEqual({ kind: "warm", closure: "local" });
    const abi = await successor(
      PROJECT,
      [
        {
          operation: "replace",
          path: "app/badge.tsx",
          text: BADGE.replace("<b>", "<i>").replace("</b>", "</i>"),
        },
      ],
      { routes: ROUTES },
      {
        routes: ROUTES,
        linkedProfile: {
          ...BOUNDED_SERVER_NF_PROFILE,
          interpreterAbi: "interpreter/2",
        },
      },
    );
    expectParity(abi);
    expect(report(abi.warm, "server").mode).toEqual({ kind: "cold", reason: "abi-change" });

    // A predecessor without an NF record.
    const first = await successor(
      { "app/main.tsx": "export function App() { return <main />; }\n" },
      [
        {
          operation: "create",
          path: "app/card.tsx",
          text: '"use interpreter";\nexport function Card() { return <div />; }\n',
        },
      ],
    );
    expectParity(first);
    expect(report(first.opening, "client").mode).toEqual({ kind: "none" });
    expect(report(first.warm, "client").mode).toEqual({
      kind: "cold",
      reason: "no-predecessor-record",
    });
  });

  it(
    "a module that loses its last route drops its server entries",
    { timeout: 120_000 },
    async () => {
      const run = await successor(
        PROJECT,
        [
          {
            operation: "replace",
            path: "app/badge.tsx",
            text: BADGE.replace("<b>", "<i>").replace("</b>", "</i>"),
          },
        ],
        { routes: ROUTES },
        { routes: [] },
      );
      expect(ownersOf(run.workItems)).not.toContain("app/ops.ts");
      expectParity(run);
      const warm = ok(run.warm);
      expect(run.opening.server!.prepared.record.entries.map((row) => row.entryId)).toEqual([
        "app/ops.ts#load",
      ]);
      expect(warm.server!.prepared.record.entries).toEqual([]);
      expect(warm.server!.prepared.units.get("app/ops.ts")!.unit.server?.entries ?? []).toEqual([]);
      expect(reasonOf(warm, "server", "app/ops.ts")).toBe("inputs");
      // No longer volatile: the next successor leaves it alone.
      expect(warm.basis.server!.volatile.size).toBe(0);
    },
  );

  it(
    "a producer shape change is the execution-configuration cold reason",
    { timeout: 120_000 },
    async () => {
      const effects = await successor(
        PROJECT,
        [
          {
            operation: "replace",
            path: "app/badge.tsx",
            text: BADGE.replace("<b>", "<i>").replace("</b>", "</i>"),
          },
        ],
        { routes: ROUTES },
        { routes: ROUTES, effects: "unit" },
      );
      expectParity(effects);
      expect(report(effects.warm, "server").mode).toEqual({
        kind: "cold",
        reason: "execution-configuration",
      });
      expect(report(effects.warm, "client").mode).toEqual({ kind: "warm", closure: "local" });
      expect(ok(effects.warm).server!.effects).not.toBeNull();

      const transport = await successor(
        PROJECT,
        [
          {
            operation: "replace",
            path: "app/badge.tsx",
            text: BADGE.replace("<b>", "<i>").replace("</b>", "</i>"),
          },
        ],
        { routes: ROUTES },
        { routes: ROUTES, transport: "1" },
      );
      expectParity(transport);
      expect(report(transport.warm, "client").mode).toEqual({
        kind: "cold",
        reason: "execution-configuration",
      });
      expect(report(transport.warm, "server").mode).toEqual({ kind: "warm", closure: "local" });
    },
  );

  it(
    "a changed operation identity re-prepares exactly the units naming it",
    { timeout: 120_000 },
    async () => {
      const same = await successor(
        PROJECT,
        [
          {
            operation: "replace",
            path: "app/badge.tsx",
            text: BADGE.replace("<b>", "<i>").replace("</b>", "</i>"),
          },
        ],
        { routes: ROUTES, transport: "1" },
      );
      expectParity(same);
      const view = ok(same.warm).client!.prepared.units.get("app/view.tsx")!.unit;
      expect(view.crossHost.map((row) => row.call)).toEqual([
        { kind: "operation", serverReferenceId: "sr-load-1" },
      ]);
      expect(report(ok(same.warm), "client").prepared).toEqual(["app/badge.tsx"]);
      expect(same.counts.get("service.interpreted.identity-callers")).toBe(0);

      const changed = await successor(
        PROJECT,
        [
          {
            operation: "replace",
            path: "app/badge.tsx",
            text: BADGE.replace("<b>", "<i>").replace("</b>", "</i>"),
          },
        ],
        { routes: ROUTES, transport: "1" },
        { routes: ROUTES, transport: "2" },
      );
      expectParity(changed);
      const warm = ok(changed.warm);
      const callers = [
        ...ok(changed.opening).basis.client!.identities.callers.get("operation:sr-load-1")!,
      ].sort();
      expect(callers).toContain("app/view.tsx");
      expect(report(warm, "client").prepared).toEqual(["app/badge.tsx", ...callers].sort());
      for (const path of callers) expect(reasonOf(warm, "client", path)).toBe("identity");
      expect(changed.counts.get("service.interpreted.identity-callers")).toBe(callers.length);
      expect(
        warm.client!.prepared.units.get("app/view.tsx")!.unit.crossHost.map((row) => row.call),
      ).toEqual([{ kind: "operation", serverReferenceId: "sr-load-2" }]);
      expect(report(warm, "server").prepared).toEqual([]);
    },
  );

  it(
    "an ESM signature change re-prepares the interpreted importer through its effects key",
    { timeout: 120_000 },
    async () => {
      const audit = "export function audit() { return 1; }\n";
      const sources = {
        ...PROJECT,
        "app/audit.ts": audit,
        "app/ops.ts": OPS.replace(
          'import { helper } from "./tools";',
          'import { helper } from "./tools";\nimport { audit } from "./audit";',
        ).replace("return helper();", "return helper() + audit();"),
      };
      const run = await successor(
        sources,
        [
          {
            operation: "replace",
            path: "app/audit.ts",
            text: audit.replace("return 1;", "return 2;"),
          },
        ],
        { routes: ROUTES, effects: "esm" },
      );
      expectParity(run);
      const warm = ok(run.warm);
      // The importer's own key changed; its summary (effects) changed, but its one reader, the
      // client view, has no server unit.
      expect(report(warm, "server").prepared).toEqual(["app/ops.ts"]);
      expect(reasonOf(warm, "server", "app/ops.ts")).toBe("inputs");
      const loadEffects = (result: Ok) =>
        JSON.stringify(result.server!.prepared.units.get("app/ops.ts")!.unit.summary.effects);
      expect(loadEffects(warm)).not.toBe(loadEffects(run.opening));
      const keys = (result: Ok) =>
        [...result.basis.server!.unitEffects!].map(([path, unit]) => [
          path,
          unit.ok ? linkedUnitEffectsKeyV1(unit.value) : null,
        ]);
      expect(keys(warm)).toEqual(keys(ok(run.cold)));
    },
  );

  it(
    "a value-import cycle created by an edit refuses or prepares exactly as cold",
    { timeout: 120_000 },
    async () => {
      const one =
        '"use interpreter";\nimport { two } from "./two";\nexport function one() { return two(); }\n';
      const two = '"use interpreter";\nexport function two() { return 2; }\n';
      const sources = { ...PROJECT, "app/one.ts": one, "app/two.ts": two };
      const call = await successor(
        sources,
        [
          {
            operation: "replace",
            path: "app/two.ts",
            text: '"use interpreter";\nimport { one } from "./one";\nexport function two() { return 2; }\nexport function again() { return one(); }\n',
          },
        ],
        { routes: ROUTES },
      );
      expectParity(call);
      const init = await successor(
        sources,
        [
          {
            operation: "replace",
            path: "app/two.ts",
            text: '"use interpreter";\nimport { one } from "./one";\nexport const first = one;\nexport function two() { return 2; }\n',
          },
        ],
        { routes: ROUTES },
      );
      expectParity(init);
    },
  );

  it(
    "negative resolution: an unresolved import refuses and retains no basis; the module created for it prepares as cold",
    { timeout: 120_000 },
    async () => {
      // The preparer accepts an unresolved project import; the successor refuses it (KST_ADMISSION_ARTIFACT_MISMATCH, used or
      // not), so no predecessor basis holds a negative resolution. Creating the module it names
      // resolves it without editing the importer.
      const card = CARD.replace(
        'import { Badge } from "./badge";',
        'import { Badge } from "./badge";\nimport { Pill } from "./pill";',
      ).replace("<div>", "<div onClick={() => String(Pill)}>");
      const project = await accepted({ ...PROJECT, "app/card.tsx": card });
      const opening = prepareApplicationInterpretedSuccessorV1({
        facts: project.before,
        predecessor: { kind: "opening" },
        ...producersOf(project.before, { routes: ROUTES }),
      });
      expect(opening.ok).toBe(false);
      expect(
        opening.ok ? [] : opening.diagnostics.map((row) => [row.code, row.modulePath]),
      ).toEqual([["KST_ADMISSION_ARTIFACT_MISMATCH", "app/card.tsx"]]);
      const next = await project.change([
        {
          operation: "create",
          path: "app/pill.tsx",
          text: '"use interpreter";\nexport function Pill() { return <i>p</i>; }\n',
        },
      ]);
      expect(ownersOf(next.workItems)).toContain("app/card.tsx");
      const warm = prepareApplicationInterpretedSuccessorV1({
        facts: next.facts,
        predecessor: { kind: "successor", beforeFacts: project.before, workItems: next.workItems },
        ...producersOf(next.facts, { routes: ROUTES }),
      });
      expectParity({ warm, cold: cold(next.facts, { routes: ROUTES }) });
      expect(report(warm, "client").mode).toEqual({
        kind: "cold",
        reason: "retained-basis-missing",
      });
      expect(ok(warm).client!.prepared.units.get("app/card.tsx")!.unit.bindings).toContainEqual({
        kind: "internal-cell",
        local: "Pill",
        to: { modulePath: "app/pill.tsx", localName: "Pill" },
      });
    },
  );

  it("a type-only import edit equals cold", { timeout: 120_000 }, async () => {
    const types = "export type Label = { readonly text: string };\n";
    const card = CARD.replace(
      'import { Badge } from "./badge";',
      'import { Badge } from "./badge";\nimport type { Label } from "./types";',
    ).replace("export function Card()", "export function Card(props: { label?: Label })");
    const sources = { ...PROJECT, "app/types.ts": types, "app/card.tsx": card };
    const target = await successor(
      sources,
      [
        {
          operation: "replace",
          path: "app/types.ts",
          text: "export type Label = { readonly text: string; readonly size: number };\n",
        },
      ],
      { routes: ROUTES },
    );
    expectParity(target);
    expect(report(ok(target.warm), "client").prepared).not.toContain("app/badge.tsx");
    const own = await successor(
      sources,
      [
        {
          operation: "replace",
          path: "app/card.tsx",
          text: card
            .replace("import type { Label }", "import type { Label as Text }")
            .replace("label?: Label", "label?: Text"),
        },
      ],
      { routes: ROUTES },
    );
    expectParity(own);
    expect(report(ok(own.warm), "client").prepared).toEqual(["app/card.tsx"]);
  });

  it(
    "a changed configuration key is the execution-configuration cold reason",
    { timeout: 120_000 },
    async () => {
      const run = await successor(
        PROJECT,
        [
          {
            operation: "replace",
            path: "app/badge.tsx",
            text: BADGE.replace("<b>", "<i>").replace("</b>", "</i>"),
          },
        ],
        { routes: ROUTES },
      );
      const port = { ...interpretedFactsPortOfSnapshotV1(run.facts), configurationKey: "other" };
      const changed = interpretedSuccessorV1({
        facts: port,
        predecessor: { kind: "successor", basis: run.opening.basis, workItems: run.workItems },
        ...producersOf(run.facts, { routes: ROUTES }),
      });
      for (const projection of ["client", "server"] as const)
        expect(report(changed, projection).mode).toEqual({
          kind: "cold",
          reason: "execution-configuration",
        });
      expect(shape(ok(changed))).toEqual(shape(ok(run.cold)));
    },
  );

  it(
    "a dynamic tables key refreshes host-binding rows of unchanged units",
    { timeout: 120_000 },
    async () => {
      const tools = TOOLS.replace(
        '"use interpreter";\n',
        '"use interpreter";\nimport { createSignal } from "solid-js";\n',
      ).replace("return 1;", "return createSignal(1)[0]();");
      const sources = { ...PROJECT, "app/tools.ts": tools };
      const before = { library: "v1", calls: { count: 0 } };
      const after = { library: "v2", calls: { count: 0 } };
      const run = await successor(
        sources,
        [
          {
            operation: "replace",
            path: "app/badge.tsx",
            text: BADGE.replace("<b>", "<i>").replace("</b>", "</i>"),
          },
        ],
        { routes: ROUTES, tables: before },
        { routes: ROUTES, tables: after },
      );
      expectParity(run);
      // Once per preparation: the warm successor and the cold one.
      expect(after.calls.count).toBe(2);
      const warm = ok(run.warm);
      expect(report(warm, "server").prepared).toEqual([]);
      expect(
        run.opening.server!.prepared.record.hostBindings.map((row) => row.installedLibraryId),
      ).toEqual([libraryId("v1", "solid-js")]);
      expect(
        warm.server!.prepared.record.hostBindings.map((row) => row.installedLibraryId),
      ).toEqual([libraryId("v2", "solid-js")]);
      expect(warm.basis.server!.tablesKey).toBe("bridges:v2");
    },
  );

  it(
    "application inline server occurrences prepare identically cold and warm",
    { timeout: 120_000 },
    async () => {
      const inline = `"use interpreter";
export function View() {
  const first = async () => { "use server"; return 1; };
  const second = async () => { "use server"; return 1; };
  return <button onClick={() => first().then(second)}>Run</button>;
}`;
      const sources = { ...PROJECT, "app/view.tsx": inline };
      for (const text of [
        inline.replace(">Run<", ">Changed<"),
        inline.replace("return 1;", "return 2;"),
      ]) {
        const run = await successor(
          sources,
          [{ operation: "replace", path: "app/view.tsx", text }],
          { routes: ROUTES },
        );
        expectParity(run);
        const opening = run.opening.client!.prepared.units.get("app/view.tsx")!.unit;
        const warm = ok(run.warm);
        const next = warm.client!.prepared.units.get("app/view.tsx")!.unit;
        expect(opening.crossHost).toHaveLength(2);
        expect(new Set(opening.crossHost.map((row) => row.localName))).toHaveProperty("size", 2);
        expect(next.crossHost.map((row) => row.localName)).toEqual(
          opening.crossHost.map((row) => row.localName),
        );
        expect(
          next.crossHost.filter((row, index) => row.entryId !== opening.crossHost[index]!.entryId),
        ).toHaveLength(text.includes("return 2;") ? 1 : 0);
        expect(warm.server!.prepared.units.has("app/view.tsx")).toBe(true);
        expect(report(warm, "client").mode.kind).toBe("warm");
        expect(report(warm, "server").mode.kind).toBe("warm");
      }
    },
  );

  it(
    "a split project: a module whose server runs compiled keeps its client unit and links, and has no server unit; " +
      "a directive edit moves it into the server NF record, warm as cold",
    { timeout: 120_000 },
    async () => {
      const sources: Sources = {
        "app/main.tsx":
          'import { View } from "./view";\nexport function App() { return <main><View /></main>; }\n',
        "app/view.tsx":
          'import { load } from "./ops";\nimport { audit } from "./audit";\nimport { helper } from "./tools";\n' +
          "export function View() { return <button onClick={() => load().then(audit)}>{helper()}</button>; }\n",
        "app/ops.ts":
          'import { helper } from "./tools";\nexport async function load() { "use server"; return helper(); }\n',
        "app/tools.ts": "export function helper() { return 1; }\n",
        "app/audit.ts":
          '"use interpreter";\nexport async function audit() { "use server"; return 2; }\n',
      };
      const routes: readonly CurrentRouteOwnership[] = [
        ...ROUTES,
        {
          routeId: "app/audit.ts#audit",
          modulePath: "app/audit.ts",
          exportName: "audit",
          executor: "module",
        },
      ];
      const project = await accepted(sources, contextFor({ client: "interpreter", server: "esm" }));
      const opening = ok(
        prepareApplicationInterpretedSuccessorV1({
          facts: project.before,
          predecessor: { kind: "opening" },
          ...producersOf(project.before, { routes }),
        }),
      );
      expect(shape(opening)).toEqual(shape(ok(cold(project.before, { routes }))));
      // The walk still owns the compiled modules' server roots: the client links both entries and
      // keeps its own instance of the shared helper.
      expect(
        opening
          .client!.prepared.units.get("app/view.tsx")!
          .unit.crossHost.map((row) => [row.localName, row.serverModulePath]),
      ).toEqual([
        ["audit", "app/audit.ts"],
        ["load", "app/ops.ts"],
      ]);
      expect(
        opening.client!.prepared.units.get("app/tools.ts")!.unit.owned.map((row) => row.localName),
      ).toEqual(["helper"]);
      // Only the module the server interprets has a server unit.
      expect([...opening.server!.prepared.units.keys()]).toEqual(["app/audit.ts"]);
      expect(opening.basis.compiledServer).toEqual(
        new Set(["app/main.tsx", "app/ops.ts", "app/tools.ts", "app/view.tsx"]),
      );

      const next = await project.change([
        {
          operation: "replace",
          path: "app/ops.ts",
          text: `"use interpreter";\n${sources["app/ops.ts"]}`,
        },
      ]);
      const warm = ok(
        prepareApplicationInterpretedSuccessorV1({
          facts: next.facts,
          predecessor: {
            kind: "successor",
            beforeFacts: project.before,
            workItems: next.workItems,
          },
          ...producersOf(next.facts, { routes }),
        }),
      );
      expectParity({ warm, cold: cold(next.facts, { routes }) });
      expect(report(warm, "server").mode.kind).toBe("warm");
      expect([...warm.server!.prepared.units.keys()]).toEqual(["app/audit.ts", "app/ops.ts"]);
      // The helper stays compiled on the server: the interpreted `load` calls the ESM export.
      expect(warm.server!.prepared.units.get("app/ops.ts")!.unit.bindings).toEqual([
        expect.objectContaining({ kind: "external-export", local: "helper" }),
      ]);
      expect(warm.basis.compiledServer).toEqual(
        new Set(["app/main.tsx", "app/tools.ts", "app/view.tsx"]),
      );
    },
  );

  it(
    "a session prepares each projection once and retains the basis once both are prepared",
    { timeout: 120_000 },
    async () => {
      const project = await accepted(PROJECT);
      ok(
        prepareApplicationInterpretedSuccessorV1({
          facts: project.before,
          predecessor: { kind: "opening" },
          ...producersOf(project.before, { routes: ROUTES }),
        }),
      );
      const reached = await project.change([
        {
          operation: "replace",
          path: "app/badge.tsx",
          text: BADGE.replace("<b>", "<i>").replace("</b>", "</i>"),
        },
      ]);
      const session = applicationInterpretedSessionV1({
        facts: reached.facts,
        predecessor: {
          kind: "successor",
          beforeFacts: project.before,
          workItems: reached.workItems,
        },
      });
      expect(session.refused).toBeUndefined();
      const producers = producersOf(reached.facts, { routes: ROUTES });
      const client = session.projection(producers.client);
      expect(session.projection(producers.client)).toBe(client);
      expect(() =>
        session.projection(producersOf(reached.facts, { routes: ROUTES }).client),
      ).toThrow(InterpretedSuccessorInvariantError);
      expect(retainedInterpretedBasisV1(reached.facts)).toBeUndefined();
      session.projection(producers.server);
      expect(retainedInterpretedBasisV1(reached.facts)).toBeDefined();
      expect(retainedInterpretedReportsV1(reached.facts)!.map((row) => row.prepared)).toEqual([
        ["app/badge.tsx"],
        [],
      ]);
    },
  );

  it(
    "a client-only edit settled with the carried server basis leaves the next successor warm and " +
      "equal to one from a basis that never skipped; a cold stage has no server basis to carry",
    { timeout: 240_000 },
    async () => {
      const options: ProducerOptions = { routes: ROUTES };
      const FMT =
        '"use interpreter";\nexport function fmt(value: number) { return String(value); }\n';
      // `fmt` is a client-only helper: only `card` calls it.
      const project = await accepted({
        ...PROJECT,
        "app/fmt.ts": FMT,
        "app/card.tsx": CARD.replace(
          'import { Badge } from "./badge";',
          'import { Badge } from "./badge";\nimport { fmt } from "./fmt";',
        ).replace('label="x"', "label={fmt(1)}"),
      });
      const opening = ok(
        prepareApplicationInterpretedSuccessorV1({
          facts: project.before,
          predecessor: { kind: "opening" },
          ...producersOf(project.before, options),
        }),
      );
      const openingBasis = retainedInterpretedBasisV1(project.before)!;

      // A cold stage has no server basis to carry.
      const coldSession = applicationInterpretedSessionV1({
        facts: project.before,
        predecessor: { kind: "opening" },
      });
      expect(coldSession.stage).toMatchObject({ cold: "opening" });
      expect(coldSession.stage!.predecessor).toBeUndefined();
      expect(() => coldSession.carryServerBasis()).toThrow(
        expect.objectContaining({ invariant: "carried-server-cold" }),
      );

      // The skipped edit: a body edit of the client-only helper. Its stage shows no server change.
      const skipped = await project.change([
        {
          operation: "replace",
          path: "app/fmt.ts",
          text: FMT.replace("String(value)", "`#${value}`"),
        },
      ]);
      const session = applicationInterpretedSessionV1({
        facts: skipped.facts,
        predecessor: {
          kind: "successor",
          beforeFacts: project.before,
          workItems: skipped.workItems,
        },
      });
      const stage = session.stage!;
      expect(stage).toMatchObject({
        cold: undefined,
        serverOwnershipChanged: [],
        serverEntriesChanged: [],
      });
      expect([stage.added.size, stage.removed.size, stage.serverHostChanged.size]).toEqual([
        0, 0, 0,
      ]);
      expect([...stage.serverUnits]).toEqual(["app/ops.ts", "app/tools.ts"]);
      expect([...stage.predecessor!.serverUnits]).toEqual(["app/ops.ts", "app/tools.ts"]);
      for (const path of ["app/fmt.ts", "app/card.tsx"])
        expect(stage.predecessor!.serverReaders.has(path)).toBe(false);

      // The client prepared, the server's basis carried: the basis is retained with the
      // predecessor's server projection and the successor's stage and client.
      const producers = producersOf(skipped.facts, options);
      const client = session.projection(producers.client);
      expect(client.ok).toBe(true);
      expect(retainedInterpretedBasisV1(skipped.facts)).toBeUndefined();
      session.carryServerBasis();
      const carried = retainedInterpretedBasisV1(skipped.facts)!;
      expect(carried.server).toBe(openingBasis.server);
      expect(carried.client).toBe((client as { basis: unknown }).basis);
      expect(retainedInterpretedReportsV1(skipped.facts)!.map((row) => row.projection)).toEqual([
        "client",
      ]);
      expect(() => session.projection(producers.server)).toThrow(
        InterpretedSuccessorInvariantError,
      );
      expect(() => session.carryServerBasis()).toThrow(InterpretedSuccessorInvariantError);

      // The same successor with both projections prepared: its server record is the predecessor's.
      const unskipped = ok(
        interpretedSuccessorV1({
          facts: interpretedFactsPortOfSnapshotV1(skipped.facts),
          predecessor: { kind: "successor", basis: openingBasis, workItems: skipped.workItems },
          ...producersOf(skipped.facts, options),
        }),
      );
      expect(unskipped.server!.prepared.id).toBe(opening.server!.prepared.id);
      // The carried basis differs from it only in the server projection's basis: its stage parts
      // (graph, ownership, server units) are the successor's, not the predecessor's.
      expect({ ...carried, client: null, server: null }).toEqual({
        ...unskipped.basis,
        client: null,
        server: null,
      });
      skipped.accept();

      // Each next edit, warm from the carried basis, equals it from the unskipped basis and cold.
      const next = async (changes: readonly Change[]) => {
        const reached = await project.change(changes);
        const { value, counts } = counted(() =>
          prepareApplicationInterpretedSuccessorV1({
            facts: reached.facts,
            predecessor: {
              kind: "successor",
              beforeFacts: skipped.facts,
              workItems: reached.workItems,
            },
            ...producersOf(reached.facts, options),
          }),
        );
        const warm = ok(value);
        expect(
          Object.keys(interpretedCounts(counts)).filter((name) => name.includes(".stage.")),
        ).toEqual(["service.interpreted.stage.warm"]);
        expect(report(warm, "server").mode.kind).toBe("warm");
        const reference = ok(
          interpretedSuccessorV1({
            facts: interpretedFactsPortOfSnapshotV1(reached.facts),
            predecessor: {
              kind: "successor",
              basis: unskipped.basis,
              workItems: reached.workItems,
            },
            ...producersOf(reached.facts, options),
          }),
        );
        expect(shape(warm)).toEqual(shape(reference));
        expect(report(warm, "server")).toEqual(report(reference, "server"));
        expectParity({ warm, cold: cold(reached.facts, options) });
        return warm;
      };
      const units = (result: Ok) => [...result.server!.prepared.units.keys()];

      // (a) Another client-only edit of the same helper: the server record stays.
      const again = await next([
        {
          operation: "replace",
          path: "app/fmt.ts",
          text: FMT.replace("String(value)", "`##${value}`"),
        },
      ]);
      expect(report(again, "server")).toMatchObject({ prepared: [], changed: [] });
      expect(again.server!.prepared.id).toBe(opening.server!.prepared.id);

      // (b) A server function's body changes.
      const body = await next([
        {
          operation: "replace",
          path: "app/ops.ts",
          text: OPS.replace("return helper();", "return helper() + 1;"),
        },
      ]);
      expect(report(body, "server").changed).toEqual(["app/ops.ts"]);
      expect(units(body)).toEqual(["app/ops.ts", "app/tools.ts"]);

      // (c) A server function starts calling the helper the skipped edit changed: it gains a server
      // unit, prepared from its current source.
      const calling = await next([
        {
          operation: "replace",
          path: "app/ops.ts",
          text: OPS.replace(
            'import { helper } from "./tools";',
            'import { helper } from "./tools";\nimport { fmt } from "./fmt";',
          ).replace("return helper();", "return helper() + fmt(1).length;"),
        },
      ]);
      expect(units(calling)).toEqual(["app/fmt.ts", "app/ops.ts", "app/tools.ts"]);
      expect(report(calling, "server").changed).toEqual(["app/fmt.ts", "app/ops.ts"]);
    },
  );

  it(
    "a session without interpreted modules retains an empty basis, so the next successor is warm",
    { timeout: 120_000 },
    async () => {
      const ESM = {
        "app/main.tsx":
          'import { Label } from "./label";\nexport function App() { return <main><Label /></main>; }\n',
        "app/label.tsx": "export function Label() { return <b>label</b>; }\n",
      };
      const project = await accepted(ESM);
      // An ESM-only owner pass prepares neither projection.
      const opening = applicationInterpretedSessionV1({
        facts: project.before,
        predecessor: { kind: "opening" },
      });
      expect(opening.sources.size).toBe(0);
      expect(retainedInterpretedBasisV1(project.before)).toMatchObject({
        client: null,
        server: null,
        graph: null,
      });
      const next = await project.change([
        {
          operation: "replace",
          path: "app/label.tsx",
          text: ESM["app/label.tsx"].replace("<b>", "<i>").replace("</b>", "</i>"),
        },
      ]);
      const { value: warm, counts } = counted(() =>
        prepareApplicationInterpretedSuccessorV1({
          facts: next.facts,
          predecessor: {
            kind: "successor",
            beforeFacts: project.before,
            workItems: next.workItems,
          },
          ...producersOf(next.facts),
        }),
      );
      expect(interpretedCounts(counts)).toEqual({ "service.interpreted.stage.warm": 1 });
      expect(ok(warm).reports.map((row) => row.mode)).toEqual([{ kind: "none" }, { kind: "none" }]);
      expect(shape(ok(warm))).toEqual(shape(ok(cold(next.facts))));
    },
  );

  /**
   * One owner pass over `facts`, as the owner provider runs it: a session whose dirty units may
   * come from `units`, which records its preparations.
   */
  function storePass(
    facts: ColdFactSnapshot,
    predecessor: ApplicationInterpretedPredecessorV1,
    units: InterpretedUnitStoreV1 | undefined,
    producers: ReturnType<typeof producersOf>,
  ): { readonly value: Ok; readonly counts: ReadonlyMap<string, number> } {
    return counted(() => {
      const session = applicationInterpretedSessionV1({
        facts,
        predecessor,
        ...(units === undefined ? {} : { units }),
      });
      const client = session.projection(producers.client);
      const server = session.projection(producers.server);
      if (!client.ok || !server.ok)
        throw new Error(`refused: ${JSON.stringify(client.ok ? server : client)}`);
      return {
        ok: true,
        basis: retainedInterpretedBasisV1(facts)!,
        client: client.successor,
        server: server.successor,
        reports: session.reports(),
      } as Ok;
    });
  }
  const from = (
    before: ColdFactSnapshot,
    next: { readonly workItems: readonly InvalidationWorkItemV1[] },
  ): ApplicationInterpretedPredecessorV1 => ({
    kind: "successor",
    beforeFacts: before,
    workItems: next.workItems,
  });
  const reused = (counts: ReadonlyMap<string, number>, projection: "client" | "server") =>
    counts.get(`service.interpreted.units-reused.${projection}`) ?? 0;
  /** A recorded basis question and its answer, as text. */
  const readText = (read: InterpretedUnitReadsV1["reads"][number]) =>
    `${read[0]}|${read[1]}|${read[2]}|${read[3]}`;
  const unitOf = (entry: InterpretedUnitReadsV1) => entry.unit.unit;
  /** The most recently used preparation of `path` in `units`. */
  const preparationOf = (
    units: InterpretedUnitStoreV1,
    projection: "client" | "server",
    path: string,
  ): InterpretedUnitReadsV1 => {
    let latest: InterpretedUnitReadsV1 | undefined;
    for (const [, entries] of units.entries()) {
      const entry = entries.find(
        (row) => unitOf(row).path === path && unitOf(row).projection === projection,
      );
      if (entry !== undefined) latest = entry;
    }
    return latest!;
  };
  /** The unit ids of both projections' records. */
  const unitIds = (value: Ok): ReadonlySet<string> =>
    new Set(
      [value.client, value.server].flatMap((projection) =>
        projection === null ? [] : [...projection.prepared.units.values()].map((unit) => unit.id),
      ),
    );
  /** The store key `entry` is recorded under. */
  const keyOf = (units: InterpretedUnitStoreV1, entry: InterpretedUnitReadsV1): string =>
    [...units.entries()].find(([, entries]) => entries.includes(entry))![0];
  const EXTRA =
    '"use interpreter";\nimport { Badge } from "./badge";\nexport function Extra() { return <p><Badge label="e" /></p>; }\n';
  const MORE = '"use interpreter";\nexport function More() { return <s>more</s>; }\n';
  const rendering = (...names: readonly string[]) =>
    MAIN.replace(
      'import { View } from "./view";',
      [
        'import { View } from "./view";',
        ...names.map((name) => `import { ${name} } from "./${name.toLowerCase()}";`),
      ].join("\n"),
    ).replace("<View />", ["<View />", ...names.map((name) => `<${name} />`)].join(""));

  it(
    "a stored unit is reused when its input and every basis read are equal",
    { timeout: 180_000 },
    async () => {
      const options: ProducerOptions = { routes: ROUTES };
      const project = await accepted(PROJECT);
      const head = ok(
        prepareApplicationInterpretedSuccessorV1({
          facts: project.before,
          predecessor: { kind: "opening" },
          ...producersOf(project.before, options),
        }),
      );
      const units = interpretedUnitStoreV1();
      // Two candidates of one head, as a streamed call's prefixes: the second adds a module.
      const first = await project.change([
        { operation: "create", path: "app/extra.tsx", text: EXTRA },
        { operation: "replace", path: "app/main.tsx", text: rendering("Extra") },
      ]);
      const one = storePass(
        first.facts,
        from(project.before, first),
        units,
        producersOf(first.facts, options),
      );
      expect(reused(one.counts, "client")).toBe(0);
      const extra = preparationOf(units, "client", "app/extra.tsx");
      const second = await project.change([
        { operation: "create", path: "app/extra.tsx", text: EXTRA },
        { operation: "create", path: "app/more.tsx", text: MORE },
        { operation: "replace", path: "app/main.tsx", text: rendering("Extra", "More") },
      ]);
      const two = storePass(
        second.facts,
        from(project.before, second),
        units,
        producersOf(second.facts, options),
      );
      // A stored unit's issuer facts are reused too: only the units neither the head nor the first
      // candidate holds (`more`'s) are checked.
      const known = new Set([...unitIds(head), ...unitIds(one.value)]);
      const fresh = [...unitIds(two.value)].filter((id) => !known.has(id));
      expect(fresh.length).toBeGreaterThan(0);
      expect(two.counts.get("nf.issuer-unit.checked")).toBe(fresh.length);
      // `extra` comes from the store; `more` is prepared (`main` is ESM).
      expect(report(two.value, "client").prepared).toEqual(["app/extra.tsx", "app/more.tsx"]);
      expect(reused(two.counts, "client")).toBe(1);
      expect(preparationOf(units, "client", "app/extra.tsx")).toBe(extra);
      // Equal to the same pass without a store, and to cold preparation.
      const plain = storePass(
        second.facts,
        from(project.before, second),
        undefined,
        producersOf(second.facts, options),
      );
      expect(reused(plain.counts, "client")).toBe(0);
      expect(shape(two.value)).toEqual(shape(plain.value));
      expectParity({ warm: two.value, cold: cold(second.facts, options) });

      // The audit prepares every stored unit again: an entry whose recorded unit is not what its
      // input and reads give throws instead of serving it.
      const badge = one.value.client!.prepared.units.get("app/badge.tsx")!;
      const tampered = interpretedUnitStoreV1();
      for (const [key, entries] of units.entries())
        for (const entry of [...entries].reverse())
          tampered.record(
            key,
            entry === extra ? { ...entry, unit: { ok: true, ...badge } } : entry,
          );
      const assert = process.env["KARST_REUSE_ASSERT"];
      process.env["KARST_REUSE_ASSERT"] = "assert";
      try {
        expect(() =>
          storePass(
            second.facts,
            from(project.before, second),
            tampered,
            producersOf(second.facts, options),
          ),
        ).toThrow(/KARST_REUSE_ASSERT/u);
      } finally {
        if (assert === undefined) delete process.env["KARST_REUSE_ASSERT"];
        else process.env["KARST_REUSE_ASSERT"] = assert;
      }
    },
  );

  it(
    "an opening takes the units an earlier pass of the process prepared from the store",
    { timeout: 180_000 },
    async () => {
      const options: ProducerOptions = { routes: ROUTES };
      const project = await accepted(PROJECT);
      const units = interpretedUnitStoreV1();
      const opened = storePass(
        project.before,
        { kind: "opening" },
        units,
        producersOf(project.before, options),
      );
      expect(reused(opened.counts, "client")).toBe(0);
      // A recovery of an edited project, as after a restart of the session: cold, and only the
      // edited unit is prepared.
      const next = await project.change([
        { operation: "replace", path: "app/card.tsx", text: CARD.replace('"x"', '"y"') },
      ]);
      const recovered = storePass(
        next.facts,
        { kind: "recovery" },
        units,
        producersOf(next.facts, options),
      );
      expect(report(recovered.value, "client").mode).toEqual({ kind: "cold", reason: "recovery" });
      const prepared = recovered.counts.get("service.interpreted.units-prepared.client")!;
      expect(reused(recovered.counts, "client")).toBe(prepared - 1);
      expect(preparationOf(units, "client", "app/card.tsx").unit.id).toBe(
        recovered.value.client!.prepared.units.get("app/card.tsx")!.id,
      );
      expect(reused(recovered.counts, "server")).toBeGreaterThan(0);
      expectParity({ warm: recovered.value, cold: cold(next.facts, options) });
    },
  );

  it(
    "another configuration key or profile header misses the store",
    { timeout: 180_000 },
    async () => {
      const options: ProducerOptions = { routes: ROUTES };
      const opened = async (context: typeof CONTEXT) => {
        const project = await accepted(PROJECT, context);
        return { facts: project.before, producers: producersOf(project.before, options) };
      };
      const base = await opened(CONTEXT);
      const units = interpretedUnitStoreV1();
      storePass(base.facts, { kind: "opening" }, units, base.producers);
      // The same opening again takes every unit from the store.
      const again = storePass(base.facts, { kind: "recovery" }, units, base.producers);
      expect(reused(again.counts, "client")).toBe(
        again.counts.get("service.interpreted.units-prepared.client"),
      );
      // Another server profile header (more activation fuel), the same unit inputs: the server
      // reuses nothing, the client everything.
      const fuel = {
        ...BOUNDED_SERVER_NF_PROFILE,
        activationResources: {
          ...BOUNDED_SERVER_NF_PROFILE.activationResources,
          fuel: BOUNDED_SERVER_NF_PROFILE.activationResources.fuel + 1,
        },
      };
      const header = storePass(
        base.facts,
        { kind: "recovery" },
        units,
        producersOf(base.facts, { ...options, linkedProfile: fuel }),
      );
      expect(header.counts.get("service.interpreted.units-prepared.server")).toBeGreaterThan(0);
      expect(reused(header.counts, "server")).toBe(0);
      expect(reused(header.counts, "client")).toBe(reused(again.counts, "client"));
      // Another configuration key (effects analysis off): nothing is reused.
      const off = await opened(contextFor({ client: "esm", server: "esm" }, undefined, false));
      const configured = storePass(off.facts, { kind: "opening" }, units, off.producers);
      expect(reused(configured.counts, "client")).toBe(0);
      expect(reused(configured.counts, "server")).toBe(0);
    },
  );

  it(
    "a stored unit whose ownership or resolution answer differs is prepared",
    { timeout: 180_000 },
    async () => {
      const options: ProducerOptions = { routes: ROUTES };
      const project = await accepted(PROJECT);
      ok(
        prepareApplicationInterpretedSuccessorV1({
          facts: project.before,
          predecessor: { kind: "opening" },
          ...producersOf(project.before, options),
        }),
      );
      // Its top-level calls run on the server when their callee is server-owned.
      const CALLS =
        '"use interpreter";\nimport { helper, other } from "./tools";\nhelper();\nother();\nexport function Calls() { return <p>c</p>; }\n';
      const base: readonly Change[] = [
        { operation: "create", path: "app/calls.tsx", text: CALLS },
        { operation: "replace", path: "app/main.tsx", text: rendering("Calls") },
      ];
      const edits: Readonly<Record<string, readonly Change[]>> = {
        // The server function starts calling `other`: the server owns it, and runs `other();` too.
        ownership: [
          {
            operation: "replace",
            path: "app/ops.ts",
            text: OPS.replace("return helper();", "return helper() + other();").replace(
              "import { helper }",
              "import { helper, other }",
            ),
          },
        ],
        // `helper`'s declaration, which the server unit reads to place `helper();`, changes.
        declaration: [
          {
            operation: "replace",
            path: "app/tools.ts",
            text: TOOLS.replace("return 1;", "return 4;"),
          },
        ],
      };
      for (const [name, edit] of Object.entries(edits)) {
        const units = interpretedUnitStoreV1();
        const first = await project.change(base);
        storePass(
          first.facts,
          from(project.before, first),
          units,
          producersOf(first.facts, options),
        );
        const was = preparationOf(units, "server", "app/calls.tsx");
        const client = preparationOf(units, "client", "app/calls.tsx");
        const second = await project.change([...base, ...edit]);
        const two = storePass(
          second.facts,
          from(project.before, second),
          units,
          producersOf(second.facts, options),
        );
        const now = preparationOf(units, "server", "app/calls.tsx");
        // The same input key; one recorded answer differs, so the server unit is prepared again.
        expect(keyOf(units, now), name).toBe(keyOf(units, was));
        expect(now, name).not.toBe(was);
        const changed = was.reads.filter(
          (read) => !now.reads.some((other) => readText(other) === readText(read)),
        );
        expect(
          changed.map((read) => read[0]),
          name,
        ).toEqual([name === "ownership" ? "owns" : "declaration"]);
        // The client unit reads nothing that changed: it is the stored one.
        expect(preparationOf(units, "client", "app/calls.tsx"), name).toBe(client);
        expectParity({ warm: two.value, cold: cold(second.facts, options) });
        if (name === "ownership") expect(unitOf(now).body, name).not.toEqual(unitOf(was).body);
      }
    },
  );

  it(
    "a stored unit whose callee effect signature or collection read differs is prepared",
    { timeout: 180_000 },
    async () => {
      const MORE_ROUTE: CurrentRouteOwnership = {
        routeId: "app/more.ts#more",
        modulePath: "app/more.ts",
        exportName: "more",
        executor: "module",
      };
      const MORE_TS =
        '"use interpreter";\nimport { helper } from "./tools";\nexport async function more() { "use server"; return helper(); }\n';
      const create: Change = { operation: "create", path: "app/more.ts", text: MORE_TS };

      // A callee's signature: `helper` reads an ESM export, whose summary names its module's NF.
      const STORE = "export function read() { return 1; }\n";
      const signatures: ProducerOptions = { routes: [...ROUTES, MORE_ROUTE], effects: "esm" };
      const esm = await accepted({
        ...PROJECT,
        "app/store.ts": STORE,
        "app/tools.ts": TOOLS.replace(
          '"use interpreter";\n',
          '"use interpreter";\nimport { read } from "./store";\n',
        ).replace("return 1;", "return read();"),
      });
      ok(
        prepareApplicationInterpretedSuccessorV1({
          facts: esm.before,
          predecessor: { kind: "opening" },
          ...producersOf(esm.before, signatures),
        }),
      );
      const units = interpretedUnitStoreV1();
      const first = await esm.change([create]);
      storePass(first.facts, from(esm.before, first), units, producersOf(first.facts, signatures));
      const was = preparationOf(units, "server", "app/more.ts");
      const second = await esm.change([
        create,
        { operation: "replace", path: "app/store.ts", text: STORE.replace("1", "2") },
      ]);
      const two = storePass(
        second.facts,
        from(esm.before, second),
        units,
        producersOf(second.facts, signatures),
      );
      const now = preparationOf(units, "server", "app/more.ts");
      expect(keyOf(units, now)).toBe(keyOf(units, was));
      expect(now.reads.map(readText)).toEqual(was.reads.map(readText));
      expect(now.imported).not.toEqual(was.imported);
      expect(now.unit.id).not.toBe(was.unit.id);
      expectParity({ warm: two.value, cold: cold(second.facts, signatures) });

      // A collection read: the producer reads the roster by name, as the publisher's does.
      const project = await accepted(PROJECT);
      const reads: ProducerOptions = { routes: [...ROUTES, MORE_ROUTE], effects: "unit" };
      const withRoster = (facts: ColdFactSnapshot, roster: string) => {
        const producers = producersOf(facts, reads);
        return {
          ...producers,
          server: applicationInterpretedServerProducerV1({
            defaults: facts.admissionConfiguration,
            linkedProfile: BOUNDED_SERVER_NF_PROFILE,
            bindingFacts: applicationServerBindingFactsOfSnapshotV1(facts),
            routes: reads.routes!,
            effects: {
              ...unitEffectsOf(facts, false),
              collectionReads: (path) => (path === "app/more.ts" ? [["posts", roster]] : []),
              collectionReadNow: () => roster,
            },
            effectsKey: () => "",
            hostBindings: hostBindingsOf("v1"),
            tablesKey: "v1",
          }),
        };
      };
      ok(
        prepareApplicationInterpretedSuccessorV1({
          facts: project.before,
          predecessor: { kind: "opening" },
          ...withRoster(project.before, "v1"),
        }),
      );
      const rosterUnits = interpretedUnitStoreV1();
      const runs: { counts: ReadonlyMap<string, number>; more: InterpretedUnitReadsV1 }[] = [];
      for (const roster of ["v1", "v2", "v1"]) {
        const next = await project.change([create]);
        const run = storePass(
          next.facts,
          from(project.before, next),
          rosterUnits,
          withRoster(next.facts, roster),
        );
        runs.push({
          counts: run.counts,
          more: preparationOf(rosterUnits, "server", "app/more.ts"),
        });
      }
      const more = (at: number) => runs[at]!.more;
      // "posts" reads otherwise in the second pass: prepared. The third reads as the first: reused.
      expect(more(1)).not.toBe(more(0));
      expect(more(1).collectionReads).toEqual([["posts", "v2"]]);
      expect(more(2)).toBe(more(0));
      expect(reused(runs[2]!.counts, "server")).toBeGreaterThan(reused(runs[1]!.counts, "server"));
    },
  );
});
