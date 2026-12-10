import {
  unionSignatures,
  type EffectEdge,
  type ProjectCallableAnalysis,
  type ProjectCallableClosure,
  type Signature,
} from "@karst/nf-effects";
import { nativeDirectiveBindingName, type AuthoredDeclarationRef } from "@karst/atlas";
import { effectsAnalysisEnabledV1 } from "@karst/nf-core";

import type { GateDiagnostic } from "./diagnostics.js";
import {
  projectAdmissionImpactGapFactsV1,
  type PreparedProjectAdmissionImpactGapFactV1,
} from "./project-admission-impact-gaps.js";
import {
  projectAdmissionObjectFactsV1,
  type ProjectAdmissionObjectFactV1,
} from "./project-admission-object-facts.js";
import {
  isAuthenticOwnerOutputsV1,
  linkedEffectDefinitionsAtPathV1,
  retainedCurrentOwnerFactsV1,
  retainedInvalidationScheduleV1,
  retainedCatalogInstanceMarkerDiagnosticsV1,
  retainedFileRouteDiagnosticsV1,
  type ColdPreparedRevision,
  type OwnerCompleteFactsV1,
} from "./project-revision-preparer.js";
import type { CanonicalAssessmentDiagnosticV1 } from "./project-revision-values.js";
import {
  serverOperationRetainedCallableAnalysisV1,
  type ServerOperationClaimOwnerV1,
} from "./server-operation-artifact.js";
import {
  serverCallableAnalysisAtPathV1,
  serverCallableAnalysisDerivationOriginV1,
  serverInlineCallableAnalysisAtPathV1,
  type InlineServerCallableAtPathV1,
} from "./server-operation-derive.js";

export interface PreparedProjectAdmissionCallableFactV1 {
  readonly origin: "current-affected" | "accepted-counterpart";
  readonly ref: AuthoredDeclarationRef;
  readonly effects: readonly EffectEdge[];
}

export interface PreparedProjectAdmissionPolicySnapshotV1 {
  readonly projectFactSnapshotId: `b3:${string}`;
  readonly origin: "current-affected" | "accepted-counterpart";
  readonly addressedPaths: readonly string[];
  readonly callables: readonly PreparedProjectAdmissionCallableFactV1[];
  readonly objects: readonly ProjectAdmissionObjectFactV1[];
  readonly impactGaps: readonly PreparedProjectAdmissionImpactGapFactV1[];
  readonly diagnostics: readonly CanonicalAssessmentDiagnosticV1[];
}

export interface PreparedProjectAdmissionPolicyFactsV1 {
  readonly revision: 1;
  readonly current: PreparedProjectAdmissionPolicySnapshotV1;
  readonly accepted?: PreparedProjectAdmissionPolicySnapshotV1;
  readonly correspondence: ColdPreparedRevision["correspondence"];
  /**
   * Set without `accepted`: a successor of a head this session holds no facts of (a held start's
   * upgrade) that changes a non-dependency path. Its impact on that head is unknown.
   */
  readonly unknownImpact?: true;
}

export interface ProjectAdmissionPolicyFactProjectionWorkV1 {
  readonly pathsRead: number;
  readonly modulesInspected: number;
  readonly linkedEffectRowsRead: number;
  readonly serverCallableRowsRead: number;
  readonly callableRowsProjected: number;
  readonly objectUnitIndexReads: number;
  readonly authoredObjectOwnersProjected: number;
  readonly objectRowsProjected: number;
  readonly impactGapPathIndexReads: number;
  readonly impactGapResolutionRowsRead: number;
  readonly impactGapRowsProjected: number;
}

export type ProjectAdmissionPolicyFactProjectionEventV1 =
  | Readonly<{ readonly kind: "path-read"; readonly path: string }>
  | Readonly<{ readonly kind: "module-inspected"; readonly path: string }>
  | Readonly<{ readonly kind: "linked-effect-rows"; readonly path: string; readonly count: number }>
  | Readonly<{
      readonly kind: "server-callable-rows";
      readonly path: string;
      readonly count: number;
    }>
  | Readonly<{ readonly kind: "callable-row-projected"; readonly path: string }>
  | Readonly<{ readonly kind: "object-unit-index-read"; readonly path: string }>
  | Readonly<{ readonly kind: "authored-object-owner-projected"; readonly path: string }>
  | Readonly<{ readonly kind: "object-row-projected"; readonly path: string }>
  | Readonly<{ readonly kind: "impact-gap-path-index-read"; readonly path: string }>
  | Readonly<{ readonly kind: "impact-gap-resolution-row-read"; readonly path: string }>
  | Readonly<{ readonly kind: "impact-gap-row-projected"; readonly path: string }>;

