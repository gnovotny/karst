import { describe, expect, test } from "vitest";

import { projectAuthoredArguments } from "../../src/evaluator/index";

// Authored order, missing-field KST_SERVER_ARGUMENTS_INVALID and unary whole-payload binding are
// covered end to end in `packages/app-host/test/residue-ctx-endowment.test.ts`.
describe("projectAuthoredArguments — request payload projection", () => {
  test("an own property explicitly set to undefined is present and projects as undefined", () => {
    expect(projectAuthoredArguments(["id", "dest"], { id: "company-1", dest: undefined })).toEqual([
      "company-1",
      undefined,
    ]);
  });

  test("inherited fields do not satisfy authored parameters", () => {
    const payload = Object.assign(Object.create({ dest: "proto" }), { id: "company-1" });

    expect(() => projectAuthoredArguments(["id", "dest"], payload)).toThrowError(
      expect.objectContaining({
        code: "KST_SERVER_ARGUMENTS_INVALID",
        fault: "user",
        missing: ["dest"],
      }),
    );
  });

  test.each([
    ["array", ["company-1", { name: "Renamed" }]],
    ["scalar", "company-1"],
    ["null", null],
  ])(
    "several parameters refuse a non-record %s payload with KST_SERVER_ARGUMENTS_INVALID",
    (_kind, payload) => {
      expect(() => projectAuthoredArguments(["id", "patch"], payload)).toThrowError(
        expect.objectContaining({
          code: "KST_SERVER_ARGUMENTS_INVALID",
          fault: "user",
          repair: { id: "fix-args", params: { issues: [expect.any(String)] } },
          missing: ["id", "patch"],
        }),
      );
    },
  );
});
