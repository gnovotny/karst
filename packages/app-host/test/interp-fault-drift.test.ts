import { describe, expect, it } from "vitest";

import { INTERP_CODE_FAULT, InterpError, type InterpCode } from "@karst/nf-interpreter/evaluator";

import { REGISTRY } from "../../authoring-surface/src/registry/diagnostics";
import { INTERP_FAULT } from "../src/serve-helpers.js";

/**
 * Registry-derived drift guard for `INTERP_FAULT`. The mutation boundary
 * hand-transcribes the interpreter-runtime code -> fault axis as a literal, with nothing
 * pinning it to the source of truth.
 *
 * This test reads the expected `{code: fault}` set for the interpreter-runtime codes
 * straight from the registry (`@karst/authoring-surface`'s `registry/diagnostics.ts`)
 * and asserts `INTERP_FAULT` matches it exactly: the same codes, each with the
 * registry's fault. A registry fault-axis edit (e.g. re-attributing KST_INTERPRETER_EVALUATION_INVALID) will
 * now fail CI here instead of silently drifting from the hand-transcription.
 */
describe("INTERP_FAULT / registry drift (backlog #74)", () => {
  const interpRuntimeCodes: ReadonlySet<string> = new Set([
    "KST_FUEL_EXHAUSTED",
    "KST_FROZEN_VALUE_MUTATED",
    "KST_UNBOUND_IDENTIFIER_AT_RUNTIME",
    "KST_INTERPRETED_FORM_UNSUPPORTED",
    "KST_INTERPRETER_EVALUATION_INVALID",
    "KST_EVALUATION_DEPTH_EXCEEDED",
    "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
    "KST_ALLOCATION_EXHAUSTED",
    "KST_CLOCK_UNAVAILABLE",
    "KST_CALLABLE_HANDLE_INVALID",
    "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
    "KST_HOST_STACK_EXHAUSTED",
    "KST_VALUE_HAS_NO_TEXT",
    "KST_CLASS_INSTANCE_AT_STRICT_CROSSING",
  ]);
  const expected: Record<string, "user" | "system"> = {};
  for (const entry of Object.values(REGISTRY)) {
    if (interpRuntimeCodes.has(entry.code)) expected[entry.code] = entry.fault;
  }

  it("registry serves every interpreter-runtime code (sanity: derivation isn't vacuous)", () => {
    expect(Object.keys(expected).sort()).toEqual([...interpRuntimeCodes].sort());
  });

  it("classifies every interpreter-runtime code with the registry's own fault attribution", () => {
    expect(INTERP_FAULT).toEqual(expected);
  });
});

/**
 * The same guard for the table `InterpError`'s minter owns: nf-interpreter's per-code fault
 * (`INTERP_CODE_FAULT`, read by the client runtime's stop and unhandled-error paths) and the
 * repair id the constructor attaches. Each must equal its registry row, so a stop report and a
 * global-handler report of one error cannot name different faults or repairs.
 */
describe("nf-interpreter InterpError metadata / registry drift", () => {
  const codes = Object.keys(INTERP_CODE_FAULT) as InterpCode[];

  it("gives every InterpError code its registry row's fault", () => {
    expect(codes.length).toBeGreaterThan(0);
    for (const code of codes)
      expect([code, INTERP_CODE_FAULT[code]]).toEqual([code, REGISTRY[code]?.fault]);
  });

  it("attaches every InterpError code's registry repair id, and none where the row lists none", () => {
    for (const code of codes) {
      expect([code, new InterpError(code, "drift").repair ?? null]).toEqual([
        code,
        REGISTRY[code]?.repairId,
      ]);
    }
  });
});