function textOrder(left: string, right: string): number {
  return Buffer.from(left).compare(Buffer.from(right));
}

function declarationKey(ref: AuthoredDeclarationRef): string {
  return ref.scope === "module"
    ? `module\0${ref.modulePath}\0${ref.localName}`
    : `component\0${ref.modulePath}\0${ref.componentName}\0${ref.localName}`;
}

function canonicalDiagnostic(value: GateDiagnostic): CanonicalAssessmentDiagnosticV1 {
  return Object.freeze({
    code: value.code,
    fault: value.fault,
    repairId: value.repair?.id ?? "report-system-fault",
    params: Object.freeze(
      Object.entries(value.repair?.params ?? {})
        .sort(([left], [right]) => textOrder(left, right))
        .map(([key, entry]) =>
          Object.freeze({
            key,
            value: typeof entry === "string" ? entry : JSON.stringify(entry),
          }),
        ),
    ),
  });
}

function moduleSignatures(
  linked: readonly Readonly<{
    readonly definition: { readonly localName: string };
    readonly effective: Signature;
  }>[],
  native: readonly ProjectCallableClosure[],
  inline: readonly InlineServerCallableAtPathV1[],
): Readonly<Record<string, Signature>> {
  const byName = new Map<string, Signature[]>();
  const add = (name: string, signature: Signature) => {
    const values = byName.get(name) ?? [];
    values.push(signature);
    byName.set(name, values);
  };
  for (const row of linked) add(row.definition.localName, row.effective);
  for (const row of native) add(row.root.localName, row.envelope);
  // An inline function takes the name of the interpreted view's generated binding for its site
  // (keyed by its callable id), so there its two rows unite as a named function's do.
  for (const row of inline) add(nativeDirectiveBindingName(row.callableId), row.closure.envelope);
  return Object.freeze(
    Object.fromEntries(
      [...byName]
        .sort(([left], [right]) => textOrder(left, right))
        .map(([name, values]) => [name, unionSignatures(name, values)]),
    ),
  );
}

/** Read the callable analysis retained by the authenticated server contributor projection. */
export function projectAdmissionServerCallableAnalysisV1(
  owner: ServerOperationClaimOwnerV1,
): ProjectCallableAnalysis | undefined {
  const analysis = serverOperationRetainedCallableAnalysisV1(owner);
  if (analysis === undefined && owner.rows.length > 0) {
    throw new TypeError("policy facts cannot omit analysis for admitted server callables");
  }
  if (
    analysis !== undefined &&
    serverCallableAnalysisDerivationOriginV1(analysis) !== owner.derivation
  ) {
    throw new TypeError("policy facts require the authentic server callable analysis");
  }
  return analysis;
}

