import {
  compareText,
  denseArray,
  exactRecord,
  requireSafeInteger,
  requireText,
} from "./project-preparation-codec-internal.js";
import {
  decodeAdmissionAssessmentV2,
  encodeAdmissionAssessmentV2,
  zeroGateWorkReport,
} from "./project-revision-codecs.js";
import type {
  AdmissionAssessmentV2,
  CanonicalAssessmentDiagnosticV1,
  GateWorkReport,
} from "./project-revision-values.js";

export type AllowAdmissionAssessmentV2 = Extract<
  AdmissionAssessmentV2,
  { readonly outcome: "allow" }
>;
export type ConfirmationRequiredAdmissionAssessmentV2 = Extract<
  AdmissionAssessmentV2,
  { readonly outcome: "confirmation-required" }
>;
export type RefusedAdmissionAssessmentV2 = Extract<
  AdmissionAssessmentV2,
  { readonly outcome: "refuse" }
>;

export interface GateAssessmentRepairParam {
  readonly key: string;
  readonly value: string;
}

/** Closed, transport-safe repair metadata for a held gate assessment. */
export interface GateAssessmentRepair {
  readonly id: string;
  readonly params: readonly GateAssessmentRepairParam[];
}

/** A stale gate result can only be repaired by assessing the prepared revision again. */
export interface RefreshGateAssessmentRepair extends GateAssessmentRepair {
  readonly id: "refresh-gate-assessment";
}

export type GateAssessmentAttempt =
  | {
      readonly kind: "allow";
      readonly assessment: AllowAdmissionAssessmentV2;
      readonly work: GateWorkReport;
    }
  | {
      readonly kind: "confirmation-required";
      readonly assessment: ConfirmationRequiredAdmissionAssessmentV2;
      readonly work: GateWorkReport;
    }
  | {
      readonly kind: "refused";
      readonly assessment: RefusedAdmissionAssessmentV2;
      readonly work: GateWorkReport;
    }
  | {
      readonly kind: "stale";
      readonly repair: RefreshGateAssessmentRepair;
      readonly work: GateWorkReport;
    }
  | { readonly kind: "cancelled"; readonly work: GateWorkReport }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [
        CanonicalAssessmentDiagnosticV1,
        ...CanonicalAssessmentDiagnosticV1[],
      ];
      readonly repairs: readonly [GateAssessmentRepair, ...GateAssessmentRepair[]];
      readonly work: GateWorkReport;
    };

function canonicalWork(value: unknown): GateWorkReport {
  const keys = Object.keys(zeroGateWorkReport());
  const row = exactRecord(value, "gate work report", keys);
  return Object.freeze(
    Object.fromEntries(
      keys.map((key) => [key, requireSafeInteger(row[key], `gate work report.${key}`)]),
    ),
  ) as unknown as GateWorkReport;
}

function gateAssessmentRepairParam(value: unknown, label: string): GateAssessmentRepairParam {
  const row = exactRecord(value, label, ["key", "value"]);
  return Object.freeze({
    key: requireText(row.key, `${label}.key`, { nonempty: true }),
    value: requireText(row.value, `${label}.value`),
  });
}

function gateAssessmentRepair(value: unknown, label: string): GateAssessmentRepair {
  const row = exactRecord(value, label, ["id", "params"]);
  const params = denseArray(row.params, `${label}.params`).map((param, index) =>
    gateAssessmentRepairParam(param, `${label}.params[${index}]`),
  );
  const canonicalParams = [...params].sort((left, right) => compareText(left.key, right.key));
  if (
    params.some((param, index) => param.key !== canonicalParams[index]!.key) ||
    new Set(params.map((param) => param.key)).size !== params.length
  ) {
    throw new TypeError(`${label}.params must be sorted and unique`);
  }
  return Object.freeze({
    id: requireText(row.id, `${label}.id`, { nonempty: true }),
    params: Object.freeze(params),
  });
}

function refreshGateAssessmentRepair(value: unknown): RefreshGateAssessmentRepair {
  const repair = gateAssessmentRepair(value, "stale gate assessment repair");
  if (repair.id !== "refresh-gate-assessment") {
    throw new TypeError("stale gate assessment repair must refresh the gate assessment");
  }
  return repair as RefreshGateAssessmentRepair;
}

