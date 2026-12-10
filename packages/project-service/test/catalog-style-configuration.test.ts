import { describe, expect, it } from "vitest";
import {
  admissionConfigurationForConfiguration,
  validateKarstConfiguration,
} from "../src/definition.js";

const base = {
  data: { database: { kind: "pglite" } },
  agent: { protocols: ["source-edit"] },
};

describe("catalog CSS configuration", () => {
  it("normalizes omitted and explicit defaults to the same admission settings", () => {
    const implicit = validateKarstConfiguration(base);
    const explicit = validateKarstConfiguration({ ...base, style: { catalogCss: "prebuilt" } });
    expect(explicit).toEqual(implicit);
    expect(admissionConfigurationForConfiguration(explicit, "native")).toEqual(
      admissionConfigurationForConfiguration(implicit, "native"),
    );
  });

  it("binds compiled catalog CSS independently of candidate discovery", () => {
    for (const nfCandidateDiscovery of [false, true]) {
      const configuration = validateKarstConfiguration({
        ...base,
        style: { catalogCss: "compiled", nfCandidateDiscovery },
      });
      expect(admissionConfigurationForConfiguration(configuration, "native")).toMatchObject({
        catalogCss: "compiled",
        candidateDiscoveryMode: nfCandidateDiscovery ? "nf" : "tailwind-scanner",
      });
    }
  });

  it.each(["auto", true, null, 1])(
    "refuses unsupported catalogCss %j with typed repair",
    (catalogCss) => {
      expect(() => validateKarstConfiguration({ ...base, style: { catalogCss } })).toThrow(
        expect.objectContaining({
          code: "KST_CONFIGURATION_INVALID",
          repair: expect.objectContaining({
            id: "fix-karst-configuration",
          }),
        }),
      );
    },
  );

  it("keeps the style configuration closed", () => {
    expect(() =>
      validateKarstConfiguration({ ...base, style: { catalogCSS: "compiled" } }),
    ).toThrow(expect.objectContaining({ code: "KST_CONFIGURATION_INVALID" }));
  });
});
