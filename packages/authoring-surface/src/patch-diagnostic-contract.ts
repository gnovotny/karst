import {
  PATCH_DIAGNOSTIC_CONTRACTS_V1,
  PATCH_LIMITS_V1,
  type JsonValueV1,
  type NonEmptyPatchDiagnosticSetV1,
  type PatchDiagnosticSetV1,
  type PatchDiagnosticV1,
} from "./agent-protocol-patch";
import { registeredDiagnosticContract } from "./serving";
import { matchesRegisteredDiagnosticRepair } from "./diagnostic-repair-contract.js";

const DIAGNOSTIC_KEYS = new Set([
  "code",
  "fault",
  "message",
  "node",
  "file",
  "line",
  "col",
  "expected",
  "actual",
  "tsCode",
  "params",
  "repair",
]);
const PROJECT_CONTRACTS = Object.freeze({
  KST_PUBLICATION_HELD: ["system", "retain-prior-project-application"],
  KST_BROWSER_PORT_UNAVAILABLE: ["user", "resolve-project-browser-endpoint"],
  KST_BROWSER_ENDPOINT_HOST_FAILED: ["system", "report-system-fault"],
  KST_PROMOTION_HELD: ["system", "retain-prior-project-application"],
  KST_PROMOTION_STATE_FAILED: ["system", "report-system-fault"],
  KST_SOURCE_INSTALL_HELD: ["user", "apply-source-plan-manually"],
  KST_SOURCE_INSTALL_CONTRACT_FAILED: ["system", "report-system-fault"],
  KST_AGENT_REQUEST_RECONCILING: ["system", "retry-exact-agent-request"],
  KST_SOURCE_TARGET_NOT_FOUND: ["user", "reread-source-basis"],
  KST_SOURCE_TARGET_READ_TOO_LARGE: ["user", "narrow-read"],
  KST_SOURCE_TARGET_STALE: ["user", "reread-source-basis"],
} as const);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function exactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): void {
  const allowed = new Set([...required, ...optional]);
  if (
    !required.every((key) => Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !allowed.has(key))
  ) {
    throw new TypeError("diagnostic contract has missing or extra fields");
  }
}

function boundedString(value: unknown, at: string): asserts value is string {
  if (
    typeof value !== "string" ||
    Buffer.byteLength(value, "utf8") > PATCH_LIMITS_V1.diagnosticRepairStringUtf8Bytes
  ) {
    throw new TypeError(`${at} must be a bounded UTF-8 string`);
  }
}

