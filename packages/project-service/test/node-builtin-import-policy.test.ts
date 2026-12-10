import { describe, expect, it } from "vitest";
import { deriveColdProjectFacts } from "../../authoring/src/project-revision-preparer.js";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../../authoring/src/project-revision-codecs.js";
import {
  admissionConfigurationForConfiguration,
  validateKarstConfiguration,
  type KarstAdmissionRuntime,
} from "../src/definition.js";

/**
 * The authored Node builtin import policy through the project gate's real derivation: authored Node
 * builtin imports (`node:crypto`, or bare `crypto` in server code) refuse by default on both
 * runtimes, a native project admits them with `execution.nodeBuiltinImports`, and the
 * browser-runtime profile refuses them regardless. The rule runs before executor-specific
 * admission, and both server executors bind an admitted builtin (the interpreted server as a live
 * host row, `publish.ts`), so the project default executor applies.
 */
const encoder = new TextEncoder();
const serverModule = (specifier: string) =>
  [
    `import { randomUUID } from ${JSON.stringify(specifier)};`,
    "export async function newId() {",
    '  "use server";',
    "  return randomUUID();",
    "}",
    "",
  ].join("\n");

function configuration(nodeBuiltinImports?: boolean) {
  return validateKarstConfiguration({
    data: { database: { kind: "pglite" } },
    agent: { protocols: ["files"] },
    ...(nodeBuiltinImports === undefined ? {} : { execution: { nodeBuiltinImports } }),
  });
}

async function derive(
  nodeBuiltinImports: boolean | undefined,
  runtime: KarstAdmissionRuntime,
  specifier = "node:crypto",
  rereadAdmitted?: true,
) {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        { revision: 1, name: kind, version: "node-builtin-policy", bytes: encoder.encode(kind) },
      ],
    });
  const derivationContext = resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: admissionConfigurationForConfiguration(
      configuration(nodeBuiltinImports),
      runtime,
    ),
    parserCompiler: authority("parser-compiler"),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution"),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
  return deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: {
        revision: 1,
        files: [
          { path: "src/ids.ts", kind: "module", bytes: encoder.encode(serverModule(specifier)) },
        ],
      },
      assets: { revision: 1, assets: [] },
      derivationContext,
      ...(rereadAdmitted === undefined ? {} : { rereadAdmitted }),
    },
    new AbortController().signal,
  );
}

const refusal = (specifier: string) =>
  expect.objectContaining({
    code: "KST_NODE_BUILTIN_IMPORT",
    fault: "user",
    repair: expect.objectContaining({
      id: "replace-node-builtin-import",
      params: expect.objectContaining({
        specifier,
        setting: "execution.nodeBuiltinImports",
        candidateFile: "src/ids.ts",
      }),
    }),
  });

describe("authored Node builtin import admission", () => {
  it.each([
    ["native default", undefined, "native", "node:crypto"],
    ["native explicit false", false, "native", "node:crypto"],
    ["browser default", undefined, "browser-runtime", "node:crypto"],
    ["browser with the native opt-in", true, "browser-runtime", "node:crypto"],
    ["native default, bare name", undefined, "native", "crypto"],
    ["browser with the native opt-in, bare name", true, "browser-runtime", "crypto"],
  ] as const)(
    "refuses at the gate under %s with KST_NODE_BUILTIN_IMPORT and typed repair",
    async (_label, setting, runtime, specifier) => {
      // The preparer wraps the normalization refusal it reports as the coded diagnostic.
      await expect(derive(setting, runtime, specifier)).rejects.toMatchObject({
        cause: refusal(specifier),
      });
    },
  );

  it.each(["node:crypto", "crypto"])(
    "admits %s on a native project that enables execution.nodeBuiltinImports",
    async (specifier) => {
      const { facts } = await derive(true, "native", specifier);
      expect(facts.admissionConfiguration.nodeBuiltinImports).toBe(true);
      expect(
        facts.derived.files
          .find((file) => file.path === "src/ids.ts")
          ?.imports.map((row) => row.specifier),
      ).toEqual([specifier]);
    },
  );

  // An upgrade derives the accepted head under the new context only to verify its identities; the
  // head was admitted under the policy that accepted it, so a re-read applies none.
  it("re-reads admitted source with a node: import after execution.nodeBuiltinImports turns off", async () => {
    const { facts } = await derive(false, "native", "node:crypto", true);
    expect(
      facts.derived.files
        .find((file) => file.path === "src/ids.ts")
        ?.imports.map((row) => row.specifier),
    ).toEqual(["node:crypto"]);
  });
});
