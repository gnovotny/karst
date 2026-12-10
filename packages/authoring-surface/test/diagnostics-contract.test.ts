import { expect, test } from "vitest";

import type { NormalizeError } from "@karst/nf-transform";
import type { GraphNormalizeCode } from "../src/diagnostics";
import { NOTICE_DIAGNOSTIC_CODES } from "../src/diagnostic-notices";
import { REGISTRY } from "../src/registry/diagnostics";
import { registeredDiagnosticGuide } from "../src/serving";

type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;
type ExpectTrue<T extends true> = T;

test("graph normalization diagnostic codes stay exact", () => {
  type GraphCodesStayExact = ExpectTrue<Equal<GraphNormalizeCode, NormalizeError["code"]>>;

  const contractHolds: true = true as GraphCodesStayExact;
  expect(contractHolds).toBe(true);
});

test("the browser's notice codes are the registry's", () => {
  const notices = Object.values(REGISTRY).filter((row) => row.notice === true);
  expect([...NOTICE_DIAGNOSTIC_CODES].sort()).toEqual(notices.map((row) => row.code).sort());
});

test("registers current project-authoring diagnostics", () => {
  const rows = [
    [
      "KST_PROJECT_CHANGE_INVALID",
      expect.stringContaining("A Project Change or authoring request cannot be prepared"),
      "user",
      "fix-project-change",
    ],
    [
      "KST_ACCEPTED_HEAD_CHANGED",
      "accepted head or authoring authority changed",
      "user",
      "reprepare-revision",
    ],
    [
      "KST_COLLECTION_ACCESS_INVALID",
      expect.stringContaining("`field-rule-depends-on-row`"),
      "user",
      "fix-collection-access",
    ],
  ] as const;

  for (const [code, meaning, fault, repairId] of rows) {
    expect(REGISTRY[code]).toMatchObject({
      code,
      meaning,
      fault,
      repairId,
    });
  }
});

test("registers repository-local project foundation diagnostics", () => {
  const rows = [
    ["KST_PROJECT_ROOT_MISSING", "user", "run-from-project-root"],
    ["KST_PROJECT_PATH_UNSUPPORTED", "user", "move-project-path"],
    ["KST_CONFIGURATION_INVALID", "user", "fix-karst-configuration"],
    ["KST_CONTROL_SOCKET_UNAVAILABLE", "user", "resolve-project-control-socket"],
    ["KST_CONTROL_CONNECTION_FAILED", "system", "report-system-fault"],
    ["KST_CONTROL_PROTOCOL_INVALID", "system", "report-system-fault"],
    ["KST_PROJECT_HOST_OPERATION_FAILED", "system", "report-system-fault"],
  ] as const;

  for (const [code, fault, repairId] of rows) {
    expect(REGISTRY[code]).toMatchObject({
      code,
      fault,
      repairId,
    });
  }
});

test("registers the native Router form-binding diagnostic", () => {
  expect(REGISTRY.KST_ROUTER_FORM_BINDING_INVALID).toMatchObject({
    code: "KST_ROUTER_FORM_BINDING_INVALID",
    meaning:
      "Native Router form binding refused — a statically admitted Router form binding must use literal POST and, after all .with prefix arguments, leave either no argument or exactly one top-level FormData or URLSearchParams argument. Dynamic, absent, GET/other methods and any other remaining tuple refuse before emission. Closed reason: `method` · `arguments`. Params `{reason,path,start,end,method,eligibility}`.",
    fault: "user",
    repairId: "fix-router-action-form",
  });
});

test("registers the claims-off cold-recovery artifact check as a system fault", () => {
  expect(REGISTRY.KST_RECOVERY_ARTIFACT_AUTHORITY_MISMATCH).toMatchObject({
    code: "KST_RECOVERY_ARTIFACT_AUTHORITY_MISMATCH",
    fault: "system",
    repairId: "report-system-fault",
  });
  for (const reason of ["client-artifact-authority", "server-artifact-authority"]) {
    expect(REGISTRY.KST_RECOVERY_ARTIFACT_AUTHORITY_MISMATCH.meaning).toContain(`\`${reason}\``);
  }
});

test("serves the class-form refusal with its typed repair", () => {
  expect(REGISTRY.KST_CLASS_FORM_UNSUPPORTED).toMatchObject({
    code: "KST_CLASS_FORM_UNSUPPORTED",
    fault: "user",
    repairId: "rewrite-class-form",
  });
  for (const reason of ["private-name", "call-heritage", "super-write", "blocked-key"]) {
    expect(REGISTRY.KST_CLASS_FORM_UNSUPPORTED.meaning).toContain(`\`${reason}\``);
  }
});

// A result naming a stop fences the agent's next writes, so a row that refuses nothing must not stop.
test("codes that refuse nothing never stop the agent", () => {
  for (const code of [
    "KST_IMPACT_EVIDENCE_INCOMPLETE",
    "KST_PAGE_CONTEXT_TRUNCATED",
    "KST_PAGE_CONTEXT_ROWS_STALE",
    "KST_SERVER_STATE_RESET",
    "KST_CLIENT_STATE_RESET",
  ])
    expect({ code, stop: registeredDiagnosticGuide(code)?.stop }).toEqual({ code, stop: false });
});