function ownJson(value: unknown, at: string, depth = 0): JsonValueV1 {
  if (depth > PATCH_LIMITS_V1.diagnosticRepairNestingDepth) {
    throw new TypeError(`${at} exceeds diagnostic JSON depth`);
  }
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") {
    boundedString(value, at);
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${at} must be a finite number`);
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > PATCH_LIMITS_V1.diagnosticRepairArrayItems) {
      throw new TypeError(`${at} has too many items`);
    }
    return Object.freeze(value.map((item, index) => ownJson(item, `${at}[${index}]`, depth + 1)));
  }
  if (!isRecord(value)) throw new TypeError(`${at} is not JSON`);
  if (Object.keys(value).length > PATCH_LIMITS_V1.diagnosticRepairObjectMembers) {
    throw new TypeError(`${at} has too many members`);
  }
  const output = Object.create(null) as Record<string, JsonValueV1>;
  for (const [key, item] of Object.entries(value)) {
    boundedString(key, `${at} key`);
    Object.defineProperty(output, key, {
      value: ownJson(item, `${at}.${key}`, depth + 1),
      enumerable: true,
      configurable: false,
      writable: false,
    });
  }
  return Object.freeze(output);
}

function ownBoundedJsonRecord(value: unknown, at: string): Readonly<Record<string, JsonValueV1>> {
  if (!isRecord(value)) throw new TypeError(`${at} must be a JSON object`);
  const owned = ownJson(value, at) as Readonly<Record<string, JsonValueV1>>;
  if (
    Buffer.byteLength(JSON.stringify(owned), "utf8") > PATCH_LIMITS_V1.diagnosticRepairJsonUtf8Bytes
  ) {
    throw new TypeError(`${at} exceeds the JSON byte bound`);
  }
  return owned;
}

function requireEnum(value: unknown, allowed: readonly string[], at: string): void {
  if (typeof value !== "string" || !allowed.includes(value))
    throw new TypeError(`${at} is invalid`);
}

function requireSafeInteger(value: unknown, at: string): void {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new TypeError(`${at} is invalid`);
}

function validateExactParams(code: string, params: Record<string, unknown>): void {
  const exact = (required: readonly string[], optional: readonly string[] = []) =>
    exactKeys(params, required, optional);
  switch (code) {
    case "KST_PATCH_REQUEST_INVALID":
      exact(["component", "reason"], ["field", "index"]);
      requireEnum(
        params.component,
        ["source_list", "source_read", "source_search", "apply_patch"],
        "repair.params.component",
      );
      requireEnum(
        params.reason,
        [
          "request-shape",
          "unpaired-surrogate",
          "control-character",
          "envelope-marker",
          "line-ending",
          "section-shape",
          "hunk-shape",
          "operation-precondition",
          "cursor-shape",
        ],
        "repair.params.reason",
      );
      if (params.field !== undefined) boundedString(params.field, "repair.params.field");
      if (params.index !== undefined) requireSafeInteger(params.index, "repair.params.index");
      break;
    case "KST_SOURCE_PATH_CONFLICT":
      exact(["path", "reason"]);
      boundedString(params.path, "repair.params.path");
      requireEnum(
        params.reason,
        [
          "invalid-path",
          "path-escape",
          "missing-source",
          "deleted-in-draft",
          "existing-source",
          "unsupported-source-kind",
          "directory",
          "symlink",
          "reserved-path",
        ],
        "repair.params.reason",
      );
      break;
    case "KST_PATCH_HUNK_MATCH_FAILED":
      exact(["path", "hunk", "matches"]);
      boundedString(params.path, "repair.params.path");
      requireSafeInteger(params.hunk, "repair.params.hunk");
      requireSafeInteger(params.matches, "repair.params.matches");
      break;
    case "KST_PATCH_HUNKS_OVERLAP":
      exact(["path", "firstHunk", "secondHunk"]);
      boundedString(params.path, "repair.params.path");
      requireSafeInteger(params.firstHunk, "repair.params.firstHunk");
      requireSafeInteger(params.secondHunk, "repair.params.secondHunk");
      break;
    case "KST_PATCH_REQUEST_TOO_LARGE":
      exact(["axis", "limit", "actual"]);
      requireEnum(
        params.axis,
        [
          "envelope-utf8-bytes",
          "file-operations",
          "update-hunks",
          "path-utf8-bytes",
          "changed-utf8-bytes",
          "cursor-utf8-bytes",
          "read-selections",
          "read-line-count",
          "search-query-utf8-bytes",
          "source-result-utf8-bytes",
          "mutation-result-utf8-bytes",
          "preview-result-utf8-bytes",
        ],
        "repair.params.axis",
      );
      requireSafeInteger(params.limit, "repair.params.limit");
      requireSafeInteger(params.actual, "repair.params.actual");
      break;
    case "KST_SOURCE_READ_TOO_LARGE":
      exact(["limit", "estimated", "selections"]);
      requireSafeInteger(params.limit, "repair.params.limit");
      requireSafeInteger(params.estimated, "repair.params.estimated");
      requireSafeInteger(params.selections, "repair.params.selections");
      break;
    case "KST_PATCH_BASIS_STALE": {
      exact(["dimensions"]);
      if (
        !Array.isArray(params.dimensions) ||
        params.dimensions.length === 0 ||
        new Set(params.dimensions).size !== params.dimensions.length
      ) {
        throw new TypeError("repair.params.dimensions is invalid");
      }
      for (const dimension of params.dimensions) {
        requireEnum(
          dimension,
          ["sessionId", "walEpoch", "seq", "normalizedProjectId"],
          "repair.params.dimensions",
        );
      }
      break;
    }
    case "KST_SOURCE_TARGET_STALE":
      exact(["reason"], ["index", "path"]);
      requireEnum(
        params.reason,
        ["expected-hash", "unknown-roster", "node-handle"],
        "repair.params.reason",
      );
      if (params.index !== undefined) requireSafeInteger(params.index, "repair.params.index");
      if (params.path !== undefined) boundedString(params.path, "repair.params.path");
      break;
    case "KST_SOURCE_TARGET_NOT_FOUND":
      exact(["component", "reason"], ["target", "index"]);
      requireEnum(
        params.component,
        ["resolve_target", "application_read", "application_write"],
        "repair.params.component",
      );
      requireEnum(
        params.reason,
        ["missing-target", "stale-address", "non-member-address", "wrong-row-kind"],
        "repair.params.reason",
      );
      // A named reference, or an address in its served handle spelling.
      if (typeof params.target === "string") boundedString(params.target, "repair.params.target");
      else if (params.target !== undefined)
        ownBoundedJsonRecord(params.target, "repair.params.target");
      if (params.index !== undefined) requireSafeInteger(params.index, "repair.params.index");
      break;
    case "KST_SOURCE_TARGET_READ_TOO_LARGE":
      exact(["component", "reason", "limit", "actual"]);
      requireEnum(
        params.component,
        ["application_read", "source-target"],
        "repair.params.component",
      );
      requireEnum(params.reason, ["result-bytes"], "repair.params.reason");
      requireSafeInteger(params.limit, "repair.params.limit");
      requireSafeInteger(params.actual, "repair.params.actual");
      break;
    case "KST_TOOL_INVOCATION_ID_REUSED":
      exact(["reason"]);
      requireEnum(params.reason, ["request-fingerprint-mismatch"], "repair.params.reason");
      break;
    case "KST_TOOL_INVOCATION_CONTEXT_INVALID":
      exact(["reason", "transport"]);
      requireEnum(
        params.reason,
        ["missing", "malformed", "tampered", "duplicate"],
        "repair.params.reason",
      );
      requireEnum(params.transport, ["mcp", "program-direct"], "repair.params.transport");
      break;
    case "KST_AGENT_MUTATION_IN_PROGRESS":
      exact(["state"]);
      requireEnum(params.state, ["accepting"], "repair.params.state");
      break;
    case "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN":
      exact(["reason"]);
      requireEnum(
        params.reason,
        ["outcome-unknown", "record-invalid", "basis-blob-unavailable"],
        "repair.params.reason",
      );
      break;
    case "KST_PUBLICATION_HELD":
      exact(["reason"]);
      requireEnum(
        params.reason,
        ["accepted-frozen-input-invalid", "crossing-mismatch"],
        "repair.params.reason",
      );
      break;
    case "KST_BROWSER_PORT_UNAVAILABLE": {
      exact(["host", "port", "reason"]);
      requireEnum(params.host, ["127.0.0.1"], "repair.params.host");
      requireEnum(params.reason, ["invalid-port", "address-in-use"], "repair.params.reason");
      if (!isRecord(params.port)) throw new TypeError("repair.params.port is invalid");
      if (params.port.kind === "requested") {
        exactKeys(params.port, ["kind", "value"]);
        requireSafeInteger(params.port.value, "repair.params.port.value");
        if (
          params.reason !== "address-in-use" ||
          (params.port.value as number) < 1 ||
          (params.port.value as number) > 65_535
        )
          throw new TypeError("repair.params.port does not match reason");
      } else {
        exactKeys(params.port, ["kind", "classification"]);
        requireEnum(params.port.kind, ["invalid"], "repair.params.port.kind");
        requireEnum(
          params.port.classification,
          ["non-finite", "non-integer", "zero", "below-range", "above-range"],
          "repair.params.port.classification",
        );
        if (params.reason !== "invalid-port")
          throw new TypeError("repair.params.port does not match reason");
      }
      break;
    }
    case "KST_BROWSER_ENDPOINT_HOST_FAILED":
      exact(["component", "reason"]);
      requireEnum(params.component, ["project-endpoint"], "repair.params.component");
      requireEnum(params.reason, ["bind-failed", "cleanup-failed"], "repair.params.reason");
      break;
    case "KST_PROMOTION_HELD":
      exact(["reason", "evidence"]);
      requireEnum(
        params.reason,
        [
          "stale-accepted-head",
          "accepted-head-conflict",
          "nonterminal-promotion",
          "publication-mismatch",
          "lifecycle-mismatch",
          "browser-reopen-refused",
          "browser-reopen-mismatch",
          "retention-limit",
          "cursor-invalid",
          "gateway-release-mismatch",
          "worker-quiescing",
        ],
        "repair.params.reason",
      );
      boundedString(params.evidence, "repair.params.evidence");
      break;
    case "KST_PROMOTION_STATE_FAILED":
      if (params.component === "project-delivery") {
        exact(["component"]);
        break;
      }
      exact(["component", "reason", "evidence"]);
      requireEnum(params.component, ["project-promotion"], "repair.params.component");
      requireEnum(
        params.reason,
        [
          "state-corrupt",
          "state-write-failed",
          "publication-authority-failed",
          "lifecycle-authority-failed",
          "browser-reopen-failed",
        ],
        "repair.params.reason",
      );
      boundedString(params.evidence, "repair.params.evidence");
      break;
    case "KST_SOURCE_INSTALL_HELD":
      exact(["component", "path", "reason"]);
      requireEnum(params.component, ["project-source-installation"], "repair.params.component");
      boundedString(params.path, "repair.params.path");
      requireEnum(
        params.reason,
        [
          "adapter-unavailable",
          "unsupported-operation",
          "basis-stale",
          "external-writer-observed",
          "continuity-lost",
          "partial",
          "indeterminate",
          "post-install-not-acknowledged",
          "new-plan-required",
        ],
        "repair.params.reason",
      );
      break;
    case "KST_SOURCE_INSTALL_CONTRACT_FAILED":
      exact(["component", "path", "reason"]);
      requireEnum(params.component, ["project-source-installation"], "repair.params.component");
      boundedString(params.path, "repair.params.path");
      requireEnum(
        params.reason,
        ["plan-invalid", "invalid-installer-result", "observation-failed"],
        "repair.params.reason",
      );
      break;
    case "KST_AGENT_REQUEST_RECONCILING":
      exact(["requestKey", "reason"]);
      boundedString(params.requestKey, "repair.params.requestKey");
      if (!/^ar1_b3:[0-9a-f]{64}$/u.test(params.requestKey as string))
        throw new TypeError("repair.params.requestKey is invalid");
      requireEnum(
        params.reason,
        [
          "conflict",
          "reconciling",
          "stale-pre-apply-head",
          "acceptance-receipt-conflict",
          "acceptance-receipt-missing",
        ],
        "repair.params.reason",
      );
      break;
    default:
      break;
  }
}

/**
 * Own one diagnostic at the patch protocol boundary without changing its identity or order.
 * Patch protocol and project codes use exact contracts; shared gate codes use the generated registry.
 */
export function projectPatchDiagnosticV1(value: unknown): PatchDiagnosticV1 {
  if (!isRecord(value)) throw new TypeError("diagnostic must be an object");
  exactKeys(
    value,
    ["code", "fault", "message"],
    [...DIAGNOSTIC_KEYS].filter((key) => !["code", "fault", "message"].includes(key)),
  );
  if (typeof value.code !== "string" || typeof value.fault !== "string") {
    throw new TypeError("diagnostic code and fault are invalid");
  }
  boundedString(value.message, "diagnostic.message");
  const owned =
    PATCH_DIAGNOSTIC_CONTRACTS_V1[value.code as keyof typeof PATCH_DIAGNOSTIC_CONTRACTS_V1];
  const project = PROJECT_CONTRACTS[value.code as keyof typeof PROJECT_CONTRACTS];
  const registered = registeredDiagnosticContract(value.code);
  if (registered === undefined)
    throw new TypeError(`diagnostic code ${value.code} is not registered`);
  const expectedFault = owned?.fault ?? project?.[0] ?? registered.fault;
  const expectedRepair = owned?.repairId ?? project?.[1] ?? registered.repairId;
  const exactRepairContract = owned !== undefined || project !== undefined;
  let repairParamsInput: unknown;
  if (value.fault !== expectedFault)
    throw new TypeError(`diagnostic ${value.code} fault does not match registry`);
  if (expectedRepair === null) {
    if (value.repair !== undefined)
      throw new TypeError(`diagnostic ${value.code} has no registered repair`);
  } else {
    if (!isRecord(value.repair)) throw new TypeError(`diagnostic ${value.code} requires repair`);
    exactKeys(
      value.repair,
      exactRepairContract ? ["id", "params"] : ["id"],
      exactRepairContract ? [] : ["params"],
    );
    repairParamsInput = value.repair.params ?? Object.freeze({});
    if (
      !matchesRegisteredDiagnosticRepair(value.code, expectedRepair, value.repair) ||
      !isRecord(repairParamsInput)
    ) {
      throw new TypeError(`diagnostic ${value.code} repair does not match contract`);
    }
    if (exactRepairContract) validateExactParams(value.code, repairParamsInput);
  }
  const output: Record<string, unknown> = {
    code: value.code,
    fault: value.fault,
    message: value.message,
  };
  for (const key of ["node", "file", "expected", "actual"] as const) {
    if (value[key] !== undefined) {
      boundedString(value[key], `diagnostic.${key}`);
      output[key] = value[key];
    }
  }
  for (const key of ["line", "col", "tsCode"] as const) {
    if (value[key] !== undefined) {
      if (!Number.isSafeInteger(value[key])) throw new TypeError(`diagnostic.${key} is invalid`);
      output[key] = value[key];
    }
  }
  if (value.params !== undefined) {
    output.params = ownBoundedJsonRecord(value.params, "diagnostic.params");
  }
  if (value.repair !== undefined) {
    const repair = value.repair as Record<string, unknown>;
    const params = ownBoundedJsonRecord(repairParamsInput, "diagnostic.repair.params");
    output.repair = Object.freeze({ id: repair.id, params });
  }
  return Object.freeze(output) as unknown as PatchDiagnosticV1;
}

export function projectPatchDiagnosticsV1(
  value: unknown,
  nonEmpty: boolean,
): readonly PatchDiagnosticV1[] {
  if (!Array.isArray(value) || (nonEmpty && value.length === 0)) {
    throw new TypeError(
      nonEmpty ? "diagnostics must be non-empty" : "diagnostics must be an array",
    );
  }
  return Object.freeze(value.map(projectPatchDiagnosticV1));
}

export function projectPatchDiagnosticSetV1(
  value: unknown,
  nonEmpty: true,
): NonEmptyPatchDiagnosticSetV1;
export function projectPatchDiagnosticSetV1(value: unknown, nonEmpty?: false): PatchDiagnosticSetV1;
export function projectPatchDiagnosticSetV1(
  value: unknown,
  nonEmpty = false,
): PatchDiagnosticSetV1 | NonEmptyPatchDiagnosticSetV1 {
  if (!isRecord(value)) throw new TypeError("diagnostic set must be an object");
  exactKeys(value, ["items", "omittedCount"]);
  requireSafeInteger(value.omittedCount, "diagnostics.omittedCount");
  return Object.freeze({
    items: projectPatchDiagnosticsV1(value.items, nonEmpty),
    omittedCount: value.omittedCount,
  }) as PatchDiagnosticSetV1 | NonEmptyPatchDiagnosticSetV1;
}