function snapshot(
  input: Readonly<{
    facts: OwnerCompleteFactsV1;
    paths: readonly string[];
    origin: PreparedProjectAdmissionPolicySnapshotV1["origin"];
    observe?: (event: ProjectAdmissionPolicyFactProjectionEventV1) => void;
  }>,
): PreparedProjectAdmissionPolicySnapshotV1 {
  if (!isAuthenticOwnerOutputsV1(input.facts)) {
    throw new TypeError("policy facts require authentic execution owners");
  }
  const analysis = projectAdmissionServerCallableAnalysisV1(input.facts.ownerOutputs.server);
  const callables: PreparedProjectAdmissionCallableFactV1[] = [];
  const diagnostics: CanonicalAssessmentDiagnosticV1[] = [];
  if (input.origin === "current-affected") {
    diagnostics.push(
      ...retainedCatalogInstanceMarkerDiagnosticsV1(input.facts).map(canonicalDiagnostic),
    );
    diagnostics.push(...retainedFileRouteDiagnosticsV1(input.facts).map(canonicalDiagnostic));
  }
  const paths = Object.freeze([...new Set(input.paths)].sort(textOrder));
  for (const path of paths) {
    input.observe?.(Object.freeze({ kind: "path-read", path }));
    const owner = retainedCurrentOwnerFactsV1(input.facts, path);
    const linked = linkedEffectDefinitionsAtPathV1(input.facts, path);
    const native =
      analysis === undefined ? Object.freeze([]) : serverCallableAnalysisAtPathV1(analysis, path);
    const inline =
      analysis === undefined
        ? Object.freeze([])
        : serverInlineCallableAnalysisAtPathV1(analysis, path);
    input.observe?.(Object.freeze({ kind: "linked-effect-rows", path, count: linked.length }));
    input.observe?.(
      Object.freeze({ kind: "server-callable-rows", path, count: native.length + inline.length }),
    );
    if (owner?.file === null || owner?.file === undefined) continue;
    input.observe?.(Object.freeze({ kind: "module-inspected", path }));
    const functions = moduleSignatures(linked, native, inline);
    // Off mode states no callable fact: no effect, so no widening reason.
    const effectsAnalysis = effectsAnalysisEnabledV1(input.facts.admissionConfiguration);
    for (const [name, signature] of Object.entries(functions)) {
      input.observe?.(Object.freeze({ kind: "callable-row-projected", path }));
      callables.push(
        Object.freeze({
          origin: input.origin,
          ref: Object.freeze({ scope: "module" as const, modulePath: path, localName: name }),
          effects: effectsAnalysis ? Object.freeze([...signature.effects]) : Object.freeze([]),
        }),
      );
    }
  }
  callables.sort((left, right) => textOrder(declarationKey(left.ref), declarationKey(right.ref)));
  diagnostics.sort((left, right) => textOrder(JSON.stringify(left), JSON.stringify(right)));
  const objects = projectAdmissionObjectFactsV1(input.facts, paths, (operation, path) => {
    input.observe?.(
      Object.freeze({
        kind:
          operation === "unit-index-read"
            ? "object-unit-index-read"
            : operation === "authored-owner-projection"
              ? "authored-object-owner-projected"
              : "object-row-projected",
        path,
      }),
    );
  });
  const impactGaps = projectAdmissionImpactGapFactsV1(
    input.facts.resolutions,
    paths,
    (operation, path) =>
      input.observe?.(
        Object.freeze({
          kind:
            operation === "path-index-read"
              ? "impact-gap-path-index-read"
              : operation === "resolution-row-read"
                ? "impact-gap-resolution-row-read"
                : "impact-gap-row-projected",
          path,
        }),
      ),
  );
  if (
    input.origin === "current-affected" &&
    JSON.stringify(impactGaps) !== JSON.stringify(input.facts.impact.relevantGaps)
  ) {
    throw new TypeError("prepared policy gaps differ from the impact-root projection");
  }
  return Object.freeze({
    projectFactSnapshotId: input.facts.projectFactSnapshotId,
    origin: input.origin,
    addressedPaths: paths,
    callables: Object.freeze(callables),
    objects,
    impactGaps,
    diagnostics: Object.freeze(diagnostics),
  });
}

/** Extract immutable policy facts once, before any policy authority evaluates them. */
export function prepareProjectAdmissionPolicyFactsV1(
  input: Readonly<{
    facts: OwnerCompleteFactsV1;
    acceptedFacts?: OwnerCompleteFactsV1;
    correspondence: ColdPreparedRevision["correspondence"];
    /** Without `acceptedFacts`: the successor changes authored source of a head with no facts. */
    unknownImpact?: true;
    observe?: (event: ProjectAdmissionPolicyFactProjectionEventV1) => void;
  }>,
): PreparedProjectAdmissionPolicyFactsV1 {
  const schedule = retainedInvalidationScheduleV1(input.facts);
  if (input.acceptedFacts !== undefined && schedule === undefined) {
    throw new TypeError("successor policy facts require the authenticated invalidation schedule");
  }
  const currentPaths =
    input.acceptedFacts === undefined
      ? input.facts.semanticUnits.map((unit) => unit.path)
      : schedule!.map((item) => item.owner);
  const current = snapshot({
    facts: input.facts,
    paths: currentPaths,
    origin: "current-affected",
    ...(input.observe === undefined ? {} : { observe: input.observe }),
  });
  if (input.acceptedFacts === undefined) {
    return Object.freeze({
      revision: 1,
      current,
      correspondence: input.correspondence,
      ...(input.unknownImpact === true ? { unknownImpact: true as const } : {}),
    });
  }
  const currentPathSet = new Set(currentPaths);
  const acceptedPaths = new Set(currentPaths);
  if (input.correspondence.kind !== "opening") {
    for (const row of input.correspondence.value.declarations) {
      if (
        row.identity === "equal" &&
        row.next.scope === "module" &&
        currentPathSet.has(row.next.modulePath) &&
        row.previous.scope === "module"
      ) {
        acceptedPaths.add(row.previous.modulePath);
      }
    }
  }
  const accepted = snapshot({
    facts: input.acceptedFacts,
    paths: [...acceptedPaths],
    origin: "accepted-counterpart",
    ...(input.observe === undefined ? {} : { observe: input.observe }),
  });
  return Object.freeze({ revision: 1, current, accepted, correspondence: input.correspondence });
}
