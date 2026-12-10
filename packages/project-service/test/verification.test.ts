import { describe, expect, it } from "vitest";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { effectsAnalysisConfirmationsNote, parseKarstVerification } from "../src/verification.js";

describe("startup verification selection", () => {
  it("defaults off and selects the comma-separated checks", () => {
    expect(parseKarstVerification(undefined)).toEqual({ serving: false });
    expect(parseKarstVerification("")).toEqual({ serving: false });
    const selected = parseKarstVerification(" serving,serving ");
    expect(selected).toEqual({ serving: true });
    expect(Object.isFrozen(selected)).toBe(true);
  });

  it.each(["serving,unknown", "claims"])("refuses the unknown token in %j", (value) => {
    expect(() => parseKarstVerification(value)).toThrow(
      expect.objectContaining({
        code: "KST_CONFIGURATION_INVALID",
        fault: "user",
        repair: {
          id: "fix-karst-configuration",
          params: { path: "KARST_VERIFY", reason: "unknown-key" },
        },
      }),
    );
  });

  it("notes at startup that confirmations cannot see effect widening when effects analysis is off", () => {
    const on = DEFAULT_ADMISSION_CONFIGURATION_V1;
    const off = { ...on, effectsAnalysis: false as const };
    const note = {
      kind: "note",
      component: "verification",
      level: "warn",
      message: expect.stringContaining("external-auth-effect-widening"),
    };
    expect(effectsAnalysisConfirmationsNote(true, off)).toEqual(note);
    expect(effectsAnalysisConfirmationsNote({ enabled: true, removals: true }, off)).toEqual(note);
    expect(effectsAnalysisConfirmationsNote(false, off)).toBeUndefined();
    expect(effectsAnalysisConfirmationsNote(true, on)).toBeUndefined();
  });
});