function gateAssessmentDiagnostic(value: unknown, label: string): CanonicalAssessmentDiagnosticV1 {
  const row = exactRecord(value, label, ["code", "fault", "repairId", "params"]);
  if (row.fault !== "user" && row.fault !== "system") {
    throw new TypeError(`${label}.fault must be user or system`);
  }
  const params = denseArray(row.params, `${label}.params`).map((param, index) =>
    gateAssessmentRepairParam(param, `${label}.params[${index}]`),
  );
  const canonicalParams = [...params].sort((left, right) => compareText(left.key, right.key));
  if (
    params.some((param, index) => param.key !== canonicalParams[index]!.key) ||
    new Set(params.map((param) => param.key)).size !== params.length
  ) {
    throw new TypeError(`${label}.params must be sorted and unique`);
  }
  return Object.freeze({
    code: requireText(row.code, `${label}.code`, { nonempty: true }),
    fault: row.fault,
    repairId: requireText(row.repairId, `${label}.repairId`, { nonempty: true }),
    params: Object.freeze(params),
  });
}

export function gateAssessmentAttempt(value: GateAssessmentAttempt): GateAssessmentAttempt {
  const common = exactRecord(
    value,
    "gate assessment attempt",
    ["kind", "work"],
    ["assessment", "repair", "diagnostics", "repairs"],
  );
  const work = canonicalWork(common.work);
  if (common.kind === "allow" || common.kind === "confirmation-required") {
    const selected = exactRecord(value, "successful gate assessment attempt", [
      "kind",
      "assessment",
      "work",
    ]);
    const assessment = decodeAdmissionAssessmentV2(
      encodeAdmissionAssessmentV2(selected.assessment as AdmissionAssessmentV2),
    );
    if (assessment.outcome !== common.kind)
      throw new TypeError("gate attempt assessment outcome mismatch");
    return Object.freeze({ kind: common.kind, assessment, work }) as GateAssessmentAttempt;
  }
  if (common.kind === "refused") {
    const selected = exactRecord(value, "refused gate assessment attempt", [
      "kind",
      "assessment",
      "work",
    ]);
    const assessment = decodeAdmissionAssessmentV2(
      encodeAdmissionAssessmentV2(selected.assessment as AdmissionAssessmentV2),
    );
    if (assessment.outcome !== "refuse")
      throw new TypeError("refused gate attempt requires refusal assessment");
    return Object.freeze({ kind: "refused", assessment, work });
  }
  if (common.kind === "stale") {
    const selected = exactRecord(value, "stale gate assessment attempt", [
      "kind",
      "repair",
      "work",
    ]);
    return Object.freeze({
      kind: "stale",
      repair: refreshGateAssessmentRepair(selected.repair),
      work,
    });
  }
  if (common.kind === "cancelled") {
    exactRecord(value, "cancelled gate assessment attempt", ["kind", "work"]);
    return Object.freeze({ kind: "cancelled", work });
  }
  if (common.kind === "held") {
    const selected = exactRecord(value, "held gate assessment attempt", [
      "kind",
      "diagnostics",
      "repairs",
      "work",
    ]);
    const diagnostics = denseArray(selected.diagnostics, "held diagnostics").map(
      (diagnostic, index) => gateAssessmentDiagnostic(diagnostic, `held diagnostics[${index}]`),
    );
    const repairs = denseArray(selected.repairs, "held repairs").map((repair, index) =>
      gateAssessmentRepair(repair, `held repairs[${index}]`),
    );
    if (diagnostics.length === 0 || repairs.length === 0)
      throw new TypeError("held gate attempt requires diagnostics and repairs");
    const repairIds = new Set(repairs.map((repair) => repair.id));
    if (
      repairIds.size !== repairs.length ||
      diagnostics.some((diagnostic) => !repairIds.has(diagnostic.repairId)) ||
      repairs.some((repair) => !diagnostics.some((diagnostic) => diagnostic.repairId === repair.id))
    ) {
      throw new TypeError("held gate attempt diagnostics and repairs must correspond exactly");
    }
    return Object.freeze({
      kind: "held",
      diagnostics: Object.freeze(diagnostics) as unknown as readonly [
        CanonicalAssessmentDiagnosticV1,
        ...CanonicalAssessmentDiagnosticV1[],
      ],
      repairs: Object.freeze(repairs) as unknown as readonly [
        GateAssessmentRepair,
        ...GateAssessmentRepair[],
      ],
      work,
    });
  }
  throw new TypeError("invalid gate assessment attempt kind");
}
